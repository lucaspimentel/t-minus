// Geometry for scripts/build-basemap.mjs (pure: no fetches): simplification in meters, merging
// towns into one land outline with their shared borders, clipping to a rectangle, label points
// and areas, and cutting the highways where they run along an interstate. Points are [lon, lat] (GeoJSON order); rects are [west, south, east, north].

const M_PER_DEG = 111_320;
// Meters per degree at `lat0` (equirectangular, fine at city scale).
export const toMeters = lat0 => ({ kx: Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG, ky: M_PER_DEG });

// Douglas–Peucker in meters; the ends are kept.
export function simplify(points, eps) {
  if (points.length < 3) return points.slice();
  const { kx, ky } = toMeters(points[0][1]);
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = [points[i][0] * kx, points[i][1] * ky], [bx, by] = [points[j][0] * kx, points[j][1] * ky];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let far = -1, dmax = 0;
    for (let k = i + 1; k < j; k++) {
      const px = points[k][0] * kx, py = points[k][1] * ky;
      const d = len ? Math.abs(dy * (px - ax) - dx * (py - ay)) / len : Math.hypot(px - ax, py - ay);
      if (d > dmax) { dmax = d; far = k; }
    }
    if (far >= 0 && dmax > eps) { keep[far] = 1; stack.push([i, far], [far, j]); }
  }
  return points.filter((_, k) => keep[k]);
}

// A closed ring (first point not repeated at the end), simplified: split at its first point and
// the point farthest from it, so both halves keep their ends.
export function simplifyRing(ring, eps) {
  const r = sameP(ring[0], ring.at(-1)) ? ring.slice(0, -1) : ring.slice();
  if (r.length < 4) return r;
  const { kx, ky } = toMeters(r[0][1]);
  let far = 1, dmax = -1;
  for (let k = 1; k < r.length; k++) {
    const d = Math.hypot((r[k][0] - r[0][0]) * kx, (r[k][1] - r[0][1]) * ky);
    if (d > dmax) { dmax = d; far = k; }
  }
  const a = simplify(r.slice(0, far + 1), eps), b = simplify([...r.slice(far), r[0]], eps);
  return [...a, ...b.slice(1, -1)];
}

const sameP = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
const vkey = p => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
const ekey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Rings of a GeoJSON Polygon / MultiPolygon geometry.
export const ringsOf = g => (g?.type === 'Polygon' ? g.coordinates : g?.type === 'MultiPolygon' ? g.coordinates.flat() : []);

// Areas (towns, neighborhoods) → { outline: [ring], borders: [line] }: edges used once are the
// outline (the union's boundary, rings for fill-rule evenodd); edges shared by two different
// areas are borders (never the coastline), chained between junctions.
export function dissolve(features, keyOf) {
  const pts = new Map(); // vertex key → [lon, lat]
  const edges = new Map(); // edge key → { a, b, owners: Set, n }
  for (const f of features) {
    const owner = keyOf(f);
    for (const ring of ringsOf(f.geometry)) {
      for (let i = 0; i + 1 < ring.length; i++) {
        const a = vkey(ring[i]), b = vkey(ring[i + 1]);
        if (a === b) continue;
        pts.set(a, ring[i]); pts.set(b, ring[i + 1]);
        const k = ekey(a, b);
        const e = edges.get(k) ?? { a, b, owners: new Set(), n: 0 };
        e.n++; e.owners.add(owner);
        edges.set(k, e);
      }
    }
  }
  const outline = walk([...edges.values()].filter(e => e.n === 1), pts, true);
  const borders = walk([...edges.values()].filter(e => e.n >= 2 && e.owners.size >= 2), pts, false);
  return { outline, borders };
}

// Chains edges into rings (closed: every vertex has even degree) or lines (broken at junctions).
function walk(list, pts, closed) {
  const adj = new Map();
  for (const e of list) {
    for (const [u, v] of [[e.a, e.b], [e.b, e.a]]) {
      if (!adj.has(u)) adj.set(u, []);
      adj.get(u).push({ v, e });
    }
  }
  const used = new Set();
  const out = [];
  const next = u => adj.get(u)?.find(x => !used.has(x.e));
  const starts = [...adj.keys()].sort((x, y) => (adj.get(y).length !== 2) - (adj.get(x).length !== 2));
  for (const s of starts) {
    while (next(s)) {
      const line = [s];
      let u = s;
      for (;;) {
        const x = next(u);
        if (!x) break;
        used.add(x.e);
        line.push(x.v);
        u = x.v;
        if (u === s) break;
        if (!closed && adj.get(u).length !== 2) break;
      }
      const coords = line.map(k => pts.get(k));
      if (closed) { if (line.length > 3 && line.at(-1) === s) out.push(coords.slice(0, -1)); }
      else out.push(coords);
    }
  }
  return out;
}

// Sutherland–Hodgman: a ring clipped to a rect (convex), [] if nothing is left.
export function clipRing(ring, [w, s, e, n]) {
  let poly = ring;
  const edges = [
    [p => p[0] >= w, (a, b) => at(a, b, (w - a[0]) / (b[0] - a[0]))],
    [p => p[0] <= e, (a, b) => at(a, b, (e - a[0]) / (b[0] - a[0]))],
    [p => p[1] >= s, (a, b) => at(a, b, (s - a[1]) / (b[1] - a[1]))],
    [p => p[1] <= n, (a, b) => at(a, b, (n - a[1]) / (b[1] - a[1]))],
  ];
  for (const [inside, cross] of edges) {
    const res = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i], prev = poly[(i + poly.length - 1) % poly.length];
      if (inside(cur)) { if (!inside(prev)) res.push(cross(prev, cur)); res.push(cur); }
      else if (inside(prev)) res.push(cross(prev, cur));
    }
    poly = res;
    if (!poly.length) return [];
  }
  return poly;
}
const at = (a, b, t) => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];

// Liang–Barsky per segment: the parts of a line inside a rect, split where it leaves.
export function clipLine(line, [w, s, e, n]) {
  const out = [];
  let cur = null;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    let t0 = 0, t1 = 1;
    let ok = true;
    for (const [p, q] of [[-dx, a[0] - w], [dx, e - a[0]], [-dy, a[1] - s], [dy, n - a[1]]]) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) { ok = false; break; } if (r > t0) t0 = r; } else { if (r < t0) { ok = false; break; } if (r < t1) t1 = r; }
    }
    if (!ok) { if (cur) { out.push(cur); cur = null; } continue; }
    const p0 = t0 > 0 ? at(a, b, t0) : a, p1 = t1 < 1 ? at(a, b, t1) : b;
    if (!cur) cur = [p0];
    cur.push(p1);
    if (t1 < 1) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.filter(l => l.length >= 2);
}

// Four rects covering `box` outside `rect` (inside it): left and right full height, top and
// bottom between them.
export function outsideStrips([W, S, E, N], [w, s, e, n]) {
  return [[W, S, w, N], [e, S, E, N], [w, S, e, s], [w, n, e, N]].filter(([a, b, c, d]) => c > a && d > b);
}

// Tiers of detail (2026-11-09): `tiers` is [{ rects: [rect], eps }], rects that share edges
// exactly and don't overlap, so abutting pieces fill one path without a gap or an evenodd hole.
// A ring is simplified once per tier, then clipped to each of its rects; `keep` filters pieces.
export function tierRings(rings, tiers, keep = r => r.length >= 3) {
  const out = [];
  for (const r of rings) for (const { rects, eps } of tiers) {
    const sr = simplifyRing(r, eps);
    for (const rect of rects) { const c = clipRing(sr, rect); if (keep(c)) out.push(c); }
  }
  return out;
}
// Lines the same way: split where they cross from one tier's rects to another's.
export function tierLines(lines, tiers) {
  const out = [];
  for (const l of lines) for (const { rects, eps } of tiers) {
    const sl = simplify(l, eps);
    for (const rect of rects) out.push(...clipLine(sl, rect));
  }
  return out;
}

// Area in km² (shoelace in meters; holes, listed after their outer ring, subtract).
export function ringArea(ring) {
  const { kx, ky } = toMeters(ring[0][1]);
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * kx * q[1] * ky - q[0] * kx * p[1] * ky;
  }
  return Math.abs(a) / 2 / 1e6;
}
export const areaKm2 = polygons => polygons.reduce((m, poly) => m + ringArea(poly[0]) - poly.slice(1).reduce((h, r) => h + ringArea(r), 0), 0);

function inside(ring, [x, y]) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
// A label point for an area ([polygon], each [outer, ...holes]): its largest piece's centroid,
// or, when that falls outside the piece (a C shape), the middle of the widest span inside it on
// the centroid's latitude.
export function labelPoint(polygons) {
  const outer = polygons.map(p => p[0]).sort((a, b) => ringArea(b) - ringArea(a))[0];
  let A = 0, cx = 0, cy = 0;
  for (let i = 0; i < outer.length; i++) {
    const [x0, y0] = outer[i], [x1, y1] = outer[(i + 1) % outer.length];
    const k = x0 * y1 - x1 * y0;
    A += k; cx += (x0 + x1) * k; cy += (y0 + y1) * k;
  }
  const c = A ? [cx / (3 * A), cy / (3 * A)] : outer[0];
  if (inside(outer, c)) return c;
  const xs = [];
  for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
    const [xi, yi] = outer[i], [xj, yj] = outer[j];
    if ((yi > c[1]) !== (yj > c[1])) xs.push(((xj - xi) * (c[1] - yi)) / (yj - yi) + xi);
  }
  xs.sort((a, b) => a - b);
  let best = null;
  for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
  return best ? [(best[0] + best[1]) / 2, c[1]] : outer[0];
}

// "MANCHESTER-BY-THE-SEA" → "Manchester-by-the-Sea"; "NORTH READING" → "North Reading".
// After an apostrophe stays lower case ("World's End"); "and" too ("Park and Golf Course").
const SMALL = new Set(['by', 'the', 'of', 'and']);
export const titleCase = name => name.toLowerCase().replace(/[a-z]+/g, (w, i, all) => (all[i - 1] === "'" || (i > 0 && SMALL.has(w)) ? w : w[0].toUpperCase() + w.slice(1)));

// A feature's display name (parks, water): `overrides` (keyed by the upper-cased raw name) give
// the display name as is (null: no name); otherwise a piece suffix (" I", " II") is dropped and the
// rest title-cased. Null for no name.
export function cleanName(raw, overrides = {}) {
  const key = String(raw ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
  if (!key) return null;
  if (key in overrides) return overrides[key];
  // "SAWDY POND: SANDY POND" → the first; "[W.B.]" notes and " CR" (conservation restriction) dropped.
  const base = key.split(':')[0].replace(/\s*\[[^\]]*\]/g, '').replace(/\s+(I|II|III|IV|V|VI|VII|VIII|IX|X|CR)$/, '').trim();
  if (base in overrides) return overrides[base];
  return base ? titleCase(base) : null;
}

const bboxOf = polygons => {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const poly of polygons) for (const [x, y] of poly[0]) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  return [w, s, e, n];
};
// Two [w, s, e, n] boxes within `m` meters of each other.
export function boxesNear(a, b, m) {
  const { kx, ky } = toMeters((a[1] + a[3]) / 2), dx = m / kx, dy = m / ky;
  return !(a[0] - dx > b[2] || b[0] - dx > a[2] || a[1] - dy > b[3] || b[1] - dy > a[3]);
}
// The distance in meters from point p to segment ab (lon/lat, scaled by k).
function segDist(p, a, b, { kx, ky }) {
  const ax = a[0] * kx, ay = a[1] * ky, bx = b[0] * kx - ax, by = b[1] * ky - ay, px = p[0] * kx - ax, py = p[1] * ky - ay;
  const len = bx * bx + by * by;
  const t = len ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
  return Math.hypot(px - t * bx, py - t * by);
}
const INDEX_SEGMENTS = 16;

// The nearest point on the lines: → (p, max) => { d (meters), p: [lon, lat] } under `max` meters,
// or null. Segments in chunks with bounds, so a far chunk is skipped whole.
export function lineIndex(lines) {
  const chunks = [];
  for (const l of lines) {
    for (let i = 0; i + 1 < l.length; i += INDEX_SEGMENTS) {
      const pts = l.slice(i, i + INDEX_SEGMENTS + 1);
      chunks.push({ pts, box: bboxOf([[pts]]) });
    }
  }
  return (p, max) => {
    const { kx, ky } = toMeters(p[1]);
    let best = max, found = null;
    for (const { pts, box: [w, s, e, n] } of chunks) {
      if (Math.hypot(Math.max(0, w - p[0], p[0] - e) * kx, Math.max(0, s - p[1], p[1] - n) * ky) >= best) continue;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const bx = (b[0] - a[0]) * kx, by = (b[1] - a[1]) * ky, px = (p[0] - a[0]) * kx, py = (p[1] - a[1]) * ky;
        const len = bx * bx + by * by;
        const t = len ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
        const d = Math.hypot(px - t * bx, py - t * by);
        if (d < best) { best = d; found = at(a, b, t); }
      }
    }
    return found && { d: best, p: found };
  };
}

const lineMeters = l => l.slice(1).reduce((m, b, i) => {
  const { kx, ky } = toMeters(b[1]);
  return m + Math.hypot((b[0] - l[i][0]) * kx, (b[1] - l[i][1]) * ky);
}, 0);
// The line with points no more than `step` meters apart, its own vertices kept.
function densify(line, step) {
  const out = line.slice(0, 1);
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], n = Math.ceil(lineMeters([a, b]) / step);
    for (let j = 1; j < n; j++) out.push(at(a, b, j / n));
    out.push(b);
  }
  return out;
}

// A line cut where it runs along others (`nearest`: their lineIndex): → { off: [line], along:
// [line] }. Along: within `near` meters, for `run` meters or more, or up to one of the line's
// ends; a shorter near run with the line going on both sides is a crossing. Each `off` part
// reaches one point into the near run beside it, so its cut end lies within `near`.
export function splitAlong(line, nearest, { near = 20, run = 500, step = 20 } = {}) {
  const pts = densify(line, step);
  const runs = [];
  pts.forEach((p, i) => {
    const on = nearest(p, near) != null;
    if (runs.at(-1)?.on === on) runs.at(-1).to = i + 1;
    else runs.push({ on, from: i, to: i + 1 });
  });
  runs.forEach((r, k) => { if (r.on && k > 0 && k < runs.length - 1 && lineMeters(pts.slice(r.from, r.to)) < run) r.on = false; });
  const merged = [];
  for (const r of runs) {
    if (merged.at(-1)?.on === r.on) merged.at(-1).to = r.to;
    else merged.push({ ...r });
  }
  const off = [], along = [];
  for (const { on, from, to } of merged) {
    const part = on ? pts.slice(from, to) : pts.slice(Math.max(0, from - 1), Math.min(pts.length, to + 1));
    if (part.length >= 2) (on ? along : off).push(part);
  }
  return { off, along };
}

// Lines with their ends joined to the others (`nearest`: the others' lineIndex): an end within
// `always` meters, or within `dangling` meters with no other line of `lines` ending within `same`
// meters of it, gets the nearest point as one more vertex.
export function joinEnds(lines, nearest, { always = 60, dangling = 600, same = 2 } = {}) {
  const ends = lines.map(l => [l[0], l.at(-1)]);
  const met = (p, k) => ends.some((other, i) => i !== k && other.some(q => lineMeters([p, q]) <= same));
  return lines.map((l, k) => {
    const [a, b] = ends[k].map(end => {
      const hit = nearest(end, dangling);
      return hit && (hit.d <= always || !met(end, k)) ? [hit.p] : [];
    });
    return [...a, ...l, ...b];
  });
}

// True when some vertex of one outer ring lies within `nearM` meters of the other's edges.
function ringsNear(r1, r2, nearM, k) {
  const near = (ra, rb) => ra.some(p => rb.some((q, i) => i > 0 && segDist(p, rb[i - 1], q, k) <= nearM));
  return near(r1, r2) || near(r2, r1);
}
// Same-name pieces that touch or lie within `nearM` meters of each other, as one item each.
// items: [{ name, polygons: [[outer, ...holes]] }] → [{ name, polygons }].
export function groupNear(items, nearM) {
  const parent = items.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const boxes = items.map(it => bboxOf(it.polygons));
  const byName = new Map();
  items.forEach((it, i) => { if (!byName.has(it.name)) byName.set(it.name, []); byName.get(it.name).push(i); });
  for (const idx of byName.values()) {
    for (let x = 0; x < idx.length; x++) for (let y = x + 1; y < idx.length; y++) {
      const i = idx[x], j = idx[y];
      if (find(i) === find(j)) continue;
      if (!boxesNear(boxes[i], boxes[j], nearM)) continue;
      const k = toMeters((boxes[i][1] + boxes[i][3]) / 2);
      if (items[i].polygons.some(p => items[j].polygons.some(q => ringsNear(p[0], q[0], nearM, k)))) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  items.forEach((it, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, { name: it.name, polygons: [], members: [] });
    groups.get(r).polygons.push(...it.polygons);
    groups.get(r).members.push(i);
  });
  return [...groups.values()];
}
// A named feature's label: its label point, area (km²), east-west width (m) and box.
export function labelSpot(polygons) {
  const [lon, lat] = labelPoint(polygons);
  const [w, s, e, n] = bboxOf(polygons);
  return { lon, lat, a: areaKm2(polygons), m: (e - w) * toMeters((s + n) / 2).kx, box: [w, s, e, n] };
}

// Census subcounty estimates CSV → Map(town name → 2020 population): the county subdivisions'
// rows (SUMLEV 061), with " town", " city" or " Town city" dropped from the names. The file has no
// quoted fields.
export function parsePopulations(csv) {
  const [header, ...rows] = csv.split(/\r?\n/).map(line => line.split(','));
  const [level, name, pop] = ['SUMLEV', 'NAME', 'ESTIMATESBASE2020'].map(c => {
    const i = header.indexOf(c);
    if (i < 0) throw new Error(`no ${c} column in the population file`);
    return i;
  });
  const out = new Map();
  for (const row of rows) {
    const n = Number(row[pop]);
    if (row[level] === '061' && Number.isInteger(n) && n > 0) out.set(row[name].replace(/( Town)? (city|town)$/, ''), n);
  }
  return out;
}
export function townPopulation(pops, name) {
  const n = pops.get(name);
  if (n === undefined) throw new Error(`no 2020 population for ${name}`);
  return n;
}
