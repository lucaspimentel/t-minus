// DOM rendering shared by the app (index.html) and the share page (share.js): the timeline, the
// route map widget and the base map. No app state: callers pass in what varies.
import {
  DOUBLE_TAP_MS, FOLLOW_SPANS, PIN_LABEL_X, TAP_SLOP_PX, TAP_ZOOM, areaRect, basemapLayers, basemapNames, mapObstacles, rideLines, rideStopBoxes, roadShields, highwayShields, shieldWidth, doubleTap, easeView, fitChoice, fitTap, flagStop, formatTime, glideAt, headingAtAlong, legTime, mapPoint, nextFollowLevel, panView, projector, rideFollowTarget, rideLine, routeMapModel, sameView, shownStops, sourceText, stopsToShow, toward, twoFingerTap, vehicleGlide, vehicleShown, viewAt, viewLimits, wheelZoom, wholeView, zoomView, zoomedOut,
} from './core.js?v=a27a61b92e';

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// LIVE / SCHEDULED, or "every 6 min" (styled as scheduled) on a subway leg with no predictions.
export function badge(leg) {
  return el('span', `badge ${leg.source}`, sourceText(leg));
}


export const BELL_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';

// A walking figure on the timeline rail for steps that involve walking (Material
// "directions_walk", Apache 2.0).
export const SHARE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 9H6.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2"/><path d="M12 14V3M8.5 6.5L12 3l3.5 3.5"/></svg>';
export const WALK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9L7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7"/></svg>';
export function walkStep(line, step) {
  if (!step.walking) return line;
  const icon = el('span', 'walk-icon');
  icon.innerHTML = WALK_SVG;
  line.prepend(icon);
  return line;
}

// The timeline: each stop once and "Arrive" at the end ("Leave" first only in setup's auto-route
// options: a row's header has its leave-by, 2026-11-17), as nodes with their times; each ride as a
// bar in its route's color from its first stop to its last, with "Bus 132 · 9 min" and "toward
// Malden LIVE" between them; walks and transfers on the dotted rail. Names not known yet show "—". Long names are cut; tapping a stop
// shows it in full (kept per `key` across re-renders) without collapsing the row.
// `phase` (ride card): what's done is dimmed, the current step is bold. `along` (ride card): rows
// placed on the ridden leg's bar, before its drop-off ({ leg, rows, boarding }; `boarding`: the vehicle
// hasn't left the boarding stop, its dot is on that stop's node).
export const fullStops = new Set();
export function renderTimeline(steps, now, { phase = null, key = '', along = null } = {}) {
  const timeline = el('div', 'timeline');
  const n = steps.filter(s => s.kind === 'leg').length;
  const p = phase ? phase.leg : -1; // index of the leg being ridden, or the one after the transfer
  const kind = phase?.kind;
  // Walk step before leg `i` (i === n: the last walk).
  const walkState = i => !phase ? ''
    : kind === 'riding' ? (i <= p ? ' done' : '')
      : kind === 'transfer' ? (i < p ? ' done' : i === p ? ' current' : '')
        : i < n ? ' done' : ' current';
  // Leg `i`'s parts: its boarding stop, ride line, and drop-off stop.
  const legState = (i, part) => {
    if (!phase || i > p) return '';
    if (kind !== 'riding' && kind !== 'transfer') return ' done';
    if (i < p) return ' done';
    if (kind === 'riding') return part === 'from' ? ' done' : ' current';
    return part === 'from' ? ' current' : '';
  };
  // `veh`: the vehicle's dot on the node (the boarding stop, before the vehicle leaves it).
  const stopLine = (name, time, id, cls, leg, at, veh = false) => {
    const line = el('div', `step stop${cls}${fullStops.has(id) ? ' full' : ''}`);
    const n = el('span', 'n', name ?? '—');
    // "Malden Center · Flag stop": tell the crew to stop there.
    if (name && flagStop(leg, at)) n.append(' · ', el('span', 'flag', flagStop(leg, at)));
    line.append(el('span', veh ? 'veh' : 'node'), n, el('span', 't', time == null ? '' : legTime(leg, time, now)));
    if (name) {
      line.onclick = e => {
        e.stopPropagation();
        if (fullStops.has(id)) fullStops.delete(id); else fullStops.add(id);
        line.classList.toggle('full');
      };
    }
    return line;
  };
  let i = 0;
  for (const s of steps) {
    if (s.kind === 'end') {
      // "Arrive 11:16pm" (an option's "Leave 10:30pm"): a gray node with the time in the stops' column.
      const line = el('div', `step end${walkState(i)}`);
      line.append(el('span', 'node end-node'), el('span', 'n', s.label), el('span', 't', s.time == null ? '' : `${s.approx ? '~' : ''}${formatTime(s.time, now)}`));
      timeline.append(line);
      continue;
    }
    if (s.kind === 'walk') {
      timeline.append(walkStep(el('div', `step walk${walkState(i)}`, s.text), s));
      continue;
    }
    const leg = el('div', 'tl-leg');
    leg.style.setProperty('--c', s.leg.color ? `#${s.leg.color}` : 'var(--muted)');
    // "Orange Line · 13 stops · 15 min" (stops when known), then "toward Forest Hills LIVE" (the
    // trip's headsign and the badge, 2026-11-17) below; no headsign on the leg being ridden
    // (2026-11-06: it matters only before boarding; the leg's last row names the drop-off), the
    // badge then on the ride line. Untimed (an auto-route option in setup): no minutes.
    const ride = el('div', `step ride${legState(i, 'ride')}`, rideLine(s));
    const towardLine = s.leg.headsign && !(kind === 'riding' && i === p) ? el('div', 'toward', toward(s.leg)) : null;
    if (s.leg.source) (towardLine ?? ride).append(badge(s.leg));
    if (towardLine) ride.append(towardLine);
    // Commuter rail: "Train 2317 · Track 5", and the train's own alerts.
    const train = [s.leg.train && `Train ${s.leg.train}`, s.leg.track && `Track ${s.leg.track}`].filter(Boolean).join(' · ');
    if (train) ride.append(el('div', 'train', train));
    for (const a of s.leg.alerts ?? []) ride.append(el('div', 'leg-alert', a));
    leg.append(stopLine(s.from, s.leg.dep, `${key}/${i}/from`, legState(i, 'from'), s.leg, 'board', along?.leg === i && along.boarding), ride,
      ...(along?.leg === i ? along.rows : []), stopLine(s.to, s.leg.arr, `${key}/${i}/to`, legState(i, 'to'), s.leg, 'alight'));
    timeline.append(leg);
    i++;
  }
  return timeline;
}


// The ridden leg's rows on its timeline bar, before the drop-off: the vehicle ("At <stop>" while
// stopped at one, else a marker just above the next stop; none at the drop-off, nor before it leaves
// the boarding stop), then the stops
// left (shownStops: next 2, "… N more", the stop before the drop-off; "… N more" expands).
export function rideStopRows(stops, tripId, now, { open = false, onToggle = () => {} } = {}) {
  const mid = (cls, ...kids) => {
    const d = el('div', `step mid${cls}`);
    d.append(...kids);
    return d;
  };
  const rows = [];
  const v = stops.vehicle;
  // Not on the bar at the drop-off, nor before leaving the boarding stop (its dot is on that stop's node).
  const onBar = !v?.atDropOff && !v?.boarding;
  if (onBar && v?.status === 'STOPPED_AT') rows.push(mid(' here', el('span', 'veh'), el('span', 'n', `At ${v.name}`)));
  else if (onBar) rows.push(mid(' gap', el('span', 'veh')));
  const toggle = (text, value) => {
    const b = el('button', null, text);
    b.type = 'button';
    b.dataset.focus = 'ride:more';
    b.onclick = e => { e.stopPropagation(); onToggle(value); };
    return mid(' more', b);
  };
  for (const st of shownStops(stops.stops, open)) {
    if (st.more) { rows.push(toggle(`… ${st.more} more`, tripId)); continue; }
    if (st.dropOff) continue; // the timeline's drop-off row
    rows.push(mid('', el('span', 'mid-dot'), el('span', 'n', st.name), el('span', 't', formatTime(st.time, now))));
  }
  if (open && shownStops(stops.stops).length < stops.stops.length) rows.push(toggle('Show fewer', null));
  return rows;
}


// Replaces `container`'s children (a once-a-second redraw), keeping keyboard focus on the same control
// (`data-focus`) when it is still there.
export function replaceKeepingFocus(container, ...nodes) {
  const focused = document.activeElement?.dataset?.focus;
  container.replaceChildren(...nodes);
  if (focused) container.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const svgEl = (tag, attrs = {}, text = null) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
};

// Readable text on a route color (dark on the 132's yellow, white on the Orange Line's orange).
export function textOn(hex) {
  const n = parseInt(hex ?? '6b7078', 16);
  const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(n >> 16 & 255) + 0.7152 * lin(n >> 8 & 255) + 0.0722 * lin(n & 255);
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? '#1c1f24' : '#ffffff';
}
export const mapColor = c => (c ? `#${c}` : 'var(--muted)');

// The base map (basemap.json, scripts/build-basemap.mjs): land, green areas, water, borders, names
// and faint lines behind every map. Fetched the first time a map opens (a plain same-origin GET, nothing
// about the rider); a failure leaves the maps without it until the next opening. Its paths are
// projected once per map origin (basemapLayers), not on every redraw.
export let basemap = null;
export let basemapLoad = null;
export const basemapWidgets = new Set(); // maps to redraw when it arrives
export const basemapCache = new Map(); // origin → basemapLayers (the last 8)
export function loadBasemap() {
  if (basemap || basemapLoad) return;
  basemapLoad = fetch('basemap.json').then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))).then(doc => {
    if (doc?.v !== 1) return;
    basemap = doc;
    for (const w of basemapWidgets) { if (w.svg.isConnected) (w.onBasemap ?? w.redraw)?.(); else basemapWidgets.delete(w); }
  }).catch(() => {}).finally(() => { basemapLoad = null; });
}
export function basemapFor(origin) {
  const k = `${origin.lat},${origin.lon}`;
  if (!basemapCache.has(k)) {
    basemapCache.set(k, basemapLayers(basemap, origin));
    if (basemapCache.size > 8) basemapCache.delete(basemapCache.keys().next().value);
  }
  return basemapCache.get(k);
}
// The base map's SVG group for a map (each map owns its own: a node is in one SVG only), with
// its names as marks (sized in px, shown by basemapNames).
export function basemapGroup(layers) {
  const g = svgEl('g', { class: 'map-base', 'aria-hidden': 'true' });
  const path = (d, cls, attrs = {}) => d && g.append(svgEl('path', { d, class: cls, ...attrs }));
  g.append(svgEl('rect', { class: 'map-water', x: layers.water.x, y: layers.water.y, width: layers.water.w, height: layers.water.h }));
  path(layers.coarse, 'map-land');
  path(layers.land, 'map-land');
  path(layers.green, 'map-green');
  path(layers.lakes, 'map-lake');
  path(layers.rivers, 'map-river');
  path(layers.towns, 'map-town-line');
  path(layers.hoods, 'map-hood-line');
  for (const h of layers.highways) path(h.d, 'map-road hwy'); // beneath the interstates
  for (const r of layers.roads) path(r.d, 'map-road');
  for (const l of layers.lines) path(l.d, `map-faint ${l.kind}`, { stroke: mapColor(l.color) });
  const marks = layers.names.map(n => {
    const m = svgEl('g');
    m.dataset.x = n.x; m.dataset.y = n.y;
    m.append(svgEl('text', { class: `map-name ${n.kind}`, y: 4 }, n.name));
    g.append(m);
    return m;
  });
  // The shields, sized in px like the names: the interstates' (2026-12-23), placed by roadShields,
  // then the other highways' (2026-12-30), placed by highwayShields: a US route's is the
  // interstates' shape in white, a state route's a white rect.
  const shield = (road, n, kind = '') => {
    const m = svgEl('g', { class: `map-shield ${kind}`.trim(), 'data-road': road, display: 'none' }), h = shieldWidth(n) / 2;
    m.append(kind === 'state'
      ? svgEl('rect', { x: -h, y: -7.5, width: 2 * h, height: 15, rx: 3 })
      : svgEl('path', { d: `M${-h + 1} -8Q${-h / 2} -6 0 -8Q${h / 2} -6 ${h - 1} -8Q${h + 3} 3 0 10Q${-h - 3} 3 ${-h + 1} -8Z` }),
    svgEl('text', { y: 3.5 }, n));
    g.append(m);
    return m;
  };
  const shields = layers.roads.map(r => shield(r.n, r.n));
  const highwayMarks = layers.highways.map(h => shield(h.id, h.n, h.kind));
  return { g, names: layers.names, marks, roads: layers.roads, shields, highways: layers.highways, highwayMarks };
}

// A corner button's 24 px line icon, and a corner button (its clicks don't reach the map).
export const toolIcon = (...parts) => { const i = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }); i.append(...parts); return i; };
export function mapToolButton(cls, label, focus, icon, onClick) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: `map-tool ${cls}` });
  b.setAttribute('aria-label', label);
  b.dataset.focus = focus;
  b.append(icon);
  b.addEventListener('click', e => { e.stopPropagation(); onClick(e); });
  return b;
}

// A map widget: `el` (a div with the SVG and, when interactive, a caption) and draw(input, here)
// (input: routeMapModel's, without `aspect`; here: the phone's { lat, lon } or null). Interactive:
// pinch / drag / wheel to zoom and pan, stops as buttons whose names show in the caption.
// `pan` (the main screen's map, 2026-11-13; on with `interactive`): the same drag and pinch, the
// wheel only with ctrl, and a tap on a stop labels it on the map (pointer only: no stop buttons,
// caption or whole map). Both: a double-tap zooms in, a two-finger tap out (2026-11-13).
// The view the rider zoomed to is kept across redraws; marks keep their size in pixels.
// `live` (the main screen's map and the sheet, 2026-11-12): refits at a fit are eased.
export function mapWidget({ label, interactive = false, pan = interactive, focusKey = 'map', caption = null, locate = false, live = false, followRide = false }) {
  const svg = svgEl('svg', { class: `route-svg${pan ? '' : ' still'}`, role: interactive ? 'group' : 'img', 'aria-label': label });
  const el = document.createElement('div');
  el.className = 'route-map';
  el.append(svg);
  const cap = caption ?? (interactive ? Object.assign(document.createElement('p'), { className: 'map-caption' }) : null);
  if (cap && !caption) { cap.setAttribute('aria-live', 'polite'); el.append(cap); }
  const w = { el, svg, model: null, view: null, touched: false, selected: null, marks: [], stopMarks: [], vehicleMarks: [], note: '', base: null, out: false,
    following: false, level: null, followSpan: null, followAt: null, // locate's follow (2026-11-10)
    // Follow the vehicle (2026-11-19): the ridden leg's follow mode ({ leg, mode, level, name }, the
    // draw input's `follow`) and its vehicle's point.
    ride: null, rideTarget: null,
    // The vehicles' glide (2026-11-21): each vehicle's state by id ({ key: the route it sits on,
    // x, y, along: the answer it heads to, shown, shownAlong: the point and progress drawn last,
    // glide }), and the point the ridden vehicle is drawn at in this draw (`rideShown`: the camera
    // follows it, not the answer).
    vehicles: new Map(), rideShown: null,
    shieldAt: new Map(), // each interstate's shield spot (roadShields), kept across redraws
    highwayAt: new Map(), // the other highways' (highwayShields)
    // What the town names (2026-12-29) and the shields (2027-01-01) keep off: the ridden line
    // (rideLines, per model) and the indices of the stops drawn (stopsToShow, as apply() last
    // set them).
    rideLines: [], stopsShown: new Set(),
    // The two fits (2026-11-12): `fits` { trip, me }, the chosen `mode` ('first' | 'trip' | 'me';
    // `fit` is its view), a view state to restore on the next draw (`pending`, from the other
    // map: w.restore), the ride's phase drawn last (`finished`: a change resets the view).
    fits: null, mode: 'first', pending: null, finished: null };
  Object.defineProperty(w, 'fit', { get: () => (w.fits ? w.fits[fitChoice(w.fits, w.mode)] : null) });
  basemapWidgets.add(w);
  loadBasemap();
  const size = () => ({ width: svg.clientWidth || 340, height: svg.clientHeight || 200 });
  const mpp = () => (w.view ? w.view.w / size().width : 1); // meters per pixel
  // Reduce Motion, asked each time it matters (a view jump instead of an ease, a snap instead of a
  // glide): turning it on mid-animation stops that animation too, not just the next one.
  let motion = null;
  const reducedMotion = () => (motion ??= matchMedia('(prefers-reduced-motion: reduce)')).matches;
  // Marks are drawn where the glide put them (dataset.sx/sy) or at the answer's point.
  const placeMarks = () => { const s = mpp(); for (const m of w.marks) m.setAttribute('transform', `translate(${m.dataset.sx ?? m.dataset.x} ${m.dataset.sy ?? m.dataset.y}) scale(${s})`); };
  function placeBasemapNames() {
    if (!w.base || !w.view) return;
    const s = mpp(), dim = size(), ppm = 1 / s;
    const obstacles = mapObstacles(w.model, w.view, ppm, w.selected), covers = overlayBoxes(dim);
    const ride = { lines: w.rideLines, dots: rideStopBoxes(w.model?.stops ?? [], w.stopsShown, w.view, ppm) };
    const shown = basemapNames(w.base.names, w.view, dim, { obstacles, covers, ...ride });
    // A name may be drawn off its point (`dx`, `dy` in px); dataset.x/y stay the point's.
    w.base.marks.forEach((m, i) => {
      const at = shown.get(i);
      if (!at) { m.setAttribute('display', 'none'); return; }
      m.removeAttribute('display');
      m.setAttribute('transform', `translate(${Number(m.dataset.x) + at.dx * s} ${Number(m.dataset.y) + at.dy * s}) scale(${s})`);
    });
    placeShields(dim, s, { taken: [...[...shown.values()].map(o => o.box), ...obstacles, ...covers], ...ride });
  }
  // The buttons and the title over the map, in the SVG's px: names and shields keep off them. Measured again
  // after a drawing, a resize, or a button shown or hidden, not on every frame.
  let overlays = null;
  function overlayBoxes({ width, height }) {
    const els = overlays?.els ?? [...el.querySelectorAll('.map-tool, .map-title')];
    const key = `${width}x${height}:${els.map(e => (e.hidden ? 0 : 1)).join('')}`;
    if (overlays?.key !== key) {
      const o = svg.getBoundingClientRect();
      const boxes = els.filter(e => !e.hidden).map(e => e.getBoundingClientRect()).filter(r => r.width > 0)
        .map(r => ({ x0: r.left - o.left, x1: r.right - o.left, y0: r.top - o.top, y1: r.bottom - o.top }));
      overlays = { els, key, boxes };
    }
    return overlays.boxes;
  }
  function placeShields(dim, s, off) {
    const { roads, shields, highways, highwayMarks } = w.base;
    // A mark at (x, y) meters, or hidden (`at` null).
    const put = (m, at) => {
      if (!at) { m.setAttribute('display', 'none'); return; }
      m.removeAttribute('display');
      m.dataset.x = at.x; m.dataset.y = at.y;
      m.setAttribute('transform', `translate(${at.x} ${at.y}) scale(${s})`);
    };
    w.shieldAt = roadShields(roads, w.view, dim, { ...off, kept: w.shieldAt });
    roads.forEach((r, k) => {
      const i = w.shieldAt.get(r.n);
      put(shields[k], i == null ? null : { x: r.xy[2 * i], y: r.xy[2 * i + 1] });
    });
    w.highwayAt = highwayShields(highways, roads, w.shieldAt, w.view, dim, { ...off, kept: w.highwayAt });
    highways.forEach((h, k) => {
      const m = highwayMarks[k], at = w.highwayAt.get(h.id);
      put(m, at && { x: at.x + at.dx * s, y: at.y });
      if (at?.side) m.dataset.side = at.side; else delete m.dataset.side;
    });
  }
  let fitBtn = null, wholeBtn = null, limitsOf = null;
  // The mode the fit button's next tap goes to; null: nothing to switch to.
  const nextFit = () => (w.fits ? fitTap({ fits: w.fits, mode: w.mode, moved: w.touched }) : null);
  function apply() {
    // The fit button (2026-11-12): hidden with nothing to switch to; its label and icon name the next tap.
    if (fitBtn) {
      const next = nextFit();
      fitBtn.hidden = !next;
      const kind = next ? fitChoice(w.fits, next) : 'trip';
      if (fitBtn.dataset.kind !== kind) {
        fitBtn.dataset.kind = kind;
        fitBtn.setAttribute('aria-label', kind === 'me' ? 'Show the trip and my location' : 'Show the whole trip');
        fitBtn.replaceChildren(fitIcon(kind));
      }
    }
    if (wholeBtn) {
      const lim = w.fit && limitsOf ? limitsOf() : null;
      wholeBtn.hidden = !lim?.edges || (!!w.view && Math.abs(w.view.w - lim.maxSpan) / lim.maxSpan < 0.01);
    }
    if (!w.view) return;
    svg.setAttribute('viewBox', `${w.view.x} ${w.view.y} ${w.view.w} ${w.view.h}`);
    const s = mpp();
    placeMarks();
    // Intermediate stops only with room between them (a zoomed-out bus leg isn't a row of dots).
    if (w.model) {
      const shown = w.stopsShown = stopsToShow(w.model.stops, 1 / s, { keep: w.selected });
      w.stopMarks.forEach((m, i) => { if (shown.has(i)) m.removeAttribute('display'); else m.setAttribute('display', 'none'); });
    }
    // Zoomed out: your ride's vehicle only; zooming back in polls at once (`w.onZoomIn`).
    const out = zoomedOut(w.view, w.fit);
    for (const { g, v } of w.vehicleMarks) { if (vehicleShown(v, out)) g.removeAttribute('display'); else g.setAttribute('display', 'none'); }
    if (w.out && !out) setTimeout(() => w.onZoomIn?.());
    w.out = out;
    w.updateLocate?.();
    placeBasemapNames();
  }
  function showCaption() {
    if (!cap) return;
    const st = w.model?.stops.find(x => x.id === w.selected);
    cap.textContent = st?.name ?? w.note;
  }
  function select(id) {
    w.selected = w.selected === id ? null : id;
    w.redraw?.();
  }
  // Moves the view to `to`, eased over FIT_MS (a jump with Reduce Motion). A pan, pinch or
  // another move takes over (fitAnim).
  const FIT_MS = 250;
  let fitAnim = 0;
  let animGoal = null; // the view an ease is heading to (follow and refits compare against it)
  // `track`: a live target while the ease runs (the ridden vehicle as the glide draws it). The ease
  // then ends where the vehicle is drawn at that moment, so the glide's frames take the view over
  // without a jump (2026-11-21).
  const animateTo = (to, track = null) => {
    const id = ++fitAnim;
    if (!w.view || reducedMotion()) { animGoal = null; w.view = to; apply(); return; }
    const from = w.view, t0 = performance.now();
    animGoal = to;
    const step = now => {
      if (id !== fitAnim) return;
      if (track) { to = track() ?? to; animGoal = to; }
      const t = (now - t0) / FIT_MS;
      if (t >= 1) { animGoal = null; w.view = to; apply(); return; }
      w.view = easeView(from, to, t);
      apply();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  // The vehicles' glide (2026-11-21): marks keep the answer's point in dataset.x/y and are drawn
  // at dataset.sx/sy while they move, the pin pointing along the route there. The frame stops when
  // the last one arrives and when the widget is detached; with a clock that stands still (the
  // simulator's pause) it keeps its turn but draws nothing, so the glide goes on as soon as the
  // clock does.
  let glideFrame = 0, glideMoment = 0;
  // Assigned with the follow below: the view following the drawn vehicle (`drawnFollowView`), and
  // a glide frame's write of it (`glideFollow`).
  let drawnFollowView = null, glideFollow = null;
  const stepGlides = () => {
    glideFrame = 0;
    if (!svg.isConnected) { // gone (the page unloaded, the map replaced): no state kept
      for (const m of w.vehicleMarks) m.glide = null;
      w.vehicles.clear();
      glideMoment = 0; // a clock that stepped while it was gone must not hold the next glide
      return;
    }
    // Reduce Motion turned on mid-glide: to the answers at once, as the next drawing would put them.
    if (reducedMotion()) { w.snapVehicles(); return; }
    const now = Date.now(); // the app's clock (and the simulator's), not performance.now
    if (now <= glideMoment) {
      // The clock has not moved: a frame that lands in the same millisecond as the last one, or the
      // simulator's clock standing still. Nothing to draw, but the frame stays queued while a glide
      // is live: dropping it would hold the glide until the next drawing (10 s on the main map).
      if (w.vehicleMarks.some(m => m.glide)) glideFrame = requestAnimationFrame(stepGlides);
      return;
    }
    glideMoment = now;
    let live = false, moved = false;
    for (const m of w.vehicleMarks) {
      if (!m.glide) continue;
      const at = glideAt(m.glide, now);
      const st = w.vehicles.get(m.v.id);
      moved = true;
      if (m.v.mine && w.ride && m.v.leg === w.ride.leg) w.rideShown = { x: at.x, y: at.y };
      if (at.done) { // arrived: drawn at the answer from here on
        if (st?.glide === m.glide) Object.assign(st, { glide: null, shown: { x: m.v.x, y: m.v.y }, shownAlong: st.along });
        m.glide = null;
        delete m.g.dataset.sx; delete m.g.dataset.sy;
        continue;
      }
      live = true;
      if (st?.glide === m.glide) Object.assign(st, { shown: { x: at.x, y: at.y }, shownAlong: at.along });
      m.g.dataset.sx = at.x; m.g.dataset.sy = at.y;
      const h = headingAtAlong(m.v.path, at.along);
      if (h != null && m.g.dataset.heading !== `${Math.round(h)}`) {
        m.g.dataset.heading = Math.round(h);
        m.pin.setAttribute('transform', `rotate(${h})`);
      }
    }
    // Following the ridden vehicle, the view moves with the drawn point at the same scale. Basemap
    // names depend on the view's position too, so refresh those without the rest of apply(). An ease
    // on its way tracks the same point, so the hand-over to these frames is continuous.
    const camera = glideFollow?.() ?? false;
    if (camera) {
      svg.setAttribute('viewBox', `${w.view.x} ${w.view.y} ${w.view.w} ${w.view.h}`);
      placeMarks(); placeBasemapNames();
    }
    else if (moved) placeMarks();
    if (live || camera) glideFrame = requestAnimationFrame(stepGlides);
  };
  // The next drawing snaps every vehicle to its answer, and so does this one (a return to the page,
  // the other map, a trip change): no glide is carried across those.
  w.snapVehicles = () => {
    w.vehicles.clear();
    for (const m of w.vehicleMarks) { m.glide = null; delete m.g.dataset.sx; delete m.g.dataset.sy; }
    w.rideShown = w.rideTarget;
    const to = drawnFollowView?.();
    if (to) {
      ++fitAnim; animGoal = null; // an old camera ease must not move it back after the snap
      w.view = to; w.followAt = w.rideShown;
    }
    glideMoment = 0; // the clock may have stepped back while none was drawn: no stale gate
    apply();
  };
  // Off the fits (a pan, pinch, wheel, locate, the whole map): the next fit tap goes to the first view.
  const markMoved = () => { w.touched = true; w.mode = 'first'; };
  // The view's state for the other map (2026-11-12): the fit mode, follow, or a moved view (its
  // center as a position, the two maps' origins can differ; meters per pixel).
  w.viewState = () => {
    const o = w.model?.origin, v = animGoal ?? w.view;
    const moved = w.touched && !w.following && v && o;
    return {
      mode: w.mode,
      // `ride`: on the ridden vehicle (2026-11-19), so a restore across boarding or the ride's end retargets.
      follow: w.following ? { level: w.level, span: w.followSpan, ride: !!w.ride } : null,
      moved: moved ? { center: projector(o.lat, o.lon).toLatLon({ x: v.x + v.w / 2, y: v.y + v.h / 2 }), mpp: v.w / size().width } : null,
    };
  };
  w.restore = state => { w.pending = state; };
  // A ride phase change: the first view, follow off.
  const reset = () => { w.stopFollow?.(); w.mode = 'first'; w.touched = false; w.pending = null; };
  // What follow centers on: the ridden vehicle while riding (where it's drawn), else you (`p`).
  const followPoint = p => (w.ride ? (w.rideShown ?? w.rideTarget) : p);
  // A restored state at this map's size: fits and follow recomputed, a moved view at its center
  // and scale within this map's limits.
  function restoreNow(st, p, width, height) {
    // A follow of the vehicle saved before the ride ended (a hidden map shown again after "Missed it"
    // or Cancel trip: the same phase) ends, as it would have on a shown map.
    const follow = st.follow && !(st.follow.ride && !w.ride) ? st.follow : null;
    if (w.following && !follow) w.stopFollow?.();
    const lim = limitsOf?.() ?? null;
    if (follow && w.startFollow) {
      markMoved();
      // Following you, saved before boarding: on to the vehicle at the mode's first level (the draw's boarding).
      const boarded = !!w.ride && follow.ride === false;
      const level = boarded ? w.ride.level : follow.level;
      Object.assign(w, { following: true, level, followSpan: boarded ? FOLLOW_SPANS[level] : follow.span });
      const fp = followPoint(p);
      if (fp) { w.followAt = fp; w.view = viewAt(fp, w.followSpan, width / height, lim); } else w.view = w.fit;
      w.updateLocate();
    } else if (st.moved && w.model.origin) {
      markMoved();
      w.view = viewAt(mapPoint(w.model, st.moved.center), st.moved.mpp * width, width / height, lim);
    } else {
      Object.assign(w, { mode: st.mode ?? 'first', touched: false });
      w.view = w.fit;
    }
  }
  // `jump`: a size change, no ease.
  w.draw = (input, here = null, note = '', { jump = false } = {}) => {
    w.redraw = opts => w.draw(input, here, note, opts);
    // A ride phase change: the first view, follow off (2026-11-12).
    if (w.finished != null && input.finished !== w.finished) reset();
    w.finished = input.finished;
    const { width, height } = size();
    const model = routeMapModel({ ...input, aspect: width / height, width });
    const rf = input.follow ?? null;
    const prevRide = w.ride;
    w.ride = rf;
    w.rideTarget = rf ? rideFollowTarget(model, rf.leg) : null;
    w.rideShown = null; // the point the ridden vehicle is drawn at in this draw
    const focused = svg.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    w.model = model;
    w.rideLines = rideLines(model);
    w.note = note;
    w.fits = model.fits;
    const p = mapPoint(model, here);
    const restored = !!w.pending; // a follow carried over from the other map, not a boarding
    if (w.pending) {
      const st = w.pending;
      w.pending = null;
      restoreNow(st, p, width, height);
    } else if (!w.touched || !w.view) {
      // At a fit, it follows the changes (2026-11-12): eased on the live maps; the first drawing
      // and a size change jump.
      if (!w.view || jump || !live) w.view = w.fit;
      else if (!sameView(animGoal ?? w.view, w.fit, width)) animateTo(w.fit);
    }
    // The vehicles' glide (2026-11-21): each is drawn where it was drawn last, eased along its
    // route to the answer's point; Reduce Motion, a first drawing, a new leg or trip or a changed
    // route shape snap (vehicleGlide, pathKey). The ride marker's fix and the MBTA's position are
    // one identity, on one progress basis (routeMapModel): a forward switch glides, a backward one
    // snaps like any other backward move.
    const snap = reducedMotion();
    const now = Date.now();
    const states = new Map();
    const identity = v => `${v.leg}|${v.tripId ?? ''}|${v.pathKey}`;
    const mark = (x, y, cls) => { const g = svgEl('g', { class: cls }); g.dataset.x = x; g.dataset.y = y; w.marks.push(g); return g; };
    w.marks = [];
    w.stopMarks = [];
    const parts = [];
    for (const wk of model.walks) parts.push(svgEl('line', { class: 'map-walk', x1: wk.from.x, y1: wk.from.y, x2: wk.to.x, y2: wk.to.y, 'data-kind': wk.kind }));
    for (const l of model.legs) parts.push(svgEl('polyline', { class: `map-leg${l.faded ? ' faded' : ''}${l.off ? ' off' : ''}`, stroke: mapColor(l.color), 'data-color': l.color ?? '', points: l.path.map(p => `${p.x},${p.y}`).join(' ') }));
    for (const st of model.stops) {
      const g = mark(st.x, st.y, `map-stop${st.major ? ' major' : ''}${st.off ? ' off' : ''}`);
      w.stopMarks.push(g);
      g.append(svgEl('circle', { r: st.major ? 6 : 3.5, stroke: mapColor(st.color) }));
      if (st.label || w.selected === st.id) g.append(svgEl('text', { x: 10, y: 4, class: 'map-label' }, st.name));
      if (pan) {
        g.append(svgEl('circle', { r: 14, class: 'map-hit' }));
        g.dataset.stop = st.id;
        if (interactive) { // the sheet's stops are buttons
          g.dataset.focus = `${focusKey}:stop:${st.id}`;
          g.setAttribute('role', 'button');
          g.setAttribute('tabindex', '0');
          g.setAttribute('aria-label', st.name);
          g.setAttribute('aria-pressed', String(w.selected === st.id));
        }
      }
      parts.push(g);
    }
    // The start and end pins (2026-11-09): decorative, above the stops and below the vehicles.
    for (const pl of model.places) {
      const g = mark(pl.x, pl.y, `map-pin ${pl.kind}${pl.faded ? ' faded' : ''}${pl.onStop ? ' on-stop' : ''}`);
      g.setAttribute('aria-hidden', 'true');
      g.append(svgEl('path', { d: 'M0 0C-2 -6 -8 -10 -8 -16A8 8 0 1 1 8 -16C8 -10 2 -6 0 0Z' }), svgEl('circle', { cy: -16, r: 3, class: 'hole' }));
      if (pl.label) g.append(svgEl('text', { x: pl.side === 'left' ? -PIN_LABEL_X : PIN_LABEL_X, y: -12, 'text-anchor': pl.side === 'left' ? 'end' : null, class: 'map-label' }, pl.label));
      parts.push(g);
    }
    w.vehicleMarks = [];
    for (const v of model.vehicles) {
      // The point it is drawn at now, and the glide getting it there. The same answer again (a
      // redrawing poll, a 1 Hz fix stream) keeps the running glide's clock; a new one glides from
      // where it is drawn, forward only (vehicleGlide); a new leg, trip or shape starts at the
      // answer. A departing vehicle's state goes with it, so one that comes back snaps.
      const prev = w.vehicles.get(v.id);
      const key = identity(v);
      const same = !snap && prev?.key === key;
      let glide = null;
      if (same) {
        glide = prev.x === v.x && prev.y === v.y && prev.along === v.along
          ? prev.glide
          : vehicleGlide({ prev: prev.shown, fromAlong: prev.shownAlong, to: v, along: v.along, path: v.path, nowMs: now });
      }
      const at = glide ? glideAt(glide, now) : null;
      if (at?.done) glide = null;
      const shown = glide ? at : { x: v.x, y: v.y };
      const g = mark(v.x, v.y, `map-vehicle${v.mine ? ' mine' : ''}${v.gps ? ' gps' : ''}`);
      if (glide) { g.dataset.sx = shown.x; g.dataset.sy = shown.y; }
      if (v.mine && w.ride && v.leg === w.ride.leg) w.rideShown = shown;
      states.set(v.id, { key, x: v.x, y: v.y, along: v.along, shown, shownAlong: shown.along ?? v.along, glide });
      // A circle with a point at `heading` (the travel direction, along the route while it glides);
      // the label stays upright.
      const heading = (glide && headingAtAlong(v.path, shown.along)) ?? v.heading ?? 0;
      const r = Math.max(11, v.label.length * 3 + 3) * (v.mine ? 1.25 : 1), tip = r + 7;
      const pin = svgEl('path', { d: `M${tip} 0L${r * 0.5} ${-r * 0.866}A${r} ${r} 0 1 0 ${r * 0.5} ${r * 0.866}Z`, fill: mapColor(v.color), transform: `rotate(${heading})` });
      // At your GPS position (2026-11-12): a blue ring and halo, like the location dot it replaces.
      if (v.gps) g.append(svgEl('circle', { r: r + 9, class: 'halo' }));
      g.append(pin, svgEl('text', { y: v.mine ? 4 : 3.2, 'text-anchor': 'middle', fill: textOn(v.color) }, v.label));
      Object.assign(g.dataset, { vehicle: v.id, heading: Math.round(heading) });
      w.vehicleMarks.push({ g, v, pin, glide });
      parts.push(g);
    }
    w.vehicles = states;
    if (p && !model.ride?.gps) { const g = mark(p.x, p.y, 'map-here'); g.append(svgEl('circle', { r: 14, class: 'halo' }), svgEl('circle', { r: 6, class: 'dot' })); parts.push(g); }
    // The base map beneath, built once per origin (a vehicle or location redraw reuses it).
    const baseKey = model.origin && basemap ? `${model.origin.lat},${model.origin.lon}` : null;
    if (w.base?.key !== baseKey) {
      const layers = baseKey && basemapFor(model.origin);
      w.base = layers ? { key: baseKey, ...basemapGroup(layers) } : null;
    }
    svg.replaceChildren(...(w.base ? [w.base.g] : []), ...parts);
    overlays = null;
    apply();
    if (w.vehicleMarks.some(m => m.glide) && !glideFrame) glideFrame = requestAnimationFrame(stepGlides);
    // Boarding while following you: the follow goes on to the vehicle at the mode's first level
    // (2026-11-19). The ride gone with no phase change (a missed connection, a cancelled trip) ends it.
    const boarded = w.following && !restored && !prevRide && !!rf;
    if (boarded) Object.assign(w, { level: rf.level, followSpan: FOLLOW_SPANS[rf.level] });
    else if (w.following && prevRide && !rf) w.stopFollow?.();
    // Following (2026-11-10): each new position recenters; none (lost, outside) leaves the map still.
    // While riding, the vehicle's point (the ride marker's: GPS or the MBTA's), not the phone's.
    // A gliding vehicle is followed by the glide's frames instead (glideFollow), in step with where
    // it is drawn, rather than easing to a point it has already left.
    if (w.following) {
      const fp = followPoint(p);
      if (rf || fp) w.followAt = fp; // riding without a position: held, not on your last fix
      const gliding = w.vehicleMarks.some(m => m.glide && m.v.mine && m.v.leg === w.ride?.leg);
      // While the ridden vehicle glides, the glide's frames own the view, and an ease already on its
      // way (a follow tap, the other zoom level) goes on to its end first: the frames keep out of an
      // ease's way until it is done (one writer to w.view at a time; cutting it there jumped the zoom).
      if (fp && !gliding) w.followTo?.(fp, boarded);
    }
    w.updateLocate?.();
    showCaption();
    if (focused) svg.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    // The clock may have stepped back since the last frame (an NTP correction, the simulator): the
    // moment just drawn must not hold this drawing's glides until it catches up.
    glideMoment = 0;
  };
  new ResizeObserver(() => { overlays = null; if (!w.touched && w.redraw) w.redraw({ jump: true }); else apply(); }).observe(svg);
  // Inside an option card: a tap on the map doesn't toggle the card (a picture too).
  el.addEventListener('click', e => e.stopPropagation());
  const pointers = new Map(); // the fingers on the map (a gesture holds off follow's recenter)
  if (!pan && !locate && !followRide) return w;

  // Pan and zoom limits once the base map is in: the view's edges within commuter rail's farthest
  // stations (the base map's `reach`, 2 km more) and the trip, out until all of it shows
  // (2026-11-09; until then the center, 5 km more).
  const limits = limitsOf = () => {
    const o = w.model?.origin;
    const area = basemap && o ? areaRect(basemap.reach, projector(o.lat, o.lon)) : null;
    const { width, height } = size();
    return viewLimits(w.fit, { area, aspect: width / height });
  };
  const tools = Object.assign(document.createElement('div'), { className: 'map-tools' });
  let followTo = null;
  // The follow core (2026-11-19: the app's locate, and the share page's follow button).
  const nextLevel = () => nextFollowLevel({ following: w.following, level: w.level, width: w.view?.w ?? 0 });
  const levelLabel = () => (nextLevel() === 'area' ? 'Zoom out to the area' : 'Zoom in to the street');
  let locateBtn = null, followBtn = null, outside = false;
  // A tap while following: the other level, about the vehicle or you (held without a position).
  const toggleLevel = () => {
    w.level = nextLevel();
    w.followSpan = FOLLOW_SPANS[w.level];
    if (w.followAt) followTo(w.followAt, true);
    w.updateLocate();
  };
  // The button's icons, by kind: the vehicle glyphs (2026-11-19; outline off, filled while
  // following: app.css .veh-glyph) and locate's arrow (filled while following you: .arrow-glyph).
  const GLYPHS = {
    bus: () => [svgEl('rect', { x: 5, y: 3, width: 14, height: 15, rx: 3, class: 'body' }), svgEl('path', { d: 'M5 11h14', class: 'inner' }), svgEl('path', { d: 'M8 18v3M16 18v3' }), svgEl('circle', { cx: 8.5, cy: 14.5, r: 0.6, class: 'inner' }), svgEl('circle', { cx: 15.5, cy: 14.5, r: 0.6, class: 'inner' })],
    rail: () => [svgEl('rect', { x: 6, y: 3, width: 12, height: 14, rx: 4, class: 'body' }), svgEl('path', { d: 'M6 10h12', class: 'inner' }), svgEl('circle', { cx: 9.5, cy: 13.5, r: 0.6, class: 'inner' }), svgEl('circle', { cx: 14.5, cy: 13.5, r: 0.6, class: 'inner' }), svgEl('path', { d: 'M9 17l-2 4M15 17l2 4' })],
    arrow: () => [svgEl('path', { d: 'M3 11 21 3l-8 18-2-8z' })],
  };
  const followIcon = kind => {
    const i = toolIcon(...GLYPHS[kind]());
    i.classList.add(kind === 'arrow' ? 'arrow-glyph' : 'veh-glyph');
    return i;
  };
  // A follow button's state; the icon swaps only when its kind changes, so the element and its focus stay.
  const syncFollowBtn = (b, kind, label) => {
    if (b.dataset.kind !== kind) { b.dataset.kind = kind; b.replaceChildren(followIcon(kind)); }
    if (b.getAttribute('aria-label') !== label) b.setAttribute('aria-label', label);
    const pressed = String(w.following);
    if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed);
  };
  // A tap on either button: the other level while following; else the vehicle while riding
  // (`w.onFollowRide`, the app's permission check; the share page starts at once), else you.
  const onFollowTap = () => {
    if (w.following && (w.followAt || w.ride)) toggleLevel();
    else if (w.ride) (w.onFollowRide ?? w.startRideFollow)();
    else w.onLocate?.();
  };
  if (locate || followRide) {
    // Off the follow: the view stays where it is (a drag, back to the trip, the whole map, leaving the bound).
    w.stopFollow = () => {
      Object.assign(w, { following: false, level: null, followSpan: null });
      w.updateLocate();
    };
    // The view that follows the ridden vehicle where it is drawn now (null: not following it, or
    // nothing drawn yet): the follow's span about the drawn point.
    drawnFollowView = () => {
      if (!w.following || !w.ride || !w.view || !w.followSpan || !w.rideShown) return null;
      const { width, height } = size();
      return viewAt(w.rideShown, w.followSpan, width / height, limits());
    };
    // You (or the ridden vehicle) at the follow span, eased; skipped during a gesture or when it would move under 2 px.
    // The ease tracks the drawn vehicle (`track`), so a glide that starts or retargets under it ends
    // in the right place, not where the vehicle was when the ease began.
    followTo = w.followTo = (p, force = false) => {
      if (!w.following || !w.view) return;
      const { width, height } = size();
      const to = viewAt(p, w.followSpan, width / height, limits());
      if (!force) {
        if (pointers.size) return;
        if (sameView(animGoal ?? w.view, to, width)) return;
      }
      animateTo(to, drawnFollowView);
    };
    // While the ridden vehicle glides, the view moves with the drawn marker (not with each
    // answer), at the follow's span. It keeps out of a gesture's or an ease's way (one writer to
    // w.view at a time) and stops for good when the glide does.
    glideFollow = () => {
      if (pointers.size || animGoal != null) return false;
      const to = drawnFollowView();
      if (!to) return false;
      if (sameView(w.view, to, size().width)) return false;
      w.view = to; w.followAt = w.rideShown;
      return true;
    };
    // A tap while riding (2026-11-19): follow the ridden vehicle at the mode's first level; with
    // no position yet the map holds until the first one.
    w.startRideFollow = () => {
      if (!w.ride || !w.fit) return;
      const at = w.rideShown ?? w.rideTarget;
      Object.assign(w, { following: true, level: w.ride.level, followSpan: FOLLOW_SPANS[w.ride.level], followAt: at });
      markMoved(); // the fit button shows; a redraw keeps the view
      if (at) followTo(at, true);
      apply();
      w.updateLocate();
    };
    w.updateLocate = () => {
      const rideLabel = w.ride && (w.following ? levelLabel() : `Follow ${w.ride.name}`);
      if (locateBtn) {
        locateBtn.disabled = outside && !w.ride;
        syncFollowBtn(locateBtn, w.ride?.mode ?? 'arrow', rideLabel
          || (locateBtn.disabled ? 'Center on my location (outside the map)' : !w.following ? 'Center on my location' : levelLabel()));
      }
      if (followBtn) {
        followBtn.hidden = !(w.ride && (w.following || w.rideTarget));
        if (w.ride) syncFollowBtn(followBtn, w.ride.mode, rideLabel);
      }
    };
  }
  // Locate (2026-11-09; `w.onLocate`, the caller's: the location, then w.startFollow). From
  // 2026-11-10 it follows you: a first tap zooms to the street, later ones switch street / area.
  // While riding (2026-11-19) it is the follow button: the vehicle's glyph, `w.onFollowRide`.
  if (locate) {
    // `data-focus`: the main list's redraw keeps its focus.
    locateBtn = mapToolButton('map-locate', 'Center on my location', `${focusKey}:locate`, followIcon('arrow'), onFollowTap);
    locateBtn.dataset.kind = 'arrow';
    locateBtn.setAttribute('aria-pressed', 'false');
    tools.append(locateBtn);
    // Off while your known position is outside the base map's bound (2026-11-09); it ends follow.
    // Not while riding: the vehicle is what it follows.
    w.setLocateOutside = out => {
      if (outside === out) return;
      outside = out;
      if (out && !w.ride) w.stopFollow();
      w.updateLocate();
    };
    // The first position after a tap: follow on, at street level (not while following the vehicle).
    w.startFollow = here => {
      if (w.ride && w.following) return;
      const p = mapPoint(w.model, here);
      if (!p || !w.fit) return;
      Object.assign(w, { following: true, level: 'street', followSpan: FOLLOW_SPANS.street, followAt: p });
      markMoved(); // the fit button shows; a redraw keeps the view
      followTo(p, true);
      w.updateLocate();
    };
  }
  // Back to the trip (⤢ until 2026-11-09): a route inside frame corners.
  // Trip + me (2026-11-12): the same with a filled dot, you, in the top-left corner.
  const fitIcon = kind => toolIcon(svgEl('path', { d: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4' }), svgEl('circle', { cx: 9, cy: 15, r: 1.6 }), svgEl('circle', { cx: 15, cy: 9, r: 1.6 }), svgEl('path', { d: 'M10.2 13.8 13.8 10.2' }),
    ...(kind === 'me' ? [svgEl('circle', { cx: 8.6, cy: 8.6, r: 2.2, fill: 'currentColor', stroke: 'none' })] : []));
  fitBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'map-tool map-fit', hidden: true });
  fitBtn.dataset.focus = `${focusKey}:fit`;
  // From a moved view, the first view; at a fit, the other one (2026-11-12).
  fitBtn.addEventListener('click', e => {
    e.stopPropagation();
    const next = nextFit();
    if (!next || !w.view) return;
    w.stopFollow?.();
    Object.assign(w, { mode: next, touched: false });
    animateTo(w.fit);
    apply(); // the button's label now, not after the ease
  });
  tools.append(fitBtn);
  // The share page's follow button (2026-11-19), below back to the trip: shown while riding a leg
  // whose vehicle has a position (and while following, through a lost one).
  if (followRide) {
    // Its icon, label and state come from updateLocate's first draw.
    followBtn = mapToolButton('map-follow', 'Follow the vehicle', `${focusKey}:follow`, document.createTextNode(''), onFollowTap);
    followBtn.hidden = true;
    tools.append(followBtn);
  }
  // The whole map (the sheet, 2026-11-09): fully zoomed out over the bound; hidden until the base
  // map is in and while already all the way out (apply).
  if (interactive) {
    wholeBtn = mapToolButton('map-whole', 'Show the whole map', `${focusKey}:whole`, toolIcon(svgEl('path', { d: 'M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z M9 4v14 M15 6v14' })), () => {
      const lim = w.fit && limits();
      if (!lim?.edges || !w.view) return;
      w.stopFollow?.();
      const { width, height } = size();
      markMoved();
      animateTo(wholeView(lim, width / height));
    });
    wholeBtn.hidden = true;
    tools.append(wholeBtn);
  }
  el.append(tools);
  if (!pan) return w;

  // Taps and keys on stops; drags and pinches move the view. While following (2026-11-10), a drag
  // ends it; a pinch, the wheel, a double-tap or a two-finger tap keeps it, zooming about you, at
  // the new span. A single tap waits DOUBLE_TAP_MS for a second one (2026-11-13).
  // A gesture: px moved, a drag, a pinch, the most fingers down, when the first went down, the
  // first two's midpoint (a two-finger tap).
  let moved = 0, dragged = false, pinched = false, maxPointers = 0, downAt = 0, downMid = null;
  let lastTap = null, tapTimer = 0;
  const stopFit = () => { fitAnim++; animGoal = null; };
  // `from` zoomed by `factor` about `at`, or you while following (which goes on at the new span).
  const zoomFollow = (from, factor, at) => {
    const c = w.following && w.followAt ? w.followAt : at;
    const to = zoomView(from, factor, c.x, c.y, limits());
    if (w.following) { w.level = null; w.followSpan = to.w; }
    return to;
  };
  const toView = (cx, cy) => { const r = svg.getBoundingClientRect(); return { x: w.view.x + (cx - r.left) * mpp(), y: w.view.y + (cy - r.top) * mpp() }; };
  // A stop: selected (the sheet: toggled, its name in the caption; the main map: labeled). Elsewhere:
  // the main map's label cleared.
  const tapSelect = id => {
    if (!svg.isConnected) return;
    if (id) select(id);
    else if (!interactive && w.selected) { w.selected = null; w.redraw?.(); }
  };
  // Twice in or out about the point (you while following), eased; a moved view.
  const tapZoom = (factor, client) => {
    if (!w.view) return;
    const to = zoomFollow(animGoal ?? w.view, factor, toView(client.x, client.y));
    markMoved();
    animateTo(to, w.following ? drawnFollowView : null); // following: about the vehicle where it is drawn
    apply(); // the fit button now, not after the ease
  };
  svg.addEventListener('click', e => {
    if (dragged || maxPointers > 1) return;
    const t = { t: performance.now(), x: e.clientX, y: e.clientY };
    clearTimeout(tapTimer);
    if (doubleTap(lastTap, t)) { lastTap = null; tapZoom(TAP_ZOOM, t); return; }
    lastTap = t;
    // The tapped stop, or a nearer drawn one whose hit circle (14 px) also holds the tap: dots can
    // be 10 px apart (2026-11-17), so the topmost hit circle isn't always the dot tapped.
    const hit = e.target.closest?.('[data-stop]');
    const near = !hit ? null : [...svg.querySelectorAll('.map-stop[data-stop]:not([display])')]
      .map(g => { const r = g.querySelector('circle').getBoundingClientRect(); return { g, d: Math.hypot(r.x + r.width / 2 - t.x, r.y + r.height / 2 - t.y) }; })
      .filter(c => c.d <= 14)
      .reduce((a, b) => (!a || b.d < a.d ? b : a), null);
    const id = (near?.g ?? hit)?.dataset.stop ?? null;
    tapTimer = setTimeout(() => tapSelect(id), DOUBLE_TAP_MS);
  });
  if (interactive) svg.addEventListener('keydown', e => {
    const g = e.target.closest?.('[data-stop]');
    if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(g.dataset.stop); }
  });
  svg.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    stopFit();
    if (e.isPrimary) pointers.clear(); // no other finger is down: any left lost their lift
    if (!pointers.size) { moved = 0; dragged = false; pinched = false; maxPointers = 0; downMid = null; downAt = performance.now(); }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    maxPointers = Math.max(maxPointers, pointers.size);
    if (pointers.size === 2) { const [a, b] = pointers.values(); downMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
    // A redraw can detach the pressed mark, and iOS still sends the lift there (DESIGN.md 2026-12-11).
    if (e.target !== svg) for (const t of ['pointerup', 'pointercancel']) e.target.addEventListener(t, up, { once: true });
  });
  svg.addEventListener('pointermove', e => {
    const prev = pointers.get(e.pointerId);
    if (!prev || !w.view) return;
    const cur = { x: e.clientX, y: e.clientY };
    moved += Math.hypot(cur.x - prev.x, cur.y - prev.y);
    if (!dragged && moved < TAP_SLOP_PX) return;
    if (!dragged) { dragged = true; try { svg.setPointerCapture(e.pointerId); } catch {} }
    const others = [...pointers].filter(([id]) => id !== e.pointerId).map(([, q]) => q);
    if (others.length) {
      const o = others[0], d0 = Math.hypot(prev.x - o.x, prev.y - o.y), d1 = Math.hypot(cur.x - o.x, cur.y - o.y);
      const mid = toView((cur.x + o.x) / 2, (cur.y + o.y) / 2);
      pinched = true;
      if (d0 > 0) w.view = zoomFollow(w.view, d1 / d0, mid);
    } else {
      if (!pinched) w.stopFollow?.(); // a finger left from a pinch keeps following
      w.view = panView(w.view, -(cur.x - prev.x) * mpp(), -(cur.y - prev.y) * mpp(), limits());
    }
    pointers.set(e.pointerId, cur);
    markMoved();
    apply();
  });
  const up = e => {
    if (!pointers.delete(e.pointerId) || pointers.size) return;
    if (!dragged && twoFingerTap({ pointers: maxPointers, moved, ms: performance.now() - downAt })) {
      lastTap = null;
      clearTimeout(tapTimer);
      tapZoom(1 / TAP_ZOOM, downMid);
    }
    setTimeout(() => { dragged = false; });
  };
  svg.addEventListener('pointerup', up);
  svg.addEventListener('pointercancel', up);
  // The wheel (2026-11-13): the main map's plain wheel scrolls the page; ctrl (a trackpad pinch) zooms.
  svg.addEventListener('wheel', e => {
    if (!w.view) return;
    const f = wheelZoom({ deltaY: e.deltaY, ctrlKey: e.ctrlKey, plain: interactive });
    if (f == null) return;
    stopFit();
    e.preventDefault();
    w.view = zoomFollow(w.view, f, toView(e.clientX, e.clientY));
    markMoved();
    apply();
  }, { passive: false });
  // Drags don't reach setup's card, nor pull-to-refresh (2026-11-13); the main map's taps still
  // reach the wake lock (pointerdown).
  el.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
  if (interactive) el.addEventListener('pointerdown', e => e.stopPropagation(), { passive: true });
  return w;
}

