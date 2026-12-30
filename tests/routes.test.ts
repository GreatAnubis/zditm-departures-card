import { describe, it, expect } from 'vitest';
import { distanceM, targetGroup, planRoute, mergeBoards, routesStale, searchPlaces } from '../src/routes';
import type { Departure, DisplayResponse, RoutePattern, Stop } from '../src/types';

// 0.001 degree of latitude is about 111 m.
const HOME = { latitude: 53.4, longitude: 14.5 };
let id = 0;
const stop = (number: string, name: string, dLat: number): Stop =>
  ({ id: ++id, number, name, latitude: HOME.latitude + dLat, longitude: HOME.longitude });

const NEAR = stop('A1', 'Bliski', 0.001);
const FAR = stop('B1', 'Dalszy', 0.002);
const OUT = stop('C1', 'Poza', 0.01);
const T1 = stop('T1', 'Arena', 0.05);
const T2 = stop('T2', 'Arena', 0.0503);
const OTHER_TOWN = stop('T9', 'Arena', 0.5);
const STOPS = [FAR, NEAR, OUT, T1, T2, OTHER_TOWN];

const plan = (patterns: RoutePattern[], stops = STOPS, radius = 300) =>
  planRoute(stops, patterns, HOME, radius, 'T1');
const dep = (line: string, direction: string, real: number | null, sched: string | null = null): Departure =>
  ({ line_number: line, direction, time_real: real, time_scheduled: sched });
const board = (departures: Departure[], message: string | null = null): DisplayResponse =>
  ({ stop_name: '', stop_number: '', updated_at: '', message, departures });

describe('distanceM / targetGroup', () => {
  it('measures metres', () => {
    expect(distanceM(HOME, NEAR)).toBeGreaterThan(105);
    expect(distanceM(HOME, NEAR)).toBeLessThan(115);
  });
  it('groups same-named posts nearby but not in another town', () => {
    expect(targetGroup(STOPS, 'T1').map(s => s.number)).toEqual(['T1', 'T2']);
    expect(targetGroup(STOPS, 'nope')).toEqual([]);
  });
});

describe('planRoute', () => {
  it('keeps only lines that reach the target after the stop', () => {
    const p = plan([
      ['7', 'Tam', ['A1', 'X', 'T2', 'Y']],
      ['7', 'Powrót', ['Y', 'T1', 'A1', 'X']],
      ['8', 'Obok', ['A1', 'X']],
    ]);
    expect(p.status).toBe('ok');
    expect(p.targetName).toBe('Arena');
    expect(p.stops).toHaveLength(1);
    expect(p.stops[0]).toMatchObject({ number: 'A1', name: 'Bliski', keys: [{ line: '7', direction: 'Tam' }] });
  });
  it('drops a line whose trips do not all reach the target', () => {
    expect(plan([['7', 'Tam', ['A1', 'T1']], ['7', 'Tam', ['A1', 'X']]]).status).toBe('no_lines');
  });
  it('drops a loop line that calls at the stop again after the target', () => {
    expect(plan([['7', 'Pętla', ['A1', 'T1', 'A1', 'X']]]).status).toBe('no_lines');
  });
  it('accepts a loop that merely terminates at the stop', () => {
    expect(plan([['7', 'Pętla', ['A1', 'T1', 'A1']]]).status).toBe('ok');
  });
  it('uses only the nearest stop for the same line and direction', () => {
    const p = plan([['7', 'Tam', ['B1', 'A1', 'T1']], ['75', 'Tam', ['B1', 'T1']]]);
    expect(p.stops.map(s => [s.number, s.keys.map(k => k.line)])).toEqual([['A1', ['7']], ['B1', ['75']]]);
  });
  it('limits polling to the 10 nearest stops', () => {
    const many = Array.from({ length: 15 }, (_, i) => stop(`N${i}`, `N${i}`, 0.0001 * (i + 1)));
    const p = plan(many.map((s, i): RoutePattern => [String(i), 'Tam', [s.number, 'T1']]), [...many, T1]);
    expect(p.stops.map(s => s.number)).toEqual(many.slice(0, 10).map(s => s.number));
  });
  it('reports why nothing can be shown', () => {
    expect(planRoute(STOPS, [], HOME, 300, 'nope').status).toBe('no_target');
    expect(plan([], [OUT, T1]).status).toBe('no_stops');
    expect(plan([]).status).toBe('no_lines');
    expect(plan([], [stop('T1', 'Arena', 0.001), NEAR]).status).toBe('at_target');
  });
});

describe('mergeBoards', () => {
  const p = plan([['7', 'Tam', ['A1', 'T1']], ['75', 'Tam', ['B1', 'T1']]]);
  it('keeps matching departures only, sorted, with their origin stop', () => {
    const out = mergeBoards(p, new Map([
      ['A1', board([dep('7', 'Tam', 9), dep('7', 'Powrót', 1), dep('75', 'Tam', 2)])],
      ['B1', board([dep('75', 'Tam', 4)])],
    ]), new Date(2026, 0, 1, 12, 0));
    expect(out.stop_name).toBe('Do: Arena');
    expect(out.departures.map(d => [d.line_number, d.time_real, d.from_stop]))
      .toEqual([['75', 4, 'Dalszy'], ['7', 9, 'Bliski']]);
    expect(Math.round(out.departures[1].from_distance!)).toBe(111);
  });
  it('sorts across midnight', () => {
    const out = mergeBoards(p, new Map([
      ['A1', board([dep('7', 'Tam', null, '00:10')])],
      ['B1', board([dep('75', 'Tam', null, '23:55')])],
    ]), new Date(2026, 0, 1, 23, 50));
    expect(out.departures.map(d => d.time_scheduled)).toEqual(['23:55', '00:10']);
  });
  it('joins distinct stop messages', () => {
    const out = mergeBoards(p, new Map([
      ['A1', board([], 'Objazd')], ['B1', board([], 'Objazd')],
    ]), new Date());
    expect(out.message).toBe('Objazd');
    expect(mergeBoards(p, new Map([['A1', board([])]]), new Date()).message).toBeNull();
  });
});

describe('routesStale', () => {
  const now = Date.parse('2026-12-30T12:00:00Z');
  const file = (generated_at: string) => ({ version: 1, generated_at, patterns: [] });
  it('flags files older than 3 days or with a bad date', () => {
    expect(routesStale(file('2026-12-28T12:00:00Z'), now)).toBe(false);
    expect(routesStale(file('2026-12-27T11:00:00Z'), now)).toBe(true);
    expect(routesStale(file('?'), now)).toBe(true);
  });
});

describe('searchPlaces', () => {
  const RODLA = stop('R1', 'Plac Rodła', 0.02);
  const list = [stop('X1', 'Nowy Plac', 0.03), RODLA, stop('R2', 'Plac Rodła', 0.0205), ...STOPS];
  it('ignores case and Polish letters and lists a place once', () => {
    expect(searchPlaces(list, ' RODLA ', HOME)).toEqual([{ number: 'R1', name: 'Plac Rodła' }]);
  });
  it('puts names starting with the query first and respects the limit', () => {
    expect(searchPlaces(list, 'plac', HOME).map(p => p.name)).toEqual(['Plac Rodła', 'Nowy Plac']);
    expect(searchPlaces(list, 'plac', HOME, 1)).toHaveLength(1);
    expect(searchPlaces(list, '  ', HOME)).toEqual([]);
  });
  it('tells same-named places apart by distance, nearest first', () => {
    const found = searchPlaces(list, 'arena', HOME);
    expect(found.map(p => p.number)).toEqual(['T1', 'T9']);
    expect(found.map(p => p.hint)).toEqual(['5,6 km', '55,6 km']);
  });
});
