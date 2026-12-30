import { describe, it, expect, vi, beforeEach } from 'vitest';

const api = vi.hoisted(() => ({
  fetchStops: vi.fn(), fetchRoutes: vi.fn(), fetchDisplay: vi.fn(), searchStops: vi.fn(),
}));
vi.mock('../src/zditm-api', () => ({ zditmApi: api }));

import { ZditmDeparturesCardEditor } from '../src/editor';
import type { CardConfig } from '../src/types';

if (!customElements.get('zditm-editor-route-test')) {
  customElements.define('zditm-editor-route-test', class extends ZditmDeparturesCardEditor {});
}
const T1 = { id: 3, number: 'T1', name: 'Arena', latitude: 53.45, longitude: 14.5 };
const flush = () => new Promise(r => setTimeout(r, 0));
const hass = { states: {
  'zone.home': { attributes: { latitude: 53.4, longitude: 14.5, friendly_name: 'Dom' } },
  'zone.praca': { attributes: { latitude: 53.41, longitude: 14.5, friendly_name: 'Praca' } },
} };

async function make(config: Partial<CardConfig>) {
  const el = document.createElement('zditm-editor-route-test') as ZditmDeparturesCardEditor;
  const events: CardConfig[] = [];
  el.addEventListener('config-changed', (e: any) => events.push(e.detail.config));
  el.hass = hass;
  el.setConfig({ type: 'x', ...config });
  document.body.appendChild(el);
  await flush(); await el.updateComplete;
  return { el, last: () => events[events.length - 1] };
}
async function choose(el: ZditmDeparturesCardEditor, selector: string, value: string) {
  const s = el.shadowRoot!.querySelector(selector) as HTMLSelectElement;
  s.value = value;
  s.dispatchEvent(new Event('change'));
  await flush(); await el.updateComplete;
}

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
  api.fetchStops.mockResolvedValue([{ id: 1, number: 'A1', name: 'Bliski', latitude: 53.401, longitude: 14.5 }, T1]);
  api.fetchRoutes.mockResolvedValue({ version: 1, generated_at: '', patterns: [['7', 'Tam', ['A1', 'T1']]] });
  api.fetchDisplay.mockResolvedValue({ departures: [] });
  api.searchStops.mockResolvedValue([]);
});

describe('editor: destination source', () => {
  it('switches to route mode with defaults and back without leftovers', async () => {
    const { el, last } = await make({ stop: 'A1' });
    await choose(el, '.source', 'route');
    expect(last()).toMatchObject({ to: '', from: 'zone.home', radius: 300 });
    expect(last().stop).toBeUndefined();
    await choose(el, '.source', 'stop');
    expect([last().to, last().from, last().radius]).toEqual([undefined, undefined, undefined]);
  });

  it('stores a stop picked from search or map as the destination', async () => {
    const { el, last } = await make({ to: '' });
    await (el as any).pickStop(T1);
    expect(last()).toMatchObject({ to: 'T1' });
    (el as any).selectStopFromMap({ number: 'A1', name: 'Bliski' });
    expect(last()).toMatchObject({ to: 'A1' });
    expect(last().stop).toBeUndefined();
  });

  it('offers zones and radii', async () => {
    const { el, last } = await make({ to: 'T1' });
    const names = [...el.shadowRoot!.querySelectorAll('.from option')].map(o => o.textContent);
    expect(names).toEqual(['Dom', 'Praca']);
    await choose(el, '.from', 'zone.praca');
    expect(last().from).toBe('zone.praca');
    await choose(el, '.radius', '500');
    expect(last().radius).toBe(500);
  });

  it('previews nearby stops with their direct lines', async () => {
    const { el } = await make({ to: 'T1' });
    const preview = () => el.shadowRoot!.querySelector('.preview')!.textContent!.replace(/\s+/g, ' ');
    expect(preview()).toContain('Do: Arena');
    expect(preview()).toContain('Bliski · 110 m: 7');
    await choose(el, '.radius', '100');
    expect(preview()).toContain('Brak przystanków w promieniu 100 m');
  });
});

it('loads the preview when hass arrives after the config', async () => {
  const el = document.createElement('zditm-editor-route-test') as ZditmDeparturesCardEditor;
  el.setConfig({ type: 'x', to: 'T1' });
  document.body.appendChild(el);
  await el.updateComplete;
  el.hass = hass;
  await el.updateComplete; await flush(); await el.updateComplete;
  expect(el.shadowRoot!.querySelector('.preview')!.textContent).toContain('Bliski');
});

it('previews an unquoted YAML number as the destination', async () => {
  api.fetchStops.mockResolvedValue([
    { id: 1, number: 'A1', name: 'Bliski', latitude: 53.401, longitude: 14.5 }, { ...T1, number: '37531' }]);
  api.fetchRoutes.mockResolvedValue({ version: 1, generated_at: '', patterns: [['7', 'Tam', ['A1', '37531']]] });
  const { el } = await make({ to: 37531 as any });
  expect(el.shadowRoot!.querySelector('.preview')!.textContent).toContain('Bliski');
});

it('lets the user hide the on-card destination field', async () => {
  const { el, last } = await make({ to: 'T1' });
  const box = el.shadowRoot!.querySelector('.search') as HTMLInputElement;
  expect(box.checked).toBe(true);
  box.checked = false;
  box.dispatchEvent(new Event('change'));
  expect(last().search).toBe(false);
});

it('says that the map picks the destination', async () => {
  const label = async (config: Partial<CardConfig>) =>
    (await make(config)).el.shadowRoot!.querySelector('.mapbtn')!.textContent;
  expect(await label({ to: 'T1' })).toContain('Wybierz cel na mapie');
  expect(await label({ stop: 'A1' })).toContain('Wybierz na mapie');
});
