// API response types
export interface Departure {
  line_number: string;
  direction: string;
  time_real: number | null;   // minutes until departure (live); 0 = now
  time_scheduled: string | null; // "hh:mm" from timetable
  category?: LineCategory;    // optional: authoritative category from the HA integration entity
  from_stop?: string;         // route mode: name of the stop it leaves from
  from_distance?: number;     // route mode: metres from the starting point, straight line
}

export interface DisplayResponse {
  stop_name: string;
  stop_number: string;
  departures: Departure[];
  message: string | null;
  updated_at: string;
}

export interface Stop {
  id: number;
  number: string;
  name: string;
  latitude: number;
  longitude: number;
}

export interface LineInfo {
  number: string;
  vehicle_type: string;   // 'tram' | 'bus'
  type: string;           // 'day' | 'night'
  subtype: string;        // 'normal' | 'fast' | 'replacement'
}

// One distinct run of a line: [line number, direction, stop numbers in order].
export type RoutePattern = [string, string, string[]];

// Generated daily from GTFS by scripts/build_routes.py.
export interface RoutesFile {
  version: number;
  generated_at: string;
  patterns: RoutePattern[];
}

export type LineCategory = 'tram' | 'bus' | 'fast' | 'night' | 'replacement';

// Card configuration
export type CardMode = 'list' | 'compact';

export interface CardConfig {
  type: string;
  stop?: string;                // stop (post) number — used when reading directly from the API
  entity?: string;              // HA sensor entity_id — used when reading from the integration
  to?: string;                  // route mode: any stop number of the destination
  from?: string;                // route mode: HA zone to start from; default zone.home
  radius?: number;              // route mode: metres around the start; default 300
  search?: boolean;             // route mode: show the "Skąd" and "Dokąd?" fields on the card; default true
  title?: string;               // overrides stop_name from API
  lines?: (string | number)[];  // line filter; empty/absent = all
  directions?: string[];        // direction substring filter
  mode?: CardMode;              // default 'list'
  count?: number;               // list mode departures; default 3
  refresh?: number;             // seconds; default 30, clamped to >= 20
  show_header?: boolean;        // default true
  tram_lines?: (string | number)[]; // override tram classification
  flip_clock_secs?: number;     // seconds showing clock time (default 10)
  flip_rel_secs?: number;       // seconds showing "za X min" (default 5)
}

// Defaults / constants
export const DEFAULTS = {
  mode: 'list' as CardMode,
  count: 3,
  refresh: 30,
  minRefresh: 20,
  from: 'zone.home',
  radius: 300,
  show_header: true,
  flipClockSecs: 10,
  flipRelSecs: 5,
};

// Szczecin tram lines — verified against ZDiTM /api/v1/lines vehicle_type (2026-06-16).
// Overridable via config.tram_lines.
export const DEFAULT_TRAM_LINES = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'];
