import type { Departure, DisplayResponse, RoutePattern, RoutesFile, Stop } from './types';
import { minutesUntil } from './format';

export interface Position { latitude: number; longitude: number; }
export interface LineKey { line: string; direction: string; }
export interface NearbyStop { number: string; name: string; distance: number; keys: LineKey[]; }
export type RouteStatus = 'ok' | 'no_target' | 'at_target' | 'no_stops' | 'no_lines';
export interface RoutePlan { status: RouteStatus; targetName: string; stops: NearbyStop[]; }

const TARGET_GROUP_M = 500;   // same-named posts further apart are a different place
const AT_TARGET_M = 150;
const MAX_STOPS = 10;         // keeps polling well below the 100 req/min API limit
const ROUTES_MAX_AGE_MS = 3 * 24 * 3600_000;

export function distanceM(a: Position, b: Position): number {
  const rad = Math.PI / 180;
  const x = (b.longitude - a.longitude) * rad * Math.cos(a.latitude * rad);
  const y = (b.latitude - a.latitude) * rad;
  return Math.hypot(x, y) * 6371000;
}

export function targetGroup(stops: Stop[], to: string): Stop[] {
  const picked = stops.find(s => s.number === to);
  if (!picked) return [];
  return stops.filter(s => s.name === picked.name && distanceM(s, picked) <= TARGET_GROUP_M);
}

const keyOf = (line: string, direction: string) => JSON.stringify([line, direction]);

// For every stop: which line+direction pairs always go on to the target. A pair with
// any trip that does not get there is left out, so nobody is sent the wrong way.
function directLines(patterns: RoutePattern[], origins: Set<string>, targets: Set<string>) {
  const result = new Map<string, Map<string, { key: LineKey; direct: boolean }>>();
  for (const [line, direction, seq] of patterns) {
    let lastTarget = -1;
    seq.forEach((s, i) => { if (targets.has(s)) lastTarget = i; });
    // The final stop is skipped: nothing departs from it.
    for (let i = 0; i < seq.length - 1; i++) {
      if (!origins.has(seq[i])) continue;
      const atStop = result.get(seq[i]) ?? new Map();
      result.set(seq[i], atStop);
      const k = keyOf(line, direction);
      const direct = i < lastTarget && (atStop.get(k)?.direct ?? true);
      atStop.set(k, { key: { line, direction }, direct });
    }
  }
  return result;
}

export function planRoute(
  stops: Stop[], patterns: RoutePattern[], origin: Position, radius: number, to: string,
): RoutePlan {
  const group = targetGroup(stops, to);
  if (!group.length) return { status: 'no_target', targetName: '', stops: [] };
  const targetName = group[0].name;
  if (group.some(s => distanceM(origin, s) <= AT_TARGET_M)) return { status: 'at_target', targetName, stops: [] };

  const targets = new Set(group.map(s => s.number));
  const nearby = stops
    .filter(s => !targets.has(s.number))
    .map(s => ({ number: s.number, name: s.name, distance: distanceM(origin, s) }))
    .filter(s => s.distance <= radius)
    .sort((a, b) => a.distance - b.distance);
  if (!nearby.length) return { status: 'no_stops', targetName, stops: [] };

  const lines = directLines(patterns, new Set(nearby.map(s => s.number)), targets);
  const taken = new Set<string>();
  const result: NearbyStop[] = [];
  for (const s of nearby) {
    const keys: LineKey[] = [];
    for (const [k, v] of lines.get(s.number) ?? []) {
      if (!v.direct || taken.has(k)) continue;
      taken.add(k);
      keys.push(v.key);
    }
    if (keys.length) result.push({ ...s, keys });
  }
  return { status: result.length ? 'ok' : 'no_lines', targetName, stops: result.slice(0, MAX_STOPS) };
}

export function mergeBoards(plan: RoutePlan, boards: Map<string, DisplayResponse>, now: Date): DisplayResponse {
  const departures: Departure[] = [];
  const messages = new Set<string>();
  for (const s of plan.stops) {
    const board = boards.get(s.number);
    if (!board) continue;
    if (board.message) messages.add(board.message);
    const wanted = new Set(s.keys.map(k => keyOf(k.line, k.direction)));
    for (const d of board.departures) {
      if (!wanted.has(keyOf(String(d.line_number), d.direction))) continue;
      departures.push({ ...d, from_stop: s.name, from_distance: s.distance });
    }
  }
  const order = (d: Departure) => minutesUntil(d, now) ?? Number.MAX_SAFE_INTEGER;
  departures.sort((a, b) => order(a) - order(b));
  return {
    stop_name: plan.targetName ? `Do: ${plan.targetName}` : '',
    stop_number: '',
    departures,
    message: messages.size ? [...messages].join(' · ') : null,
    updated_at: '',
  };
}

export function routesStale(file: RoutesFile, now: number): boolean {
  const generated = Date.parse(file.generated_at);
  return !(now - generated <= ROUTES_MAX_AGE_MS);
}

export function formatDistance(metres: number): string {
  return `${Math.round(metres / 10) * 10} m`;
}

// Why the plan has nothing to show; undefined when it does.
export function planMessage(plan: RoutePlan, to: string, radius: number, search = false): string | undefined {
  switch (plan.status) {
    case 'no_target': return to ? `Nie znaleziono celu: ${to}`
      : search ? 'Wpisz cel w polu „Dokąd?”' : 'Wybierz cel w ustawieniach karty';
    case 'at_target': return 'Jesteś już przy celu';
    case 'no_stops': return `Brak przystanków w promieniu ${radius} m`;
    case 'no_lines': return `Brak bezpośrednich połączeń do: ${plan.targetName}`;
    default: return undefined;
  }
}

// Coordinates of a Home Assistant zone, or undefined when it does not exist.
export function zonePosition(hass: unknown, zone: string): Position | undefined {
  const a = (hass as { states?: Record<string, { attributes?: Record<string, unknown> }> } | undefined)
    ?.states?.[zone]?.attributes;
  if (typeof a?.latitude !== 'number' || typeof a?.longitude !== 'number') return undefined;
  return { latitude: a.latitude, longitude: a.longitude };
}

export interface Place { number: string; name: string; hint?: string; }

// Lets people type "rodla" for "Rodła" (ł has no decomposed form, hence the extra replace).
const fold = (s: string) =>
  s.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

// Destinations matching the query: one entry per place instead of one per stop post.
export function searchPlaces(stops: Stop[], query: string, origin?: Position, limit = 8): Place[] {
  const q = fold(query);
  if (!q) return [];
  const places: Stop[] = [];
  for (const s of stops) {
    if (!fold(s.name).includes(q)) continue;
    if (!places.some(p => p.name === s.name && distanceM(p, s) <= TARGET_GROUP_M)) places.push(s);
  }
  const far = (s: Stop) => (origin ? distanceM(origin, s) : 0);
  const later = (s: Stop) => (fold(s.name).startsWith(q) ? 0 : 1);
  places.sort((a, b) => later(a) - later(b) || a.name.localeCompare(b.name, 'pl') || far(a) - far(b));
  return places.slice(0, limit).map(s => {
    const ambiguous = places.some(p => p !== s && p.name === s.name);
    const place: Place = { number: s.number, name: s.name };
    if (ambiguous && origin) place.hint = `${(far(s) / 1000).toFixed(1).replace('.', ',')} km`;
    return place;
  });
}

export interface Zone { id: string; name: string; }

export function listZones(hass: unknown): Zone[] {
  const states = (hass as { states?: Record<string, { attributes?: Record<string, unknown> }> } | undefined)?.states ?? {};
  return Object.keys(states)
    .filter(id => id.startsWith('zone.') && zonePosition(hass, id))
    .map(id => ({ id, name: String(states[id].attributes?.friendly_name ?? id) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
}
