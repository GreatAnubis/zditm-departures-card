import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const api = vi.hoisted(() => ({
  fetchStops: vi.fn(), fetchRoutes: vi.fn(), fetchDisplay: vi.fn(), fetchLines: vi.fn(),
}));
vi.mock('../src/zditm-api', () => ({ zditmApi: api }));

import { ZditmDeparturesCard } from '../src/card';
import type { CardConfig } from '../src/types';

if (!customElements.get('zditm-card-test')) {
  customElements.define('zditm-card-test', class extends ZditmDeparturesCard {});
}

const stop = (number: string, name: string, latitude: number) => ({ id: 1, number, name, latitude, longitude: 14.5 });
const STOPS = [
  stop('A1', 'Bliski', 53.401), stop('B1', 'Dalszy', 53.402),
  stop('T1', 'Arena Szczecin', 53.45), stop('U1', 'Inny cel', 53.46),
];
const routes = (patterns: unknown[], generated_at = new Date().toISOString()) => ({ version: 1, generated_at, patterns });
const ROUTES = [['7', 'Tam', ['A1', 'T1', 'U1']], ['75', 'Zawadzkiego', ['B1', 'T1']]];
const board = (line_number: string, direction: string, time_real: number) => ({
  stop_name: 'x', stop_number: 'x', message: null, updated_at: '',
  departures: [{ line_number, direction, time_real, time_scheduled: null }],
});
const BOARDS: Record<string, any> = { A1: board('7', 'Tam', 9), B1: board('75', 'Zawadzkiego', 4) };
const hass = (latitude = 53.4) => ({ states: { 'zone.home': { attributes: { latitude, longitude: 14.5 } } } });
const flush = () => new Promise(r => setTimeout(r, 0));

async function mount(config: Partial<CardConfig> = {}, h: unknown = hass()) {
  const el = document.createElement('zditm-card-test') as ZditmDeparturesCard;
  el.setConfig({ type: 'x', to: 'T1', ...config });
  if (h) el.hass = h;
  document.body.appendChild(el);
  await settle(el);
  return el;
}
async function settle(el: ZditmDeparturesCard) { await flush(); await flush(); await el.updateComplete; }
const text = (el: ZditmDeparturesCard, sel = 'ha-card') =>
  [...el.shadowRoot!.querySelectorAll(sel)].map(n => n.textContent!.replace(/\s+/g, ' ').trim());

const dest = (el: ZditmDeparturesCard) => (el.shadowRoot!.querySelector('input.to') as HTMLInputElement).value;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  api.fetchStops.mockResolvedValue(STOPS);
  api.fetchRoutes.mockResolvedValue(routes(ROUTES));
  api.fetchLines.mockResolvedValue([]);
  api.fetchDisplay.mockImplementation((n: string) => Promise.resolve(BOARDS[n]));
});
afterEach(() => { document.body.innerHTML = ''; });

describe('route mode', () => {
  it('lists departures from several stops with their origin', async () => {
    const el = await mount();
    expect(dest(el)).toBe('Arena Szczecin');
    expect(text(el, '.badge')).toEqual(['75', '7']);
    expect(text(el, '.from')).toEqual(['z: Dalszy · 220 m', 'z: Bliski · 110 m']);
  });

  it('waits for hass and does not refetch when unrelated state changes', async () => {
    const el = await mount({}, null);
    expect(api.fetchDisplay).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) { el.hass = hass(); await settle(el); }
    expect(api.fetchDisplay).toHaveBeenCalledTimes(2);
    expect(text(el, '.badge')).toEqual(['75', '7']);
  });

  it('recalculates when the zone moves', async () => {
    const el = await mount();
    el.hass = hass(53.3);
    await settle(el);
    expect(text(el)[0]).toContain('Brak przystanków w promieniu 300 m');
  });

  it.each([
    ['missing zone', { from: 'zone.xyz' }, 'Brak strefy: zone.xyz'],
    ['no stops', { radius: 50 }, 'Brak przystanków w promieniu 50 m'],
    ['no destination chosen', { to: '' }, 'Wpisz cel w polu „Dokąd”'],
    ['no destination, field hidden', { to: '', search: false }, 'Wybierz cel w ustawieniach karty'],
    ['unknown destination', { to: '999' }, 'Nie znaleziono celu: 999'],
  ])('explains: %s', async (_n, cfg, message) => {
    expect(text(await mount(cfg))[0]).toContain(message);
  });

  it('explains when there is no direct line, no departure, or the target is here', async () => {
    api.fetchRoutes.mockResolvedValue(routes([]));
    expect(text(await mount())[0]).toContain('Brak bezpośrednich połączeń do: Arena Szczecin');
    api.fetchRoutes.mockResolvedValue(routes(ROUTES));
    api.fetchDisplay.mockResolvedValue({ ...BOARDS.A1, departures: [] });
    expect(text(await mount())[0]).toContain('Brak odjazdów w najbliższych godzinach');
    expect(text(await mount({}, hass(53.4501)))[0]).toContain('Jesteś już przy celu');
  });

  it('shows the remaining stops when one board fails', async () => {
    api.fetchDisplay.mockImplementation((n: string) =>
      n === 'A1' ? Promise.reject(new Error('net')) : Promise.resolve(BOARDS[n]));
    const el = await mount();
    expect(text(el, '.badge')).toEqual(['75']);
    expect(text(el, '.stale')).toEqual(['⚠ nieaktualne']);
  });

  it('shows an error when every board or the routes file fails', async () => {
    api.fetchDisplay.mockRejectedValue(new Error('HTTP 500'));
    expect(text(await mount())[0]).toContain('HTTP 500');
    api.fetchRoutes.mockRejectedValue(new Error('Brak danych o trasach — spróbuj później'));
    expect(text(await mount())[0]).toContain('Brak danych o trasach');
  });

  it('warns about old routes even without a header', async () => {
    api.fetchRoutes.mockResolvedValue(routes(ROUTES, '2020-01-01T00:00:00Z'));
    expect(text(await mount({ show_header: false }))[0]).toContain('⚠ trasy mogą być nieaktualne');
  });

  it('ignores a slow answer for the previous destination', async () => {
    const el = await mount();
    let release!: (v: unknown) => void;
    api.fetchDisplay.mockImplementationOnce(() => new Promise(r => { release = r; }));
    el.setConfig({ type: 'x', to: 'T1' });
    await settle(el);
    el.setConfig({ type: 'x', to: 'U1' });
    await settle(el);
    release(BOARDS.A1);
    await settle(el);
    expect(dest(el)).toBe('Inny cel');
    expect(text(el, '.badge')).toEqual(['7']);
  });

  it('names the line of later departures in compact mode', async () => {
    const el = await mount({ mode: 'compact' });
    expect(text(el, '.from')).toEqual(['z: Dalszy · 220 m']);
    expect(text(el, '.sub')[0]).toMatch(/^potem: 7 /);
  });

  it('leaves stop mode as it was', async () => {
    const el = await mount({ to: undefined, stop: 'A1' });
    expect(text(el, '.badge')).toEqual(['7']);
    expect(text(el, '.from')).toEqual([]);
    expect(api.fetchRoutes).not.toHaveBeenCalled();
  });
});

describe('route mode refresh', () => {
  it('asks for boards younger than the polling interval, so every poll is fresh', async () => {
    await mount({ refresh: 30 });
    expect(api.fetchDisplay.mock.calls[0][1]).toBeLessThan(30000);
  });
});

describe('review regressions', () => {
  it('ignores a slow stop-mode answer after switching to a destination', async () => {
    let release!: (v: unknown) => void;
    api.fetchDisplay.mockImplementationOnce(() => new Promise(r => { release = r; }));
    const el = await mount({ to: undefined, stop: 'A1' });
    el.setConfig({ type: 'x', to: 'T1' });
    await settle(el);
    release(board('99', 'Gdzie indziej', 1));
    await settle(el);
    expect(text(el, '.badge')).toEqual(['75', '7']);
  });

  it('does not keep route departures when switching to a stop that fails', async () => {
    const el = await mount();
    api.fetchDisplay.mockRejectedValue(new Error('HTTP 500'));
    el.setConfig({ type: 'x', stop: 'A1' });
    await settle(el);
    expect(text(el)[0]).toContain('HTTP 500');
  });

  it('accepts an unquoted YAML number as the destination', async () => {
    api.fetchStops.mockResolvedValue(STOPS.map(s => s.number === 'T1' ? { ...s, number: '37531' } : s));
    api.fetchRoutes.mockResolvedValue(routes([['7', 'Tam', ['A1', '37531']]]));
    expect(text(await mount({ to: 37531 as any }), '.badge')).toEqual(['7']);
  });

  it('drops old departures when the zone moves and the next poll fails', async () => {
    const el = await mount();
    api.fetchDisplay.mockRejectedValue(new Error('HTTP 500'));
    el.hass = hass(53.4005);
    await settle(el);
    expect(text(el, '.badge')).toEqual([]);
    expect(text(el)[0]).toContain('HTTP 500');
  });

  it('replaces the missing-zone message once the zone is back', async () => {
    const el = await mount();
    el.hass = { states: {} };
    await settle(el);
    expect(text(el)[0]).toContain('Brak strefy: zone.home');
    api.fetchDisplay.mockRejectedValue(new Error('HTTP 500'));
    el.hass = hass();
    await settle(el);
    expect(text(el)[0]).toContain('HTTP 500');
  });
});

describe('"Dokąd?" field', () => {
  const field = (el: ZditmDeparturesCard) => el.shadowRoot!.querySelector('input.to') as HTMLInputElement | null;
  const results = (el: ZditmDeparturesCard) => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.place')];
  async function type(el: ZditmDeparturesCard, value: string) {
    const input = field(el)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle(el);
  }

  it('changes the destination from the card and remembers it on this device', async () => {
    const el = await mount({ title: 'Na mecz' });
    expect(text(el, '.stop')).toEqual(['Na mecz']);
    await type(el, 'inny');
    expect(results(el).map(r => r.textContent!.trim())).toEqual(['Inny cel']);
    results(el)[0].click();
    await settle(el);
    expect(dest(el)).toBe('Inny cel');
    expect(text(el, '.badge')).toEqual(['7']);
    expect(results(el)).toEqual([]);
    expect(text(el, '.stop')).toEqual([]);
    expect(dest(await mount({ title: 'Na mecz' }))).toBe('Inny cel');
  });

  it('returns to the configured destination', async () => {
    const el = await mount();
    await type(el, 'inny');
    results(el)[0].click();
    await settle(el);
    (el.shadowRoot!.querySelector('.reset') as HTMLElement).click();
    await settle(el);
    expect(dest(el)).toBe('Arena Szczecin');
    expect(el.shadowRoot!.querySelector('.reset')).toBeNull();
    expect(dest(await mount())).toBe('Arena Szczecin');
  });

  it('starts from an empty destination, picking the first hint with Enter', async () => {
    const el = await mount({ to: '' });
    await type(el, 'arena');
    field(el)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(el);
    expect(dest(el)).toBe('Arena Szczecin');
  });

  it('says when nothing matches and closes hints with Escape', async () => {
    const el = await mount();
    await type(el, 'qqq');
    expect(text(el)[0]).toContain('Nie znaleziono przystanku');
    field(el)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle(el);
    expect(text(el)[0]).not.toContain('Nie znaleziono przystanku');
  });

  it('stays available when departures cannot be loaded', async () => {
    api.fetchDisplay.mockRejectedValue(new Error('HTTP 500'));
    const el = await mount();
    expect(text(el)[0]).toContain('HTTP 500');
    expect(field(el)).toBeTruthy();
  });

  it('is absent when switched off and in stop mode', async () => {
    expect(field(await mount({ search: false }))).toBeNull();
    expect(field(await mount({ to: undefined, stop: 'A1' }))).toBeNull();
  });
});

it('shows no empty heading before a destination is chosen', async () => {
  expect(text(await mount({ to: '' }), '.head')).toEqual([]);
});

describe('settings preview', () => {
  const KEY = 'zditm-departures-card:to:zone.home:T1';
  async function mountPreview() {
    const el = document.createElement('zditm-card-test') as ZditmDeparturesCard;
    el.setConfig({ type: 'x', to: 'T1' });
    el.hass = hass();
    el.preview = true;
    document.body.appendChild(el);
    await settle(el);
    return el;
  }

  it('shows the configured destination, not the one remembered on this device', async () => {
    localStorage.setItem(KEY, 'U1');
    expect(dest(await mountPreview())).toBe('Arena Szczecin');
    expect(localStorage.getItem(KEY)).toBe('U1');
  });

  it('lets the field be tried without changing the remembered destination', async () => {
    localStorage.setItem(KEY, 'A1');
    const el = await mountPreview();
    const input = el.shadowRoot!.querySelector('input.to') as HTMLInputElement;
    input.value = 'inny';
    input.dispatchEvent(new Event('input'));
    await settle(el);
    (el.shadowRoot!.querySelector('.place') as HTMLElement).click();
    await settle(el);
    expect(dest(el)).toBe('Inny cel');
    expect(localStorage.getItem(KEY)).toBe('A1');
    (el.shadowRoot!.querySelector('.reset') as HTMLElement).click();
    await settle(el);
    expect(localStorage.getItem(KEY)).toBe('A1');
  });

  it('switches with dashboard edit mode and back', async () => {
    localStorage.setItem(KEY, 'U1');
    const el = await mount();
    expect(dest(el)).toBe('Inny cel');
    el.preview = true;
    await settle(el);
    expect(dest(el)).toBe('Arena Szczecin');
    el.preview = false;
    await settle(el);
    expect(dest(el)).toBe('Inny cel');
  });
});

describe('"Skąd" list', () => {
  const KEY = 'zditm-departures-card:from:zone.home:T1';
  const zone = (friendly_name: string, latitude: number) => ({ attributes: { friendly_name, latitude, longitude: 14.5 } });
  const zones = () => ({ states: { 'zone.work': zone('Praca', 53.4035), 'zone.home': zone('Dom', 53.4) } });
  const select = (el: ZditmDeparturesCard) => el.shadowRoot!.querySelector('select.from-zone') as HTMLSelectElement | null;
  async function pick(el: ZditmDeparturesCard, value: string) {
    select(el)!.value = value;
    select(el)!.dispatchEvent(new Event('change'));
    await settle(el);
  }

  it('offers all zones including home and starts from the configured one', async () => {
    const el = await mount({}, zones());
    expect([...select(el)!.options].map(o => o.textContent!.trim())).toEqual(['Dom', 'Praca']);
    expect(select(el)!.value).toBe('zone.home');
  });

  it('recalculates from the picked zone and remembers it on this device', async () => {
    const el = await mount({}, zones());
    await pick(el, 'zone.work');
    expect(text(el, '.from')).toEqual(['z: Dalszy · 170 m', 'z: Bliski · 280 m']);
    const again = await mount({}, zones());
    expect(select(again)!.value).toBe('zone.work');
    expect(text(again, '.from')[0]).toBe('z: Dalszy · 170 m');
  });

  it('keeps the chosen destination when the start changes, and the other way round', async () => {
    localStorage.setItem('zditm-departures-card:to:zone.home:T1', 'U1');
    const el = await mount({}, zones());
    await pick(el, 'zone.work');
    expect(dest(el)).toBe('Inny cel');
    (el.shadowRoot!.querySelector('.reset') as HTMLElement).click();
    await settle(el);
    expect(select(el)!.value).toBe('zone.work');
  });

  it('forgets the choice when the configured zone is picked again', async () => {
    const el = await mount({}, zones());
    await pick(el, 'zone.work');
    expect(localStorage.getItem(KEY)).toBe('zone.work');
    await pick(el, 'zone.home');
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(text(el, '.from')).toEqual(['z: Dalszy · 220 m', 'z: Bliski · 110 m']);
  });

  it('falls back to the configured zone when the remembered one was deleted', async () => {
    localStorage.setItem(KEY, 'zone.gone');
    const el = await mount({}, zones());
    expect(select(el)!.value).toBe('zone.home');
    expect(text(el, '.badge')).toEqual(['75', '7']);
  });

  it('ignores and preserves the remembered zone in a preview', async () => {
    localStorage.setItem(KEY, 'zone.work');
    const el = await mount({}, zones());
    el.preview = true;
    await settle(el);
    expect(select(el)!.value).toBe('zone.home');
    expect(text(el, '.from')[0]).toBe('z: Dalszy · 220 m');
    await pick(el, 'zone.work');
    await pick(el, 'zone.home');
    expect(localStorage.getItem(KEY)).toBe('zone.work');
    el.preview = false;
    await settle(el);
    expect(select(el)!.value).toBe('zone.work');
  });

  it('is absent with a single zone, when switched off and in stop mode', async () => {
    expect(select(await mount())).toBeNull();
    expect(select(await mount({ search: false }, zones()))).toBeNull();
    expect(select(await mount({ to: undefined, stop: 'A1' }, zones()))).toBeNull();
  });
});

describe('consistent fields', () => {
  const input = (el: ZditmDeparturesCard) => el.shadowRoot!.querySelector('input.to') as HTMLInputElement;

  it('labels both rows alike and drops the duplicate heading', async () => {
    const zone = (latitude: number) => ({ attributes: { latitude, longitude: 14.5 } });
    const el = await mount({}, { states: { 'zone.home': zone(53.4), 'zone.work': zone(53.41) } });
    expect(text(el, '.lbl')).toEqual(['Skąd', 'Dokąd']);
    expect(text(el, '.head')).toEqual([]);
  });

  it('keeps the heading when the fields are hidden', async () => {
    expect(text(await mount({ search: false }), '.stop')).toEqual(['Do: Arena Szczecin']);
  });

  it('still marks outdated data without a heading', async () => {
    api.fetchDisplay.mockImplementation((n: string) =>
      n === 'A1' ? Promise.reject(new Error('net')) : Promise.resolve(BOARDS[n]));
    expect(text(await mount(), '.stale')).toEqual(['⚠ nieaktualne']);
  });

  it('empties the field for typing and restores the destination when left', async () => {
    const el = await mount();
    input(el).focus();
    await settle(el);
    expect(input(el).value).toBe('');
    expect(input(el).placeholder).toBe('Arena Szczecin');
    input(el).value = 'inny';
    input(el).dispatchEvent(new Event('input'));
    await settle(el);
    input(el).blur();
    await settle(el);
    expect(dest(el)).toBe('Arena Szczecin');
    expect(text(el, '.place')).toEqual([]);
  });

  it('keeps hints open while moving to them with the keyboard', async () => {
    const el = await mount();
    input(el).focus();
    input(el).value = 'inny';
    input(el).dispatchEvent(new Event('input'));
    await settle(el);
    (el.shadowRoot!.querySelector('.place') as HTMLElement).focus();
    await settle(el);
    expect(text(el, '.place')).toEqual(['Inny cel']);
  });

  it('shows the picked name at once, before departures arrive', async () => {
    const el = await mount();
    input(el).value = 'inny';
    input(el).dispatchEvent(new Event('input'));
    await settle(el);
    api.fetchDisplay.mockImplementation(() => new Promise(() => {}));
    (el.shadowRoot!.querySelector('.place') as HTMLElement).click();
    await settle(el);
    expect(dest(el)).toBe('Inny cel');
  });
});

it('stop mode also gets fresh data on every poll', async () => {
  await mount({ to: undefined, stop: 'A1', refresh: 30 });
  expect(api.fetchDisplay).toHaveBeenLastCalledWith('A1', 25000);
  await mount({ to: undefined, stop: 'A1', refresh: 5 });   // clamped to 20 s
  expect(api.fetchDisplay).toHaveBeenLastCalledWith('A1', 15000);
});
