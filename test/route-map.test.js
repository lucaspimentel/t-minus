// The route map (core.js "route map"): shapes, trimming, the view and the drawn model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shapesQuery, decodePolyline, trimShapesDoc, pickPattern, projector, nearestOnPath, pointAtAlong, headingAtAlong, pathKey, trimPath, splitPath, isBusRoute, vehiclesOnStretch, pathHeading, zoomedOut, vehicleShown, ownVehicles, ZOOMED_OUT,
  fitView, viewLimits, areaRect, insideReach, wholeView, easeView, easeOut, nextFollowLevel, viewAt,
  VEHICLE_GLIDE_MS, VEHICLE_GLIDE_MAX_METERS, vehicleGlide, glideAt, viewShiftPx, FOLLOW_SPANS, zoomView, panView, routeMapModel, mapPoint, stopListStretch, encodePolyline, basemapLayers, basemapNames, rideLines, rideStopBoxes, nameBox, nameBoxAt, shieldWidth, shieldBox, mapObstacles, roadShields, highwayBox, highwayShields, stopsToShow, proxyRequestError, distanceMeters,
  placeLabel, PIN_BOX, PIN_LABEL_X, vehicleRouteLabel, ME_MIN, mapFits, firstFit, fitChoice, fitTap, sameView,
  TAP_SLOP_PX, DOUBLE_TAP_MS, DOUBLE_TAP_PX, TAP_ZOOM, TWO_FINGER_TAP_MS, doubleTap, twoFingerTap, wheelZoom,
  rideMarker, GPS_MAX_ACCURACY_METERS, RIDE_GPS_MAX_AGE_MS, RIDE_GPS_LINE_METERS, RIDE_GPS_VEHICLE_METERS, RIDE_GPS_HOLD_MS,
  vehicleLeftBoarding, RIDE_LEFT_METERS, VEHICLE_FRESH_SECONDS, rideFollow, rideFollowTarget, followAsk,
} from '../core.js';

// Encodes [{lat, lon}] the way the MBTA's shapes are (Google polyline, precision 5).
function encode(points) {
  let out = '', plat = 0, plon = 0;
  const one = v => { let x = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (x >= 0x20) { s += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>= 5; } return s + String.fromCharCode(x + 63); };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5), lon = Math.round(p.lon * 1e5);
    out += one(lat - plat) + one(lon - plon);
    plat = lat; plon = lon;
  }
  return out;
}
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

// A north-south line of 5 stops (~111 m apart), and the doc /route_patterns returns for it.
const LINE = [0, 1, 2, 3, 4].map(k => ({ id: `s${k}`, name: `Stop ${k}`, lat: Math.round((42.4 + k * 0.001) * 1e5) / 1e5, lon: -71.07 }));
function doc({ patterns = [{ id: 'p1', canonical: false, typicality: 1, stops: LINE.map(s => s.id) }], parent = {}, line = LINE } = {}) {
  return {
    data: patterns.map((p, k) => ({
      type: 'route_pattern', id: p.id, attributes: { canonical: p.canonical, typicality: p.typicality, sort_order: k },
      relationships: { representative_trip: { data: { type: 'trip', id: `t${p.id}` } } },
    })),
    included: [
      ...patterns.map(p => ({ type: 'trip', id: `t${p.id}`, relationships: { shape: { data: { type: 'shape', id: `sh${p.id}` } }, stops: { data: p.stops.map(id => ({ type: 'stop', id })) } } })),
      ...patterns.map(p => ({ type: 'shape', id: `sh${p.id}`, attributes: { polyline: encode(p.stops.map(id => line.find(s => s.id === id) ?? line[0])) } })),
      ...line.map(s => ({ type: 'stop', id: s.id, attributes: { name: s.name, latitude: s.lat + 1e-7, longitude: s.lon }, links: { self: 'x' }, relationships: { parent_station: { data: parent[s.id] ? { id: parent[s.id] } : null } } })),
    ],
  };
}

test('shapesQuery: route and direction only, and the proxy allows it', () => {
  const q = shapesQuery('132', 1);
  assert.deepEqual(Object.keys(q).filter(k => k.startsWith('filter')), ['filter[route]', 'filter[direction_id]']);
  assert.equal(q['filter[direction_id]'], '1');
  assert.equal(proxyRequestError('/route_patterns', Object.entries(q)), null);
  assert.equal(proxyRequestError('/route_patterns', [['filter[stop]', 'x']]), 'filter[stop] is not allowed');
});

test('decodePolyline: Google\'s sample and a round trip', () => {
  const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.equal(pts.length, 3);
  near(pts[0].lat, 38.5); near(pts[0].lon, -120.2); near(pts[1].lat, 40.7); near(pts[1].lon, -120.95); near(pts[2].lat, 43.252); near(pts[2].lon, -126.453);
  assert.deepEqual(decodePolyline(encode(LINE)).map(p => [p.lat, p.lon]), LINE.map(s => [s.lat, s.lon]));
  assert.deepEqual(decodePolyline(''), []);
});

test('trimShapesDoc: patterns with their stops, no included records', () => {
  const kept = trimShapesDoc(doc({ parent: { s0: 'place-x' } }));
  assert.deepEqual(Object.keys(kept), ['patterns', 'stops']);
  assert.deepEqual(Object.keys(kept.patterns[0]), ['id', 'canonical', 'typicality', 'sort', 'polyline', 'stops']);
  assert.deepEqual(kept.stops.s0, { name: 'Stop 0', lat: 42.4, lon: -71.07, parent: 'place-x' });
  assert.equal(kept.stops.s1.parent, null);
  assert.ok(JSON.stringify(kept).length < JSON.stringify(doc()).length);
  // A pattern without a shape is dropped.
  const d = doc(); d.included = d.included.filter(x => x.type !== 'shape');
  assert.deepEqual(trimShapesDoc(d).patterns, []);
  assert.deepEqual(trimShapesDoc(null), { patterns: [], stops: {} });
});

test('pickPattern: both stops in order; canonical, then typical; parent stations match', () => {
  const kept = trimShapesDoc(doc({
    patterns: [
      { id: 'short', canonical: false, typicality: 1, stops: ['s0', 's1', 's2'] },
      { id: 'odd', canonical: false, typicality: 3, stops: ['s0', 's1', 's2', 's3', 's4'] },
      { id: 'main', canonical: false, typicality: 1, stops: ['s0', 's1', 's2', 's3', 's4'] },
    ],
    parent: { s1: 'place-a', s3: 'place-b' },
  }));
  assert.deepEqual(pickPattern(kept, 's1', 's3'), { pattern: kept.patterns[2], from: 1, to: 3 });
  assert.equal(pickPattern(kept, 'place-a', 'place-b').pattern.id, 'main');
  assert.equal(pickPattern(kept, 's0', 's2').pattern.id, 'short'); // the first of the most typical
  assert.equal(pickPattern(kept, 's3', 's1'), null); // the wrong way
  assert.equal(pickPattern(kept, 's1', 'nope'), null);
  kept.patterns[1].canonical = true;
  assert.equal(pickPattern(kept, 's0', 's2').pattern.id, 'odd');
  // An atypical pattern alone serving both stops is still used.
  const only = trimShapesDoc(doc({ patterns: [{ id: 'odd', canonical: false, typicality: 4, stops: ['s0', 's4'] }] }));
  assert.equal(pickPattern(only, 's0', 's4').pattern.id, 'odd');
});

test('projector: meters east and south of the origin, matching distanceMeters', () => {
  const o = { lat: 42.36, lon: -71.06 };
  const p = projector(o.lat, o.lon);
  const ne = { lat: 42.36 + 1000 / 111_195, lon: -71.06 + 1000 / (111_195 * Math.cos(42.36 * Math.PI / 180)) };
  const q = p.toXY(ne);
  assert.ok(Math.abs(q.x - 1000) < 10 && Math.abs(q.y + 1000) < 10, JSON.stringify(q)); // north is up (y < 0)
  assert.ok(Math.abs(Math.hypot(q.x, q.y) / distanceMeters(o, ne) - 1) < 0.01);
  const back = p.toLatLon(q);
  near(back.lat, ne.lat); near(back.lon, ne.lon);
});

test('nearestOnPath and trimPath: projected ends, loops searched after the start', () => {
  const L = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  assert.deepEqual(nearestOnPath(L, { x: 50, y: 10 }), { index: 0, t: 0.5, point: { x: 50, y: 0 }, along: 50, meters: 10 });
  assert.equal(nearestOnPath(L, { x: 120, y: 50 }).along, 150);
  const t = trimPath(L, { x: 20, y: 5 }, { x: 105, y: 60 });
  assert.deepEqual(t.path, [{ x: 20, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }]);
  assert.deepEqual([t.from, t.to], [20, 160]);
  // A loop: out along y = 0 and back along y = 10; the drop-off near the start is on the way back.
  const loop = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 10 }, { x: 0, y: 10 }];
  const back = trimPath(loop, { x: 150, y: 1 }, { x: 10, y: 4 });
  assert.deepEqual(back.path.at(-1), { x: 10, y: 10 });
  assert.equal(back.to, 200 + 10 + 190);
  // The same segment, the drop-off first: no backward stretch.
  const same = trimPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], { x: 60, y: 0 }, { x: 30, y: 0 });
  assert.equal(same.from, same.to);
});

test('pointAtAlong: nearestOnPath\'s along, inverted, clamped to the path', () => {
  const L = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  assert.deepEqual(pointAtAlong(L, 0), { x: 0, y: 0 });
  assert.deepEqual(pointAtAlong(L, 50), { x: 50, y: 0 }); // mid-segment
  assert.deepEqual(pointAtAlong(L, 100), { x: 100, y: 0 }); // the corner, a segment's end
  assert.deepEqual(pointAtAlong(L, 150), { x: 100, y: 50 });
  assert.deepEqual(pointAtAlong(L, 1000), { x: 100, y: 100 }); // past the end: the last point
  assert.deepEqual(pointAtAlong(L, -20), { x: 0, y: 0 });
  // A duplicate point has no meters of its own.
  assert.deepEqual(pointAtAlong([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 0 }], 50), { x: 50, y: 0 });
  assert.deepEqual(pointAtAlong([{ x: 7, y: 8 }], 10), { x: 7, y: 8 });
  assert.equal(pointAtAlong([], 0), null);
  assert.equal(pointAtAlong(null, 0), null);
  // The inverse of nearestOnPath's along.
  near(pointAtAlong(L, nearestOnPath(L, { x: 110, y: 40 }).along).y, 40);
});

test('vehicleGlide: forward moves glide along the route; the rest snap (2026-11-21)', () => {
  const path = NORTH; // x = 0, y = -2000: north, so `up` is along it
  const to = up(300);
  assert.equal(VEHICLE_GLIDE_MS, 2000);
  assert.equal(VEHICLE_GLIDE_MAX_METERS, 1000);
  const g = vehicleGlide({ prev: up(100), fromAlong: 100, to, along: 300, path, nowMs: 5000 });
  assert.equal(g.path, path);
  assert.deepEqual([g.fromAlong, g.toAlong], [100, 300]);
  assert.deepEqual(glideAt(g, 5000), { x: 0, y: -100, along: 100, done: false }); // drawn where it was
  assert.deepEqual(g.to, { x: 0, y: -300 });
  assert.equal(g.startedAt, 5000);
  assert.equal(vehicleGlide({ prev: up(100), fromAlong: 100, to, along: 300, path }).startedAt, 0); // 0 by default
  // No previous drawing: a first appearance, a new widget.
  assert.equal(vehicleGlide({ prev: null, fromAlong: 100, to, along: 300, path }), null);
  // The progress kept with the drawing is where it glides from, not the point (which a route that
  // passes it twice would place wrongly).
  assert.equal(vehicleGlide({ prev: { x: 5, y: 5 }, fromAlong: 100, to, along: 300, path }).fromAlong, 100);
  // Backwards, even 1 m; an unchanged target.
  assert.equal(vehicleGlide({ prev: up(301), fromAlong: 301, to, along: 300, path }), null);
  assert.equal(vehicleGlide({ prev: up(300), fromAlong: 300, to: up(300), along: 300, path }), null);
  // The maximum: 1000 m glides, 0.01 m more snaps.
  assert.equal(vehicleGlide({ prev: up(0), fromAlong: 0, to: up(1000), along: 1000, path }).toAlong, 1000);
  assert.equal(vehicleGlide({ prev: up(0), fromAlong: 0, to: up(1000.01), along: 1000.01, path }), null);
  // Nothing to glide on: a path too short, no progress, no finite point.
  assert.equal(vehicleGlide({ prev: up(100), fromAlong: 100, to, along: 300, path: [{ x: 0, y: 0 }] }), null);
  assert.equal(vehicleGlide({ prev: up(100), fromAlong: 100, to, along: 300, path: null }), null);
  assert.equal(vehicleGlide({ prev: up(100), fromAlong: NaN, to, along: 300, path }), null);
  assert.equal(vehicleGlide({ prev: up(100), fromAlong: 100, to, along: NaN, path }), null);
  assert.equal(vehicleGlide({ prev: up(100), fromAlong: 100, to: { x: NaN, y: 0 }, along: 300, path }), null);
  assert.equal(vehicleGlide({ prev: up(100), fromAlong: 100, to, along: 300, path, maxMeters: 10 }), null);
});

test('vehicleGlide: the drawn progress on a route that passes a point twice (a loop, out and back)', () => {
  // Out to x = 100 and back on the same road: along 150 is 50 m from the far end, the same point
  // the outbound passes at along 50.
  const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }];
  const drawn = { x: 50, y: 0 };
  near(nearestOnPath(path, drawn).along, 50); // the point alone: the outbound's pass
  // Drawn at 150, returning westward: 30 m on is 180.
  const g = vehicleGlide({ prev: drawn, fromAlong: 150, to: { x: 20, y: 0 }, along: 180, path });
  assert.deepEqual([g.fromAlong, g.toAlong], [150, 180]);
  near(glideAt(g, 0).x, 50); // drawn on the westward pass, x = 50 at 150 m along
  // The answer behind it on the same road (120 is x = 80): backwards, a snap, not a glide the other way.
  assert.equal(vehicleGlide({ prev: drawn, fromAlong: 150, to: { x: 80, y: 0 }, along: 120, path }), null);
});

test('glideAt: the from point, along the route, the target at the end', () => {
  const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]; // a bent route
  const g = { path, fromAlong: 0, toAlong: 200, to: { x: 100, y: 100 }, startedAt: 1000 };
  assert.deepEqual(glideAt(g, 1000), { x: 0, y: 0, along: 0, done: false });
  assert.deepEqual(glideAt(g, 0), { x: 0, y: 0, along: 0, done: false }); // before its start: clamped
  assert.deepEqual(glideAt(g, 1000 + VEHICLE_GLIDE_MS), { x: 100, y: 100, along: 200, done: true });
  assert.deepEqual(glideAt(g, 1000 + VEHICLE_GLIDE_MS * 2), { x: 100, y: 100, along: 200, done: true }); // past the end: the target
  // Halfway (eased): 175 m along the route, 75 m past the corner, not on the chord.
  const half = glideAt(g, 1000 + VEHICLE_GLIDE_MS / 2);
  assert.equal(half.done, false);
  near(half.along, 175); // where the pin points from (headingAtAlong)
  near(half.x, 100); near(half.y, 75);
  assert.ok(nearestOnPath(path, half).meters < 1e-9);
  // The distance from the start grows with the eased fraction.
  const tenth = glideAt(g, 1000 + VEHICLE_GLIDE_MS / 10);
  near(tenth.y, 0);
  assert.ok(tenth.x > 0 && tenth.x < half.x);
  const quarter = glideAt(g, 1000 + VEHICLE_GLIDE_MS / 4);
  near(quarter.x, 100); near(quarter.y, 15.625); // 115.625 m: 15.625 m past the corner
});

test('headingAtAlong: the route\'s direction where the glide draws it, turning at the corner', () => {
  const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  near(headingAtAlong(path, 50), 0); // east along the first segment
  near(headingAtAlong(path, 99), 0);
  near(headingAtAlong(path, 100), 90); // at the corner: the segment on from it
  near(headingAtAlong(path, 150), 90);
  near(headingAtAlong(path, 0), 0);
  assert.equal(headingAtAlong(path, 200), null); // the end: nothing to point along, the answer's heading
  assert.equal(headingAtAlong([{ x: 0, y: 0 }], 0), null);
  assert.equal(headingAtAlong(null, 0), null);
  assert.equal(headingAtAlong(path, NaN), null);
  // A duplicate point has no direction of its own.
  near(headingAtAlong([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: -100 }], 0), -90);
  // pathHeading at the segment of the point the glide passes.
  near(headingAtAlong(path, 50), pathHeading(path, 0));
  near(headingAtAlong(path, 150), pathHeading(path, 1));
});

test('pathKey: the whole route shape across answers; a changed bend, stretch or origin differs', () => {
  const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  assert.equal(pathKey(path), pathKey(path.map(p => ({ ...p })))); // decoded again: the same
  assert.equal(pathKey(path), pathKey(path.map(p => ({ x: p.x + 0.01, y: p.y })))); // 0.1 m: the same
  assert.notEqual(pathKey(path), pathKey(path.slice(0, 2))); // a shorter stretch
  assert.notEqual(pathKey(path), pathKey([...path, { x: 100, y: 200 }])); // a longer one
  assert.notEqual(pathKey(path), pathKey(path.map(p => ({ x: p.x + 2, y: p.y })))); // another origin
  // A moved bend: the same point count and the same ends, not the same route.
  assert.notEqual(pathKey(path), pathKey([{ x: 0, y: 0 }, { x: 100, y: 30 }, { x: 100, y: 100 }]));
  assert.equal(pathKey(null), '');
  assert.equal(pathKey([]), '');
  assert.equal(pathKey([{ x: 1, y: 2 }]), ''); // a point: no route to sit on
});

test('vehiclesOnStretch: fresh, on the path, between the stops', () => {
  const proj = projector(42.4, -71.07);
  const path = [proj.toXY({ lat: 42.4, lon: -71.07 }), proj.toXY({ lat: 42.41, lon: -71.07 })]; // ~1112 m north
  const now = 1_000_000;
  const v = (id, lat, lon, age = 0) => ({ id, tripId: `t${id}`, lat, lon, updatedAt: now - age });
  const got = vehiclesOnStretch([
    v('in', 42.405, -71.07), v('before', 42.39, -71.07), v('after', 42.42, -71.07),
    v('off', 42.405, -71.06), v('stale', 42.405, -71.07, 91_000), v('fresh', 42.402, -71.0701, 89_000),
  ], path, 100, 1000, proj, now);
  assert.deepEqual(got.map(x => x.id), ['in', 'fresh']);
  assert.ok(Math.abs(got[0].point.x) < 1e-6);
  assert.deepEqual(vehiclesOnStretch(undefined, path, 0, 1, proj, now), []);
  near(got[0].heading, -90); // north: up on the map
  // Each carries its measure along the path (the vehicles' glide, 2026-11-21).
  for (const x of got) near(x.along, nearestOnPath(path, x.point).along);
  near(got[0].along, 556, 1); // 0.005° north of the start
});

test('pathHeading: the travel direction at a segment, skipping zero-length ones', () => {
  const path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  near(pathHeading(path, 0), 0); // east
  near(pathHeading(path, 1), 90); // the empty segment: the next one, south
  near(pathHeading(path, 3), 180); // west
  near(pathHeading(path, 4), 180); // the last point: the segment before
  near(pathHeading([{ x: 5, y: 5 }, { x: 5, y: 5 }], 0), 0); // no length anywhere
});

test('ownVehicles: per leg the ride\'s vehicle only; none on finished legs, without a trip or a position', () => {
  const v = tripId => ({ id: `v-${tripId}`, tripId });
  const all = [[v('b1'), v('b2')], [v('o1'), v('o2'), v('o3')]];
  assert.deepEqual(ownVehicles(all, ['b1', 'o2']), [[v('b1')], [v('o2')]]);
  assert.deepEqual(ownVehicles(all, ['b1', 'o2'], 1), [[], [v('o2')]]);
  assert.deepEqual(ownVehicles(all, ['b1', 'o2'], 2), [[], []]);
  assert.deepEqual(ownVehicles(all, [null, 'o9']), [[], []]);
  assert.deepEqual(ownVehicles(undefined, ['b1', 'o2']), [[], []]);
});

test('zoomedOut and vehicleShown: past 1.5x the fit, your ride\'s vehicle only', () => {
  const fit = { x: 0, y: 0, w: 1000, h: 2000 };
  assert.equal(ZOOMED_OUT, 1.5);
  assert.equal(zoomedOut({ ...fit, w: 1500 }, fit), false);
  assert.equal(zoomedOut({ ...fit, w: 1501 }, fit), true);
  assert.equal(zoomedOut({ ...fit, w: 400 }, fit), false);
  assert.equal(zoomedOut(null, fit), false);
  assert.equal(vehicleShown({ mine: false }, false), true);
  assert.equal(vehicleShown({ mine: false }, true), false);
  assert.equal(vehicleShown({ mine: true }, true), true);
});

test('fitView, zoomView and panView', () => {
  const v = fitView([{ x: 0, y: 0 }, { x: 1000, y: 500 }], { pad: 0, aspect: 1 });
  assert.deepEqual(v, { x: 0, y: -250, w: 1000, h: 1000 });
  assert.deepEqual(fitView([{ x: 0, y: 0 }], { minSpan: 400, aspect: 2 }), { x: -400, y: -200, w: 800, h: 400 });
  assert.equal(fitView([], { minSpan: 400 }).w, 400);
  const lim = viewLimits(v);
  // Zooming about a point keeps it in place.
  const z = zoomView(v, 2, 250, 0, lim);
  assert.equal(z.w, 500); assert.equal(z.h, 500);
  near((250 - z.x) / z.w, (250 - v.x) / v.w);
  // Clamped: no closer than 150 m, no wider than twice the fit.
  assert.equal(zoomView(v, 100, 0, 0, lim).w, 150);
  assert.equal(zoomView(v, 0.01, 0, 0, lim).w, 2000);
  // Panning moves the view, and the center stays within the bounds.
  assert.deepEqual(panView(v, 100, -50, lim), { x: 100, y: -300, w: 1000, h: 1000 });
  const far = panView(v, 1e6, 0, lim);
  assert.equal(far.x + far.w / 2, lim.bounds.x + lim.bounds.w);
});

test('taps and the wheel on the route maps (2026-11-13)', () => {
  assert.deepEqual([TAP_SLOP_PX, DOUBLE_TAP_MS, DOUBLE_TAP_PX, TAP_ZOOM, TWO_FINGER_TAP_MS], [6, 250, 30, 2, 500]);
  const a = { t: 1000, x: 100, y: 100 };
  assert.equal(doubleTap(null, a), false);
  assert.equal(doubleTap(a, { t: 1200, x: 110, y: 120 }), true);
  assert.equal(doubleTap(a, { t: 1251, x: 100, y: 100 }), false); // too late
  assert.equal(doubleTap(a, { t: 1100, x: 131, y: 100 }), false); // too far
  assert.equal(twoFingerTap({ pointers: 2, moved: 0, ms: 200 }), true);
  assert.equal(twoFingerTap({ pointers: 1, moved: 0, ms: 200 }), false);
  assert.equal(twoFingerTap({ pointers: 3, moved: 0, ms: 200 }), false);
  assert.equal(twoFingerTap({ pointers: 2, moved: 6, ms: 200 }), false);
  assert.equal(twoFingerTap({ pointers: 2, moved: 0, ms: 501 }), false);
  // Twice in about the point, which keeps its place; clamped at 150 m and twice the fit.
  const v = { x: 0, y: 0, w: 1000, h: 500 };
  const lim = viewLimits(v);
  const tz = (view, f, at, l) => zoomView(view, f, at.x, at.y, l); // a tap's zoom
  const z = tz(v, TAP_ZOOM, { x: 250, y: 100 }, lim);
  assert.equal(z.w, 500); assert.equal(z.h, 250);
  near((250 - z.x) / z.w, 0.25); near((100 - z.y) / z.h, 0.2);
  assert.equal(tz(v, 1 / TAP_ZOOM, { x: 500, y: 250 }, lim).w, 2000);
  assert.equal(tz({ x: 0, y: 0, w: 2000, h: 1000 }, 1 / TAP_ZOOM, { x: 500, y: 250 }, lim).w, 2000);
  assert.equal(tz({ x: 0, y: 0, w: 200, h: 100 }, TAP_ZOOM, { x: 100, y: 50 }, lim).w, 150);
  // With the base map's bound: inside it.
  const area = viewLimits(v, { area: { x: -5000, y: -5000, w: 10000, h: 10000 }, aspect: 2 });
  const o = tz({ x: 3000, y: 0, w: 2000, h: 1000 }, 1 / TAP_ZOOM, { x: 4900, y: 500 }, area);
  assert.ok(o.x >= area.bounds.x && o.x + o.w <= area.bounds.x + area.bounds.w);
  // The wheel: plain zooms the sheet in steps and leaves the main map's page alone; ctrl zooms
  // both, following the delta.
  assert.equal(wheelZoom({ deltaY: -100, ctrlKey: false, plain: false }), null);
  assert.equal(wheelZoom({ deltaY: -3, ctrlKey: false, plain: true }), 1.25);
  assert.equal(wheelZoom({ deltaY: 3, ctrlKey: false, plain: true }), 0.8);
  assert.equal(wheelZoom({ deltaY: 0, ctrlKey: false, plain: true }), 1);
  assert.equal(wheelZoom({ deltaY: -100, ctrlKey: true, plain: false }), 1.25);
  assert.equal(wheelZoom({ deltaY: 100, ctrlKey: true, plain: true }), 0.8);
  const f = wheelZoom({ deltaY: 5, ctrlKey: true, plain: false });
  assert.ok(f > 0.9 && f < 1);
});

test('viewLimits with the base map\'s area; areaRect; easeView', () => {
  const proj = projector(42.36, -71.06);
  // The commuter rail box (Wickford Junction to Newburyport, Fitchburg to Kingston), 2 km more.
  const area = areaRect([-71.8, 41.58, -70.62, 42.8], proj);
  near(area.w, 100_950, 1500); near(area.h, 139_650, 1500);
  const nw = proj.toXY({ lat: 42.8, lon: -71.8 });
  near(area.x, nw.x - 2000); near(area.y, nw.y - 2000);
  near(areaRect([-71.8, 41.58, -70.62, 42.8], proj, 5000).w, area.w + 6000);
  assert.equal(areaRect(null, proj), null);
  assert.equal(areaRect([1, 2, 3], proj), null);
  assert.equal(areaRect([1, 2, 3, NaN], proj), null);
  // A 2 km trip: pan until the view's edge meets the area's; zoom out until all of it shows.
  const fit = { x: -1000, y: -1000, w: 2000, h: 3000 };
  const lim = viewLimits(fit, { area, aspect: 2 / 3 });
  assert.deepEqual(lim.bounds, area);
  assert.equal(lim.edges, true);
  assert.equal(lim.maxSpan, area.w); // this portrait map: the width decides
  assert.equal(viewLimits(fit, { area, aspect: 2 }).maxSpan, area.h * 2); // landscape: the height
  const out = zoomView(fit, 1e-6, 0, 0, lim);
  near(out.w, area.w); assert.ok(out.h >= area.h);
  near(out.x, area.x); near(out.y + out.h / 2, area.y + area.h / 2); // the long axis centered
  const north = panView(fit, 0, -1e9, lim);
  near(north.y, area.y); // the edge, not the center
  const east = panView(fit, 1e9, 0, lim);
  near(east.x + east.w, area.x + area.w);
  // Without the area: today's limits (the center within 3x the fit); a trip larger than the
  // area: the bound is the two united.
  assert.deepEqual(viewLimits(fit), { minSpan: 150, maxSpan: 4000, bounds: { x: -3000, y: -4000, w: 6000, h: 9000 } });
  const huge = { x: -2e5, y: -2e5, w: 4e5, h: 4e5 };
  const hl = viewLimits(huge, { area, aspect: 1 });
  assert.deepEqual(hl.bounds, { x: Math.min(-2e5, area.x), y: Math.min(-2e5, area.y), w: Math.max(2e5, area.x + area.w) - Math.min(-2e5, area.x), h: Math.max(2e5, area.y + area.h) - Math.min(-2e5, area.y) });
  assert.ok(hl.maxSpan >= 4e5);
});

test('easeOut: cubic out, clamped; easeView unchanged (the vehicles\' glide and the fit\'s ease)', () => {
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.equal(easeOut(-0.5), 0);
  assert.equal(easeOut(2), 1);
  near(easeOut(0.5), 0.875); // 1 - 0.5 ** 3
  const from = { x: 0, y: 0, w: 100, h: 50 }, to = { x: 50, y: -25, w: 200, h: 150 };
  assert.deepEqual(easeView(from, to, 0), from);
  assert.deepEqual(easeView(from, to, 1), to);
  const mid = easeView(from, to, 0.5);
  near(mid.x, 43.75); near(mid.y, -21.875); near(mid.w, 187.5); near(mid.h, 137.5);
});

test('wholeView: fully zoomed out, centered on the bound; insideReach', () => {
  const lim = { minSpan: 150, maxSpan: 100_000, bounds: { x: -50_000, y: -70_000, w: 100_000, h: 140_000 }, edges: true };
  assert.deepEqual(wholeView(lim, 100 / 175), { x: -50_000, y: -87_500, w: 100_000, h: 175_000 }); // portrait: taller than the bound, centered
  const land = { ...lim, maxSpan: 280_000 };
  assert.deepEqual(wholeView(land, 2), { x: -140_000, y: -70_000, w: 280_000, h: 140_000 });
  const reach = [-71.8, 41.58, -70.62, 42.8];
  assert.equal(insideReach(reach, { lat: 42.36, lon: -71.06 }), true);
  assert.equal(insideReach(reach, { lat: 42.8 + 1500 / 111_320, lon: -71.06 }), true); // within 2 km past
  assert.equal(insideReach(reach, { lat: 42.8 + 2500 / 111_320, lon: -71.06 }), false);
  assert.equal(insideReach(reach, { lat: 40.71, lon: -74.0 }), false); // New York
  assert.equal(insideReach(reach, null), false);
  assert.equal(insideReach(null, { lat: 40.71, lon: -74.0 }), true); // no base map: no bound
});

test('routeMapModel: legs from shapes, transfer and end walks, fallbacks, faded legs, vehicles', () => {
  const bus = trimShapesDoc(doc({ patterns: [{ id: 'b', canonical: false, typicality: 1, stops: ['s0', 's1', 's2'] }] }));
  // The train starts 300 m east of the bus's last stop.
  const train = [{ id: 'r0', name: 'Station', lat: 42.402, lon: -71.0663 }, { id: 'r1', name: 'Mid', lat: 42.405, lon: -71.0663 }, { id: 'r2', name: 'End', lat: 42.41, lon: -71.0663 }];
  const legs = [
    { route: '132', direction_id: 1, stop: 's0', alight: 's2', color: 'FFC72C', label: 'Bus 132' },
    { route: 'Orange', direction_id: 0, stop: 'r0', alight: 'r2', color: 'ED8B00', label: 'Orange' },
  ];
  const now = 5_000_000;
  const m = routeMapModel({
    legs, shapes: [bus, null], fallback: [null, train], start: { lat: 42.399, lon: -71.07 }, end: { lat: 42.41, lon: -71.065 }, finished: 1,
    vehicles: [[{ id: 'v1', tripId: 'a', lat: 42.401, lon: -71.07, updatedAt: now }], [{ id: 'v2', tripId: 'b', lat: 42.406, lon: -71.0663, updatedAt: now }, { id: 'v3', tripId: 'c', lat: 42.42, lon: -71.0663, updatedAt: now }]],
    mine: [null, 'b'], nowMs: now,
  });
  assert.deepEqual(m.origin, { lat: 42.4, lon: -71.07 });
  assert.equal(m.legs.length, 2);
  assert.deepEqual(m.legs.map(l => [l.color, l.faded]), [['FFC72C', true], ['ED8B00', false]]);
  assert.equal(m.legs[1].path.length, 3); // straight lines through the stops
  assert.deepEqual(m.stops.filter(s => s.major).map(s => [s.name, s.label]), [['Stop 0', true], ['Stop 2', true], ['Station', true], ['End', true]]);
  assert.deepEqual(m.stops.filter(s => !s.major).map(s => s.name), ['Stop 1', 'Mid']);
  assert.deepEqual(m.walks.map(w => w.kind), ['transfer', 'start', 'end']);
  assert.deepEqual(m.vehicles.map(v => [v.id, v.label, v.mine]), [['v1', '132', false], ['v2', 'OL', true]]);
  near(m.vehicles[1].heading, -90); // the train heads north
  // The view holds every leg and walk.
  for (const p of [...m.legs.flatMap(l => l.path), ...m.walks.flatMap(w => [w.from, w.to])]) {
    assert.ok(p.x >= m.view.x && p.x <= m.view.x + m.view.w && p.y >= m.view.y && p.y <= m.view.y + m.view.h);
  }
  const here = mapPoint(m, { lat: 42.4, lon: -71.07 });
  near(here.x, 0); near(here.y, 0);
  // No shape and no fallback: the leg is left out; nothing at all: an empty map.
  const one = routeMapModel({ legs, shapes: [bus, null], fallback: [] });
  assert.equal(one.legs.length, 1);
  assert.deepEqual(one.walks, []);
  const none = routeMapModel({ legs, shapes: [], fallback: [] });
  assert.deepEqual([none.origin, none.legs, mapPoint(none, { lat: 1, lon: 1 })], [null, [], null]);
});

test('routeMapModel: fitFrom fits the rest of the ride (the main screen\'s map while riding)', () => {
  const bus = [{ id: 's0', name: 'S0', lat: 42.39, lon: -71.08 }, { id: 's1', name: 'S1', lat: 42.4015, lon: -71.067 }];
  const train = [{ id: 'r0', name: 'Station', lat: 42.402, lon: -71.0663 }, { id: 'r1', name: 'Mid', lat: 42.405, lon: -71.0663 }, { id: 'r2', name: 'End', lat: 42.41, lon: -71.0663 }];
  const args = { legs: [{ route: '132', stop: 's0', alight: 's1' }, { route: 'Orange', stop: 'r0', alight: 'r2' }], fallback: [bus, train],
    start: { lat: 42.389, lon: -71.081 }, end: { lat: 42.41, lon: -71.065 }, finished: 1, aspect: 1, width: 340 };
  const inView = (m, p) => p.x >= m.view.x && p.x <= m.view.x + m.view.w && p.y >= m.view.y && p.y <= m.view.y + m.view.h;
  const whole = routeMapModel(args);
  const rest = routeMapModel({ ...args, fitFrom: 1 });
  const at = (m, name) => m.stops.find(s => s.name === name);
  // The ridden leg is still drawn (faded), but out of the view; the rest and the end walk are in it.
  assert.equal(rest.legs.length, 2);
  assert.ok(inView(whole, at(whole, 'S0')));
  assert.ok(!inView(rest, at(rest, 'S0')));
  for (const name of ['Station', 'Mid', 'End']) assert.ok(inView(rest, at(rest, name)));
  const endWalk = rest.walks.find(w => w.kind === 'end');
  assert.ok(inView(rest, endWalk.to));
  assert.ok(rest.view.w < whole.view.w);
  // 0 (the default) and an index past the last leg fit the whole trip.
  assert.deepEqual(routeMapModel({ ...args, fitFrom: 0 }).view, whole.view);
  assert.deepEqual(routeMapModel({ ...args, fitFrom: 5 }).view, whole.view);
});

test('routeMapModel: a transfer at one station is one labeled dot, with no walk', () => {
  const a = [{ id: 'x0', name: 'A', lat: 42.40, lon: -71.07 }, { id: 'x1', name: 'Hub', lat: 42.41, lon: -71.07 }];
  const b = [{ id: 'y0', name: 'Hub', lat: 42.41, lon: -71.0701 }, { id: 'y1', name: 'B', lat: 42.42, lon: -71.07 }];
  const m = routeMapModel({ legs: [{ stop: 'x0', alight: 'x1' }, { stop: 'y0', alight: 'y1' }], fallback: [a, b] });
  assert.deepEqual(m.stops.map(s => s.name), ['A', 'Hub', 'B']);
  assert.deepEqual(m.walks, []);
});

test('stopListStretch: boarding to drop-off from a kept stop list, child stops matching', () => {
  const doc = { data: LINE.map((x, k) => ({ id: x.id, attributes: { name: x.name, latitude: x.lat, longitude: x.lon }, relationships: { child_stops: { data: k === 3 ? [{ id: '70001' }] : [] } } })) };
  assert.deepEqual(stopListStretch(doc, 's1', '70001').map(x => x.id), ['s1', 's2', 's3']);
  assert.deepEqual(stopListStretch(doc, 's1', 's2')[0], { id: 's1', name: 'Stop 1', lat: LINE[1].lat, lon: -71.07 });
  assert.equal(stopListStretch(doc, 's3', 's1'), null);
  assert.equal(stopListStretch(null, 's1', 's2'), null);
});

test('routeMapModel: a transfer between differently named stops close by keeps the next leg\'s label', () => {
  const a = [{ id: 'x0', name: 'A', lat: 42.40, lon: -71.07 }, { id: 'x1', name: 'Washington St opp Oak Grove Sta', lat: 42.41, lon: -71.07 }];
  const b = [{ id: 'y0', name: 'Oak Grove', lat: 42.4102, lon: -71.0703 }, { id: 'y1', name: 'B', lat: 42.42, lon: -71.07 }];
  const m = routeMapModel({ legs: [{ stop: 'x0', alight: 'x1' }, { stop: 'y0', alight: 'y1' }], fallback: [a, b] });
  assert.deepEqual(m.stops.map(s => [s.name, s.label]), [['A', true], ['Washington St opp Oak Grove Sta', false], ['Oak Grove', true], ['B', true]]);
});

test('routeMapModel: vehicles on a trimmed shape are measured along the leg, not the whole route', () => {
  const kept = trimShapesDoc(doc());
  const now = 1_000;
  const v = (id, k, off = 0.0004) => ({ id, tripId: id, lat: LINE[k].lat + off, lon: -71.07, updatedAt: now });
  // The leg runs from s2 to s4 (the shape's end): 'after' is ~220 m past it.
  const m = routeMapModel({ legs: [{ stop: 's2', alight: 's4', label: 'Bus 132' }], shapes: [kept], vehicles: [[v('before', 0), v('in', 2), v('in2', 3), v('after', 4, 0.002)]], nowMs: now });
  assert.deepEqual(m.vehicles.map(x => x.id), ['in', 'in2']);
});

test('splitPath: before, stretch and after; empty ends', () => {
  const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }, { x: 300, y: 0 }];
  const s = splitPath(path, { x: 50, y: 5 }, { x: 250, y: -5 });
  assert.deepEqual(s.before, [{ x: 0, y: 0 }, { x: 50, y: 0 }]);
  assert.deepEqual(s.stretch, [{ x: 50, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }, { x: 250, y: 0 }]);
  assert.deepEqual(s.after, [{ x: 250, y: 0 }, { x: 300, y: 0 }]);
  assert.equal(s.from, 50); assert.equal(s.to, 250);
  const ends = splitPath(path, { x: 0, y: 0 }, { x: 300, y: 0 });
  assert.deepEqual([ends.before, ends.after], [[], []]);
  // A loop: the drop-off is found after the boarding point.
  const loop = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 10 }];
  const l = splitPath(loop, { x: 50, y: 0 }, { x: 0, y: 20 });
  assert.deepEqual(l.stretch.at(-1), { x: 0, y: 20 });
  assert.deepEqual(l.after, [{ x: 0, y: 20 }, { x: 0, y: 10 }]);
  assert.equal(l.to, 100 + 100 + 100 + 80); // along the whole path
});

test('isBusRoute: buses and the Silver Line, not subway, commuter rail or ferries', () => {
  for (const id of ['132', '741', 'SL1']) assert.equal(isBusRoute(id), true, id);
  for (const id of ['Orange', 'Green-E', 'Mattapan', 'CR-Haverhill', 'Boat-F1', '', undefined]) assert.equal(isBusRoute(id), false, String(id));
});

test('routeMapModel: a bus leg\'s whole line, faded outside the stretch; vehicles from its start to the drop-off', () => {
  const kept = trimShapesDoc(doc());
  const now = 1_000;
  const v = (id, k, off = 0.0004) => ({ id, tripId: id, lat: LINE[k].lat + off, lon: -71.07, updatedAt: now });
  const leg = { route: '132', stop: 's1', alight: 's3', label: 'Bus 132', color: 'FFC72C' };
  const vehicles = [[v('coming', 0), v('in', 2), v('past', 3, 0.0007)]];
  const m = routeMapModel({ legs: [leg], shapes: [kept], vehicles, nowMs: now });
  assert.deepEqual(m.legs.map(l => [l.color, !!l.faded, !!l.off]), [['FFC72C', true, true], ['FFC72C', true, true], ['FFC72C', false, false]]);
  assert.ok(m.legs[0].path.at(-1).y === m.legs[2].path[0].y); // before ends where the stretch starts
  assert.deepEqual(m.stops.map(s => [s.id, !!s.off, s.major]), [['s0', true, false], ['s1', false, true], ['s2', false, false], ['s3', false, true], ['s4', true, false]]);
  assert.ok(m.stops.filter(s => s.off).every(s => !s.label));
  assert.deepEqual(m.vehicles.map(x => x.id), ['coming', 'in']); // coming toward the stop; not past the drop-off
  near(m.vehicles[0].heading, -90);
  // The view: the stretch only, as without the whole line.
  const plain = routeMapModel({ legs: [{ ...leg, route: undefined }], shapes: [kept], nowMs: now });
  assert.deepEqual(m.view, plain.view);
  assert.equal(plain.legs.length, 1);
  assert.deepEqual(plain.vehicles, []);
  // A finished bus leg: every part faded. A subway leg: no off parts.
  const done = routeMapModel({ legs: [leg, { ...leg, route: '133' }], shapes: [kept, kept], finished: 1 });
  assert.ok(done.legs.filter(l => l.color && !l.off).map(l => l.faded).join() === 'true,false');
  assert.deepEqual(routeMapModel({ legs: [{ ...leg, route: 'Orange' }], shapes: [kept] }).legs.map(l => !!l.off), [false]);
});

test('stopsToShow: a bus line\'s faded stops thin out when zoomed out', () => {
  const st = (id, y, extra = {}) => ({ id, x: 0, y, major: false, leg: 0, ...extra });
  const stops = [st('o0', 0, { off: true }), st('o1', 50, { off: true }), st('b', 100, { major: true }), st('a', 1000, { major: true }), st('o2', 1050, { off: true }), st('o3', 1100, { off: true })];
  assert.equal(stopsToShow(stops, 1).size, 6);
  const far = stopsToShow(stops, 0.1); // 12 px from a ring = 120 m
  assert.ok(far.has(2) && far.has(3));
  assert.ok(far.size < 6);
});

test('encodePolyline: decodePolyline\'s inverse', () => {
  assert.equal(encodePolyline(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.equal(encodePolyline(LINE), encode(LINE));
  assert.equal(encodePolyline([]), '');
});

test('basemapLayers: paths in meters from the origin, the water rect, lines in draw order, names', () => {
  const o = { lat: 42.4, lon: -71.07 };
  const sq = encodePolyline([{ lat: 42.4, lon: -71.07 }, { lat: 42.41, lon: -71.07 }, { lat: 42.41, lon: -71.06 }]);
  const base = {
    v: 1, box: [-71.08, 42.39, -71.06, 42.42], land: [sq], green: [sq], coarse: [], lakes: [sq, 5], rivers: [sq], towns: [sq], hoods: [],
    lines: [{ k: 'rt', c: 'DA291C', p: [sq] }, { k: 'cr', c: '80276C', p: [sq] }, { k: 'zz', p: [sq] }, { k: 'sl', c: 'bad', p: [sq] }],
    names: [{ n: 'Malden', k: 't', lat: 42.4, lon: -71.07, a: 13 }, { n: 'Back Bay', k: 'h', lat: 42.41, lon: -71.07, a: 1.6 }, { n: 'Boston', k: 't', lat: 42.35, lon: -71.06, a: 125, sub: 1 }, { n: 5 }],
  };
  const m = basemapLayers(base, o);
  assert.match(m.land, /^M0 0L0 -1112L\d+ -1112Z$/);
  assert.equal(m.lakes, m.land); // a bad entry is skipped
  assert.equal(m.rivers, m.land.slice(0, -1));
  assert.equal(m.coarse, '');
  assert.equal(m.green, m.land); // parks: closed like the land
  assert.equal(basemapLayers({ ...base, green: undefined }, o).green, ''); // a file from before 2026-11-09
  assert.deepEqual(m.lines.map(l => [l.kind, l.color]), [['cr', '80276C'], ['sl', null], ['rt', 'DA291C']]);
  assert.ok(Math.abs(m.water.x + 822) < 2 && Math.abs(m.water.y + 2224) < 2 && Math.abs(m.water.w - 1644) < 3 && Math.abs(m.water.h - 3336) < 3, JSON.stringify(m.water));
  assert.deepEqual(m.names.map(n => [n.name, n.kind, n.sub]), [['Malden', 'town', false], ['Back Bay', 'hood', false], ['Boston', 'town', true]]);
  // Water and parks (`features`, 2026-11-19): after the names, with their widths; bad ones skipped.
  const withFeatures = basemapLayers({ ...base, features: [
    { n: 'Spot Pond', k: 'w', lat: 42.45, lon: -71.09, a: 1.2, m: 1500 }, { n: 'Fells', k: 'p', lat: 42.44, lon: -71.1, a: 9, m: 6000 },
    { n: 'Odd', k: 't', lat: 42.4, lon: -71.07, m: 100 }, { n: 'Zero', k: 'w', lat: 42.4, lon: -71.07, m: 0 }, { n: 7, k: 'w', lat: 42.4, lon: -71.07, m: 100 },
    { n: 'NaN', k: 'p', lat: NaN, lon: -71.07, m: 100 },
  ] }, o);
  assert.deepEqual(withFeatures.names.map(n => [n.name, n.kind, n.span]), [['Malden', 'town', undefined], ['Back Bay', 'hood', undefined], ['Boston', 'town', undefined], ['Spot Pond', 'water', 1500], ['Fells', 'park', 6000]]);
  assert.equal(basemapLayers({ ...base, features: 'x' }, o).names.length, 3);
  assert.equal(basemapLayers({ ...base, v: 2 }, o), null);
  assert.equal(basemapLayers(base, null), null);
  assert.equal(basemapLayers(null, o), null);
});

test('basemapNames: neighborhoods only zoomed in, Boston only zoomed out, fully inside, larger first', () => {
  const size = { width: 300, height: 600 };
  const view = (w, cx = 0, cy = 0) => ({ x: cx - w / 2, y: cy - w, w, h: w * 2 });
  const names = [
    { name: 'Malden', kind: 'town', x: 0, y: -2000, area: 13 },
    { name: 'Boston', kind: 'town', x: 0, y: 1000, area: 125, sub: true },
    { name: 'Downtown', kind: 'hood', x: 0, y: 0, area: 2.9 },
    { name: 'North End', kind: 'hood', x: 150, y: 20, area: 0.5 },
    { name: 'Medford', kind: 'town', x: -4400, y: -1000, area: 22 },
  ];
  const at = (v, opts) => [...basemapNames(names, v, size, opts).keys()].map(i => names[i].name).sort();
  // 9 km across: neighborhoods; North End overlaps Downtown (smaller, hidden); Medford is cut off.
  assert.deepEqual(at(view(9000)), ['Downtown', 'Malden']);
  // 11 km: towns only, Boston too.
  assert.deepEqual(at(view(11_000)), ['Boston', 'Malden', 'Medford']);
  // Zoomed in, the two neighborhoods separate.
  assert.deepEqual(at(view(500)), ['Downtown', 'North End']);
  // Panned west, Medford fits.
  assert.ok(at(view(9000, -3000)).includes('Medford'));
  // A town beats an overlapping neighborhood.
  const clash = [{ name: 'Chelsea', kind: 'town', x: 0, y: 0, area: 6 }, { name: 'East Boston', kind: 'hood', x: 10, y: 10, area: 12 }];
  assert.deepEqual([...basemapNames(clash, view(5000), size).keys()], [0]);
  assert.deepEqual(nameBox('Malden', 'town'), { w: 6 * 7.9, h: 11 });
  assert.deepEqual(nameBox('Spot Pond', 'water'), { w: 9 * 5.6, h: 10 });
  assert.deepEqual(nameBox('Fells', 'park'), { w: 5 * 5.6, h: 10 });
  assert.equal(basemapNames(names, null, size).size, 0);
});

test('basemapNames: water and parks only while as wide on screen as their names, at any zoom; towns, hoods, water, parks', () => {
  const size = { width: 300, height: 600 };
  const view = (w, cx = 0, cy = 0) => ({ x: cx - w / 2, y: cy - w, w, h: w * 2 });
  // "Pond" is 4 × 5.6 = 22.4 px wide; 500 m wide: shown from 0.0448 px/m (6.7 km across) in.
  const pond = [{ name: 'Pond', kind: 'water', x: 0, y: 0, area: 0.2, span: 500 }];
  assert.equal(basemapNames(pond, view(9000), size).size, 0); // 0.033 px/m: 16.7 px
  assert.equal(basemapNames(pond, view(6000), size).size, 1); // 0.05 px/m: 25 px
  // Above the neighborhoods' span too (features ignore it).
  assert.equal(basemapNames([{ ...pond[0], span: 5000 }], view(20_000), size).size, 1);
  const at = (names, v) => [...basemapNames(names, v, size).keys()].map(i => names[i].name).sort();
  // A town beats an overlapping water name; a hood beats a park; water beats a larger park.
  assert.deepEqual(at([{ name: 'Chelsea', kind: 'town', x: 0, y: 0, area: 6 }, { name: 'Chelsea River', kind: 'water', x: 10, y: 0, area: 9, span: 9000 }], view(5000)), ['Chelsea']);
  assert.deepEqual(at([{ name: 'Roxbury', kind: 'hood', x: 0, y: 0, area: 1 }, { name: 'Franklin Park', kind: 'park', x: 10, y: 0, area: 9, span: 9000 }], view(5000)), ['Roxbury']);
  assert.deepEqual(at([{ name: 'Fells Woods', kind: 'park', x: 0, y: 0, area: 9, span: 9000 }, { name: 'Spot Pond', kind: 'water', x: 10, y: 0, area: 1, span: 9000 }], view(5000)), ['Spot Pond']);
});

// Which names show and where (2026-12-29). A 300 × 600 map 30 km across: 1 px is 100 m, the
// middle (0, 0) at px (150, 300); a 4-letter town's box is 31.6 × 11 px.
const NAMES_SIZE = { width: 300, height: 600 };
const namesView = (w = 30_000) => ({ x: -w / 2, y: -w, w, h: w * 2 });
// A name `x`, `y` px from the map's middle (in the 30 km view).
const town = (name, x = 0, y = 0, more = {}) => ({ name, kind: 'town', x: x * 100, y: y * 100, area: 1, pop: 20_000, ...more });
const placedNames = (names, opts, w) => Object.fromEntries([...basemapNames(names, namesView(w), NAMES_SIZE, opts)].map(([i, o]) => [names[i].name, [o.dx, o.dy]]));
// A leg in px from the map's middle.
const legPx = (pts, more = {}) => ({ path: pts.map(([x, y]) => ({ x: x * 100, y: y * 100 })), ...more });
const across = (y, more) => legPx([[-100, y], [100, y]], more);
const offsetIs = (got, want) => assert.ok(got && got.every((v, i) => Math.abs(v - want[i]) < 1e-9), `${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);

test('basemapLayers: towns carry their population, all of them or none', () => {
  const o = { lat: 42.4, lon: -71.07 };
  const at = (n, k, pop) => ({ n, k, lat: 42.4, lon: -71.07, a: 1, ...(pop !== undefined && { pop }) });
  const pops = names => basemapLayers({ v: 1, names }, o).names.map(n => n.pop);
  assert.deepEqual(pops([at('Lynn', 't', 101_000), at('Fenway', 'h'), at('Stow', 't', 7000)]), [101_000, undefined, 7000]);
  for (const bad of [undefined, 0, -1, NaN, '7000', null]) assert.deepEqual(pops([at('Lynn', 't', 101_000), at('Stow', 't', bad)]), [null, null], `${bad}`);
});

test('basemapNames: towns by population, then area; a file without populations by area, with no minimum', () => {
  const small = town('Aaaa', 0, 0, { area: 1, pop: 50_000 }), large = town('Bbbb', 0, 0, { area: 100, pop: 20_000 });
  assert.deepEqual(Object.keys(placedNames([large, small])), ['Aaaa']);
  assert.deepEqual(Object.keys(placedNames([{ ...small, pop: 20_000 }, large])), ['Bbbb']);
  assert.deepEqual(Object.keys(placedNames([{ ...small, pop: null }, { ...large, pop: null }])), ['Bbbb']);
  assert.deepEqual(Object.keys(placedNames([{ ...small, pop: null }], {}, 70_000)), ['Aaaa']);
});

test('basemapNames: over 60 km across, no towns under 15,000', () => {
  const names = [town('Aaaa', -100, 0, { pop: 14_999 }), town('Bbbb', 100, 0, { pop: 15_000 })];
  assert.deepEqual(Object.keys(placedNames(names, {}, 60_001)), ['Bbbb']);
  assert.deepEqual(Object.keys(placedNames(names, {}, 60_000)).sort(), ['Aaaa', 'Bbbb']);
});

test('basemapNames: names at least 22 px apart; a town moves to keep it, a neighborhood hides', () => {
  const first = town('Aaaa', 0, 0, { pop: 50_000 });
  assert.deepEqual(placedNames([first, town('Bbbb', 0, 33.1)]).Bbbb, [0, 0]); // a 22.1 px gap
  assert.deepEqual(placedNames([first, town('Bbbb', 0, 21.1)]).Bbbb, [0, 12]);
  assert.equal(placedNames([first, town('Bbbb', 0, 20.5)]).Bbbb, undefined);
  const hood = y => placedNames([first, { ...town('Cccc', 0, y), kind: 'hood' }], { hoodSpan: 50_000 }).Cccc;
  assert.deepEqual(hood(32.6), [0, 0]); // a 22.1 px gap (10 px tall)
  assert.equal(hood(31.6), undefined);
});

test('basemapNames: a town tries 6 then 12 px, up, down, right, left and the diagonals', () => {
  const at = (...legs) => placedNames([town('Aaaa')], { lines: rideLines({ legs }) }).Aaaa;
  offsetIs(at(), [0, 0]);
  offsetIs(at(across(0)), [0, -12]);
  offsetIs(at(across(-5)), [0, 6]);
  offsetIs(at(across(7), legPx([[-18, -100], [-18, 100]])), [4.2, -4.2]);
  // `box`: where the name is drawn, its own box moved by the offset.
  const [o] = basemapNames([town('Aaaa')], namesView(), NAMES_SIZE, { lines: rideLines({ legs: [across(-5)] }) }).values();
  const own = nameBoxAt(town('Aaaa'), namesView(), 0.01);
  assert.deepEqual(o.box, { x0: own.x0, x1: own.x1, y0: own.y0 + 6, y1: own.y1 + 6 });
});

// The 17 spots a town tries, in order (px from its point).
const SPOTS = [[0, 0],
  [0, -6], [0, 6], [6, 0], [-6, 0], [4.2, -4.2], [-4.2, -4.2], [4.2, 4.2], [-4.2, 4.2],
  [0, -12], [0, 12], [12, 0], [-12, 0], [8.4, -8.4], [-8.4, -8.4], [8.4, 8.4], [-8.4, 8.4]];

// For each pair of spots, obstacles on every px that touches neither: the first spot left free wins.
// A one-letter name (7.9 px wide) tells apart what a 31.6 px one can't, such as right from left.
// (Up and down 6 px never can: between them they cover the spot itself.)
test('basemapNames: the whole order of a town\'s spots', () => {
  for (const name of ['A', 'Aaaa']) {
    const own = nameBoxAt(town(name), namesView(), 0.01);
    // As basemapNames judges a box off an obstacle: a 2 px gap.
    const touches = ([dx, dy], p) => p.x0 < own.x1 + dx + 2 && p.x0 > own.x0 + dx - 2 && p.y0 < own.y1 + dy + 2 && p.y0 > own.y0 + dy - 2;
    const px = [];
    for (let x = 120; x <= 180; x++) for (let y = 270; y <= 330; y++) px.push({ x0: x, x1: x, y0: y, y1: y });
    for (let i = 0; i < SPOTS.length; i++) {
      for (let j = i; j < SPOTS.length; j++) {
        const obstacles = px.filter(p => !touches(SPOTS[i], p) && !touches(SPOTS[j], p));
        const want = SPOTS.find(s => !obstacles.some(p => touches(s, p)));
        offsetIs(placedNames([town(name)], { obstacles })[name], want);
      }
    }
  }
});

test('basemapNames: a town keeps 4.5 px off the ridden line itself, not off a leg\'s bounds', () => {
  const at = leg => placedNames([town('Aaaa')], { lines: rideLines({ legs: [leg] }) }).Aaaa;
  // The box ends 5.5 px below the middle.
  offsetIs(at(across(9.5)), [0, -6]); // 4 px from the box
  offsetIs(at(across(10.1)), [0, 0]); // 4.6 px
  // Legs whose bounds hold the name, far from it: an L and a diagonal.
  offsetIs(at(legPx([[-100, -100], [100, -100], [100, 100]])), [0, 0]);
  offsetIs(at(legPx([[-100, -60], [100, 140]])), [0, 0]);
});

test('rideLines: the ridden part, faded legs included, a bus line\'s ends not, in pieces of 16 segments', () => {
  assert.deepEqual(rideLines(null), []);
  const at = legs => placedNames([town('Aaaa')], { lines: rideLines({ legs }) }).Aaaa;
  offsetIs(at([across(0, { faded: true })]), [0, -12]);
  offsetIs(at([across(0, { off: true })]), [0, 0]);
  // 40 segments west to east: three pieces sharing their end points; the town is under the last one.
  const long = legPx(Array.from({ length: 41 }, (_, i) => [-190 + i * 5, 0]));
  const pieces = rideLines({ legs: [long] });
  assert.deepEqual(pieces.map(p => p.pts.length), [17, 17, 9]);
  assert.deepEqual([pieces[0].pts.at(-1), pieces[1].pts.at(-1)], [pieces[1].pts[0], pieces[2].pts[0]]);
  assert.deepEqual([pieces[2].x0, pieces[2].x1, pieces[2].y0, pieces[2].y1], [-3000, 1000, 0, 0]);
  offsetIs(placedNames([town('Aaaa')], { lines: pieces }).Aaaa, [0, -12]);
  // A repeated point (a segment of no length) is found where it is.
  offsetIs(at([legPx([[0, 0], [0, 0]])]), [0, -12]);
});

test('rideStopBoxes: the shown stops of the ridden part, not the main ones; towns keep off them', () => {
  const stop = (x, more = {}) => ({ x: x * 100, y: 0, major: false, off: false, ...more });
  const stops = [stop(0, { y: 500 }), stop(20), stop(40, { off: true }), stop(60, { major: true }), stop(80)];
  const boxes = rideStopBoxes(stops, new Set([0, 2, 3, 4]), namesView(), 0.01);
  assert.deepEqual(boxes.map(b => [b.x0, b.x1, b.y0, b.y1]), [[145, 155, 300, 310], [225, 235, 295, 305]]);
  offsetIs(placedNames([town('Aaaa')], { dots: boxes }).Aaaa, [0, -12]);
});

test('basemapNames: town names move off obstacles; neighborhoods, water and parks hide, and may cross the ridden line', () => {
  const obstacles = [{ x0: 145, x1: 155, y0: 303, y1: 310 }];
  offsetIs(placedNames([town('Aaaa')], { obstacles }).Aaaa, [0, -6]);
  const lines = rideLines({ legs: [across(0)] }), dots = [{ x0: 145, x1: 155, y0: 295, y1: 305 }];
  for (const kind of ['hood', 'water', 'park']) {
    const names = [{ ...town('Cccc'), kind, ...(kind !== 'hood' && { span: 50_000 }) }];
    assert.deepEqual(placedNames(names, { hoodSpan: 50_000, obstacles }), {}, kind);
    assert.deepEqual(placedNames(names, { hoodSpan: 50_000, lines, dots }), { Cccc: [0, 0] }, kind);
  }
});

test('basemapNames: a name whose own spot is over the edge or a button is left out; a moved spot keeps off both', () => {
  const x = -133.2; // the box 1 px over the margin: 6 px right would clear it
  assert.deepEqual(placedNames([town('Aaaa', x)]), {});
  assert.deepEqual(placedNames([town('Aaaa')], { covers: [{ x0: 166, x1: 180, y0: 290, y1: 310 }] }), {});
  // Below is taken, above is under a button: the next spot.
  const obstacles = [{ x0: 149, x1: 151, y0: 307, y1: 309 }];
  offsetIs(placedNames([town('Aaaa')], { obstacles }).Aaaa, [0, -6]);
  offsetIs(placedNames([town('Aaaa')], { obstacles, covers: [{ x0: 140, x1: 160, y0: 283, y1: 287 }] }).Aaaa, [4.2, -4.2]);
  // At the top edge, with everything below taken: up would be off the map.
  const top = [town('Aaaa', 0, -291.5)], below = [{ x0: 0, x1: 300, y0: 15, y1: 17 }];
  assert.deepEqual(placedNames(top, { obstacles: below }), {});
  offsetIs(placedNames(top, { obstacles: below, margin: -10 }).Aaaa, [0, -6]);
});

test('basemapNames: a tapped stop makes a town move or go', () => {
  const model = { stops: [{ id: 'b', name: 'Stop B', x: -2000, y: 0, major: false }], places: [] };
  const at = id => placedNames([town('Aaaa')], { obstacles: mapObstacles(model, namesView(), 0.01, id) }).Aaaa;
  assert.deepEqual(at(null), [0, 0]);
  assert.notDeepEqual(at('b'), [0, 0]);
});

// Interstates (2026-12-23): the base map's `roads` and their shields.
const roadLine = pts => encodePolyline(pts.map(([lat, lon]) => ({ lat, lon })));
const NS = { n: '93', p: [roadLine([[42.35, -71.07], [42.40, -71.07], [42.45, -71.07]])] }; // 11 km north to south
const EW = { n: '495', p: [roadLine([[42.40, -71.12], [42.40, -71.02]])] }; // crosses it at 42.40
const roadsOf = (roads, o = { lat: 42.4, lon: -71.07 }) => basemapLayers({ v: 1, box: [-71.2, 42.3, -70.9, 42.5], roads }, o).roads;

test('basemapLayers: interstates as paths with shield candidates; bad entries and an older file without them', () => {
  const [r] = roadsOf([NS]);
  assert.equal(r.n, '93');
  assert.match(r.d, /^M0 -?\d+L0 0L0 -\d+$/);
  // Every 100 m along the line from its start, across its vertices.
  assert.equal(r.xy.length / 2, 112);
  for (let i = 1; i < 112; i++) assert.ok(Math.abs(Math.hypot(r.xy[2 * i] - r.xy[2 * i - 2], r.xy[2 * i + 1] - r.xy[2 * i - 1]) - 100) < 0.5, `step ${i}`);
  assert.deepEqual(r.pieces.map(p => [p.from, p.to]), [[0, 112]]);
  assert.ok(r.pieces[0].y0 < -5500 && r.pieces[0].y1 > 5500);
  // Two pieces share one index range, each with its own bounds.
  const [two] = roadsOf([{ n: '95', p: [NS.p[0], 7, '', EW.p[0]] }]);
  assert.equal(two.pieces.length, 2);
  assert.equal(two.pieces[1].from, two.pieces[0].to);
  // Skipped: not a number of 1-3 digits, no list, no line of 2 points, a repeated number.
  assert.deepEqual(roadsOf([null, { n: 93, p: NS.p }, { n: 'I- 93 Sb Hov', p: NS.p }, { n: '1234', p: NS.p }, { n: '90', p: 'x' }, { n: '91', p: [roadLine([[42.4, -71]])] }, NS, NS]).map(x => x.n), ['93']);
  assert.deepEqual(roadsOf(undefined), []);
  assert.deepEqual(roadsOf('x'), []);
});

test('basemapLayers: a shield candidate is the same place whatever the map\'s origin', () => {
  const slant = { n: '93', p: [roadLine([[42.2, -71.3], [42.33, -71.1], [42.6, -70.9]])] };
  const a = { lat: 42.3, lon: -71.2 }, b = { lat: 42.6, lon: -70.8 };
  const [ra] = roadsOf([slant], a), [rb] = roadsOf([slant], b);
  assert.equal(ra.xy.length, rb.xy.length);
  const at = (r, o, i) => projector(o.lat, o.lon).toLatLon({ x: r.xy[2 * i], y: r.xy[2 * i + 1] });
  for (const i of [0, 200, ra.xy.length / 2 - 1]) assert.ok(distanceMeters(at(ra, a, i), at(rb, b, i)) < 1);
});

const boxesApart = (a, b) => a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0;
test('roadShields: one per road nearest the middle, kept through a pan, moved when hidden or covered, off names and each other', () => {
  const size = { width: 300, height: 600 };
  const view = (w, cx = 0, cy = 0) => ({ x: cx - w / 2, y: cy - w, w, h: w * 2 });
  const roads = roadsOf([NS]);
  const y = (m, r = roads[0]) => r.xy[2 * m.get(r.n) + 1];
  const v = view(3000); // 0.1 px/m, 6 km tall
  const first = roadShields(roads, v, size);
  assert.equal(first.size, 1);
  assert.ok(Math.abs(y(first)) <= 50);
  // Panned 1 km south: the same spot, though not the nearest to the middle any more.
  const pan = view(3000, 0, 1000);
  assert.deepEqual(roadShields(roads, pan, size, { kept: first }), first);
  assert.ok(Math.abs(y(roadShields(roads, pan, size)) - 1000) <= 50);
  // Panned until it's cut by the edge: a new one near the middle.
  assert.ok(Math.abs(y(roadShields(roads, view(3000, 0, 2960), size, { kept: first })) - 2960) <= 50);
  // Covered by a name: it moves along the road, clear of it. All covered, or out of view: none.
  const name = nameBoxAt({ name: 'Medford', kind: 'town', x: 0, y: 0 }, v, 0.1);
  assert.deepEqual([name.y0, name.y1], [294.5, 305.5]);
  const moved = roadShields(roads, v, size, { taken: [name], kept: first });
  assert.ok(Math.abs(y(moved)) >= 150 && Math.abs(y(moved)) < 350, `${y(moved)}`);
  assert.equal(roadShields(roads, v, size, { taken: [{ x0: 0, x1: 300, y0: 0, y1: 600 }], kept: first }).size, 0);
  assert.equal(roadShields(roads, view(3000, 9000), size, { kept: first }).size, 0);
  // A kept index the file no longer has is ignored.
  assert.deepEqual(roadShields(roads, v, size, { kept: new Map([['93', 9999]]) }), first);
  // Two roads crossing at the middle: both shown, apart; the kept one keeps the spot.
  const both = roadsOf([NS, EW]);
  const box = (m, r) => shieldBox(r.n, (r.xy[2 * m.get(r.n)] - v.x) * 0.1, (r.xy[2 * m.get(r.n) + 1] - v.y) * 0.1);
  const apart = m => boxesApart(...both.map(r => box(m, r)));
  const m1 = roadShields(both, v, size);
  assert.equal(m1.size, 2);
  assert.ok(apart(m1));
  const ew = roadShields(roadsOf([EW]), v, size);
  const m2 = roadShields(both, v, size, { kept: ew });
  assert.equal(m2.get('495'), ew.get('495'));
  assert.ok(apart(m2));
  assert.equal(roadShields(roads, null, size).size, 0);
  assert.equal(roadShields(roads, v, { width: 0, height: 0 }).size, 0);
  assert.deepEqual([shieldWidth('93'), shieldWidth('495')], [19, 24]);
});

// The other highways (2026-12-30): the base map's `highways` and their shields.
const layersOf = (roads, highways, o = { lat: 42.4, lon: -71.07 }) => basemapLayers({ v: 1, box: [-71.2, 42.3, -70.9, 42.5], roads, highways }, o);
const HW_SIZE = { width: 300, height: 600 };
const hwView = (w, cx = 0, cy = 0) => ({ x: cx - w / 2, y: cy - w, w, h: w * 2 });
const north = (lon, from = 42.35, to = 42.45) => roadLine([[from, lon], [to, lon]]);
// A shield's box (px) as highwayShields answered it.
const hwBox = (h, at, v, width = HW_SIZE.width) => highwayBox(h, (at.x - v.x) * width / v.w + at.dx, (at.y - v.y) * width / v.w);
const roadBox = (r, i, v, width = HW_SIZE.width) => shieldBox(r.n, (r.xy[2 * i] - v.x) * width / v.w, (r.xy[2 * i + 1] - v.y) * width / v.w);
// The drawn lines of a base map's entries as segments in map meters, and whether one has a point
// in a box (px).
const segmentsOf = (list, o) => {
  const proj = projector(o.lat, o.lon);
  return list.flatMap(r => r.p).flatMap(enc => {
    const pts = decodePolyline(enc).map(p => proj.toXY(p));
    return pts.slice(1).map((b, i) => [pts[i], b]);
  });
};
function crosses(segments, box, v, width = HW_SIZE.width) {
  const ppm = width / v.w, x0 = v.x + box.x0 / ppm, x1 = v.x + box.x1 / ppm, y0 = v.y + box.y0 / ppm, y1 = v.y + box.y1 / ppm;
  return segments.some(([a, b]) => {
    if (Math.max(a.x, b.x) < x0 || Math.min(a.x, b.x) > x1 || Math.max(a.y, b.y) < y0 || Math.min(a.y, b.y) > y1) return false;
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[a.x - b.x, a.x - x0], [b.x - a.x, x1 - a.x], [a.y - b.y, a.y - y0], [b.y - a.y, y1 - a.y]]) {
      if (p === 0) { if (q < 0) return false; continue; }
      if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
    }
    return t0 <= t1;
  });
}

test('basemapLayers: highways by type and number; bad entries, a garbled shared stretch and older files', () => {
  const p = [north(-71.06)];
  const bad = [null, { n: 3, k: 'u', p }, { n: '3A', k: 'u', p }, { n: '1234', k: 's', p }, { n: '9', k: 'i', p }, { n: '9', p }, { n: '9', k: 's', p: 'x' }, { n: '9', k: 's', p: [7, '', roadLine([[42.4, -71]])] }];
  const layers = layersOf([NS], [...bad, { n: '3', k: 'u', p }, { n: '3', k: 's', p }, { n: '3', k: 'u', p }]);
  assert.deepEqual(layers.highways.map(h => [h.id, h.n, h.kind, h.beside]), [['u3', '3', 'us', null], ['s3', '3', 'state', null]]);
  assert.match(layers.highways[0].d, /^M821 -?\d+L821 -?\d+$/);
  assert.equal(layers.highways[0].clear.length, layers.highways[0].xy.length / 2);
  // A shared stretch with an unknown road, no lines or garbled ones: the highway stays, unpaired.
  for (const shared of [7, 'x', {}, { n: '95', p }, { n: '93' }, { n: '93', p: 'x' }, { n: '93', p: [null, ''] }]) {
    const [h] = layersOf([NS], [{ n: '128', k: 's', p, shared }]).highways;
    assert.deepEqual([h.id, h.beside], ['s128', null], JSON.stringify(shared));
  }
  const [h] = layersOf([NS], [{ n: '128', k: 's', p, shared: { n: '93', p: [north(-71.07, 42.39, 42.41)] } }]).highways;
  assert.equal(h.beside.n, '93');
  const on = [...h.beside.on];
  assert.ok(on.filter(Boolean).length >= 20 && on.filter(Boolean).length <= 25, `${on.filter(Boolean).length}`);
  assert.deepEqual([on[0], on[56], on.at(-1)], [0, 1, 0]);
  // Without interstates everything is clear.
  assert.ok(layersOf(undefined, [{ n: '2', k: 's', p }]).highways[0].clear.every(d => d === Infinity));
  assert.deepEqual(layersOf([NS], undefined).highways, []);
  const garbled = layersOf([NS], 'x');
  assert.deepEqual([garbled.highways, garbled.roads.map(r => r.n)], [[], ['93']]);
});

test('basemapLayers: a highway candidate\'s distance to the nearest interstate', () => {
  const [h] = layersOf([NS], [{ n: '2', k: 's', p: [roadLine([[42.4, -71.07], [42.4, -71.05]])] }]).highways;
  assert.ok(h.clear[0] < 1);
  assert.ok(Math.abs(h.clear[10] - 1000) < 2, `${h.clear[10]}`);
  const [c] = layersOf([NS], [{ n: '2', k: 's', p: EW.p }]).highways;
  assert.ok(Math.min(...c.clear) <= 50);
  assert.ok(Math.abs(c.clear[0] - 4108) < 30, `${c.clear[0]}`);
});

test('highwayShields: two 3s, off the interstate, kept through a pan, moved when covered, off names and each other', () => {
  const o = { lat: 42.4, lon: -71.07 }, v = hwView(3000); // 0.1 px/m, 6 km tall
  const none = new Map();
  const threes = layersOf([], [{ n: '3', k: 'u', p: [north(-71.078)] }, { n: '3', k: 's', p: [north(-71.062)] }]).highways;
  const both = highwayShields(threes, [], none, v, HW_SIZE);
  assert.deepEqual([...both.keys()], ['u3', 's3']);
  assert.ok(boxesApart(hwBox(threes[0], both.get('u3'), v), hwBox(threes[1], both.get('s3'), v)));
  assert.deepEqual([both.get('u3').dx, both.get('u3').side], [0, null]);
  // Crossing an interstate at the middle: beside the line, not on it.
  const layers = layersOf([NS], [{ n: '2', k: 's', p: EW.p }], o), [h] = layers.highways;
  const roadAt = roadShields(layers.roads, v, HW_SIZE);
  const first = highwayShields(layers.highways, layers.roads, roadAt, v, HW_SIZE);
  const box = hwBox(h, first.get('s2'), v);
  assert.ok(!crosses(segmentsOf([NS], o), box, v), JSON.stringify(box));
  assert.ok(Math.abs((box.x0 + box.x1) / 2 - 150) < 40);
  assert.ok(boxesApart(box, roadBox(layers.roads[0], roadAt.get('93'), v)));
  // Only the crossing in view: none.
  const stub = layersOf([NS], [{ n: '2', k: 's', p: [roadLine([[42.4, -71.071], [42.4, -71.069]])] }]);
  assert.equal(highwayShields(stub.highways, stub.roads, new Map(), v, HW_SIZE).size, 0);
  // Kept through a pan; moved when covered; all covered or out of view, none.
  const pan = hwView(3000, 500, 0);
  assert.deepEqual(highwayShields(layers.highways, layers.roads, roadShields(layers.roads, pan, HW_SIZE, { kept: roadAt }), pan, HW_SIZE, { kept: first }).get('s2'), first.get('s2'));
  assert.notDeepEqual(highwayShields(layers.highways, layers.roads, roadAt, pan, HW_SIZE).get('s2'), first.get('s2'));
  const name = { x0: box.x0, x1: box.x1, y0: box.y0, y1: box.y1 };
  const moved = highwayShields(layers.highways, layers.roads, roadAt, v, HW_SIZE, { taken: [name], kept: first });
  assert.notEqual(moved.get('s2').i, first.get('s2').i);
  assert.ok(boxesApart(hwBox(h, moved.get('s2'), v), name));
  assert.equal(highwayShields(layers.highways, layers.roads, roadAt, v, HW_SIZE, { taken: [{ x0: 0, x1: 300, y0: 0, y1: 600 }], kept: first }).size, 0);
  assert.equal(highwayShields(layers.highways, layers.roads, new Map(), hwView(3000, 0, 9000), HW_SIZE, { kept: first }).size, 0);
  // A kept index the file no longer has is ignored.
  assert.deepEqual(highwayShields(layers.highways, layers.roads, roadAt, v, HW_SIZE, { kept: new Map([['s2', { side: null, i: 9999 }]]) }), first);
  assert.equal(highwayShields(layers.highways, layers.roads, roadAt, null, HW_SIZE).size, 0);
  assert.equal(highwayShields(layers.highways, layers.roads, roadAt, v, { width: 0, height: 0 }).size, 0);
  assert.deepEqual(highwayBox({ kind: 'us', n: '3' }, 0, 0), shieldBox('3', 0, 0));
  assert.deepEqual(highwayBox({ kind: 'state', n: '128' }, 0, 0), { x0: -13, x1: 13, y0: -8.5, y1: 8.5 });
});

test('highwayShields: 128 beside the 95 shield on their shared stretch, else on its own line', () => {
  const I95 = { n: '95', p: NS.p };
  const layers = layersOf([I95], [{ n: '128', k: 's', p: [north(-71.06, 42.39, 42.41)], shared: { n: '95', p: [north(-71.07, 42.38, 42.42)] } }]);
  const { roads, highways } = layers, [r] = roads, [h] = highways, v = hwView(3000);
  const roadAt = roadShields(roads, v, HW_SIZE), j = roadAt.get('95');
  const at = (opts = {}, shields = roadAt, view = v) => highwayShields(highways, roads, shields, view, HW_SIZE, opts).get('s128');
  const beside = (a, side) => {
    assert.deepEqual([a.side, a.x, a.y, a.i], [side, r.xy[2 * a.i], r.xy[2 * a.i + 1], a.i]);
    assert.equal(a.dx, side === 'right' ? 26.5 : -26.5);
  };
  const own = a => assert.deepEqual([a.side, a.dx, Math.round(a.x)], [null, 0, 821]);
  const right = at();
  beside(right, 'right');
  assert.equal(right.i, j);
  assert.ok(boxesApart(hwBox(h, right, v), roadBox(r, j, v)));
  // The right side covered: left, and it stays left once the right frees up.
  const onRight = { x0: 185, x1: 200, y0: 290, y1: 310 };
  const left = at({ taken: [onRight], kept: new Map([['s128', right]]) });
  beside(left, 'left');
  beside(at({ kept: new Map([['s128', left]]) }), 'left');
  // The 95 shield on another candidate of the stretch: right again.
  beside(at({ kept: new Map([['s128', left]]) }, new Map([['95', j + 5]])), 'right');
  // Off the shared stretch, hidden, or no room on either side: its own line.
  const north95 = r.xy.length / 2 - 20;
  assert.equal(h.beside.on[north95], 0);
  own(at({ kept: new Map([['s128', right]]) }, new Map([['95', north95]])));
  own(at({}, new Map()));
  // In view, but past the end of the shared stretch: not beside it.
  assert.equal(h.beside.on[j + 25], 0);
  own(at({}, new Map([['95', j + 25]])));
  // A kept pair's candidate is the 95's: it isn't taken for a spot of 128's own line.
  assert.deepEqual(at({ kept: new Map([['s128', { ...right, i: 3 }]]) }, new Map()), at({}, new Map()));
  const onLeft = { x0: 100, x1: 115, y0: 290, y1: 310 };
  const spot = at({ taken: [onRight, onLeft] });
  own(spot);
  // The pair wins over a kept spot of its own.
  beside(at({ kept: new Map([['s128', spot]]) }), 'right');
  // Its own line out of view too: hidden.
  const narrow = hwView(1000), narrowAt = roadShields(roads, narrow, HW_SIZE);
  beside(at({}, narrowAt, narrow), 'right');
  assert.equal(at({ taken: [{ x0: 185, x1: 200, y0: 290, y1: 310 }, onLeft] }, narrowAt, narrow), undefined);
});

test('highwayShields: the committed base map, over centers and zooms', async () => {
  const { readFileSync } = await import('node:fs');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  const o = { lat: 42.4, lon: -71.07 }, proj = projector(o.lat, o.lon);
  const layers = basemapLayers(base, o), { roads, highways } = layers;
  const without = basemapLayers({ ...base, highways: undefined }, o);
  const segments = segmentsOf(base.roads, o);
  const size = { width: 340, height: 700 };
  const seen = new Set();
  let paired = 0;
  for (const km of [3, 10, 28, 60, 150]) {
    for (let lat = 41.7; lat <= 42.75; lat += 0.15) {
      for (let lon = -72.1; lon <= -70.6; lon += 0.15) {
        const c = proj.toXY({ lat, lon }), w = km * 1000, v = { x: c.x - w / 2, y: c.y - w * size.height / size.width / 2, w };
        const roadAt = roadShields(roads, v, size);
        assert.deepEqual(roadAt, roadShields(without.roads, v, size));
        const shields = highwayShields(highways, roads, roadAt, v, size);
        const boxes = [...roadAt].map(([n, i]) => roadBox(roads.find(r => r.n === n), i, v, size.width));
        for (const [id, at] of shields) {
          const h = highways.find(x => x.id === id), box = hwBox(h, at, v, size.width);
          seen.add(id);
          if (at.side) paired++;
          else assert.ok(!crosses(segments, box, v, size.width), `${id} on an interstate at ${lat},${lon} ${km} km`);
          assert.ok(boxes.every(b => boxesApart(b, box)), `${id} overlaps at ${lat},${lon} ${km} km`);
          boxes.push(box);
        }
      }
    }
  }
  assert.deepEqual([...seen].sort(), ['s128', 's2', 's24', 's3', 'u1', 'u3']);
  assert.ok(paired > 0);
});

// The shields keep off the part of the trip you ride (2027-01-01). Legs in meters from the map's
// middle, in the 3 km view (0.1 px/m); 4.5 px: half the ridden line's 5 px and the 2 px gap.
const rideOf = (...legs) => ({ lines: rideLines({ legs: legs.map(([pts, more]) => ({ path: pts.map(([x, y]) => ({ x, y })), ...more })) }) });
const upDown = (x, more) => [[[x, -9000], [x, 9000]], more];
const leftRight = (y, more) => [[[-9000, y], [9000, y]], more];
// Whether a box (px) is within reach of the ridden line.
const onRide = ({ lines }, { x0, x1, y0, y1 }, v, width = HW_SIZE.width) => crosses(lines.flatMap(l => l.pts.slice(1).map((p, i) => [l.pts[i], p])),
  { x0: x0 - 4.5, x1: x1 + 4.5, y0: y0 - 4.5, y1: y1 + 4.5 }, v, width);

test('roadShields: off the line you ride and its drawn stops; on a bus line\'s faded ends; no trip line, as before', () => {
  const v = hwView(3000), roads = roadsOf([NS]), [r] = roads;
  const at = (opts = {}) => roadShields(roads, v, HW_SIZE, opts);
  const first = at(), middle = first.get('93');
  // Across the road at the middle: the nearest spot clear of it, a kept one too.
  const ride = rideOf(leftRight(0)), moved = at(ride), i = moved.get('93');
  assert.ok(onRide(ride, roadBox(r, middle, v), v));
  assert.ok(!onRide(ride, roadBox(r, i, v), v));
  const far = k => Math.abs(r.xy[2 * k + 1]);
  for (let k = 0; k < r.xy.length / 2; k++) if (far(k) < far(i)) assert.ok(onRide(ride, roadBox(r, k, v), v), `${k}`);
  assert.deepEqual(at({ ...ride, kept: first }), moved);
  // A kept spot that is clear stays, though not the nearest to the middle.
  const kept = new Map([['93', middle + 10]]);
  assert.deepEqual(at({ ...ride, kept }), kept);
  // A finished leg counts (drawn faded); a bus line's ends don't (`off`).
  assert.deepEqual(at(rideOf(leftRight(0, { faded: true }))), moved);
  assert.deepEqual(at(rideOf(leftRight(0, { off: true }))), first);
  // Along the road: hidden, kept or not; back once the line is gone.
  assert.equal(at(rideOf(upDown(0))).size, 0);
  assert.equal(at({ ...rideOf(upDown(0)), kept: first }).size, 0);
  // A drawn stop of the ride, 2 px clear; not a hidden one, nor one on a faded end.
  const stop = { x: 0, y: 0, major: false, off: false };
  const dots = (st, shown = new Set([0])) => ({ dots: rideStopBoxes([st], shown, v, 0.1) });
  const off = roadBox(r, at({ ...dots(stop), kept: first }).get('93'), v);
  assert.ok(off.y1 <= 293 || off.y0 >= 307, JSON.stringify(off));
  assert.deepEqual(at(dots(stop, new Set())), first);
  assert.deepEqual(at(dots({ ...stop, off: true })), first);
  // No trip.
  assert.deepEqual(at({ lines: rideLines(null), dots: [] }), first);
});

test('highwayShields: off the line you ride and its drawn stops; on a bus line\'s faded ends; no trip line, as before', () => {
  const v = hwView(3000), { roads, highways } = layersOf([NS], [{ n: '2', k: 's', p: EW.p }]), [h] = highways;
  const roadAt = roadShields(roads, v, HW_SIZE);
  const at = (opts = {}) => highwayShields(highways, roads, roadAt, v, HW_SIZE, opts);
  const first = at(), box = hwBox(h, first.get('s2'), v), x = first.get('s2').x;
  const ride = rideOf(upDown(x));
  assert.ok(onRide(ride, box, v));
  for (const kept of [new Map(), first]) {
    const moved = at({ ...ride, kept }).get('s2');
    assert.ok(!onRide(ride, hwBox(h, moved, v), v));
    assert.equal(moved.side, null);
  }
  const clear = new Map([['s2', at(ride).get('s2')]]);
  assert.deepEqual(at({ kept: clear }), clear); // stays once the line is gone
  assert.deepEqual(at(rideOf(upDown(x, { off: true }))), first);
  assert.equal(at({ ...rideOf(leftRight(first.get('s2').y)), kept: first }).size, 0); // along it
  const dots = rideStopBoxes([{ x, y: first.get('s2').y }], new Set([0]), v, 0.1);
  assert.ok(boxesApart(hwBox(h, at({ dots, kept: first }).get('s2'), v), dots[0]));
  assert.deepEqual(at({ lines: [], dots: [] }), first);
});

test('highwayShields: 128 beside the 95 off the line you ride: right, else left, else its own road, else hidden; the 95 stays', () => {
  const I95 = { n: '95', p: NS.p }, v = hwView(3000);
  const { roads, highways } = layersOf([I95], [{ n: '128', k: 's', p: [north(-71.06)], shared: { n: '95', p: [north(-71.07)] } }]);
  const [r] = roads, [h] = highways, free = roadShields(roads, v, HW_SIZE), none = new Map();
  // Lines 265 m (26.5 px) right and left of the 95: through 128's two spots beside it, clear of the
  // 95's. 128's own road is 821 m right.
  const right = upDown(265), left = upDown(-265), own = upDown(821);
  const place = (legs, kept = none, dots = []) => {
    const ride = { ...rideOf(...legs), dots }, roadAt = roadShields(roads, v, HW_SIZE, { ...ride, kept: free });
    assert.deepEqual(roadAt, free); // never moves for 128
    const at = highwayShields(highways, roads, roadAt, v, HW_SIZE, { ...ride, kept }).get('s128');
    if (at) assert.ok(!onRide(ride, hwBox(h, at, v), v));
    return at;
  };
  const beside = place([]);
  assert.equal(beside.side, 'right');
  assert.equal(place([right]).side, 'left');
  assert.equal(place([right], new Map([['s128', beside]])).side, 'left'); // a kept side that's covered
  assert.equal(place([left], new Map([['s128', place([right])]])).side, 'right');
  const alone = place([right, left]);
  assert.deepEqual([alone.side, Math.round(alone.x)], [null, 821]);
  assert.equal(place([right, left, own]), undefined);
  assert.equal(place([upDown(265, { off: true })]).side, 'right'); // a faded end
  const stop = { x: 265, y: r.xy[2 * free.get('95') + 1] };
  assert.equal(place([], none, rideStopBoxes([stop], new Set([0]), v, 0.1)).side, 'left');
});

test('shields on the committed base map: none on a line you ride, along every transit line', async () => {
  const { readFileSync } = await import('node:fs');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  const o = { lat: 42.4, lon: -71.07 }, proj = projector(o.lat, o.lon), { roads, highways } = basemapLayers(base, o);
  let changed = 0, shown = 0;
  for (const line of base.lines) {
    const paths = line.p.map(e => decodePolyline(e).map(p => proj.toXY(p))), ride = { lines: rideLines({ legs: paths.map(path => ({ path })) }) };
    const pts = paths.flat(), step = Math.ceil(pts.length / 12);
    for (const km of [4, 15, 60]) {
      for (let k = 0; k < pts.length; k += step) {
        const w = km * 1000, v = { x: pts[k].x - w / 2, y: pts[k].y - w, w, h: w * 2 };
        const before = roadShields(roads, v, HW_SIZE), roadAt = roadShields(roads, v, HW_SIZE, { ...ride, kept: before });
        const plain = highwayShields(highways, roads, before, v, HW_SIZE), ours = highwayShields(highways, roads, roadAt, v, HW_SIZE, { ...ride, kept: plain });
        const boxes = [...roads.filter(r => roadAt.has(r.n)).map(r => roadBox(r, roadAt.get(r.n), v)), ...highways.filter(h => ours.has(h.id)).map(h => hwBox(h, ours.get(h.id), v))];
        for (const b of boxes) assert.ok(!onRide(ride, b, v), `${line.k} ${line.c} ${km} km ${k}`);
        shown += boxes.length;
        for (const [n, i] of before) if (roadAt.get(n) !== i) changed++; else assert.ok(!onRide(ride, roadBox(roads.find(r => r.n === n), i, v), v));
      }
    }
  }
  assert.ok(changed > 50 && shown > 200, `${changed} ${shown}`);
});

test('mapObstacles: main stops, the selected stop and pins, with their labels', () => {
  const view = { x: 0, y: 0, w: 1000, h: 1000 };
  const model = {
    stops: [{ id: 'a', name: 'State', x: 100, y: 100, major: true, label: true }, { id: 'b', name: 'Mid', x: 300, y: 100 }, { id: 'c', name: 'Unlabeled', x: 500, y: 100, major: true }],
    places: [{ x: 100, y: 500, label: 'Home', side: 'right' }, { x: 500, y: 500, label: 'Work', side: 'left' }, { x: 800, y: 500, label: null }],
  };
  assert.deepEqual(mapObstacles({ ...model, places: [] }, view, 0.5), [
    { x0: 42, x1: 58, y0: 42, y1: 58 }, { x0: 60, x1: 95, y0: 42, y1: 58 }, { x0: 242, x1: 258, y0: 42, y1: 58 }]);
  assert.equal(mapObstacles({ ...model, places: [] }, view, 0.5, 'b').length, 5); // its dot and label
  assert.deepEqual(mapObstacles({ ...model, stops: [] }, view, 0.5).map(b => [b.x0, b.x1]), [[41, 59], [61, 89], [241, 259], [211, 239], [391, 409]]);
  assert.deepEqual(mapObstacles(null, view, 0.5), []);
});

test('stopsToShow: leg ends always; intermediate stops only with room between them', () => {
  // A leg of stops 100 m apart (ends major), then a second leg.
  const legA = [0, 100, 200, 300, 400].map((y, k) => ({ id: `a${k}`, x: 0, y, major: k === 0 || k === 4, leg: 0 }));
  const legB = [{ id: 'b0', x: 50, y: 400, major: true, leg: 1 }, { id: 'b1', x: 50, y: 600, major: false, leg: 1 }, { id: 'b2', x: 50, y: 900, major: true, leg: 1 }];
  const stops = [...legA, ...legB];
  const ids = (ppm, opts) => [...stopsToShow(stops, ppm, opts)].map(i => stops[i].id);
  // Zoomed in (0.2 px/m: 20 px apart): every stop.
  assert.deepEqual(ids(0.2), stops.map(s => s.id));
  // Zoomed out (0.1 px/m: 10 px apart): every other stop, never next to the end; leg B's (20 px) kept.
  assert.deepEqual(ids(0.1), ['a0', 'a2', 'a4', 'b0', 'b1', 'b2']);
  // Far out: the ends only, and a selected stop.
  assert.deepEqual(ids(0.01), ['a0', 'a4', 'b0', 'b2']);
  assert.deepEqual(ids(0.01, { keep: 'a1' }), ['a0', 'a1', 'a4', 'b0', 'b2']);
});

test('stopsToShow: 12 px from a large ring, 10 px between small dots (2026-11-17)', () => {
  const st = (id, y, leg = 0, major = false) => ({ id, x: 0, y, major, leg });
  const ids = (stops, ppm = 1, opts) => [...stopsToShow(stops, ppm, opts)].map(i => stops[i].id);
  // Haymarket-like: 12.5 px after the State ring (hidden at 14 before), Oak Grove far.
  assert.deepEqual(ids([st('state', 0, 0, true), st('haymarket', 12.5), st('oak', 200, 0, true)]), ['state', 'haymarket', 'oak']);
  // From the start ring: 12 shows, 11 doesn't.
  assert.deepEqual(ids([st('s', 0, 0, true), st('a', 12), st('e', 100, 0, true)]), ['s', 'a', 'e']);
  assert.deepEqual(ids([st('s', 0, 0, true), st('a', 11), st('e', 100, 0, true)]), ['s', 'e']);
  // Between small dots: 10 shows, 9 doesn't (measured from the last dot drawn).
  assert.deepEqual(ids([st('s', 0, 0, true), st('a', 12), st('b', 22), st('c', 31), st('d', 40), st('e', 52, 0, true)]), ['s', 'a', 'b', 'd', 'e']);
  // To the leg's end ring: 11 doesn't show.
  assert.deepEqual(ids([st('s', 0, 0, true), st('a', 20), st('e', 31, 0, true)]), ['s', 'e']);
  // A merged transfer ring (the next leg's start dropped; the ring is leg 0's end): 12 from it.
  assert.deepEqual(ids([st('a0', 0, 0, true), st('a1', 100, 0, true), st('b1', 108, 1), st('b2', 112, 1), st('b3', 300, 1, true)]), ['a0', 'a1', 'b2', 'b3']);
  // A kept (selected) small stop counts as a dot: the next needs 10, not 12.
  assert.deepEqual(ids([st('s', 0, 0, true), st('k', 5), st('a', 15), st('e', 100, 0, true)], 1, { keep: 'k' }), ['s', 'k', 'a', 'e']);
});

test('nextFollowLevel: street first, then alternating; after a pinch the farther level', () => {
  assert.equal(nextFollowLevel({ following: false, level: 'area', width: 2000 }), 'street');
  assert.equal(nextFollowLevel({ following: true, level: 'street', width: 5000 }), 'area');
  assert.equal(nextFollowLevel({ following: true, level: 'area', width: 150 }), 'street');
  for (const width of [150, 400, 1199]) assert.equal(nextFollowLevel({ following: true, level: null, width }), 'area');
  for (const width of [1200, 2000, 5000]) assert.equal(nextFollowLevel({ following: true, level: null, width }), 'street');
  assert.deepEqual(FOLLOW_SPANS, { street: 400, area: 2000 });
});

test('viewAt: centered at the span and aspect, within the limits', () => {
  const v = viewAt({ x: 1000, y: 500 }, 400, 0.5);
  assert.deepEqual(v, { x: 800, y: 100, w: 400, h: 800 });
  const fit = { x: 0, y: 0, w: 1000, h: 2000 };
  // Spans clamped: in to minSpan, out to maxSpan (twice the fit without an area).
  near(viewAt({ x: 500, y: 1000 }, 50, 0.5, viewLimits(fit)).w, 150);
  near(viewAt({ x: 500, y: 1000 }, 9000, 0.5, viewLimits(fit)).w, 2000);
  // Without an area: the center kept within the fit grown by its size.
  const far = viewAt({ x: 5000, y: 1000 }, 400, 0.5, viewLimits(fit));
  near(far.x + far.w / 2, 2000);
  // With edges: the view stays inside the bound, so `p` near the edge is off center.
  const lim = viewLimits(fit, { area: { x: 0, y: 0, w: 4000, h: 4000 }, aspect: 0.5 });
  const e = viewAt({ x: 50, y: 2000 }, 400, 0.5, lim);
  near(e.x, 0); near(e.y, 1600);
});

test('viewShiftPx: how far the centers are apart, in screen pixels', () => {
  const a = { x: 0, y: 0, w: 400, h: 800 };
  assert.equal(viewShiftPx(a, a, 400), 0);
  near(viewShiftPx(a, { ...a, x: 2 }, 400), 2);
  near(viewShiftPx(a, { ...a, y: 3, x: 4 }, 200), 2.5);
});

const inside = (v, p) => p.x >= v.x && p.x <= v.x + v.w && p.y >= v.y && p.y <= v.y + v.h;
test('routeMapModel fitAlso: trip + me, the first view while near, without a walk to you', () => {
  const legs = [{ route: 'Orange', direction_id: 0, stop: 'a', alight: 'b', color: 'ED8B00', label: 'Orange' }];
  const fallback = [[{ id: 'a', name: 'A', lat: 42.40, lon: -71.07 }, { id: 'b', name: 'B', lat: 42.36, lon: -71.06 }]];
  const plain = routeMapModel({ legs, fallback, aspect: 1 });
  assert.deepEqual(plain.fits, { trip: plain.view, me: null });
  // Near (1.5 km north of A): trip + me, between ME_MIN and ZOOMED_OUT times as wide, is the view.
  const me = { lat: 42.4135, lon: -71.07 };
  const m = routeMapModel({ legs, fallback, aspect: 1, fitAlso: [me] });
  assert.deepEqual(m.walks, []);
  assert.deepEqual(m.fits.trip, plain.view);
  assert.ok(m.fits.me.w >= m.fits.trip.w * ME_MIN && m.fits.me.w <= m.fits.trip.w * ZOOMED_OUT);
  assert.deepEqual(m.view, m.fits.me);
  assert.ok(inside(m.view, mapPoint(m, me)));
  // Far (8 km north): trip + me exists but the view is the trip alone.
  const far = { lat: 42.47, lon: -71.10 };
  const f = routeMapModel({ legs, fallback, aspect: 1, fitAlso: [far] });
  assert.ok(f.fits.me.w > f.fits.trip.w * ZOOMED_OUT);
  assert.deepEqual(f.view, f.fits.trip);
  assert.ok(inside(f.fits.me, mapPoint(f, far)) && !inside(f.view, mapPoint(f, far)));
  // Inside the trip's fit: no trip + me (the two would look the same).
  const within = routeMapModel({ legs, fallback, aspect: 1, fitAlso: [{ lat: 42.38, lon: -71.065 }] });
  assert.equal(within.fits.me, null);
  assert.deepEqual(within.view, plain.view);
  // Missing or invalid: none.
  assert.equal(routeMapModel({ legs, fallback, fitAlso: [null, { lat: NaN, lon: 1 }] }).fits.me, null);
});

test('routeMapModel fits with fitFrom: the rest of the ride, and you with it', () => {
  const bus = [{ id: 's0', name: 'S0', lat: 42.39, lon: -71.08 }, { id: 's1', name: 'S1', lat: 42.4015, lon: -71.067 }];
  const train = [{ id: 'r0', name: 'Station', lat: 42.402, lon: -71.0663 }, { id: 'r2', name: 'End', lat: 42.41, lon: -71.0663 }];
  const args = { legs: [{ route: '132', stop: 's0', alight: 's1' }, { route: 'Orange', stop: 'r0', alight: 'r2' }], fallback: [bus, train], finished: 1, fitFrom: 1, aspect: 1, width: 340 };
  const rest = routeMapModel(args);
  const me = { lat: 42.416, lon: -71.0663 };
  const m = routeMapModel({ ...args, fitAlso: [me] });
  assert.deepEqual(m.fits.trip, rest.view);
  assert.ok(!inside(m.fits.trip, m.stops.find(s => s.name === 'S0')));
  assert.ok(m.fits.me && inside(m.fits.me, mapPoint(m, me)));
});

test('mapFits, firstFit, fitChoice: the two fits and the first view', () => {
  const trip = { x: 0, y: 0, w: 1000, h: 1000 };
  assert.equal(mapFits(trip, null).me, null);
  assert.equal(mapFits(trip, { ...trip, w: 1099 }).me, null);
  assert.equal(mapFits(trip, { ...trip, w: 1100 }).me.w, 1100);
  assert.equal(firstFit(mapFits(trip, { ...trip, w: 1500 })), 'me');
  assert.equal(firstFit(mapFits(trip, { ...trip, w: 1501 })), 'trip');
  assert.equal(firstFit(mapFits(trip, null)), 'trip');
  const near = mapFits(trip, { ...trip, w: 1200 }), far = mapFits(trip, { ...trip, w: 3000 }), none = mapFits(trip, null);
  assert.equal(fitChoice(near, 'first'), 'me');
  assert.equal(fitChoice(far, 'first'), 'trip');
  assert.equal(fitChoice(far, 'me'), 'me');
  assert.equal(fitChoice(none, 'me'), 'trip');
  assert.equal(fitChoice(near, 'trip'), 'trip');
});

test('fitTap: from a moved view the first view, at a fit the other one', () => {
  const trip = { x: 0, y: 0, w: 1000, h: 1000 };
  const near = mapFits(trip, { ...trip, w: 1200 }), far = mapFits(trip, { ...trip, w: 3000 }), none = mapFits(trip, null);
  for (const fits of [none, near, far]) assert.equal(fitTap({ fits, mode: 'me', moved: true }), 'first');
  assert.equal(fitTap({ fits: none, mode: 'first', moved: false }), null);
  assert.equal(fitTap({ fits: none, mode: 'me', moved: false }), null);
  assert.equal(fitTap({ fits: near, mode: 'first', moved: false }), 'trip'); // the first view is trip + me
  assert.equal(fitTap({ fits: far, mode: 'first', moved: false }), 'me');
  assert.equal(fitTap({ fits: far, mode: 'me', moved: false }), 'trip');
  assert.equal(fitTap({ fits: near, mode: 'trip', moved: false }), 'me');
});

test('sameView: centers and widths under 2 px apart on screen', () => {
  const a = { x: 0, y: 0, w: 400, h: 800 };
  assert.ok(sameView(a, a, 400));
  assert.ok(sameView(a, { ...a, x: 1.9 }, 400));
  assert.ok(!sameView(a, { ...a, x: 2 }, 400));
  assert.ok(sameView(a, { ...a, w: 401.9, x: -0.95 }, 400));
  assert.ok(!sameView(a, { ...a, w: 402 }, 400));
});

test('placeLabel: a place\'s name up to its first comma', () => {
  assert.equal(placeLabel('243 Condor St, East Boston'), '243 Condor St');
  assert.equal(placeLabel('Current location'), 'Current location');
  assert.equal(placeLabel(undefined), null);
  assert.equal(placeLabel(''), null);
  assert.equal(placeLabel(', x'), null);
});

test('fitView boxes: marks of a fixed pixel size fit too', () => {
  const pts = [{ x: 0, y: 0 }, { x: 1000, y: 0 }];
  const plain = fitView(pts, { pad: 0, aspect: 2 });
  assert.deepEqual(fitView(pts, { pad: 0, aspect: 2, boxes: [] }), plain);
  assert.deepEqual(fitView(pts, { pad: 0, aspect: 2, boxes: [{ x: 1000, y: 0, left: 0, right: 50, up: 30, down: 0 }] }), plain); // no width
  const v = fitView(pts, { pad: 0, aspect: 2, width: 200, boxes: [{ x: 1000, y: 0, left: 0, right: 50, up: 30, down: 0 }] });
  const m = v.w / 200;
  assert.ok(1000 + 50 * m <= v.x + v.w + 1e-6);
  assert.ok(0 - 30 * m >= v.y - 1e-6);
  assert.ok(v.w > 1000);
});

test('routeMapModel: start and end pins at the walks\' places, labeled away from the walk; faded start once riding; inside the fit', () => {
  const legs = [{ route: 'Orange', direction_id: 0, stop: 'a', alight: 'b', color: 'ED8B00', label: 'Orange' }];
  const fallback = [[{ id: 'a', name: 'A', lat: 42.40, lon: -71.07 }, { id: 'b', name: 'B', lat: 42.36, lon: -71.06 }]];
  // West of A, east of B: the labels on the far sides (left of the start, right of the end).
  const start = { lat: 42.401, lon: -71.08, name: 'Main St, Melrose' }, end = { lat: 42.359, lon: -71.05, name: 'Current location' };
  const m = routeMapModel({ legs, fallback, start, end, finished: 1, width: 340, aspect: 1.7 });
  assert.deepEqual(m.places.map(p => [p.kind, p.onStop, p.label, p.side, p.faded]),
    [['start', false, 'Main St', 'left', true], ['end', false, 'Current location', 'right', false]]);
  const walk = k => m.walks.find(w => w.kind === k);
  assert.deepEqual([m.places[0].x, m.places[0].y], [walk('start').from.x, walk('start').from.y]);
  assert.deepEqual([m.places[1].x, m.places[1].y], [walk('end').to.x, walk('end').to.y]);
  // Each pin and its label inside the view.
  const mpp = m.view.w / 340;
  for (const p of m.places) {
    const lw = PIN_LABEL_X + 7 * p.label.length;
    const left = p.side === 'left' ? lw : PIN_BOX.left, right = p.side === 'right' ? lw : PIN_BOX.right;
    assert.ok(p.x - left * mpp >= m.view.x - 1e-6 && p.x + right * mpp <= m.view.x + m.view.w + 1e-6);
    assert.ok(p.y - PIN_BOX.up * mpp >= m.view.y - 1e-6 && p.y <= m.view.y + m.view.h + 1e-6);
  }
  assert.ok(m.view.w >= routeMapModel({ legs, fallback, start, end, aspect: 1.7 }).view.w);
  // Mirrored: east of the start, the label on the right.
  const east = routeMapModel({ legs, fallback, start: { ...start, lon: -71.06 } });
  assert.equal(east.places[0].side, 'right');
});

test('routeMapModel: without walks the pins sit on the first and last stops, unlabeled', () => {
  const a = [{ id: 'x0', name: 'A', lat: 42.40, lon: -71.07 }, { id: 'x1', name: 'Hub', lat: 42.41, lon: -71.07 }];
  const b = [{ id: 'y0', name: 'Hub', lat: 42.41, lon: -71.0701 }, { id: 'y1', name: 'B', lat: 42.42, lon: -71.07 }];
  const m = routeMapModel({ legs: [{ stop: 'x0', alight: 'x1' }, { stop: 'y0', alight: 'y1' }], fallback: [a, b] });
  assert.deepEqual(m.places.map(p => [p.kind, p.onStop, p.label, p.faded]), [['start', true, null, false], ['end', true, null, false]]);
  const at = name => { const s = m.stops.find(x => x.name === name); return [s.x, s.y]; };
  assert.deepEqual([m.places[0].x, m.places[0].y], at('A'));
  assert.deepEqual([m.places[1].x, m.places[1].y], at('B'));
  assert.deepEqual(routeMapModel({ legs: [{ stop: 'x0', alight: 'x1' }], shapes: [], fallback: [] }).places, []);
});

test('vehicleRouteLabel: a Green branch\'s letter, a bus also route\'s id, else the leg\'s label', () => {
  const green = { route: 'Green-B', label: 'Green B' };
  assert.equal(vehicleRouteLabel(green, 'Green-C'), 'C');
  assert.equal(vehicleRouteLabel(green, 'Green-B'), 'B');
  assert.equal(vehicleRouteLabel(green, null), 'GL B');
  const bus = { route: '116', label: 'Bus 116' };
  assert.equal(vehicleRouteLabel(bus, '117'), '117');
  assert.equal(vehicleRouteLabel(bus, '116'), '116');
  assert.equal(vehicleRouteLabel({ route: 'Orange', label: 'Orange' }, 'Orange'), 'OL');
  assert.equal(vehicleRouteLabel({ route: 'CR-Lowell', label: 'CR Lowell' }, 'CR-Lowell'), 'CR');
});

test('routeMapModel incoming: a rail leg\'s trains coming toward the stop and its other stations, no line', () => {
  const kept = trimShapesDoc(doc());
  const now = 1_000;
  const v = (id, k, off = 0.0004) => ({ id, tripId: id, route: 'Orange', lat: LINE[k].lat + off, lon: -71.07, updatedAt: now });
  const leg = { route: 'Orange', stop: 's2', alight: 's3', label: 'Orange', color: 'ED8B00' };
  const vehicles = [[v('coming', 0, 0), v('in', 2), v('past', 4)]];
  const m = routeMapModel({ legs: [leg], shapes: [kept], vehicles, nowMs: now, incoming: true, mine: ['coming'] });
  assert.deepEqual(m.vehicles.map(x => [x.id, x.label, x.mine]), [['in', 'OL', false], ['coming', 'OL', true]]); // never past the drop-off
  assert.deepEqual(m.legs.map(l => !!l.off), [false]); // no line outside the stretch
  assert.deepEqual(m.stops.map(s => [s.id, !!s.off]), [['s0', true], ['s1', true], ['s2', false], ['s3', false], ['s4', true]]);
  const plain = routeMapModel({ legs: [leg], shapes: [kept], vehicles, nowMs: now });
  assert.deepEqual(plain.vehicles.map(x => x.id), ['in']);
  assert.deepEqual(plain.stops.map(s => s.id), ['s2', 's3']);
  assert.deepEqual(m.view, plain.view);
});

// A branch joining LINE at s1 from the west: c0, c1, then s1..s4 (the Green C onto the trunk).
const BRANCH = [{ id: 'c0', name: 'C 0', lat: 42.4, lon: -71.074 }, { id: 'c1', name: 'C 1', lat: 42.4005, lon: -71.072 }];
const BOTH = [...LINE, ...BRANCH];

test('routeMapModel also (rail): a branch\'s trains on its own pattern, labeled by letter; shared stations once', () => {
  const now = 1_000;
  const b = trimShapesDoc(doc({ line: BOTH, parent: { s1: 'place-s1', s2: 'place-s2', s3: 'place-s3' } }));
  // The C pattern's trunk platforms are other ids under the same parent stations.
  const cLine = [...BRANCH, ...LINE.slice(1).map(s => ({ ...s, id: `${s.id}c` }))];
  const c = trimShapesDoc(doc({ line: cLine, patterns: [{ id: 'pc', canonical: true, typicality: 1, stops: cLine.map(s => s.id) }], parent: { s1c: 'place-s1', s2c: 'place-s2', s3c: 'place-s3', s4c: 's4' } }));
  const leg = { route: 'Green-B', stop: 'place-s1', alight: 'place-s3', label: 'Green B', color: '00843D' };
  const vehicles = [[
    { id: 'vc', tripId: 'vc', route: 'Green-C', lat: BRANCH[0].lat, lon: BRANCH[0].lon + 0.0003, updatedAt: now },
    { id: 'vb', tripId: 'vb', route: 'Green-B', lat: LINE[0].lat + 0.0004, lon: -71.07, updatedAt: now },
  ]];
  const m = routeMapModel({ legs: [leg], shapes: [b], vehicles, nowMs: now, incoming: true, also: [[{ route: 'Green-C', shapes: c }]] });
  assert.deepEqual(m.vehicles.map(x => [x.id, x.label]).sort(), [['vb', 'B'], ['vc', 'C']]);
  const vc = m.vehicles.find(x => x.id === 'vc'), c0 = projector(m.origin.lat, m.origin.lon).toXY(BRANCH[0]);
  assert.ok(Math.hypot(vc.x - c0.x, vc.y - c0.y) < 30); // on the branch, before the trunk
  assert.deepEqual(m.legs.map(l => !!l.off), [false]); // no line for a rail also route
  // Shared stations once: s4 (B's) and s4c (parent s4); the C branch's own stations off.
  assert.deepEqual(m.stops.map(s => [s.id, !!s.off]), [['s0', true], ['s1', false], ['s2', false], ['s3', false], ['s4', true], ['c0', true], ['c1', true]]);
  // Without the also shapes, the C train isn't on the B pattern.
  const alone = routeMapModel({ legs: [leg], shapes: [b], vehicles, nowMs: now, incoming: true });
  assert.deepEqual(alone.vehicles.map(x => x.id), ['vb']);
  assert.deepEqual(alone.view, m.view);
});

test('routeMapModel also (bus): the other route\'s whole line faded, its stops once, its buses labeled by route', () => {
  const now = 1_000;
  const main = trimShapesDoc(doc());
  const other = trimShapesDoc(doc({ line: BOTH, patterns: [{ id: 'p117', canonical: true, typicality: 1, stops: ['c0', 'c1', 's1', 's2', 's3'] }] }));
  const leg = { route: '116', stop: 's1', alight: 's3', label: 'Bus 116', color: 'FFC72C' };
  const vehicles = [[
    { id: 'b117', tripId: 't117', route: '117', lat: BRANCH[0].lat, lon: BRANCH[0].lon + 0.0003, updatedAt: now },
    { id: 'b116', tripId: 't116', route: '116', lat: LINE[2].lat, lon: -71.0703, updatedAt: now },
  ]];
  const m = routeMapModel({ legs: [leg], shapes: [main], vehicles, nowMs: now, mine: ['t117'], also: [[{ route: '117', shapes: other }, { route: '999', shapes: null }]] });
  const off = m.legs.filter(l => l.off);
  assert.equal(off.length, 3); // the main line's two ends, and 117's whole line
  assert.ok(off.every(l => l.faded));
  assert.ok(off.some(l => l.path.length === 5));
  assert.deepEqual(m.stops.filter(s => s.off).map(s => s.id), ['s0', 's4', 'c0', 'c1']);
  assert.deepEqual(m.vehicles.map(x => [x.id, x.label, x.mine]), [['b116', '116', false], ['b117', '117', true]]);
  // Without `also`, the 117 bus (off the 116's line) isn't drawn: setup's maps.
  assert.deepEqual(routeMapModel({ legs: [leg], shapes: [main], vehicles, nowMs: now }).vehicles.map(x => x.id), ['b116']);
});

// The ridden vehicle at your GPS position (2026-11-12): a path north, `along` meters up it.
const NORTH = [{ x: 0, y: 0 }, { x: 0, y: -2000 }];
const up = (along, off = 0) => ({ x: off, y: -along });
const NOW = 1_000_000;
const gpsFix = (along, o = {}) => ({ ...up(along, o.off ?? 20), accuracy: o.accuracy ?? 10, at: o.at ?? NOW - 1000 });

test('rideMarker: a counted fix snaps onto the line, heading along it, and becomes the hold', () => {
  const m = rideMarker({ path: NORTH, fix: gpsFix(300), vehicle: up(100), left: true, hold: null, nowMs: NOW });
  assert.ok(m.point);
  assert.ok(Math.abs(m.point.x) < 1e-9 && Math.abs(m.point.y + 300) < 1e-9);
  assert.equal(m.heading, pathHeading(NORTH, 0));
  assert.equal(m.along, 300); // the point's meters from the stretch's start (the map model's basis)
  assert.deepEqual(m.hold, { x: m.point.x, y: m.point.y, at: NOW - 1000 });
});

test('rideMarker: each gate, at its limit and just past it', () => {
  const none = { point: null, heading: 0, hold: null, along: null };
  const run = (o = {}) => rideMarker({ path: NORTH, fix: gpsFix(300, o), vehicle: o.vehicle === undefined ? up(100) : o.vehicle, left: o.left ?? true, hold: o.hold ?? null, nowMs: NOW });
  assert.equal(run({ accuracy: GPS_MAX_ACCURACY_METERS }).point !== null, true);
  assert.deepEqual(run({ accuracy: GPS_MAX_ACCURACY_METERS + 1 }), none);
  assert.equal(run({ at: NOW - RIDE_GPS_MAX_AGE_MS }).point !== null, true);
  assert.deepEqual(run({ at: NOW - RIDE_GPS_MAX_AGE_MS - 1 }), none);
  assert.equal(run({ off: RIDE_GPS_LINE_METERS }).point !== null, true);
  assert.deepEqual(run({ off: RIDE_GPS_LINE_METERS + 1 }), none);
  assert.deepEqual(run({ left: false }), none);
  // The vehicle 1 km from the fix (the fix 20 m off the line, the vehicle on it).
  const d = Math.sqrt(RIDE_GPS_VEHICLE_METERS ** 2 - 20 ** 2);
  assert.equal(run({ vehicle: up(300 + d - 0.01) }).point !== null, true);
  assert.deepEqual(run({ vehicle: up(300 + d + 1) }), none);
  // Not in /vehicles: no marker, a hold too.
  assert.deepEqual(run({ vehicle: null }), none);
  assert.deepEqual(run({ vehicle: null, hold: { ...up(300), at: NOW - 1000 } }), none);
});

test('rideMarker: without a counted fix, the hold stays until the vehicle passes it or 60 s', () => {
  const hold = { ...up(300), at: NOW - 30_000 };
  const run = (o = {}) => rideMarker({ path: NORTH, fix: o.fix ?? null, vehicle: up(o.vehicle ?? 200), left: true, hold: o.hold ?? hold, nowMs: NOW });
  const held = run();
  assert.ok(held.point);
  assert.deepEqual(held.point, { x: 0, y: -300 });
  assert.equal(held.hold, hold);
  assert.equal(held.along, 300); // the hold's own progress, kept (not re-projected)
  assert.equal(run({ fix: gpsFix(320, { accuracy: 80 }) }).point !== null, true); // a fix that doesn't count
  assert.equal(run({ vehicle: 300 }).point !== null, false); // reached
  assert.equal(run({ vehicle: 450 }).hold, null);
  assert.equal(run({ hold: { ...up(300), at: NOW - RIDE_GPS_HOLD_MS } }).point !== null, false);
  assert.equal(run({ hold: { ...up(300), at: NOW - RIDE_GPS_HOLD_MS + 1 } }).point !== null, true);
});

test('rideMarker: never backwards; a fix behind the hold keeps the hold\'s point with the fix\'s time', () => {
  const m = rideMarker({ path: NORTH, fix: gpsFix(250), vehicle: up(100), left: true, hold: { ...up(300), at: NOW - 5000 }, nowMs: NOW });
  assert.ok(m.point);
  assert.ok(Math.abs(m.point.y + 300) < 1e-9);
  assert.equal(m.hold.at, NOW - 1000);
  assert.equal(m.along, 300); // the hold's progress, not the fix's (250)
});

test('rideMarker: the heading of the segment it\'s snapped to', () => {
  const bent = [{ x: 0, y: 0 }, { x: 0, y: -500 }, { x: 500, y: -500 }];
  const m = rideMarker({ path: bent, fix: { x: 300, y: -490, accuracy: 10, at: NOW }, vehicle: { x: 100, y: -500 }, left: true, hold: null, nowMs: NOW });
  assert.equal(m.heading, pathHeading(bent, 1));
  assert.equal(m.heading, 0); // east
  near(m.along, 800); // 500 m up the first segment, 300 m along the second
});

test('routeMapModel ride: the ridden vehicle at the snapped fix, the hold in lat/lon', () => {
  const kept = trimShapesDoc(doc());
  const now = 1_000;
  const leg = { route: 'Orange', stop: 's0', alight: 's4', label: 'Orange', color: 'ED8B00' };
  const veh = (id, k) => ({ id, tripId: id, route: 'Orange', lat: LINE[k].lat, lon: -71.07, updatedAt: now });
  const vehicles = [[veh('mine', 1), veh('other', 3)]];
  const fix = { lat: LINE[2].lat, lon: -71.0702, accuracy: 10, at: now };
  const base = { legs: [leg], shapes: [kept], vehicles, nowMs: now, mine: ['mine'] };
  const plain = routeMapModel(base);
  assert.equal(plain.ride, null);
  assert.ok(plain.vehicles.every(v => !v.gps));
  const m = routeMapModel({ ...base, ride: { leg: 0, fix, left: true, hold: null } });
  const mine = m.vehicles.find(v => v.id === 'mine');
  const at = mapPoint(m, { lat: LINE[2].lat, lon: -71.07 });
  assert.equal(mine.gps, true);
  assert.ok(Math.hypot(mine.x - at.x, mine.y - at.y) < 1);
  assert.deepEqual(m.vehicles.find(v => v.id === 'other'), plain.vehicles.find(v => v.id === 'other'));
  assert.equal(m.ride.gps, true);
  assert.ok(Math.abs(m.ride.hold.lat - LINE[2].lat) < 1e-5 && Math.abs(m.ride.hold.lon + 71.07) < 1e-5);
  assert.equal(m.ride.hold.at, now);
  assert.deepEqual(m.view, plain.view);
  // Held: the next draw without a counted fix keeps it.
  const held = routeMapModel({ ...base, ride: { leg: 0, fix: null, left: true, hold: m.ride.hold } });
  assert.ok(Math.hypot(held.vehicles.find(v => v.id === 'mine').x - at.x, held.vehicles.find(v => v.id === 'mine').y - at.y) < 1);
  // The ride's vehicle not in /vehicles: no marker of yours.
  const gone = routeMapModel({ ...base, vehicles: [[veh('other', 3)]], ride: { leg: 0, fix, left: true, hold: null } });
  assert.ok(!gone.vehicles.some(v => v.mine));
  assert.equal(gone.ride.gps, false);
  // Another leg's ride: nothing changes here.
  assert.ok(routeMapModel({ ...base, ride: { leg: 1, fix, left: true, hold: null } }).vehicles.every(v => !v.gps));
});

test('routeMapModel ride: the marker\'s along is the stretch\'s own progress, the stretch\'s start added (2026-11-21)', () => {
  // The pattern A -> B -> C -> A -> D: the boarding stop C is 200 m in, the stretch goes back over
  // A, then on to the drop-off D. A GPS fix at A is on the stretch's second pass of A; on the whole
  // pattern that is 400 m in (the point alone would say 0 m, before the boarding stop), so the
  // model adds the marker's own `along` (rideMarker) to the stretch's start (`split.from`).
  const now = 1_000;
  const line = [0, 1, 2, 3].map(k => ({ id: `s${k}`, name: `Stop ${k}`, lat: Math.round((42.4 + k * 0.001) * 1e5) / 1e5, lon: -71.07 }));
  const kept = trimShapesDoc(doc({ line, patterns: [{ id: 'p1', canonical: true, typicality: 1, stops: ['s0', 's1', 's2', 's0', 's3'] }] }));
  const leg = { route: '132', stop: 's2', alight: 's3', label: 'Bus 132', color: 'FFC72C' };
  const bus = { id: 'mine', tripId: 'mine', route: '132', lat: line[1].lat, lon: line[1].lon, updatedAt: now };
  const m = routeMapModel({
    legs: [leg], shapes: [kept], vehicles: [[bus]], mine: ['mine'], nowMs: now,
    ride: { leg: 0, fix: { lat: line[0].lat, lon: line[0].lon, accuracy: 10, at: now }, left: true, hold: null },
  });
  const mine = m.vehicles.find(v => v.gps);
  assert.equal(mine.gps, true);
  const P = line.map(s => mapPoint(m, s));
  const seg = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const secondPass = seg(P[0], P[1]) + seg(P[1], P[2]) + seg(P[2], P[0]); // A again, on the stretch
  near(mine.along, secondPass, 1e-6);
  near(mine.x, P[0].x, 1e-6); near(mine.y, P[0].y, 1e-6);
  // What a second projection would have said: the first pass, before the boarding stop.
  assert.ok(nearestOnPath(mine.path, mine).along < 1);
});

test('vehicleLeftBoarding: fresh, near the line and more than 50 m past the boarding stop', () => {
  const v = (p, at = NOW) => ({ ...p, at });
  assert.equal(vehicleLeftBoarding(NORTH, v(up(RIDE_LEFT_METERS)), NOW), false);
  assert.equal(vehicleLeftBoarding(NORTH, v(up(RIDE_LEFT_METERS + 1)), NOW), true);
  assert.equal(vehicleLeftBoarding(NORTH, v(up(300, 150)), NOW), true);
  assert.equal(vehicleLeftBoarding(NORTH, v(up(300, 151)), NOW), false);
  assert.equal(vehicleLeftBoarding(NORTH, v(up(300), NOW - VEHICLE_FRESH_SECONDS * 1000), NOW), true);
  assert.equal(vehicleLeftBoarding(NORTH, v(up(300), NOW - VEHICLE_FRESH_SECONDS * 1000 - 1), NOW), false);
  assert.equal(vehicleLeftBoarding(NORTH, up(300), NOW), false); // no `at`: not fresh
  assert.equal(vehicleLeftBoarding(NORTH, null, NOW), false);
  assert.equal(vehicleLeftBoarding([{ x: 0, y: 0 }], v(up(300)), NOW), false);
  assert.equal(vehicleLeftBoarding(NORTH, v({ x: 0, y: 100 }), NOW), false); // before the stretch
});

test('rideMarker: the vehicle\'s MBTA position past the boarding stop stands in for `left`', () => {
  const none = { point: null, heading: 0, hold: null, along: null };
  const run = (vehicle, o = {}) => rideMarker({ path: NORTH, fix: gpsFix(300), vehicle, left: false, hold: null, nowMs: NOW, ...o });
  assert.ok(run({ ...up(100), at: NOW }).point);
  assert.deepEqual(run({ ...up(RIDE_LEFT_METERS), at: NOW }), none);
  assert.deepEqual(run({ ...up(100), at: NOW - 91_000 }), none);
  assert.deepEqual(run({ ...up(100, 151), at: NOW }), none);
  assert.deepEqual(run(up(100)), none);
});

test('routeMapModel ride: left from the vehicle\'s MBTA position, not the stop data', () => {
  const kept = trimShapesDoc(doc());
  const now = 1_000_000;
  const leg = { route: 'Orange', stop: 's0', alight: 's4', label: 'Orange', color: 'ED8B00' };
  const veh = (k, updatedAt = now) => [{ id: 'mine', tripId: 'mine', route: 'Orange', lat: LINE[k].lat, lon: -71.07, updatedAt }];
  const fix = { lat: LINE[2].lat, lon: -71.0702, accuracy: 10, at: now };
  const run = vehicles => routeMapModel({ legs: [leg], shapes: [kept], vehicles: [vehicles], nowMs: now, mine: ['mine'], ride: { leg: 0, fix, left: false, hold: null } });
  assert.equal(run(veh(1)).vehicles.find(v => v.id === 'mine').gps, true);
  assert.equal(run(veh(1, now - 91_000)).ride.gps, false); // too old: drawn nowhere, no snap
  assert.equal(run(veh(0)).ride.gps, false); // still at the boarding stop
});

test('rideFollow: a bus at the street level, rail at the area level, with the vehicle\'s name (2026-11-19)', () => {
  assert.deepEqual(rideFollow({ route: '132', label: 'Bus 132', headsign: 'Malden' }), { mode: 'bus', level: 'street', name: 'Bus 132', noun: 'bus' });
  assert.deepEqual(rideFollow({ route: 'Orange', label: 'Orange' }), { mode: 'rail', level: 'area', name: 'the Orange Line', noun: 'train' });
  const green = { route: 'Green-B', vehicleRoute: 'Green-C', label: 'Green', routeLabels: { 'Green-C': 'Green C' } };
  assert.deepEqual(rideFollow(green), { mode: 'rail', level: 'area', name: 'the Green Line C', noun: 'train' });
  assert.deepEqual(rideFollow({ route: 'CR-Haverhill', label: 'CR Haverhill' }), { mode: 'rail', level: 'area', name: 'the Haverhill Line', noun: 'train' });
  assert.deepEqual(rideFollow({ route: '741', label: 'Silver 1' }), { mode: 'bus', level: 'street', name: 'Silver 1', noun: 'bus' });
  assert.equal(rideFollow({ route: '1', vehicleRoute: 'Red', label: 'Red' }).mode, 'rail'); // the vehicle's route decides
});

test('routeMapModel and rideFollowTarget: vehicles carry their leg; the target is the ridden vehicle of that leg', () => {
  const kept = trimShapesDoc(doc());
  const now = 1_000;
  const legs = [{ route: 'Orange', stop: 's0', alight: 's2', label: 'Orange', color: 'ED8B00' }, { route: 'Orange', stop: 's2', alight: 's4', label: 'Orange', color: 'ED8B00' }];
  const veh = (id, k) => ({ id, tripId: id, route: 'Orange', lat: LINE[k].lat, lon: -71.07, updatedAt: now });
  const base = { legs, shapes: [kept, kept], vehicles: [[veh('a', 1)], [veh('b', 3)]], nowMs: now, mine: ['a', 'b'] };
  const m = routeMapModel(base);
  assert.deepEqual(m.vehicles.map(v => [v.id, v.leg, v.mine]), [['a', 0, true], ['b', 1, true]]);
  assert.deepEqual(rideFollowTarget(m, 0), { x: m.vehicles[0].x, y: m.vehicles[0].y });
  assert.deepEqual(rideFollowTarget(m, 1), { x: m.vehicles[1].x, y: m.vehicles[1].y });
  assert.equal(rideFollowTarget(m, 2), null);
  assert.equal(rideFollowTarget(null, 0), null);
  // Another leg's vehicle is not mine: ignored.
  assert.equal(rideFollowTarget(routeMapModel({ ...base, mine: [null, 'b'] }), 0), null);
  assert.equal(rideFollowTarget(routeMapModel({ ...base, vehicles: [[], [veh('b', 3)]] }), 0), null);
  // A counted fix: the GPS point; the ride marker pushed without a listed vehicle keeps its leg.
  const fix = { lat: LINE[1].lat + 0.0003, lon: -71.07, accuracy: 10, at: now };
  const r = routeMapModel({ ...base, ride: { leg: 0, fix, left: true, hold: null } });
  const g = r.vehicles.find(v => v.id === 'a');
  assert.equal(g.gps, true);
  assert.equal(g.leg, 0);
  assert.deepEqual(rideFollowTarget(r, 0), { x: g.x, y: g.y });
  assert.notDeepEqual(rideFollowTarget(r, 0), rideFollowTarget(m, 0));
});

test('routeMapModel: each vehicle carries the route it sits on (`path`) and its `along` (2026-11-21)', () => {
  const now = 1_000;
  const check = (v, what) => {
    assert.ok(Array.isArray(v.path) && v.path.length >= 2, `${what}: no path`);
    const at = nearestOnPath(v.path, v);
    assert.ok(at.meters < 1, `${what}: ${at.meters} m off its path`);
    near(v.along, at.along);
    const p = pointAtAlong(v.path, v.along);
    near(p.x, at.point.x, 1e-6); near(p.y, at.point.y, 1e-6);
    assert.equal(v.pathKey, pathKey(v.path), `${what}: pathKey`);
  };
  const kept = trimShapesDoc(doc());
  const veh = (id, k, route = 'Orange') => ({ id, tripId: id, route, lat: LINE[k].lat, lon: -71.07, updatedAt: now });
  // A leg's stretch.
  const leg = { route: 'Orange', stop: 's1', alight: 's3', label: 'Orange', color: 'ED8B00' };
  const m = routeMapModel({ legs: [leg], shapes: [kept], vehicles: [[veh('in', 2)]], nowMs: now });
  assert.equal(m.vehicles.length, 1);
  check(m.vehicles[0], 'leg');
  assert.equal(m.vehicles[0].tripId, 'in'); // the trip, kept for the glide's identity (2026-11-21)
  // The same route shape drawn again (a redrawing answer): the same key, so the glide goes on.
  const again = routeMapModel({ legs: [leg], shapes: [kept], vehicles: [[veh('in', 2)]], nowMs: now });
  assert.equal(again.vehicles[0].pathKey, m.vehicles[0].pathKey);
  assert.notEqual(again.vehicles[0].path, m.vehicles[0].path); // another array, the same route
  // A bus leg's whole line (`extend`): a bus before the boarding stop too, on the whole pattern.
  const bus = { route: '132', stop: 's2', alight: 's3', label: 'Bus 132', color: 'FFC72C' };
  const b = routeMapModel({ legs: [bus], shapes: [kept], vehicles: [[veh('before', 0, '132'), veh('in', 3, '132')]], nowMs: now });
  assert.deepEqual(b.vehicles.map(x => x.id), ['before', 'in']);
  b.vehicles.forEach(v => check(v, `bus leg ${v.id}`));
  assert.ok(b.vehicles[1].path.length > m.vehicles[0].path.length); // the whole line, not the stretch
  // An `also` route: its bus on its own line.
  const main = trimShapesDoc(doc());
  const other = trimShapesDoc(doc({ line: BOTH, patterns: [{ id: 'p117', canonical: true, typicality: 1, stops: ['c0', 'c1', 's1', 's2', 's3'] }] }));
  const a = routeMapModel({
    legs: [{ route: '116', stop: 's1', alight: 's3', label: 'Bus 116', color: 'FFC72C' }], shapes: [main], nowMs: now,
    vehicles: [[
      { id: 'b117', tripId: 'b117', route: '117', lat: BRANCH[0].lat, lon: BRANCH[0].lon + 0.0003, updatedAt: now },
      { id: 'b116', tripId: 'b116', route: '116', lat: LINE[2].lat, lon: -71.0703, updatedAt: now },
    ]],
    also: [[{ route: '117', shapes: other }]],
  });
  assert.deepEqual(a.vehicles.map(x => x.id).sort(), ['b116', 'b117']);
  a.vehicles.forEach(v => check(v, `also ${v.id}`));
  // The ride marker at the GPS point, snapped onto the leg's stretch (its own path).
  const fix = { lat: LINE[2].lat, lon: -71.0702, accuracy: 10, at: now };
  const r = routeMapModel({ legs: [leg], shapes: [kept], vehicles: [[veh('mine', 1), veh('other', 2)]], nowMs: now, mine: ['mine'], ride: { leg: 0, fix, left: true, hold: null } });
  assert.equal(r.vehicles.find(x => x.id === 'mine').gps, true);
  r.vehicles.forEach(v => check(v, `ride ${v.id}`));
  assert.equal(r.vehicles.find(x => x.id === 'mine').tripId, 'mine'); // the marker is the leg's vehicle
  // On a bus leg the marker is on the leg's vehicles' line too (the whole pattern, not the trimmed
  // stretch), and its `along` is meters on that line: an answer from one source is comparable with
  // the other's, so a switch between them is a plain move (2026-11-21).
  const bfix = { lat: LINE[2].lat, lon: -71.0702, accuracy: 10, at: now };
  const br = routeMapModel({ legs: [bus], shapes: [kept], vehicles: [[veh('mine', 1, '132')]], mine: ['mine'], nowMs: now, ride: { leg: 0, fix: bfix, left: true, hold: null } });
  const bmine = br.vehicles.find(x => x.gps);
  check(bmine, 'bus ride');
  assert.equal(bmine.tripId, 'mine');
  assert.equal(bmine.pathKey, b.vehicles[1].pathKey); // the line the leg's vehicles sit on
  assert.ok(bmine.path.length > m.vehicles[0].path.length); // the whole pattern, not the stretch
  near(bmine.along, nearestOnPath(b.vehicles[1].path, { x: bmine.x, y: bmine.y }).along);
  // An empty map: still no vehicles and no new top-level key.
  const none = routeMapModel({ legs: [{ stop: 'x', alight: 'y' }], shapes: [], fallback: [] });
  assert.deepEqual(none.vehicles, []);
  assert.deepEqual(Object.keys(none).sort(), ['fits', 'here', 'legs', 'origin', 'places', 'ride', 'stops', 'vehicles', 'view', 'walks']);
});

test('followAsk: ask only while nothing is settled (2026-11-19)', () => {
  assert.equal(followAsk({}), 'ask');
  assert.equal(followAsk({ perm: 'prompt' }), 'ask');
  assert.equal(followAsk({ stored: true }), 'follow');
  assert.equal(followAsk({ perm: 'denied' }), 'follow');
  assert.equal(followAsk({ perm: 'granted' }), 'follow');
  assert.equal(followAsk({ off: true }), 'follow');
  assert.equal(followAsk({ here: true }), 'follow');
  assert.equal(followAsk({ asked: true }), 'follow');
  assert.equal(followAsk({ asked: true, off: false, perm: 'prompt' }), 'follow');
});
