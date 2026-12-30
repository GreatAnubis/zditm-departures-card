"""Condense the ZDiTM GTFS timetable into the small routes.json used by the card."""
import csv
import io
import json
import sys
import zipfile
from collections import defaultdict
from datetime import datetime, timezone

MIN_LINES = 50
MIN_PATTERNS = 200


def _rows(archive, name):
    with archive.open(name) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, 'utf-8-sig', newline=''))


def build(zip_file, generated_at):
    """Return unique [line, headsign, [stop numbers]] patterns from a GTFS zip."""
    with zipfile.ZipFile(zip_file) as archive:
        lines = {r['route_id']: r['route_short_name'] for r in _rows(archive, 'routes.txt')}
        trips = {t['trip_id']: (lines[t['route_id']], t['trip_headsign'])
                 for t in _rows(archive, 'trips.txt')}
        stops = defaultdict(list)
        for s in _rows(archive, 'stop_times.txt'):
            # 1 = passengers cannot board / alight here, so the vehicle only passes through.
            if s.get('pickup_type') == '1' or s.get('drop_off_type') == '1':
                continue
            stops[s['trip_id']].append((int(s['stop_sequence']), s['stop_id']))

    patterns = {(*trips[trip], tuple(stop for _, stop in sorted(seq)))
                for trip, seq in stops.items() if len(seq) > 1}
    return {
        'version': 1,
        'generated_at': generated_at,
        'patterns': [[line, headsign, list(seq)] for line, headsign, seq in sorted(patterns)],
    }


def validate(data):
    """Refuse to publish an obviously truncated timetable."""
    patterns = data['patterns']
    lines = {p[0] for p in patterns}
    if len(lines) < MIN_LINES or len(patterns) < MIN_PATTERNS:
        raise ValueError(f'Suspicious timetable: {len(lines)} lines, {len(patterns)} patterns')


def main(source, target):
    data = build(source, datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'))
    validate(data)
    with open(target, 'w', encoding='utf-8') as out:
        json.dump(data, out, ensure_ascii=False, separators=(',', ':'))
    print(f"{len(data['patterns'])} patterns, {len({p[0] for p in data['patterns']})} lines")


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
