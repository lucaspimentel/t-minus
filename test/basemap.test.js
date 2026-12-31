// The base map's build geometry (scripts/basemap-geo.mjs): simplification, merging towns into
// land and shared borders, clipping, label points and areas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simplify, simplifyRing, dissolve, clipRing, clipLine, outsideStrips, ringArea, areaKm2, labelPoint, titleCase, toMeters, tierRings, tierLines, cleanName, groupNear, labelSpot, parsePopulations, townPopulation, lineIndex, splitAlong, joinEnds } from '../scripts/basemap-geo.mjs';

// A square `km` on a side at (lon0, lat0) as a closed GeoJSON ring.
const { kx, ky } = toMeters(42.4);
const sq = (lon0, lat0, km = 1) => {
  const dx = (km * 1000) / kx, dy = (km * 1000) / ky;
  return [[lon0, lat0], [lon0 + dx, lat0], [lon0 + dx, lat0 + dy], [lon0, lat0 + dy], [lon0, lat0]];
};
const poly = ring => ({ type: 'Polygon', coordinates: [ring] });

test('simplify: ends kept, a vertex 10 m off the line dropped at 25 m, one 40 m off kept', () => {
  const line = [[-71, 42.4], [-70.99, 42.4 + 10 / ky], [-70.98, 42.4]];
  assert.deepEqual(simplify(line, 25), [line[0], line[2]]);
  const bent = [[-71, 42.4], [-70.99, 42.4 + 40 / ky], [-70.98, 42.4]];
  assert.deepEqual(simplify(bent, 25), bent);
  assert.equal(simplifyRing(sq(-71, 42.4), 25).length, 4); // the corners stay; no repeated end
});

test('dissolve: two squares sharing an edge are one outline and one border; the coast is never a border', () => {
  const a = sq(-71, 42.4), b = sq(-71 + 1000 / kx, 42.4);
  const { outline, borders } = dissolve([{ t: 'A', geometry: poly(a) }, { t: 'B', geometry: poly(b) }], f => f.t);
  assert.equal(outline.length, 1);
  assert.equal(outline[0].length, 6); // the 2 × 1 rectangle's ring, the shared edge's ends included
  assert.ok(Math.abs(ringArea(outline[0]) - 2) < 0.01);
  assert.equal(borders.length, 1);
  assert.deepEqual(borders[0].map(p => p[0].toFixed(6)), [b[0][0].toFixed(6), b[0][0].toFixed(6)]);
  // One town alone: no borders.
  assert.deepEqual(dissolve([{ t: 'A', geometry: poly(a) }], f => f.t).borders, []);
  // A town split in two pieces sharing an edge: not a border between towns.
  assert.deepEqual(dissolve([{ t: 'A', geometry: poly(a) }, { t: 'A', geometry: poly(b) }], f => f.t).borders, []);
});

test('clipRing, clipLine, outsideStrips', () => {
  // An L shape (3 unit squares) clipped to its lower row.
  const L = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
  const c = clipRing(L, [0, 0, 2, 1]);
  const area = r => Math.abs(r.reduce((m, p, i) => m + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0)) / 2;
  assert.equal(area(c), 2);
  assert.deepEqual(clipRing(L, [5, 5, 6, 6]), []);
  // A line in, out and back in: two pieces.
  const parts = clipLine([[-1, 0.5], [0.5, 0.5], [0.5, 2], [0.8, 2], [0.8, 0.5], [2, 0.5]], [0, 0, 1, 1]);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0], [[0, 0.5], [0.5, 0.5], [0.5, 1]]);
  assert.deepEqual(parts[1], [[0.8, 1], [0.8, 0.5], [1, 0.5]]);
  // The strips and the rect tile the box.
  const box = [0, 0, 10, 10], r = [3, 4, 6, 7];
  const strips = outsideStrips(box, r);
  const a = ([w, s, e, n]) => (e - w) * (n - s);
  assert.equal(strips.reduce((m, x) => m + a(x), 0) + a(r), 100);
});

test('areas, label points, names', () => {
  assert.ok(Math.abs(areaKm2([[sq(-71, 42.4)]]) - 1) < 0.005);
  assert.ok(Math.abs(areaKm2([[sq(-71, 42.4, 2), sq(-70.99, 42.405, 1)]]) - 3) < 0.02); // a hole
  // A C shape: its centroid falls in the gap; the label point stays inside.
  const C = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 2], [3, 2], [3, 3], [0, 3]];
  const p = labelPoint([[C]]);
  assert.ok(p[0] > 0 && p[0] < 1 && p[1] > 0 && p[1] < 3, JSON.stringify(p));
  const sqp = labelPoint([[sq(-71, 42.4)]]);
  assert.ok(sqp[0] > -71 && sqp[1] > 42.4);
  assert.equal(titleCase('MANCHESTER-BY-THE-SEA'), 'Manchester-by-the-Sea');
  assert.equal(titleCase('NORTH READING'), 'North Reading');
  assert.equal(titleCase('BOSTON'), 'Boston');
});

// The committed file (scripts/build-basemap.mjs, 2026-11-08): Massachusetts towns across
// commuter rail's reach, not only the bus service area.
test('basemap.json: town borders, names and coastline outside the detailed area', async () => {
  const { readFileSync } = await import('node:fs');
  const { decodePolyline } = await import('../core.js');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  const [w, s, e, n] = base.detail;
  const outside = ({ lat, lon }) => lat > n || lat < s || lon > e || lon < w;
  const names = new Map(base.names.map(x => [x.n, x]));
  for (const town of ['Gloucester', 'Newburyport', 'Worcester', 'Fitchburg', 'Fall River', 'Attleboro', 'Plymouth']) {
    assert.ok(names.has(town) && outside(names.get(town)) && names.get(town).k === 't', town);
  }
  assert.ok(names.has('Malden') && !outside(names.get('Malden'))); // the detailed area's, still there
  const pts = list => list.flatMap(decodePolyline);
  assert.ok(pts(base.towns).some(p => p.lat > n + 0.1), 'borders north of the detailed area');
  assert.ok(pts(base.coarse).some(p => p.lat > 42.6 && p.lon > -70.7), 'Cape Ann land');
  assert.equal(new Set(base.names.map(x => `${x.k}:${x.n}`)).size, base.names.length); // one name per town
});

// Lakes from Hydro_100k (2026-11-09): Hydro_Major had no Spot Pond nor the Fells reservoirs.
// Detailed lakes from MassGIS's 1:25,000 layer (2026-11-10): Hydro_100k drew the Charles between
// the Museum of Science dam and the locks as land. Hydro_100k's big lakes stay outside `detail`.
test('basemap.json: Spot Pond and the Charles between its dams are water', async () => {
  const { readFileSync } = await import('node:fs');
  const { decodePolyline } = await import('../core.js');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  const inside = (pts, { lat, lon }) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a.lat > lat) !== (b.lat > lat) && lon < ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat) + a.lon) c = !c;
    }
    return c;
  };
  const spot = { lat: 42.4557, lon: -71.0967 }; // its centroid
  assert.ok(base.lakes.some(l => inside(decodePolyline(l), spot)), 'Spot Pond');
  assert.ok(!base.lakes.some(l => inside(decodePolyline(l), { lat: 42.4655, lon: -71.0990 })), 'Melrose, not water');
  assert.ok(base.lakes.some(l => inside(decodePolyline(l), { lat: 42.3690, lon: -71.0640 })), 'the Charles between its dams');
  const [w, s, e, n] = base.detail;
  const rings = base.lakes.map(decodePolyline);
  const strictlyIn = p => p.lon > w + 1e-5 && p.lon < e - 1e-5 && p.lat > s + 1e-5 && p.lat < n - 1e-5;
  const outside = rings.filter(r => r.some(p => p.lon < w - 1e-5 || p.lon > e + 1e-5 || p.lat < s - 1e-5 || p.lat > n + 1e-5));
  assert.ok(outside.some(r => r.some(p => p.lon < -71.31)) && outside.some(r => r.some(p => p.lat > 42.6)), 'big lakes west and north of detail');
  for (const r of outside) assert.ok(!r.some(strictlyIn), 'a coarse lake ring reaches inside detail');
});

// Tiers: an inner rect at 5 m and the strips around it inside an outer rect at 20 m.
const tierSet = (inner, outer) => [{ rects: [inner], eps: 5 }, { rects: outsideStrips(outer, inner), eps: 20 }];

test('tierRings: a square across the inner rect\'s edge gives two pieces sharing that edge exactly', () => {
  const s = sq(-71.01, 42.4, 2); // ~2 km square
  const edge = -71.0; // inner rect's west edge cuts it
  const inner = [edge, 42.3, -70.9, 42.5], outer = [-71.2, 42.2, -70.8, 42.6];
  const pieces = tierRings([s.slice(0, -1)], tierSet(inner, outer));
  assert.equal(pieces.length, 2);
  for (const p of pieces) assert.ok(p.some(([x]) => x === edge), 'each piece runs along the shared edge');
  const area = r => Math.abs(ringArea(r));
  assert.ok(Math.abs(area(pieces[0]) + area(pieces[1]) - area(s.slice(0, -1))) < 1e-9); // nothing lost or doubled
});

test('tierRings / tierLines: a vertex 10 m off is kept in the 5 m tier, dropped in the 20 m tier', () => {
  const { kx: x, ky: y } = toMeters(42.4);
  const line = lon0 => [[lon0, 42.4], [lon0 + 500 / x, 42.4 + 10 / y], [lon0 + 1000 / x, 42.4]];
  const inner = [-71.0, 42.3, -70.9, 42.5], outer = [-71.2, 42.2, -70.8, 42.6];
  const t = tierSet(inner, outer);
  assert.deepEqual(tierLines([line(-70.98)], t).map(l => l.length), [3]); // inside: 5 m
  assert.deepEqual(tierLines([line(-71.15)], t).map(l => l.length), [2]); // outside: 20 m
  const ring = lon0 => [...line(lon0), [lon0 + 1000 / x, 42.41], [lon0, 42.41]];
  assert.equal(tierRings([ring(-70.98)], t)[0].length, 5);
  assert.equal(tierRings([ring(-71.15)], t)[0].length, 4);
});

test('tierLines: a line crossing from the inner rect into a strip is split in two at the edge', () => {
  const inner = [-71.0, 42.3, -70.9, 42.5], outer = [-71.2, 42.2, -70.8, 42.6];
  const parts = tierLines([[[-71.1, 42.4], [-70.95, 42.4]]], tierSet(inner, outer));
  assert.equal(parts.length, 2);
  assert.ok(parts.every(p => p.some(([px]) => px === -71.0)));
});

test('cleanName: overrides, piece suffixes, notes and " CR" dropped, title case', () => {
  const fix = { 'BOSTON PUBLIC GARDEN': 'Public Garden', 'MT AUBURN CEMETERY': 'Mount Auburn Cemetery', 'BACK BAY': null };
  assert.equal(cleanName('MIDDLESEX FELLS RESERVATION II', fix), 'Middlesex Fells Reservation');
  assert.equal(cleanName(' Boston  Public Garden ', fix), 'Public Garden');
  assert.equal(cleanName('MT AUBURN CEMETERY', fix), 'Mount Auburn Cemetery');
  assert.equal(cleanName('Back Bay', fix), null); // overridden to no name
  assert.equal(cleanName('NORWOOD POND CR', fix), 'Norwood Pond');
  assert.equal(cleanName('Nutting Lake [E.B.]', fix), 'Nutting Lake');
  assert.equal(cleanName('Sawdy Pond: Sandy Pond', fix), 'Sawdy Pond');
  assert.equal(cleanName("WORLD'S END RESERVATION", fix), "World's End Reservation");
  assert.equal(cleanName('MOUNT HOOD MEMORIAL PARK AND GOLF COURSE', fix), 'Mount Hood Memorial Park and Golf Course');
  assert.equal(cleanName('', fix), null);
  assert.equal(cleanName(null, fix), null);
  assert.equal(titleCase('MANCHESTER-BY-THE-SEA'), 'Manchester-by-the-Sea'); // towns unchanged
});

test('groupNear: same-name pieces touching or within the distance merge; far ones and other names stay apart', () => {
  const item = (name, lon, lat = 42.4) => ({ name, polygons: [[sq(lon, lat)]] });
  const km = 1000 / kx;
  const touching = groupNear([item('Fells', -71), item('Fells', -71 + km)], 100);
  assert.equal(touching.length, 1);
  assert.equal(touching[0].polygons.length, 2);
  assert.equal(groupNear([item('Fells', -71), item('Fells', -71 + km + 50 / kx)], 100).length, 1); // 50 m apart
  assert.equal(groupNear([item('Fells', -71), item('Fells', -71 + 3 * km)], 100).length, 2); // 2 km apart
  assert.equal(groupNear([item('Fells', -71), item('Blue Hills', -71 + km)], 100).length, 2);
  // Chained: A near B near C → one.
  assert.equal(groupNear([item('X', -71), item('X', -71 + 2 * km), item('X', -71 + km)], 100).length, 1);
});

test('labelSpot: a 1 km square gives about 1 km² and 1,000 m wide, labeled inside', () => {
  const s = labelSpot([[sq(-71, 42.4)]]);
  assert.ok(Math.abs(s.a - 1) < 0.01, String(s.a));
  assert.ok(Math.abs(s.m - 1000) < 5, String(s.m));
  assert.ok(s.lon > -71 && s.lon < -71 + 1000 / kx && s.lat > 42.4 && s.lat < 42.4 + 1000 / ky);
});

test('basemap.json: feature names (water, parks, harbors), merged and deduplicated', async () => {
  const { readFileSync } = await import('node:fs');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  assert.equal(base.v, 1);
  assert.ok(Array.isArray(base.features) && base.features.length > 300);
  for (const f of base.features) {
    assert.ok(typeof f.n === 'string' && f.n && ['w', 'p'].includes(f.k) && Number.isFinite(f.lat) && Number.isFinite(f.lon) && f.m > 0, JSON.stringify(f));
  }
  const of = k => new Set(base.features.filter(f => f.k === k).map(f => f.n));
  const water = of('w'), parks = of('p');
  for (const n of ['Charles River', 'Spot Pond', 'Fresh Pond', 'Jamaica Pond', 'Upper Mystic Lake', 'Chestnut Hill Reservoir', 'Mystic River', 'Neponset River']) assert.ok(water.has(n), n);
  for (const n of ['Boston Harbor', 'Dorchester Bay', 'Quincy Bay', 'Massachusetts Bay', 'Broad Sound', 'Nahant Bay', 'Lynn Harbor', 'Hingham Bay', 'Fort Point Channel', 'Salem Sound', 'Beverly Harbor', 'Cape Cod Bay', 'Plymouth Bay', 'Gloucester Harbor']) assert.ok(water.has(n), n);
  for (const n of ['Boston Common', 'Public Garden', 'Olmsted Park', 'The Riverway', 'Christopher Columbus Park', 'Castle Island', 'Danehy Park', 'Back Bay Fens', 'Franklin Park', 'Lynn Woods']) assert.ok(parks.has(n), n);
  assert.equal(base.features.filter(f => f.n === 'Middlesex Fells Reservation').length, 1); // merged across five towns
  for (const n of ['Jamaica Pond Park', 'Charles River Reservation', 'Back Bay']) assert.ok(!water.has(n) && !parks.has(n), n);
  assert.ok(![...parks].some(n => /School|Cr$/.test(n)));
  // No feature name in the older `names` (older pages would draw it as a town).
  assert.ok(base.names.every(x => x.k === 't' || x.k === 'h'));
});

test('basemap.json: the interstates, by number, across every tier', async () => {
  const { readFileSync } = await import('node:fs');
  const { decodePolyline } = await import('../core.js');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  assert.deepEqual(base.roads.map(r => r.n), ['84', '90', '93', '95', '190', '195', '290', '293', '295', '395', '495']);
  for (const r of base.roads) for (const p of r.p) assert.ok(decodePolyline(p).length >= 2, r.n);
  const [w, s, e, n] = base.detail;
  const inDetail = base.roads.find(r => r.n === '93').p.flatMap(decodePolyline).map(p => p.lon > w && p.lon < e && p.lat > s && p.lat < n);
  assert.ok(inDetail.includes(true) && inDetail.includes(false));
});

const CENSUS = [
  'SUMLEV,STATE,NAME,ESTIMATESBASE2020',
  '040,25,Massachusetts,7033469',
  '061,25,Boston city,678617',
  '061,25,Barnstable Town city,48914',
  '061,25,Bourne town,20458',
  '061,25,Townsend town,9127',
  '061,25,Watertown Town city,35329',
  '061,25,Manchester-by-the-Sea town,5395',
  '061,25,Agawam Town city,28692',
  '162,25,Agawam Town city,1',
  '061,25,Nowhere town,0',
  '',
];

test('parsePopulations: the county subdivisions by town name; other levels and bad numbers left out; CRLF; a missing column throws', () => {
  const want = [['Boston', 678617], ['Barnstable', 48914], ['Bourne', 20458], ['Townsend', 9127], ['Watertown', 35329], ['Manchester-by-the-Sea', 5395], ['Agawam', 28692]];
  assert.deepEqual([...parsePopulations(CENSUS.join('\n'))], want);
  assert.deepEqual([...parsePopulations(CENSUS.join('\r\n'))], want);
  for (const column of ['SUMLEV', 'NAME', 'ESTIMATESBASE2020'])
    assert.throws(() => parsePopulations(CENSUS.join('\n').replace(column, 'OTHER')), new RegExp(column));
});

test('townPopulation: the number, or an error naming an unknown town', () => {
  const pops = parsePopulations(CENSUS.join('\n'));
  assert.equal(townPopulation(pops, 'Boston'), 678617);
  assert.throws(() => townPopulation(pops, 'Atlantis'), /no 2020 population for Atlantis/);
});

test('basemap.json: every town has a 2020 population, no neighborhood does; Boston the largest', async () => {
  const { readFileSync } = await import('node:fs');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  const towns = base.names.filter(x => x.k === 't');
  assert.ok(towns.length > 200 && towns.every(x => Number.isInteger(x.pop) && x.pop > 0));
  assert.ok(base.names.filter(x => x.k === 'h').every(x => !('pop' in x)));
  assert.equal(towns.find(x => x.n === 'Boston').pop, 678617);
  assert.equal(Math.max(...towns.map(x => x.pop)), 678617);
});

// The other highways' cut and join (2026-12-30). An interstate running east along 42.4, and
// points given in meters east and north of its west end.
const at = (x, y) => [-71 + x / kx, 42.4 + y / ky];
const interstate = lineIndex([[at(0, 0), at(5000, 0)]]);
const metersTo = p => interstate(p, Infinity).d;
const length = l => l.slice(1).reduce((m, p, i) => m + Math.hypot((p[0] - l[i][0]) * kx, (p[1] - l[i][1]) * ky), 0);

test('lineIndex: the nearest point under the limit, or null; a segment of no length', () => {
  const hit = interstate(at(1000, 300), 600);
  assert.ok(Math.abs(hit.d - 300) < 1);
  assert.ok(Math.abs((hit.p[0] - at(1000, 0)[0]) * kx) < 1 && Math.abs((hit.p[1] - 42.4) * ky) < 1);
  assert.equal(interstate(at(1000, 300), 200), null);
  assert.ok(Math.abs(lineIndex([[at(0, 0), at(0, 0)]])(at(0, 40), 100).d - 40) < 0.5);
  // Past the first chunk of segments.
  const long = lineIndex([Array.from({ length: 50 }, (_, i) => at(i * 100, 0))]);
  assert.ok(Math.abs(long(at(4500, 70), 100).d - 70) < 0.5);
});

test('splitAlong: cut where the line runs along; a crossing is not; wholly along', () => {
  // Along for 2 km, then away to the north.
  const cut = splitAlong([at(0, 0), at(2000, 0), at(3000, 800)], interstate);
  assert.equal(cut.off.length, 1);
  assert.ok(metersTo(cut.off[0][0]) <= 20);
  assert.equal(cut.off[0].at(-1)[0], at(3000, 800)[0]);
  assert.equal(cut.along.length, 1);
  assert.ok(Math.abs(length(cut.along[0]) - 2000) < 60, `${length(cut.along[0])}`);
  const crossing = splitAlong([at(1000, -500), at(1000, 500)], interstate);
  assert.equal(crossing.off.length, 1);
  assert.deepEqual(crossing.along, []);
  assert.deepEqual(splitAlong([at(100, 5), at(4000, 5)], interstate).off, []);
  // A run shorter than a crossing's limit, but at the line's end: cut too.
  const start = splitAlong([at(0, 0), at(200, 0), at(1000, 800)], interstate);
  assert.deepEqual([start.off.length, start.along.length], [1, 1]);
  assert.ok(start.off[0][0][0] > at(150, 0)[0] && metersTo(start.off[0][0]) <= 20);
});

test('joinEnds: a near end, and a dangling one, joined; a connected or far end left', () => {
  const dangling = [at(1000, 350), at(1000, 2000)];
  const close = [at(2000, 15), at(2000, 2000)];
  const linked = [at(3000, 300), at(3000, 2000)], next = [at(3000, 300), at(3200, 900)];
  const far = [at(4000, 700), at(4000, 2000)];
  const input = [dangling, close, linked, next, far];
  const before = JSON.stringify(input);
  const [a, b, c, d, e] = joinEnds(input, interstate);
  assert.equal(JSON.stringify(input), before);
  for (const [joined, line] of [[a, dangling], [b, close]]) {
    assert.equal(joined.length, 3);
    assert.ok(metersTo(joined[0]) < 0.1);
    assert.deepEqual(joined.slice(1), line);
  }
  assert.deepEqual([c, d, e], [linked, next, far]);
});

test('basemap.json: the other highways, cut along the interstates and joined to them', async () => {
  const { readFileSync } = await import('node:fs');
  const { decodePolyline } = await import('../core.js');
  const base = JSON.parse(readFileSync(new URL('../basemap.json', import.meta.url), 'utf8'));
  const decode = p => decodePolyline(p).map(q => [q.lon, q.lat]);
  assert.deepEqual(base.highways.map(h => h.k + h.n), ['u1', 's2', 'u3', 's3', 's24', 's128']);
  for (const h of base.highways) {
    for (const p of [...h.p, ...(h.shared?.p ?? [])]) assert.ok(decode(p).length >= 2, h.n);
    assert.equal(h.shared?.n, h.n === '128' ? '95' : undefined);
  }
  const [u1, s2, u3, s3, s24, s128] = base.highways.map(h => h.p.map(decode));
  const span = lines => {
    const pts = lines.flat(), lon = pts.map(p => p[0]), lat = pts.map(p => p[1]);
    return { w: Math.min(...lon), e: Math.max(...lon), s: Math.min(...lat), n: Math.max(...lat) };
  };
  const one = span(u1), two = span(s2), us3 = span(u3), ma3 = span(s3), own = span(s128);
  assert.ok(one.s >= 42.36 && one.n <= 42.517 && one.w >= -71.07, JSON.stringify(one));
  assert.ok(us3.s > 42.47 && us3.n > 42.7, JSON.stringify(us3));
  assert.ok(ma3.n < 42.24 && ma3.s < 41.81, JSON.stringify(ma3));
  assert.ok(Math.abs(two.w + 72.14) < 0.01 && Math.abs(two.e + 71.16) < 0.01, JSON.stringify(two));
  assert.ok(own.w > -70.99 && own.e > -70.66, JSON.stringify(own));
  const drawn = Object.fromEntries(base.roads.map(r => [r.n, lineIndex(r.p.map(decode))]));
  const off = (n, p) => drawn[n](p, Infinity).d;
  // Where they leave their interstate, they touch it.
  const ends = lines => lines.flatMap(l => [l[0], l.at(-1)]);
  const [south1] = ends(u1).sort((a, b) => a[1] - b[1]);
  assert.ok(off('93', south1) < 5, `u1 ${off('93', south1)}`);
  for (const p of ends(u3).sort((a, b) => a[1] - b[1]).slice(0, 2)) assert.ok(off('95', p) < 5, `u3 ${off('95', p)}`);
  for (const p of ends(s3).sort((a, b) => b[1] - a[1]).slice(0, 2)) assert.ok(off('93', p) < 5, `s3 ${off('93', p)}`);
  for (const p of ends(s128).sort((a, b) => a[0] - b[0]).slice(0, 2)) assert.ok(off('95', p) < 5, `s128 ${off('95', p)}`);
  // Route 2 has no hole from end to end (Concord's stretch isn't freeway).
  const dense = lines => lines.flatMap(l => [l[0], ...l.slice(1).flatMap((b, i) => {
    const a = l[i], n = Math.ceil(length([a, b]) / 20);
    return Array.from({ length: n }, (_, j) => [a[0] + (b[0] - a[0]) * (j + 1) / n, a[1] + (b[1] - a[1]) * (j + 1) / n]);
  })]);
  const lons = dense(s2).map(p => p[0]).filter(x => x >= -72.14 && x <= -71.16).sort((a, b) => a - b);
  for (let i = 1; i < lons.length; i++) assert.ok((lons[i] - lons[i - 1]) * kx < 300, `gap at ${lons[i]}`);
  // Nothing drawn twice: no long run along a drawn interstate.
  const interstates = lineIndex(base.roads.flatMap(r => r.p.map(decode)));
  base.highways.forEach(h => {
    for (const l of h.p.map(decode)) {
      let run = 0, longest = 0;
      for (const p of dense([l])) {
        if (interstates(p, 15)) run += 20; else run = 0;
        longest = Math.max(longest, run);
      }
      assert.ok(longest <= 800, `${h.k}${h.n}: ${longest} m along an interstate`);
    }
  });
});
