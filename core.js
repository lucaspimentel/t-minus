// Pure logic for T-Minus. No DOM, no network; unit tested with `node --test`.

export const TZ = 'America/New_York';
const MIN = 60_000;
export const toMinute = ms => Math.floor(ms / MIN) * MIN;
// The leave-by is cut to the minute the app shows ("6:05pm" truncates seconds), so every
// countdown to it names that same minute on every surface (CLAUDE.md: "A countdown and the
// time beside it name the same moment"). Vehicle times stay exact.
const leaveByAt = (dep, walkBefore, slack) => toMinute(dep - (walkBefore + slack) * MIN);
export const DEFAULT_DEPARTURE_COUNT = 4;
export const MISSED_MINUTES = 5;
export const MAX_DEPARTURE_COUNT = 8;
export const DEFAULT_STOP_SLACK_MINUTES = 1;
export const DEFAULT_WAKE_MINUTES = 10;
// A leg becomes the timing leg only when its headway is this much longer than the current one's,
// so the choice doesn't flip back and forth between refreshes.
export const TIMING_HYSTERESIS = 1.5;

// Effects that affect whether/when a trip runs. Facility and station-amenity alerts are excluded.
export const ALERT_EFFECTS = new Set([
  'DELAY', 'DETOUR', 'SUSPENSION', 'SHUTTLE', 'STOP_CLOSURE', 'STATION_CLOSURE',
  'CANCELLATION', 'SERVICE_CHANGE', 'STOP_MOVE', 'STOP_MOVED', 'NO_SERVICE',
]);

// ---------- config ----------

const HHMM_RE = /^\d{1,2}:\d{2}$/;
const COLOR_RE = /^[0-9A-Fa-f]{6}$/;
export const MAX_TRANSIT_LEGS = 8; // each costs the server 2 MBTA requests per check (AUDIT.md #1)
const MAX_TRIP_CHARS = 4000; // the trip as JSON (a 4-leg Green trip with labels is ~1,600)

function parseHHMM(s) {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
}

export function validateConfig(cfg, { requireIds = false } = {}) {
  const errors = [];
  if (!cfg || typeof cfg !== 'object') return ['Config must be a JSON object.'];
  if (cfg.stopSlackMinutes !== undefined && !(Number.isFinite(cfg.stopSlackMinutes) && cfg.stopSlackMinutes >= 0)) {
    errors.push('stopSlackMinutes must be a number >= 0.');
  }
  if (cfg.wakeMinutes !== undefined && !(Number.isFinite(cfg.wakeMinutes) && cfg.wakeMinutes >= 0)) {
    errors.push('wakeMinutes must be a number >= 0.');
  }
  if (cfg.wakeRiding !== undefined && typeof cfg.wakeRiding !== 'boolean') {
    errors.push('wakeRiding must be true or false.');
  }
  if (cfg.departureCount !== undefined &&
      !(Number.isInteger(cfg.departureCount) && cfg.departureCount >= 1 && cfg.departureCount <= MAX_DEPARTURE_COUNT)) {
    errors.push(`departureCount must be an integer from 1 to ${MAX_DEPARTURE_COUNT}.`);
  }
  if (cfg.shareName !== undefined && !(typeof cfg.shareName === 'string' && shareNameOk(cfg.shareName))) {
    errors.push(`shareName must be text of up to ${SHARE_NAME_MAX} characters.`);
  }
  // No trips is valid: the settings stay after the last trip is deleted.
  if (!Array.isArray(cfg.trips)) {
    errors.push(cfg.commutes
      ? 'This is the old config format (commutes); rebuild it as trips in setup.'
      : 'trips must be an array.');
    return errors;
  }
  cfg.trips.forEach((t, i) => {
    const p = `${tripLabel(cfg.trips, i)}:`;
    if (JSON.stringify(t)?.length > MAX_TRIP_CHARS) errors.push(`${p} is too large (over ${MAX_TRIP_CHARS} characters).`);
    if (!t?.name) errors.push(`${p} name is required.`);
    if (t?.id === undefined) {
      if (requireIds) errors.push(`${p} id is required.`);
    } else if (typeof t.id !== 'string' || !TRIP_ID_RE.test(t.id)) {
      errors.push(`${p} id must be 1-40 letters, digits, "_" or "-".`);
    } else if (cfg.trips.findIndex(o => o?.id === t.id) !== i) {
      errors.push(`${p} id is used by another trip.`);
    }
    if (!Array.isArray(t?.legs)) { errors.push(`${p} legs must be an array.`); return; }
    const transitCount = t.legs.filter(l => l?.kind === 'transit').length;
    if (transitCount < 1) errors.push(`${p} needs at least one transit leg.`);
    if (transitCount > MAX_TRANSIT_LEGS) errors.push(`${p} has more than ${MAX_TRANSIT_LEGS} transit legs.`);
    t.legs.forEach((l, j) => {
      const q = `${p} legs[${j}]`;
      if (l?.kind === 'walk' || l?.kind === 'transfer') {
        if (!Number.isFinite(l.minutes) || l.minutes < 0) errors.push(`${q}.minutes must be a number >= 0.`);
      } else if (l?.kind === 'transit') {
        if (!l.route) errors.push(`${q}.route is required.`);
        if (l.also !== undefined && !(Array.isArray(l.also) && l.also.every(r => typeof r === 'string' && r && r !== l.route))) {
          errors.push(`${q}.also must be a list of other route ids.`);
        }
        if (l.routeLabels !== undefined && (typeof l.routeLabels !== 'object' || Array.isArray(l.routeLabels) || l.routeLabels === null)) {
          errors.push(`${q}.routeLabels must be an object.`);
        }
        if (l.direction_id !== 0 && l.direction_id !== 1) errors.push(`${q}.direction_id must be 0 or 1.`);
        if (!l.stop || !l.alight) errors.push(`${q}.stop and .alight are required.`);
        else if (l.stop === l.alight) errors.push(`${q}.stop and .alight must differ.`);
        if (l.label !== undefined && typeof l.label !== 'string') errors.push(`${q}.label must be a string.`);
        if (l.color !== undefined && !COLOR_RE.test(l.color)) errors.push(`${q}.color must be a 6-digit hex color like "ED8B00".`);
        for (const k of ['lat', 'lon']) {
          if (l[k] !== undefined && !Number.isFinite(l[k])) errors.push(`${q}.${k} must be a number.`);
        }
      } else {
        errors.push(`${q}.kind must be walk, transfer, or transit.`);
      }
    });
    if (t.window !== undefined) {
      const w = t.window;
      const ok = w && HHMM_RE.test(w.from ?? '') && HHMM_RE.test(w.to ?? '') &&
        parseHHMM(w.from) < 24 * 60 && parseHHMM(w.to) <= 24 * 60;
      if (!ok) errors.push(`${p} window must be { "from": "HH:MM", "to": "HH:MM" } (to may be 24:00).`);
    }
    if (t.near !== undefined && t.near !== true) errors.push(`${p} near must be true if present.`);
    if (t.near === true && t.window != null) errors.push(`${p} can't have both near and window.`);
    if (t.autoBell !== undefined && !validAutoBell(t.autoBell)) {
      errors.push(`${p} autoBell must be { "days": [0-6, Sunday 0], "arriveBy": "HH:MM" }.`);
    }
    if (t.timingLeg !== undefined && t.timingLeg !== null &&
        !(Number.isInteger(t.timingLeg) && t.timingLeg >= 0 && t.timingLeg < transitCount)) {
      errors.push(`${p} timingLeg must be a transit leg index from 0 to ${transitCount - 1}.`);
    }
  });
  return errors;
}

// ---------- trip ids ----------
// Each trip has a random, stable `id` (2026-11-10): per-trip state (en-route, reminders, cache,
// the manual pick, last used, auto-bells, the widget, boarding) is keyed by it, not by position.
// References to it are `tripRef` (`tripId` is the MBTA trip). No "/": keys are `${id}/...`.
export const TRIP_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function newTripId(taken = [], rand = Math.random) {
  const used = new Set(taken);
  for (;;) {
    let id = 't';
    for (let i = 0; i < 8; i++) id += Math.floor(rand() * 36).toString(36);
    if (!used.has(id)) return id;
  }
}

// Keeps valid unique ids, assigns missing, invalid or duplicate ones (avoiding `taken`).
// `added`: anything changed.
export function withTripIds(cfg, rand = Math.random, taken = []) {
  if (!Array.isArray(cfg?.trips)) return { cfg, added: false };
  const used = new Set(taken);
  let added = false;
  const trips = cfg.trips.map(t => {
    if (!t || typeof t !== 'object') return t;
    if (typeof t.id === 'string' && TRIP_ID_RE.test(t.id) && !used.has(t.id)) { used.add(t.id); return t; }
    const id = newTripId(used, rand);
    used.add(id);
    added = true;
    return { ...t, id };
  });
  return { cfg: added ? { ...cfg, trips } : cfg, added };
}

// Export: ids stay on this phone (an import always gets new ones).
export function withoutTripIds(cfg) {
  if (!Array.isArray(cfg?.trips)) return cfg;
  return { ...cfg, trips: cfg.trips.map(t => { if (!t || typeof t !== 'object') return t; const { id: _, ...rest } = t; return rest; }) };
}

export function tripIndex(trips, ref) {
  return ref == null ? -1 : (trips ?? []).findIndex(t => t?.id === ref);
}

// Reminder keys: `${tripRef}/${rowKey}`.
export const reminderKeyOf = (ref, rowKey) => `${ref}/${rowKey}`;
export const reminderRef = key => key.slice(0, key.indexOf('/') < 0 ? key.length : key.indexOf('/'));
export function tripReminders(reminders, ref) {
  return Object.fromEntries(Object.entries(reminders ?? {}).filter(([k]) => reminderRef(k) === ref));
}

// The trip's transit legs as a string (route, `also`, direction, board and alight stops): two
// trips with the same key ride the same vehicles. Names, walks, transfers, windows and labels
// don't count. Computed, never stored.
export function legsKey(trip) {
  return JSON.stringify((trip?.legs ?? []).filter(l => l?.kind === 'transit')
    .map(l => [l.route, [...(l.also ?? [])].sort(), l.direction_id, l.stop, l.alight]));
}

// Another trip in `trips` with the same legs (a duplicate, noted when saving), or null.
export function sameLegsAs(trips, trip) {
  const key = legsKey(trip);
  return (trips ?? []).find(t => t && t.id !== trip.id && legsKey(t) === key) ?? null;
}

// A setup save (2026-11-11): what happens to the per-trip state of each trip id that has some
// (en-route state, reminders, cached data). Same id and same legs: kept (`changed` when the trip
// object changed: the server's copies get the new one). A started trip (a ride, "Leaving now",
// "At the stop") whose legs changed or that was deleted continues as the one-off (`toOneOff`: a
// copy of the old trip, same id); only one can: a ride before a started trip, then the trip
// shown, then the latest. The rest is dropped. `oneOff` (the existing one-off's trip):
// 'keep', 'replace' (its id dropped for `toOneOff`), 'absorb' (its id is now a saved trip with
// the same legs: setup's Undo of a delete) or 'drop' (that saved trip has other legs).
export function setupSavePlan({ oldTrips = [], newTrips = [], oneOff = null, enRoute = {}, reminders = {}, cacheRefs = [], shownRef = null }) {
  const oldBy = new Map(oldTrips.map(t => [t.id, t]));
  const newBy = new Map(newTrips.map(t => [t.id, t]));
  const oneId = oneOff?.id ?? null;
  let one = 'keep';
  if (oneOff && newBy.has(oneId)) one = legsKey(newBy.get(oneId)) === legsKey(oneOff) ? 'absorb' : 'drop';
  const refs = new Set([...Object.keys(enRoute ?? {}), ...Object.keys(reminders ?? {}).map(reminderRef), ...cacheRefs]);
  const keep = [], changed = [], drop = [], candidates = [];
  const started = st => !!st && (tripStarted(st) || !!st.ride);
  const keepRef = (ref, before, after) => {
    keep.push(ref);
    if (JSON.stringify(before) !== JSON.stringify(after)) changed.push({ ref, trip: after, renamed: before.name !== after.name });
  };
  for (const ref of refs) {
    if (oneId != null && ref === oneId) {
      if (one === 'absorb') keepRef(ref, oneOff, newBy.get(ref));
      else if (one === 'drop') drop.push(ref);
      continue;
    }
    const before = oldBy.get(ref), after = newBy.get(ref);
    if (before && after && legsKey(before) === legsKey(after)) keepRef(ref, before, after);
    else if (before && started(enRoute?.[ref])) candidates.push(ref);
    else drop.push(ref);
  }
  const pool = [...candidates];
  if (oneOff && one === 'keep' && started(enRoute?.[oneId])) pool.push(oneId);
  const latest = st => st?.ride?.boardedAt ?? st?.at ?? 0;
  pool.sort((a, b) => (!!enRoute[b].ride - !!enRoute[a].ride) || ((b === shownRef) - (a === shownRef)) || (latest(enRoute[b]) - latest(enRoute[a])));
  const [winner, ...losers] = pool;
  drop.push(...losers);
  const toOneOff = winner != null && winner !== oneId ? winner : null;
  if (toOneOff && oneOff && one === 'keep') {
    one = 'replace';
    if (!drop.includes(oneId)) drop.push(oneId);
  }
  return { keep, changed, toOneOff, drop, oneOff: one };
}

// What the server holds for this phone in stored reminders and en-route states: the entries
// to delete when that storage is cleared (the trip-id migration).
export function staleServerEntries(reminders, enRoute) {
  const out = [];
  for (const r of Object.values(reminders ?? {})) if (r?.id) out.push({ kind: 'reminder', id: r.id });
  for (const s of Object.values(enRoute ?? {})) if (s?.alert?.id) out.push({ kind: 'ride', id: s.alert.id });
  return out;
}

// Deletes of reminders and followed rides the server hasn't acknowledged, kept by the app and sent
// again: { kind: 'rides' | 'reminders', id, at, started?, key?, retryAt? }. Reminders are at most
// 12 h ahead and rides end at 3 h, so older entries are dropped.
export const PUSH_DELETE_KEEP_MS = 12 * 3600_000;
export const PUSH_DELETE_MAX = 50;
export function keptPushDeletes(list, nowMs) {
  return (Array.isArray(list) ? list : [])
    .filter(d => (d?.kind === 'rides' || d?.kind === 'reminders') && typeof d.id === 'string' && d.id && Number.isFinite(d.at) && nowMs - d.at < PUSH_DELETE_KEEP_MS)
    .slice(-PUSH_DELETE_MAX);
}
export function addPushDelete(list, entry, nowMs) {
  return keptPushDeletes([...keptPushDeletes(list, nowMs).filter(d => d.id !== entry.id), { ...entry, at: nowMs }], nowMs);
}
// `?reason=started`: the server keeps a leave card (the app turns it into the walk card).
// `?reason=cancelled`: the ride was cancelled; the server tells the rider (its card or a push).
export const pushDeletePath = d => `/${d.kind}/${d.id}${d.started ? '?reason=started' : d.cancelled ? '?reason=cancelled' : ''}`;

// Number of departures to show; optional in saved configs.
export function departureCount(cfg) {
  return cfg.departureCount ?? DEFAULT_DEPARTURE_COUNT;
}

export function stopSlackMinutes(cfg) {
  return cfg.stopSlackMinutes ?? DEFAULT_STOP_SLACK_MINUTES;
}

export function wakeMinutes(cfg) {
  return cfg.wakeMinutes ?? DEFAULT_WAKE_MINUTES;
}

// Keep the screen on while a ride is tracked (keepAwakeRiding); on unless turned off.
export function wakeRiding(cfg) {
  return cfg.wakeRiding ?? true;
}

// Transit legs plus the minutes around them: walking before the first transit leg, after the
// last one, and the transfer time between each consecutive pair (missing transfer = 0).
export function tripShape(trip) {
  const transit = [];
  const gaps = [0];
  for (const l of trip.legs) {
    if (l.kind === 'transit') { transit.push(l); gaps.push(0); } else gaps[gaps.length - 1] += l.minutes;
  }
  return { transit, walkBefore: gaps[0], walkAfter: gaps[gaps.length - 1], transfers: gaps.slice(1, -1) };
}

// A transit leg's routes: the primary one, then any others that also count (`also`, e.g. the
// Green Line branches between Government Center and Park Street).
export const legRoutes = l => [l.route, ...(l.also ?? [])];

// Stops and routes worth fetching/alerting for a trip.
export function commuteEntities(trip) {
  const routes = new Set();
  const stops = new Set();
  for (const l of trip.legs) {
    if (l.kind !== 'transit') continue;
    for (const r of legRoutes(l)) routes.add(r);
    for (const s of [l.stop, l.alight]) if (s) stops.add(s);
  }
  return { routes, stops };
}

// ---------- setup form model ----------

// Editor model for one trip: walk/transfer minutes as fields around the transit legs instead
// of separate legs. `formToTrip` writes the canonical legs back (walk, transit, transfer,
// transit, ..., walk), omitting zero-minute walks and transfers.
export function tripToForm(trip) {
  const { transit, walkBefore, walkAfter, transfers } = tripShape(trip);
  return {
    name: trip.name ?? '',
    window: trip.window ? { ...trip.window } : null,
    near: trip.near === true,
    timingLeg: Number.isInteger(trip.timingLeg) ? trip.timingLeg : null,
    autoBell: { days: [...(trip.autoBell?.days ?? [])], arriveBy: trip.autoBell?.arriveBy ?? '' },
    walkBefore,
    walkAfter,
    transit: transit.map((l, i) => ({
      route: l.route, direction_id: l.direction_id, stop: l.stop, alight: l.alight,
      ...routeLook(l),
      transferBefore: i === 0 ? 0 : transfers[i - 1],
    })),
  };
}

// A transit leg's other routes, stored labels, color, and board stop coordinates, when present.
const routeLook = l => ({
  ...(l.also?.length && { also: [...l.also] }),
  ...(l.routeLabels !== undefined && { routeLabels: { ...l.routeLabels } }),
  ...(l.label !== undefined && { label: l.label }),
  ...(l.color !== undefined && { color: l.color }),
  ...(l.lat !== undefined && { lat: l.lat, lon: l.lon }),
});

export function formToTrip(form) {
  const legs = [];
  if (form.walkBefore > 0) legs.push({ kind: 'walk', minutes: form.walkBefore });
  form.transit.forEach((t, i) => {
    if (i > 0 && t.transferBefore > 0) legs.push({ kind: 'transfer', minutes: t.transferBefore });
    legs.push({ kind: 'transit', route: t.route, direction_id: t.direction_id, stop: t.stop, alight: t.alight, ...routeLook(t) });
  });
  if (form.walkAfter > 0) legs.push({ kind: 'walk', minutes: form.walkAfter });
  const trip = { name: form.name };
  if (form.window) trip.window = { ...form.window };
  else if (form.near) trip.near = true;
  if (Number.isInteger(form.timingLeg)) trip.timingLeg = form.timingLeg;
  // No days (or no time): off.
  const ab = form.autoBell;
  if (ab?.days?.length && HHMM_RE.test(ab.arriveBy ?? '')) trip.autoBell = { days: [...ab.days].sort((a, b) => a - b), arriveBy: ab.arriveBy };
  trip.legs = legs;
  return trip;
}

// Buses are known by number ("132"); rail by name ("Orange Line", "Green Line B").
export function routeLabel(route) {
  const a = route.attributes ?? {};
  return (a.type === 3 ? a.short_name : a.long_name) || a.short_name || a.long_name || route.id;
}

// Compact label for rows and setup summaries: "Orange", "Green B", "Mattapan" for rail,
// "CR Haverhill" for commuter rail, "Silver SL1" for the Silver Line, "Bus 132" / "Bus CT3" for
// other buses.
export function shortRouteLabel(route) {
  const a = route.attributes ?? {};
  if (a.type === 2) return `CR ${(a.long_name || route.id).replace(/ Line$/, '')}`;
  if (a.type === 3 && a.short_name) return `${a.short_name.startsWith('SL') ? 'Silver' : 'Bus'} ${a.short_name}`;
  return (a.long_name || routeLabel(route)).replace(/ Line\b/, '');
}

// One label for several routes' short labels: their shared leading words, the rest joined
// with "/" ("Green B/C/D/E", "Bus 136/137"). `short`: rail lines keep only the shared part
// ("Green"); buses and the Silver Line keep the numbers.
export function commonLabel(labels, short = false) {
  const uniq = [...new Set(labels)];
  if (uniq.length < 2) return uniq[0] ?? '';
  const words = uniq.map(l => l.split(' '));
  let n = 0;
  while (words.every(w => n < w.length - 1 && w[n] === words[0][n])) n++;
  if (!n) return uniq.join('/');
  const head = words[0].slice(0, n).join(' ');
  if (short && !/^(Bus|Silver)$/.test(head)) return head;
  return `${head} ${words.map(w => w.slice(n).join(' ')).join('/')}`;
}

// Refreshes each transit leg's `label` and `color` from `/routes` resources; legs whose route
// isn't listed keep what they have. A leg with `also` routes is labeled by what they share
// ("Green", "Bus 136/137") and keeps each route's own label in `routeLabels` (for the vehicle).
export function labelLegs(cfg, routes) {
  const byId = new Map(routes.map(r => [r.id, r]));
  return {
    ...cfg,
    trips: cfg.trips.map(t => ({
      ...t,
      legs: t.legs.map(l => {
        const r = l.kind === 'transit' && byId.get(l.route);
        if (!r) return l;
        const color = r.attributes?.color;
        const { routeLabels: _, ...rest } = l;
        const out = { ...rest, label: shortRouteLabel(r), ...(COLOR_RE.test(color ?? '') && { color }) };
        if (!l.also?.length) return out;
        const labels = Object.fromEntries(legRoutes(l).map(id => [id, byId.get(id) ? shortRouteLabel(byId.get(id)) : id]));
        return { ...out, label: commonLabel(Object.values(labels), true), routeLabels: labels };
      }),
    })),
  };
}

// The route's two ends, "A - B": a bus's long name already is; rail long names are just the
// line ("Orange Line"), so use the direction destinations ("Forest Hills - Oak Grove").
export function routeEnds(route) {
  const a = route.attributes ?? {};
  if (a.type === 3) return a.long_name ?? '';
  const d = a.direction_destinations;
  return Array.isArray(d) && d[0] && d[1] ? `${d[0]} - ${d[1]}` : '';
}

// Routes whose label, number, long name, or ends contain the query, in MBTA sort order.
export function searchRoutes(routes, query = '') {
  const q = query.trim().toLowerCase();
  return routes
    .filter(r => !q || [routeLabel(r), shortRouteLabel(r), routeEnds(r), r.attributes?.short_name, r.attributes?.long_name, r.id]
      .some(s => s && String(s).toLowerCase().includes(q)))
    .sort((a, b) => (a.attributes?.sort_order ?? 0) - (b.attributes?.sort_order ?? 0));
}

// Stops (JSON:API stop resources) whose name contains the query, keeping trip order.
export function searchStops(stops, query = '') {
  const q = query.trim().toLowerCase();
  return q ? stops.filter(s => (s.attributes?.name ?? s.id).toLowerCase().includes(q)) : stops;
}

// Drop-off candidates: the stops after the board stop in this direction's trip order.
export function stopsAfter(stops, boardId) {
  const i = stops.findIndex(s => s.id === boardId);
  return i < 0 ? [] : stops.slice(i + 1);
}

// ---------- rail network (station-first legs) ----------

// The subway, light-rail and commuter rail network from `/route_patterns?filter[canonical]=true&include=
// representative_trip.stops`: each canonical pattern's stations in order (per branch, so the Red
// Line's Ashmont and Braintree branches stay apart), stations with their lines, and the lines'
// labels and colors from `/routes` resources (sorted by MBTA sort order).
// { lines: [{ id, label, color }], stations: [{ id, name, lat, lon, routes }],
//   patterns: [{ route, direction, stations: [id] }], parents: { platformId: stationId } }
export function railNetwork(doc, routes = []) {
  const inc = new Map((doc?.included ?? []).map(x => [`${x.type}/${x.id}`, x]));
  const byRoute = new Map(routes.map(r => [r.id, r]));
  const stations = new Map();
  const parents = {};
  const patterns = [];
  for (const p of doc?.data ?? []) {
    const route = p.relationships?.route?.data?.id;
    const trip = inc.get(`trip/${p.relationships?.representative_trip?.data?.id}`);
    if (!route || !trip) continue;
    const ids = [];
    for (const ref of trip.relationships?.stops?.data ?? []) {
      const stop = inc.get(`stop/${ref.id}`);
      const id = stop?.relationships?.parent_station?.data?.id ?? ref.id;
      if (id !== ref.id) parents[ref.id] = id;
      if (!stations.has(id)) {
        const a = stop?.attributes ?? {};
        stations.set(id, { id, name: a.name ?? id, lat: a.latitude ?? null, lon: a.longitude ?? null, routes: [] });
      }
      const st = stations.get(id);
      if (!st.routes.includes(route)) st.routes.push(route);
      if (ids.at(-1) !== id) ids.push(id);
    }
    patterns.push({ route, direction: p.attributes?.direction_id, stations: ids });
  }
  const order = id => byRoute.get(id)?.attributes?.sort_order ?? Infinity;
  const lines = [...new Set(patterns.map(p => p.route))].sort((a, b) => order(a) - order(b)).map(id => {
    const r = byRoute.get(id);
    return { id, label: r ? shortRouteLabel(r) : id, color: r?.attributes?.color ?? null };
  });
  return { lines, stations: [...stations.values()], patterns, parents };
}

// The station a stop id (station or platform) belongs to, or null if it isn't on the network.
export function networkStation(net, id) {
  const sid = net?.parents?.[id] ?? id;
  return net?.stations.find(s => s.id === sid) ?? null;
}

// railConnections' input from the network: each line's stations with coordinates.
export function railStopsFrom(net) {
  return (net?.lines ?? []).map(l => ({
    route: l.id, label: l.label, color: l.color,
    stops: net.stations.filter(s => s.routes.includes(l.id)).map(s => ({ id: s.id, lat: s.lat, lon: s.lon })),
  }));
}

// Stations whose name contains the query; names starting with it first.
export function searchStations(net, query = '') {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const starts = s => (s.name.toLowerCase().startsWith(q) ? 0 : 1);
  return (net?.stations ?? []).filter(s => s.name.toLowerCase().includes(q))
    .sort((a, b) => starts(a) - starts(b) || a.name.localeCompare(b.name));
}

// A next leg's groups (`reachableFrom`) without the line just ridden: a group is hidden when
// every one of its routes is in `arrived` (riding Green-B to Kenmore still lists C and D).
export function withoutArrived(groups, arrived) {
  const rode = new Set(arrived ?? []);
  const hidden = groups.filter(g => g.routes.length && g.routes.every(r => rode.has(r)));
  return { shown: groups.filter(g => !hidden.includes(g)), hidden };
}

// Stations reachable from `fromId` without a transfer, grouped per line color and direction:
// [{ key, routes, label, color, direction, toward: [last station names], stations: [{ id, name, routes }] }].
// Only patterns that pass `fromId` count, so branches never mix (no Ashmont → Quincy).
export function reachableFrom(net, fromId) {
  const from = networkStation(net, fromId)?.id ?? fromId;
  const line = id => net.lines.find(l => l.id === id);
  const rank = id => net.lines.findIndex(l => l.id === id);
  const groups = new Map();
  for (const p of [...net.patterns].sort((a, b) => rank(a.route) - rank(b.route))) {
    const i = p.stations.indexOf(from);
    if (i < 0 || i === p.stations.length - 1) continue;
    // Commuter rail lines all share one color: grouped per line, not as branches of one.
    const color = line(p.route)?.color ?? p.route;
    const key = `${isCommuterRailRoute(p.route) ? p.route : color}/${p.direction}`;
    if (!groups.has(key)) groups.set(key, { key, color: line(p.route)?.color ?? null, direction: p.direction, routes: [], toward: [], stations: new Map() });
    const g = groups.get(key);
    if (!g.routes.includes(p.route)) g.routes.push(p.route);
    const last = net.stations.find(s => s.id === p.stations.at(-1))?.name;
    if (last && !g.toward.includes(last)) g.toward.push(last);
    for (const id of p.stations.slice(i + 1)) {
      if (!g.stations.has(id)) g.stations.set(id, { id, name: net.stations.find(s => s.id === id)?.name ?? id, routes: [] });
      const st = g.stations.get(id);
      if (!st.routes.includes(p.route)) st.routes.push(p.route);
    }
  }
  return [...groups.values()].map(g => ({
    ...g, label: commonLabel(g.routes.map(r => line(r)?.label ?? r), true), stations: [...g.stations.values()],
  }));
}

// The leg for riding from one station to another without a transfer: every route with a pattern
// passing both in order (primary first by sort order), in that direction; null if none. `only`:
// the routes of the group picked from (North Station to Malden Center is the Orange Line or the
// Haverhill Line, whichever list the station was tapped in).
export function legBetween(net, fromId, toId, only = null) {
  const from = networkStation(net, fromId)?.id ?? fromId;
  const to = networkStation(net, toId)?.id ?? toId;
  const rank = id => net.lines.findIndex(l => l.id === id);
  const ok = net.patterns
    .filter(p => !only || only.includes(p.route))
    .filter(p => { const i = p.stations.indexOf(from); return i >= 0 && p.stations.indexOf(to) > i; })
    .sort((a, b) => rank(a.route) - rank(b.route));
  if (!ok.length) return null;
  const direction = ok[0].direction;
  const routes = [...new Set(ok.filter(p => p.direction === direction).map(p => p.route))];
  return { route: routes[0], also: routes.slice(1), direction };
}

// Auto-route (station to station on rail): up to `limit` ways from one station to another with
// at most `maxTransfers` changes, each leg a `legBetween` (Green branches serving both stations in
// one leg). No route rides twice in one direction (no Orange → Green → Orange; Green E → Green B
// at a shared station and Braintree → JFK/UMass → Ashmont are fine), transfers are within one station, and no station is passed twice (no
// riding past a change and back). Ranked by transfers, then stops ridden, then the transfer
// stations' names; an option with more transfers is kept only if it rides fewer stops than every
// option with fewer. Each option:
// { legs: [{ route, also, direction_id, stop, alight, stops }], transfers: [station name], stops }.
export function planRoutes(net, fromId, toId, maxTransfers = 2, limit = 3) {
  const from = networkStation(net, fromId)?.id;
  const to = networkStation(net, toId)?.id;
  if (!from || !to || from === to) return [];
  const name = id => net.stations.find(s => s.id === id)?.name ?? id;
  // Per station, the stations one leg away: Map<to, { leg, stops, via }> (fewest stops on the
  // leg's routes; `via`: the stations passed after `a`, `to` included).
  const memo = new Map();
  const hops = a => {
    if (memo.has(a)) return memo.get(a);
    const out = new Map();
    for (const p of net.patterns) {
      const i = p.stations.indexOf(a);
      if (i < 0) continue;
      for (let j = i + 1; j < p.stations.length; j++) {
        const b = p.stations[j];
        if (!out.has(b)) {
          const leg = legBetween(net, a, b);
          if (leg) out.set(b, { leg, stops: Infinity, via: [] });
        }
        const h = out.get(b);
        if (h && p.direction === h.leg.direction && [h.leg.route, ...h.leg.also].includes(p.route) && j - i < h.stops) {
          h.stops = j - i;
          h.via = p.stations.slice(i + 1, j + 1);
        }
      }
    }
    memo.set(a, out);
    return out;
  };
  const found = [];
  const walk = (at, path, used, seen) => {
    if (path.length > maxTransfers) return;
    for (const [b, { leg, stops, via }] of hops(at)) {
      const routes = [leg.route, ...leg.also].map(r => `${r}/${leg.direction}`);
      if (via.some(x => seen.has(x)) || routes.some(r => used.has(r))) continue;
      const next = [...path, { from: at, to: b, leg, stops }];
      if (b === to) found.push(next);
      else walk(b, next, new Set([...used, ...routes]), new Set([...seen, ...via]));
    }
  };
  walk(from, [], new Set(), new Set([from]));
  const options = found.map(path => ({
    legs: path.map(h => ({ route: h.leg.route, also: h.leg.also, direction_id: h.leg.direction, stop: h.from, alight: h.to, stops: h.stops })),
    transfers: path.slice(1).map(h => name(h.from)),
    stops: path.reduce((n, h) => n + h.stops, 0),
  }));
  options.sort((a, b) => a.transfers.length - b.transfers.length || a.stops - b.stops || a.transfers.join().localeCompare(b.transfers.join()));
  return options.filter(o => options.every(x => x.transfers.length >= o.transfers.length || x.stops > o.stops)).slice(0, limit);
}

// A trip editor form (tripToForm's shape) for a planned option: named "Oak Grove → Kendall/MIT",
// with the walks given and the default transfer time (3 min within a station).
export function planToForm(net, option, walkBefore, walkAfter) {
  const name = id => networkStation(net, id)?.name ?? id;
  const legs = option.legs;
  return optionToForm(option, name(legs[0].stop), name(legs[legs.length - 1].alight), walkBefore, walkAfter);
}

// The form for any planned option (rail or the server's, with buses): transfer minutes from the
// option's transfers when given (a walk between stops), else the default.
export function optionToForm(option, fromName, toName, walkBefore, walkAfter) {
  const legs = option.legs;
  return {
    name: `${fromName} → ${toName}`,
    window: null, near: false, timingLeg: null, walkBefore, walkAfter,
    transit: legs.map((l, i) => ({
      route: l.route, direction_id: l.direction_id, stop: l.stop, alight: l.alight, ...(l.also.length && { also: [...l.also] }),
      transferBefore: i === 0 ? 0 : option.transfers?.[i - 1]?.min ?? defaultTransferMinutes(legs[i - 1].alight, l.stop),
    })),
  };
}

// ---------- auto-route with buses (the server's network) ----------

// Typical speeds (km/h) for hops with no midday schedule: bus, light rail, subway, commuter rail
// (route types 3, 0, 1, 2).
const HOP_KMH = { 3: 13, 0: 18, 1: 30, 2: 60 };
export const WALK_TRANSFER_METERS = 250;
const WALK_M_PER_MIN = 80;
const SAME_STOP_TRANSFER_MIN = 3;
// A walk between two different stations leaves the fare gates (a new fare), so changes between
// stations are only within one, except pairs joined inside the gates.
const IN_SYSTEM_PAIRS = new Set(['place-dwnxg|place-pktrm', 'place-pktrm|place-dwnxg']);
const stationWalkOk = (a, b) => !a || !b || a === b || IN_SYSTEM_PAIRS.has(`${a}|${b}`);
// Expected wait when changing: half the gap between departures in the midday sample (2 hours),
// capped; a route and stop with none in the sample (or no sample) gets the default.
const SAMPLE_WINDOW_MIN = 120;
const WAIT_CAP_MIN = 30;
const WAIT_DEFAULT_MIN = 30; // none midday (peak-only, overnight): ranked as the least frequent
// Ranking: each transfer also costs this many minutes (a 44-min ride with 2 changes beats 52 with 1).
const TRANSFER_PENALTY_MIN = 5;
// Ranking: bus minutes count 1.25× (traffic; less reliable than rail). Of two ways equal on paper,
// the one with more of the ride on the subway ranks first (State to Main St: Orange to Oak Grove,
// then the 132, over the 132 from Malden Center).
const BUS_RIDE_WEIGHT = 1.25;

// The date for the midday ride-time sample: the next weekday (today on a weekday).
export function nextWeekday(nowMs) {
  let { date } = serviceDate(nowMs);
  for (;;) {
    const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (dow >= 1 && dow <= 5) return date;
    date = addDays(date, 1);
  }
}

// The planning network from /routes (types 0,1,2,3), /route_patterns (include=representative_trip.stops)
// and a midday /schedules sample of the same routes:
// { routes: { id: { label, color, type, dest } }, stops: { id: { id, name, lat, lon, parent } },
//   stations: { id: { id, name, lat, lon } },
//   patterns: [{ route, direction, stops: [id], mins: [hop minutes], waits: [expected wait at each stop] }] }.
// Rail keeps its canonical patterns; buses (none canonical) their typical ones (typicality 1).
// Hop minutes: the median over the sample's trips between the two stops, else distance at HOP_KMH.
export function transitNetwork(routesDoc, patternsDoc, schedulesDoc) {
  const routes = {};
  for (const r of routesDoc?.data ?? []) {
    const a = r.attributes ?? {};
    routes[r.id] = { label: shortRouteLabel(r), color: a.color ?? null, type: a.type, dest: a.direction_destinations ?? [] };
  }
  const inc = new Map((patternsDoc?.included ?? []).map(x => [`${x.type}/${x.id}`, x]));
  const stops = {};
  const stations = {};
  const patterns = [];
  for (const p of patternsDoc?.data ?? []) {
    const route = p.relationships?.route?.data?.id;
    const r = routes[route];
    const a = p.attributes ?? {};
    if (!r || !(r.type === 3 ? a.typicality === 1 : a.canonical === true)) continue;
    const trip = inc.get(`trip/${p.relationships?.representative_trip?.data?.id}`);
    const ids = [];
    for (const ref of trip?.relationships?.stops?.data ?? []) {
      const st = inc.get(`stop/${ref.id}`);
      const sa = st?.attributes ?? {};
      const parent = st?.relationships?.parent_station?.data?.id ?? null;
      stops[ref.id] ??= { id: ref.id, name: sa.name ?? ref.id, lat: sa.latitude ?? null, lon: sa.longitude ?? null, parent };
      if (parent) stations[parent] ??= { id: parent, name: sa.name ?? parent, lat: sa.latitude ?? null, lon: sa.longitude ?? null };
      if (ids.at(-1) !== ref.id) ids.push(ref.id);
    }
    if (ids.length > 1) patterns.push({ route, direction: a.direction_id, stops: ids });
  }
  // Median minutes per consecutive stop pair (by trip, in stop_sequence order).
  const byTrip = new Map();
  const deps = new Map(); // route@stop → departures in the sample
  const seen = new Set(); // a commuter rail trip on two routes is listed once per route
  for (const s of schedulesDoc?.data ?? []) {
    const trip = s.relationships?.trip?.data?.id;
    const stop = s.relationships?.stop?.data?.id;
    const route = s.relationships?.route?.data?.id;
    if (route && stop && s.attributes?.departure_time) deps.set(`${route}@${stop}`, (deps.get(`${route}@${stop}`) ?? 0) + 1);
    const once = `${trip}|${stop}|${s.attributes?.stop_sequence}`;
    if (seen.has(once)) continue;
    seen.add(once);
    const t = Date.parse(s.attributes?.departure_time ?? s.attributes?.arrival_time ?? '');
    if (!trip || !stop || !Number.isFinite(t)) continue;
    if (!byTrip.has(trip)) byTrip.set(trip, []);
    byTrip.get(trip).push({ stop, seq: s.attributes?.stop_sequence ?? 0, t });
  }
  const pairs = new Map();
  for (const list of byTrip.values()) {
    list.sort((x, y) => x.seq - y.seq);
    for (let i = 1; i < list.length; i++) {
      const k = `${list[i - 1].stop}>${list[i].stop}`;
      if (!pairs.has(k)) pairs.set(k, []);
      pairs.get(k).push((list[i].t - list[i - 1].t) / MIN);
    }
  }
  const median = xs => { const v = [...xs].sort((a, b) => a - b); const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
  for (const p of patterns) {
    const kmh = HOP_KMH[routes[p.route].type] ?? HOP_KMH[3];
    p.mins = p.stops.slice(1).map((b, i) => {
      const a = p.stops[i];
      const seen = pairs.get(`${a}>${b}`);
      if (seen?.length) return Math.max(0, median(seen));
      const A = stops[a], B = stops[b];
      return A.lat != null && B.lat != null ? distanceMeters(A, B) / 1000 / kmh * 60 : 2;
    });
    p.waits = p.stops.map(id => {
      const n = deps.get(`${p.route}@${id}`);
      return n ? Math.min(WAIT_CAP_MIN, SAMPLE_WINDOW_MIN / n / 2) : WAIT_DEFAULT_MIN;
    });
  }
  return { routes, stops, stations, patterns };
}

// A stop or station id's stops (a station: its platforms and berths).
const stopsAt = (net, id) => (net.stations[id] ? Object.values(net.stops).filter(s => s.parent === id).map(s => s.id) : net.stops[id] ? [id] : []);
// What a leg or a search result names: the stop's station if it has one, else the stop.
const placeOf = (net, id) => net.stops[id]?.parent ?? id;
const placeName = (net, id) => (net.stations[id] ?? net.stops[id])?.name ?? id;

// Per-network indexes (built once): patterns by stop, and nearby stops on a ~250 m grid.
const netIndex = new WeakMap();
function indexOf(net) {
  let ix = netIndex.get(net);
  if (ix) return ix;
  const at = new Map(); // stop → [[pattern index, position]]
  net.patterns.forEach((p, pi) => p.stops.forEach((s, i) => { if (!at.has(s)) at.set(s, []); at.get(s).push([pi, i]); }));
  const CELL = 0.003;
  const cellOf = s => `${Math.floor(s.lat / CELL)},${Math.floor(s.lon / CELL)}`;
  const grid = new Map();
  for (const s of Object.values(net.stops)) {
    if (s.lat == null) continue;
    const k = cellOf(s);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(s);
  }
  // Stops you can change to from `id`: itself and its station's other stops (3 min), others within
  // WALK_TRANSFER_METERS (max(3, meters / 80) min), never another station's (Chinatown to
  // Boylston: out of the gates and a new fare; Downtown Crossing to Park Street is inside):
  // [{ id, min, meters }].
  const near = new Map();
  const transfersFrom = id => {
    if (near.has(id)) return near.get(id);
    const s = net.stops[id];
    const out = new Map([[id, { id, min: SAME_STOP_TRANSFER_MIN, meters: 0 }]]);
    if (s?.lat != null) {
      const [cy, cx] = cellOf(s).split(',').map(Number);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        for (const o of grid.get(`${cy + dy},${cx + dx}`) ?? []) {
          if (out.has(o.id) || !at.has(o.id)) continue;
          const same = s.parent && o.parent === s.parent;
          const m = distanceMeters(s, o);
          if (same) out.set(o.id, { id: o.id, min: SAME_STOP_TRANSFER_MIN, meters: 0 });
          else if (m <= WALK_TRANSFER_METERS && stationWalkOk(s.parent, o.parent)) out.set(o.id, { id: o.id, min: Math.max(SAME_STOP_TRANSFER_MIN, Math.ceil(m / WALK_M_PER_MIN)), meters: Math.round(m) });
        }
      }
    }
    if (s?.parent) for (const o of Object.values(net.stops)) if (o.parent === s.parent && !out.has(o.id) && at.has(o.id)) out.set(o.id, { id: o.id, min: SAME_STOP_TRANSFER_MIN, meters: 0 });
    const list = [...out.values()];
    near.set(id, list);
    return list;
  };
  ix = { at, transfersFrom };
  netIndex.set(net, ix);
  return ix;
}

// Phase 3: the stops within a walk of a point (an address, a place, the phone's location): the
// nearest stop of each pattern within POINT_WALK_METERS (per pattern, not per route: a route's
// nearest stop can be where one of its patterns ends), with walk minutes (straight line × 1.3 for
// streets, at 80 m/min), nearest first: [{ id, min, meters }] for planTrips.
export const POINT_WALK_METERS = 800;
const STREET_FACTOR = 1.3;
export function pointEnds(net, point, meters = POINT_WALK_METERS) {
  const { at } = indexOf(net);
  const near = new Map();
  for (const s of Object.values(net.stops)) {
    if (s.lat == null || !at.has(s.id)) continue;
    const m = distanceMeters(point, s);
    if (m <= meters) near.set(s.id, m);
  }
  const best = new Map(); // pattern → [stop, meters]
  for (const [id, m] of near) {
    for (const [pi] of at.get(id)) if (!best.has(pi) || m < best.get(pi)[1]) best.set(pi, [id, m]);
  }
  const out = new Map();
  for (const [id, m] of best.values()) out.set(id, { id, meters: Math.round(m), min: Math.max(1, Math.ceil(m * STREET_FACTOR / WALK_M_PER_MIN)) });
  return [...out.values()].sort((a, b) => a.meters - b.meters);
}

// Where a change happens, for telling options apart: the station, a bus stop's station within a
// walk, else '*' (any bus stop).
function changeAt(net, place) {
  if (net.stations[place]) return place;
  const s = net.stops[place];
  if (s?.lat == null) return '*';
  let best = '*', bestM = WALK_TRANSFER_METERS;
  for (const st of Object.values(net.stations)) {
    if (st.lat == null) continue;
    const m = distanceMeters(s, st);
    if (m <= bestM) { best = st.id; bestM = m; }
  }
  return best;
}

// Up to `limit` ways from one stop or station to another with at most `maxTransfers` changes, on
// the network's patterns (buses and rail). A leg rides one pattern between two of its stops; other
// routes whose patterns serve both stops in the same direction ride along (`also`). Changes: the
// same stop or station (3 min), or a walk to a stop within WALK_TRANSFER_METERS. No route ridden
// twice (either direction), no station passed twice. Ranked by total minutes: walks, rides (bus
// minutes × BUS_RIDE_WEIGHT),
// changes (walks between stops count twice), each change's expected wait, and TRANSFER_PENALTY_MIN
// per transfer. One option per route chain (a line's branches as one) and change stations
// (`changeAt`).
// `from` / `to`: an id (stop or station; comma-separated: any of them, e.g. both sides of a street),
// or the stops near a point with their walks: [{ id, min }].
// Each: { legs: [{ route, also, direction_id, stop, alight, stopName, alightName, stops (ridden) }], transfers:
// [{ name ("Downtown Crossing", or "Downtown Crossing → Park Street" for a walk between stations),
// meters (walked), min }], minutes (rides and changes, no waits), walkBefore, walkAfter (the
// chosen ends' walks; 0 for an id) } (stops named by their station when they have one).
export function planTrips(net, from, to, maxTransfers = 2, limit = 3) {
  const ends = x => (Array.isArray(x) ? x : String(x).split(',').map(id => ({ id, min: 0 })))
    .flatMap(e => stopsAt(net, e.id).map(id => ({ id, min: e.min })));
  const origin = ends(from);
  const target = new Map(ends(to).map(e => [e.id, e.min]));
  if (!origin.length || !target.size || (!Array.isArray(from) && from === to)) return [];
  const { at, transfersFrom } = indexOf(net);
  const found = [];
  // Per stop and number of legs, the best minutes boarding there (label pruning, with slack for
  // other options: a board is skipped once it is 20+ min worse than the best seen).
  const best = new Map();
  const SLACK = 20;
  // `spent`: minutes so far; `cost`: the same with walks between stops counted twice (getting off
  // a stop early to walk farther ranks below riding on to the stop by the station).
  const walk = (boards, path, used, seen, spent, cost) => {
    for (const b of boards) {
      const key = `${b.id}#${path.length}`;
      const t = cost + b.min + b.meters / WALK_M_PER_MIN + (b.before ?? 0);
      const m = spent + b.min;
      if ((best.get(key) ?? Infinity) + SLACK < t) continue;
      if (t < (best.get(key) ?? Infinity)) best.set(key, t);
      // Each starting stop has its own places passed (riding from one may pass another).
      const passed = path.length ? seen : new Set([placeOf(net, b.id)]);
      for (const [pi, i] of at.get(b.id) ?? []) {
        const p = net.patterns[pi];
        const rk = p.route;
        if (used.has(rk)) continue;
        // Changing (not the first leg): the expected wait for this route here, in the ranking only.
        const wait = path.length ? p.waits?.[i] ?? WAIT_DEFAULT_MIN : 0;
        let ride = 0;
        const weight = net.routes[p.route]?.type === 3 ? BUS_RIDE_WEIGHT : 1;
        const via = [];
        for (let j = i + 1; j < p.stops.length; j++) {
          const s = p.stops[j];
          ride += p.mins[j - 1];
          // `seen` holds places (a stop's station, else the stop): no station passed twice.
          if (passed.has(placeOf(net, s))) break;
          via.push(placeOf(net, s));
          const leg = { pattern: pi, from: b.id, to: s, minutes: ride, walk: b, stops: j - i };
          if (target.has(s)) {
            const after = target.get(s);
            found.push({ path: [...path, leg], minutes: m + ride, after, cost: t + wait + ride * weight + after + TRANSFER_PENALTY_MIN * path.length });
            continue;
          }
          if (path.length < maxTransfers) {
            const nextUsed = new Set(used).add(rk);
            const nextSeen = new Set([...passed, ...via]);
            // Change here, within this station, or walk to a place not passed yet (not back to a
            // station ridden through: Blue past State to Government Center, then walk to State).
            const here = placeOf(net, s);
            walk(transfersFrom(s).filter(x => placeOf(net, x.id) === here || !nextSeen.has(placeOf(net, x.id))), [...path, leg], nextUsed, nextSeen, m + ride, t + wait + ride * weight);
          }
        }
      }
    }
  };
  // The first board's walk counts in the ranking, not in `minutes` (returned as walkBefore).
  walk(origin.map(e => ({ id: e.id, min: 0, meters: 0, before: e.min })), [], new Set(), null, 0, 0);
  // Other routes making the same ride (same direction, both places in order: by station, since
  // the Green branches each have their own platform at Park Street).
  const alsoFor = (pi, a, b) => {
    const p = net.patterns[pi];
    const [pa, pb] = [placeOf(net, a), placeOf(net, b)];
    const out = new Set();
    for (const q of net.patterns) {
      if (q.route === p.route || q.direction !== p.direction) continue;
      const places = q.stops.map(x => placeOf(net, x));
      const i = places.indexOf(pa);
      if (i >= 0 && places.indexOf(pb, i + 1) > i) out.add(q.route);
    }
    return [...out];
  };
  const seenSig = new Set();
  const options = [];
  for (const f of found.sort((x, y) => x.cost - y.cost)) {
    const legs = f.path.map(l => {
      const p = net.patterns[l.pattern];
      const [stop, alight] = [placeOf(net, l.from), placeOf(net, l.to)];
      return { route: p.route, also: alsoFor(l.pattern, l.from, l.to), direction_id: p.direction, stop, alight, stopName: placeName(net, stop), alightName: placeName(net, alight), stops: l.stops };
    });
    const sig = legs.map(l => `${l.route}@${l.stop}>${l.alight}`).join('|');
    const shape = legs.map(l => [l.route, ...l.also].sort().join('/')).join('|') + '#' + legs.map(l => l.stop).join();
    // The same routes changing at the same stations: one option. A change at a bus stop counts as
    // the station within a walk of it, else as any bus stop (Medford Sq's stops are one change).
    // A line's branches are one (Green-B, Green-D: Green).
    const ride = legs.map(l => l.route.split('-')[0]).join('|') + '>' + legs.slice(0, -1).map(l => changeAt(net, l.alight)).join();
    if (seenSig.has(sig) || seenSig.has(shape) || seenSig.has(ride)) continue;
    // No route on two legs, riding along included (SL1 riding along to World Trade Center, then SL1).
    const sets = legs.map(l => [l.route, ...l.also]);
    if (sets.some((a, i) => sets.some((b, j) => j > i && a.some(r => b.includes(r))))) continue;
    seenSig.add(sig);
    seenSig.add(shape);
    seenSig.add(ride);
    // A walk between two stations (only Downtown Crossing to Park Street, inside the gates).
    const stationWalk = f.path.slice(1).some((l, k) => {
      const [off, on] = [placeOf(net, f.path[k].to), placeOf(net, l.from)];
      return off !== on && !!net.stations[off] && !!net.stations[on];
    });
    options.push({
      chain: legs.map(l => l.route.split('-')[0]).join('|'),
      stationWalk,
      legs,
      transfers: f.path.slice(1).map((l, k) => {
        const off = placeName(net, placeOf(net, f.path[k].to));
        const on = placeName(net, placeOf(net, l.from));
        return { name: off === on ? on : `${off} → ${on}`, meters: l.walk.meters, min: l.walk.min };
      }),
      minutes: Math.round(f.minutes),
      walkBefore: f.path[0].walk.before ?? 0,
      walkAfter: f.after,
    });
    if (options.length === limit * 4) break;
  }
  // The walk between stations only when no option on the same lines changes within a station
  // (Orange to Green: Haymarket or North Station over Downtown Crossing → Park Street, 185 m).
  // An option with more transfers than one ranked above it, and no faster, has no reason to show
  // (State to Main St: Orange → 137 → 132, 42 min, under Orange → 132, 37).
  const total = o => o.minutes + o.walkBefore + o.walkAfter;
  return options
    .filter(o => !o.stationWalk || !options.some(x => !x.stationWalk && x.chain === o.chain))
    .filter((o, i, kept) => !kept.some((x, j) => j < i && x.transfers.length < o.transfers.length && total(x) <= total(o)))
    .slice(0, limit)
    .map(({ chain: _c, stationWalk: _w, ...o }) => o);
}

// The planner's live times: `rows[i]` is option i's first catchable row (rowsFromDocs;
// null: nothing within the window). Ranked by arrival, then fewer transfers, then the search's
// order (which already favors rail); options without a row are dropped. Each: the option with
// `leave` (leave-by), `arrive` (eta) and `deps` ([{ dep, arr, source, headsign?, every? }] per
// transit leg).
export const TIMED_WINDOW_MIN = 120;
export function timedOptions(options, rows, limit = 8) {
  return options.map((o, i) => ({ o, i, r: rows[i] })).filter(x => x.r)
    .sort((a, b) => a.r.eta - b.r.eta || a.o.transfers.length - b.o.transfers.length || a.i - b.i)
    .slice(0, limit)
    .map(({ o, r }) => ({ ...o, leave: r.leaveBy, arrive: r.eta, deps: r.legs.map(l => ({ dep: l.dep, arr: l.arr, source: l.source, ...(l.headsign && { headsign: l.headsign }), ...(l.every && { every: l.every }) })) }));
}

// An auto-route option as timeline steps (timelineSteps' shape): Leave, the walk, each ride
// (`legs`: [{ label, color, from, to }] per option leg) with its timed vehicle (o.deps) and its
// stop count (the option leg's `stops`), the transfers between, the walk, Arrive. Timed: a
// transfer reads its walk and the time to spare (transferText). Untimed: no times, durations or
// badges; a transfer is its walk ("Walk 3 min to transfer"), or "Transfer" in the station.
export function optionSteps(o, { walkBefore, walkAfter, slack = 0, legs }) {
  const timed = o.leave != null;
  const steps = [{ kind: 'end', label: 'Leave', time: timed ? o.leave : null }];
  const parts = [walkBefore > 0 && `Walk ${walkBefore} min`, timed && slack > 0 && `${slack} min early at the stop`].filter(Boolean);
  if (parts.length) steps.push({ kind: 'walk', text: parts.join(' · '), walking: walkBefore > 0 });
  o.legs.forEach((l, i) => {
    const d = timed ? o.deps?.[i] : null;
    if (i > 0) {
      const prev = timed ? o.deps?.[i - 1] : null;
      const t = o.transfers?.[i - 1];
      const min = t?.min ?? 0; // a station name (rail only): no walk
      steps.push(d && prev ? { kind: 'walk', text: transferText(prev.arr, d.dep, min, !!d.every), walking: true }
        : min > 0 ? { kind: 'walk', text: `Walk ${min} min to transfer`, walking: true } : { kind: 'walk', text: 'Transfer', walking: false });
    }
    const { label, color, from, to } = legs[i];
    steps.push({
      kind: 'leg', from, to, minutes: d ? rideMinutes(d.dep, d.arr) : null, ...stopsOf(l.stops),
      leg: { label, color, ...(d && { dep: d.dep, arr: d.arr, source: d.source, ...(d.headsign && { headsign: d.headsign }), ...(d.every && { every: d.every }) }) },
    });
  });
  if (walkAfter > 0) steps.push({ kind: 'walk', text: `Walk ${walkAfter} min`, walking: true });
  steps.push({ kind: 'end', label: 'Arrive', time: timed ? o.arrive : null });
  return steps;
}

// The same option in two answers (a timed list's refresh): its routes and stops.
export const optionKey = o => o.legs.map(l => `${l.route}@${l.stop}>${l.alight}`).join('|');

// A leg's routes cut down to `keep` (at least one stays; the first kept becomes primary).
export function trimRoutes(leg, keep) {
  const routes = legRoutes(leg).filter(r => keep.includes(r));
  if (!routes.length) return { route: leg.route, also: leg.also ?? [] };
  return { route: routes[0], also: routes.slice(1) };
}

// Index of a stop in a direction's list, by its id or one of its child platforms.
const stopIndex = (stops, id) => stops.findIndex(s => s.id === id || (s.relationships?.child_stops?.data ?? []).some(c => c.id === id));

// Whether a direction's stop list (a /stops doc) has `boardId` before `alightId` (ids or child
// platforms): the route can carry the same leg.
export function servesInOrder(doc, boardId, alightId) {
  const stops = doc?.data ?? [];
  const i = stopIndex(stops, boardId);
  const j = stopIndex(stops, alightId);
  return i >= 0 && j > i;
}

// Board picker for a route without a chosen direction: stops you can board in both directions
// (most subway stations; direction 0's order) and those in one direction only (the two sides
// of a bus street), from the two directions' /stops docs. A direction's last stop can't be
// boarded, so a terminus goes under the direction leaving from it (Malden Center: toward
// Redstone only).
export function boardGroups(doc0, doc1) {
  return stopGroups([doc0, doc1].map(d => (d?.data ?? []).slice(0, -1)));
}

// Auto-route's To by route: stops you can get off at in either direction (each direction's first
// stop left out, as boardGroups leaves out the last), grouped the same way.
export function dropOffGroups(doc0, doc1) {
  return stopGroups([doc0, doc1].map(d => (d?.data ?? []).slice(1)));
}

function stopGroups(lists) {
  const ids = lists.map(l => new Set(l.map(s => s.id)));
  return {
    both: lists[0].filter(s => ids[1].has(s.id)),
    only: [lists[0].filter(s => !ids[1].has(s.id)), lists[1].filter(s => !ids[0].has(s.id))],
  };
}

// Auto-route's stop list for a route: each stop paired with the other direction's stop across the
// street, so you pick a place and the planner picks the side. A pair: the same name once "opp" is
// read as "@", a leading house number dropped and the two streets in either order, within
// PAIR_NAME_METERS; or any stop within PAIR_NEAR_METERS (same spot, cross streets named
// differently). Each stop pairs once, with the nearest match. `groups`: boardGroups or
// dropOffGroups. Rows: { ids, name (the "@" one of a pair), names (a pair's two, for search),
// both, toward (direction of an unpaired stop; null for one served both ways) }: shared stops,
// then direction 0's order, then direction 1's unpaired stops.
const PAIR_NAME_METERS = 150;
const PAIR_NEAR_METERS = 25;
export const normalStopName = name => name.toLowerCase().replace(/\s+(opp|opposite)\s+/g, ' @ ').replace(/\s+/g, ' ').trim()
  .replace(/^\d+[a-z]?\s+/, '').split(' @ ').map(x => x.trim()).sort().join(' @ ');
export function stopPairs(groups) {
  const pos = s => ({ lat: s.attributes?.latitude, lon: s.attributes?.longitude });
  const name = s => s.attributes?.name ?? s.id;
  const used = new Set();
  const rows = groups.both.map(s => ({ ids: [s.id], name: name(s), both: false, toward: null }));
  for (const a of groups.only[0]) {
    let best = null;
    for (const b of groups.only[1]) {
      if (used.has(b.id) || !Number.isFinite(pos(a).lat) || !Number.isFinite(pos(b).lat)) continue;
      const m = distanceMeters(pos(a), pos(b));
      const ok = m <= PAIR_NEAR_METERS || (m <= PAIR_NAME_METERS && normalStopName(name(a)) === normalStopName(name(b)));
      if (ok && (!best || m < best.m)) best = { b, m };
    }
    if (!best) { rows.push({ ids: [a.id], name: name(a), both: false, toward: 0 }); continue; }
    used.add(best.b.id);
    const at = / opp /i.test(name(a)) && !/ opp /i.test(name(best.b)) ? name(best.b) : name(a);
    rows.push({ ids: [a.id, best.b.id], name: at, both: true, toward: null, names: [name(a), name(best.b)] });
  }
  for (const b of groups.only[1]) if (!used.has(b.id)) rows.push({ ids: [b.id], name: name(b), both: false, toward: 1 });
  return rows;
}

// Drop-off choices from a board stop (id or child platform): per direction serving it, the
// stops after it. Directions with none (e.g. at the end of the line) are left out.
export function alightGroups(doc0, doc1, boardId) {
  return [doc0, doc1].map((doc, direction) => {
    const stops = doc?.data ?? [];
    const i = stopIndex(stops, boardId);
    return { direction, stops: i < 0 ? [] : stops.slice(i + 1) };
  }).filter(g => g.stops.length);
}

// The no-trips help line, on the main screen and in setup's empty trip list.
export const NO_TRIPS_HELP = 'Plan your commute, and T-Minus tells you when to leave.';

export const CONNECTION_METERS = 200;

// Rail lines at a stop (JSON:API stop with latitude/longitude). A rail station connects only to
// the lines listing that station (State and Government Center are ~155 m apart but separate);
// another stop (a street bus stop has no parent station) to lines with a station within
// CONNECTION_METERS. `railStops`: [{ route, label, color, stops: [{ id, lat, lon }] }].
// Branches of one line (same color) merge: [{ label: 'Green B/C/D/E', color }]; two or more
// commuter rail lines are "Commuter Rail" (South Station's twelve made a tag wider than the screen).
export function railConnections(stop, railStops, exclude = []) {
  const a = stop?.attributes ?? {};
  const here = { lat: a.latitude, lon: a.longitude };
  const isStation = (railStops ?? []).some(line => line.stops.some(s => s.id === stop.id));
  const hasPos = !isStation && Number.isFinite(here.lat) && Number.isFinite(here.lon);
  const byColor = new Map();
  for (const line of railStops ?? []) {
    if (exclude.includes(line.route)) continue;
    const at = line.stops.some(s => s.id === stop.id || (hasPos && Number.isFinite(s.lat) && distanceMeters(here, s) <= CONNECTION_METERS));
    if (at) addLine(byColor, line);
  }
  return mergedLines(byColor);
}

// Lines per color, for one stop's tags: branches of one line merge ("Green B/C/D/E").
function addLine(byColor, line) {
  const key = line.color ?? line.route;
  if (!byColor.has(key)) byColor.set(key, { color: line.color, labels: [] });
  if (!byColor.get(key).labels.includes(line.label)) byColor.get(key).labels.push(line.label);
}
const mergedLines = byColor => [...byColor.values()].map(c => ({
  label: c.labels.length > 1 && c.labels.every(l => /^CR /.test(l)) ? 'Commuter Rail' : commonLabel(c.labels), color: c.color }));

// Rail lines for each stop of one drop-off list (JSON:API stops): a station in the list tags
// itself; otherwise each station tags only the list's nearest non-station stop within
// CONNECTION_METERS (on the 132, "opp Oak Grove Sta", not Glen Rock Rd a block away).
// Returns Map<stopId, [{ label, color }]>.
export function stopConnections(stops, railStops, exclude = []) {
  const stationIds = new Set((railStops ?? []).flatMap(l => l.stops.map(s => s.id)));
  const listed = new Set(stops.map(s => s.id));
  const candidates = stops.filter(s => !stationIds.has(s.id)).map(s => ({ id: s.id, lat: s.attributes?.latitude, lon: s.attributes?.longitude }))
    .filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  const tags = new Map();
  const tag = (id, line) => { if (!tags.has(id)) tags.set(id, new Map()); addLine(tags.get(id), line); };
  for (const line of railStops ?? []) {
    if (exclude.includes(line.route)) continue;
    for (const st of line.stops) {
      if (listed.has(st.id)) { tag(st.id, line); continue; }
      if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) continue;
      let best = null;
      for (const c of candidates) {
        const m = distanceMeters(c, st);
        if (m <= CONNECTION_METERS && (!best || m < best.m)) best = { id: c.id, m };
      }
      if (best) tag(best.id, line);
    }
  }
  return new Map([...tags].map(([id, byColor]) => [id, mergedLines(byColor)]));
}

// Tags for a board list ({ both, only: [dir0, dir1] }, boardGroups / dropOffGroups): per
// direction, so each side of a street gets the stations near it (stopConnections tags only the
// nearest stop of a list); a stop served both ways gets both directions' lines, once each.
export function groupConnections(groups, railStops, exclude = []) {
  const out = new Map();
  for (const own of groups.only) {
    for (const [id, lines] of stopConnections([...groups.both, ...own], railStops, exclude)) {
      out.set(id, rowConnections(new Map([[0, out.get(id) ?? []], [1, lines]]), [0, 1]));
    }
  }
  return out;
}

// One list row's tags when it stands for several stops (the planner's two sides of a street,
// stopPairs): each stop's lines from stopConnections, once each, in order.
export function rowConnections(conn, ids) {
  const seen = new Set();
  return ids.flatMap(id => conn.get(id) ?? []).filter(c => {
    const k = `${c.color}|${c.label}`;
    return !seen.has(k) && seen.add(k);
  });
}

// The return trip's name: "A → B" or "A to B" (one separator) becomes "B → A"; any other name
// gets " (return)"; a blank one stays blank (the editor suggests one from the stops).
export function returnName(name) {
  if (!name.trim()) return '';
  for (const [sep, other] of [[' → ', ' to '], [' to ', ' → ']]) {
    const parts = name.split(sep);
    if (parts.length !== 2 || name.includes(other)) continue;
    const [a, b] = parts.map(x => x.trim());
    if (a && b) return `${b} → ${a}`;
  }
  return `${name} (return)`;
}

// The trip back: legs in reverse order, opposite directions, board and drop-off swapped,
// walks swapped, each transfer kept between the same pair of legs. No time window. Reversed
// bus stops are usually on the other side of the street; the save-time stop check flags them.
// Named by returnName.
export function reverseTrip(trip) {
  const form = tripToForm(trip);
  const n = form.transit.length;
  const transit = form.transit.map((_, i) => {
    const t = form.transit[n - 1 - i];
    return {
      route: t.route, direction_id: 1 - t.direction_id, stop: t.alight, alight: t.stop, ...routeLook(t),
      transferBefore: i === 0 ? 0 : form.transit[n - i].transferBefore,
    };
  });
  return formToTrip({
    name: returnName(form.name),
    window: null,
    timingLeg: form.timingLeg == null ? null : n - 1 - form.timingLeg,
    walkBefore: form.walkAfter,
    walkAfter: form.walkBefore,
    transit,
  });
}

// Sets each transit leg's board stop coordinates (`lat`, `lon`) from loaded /stops docs (a child
// platform id takes its listed parent's); legs whose docs aren't loaded keep what they have.
// A /stops list (route + direction, `include=child_stops`) trimmed to what setup reads, for
// keeping on the phone: ids, names, coordinates and child stop ids; no `included` records.
export function trimStopsDoc(doc) {
  return {
    data: (doc?.data ?? []).map(s => ({
      type: 'stop', id: s.id,
      attributes: { name: s.attributes?.name, latitude: s.attributes?.latitude, longitude: s.attributes?.longitude },
      relationships: { child_stops: { data: (s.relationships?.child_stops?.data ?? []).map(c => ({ id: c.id })) } },
    })),
  };
}

// A saved copy from `at` (epoch ms) is past `ttl` ms (or has no time).
export function isStale(at, nowMs, ttl) {
  return !Number.isFinite(at) || nowMs - at >= ttl;
}

export function locateLegs(cfg, stopsByKey) {
  return {
    ...cfg,
    trips: cfg.trips.map(t => ({
      ...t,
      legs: t.legs.map(l => {
        if (l.kind !== 'transit') return l;
        const listed = stopsByKey.get(stopsKey(l.route, l.direction_id))?.data ?? [];
        const s = listed.find(x => x.id === l.stop || (x.relationships?.child_stops?.data ?? []).some(c => c.id === l.stop));
        const { latitude: lat, longitude: lon } = s?.attributes ?? {};
        return Number.isFinite(lat) && Number.isFinite(lon) ? { ...l, lat, lon } : l;
      }),
    })),
  };
}

// Approximate distance in meters (equirectangular; fine at city scale).
export function distanceMeters(a, b) {
  const k = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const dy = (a.lat - b.lat) * 111_320;
  const dx = (a.lon - b.lon) * 111_320 * k;
  return Math.hypot(dx, dy);
}

export const NEAR_METERS = 1000;

// "Show nearby" in the first leg's picker: about a 10-minute walk, and the same radius in
// degrees for the API's nearby stop search (filter[radius]).
export const NEARBY_ME_METERS = 800;
export const NEARBY_ME_DEGREES = 0.0072;

// "120 m" (to 10 m) under a kilometer, else "1.2 km".
export function formatDistance(m) {
  return m < 995 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}

// Route id → meters to its nearest stop among `stops` (JSON:API stops with latitude/longitude),
// from schedule records linking routes to stops. Records at other stops are ignored.
export function routeDistances(stops, schedules, here) {
  const at = new Map(stops.filter(s => s.attributes?.latitude != null)
    .map(s => [s.id, distanceMeters(here, { lat: s.attributes.latitude, lon: s.attributes.longitude })]));
  const out = new Map();
  for (const r of schedules) {
    const d = at.get(r.relationships?.stop?.data?.id);
    const route = r.relationships?.route?.data?.id;
    if (d == null || !route) continue;
    if (!(out.get(route) <= d)) out.set(route, d);
  }
  return out;
}

// Items with their distance from `here`, nearest first (stable); `coords(item)` gives
// { lat, lon } or null, and items without one go last with meters null.
export function byDistance(items, here, coords) {
  return items.map((item, i) => {
    const c = coords(item);
    return { item, i, meters: c && c.lat != null && c.lon != null ? distanceMeters(here, c) : null };
  }).sort((a, b) => (a.meters ?? Infinity) - (b.meters ?? Infinity) || a.i - b.i)
    .map(({ item, meters }) => ({ item, meters }));
}

// Trip to show for a position `{ lat, lon }`, or -1: among `near` trips with first-stop
// coordinates, the nearest within NEAR_METERS that is at least 2x closer than any `near` trip
// with a different first stop. Trips sharing the first stop go by list order.
export function pickByLocation(trips, pos) {
  const cands = [];
  trips.forEach((t, i) => {
    const first = t.near === true && t.legs.find(l => l.kind === 'transit');
    if (first && Number.isFinite(first.lat) && Number.isFinite(first.lon)) {
      cands.push({ i, stop: first.stop, d: distanceMeters(pos, first) });
    }
  });
  if (!cands.length) return -1;
  const best = cands.reduce((a, b) => (b.d < a.d ? b : a));
  if (best.d > NEAR_METERS) return -1;
  const rival = Math.min(...cands.filter(c => c.stop !== best.stop).map(c => c.d));
  return rival >= 2 * best.d ? best.i : -1;
}

// The stop (JSON:API resource with latitude/longitude) closest to a point.
export function nearestStop(stops, lat, lon) {
  const k = Math.cos((lat * Math.PI) / 180); // shrink longitude degrees at this latitude
  let best = null;
  let bestD = Infinity;
  for (const s of stops) {
    const a = s.attributes ?? {};
    if (a.latitude == null || a.longitude == null) continue;
    const d = (a.latitude - lat) ** 2 + ((a.longitude - lon) * k) ** 2;
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

// Suggested transfer minutes between two legs: 3 within the same station, else 5.
export function defaultTransferMinutes(prevAlight, nextBoard, parentOf = new Map()) {
  const station = id => parentOf.get(id) ?? id;
  return prevAlight && nextBoard && station(prevAlight) === station(nextBoard) ? 3 : 5;
}

// ---------- config vs. API ----------

export const stopsKey = (route, directionId) => `${route}/${directionId}`;

// Names a trip in error messages: `Trip "Name"`, with its 1-based position when the name is
// missing (`Trip 2`) or shared with another trip (`Trip 2 "Name"`).
export function tripLabel(trips, i) {
  const name = typeof trips[i]?.name === 'string' ? trips[i].name.trim() : '';
  if (!name) return `Trip ${i + 1}`;
  const shared = trips.some((t, j) => j !== i && typeof t?.name === 'string' && t.name.trim() === name);
  return shared ? `Trip ${i + 1} "${name}"` : `Trip "${name}"`;
}

// Trip indices to check: all, or only those listed in `only`.
const selectedTrips = (cfg, only) =>
  cfg.trips.map((t, i) => [t, i]).filter(([, i]) => !only || [...only].includes(i));

// Unique route/direction pairs whose stop lists are needed to check a config
// (optionally only the trips at indices `only`).
export function stopQueries(cfg, only) {
  const pairs = new Map();
  for (const [t] of selectedTrips(cfg, only)) {
    for (const l of t.legs) {
      if (l.kind !== 'transit') continue;
      for (const route of legRoutes(l)) pairs.set(stopsKey(route, l.direction_id), { route, direction_id: l.direction_id });
    }
  }
  return [...pairs.values()];
}

// Checks configured stops against `/stops?filter[route]&filter[direction_id]&include=child_stops`
// docs (keyed by `stopsKey`). The API lists stops in trip order for the direction, so order
// errors reveal a wrong direction_id even when both stops are served both ways.
// `only` limits the check to those trip indices; labels still use the full trip list.
export function checkStops(cfg, stopsByKey, only) {
  const errors = [];
  for (const [t, i] of selectedTrips(cfg, only)) {
    for (const leg of t.legs) {
      if (leg.kind !== 'transit') continue;
      for (const route of legRoutes(leg)) {
        const l = { ...leg, route };
        const p = `${tripLabel(cfg.trips, i)}: route ${l.route}`;
        const listed = stopsByKey.get(stopsKey(l.route, l.direction_id))?.data ?? [];
        if (listed.length === 0) {
          errors.push(`${p}: no stops for route "${l.route}" in direction ${l.direction_id}; check route and direction_id.`);
          continue;
        }
        // Stop id (or child platform id) → position in trip order.
        const position = new Map();
        listed.forEach((s, idx) => {
          position.set(s.id, idx);
          for (const child of s.relationships?.child_stops?.data ?? []) position.set(child.id, idx);
        });
        for (const field of ['stop', 'alight']) {
          const id = l[field];
          if (id && !position.has(id)) {
            errors.push(`${p}: ${field} "${id}" is not served by route ${l.route} in direction ${l.direction_id}.`);
          }
        }
        if (position.has(l.stop) && position.has(l.alight) && position.get(l.stop) >= position.get(l.alight)) {
          errors.push(`${p}: stop "${l.stop}" comes after alight "${l.alight}" in direction ${l.direction_id}; direction_id is probably wrong.`);
        }
      }
    }
  }
  return errors;
}

// ---------- time ----------

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

// Local wall-clock parts in America/New_York.
export function localParts(nowMs) {
  const p = Object.fromEntries(partsFmt.formatToParts(new Date(nowMs)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const pad = n => String(n).padStart(2, '0');
const hhmm = mins => `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;

// MBTA service days run past midnight; before 03:00 the service date is the previous day
// and times are expressed with hours >= 24.
export function serviceDate(nowMs) {
  const { date, hour, minute } = localParts(nowMs);
  return hour < 3
    ? { date: addDays(date, -1), minutes: (hour + 24) * 60 + minute }
    : { date, minutes: hour * 60 + minute };
}

// Service days end by 04:00 the next morning (28:00).
const SERVICE_DAY_START = 3 * 60; // 03:00: earlier times belong to the previous service day
const SERVICE_DAY_END = 28 * 60;
// Windows reaching past this point are extended to the end of the service day.
const LATE_EXTEND_FROM = 22 * 60;

// Schedule query window for the current service day. Late windows are extended to the end
// of the service day so `coversEndOfService` tells whether "few rows" means service is ending.
export function scheduleWindow(nowMs, backMinutes = 5, aheadMinutes = 360) {
  const { date, minutes } = serviceDate(nowMs);
  const min = Math.max(0, minutes - backMinutes);
  let max = minutes + aheadMinutes;
  if (max >= LATE_EXTEND_FROM) max = Math.max(max, SERVICE_DAY_END);
  return { date, minTime: hhmm(min), maxTime: hhmm(max), coversEndOfService: max >= SERVICE_DAY_END };
}

// How far back a trip's schedules must reach while its ride is on: from its boarding, so a vehicle
// that left meanwhile is still listed for the re-plan (at most 3 h; `min` without a ride). By whole
// minutes: the window then starts at the same time at every look, so the server's cache answers.
export function rideBackMinutes(state, nowMs, min = 5) {
  const from = state?.ride?.boardedAt ?? state?.asking?.dep ?? state?.target?.legs?.[0]?.dep;
  return from == null ? min : Math.min(180, Math.max(min, (toMinute(nowMs) - toMinute(from)) / MIN + 5));
}

// Morning of the next service day, used to fill rows once today's service has ended.
export function nextServiceWindow(nowMs) {
  return { date: addDays(serviceDate(nowMs).date, 1), minTime: '03:00', maxTime: '12:00' };
}

// At the 03:00 service-day change the prefetched next day becomes today: the new cache fields,
// else null.
export function rollServiceDay({ schedules, nextDay }, nowMs) {
  if (!schedules || !nextDay) return null;
  const { date } = serviceDate(nowMs);
  if (schedules.date === date || nextDay.date !== date) return null;
  return { schedules: nextDay, nextDay: null };
}

// ---------- trip selection ----------

const DAY_MIN = 24 * 60;

function minuteOfDay(nowMs) {
  const { hour, minute } = localParts(nowMs);
  return hour * 60 + minute;
}

// Whether a local minute-of-day falls in a window; `to < from` crosses midnight and
// `from == to` covers the whole day.
export function inWindow(minute, window) {
  const from = parseHHMM(window.from);
  const to = parseHHMM(window.to);
  if (from === to) return true;
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

// Next time (ms) any trip's window starts strictly after `ms`; Infinity if no trip has a window.
// Window starts are Boston wall-clock times: in the repeated fall hour the first one after `ms`
// counts, and a time skipped in spring counts as 03:00 (as inWindow sees it).
function nextWindowStart(ms, trips) {
  const { date } = localParts(ms);
  let best = Infinity;
  for (const t of trips) {
    if (!t.window) continue;
    const from = parseHHMM(t.window.from) % DAY_MIN;
    for (const day of [date, addDays(date, 1)]) {
      let start = bostonMs(day, from);
      if (minuteOfDay(start) !== from) start = bostonMs(day, SERVICE_DAY_START);
      // bostonMs gives the second occurrence of a repeated time; the first is an hour earlier.
      const first = start - 60 * MIN;
      const starts = localParts(first).date === day && minuteOfDay(first) === from ? [first, start] : [start];
      for (const at of starts) if (at > ms) best = Math.min(best, at);
    }
  }
  return best;
}

// Trip index to show: a manual override `{ id, setAt }` (a trip id) holds until the next window
// start after it was set; then a location match (`located`, an index from pickByLocation); then
// the first trip whose window contains now; otherwise the last used (a trip id).
export function pickTrip(nowMs, cfg, override, lastUsed, located = -1) {
  const n = cfg.trips.length;
  const picked = tripIndex(cfg.trips, override?.id);
  if (picked >= 0 && nowMs < nextWindowStart(override.setAt, cfg.trips)) return picked;
  if (located >= 0 && located < n) return located;
  const m = minuteOfDay(nowMs);
  const inside = cfg.trips.findIndex(t => t.window && inWindow(m, t.window));
  if (inside >= 0) return inside;
  const last = tripIndex(cfg.trips, lastUsed);
  return last >= 0 ? last : 0;
}

// ---------- trips ----------

function parentMapOf(...docs) {
  const map = new Map();
  for (const doc of docs) {
    for (const inc of doc?.included ?? []) {
      if (inc.type !== 'stop') continue;
      const parent = inc.relationships?.parent_station?.data?.id;
      if (parent) map.set(inc.id, parent);
    }
  }
  return map;
}

const toMs = s => (s ? Date.parse(s) : null);

// Merges /predictions and /schedules JSON:API docs into
// Map<tripId, Map<stopId, { arr, dep, source }>>, keyed by both child and parent stop id.
// A prediction replaces the schedule for the same trip and stop.
export function mergeTrips(predictionsDoc, schedulesDoc) {
  const parents = parentMapOf(predictionsDoc, schedulesDoc);
  const headsigns = new Map();
  const names = new Map(); // trip → train number ("2317", commuter rail)
  const codes = new Map(); // stop → platform code ("5": Track 5)
  const stopName = new Map();
  for (const doc of [schedulesDoc, predictionsDoc]) {
    for (const inc of doc?.included ?? []) {
      if (inc.type === 'trip' && inc.attributes?.headsign) headsigns.set(inc.id, inc.attributes.headsign);
      if (inc.type === 'trip' && inc.attributes?.name) names.set(inc.id, inc.attributes.name);
      if (inc.type === 'stop' && inc.attributes?.platform_code) codes.set(inc.id, inc.attributes.platform_code);
      if (inc.type === 'stop' && inc.attributes?.name) stopName.set(inc.id, inc.attributes.name);
    }
  }
  const trips = new Map();
  // A commuter rail trip on two routes (Franklin and Providence) comes once per route: both
  // records land on the same trip and stop, so the trip is counted once.
  const put = (rec, source) => {
    const tripId = rec.relationships?.trip?.data?.id;
    const stopId = rec.relationships?.stop?.data?.id;
    if (!tripId || !stopId) return;
    const a = rec.attributes ?? {};
    let stops = trips.get(tripId);
    if (!stops) trips.set(tripId, (stops = new Map()));
    const route = rec.relationships?.route?.data?.id;
    stops.route ??= route; // the trip's route (legs with `also`)
    if (route) (stops.routes ??= new Set()).add(route);
    stops.headsign ??= headsigns.get(tripId);
    stops.train ??= names.get(tripId);
    if (source === 'live' && a.schedule_relationship === 'ADDED') stops.added = true; // not in the schedules
    if (source === 'live' && (a.schedule_relationship === 'SKIPPED' || a.schedule_relationship === 'CANCELLED')) {
      // `whole`: the trip is CANCELLED, not only this stop SKIPPED.
      const out = { cancelled: true, ...(a.schedule_relationship === 'CANCELLED' && { whole: true }), ...(stopName.has(stopId) && { name: stopName.get(stopId) }) };
      // A live time for the trip at the same stop or station wins (a platform change: skipped on
      // one platform, predicted on another), whichever record comes first.
      const set = key => {
        const was = stops.get(key);
        if (!(was?.source === 'live' && !was.cancelled)) stops.set(key, out);
      };
      set(stopId);
      if (parents.has(stopId)) set(parents.get(stopId));
      return;
    }
    const arr = toMs(a.arrival_time);
    const dep = toMs(a.departure_time);
    if (arr == null && dep == null) return;
    const entry = { arr, dep, source };
    if (source === 'scheduled') {
      // Boarding and getting off (GTFS pickup_type / drop_off_type: 1 none, 3 tell the crew).
      Object.assign(entry, { stopId, ...(a.pickup_type && { pickup: a.pickup_type }), ...(a.drop_off_type && { dropOff: a.drop_off_type }) });
    } else {
      // Predictions don't carry them: from the scheduled entry this one replaces. The track is
      // a real-time assignment only where the schedule names no platform (North Station's
      // "BNT-0000" until the train is given "BNT-0000-05"); where the schedule's stop already
      // is a platform ("Track 1 (All Trains)"), it's no news.
      const prev = stops.get(parents.get(stopId) ?? stopId);
      const schedStop = prev?.source === 'scheduled' ? prev.stopId : prev?.schedStop;
      if (prev?.pickup) entry.pickup = prev.pickup;
      if (prev?.dropOff) entry.dropOff = prev.dropOff;
      if (schedStop) {
        entry.schedStop = schedStop;
        if (codes.get(stopId) && !codes.get(schedStop)) entry.track = codes.get(stopId);
      }
    }
    stops.set(stopId, entry);
    if (parents.has(stopId)) stops.set(parents.get(stopId), entry);
  };
  for (const rec of schedulesDoc?.data ?? []) put(rec, 'scheduled');
  for (const rec of predictionsDoc?.data ?? []) put(rec, 'live');
  trips.predicted = !!predictionsDoc; // predictions were fetched (none at all: subwayHeadway)
  return trips;
}

// A commuter rail vehicle's train number, track (assigned at the board stop) and flag stops.
function trainFacts(route, stops, board, alight) {
  if (!isCommuterRailRoute(route)) return {};
  const flag = [board?.pickup === 3 && 'board', alight?.dropOff === 3 && 'alight'].filter(Boolean);
  return {
    ...(stops?.train && { train: stops.train }), ...(board?.track && { track: board.track }),
    ...(flag.length && { flag: flag.length === 2 ? 'both' : flag[0] }),
  };
}
export const FLAGS = ['board', 'alight', 'both'];

const depOf = e => e?.dep ?? e?.arr ?? null;
const arrOf = e => e?.arr ?? e?.dep ?? null;
const usable = e => e && !e.cancelled;

// Vehicles for one transit leg, sorted by departure: `{ tripId, dep, arr, source, route? }` where
// `dep` is at the leg's board stop and `arr` at its alight stop. The source is the board
// stop's: that's the time the rider has to catch. A trip that doesn't pick up at the board stop
// (or let off at the alight stop) is left out. Commuter rail also gets `train` ("2317"),
// `track` (assigned at the board stop) and `flag` ('board' / 'alight' / 'both': a flag stop).
export function legVehicles(tripsMap, leg) {
  const out = [];
  const own = new Set(legRoutes(leg));
  for (const [tripId, stops] of tripsMap) {
    const board = stops.get(leg.stop);
    const alight = stops.get(leg.alight);
    if (!usable(board) || !usable(alight)) continue;
    if (board.pickup === 1 || alight.dropOff === 1) continue;
    const dep = depOf(board);
    const arr = arrOf(alight);
    if (dep == null || arr == null || arr <= dep) continue;
    const route = [...(stops.routes ?? [])].find(r => own.has(r)) ?? stops.route;
    out.push({ tripId, dep, arr, source: board.source, ...(route && { route }), ...(stops.headsign && { headsign: stops.headsign }), ...(stops.added && { added: true }), ...trainFacts(route ?? leg.route, stops, board, alight) });
  }
  return out.sort((a, b) => a.dep - b.dep);
}

// Live predictions disappear once a vehicle leaves the board stop. The last live times seen per
// leg (`[Map<tripId, {dep, arr, route?, headsign?, added?}>]`) keep a just-missed ride on its real
// time instead of the schedule's. Entries that departed more than 30 min ago are dropped.
export function rememberLive(memory, liveByLeg, nowMs) {
  return liveByLeg.map((live, i) => {
    const m = new Map([...(memory?.[i] ?? [])].filter(([, e]) => e.dep > nowMs - 30 * MIN));
    for (const { tripId, source: _, ...v } of live) m.set(tripId, v);
    return m;
  });
}

// Remembered live times kept across reloads (`t-minus:last-live`): per trip, keyed by its
// transit legs (routes, stop, drop-off) so a reordered or edited trip never gets another's;
// `[[tripId, entry], …]` per leg. Entries that departed more than 30 min ago are dropped.
export const liveKey = transit => JSON.stringify(transit.map(l => [...legRoutes(l), l.stop, l.alight]));
const recentLive = (entries, nowMs) => entries.filter(([, e]) => e.dep > nowMs - 30 * MIN);
export function storeLive(stored, key, memory, nowMs) {
  const out = {};
  for (const [k, legs] of Object.entries({ ...stored, [key]: memory.map(m => [...m]) })) {
    const kept = legs.map(l => recentLive(l, nowMs));
    if (kept.some(l => l.length)) out[k] = kept;
  }
  return out;
}
export const loadLive = (stored, key, nowMs) => stored?.[key]?.map(l => new Map(recentLive(l, nowMs))) ?? null;

// Leg vehicles with remembered live times applied to those no longer predicted. An ADDED trip
// (no schedule) that has left is added back from memory, live.
export function withRemembered(vehiclesByLeg, memory, nowMs) {
  return vehiclesByLeg.map((vs, i) => {
    const m = memory?.[i];
    if (!m?.size) return vs;
    const ids = new Set(vs.map(v => v.tripId));
    const gone = [...m].filter(([id, e]) => e.added && !ids.has(id) && e.dep <= nowMs).map(([tripId, e]) => ({ tripId, ...e, source: 'live' }));
    return [...vs.map(v => (v.source !== 'live' && m.has(v.tripId) ? { ...v, ...m.get(v.tripId), source: 'live' } : v)), ...gone]
      .sort((a, b) => a.dep - b.dep);
  });
}

// Subway (heavy and light rail: route types 1 and 0) by the MBTA's fixed route ids.
export const isSubwayRoute = id => /^(Red|Orange|Blue|Mattapan|Green-[BCDE])$/.test(id);
// A bus route (the Silver Line too): not subway, commuter rail or ferry.
export const isBusRoute = id => typeof id === 'string' && id !== '' && !isSubwayRoute(id) && !/^(CR-|Boat-)/.test(id);
const isSubwayLeg = leg => legRoutes(leg).every(isSubwayRoute);
// Commuter rail (route type 2) by its route ids ("CR-Haverhill").
export const isCommuterRailRoute = id => /^CR-/.test(id ?? '');
// Routes left out of every list: Foxboro Event Service runs only for stadium events (fare class
// "Special"), and its name has no " Line" to label it by.
export const EXCLUDED_ROUTES = new Set(['CR-Foxboro']);

// Subway countdowns come from predictions, not schedules (the MBTA's real-time display
// guidelines): a running train the MBTA can't match to its scheduled trip is predicted as an
// ADDED trip, its scheduled twin left unpredicted (two trains at 10:09pm otherwise). On a subway
// leg with live times, scheduled vehicles from now (or the earliest live time) to the latest
// live time are dropped; schedules fill in before and after. Other legs are unchanged.
export function predictionsFirst(vehicles, leg, nowMs) {
  if (!isSubwayLeg(leg)) return vehicles;
  const live = vehicles.filter(v => v.source === 'live').map(v => v.dep);
  if (!live.length) return vehicles;
  const lo = Math.min(nowMs, ...live);
  const hi = Math.max(...live);
  return vehicles.filter(v => v.source === 'live' || v.dep < lo || v.dep > hi);
}

// Minutes between subway departures when the leg has no predictions at all (an outage, before
// the first train): the MBTA's real-time display guidelines show headways ("every 8-13 min")
// there, not scheduled times. The smallest and largest gap between the scheduled departures in
// the next HEADWAY_WINDOW_MIN: '6' or '8–13'; null for other legs, a leg with any live vehicle,
// or fewer than two departures in the window.
export const HEADWAY_WINDOW_MIN = 60;
export function subwayHeadway(vehicles, leg, nowMs) {
  if (!isSubwayLeg(leg) || vehicles.some(v => v.source === 'live')) return null;
  const deps = vehicles.map(v => v.dep).filter(d => d >= nowMs && d <= nowMs + HEADWAY_WINDOW_MIN * MIN);
  const gaps = deps.slice(1).map((d, i) => Math.round((d - deps[i]) / MIN)).filter(g => g > 0);
  if (!gaps.length) return null;
  const min = Math.min(...gaps);
  const max = Math.max(...gaps);
  return min === max ? `${min}` : `${min}–${max}`;
}

// Each transit leg's vehicles from its merged trip maps (mergeTrips), remembered live times
// (rememberLive, if any) and the subway's predictions-first rule. A subway leg whose predictions
// were fetched but have none tags its vehicles with the headway (`every`, subwayHeadway).
export function tripVehicles(transit, tripsMaps, memory, nowMs) {
  const vs = withRemembered(transit.map((l, i) => legVehicles(tripsMaps[i] ?? new Map(), l)), memory, nowMs);
  return vs.map((v, i) => {
    const every = tripsMaps[i]?.predicted ? subwayHeadway(v, transit[i], nowMs) : null;
    return every ? v.map(x => ({ ...x, every })) : predictionsFirst(v, transit[i], nowMs);
  });
}

// Mean gap between consecutive departures; Infinity with fewer than 2 (a leg that barely
// runs is the constraint).
export function averageHeadway(vehicles) {
  if (vehicles.length < 2) return Infinity;
  const deps = vehicles.map(v => v.dep).sort((a, b) => a - b);
  return (deps[deps.length - 1] - deps[0]) / (deps.length - 1);
}

// Index of the transit leg the leave-by time is based on: the pinned override, else the leg
// with the longest headway. The previous choice is kept unless the new candidate's headway is
// at least TIMING_HYSTERESIS times longer.
export function pickTimingLeg(headways, previous, override) {
  const n = headways.length;
  if (Number.isInteger(override) && override >= 0 && override < n) return override;
  if (n === 0) return 0;
  let best = 0;
  for (let i = 1; i < n; i++) if (headways[i] > headways[best]) best = i;
  if (Number.isInteger(previous) && previous >= 0 && previous < n && previous !== best &&
      !(headways[best] >= TIMING_HYSTERESIS * headways[previous])) {
    return previous;
  }
  return best;
}

// ---------- leave-by ----------

// A row's leg: the trip's transit leg on vehicle `c`.
const rowLeg = (t, c) => ({
  route: t.route, label: t.label ?? t.route, color: t.color ?? null,
  ...(t.routeLabels && { routeLabels: t.routeLabels }),
  dep: c.dep, arr: c.arr, source: c.source, tripId: c.tripId, ...(c.route && { vehicleRoute: c.route }),
  ...(c.headsign && { headsign: c.headsign }), ...(c.every && { every: c.every }),
  ...(c.train && { train: c.train }), ...(c.track && { track: c.track }), ...(c.flag && { flag: c.flag }),
});

// Departure rows for a trip. For each timing-leg vehicle, earlier legs take the latest vehicle
// that still makes the next one (minimal waiting), later legs the earliest one after arrival.
// A departure is skipped if any leg has no feasible vehicle.
// Rows whose last chance has passed are "missed" until MISSED_MINUTES after the first vehicle
// departs; the most recent one leads the list (counting toward `count`, if `count` >= 2).
// En route (`enRoute` = { at, atStop }: "Leaving now" / "At the stop"), a ride is reachable if
// its first vehicle leaves at or after `atStop` (no stop slack), and rows have no leave-by.
export function tripRows(trip, vehiclesByLeg, timingIdx, nowMs, slackMinutes, count = DEFAULT_DEPARTURE_COUNT, enRoute = null) {
  const { transit, walkBefore, walkAfter, transfers } = tripShape(trip);
  const n = transit.length;
  const rows = [];
  let missed = null;
  for (const v of vehiclesByLeg[timingIdx] ?? []) {
    if (rows.length >= count) break;
    // The first vehicle leaves no later than the timing one.
    if (v.dep + MISSED_MINUTES * MIN <= nowMs) continue;
    const chain = new Array(n);
    chain[timingIdx] = v;
    let ok = true;

    for (let i = timingIdx - 1; i >= 0 && ok; i--) {
      const latestArr = chain[i + 1].dep - transfers[i] * MIN;
      let best = null;
      for (const c of vehiclesByLeg[i] ?? []) if (c.arr <= latestArr && (!best || c.dep > best.dep)) best = c;
      if (best) chain[i] = best; else ok = false;
    }
    if (!ok) continue;
    // En route, an unreachable ride's last chance is the (past) tap time: missed right away.
    const dep0 = chain[0].dep;
    const lastChance = enRoute ? (enRoute.atStop <= dep0 ? dep0 : enRoute.at) : dep0 - walkBefore * MIN;
    // Unreachable (last chance passed): a missed candidate while recent.
    const isMissed = lastChance <= nowMs;
    if (isMissed && (chain[0].dep + MISSED_MINUTES * MIN <= nowMs || (missed && missed.firstDep >= chain[0].dep))) continue;

    for (let i = timingIdx + 1; i < n && ok; i++) {
      const earliestDep = chain[i - 1].arr + transfers[i - 1] * MIN;
      const next = (vehiclesByLeg[i] ?? []).find(c => c.dep >= earliestDep);
      if (next) chain[i] = next; else ok = false;
    }
    if (!ok) continue;

    const row = {
      key: v.tripId,
      leaveBy: enRoute ? null : leaveByAt(dep0, walkBefore, slackMinutes),
      lastChance, // normally: arrive at the stop as it leaves
      ...(enRoute && { enRoute: true }),
      firstDep: chain[0].dep,
      eta: chain[n - 1].arr + walkAfter * MIN,
      timingIdx,
      legs: chain.map((c, i) => rowLeg(transit[i], c)),
    };
    if (isMissed) missed = { ...row, missed: true }; else rows.push(row);
  }
  return missed && count >= 2 ? [missed, ...rows.slice(0, count - 1)] : rows;
}

// One leg's /predictions and /schedules query (the page and the notification server).
export const tripFields = {
  'fields[prediction]': 'arrival_time,departure_time,schedule_relationship',
  'fields[schedule]': 'arrival_time,departure_time,pickup_type,drop_off_type', // flag stops, no pickup
  include: 'stop,trip',
  'fields[stop]': 'name,parent_station,platform_code,latitude,longitude', // names for the timeline (stopNames), tracks; where to detect boarding
  'fields[trip]': 'headsign,name', // "toward Forest Hills", the train number
};
export function legQuery(leg) {
  return { 'filter[route]': legRoutes(leg).join(','), 'filter[direction_id]': leg.direction_id, 'filter[stop]': `${leg.stop},${leg.alight}`, ...tripFields };
}
// A leg's /predictions query: also the alerts they name (per-train delays); `/schedules` refuses
// `include=alerts` (400), so it keeps legQuery.
export const ALERT_FIELDS = 'effect,header,short_header,severity,active_period,informed_entity';
export function predictionQuery(leg) {
  return { ...legQuery(leg), include: 'stop,trip,alerts', 'fields[alert]': ALERT_FIELDS };
}

// Rows straight from each transit leg's predictions and schedules documents (either may be
// missing): the notification server's view of a trip.
export function rowsFromDocs(trip, predictionDocs, scheduleDocs, timingIdx, nowMs, slackMinutes, count = MAX_DEPARTURE_COUNT, enRoute = null, dropped = [], lastLive = null) {
  const { transit } = tripShape(trip);
  const maps = transit.map((l, i) => mergeTrips(predictionDocs?.[i], scheduleDocs?.[i]));
  // `dropped`: first vehicles known cancelled (droppedTrips), which the schedule would offer again.
  // `lastLive`: the page's remembered live times (rememberLive).
  const vehicles = withoutCancelled(tripVehicles(transit, maps, lastLive, nowMs), [dropped], maps, transit);
  return tripRows(trip, vehicles, timingIdx, nowMs, slackMinutes, count, enRoute);
}

// A sent notification is updated (same tag) when its time moves UPDATE_MIN+ min from the one it
// showed; `earlier` updates alert again, later ones replace it quietly.
export const UPDATE_MIN = 2;
const moved = (a, b) => Math.abs(a - b) >= UPDATE_MIN * MIN;
const update = (now, was) => ({ update: true, was, earlier: now < was });

// Leave-time reminders (the bell): heads-ups HEADS_UP_MINS before leave-by, then "Leave now".
// `rem` = { leaveBy, headsUps (minutes before leave-by still due), missing (polls in a row without
// its row), sent ({ leaveBy } the last heads-up showed) }; `row` = the re-fetched row with the
// reminder's key, or null. Times follow the row; after a heads-up, a moved leave-by is an 'update'
// ({ was, earlier }), and a heads-up then carries `was` too. Heads-ups passed together (a late poll)
// send once. Missing for REMINDER_MISSING polls in a row, the ride is reported cancelled; long
// past, it just expires.
export const HEADS_UP_MINS = [60, 10, 5];
export const REMINDER_MISSING = 3;
// Reminders saved before HEADS_UP_MINS have `headsUp` (the 5-min one still due?).
export const remHeadsUps = rem => rem.headsUps ?? (rem.headsUp ? [5] : []);
export function reminderStep(rem, row, nowMs) {
  const headsUps = remHeadsUps(rem);
  if (!row) {
    if (nowMs >= rem.leaveBy + MISSED_MINUTES * MIN) return { action: 'expire', leaveBy: rem.leaveBy, missing: rem.missing + 1, headsUps };
    const missing = rem.missing + 1;
    return { action: missing >= REMINDER_MISSING ? 'cancelled' : 'wait', leaveBy: rem.leaveBy, missing, headsUps };
  }
  const { leaveBy } = row;
  if (nowMs >= leaveBy) return { action: 'leave', leaveBy, missing: 0, headsUps: [] };
  const left = headsUps.filter(m => nowMs < leaveBy - m * MIN);
  const movedFrom = rem.sent && moved(leaveBy, rem.sent.leaveBy) ? rem.sent.leaveBy : null;
  if (left.length < headsUps.length) return { action: 'headsUp', leaveBy, missing: 0, headsUps: left, ...(movedFrom != null && { was: movedFrom }) };
  if (movedFrom != null) return { action: 'update', leaveBy, missing: 0, headsUps, ...update(leaveBy, movedFrom) };
  return { action: 'wait', leaveBy, missing: 0, headsUps };
}
// The heads-ups a reminder set at `nowMs` still gets (not those already inside their window).
export const headsUpsDue = (leaveBy, nowMs) => HEADS_UP_MINS.filter(m => nowMs < leaveBy - m * MIN);

// The heads-ups' countdown: "60 min" at the hour (not "1h 00m").
const headsUpCountdown = ms => (ms >= 60 * MIN && ms < 61 * MIN ? '60 min' : formatCountdown(ms));

// Push text: { title, body }. `row` (when known) names the first vehicle and its time; an
// 'update' (or a heads-up after a moved time) also gives the new leave-by and the one last shown (`was`).
// Before the leave-by the body names the vehicle and the arrival (or the moved leave-by), not the
// departure; "Leave now", sent at the leave-by, names the departure (CLAUDE.md "UI rules").
export function reminderText(kind, tripName, row, nowMs, was) {
  const vehicle = row?.legs[0] ? lineToward(row.legs[0]) : '';
  const moved = () => `${vehicle} · leave by ${formatTime(row.leaveBy, nowMs)} (was ${formatTime(was, nowMs)})`;
  const arrive = () => (row.eta == null ? vehicle : `${vehicle} · arrive ${row.legs.some(l => l.every) ? '~' : ''}${formatTime(row.eta, nowMs)}`);
  switch (kind) {
    case 'headsUp': return { title: `Leave in ${headsUpCountdown(row.leaveBy - nowMs)} · ${tripName}`, body: was == null ? arrive() : moved() };
    case 'update': return { title: `Leave in ${formatCountdown(row.leaveBy - nowMs)} · ${tripName}`, body: moved() };
    case 'leave': return { title: `Leave now · ${tripName}`, body: firstVehicleLine(row, nowMs) };
    case 'board': return { title: boardingQuestion(row.legs[0], nowMs), body: `${tripName} · tap to answer` };
    default: {
      // Cancelled: `row` is the next ride, when there is one.
      const next = !row?.legs[0] ? 'Open the app for the next one.'
        : row.leaveBy > nowMs ? `Next: ${vehicle} · leave by ${formatTime(row.leaveBy, nowMs)}` : `Next: ${firstVehicleLine(row, nowMs)}`;
      return { title: `Ride cancelled · ${tripName}`, body: next };
    }
  }
}

// Track pushes for a belled commuter rail ride: per leg, the track last sent (`sent`: { [leg]:
// track }). A leg not yet left whose assigned track differs from the one sent is the next push:
// { push: { leg, track, was } | null, sent }. One push per poll (the next poll sends another).
export function trackStep(sent, row, nowMs) {
  const prev = sent ?? {};
  const i = (row?.legs ?? []).findIndex((l, k) => l.track && l.dep > nowMs && prev[k] !== l.track);
  if (i < 0) return { push: null, sent: prev };
  const leg = row.legs[i];
  return { push: { leg: i, track: leg.track, was: prev[i] ?? null }, sent: { ...prev, [i]: leg.track } };
}
// "Track 5" / "Now Track 7 (was 5)", with the train: "Haverhill Line toward Haverhill at 5:48pm".
export function trackText(leg, was, nowMs) {
  return {
    title: was ? `Now Track ${leg.track} (was ${was})` : `Track ${leg.track}`,
    body: `${[lineLabel(leg), toward(leg)].filter(Boolean).join(' ')} at ${legTime(leg, leg.dep, nowMs)}`,
  };
}

// "Did you get on the 7:48am Bus 132?" (the bar, the push at departure): a text line, so the
// line in full ("7:48am Orange Line"), with no headsign and no track (2026-11-21).
export const boardingQuestion = (first, nowMs) => `Did you get on the ${legTime(first, first.dep, nowMs)} ${lineLabel(first)}?`;

// "Bus 132 toward Malden at 7:48am": a row's first vehicle (reminders and the leave card).
export function firstVehicleLine(row, nowMs) {
  const first = row?.legs[0];
  return first ? `${lineToward(first)} at ${legTime(first, first.dep, nowMs)}` : '';
}

// The setup's test notification: sent this long after the tap, to lock the phone meanwhile.
export const TEST_PUSH_DELAY_MS = 10_000;
export const testPushText = nowMs => ({ title: 'Test notification', body: `Push works. Sent ${formatTime(nowMs)}.` });

// How often the server re-checks a reminder: every minute while far off, then every 20 s.
export function reminderPollMs(leaveBy, nowMs) {
  return leaveBy - nowMs > 20 * MIN ? 60_000 : 20_000;
}

// Keep the screen on while an upcoming row is within `minutes` of its leave-by, until its last
// chance (0 = never).
export function keepAwake(rows, nowMs, minutes) {
  return minutes > 0 && rows.some(r => !r.missed && r.leaveBy != null && nowMs >= r.leaveBy - minutes * MIN && nowMs < r.lastChance);
}

// While tracking a ride: keep the screen on while on a vehicle and during transfers, not on the
// final walk (`on` false = never; see wakeRiding).
export function keepAwakeRiding(ride, walkAfter, nowMs, on) {
  if (!on) return false;
  const { kind } = ridePhase(ride, walkAfter, nowMs);
  return kind === 'riding' || kind === 'transfer';
}

// Steps of an expanded row: walk to the first stop (not en route; with the stop slack), legs,
// the actual gap at each transfer, and the final walk with the arrival time.
// `names`: stop id → name (stopNames). Leg steps carry `from`/`to` (null when unknown) and the
// ride's `minutes`; walk and transfer steps are short text, with `walking` when they involve
// walking (walks over 0 min, every transfer). The `end` step puts the arrival ("Arrive") on the
// rail like a stop; there's no Leave node (2026-11-17: the row's header has the leave-by).
// A transfer reads its walk and the time to spare (transferText).
// `stopCounts`: stops ridden per leg (null: unknown), shown on the ride line when known.
export function timelineSteps(row, trip, slackMinutes, nowMs, names = new Map(), stopCounts = []) {
  const { walkBefore, walkAfter, transit, transfers } = tripShape(trip);
  const steps = [];
  if (!row.enRoute) {
    const parts = [walkBefore > 0 && `Walk ${walkBefore} min`, slackMinutes > 0 && `${slackMinutes} min early at the stop`].filter(Boolean);
    if (parts.length) steps.push({ kind: 'walk', text: parts.join(' · '), walking: walkBefore > 0 });
  }
  // A stuck ride (stuckRide) keeps no time that no longer holds: the skipped drop-off's; all of the
  // leg that can't be boarded and of those after it; the spare time of a transfer from or to either;
  // the arrival.
  const { stuck = null } = row;
  const unboarded = i => stuck?.kind === 'noConnection' && i >= stuck.leg;
  const skipped = i => stuck?.kind === 'skipped' && i === stuck.leg;
  row.legs.forEach((leg, i) => {
    if (i > 0) {
      const walk = transfers[i - 1] ?? 0;
      const text = unboarded(i) || skipped(i - 1) ? (walk > 0 ? `Walk ${walk} min` : 'Transfer')
        : transferText(row.legs[i - 1].arr, leg.dep, walk, !!leg.every);
      steps.push({ kind: 'walk', text, walking: true });
    }
    steps.push({
      kind: 'leg', leg: unboarded(i) ? { ...leg, dep: null, arr: null, source: null, every: null } : skipped(i) ? { ...leg, arr: null } : leg,
      minutes: unboarded(i) || skipped(i) ? null : rideMinutes(leg.dep, leg.arr), approx: !unboarded(i) && !!leg.every, ...stopsOf(stopCounts[i]),
      from: names.get(transit[i]?.stop) ?? null, to: names.get(transit[i]?.alight) ?? null,
    });
  });
  if (walkAfter > 0) steps.push({ kind: 'walk', text: `Walk ${walkAfter} min`, walking: true });
  steps.push({ kind: 'end', label: 'Arrive', time: stuck ? null : row.eta, approx: !!row.legs[row.legs.length - 1]?.every });
  return steps;
}

// Stop names from responses with `include=stop` (`fields[stop]=name,parent_station`): each
// included stop, and a parent station (a configured `place-…` id) by its platform's name.
export function stopNames(...docs) {
  const names = new Map();
  const parents = [];
  for (const doc of docs) {
    for (const inc of doc?.included ?? []) {
      if (inc.type !== 'stop' || !inc.attributes?.name) continue;
      names.set(inc.id, inc.attributes.name);
      const parent = inc.relationships?.parent_station?.data?.id;
      if (parent) parents.push([parent, inc.attributes.name]);
    }
  }
  for (const [parent, name] of parents) if (!names.has(parent)) names.set(parent, name);
  return names;
}

// State of a row: 'enroute' for a reachable en-route row, else countdownState.
export function rowState(nowMs, row) {
  if (row.enRoute && nowMs < row.lastChance) return 'enroute';
  return countdownState(nowMs, row.leaveBy, row.lastChance, row.firstDep);
}

// The target row: the ride the app answers with, highlighted green (only it, in every mode;
// 2026-11-04). The pinned one (the bell) when there is a pin, else the first row still to catch
// (not missed, hidden or without a connection). Null when there is none.
export function targetRow(rows, nowMs, pinnedKey = null) {
  if (pinnedKey != null) return rows.find(r => r.key === pinnedKey && !r.nextDay) ?? null;
  return rows.find(r => ['green', 'amber', 'hurry', 'enroute'].includes(rowState(nowMs, r))) ?? null;
}

// "Leaving now" (at the stop after the walk) or "At the stop" (now). `at` is the first tap,
// kept when "At the stop" follows "Leaving now"; it caps the mode at 30 min.
// A target pinned with the bell (`pinned`, `target`) is kept.
export function startEnRoute(kind, nowMs, walkBefore, prev = null) {
  return {
    kind, at: prev?.at ?? nowMs, atStop: kind === 'leaving' ? nowMs + walkBefore * MIN : nowMs,
    ...(prev?.pinned && { pinned: true, ...(prev.bell && { bell: true }), target: prev.target }),
  };
}

// Whether the rider has actually set off: "Leaving now" / "At the stop" or a ride. Plain tracking
// (the bell, kind 'track' without a ride) is only a plan. Starting cancels reminders.
export function tripStarted(state) {
  return !!state && (!!state.ride || state.kind !== 'track');
}

// The bell ("🔔 Track"): pins `row` as the target (`bell`), keeping an en-route state (else kind
// 'track': no at-stop time yet, the list stays normal).
export function pinTarget(prev, row, nowMs) {
  const base = prev && !prev.ride && prev.kind !== 'track' ? unpinTarget(prev) : { kind: 'track', at: nowMs };
  return { ...base, pinned: true, bell: true, target: { key: row.key, legs: row.legs } };
}

// Bell off, "Missed it": drops the pin. Plain tracking ends; "Leaving now" / "At the stop" stays,
// and advanceEnRoute retargets the first reachable row.
export function unpinTarget(state) {
  if (!state || state.kind === 'track') return null;
  const { pinned: _, bell: __, target: ___, asking: ____, ...rest } = state;
  return rest;
}

// The belled (or targeted) ride's first vehicle, explicitly CANCELLED or SKIPPED: at the boarding
// stop, or before its departure at the drop-off too (after it, the rider may be aboard).
// `legs`: the ride's; `transitLeg`, `tripsMap`: leg 0's.
export function firstCancelled(legs, transitLeg, tripsMap, nowMs) {
  const first = legs?.[0];
  const stops = tripsMap?.get(first?.tripId);
  if (!stops) return false;
  return !!stops.get(transitLeg.stop)?.cancelled || (nowMs < first.dep && !!stops.get(transitLeg.alight)?.cancelled);
}
// What's kept of a cancelled ride, from its en-route state (the page and the native engine).
export const cancelledEntry = ({ target: { legs }, bell }) => ({ legs, firstDep: legs[0].dep, belled: !!bell });
// The cancelled rides kept (cancelledEntry): to leave their
// vehicle out of the rows and to show a belled one, muted, until MISSED_MINUTES after it was due.
// Dropped CANCELLED_KEEP_MIN after its departure (past "Show previous rides"), when the trip's legs
// changed, or once the vehicle is predicted live again.
export const CANCELLED_KEEP_MIN = 30;
const cancelledKept = (dep, nowMs) => nowMs < dep + CANCELLED_KEEP_MIN * MIN;
export function keptCancelled(list, maps, transit, nowMs) {
  return (Array.isArray(list) ? list : []).filter(e => e?.legs?.length === transit.length && cancelledKept(e.firstDep, nowMs)
    && !running(maps[0]?.get(e.legs[0].tripId), transit[0]));
}
// The cancelled rides kept, as the server and the native code get them: [{ tripId, dep }] (`dropped`).
// Trip ids repeat every day, so each counts only until CANCELLED_KEEP_MIN after its departure.
const MAX_DROPPED = 20;
export const droppedList = (entries, nowMs) => (entries ?? []).map(e => ({ tripId: e.legs[0].tripId, dep: e.firstDep })).filter(d => cancelledKept(d.dep, nowMs)).slice(-MAX_DROPPED);
export const droppedTrips = (dropped, nowMs) => (dropped ?? []).filter(d => cancelledKept(d.dep, nowMs)).map(d => d.tripId);
export const validDropped = list => Array.isArray(list) && list.length <= MAX_DROPPED
  && list.every(d => typeof d?.tripId === 'string' && d.tripId && d.tripId.length <= 200 && Number.isFinite(d.dep));
export const cancelledRowShown = (entry, nowMs) => !!entry.belled && nowMs < entry.firstDep + MISSED_MINUTES * MIN;
// After that, "Your 7:12am bus was cancelled" instead, unless the row was seen or the notice
// closed (`seen`), until the entry goes. Never both.
export const cancelledNoticeShown = (entry, nowMs) => !!entry.belled && !entry.seen && !cancelledRowShown(entry, nowMs) && cancelledKept(entry.firstDep, nowMs);
export const cancelledNoticeText = (entry, nowMs) => `Your ${formatTime(entry.firstDep, nowMs)} ${vehicleNoun(entry.legs[0])} was cancelled`;
// The en-route state once its ride is cancelled: the bell off; "Leaving now" / "At the stop" goes
// on to the next ride (a fresh half hour), plain tracking ends.
export function cancelTarget(state, nowMs) {
  const rest = unpinTarget(state);
  return rest && { ...rest, at: nowMs };
}

// The boarding question ("Did you get on?") stays open this long after the departure.
export const ASK_MINUTES = 30;

// Before boarding: the target is the first reachable en-route row, re-taken every tick. Once
// the target's first vehicle departs while it was reachable after "Leaving now" / "At the stop",
// boarding is assumed and its legs become the ride ({ legs, boardedAt }). A pinned target (the
// bell) that departs otherwise asks instead (`asking: { dep }`, answered with answerBoarding).
export function advanceEnRoute(state, rows, nowMs) {
  if (state.ride || state.asking) return state;
  const t = state.target;
  if (t) {
    const row = rows.find(r => r.key === t.key);
    const dep = row?.firstDep ?? t.legs[0].dep;
    const legs = row?.legs ?? t.legs;
    if (nowMs >= dep) {
      if (state.kind !== 'track' && state.atStop <= dep) {
        const { target: _, pinned: __, bell: ___, ...rest } = state;
        return { ...rest, ride: { legs, boardedAt: dep } };
      }
      if (state.pinned) return { ...state, target: { key: t.key, legs }, asking: { dep } };
    }
    if (state.pinned) return row ? { ...state, target: { key: t.key, legs: row.legs } } : state;
  }
  const r = rows.find(x => x.enRoute && !x.missed);
  return r ? { ...state, target: { key: r.key, legs: r.legs } } : { ...state, target: null };
}

// The answer to "Did you get on?": Yes boards the asked ride from its departure; "Missed it"
// drops the pin (see unpinTarget).
// Yes / Missed it from the card or the widget (`tminus://answer?dep=`, its departure in seconds)
// applies only to the question still open for that departure: within ASK_MATCH_MIN of it (the
// card's and the app's departure times can differ by a late prediction).
export const ASK_MATCH_MIN = 5;
export function askAnswerMatches(state, depSec) {
  return !!state?.asking && Number.isFinite(depSec) && Math.abs(state.asking.dep - depSec * 1000) <= ASK_MATCH_MIN * MIN;
}

export function answerBoarding(state, yes) {
  if (!state?.asking) return state;
  if (!yes) return unpinTarget(state);
  const { target, pinned: _, bell: __, asking, ...rest } = state;
  return { ...rest, ride: { legs: target.legs, boardedAt: asking.dep } };
}

// Saved en-route states from before the bell: a pin without `bell` ("Track this trip") is dropped.
export function migrateEnRoute(all) {
  const out = {};
  for (const [k, s] of Object.entries(all ?? {})) {
    if (s && !s.ride && s.pinned && !s.bell) {
      const rest = unpinTarget(s);
      if (rest) out[k] = { ...rest, name: s.name };
    } else if (s) out[k] = s;
  }
  return out;
}

// Refreshes a ride's legs from the merged per-leg trip maps (mergeTrips) by trip id: live
// times first, then remembered live times (rememberLive, or the leg's own stored live time:
// the memory is gone after a reload), then schedules, else what's stored. A late bus that has
// left keeps its live time instead of going back to its schedule's.
// A departed vehicle has no board entry; an arrived one no drop-off entry.
// An explicit CANCELLED / SKIPPED record (never a prediction that merely disappears) flags the
// leg: `cancelled` before the rider boarded it (either stop; the boarding stop still up to
// CANCEL_LATE_MIN after its departure, later the boarding already assumed stands), `skipped`
// (the drop-off's name) on the ridden vehicle, newly only up to CANCEL_LATE_MIN after its arrival
// (a finished leg isn't gone back to). A CANCELLED drop-off (the whole trip) also cancels a later
// leg whose boarding was only assumed, until that same moment: it never ran. It never skips, and never
// takes the rider off a vehicle they're known to be on (got off it, or it left and they're on
// leg 0 or picked it). Only a usable live record clears a flag.
export const CANCEL_LATE_MIN = 2;
export function trackLegs(legs, transit, tripsMaps, memory = null, nowMs = null) {
  return legs.map((leg, i) => {
    const stops = tripsMaps[i]?.get(leg.tripId);
    const board = stops?.get(transit[i].stop);
    const alight = stops?.get(transit[i].alight);
    const mem = memory?.[i]?.get(leg.tripId);
    const pick = (entry, remembered, of) => {
      if (usable(entry) && entry.source === 'live' && of(entry) != null) return [of(entry), 'live'];
      if (remembered != null) return [remembered, 'live'];
      if (usable(entry) && of(entry) != null) return [of(entry), entry.source];
      return null;
    };
    const d = pick(board, mem?.dep ?? (leg.source === 'live' ? leg.dep : null), depOf);
    const a = pick(alight, mem?.arr ?? (leg.arrSource === 'live' ? leg.arr : null), arrOf);
    // A track once assigned stays (predictions end when the train leaves); flags follow the schedule.
    const facts = stops ? trainFacts(leg.vehicleRoute ?? leg.route, stops, usable(board) ? board : null, usable(alight) ? alight : null) : {};
    const out = {
      ...leg,
      ...facts,
      ...(d && { dep: d[0], source: d[1] }),
      ...(a && { arr: a[0], arrSource: a[1] }),
      ...(d?.[1] === 'live' && { every: undefined }), // predicted now: no longer by its headway
    };
    const boardOut = !!board?.cancelled;
    const alightOut = !!alight?.cancelled;
    const live = e => usable(e) && e.source === 'live';
    const aboard = leg.off != null || (nowMs != null && nowMs >= leg.dep && (i === 0 || !!leg.picked));
    const before = ms => nowMs == null || nowMs < ms;
    if (i > 0 && !aboard && !leg.rode && (alight?.whole || (boardOut && before(leg.dep + CANCEL_LATE_MIN * MIN)) || (alightOut && before(leg.dep)))) out.cancelled = true;
    else {
      if (live(board) && !alightOut) delete out.cancelled;
      if (alightOut && !alight.whole && !out.cancelled && before(out.arr + CANCEL_LATE_MIN * MIN)) out.skipped = alight.name ?? true;
    }
    if (live(alight)) delete out.skipped;
    return out;
  });
}

// A vehicle that can be boarded again: predicted live at the boarding stop, not cancelled at the
// drop-off.
function running(stops, leg) {
  const board = stops?.get(leg.stop);
  return !!usable(board) && board.source === 'live' && !stops.get(leg.alight)?.cancelled;
}
// The leg vehicles without those known cancelled (`known[i]`: trip ids), unless running again:
// once the MBTA drops a cancelled record, the schedule offers the same trip once more.
export function withoutCancelled(vehiclesByLeg, known, maps, transit) {
  return vehiclesByLeg.map((vs, i) => (known?.[i]?.length
    ? vs.filter(v => !known[i].includes(v.tripId) || running(maps[i]?.get(v.tripId), transit[i]))
    : vs));
}
// The trip ids a ride knows to be cancelled, per leg. `first`: first vehicles known cancelled
// without a ride (cancelledEntry's), added to leg 0.
export function knownCancelled(ride, first = []) {
  const known = (ride?.legs ?? []).map((l, i) => [...(ride.cancelled?.[i]?.trips ?? []), ...(l.cancelled ? [l.tripId] : [])]);
  known[0] = [...(known[0] ?? []), ...first];
  return known;
}

// A leg that can't be boarded: cancelled, or (unless the rider picked it) leaving before the
// previous one arrives.
function unboardable(legs, i) {
  const l = legs[i];
  return !!l.cancelled || (!l.picked && l.dep < (legs[i - 1].off ?? legs[i - 1].arr));
}
// A ridden vehicle that skips the drop-off (leg `skipped`: the stop's name, or true), until the
// rider is seen to get off.
export const skippedRide = leg => !!leg?.skipped && !leg.off;
export const skippedText = leg => `Not stopping at ${typeof leg.skipped === 'string' ? leg.skipped : 'your stop'}`;
// Where a ride is stuck now (rideBroken, once it's there): the skipped drop-off's leg being
// ridden, or the transfer with no connection (`outlook.none`), and after the ETA. Null while the
// timeline's times still hold, a later break included.
export function stuckRide(ride, phase, outlook) {
  const broken = rideBroken(ride);
  if (!broken || phase.kind === 'done' || phase.kind === 'arrived') return broken;
  if (broken.kind === 'skipped') return phase.kind === 'riding' && phase.leg === broken.leg ? broken : null;
  const next = phase.kind === 'riding' ? phase.leg + 1 : phase.kind === 'transfer' ? phase.leg : -1;
  return outlook?.none && next === broken.leg ? broken : null;
}
// The first leg a ride can't finish: { kind: 'noConnection' | 'skipped', leg } or null.
export function rideBroken(ride) {
  for (let i = 0; i < ride.legs.length; i++) {
    if (i > 0 && unboardable(ride.legs, i)) return { kind: 'noConnection', leg: i };
    if (skippedRide(ride.legs[i])) return { kind: 'skipped', leg: i };
  }
  return null;
}

// Phase of a ride: riding leg i (boarded, before its arrival), transfer before leg i (before
// its departure), walking (after the last arrival, before the ETA), arrived (5 min), done.
// A leg's `off` (the rider got off, detected from location) ends it before its arrival; the ETA
// stays the last arrival + the walk. A leg that can't be boarded (unboardable) holds the transfer
// before it until the ETA, then the ride is done: never aboard it, walking or arrived. A vehicle
// skipping the drop-off is ridden until the ETA, then done.
export function ridePhase(ride, walkAfter, nowMs) {
  const legs = ride.legs;
  const eta = legs[legs.length - 1].arr + walkAfter * MIN;
  for (let i = 0; i < legs.length; i++) {
    if (i > 0 && nowMs < legs[i].dep) return { kind: 'transfer', leg: i, eta };
    if (i > 0 && unboardable(legs, i)) return nowMs < eta ? { kind: 'transfer', leg: i, eta } : { kind: 'done', leg: legs.length, eta };
    if (skippedRide(legs[i])) return nowMs < eta ? { kind: 'riding', leg: i, eta } : { kind: 'done', leg: legs.length, eta };
    if (nowMs < (legs[i].off ?? legs[i].arr)) return { kind: 'riding', leg: i, eta };
  }
  if (nowMs < eta) return { kind: 'walking', leg: legs.length, eta };
  return { kind: nowMs < eta + 5 * MIN ? 'arrived' : 'done', leg: legs.length, eta };
}

// "Missed it" is offered for 2 min after each boarding.
export function canUndoBoarding(ride, phase, nowMs) {
  return phase.kind === 'riding' && nowMs < legBoardedAt(ride, phase) + 2 * MIN;
}
// When the ridden leg (phase.kind 'riding') was boarded: the boarding tap for the first, the
// vehicle's departure for later ones.
export function legBoardedAt(ride, phase) {
  return phase.leg === 0 ? ride.boardedAt : ride.legs[phase.leg].dep;
}

// After missing leg `from`: its next vehicle departing at or after now (other than the missed
// one), then the earliest feasible later legs. Vehicles, or null if there's no connection.
export function replanFrom(vehiclesByLeg, from, nowMs, transfers, skipTripId = null) {
  const chain = [];
  let earliest = nowMs;
  for (let i = from; i < vehiclesByLeg.length; i++) {
    const next = (vehiclesByLeg[i] ?? []).find(v => v.dep >= earliest && v.tripId !== skipTripId);
    if (!next) return null;
    chain.push(next);
    earliest = next.arr + (transfers[i] ?? 0) * MIN;
  }
  return chain;
}

// "Missed it" on leg i of a ride (the trip card, or detected from location): on the first leg,
// back to waiting at the stop (the next departure becomes the target); on a later leg, its next
// vehicle and the earliest connections after it. `note`: "No later connection." (state kept).
export function missLeg(state, i, vehiclesByLeg, transfers, nowMs) {
  if (i === 0) return { state: { kind: 'stop', at: nowMs, atStop: nowMs, ...(state.name && { name: state.name }) }, note: null };
  const missed = state.ride.legs[i];
  const chain = replanFrom(vehiclesByLeg, i, nowMs, transfers, missed.tripId);
  if (!chain) return { state, note: 'No later connection.' };
  const legs = state.ride.legs.map((l, k) => (chain[k - i] ? onVehicle(l, chain[k - i]) : l));
  const { cancelled } = state.ride;
  return { state: { ...state, ride: { ...state.ride, legs, since: { leg: i, at: nowMs }, ...(cancelled && { cancelled: withoutNotes(cancelled, i) }) } }, note: null };
}

// Remaining stops of the ridden vehicle from `/predictions?filter[trip]=…&include=stop,vehicle`:
// `{ vehicle: { status, name, atDropOff, boarding? } | null, stops: [{ id, name, time, last, dropOff }] }` up to
// the drop-off (`alightId`, or a child platform of it), or null if the drop-off isn't listed.
// `boardId` (the leg's boarding stop, or a child platform of it): the stops left start after it,
// and a vehicle that hasn't left it yet (approaching or stopped there) is `boarding`, named by it
// (2026-11-10: a ride started as the train pulled in listed its boarding stop twice).
// A commuter rail trip on two routes lists each stop twice (once per route): keep one.
function onceEach(p, i, all) {
  return all.findIndex(q => q.seq === p.seq && q.id === p.id) === i;
}

export function rideStops(doc, alightId, nowMs, boardId = null) {
  const inc = new Map((doc?.included ?? []).map(x => [`${x.type}/${x.id}`, x]));
  const stopOf = id => inc.get(`stop/${id}`);
  const preds = (doc?.data ?? [])
    .map(p => ({
      id: p.relationships?.stop?.data?.id,
      seq: p.attributes?.stop_sequence,
      time: toMs(p.attributes?.arrival_time) ?? toMs(p.attributes?.departure_time),
      last: Math.max(toMs(p.attributes?.arrival_time) ?? 0, toMs(p.attributes?.departure_time) ?? 0),
      vehicleId: p.relationships?.vehicle?.data?.id,
    }))
    .filter(p => p.id && p.time != null)
    .filter(onceEach)
    .sort((a, b) => a.seq - b.seq);
  const is = (id, want) => id === want || stopOf(id)?.relationships?.parent_station?.data?.id === want;
  const isDropOff = id => is(id, alightId);
  const end = preds.findIndex(p => isDropOff(p.id));
  if (end < 0) return null;
  const start = boardId ? preds.slice(0, end).findIndex(p => is(p.id, boardId)) : -1;
  const vid = preds.find(p => p.vehicleId)?.vehicleId;
  const v = vid && inc.get(`vehicle/${vid}`)?.attributes;
  const boarding = start >= 0 && Number.isFinite(v?.current_stop_sequence) && v.current_stop_sequence <= preds[start].seq;
  // Not listed: the boarding stop and those before it, stops already left (stale doc), and the
  // stop the vehicle is stopped at (named by `vehicle` instead), unless it's the drop-off.
  const stops = preds.slice(start + 1, end + 1)
    .filter(p => p.last >= nowMs - 30_000)
    .filter(p => !(v?.current_status === 'STOPPED_AT' && p.seq === v.current_stop_sequence && !isDropOff(p.id)))
    .map(p => ({ id: p.id, name: stopOf(p.id)?.attributes?.name ?? p.id, time: p.time, last: p.last, dropOff: isDropOff(p.id) }));
  let vehicle = null;
  if (v && boarding) {
    vehicle = { status: v.current_status, name: stopOf(preds[start].id)?.attributes?.name ?? preds[start].id, atDropOff: false, boarding: true };
  } else if (v) {
    const at = preds.find(p => p.seq === v.current_stop_sequence);
    const name = at ? stopOf(at.id)?.attributes?.name : null;
    if (name) vehicle = { status: v.current_status, name, atDropOff: v.current_status === 'STOPPED_AT' && isDropOff(at.id) };
  }
  return { vehicle, stops };
}

// A leg's stop count (stops ridden: after boarding, the drop-off included) for its ride line.
// From the trip's own stop list (`tripStopsQuery`), never stop_sequence arithmetic: the MBTA's
// sequences skip (Orange 1, 10, 20…; Red 110 → 130 at the branch).
export const tripStopsQuery = (tripId, date) => ({
  'filter[trip]': tripId, 'filter[date]': date, include: 'stop', 'fields[schedule]': 'stop_sequence,arrival_time,departure_time', 'fields[stop]': 'parent_station',
});

// The trip's stops in order, once each: [{ id, arr, dep }] (times in ms or null).
function tripStopList(doc) {
  return (doc?.data ?? [])
    .map(r => ({ id: r.relationships?.stop?.data?.id, seq: r.attributes?.stop_sequence, arr: r.attributes?.arrival_time, dep: r.attributes?.departure_time }))
    .filter(r => r.id && Number.isFinite(r.seq))
    .filter(onceEach)
    .sort((a, b) => a.seq - b.seq)
    .map(r => ({ id: r.id, arr: r.arr ? Date.parse(r.arr) : null, dep: r.dep ? Date.parse(r.dep) : null }));
}
// The indexes of `board` and the later `alight` in a stop list (ids or parent stations); null when
// either isn't there in that order.
function boardAlight(list, parents, board, alight) {
  const is = (id, want) => id === want || parents.get(id) === want;
  const i = list.findIndex(r => is(r.id, board));
  if (i < 0) return null;
  const j = list.findIndex((r, k) => k > i && is(r.id, alight));
  return j < 0 ? null : [i, j];
}

// Stops from `board` to `alight` (ids or parent stations of the trip's platforms) in the trip's
// /schedules doc; null when either isn't on it in that order.
export function tripStopCount(doc, board, alight) {
  const list = tripStopList(doc);
  const ij = boardAlight(list, parentMapOf(doc), board, alight);
  return ij ? ij[1] - ij[0] : null;
}

// Where each stop strictly between `board` and `alight` falls in the leg's time (2026-11-13, the
// legs bar's dots): its scheduled time's share of the board's departure → the alight's arrival,
// 0..1, 3 decimals, one per intermediate stop (`tripStopCount - 1`). [] for adjacent stops; null
// when a stop is missing or out of order, a time is missing, or the span isn't positive.
export function tripStopShares(doc, board, alight) {
  const list = tripStopList(doc);
  const ij = boardAlight(list, parentMapOf(doc), board, alight);
  if (!ij) return null;
  const [i, j] = ij;
  const start = list[i].dep ?? list[i].arr;
  const end = list[j].arr ?? list[j].dep;
  if (start == null || end == null || !(end > start)) return null;
  const out = [];
  let last = 0;
  for (let k = i + 1; k < j; k++) {
    const at = list[k].arr ?? list[k].dep;
    if (at == null) return null;
    last = Math.max(last, Math.min(1, Math.max(0, (at - start) / (end - start))));
    out.push(Math.round(last * 1000) / 1000);
  }
  return out;
}

export const MAX_LEG_STOPS = 80;
// A leg's `at` (stop shares) error text, or null.
export function legAtError(at) {
  if (!Array.isArray(at) || at.length > MAX_LEG_STOPS) return 'at is invalid';
  let last = 0;
  for (const x of at) {
    if (!Number.isFinite(x) || x < last || x > 1) return 'at is invalid';
    last = x;
  }
  return null;
}
// A trip's `stopsAt` (one `at` array or null per transit leg) error text, or null.
export function stopSharesError(stopsAt, n) {
  if (!Array.isArray(stopsAt) || stopsAt.length !== n) return 'stopsAt must match the trip';
  return stopsAt.some(a => a != null && legAtError(a)) ? 'stopsAt is invalid' : null;
}
// `legs` with each leg's stop shares from `stopsAt` (a leg that has its own keeps them).
export function withStopShares(legs, stopsAt) {
  if (!Array.isArray(stopsAt)) return legs;
  return legs.map((l, i) => (!Array.isArray(l.at) && Array.isArray(stopsAt[i]) ? { ...l, at: stopsAt[i] } : l));
}
// The legs as cards and the widget carry them: color, times in Unix seconds, and the stop shares
// when known (`fallback`: a replanned leg takes its position's from the ride's own legs).
function cardLegs(legs, fallback = null) {
  return legs.map((l, i) => {
    const at = Array.isArray(l.at) ? l.at : fallback?.[i]?.at;
    return { color: l.color ?? '', dep: Math.round(l.dep / 1000), arr: Math.round(l.arr / 1000), ...(Array.isArray(at) && { at }) };
  });
}
// A card state past what APNs takes (4 KB) loses its stop shares: the bar draws the ends only.
const CARD_STATE_MAX_BYTES = 3500;
function fitCard(state) {
  if (JSON.stringify(state).length <= CARD_STATE_MAX_BYTES) return state;
  return { ...state, legs: state.legs.map(({ at: _, ...l }) => l) };
}

// The trip to count a row leg's stops on: its own when scheduled (`scheduleTrips`: mergeTrips of
// the leg's /schedules doc); an ADDED or prediction-only one borrows the scheduled trip closest in
// time that serves both stops in order (same pattern, same count); null when there is none.
export function stopCountTrip(leg, transitLeg, scheduleTrips) {
  if (!scheduleTrips) return leg.tripId ?? null;
  if (scheduleTrips.has(leg.tripId)) return leg.tripId;
  let best = null;
  for (const v of legVehicles(scheduleTrips, transitLeg)) {
    if (!best || Math.abs(v.dep - leg.dep) < Math.abs(best.dep - leg.dep)) best = v;
  }
  return best?.tripId ?? null;
}

export const stopCountText = n => `${n} stop${n === 1 ? '' : 's'}`;
const stopsOf = n => (Number.isInteger(n) && n > 0 ? { stops: n } : {});

// Whole minutes from `a` to `b` as the times are shown (2026-11-22): both cut to their minute, as
// `formatTime` drops the seconds, so a duration or a spare never contradicts the times beside it.
export const shownMinutes = (a, b) => Math.floor(b / MIN) - Math.floor(a / MIN);

// A timeline ride's minutes ("15 min", "1h 05m") from its shown departure and arrival.
export const rideMinutes = (dep, arr) => formatCountdown(Math.max(0, shownMinutes(dep, arr)) * MIN);

// A transfer's line (2026-11-17; from the shown times 2026-11-22): its walk and the time to spare,
// from the arrival and the next departure as shown: "Walk 2 min · 4 min early", "Transfer · 0 min
// early" (no walk), "Walk 5 min · 2 min short"; "~" when the next leg is a headway estimate. The
// tight and missed colors keep the exact times.
export function transferText(arr, dep, walkMin, approx = false) {
  const spare = shownMinutes(arr, dep) - walkMin;
  const head = walkMin > 0 ? `Walk ${walkMin} min` : 'Transfer';
  return `${head} · ${approx ? '~' : ''}${Math.abs(spare)} min ${spare >= 0 ? 'early' : 'short'}`;
}

// A timeline ride line: "Orange Line · 13 stops · 12 min" (stops and minutes when known).
export const rideLine = s => [lineLabel(s.leg), s.stops > 0 && stopCountText(s.stops), s.minutes].filter(Boolean).join(' · ');

// The ridden vehicle's remaining stops (rideStops): the ride card and the server's stop alerts.
export function rideStopsQuery(tripId) {
  return {
    'filter[trip]': tripId,
    include: 'stop,vehicle',
    'fields[prediction]': 'arrival_time,departure_time,stop_sequence',
    'fields[stop]': 'name,parent_station',
    'fields[vehicle]': 'current_status,current_stop_sequence',
  };
}

// ---------- stop alerts (the server follows a tracked ride) ----------

// Stop alerts per leg: a heads-up at ALERT_HEADS_UP_STOPS stops to go (only if the leg started
// with more), then "get off" with the drop-off next (or, without the stop list, GET_OFF_MIN
// before its arrival). Rides are dropped RIDE_MAX_MS after boarding at the latest.
export const ALERT_HEADS_UP_STOPS = 3;
export const GET_OFF_MIN = 2;
export const RIDE_POLL_MS = 20_000;
const RIDE_MAX_MS = 3 * 60 * MIN;

// While boarding (2026-11-18): the ridden leg's stops (rideStops) still show its vehicle at the
// boarding stop: refetch them alone every 15 s, for at most 3 min after the leg became the ridden
// one, rather than waiting for the 60 s poll. `fetchedAt`: the last fetch (or attempt), `since`:
// when the leg was boarded (legBoardedAt).
export const RIDE_BOARDING_REFETCH_MS = 15_000;
export const RIDE_BOARDING_REFETCH_FOR_MS = 3 * MIN;
export function boardingRefetchDue({ stops, fetchedAt, since, nowMs }) {
  return !!stops?.vehicle?.boarding && nowMs - since < RIDE_BOARDING_REFETCH_FOR_MS && nowMs - fetchedAt >= RIDE_BOARDING_REFETCH_MS;
}

// One poll of a ride's alerts. `alert` = { sent: { [leg]: { first, headsUp, arr, getOff, nextDep } },
// missedDep, missedNext ({ leg, dep } of the replacement), none }; `stops` = rideStops() for the
// leg being ridden (or null); `outlook` = transferOutlook(). Returns { alert, sends: [{ kind, leg,
// n?, missedDep?, update?, was?, earlier? }], done }. Sent alerts are updated (UPDATE_MIN) as times
// move: the heads-up's arrival, the get-off's next departure, the missed alert's replacement.
export function rideAlertStep(alert, ride, phase, stops, outlook, nowMs) {
  if (!['riding', 'transfer'].includes(phase.kind) || nowMs >= ride.boardedAt + RIDE_MAX_MS) return { alert, sends: [], done: true };
  const sends = [];
  let { sent = {}, missedDep = null, missedNext = null, none = false, cancelledTrip = null } = alert;
  const nextDep = outlook && !outlook.none ? outlook.legs[outlook.leg].dep : null;
  // A later leg's cancellation is announced once that leg is the next connection.
  const note = outlook && !outlook.none ? ride.cancelled?.[outlook.leg] : null;
  if (missedNext?.kind === 'cancelled' && note?.dep == null) missedNext = null;
  if (outlook?.missedDep != null && outlook.missedDep !== missedDep) {
    missedDep = outlook.missedDep;
    missedNext = { leg: outlook.leg, dep: nextDep };
    none = false;
    sends.push({ kind: 'missed', leg: outlook.leg, missedDep });
  } else if (note?.dep != null && note.trips.at(-1) !== cancelledTrip) {
    missedNext = { leg: outlook.leg, dep: nextDep, kind: 'cancelled' };
    none = false;
    sends.push({ kind: 'cancelled', leg: outlook.leg, dep: note.dep, label: note.label });
  } else if (nextDep != null && missedNext?.leg === outlook.leg && moved(nextDep, missedNext.dep)) {
    const about = missedNext.kind === 'cancelled' ? { dep: note.dep, label: note.label } : { missedDep };
    sends.push({ kind: missedNext.kind ?? 'missed', leg: outlook.leg, ...about, ...update(nextDep, missedNext.dep) });
    missedNext = { ...missedNext, dep: nextDep };
  }
  cancelledTrip = note?.dep != null ? note.trips.at(-1) : null;
  if (outlook?.none && !none) {
    none = true;
    sends.push({ kind: 'none', leg: outlook.leg });
  }
  if (phase.kind === 'riding' && skippedRide(ride.legs[phase.leg])) {
    // Once; no heads-up or get-off alert for a stop it won't make.
    const i = phase.leg;
    if (!sent[i]?.skipped) {
      sends.push({ kind: 'skipped', leg: i });
      sent = { ...sent, [i]: { ...sent[i], skipped: true } };
    }
  } else if (phase.kind === 'riding') {
    const i = phase.leg;
    const st = { ...sent[i] };
    const n = stops?.stops.length;
    const arr = ride.legs[i].arr;
    const getOff = () => {
      st.getOff = true;
      st.nextDep = outlook?.leg === i + 1 ? nextDep : null;
      sends.push({ kind: 'getOff', leg: i });
    };
    if (n != null) {
      st.first ??= n;
      if (n <= 1 && !st.getOff) getOff();
      else if (n > 1 && n <= ALERT_HEADS_UP_STOPS && st.first > ALERT_HEADS_UP_STOPS && !st.headsUp) {
        st.headsUp = true;
        st.arr = arr;
        sends.push({ kind: 'headsUp', leg: i, n });
      } else if (n > 1 && st.headsUp && !st.getOff && st.arr != null && moved(arr, st.arr)) {
        sends.push({ kind: 'headsUp', leg: i, n, ...update(arr, st.arr) });
        st.arr = arr;
      }
    } else if (!st.getOff && nowMs >= arr - GET_OFF_MIN * MIN) getOff();
    sent = { ...sent, [i]: st };
  }
  // The get-off alert's next departure, until that leg is ridden (the missed alert covers a re-plan).
  const g = outlook ? outlook.leg - 1 : -1;
  const sg = sent[g];
  if (nextDep != null && sg?.getOff && sg.nextDep != null && missedNext?.leg !== outlook.leg && !sends.some(s => ['missed', 'cancelled', 'none'].includes(s.kind)) && moved(nextDep, sg.nextDep)) {
    sends.push({ kind: 'getOff', leg: g, ...update(nextDep, sg.nextDep) });
    sent = { ...sent, [g]: { ...sg, nextDep } };
  }
  return { alert: { sent, missedDep, missedNext, none, ...(cancelledTrip && { cancelledTrip }) }, sends, done: false };
}

// Push text for a stop alert: { title, body }. `ride` is the ride as re-planned, `before` the
// ride before that (for what was missed; `ride` without it), `outlook` the transfer outlook, `stopName` the leg's drop-off (from rideStops).
export function rideAlertText(send, { ride, before = ride, outlook, stopName, walkAfter, nowMs }) {
  const leg = (send.kind === 'missed' ? before : ride).legs[send.leg];
  const t = ms => formatTime(ms, nowMs);
  const was = send.was != null ? ` (was ${t(send.was)})` : '';
  switch (send.kind) {
    case 'skipped': return { title: skippedText(leg), body: `${lineLabel(leg)} skips your stop` };
    case 'headsUp': return { title: `${send.n} stops to ${stopName ?? 'your stop'}`, body: `${lineLabel(leg)} · arrive ${legTime(leg, leg.arr, nowMs)}${was}` };
    case 'getOff': {
      const next = outlook && outlook.leg === send.leg + 1 ? outlookText(outlook, ride, nowMs)?.text : null;
      const eta = ride.legs[ride.legs.length - 1].arr + walkAfter * MIN;
      return { title: stopName ? `Next stop: ${stopName} · get off` : 'Next stop: get off', body: next ? next + was : `Arrive ~${t(eta)}` };
    }
    case 'missed':
    case 'cancelled': {
      const legs = outlook.legs;
      const eta = legs[legs.length - 1].arr + walkAfter * MIN;
      const last = legs[legs.length - 1];
      const title = send.kind === 'cancelled' ? `${t(send.dep)} ${send.label} cancelled` : `Missed the ${t(send.missedDep ?? leg.dep)} ${vehicleLabel(leg)}`;
      return { title, body: `Next: ${vehicleLabel(legs[send.leg])} ${legTime(legs[send.leg], legs[send.leg].dep, nowMs)}${was} · arrive ${legTime(last, eta, nowMs)}` };
    }
    default: return { title: `No connection after ${t(outlook.needed)}`, body: `Open the app for another way.` };
  }
}

// The setup's "Pending notifications": the next push of a server entry (a leave reminder, or a
// followed ride's stop alerts) as { kind, at, approx?, text }; `at` is null when it waits on the
// stops left (the ride's heads-up). Null when nothing is left to send.
export function nextPush(e, nowMs) {
  if (e.kind !== 'ride') {
    if (e.cancelled) return null;
    const m = Math.max(...remHeadsUps(e));
    // Past the leave-by (or started): the boarding question at the departure, open ASK_MINUTES.
    const dep = e.seen?.firstDep ?? e.card?.firstDep;
    if (e.asked) return { kind: 'end', at: dep + ASK_MINUTES * MIN, text: 'Question closes' };
    if (e.left || e.card?.left || e.started) return { kind: 'board', at: dep ?? null, text: e.started ? 'Did you get on? (if late)' : 'Did you get on?' };
    return m > 0
      ? { kind: 'headsUp', at: e.leaveBy - m * MIN, text: `Leave in ${m} min` }
      : { kind: 'leave', at: e.leaveBy, text: 'Leave now' };
  }
  const phase = ridePhase(e.ride, tripShape(e.trip).walkAfter, nowMs);
  if (!['riding', 'transfer'].includes(phase.kind)) return null;
  const sent = e.alert?.sent ?? {};
  for (let i = phase.leg; i < e.ride.legs.length; i++) {
    const s = sent[i] ?? {};
    if (s.getOff) continue;
    const leg = e.ride.legs[i];
    if (phase.kind === 'riding' && i === phase.leg && skippedRide(leg)) return null;
    if (!s.headsUp && (s.first == null || s.first > ALERT_HEADS_UP_STOPS)) {
      return { kind: 'headsUp', at: null, text: `${ALERT_HEADS_UP_STOPS} stops to your stop · ${lineLabel(leg)}` };
    }
    return { kind: 'getOff', at: leg.arr - GET_OFF_MIN * MIN, approx: true, text: `Next stop: get off · ${lineLabel(leg)}` };
  }
  return null;
}

// The notes a ride carries about its next connections (applyOutlook) and its legs' flags: an
// error message, or null. `n`: its legs.
function rideNotesError(ride, n) {
  const obj = v => v != null && typeof v === 'object' && !Array.isArray(v);
  const at = k => Number.isInteger(k) && k >= 1 && k < n;
  if (ride.missed != null && !(at(ride.missed.leg) && Number.isFinite(ride.missed.dep))) return 'ride.missed is invalid';
  if (ride.since != null && !(at(ride.since.leg) && Number.isFinite(ride.since.at))) return 'ride.since is invalid';
  if (ride.cancelled != null) {
    const ok = obj(ride.cancelled) && Object.entries(ride.cancelled).every(([k, v]) => at(Number(k)) && obj(v)
      && Array.isArray(v.trips) && v.trips.length <= CANCELLED_KEPT && v.trips.every(t => typeof t === 'string' && t.length <= 200)
      && (v.dep == null || Number.isFinite(v.dep)) && (v.label == null || (typeof v.label === 'string' && v.label.length <= 100)));
    if (!ok) return 'ride.cancelled is invalid';
  }
  for (const l of ride.legs) {
    if (l.cancelled != null && l.cancelled !== true) return 'ride leg cancelled is invalid';
    if (l.rode != null && l.rode !== true) return 'ride leg rode is invalid';
    if (l.skipped != null && l.skipped !== true && !(typeof l.skipped === 'string' && l.skipped.length <= 100)) return 'ride leg skipped is invalid';
  }
  return null;
}

// A ride posted for stop alerts: an error message, or null.
export function checkRide(trip, ride, nowMs) {
  if (!trip || validateConfig({ trips: [trip] }).length) return 'trip is invalid';
  const n = tripShape(trip).transit.length;
  const legs = ride?.legs;
  if (!Array.isArray(legs) || legs.length !== n) return 'ride.legs must match the trip';
  for (const l of legs) {
    if (typeof l?.tripId !== 'string' || !l.tripId || l.tripId.length > 200) return 'ride leg tripId is invalid';
    if (!Number.isFinite(l.dep) || !Number.isFinite(l.arr) || l.arr < l.dep) return 'ride leg times are invalid';
    if (l.every != null && (typeof l.every !== 'string' || l.every.length > 10)) return 'ride leg every is invalid';
    for (const k of ['label', 'route', 'headsign', 'vehicleRoute']) if (l[k] != null && (typeof l[k] !== 'string' || l[k].length > 100)) return `ride leg ${k} is invalid`;
    for (const k of ['track', 'train']) if (l[k] != null && (typeof l[k] !== 'string' || l[k].length > 10)) return `ride leg ${k} is invalid`;
    if (l.flag != null && !FLAGS.includes(l.flag)) return 'ride leg flag is invalid';
    if (l.off != null && !Number.isFinite(l.off)) return 'ride leg off is invalid';
    if (l.at != null && legAtError(l.at)) return 'ride leg at is invalid';
  }
  if (!Number.isFinite(ride.boardedAt)) return 'ride.boardedAt is invalid';
  const notes = rideNotesError(ride, n);
  if (notes) return notes;
  const end = legs[n - 1].arr;
  if (end < nowMs - 30 * MIN || end > nowMs + 6 * 60 * MIN) return 'the ride must end in the next 6 hours';
  return null;
}

// The ride headline's cue (from rideStops) with only the drop-off left: "Next stop: get off", or
// "Get off here" while stopped there; else null.
export function getOffText({ vehicle, stops }) {
  if (stops.length !== 1 || !stops[0].dropOff) return null;
  return vehicle?.atDropOff ? 'Get off here' : 'Next stop: get off';
}

// The ride card's stop list: all of them up to 5 (or when expanded), else the next 2,
// { more: n } (at least 2), the stop before the drop-off, and the drop-off.
export function shownStops(stops, expanded = false) {
  const n = stops.length;
  if (expanded || n <= 5) return stops;
  return [...stops.slice(0, 2), { more: n - 4 }, ...stops.slice(n - 2)];
}

// Copies a vehicle's trip and times onto a planned leg.
// A new vehicle on a leg is no longer the one the rider picked (callers that pick set `picked`).
export const onVehicle = ({ picked: _, cancelled: __, skipped: ___, rode: ____, ...leg }, v) => ({ ...leg, tripId: v.tripId, dep: v.dep, arr: v.arr, source: v.source, arrSource: undefined, vehicleRoute: v.route, headsign: v.headsign, every: v.every, train: v.train, track: v.track, flag: v.flag });

// A leg's time for display: "~7:56am" on a subway leg shown by its headway (no predictions).
export const legTime = (leg, ms, nowMs) => `${leg?.every ? '~' : ''}${formatTime(ms, nowMs)}`;
// The badge's text: "every 6 min" for such a leg, else its source ('live' / 'scheduled').
export const sourceText = leg => (leg.every ? `every ${leg.every} min` : leg.source);

// A planned leg's label for its vehicle: the vehicle's own route on a leg with `also` routes
// ("Green D"), else the leg's ("Orange").
export const vehicleLabel = leg => leg.routeLabels?.[leg.vehicleRoute] ?? leg.label;

// The vehicle's line in full for the timeline, the ride card and pushes: subway lines get "Line"
// ("Orange Line", "Green Line B"); commuter rail its line name ("CR Haverhill" → "Haverhill
// Line"; a leg several lines share, "CR", → "Commuter Rail"); buses, the Silver Line and the
// Mattapan Trolley are as labeled.
export function lineLabel(leg) {
  const l = vehicleLabel(leg) ?? '';
  if (l === 'CR') return 'Commuter Rail';
  if (/^CR /.test(l)) return `${l.slice(3)} Line`;
  return /^(Red|Orange|Blue|Green)( |$)/.test(l) ? l.replace(/^(\w+)/, '$1 Line') : l;
}
// "toward Forest Hills" from the trip's headsign ('' without one).
export const toward = leg => (leg.headsign ? `toward ${leg.headsign}` : '');
// The tight surfaces' form (the card's leg strip, the widget): "Bus 132 → Malden", "Orange →
// Forest Hills"; the vehicle alone without a headsign. `label`: the leg's own (the
// card's strip names a several-route leg by what its routes share, "Green").
export const vehicleArrow = (leg, label = vehicleLabel(leg)) => [label ?? '', leg.headsign && `→ ${leg.headsign}`].filter(Boolean).join(' ');
// The line with its assigned track, before the headsign so a cut line keeps it ("Haverhill Line
// · Track 5 toward Haverhill"; the cards' "→ Haverhill" is what gets cut).
export const withTrack = leg => [lineLabel(leg), leg.track && `Track ${leg.track}`].filter(Boolean).join(' · ');
// "Flag stop" (tell the crew) for a leg boarded (`at` 'board') or left (`at` 'alight') at one.
export const flagStop = (leg, at) => (leg?.flag === at || leg?.flag === 'both' ? 'Flag stop' : '');
const lineToward = leg => [withTrack(leg), toward(leg)].filter(Boolean).join(' ');
// In the transfer, where the headline already names the vehicle and its time: "Toward Redstone",
// or the line ("Orange Line") without a headsign.
const towardOnly = leg => (leg.headsign ? `Toward ${leg.headsign}` : lineLabel(leg));

// How much earlier another vehicle must leave before a working connection switches to it.
export const EARLIER_MIN = 2;

// The next connection while riding leg i (or in the transfer before leg i+1): needed = leg i's
// arrival + transfer; margin = leg i+1's departure − needed (negative: under the transfer time,
// shown as tight; the transfer is only an estimate). Missed only when it's impossible: leg i+1
// leaves before leg i arrives, or before now. A missed or cancelled leg i+1 (even a picked one)
// and those after it are re-planned to the earliest feasible chain after `needed` (or now);
// `none` when there's no such chain (plan kept). A working connection switches to a catchable
// vehicle leaving EARLIER_MIN+ min sooner (`earlier`; e.g. the planned train fell behind a
// delayed earlier one), unless the rider picked it (`picked`). A cancelled leg further on is
// re-planned too. `dropped`: { [leg]: { dep, label, tripId } } for each cancelled leg replaced.
// Null without a next leg.
export function transferOutlook(ride, phase, vehiclesByLeg, transfers, nowMs) {
  const i = phase.kind === 'riding' ? phase.leg : phase.kind === 'transfer' ? phase.leg - 1 : -1;
  const next = i + 1;
  if (i < 0 || next >= ride.legs.length) return null;
  // Not getting off here: no connection to speak of.
  if (phase.kind === 'riding' && skippedRide(ride.legs[i])) return null;
  const needed = ride.legs[i].arr + (transfers[i] ?? 0) * MIN;
  const planned = ride.legs[next];
  const base = { leg: next, needed, margin: planned.dep - needed, legs: ride.legs, missedDep: null, dropped: {}, none: false };
  // Where a re-plan searches from: the time the connection was needed, not now, so a look long after
  // the re-plan finds the vehicle the rider took, not the next one. Not before they were last seen
  // waiting for this leg (`since`, applyOutlook); looks close together count as one: from now.
  const { since } = ride;
  const waited = since?.leg !== next ? -Infinity : nowMs - since.at < SINCE_FRESH_MIN * MIN ? nowMs : since.at;
  const from = Math.max(needed, waited);
  const replanned = (legs, from, chain) => legs.map((l, k) => (k >= from ? onVehicle(l, chain[k - from]) : l));
  // The cancelled legs after `next` re-planned, and what was replaced.
  const finish = out => {
    let legs = out.legs;
    const k = legs.findIndex((l, j) => j > next && l.cancelled);
    if (k > 0) {
      const chain = replanFrom(vehiclesByLeg, k, legs[k - 1].arr + (transfers[k - 1] ?? 0) * MIN, transfers, legs[k].tripId);
      if (chain) legs = replanned(legs, k, chain);
    }
    const dropped = {};
    ride.legs.forEach((l, j) => {
      if (j >= next && l.cancelled && legs[j].tripId !== l.tripId) dropped[j] = { dep: l.dep, label: lineLabel(l), tripId: l.tripId };
    });
    return { ...out, legs, margin: legs[next].dep - needed, dropped };
  };
  if (!planned.cancelled && planned.dep >= Math.max(ride.legs[i].arr, nowMs)) {
    if (planned.picked) return finish(base);
    // Not before now: in the transfer, `needed` may already be past.
    const chain = replanFrom(vehiclesByLeg, next, Math.max(needed, nowMs), transfers);
    if (!chain || chain[0].tripId === planned.tripId || chain[0].dep > planned.dep - EARLIER_MIN * MIN) return finish(base);
    return finish({ ...base, legs: replanned(ride.legs, next, chain), earlier: true });
  }
  const chain = replanFrom(vehiclesByLeg, next, from, transfers, planned.tripId);
  if (!chain) return { ...base, none: true };
  return finish({ ...base, legs: replanned(ride.legs, next, chain), ...(!planned.cancelled && { missedDep: planned.dep }) });
}

const SINCE_FRESH_MIN = 2;
const CANCELLED_KEPT = 10; // trips remembered per leg
// A cancelled note without its time (a new vehicle there): `trips` stays.
const withoutTime = ({ dep: _, label: __, ...note }) => note;
// The same for the notes of the legs from `from` on.
const withoutNotes = (cancelled, from) => Object.fromEntries(Object.entries(cancelled).map(([k, v]) => [k, +k < from ? v : withoutTime(v)]));
// The ride with the outlook taken: its legs, and what to say about them: `missed` ({ leg, dep })
// and `cancelled` ({ [leg]: { dep?, label?, trips } }, every trip known cancelled, the latest
// last). Both go once the leg is ridden.
export function applyOutlook(ride, phase, outlook, waitedMs = null) {
  const { missed: was, cancelled: notes, ...rest } = ride;
  let missed = was;
  let cancelled = { ...notes };
  let legs = outlook?.legs ?? ride.legs;
  if (outlook?.missedDep != null) {
    missed = { leg: outlook.leg, dep: outlook.missedDep };
    if (cancelled[outlook.leg]) cancelled[outlook.leg] = withoutTime(cancelled[outlook.leg]);
  }
  for (const [k, d] of Object.entries(outlook?.dropped ?? {})) {
    const trips = [...(cancelled[k]?.trips ?? []).filter(t => t !== d.tripId), d.tripId];
    cancelled[k] = { dep: d.dep, label: d.label, trips: trips.slice(-CANCELLED_KEPT) };
    if (+k === outlook.leg) missed = undefined;
  }
  // Switched to a vehicle leaving no later than the cancelled one (restored): nothing was lost.
  if (outlook?.earlier && cancelled[outlook.leg]?.dep != null && legs[outlook.leg].dep <= cancelled[outlook.leg].dep) {
    cancelled[outlook.leg] = withoutTime(cancelled[outlook.leg]);
  }
  // No replacement: the planned leg is judged by its times again.
  if (outlook?.none) legs = legs.map((l, k) => { if (k !== outlook.leg) return l; const { picked: _, ...leg } = l; return leg; });
  const behind = k => phase.leg > k || (phase.kind === 'riding' && phase.leg === k);
  if (missed && behind(missed.leg)) missed = undefined;
  cancelled = Object.fromEntries(Object.entries(cancelled).map(([k, v]) => [k, behind(+k) ? withoutTime(v) : v]));
  // The rider is still waiting: none is listed, or the one for this leg hasn't left.
  // Never moved back for the same leg: a minute's rounding would put it before a "Missed it" tap.
  if (outlook && waitedMs != null && (outlook.none || waitedMs < legs[outlook.leg].dep)) rest.since = { leg: outlook.leg, at: Math.max(toMinute(waitedMs), rest.since?.leg === outlook.leg ? rest.since.at : 0) };
  return { ...rest, legs, ...(missed && { missed }), ...(Object.keys(cancelled).length && { cancelled }) };
}

// One poll of a ride as every surface does it (the app, the server's stop alerts, widget and
// shares, the closed iOS app's card): the legs refreshed (trackLegs), a restored vehicle's
// cancelled note cleared, and the next connection re-planned (transferOutlook, applyOutlook).
// Returns { before (tracked, not yet re-planned), ride, phase, outlook, vehicles (without the
// cancelled ones) }.
// How long after its ETA a ride can still be re-planned, by a look that comes late.
export const REPLAN_AFTER_MIN = 60;
const liveData = map => [...(map?.values() ?? [])].some(stops => [...stops.values()].some(e => e.source === 'live' || e.cancelled));
export function planRide(rideIn, trip, maps, memory, nowMs, { fresh = true } = {}) {
  const { transit, walkAfter, transfers } = tripShape(trip);
  let before = { ...rideIn, legs: trackLegs(rideIn.legs, transit, maps, memory, nowMs) };
  if (before.cancelled) {
    // A trip running again leaves the list; the note's time goes with the latest one.
    const kept = Object.entries(before.cancelled).flatMap(([k, v]) => {
      const trips = v.trips.filter(t => !running(maps[k]?.get(t), transit[k]));
      if (!trips.length) return [];
      const { dep, label, ...note } = v;
      return [[k, { ...note, ...(trips.at(-1) === v.trips.at(-1) && dep != null && { dep, label }), trips }]];
    });
    const { cancelled: _, ...rest } = before;
    before = { ...rest, ...(kept.length && { cancelled: Object.fromEntries(kept) }) };
  }
  const vehicles = withoutCancelled(tripVehicles(transit, maps, memory, nowMs), knownCancelled(before), maps, transit);
  const look = ride => {
    let at = ridePhase(ride, walkAfter, nowMs);
    // Past the old ETA with a connection that couldn't be boarded: the re-plan first (not for long:
    // trip ids repeat every day).
    const broken = at.kind === 'done' && nowMs < at.eta + REPLAN_AFTER_MIN * MIN ? rideBroken(ride) : null;
    if (broken?.kind === 'noConnection') at = { ...at, kind: 'transfer', leg: broken.leg };
    const outlook = transferOutlook(ride, at, vehicles, transfers, nowMs);
    const next = applyOutlook(ride, at, outlook, fresh ? nowMs : null);
    return { at, outlook, ride: next, phase: ridePhase(next, walkAfter, nowMs) };
  };
  let p = look(before);
  // The replacement has left (nobody looked meanwhile): aboard it now, so its own next connection.
  for (let n = 1; n < transit.length && p.outlook && (p.phase.kind !== p.at.kind || p.phase.leg !== p.at.leg); n++) p = look(p.ride);
  let { ride } = p;
  const { phase } = p;
  const outlook = phase.kind === 'done' ? null : p.outlook;
  // A later leg whose arrival a look with current data saw pass: a record that cancels its trip after
  // that is late, not news (trackLegs).
  const rode = (l, i) => fresh && i > 0 && i < phase.leg && !l.cancelled && !l.rode && liveData(maps[i]);
  if (phase.kind !== 'done' && ride.legs.some(rode)) ride = { ...ride, legs: ride.legs.map((l, i) => (rode(l, i) ? { ...l, rode: true } : l)) };
  return { before, ride, phase, outlook, vehicles };
}

// What happened to the planned next vehicle: { dep, cancelled } (`cancelled` false: missed), or null.
function connectionNote(outlook, ride) {
  if (!outlook) return null;
  const cancelled = outlook.dropped?.[outlook.leg]?.dep ?? ride.cancelled?.[outlook.leg]?.dep;
  if (cancelled != null) return { dep: cancelled, cancelled: true };
  const missed = outlook.missedDep ?? (ride.missed?.leg === outlook.leg ? ride.missed.dep : null);
  return missed != null ? { dep: missed, cancelled: false } : null;
}
const goneText = (gone, nowMs) => `${gone.cancelled ? 'Cancelled' : 'Missed the'} ${formatTime(gone.dep, nowMs)}`;

// The outlook line: "Then Orange Line toward Forest Hills 7:31am · 4 min to spare" / "· tight" (under 2 min) /
// "(missed 7:31am)" after a re-plan (`ride.missed`) / "No connection after 7:26am".
// `transfer`: in the transfer, under the "Orange in 4 min" headline: "Toward Forest Hills · 4 min to spare".
// `warn`: amber (tight) or red (`late`: missed, none).
export function outlookText(outlook, ride, nowMs, { transfer = false } = {}) {
  if (!outlook) return null;
  if (outlook.none) return { text: `No connection after ${formatTime(outlook.needed, nowMs)}`, warn: true, late: true };
  const leg = outlook.legs[outlook.leg];
  const head = transfer ? towardOnly(leg) : `Then ${lineToward(leg)} at ${legTime(leg, leg.dep, nowMs)}`;
  const gone = connectionNote(outlook, ride);
  if (gone) return { text: `${head} (${gone.cancelled ? 'cancelled' : 'missed'} ${formatTime(gone.dep, nowMs)})`, warn: true, late: true };
  if (outlook.margin < 2 * MIN) return { text: `${head} · tight`, warn: true, late: false };
  return { text: `${head} · ${formatCountdown(outlook.margin)} to spare`, warn: false, late: false };
}

// How far back "Show previous rides" and "On a different train?" look.
export const PREVIOUS_MINUTES = 15;

// Vehicles of a leg other than the assumed one that left in the last PREVIOUS_MINUTES (up to 4,
// the most recent): "On a different train?", earlier or later. `afterMs`: the previous leg's arrival on
// a later leg (a vehicle leaving by then couldn't have been caught; one leaving after it, even
// under the transfer time, could, as in transferOutlook).
export function otherVehicles(vehicles, leg, nowMs, afterMs = -Infinity) {
  return vehicles.filter(v => v.dep <= nowMs && v.dep >= nowMs - PREVIOUS_MINUTES * MIN && v.dep > afterMs && v.tripId !== leg.tripId).slice(-4);
}

// "Different connection?" / "Different bus?" in the transfer: up to 4 vehicles of the next leg
// leaving from `fromMs` (now in the transfer, the current leg's arrival while riding), other than
// the planned one. In the transfer (`afterMs`: the previous leg's arrival) they follow the ones
// that already left, as "On a different train?" lists them (otherVehicles): the rider may have
// caught an earlier one than planned (2026-11-03); picking one starts that leg.
export function connectionChoices(vehicles, planned, fromMs, afterMs = null) {
  const left = afterMs == null ? [] : otherVehicles(vehicles, planned, fromMs, afterMs);
  return [...left, ...vehicles.filter(v => v.dep >= fromMs && !left.includes(v) && v.tripId !== planned.tripId).slice(0, 4)];
}

// "train" or "bus" in "On a different train?" (riding) and "Different bus?" (the transfer): buses
// and the Silver Line are buses; the rest trains.
export const vehicleNoun = leg => (/^(Bus|Silver)\b/.test(vehicleLabel(leg) ?? '') ? 'bus' : 'train');

// "Show previous rides": one ride per first-leg vehicle that left in the last PREVIOUS_MINUTES
// (oldest first), each with the earliest connections after it; a vehicle with no connection is
// skipped. Picking one ("I got on") starts the ride: { legs, boardedAt: firstDep }.
export function previousRides(trip, vehiclesByLeg, nowMs) {
  const { transit, walkAfter, transfers } = tripShape(trip);
  const out = [];
  for (const v of vehiclesByLeg[0] ?? []) {
    if (v.dep > nowMs || v.dep < nowMs - PREVIOUS_MINUTES * MIN) continue;
    const chain = transit.length > 1 ? replanFrom(vehiclesByLeg, 1, v.arr + (transfers[0] ?? 0) * MIN, transfers) : [];
    if (!chain) continue;
    const legs = [v, ...chain].map((c, i) => rowLeg(transit[i], c));
    out.push({ key: v.tripId, legs, firstDep: v.dep, eta: legs[legs.length - 1].arr + walkAfter * MIN });
  }
  return out;
}

// The ride with leg i on `vehicle` and the later legs re-planned from its arrival (kept if
// there's no connection).
// The rider's pick: kept by transferOutlook unless it becomes impossible.
export function switchLeg(ride, i, vehicle, vehiclesByLeg, transfers, nowMs = null) {
  const chain = replanFrom(vehiclesByLeg, i + 1, vehicle.arr + (transfers[i] ?? 0) * MIN, transfers) ?? [];
  const legs = ride.legs.map((l, k) => (k === i ? { ...onVehicle(l, vehicle), picked: true } : chain[k - i - 1] ? onVehicle(l, chain[k - i - 1]) : l));
  const { missed: _, ...rest } = ride;
  return { ...rest, legs, ...(i > 0 && nowMs != null && vehicle.dep > nowMs && { since: { leg: i, at: nowMs } }), ...(ride.cancelled && { cancelled: withoutNotes(ride.cancelled, i) }), ...(i === 0 && { boardedAt: vehicle.dep }) };
}

// `stops`: rideStops() for the leg being ridden (or null): stops left and minutes to the drop-off,
// or "Next stop: get off" / "Get off here" with only the drop-off left. In the transfer, like a
// departure row: { text: 'Bus 132 in 9 min', at: '6:39pm' }.
// Held with no connection (`outlook.none`): "No connection after 7:31am".
export function rideHeadline(phase, ride, nowMs, stops = null, outlook = null) {
  const leg = ride.legs[phase.leg];
  const n = stops?.stops.length ?? 0;
  switch (phase.kind) {
    case 'riding': {
      if (skippedRide(leg)) return skippedText(leg);
      const cue = n ? getOffText(stops) : null;
      if (cue) return cue;
      return `${vehicleLabel(leg)}${n ? ` · ${stopCountText(n)}` : ''} · ${formatCountdown(leg.arr - nowMs)}`;
    }
    case 'transfer': return outlook?.none ? `No connection after ${formatTime(outlook.needed, nowMs)}` : { text: `${vehicleLabel(leg)} in ${formatCountdown(leg.dep - nowMs)}`, at: legTime(leg, leg.dep, nowMs) };
    case 'walking': return `Walking · arrive ${legTime(ride.legs[ride.legs.length - 1], phase.eta, nowMs)}`;
    default: return `Arrived ~${formatTime(phase.eta, nowMs)}`;
  }
}

// Before boarding: 30 min after the first tap. With a ride: until it's done.
export function enRouteActive(state, walkAfter, nowMs) {
  if (!state) return false;
  if (state.ride) return ridePhase(state.ride, walkAfter, nowMs).kind !== 'done';
  if (state.asking) return nowMs < state.asking.dep + ASK_MINUTES * MIN;
  return state.pinned || nowMs < state.at + 30 * MIN;
}

// A stored state as it stands by the clock (a trip not shown isn't advanced): its target's departure
// boards it or opens the question, as advanceEnRoute does. Unpinned, only within the mode's 30 min.
export function enRouteByClock(state, nowMs) {
  if (!state || state.ride || state.asking || !state.target?.legs?.length) return state ?? null;
  const dep = state.target.legs[0].dep;
  if (nowMs < dep || (!state.pinned && dep >= state.at + 30 * MIN)) return state;
  return advanceEnRoute(state, [], nowMs);
}

// Under way (DESIGN.md "One trip at a time"): riding or transferring, or "Leaving now" / "At the
// stop" until that expires. Not a bell or its question, the final walk or what follows it.
export function tripUnderWay(state, walkAfter, nowMs) {
  if (!tripStarted(state)) return false;
  const s = enRouteByClock(state, nowMs);
  if (s.ride) return ['riding', 'transfer'].includes(ridePhase(s.ride, walkAfter, nowMs).kind);
  return enRouteActive(s, walkAfter, nowMs);
}

// The other trips under way, as { ref, trip, state } (by the clock): rides first, then the latest.
export function tripsUnderWay(all, trips, exceptRef, nowMs) {
  const latest = s => s.ride?.boardedAt ?? s.at;
  return Object.entries(all ?? {}).flatMap(([ref, s]) => {
    const trip = ref === exceptRef ? null : trips?.[tripIndex(trips, ref)];
    return trip && tripUnderWay(s, tripShape(trip).walkAfter, nowMs) ? [{ ref, trip, state: enRouteByClock(s, nowMs) }] : [];
  }).sort((a, b) => (!!b.state.ride - !!a.state.ride) || (latest(b.state) - latest(a.state)));
}

// Trips whose ride or "Leaving now" / "At the stop" ended LEFTOVER_MIN ago or more, still stored
// (only the shown trip's state is pruned as it ends). Never a bell.
export const LEFTOVER_MIN = 30;
export function leftoverTrips(all, trips, nowMs) {
  return Object.entries(all ?? {}).flatMap(([ref, s]) => {
    const trip = trips?.[tripIndex(trips, ref)];
    if (!trip || !tripStarted(s)) return [];
    return enRouteActive(enRouteByClock(s, nowMs), tripShape(trip).walkAfter, nowMs - LEFTOVER_MIN * MIN) ? [] : [ref];
  });
}

// The "Replace <trip>?" dialog's text: where the rider is, then what of the old trip is running.
export function replaceTripText(state, { alerts = false, activity = false, share = false } = {}) {
  const where = state.ride ? "You're riding it now." : state.kind === 'stop' ? "You're at the stop." : "You're on your way to the stop.";
  const list = [alerts && 'alerts', activity && 'Live Activity', share && 'shared link'].filter(Boolean);
  if (!list.length) return where;
  const last = list.pop();
  return `${where} Its ${list.length ? `${list.join(', ')} and ${last}` : last} will stop.`;
}

export function enRouteStatus(state, nowMs) {
  if (state.asking) return boardingQuestion(state.target.legs[0], nowMs);
  if (state.kind === 'track') {
    const leg = state.target?.legs[0];
    if (!leg) return 'Tracking'; // the target row is gone
    // A text line: the line in full, the time, then the headsign (2026-11-21); no track (the rows
    // and the ride card have it).
    return [`Tracking ${lineLabel(leg)} ${legTime(leg, leg.dep, nowMs)}`, toward(leg)].filter(Boolean).join(' ');
  }
  // "since" only once arrival is recorded (tapped, the geofence, GPS); "Leaving now"'s estimate
  // stays "Walking" after it passes (2026-11-10: "At the stop since ~9:24am" beside [At the stop]).
  if (state.kind === 'stop') return `At the stop since ${formatTime(state.atStop, nowMs)}`;
  return `Walking · at the stop ~${formatTime(state.atStop, nowMs)}`;
}

// green until 3 min before leave-by, amber until leave-by, then 'hurry' until the last chance
// (amber, "Departs in", counting to the first departure; 'red' "Hurry · 5 min" until 2026-11-08),
// then 'missed' (red "Departs in" until the vehicle leaves, then gray "Missed · left") until
// MISSED_MINUTES after the first vehicle departs.
export function countdownState(nowMs, leaveBy, lastChance, firstDep) {
  if (nowMs >= lastChance) return nowMs < firstDep + MISSED_MINUTES * MIN ? 'missed' : 'hidden';
  if (leaveBy == null) return 'none';
  if (nowMs < leaveBy - 3 * MIN) return 'green';
  if (nowMs < leaveBy) return 'amber';
  return 'hurry';
}

// Today's rows first; remaining slots filled from the next service day.
export function fillRows(todayRows, nextRows, count = DEFAULT_DEPARTURE_COUNT) {
  return [...todayRows, ...nextRows.map(r => ({ ...r, nextDay: true }))].slice(0, count);
}

// After a failed fetch: 10 s, 20 s, 40 s, … capped at the normal poll interval.
export function retryDelayMs(failures, normalMs) {
  return Math.min(10_000 * 2 ** Math.max(0, failures - 1), normalMs);
}

// After a 429: until the next whole minute (+1 s), when the keyless limit resets. MBTA's
// x-ratelimit-reset header isn't exposed to the page, but resets fall on whole minutes.
export function rateLimitDelayMs(nowMs) {
  return 60_000 - (nowMs % 60_000) + 1_000;
}

// The data's age ("25 min ago") once it's older than two poll intervals, else null.
export function dataAgeText(lastOk, intervalMs, nowMs) {
  const age = nowMs - lastOk;
  return age > 2 * intervalMs ? `${formatCountdown(age)} ago` : null;
}

// Pull-to-refresh: the content follows the finger at half speed, up to PULL_MAX px; released
// at PULL_READY or more, it refreshes and holds a PULL_HOLD gap until done.
export const PULL_MAX = 110;
export const PULL_READY = 64;
export const PULL_HOLD = 48;
export function pullOffset(dy) {
  return dy > 0 ? Math.min(dy * 0.5, PULL_MAX) : 0;
}

// The version in a page's footer ("Version 2026-10-02 · c712cb1543"), or null.
export function pageVersion(html) {
  return /<footer class="version">([^<]*)<\/footer>/.exec(html ?? '')?.[1].trim() || null;
}

// Whether a fetched page is a different version than the running one.
export function isNewerPage(html, currentVersion) {
  const v = pageVersion(html);
  return !!v && v !== currentVersion;
}

// ---------- Datadog RUM ----------

export const RUM_SDK_URL = 'https://www.datadoghq-browser-agent.com/us1/v7/datadog-rum.js';

// A URL without its api_key parameter (a backstop: the key goes in a header, never the URL).
export function scrubApiKey(url) {
  if (typeof url !== 'string' || !url.includes('api_key')) return url;
  try {
    const u = new URL(url);
    u.searchParams.delete('api_key');
    return u.href;
  } catch { return url.replace(/([?&])api_key=[^&#]*&?/g, '$1').replace(/[?&]$/, ''); }
}

// Staging (DESIGN.md "Staging"): the host starts with `staging.` (staging.t-minus.lucasp.net;
// staging.localhost in the browser tests). Known at once, before any native setup runs.
export const isStagingHost = hostname => /^staging\./.test(String(hostname ?? ''));

// The iOS app on staging (DESIGN.md "Staging", "In the iOS app"): the page's native plugins with
// everything that would change the phone's or production's state turned off, so production's Live
// Activities, bells, widget and boarding keep running untouched. Live Activity, widget, boarding
// and push registration calls fail as "unimplemented" (the page's path for app builds without a
// method: no toast, at most a log line); the Live Activity lists are empty, so the page's cleanup
// ends nothing. Read-only and harmless calls (permissions, location status, keep-awake, Settings,
// the server switch, listeners) go through.
export const STAGING_BLOCKED = ['liveActivityStart', 'liveActivityUpdate', 'liveActivityEnd', 'liveActivityStartToken', 'widgetSave',
  'boardingSetting', 'boardingArm', 'boardingDisarm', 'boardingUndo', 'locationAuthorize'];
export function stagingPlugins(plugins) {
  const off = name => async () => { throw Object.assign(new Error(`${name} is off on staging`), { code: 'UNIMPLEMENTED' }); };
  // Proxies, not copies: Capacitor's plugin objects are proxies that make their methods on access.
  const wrap = (target, overrides) => new Proxy(target ?? {}, {
    get: (t, k) => (Object.hasOwn(overrides, k) ? overrides[k] : typeof t[k] === 'function' ? t[k].bind(t) : t[k]),
  });
  const TMinus = wrap(plugins?.TMinus, {
    ...Object.fromEntries(STAGING_BLOCKED.map(k => [k, off(k)])),
    liveActivityList: async () => ({ activities: [] }),
    liveActivityDismissed: async () => ({ activities: [] }),
    boardingPending: async () => ({ action: null }),
  });
  const PushNotifications = wrap(plugins?.PushNotifications, { register: off('push registration') });
  return wrap(plugins, { TMinus, PushNotifications });
}

// RUM init options from /api/config's `rum.web` (null: RUM stays off), the footer version
// ("Version 2026-10-24 · 4430fa3647" → its hash) and the page's origin. Same-origin /api/
// requests carry trace headers, so a resource links to its server trace (t-minus-api).
export function rumInitOptions(web, version, origin) {
  if (!web?.applicationId || !web?.clientToken) return null;
  return {
    applicationId: web.applicationId,
    clientToken: web.clientToken,
    site: 'datadoghq.com',
    service: 't-minus-web',
    env: 'prod',
    version: /· ([0-9a-f]+)$/.exec(version ?? '')?.[1] ?? 'unknown',
    sessionSampleRate: 100,
    sessionReplaySampleRate: 0,
    trackResources: true,
    trackUserInteractions: false,
    trackLongTasks: false,
    allowedTracingUrls: [{ match: url => isApiUrl(url, origin), propagatorTypes: ['datadog', 'tracecontext'] }],
    beforeSend: event => {
      if (event.resource?.url) event.resource.url = scrubApiKey(event.resource.url);
      if (event.view?.url) event.view.url = scrubApiKey(event.view.url);
      return true;
    },
  };
}

function isApiUrl(url, origin) {
  try {
    const u = new URL(url, origin);
    return u.origin === origin && u.pathname.startsWith('/api/');
  } catch { return false; }
}

export function pollIntervalMs(rows, nowMs, riding = false) {
  if (riding) return 60_000;
  const soon = rows.some(r => r.lastChance > nowMs && (r.enRoute || (r.leaveBy != null && r.leaveBy - nowMs <= 15 * MIN)));
  return soon ? 60_000 : 120_000;
}

// ---------- Live Activity (the iOS app's Lock Screen card for a tracked ride) ----------

// The Dynamic Island's route label: "OL" / "RL" / "BL", "GL B", "132", "SL1", "M", "CR".
export function islandLabel(leg) {
  const l = vehicleLabel(leg) ?? '';
  if (/^CR( |$)/.test(l)) return 'CR';
  const sub = l.match(/^(Red|Orange|Blue|Green)\b(?: (\w+))?/);
  if (sub) return `${sub[1][0]}L${sub[2] ? ` ${sub[2]}` : ''}`;
  if (/^(Bus|Silver) /.test(l)) return l.replace(/^(Bus|Silver) /, '');
  if (l === 'Mattapan') return 'M';
  return l.slice(0, 4);
}
// A route map vehicle's label by its own route (2026-11-12): a Green branch's letter ("B"), a bus
// `also` route's id ("117"), else the leg's islandLabel.
export function vehicleRouteLabel(leg, route) {
  const g = typeof route === 'string' ? route.match(/^Green-([A-Z])$/) : null;
  if (g) return g[1];
  if (route && route !== leg.route && isBusRoute(route)) return route;
  return islandLabel(leg);
}

// The card's content: ActivityKit's ContentState (ios/App/TMinusWidgets/RideAttributes.swift).
// The app builds it for local updates and the server for pushes, so both show the same thing.
// `ride`: the ride as followed (the app's carries `missed` after its own re-plan); `outlook`
// (transferOutlook) carries the server's re-planned legs; `stops`:
// rideStops() for the leg being ridden, or null. Times are Unix seconds (ActivityKit would read a
// pushed Date as seconds since 2001). `until` is the countdown's end (0: none), `stops` the stops
// left (-1: unknown), `warn` the amber style (a missed or no connection; kept for older builds),
// `late` (the build after 54) red instead: the headline and the note (a late walk, past the last
// chance, a missed or no connection), `nextLate` the "No connection after" line red; `legs` the
// progress bar. `phase` 'gone' is shown muted by the build after 54 (`warn` stays for older ones).
// `soon`: the countdown is in its last LIVE_SOON_MS: the card shows "<1 minute" (iOS counts down
// whole minutes by itself but can't say "<1 minute"; the times aren't accurate to the second
// anyway). Set early enough for the server's next poll to deliver it before "0 minutes".
export const LIVE_SOON_MS = 80_000;
export const liveActivityState = (...args) => fitCard(rideActivityState(...args));
function rideActivityState(ride, phase, stops, outlook, walkAfter, nowMs) {
  const legs = outlook?.legs ?? ride.legs;
  const sec = ms => Math.round(ms / 1000);
  const t = ms => formatTime(ms, nowMs);
  const eta = legs[legs.length - 1].arr + walkAfter * MIN;
  const out = {
    phase: phase.kind, warn: false, late: false, nextLate: false, color: '', label: '', title: '', until: 0, stops: -1, sub: '', next: '',
    legs: cardLegs(legs, ride.legs),
  };
  const withLeg = leg => Object.assign(out, { color: leg.color ?? '', label: islandLabel(leg) });
  const nextLine = () => {
    const o = outlookText(outlook, ride, nowMs);
    const missed = !!connectionNote(outlook, ride);
    // `nextWarn`: the line itself amber ("· tight", missed, none; builds before it: white).
    if (o) {
      out.next = o.text; out.nextWarn = o.warn; out.warn = !!(outlook.none || missed);
      out.late = !!(outlook.none || missed); // `nextLate`: rideCardFields
    } else out.next = `Arrive ~${t(eta)}`;
  };
  // The vehicle skips the drop-off: that replaces the countdown, and the arrival no longer holds.
  // `phase` 'skipped' (not 'riding') so the native card colors the headline by `late`.
  if (phase.kind === 'riding' && skippedRide(legs[phase.leg])) {
    const leg = legs[phase.leg];
    withLeg(leg);
    const text = skippedText(leg);
    return {
      ...out, ...NO_CARD_FIELDS, phase: 'skipped', warn: true, late: true, title: text, soon: false,
      head: text, long: lineLabel(leg), headsign: leg.headsign ?? '', emoji: modeEmoji(leg) || '⛴', islandText: 'Skipped',
    };
  }
  // The leave card's layout (2026-10-31; CLAUDE.md "UI rules"): see rideCardFields.
  const fields = rideCardFields(ride, legs, phase, stops, outlook, eta, nowMs);
  switch (phase.kind) {
    case 'riding': {
      const leg = legs[phase.leg];
      withLeg(leg);
      const n = stops?.stops.length ?? 0;
      const drop = stops?.stops[n - 1];
      out.title = (n && getOffText(stops)) || `${vehicleLabel(leg)}${n ? ` · ${stopCountText(n)}` : ''}`;
      out.until = sec(leg.arr);
      out.stops = n || -1;
      // The time first: a long stop name is cut at the end on the card, not the time.
      out.sub = drop?.dropOff ? `Get off ${legTime(leg, leg.arr, nowMs)} at ${drop.name}` : `Arrive ${legTime(leg, leg.arr, nowMs)}`;
      nextLine();
      break;
    }
    case 'transfer': {
      const leg = legs[phase.leg];
      withLeg(leg);
      if (outlook?.none) {
        Object.assign(out, { warn: true, late: true, title: `No connection after ${t(outlook.needed)}`, next: 'Open the app for another way.' });
        break;
      }
      const gone = connectionNote(outlook, ride);
      // The card's timer counts down to the departure; the sub line has the time and the spare
      // ("· tight" in amber), like the app's outlook line.
      out.title = gone ? `${goneText(gone, nowMs)} · next ${legTime(leg, leg.dep, nowMs)}` : vehicleLabel(leg);
      out.until = sec(leg.dep);
      out.sub = `${towardOnly(leg)} · ${legTime(leg, leg.dep, nowMs)}`;
      const tight = !gone && outlook && outlook.margin < 2 * MIN;
      if (!gone && outlook) out.sub += tight ? ' · tight' : ` · ${formatCountdown(outlook.margin)} to spare`;
      out.warn = !!gone || !!tight;
      out.late = !!gone; // red; tight stays amber
      out.next = `Arrive ~${t(eta)}`;
      break;
    }
    case 'walking':
      Object.assign(out, { label: '🚶', title: 'Walking', until: sec(eta), sub: `Arrive ~${t(eta)}` });
      break;
    default:
      Object.assign(out, { title: `Arrived ~${t(eta)}` });
  }
  Object.assign(out, fields);
  const to = out.countTo > 0 ? out.countTo : out.until;
  out.soon = to > 0 && to * 1000 - nowMs <= LIVE_SOON_MS;
  return out;
}

// The ride card in the leave card's layout (2026-10-31), shared with the widget (widgetView):
// `head` with a countdown to `countTo` after it ("Get off in 5 stops · 9 min": `countAfter`, the
// countdown in `headTime`'s place; else "Get off in 9 min"), `headTime`; the line (`long`,
// `headsign`) with the trip's arrival (`right`); while riding, `dropOff` in the headsign's place
// ("to Malden Center"; the arrival then on the third line); `note` (the transfer's spare); the
// connection (`then`, `thenText`, `nextWarn`, `thenState`): "then ● Bus 132 at 6:38pm", the time
// amber when tight, red when missed; "No connection after 6:31pm" red with `nextLate`; the
// compact island's `emoji` and `islandText` ("5 stops", "next", "here"; '' for the countdown).
const NO_CARD_FIELDS = {
  head: '', countTo: 0, countAfter: false, headTime: '', long: '', headsign: '', right: '', note: '', emoji: '', islandText: '',
  then: [], thenText: '', thenState: '', nextWarn: false, nextLate: false, dropOff: '',
};
function rideCardFields(ride, legs, phase, stops, outlook, eta, nowMs) {
  const t = ms => formatTime(ms, nowMs);
  const arrive = `arrive ${legs.some(l => l.every) ? '~' : ''}${t(eta)}`;
  const out = { ...NO_CARD_FIELDS };
  const line = (leg, long) => Object.assign(out, { long, headsign: leg.headsign ?? '', right: outlook?.none ? '' : arrive, emoji: modeEmoji(leg) });
  const gone = connectionNote(outlook, ride);
  switch (phase.kind) {
    case 'riding': {
      const leg = legs[phase.leg];
      const n = stops?.stops.length ?? 0;
      // While riding, the drop-off replaces the headsign (2026-11-06): "● Orange Line to Malden
      // Center", a flag stop "to 🚩 Malden Center"; the arrival goes to the card's third line.
      const drop = stops?.stops[n - 1];
      if (drop?.dropOff && drop.name) {
        line(leg, lineLabel(leg));
        Object.assign(out, { headsign: '', dropOff: `${flagStop(leg, 'alight') ? '🚩 ' : ''}${drop.name}` });
      } else line(leg, [lineLabel(leg), flagStop(leg, 'alight')].filter(Boolean).join(' · '));
      const cue = n ? getOffText(stops) : null;
      if (cue === 'Get off here') Object.assign(out, { head: cue, islandText: 'here' });
      else if (cue) Object.assign(out, { head: 'Get off next stop', countTo: Math.round(leg.arr / 1000), countAfter: true, islandText: 'next' });
      else if (n) Object.assign(out, { head: `Get off in ${stopCountText(n)}`, countTo: Math.round(leg.arr / 1000), countAfter: true, islandText: stopCountText(n) });
      else Object.assign(out, { head: 'Get off in', countTo: Math.round(leg.arr / 1000) });
      out.note = trainAlert(leg);
      if (outlook?.none) Object.assign(out, { thenText: `No connection after ${t(outlook.needed)}`, nextWarn: true, nextLate: true });
      else if (outlook) {
        const next = outlook.legs[outlook.leg];
        const at = legTime(next, next.dep, nowMs);
        const tight = !gone && outlook.margin < 2 * MIN;
        Object.assign(out, {
          then: [{ label: vehicleLabel(next) ?? '', color: next.color ?? '' }],
          // "then ● Bus 132 at 6:38pm": the time amber when tight, red when missed (`thenState`).
          thenText: `at ${at}`,
          thenState: gone ? 'missed' : tight ? 'tight' : '',
          nextWarn: !!gone || tight,
        });
      }
      break;
    }
    case 'transfer': {
      const leg = legs[phase.leg];
      if (outlook?.none) {
        Object.assign(out, { head: `No connection after ${t(outlook.needed)}`, note: 'Open the app for another way.' });
        break;
      }
      line(leg, withTrack(leg));
      Object.assign(out, { head: `${vehicleLabel(leg)} in`, countTo: Math.round(leg.dep / 1000), headTime: legTime(leg, leg.dep, nowMs) });
      if (gone) out.note = goneText(gone, nowMs);
      else if (outlook) out.note = outlook.margin < 2 * MIN ? 'tight' : `${formatCountdown(outlook.margin)} to spare`;
      else out.note = trainAlert(leg);
      break;
    }
    case 'walking':
      Object.assign(out, { head: 'Arrive in', countTo: Math.round(eta / 1000), headTime: t(eta), emoji: WALK_EMOJI });
      break;
    default:
      Object.assign(out, { head: 'Arrived', headTime: t(eta) });
  }
  return out;
}

// The leave card (Phase 3a): a reminder's Live Activity, started by the server's push when the
// bell is set (at the 10-min heads-up when set more than LEAVE_CARD_MAX_MIN ahead), in the ride
// card's layout. Its phases: 'early' ("Leave at 7:39am", no countdown) while the leave-by is more
// than LEAVE_CARD_EARLY_MIN away, 'leave' (the countdown) until the leave-by, 'now' until the last
// chance, 'departs' until the first vehicle leaves, then 'gone' (the card ends). The vehicle line
// (`sub`) gets the departure time from the leave-by on, and both late phases count down to it.
// `island` (the Dynamic Island's short text) marks a leave or walk card; `join` puts the countdown
// right after the title ("Leave in 9 minutes").
export const LEAVE_CARD_MIN = 10;
export const LEAVE_CARD_EARLY_MIN = 60; // before this: "Leave at 7:39am", no countdown
export const LEAVE_CARD_MAX_MIN = 8 * 60; // iOS ends a Live Activity after 8 h
export const leaveCardEarly = (leaveBy, nowMs) => leaveBy - nowMs > LEAVE_CARD_EARLY_MIN * MIN;
export function leavePhase(row, nowMs) {
  if (nowMs < row.leaveBy) return 'before';
  if (nowMs < row.lastChance) return 'now';
  if (nowMs < row.firstDep) return 'departs';
  return 'gone';
}
// The compact island's emoji past the leave-by, by mode: 🚌 bus (and the Silver Line), 🚇 subway,
// 🚊 light rail (the Green Line, the Mattapan Trolley), 🚆 commuter rail.
export function modeEmoji(leg) {
  const l = vehicleLabel(leg) ?? '';
  if (/^CR( |$)/.test(l)) return '🚆';
  if (/^(Red|Orange|Blue)\b/.test(l)) return '🚇';
  if (/^Green\b/.test(l) || l === 'Mattapan') return '🚊';
  return /^(Bus|Silver) /.test(l) ? '🚌' : '';
}
export const WALK_EMOJI = '🚶';
// The trip picker's marker for a trip's en-route state (2026-11-12): while a ride is under way,
// the ridden leg's mode emoji (the leg just left during a transfer, the last one on the final
// walk; ⛴ for a ferry, 🔔 without an emoji); 🔔 while belled; else ''.
export function tripMarker(state, walkAfter, nowMs) {
  if (state?.ride?.legs?.length) {
    const legs = state.ride.legs;
    const phase = ridePhase(state.ride, walkAfter, nowMs);
    if (phase.kind === 'done') return '';
    const leg = legs[phase.kind === 'riding' ? phase.leg : Math.min(phase.leg, legs.length) - 1];
    const e = modeEmoji(leg);
    if (e) return e;
    return /^Boat-/.test(leg.vehicleRoute ?? leg.route ?? '') ? '⛴' : '🔔';
  }
  return state?.bell ? '🔔' : '';
}

// The card's layout from 2026-10-29 (build 35; older builds read title / sub / next / island):
// `head` ("Leave in", "Departs in", "Did you get on?") with a live countdown to `countTo` (0: none),
// then `headTime` ("7:39am"); the line `long` "toward `headsign`" with `right` ("arrive 8:25am",
// "left 7:48am") at its end ('' long: no line); `note` below ("Moved (was 7:36am)", '' none); the
// compact island's `emoji` (🚶 to the leave-by, the vehicle's past it).
function leaveCardBase(row, nowMs) {
  const first = row.legs[0];
  return {
    phase: '', warn: false, late: false, color: first.color ?? '', label: islandLabel(first), title: '', until: 0, stops: -1,
    sub: lineToward(first), next: '', legs: cardLegs(row.legs),
    island: '', join: ' ',
    head: '', countTo: 0, headTime: '', long: withTrack(first), headsign: first.headsign ?? '', right: '', note: '', emoji: '',
    // The later legs (2026-10-31): "then ● Bus 132", as the medium widget.
    then: row.legs.slice(1).map(l => ({ label: vehicleLabel(l) ?? '', color: l.color ?? '' })), thenText: '',
  };
}
// A ride's arrival on the leave and walk cards: "~" only when a leg is a headway estimate.
const etaTime = (row, nowMs) => `${row.legs.some(l => l.every) ? '~' : ''}${formatTime(row.eta, nowMs)}`;
const withSoon = (out, nowMs) => Object.assign(out, { soon: out.until > 0 && out.until * 1000 - nowMs <= LIVE_SOON_MS });
// The new layout's fields to the leave-by ("Leave in 28 min · 7:39am"), and past it ("Departs in
// 7 min · 7:48am").
const leaveHead = (row, nowMs, was) => ({
  head: 'Leave in', countTo: Math.round(row.leaveBy / 1000), headTime: formatTime(row.leaveBy, nowMs), right: `arrive ${etaTime(row, nowMs)}`,
  note: was == null ? trainAlert(row.legs[0]) : `Moved (was ${formatTime(was, nowMs)})`, emoji: WALK_EMOJI,
});
const departsHead = (row, nowMs) => ({
  head: 'Departs in', countTo: Math.round(row.firstDep / 1000), headTime: legTime(row.legs[0], row.firstDep, nowMs),
  right: `arrive ${etaTime(row, nowMs)}`, emoji: modeEmoji(row.legs[0]), note: trainAlert(row.legs[0]),
});
// `was`: the leave-by last notified before it moved (amber until the next change). `warn`: amber
// (moved, past the leave-by); `late` (the build after 54): red, past the last chance ('departs').
// 'gone' keeps `warn` for older builds; the build after 54 shows it muted by phase.
export const leaveActivityState = (...args) => fitCard(leaveCardState(...args));
function leaveCardState(row, nowMs, { was = null } = {}) {
  const t = ms => formatTime(ms, nowMs);
  const sec = ms => Math.round(ms / 1000);
  const out = leaveCardBase(row, nowMs);
  switch (leavePhase(row, nowMs)) {
    case 'before':
      if (leaveCardEarly(row.leaveBy, nowMs)) {
        Object.assign(out, {
          phase: 'early', title: `Leave at ${t(row.leaveBy)}`, until: 0, warn: was != null, island: `Leave ${t(row.leaveBy)}`,
          next: was == null ? `Arrive ${etaTime(row, nowMs)}` : `Moved (was ${t(was)}) · arrive ${etaTime(row, nowMs)}`,
          ...leaveHead(row, nowMs, was),
        });
        break;
      }
      Object.assign(out, {
        phase: 'leave', title: 'Leave in', until: sec(row.leaveBy), warn: was != null, island: 'Leave',
        next: was == null ? `Leave by ${t(row.leaveBy)} · arrive ${etaTime(row, nowMs)}` : `Leave by ${t(row.leaveBy)} (was ${t(was)})`,
        ...leaveHead(row, nowMs, was),
      });
      break;
    // Past the leave-by: the vehicle's departure, counted down to (CLAUDE.md "UI rules"); "Leave
    // now" only in older builds' fields.
    case 'now':
      Object.assign(out, {
        phase: 'now', title: 'Leave now · departs in', until: sec(row.firstDep), warn: true, island: 'Leave now',
        sub: firstVehicleLine(row, nowMs), next: `Arrive ${etaTime(row, nowMs)}`, ...departsHead(row, nowMs),
      });
      break;
    case 'departs':
      Object.assign(out, { phase: 'departs', title: 'Departs in', until: sec(row.firstDep), warn: true, late: true, island: 'Departs', sub: firstVehicleLine(row, nowMs), next: `Arrive ${etaTime(row, nowMs)}`, ...departsHead(row, nowMs) });
      break;
    default: {
      const first = row.legs[0];
      const title = `Missed · left ${legTime(first, first.dep, nowMs)}`;
      Object.assign(out, { phase: 'gone', title, warn: true, join: ' · ', head: title });
    }
  }
  return withSoon(out, nowMs);
}
// "Ride cancelled" on the leave card (its last content, or neutral defaults).
export function leaveCancelledState(last, line = 'Open the app for the next one.') {
  const base = last ?? { color: '', label: '', stops: -1, legs: [] };
  return {
    ...base, phase: 'cancelled', title: 'Ride cancelled', sub: '', next: line, until: 0, warn: false, late: false, nextLate: false, soon: false, island: '', join: ' · ',
    head: 'Ride cancelled', countTo: 0, headTime: '', long: '', headsign: '', right: '', note: line, emoji: '',
  };
}
// The walk card: the leave card after "Leaving now" / "At the stop" (`enRoute`), updated by the
// app until boarding. `row`: the en-route row headed for.
export const walkActivityState = (...args) => fitCard(walkCardState(...args));
function walkCardState(row, enRoute, nowMs) {
  const t = ms => formatTime(ms, nowMs);
  const first = row.legs[0];
  const out = leaveCardBase(row, nowMs);
  // Late from the unrounded difference; spare time rounds down, lateness up.
  const diff = row.firstDep - enRoute.atStop;
  const late = diff < 0;
  const margin = late ? `${Math.ceil(-diff / MIN)} min late` : `${Math.floor(diff / MIN)} min to spare`;
  const sub = enRoute.kind === 'leaving' ? `At the stop ~${t(enRoute.atStop)} · ${margin}` : `At the stop since ${t(enRoute.atStop)} · ${margin}`;
  Object.assign(out, {
    phase: 'walk', title: `${vehicleLabel(first)} in`, until: Math.round(row.firstDep / 1000), warn: late, late, island: 'Departs', sub, next: `Arrive ${etaTime(row, nowMs)}`,
    ...departsHead(row, nowMs), note: sub,
  });
  return withSoon(out, nowMs);
}
// The leave (or walk) card at the departure of a belled ride: the boarding question, until it's
// answered or ASK_MINUTES pass. `row`: { legs, firstDep } is enough.
export const askActivityState = (...args) => fitCard(askCardState(...args));
function askCardState(row, nowMs) {
  const first = row.legs[0];
  return Object.assign(leaveCardBase(row, nowMs), {
    phase: 'ask', title: 'Did you get on?', sub: `${lineToward(first)} left at ${legTime(first, first.dep, nowMs)}`,
    next: 'Tap to answer', island: 'Got on?', soon: false, head: 'Did you get on?', headTime: `left ${legTime(first, first.dep, nowMs)}`,
    ...(row.eta != null && { right: `arrive ${etaTime(row, nowMs)}` }),
    // The asked departure (Unix seconds) for the card's Yes / Missed it links (askAnswerMatches).
    askDep: Math.round(row.firstDep / 1000),
  });
}
// Whether this check starts the leave card: a push-to-start token, no card yet, the leave-by ahead.
// Set within LEAVE_CARD_MAX_MIN of the leave-by: at once (the first check after the bell). Set
// further ahead (iOS would end it before the ride): at the 10-min heads-up, as before.
export function leaveCardStarts(rem, step, nowMs) {
  if (!rem.startToken || rem.card || !(step.leaveBy > nowMs) || !['headsUp', 'wait'].includes(step.action)) return false;
  if (step.leaveBy - (rem.createdAt ?? nowMs) <= LEAVE_CARD_MAX_MIN * MIN) return true;
  return !step.headsUps.includes(LEAVE_CARD_MIN);
}
// The leave card's start alert: early, "Leave at 7:39am · Home to office"; else the heads-up's text.
// Past the leave-by (a late bell): "Departs in 8 min · Office → Home", the departure counted down to.
export function leaveStartText(tripName, row, nowMs) {
  if (nowMs >= row.leaveBy) return { title: `Departs in ${formatCountdown(row.firstDep - nowMs)} · ${tripName}`, body: firstVehicleLine(row, nowMs) };
  return leaveCardEarly(row.leaveBy, nowMs)
    ? { title: `Leave at ${formatTime(row.leaveBy, nowMs)} · ${tripName}`, body: firstVehicleLine(row, nowMs) }
    : reminderText('headsUp', tripName, row, nowMs);
}

// ---------- the iOS app's widget (Home Screen and Lock Screen: the next leave-bys) ----------

// The trip the main screen shows: the one-off (the last trip; `oneOffAt` set) while it exists,
// unless another trip was picked by hand since; else pickTrip. The widget (on the server) uses it
// without a location fix.
export function shownTrip(nowMs, cfg, oneOffAt, override, lastUsed, located = -1) {
  const one = oneOffAt != null && cfg.trips.length ? cfg.trips.length - 1 : -1;
  if (one >= 0 && !(override && override.setAt >= oneOffAt && override.id !== cfg.trips[one].id && tripIndex(cfg.trips, override.id) >= 0)) return one;
  return pickTrip(nowMs, cfg, override, lastUsed, located);
}

// The widget's request (`POST /api/widget`; the app writes it to the shared keychain): the trips as on
// the main screen (the one-off last), the stop slack and the trip choice's inputs, and the ride
// state the widget follows (`state`, widgetState; null: leave times).
// `dropped`: the first vehicles known cancelled, by trip id ({ [ref]: droppedList }), when there are any.
export function widgetRequest(cfg, oneOffAt, override, lastUsed, state = null, dropped = {}) {
  const lists = Object.entries(dropped).filter(([ref, l]) => l.length && cfg?.trips?.some(t => t.id === ref));
  return {
    trips: cfg?.trips ?? [], stopSlackMinutes: cfg ? stopSlackMinutes(cfg) : DEFAULT_STOP_SLACK_MINUTES,
    oneOffAt: oneOffAt ?? null, override: override ?? null, lastUsed: typeof lastUsed === 'string' ? lastUsed : null, state,
    ...(lists.length && { dropped: Object.fromEntries(lists) }),
  };
}

// The leg fields the widget's server needs to name and time a ride's legs. Times to the minute:
// the server refreshes them by trip id, and the request (rewritten when it changes, reloading the
// widget) shouldn't change with every poll.
const WIDGET_LEG_KEYS = ['route', 'label', 'routeLabels', 'vehicleRoute', 'color', 'headsign', 'tripId', 'dep', 'arr', 'source', 'arrSource', 'every', 'picked', 'off', 'at', 'cancelled', 'skipped', 'rode'];
const widgetLegs = legs => legs.map(l => Object.fromEntries(WIDGET_LEG_KEYS.filter(k => l[k] != null).map(k => [k, k === 'dep' || k === 'arr' || k === 'off' ? toMinute(l[k]) : l[k]])));

// The one en-route state the widget follows (2026-10-31; KEY_EN_ROUTE's { [tripRef]: state }): a
// ride first, then the boarding question, "Leaving now" / "At the stop", the bell. Null: none
// (leave times). Only what the server needs: `trip` (its id), `kind`, `at`, `atStop`,
// `pinned`, `target` ({ key, legs }), `asking`, `ride` ({ legs, boardedAt, missed }).
// With `nowMs`, states that are over by the clock come last, so a finished ride doesn't hide a
// live bell.
export function widgetState(all, trips, nowMs = null) {
  const live = Object.entries(all ?? {}).filter(([ref, s]) => s && tripIndex(trips, ref) >= 0);
  const over = ([ref, s]) => nowMs != null && !enRouteActive(enRouteByClock(s, nowMs), tripShape(trips[tripIndex(trips, ref)]).walkAfter, nowMs);
  const [ref, s] = live.sort((x, y) => (over(x) - over(y)) || (followRank(x[1]) - followRank(y[1])))[0] ?? [];
  return s ? followState(ref, s) : null;
}
const followRank = s => (s.ride ? 0 : s.asking ? 1 : s.kind !== 'track' ? 2 : s.bell ? 3 : 4);
// The server follows this very ride (`alert.sync`, from the last POST or PUT, has its vehicles): its
// record is then the ride's plan for every surface.
export const rideTold = s => !!(s?.ride && s.alert?.id && s.alert.sync?.startsWith(`${syncLegs(s.ride)}|`));
// A followed state's signature: `since` moves on with each look and isn't worth a write of its own.
export const stateSig = x => JSON.stringify(x, (k, v) => (k === 'since' ? undefined : v));
// One trip's en-route state in the widget's request shape (widgetState; the app's share sends the
// same shape), or null when there is nothing to follow (no target to the bell).
export function followState(ref, s) {
  if (!s || followRank(s) === 4 || (followRank(s) === 3 && !s.target)) return null;
  const out = { trip: ref, kind: s.kind, at: s.at, atStop: s.atStop ?? null, pinned: !!s.pinned };
  if (s.target) out.target = { key: s.target.key, legs: widgetLegs(s.target.legs) };
  if (s.asking) out.asking = { dep: s.asking.dep };
  if (s.ride) out.ride = rideBody({ ...s.ride, legs: widgetLegs(s.ride.legs) });
  if (rideTold(s)) out.rideId = s.alert.id;
  if (s.bell && !s.ride && s.bellId) out.bellId = s.bellId;
  return out;
}
// The app's ride as the server followed it (GET /rides/:id): its legs and notes, or the app's own
// when it isn't the same ride. Alerts are shown only, never kept.
export function adoptRide(ride, server) {
  if (server?.boardedAt !== ride.boardedAt || server.legs?.length !== ride.legs.length) return ride;
  return rideBody({ ...server, legs: server.legs.map(({ alerts: _, ...l }) => l) });
}
// A ride as requests carry it.
export const rideBody = ({ legs, boardedAt, missed, cancelled, since }) => ({ legs, boardedAt, ...(missed && { missed }), ...(cancelled && { cancelled }), ...(since && { since }) });
export function widgetStateError(st, trips) {
  const trip = typeof st.trip === 'string' ? trips[tripIndex(trips, st.trip)] : null;
  if (!trip) return 'state.trip is invalid';
  if (!['track', 'leaving', 'stop'].includes(st.kind) || !Number.isFinite(st.at)) return 'state is invalid';
  const n = tripShape(trip).transit.length;
  const legsOk = legs => Array.isArray(legs) && legs.length === n && legs.every(l => typeof l?.tripId === 'string' && Number.isFinite(l.dep) && Number.isFinite(l.arr) && (l.at == null || !legAtError(l.at)));
  if (st.target != null && !(typeof st.target.key === 'string' && legsOk(st.target.legs))) return 'state.target is invalid';
  if (st.asking != null && !(st.target && Number.isFinite(st.asking.dep))) return 'state.asking is invalid';
  if (st.ride != null && !(legsOk(st.ride.legs) && Number.isFinite(st.ride.boardedAt) && !rideNotesError(st.ride, n))) return 'state.ride is invalid';
  if (!st.ride && !st.target) return 'state is invalid';
  for (const k of ['rideId', 'bellId']) if (st[k] != null && !/^[\w-]{1,64}$/.test(st[k])) return `state.${k} is invalid`;
  return null;
}
// The request's error message, or null.
export function widgetRequestError(b) {
  if (!Array.isArray(b?.trips) || b.trips.length > 50) return 'trips is invalid';
  if (b.trips.length && validateConfig({ trips: b.trips }, { requireIds: true }).length) return 'trips is invalid';
  if (!(Number.isFinite(b.stopSlackMinutes) && b.stopSlackMinutes >= 0 && b.stopSlackMinutes <= 60)) return 'stopSlackMinutes is invalid';
  if (b.oneOffAt != null && !Number.isFinite(b.oneOffAt)) return 'oneOffAt is invalid';
  if (b.override != null && !(typeof b.override.id === 'string' && Number.isFinite(b.override.setAt))) return 'override is invalid';
  if (b.lastUsed != null && typeof b.lastUsed !== 'string') return 'lastUsed is invalid';
  if (b.dropped != null && !(typeof b.dropped === 'object' && !Array.isArray(b.dropped) && Object.keys(b.dropped).length <= 50 && Object.values(b.dropped).every(validDropped))) return 'dropped is invalid';
  if (b.state != null) return typeof b.state === 'object' ? widgetStateError(b.state, b.trips) : 'state is invalid';
  return null;
}

// What the widget follows now from the request's state, as the app would see it (advanceEnRoute,
// enRouteActive): { kind: 'ride', ride } (boarded, until 5 min after the arrival), { kind: 'ask',
// row } (the bell's ride left without "Leaving now" / "At the stop" in time; ASK_MINUTES),
// { kind: 'walk', row, enRoute } (to the departure; 30 min after the tap), { kind: 'bell', row }
// (the belled row's leave-by), or null: leave times. `rows`: the trip's rows now, missed ones too
// (the target is found by its key; departed, it falls back to the saved legs).
// The arrival at the destination: the last leg's arrival and the walk after it.
export const legsEta = (legs, walkAfter) => legs[legs.length - 1].arr + walkAfter * MIN;

// The not-yet-boarded state's target as it stands now (widgetFollow, shareFollow): its row from
// `rows` with the app's stop shares (the server's rows have none; null once the schedules drop
// it), its legs, departure (the question's, while asking) and arrival.
function followTarget(st, rows, walkAfter) {
  const t = st.target;
  const own = t.legs.map(l => l.at ?? null);
  const found = rows.find(r => r.key === t.key);
  const row = found ? { ...found, legs: withStopShares(found.legs, own) } : null;
  const legs = row?.legs ?? t.legs;
  return { row, legs, dep: st.asking?.dep ?? row?.firstDep ?? legs[0].dep, eta: legsEta(legs, walkAfter) };
}

export function widgetFollow(st, rows, walkAfter, nowMs) {
  if (!st) return null;
  if (st.ride) return { kind: 'ride', ride: st.ride }; // over or not: judged once planned (planRide)
  const { row, legs, dep, eta } = followTarget(st, rows, walkAfter);
  const ask = () => (nowMs < dep + ASK_MINUTES * MIN ? { kind: 'ask', row: { legs, firstDep: dep, eta } } : null);
  if (st.asking) return ask();
  if (st.kind === 'track') {
    if (nowMs >= dep) return ask();
    return row ? { kind: 'bell', row } : null;
  }
  if (nowMs >= dep) {
    if (st.atStop <= dep) return { kind: 'ride', ride: { legs, boardedAt: dep } };
    return st.pinned ? ask() : null;
  }
  if (!st.pinned && nowMs >= st.at + 30 * MIN) return null;
  return { kind: 'walk', row: row ?? { legs, firstDep: dep, eta }, enRoute: st };
}

// ---------- share my ride (DESIGN.md "Share my ride") ----------

// A live, read-only page follows one ride for anyone with its link. The app keeps the share's
// state in step with its own (followState); the server times it as the widget's (widgetFollowing)
// and the page words it here (shareView).
export const SHARE_AFTER_MIN = 30; // the link works this long after the arrival
export const SHARE_RESUME_MS = 60_000; // an ended share an Undo may revive; the page keeps polling that long
export const SHARE_NAME_MAX = 40;
// Text of up to SHARE_NAME_MAX characters without control characters; the joiner and tag characters
// of emoji sequences (a family, a flag) are fine.
export const shareNameOk = name => name.length <= SHARE_NAME_MAX && !/\p{C}/u.test(name.replace(/[\u200d\u{e0020}-\u{e007f}]/gu, ''));

// What a share keeps of a trip: its id and legs, never the name (a one-off's is "243 Condor St → …")
// or the points and windows. Allowlisted, so a new trip field stays private until listed here.
const SHARE_LEG_KEYS = ['kind', 'minutes', 'route', 'also', 'routeLabels', 'direction_id', 'stop', 'alight', 'label', 'color'];
export function shareTrip(trip) {
  return {
    id: trip.id, name: 'Shared ride', ...(trip.timingLeg != null && { timingLeg: trip.timingLeg }),
    legs: trip.legs.map(l => Object.fromEntries(SHARE_LEG_KEYS.filter(k => l[k] !== undefined).map(k => [k, l[k]]))),
  };
}

// A create or update body's error message, or null: `trip`, `state` (widgetState's shape, with the
// bell or a ride: no sharing without the bell), `name`, `slack`, `secret`.
// An update (`trip`: the share's stored trip) may leave out any field; a new `trip` replaces it.
export function shareRequestError(b, { trip = null } = {}) {
  if (!b || typeof b !== 'object') return 'body is invalid';
  const update = !!trip;
  if (b.trip != null || !update) {
    if (!b.trip || validateConfig({ trips: [b.trip] }, { requireIds: true }).length) return 'trip is invalid';
    trip = b.trip;
  }
  if (b.state != null || !update) {
    if (!b.state || typeof b.state !== 'object') return 'state is invalid';
    const err = widgetStateError(b.state, [trip]);
    if (err) return err;
    if (!b.state.ride && !b.state.pinned) return 'state is not belled';
  }
  if (b.name != null && !(typeof b.name === 'string' && shareNameOk(b.name.trim()))) return 'name is invalid';
  if (b.slack != null && !(Number.isFinite(b.slack) && b.slack >= 0 && b.slack <= 60)) return 'slack is invalid';
  if (b.secret != null && !(typeof b.secret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(b.secret))) return 'secret is invalid';
  return null;
}

// What the share follows now, as widgetFollow does for the widget, with the share's rules:
// { kind: 'ride', ride, unconfirmed? } (boarded, or assumed boarded once the departure passes
// unanswered: the page says "not confirmed" until the app says so, however long ago), { kind:
// 'walk', row, enRoute }, or { kind: 'bell', row }. The end (SHARE_AFTER_MIN after the arrival) is
// the server's to time, from the ride as tracked: a late train keeps the link. `rows`: the trip's rows now, missed ones too. `fallback` ({ walkBefore, slack }):
// a row the schedules no longer list is rebuilt from the saved legs.
export function shareFollow(st, rows, walkAfter, nowMs, { walkBefore = 0, slack = 0 } = {}) {
  if (st.ride) return { kind: 'ride', ride: st.ride };
  const { row: found, legs, dep, eta } = followTarget(st, rows, walkAfter);
  const row = found ?? { key: st.target.key, legs, firstDep: dep, eta, leaveBy: leaveByAt(dep, walkBefore, slack), lastChance: dep - walkBefore * MIN };
  const boarded = unconfirmed => ({ kind: 'ride', ride: { legs, boardedAt: dep }, ...(unconfirmed && { unconfirmed: true }) });
  if (st.asking) return boarded(true);
  if (st.kind === 'track') return nowMs >= dep ? boarded(true) : { kind: 'bell', row };
  if (nowMs >= dep) return boarded(!(st.atStop <= dep));
  return { kind: 'walk', row, enRoute: st };
}

// The page's title (and the link preview's, before an answer): "Lucas shared a ride".
export const shareTitle = name => (name ? `${name} shared a ride` : 'Shared ride');

// What the page says once the share has ended: "Missed Bus 132 7:36am" (`end`: { reason, vehicle,
// dep }), else "This ride has ended".
export function shareEndText(end, nowMs) {
  if (end?.reason === 'cancelled') return 'This ride was cancelled';
  return end?.reason === 'missed' && end.vehicle && Number.isFinite(end.dep) ? `Missed ${end.vehicle} ${formatTime(end.dep, nowMs)}` : 'This ride has ended';
}

// The page's words, colors and timeline from the server's answer (`GET /api/shares/:id`) at `nowMs`,
// redrawn every second. Live: { title, live, color, headline, phase, note, steps, ridePhase,
// footer, ogTitle, ogDescription }; ended: { title, live: false, text, ogTitle, ogDescription }.
// Colors, as the app's cards: 'green', 'amber' (at risk, catchable), 'red' (too late), 'text'
// (arrived).
export function shareView(answer, nowMs) {
  const title = shareTitle(answer.name);
  const who = answer.name || 'Shared ride';
  if (answer.status !== 'live') {
    const text = shareEndText(answer.end, nowMs);
    return { title, live: false, text, ogTitle: title, ogDescription: text };
  }
  const { trip, follow, walkAfter, slack = 0 } = answer;
  const names = new Map(answer.names ?? []);
  const { transit } = tripShape(trip);
  const name = i => names.get(transit[i]?.stop) ?? null;
  const dropName = i => names.get(transit[i]?.alight) ?? null;
  const ride = follow.kind === 'ride' ? follow.ride : null;
  const row = ride ? { legs: ride.legs, eta: legsEta(ride.legs, walkAfter), enRoute: true } : { ...follow.row, enRoute: follow.kind === 'walk' };
  const eta = row.eta;
  const phase = ride ? ridePhase(ride, walkAfter, nowMs) : null;
  const first = row.legs[0];
  const arrived = nowMs >= eta;
  // A ride that can't be finished has no arrival to promise: "No connection after 7:31am" in the
  // transfer and past the old ETA.
  const broken = ride ? rideBroken(ride) : null;
  const skipped = broken?.kind === 'skipped';
  const stuck = broken && (arrived || !!stuckRide(ride, phase, follow.outlook));
  // A broken ride's link ends at its old ETA, not SHARE_AFTER_MIN after an arrival.
  const updated = `Updated ${formatTime(answer.at, nowMs)}`;
  if (stuck) {
    const { transfers } = tripShape(trip);
    const headline = skipped ? skippedText(ride.legs[broken.leg])
      : `No connection after ${formatTime(follow.outlook?.needed ?? ride.legs[broken.leg - 1].arr + (transfers[broken.leg - 1] ?? 0) * MIN, nowMs)}`;
    const steps = timelineSteps({ ...row, stuck: broken }, trip, 0, nowMs, names, answer.counts ?? []);
    return {
      title, live: true, color: 'red', ridePhase: phase, headline, phase: '', note: '', steps,
      footer: updated,
      ogTitle: title, ogDescription: headline,
    };
  }
  let text = '';
  let color = 'green';
  if (follow.kind === 'bell') {
    text = `Leaves at ${formatTime(row.leaveBy, nowMs)} for ${vehicleLabel(first)} at ${legTime(first, first.dep, nowMs)}`;
    const st = countdownState(nowMs, row.leaveBy, row.lastChance ?? row.firstDep, row.firstDep);
    color = st === 'green' || st === 'none' ? 'green' : st === 'amber' || st === 'hurry' ? 'amber' : 'red';
  } else if (follow.kind === 'walk') {
    const stop = name(0);
    text = `Walking ${stop ? `to ${stop} ` : ''}for ${vehicleLabel(first)} at ${legTime(first, first.dep, nowMs)}`;
    if (walkActivityState(row, follow.enRoute, nowMs).late) color = 'red';
  } else {
    const leg = ride.legs[phase.leg];
    const o = outlookText(follow.outlook, ride, nowMs, { transfer: phase.kind === 'transfer' });
    if (o?.late) color = 'red'; else if (o?.warn) color = 'amber';
    if (phase.kind === 'riding') {
      const n = follow.stopsLeg === phase.leg ? follow.stops?.stops?.length ?? 0 : 0; // the stops are for the leg ridden at the reload
      const to = dropName(phase.leg);
      text = `On ${vehicleLabel(leg)} · ${n ? stopCountText(n) : formatCountdown(leg.arr - nowMs)}${to ? ` to ${to}` : ''}`;
    } else if (phase.kind === 'transfer') {
      const at = dropName(phase.leg - 1);
      text = `Changing${at ? ` at ${at}` : ''} for ${vehicleLabel(leg)} at ${legTime(leg, leg.dep, nowMs)}`;
    } else {
      const from = dropName(transit.length - 1);
      text = `Walking${from ? ` from ${from}` : ''}`;
    }
  }
  if (arrived) color = 'text';
  const steps = timelineSteps(row, trip, follow.kind === 'bell' ? slack : 0, nowMs, names, answer.counts ?? []);
  steps[steps.length - 1] = { ...steps[steps.length - 1], time: null }; // the headline has the arrival
  const arrive = formatTime(eta, nowMs);
  return {
    title, live: true, color, ridePhase: phase,
    headline: arrived ? `Arrived ${arrive}` : `Arrives in ${formatCountdown(eta - nowMs)} · ${arrive}`,
    phase: arrived ? '' : text, note: follow.unconfirmed && !arrived ? 'not confirmed' : '', steps,
    footer: broken ? updated : `${updated} · the link ends ${SHARE_AFTER_MIN} min after arrival`,
    ogTitle: `${who} · arrives ${arrive}`, ogDescription: 'Live on T-Minus',
  };
}

// The timing leg from schedules alone (as the page does, without its hysteresis).
export function scheduleTimingLeg(trip, scheduleDocs) {
  const { transit } = tripShape(trip);
  return pickTimingLeg(transit.map((l, i) => averageHeadway(legVehicles(mergeTrips(null, scheduleDocs?.[i]), l))), null, trip.timingLeg);
}

export const WIDGET_ROWS = 6; // rows the server times
export const WIDGET_HORIZON_MIN = 120; // entries this far ahead; past them: "Open T-Minus"
export const WIDGET_REFRESH_MIN = 10; // the reload asked of iOS (sooner at the next leave-by)
export const WIDGET_RIDE_REFRESH_MIN = 5; // while following a ride (at each stop for the last 3)

// The large widget's trip timeline (2026-11-13): the app's timeline (timelineSteps) flattened to
// text rows, without the Leave node (the headline has the leave-by). Rows: { kind: 'walk', text,
// walking }, { kind: 'stop', name, time, color, bar: 'start' | 'end' } (a leg's boarding stop and
// drop-off; "—" unknown), { kind: 'ride', text, toward, color, source }, { kind: 'end', name:
// 'Arrive', time }. `source` (2026-11-17; with a timed leg): the app's badge, sourceText ("live",
// "scheduled", "every 6 min"). Times carry no weekday. `legs`: each leg's row indices ({ from, ride, to }).
export function widgetTimeline(row, trip, slackMinutes, names = new Map(), stopCounts = [], { enRoute = false } = {}) {
  const rows = [];
  const legs = [];
  for (const s of timelineSteps({ ...row, enRoute }, trip, slackMinutes, 0, names, stopCounts)) {
    if (s.kind === 'end') { rows.push({ kind: 'end', name: 'Arrive', time: s.time == null ? '' : `${s.approx ? '~' : ''}${formatTime(s.time)}` }); continue; }
    if (s.kind === 'walk') { rows.push({ kind: 'walk', text: s.text, walking: !!s.walking }); continue; }
    const color = s.leg.color ?? '';
    const stop = (name, ms, at, bar) => {
      const flag = name ? flagStop(s.leg, at) : '';
      return { kind: 'stop', name: `${name ?? '—'}${flag ? ` · ${flag}` : ''}`, time: ms == null ? '' : legTime(s.leg, ms), color, bar };
    };
    const from = rows.push(stop(s.from, s.leg.dep, 'board', 'start')) - 1;
    const ride = rows.push({ kind: 'ride', text: rideLine(s), toward: toward(s.leg), color, ...(s.leg.source && { source: sourceText(s.leg) }) }) - 1;
    const to = rows.push(stop(s.to, s.leg.arr, 'alight', 'end')) - 1;
    legs.push({ from, ride, to });
  }
  return { rows, legs };
}

// Which of the timeline's rows are done (dimmed: the first `done`), current (bold: the next
// `current`) and which one shows no time (`hide`: the moment the headline names), as the app's
// ride card (renderTimeline): `kind` 'leave' (every time shown) / 'departs' / 'walk' / 'ask' (the
// boarding stop's time hidden), none done; else a ridePhase. `stops` (riding, rideStops for that leg, the
// ones still ahead): `along`, the stops left on the ridden leg's bar ({ name, time } or { more:
// "… 3 more" }; shownStops, the drop-off left out: its own row) and the vehicle ('board': on the
// boarding node, 'gap': just above the next stop, '': at the drop-off). Null: no timeline.
export function widgetTimelineMarks(tl, kind, phase = null, stops = null, boarding = false) {
  if (!tl?.legs.length) return null;
  if (kind !== 'ride') return { done: 0, current: 0, hide: kind === 'leave' ? -1 : tl.legs[0].from };
  const p = phase.leg;
  if (phase.kind === 'riding') {
    const L = tl.legs[p];
    const marks = { done: L.ride, current: 2, hide: L.to };
    if (stops) {
      const shown = shownStops(stops.stops).filter(s => !s.dropOff)
        .map(s => (s.more ? { more: `… ${s.more} more` } : { name: s.name ?? '—', time: s.time == null ? '' : formatTime(s.time) }));
      const veh = boarding ? 'board' : stops.vehicle?.atDropOff ? '' : 'gap';
      marks.along = { after: L.ride, veh, stops: shown };
    }
    return marks;
  }
  if (phase.kind === 'transfer') {
    const from = tl.legs[p].from;
    return { done: from - 1, current: 2, hide: from };
  }
  if (phase.kind === 'walking') {
    const n = tl.rows.length;
    const last = tl.rows[n - 2]?.kind === 'walk' ? n - 2 : n - 1;
    return { done: last, current: n - last, hide: n - 1 };
  }
  return null;
}

// The widget's timeline from the shown trip's rows (upcoming; next-day ones marked `nextDay`).
// `rows`: one line per row, its leave-by time. `entries`: what each size shows from `at` (Unix
// seconds) on, `row` its row (-1: none); the countdowns ("in 9 min", rounded down like the page's)
// change by entry, one a minute. Per row: "Leave 7:42am" (with "in 9 min" from
// LEAVE_CARD_EARLY_MIN before), then "Departs in" until the departure (no "Leave now": the leave
// card's wording; the app row and the push keep it), then the next row. Times follow CLAUDE.md
// "UI rules": the leave-by, then from the leave-by on the departure (`line` "Bus 132 → Malden at
// 7:48am", `rowTime` the first row's time, amber; red with `late` past the last chance), counted
// down to. `head`: the countdown ("Leave
// in 9 min", "Leave in 1h 06m" an hour+ out, "Departs in 4 min"), `headTime` the time beside it
// ("12:17am" the leave-by, "12:20am" the departure past it; '' with no row). Times carry no
// weekday ("Leave 5:57am" late at night, "arrive 12:08am"). Per row `long` ("Orange Line"),
// `headsign` ("Forest Hills"), `then` (the later legs in short form with their colors: "then ●
// Bus 132"), `arrive`.
// `follow` (widgetFollow; 2026-10-31): the ride the app follows instead, in the cards' words
// (widgetFollowView). `end`: past it the widget shows "Open T-Minus" (null: never); `refresh`:
// when to ask again (also at each leave-by and last chance, so the late phases get fresh times).
// `tripName` null: no trips.
// `large` (the large size's "Trip timeline" and followed states, 2026-11-13; null: the answer
// above, unchanged): { trip, slack, names, counts }. The rows its entries show carry the trip's
// timeline (widgetTimeline: per row `timeline`, a followed state's `view.timeline`), and entries
// `tl` (widgetTimelineMarks). `counts`: stops per leg of the shown ride (the first row's).
// 2026-11-17: large answers also carry `updated` (the answer's time, "8:20am"), and with `next`
// (widgetNextRide; followed states) the bell's leave and departs entries and the walk's carry
// it as `nextRide` ("Next: leave 11:16am", "Last ride today").
export function widgetView(tripName, rows, nowMs, follow = null, large = null) {
  const view = follow && follow.kind !== 'bell' ? widgetFollowView(tripName, follow, nowMs, large) : widgetLeaveView(tripName, rows, nowMs, follow, large);
  if (large) view.updated = formatTime(nowMs);
  return view;
}

// widgetView's leave times (the bell's ride: `follow`).
function widgetLeaveView(tripName, rows, nowMs, follow, large) {
  if (follow) rows = [follow.row];
  const tls = [];
  const tlOf = i => (tls[i] ??= widgetTimeline(rows[i], large.trip, large.slack, large.names, i === 0 ? large.counts ?? [] : []));
  const sec = ms => Math.round(ms / 1000);
  const t = ms => formatTime(ms); // no weekday: the widget's rides are its next ones
  const horizon = nowMs + WIDGET_HORIZON_MIN * MIN;
  const deps = rows.map(r => legTime(r.legs[0], r.firstDep));
  const lines = rows.map((r, i) => {
    const first = r.legs[0];
    const approx = r.legs.some(l => l.every) ? '~' : '';
    return {
      time: t(r.leaveBy), vehicle: vehicleLabel(first) ?? '', short: vehicleLabel(first), color: first.color ?? '', label: islandLabel(first),
      line: vehicleArrow(first), long: withTrack(first), headsign: first.headsign ?? '', arrive: `arrive ${approx}${t(r.eta)}`, arriveTitle: `Arrive ${approx}${t(r.eta)}`,
      then: r.legs.slice(1).map(l => ({ label: vehicleLabel(l) ?? '', color: l.color ?? '' })),
    };
  });
  const view = { name: tripName ?? '', rows: lines, entries: [], end: null, refresh: sec(nowMs + WIDGET_REFRESH_MIN * MIN) };
  // The belled ride's legs bar (2026-11-13), once for the answer; its entries say `bar`.
  if (follow) view.legs = cardLegs(follow.row.legs);
  const empty = (title, next = '') => ({ row: -1, title, count: '', headTime: '', warn: false, late: false, next });
  if (tripName == null) { view.entries.push({ at: sec(nowMs), ...empty('Plan a trip in T-Minus') }); return view; }
  const add = (at, i, e) => view.entries.push({ at: Math.floor(Math.max(at, nowMs) / 1000), row: i, warn: false, late: false, ...e });
  // One entry a minute from `from` until `until`, counting down to `to`.
  const countdown = (from, until, to, i, make) => {
    for (let at = from; at < until && at < horizon;) {
      const n = Math.floor((to - at) / MIN);
      make && add(at, i, make(`in ${formatCountdown(to - at)}`));
      at = to - n * MIN + 1000; // a second after it drops (the widget's times are whole seconds)
    }
  };
  let start = nowMs;
  let end = null;
  rows.forEach((r, i) => {
    if (start >= horizon) return;
    const L = lines[i];
    const leave = `Leave ${t(r.leaveBy)}`;
    const past = { warn: true, next: L.arriveTitle, line: `${L.line} at ${deps[i]}`, rowTime: deps[i] };
    const countFrom = r.leaveBy - LEAVE_CARD_EARLY_MIN * MIN + 1000; // from "in 59 min"
    // The large size: every time shown until the leave-by, then the boarding stop's hidden.
    const tl = kind => large && { tl: widgetTimelineMarks(tlOf(i), kind) };
    if (r.nextDay && start < countFrom) add(start, i, { ...empty('No more today', `First ${formatTime(r.leaveBy)}`), row: -1 });
    else countdown(start, countFrom, r.leaveBy, i, count => ({ title: leave, count: '', head: `Leave ${count}`, headTime: t(r.leaveBy), next: L.arriveTitle, ...tl('leave') }));
    countdown(Math.max(start, countFrom), r.leaveBy, r.leaveBy, i, count => ({ title: leave, count, head: `Leave ${count}`, headTime: t(r.leaveBy), next: L.arriveTitle, ...tl('leave') }));
    // Amber until the last chance, then red (`late`, the build after 54; `warn` stays for older ones).
    const departs = extra => count => ({ ...past, ...extra, title: 'Departs', count, head: `Departs ${count}`, headTime: deps[i], ...tl('departs') });
    const lastChance = Math.min(Math.max(r.lastChance, r.leaveBy), r.firstDep);
    countdown(Math.max(start, r.leaveBy), lastChance, r.firstDep, i, departs({}));
    countdown(Math.max(start, lastChance), r.firstDep, r.firstDep, i, departs({ late: true }));
    start = Math.max(start, r.firstDep);
    end = start;
  });
  if (!view.entries.length) view.entries.push({ at: sec(nowMs), ...empty('No more today') });
  else view.end = sec(Math.min(end ?? horizon, horizon));
  const nextChange = rows.flatMap(r => [r.leaveBy, r.lastChance]).filter(x => x > nowMs).sort((a, b) => a - b)[0];
  if (nextChange != null) view.refresh = sec(Math.min(nowMs + WIDGET_REFRESH_MIN * MIN, nextChange));
  if (follow && view.entries.length) {
    // The belled ride: then the boarding question at its departure.
    const r = rows[0];
    const asked = widgetFollowView(tripName, { kind: 'ask', row: r }, Math.max(nowMs, r.firstDep), large);
    view.entries.push(...asked.entries);
    view.end = asked.end;
    if (asked.timeline) view.timeline = asked.timeline;
  }
  tls.forEach((tl, i) => { if (tl) lines[i].timeline = tl.rows; }); // only the rows shown
  if (follow) {
    for (const e of view.entries) {
      if (e.row < 0) continue;
      e.bar = true;
      if (large?.next) e.nextRide = large.next;
    }
  }
  return view;
}

// The large widget's line under a followed ride's timeline (2026-11-17): the first ride after
// `row` in today's `rows` that's still catchable ("Next: leave 11:16am"), "Last ride today" when
// there's none and the rows reach the end of service (`coversEnd`), else '' (unknown).
export function widgetNextRide(rows, row, coversEnd) {
  const i = row.key != null ? rows.findIndex(r => r.key === row.key) : -1;
  const later = i >= 0 ? rows.slice(i + 1) : rows.filter(r => r.firstDep > row.firstDep);
  const next = later.find(r => !r.missed && !r.nextDay);
  if (next) return `Next: leave ${formatTime(next.leaveBy)}`;
  return coversEnd ? 'Last ride today' : '';
}

// The widget following a ride (widgetFollow; 2026-10-31): the leave, walk and ride cards' content
// (walkActivityState, askActivityState, liveActivityState), one entry each time it changes: a
// countdown's minute, a phase, a stop passed (until 30 s after its `last`, as rideStops / the island; `follow.stops`, rideStops from the reload, for the
// leg ridden then). Each entry: `head` (with the countdown: "Departs in 6 min", "Get off in 5
// stops"), `headTime` ("6:15pm", or the countdown after a stop count: "9 min"), `long`,
// `headsign` (riding: `dropOff` instead), `color`, `arrive` (the trip's), `note` (amber with
// `warn`, red with `late`), `then` / `thenText` (amber with `thenWarn`, the time red with
// `thenState` 'missed', the whole line red with `thenLate`: no connection; the small size's
// arrival too). The headline is amber with `warn` (a tight transfer), red with `late` (a late
// walk, a missed or no connection; not while riding: the connection line says it). `end`: the ride's
// end (5 min after the arrival), the question's or the departure; `refresh`: every
// WIDGET_RIDE_REFRESH_MIN, at each stop once 3 are left, and at each phase.
function widgetFollowView(tripName, follow, nowMs, large = null) {
  const sec = ms => Math.round(ms / 1000);
  const horizon = nowMs + WIDGET_HORIZON_MIN * MIN;
  const view = { name: tripName ?? '', rows: [], entries: [], end: null, refresh: sec(nowMs + WIDGET_RIDE_REFRESH_MIN * MIN) };
  // The large size's timeline (en route: no first walk); `stateAt` gives each entry's marks.
  const eta = follow.kind === 'ride' ? follow.ride.legs[follow.ride.legs.length - 1].arr + follow.walkAfter * MIN : null;
  const stuck = follow.kind === 'ride' ? stuckRide(follow.ride, ridePhase(follow.ride, follow.walkAfter, nowMs), follow.outlook) : null;
  const tl = large ? widgetTimeline(follow.kind === 'ride' ? { legs: follow.ride.legs, eta, stuck } : follow.row,
    large.trip, large.slack, large.names, large.counts ?? [], { enRoute: true }) : null;
  if (tl) view.timeline = tl.rows;
  const nextRide = follow.kind === 'walk' && large?.next ? { nextRide: large.next } : {};
  let stateAt; // t → { st, marks }
  let until;
  const events = [];
  if (follow.kind === 'ask' || follow.kind === 'walk') {
    const marks = widgetTimelineMarks(tl, follow.kind);
    if (follow.kind === 'ask') {
      until = follow.row.firstDep + ASK_MINUTES * MIN;
      stateAt = t => ({ st: askActivityState(follow.row, t), marks });
    } else {
      until = follow.row.firstDep;
      events.push(follow.enRoute.atStop);
      stateAt = t => ({ st: walkActivityState(follow.row, follow.enRoute, t), marks });
    }
  } else {
    const { ride, walkAfter, stops, stopsLeg, outlook } = follow;
    // No "Arrived" for a ride that can't be finished: over at the old ETA.
    until = rideBroken(ride) ? eta : eta + 5 * MIN;
    events.push(...ride.legs.flatMap(l => [l.dep, l.arr]), eta);
    // A stop counts until 30 s after its predicted departure (`last`), as rideStops keeps it for the cards.
    const gone = s => (s.last != null ? s.last + 30_000 : s.time);
    const left = t => stops.stops.filter(s => {
      const g = gone(s);
      return g == null || g > t;
    });
    if (stops) events.push(...stops.stops.map(gone).filter(x => x != null));
    stateAt = t => {
      const phase = ridePhase(ride, walkAfter, t);
      const mine = stops && phase.kind === 'riding' && phase.leg === stopsLeg;
      const l = mine ? left(t) : null;
      const shown = l?.length ? l : stops?.stops.slice(-1);
      // The card's vehicle only with the drop-off next; the timeline's always (on the boarding
      // node only while the reload saw it there and no stop has passed).
      const st = mine ? { vehicle: l.length === 1 ? stops.vehicle : null, stops: shown } : null;
      const o = outlook && ((phase.kind === 'riding' && outlook.leg === phase.leg + 1) || (phase.kind === 'transfer' && outlook.leg === phase.leg)) ? outlook : null;
      const card = liveActivityState(ride, phase, st, o, walkAfter, t);
      return {
        st: card.phase === 'riding' ? { ...card, warn: false, late: false } : card,
        marks: tl && widgetTimelineMarks(tl, 'ride', phase, mine ? { vehicle: stops.vehicle, stops: shown } : null,
          !!(mine && stops.vehicle?.boarding && l.length === stops.stops.length)),
      };
    };
    // Every stop once 3 are left (the count matters most at the end).
    const n = stops ? left(nowMs).length : 0;
    const times = stops ? left(nowMs).map(gone).filter(x => x != null) : [];
    const soon = n > 3 ? times[n - 4] : times[0];
    const next = [soon, ...ride.legs.flatMap(l => [l.dep, l.arr]), eta, until].filter(x => x != null && x > nowMs);
    if (next.length) view.refresh = sec(Math.min(nowMs + WIDGET_RIDE_REFRESH_MIN * MIN, Math.min(...next) + 5000));
  }
  const entry = (st, t) => {
    const left = st.countTo > 0 && st.countTo * 1000 > t ? formatCountdown(st.countTo * 1000 - t) : '';
    const head = st.countAfter ? st.head : [st.head, left].filter(Boolean).join(' ');
    return {
      at: sec(t), row: -1, title: head, count: '', next: '', warn: !!st.warn, late: !!st.late, head, headTime: st.countAfter ? left : st.headTime ?? '',
      long: st.long ?? '', headsign: st.headsign ?? '', color: st.color ?? '', arrive: st.right ?? '', note: st.note ?? '',
      then: st.then ?? [], thenText: st.thenText ?? '', thenWarn: !!st.nextWarn, ...(st.askDep && { dep: st.askDep }),
      ...(st.dropOff && { dropOff: st.dropOff }), ...(st.thenState && { thenState: st.thenState }), ...(st.nextLate && { thenLate: true }),
      // The legs bar (2026-11-13): everywhere but the question; the stops left while riding.
      ...(!st.askDep && { bar: true }), ...(st.phase === 'riding' && st.stops > 0 && { stops: st.stops }), ...nextRide,
    };
  };
  let prevKey = null;
  view.legs = stateAt(nowMs).st.legs;
  for (let t = nowMs; t < until && t < horizon;) {
    const { st, marks } = stateAt(t);
    const e = entry(st, t);
    if (marks) e.tl = marks;
    const key = JSON.stringify({ ...e, at: 0 });
    if (key !== prevKey) view.entries.push(e);
    prevKey = key;
    let next = until;
    const to = st.countTo * 1000;
    if (to > t) next = Math.min(next, to - Math.floor((to - t) / MIN) * MIN + 1000);
    const ev = events.filter(x => x > t).sort((a, b) => a - b)[0];
    if (ev != null) next = Math.min(next, ev);
    t = Math.max(next, t + 1000);
  }
  view.end = sec(Math.min(until, horizon));
  if (follow.kind !== 'ride') view.refresh = sec(Math.min(nowMs + WIDGET_REFRESH_MIN * MIN, until));
  return view;
}

// ---------- alerts ----------

// Expands configured stop ids with child stops found in trip data (child → parent map).
export function expandStops(stops, childToParent) {
  const out = new Set(stops);
  for (const [child, parent] of childToParent) if (stops.has(parent)) out.add(child);
  return out;
}

export function childToParentMap(...docs) {
  return parentMapOf(...docs);
}

const alertActive = (at, nowMs) => ALERT_EFFECTS.has(at.effect) && (at.active_period ?? []).some(p =>
  (p.start == null || Date.parse(p.start) <= nowMs) && (p.end == null || Date.parse(p.end) > nowMs));

// The line's alerts: one naming a trip ("Train 2501 is 10 min late") is that train's
// (tripAlerts), not the line's.
export function filterAlerts(alertsDoc, routes, stops, nowMs) {
  const out = [];
  for (const a of alertsDoc?.data ?? []) {
    const at = a.attributes ?? {};
    if (!alertActive(at, nowMs)) continue;
    const relevant = (at.informed_entity ?? []).some(e =>
      !e.trip && e.route && routes.has(e.route) && (!e.stop || stops.has(e.stop)));
    if (!relevant) continue;
    out.push({ id: a.id, effect: at.effect, header: at.short_header || at.header, severity: at.severity });
  }
  return out.sort((x, y) => (y.severity ?? 0) - (x.severity ?? 0));
}

// Per-train alerts by trip id, from `/alerts` documents (`data`) and `/predictions` documents
// with `include=alerts` (`included`): Map<tripId, [{ id, effect, header, severity }]>, most
// severe first.
export function tripAlerts(docs, nowMs) {
  const seen = new Set();
  const out = new Map();
  for (const doc of docs ?? []) {
    for (const a of [...(doc?.data ?? []), ...(doc?.included ?? [])]) {
      if (a?.type !== 'alert' || seen.has(a.id)) continue;
      seen.add(a.id);
      const at = a.attributes ?? {};
      if (!alertActive(at, nowMs)) continue;
      const entry = { id: a.id, effect: at.effect, header: at.short_header || at.header, severity: at.severity };
      for (const trip of new Set((at.informed_entity ?? []).map(e => e.trip).filter(Boolean))) {
        if (!out.has(trip)) out.set(trip, []);
        out.get(trip).push(entry);
      }
    }
  }
  for (const list of out.values()) list.sort((x, y) => (y.severity ?? 0) - (x.severity ?? 0));
  return out;
}
// A row (or ride) with each leg's train alerts (`alerts`: up to 2 headers; one no longer
// active is dropped, as a ride keeps the legs it was given).
export function withTripAlerts(row, byTrip) {
  if (!row?.legs) return row;
  return { ...row, legs: row.legs.map(({ alerts: _, ...l }) => {
    const list = byTrip?.get(l.tripId);
    return list?.length ? { ...l, alerts: list.slice(0, 2).map(a => a.header) } : l;
  }) };
}
// The card's note for a leg's train alert ('' none).
const trainAlert = leg => leg?.alerts?.[0] ?? '';

// ---------- auto-bell ----------

// A trip's `autoBell: { days: [2, 4] (0 = Sunday), arriveBy: "10:00" }`: on those days the server
// looks up the ride that gets there by `arriveBy` AUTO_BELL_LOOKUP_MIN before it (Boston time),
// then bells it AUTO_BELL_WARN_MIN before its leave-by (2026-11-24; before then: 2 h before the
// target, which left 46 min for a 74-min trip).
export const AUTO_BELL_LOOKUP_MIN = 240; // the ride is looked up this long before the target
export const AUTO_BELL_WARN_MIN = 60; // and belled this long before its leave-by (HEADS_UP_MINS' first)
export const AUTO_BELL_FALLBACK_MIN = 120; // the lookup still failing by then: picked and belled in one step
export const AUTO_BELL_RETRY_MAX_MIN = 10; // the longest wait between failed lookups
export function validAutoBell(ab) {
  if (!ab || typeof ab !== 'object' || !Array.isArray(ab.days) || !ab.days.length) return false;
  if (!ab.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6) || new Set(ab.days).size !== ab.days.length) return false;
  return HHMM_RE.test(ab.arriveBy ?? '') && parseHHMM(ab.arriveBy) < 24 * 60;
}

// Epoch ms of a Boston wall-clock time (`date` "YYYY-MM-DD", minutes after midnight).
export function bostonMs(date, minutes) {
  const [y, m, d] = date.split('-').map(Number);
  const wanted = Date.UTC(y, m - 1, d, 0, minutes);
  let t = wanted + 5 * 60 * MIN; // EST; corrected below for EDT
  for (let i = 0; i < 2; i++) {
    const p = localParts(t);
    const [py, pm, pd] = p.date.split('-').map(Number);
    t += wanted - Date.UTC(py, pm - 1, pd, p.hour, p.minute);
  }
  return t;
}
// 03:00 after `nowMs`: the end of its service day.
export const serviceDayEnd = nowMs => bostonMs(addDays(serviceDate(nowMs).date, 1), SERVICE_DAY_START);
const weekdayOf = date => new Date(`${date}T12:00:00Z`).getUTCDay();

// The lookup's time: AUTO_BELL_LOOKUP_MIN before the target, but not before 03:00 for a target
// from 03:00 on (before 03:00 the schedules are the previous service day's).
function autoBellLookupAt(date, target) {
  const lookup = target - AUTO_BELL_LOOKUP_MIN * MIN;
  const dayStart = bostonMs(date, SERVICE_DAY_START);
  return target >= dayStart ? Math.max(lookup, dayStart) : lookup;
}

// The schedule's next step not done yet: { date, target (arrive by), phase, at, leaveBy? }, for
// the soonest chosen date that isn't `lastDate` (done or skipped) and is still open. `pending`:
// the schedule's state for one date, { date, leaveBy } once looked up, { date, failed }
// while the lookup fails (`failed`: how many times); none: not looked up yet.
// - phase 'lookup': at the lookup time (saved later than that: now).
// - phase 'bell': AUTO_BELL_WARN_MIN before the looked-up leave-by (past: now); or, the lookup
//   still failing AUTO_BELL_FALLBACK_MIN before the target, now (picked and belled in one step).
export function autoBellNext(ab, lastDate, nowMs, pending = null) {
  if (!validAutoBell(ab)) return null;
  const today = localParts(nowMs).date;
  for (let i = 0; i <= 7; i++) {
    const date = addDays(today, i);
    if (date === lastDate || !ab.days.includes(weekdayOf(date))) continue;
    const target = bostonMs(date, parseHHMM(ab.arriveBy));
    const p = pending?.date === date ? pending : null;
    if (p?.leaveBy != null) {
      if (Math.max(target, p.leaveBy) <= nowMs) continue;
      return { date, target, phase: 'bell', at: Math.max(nowMs, p.leaveBy - AUTO_BELL_WARN_MIN * MIN), leaveBy: p.leaveBy };
    }
    if (target <= nowMs) continue;
    if (p?.failed && nowMs >= target - AUTO_BELL_FALLBACK_MIN * MIN) return { date, target, phase: 'bell', at: nowMs };
    return { date, target, phase: 'lookup', at: Math.max(nowMs, autoBellLookupAt(date, target)) };
  }
  return null;
}

// After the lookup's `failures`-th failure in a row: the next try, `firstMs` then doubling, at
// most AUTO_BELL_RETRY_MAX_MIN apart and not past the fallback (AUTO_BELL_FALLBACK_MIN before the
// target), where the ride is picked and belled in one step.
export function autoBellRetryAt(failures, nowMs, target, firstMs) {
  const wait = Math.min(firstMs * 2 ** (failures - 1), AUTO_BELL_RETRY_MAX_MIN * MIN);
  return Math.max(nowMs, Math.min(nowMs + wait, target - AUTO_BELL_FALLBACK_MIN * MIN));
}

// The auto-bell's heads-ups: it bells at leave-by − 60 min, so the 60-min one is kept and goes out
// on the first poll (passed ones send once); none once the leave-by has passed.
export const autoBellHeadsUps = (leaveBy, nowMs) => (nowMs < leaveBy ? [...HEADS_UP_MINS] : []);

// The row to bell: the latest arrival at or before the target, else the earliest after it
// (late: its arrival shows red). Missed rows are left out; null when none.
export function autoBellRow(rows, targetMs) {
  const open = rows.filter(r => !r.missed && r.eta != null);
  const inTime = open.filter(r => r.eta <= targetMs);
  if (inTime.length) return inTime.reduce((a, b) => (b.eta > a.eta || (b.eta === a.eta && b.leaveBy > a.leaveBy) ? b : a));
  return open.reduce((a, b) => (a == null || b.eta < a.eta ? b : a), null);
}

// Setup's trip list: "🔔 Tue Thu · by 10:00am" ('' when off).
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const AUTO_BELL_DAYS = [1, 2, 3, 4, 5, 6, 0]; // Monday first
export const dayName = d => DAY_NAMES[d];
const dayList = days => AUTO_BELL_DAYS.filter(d => days.includes(d)).map(dayName).join(' ');
// "09:00" as "9:00am".
function clock12(s) {
  const [h, m] = s.split(':').map(Number);
  return `${h % 12 || 12}:${pad(m)}${h % 24 < 12 ? 'am' : 'pm'}`;
}
export function autoBellLabel(ab) {
  if (!validAutoBell(ab)) return '';
  return `🔔 ${dayList(ab.days)} · by ${clock12(ab.arriveBy)}`;
}

// The trip editor's Auto-bell row: "Off", or the days and the arrive-by time ("Weekdays, 9:00am").
export function autoBellSummary(ab) {
  if (!validAutoBell(ab)) return 'Off';
  const set = [...ab.days].sort().join('');
  const days = set === '12345' ? 'Weekdays' : set === '06' ? 'Weekends' : set === '0123456' ? 'Every day' : dayList(ab.days);
  return `${days}, ${clock12(ab.arriveBy)}`;
}

// What the app sends the server (`PUT /auto-bells`): the saved trips with an auto-bell, by id.
export function autoBellTrips(cfg) {
  return (cfg?.trips ?? []).flatMap(trip => (validAutoBell(trip.autoBell) ? [{ tripRef: trip.id, tripName: trip.name, trip, autoBell: trip.autoBell }] : []));
}

// ---------- formatting ----------

const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const weekdayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' });

// Compact clock time ("5:48pm"). Prefixes the weekday when `ms` falls on a different local
// calendar date than `nowMs` ("Thu 6:03am").
export function formatTime(ms, nowMs) {
  const t = timeFmt.format(new Date(ms)).replace(/\s*([AP])M$/, (_, p) => `${p.toLowerCase()}m`);
  if (nowMs == null || localParts(ms).date === localParts(nowMs).date) return t;
  return `${weekdayFmt.format(new Date(ms))} ${t}`;
}

// A trip's time window for the setup list: "When chosen", or "6:00am–12:00pm" ("midnight" for
// 00:00 and 24:00).
export function windowLabel(window) {
  if (!window) return 'When chosen';
  const clock = s => {
    const [h, m] = s.split(':').map(Number);
    return h % 24 === 0 && m === 0 ? 'midnight' : clock12(s);
  };
  return `${clock(window.from)}–${clock(window.to)}`;
}

// ---------- setup's number controls and rows ----------

// Typed text as a whole number in [min, max]: the first number in it ("7 min", "2,5"), rounded;
// null when there is none.
export function clampNumber(text, min, max) {
  const m = String(text).match(/-?(\d+([.,]\d*)?|[.,]\d+)/);
  if (!m) return null;
  return Math.min(max, Math.max(min, Math.round(Number(m[0].replace(',', '.')))));
}

// One tap of − or + (`delta` -1 or 1): a fraction (imported) goes to the next whole number that way.
export function stepNumber(value, delta, min, max) {
  if (!Number.isFinite(value)) return min;
  const next = Number.isInteger(value) ? value + delta : delta > 0 ? Math.ceil(value) : Math.floor(value);
  return Math.min(max, Math.max(min, next));
}

// Setup's Permissions row (the iOS app): what is off ("Location off", "2 off"; `off`: amber),
// else whether something has not been asked yet, else "All on".
export function permissionsSummary(p) {
  const located = p.location === 'always' || p.location === 'whenInUse';
  const off = [
    p.notifications === 'denied' && 'Notifications',
    !p.liveActivities && 'Live Activities',
    p.location === 'denied' && 'Location',
    located && !p.precise && 'Precise Location',
  ].filter(Boolean);
  if (off.length) return { text: off.length === 1 ? `${off[0]} off` : `${off.length} off`, off: true };
  const unasked = p.notifications === 'notDetermined' || p.location === 'notDetermined';
  return { text: unasked ? 'Not set' : 'All on', off: false };
}

// The parts of the status line worth announcing to a screen reader: errors, the rate limit,
// and notices, without the times and counts that change every second or poll.
export function statusProblem({ lastError, lastOk, rateLimited, notice, locationOff, savedCopy, mbtaDown, mapNote }) {
  if (lastError) return rateLimited ? 'Rate limited' : lastOk ? `Stale (${lastError})` : `Error: ${lastError}`;
  return [mapNote, mbtaDown && 'MBTA down', notice, locationOff && 'Location off', savedCopy && 'Saved copy'].filter(Boolean).join(' · ');
}

// The status line's note for the main map's /vehicles polls (`Promise.allSettled` results, one per
// leg; 2026-12-10): null when every leg answered, else "Map: rate limited" if any got a 429, else
// "Map: vehicles unavailable". The map keeps a failed leg's last positions.
export function vehicleNote(results) {
  const failed = results.filter(r => r.status === 'rejected');
  if (!failed.length) return null;
  return failed.some(r => r.reason?.rateLimited) ? 'Map: rate limited' : 'Map: vehicles unavailable';
}

// The spoken name of a row's expand button: "Leave in 5 min, 7:04am, Bus 132, Orange, scheduled,
// arrive 7:50am". `details`: the leg labels and the badge text, in the collapsed row's order (its
// visible text must appear in the name in order: WCAG 2.5.3, axe's label-content-name-mismatch).
export function rowAriaLabel(countdown, at, eta, reminder = false, details = []) {
  return [countdown, at, ...details, `arrive ${eta}`, ...(reminder ? ['reminder set'] : [])].join(', ');
}

// Headline for a departure row, given its rowState and the time left until leave-by
// (green, amber) or the first departure (hurry, missed, en route: "Departs in", the vehicle is in
// the leg strip; 2026-11-04, was "Bus 132 in"; hurry was "Hurry · 5 min" until 2026-11-08).
export function countdownLabel(state, msLeft) {
  switch (state) {
    case 'hurry':
    case 'enroute': return `Departs in ${formatCountdown(msLeft)}`;
    case 'green':
    case 'amber': return `Leave in ${formatCountdown(msLeft)}`;
    // msLeft: until the first vehicle departs (negative once it has); the row is red until then.
    case 'missed': return msLeft > 0 ? `Departs in ${formatCountdown(msLeft)}` : `Missed · left ${formatCountdown(-msLeft)} ago`;
    default: return 'No connection';
  }
}

// Whole minutes, rounded down (7:10 left shows "7 min") so the countdown never overstates the
// time left and agrees with the leave-by time, whose seconds are dropped too.
export function formatCountdown(ms) {
  if (ms > 0 && ms < MIN) return '<1 min';
  const total = Math.max(0, Math.floor(ms / MIN));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h > 0) return `${h}h ${pad(m)}m`;
  return `${m} min`;
}

// ---------- Boarding from location (the iOS app; DESIGN.md "Boarding from location") ----------

// The phone's location (geofence, GPS) against the MBTA's vehicle positions tells which vehicle
// the rider got on, a missed one, and getting off. The native code runs this section in
// JavaScriptCore (nativeBoardingStep: JSON in, JSON out), with the app's page closed too, so it
// uses no DOM, fetch, timers or URLSearchParams. Coordinates and distances stay on the phone:
// only the on-device log (`log` actions) has them.
export const GEOFENCE_METERS = 100; // iOS's practical minimum
export const GEOFENCE_BEFORE_MIN = 15; // a belled ride's stop counts from leave-by − 15 min…
// …to the departure + ASK_MINUTES.
export const STOP_AREA_METERS = 100; // "at the stop"
export const MATCH_METERS = 75; // a vehicle this close to the phone moves with it
export const MATCH_SECONDS_BUS = 30; // for at least this long (bus positions are GPS)
export const MATCH_SECONDS_TRAIN = 60; // (subway positions update every 15–35 s)
export const MATCH_MIN_UPDATES = 2; // vehicle position updates within MATCH_METERS
export const LEFT_STOP_METERS = 100; // …while the phone is this far from the stop
export const MISSED_PAST_METERS = 200; // the planned vehicle this far past the stop, the phone still there
export const GOT_OFF_METERS = 150; // the ridden vehicle this far from a still phone
export const STILL_METERS = 50; // "still": within this of one point (or at walking pace)
export const WALK_METERS_PER_S = 2;
export const GPS_MAX_ACCURACY_METERS = 50; // worse fixes are ignored
export const ARRIVE_STOP_METERS = 50; // two fixes in a row this close: at the stop (gpsArrival)
export const VEHICLE_FRESH_SECONDS = 90;
export const SAMPLE_GAP_SECONDS = 20; // a vehicle position is compared with a phone fix this close in time
export const BOARD_CHECK_MIN = 10; // a leg's vehicle is confirmed (or corrected) until this long after its departure
export const BOARDING_POLL_MS = 10_000; // /vehicles while GPS is on
export const VEHICLE_REFRESH_MIN_MS = 5_000; // the proxy's /vehicles cache: a forced refresh skips a poll younger than this
export const DOCS_POLL_MS = 60_000; // predictions
export const SCHEDULES_POLL_MS = 30 * MIN;
export const BOARDING_KEEP_MIN = 10; // phone fixes and vehicle positions kept
export const BOARDING_LOG_DAYS = 7; // the on-device log

// A leg's /vehicles query (route and direction only: no coordinates leave the phone).
export function vehiclesQuery(leg) {
  return { 'filter[route]': legRoutes(leg).join(','), 'filter[direction_id]': leg.direction_id, 'fields[vehicle]': 'latitude,longitude,updated_at,current_status' };
}
// /vehicles → [{ id, tripId, route, lat, lon, updatedAt, status }] (those with a position and a
// trip; `route`: the vehicle's route id, or null; the route map places it on its route's pattern).
export function vehiclePositions(doc) {
  return (doc?.data ?? []).map(v => ({
    id: v.id, tripId: v.relationships?.trip?.data?.id ?? null, route: v.relationships?.route?.data?.id ?? null, lat: v.attributes?.latitude, lon: v.attributes?.longitude,
    updatedAt: Date.parse(v.attributes?.updated_at ?? ''), status: v.attributes?.current_status ?? null,
  })).filter(p => p.tripId && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Number.isFinite(p.updatedAt));
}
// A stop's position and name from the docs' included stops: the stop itself or, for a station,
// its first child platform with a position (the station's name). Null when unknown.
export function stopPoint(docs, stopId) {
  const stops = docs.flatMap(d => d?.included ?? []).filter(x => x.type === 'stop');
  const own = stops.find(x => x.id === stopId);
  const pick = [own, ...stops.filter(x => x.relationships?.parent_station?.data?.id === stopId)]
    .find(x => Number.isFinite(x?.attributes?.latitude) && Number.isFinite(x?.attributes?.longitude));
  if (!pick) return null;
  return { lat: pick.attributes.latitude, lon: pick.attributes.longitude, name: own?.attributes?.name ?? pick.attributes.name ?? null };
}
// Each transit leg's boarding and drop-off stop positions: [{ board, alight }] (null when unknown).
export function legPoints(trip, docs) {
  return tripShape(trip).transit.map(l => ({ board: stopPoint(docs, l.stop), alight: stopPoint(docs, l.alight) }));
}

const near = (a, b) => distanceMeters(a, b);
// The phone's position at time t: between the fixes around it (no more than 2 gaps apart), else
// the closest fix within SAMPLE_GAP_SECONDS; null without one.
function phoneAt(track, t) {
  let before = null;
  let after = null;
  for (const p of track) {
    if (p.t <= t) before = p;
    else { after = p; break; }
  }
  const gap = SAMPLE_GAP_SECONDS * 1000;
  if (before && after && after.t - before.t <= 2 * gap) {
    const f = (t - before.t) / (after.t - before.t || 1);
    return { lat: before.lat + f * (after.lat - before.lat), lon: before.lon + f * (after.lon - before.lon) };
  }
  const c = [before, after].filter(p => p && Math.abs(p.t - t) <= gap).sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0];
  return c ? { lat: c.lat, lon: c.lon } : null;
}
// Each vehicle's distinct positions (by update time), oldest first.
function snapshotsByTrip(positions) {
  const out = new Map();
  for (const p of positions) {
    const list = out.get(p.tripId) ?? [];
    if (!list.some(q => q.updatedAt === p.updatedAt)) list.push(p);
    out.set(p.tripId, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.updatedAt - b.updatedAt);
  return out;
}
const NONE = { kind: 'none' };
const m0 = x => Math.round(x);

// The phone's fixes (`track`: [{ t, lat, lon, acc }]) against the vehicles' positions (`positions`:
// vehiclePositions, accumulated): a verdict.
// ctx: { mode: 'board' | 'ride', stop ({ lat, lon }, the boarding stop), planned (trip id),
//   candidates (trip ids), bus, since (ms: fixes before it are ignored), nowMs, rideTripId }.
// - board: { kind: 'boarded', tripId, at } when, after the phone was at the stop, a candidate
//   stayed within MATCH_METERS of it for MATCH_MIN_UPDATES+ updates over the bus / train window
//   while the phone was LEFT_STOP_METERS+ from the stop (two trains side by side at a terminal:
//   only the one leaving with the phone); { kind: 'missed', tripId } when the planned vehicle,
//   after being at the stop, is MISSED_PAST_METERS+ past it and the phone stayed at the stop.
// - ride: { kind: 'gotOff', at, lat, lon } when the ridden vehicle (once within MATCH_METERS) is
//   GOT_OFF_METERS+ from the phone for 2 updates and the phone is still or walking.
// No usable fix (underground, no signal, poor accuracy): { kind: 'none' }.
export function matchVehicle(track0, positions, ctx) {
  const track = track0.filter(p => p.acc <= GPS_MAX_ACCURACY_METERS && p.t >= (ctx.since ?? -Infinity)).sort((a, b) => a.t - b.t);
  if (!track.length) return NONE;
  const snaps = snapshotsByTrip(positions);
  if (ctx.mode === 'ride') return gotOff(track, snaps.get(ctx.rideTripId) ?? [], ctx);
  const atStop = track.find(p => near(p, ctx.stop) <= STOP_AREA_METERS);
  if (!atStop) return NONE;
  const windowMs = (ctx.bus ? MATCH_SECONDS_BUS : MATCH_SECONDS_TRAIN) * 1000;
  let best = null;
  for (const tripId of new Set([ctx.planned, ...ctx.candidates])) {
    let run = [];
    let found = null;
    for (const s of snaps.get(tripId) ?? []) {
      if (s.updatedAt < atStop.t) continue;
      const ph = phoneAt(track, s.updatedAt);
      if (!ph) continue;
      const m = near(ph, s);
      if (m > MATCH_METERS) { run = []; continue; }
      if (near(ph, ctx.stop) <= LEFT_STOP_METERS) continue;
      run.push({ t: s.updatedAt, m });
      if (run.length >= MATCH_MIN_UPDATES && run[run.length - 1].t - run[0].t >= windowMs) found = [...run];
    }
    if (!found) continue;
    const mean = found.reduce((a, r) => a + r.m, 0) / found.length;
    if (!best || found.length > best.run.length || (found.length === best.run.length && mean < best.mean)) best = { tripId, run: found, mean };
  }
  if (best) {
    // Left the stop: the last fix at the stop before the match.
    const left = track.filter(p => p.t <= best.run[0].t && near(p, ctx.stop) <= STOP_AREA_METERS).pop();
    return { kind: 'boarded', tripId: best.tripId, at: left?.t ?? best.run[0].t, meters: best.run.map(r => m0(r.m)) };
  }
  const planned = snaps.get(ctx.planned) ?? [];
  const last = planned[planned.length - 1];
  if (last && ctx.nowMs - last.updatedAt <= VEHICLE_FRESH_SECONDS * 1000 && near(last, ctx.stop) > MISSED_PAST_METERS) {
    const there = planned.filter(s => s.updatedAt < last.updatedAt && near(s, ctx.stop) <= STOP_AREA_METERS + 50).pop();
    const after = there ? track.filter(p => p.t >= there.updatedAt) : [];
    const recent = after.some(p => p.t >= last.updatedAt - SAMPLE_GAP_SECONDS * 1000);
    if (there && recent && after.every(p => near(p, ctx.stop) <= STOP_AREA_METERS)) {
      return { kind: 'missed', tripId: ctx.planned, meters: [m0(near(last, ctx.stop))] };
    }
  }
  return NONE;
}
function gotOff(track, snaps, ctx) {
  let onboard = false;
  let far = [];
  for (const s of snaps) {
    const ph = phoneAt(track, s.updatedAt);
    if (!ph) continue;
    const m = near(ph, s);
    if (m <= MATCH_METERS) { onboard = true; far = []; } else if (onboard && m > GOT_OFF_METERS) far.push({ t: s.updatedAt, m });
  }
  if (far.length < 2) return NONE;
  const end = track[track.length - 1];
  const since = track.filter(p => p.t >= far[0].t - SAMPLE_GAP_SECONDS * 1000);
  const first = since[0];
  if (!first || end.t < far[far.length - 1].t - SAMPLE_GAP_SECONDS * 1000) return NONE;
  const spread = Math.max(...since.map(p => near(p, end)));
  if (spread > Math.max(STILL_METERS, WALK_METERS_PER_S * (end.t - first.t) / 1000)) return NONE;
  const at = phoneAt(track, far[0].t) ?? first;
  return { kind: 'gotOff', at: far[0].t, lat: at.lat, lon: at.lon, meters: far.map(r => m0(r.m)) };
}

// The part of a ride's sync key (its alert's `sync`) the server must hear of: each leg's vehicle,
// whether the rider picked or was located aboard it (`picked`), and when they got off it (`off`).
export const syncLegs = ride => ride.legs.map(l => `${l.tripId}${l.picked ? '*' : ''}${l.off != null ? `@${l.off}` : ''}`).join(',');
// The web app and native code compare en-route states by this signature: a detected action
// applies only to the state it was computed from.
export function boardingBase(state) {
  if (!state) return 'null';
  return JSON.stringify([state.kind, state.atStop ?? null, state.target?.key ?? null, state.asking?.dep ?? null,
    state.ride ? [state.ride.boardedAt, state.ride.legs.map(l => [l.tripId, l.off ?? null, ...(l.picked ? ['picked'] : [])])] : null]);
}

// "At the stop" from the geofence: only a belled ride not started yet (plain tracking), within
// its window.
export function geofenceEntered(state, window, walkBefore, nowMs) {
  if (!state || state.ride || state.asking || state.kind !== 'track' || !state.bell || !window) return state;
  if (nowMs < window.from || nowMs >= window.to) return state;
  return startEnRoute('stop', nowMs, walkBefore, state);
}

// "At the stop" from GPS after "Leaving now" (2026-11-10): the time of the first of two
// consecutive usable fixes within ARRIVE_STOP_METERS of the boarding stop, after a usable fix
// outside it (an entry from outside, as the geofence: starting next to the stop doesn't count).
// Fixes before `sinceMs` are ignored. Null: not arrived.
export function gpsArrival(track, stop, sinceMs) {
  const fixes = track.filter(p => p.acc <= GPS_MAX_ACCURACY_METERS && p.t >= sinceMs).sort((a, b) => a.t - b.t);
  let outside = false;
  for (let i = 0; i < fixes.length; i++) {
    const inside = near(fixes[i], stop) <= ARRIVE_STOP_METERS;
    if (!inside) outside = true;
    else if (outside && i + 1 < fixes.length && near(fixes[i + 1], stop) <= ARRIVE_STOP_METERS) return fixes[i].t;
  }
  return null;
}

// The session the web app hands to native code (TMinus.boardingArm), with what native code adds:
// web: { on, tripRef (the trip's id), trip, timingIdx, slack, enRoute, alerts, subscription, card ({ id, token,
//   kind }), reminderId, window ({ from, to }: the geofence's), points (legPoints), dropped (the
//   first vehicles known cancelled: [{ tripId, dep }]; the engine's own are added to it) };
// native: { geofence ({ lastInside }), track, positions, docs ({ p, s }), fetched ({ key: ms }),
//   matched ({ leg: tripId }), rejected, pending }.
const WEB_KEYS = ['on', 'tripRef', 'trip', 'timingIdx', 'slack', 'enRoute', 'alerts', 'subscription', 'card', 'reminderId', 'window', 'points', 'dropped'];
export function boardingSession(web) {
  return Object.fromEntries(WEB_KEYS.map(k => [k, web[k] ?? null]));
}
// The geofence's window for a belled ride: leave-by − GEOFENCE_BEFORE_MIN to the departure + ASK_MINUTES.
export const boardingWindow = (leaveBy, dep) => ({ from: leaveBy - GEOFENCE_BEFORE_MIN * MIN, to: dep + ASK_MINUTES * MIN });

// What of a ride's plan the engine keeps when it changes.
const planKey = r => JSON.stringify([r.legs.map(l => [l.tripId, !!l.cancelled, l.skipped ?? null, !!l.rode]), r.missed ?? null, r.cancelled ?? null, r.since ?? null]);
function rideOf(s, maps, shape, nowMs) {
  const st = s.enRoute;
  return st?.ride ? { ...st.ride, legs: trackLegs(st.ride.legs, shape.transit, maps, null, nowMs) } : null;
}
const docsMaps = (s, shape) => shape.transit.map((l, i) => mergeTrips(s.docs?.p?.[i] ?? null, s.docs?.s?.[i] ?? null));
// Points from the session, else from its docs.
function pointsOf(s) {
  const fromDocs = legPoints(s.trip, [...(s.docs?.p ?? []), ...(s.docs?.s ?? [])]);
  return fromDocs.map((p, i) => ({ board: s.points?.[i]?.board ?? p.board, alight: s.points?.[i]?.alight ?? p.alight }));
}

// What native code should do now: { region ({ id, lat, lon, radius }), gps, queries ([{ key,
// path, params, every }]) }. The region is monitored for the whole window (an entry before it
// only records being inside); GPS from "Leaving now" / "At the stop" (tapped or the geofence)
// until the ride is over or its last walk starts.
export function boardingWants(s, nowMs) {
  const none = { region: null, gps: false, queries: [] };
  const st = s?.enRoute;
  if (!s?.on || !st) return none;
  const shape = tripShape(s.trip);
  const ride = rideOf(s, docsMaps(s, shape), shape, nowMs);
  const phase = ride ? ridePhase(ride, shape.walkAfter, nowMs) : null;
  if (!enRouteActive(st, shape.walkAfter, nowMs)) return none;
  const gps = st.kind !== 'track' && (!phase || phase.kind === 'riding' || phase.kind === 'transfer');
  const board = pointsOf(s)[0]?.board;
  const region = !st.ride && st.kind === 'track' && st.bell && s.window && nowMs < s.window.to && board
    ? { id: `tminus-stop-${s.tripRef}`, lat: board.lat, lon: board.lon, radius: GEOFENCE_METERS } : null;
  const watching = !st.ride && st.kind === 'track' && st.bell && s.window && nowMs < s.window.to;
  const queries = [];
  if (gps || watching) {
    const w = scheduleWindow(nowMs, rideBackMinutes(st, nowMs, 30), 240);
    shape.transit.forEach((l, i) => {
      queries.push({ key: `p${i}`, path: '/predictions', params: predictionQuery(l), every: DOCS_POLL_MS });
      queries.push({ key: `s${i}`, path: '/schedules', params: { ...legQuery(l), 'filter[date]': w.date, 'filter[min_time]': w.minTime, 'filter[max_time]': w.maxTime }, every: SCHEDULES_POLL_MS });
    });
  }
  if (gps) {
    const leg = phase ? Math.min(phase.leg, shape.transit.length - 1) : 0;
    queries.push({ key: `v${leg}`, path: '/vehicles', params: vehiclesQuery(shape.transit[leg]), every: BOARDING_POLL_MS });
  }
  return { region, gps, queries };
}

const shortTime = (leg, ms, nowMs) => legTime(leg, ms, nowMs);
// What a verdict does to the en-route state: { state, toast, sig } or null (nothing to do).
function applyVerdict(s, v, ctx, nowMs) {
  const { st, ride, leg, shape, vehiclesByLeg } = ctx;
  if (v.kind === 'boarded') {
    const L = ride ? ride.legs[leg] : st.target.legs[0];
    // Not boarded yet (before the planned departure, or the question still open): boarded now.
    const { target, pinned: _, bell: __, asking: ___, ...rest } = st;
    const baseState = ride ? st : { ...rest, ride: { legs: target.legs, boardedAt: Math.min(nowMs, L.dep) } };
    const baseRide = baseState.ride;
    if (v.tripId === L.tripId) {
      // Aboard a leg the times ruled out (it left before the previous one arrives): the rider's word.
      if (ride && leg > 0 && !L.cancelled && unboardable(ride.legs, leg)) {
        return { state: { ...st, ride: { ...ride, legs: ride.legs.map((l, k) => (k === leg ? { ...l, picked: true } : l)) } }, toast: null, sig: null };
      }
      return ride ? null : { state: baseState, toast: null, sig: null };
    }
    const vehicle = (vehiclesByLeg[leg] ?? []).find(x => x.tripId === v.tripId);
    if (!vehicle) return null;
    const switched = switchLeg(baseRide, leg, vehicle, vehiclesByLeg, shape.transfers);
    const nl = switched.legs[leg];
    return {
      state: { ...baseState, ride: switched },
      toast: `On the ${shortTime(nl, nl.dep, nowMs)} ${vehicleLabel(nl)}, not the ${shortTime(L, L.dep, nowMs)}`,
      sig: `boarded:${leg}:${v.tripId}`,
    };
  }
  if (v.kind === 'missed') {
    const L = ride ? ride.legs[leg] : st.target.legs[0];
    const toast = `Missed the ${formatTime(L.dep, nowMs)} ${vehicleLabel(L)}`;
    const sig = `missed:${leg}:${v.tripId}`;
    if (!ride) return { state: st.asking ? answerBoarding(st, false) : { kind: 'stop', at: nowMs, atStop: nowMs }, toast, sig };
    const r = missLeg({ ...st, ride: { ...st.ride, legs: ride.legs } }, leg, vehiclesByLeg, shape.transfers, nowMs);
    return r.note ? null : { state: r.state, toast, sig };
  }
  if (v.kind === 'gotOff') {
    const pts = pointsOf(s);
    const last = leg === shape.transit.length - 1;
    const alight = pts[leg]?.alight;
    const planned = alight && near(v, alight) <= STOP_AREA_METERS;
    const sig = `gotOff:${leg}:${ride.legs[leg].tripId}`;
    const name = alight?.name ?? 'the stop';
    if (planned && (!last || shape.walkAfter > 0)) {
      const legs = st.ride.legs.map((l, k) => (k === leg ? { ...l, off: v.at } : l));
      return { state: { ...st, ride: { ...st.ride, legs } }, toast: `Got off at ${name}`, sig };
    }
    return { state: null, toast: planned ? `Got off at ${name} · ride ended` : 'Got off · ride ended', sig };
  }
  return null;
}

// The server and Lock Screen card changes for a state the native code changed while the app
// was closed (the web app does its own while open): [{ type: 'http', method, path, body, then }],
// [{ type: 'card', id, state | end }] and [{ type: 'widget', state }] (the widget's followed state). Never with coordinates.
function closedAppActions(s, prev, next, nowMs) {
  const out = [];
  const shape = tripShape(s.trip);
  const alertId = prev?.alert?.id;
  const token = s.card?.token ?? null;
  if (next?.ride && !prev?.ride) {
    if (s.subscription) {
      out.push({ type: 'http', method: 'POST', path: '/rides', then: 'ride',
        body: { subscription: s.subscription, trip: s.trip, tripName: s.trip.name, ride: rideBody(next.ride), alerts: !!s.alerts, ...(token && { activity: { token } }) } });
    }
    if (s.reminderId) out.push({ type: 'http', method: 'DELETE', path: `/reminders/${s.reminderId}?reason=started` });
  } else if (next?.ride && alertId && boardingBase(next) !== boardingBase(prev)) {
    out.push({ type: 'http', method: 'PUT', path: `/rides/${alertId}`, body: { ride: rideBody(next.ride) } });
  } else if (!next?.ride && alertId) {
    out.push({ type: 'http', method: 'DELETE', path: `/rides/${alertId}` });
  }
  if (next && !next.ride && tripStarted(next) && !tripStarted(prev) && s.reminderId) {
    out.push({ type: 'http', method: 'PUT', path: `/reminders/${s.reminderId}`, body: { started: { atStop: next.atStop } } });
  }
  if (s.card?.id) {
    if (next?.ride) {
      const { ride: r, phase, outlook } = planRide(next.ride, s.trip, docsMaps(s, shape), null, nowMs);
      out.push({ type: 'card', id: s.card.id, state: liveActivityState(r, phase, null, outlook, shape.walkAfter, nowMs) });
    } else if (!next || !tripStarted(next)) {
      out.push({ type: 'card', id: s.card.id, end: true });
    }
  }
  // The widget's request (2026-11-14): its followed state, as the page's syncWidget would write it
  // (widgetState); null (leave times) when the ride ended or the state has no ride or target (the
  // server refuses those). Only when it changed: each write reloads the widget, from iOS's budget.
  const followed = st => {
    const w = widgetState({ [s.tripRef]: st && { ...st, bellId: s.reminderId } }, [s.trip]);
    return w?.ride || w?.target ? w : null;
  };
  const widget = followed(next);
  if (stateSig(widget) !== stateSig(followed(prev))) out.push({ type: 'widget', state: widget });
  return out;
}

// The web app's (or a bell's) fields over what native code has gathered for the same trip; a new
// ride starts its matches over.
function armSession(s, web) {
  const same = s && s.tripRef != null && s.tripRef === web.tripRef;
  const fresh = !same || s.enRoute?.ride?.boardedAt !== web.enRoute?.ride?.boardedAt;
  // Both lists of cancelled first vehicles; one entry per trip.
  const dropped = [...new Map([...((same && s.dropped) || []), ...(web.dropped ?? [])].map(d => [d.tripId, d])).values()];
  return { geofence: { lastInside: null }, track: [], positions: [], docs: { p: [], s: [] }, fetched: {}, matched: {}, rejected: [], pending: null,
    ...(same && s), ...(same && fresh && { matched: {}, rejected: [] }), ...web, dropped };
}

const keepRecent = (list, nowMs, at) => list.filter(x => at(x) >= nowMs - BOARDING_KEEP_MIN * MIN);

// One step of the native boarding engine. Input (JSON): { session, event, nowMs, active (the
// app's page is open: it applies the changes and syncs the server and the card itself) }.
// Events: arm { session } (from the web app), disarm, geofence { inside }, location { samples },
// doc { key, doc } (a `wants.queries` answer), posted { id } (the ride POSTed), undo { undoId },
// take (the web app took the pending action), tick.
// Output (JSON): { session, wants, actions: [{ type: 'state', undoId, toast, state, base, from },
// { type: 'http', … }, { type: 'card', … }, { type: 'widget', state }, { type: 'log', line }] }.
export function nativeBoardingStep(input) {
  const { session, event, nowMs, active } = JSON.parse(input);
  const actions = [];
  const log = line => actions.push({ type: 'log', line });
  let s = session;
  switch (event.type) {
    case 'arm': s = { ...armSession(s, boardingSession(event.session)), armed: boardingBase(event.session.enRoute) }; break;
    case 'bell': {
      // An auto-bell's leave card started with the page closed: its bell (POST /bells), with the
      // page's last `defaults` ({ trips, subscription, slack, alerts }). Not over a started trip.
      const { bell: b, defaults: d, card } = event;
      const trip = d?.trips?.find(t => t.id === b.tripRef);
      if (!trip || (s?.enRoute && tripStarted(s.enRoute))) break;
      s = { ...armSession(s, boardingSession({
        on: true, tripRef: b.tripRef, trip, timingIdx: b.timingIdx, slack: d.slack, alerts: d.alerts, subscription: d.subscription, card,
        reminderId: b.id, window: boardingWindow(b.leaveBy, b.dep), enRoute: pinTarget(null, { key: b.key, legs: b.legs }, nowMs),
      })), armed: null }; // the page armed nothing for this bell
      log(`armed from the bell for ${trip.name}`);
      break;
    }
    case 'disarm': s = null; break;
    case 'take': if (s) s = { ...s, pending: null }; break;
    case 'undo':
      if (s?.pending?.undoId === event.undoId) {
        s = { ...s, enRoute: s.pending.undo, rejected: [...s.rejected, s.pending.sig].filter(Boolean), pending: null };
        log('undone');
      }
      break;
    case 'posted':
      if (s?.enRoute?.ride) {
        const sync = `${syncLegs(s.enRoute.ride)}|${!!s.alerts}|${s.card?.token ?? null}`;
        s = { ...s, enRoute: { ...s.enRoute, alert: { id: event.id, sync } } };
        if (s.pending?.state?.ride?.boardedAt === s.enRoute.ride.boardedAt) s.pending = { ...s.pending, state: s.enRoute };
      }
      break;
    case 'location':
      if (s) s = { ...s, track: keepRecent([...s.track, ...event.samples], nowMs, p => p.t) };
      break;
    case 'doc':
      if (s) {
        const k = event.key;
        const docs = { p: [...(s.docs.p ?? [])], s: [...(s.docs.s ?? [])] };
        let positions = s.positions;
        if (k[0] === 'v') positions = keepRecent([...positions, ...vehiclePositions(event.doc)], nowMs, p => p.updatedAt);
        else docs[k[0]][Number(k.slice(1))] = event.doc;
        s = { ...s, docs, positions, fetched: { ...s.fetched, [k]: nowMs } };
      }
      break;
    default: break;
  }
  if (!s) return JSON.stringify({ session: null, wants: boardingWants(null, nowMs), actions });
  // Trip ids repeat the next day: forgotten as the page forgets them.
  if (s.dropped?.length) s = { ...s, dropped: s.dropped.filter(d => cancelledKept(d.dep, nowMs)) };
  const commit = (next, toast, sig, what, extra = {}) => {
    const prev = s.enRoute;
    const pending = { undoId: `${nowMs}:${what}`, tripRef: s.tripRef, tripName: s.trip.name, toast, at: nowMs, state: next, base: boardingBase(prev), from: s.pending?.from ?? s.armed ?? boardingBase(prev), undo: prev, sig, ...(s.pending?.cancelled && { cancelled: s.pending.cancelled }), ...extra };
    s = { ...s, enRoute: next, pending };
    actions.push({ type: 'state', ...pending });
    if (!active) actions.push(...closedAppActions(s, prev, next, nowMs));
  };
  const shape = tripShape(s.trip);
  if (event.type === 'geofence') {
    const was = s.geofence?.lastInside;
    s = { ...s, geofence: { lastInside: !!event.inside } };
    if (was === false && event.inside) {
      const next = geofenceEntered(s.enRoute, s.window, shape.walkBefore, nowMs);
      log(`geofence entered${next === s.enRoute ? ' (ignored)' : ''}`);
      if (next !== s.enRoute) commit(next, 'At the stop (location)', null, 'stop');
    } else log(`geofence ${event.inside ? 'inside' : 'outside'}${was == null ? ' (initial)' : ''}`);
  }
  // Walking after "Leaving now": the real arrival replaces the estimate, earlier or later. Once
  // per walk: undone, it isn't taken again (`sig`).
  if (event.type === 'location' && s.on && s.enRoute?.kind === 'leaving' && !s.enRoute.ride && !s.enRoute.asking
    && enRouteActive(s.enRoute, shape.walkAfter, nowMs)) {
    const board = pointsOf(s)[0]?.board;
    const t = board ? gpsArrival(s.track, board, s.enRoute.at - 2 * MIN) : null;
    const sig = `arrive:${s.enRoute.at}`;
    if (t != null && !s.rejected.includes(sig) && s.pending?.sig !== sig) { // pending: not taken by the page yet
      log(`gps arrival ${new Date(t).toISOString()}`);
      commit({ ...s.enRoute, kind: 'stop', atStop: t }, 'At the stop (location)', sig, 'stop');
    }
  }
  let st = s.enRoute;
  if (!st || !s.on) return JSON.stringify({ session: s, wants: boardingWants(s, nowMs), actions });
  const maps = docsMaps(s, shape);
  // The ride as re-planned stays in the session, as the server keeps its own: a look after the
  // replacement left (or once the MBTA drops the cancelled record) still finds the rider on it. The
  // page is told only with a verdict (`commit`), from the state it armed (`armed`).
  if (st.ride) {
    const fresh = shape.transit.every((_, i) => nowMs - (s.fetched?.[`p${i}`] ?? -Infinity) < 2 * DOCS_POLL_MS);
    const { ride } = planRide(st.ride, s.trip, maps, null, nowMs, { fresh });
    if (planKey(ride) !== planKey(st.ride)) {
      st = { ...st, ride };
      s = { ...s, enRoute: st };
    }
  }
  // The first vehicles known cancelled (`s.dropped`) aren't offered again from the schedule.
  const vehiclesNow = () => {
    const known = knownCancelled(rideOf(s, maps, shape, nowMs), (s.dropped ?? []).map(d => d.tripId));
    return withoutCancelled(tripVehicles(shape.transit, maps, null, nowMs), known, maps, shape.transit);
  };
  let vehiclesByLeg = vehiclesNow();
  // The app closed: boarding at the departure, as the app does it.
  if (!active && !st.ride && st.kind !== 'track') {
    const rowsFor = state => tripRows(s.trip, vehiclesByLeg, s.timingIdx ?? 0, nowMs, s.slack ?? 0, 4, state);
    if (st.target && firstCancelled(st.target.legs, shape.transit[0], maps[0], nowMs)) {
      // Never boarded: on to the next ride. The page gets the cancelled one with the change.
      const cancelled = cancelledEntry(st);
      s = { ...s, dropped: [...(s.dropped ?? []), { tripId: cancelled.legs[0].tripId, dep: cancelled.firstDep }] };
      vehiclesByLeg = vehiclesNow();
      const rest = cancelTarget(st, nowMs);
      log('the ride was cancelled');
      commit(advanceEnRoute(rest, rowsFor(rest), nowMs), null, null, 'cancelled', { cancelled });
    } else {
      const next = advanceEnRoute(st, rowsFor(st), nowMs);
      if (next.ride) { log('boarded at the departure'); commit(next, null, null, 'board'); } else s = { ...s, enRoute: next };
    }
    st = s.enRoute;
  }
  // Matching.
  const ride = rideOf(s, maps, shape, nowMs);
  const phase = ride ? ridePhase(ride, shape.walkAfter, nowMs) : null;
  let leg = 0;
  let mode = null;
  if (ride && (phase.kind === 'riding' || phase.kind === 'transfer')) {
    leg = phase.leg;
    const L = ride.legs[leg];
    if (phase.kind === 'transfer' || (!s.matched[leg] && nowMs < L.dep + BOARD_CHECK_MIN * MIN)) mode = 'board';
    else if (s.matched[leg]) mode = 'ride';
  } else if (!ride && st.kind !== 'track' && st.target) mode = 'board';
  const pts = pointsOf(s);
  if (mode && pts[leg]?.board) {
    const L = ride ? ride.legs[leg] : st.target.legs[0];
    const since = ride
      ? (mode === 'ride' ? L.dep - 2 * MIN : leg > 0 ? (ride.legs[leg - 1].off ?? ride.legs[leg - 1].arr) - 2 * MIN : L.dep - 15 * MIN)
      : Math.min(st.atStop, nowMs) - 2 * MIN;
    const candidates = (vehiclesByLeg[leg] ?? []).filter(x => x.dep >= nowMs - PREVIOUS_MINUTES * MIN && x.dep <= nowMs + 30 * MIN).map(x => x.tripId);
    const v = matchVehicle(s.track, s.positions, {
      mode, stop: pts[leg].board, planned: L.tripId, candidates, bus: vehicleNoun(L) === 'bus', since, nowMs, rideTripId: s.matched[leg] ?? L.tripId,
    });
    if (v.kind !== 'none') {
      log(`leg ${leg} ${v.kind}${v.tripId ? ` ${v.tripId}` : ''} (planned ${L.tripId}) meters ${(v.meters ?? []).join(',')}`);
      if (v.kind === 'boarded') s = { ...s, matched: { ...s.matched, [leg]: v.tripId } };
      const r = applyVerdict(s, v, { st, ride, leg, shape, vehiclesByLeg }, nowMs);
      if (r?.sig && s.rejected.includes(r.sig)) log('undone before: ignored');
      else if (r) commit(r.state, r.toast, r.sig, v.kind);
    }
  }
  return JSON.stringify({ session: s, wants: boardingWants(s, nowMs), actions });
}

// ---------- route map (DESIGN.md "Route map") ----------
// An SVG outline of a trip at true positions (no street map): each leg's route shape trimmed to
// its boarding and drop-off stops, the walks between, the phone's location and the vehicles on
// the legs. Pure geometry here; index.html draws it. Requests carry route and direction only.

// A leg's shape request: the route's patterns with their representative trip's shape and stops
// (the main route only; `also` routes run the same street between the leg's stops).
export function shapesQuery(route, directionId) {
  return {
    'filter[route]': route, 'filter[direction_id]': String(directionId), include: 'representative_trip.shape,representative_trip.stops',
    'fields[route_pattern]': 'typicality,canonical,sort_order', 'fields[trip]': '', 'fields[shape]': 'polyline', 'fields[stop]': 'name,latitude,longitude',
  };
}

// A Google encoded polyline (precision 5) → [{ lat, lon }].
export function decodePolyline(str) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  while (i < (str?.length ?? 0)) {
    for (const k of [0, 1]) {
      let b, shift = 0, r = 0;
      do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << shift; shift += 5; } while (b >= 32 && i < str.length);
      const d = r & 1 ? ~(r >> 1) : r >> 1;
      if (k) lon += d; else lat += d;
    }
    out.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return out;
}

const round5 = x => (Number.isFinite(x) ? Math.round(x * 1e5) / 1e5 : null);
// The shapes doc (shapesQuery) trimmed for keeping on the phone:
// { patterns: [{ id, canonical, typicality, sort, polyline, stops: [id] }], stops: { id: { name, lat, lon, parent } } }.
export function trimShapesDoc(doc) {
  const inc = new Map((doc?.included ?? []).map(x => [`${x.type}/${x.id}`, x]));
  const stops = {};
  const patterns = [];
  for (const p of doc?.data ?? []) {
    const trip = inc.get(`trip/${p.relationships?.representative_trip?.data?.id}`);
    const polyline = inc.get(`shape/${trip?.relationships?.shape?.data?.id}`)?.attributes?.polyline;
    const ids = (trip?.relationships?.stops?.data ?? []).map(s => s.id);
    if (!polyline || !ids.length) continue;
    for (const id of ids) {
      const s = inc.get(`stop/${id}`);
      if (!s || stops[id]) continue;
      stops[id] = { name: s.attributes?.name ?? id, lat: round5(s.attributes?.latitude), lon: round5(s.attributes?.longitude), parent: s.relationships?.parent_station?.data?.id ?? null };
    }
    const a = p.attributes ?? {};
    patterns.push({ id: p.id, canonical: a.canonical === true, typicality: a.typicality ?? null, sort: a.sort_order ?? null, polyline, stops: ids });
  }
  return { patterns, stops };
}

// The pattern serving `stop` and then `alight` (a stop id or its parent station's id): canonical
// first, then the most typical, then MBTA sort order. { pattern, from, to } or null.
export function pickPattern(shapes, stop, alight) {
  const is = (id, x) => id === x || shapes?.stops?.[id]?.parent === x;
  const rank = p => [p.canonical ? 0 : 1, p.typicality ?? 99, p.sort ?? Infinity];
  let best = null;
  for (const pattern of shapes?.patterns ?? []) {
    const from = pattern.stops.findIndex(id => is(id, stop));
    if (from < 0) continue;
    const to = pattern.stops.findIndex((id, i) => i > from && is(id, alight));
    if (to < 0) continue;
    const r = rank(pattern);
    const k = best ? r.findIndex((v, i) => v !== best.r[i]) : -1;
    if (!best || (k >= 0 && r[k] < best.r[k])) best = { pattern, from, to, r };
  }
  return best && { pattern: best.pattern, from: best.from, to: best.to };
}

// Meters east (x) and south (y) of an origin, so the SVG's y grows downward with north up.
const EARTH_M = 6_371_000;
export function projector(lat0, lon0) {
  const k = Math.cos((lat0 * Math.PI) / 180), rad = Math.PI / 180;
  return {
    toXY: p => ({ x: EARTH_M * (p.lon - lon0) * rad * k, y: -EARTH_M * (p.lat - lat0) * rad }),
    toLatLon: q => ({ lat: lat0 - q.y / (EARTH_M * rad), lon: lon0 + q.x / (EARTH_M * rad * k) }),
  };
}

// The point of `path` ([{x, y}]) nearest `p`, searching segments from `fromIndex`:
// on the first one from `fromT`: { index (segment start), t, point, along (meters from the path's
// start), meters (off the path) }.
export function nearestOnPath(path, p, fromIndex = 0, fromT = 0) {
  let along = 0, best = null;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
    if (i >= fromIndex) {
      const t0 = i === fromIndex ? fromT : 0;
      const t = len2 ? Math.max(t0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : t0;
      const point = { x: a.x + t * dx, y: a.y + t * dy };
      const meters = Math.hypot(p.x - point.x, p.y - point.y);
      if (!best || meters < best.meters) best = { index: i, t, point, along: along + t * len, meters };
    }
    along += len;
  }
  if (!best && path.length) {
    const point = path[path.length - 1];
    best = { index: path.length - 1, t: 0, point, along, meters: Math.hypot(p.x - point.x, p.y - point.y) };
  }
  return best;
}

// The point `along` meters from `path`'s start (nearestOnPath's `along`, inverted), clamped to
// the path: { x, y } (null for an empty or absent path).
export function pointAtAlong(path, along) {
  if (!path?.length) return null;
  if (path.length === 1 || !(along > 0)) return { x: path[0].x, y: path[0].y };
  let left = along;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!len) continue; // a duplicate point: no meters of its own
    if (left <= len) return { x: a.x + (b.x - a.x) * (left / len), y: a.y + (b.y - a.y) * (left / len) };
    left -= len;
  }
  const last = path[path.length - 1];
  return { x: last.x, y: last.y };
}

// The direction of travel at `along` meters into `path` (the vehicles' glide, 2026-11-21): degrees,
// as pathHeading, pointing along the route 1 m on (a corner turns at the corner's point); null at
// the path's end or with nothing to point along.
const HEADING_LOOKAHEAD_METERS = 1;
export function headingAtAlong(path, along) {
  if (!(path?.length >= 2) || !Number.isFinite(along)) return null;
  const a = pointAtAlong(path, along), b = pointAtAlong(path, along + HEADING_LOOKAHEAD_METERS);
  if (!a || !b) return null;
  const dx = b.x - a.x, dy = b.y - a.y;
  return dx || dy ? Math.atan2(dy, dx) * 180 / Math.PI : null;
}

// `path` from the point nearest `a` to the point nearest `b` after it (loops and out-and-back
// routes pass near `b` before `a`): the sub-path with its projected ends, and the ends' `along`.
export function trimPath(path, a, b) {
  const { stretch, from, to } = splitPath(path, a, b);
  return { path: stretch, from, to };
}
// `path` cut at the points nearest `a` and `b` (as trimPath): the part before `a`, the stretch
// between, the part after `b` (before / after: [] when shorter than 2 distinct points).
export function splitPath(path, a, b) {
  const na = nearestOnPath(path, a);
  const nb = nearestOnPath(path, b, na.index, na.t);
  const part = pts => (pts.some(p => p.x !== pts[0].x || p.y !== pts[0].y) ? pts : []);
  return {
    before: part([...path.slice(0, na.index + 1), na.point]),
    stretch: [na.point, ...path.slice(na.index + 1, nb.index + 1), nb.point],
    after: part([nb.point, ...path.slice(nb.index + 1)]),
    from: na.along, to: nb.along,
  };
}

// The vehicles ([{ id, tripId, lat, lon, updatedAt }], projected by `proj`) on the stretch of
// `path` between `fromAlong` and `toAlong`, fresh and within `maxMeters` of it, with their point,
// heading and `along` (meters from `path`'s start).
export const STRETCH_METERS = 150;
export const vehicleFresh = (updatedAt, nowMs) => nowMs - updatedAt <= VEHICLE_FRESH_SECONDS * 1000;
export function vehiclesOnStretch(vehicles, path, fromAlong, toAlong, proj, nowMs, maxMeters = STRETCH_METERS) {
  const out = [];
  for (const v of vehicles ?? []) {
    if (!vehicleFresh(v.updatedAt, nowMs)) continue;
    const n = nearestOnPath(path, proj.toXY(v));
    if (!n || n.meters > maxMeters || n.along < fromAlong - 1 || n.along > toAlong + 1) continue;
    out.push({ ...v, point: n.point, heading: pathHeading(path, n.index), along: n.along });
  }
  return out;
}

// The direction of travel along `path` at segment `index`, in degrees in the view's coordinates
// (0: east, 90: south, as SVG rotates): the nearest segment with a length, ahead then behind.
export function pathHeading(path, index) {
  const seg = k => { const a = path[k], b = path[k + 1]; return a && b && (b.x !== a.x || b.y !== a.y) ? Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI : null; };
  for (let k = index; k < path.length - 1; k++) { const h = seg(k); if (h != null) return h; }
  for (let k = Math.min(index - 1, path.length - 2); k >= 0; k--) { const h = seg(k); if (h != null) return h; }
  return 0;
}

// Your vehicle at your position (2026-11-12): while riding, the ridden vehicle's marker goes to
// the phone's GPS fix, snapped onto the leg's stretch, since MBTA positions lag (track circuits,
// the 10 s poll, up to 90 s old). A fix counts when its accuracy is within 50 m (GPS_MAX_ACCURACY_METERS), it's at most
// 10 s old, it's within 75 m of the line, the vehicle has left the boarding stop (`left`, or its MBTA
// position more than 50 m past it: vehicleLeftBoarding; `vehicle` is { x, y, at? }) and the
// vehicle's MBTA position is within 1 km. Without one, the last counted point (`hold`) stays until
// the MBTA position passes it along the line or 60 s go by, so the marker never moves back.
export const RIDE_GPS_MAX_AGE_MS = 10_000;
export const RIDE_GPS_LINE_METERS = 75;
export const RIDE_GPS_VEHICLE_METERS = 1000;
export const RIDE_GPS_HOLD_MS = 60_000;
export const RIDE_LEFT_METERS = 50;
// The ridden vehicle's MBTA position past the boarding stop (2026-11-18): fresh and within
// STRETCH_METERS of the stretch (as vehiclesOnStretch), more than RIDE_LEFT_METERS along it (`path`
// starts at the boarding stop). vehicle: { x, y, at } (at: its updatedAt) or null.
export function vehicleLeftBoarding(path, vehicle, nowMs) {
  if (!vehicle || !path || path.length < 2) return false;
  if (!vehicleFresh(vehicle.at, nowMs)) return false;
  const n = nearestOnPath(path, vehicle);
  return !!n && n.meters <= STRETCH_METERS && n.along > RIDE_LEFT_METERS;
}
// path: the ridden stretch [{ x, y }]; fix: { x, y, accuracy, at } or null; vehicle: the ride's
// MBTA position { x, y } or null (not in /vehicles: no marker); hold: { x, y, at } or null.
// → { point, heading, hold, along }: point null keeps the MBTA marker; `along` is the point's
// meters from `path`'s start, as the projection found them (the pass it chose on a path that
// passes a point twice), for the map model to add to the stretch's own start.
export function rideMarker({ path, fix, vehicle, left, hold, nowMs }) {
  const none = { point: null, heading: 0, hold: null, along: null };
  if (!vehicle || !path || path.length < 2) return none;
  const held = hold ? nearestOnPath(path, hold) : null;
  const usable = fix && fix.accuracy <= GPS_MAX_ACCURACY_METERS && nowMs - fix.at <= RIDE_GPS_MAX_AGE_MS
    && Math.hypot(fix.x - vehicle.x, fix.y - vehicle.y) <= RIDE_GPS_VEHICLE_METERS
    && (left || vehicleLeftBoarding(path, vehicle, nowMs));
  const snap = usable ? nearestOnPath(path, fix) : null;
  if (snap && snap.meters <= RIDE_GPS_LINE_METERS) {
    const use = held && held.along > snap.along ? held : snap;
    return { point: use.point, heading: pathHeading(path, use.index), hold: { x: use.point.x, y: use.point.y, at: fix.at }, along: use.along };
  }
  if (held && nowMs - hold.at < RIDE_GPS_HOLD_MS && nearestOnPath(path, vehicle).along < held.along) {
    return { point: held.point, heading: pathHeading(path, held.index), hold, along: held.along };
  }
  return none;
}

// Zoomed out (2026-11-09): the view wider than ZOOMED_OUT times the trip's fit. Then only your
// ride's vehicle shows (`mine`), and with no ride of yours the maps skip the /vehicles poll.
export const ZOOMED_OUT = 1.5;
export const zoomedOut = (view, fit) => !!(view && fit) && view.w > fit.w * ZOOMED_OUT;
export const vehicleShown = (vehicle, out) => !out || !!vehicle.mine;
// The share page's vehicles (2026-12-22): per leg, only the one the ride is on or expected to take
// (`mine[i]`: its trip id), none on the legs before `finished`.
export const ownVehicles = (vehicles, mine, finished = 0) => mine.map((tripId, i) => (tripId && i >= finished ? (vehicles?.[i] ?? []).filter(v => v.tripId === tripId) : []));

// The view box ({ x, y, w, h }, meters) around `points`: padded, at least `minSpan` wide and
// tall, widened or heightened to `aspect` (width / height). `boxes` ([{ x, y, left, right, up,
// down }], the point in meters, the sides in pixels; `up` is north) with the map's `width` in
// pixels: marks of a fixed pixel size (the route map's pins and their labels, 2026-11-09) fit
// too, refit until it settles since meters per pixel follow the view.
export function fitView(points, { pad = 0.1, minSpan = 400, aspect = 1, boxes = [], width = null } = {}) {
  if (boxes.length && width > 0) {
    const base = [...points, ...boxes.map(b => ({ x: b.x, y: b.y }))];
    let v = fitView(base, { pad, minSpan, aspect });
    // Each pass falls a little short of the fixed point, so meters per pixel are taken 2% over.
    for (let k = 0; k < 12; k++) {
      const m = v.w * 1.02 / width;
      const next = fitView([...base, ...boxes.flatMap(b => [{ x: b.x - b.left * m, y: b.y - b.up * m }, { x: b.x + b.right * m, y: b.y + b.down * m }])], { pad, minSpan, aspect });
      const done = Math.abs(next.w - v.w) < v.w * 0.002;
      v = next;
      if (done) break;
    }
    return v;
  }
  if (!points.length) return { x: -minSpan / 2, y: -minSpan / 2, w: minSpan, h: minSpan / aspect };
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  let w = Math.max((x1 - x0) * (1 + 2 * pad), minSpan), h = Math.max((y1 - y0) * (1 + 2 * pad), minSpan);
  if (w / h > aspect) h = w / aspect; else w = h * aspect;
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
}

// Pinch and drag limits for a fitted view: zoom in to `minSpan` meters, out to twice the fit,
// with the center kept within the fit grown by its own size on each side. With `area` (the
// region the base map bounds, areaRect: the farthest commuter rail stations, 2 km more;
// 2026-11-09): the bound is the area united with the fit, the view's edges stay inside it
// (`edges`; a view wider than it on one axis is centered there), and zooming out stops when all
// of it fits a view of `aspect` (width / height). Until 2026-11-09 the center only, 5 km more.
export function viewLimits(fit, { minSpan = 150, area = null, aspect = fit.w / fit.h } = {}) {
  if (!area) return { minSpan, maxSpan: fit.w * 2, bounds: { x: fit.x - fit.w, y: fit.y - fit.h, w: fit.w * 3, h: fit.h * 3 } };
  const x0 = Math.min(fit.x, area.x), y0 = Math.min(fit.y, area.y);
  const x1 = Math.max(fit.x + fit.w, area.x + area.w), y1 = Math.max(fit.y + fit.h, area.y + area.h);
  const bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  return { minSpan, maxSpan: Math.max(bounds.w, bounds.h * aspect), bounds, edges: true };
}
// The base map's `reach` ([w, s, e, n], degrees: the commuter rail stops' box) in a map's meters
// (`proj`), grown by `margin` meters on each side. Null without a valid reach.
export const REACH_MARGIN = 2000;
export function areaRect(reach, proj, margin = REACH_MARGIN) {
  if (!validReach(reach)) return null;
  const [w, s, e, n] = reach;
  const a = proj.toXY({ lat: n, lon: w }), b = proj.toXY({ lat: s, lon: e });
  return { x: a.x - margin, y: a.y - margin, w: b.x - a.x + 2 * margin, h: b.y - a.y + 2 * margin };
}
const validReach = reach => Array.isArray(reach) && reach.length === 4 && reach.every(Number.isFinite);
// Whether `p` ({ lat, lon }) is inside `reach` grown by `margin` meters (2026-11-09: outside it,
// the maps leave your location out and locate is off). An invalid reach (no base map): inside.
export function insideReach(reach, p, margin = REACH_MARGIN) {
  if (!validReach(reach)) return true;
  if (!Number.isFinite(p?.lat) || !Number.isFinite(p?.lon)) return false;
  const [w, s, e, n] = reach;
  const dLat = margin / 111_320, dLon = margin / (111_320 * Math.cos((p.lat * Math.PI) / 180));
  return p.lat >= s - dLat && p.lat <= n + dLat && p.lon >= w - dLon && p.lon <= e + dLon;
}
// The whole map (2026-11-09, the sheet's whole-map button): fully zoomed out, centered on the
// bound, for a view of `aspect` (width / height).
export function wholeView(limits, aspect) {
  const w = limits.maxSpan, h = w / aspect, b = limits.bounds;
  return clampView({ x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h }, limits);
}
// The maps' locate (2026-11-10): street and area spans, meters across the map's width; a
// recenter under FOLLOW_MIN_PX pixels is skipped.
export const FOLLOW_SPANS = { street: 400, area: 2000 };
export const FOLLOW_MIN_PX = 2;
// The level the next locate tap goes to: not following, street; following at a level, the other;
// after a pinch (level null), the one farther from `width` (the spans' midpoint decides).
export function nextFollowLevel({ following, level, width }) {
  if (!following) return 'street';
  if (level === 'street') return 'area';
  if (level === 'area') return 'street';
  return width < (FOLLOW_SPANS.street + FOLLOW_SPANS.area) / 2 ? 'area' : 'street';
}
// Follow the vehicle (2026-11-19): the ridden leg's follow mode. A bus follows at the street
// level, a subway or rail leg at the area level; `name` is the tight form for a bus ("Bus 132"),
// "the Orange Line" for rail (the dialog's and the labels' wording); `noun` vehicleNoun's ("bus", "train").
export function rideFollow(leg) {
  const noun = vehicleNoun(leg), bus = noun === 'bus';
  return { mode: bus ? 'bus' : 'rail', level: bus ? 'street' : 'area', name: bus ? vehicleLabel(leg) : `the ${lineLabel(leg)}`, noun };
}
// The point the follow mode centers on: the ridden vehicle of `leg` in the map model (at the
// GPS point when the fix counts, else the MBTA's position), or null without a position.
export function rideFollowTarget(model, leg) {
  const v = (model?.vehicles ?? []).find(x => x.mine && x.leg === leg);
  return v ? { x: v.x, y: v.y } : null;
}
// Whether a tap on the follow button asks first (2026-11-19): 'follow' once the question was
// answered (`stored`: "Just follow" saved), the location was asked or refused or is granted (`asked`
// this session, `off`, the Permissions API's `perm`, a fix `here`), else 'ask'.
export function followAsk({ stored = false, asked = false, off = false, perm = null, here = false } = {}) {
  return stored || asked || off || here || perm === 'denied' || perm === 'granted' ? 'follow' : 'ask';
}
// A view `span` meters wide (within the limits' spans) centered on `p` at `aspect`, kept inside
// the limits (clampView: near the bound's edge, `p` is off center).
export function viewAt(p, span, aspect, limits = null) {
  let w = span;
  if (limits) w = Math.min(Math.max(w, Math.min(limits.minSpan, limits.maxSpan)), limits.maxSpan);
  const h = w / aspect;
  return clampView({ x: p.x - w / 2, y: p.y - h / 2, w, h }, limits);
}
// How far apart two views' centers are, in pixels of a map `widthPx` wide showing view `a`.
export const viewShiftPx = (a, b, widthPx) =>
  Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2)) * (widthPx / a.w);
// `t` (0..1) eased out (cubic, clamped): the fit button's ease and the vehicles' glide.
export const easeOut = t => 1 - (1 - Math.min(Math.max(t, 0), 1)) ** 3;
// A view `t` (0..1) of the way from `from` to `to`, eased out (the fit button's animation).
export function easeView(from, to, t) {
  const k = easeOut(t);
  const mix = key => from[key] + (to[key] - from[key]) * k;
  return { x: mix('x'), y: mix('y'), w: mix('w'), h: mix('h') };
}
// The vehicles' glide between answers (2026-11-21): each is drawn where it was last drawn, eased
// along its own route to the answer's point, instead of stepping.
export const VEHICLE_GLIDE_MS = 2000; // the glide's length (easeOut)
export const VEHICLE_GLIDE_MAX_METERS = 1000; // a forward step past this snaps
// A path's identity across answers (the vehicles' glide, 2026-11-21): its point count and a hash of
// every point to 0.1 m (FNV-1a). The same route, stretch and origin comes back the same; a changed
// bend (not just its ends), stretch or origin does not, and the vehicle snaps rather than sliding
// across geometry it was not drawn on.
export function pathKey(path) {
  if (!(path?.length >= 2)) return '';
  let h = 0x811c9dc5; // FNV-1a's offset basis
  for (const p of path) {
    for (const q of [Math.round(p.x * 10), Math.round(p.y * 10)]) { h = Math.imul(h ^ (q & 0xffffffff), 0x01000193); }
  }
  return `${path.length}:${(h >>> 0).toString(36)}`;
}
// A vehicle's glide: from the point it was drawn at last (`prev`, { x, y } or null) at `fromAlong`
// on its route, to the answer's `along`, eased out over VEHICLE_GLIDE_MS. The progress is given
// (`fromAlong`, kept with the drawn point) rather than projected: a loop or an out-and-back route
// passes its points twice, and the point alone would land on the wrong pass. Null to snap: no
// previous drawing, a path too short, a move backwards or past the maximum, no finite numbers.
// The drawn point itself is the path's point at `fromAlong` (glideAt), so it is not kept here.
export function vehicleGlide({ prev, fromAlong, to, along, path, nowMs = 0, maxMeters = VEHICLE_GLIDE_MAX_METERS }) {
  if (!prev || !Number.isFinite(fromAlong) || !Number.isFinite(to?.x) || !Number.isFinite(to?.y) || !Number.isFinite(along) || (path?.length ?? 0) < 2) return null;
  const step = along - fromAlong;
  if (!(step > 0) || step > maxMeters) return null;
  return { path, fromAlong, toAlong: along, to: { x: to.x, y: to.y }, startedAt: nowMs };
}
// The point a glide is drawn at `nowMs`: { x, y, along, done } (at or past its end: the target).
export function glideAt(glide, nowMs) {
  const t = (nowMs - glide.startedAt) / VEHICLE_GLIDE_MS;
  if (!(t < 1)) return { x: glide.to.x, y: glide.to.y, along: glide.toAlong, done: true };
  const along = glide.fromAlong + (glide.toAlong - glide.fromAlong) * easeOut(t);
  return { ...pointAtAlong(glide.path, along), along, done: false };
}
function clampView(v, limits) {
  if (!limits) return v;
  if (limits.edges) {
    const b = limits.bounds;
    const axis = (pos, len, start, span) => (len <= span ? Math.min(Math.max(pos, start), start + span - len) : start + span / 2 - len / 2);
    return { x: axis(v.x, v.w, b.x, b.w), y: axis(v.y, v.h, b.y, b.h), w: v.w, h: v.h };
  }
  const cx = Math.min(Math.max(v.x + v.w / 2, limits.bounds.x), limits.bounds.x + limits.bounds.w);
  const cy = Math.min(Math.max(v.y + v.h / 2, limits.bounds.y), limits.bounds.y + limits.bounds.h);
  return { x: cx - v.w / 2, y: cy - v.h / 2, w: v.w, h: v.h };
}
// Zooms by `factor` (>1 zooms in) about the point (cx, cy) in view coordinates, which stays put.
export function zoomView(view, factor, cx, cy, limits) {
  const aspect = view.w / view.h;
  let w = view.w / factor;
  if (limits) w = Math.min(Math.max(w, Math.min(limits.minSpan, limits.maxSpan)), limits.maxSpan);
  const f = view.w / w, h = w / aspect;
  return clampView({ x: cx - (cx - view.x) / f, y: cy - (cy - view.y) / f, w, h }, limits);
}
// Moves the view by (dx, dy) meters (a drag to the right moves the map right: dx < 0 here).
export const panView = (view, dx, dy, limits) => clampView({ ...view, x: view.x + dx, y: view.y + dy }, limits);

// Taps on the route maps (2026-11-13): a drag starts past TAP_SLOP_PX; two taps within
// DOUBLE_TAP_MS and DOUBLE_TAP_PX zoom in TAP_ZOOM times about the point; two fingers down and up
// without moving (and no third) zoom out as much. Taps and points: { t (ms), x, y (client px) }.
export const TAP_SLOP_PX = 6;
export const DOUBLE_TAP_MS = 250;
export const DOUBLE_TAP_PX = 30;
export const TAP_ZOOM = 2;
export const TWO_FINGER_TAP_MS = 500;
export const doubleTap = (prev, cur) =>
  !!prev && cur.t - prev.t <= DOUBLE_TAP_MS && Math.hypot(cur.x - prev.x, cur.y - prev.y) <= DOUBLE_TAP_PX;
// `pointers`: the most fingers down during the gesture; `moved`: px; `ms`: first down to last up.
export const twoFingerTap = ({ pointers, moved, ms }) => pointers === 2 && moved < TAP_SLOP_PX && ms <= TWO_FINGER_TAP_MS;
// The wheel's zoom factor, or null to leave the wheel to the page. `plain`: a plain wheel zooms
// (the sheet); else only with ctrl (the main map; a trackpad pinch arrives as ctrl+wheel), in
// steps that follow the delta (a pinch sends many small ones).
export function wheelZoom({ deltaY, ctrlKey, plain }) {
  if (ctrlKey) return Math.min(1.25, Math.max(0.8, Math.exp(-deltaY / 100)));
  if (!plain) return null;
  return deltaY < 0 ? 1.25 : deltaY > 0 ? 0.8 : 1;
}

// The route map's two fits (2026-11-12): `trip` (the trip alone; the rest of the ride with
// fitFrom) and `me` (the trip and your location), me null when missing or less than ME_MIN times
// as wide as trip (the two would look the same).
export const ME_MIN = 1.1;
export const mapFits = (trip, me) => ({ trip, me: me && me.w >= trip.w * ME_MIN ? me : null });
// The first view: trip + me while it isn't zoomed out from the trip (ZOOMED_OUT), else the trip.
export const firstFit = fits => (fits.me && !zoomedOut(fits.me, fits.trip) ? 'me' : 'trip');
// The fit a mode shows ('first' | 'trip' | 'me'); 'me' without trip + me shows the trip.
export function fitChoice(fits, mode) {
  if (mode === 'first') return firstFit(fits);
  return mode === 'me' && fits.me ? 'me' : 'trip';
}
// The fit button's next tap, the mode it goes to: from a moved view the first view; at a fit the
// other one; null (the button hides) with nothing to switch to.
export function fitTap({ fits, mode, moved }) {
  if (moved) return 'first';
  if (!fits.me) return null;
  return fitChoice(fits, mode) === 'me' ? 'trip' : 'me';
}
// Two views a map `widthPx` wide shows alike: centers and widths under FOLLOW_MIN_PX apart (a
// refit or recenter that close is skipped).
export const sameView = (a, b, widthPx) =>
  Math.abs(a.w - b.w) * (widthPx / a.w) < FOLLOW_MIN_PX && viewShiftPx(a, b, widthPx) < FOLLOW_MIN_PX;

// Leg ends this close are one transfer: one dot if they share a name, else one label.
const MERGE_METERS = 250;
// The start and end pins (2026-11-09), in pixels: the pin's extent around its tip (a head of
// radius 8 at 16 px up, with its stroke), the label's offset and its width per character (12 px).
export const PIN_BOX = { left: 9, right: 9, up: 25, down: 1 };
export const PIN_LABEL_X = 11;
const PIN_LABEL_CHAR_PX = 7;
// A place's name on the map: up to its first comma ("243 Condor St, East Boston" → "243 Condor St").
export const placeLabel = name => (typeof name === 'string' && name.split(',')[0].trim()) || null;
const WALK_GAP_METERS = 25;
// The map's geometry, in meters from the first leg's boarding stop.
// legs: [{ route, direction_id, stop, alight, color, label }]; shapes[i]: a trimShapesDoc or
// null; fallback[i]: [{ id, name, lat, lon }] from boarding to drop-off (no shape), or null;
// start / end: { lat, lon, name? } (the walks to the first stop and from the last) or null;
// width: the map's width in pixels (the pins' room in the fit);
// finished: legs before this one are faded; vehicles[i]: vehiclePositions; mine[i]: a trip id.
// A bus leg with a shape (2026-11-09): its whole pattern, the parts outside the stretch as
// `off` legs (faded) and its other stops as `off` stops; vehicles from the line's start to the
// drop-off. The view still fits the stretches, walks and `fitAlso` only.
// → { origin, view, legs: [{ color, path, faded, off }], stops: [{ id, name, x, y, major, label, leg, color, off }],
//     walks: [{ from, to, kind }],
//     vehicles: [{ id, tripId, x, y, color, label, mine, leg, gps?, along, path, pathKey }] (`path`: the
//     drawn polyline it sits on, `along`: its meters from that path's start, `pathKey`: that polyline's
//     identity across answers; drawn by ui.js only, never serialized), here, ride,
//     places: [{ kind: 'start'|'end', x, y, onStop, label, side: 'left'|'right', faded }] }
// Places (2026-11-09): a pin at each end, at a walk's place (labeled, on the side away from the
// walk) or else on the first boarding / last drop-off stop (unlabeled: the stop's label names
// it); the start pin fades once the first leg is finished.
// incoming (2026-11-12, the main screen's map and the sheet): a rail leg's whole pattern too, for
// its vehicles (from the line's start to the drop-off) and its other stations (`off` stops), with
// no line outside the stretch (the base map's faint line is the track).
// also[i] (2026-11-12): [{ route, shapes }], the leg's `also` routes with their trimShapesDoc (null:
// skipped). Each one's pattern serving the leg's boarding stop and then its drop-off: a bus route's
// whole line faded (`off`) with its stops, a rail route's (with `incoming`) stations outside the
// stretch; its vehicles on its own pattern. Every vehicle goes on its route's pattern (one without
// a route, or whose route has none, on the leg's); a stop or station is drawn once per map (by id
// or parent station). Both default off: setup's maps keep the drawing above, stops not deduplicated.
// fits (2026-11-12): { trip, me } (mapFits), `view` the first of them (firstFit).
// ride (2026-11-12): { leg, fix: { lat, lon, accuracy, at } | null, left, hold: { lat, lon, at } | null },
// the leg being ridden (mine[leg] its trip): that vehicle at your GPS position (rideMarker), as
// `gps: true`, on that leg's vehicles' `path` and `along` basis (a forward switch between the two
// glides, a backward one snaps); out.ride: { gps, hold } (the hold in lat/lon, for the next draw),
// else null.
// fitFrom (2026-11-12, the main screen's map and the sheet while riding): the view fits the legs from this one
// on (their walks, the end walk and pin, `fitAlso`), the rest of the ride; 0 fits the whole trip.
export function routeMapModel({ legs, shapes = [], fallback = [], start = null, end = null, finished = 0, vehicles = [], mine = [], nowMs = 0, aspect = 1, width = null, fitAlso = [], fitFrom = 0, incoming = false, also = [], ride = null }) {
  const raw = legs.map((leg, i) => {
    const picked = shapes[i] ? pickPattern(shapes[i], leg.stop, leg.alight) : null;
    if (picked) {
      const st = picked.pattern.stops.slice(picked.from, picked.to + 1).map(id => ({ id, ...shapes[i].stops[id] })).filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lon));
      if (st.length >= 2) {
        // A bus leg's whole pattern (2026-11-09): its stops before and after the stretch, faded.
        const at = k => ({ id: picked.pattern.stops[k], ...shapes[i].stops[picked.pattern.stops[k]] });
        const ok = s => Number.isFinite(s.lat) && Number.isFinite(s.lon);
        const whole = isBusRoute(leg.route);
        const extend = whole || incoming; // a rail leg with `incoming`: its stations, no line
        const offBefore = extend ? picked.pattern.stops.slice(0, picked.from).map((_, k) => at(k)).filter(ok) : [];
        const offAfter = extend ? picked.pattern.stops.slice(picked.to + 1).map((_, k) => at(picked.to + 1 + k)).filter(ok) : [];
        const others = (also[i] ?? []).map(a => {
          const p = a?.shapes && a.route !== leg.route ? pickPattern(a.shapes, leg.stop, leg.alight) : null;
          return p ? { route: a.route, shapes: a.shapes, picked: p, bus: isBusRoute(a.route) } : null;
        }).filter(Boolean);
        return { leg, i, line: decodePolyline(picked.pattern.polyline), stops: st, whole, extend, offBefore, offAfter, others };
      }
    }
    const fb = (fallback[i] ?? []).filter(s => Number.isFinite(s?.lat) && Number.isFinite(s?.lon));
    return fb.length >= 2 ? { leg, i, line: null, stops: fb } : null;
  }).filter(Boolean);
  const o = raw[0]?.stops[0] ?? start ?? end;
  if (!o) { const view = fitView([], { aspect }); return { origin: null, view, fits: mapFits(view, null), legs: [], stops: [], walks: [], vehicles: [], here: null, places: [], ride: null }; }
  const proj = projector(o.lat, o.lon);
  // A { lat, lon, … } in the map's meters, keeping its other fields (the ride's fix and hold).
  const xy = q => q && Number.isFinite(q.lat) && Number.isFinite(q.lon) ? { ...q, ...proj.toXY(q) } : null;
  const out = { origin: { lat: o.lat, lon: o.lon }, legs: [], stops: [], walks: [], vehicles: [], here: null, places: [], ride: null };
  // Each stop or station once (by id or parent station), stretches' stops first; only with
  // `incoming` or `also` (setup's maps as before).
  const dedupe = incoming || also.some(a => a?.length);
  const seen = new Set();
  const see = s => { seen.add(s.id); if (s.parent) seen.add(s.parent); };
  const isSeen = s => seen.has(s.id) || (!!s.parent && seen.has(s.parent));
  raw.forEach(r => r.stops.forEach(see));
  const drawn = raw.map(r => {
    const pts = r.stops.map(s => proj.toXY(s));
    const full = r.line ? r.line.map(p => proj.toXY(p)) : null;
    const split = full ? splitPath(full, pts[0], pts.at(-1)) : null;
    const path = split ? split.stretch : pts;
    const length = path.reduce((m, p, k) => m + (k ? Math.hypot(p.x - path[k - 1].x, p.y - path[k - 1].y) : 0), 0);
    const color = r.leg.color ?? null;
    if (r.whole) for (const part of [split.before, split.after]) if (part.length) out.legs.push({ color, path: part, faded: true, off: true });
    out.legs.push({ color, path, faded: r.i < finished });
    const offStop = s => {
      if (dedupe && isSeen(s)) return;
      see(s);
      const p = proj.toXY(s);
      out.stops.push({ id: s.id, name: s.name, x: p.x, y: p.y, major: false, label: false, leg: r.i, color, off: true });
    };
    (r.offBefore ?? []).forEach(offStop);
    r.stops.forEach((s, k) => {
      const major = k === 0 || k === r.stops.length - 1;
      const p = major ? (k === 0 ? path[0] : path.at(-1)) : pts[k];
      const close = major ? out.stops.filter(x => x.major && x.leg !== r.i && Math.hypot(x.x - p.x, x.y - p.y) < MERGE_METERS) : [];
      if (close.some(x => x.name === s.name)) return;
      for (const x of close) x.label = false; // a transfer's two stops: the next leg's name only
      out.stops.push({ id: s.id, name: s.name, x: p.x, y: p.y, major, label: major, leg: r.i, color: r.leg.color ?? null });
    });
    (r.offAfter ?? []).forEach(offStop);
    // The line the vehicles are measured along: the whole pattern on a bus leg (or a rail one with
    // `incoming`), else the stretch. The ride marker uses it too, so a switch between your fix and
    // the MBTA's position is a move on one basis, not two (2026-11-21).
    const stretch = r.extend ? full : path;
    const place = (list, route, vehiclePath) => {
      const at = { path: vehiclePath, pathKey: pathKey(vehiclePath) };
      for (const v of list) out.vehicles.push({ id: v.id, tripId: v.tripId, x: v.point.x, y: v.point.y, heading: v.heading, color, label: vehicleRouteLabel(r.leg, v.route ?? route), mine: !!mine[r.i] && v.tripId === mine[r.i], leg: r.i, along: v.along, ...at });
    };
    const own = new Set((r.others ?? []).map(a => a.route));
    const legVehicles = vehicles[r.i] ?? [];
    // A bus leg (or a rail leg with `incoming`): vehicles from the line's start to the drop-off
    // (those coming toward the stop).
    const mainVehicles = legVehicles.filter(v => !v.route || !own.has(v.route));
    place(r.extend ? vehiclesOnStretch(mainVehicles, stretch, 0, split.to, proj, nowMs) : vehiclesOnStretch(mainVehicles, stretch, 0, length, proj, nowMs), undefined, stretch);
    for (const a of r.others ?? []) {
      const line = decodePolyline(a.picked.pattern.polyline).map(p => proj.toXY(p));
      if (line.length < 2) continue;
      const cut = splitPath(line, pts[0], pts.at(-1));
      const ext = a.bus || incoming;
      if (a.bus) out.legs.push({ color, path: line, faded: true, off: true });
      const stop = k => ({ id: a.picked.pattern.stops[k], ...a.shapes.stops[a.picked.pattern.stops[k]] });
      const ok = s => Number.isFinite(s.lat) && Number.isFinite(s.lon);
      const ks = a.picked.pattern.stops.map((_, k) => k);
      if (a.bus) ks.map(stop).filter(ok).forEach(offStop);
      else if (incoming) ks.filter(k => k < a.picked.from || k > a.picked.to).map(stop).filter(ok).forEach(offStop);
      const mineRoute = legVehicles.filter(v => v.route === a.route);
      place(ext ? vehiclesOnStretch(mineRoute, line, 0, cut.to, proj, nowMs) : vehiclesOnStretch(mineRoute, line, cut.from, cut.to, proj, nowMs), a.route, line);
    }
    // The ridden vehicle at your GPS position (2026-11-12; rideMarker).
    if (ride && r.i === ride.leg && mine[r.i]) {
      const v = legVehicles.find(x => x.tripId === mine[r.i]);
      const m = rideMarker({ path, nowMs, left: ride.left, vehicle: v ? { ...proj.toXY(v), at: v.updatedAt } : null, fix: xy(ride.fix), hold: xy(ride.hold) });
      out.ride = { gps: !!m.point, hold: m.hold && { ...proj.toLatLon(m.hold), at: m.hold.at } };
      if (m.point) {
        const k = out.vehicles.findIndex(x => x.mine && x.id === v.id);
        // The marker's progress on the same line as the leg's vehicles: rideMarker's `along` is on
        // the stretch (`path`) and the stretch starts `split.from` meters into the whole pattern,
        // added exactly, with no second projection of the point (2026-11-21).
        const rideAlong = m.along + (r.extend ? split.from : 0);
        const at = { x: m.point.x, y: m.point.y, heading: m.heading, gps: true, along: rideAlong, path: stretch, pathKey: pathKey(stretch) };
        if (k >= 0) out.vehicles[k] = { ...out.vehicles[k], ...at };
        else out.vehicles.push({ id: v.id, tripId: v.tripId, ...at, color, label: vehicleRouteLabel(r.leg, v.route), mine: true, leg: r.i });
      }
    }
    return path;
  });
  const fitWalks = [];
  for (let k = 0; k + 1 < drawn.length; k++) {
    const a = drawn[k].at(-1), b = drawn[k + 1][0];
    if (Math.hypot(a.x - b.x, a.y - b.y) > WALK_GAP_METERS) {
      out.walks.push({ from: a, to: b, kind: 'transfer' });
      if (raw[k].i >= fitFrom) fitWalks.push(a, b);
    }
  }
  if (start && drawn.length) { const p = proj.toXY(start); out.walks.push({ from: p, to: drawn[0][0], kind: 'start' }); if (fitFrom <= 0) fitWalks.push(p, drawn[0][0]); }
  if (end && drawn.length) { const p = proj.toXY(end); out.walks.push({ from: drawn.at(-1).at(-1), to: p, kind: 'end' }); fitWalks.push(drawn.at(-1).at(-1), p); }
  if (drawn.length) {
    const place = (kind, at, stop, faded) => {
      if (!at) return { kind, x: stop.x, y: stop.y, onStop: true, label: null, side: 'right', faded };
      const p = proj.toXY(at);
      return { kind, x: p.x, y: p.y, onStop: false, label: placeLabel(at.name), side: stop.x > p.x ? 'left' : 'right', faded };
    };
    out.places.push(place('start', start, drawn[0][0], finished > 0), place('end', end, drawn.at(-1).at(-1), false));
  }
  out.vehicles.sort((a, b) => a.mine - b.mine); // yours drawn last, on top
  out.legs.sort((a, b) => !!b.off - !!a.off); // faded line ends beneath every leg's stretch
  // `fitAlso` ({ lat, lon }): in the fit, drawn by the caller (the phone's location, 2026-11-09:
  // no walk to the first stop, only the dot).
  const extra = drawn.length ? fitAlso.filter(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon)).map(p => proj.toXY(p)) : [];
  // The rest of the ride; all of it when no leg is left from fitFrom (a stale index).
  const rest = drawn.filter((_, k) => raw[k].i >= fitFrom);
  const fitPaths = rest.length ? rest : drawn;
  const boxes = out.places.filter(pl => !rest.length || fitFrom <= 0 || pl.kind !== 'start').map(pl => {
    const b = { x: pl.x, y: pl.y, ...PIN_BOX };
    if (pl.label) b[pl.side] = Math.max(b[pl.side], PIN_LABEL_X + PIN_LABEL_CHAR_PX * pl.label.length + 2);
    return b;
  });
  // The two fits (2026-11-12): the trip alone, and the trip with your location (`fitAlso`); the
  // first view is trip + me only while near (mapFits, firstFit).
  const base = [...fitPaths.flat(), ...(rest.length ? fitWalks : out.walks.flatMap(w => [w.from, w.to]))];
  const trip = fitView(base, { aspect, boxes, width });
  // You inside the trip's points' box: the same fit, so none (fitView's passes are the cost).
  const xs = base.map(q => q.x), ys = base.map(q => q.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const outside = extra.filter(q => q.x < x0 || q.x > x1 || q.y < y0 || q.y > y1);
  const me = outside.length ? fitView([...base, ...outside], { aspect, boxes, width }) : null;
  out.fits = mapFits(trip, me);
  out.view = out.fits[firstFit(out.fits)];
  return out;
}
// A leg's stops from a kept /stops list (trimStopsDoc; a stop matches by id or child id), from
// boarding to drop-off: [{ id, name, lat, lon }], or null (the route map's straight-line fallback).
export function stopListStretch(stopsDoc, stop, alight) {
  const list = (stopsDoc?.data ?? []).map(s => ({ id: s.id, name: s.attributes?.name ?? s.id, lat: s.attributes?.latitude, lon: s.attributes?.longitude, kids: (s.relationships?.child_stops?.data ?? []).map(c => c.id) }));
  const at = (x, from) => list.findIndex((s, i) => i >= from && (s.id === x || s.kids.includes(x)));
  const a = at(stop, 0), b = a < 0 ? -1 : at(alight, a + 1);
  return b < 0 ? null : list.slice(a, b + 1).map(({ kids, ...s }) => s);
}
// The phone's location in the map's coordinates (it stays on the phone).
export const mapPoint = (model, p) => (model?.origin && p ? projector(model.origin.lat, model.origin.lon).toXY(p) : null);

const STOP_DOT_PX = 10, STOP_RING_PX = 12;
// The route map's stops to draw at `ppm` pixels per meter: every leg end (major) and `keep` (a
// selected stop) always; an intermediate stop only with room for its dot: at least 12 px from
// the last one drawn when that is a large ring (a leg end or transfer, on any leg; a ring's edge
// plus a dot's) or 10 px when it's a small dot on its leg (two dots' edges), and 12 px from
// its leg's next end. Positions aren't moved. As the legs bar's LegsBar.shown (RideViews.swift).
// `stops`: routeMapModel's, in leg order. → Set of indices.
export function stopsToShow(stops, ppm, { keep = null } = {}) {
  const shown = new Set();
  const far = (a, b, px) => Math.hypot(a.x - b.x, a.y - b.y) * ppm >= px;
  let last = null;
  stops.forEach((st, i) => {
    if (st.major || st.id === keep) { shown.add(i); last = st; return; }
    if (last && (last.major || last.leg === st.leg) && !far(st, last, last.major ? STOP_RING_PX : STOP_DOT_PX)) return;
    const end = stops.slice(i + 1).find(x => x.major && x.leg === st.leg);
    if (!end || far(st, end, STOP_RING_PX)) { shown.add(i); last = st; }
  });
  return shown;
}

// [{ lat, lon }] → a Google encoded polyline (precision 5): decodePolyline's inverse.
export function encodePolyline(points) {
  let out = '', plat = 0, plon = 0;
  const one = v => {
    let x = v < 0 ? ~(v << 1) : v << 1, s = '';
    while (x >= 0x20) { s += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>= 5; }
    return s + String.fromCharCode(x + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5), lon = Math.round(p.lon * 1e5);
    out += one(lat - plat) + one(lon - plon);
    plat = lat; plon = lon;
  }
  return out;
}

// The base map (basemap.json, scripts/build-basemap.mjs) in a map's coordinates (meters from
// `origin`, as routeMapModel's): SVG path strings per layer (green: parks, '' in older files), the water rect, the faint lines in
// draw order (commuter rail, Silver Line, rapid transit) and the names: towns and neighborhoods
// (`names`), then water and parks (`features`, with `span`: the feature's width in meters; a
// separate key since older pages map an unknown `k` in `names` to a town). Towns carry their 2020
// population (`pop`, 2026-12-29): all of them, or null for every town when the file lacks or
// garbles one (an older copy). `roads` (2026-12-23):
// interstates, { n: the number, d: the path, xy: shield candidates [x, y, …], pieces: each
// polyline's candidates (`from` up to `to`) and their bounds }. `highways` (2026-12-30): Routes
// 1, 2, 3, 24 and 128, { id: 'u3' (type and number: there are two 3s), n, kind: 'us' | 'state',
// d, xy, pieces (as a road's), clear: each candidate's meters to the nearest interstate, beside:
// null or { n: the interstate it shares a stretch with, on: 1 where that interstate's candidate
// is on the stretch } }. A key apart from `roads`, which older pages would draw as interstates.
// Null for an unknown file.
const BASE_LINE_ORDER = ['cr', 'sl', 'rt'];
const SHIELD_STEP_METERS = 100; // between shield candidates along a road
const SHARED_METERS = 60; // an interstate's candidate this near a shared stretch is on it
const LINE_PIECE_SEGMENTS = 16;
// A line ([{ x, y }]) in pieces of up to 16 segments that share end points, with their bounds.
function linePieces(line) {
  const out = [];
  for (let i = 0; i + 1 < line.length; i += LINE_PIECE_SEGMENTS) {
    const pts = line.slice(i, i + LINE_PIECE_SEGMENTS + 1);
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    out.push({ pts, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) });
  }
  return out;
}
// Lines ([{ x, y }]) → (x, y, max) => the distance to the nearest of their segments, or `max` when
// none is nearer. A piece too far by its bounds is skipped whole.
function segmentIndex(lines) {
  const chunks = lines.flatMap(linePieces);
  return (x, y, max = Infinity) => {
    let best = max * max;
    for (const c of chunks) {
      const gx = x < c.x0 ? c.x0 - x : x > c.x1 ? x - c.x1 : 0, gy = y < c.y0 ? c.y0 - y : y > c.y1 ? y - c.y1 : 0;
      if (gx * gx + gy * gy >= best) continue;
      for (let i = 1; i < c.pts.length; i++) {
        const a = c.pts[i - 1], b = c.pts[i], dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
        const t = len ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len)) : 0;
        const d = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
        if (d < best) best = d;
      }
    }
    return Math.sqrt(best);
  };
}
const FEATURE_KINDS = { w: 'water', p: 'park' };
export function basemapLayers(base, origin) {
  if (base?.v !== 1 || !origin) return null;
  const proj = projector(origin.lat, origin.lon);
  const pt = p => { const q = proj.toXY(p); return `${Math.round(q.x)} ${Math.round(q.y)}`; };
  const path = (list, close) => (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x).map(enc => {
    const pts = decodePolyline(enc);
    return pts.length < 2 ? '' : `M${pts.map(pt).join('L')}${close ? 'Z' : ''}`;
  }).join('');
  const [w, s, e, n] = Array.isArray(base.box) && base.box.length === 4 ? base.box : [0, 0, 0, 0];
  const a = proj.toXY({ lat: n, lon: w }), b = proj.toXY({ lat: s, lon: e });
  const lines = (Array.isArray(base.lines) ? base.lines : []).filter(l => BASE_LINE_ORDER.includes(l?.k))
    .map(l => ({ kind: l.k, color: /^[0-9A-Fa-f]{6}$/.test(l.c ?? '') ? l.c : null, d: path(l.p, false) }))
    .sort((x, y) => BASE_LINE_ORDER.indexOf(x.kind) - BASE_LINE_ORDER.indexOf(y.kind));
  const entries = (Array.isArray(base.names) ? base.names : []).filter(x => typeof x?.n === 'string' && Number.isFinite(x.lat) && Number.isFinite(x.lon));
  const populated = entries.every(x => x.k === 'h' || (Number.isFinite(x.pop) && x.pop > 0));
  const names = entries.map(x => {
    const q = proj.toXY(x), kind = x.k === 'h' ? 'hood' : 'town';
    return { name: x.n, kind, x: q.x, y: q.y, area: Number(x.a) || 0, sub: !!x.sub, pop: populated ? x.pop : null };
  });
  for (const x of Array.isArray(base.features) ? base.features : []) {
    const kind = FEATURE_KINDS[x?.k], span = Number(x?.m);
    if (!kind || typeof x.n !== 'string' || !x.n || !Number.isFinite(x.lat) || !Number.isFinite(x.lon) || !(span > 0 && Number.isFinite(span))) continue;
    const q = proj.toXY(x);
    names.push({ name: x.n, kind, x: q.x, y: q.y, area: Number(x.a) || 0, sub: false, span });
  }
  // A road's polylines as shield candidates, every SHIELD_STEP_METERS along each line, and the
  // lines as points in map meters. Null without a line of 2 points.
  const candidatesOf = list => {
    const xy = [], pieces = [], shapes = [];
    for (const enc of list) {
      const pts = typeof enc === 'string' && enc ? decodePolyline(enc) : [];
      if (pts.length < 2) continue;
      shapes.push(pts.map(p => proj.toXY(p)));
      // Spaced in meters from the line's own start, so a candidate's index is the same place
      // whatever the map's origin (a kept shield survives an origin change).
      const own = projector(pts[0].lat, pts[0].lon);
      const from = xy.length / 2;
      let next = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 1; i < pts.length; i++) {
        const p = own.toXY(pts[i - 1]), q = own.toXY(pts[i]), len = Math.hypot(q.x - p.x, q.y - p.y);
        for (; next < len; next += SHIELD_STEP_METERS) {
          const t = next / len;
          const at = proj.toXY({ lat: pts[i - 1].lat + (pts[i].lat - pts[i - 1].lat) * t, lon: pts[i - 1].lon + (pts[i].lon - pts[i - 1].lon) * t });
          xy.push(at.x, at.y);
          x0 = Math.min(x0, at.x); x1 = Math.max(x1, at.x); y0 = Math.min(y0, at.y); y1 = Math.max(y1, at.y);
        }
        next -= len;
      }
      if (xy.length / 2 > from) pieces.push({ from, to: xy.length / 2, x0, x1, y0, y1 });
    }
    return pieces.length ? { xy: Float64Array.from(xy), pieces, shapes } : null;
  };
  const roads = [], interstateLines = [];
  for (const r of Array.isArray(base.roads) ? base.roads : []) {
    if (typeof r?.n !== 'string' || !/^\d{1,3}$/.test(r.n) || !Array.isArray(r.p) || roads.some(x => x.n === r.n)) continue;
    const c = candidatesOf(r.p);
    if (!c) continue;
    roads.push({ n: r.n, d: path(r.p, false), xy: c.xy, pieces: c.pieces });
    interstateLines.push(...c.shapes);
  }
  const highways = [];
  const near = segmentIndex(interstateLines);
  for (const h of Array.isArray(base.highways) ? base.highways : []) {
    if (typeof h?.n !== 'string' || !/^\d{1,3}$/.test(h.n) || (h.k !== 'u' && h.k !== 's') || !Array.isArray(h.p)) continue;
    const id = h.k + h.n;
    if (highways.some(x => x.id === id)) continue;
    const c = candidatesOf(h.p);
    if (!c) continue;
    // Each candidate's distance to the nearest interstate, once here: along one line it grows by
    // no more than the step (and the projection's error), which bounds the search.
    const clear = new Float64Array(c.xy.length / 2);
    for (const p of c.pieces) {
      let d = Infinity;
      for (let i = p.from; i < p.to; i++) clear[i] = d = near(c.xy[2 * i], c.xy[2 * i + 1], d + SHIELD_STEP_METERS * 1.2);
    }
    // The stretch shared with an interstate: which of that shield's candidates lie on it.
    let beside = null;
    const other = roads.find(r => r.n === h.shared?.n);
    const shared = other && Array.isArray(h.shared.p) ? candidatesOf(h.shared.p) : null;
    if (shared) {
      const onShared = segmentIndex(shared.shapes);
      const on = Uint8Array.from({ length: other.xy.length / 2 }, (_, j) => (onShared(other.xy[2 * j], other.xy[2 * j + 1], SHARED_METERS) < SHARED_METERS ? 1 : 0));
      beside = { n: other.n, on };
    }
    highways.push({ id, n: h.n, kind: h.k === 'u' ? 'us' : 'state', d: path(h.p, false), xy: c.xy, pieces: c.pieces, clear, beside });
  }
  return {
    water: { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y },
    coarse: path(base.coarse, true), land: path(base.land, true), green: path(base.green, true), lakes: path(base.lakes, true), rivers: path(base.rivers, false),
    towns: path(base.towns, false), hoods: path(base.hoods, false), roads, highways, lines, names,
  };
}

// A base map name's box in px, centered on its point (estimated from its length).
// Towns: 11 px small caps; neighborhoods, water and parks: 10 px italic.
export const nameBox = (name, kind) => (kind === 'town' ? { w: name.length * 7.9, h: 11 } : { w: name.length * 5.6, h: 10 });
// The same box where `view` (meters) draws it at `ppm` px per meter.
export function nameBoxAt(n, view, ppm) {
  const { w, h } = nameBox(n.name, n.kind);
  const cx = (n.x - view.x) * ppm, cy = (n.y - view.y) * ppm;
  return { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
}
const NAME_GAP_PX = 2;
const boxesTouch = (a, b, gap = NAME_GAP_PX) => a.x0 < b.x1 + gap && b.x0 - gap < a.x1 && a.y0 < b.y1 + gap && b.y0 - gap < a.y1;
const boxInMap = (b, { width, height }, margin) => b.x0 >= margin && b.y0 >= margin && b.x1 <= width - margin && b.y1 <= height - margin;
const NAME_RANK = { town: 0, hood: 1, water: 2, park: 3 };
// Names are at least this far apart (2026-12-29), at every zoom.
const NAME_APART_PX = 22;
// Zoomed out past this, only towns of at least this many people (2026-12-29).
const TOWN_SPAN_METERS = 60_000, MIN_TOWN_POP = 15_000;
// Where a town's name may go, in px from its point (2026-12-29): the point itself, then up, down,
// right, left and the diagonals at 6 px, then at 12 px.
const TOWN_OFFSETS = [[0, 0], ...[6, 12].flatMap(r => {
  const d = r * 0.7;
  return [[0, -r], [0, r], [r, 0], [-r, 0], [d, -d], [-d, -d], [d, d], [-d, d]];
})];
// How far names and shields keep from the ridden line's middle: half its drawn width (5 px) plus the gap.
const RIDE_CLEAR_PX = 5 / 2 + NAME_GAP_PX;

// The part of the trip you ride, for the town names and the shields to keep off: each leg but a
// bus line's faded ends (`off`; finished legs stay) in pieces of up to 16 segments that share end
// points, with their bounds (meters). Built once per model.
export function rideLines(model) {
  return (model?.legs ?? []).filter(leg => !leg.off).flatMap(leg => linePieces(leg.path));
}
// The ridden part's intermediate stops that are drawn (`shown`: stopsToShow's), as boxes (px) for
// the town names and the shields to keep off. Main stops are in mapObstacles.
export function rideStopBoxes(stops, shown, view, ppm) {
  return stops.filter((st, i) => shown.has(i) && !st.off && !st.major).map(st => {
    const cx = (st.x - view.x) * ppm, cy = (st.y - view.y) * ppm;
    return { x0: cx - 5, x1: cx + 5, y0: cy - 5, y1: cy + 5 };
  });
}
// Whether the segment a-b has a point in the box (Liang-Barsky; a zero-length one: its point).
function segmentInBox(a, b, x0, x1, y0, y1) {
  const dx = b.x - a.x, dy = b.y - a.y;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}
// Whether a box (px) comes within reach of the ridden line (`lines`: rideLines, meters).
function onRideLine(lines, box, view, ppm) {
  const x0 = view.x + (box.x0 - RIDE_CLEAR_PX) / ppm, x1 = view.x + (box.x1 + RIDE_CLEAR_PX) / ppm;
  const y0 = view.y + (box.y0 - RIDE_CLEAR_PX) / ppm, y1 = view.y + (box.y1 + RIDE_CLEAR_PX) / ppm;
  return lines.some(l => l.x1 >= x0 && l.x0 <= x1 && l.y1 >= y0 && l.y0 <= y1
    && l.pts.some((p, i) => i > 0 && segmentInBox(l.pts[i - 1], p, x0, x1, y0, y1)));
}
// Whether a town's name or a shield (its box, px) keeps off the part of the trip you ride: its
// line (`lines`: rideLines) and its drawn stops (`dots`: rideStopBoxes).
const offRide = (box, { lines, dots }, view, ppm) => !dots.some(b => boxesTouch(b, box)) && !onRideLine(lines, box, view, ppm);

// The base map names to draw in `view` (meters) on a `width` × `height` px map (2026-12-29:
// DESIGN.md "Route map"). Which are candidates: Boston's neighborhoods only under `hoodSpan`
// meters across (a `sub` town, Boston, only above it); over TOWN_SPAN_METERS across, towns of
// MIN_TOWN_POP people or more; water and parks (`span`) only while the feature is at least as
// wide on screen as its name; each name, at its own point, fully inside the map and off `covers`
// (the buttons and title). Placed in order: towns by population (then area), then neighborhoods,
// water and parks, larger first; each at least 22 px from the names before it and off
// `obstacles` (mapObstacles). A town also keeps off the ridden line (`lines`) and its stops
// (`dots`), and tries TOWN_OFFSETS around its point; other names don't move. A name with no
// free spot is left out. → Map(index into `names` → { dx, dy, box }) in placement order, px
// (`box`: where the name is drawn).
export function basemapNames(names, view, { width, height }, {
  hoodSpan = 10_000, margin = 2, obstacles = [], covers = [], lines = [], dots = [],
} = {}) {
  const shown = new Map();
  if (!view || !(width > 0) || !(height > 0)) return shown;
  const ppm = width / view.w;
  const hoods = view.w < hoodSpan;
  const inside = box => boxInMap(box, { width, height }, margin) && !covers.some(c => boxesTouch(c, box));
  const candidates = [];
  names.forEach((n, i) => {
    if (n.kind === 'hood' ? !hoods : n.sub && hoods) return;
    if (n.kind === 'town' && view.w > TOWN_SPAN_METERS && n.pop != null && n.pop < MIN_TOWN_POP) return;
    if (n.span > 0 && n.span * ppm < nameBox(n.name, n.kind).w) return;
    const box = nameBoxAt(n, view, ppm);
    if (inside(box)) candidates.push({ i, n, box });
  });
  candidates.sort(({ n: a }, { n: b }) => (NAME_RANK[a.kind] ?? 0) - (NAME_RANK[b.kind] ?? 0) || (b.pop ?? 0) - (a.pop ?? 0) || b.area - a.area);
  const placed = [];
  for (const { i, n, box: own } of candidates) {
    const town = n.kind === 'town';
    for (const [dx, dy] of town ? TOWN_OFFSETS : [[0, 0]]) {
      const box = { x0: own.x0 + dx, x1: own.x1 + dx, y0: own.y0 + dy, y1: own.y1 + dy };
      if (!inside(box)) continue;
      if (placed.some(b => boxesTouch(b, box, NAME_APART_PX)) || obstacles.some(b => boxesTouch(b, box))) continue;
      if (town && !offRide(box, { lines, dots }, view, ppm)) continue;
      placed.push(box);
      shown.set(i, { dx, dy, box });
      break;
    }
  }
  return shown;
}

// An interstate shield's width, and its box in px (the shape in ui.js, with its stroke) centered on a point.
export const shieldWidth = n => (n.length > 2 ? 24 : 19);
export function shieldBox(n, cx, cy) {
  const h = shieldWidth(n) / 2 + 1;
  return { x0: cx - h, x1: cx + h, y0: cy - 9, y1: cy + 11 };
}
// The boxes (px) the base map's names and shields keep off: the trip's main stops, the tapped one
// and the pins, with their labels. Not the vehicles or your position: they move, and a name or a
// shield would jump away from each.
export function mapObstacles(model, view, ppm, selected = null) {
  const out = [];
  for (const st of model?.stops ?? []) {
    const label = st.label || (selected != null && st.id === selected);
    if (!st.major && !label) continue;
    const cx = (st.x - view.x) * ppm, cy = (st.y - view.y) * ppm;
    out.push({ x0: cx - 8, x1: cx + 8, y0: cy - 8, y1: cy + 8 });
    if (label) out.push({ x0: cx + 10, x1: cx + 10 + (st.name ?? '').length * PIN_LABEL_CHAR_PX, y0: cy - 8, y1: cy + 8 });
  }
  for (const pl of model?.places ?? []) {
    const cx = (pl.x - view.x) * ppm, cy = (pl.y - view.y) * ppm;
    out.push({ x0: cx - PIN_BOX.left, x1: cx + PIN_BOX.right, y0: cy - PIN_BOX.up, y1: cy + PIN_BOX.down });
    if (!pl.label) continue;
    const w = pl.label.length * PIN_LABEL_CHAR_PX, x0 = pl.side === 'left' ? cx - PIN_LABEL_X - w : cx + PIN_LABEL_X;
    out.push({ x0, x1: x0 + w, y0: cy - 24, y1: cy - 8 });
  }
  return out;
}
// One frame's shields, placed one after another in `view` (meters) on a `width` × `height` px map:
// each fully inside the map, off `taken`, off the ones before it, and off the line you ride and
// its drawn stops (`lines`, `dots`: offRide). `px`: a candidate's point in px; `free`: whether a
// box may be placed; `fill`: one shield per road of `list` where possible, boxed by `boxOf`, first
// those whose kept candidate (`keptOf`) is still allowed, then the rest at the allowed candidate
// nearest the view's middle; `okFor(road)` may refuse candidates; `put` gets each answer. Null
// without a view or a size.
const SHIELD_MARGIN_PX = 4;
function shieldPlacer(view, { width, height }, { taken = [], lines = [], dots = [] }) {
  if (!view || !(width > 0) || !(height > 0)) return null;
  const ppm = width / view.w, placed = [...taken];
  const px = (r, i) => [(r.xy[2 * i] - view.x) * ppm, (r.xy[2 * i + 1] - view.y) * ppm];
  const free = b => boxInMap(b, { width, height }, SHIELD_MARGIN_PX) && !placed.some(p => boxesTouch(p, b))
    && offRide(b, { lines, dots }, view, ppm);
  const fill = (list, { boxOf, keptOf, put, okFor = () => () => true }) => {
    const allowedFor = r => { const ok = okFor(r); return i => ok(i) && free(boxOf(r, ...px(r, i))); };
    const place = (r, i) => { placed.push(boxOf(r, ...px(r, i))); put(r, i); };
    const rest = [];
    for (const r of list) {
      const i = keptOf(r);
      if (Number.isInteger(i) && i >= 0 && i < r.xy.length / 2 && allowedFor(r)(i)) place(r, i);
      else rest.push(r);
    }
    for (const r of rest) {
      const best = nearestCandidate(r, view, height / ppm, allowedFor(r));
      if (best >= 0) place(r, best);
    }
  };
  return { ppm, placed, px, free, fill };
}
// The interstates' shields in `view` (meters) on a `width` × `height` px map: at most one per
// road, fully inside the map, off the boxes in `taken` (names, stops, buttons: they win), off
// each other, and off the line you ride and its drawn stops (`lines`, `dots`, as for
// basemapNames). A shield stays where it was (`kept`, the last answer) while that spot is visible,
// free and off the ride, so it doesn't slide along the road during a pan; otherwise it goes to the
// clear candidate nearest the view's middle. → Map(n → candidate index), without the roads that
// have none.
export function roadShields(roads, view, size, { kept = new Map(), ...off } = {}) {
  const out = new Map();
  shieldPlacer(view, size, off)?.fill(roads, {
    boxOf: (r, cx, cy) => shieldBox(r.n, cx, cy), keptOf: r => kept.get(r.n), put: (r, i) => out.set(r.n, i),
  });
  return out;
}
// The road's candidate that `ok` allows nearest the view's middle (`tall`: the view's height in
// meters), or -1. Pieces out of view are skipped.
function nearestCandidate(r, view, tall, ok) {
  const mx = view.x + view.w / 2, my = view.y + tall / 2;
  const right = view.x + view.w, bottom = view.y + tall;
  let best = -1, bestD = Infinity;
  for (const p of r.pieces) {
    if (p.x1 < view.x || p.x0 > right || p.y1 < view.y || p.y0 > bottom) continue;
    for (let i = p.from; i < p.to; i++) {
      const d = (r.xy[2 * i] - mx) ** 2 + (r.xy[2 * i + 1] - my) ** 2;
      if (d < bestD && ok(i)) { best = i; bestD = d; }
    }
  }
  return best;
}

// The other highways' shields (2026-12-30): a US route's is the interstates' shape, a state
// route's a rect; `highwayBox`: its box in px (ui.js, with its stroke) centered on a point.
const STATE_HALF_HEIGHT = 8.5;
const PAIR_GAP_PX = 3;
export function highwayBox(h, cx, cy) {
  if (h.kind === 'us') return shieldBox(h.n, cx, cy);
  const half = shieldWidth(h.n) / 2 + 1;
  return { x0: cx - half, x1: cx + half, y0: cy - STATE_HALF_HEIGHT, y1: cy + STATE_HALF_HEIGHT };
}
// Their shields in `view`, after the interstates' (`roads`, placed at `roadAt`, roadShields'
// answer), which they never move: at most one per highway, inside the map, off `taken`, the
// interstates' shields and each other, off the line you ride and its drawn stops (`lines`, `dots`,
// as for basemapNames), and never on an interstate line (`clear`). One exception: while the
// interstate a highway shares a stretch with (`beside`) has its shield on that stretch, the
// highway's sits directly beside it, right if free, else left (the same rule: off the ride too;
// the interstate's shield never moves for it), keeping its side while the interstate's shield
// keeps its candidate. Otherwise, and for the rest, a spot on its own line: the kept one while
// free and off the ride, else the nearest such to the view's middle. → Map(id → { x, y (meters),
// dx (px from there), i (the candidate; the interstate's when paired), side ('right' | 'left'
// when paired, else null) }), without the highways that have none.
export function highwayShields(highways, roads, roadAt, view, size, { kept = new Map(), ...off } = {}) {
  const out = new Map();
  const placer = shieldPlacer(view, size, off);
  if (!placer) return out;
  const { ppm, placed, px, free, fill } = placer;
  const put = (h, r, i, dx, side) => out.set(h.id, { x: r.xy[2 * i], y: r.xy[2 * i + 1], dx, i, side });
  for (const r of roads) if (roadAt.has(r.n)) placed.push(shieldBox(r.n, ...px(r, roadAt.get(r.n))));
  for (const h of highways) {
    const j = roadAt.get(h.beside?.n);
    if (j == null || !h.beside.on[j]) continue;
    const r = roads.find(x => x.n === h.beside.n), last = kept.get(h.id), [cx, cy] = px(r, j);
    const apart = shieldBox(r.n, 0, 0).x1 + highwayBox(h, 0, 0).x1 + PAIR_GAP_PX;
    const dxs = last?.side === 'left' && last.i === j ? [-apart, apart] : [apart, -apart];
    const dx = dxs.find(d => free(highwayBox(h, cx + d, cy)));
    if (dx == null) continue;
    placed.push(highwayBox(h, cx + dx, cy));
    put(h, r, j, dx, dx > 0 ? 'right' : 'left');
  }
  // A spot on the highway's own line: the circle around its box stays off the interstates' lines.
  fill(highways.filter(h => !out.has(h.id)), {
    boxOf: highwayBox,
    keptOf: h => { const last = kept.get(h.id); return last?.side === null ? last.i : null; },
    put: (h, i) => put(h, h, i, 0, null),
    okFor: h => {
      const { x1, y1 } = highwayBox(h, 0, 0), need = Math.hypot(x1, y1) + 1 + NAME_GAP_PX;
      return i => h.clear[i] * ppm >= need;
    },
  });
  return out;
}

// ---------- MBTA proxy (server/, `/api/mbta/*`) ----------

// How long the server's copies are fresh, and how old a copy it may still serve when the MBTA
// fails (`stale`); `disk`: kept in SQLite (static data), otherwise in memory.
export const CACHE_CLASSES = {
  predictions: { fresh: 10_000, stale: 2 * 60_000 },
  alerts: { fresh: 60_000, stale: 15 * 60_000 },
  schedules: { fresh: 15 * 60_000, stale: 24 * 60 * 60_000 }, // the key holds filter[date]
  static: { fresh: 24 * 60 * 60_000, stale: Infinity, disk: true }, // revalidated daily
  vehicles: { fresh: 5_000, stale: 30_000 }, // boarding from location: an old position is worse than none
};

// The paths and parameters the app and setup send (an allowlist), with each path's cache class.
const FIELD_TYPES = ['prediction', 'schedule', 'trip', 'stop', 'vehicle', 'alert', 'route', 'route_pattern', 'shape'];
const proxyPath = (cache, filters) => ({ cache, params: new Set([...filters.map(f => `filter[${f}]`), 'include', ...FIELD_TYPES.map(t => `fields[${t}]`)]) });
export const MBTA_PROXY_PATHS = {
  '/predictions': proxyPath('predictions', ['route', 'direction_id', 'stop', 'trip']),
  '/schedules': proxyPath('schedules', ['route', 'direction_id', 'stop', 'trip', 'date', 'min_time', 'max_time']),
  '/alerts': proxyPath('alerts', ['route', 'datetime']),
  '/routes': proxyPath('static', ['type', 'stop']),
  '/stops': proxyPath('static', ['route', 'direction_id', 'latitude', 'longitude', 'radius', 'route_type']),
  '/route_patterns': proxyPath('static', ['route', 'canonical', 'direction_id']),
  '/vehicles': proxyPath('vehicles', ['route', 'direction_id', 'trip']),
};
const MAX_PARAM_LENGTH = 2000;
const MAX_RADIUS = 0.01; // degrees (~1 km); the app asks for 0.003 and 0.0072

// Why a proxy request is refused (null when allowed): `params` is a list of [name, value].
export function proxyRequestError(path, params) {
  const p = Object.hasOwn(MBTA_PROXY_PATHS, path) ? MBTA_PROXY_PATHS[path] : null;
  if (!p) return 'path is not allowed';
  const seen = new Set();
  for (const [k, v] of params) {
    if (!p.params.has(k)) return `${k} is not allowed`;
    if (seen.has(k)) return `${k} is repeated`;
    if (v.length > MAX_PARAM_LENGTH) return `${k} is too long`;
    seen.add(k);
  }
  // Static lists too broad to keep (an unfiltered /stops is over 3 MB): a route or a point is required.
  if (path === '/stops' && !seen.has('filter[route]') && !seen.has('filter[latitude]')) return 'filter[route] or filter[latitude] is required';
  if (path === '/route_patterns' && !seen.has('filter[route]')) return 'filter[route] is required';
  const radius = params.find(([k]) => k === 'filter[radius]')?.[1];
  if (radius != null && !(Number(radius) <= MAX_RADIUS)) return 'filter[radius] is too large';
  return null;
}

// The cache key: the path and its parameters, sorted (an API key is not part of it).
export function mbtaCacheKey(path, params) {
  const qs = new URLSearchParams(Object.entries(params).filter(([k]) => k !== 'api_key').map(([k, v]) => [k, String(v)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${path}?${qs}`;
}

// ---------- simulator (debug; DESIGN.md "Simulator") ----------

// The ride the simulator's jumps follow: the one ridden (or followed), else the belled one, else
// the target row. { legs, leaveBy (null while riding), source: 'ride' | 'bell' | 'target' } or null.
export function simCurrentRide({ enRoute, rows, nowMs }) {
  if (enRoute?.ride) return { legs: enRoute.ride.legs, leaveBy: null, source: 'ride' };
  if (enRoute?.pinned && enRoute.target) {
    const row = rows.find(r => r.key === enRoute.target.key);
    return { legs: row?.legs ?? enRoute.target.legs, leaveBy: row?.leaveBy ?? null, source: 'bell' };
  }
  const row = targetRow(rows, nowMs);
  return row ? { legs: row.legs, leaveBy: row.leaveBy ?? null, source: 'target' } : null;
}

// The bar's "Jump to" chips for a ride: [{ key, label, at }]: the leave-by (when known), each
// leg's departure (the vehicle's tight name, "Bus 132"), each transfer (at the drop-off, named
// by its stop: "Malden"), and the arrival.
export function simJumpTargets(current, { transit, walkAfter }, names = new Map()) {
  if (!current) return [];
  const out = [];
  if (current.leaveBy != null) out.push({ key: 'leave', label: 'Leave-by', at: current.leaveBy });
  current.legs.forEach((l, i) => {
    if (i > 0) {
      const prev = current.legs[i - 1];
      // The stop's short name ("Malden"), else "Transfer" (a long bus stop name).
      const name = names.get(transit[i - 1]?.alight)?.replace(/ (Center|Station|Square)$/, '');
      out.push({ key: `xfer${i - 1}`, label: name && name.length <= 14 ? name : 'Transfer', at: prev.off ?? prev.arr });
    }
    out.push({ key: `dep${i}`, label: l.label ?? transit[i]?.label ?? l.route, at: l.dep });
  });
  const last = current.legs[current.legs.length - 1];
  if (last) out.push({ key: 'arrive', label: 'Arrive', at: last.arr + walkAfter * MIN });
  return out;
}

// A key that changes with each step of a trip (a snapshot is taken on every change).
export function simPhaseKey(enRoute, walkAfter, nowMs) {
  if (!enRoute) return 'none';
  if (enRoute.ride) {
    const p = ridePhase(enRoute.ride, walkAfter, nowMs);
    return p.kind === 'riding' || p.kind === 'transfer' ? `${p.kind}:${p.leg}` : p.kind;
  }
  if (enRoute.asking) return 'asking';
  if (enRoute.kind === 'track') return 'bell';
  return enRoute.kind; // 'leaving' | 'stop'
}

// Rewind: the latest snapshot at or before the target, else the earliest (the start).
export function pickSnapshot(list, targetMs) {
  if (!list.length) return null;
  const before = list.filter(s => s.at <= targetMs);
  const by = (a, b) => a.at - b.at;
  return before.length ? before.sort(by)[before.length - 1] : [...list].sort(by)[0];
}

// A leg's whole service day of schedules (the simulator's replay of a date).
export function simDayQuery(leg, date) {
  return { ...legQuery(leg), 'filter[date]': date, 'filter[min_time]': '00:00', 'filter[max_time]': '28:00' };
}

// Every ride of a service day from its schedule docs (one per transit leg): rows as the list
// builds them, from 3am on.
export function dayRides(trip, scheduleDocs, date, slackMinutes) {
  const { transit } = tripShape(trip);
  const start = bostonMs(date, SERVICE_DAY_START);
  const vehicles = tripVehicles(transit, transit.map((l, i) => mergeTrips(null, scheduleDocs[i])), null, start);
  return tripRows(trip, vehicles, scheduleTimingLeg(trip, scheduleDocs) ?? 0, start, slackMinutes, Infinity);
}

// A ride in the setup's picker: "7:46am Bus 132 → 8:02am Orange · arrive 8:26am".
export function simRideLabel(row) {
  return `${row.legs.map(l => `${formatTime(l.dep)} ${l.label ?? l.route}`).join(' → ')} · arrive ${formatTime(row.eta)}`;
}

// A point `meters` from { lat, lon } toward `bearingDeg` (0 = north): the simulator's "Home".
export function offsetPoint({ lat, lon }, meters, bearingDeg) {
  const b = bearingDeg * Math.PI / 180;
  const dLat = (meters * Math.cos(b)) / 111_320;
  const dLon = (meters * Math.sin(b)) / (111_320 * Math.cos(lat * Math.PI / 180));
  return { lat: lat + dLat, lon: lon + dLon };
}

// The legs the route map draws (a trip's transit legs).
export const mapLegs = trip => tripShape(trip).transit.map(l => ({ route: l.route, also: l.also, direction_id: l.direction_id, stop: l.stop, alight: l.alight, color: l.color ?? null, label: l.label ?? l.route }));
