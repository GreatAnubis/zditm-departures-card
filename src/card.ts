import { LitElement, html, css, nothing, type TemplateResult, type PropertyValues } from 'lit';
import { property, state } from 'lit/decorators.js';
import type { CardConfig, DisplayResponse, Departure, LineInfo, LineCategory } from './types';
import { DEFAULTS, DEFAULT_TRAM_LINES } from './types';
import { zditmApi } from './zditm-api';
import { filterDepartures, selectDepartures, isLive, departureClock, departureRelative, categorize, displayFromEntity } from './format';
import { planRoute, mergeBoards, routesStale, planMessage, zonePosition, formatDistance, type Position } from './routes';

export class ZditmDeparturesCard extends LitElement {
  @property({ attribute: false }) public hass?: unknown;
  @state() private config!: CardConfig;
  @state() private data?: DisplayResponse;
  @state() private error?: string;
  @state() private stale = false;
  @state() private phase: 'clock' | 'relative' = 'clock';
  @state() private lineIndex?: Map<string, LineInfo>;
  @state() private notice?: string;       // route mode: why there is nothing to list
  @state() private routesOld = false;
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
  private get refreshMs(): number {
    return Math.max(DEFAULTS.minRefresh, this.config.refresh ?? DEFAULTS.refresh) * 1000;
  }

  // React to new Home Assistant state: re-read the entity, or notice that the zone moved.
  protected willUpdate(changed: PropertyValues): void {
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
    const zone = this.config.from ?? DEFAULTS.from;
    const next = zonePosition(this.hass, zone);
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
    const to = this.config.to ?? '';
    const radius = this.config.radius ?? DEFAULTS.radius;
    try {
      const [stops, routes] = await Promise.all([zditmApi.fetchStops(), zditmApi.fetchRoutes()]);
      const plan = planRoute(stops, routes.patterns, origin, radius, to);
      // Slightly below the polling interval: otherwise every other poll would hit the cache.
      const results = await Promise.allSettled(plan.stops.map(s => zditmApi.fetchDisplay(s.number, this.refreshMs - 5000)));
      if (request !== this.pollRequest) return;

      const boards = new Map<string, DisplayResponse>();
      let failure: PromiseRejectedResult | undefined;
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') boards.set(plan.stops[i].number, r.value);
        else failure = r;
      });
      if (failure && !boards.size) throw failure.reason;

      this.data = mergeBoards(plan, boards, new Date());
      this.notice = planMessage(plan, to, radius);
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
      const data = await zditmApi.fetchDisplay(this.config.stop!, this.refreshMs);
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
    if (this.error) return html`<ha-card><div class="msg error">${this.error}</div></ha-card>`;
    if (!this.data) return html`<ha-card><div class="msg">Ładowanie…</div></ha-card>`;

    const cfg = this.config;
    const tramLines = (cfg.tram_lines ?? DEFAULT_TRAM_LINES).map(String);
    const filtered = filterDepartures(this.data.departures, { lines: cfg.lines, directions: cfg.directions });
    const mode = cfg.mode ?? DEFAULTS.mode;
    const shown = selectDepartures(filtered, mode, cfg.count ?? DEFAULTS.count);
    const title = cfg.title ?? this.data.stop_name;
    const showHeader = cfg.show_header ?? DEFAULTS.show_header;
    const now = new Date();

    return html`
      <ha-card>
        ${showHeader ? html`<div class="head">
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
