import io
import unittest
import zipfile

from build_routes import build, validate

ROUTES = 'route_id,route_short_name\nR7,7\n'
TRIPS = 'route_id,service_id,trip_id,trip_headsign\nR7,S,t1,Turkusowa\nR7,S,t2,Turkusowa\n'


def feed(stop_times, routes=ROUTES, trips=TRIPS):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as z:
        z.writestr('routes.txt', '\ufeff' + routes)
        z.writestr('trips.txt', trips)
        z.writestr('stop_times.txt',
                   'trip_id,stop_id,stop_sequence,pickup_type,drop_off_type\n' + stop_times)
    buf.seek(0)
    return buf


class BuildTest(unittest.TestCase):
    def test_merges_identical_trips_and_uses_public_line_number(self):
        data = build(feed('t1,A,1,0,0\nt1,B,2,0,0\nt2,A,1,0,0\nt2,B,2,3,3\n'), 'NOW')
        self.assertEqual(data, {'version': 1, 'generated_at': 'NOW',
                                'patterns': [['7', 'Turkusowa', ['A', 'B']]]})

    def test_orders_stops_numerically(self):
        data = build(feed('t1,C,10,0,0\nt1,A,1,0,0\nt1,B,2,0,0\n'), 'NOW')
        self.assertEqual(data['patterns'][0][2], ['A', 'B', 'C'])

    def test_skips_stops_without_boarding_or_alighting(self):
        data = build(feed('t1,A,1,0,0\nt1,X,2,1,1\nt1,Y,3,1,0\nt1,B,4,0,0\n'), 'NOW')
        self.assertEqual(data['patterns'][0][2], ['A', 'B'])

    def test_drops_trips_with_fewer_than_two_usable_stops(self):
        self.assertEqual(build(feed('t1,A,1,0,0\nt1,X,2,1,1\n'), 'NOW')['patterns'], [])

    def test_validate(self):
        with self.assertRaises(ValueError):
            validate({'patterns': [['7', 'T', ['A', 'B']]]})
        validate({'patterns': [[str(i % 60), str(i), ['A', 'B']] for i in range(300)]})


if __name__ == '__main__':
    unittest.main()
