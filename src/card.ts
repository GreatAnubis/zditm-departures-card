import { LitElement, html, css, nothing, type TemplateResult, type PropertyValues } from 'lit';
import { property, state } from 'lit/decorators.js';
import type { CardConfig, DisplayResponse, Departure, LineInfo, LineCategory } from './types';
import { DEFAULTS, DEFAULT_TRAM_LINES } from './types';
import { zditmApi } from './zditm-api';
import { filterDepartures, selectDepartures, isLive, departureClock, departureRelative, categorize, displayFromEntity } from './format';
import { planRoute, mergeBoards, routesStale, planMessage, zonePosition, listZones, formatDistance, searchPlaces, type Position, type Place } from './routes';

export class ZditmDeparturesCard extends LitElement {
  @property({ attribute: false }) public hass?: unknown;
  // Set by Home Assistant in the card settings and while the dashboard is being edited.
  @property({ attribute: false }) public preview = false;
  @state() private config!: CardConfig;
  @state() private data?: DisplayResponse;
  @state() private error?: string;
  @state() private stale = false;
  @state() private phase: 'clock' | 'relative' = 'clock';
  @state() private lineIndex?: Map<string, LineInfo>;
  @state() private notice?: string;       // route mode: why there is nothing to list
  @state() private routesOld = false;
  @state() private chosen?: string;       // route mode: destination picked on the card
  @state() private chosenFrom?: string;   // route mode: starting zone picked on the card
  @state() private targetName = '';       // route mode: name of the current destination
  @state() private editing = false;       // the destination field is being typed into
  @state() private query = '';
  @state() private places: Place[] = [];
  private origin?: Position;
  private pollRequest = 0;               // discards answers for an outdated config
  private timer?: number;
  private flipTimer?: number;

  static getConfigElement() {
    return document.createElement('zditm-departures-card-editor');
  }
  static getStubConfig(): Partial<CardConfig> {
    return { stop: '', mode: 'list', count: 3 };
  }

  public setConfig(config: CardConfig): void {
    if (!config.stop && !config.entity && config.to === undefined) {
      throw new Error('Podaj numer przystanku (stop), encję integracji (entity) lub cel (to).');
    }
    // Departures from route mode must not linger under another source.
    if (this.isRoute) this.data = undefined;
    // YAML turns an unquoted stop number into a number, while the API uses strings.
    this.config = config.to === undefined ? config : { ...config, to: String(config.to ?? '') };
    this.notice = undefined;
    this.routesOld = false;
    this.targetName = '';
    this.stopEditing();
    this.chosen = this.showSearch ? this.stored('to') : undefined;
    this.chosenFrom = this.showSearch ? this.stored('from') : undefined;
    this.restart();
  }

  public getCardSize(): number {
    return (this.config?.mode === 'compact') ? 2 : 1 + (this.config?.count ?? DEFAULTS.count);
  }

  connectedCallback(): void { super.connectedCallback(); this.restart(); }
  disconnectedCallback(): void { super.disconnectedCallback(); this.stop(); }

  private restart(): void {
    this.stop();
    if (!this.config) return;
    if (this.isRoute) {
      this.error = undefined;
      this.data = undefined;
      this.origin = undefined;
      void this.loadLines();
      this.updateOrigin();
      this.timer = window.setInterval(() => void this.pollRoute(), this.refreshMs);
      this.startFlip();
      return;
    }
    // Entity mode: read from the HA integration sensor, no API polling.
    if (this.config.entity) {
      this.readEntity();
      this.startFlip();
      return;
    }
    if (!this.config.stop) return;
    void this.loadLines();
    void this.poll();
    this.timer = window.setInterval(() => void this.poll(), this.refreshMs);
    this.startFlip();
  }

  private get isRoute(): boolean { return this.config?.to !== undefined; }
  private get showSearch(): boolean { return this.isRoute && this.config.search !== false; }

  private get configuredFrom(): string { return this.config.from ?? DEFAULTS.from; }

  // Choices belong to this device and this card's configured start and destination.
  // A preview must reflect the settings being edited, so it neither reads nor changes them.
  private storageKey(kind: 'to' | 'from'): string {
    return `zditm-departures-card:${kind}:${this.configuredFrom}:${this.config.to}`;
  }
  private stored(kind: 'to' | 'from'): string | undefined {
    if (this.preview) return undefined;
    try { return localStorage.getItem(this.storageKey(kind)) ?? undefined; } catch { return undefined; }
  }
  private store(kind: 'to' | 'from', value: string | undefined): void {
    if (this.preview) return;
    try {
      if (value === undefined) localStorage.removeItem(this.storageKey(kind));
      else localStorage.setItem(this.storageKey(kind), value);
    } catch { /* storage blocked: the choice lasts until the page is reloaded */ }
  }

  private setFrom(zone: string): void {
    this.chosenFrom = zone === this.configuredFrom ? undefined : zone;
    this.store('from', this.chosenFrom);
    this.updateOrigin();
  }

  private setTarget(place?: Place): void {
    this.store('to', place?.number);
    this.applyTarget(place?.number, place?.name);
  }

  private applyTarget(number: string | undefined, name = ''): void {
    this.chosen = number;
    this.targetName = name;
    this.stopEditing();
    if (!this.origin) return;
    this.data = undefined;
    this.error = undefined;
    this.notice = undefined;
    void this.pollRoute();
  }

  private stopEditing(): void {
    this.editing = false;
    this.query = '';
    this.places = [];
    // Also hides the on-screen keyboard after a pick.
    this.renderRoot?.querySelector<HTMLInputElement>('input.to')?.blur();
  }

  // Leaving the field cancels typing, unless focus only moved to one of the hints.
  private onSearchFocusOut(e: FocusEvent): void {
    if (this.editing && !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) this.stopEditing();
  }

  private async onQuery(e: Event): Promise<void> {
    const query = (e.target as HTMLInputElement).value;
    this.query = query;
    this.editing = true;
    try {
      const stops = await zditmApi.fetchStops();
      if (query === this.query) this.places = searchPlaces(stops, query, this.origin);
    } catch { /* the card itself reports that data cannot be loaded */ }
  }

  private onQueryKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && this.places.length) this.setTarget(this.places[0]);
    if (e.key === 'Escape') this.stopEditing();
  }

  private renderSearch(): TemplateResult | typeof nothing {
    if (!this.showSearch) return nothing;
    const zones = listZones(this.hass);
    const from = this.chosenFrom ?? this.configuredFrom;
    const canReset = this.chosen !== undefined && !!this.config.to && !this.editing;
    return html`<div class="search" @focusout=${(e: FocusEvent) => this.onSearchFocusOut(e)}>
      ${zones.length > 1 ? html`<label class="field">
        <span class="lbl">Skąd</span>
        <select class="from-zone" @change=${(e: Event) => this.setFrom((e.target as HTMLSelectElement).value)}>
          ${zones.map(z => html`<option value=${z.id} .selected=${z.id === from}>${z.name}</option>`)}
        </select>
        <span class="icon">▾</span>
      </label>` : nothing}
      <div class="field">
        <span class="lbl">Dokąd</span>
        <input class="to" type="text" aria-label="Dokąd" autocomplete="off"
               placeholder=${this.targetName || 'Wpisz przystanek'}
               .value=${this.editing ? this.query : this.targetName}
               @focus=${() => { this.editing = true; }}
               @input=${(e: Event) => void this.onQuery(e)} @keydown=${(e: KeyboardEvent) => this.onQueryKey(e)} />
        ${canReset ? html`
          <button type="button" class="icon reset" title="Wróć do celu z ustawień karty"
                  @click=${() => this.setTarget(undefined)}>✕</button>` : nothing}
      </div>
      ${this.places.map(p => html`
        <button type="button" class="place" @mousedown=${(e: Event) => e.preventDefault()}
                @click=${() => this.setTarget(p)}>
          ${p.name}${p.hint ? html` <span class="hint">${p.hint}</span>` : nothing}</button>`)}
      ${this.query.trim() && !this.places.length ? html`<div class="msg">Nie znaleziono przystanku</div>` : nothing}
    </div>`;
  }

  // Slightly below the polling interval: otherwise every other poll would hit the cache.
  private get maxAgeMs(): number { return this.refreshMs - 5000; }
  private get refreshMs(): number {
    return Math.max(DEFAULTS.minRefresh, this.config.refresh ?? DEFAULTS.refresh) * 1000;
  }

  // React to new Home Assistant state: re-read the entity, or notice that the zone moved.
  protected willUpdate(changed: PropertyValues): void {
    if (changed.has('preview') && this.showSearch) {
      const target = this.stored('to');
      this.chosenFrom = this.stored('from');
      this.updateOrigin();
      if (target !== this.chosen) this.applyTarget(target);
    }
    if (!changed.has('hass')) return;
    if (this.isRoute) this.updateOrigin();
    else if (this.config?.entity && changed.has('hass')) this.readEntity();
  }

  private readEntity(): void {
    const entityId = this.config.entity;
    if (!entityId) return;
    const st = (this.hass as { states?: Record<string, { state?: string; attributes?: Record<string, unknown> }> } | undefined)?.states?.[entityId];
    if (!st) { this.error = `Brak encji: ${entityId}`; return; }
    const data = displayFromEntity(st);
    if (data) { this.data = data; this.error = undefined; this.stale = false; }
  }

  // hass is replaced on every state change in the house, so only poll when the start really changed.
  private updateOrigin(): void {
    if (!this.hass || !this.isConnected) return;
    const zone = this.configuredFrom;
    let next = this.chosenFrom === undefined ? undefined : zonePosition(this.hass, this.chosenFrom);
    if (!next) {
      this.chosenFrom = undefined;   // nothing picked, or the picked zone no longer exists
      next = zonePosition(this.hass, zone);
    }
    if (!next) {
      this.origin = undefined;
      this.pollRequest++;
      this.data = undefined;
      this.error = `Brak strefy: ${zone}`;
      return;
    }
    if (this.origin?.latitude === next.latitude && this.origin.longitude === next.longitude) return;
    this.origin = next;
    this.data = undefined;
    this.error = undefined;
    void this.pollRoute();
  }

  private async pollRoute(): Promise<void> {
    if (!this.origin) return;
    const request = ++this.pollRequest;
    const origin = this.origin;
    const to = this.chosen ?? this.config.to ?? '';
    const radius = this.config.radius ?? DEFAULTS.radius;
    try {
      const [stops, routes] = await Promise.all([zditmApi.fetchStops(), zditmApi.fetchRoutes()]);
      const plan = planRoute(stops, routes.patterns, origin, radius, to);
      const results = await Promise.allSettled(plan.stops.map(s => zditmApi.fetchDisplay(s.number, this.maxAgeMs)));
      if (request !== this.pollRequest) return;
      this.targetName = plan.targetName;

      const boards = new Map<string, DisplayResponse>();
      let failure: PromiseRejectedResult | undefined;
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') boards.set(plan.stops[i].number, r.value);
        else failure = r;
      });
      if (failure && !boards.size) throw failure.reason;

      this.data = mergeBoards(plan, boards, new Date());
      this.notice = planMessage(plan, to, radius, this.showSearch);
      this.routesOld = routesStale(routes, Date.now());
      this.stale = failure !== undefined;
      this.error = undefined;
    } catch (e) {
      if (request === this.pollRequest) this.pollFailed(e);
    }
  }

  private pollFailed(e: unknown): void {
    if (this.data) { this.stale = true; }
    else { this.error = e instanceof Error ? e.message : 'Błąd pobierania danych'; }
  }

  private stop(): void {
    this.pollRequest++;
    if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
    this.stopFlip();
  }

  private async loadLines(): Promise<void> {
    if (this.lineIndex) return;
    try {
      const lines = await zditmApi.fetchLines();
      this.lineIndex = new Map(lines.map(l => [String(l.number), l]));
    } catch { /* fall back to heuristic classification */ }
  }

  private startFlip(): void {
    this.stopFlip();
    this.phase = 'clock';
    const tick = () => {
      const secs = this.phase === 'clock'
        ? (this.config.flip_clock_secs ?? DEFAULTS.flipClockSecs)
        : (this.config.flip_rel_secs ?? DEFAULTS.flipRelSecs);
      this.flipTimer = window.setTimeout(() => {
        this.phase = this.phase === 'clock' ? 'relative' : 'clock';
        tick();
      }, Math.max(1, secs) * 1000);
    };
    tick();
  }
  private stopFlip(): void {
    if (this.flipTimer) { clearTimeout(this.flipTimer); this.flipTimer = undefined; }
  }

  private async poll(): Promise<void> {
    const request = ++this.pollRequest;
    try {
      const data = await zditmApi.fetchDisplay(this.config.stop!, this.maxAgeMs);
      if (request !== this.pollRequest) return;
      this.data = data;
      this.error = undefined;
      this.stale = false;
    } catch (e) {
      if (request === this.pollRequest) this.pollFailed(e);
    }
  }

  private timeText(d: Departure, now: Date): string {
    return this.phase === 'clock' ? departureClock(d, now) : departureRelative(d, now);
  }

  render(): TemplateResult {
    if (this.error) return html`<ha-card>${this.renderSearch()}<div class="msg error">${this.error}</div></ha-card>`;
    if (!this.data) return html`<ha-card>${this.renderSearch()}<div class="msg">Ładowanie…</div></ha-card>`;

    const cfg = this.config;
    const tramLines = (cfg.tram_lines ?? DEFAULT_TRAM_LINES).map(String);
    const filtered = filterDepartures(this.data.departures, { lines: cfg.lines, directions: cfg.directions });
    const mode = cfg.mode ?? DEFAULTS.mode;
    const shown = selectDepartures(filtered, mode, cfg.count ?? DEFAULTS.count);
    // A fixed title would describe the configured destination, not the one picked on the card.
    // The "Dokąd" field already names the destination, so it needs no heading of its own.
    const title = (this.chosen === undefined ? cfg.title : undefined) ?? (this.showSearch ? '' : this.data.stop_name);
    const showHeader = cfg.show_header ?? DEFAULTS.show_header;
    const now = new Date();

    return html`
      <ha-card>
        ${this.renderSearch()}
        ${showHeader && (title || this.stale) ? html`<div class="head">
          <span class="stop">${title}</span>
          ${this.stale ? html`<span class="stale" title="Dane nieaktualne">⚠ nieaktualne</span>` : nothing}
        </div>` : nothing}
        ${this.data.message ? html`<div class="banner">${this.data.message}</div>` : nothing}
        ${this.routesOld ? html`<div class="old">⚠ trasy mogą być nieaktualne</div>` : nothing}
        ${this.notice ? html`<div class="msg">${this.notice}</div>` : shown.length === 0
          ? html`<div class="msg">${(cfg.lines?.length) ? 'Brak odjazdów wybranych linii w najbliższych godzinach' : 'Brak odjazdów w najbliższych godzinach'}</div>`
          : (mode === 'compact' ? this.renderCompact(shown, tramLines, now) : this.renderList(shown, tramLines, now))}
      </ha-card>`;
  }

  private badge(line: string, tramLines: string[], category?: LineCategory): TemplateResult {
    const cat = category ?? categorize(line, this.lineIndex?.get(String(line)), tramLines);
    return html`<span class="badge ${cat}">${line}</span>`;
  }

  private fromStop(d: Departure): TemplateResult | typeof nothing {
    if (d.from_stop === undefined) return nothing;
    return html`<div class="from">z: ${d.from_stop} · ${formatDistance(d.from_distance ?? 0)}</div>`;
  }

  private renderList(deps: Departure[], tramLines: string[], now: Date): TemplateResult {
    return html`<div class="list">
      ${deps.map(d => {
        const live = isLive(d);
        return html`<div class="row">
          ${this.badge(d.line_number, tramLines, d.category)}
          <div class="dir">${d.direction}${this.fromStop(d)}</div>
          <span class="when ${live ? 'live' : 'sched'}">${live ? html`<span class="dot"></span>` : nothing}${this.timeText(d, now)}</span>
        </div>`;
      })}
    </div>`;
  }

  private renderCompact(deps: Departure[], tramLines: string[], now: Date): TemplateResult {
    const [first, ...rest] = deps;
    const live = isLive(first);
    return html`<div class="compact">
      <div class="chead">${this.badge(first.line_number, tramLines, first.category)}<span class="dir">${first.direction}</span></div>
      <div class="big ${live ? 'live' : 'sched'}">${live ? html`<span class="dot"></span>` : nothing}${this.timeText(first, now)}</div>
      ${this.fromStop(first)}
      ${rest.length ? html`<div class="sub">potem: ${rest.map(d => html`<span>${d.from_stop === undefined ? nothing : html`${d.line_number} `}<strong>${this.timeText(d, now)}</strong></span>`)}</div>` : nothing}
    </div>`;
  }

  static styles = css`
    ha-card { padding: 12px 16px; }
    .head { display:flex; align-items:center; gap:8px; margin-bottom:8px; }
    .head .stop { font-weight:600; font-size:1.05rem; }
    .stale { margin-left:auto; font-size:.72rem; color: var(--warning-color, #e0a030); }
    .banner { font-size:.8rem; background: var(--secondary-background-color); border-radius:6px; padding:6px 8px; margin-bottom:8px; }
    .msg { padding:8px 0; color: var(--secondary-text-color); }
    .msg.error { color: var(--error-color, #db4437); }
    .row { display:flex; align-items:center; gap:12px; padding:7px 0; border-top:1px solid var(--divider-color); }
    .row:first-child { border-top:none; }
    .badge { min-width:34px; padding:2px 8px; border-radius:7px; color:#fff; font-weight:700; text-align:center; font-size:.9rem; }
    .badge.tram { background:#2e7d32; }
    .badge.bus { background:#1565c0; }
    .badge.fast { background:#c62828; }
    .badge.night { background:#37474f; }
    .badge.replacement { background:#f9a825; color:#1b1b1b; }
    .dir { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .search { margin-bottom:10px; }
    .field { position:relative; display:flex; align-items:center; margin-bottom:6px; }
    .lbl { flex:none; width:3.06rem; font-size:.85rem; color: var(--secondary-text-color); }
    .to, .from-zone { flex:1; min-width:0; height:40px; box-sizing:border-box; margin:0; padding:0 40px 0 12px;
          font:inherit; border-radius:8px; appearance:none; -webkit-appearance:none; text-overflow:ellipsis;
          border:1px solid var(--divider-color); background: var(--secondary-background-color); color: var(--primary-text-color); }
    .to:focus, .from-zone:focus { outline:none; border-color: var(--primary-color); }
    .icon { position:absolute; right:0; width:40px; height:40px; display:flex; align-items:center; justify-content:center;
            color: var(--secondary-text-color); pointer-events:none; }
    .icon.reset { pointer-events:auto; padding:0; }
    .reset, .place { font:inherit; color: var(--primary-text-color); background:none; border:none; cursor:pointer; }
    .place { display:block; width:calc(100% - 3.06rem); margin-left:3.06rem; text-align:left; padding:9px 12px; border-bottom:1px solid var(--divider-color); }
    .place:hover, .place:focus { background: var(--secondary-background-color); }
    .hint { font-size:.8rem; color: var(--secondary-text-color); }
    .from { overflow:hidden; text-overflow:ellipsis; font-size:.8rem; color: var(--secondary-text-color); }
    .old { font-size:.78rem; color: var(--warning-color, #e0a030); margin-bottom:6px; }
    .when { font-weight:600; text-align:right; white-space:nowrap; }
    .when.live { color: var(--success-color, #43a047); }
    .when.sched { color: var(--secondary-text-color); }
    .dot { display:inline-block; width:7px; height:7px; border-radius:50%; background: currentColor; margin-right:5px; animation:pulse 1.4s infinite; }
    @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.35} }
    .compact .chead { display:flex; align-items:center; gap:8px; margin-bottom:6px; }
    .compact .big { font-size:2.2rem; font-weight:700; line-height:1; }
    .compact .from { margin-top:6px; }
    .compact .sub { margin-top:8px; font-size:.85rem; color: var(--secondary-text-color); display:flex; gap:14px; }
  `;
}
