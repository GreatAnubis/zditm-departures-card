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

beforeEach(() => {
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
    expect(text(el, '.stop')).toEqual(['Do: Arena Szczecin']);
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
    ['no destination chosen', { to: '' }, 'Wybierz cel'],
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
    expect(text(el, '.stop')).toEqual(['Do: Inny cel']);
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
