// Leave-time reminders and stop alerts (followed rides): the HTTP API (/api/*) and the polling loop; also setup's "Show nearby"
// (/api/nearby), auto-route (/api/plan, /api/places: addresses and places), the MBTA proxy (/api/mbta/*, a shared cache under the server's key) and the app's own files. No npm or Node imports, so tests load it directly and
// the simulator runs it in the page (DESIGN.md "Simulator"); main.mjs wires in web-push, the store, the clock and the Node
// helpers (server/node-deps.mjs: hashing, gzip, file reads).
import {
  validateConfig, TRIP_ID_RE, legsKey, tripShape, legQuery, predictionQuery, scheduleWindow, rideBackMinutes, serviceDayEnd, rowsFromDocs, reminderStep, reminderText, reminderPollMs,
  headsUpsDue, remHeadsUps, testPushText, TEST_PUSH_DELAY_MS, routeDistances, NEARBY_ME_DEGREES,
  checkRide, firstCancelled, cancelTarget, droppedTrips, validDropped, CANCELLED_KEEP_MIN, enRouteActive, mergeTrips, planRide, rideBody, rideBroken, ridePhase, transferOutlook, rideStops, rideStopsQuery, rideAlertStep, liveActivityState,
  leavePhase, leaveActivityState, leaveCancelledState, leaveCardStarts, leaveCardEarly, leaveStartText, LEAVE_CARD_EARLY_MIN, REMINDER_MISSING, askActivityState, ASK_MINUTES, LIVE_SOON_MS,
  rideAlertText, nextPush, RIDE_POLL_MS, MBTA_PROXY_PATHS, CACHE_CLASSES, proxyRequestError, mbtaCacheKey,
  transitNetwork, planTrips, pointEnds, nextWeekday, optionToForm, formToTrip, timedOptions, TIMED_WINDOW_MIN,
  autoBellNext, autoBellRow, autoBellHeadsUps, autoBellRetryAt, AUTO_BELL_WARN_MIN, validAutoBell, shownTrip, widgetRequestError, scheduleTimingLeg, widgetView, widgetFollow, widgetNextRide, WIDGET_ROWS, stopNames, tripStopsQuery, tripStopCount, stopCountTrip, fillRows, nextServiceWindow, EXCLUDED_ROUTES, tripAlerts, withTripAlerts, trackStep, trackText, stopSharesError, withStopShares,
  shareTrip, shareRequestError, shareFollow, shareView, shareTitle, legsEta, SHARE_AFTER_MIN, SHARE_RESUME_MS, vehiclesQuery, vehiclePositions, legPoints, vehicleLabel,
} from '../core.js';

const MIN = 60_000;
const API = 'https://api-v3.mbta.com';
const SCHEDULE_TTL = 15 * MIN;
const MAX_AHEAD = 12 * 60 * MIN; // how far ahead a reminder may be set
const MAX_PER_SUBSCRIPTION = 5;
const MAX_AUTO_BELLS = 10; // auto-bell trips per phone
const AUTO_BELL_ROWS = 100; // rows searched for the auto-bell's ride (4 h of a 3-min headway, from the lookup)
const RATE_LIMIT = 30; // requests per IP per minute
const MAX_BODY = 16 * 1024;
const RETRY_MS = 20_000; // after an MBTA error
const CANCELLED_WAIT_MS = 2 * MIN; // a known cancellation waits this long for the next ride (the MBTA unreachable)
const MAX_TESTS = 100; // pending test notifications, in memory only
const SEND_TIMEOUT_MS = 30_000;
const LOG_MAX = 50; // sent pushes kept per phone (24 h)
const APP_LOG_MAX = 200; // app log lines kept per device (24 h)
const DAY = 24 * 60 * MIN;
const NEARBY_CELL = 0.0005; // degrees (~50 m): nearby stop lists are cached per cell
const MAX_NEARBY_STOPS = 500; // cached cells
const MAX_NEARBY_SETS = 200; // cached stop sets (routes and the hour's schedules)
const PROXY_RATE_LIMIT = 120; // proxy requests per IP per minute
const SHARE_VIEW_TTL = 15_000; // a share's answer is timed once per this, however many look
const SHARE_GET_LIMIT = 120; // a link's looks per minute
const SHARE_PUT_LIMIT = 20; // its changes per minute
const MAX_SHARES = 2000;
const SHARE_CREATE_LIMIT = 10; // new shares per IP per hour
const SHARE_MAX_MIN = 12 * 60; // a link lasts at most this long from its creation
const HTML_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };

// A fixed window per key (an IP, a link): true once the key passes `max` requests this window
// (a minute unless given). `prune(t)` drops the keys of earlier windows.
function minuteLimiter(max, window = MIN) {
  const hits = new Map(); // key -> { minute, count }
  const limited = (key, t) => {
    const minute = Math.floor(t / window);
    let h = hits.get(key);
    if (!h || h.minute !== minute) { h = { minute, count: 0 }; hits.set(key, h); }
    return ++h.count > max;
  };
  limited.prune = t => { for (const [k, h] of hits) if (h.minute !== Math.floor(t / window)) hits.delete(k); };
  return limited;
}
const retryAfter = t => ({ 'retry-after': String(Math.ceil((MIN - (t % MIN)) / 1000)) });
const MAX_TRIP_STOP_LISTS = 500; // the large widget's stop counts kept (per trip, service date and stops)
const MBTA_BUDGET = 800; // MBTA calls per minute past which proxy misses are refused (the key allows 1,000)
const MBTA_LIMIT = 1000; // the key's calls per minute: the server's own stop here (a backstop)
const PUBLIC_BUDGET = 600; // calls per minute past which public answers (plan, widget, nearby, shares) stop calling the MBTA
const MAX_CACHE_BYTES = 32 * 1024 * 1024; // each cache's JSON text (MBTA JSON is ASCII: characters ~ bytes)
const MAX_MEMORY_COPIES = 2000; // the proxy's realtime copies, in memory
const MAX_DISK_COPIES = 2000; // its static copies, in SQLite
const MBTA_TIMEOUT_MS = 10_000;
const NETWORK_TIMEOUT_MS = 60_000; // the network's large requests (patterns ~3 MB, schedules ~12 MB)
const NETWORK_RETRY_MS = 10 * MIN; // after a failed daily rebuild (the old network stays)
const MAX_PLANS = 500; // cached plans (from > to), cleared with each new network
const TIMED_CANDIDATES = 8; // "Plan a trip": candidates timed from now
const TIMED_TTL = 30_000; // timed answers, shared by the phones' 60 s refreshes
const MAX_TIMED = 200;
// Auto-route's place search (addresses and named places): Photon, else Nominatim (1 request a
// second, its usage policy), near Boston. The searched text is never logged.
const PHOTON = 'https://photon.komoot.io/api/';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const PLACES_BBOX = [-71.6, 42.0, -70.6, 42.75]; // west, south, east, north: the MBTA area, roughly
const PLACES_TIMEOUT_MS = 6000; // Photon's public instance answers in ~1.5-4 s
const PLACES_TTL = DAY;
const MAX_PLACE_QUERIES = 500;
const MAX_PLACES = 5;
const USER_AGENT = 'T-Minus (https://t-minus.lucasp.net)';

// The app's files (an allowlist: nothing else under the repo root is served).
// Declarative Web Push (W3C Push API; Safari 18.4+ shows it even when the service worker fails).
// `mutable`: the worker still runs first (it closes a same-tag notification on iOS). The top-level
// copy is for workers from before this format (they read `event.data` only).
export const PUBLIC_URL = 'https://t-minus.lucasp.net/';
export function declarativePush({ kind, title, body, tag, renotify }, navigate) {
  const n = { title, body, tag, renotify };
  return { web_push: 8030, mutable: true, notification: { ...n, navigate, lang: 'en-US', data: { kind } }, ...n };
}

// The same push for APNs (the iOS app; `endpoint: 'apns:<token>'`): headers and JSON body for
// server/apns.mjs. The tag replaces a same-tag notification (`apns-collapse-id`, at most 64 bytes:
// longer tags are hashed). First sends and earlier times are Time Sensitive with a sound; quiet
// updates (`renotify: false`) are passive.
// Staging's service worker: it clears the caches and unregisters itself, so the page always
// comes from the server (the app registers sw.js as usual; DESIGN.md "Staging").
export const STAGING_SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
})()));
`;

export const APNS_PREFIX = 'apns:';
// The boarding question (`kind: 'board'`) has the app's Yes / Missed it actions (the iOS app
// registers the `board` category); `data` goes along for the app (the reminder's id).
// `hash`: sha256 as base64url (server/node-deps.mjs), for a tag over 64 bytes.
export function apnsPush({ kind, title, body, tag, renotify, data = null }, hash = null) {
  const quiet = renotify === false;
  const long = tag != null && new TextEncoder().encode(tag).length > 64;
  if (long && !hash) throw new Error('apnsPush: a tag over 64 bytes needs hash');
  const collapse = tag == null ? null : long ? hash(tag) : tag;
  return {
    headers: { 'apns-push-type': 'alert', 'apns-priority': quiet ? '5' : '10', ...(collapse && { 'apns-collapse-id': collapse }) },
    body: { aps: { alert: { title, body }, 'interruption-level': quiet ? 'passive' : 'time-sensitive', ...(!quiet && { sound: 'default' }), ...(kind === 'board' && { category: 'board' }) }, kind, ...data },
  };
}

// A Live Activity push (the iOS app's Lock Screen card for a followed ride, or a reminder's leave
// card): `event` 'start', 'update' or 'end', `state` from liveActivityState / leaveActivityState.
// server/apns.mjs sends it with the `<bundle id>.push-type.liveactivity` topic: a start to the
// app's push-to-start token (`attributes`: RideAttributes' fields, decoded by ActivityKit; it
// requires an alert; `input-push-token` asks iOS for the new card's update token), the rest to
// the card's own token. Updates are sent only on change, so the card goes stale (dimmed) only
// ACTIVITY_STALE_MS after its countdown ends without a newer one (no countdown: no stale date);
// an end is dismissed at `dismissAt`. `alert` ({ title, body }): the card lights up and buzzes;
// `quiet`: the alert without a sound (the quiet start: push-to-start needs an alert).
export const ACTIVITY_STALE_MS = 2 * 60_000;
export function apnsActivityPush({ event, state, nowMs, urgent = false, dismissAt = null, attributes = null, alert = null, quiet = false }) {
  const sec = ms => Math.floor(ms / 1000);
  const staleAt = event !== 'end' && state.until ? Math.max(nowMs, state.until * 1000) + ACTIVITY_STALE_MS : null;
  return {
    headers: { 'apns-push-type': 'liveactivity', 'apns-priority': urgent || event === 'start' ? '10' : '5' },
    body: {
      aps: {
        timestamp: sec(nowMs), event, 'content-state': state,
        ...(event === 'start' && { 'attributes-type': 'RideAttributes', attributes, 'input-push-token': 1 }),
        ...(alert && { alert: { title: alert.title, body: alert.body, ...(!quiet && { sound: 'default' }) } }),
        ...(staleAt != null && { 'stale-date': sec(staleAt) }),
        ...(dismissAt != null && { 'dismissal-date': sec(dismissAt) }),
      },
    },
  };
}

const STATIC = {
  '/': 'index.html', '/index.html': 'index.html', '/core.js': 'core.js', '/setup.js': 'setup.js', '/sw.js': 'sw.js',
  '/app.css': 'app.css', '/ui.js': 'ui.js', '/share.js': 'share.js',
  '/manifest.json': 'manifest.json', '/icons/icon.svg': 'icons/icon.svg', '/icons/icon-192.png': 'icons/icon-192.png',
  '/icons/icon-512.png': 'icons/icon-512.png', '/basemap.json': 'basemap.json',
  // Figtree (app.css @font-face; OFL, fonts/OFL.txt).
  '/fonts/figtree-400.woff2': 'fonts/figtree-400.woff2', '/fonts/figtree-600.woff2': 'fonts/figtree-600.woff2',
  '/fonts/figtree-700.woff2': 'fonts/figtree-700.woff2',
  // The simulator (DESIGN.md "Simulator"): its page code, and this server and its memory store, run in the page.
  '/sim.js': 'sim.js', '/sim-mbta.js': 'sim-mbta.js', '/sim-presets.js': 'sim-presets.js', '/sim-page.js': 'sim-page.js',
  '/server/app.mjs': 'server/app.mjs', '/server/memory-store.mjs': 'server/memory-store.mjs',
};
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };

// "Pending notifications": a stored reminder or followed ride as the phone sees it (no
// subscription keys), with its next push.
function pendingView(e, t) {
  const base = { id: e.id, kind: e.kind === 'ride' ? 'ride' : 'reminder', tripName: e.tripName, createdAt: e.createdAt, lastCheckAt: e.lastCheckAt ?? null, next: nextPush(e, t) };
  if (e.kind === 'ride') {
    const activity = e.activity ? { sent: e.activity.sent ?? 0, title: e.activity.last?.title ?? null, error: e.activity.error ?? null } : null;
    return { ...base, ride: e.ride, phase: ridePhase(e.ride, tripShape(e.trip).walkAfter, t).kind, alert: e.alert, alerts: e.alerts !== false, activity };
  }
  const first = tripShape(e.trip).transit[0];
  const c = e.card && !e.card.tried ? e.card : null;
  const activity = c ? { sent: c.sent ?? 0, title: c.last?.title ?? null, error: c.error ?? null, token: !!c.token } : null;
  return { ...base, key: e.key, leaveBy: e.leaveBy, headsUps: remHeadsUps(e), route: first?.label ?? first?.route ?? null, ...(activity && { activity }), ...(e.card?.dismissed && { cardDismissed: true }) };
}

// A followed ride past its last connection, kept a while for its re-plans (`keptUntil`): not one
// being followed any more (the list, the per-phone limit, the auto-bell). Nor a cancelled ride's reminder kept only to end
// its card (`ending`).
const listed = e => !e.keptUntil && !e.ending;
const nearBoston = (lat, lon) => lat >= 41.5 && lat <= 43.5 && lon >= -72.5 && lon <= -69.5;
const TRANSIT_KINDS = /^(highway=(bus_stop|platform)|public_transport=|railway=(station|halt|stop|tram_stop|subway_entrance|platform)|amenity=(bus_station|shelter))/;
const round5 = x => Number(Number(x).toFixed(5));
// A place's second line: its street address and town, or what it is and the town.
function placeDetail({ house, street, city, kind }) {
  const what = /^place=(suburb|neighbourhood|quarter)/.test(kind) ? 'neighborhood' : kind.startsWith('highway=') ? 'street' : null;
  const addr = street ? [house, street].filter(Boolean).join(' ') : null;
  return [what ?? addr, city].filter(Boolean).join(', ');
}
function uniquePlaces(list) {
  const seen = new Set();
  return list.filter(p => p.name && !TRANSIT_KINDS.test(p.kind) && !seen.has(`${p.name}|${p.detail}`) && seen.add(`${p.name}|${p.detail}`))
    .slice(0, MAX_PLACES).map(({ kind: _, ...p }) => p);
}
function photonPlaces(doc) {
  return uniquePlaces((doc?.features ?? []).map(f => {
    const a = f.properties ?? {};
    const kind = `${a.osm_key}=${a.osm_value}`;
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const house = a.housenumber, street = a.street, city = a.city ?? a.town ?? a.village ?? a.district;
    // An address alone (no name): the street address as the name, the town as the detail.
    if (!a.name && street) return { name: [house, street].filter(Boolean).join(' '), detail: city ?? '', lat: round5(lat), lon: round5(lon), kind };
    return { name: a.name, detail: placeDetail({ house, street: a.name === street ? null : street, city, kind }), lat: round5(lat), lon: round5(lon), kind };
  }));
}
function nominatimPlaces(list) {
  return uniquePlaces((Array.isArray(list) ? list : []).map(x => {
    const a = x.address ?? {};
    const kind = `${x.category}=${x.type}`;
    const house = a.house_number, street = a.road, city = a.city ?? a.town ?? a.village ?? a.suburb;
    const name = x.name || [house, street].filter(Boolean).join(' ') || String(x.display_name ?? '').split(',')[0];
    return { name, detail: placeDetail({ house: x.name ? house : null, street: x.name ? street : null, city, kind }), lat: round5(x.lat), lon: round5(x.lon), kind };
  }));
}

export function createApp({ fetch, send: sendRaw, store, now = Date.now, apiKey, publicKey, publicUrl = PUBLIC_URL, staticRoot = null, proxy = true, mbtaBudget = MBTA_BUDGET, mbtaLimit = MBTA_LIMIT, publicBudget = PUBLIC_BUDGET, maxShares = MAX_SHARES, cacheBytes = MAX_CACHE_BYTES, log = () => {}, sendTimeoutMs = SEND_TIMEOUT_MS, rum = {}, env = null, commit = null, hash = null, gzip = null, readStaticFile = null }) {
  // A push that never finishes fails after sendTimeoutMs instead of stopping the loop (2026-10-19:
  // a hung APNs push held the loop for an hour: no reminders went out until a restart).
  const send = (sub, payload) => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('push timed out')), sendTimeoutMs); });
    return Promise.race([sendRaw(sub, payload), late]).finally(() => clearTimeout(timer));
  };
  const schedules = new Map(); // reminder id -> { at, docs }
  const limited = minuteLimiter(RATE_LIMIT); // per IP
  let tests = []; // pending test notifications: { subscription, at }
  const nearbyStopsCache = new Map(); // cell -> { at, stops }
  let network = null; // auto-route: { net, at } (transitNetwork), rebuilt daily
  let building = null;
  const plans = new Map(); // `${from}>${to}` -> planTrips options
  const places = new Map(); // lowercased query -> { at, places }
  const tripStopCounts = new Map(); // `${tripId}@${date}:${board}>${alight}` -> stops ridden (legStopCounts)
  const timedPlans = new Map(); // plan key + walks + slack -> { at, body }
  let nominatimAt = -Infinity; // its last request (1 a second)
  const nearbySetCache = new Map(); // stop ids + hour -> { routeIds, schedules }
  const files = new Map(); // file -> { body, etag }
  let ticking = false;
  const copies = new Map(); // MBTA cache key -> { at, doc | text, lastModified } (realtime classes)
  const inFlight = new Map(); // MBTA cache key -> the pending fetch, shared
  const proxyLimited = minuteLimiter(PROXY_RATE_LIMIT); // per IP
  let calls = { minute: 0, count: 0 }; // the server's MBTA calls this minute (the budget guard)

  // ---------- MBTA (through the shared cache) ----------

  // The key goes in a header, never the URL: URLs end up in traces and logs.
  const keyHeader = apiKey ? { 'x-api-key': apiKey } : {};
  const docOf = e => (e.doc ??= JSON.parse(e.text));
  const textOf = e => (e.text ??= JSON.stringify(e.doc));

  let copyBytes = 0; // the JSON text held in `copies`
  const dropCopy = key => { copyBytes -= copies.get(key)?.size ?? 0; copies.delete(key); };
  // Oldest first, past either limit (a copy larger than the whole budget isn't kept).
  function keepCopy(key, e) {
    dropCopy(key);
    e.size = textOf(e).length;
    copies.set(key, e);
    copyBytes += e.size;
    for (const k of copies.keys()) { if (copies.size <= MAX_MEMORY_COPIES && copyBytes <= cacheBytes) break; dropCopy(k); }
  }

  async function fetchMbta(path, params, key, prev, cls, t) {
    const minute = Math.floor(t / MIN);
    calls = calls.minute === minute ? { minute, count: calls.count + 1 } : { minute, count: 1 };
    const qs = new URLSearchParams(params);
    const headers = { Accept: 'application/vnd.api+json', ...keyHeader, ...(prev?.lastModified && { 'If-Modified-Since': prev.lastModified }) };
    let res;
    try {
      res = await fetch(`${API}${path}?${qs}`, { headers, signal: AbortSignal.timeout(MBTA_TIMEOUT_MS) });
    } catch (e) { throw new Error(`MBTA ${path}: ${e.message}`); }
    const at = now();
    if (res.status === 304 && prev) {
      if (cls.disk) store.cacheTouch(key, at);
      return Object.assign(prev, { at });
    }
    if (!res.ok) throw Object.assign(new Error(`MBTA ${path}: HTTP ${res.status}`), { status: res.status });
    const e = { at, doc: await res.json(), lastModified: res.headers?.get?.('last-modified') ?? null };
    if (cls.disk) { store.cachePut(key, { ...e, text: textOf(e) }); store.cachePrune(MAX_DISK_COPIES, cacheBytes); }
    else keepCopy(key, e);
    return e;
  }

  // An MBTA document through the cache: { at, doc | text, stale }. A fresh copy is reused and
  // concurrent requests share one call. When the MBTA fails (error, 5xx, 429), `stale` allows a
  // copy within its class's limit. `budget`: refuse a new call once this minute's calls reach it.
  async function cached(path, params, { stale = false, budget = Infinity } = {}) {
    const cls = CACHE_CLASSES[MBTA_PROXY_PATHS[path].cache];
    const key = mbtaCacheKey(path, params);
    const t = now();
    const prev = cls.disk ? store.cacheGet(key) : copies.get(key);
    if (prev && t - prev.at < cls.fresh) return prev;
    const usable = () => stale && prev && now() - prev.at <= cls.stale ? { ...prev, stale: true } : null;
    const used = calls.minute === Math.floor(t / MIN) ? calls.count : 0;
    if (!inFlight.has(key) && used >= budget) {
      const copy = usable();
      if (copy) return copy;
      throw Object.assign(new Error('Busy'), { busy: true });
    }
    let p = inFlight.get(key);
    if (!p) {
      p = fetchMbta(path, params, key, prev, cls, t).finally(() => inFlight.delete(key));
      inFlight.set(key, p);
    }
    try {
      return await p;
    } catch (e) {
      const copy = e.status && e.status < 500 && e.status !== 429 ? null : usable();
      if (copy) return copy;
      throw e;
    }
  }

  // The server's own requests (reminders, stop alerts, auto-bell): fresh copies only, stopping at the
  // key's limit. A refused check retries in RETRY_MS.
  const mbta = async (path, params) => docOf(await cached(path, params, { budget: mbtaLimit }));
  // Public, server-computed answers are refused first, keeping the proxy's and the reminders' share.
  const publicMbta = async (path, params) => docOf(await cached(path, params, { budget: publicBudget }));

  // GET /api/mbta/<path>?<params>: the app's MBTA requests under the server's key. Same origin
  // only, allowlisted, 120/min per IP; a stale copy carries `x-data-age` (seconds).
  async function proxyMbta(req, res, url, path, ip, t) {
    if (!proxy) return reply(res, 503, { error: 'Proxy off' });
    if (req.method !== 'GET') return reply(res, 404, { error: 'Not found' });
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin') return reply(res, 403, { error: 'Origin not allowed' });
    if (proxyLimited(ip, t)) return reply(res, 429, { error: 'Too many requests' }, retryAfter(t));
    const mbtaPath = path.slice('/mbta'.length);
    const params = [...url.searchParams];
    const err = proxyRequestError(mbtaPath, params);
    if (err) return reply(res, 400, { error: err });
    let e;
    try {
      e = await cached(mbtaPath, Object.fromEntries(params), { stale: true, budget: mbtaBudget });
    } catch (x) {
      if (x.busy) return reply(res, 503, { error: 'Busy' });
      if (x.status && x.status < 500 && x.status !== 429) return reply(res, x.status, { error: x.message });
      return reply(res, 502, { error: x.message });
    }
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    if (e.stale) headers['x-data-age'] = String(Math.max(1, Math.round((now() - e.at) / 1000)));
    let body = new TextEncoder().encode(textOf(e));
    if (gzip && body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
      body = gzip(body);
      headers['content-encoding'] = 'gzip';
    }
    res.writeHead(200, { ...headers, vary: 'accept-encoding', 'content-length': body.length });
    res.end(body);
  }

  // Drops copies past their stale limit (the SQLite rows are pruned on each write).
  function pruneCopies(t) {
    for (const [key, e] of copies) {
      if (t - e.at > CACHE_CLASSES[MBTA_PROXY_PATHS[key.slice(0, key.indexOf('?'))].cache].stale) dropCopy(key);
    }
  }

  // ---------- HTTP ----------

  function reply(res, status, body, headers = {}) {
    res.writeHead(status, { ...headers, ...(body !== undefined && { 'content-type': 'application/json' }) });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let chunks = [];
      req.on('data', c => {
        if (!chunks) return; // over the limit: the rest is read and dropped, so the 413 reaches the client
        size += c.length;
        if (size > MAX_BODY) { chunks = null; reject(Object.assign(new Error('Too large'), { status: 413 })); } else chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks) return;
        const all = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) { all.set(c, at); at += c.length; }
        resolve(new TextDecoder().decode(all));
      });
      req.on('error', reject);
    });
  }

  // Web Push ({ endpoint: 'https://…', keys }) or the iOS app's APNs device token ({ endpoint: 'apns:<hex>' }).
  const validSubscription = sub => typeof sub?.endpoint === 'string' && (/^apns:[0-9a-f]{64,200}$/.test(sub.endpoint)
    || (sub.endpoint.startsWith('https://') && typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string'));
  const validDevice = d => typeof d === 'string' && /^[0-9a-f-]{36}$/.test(d);
  // A Live Activity's APNs push token (hex): a card's own (`activity: { token }`), or the app's
  // push-to-start token (`startToken`, a reminder's leave card).
  const validToken = x => typeof x === 'string' && /^[0-9a-f]{32,400}$/.test(x);
  const activityError = a => (a == null || validToken(a?.token) ? null : 'activity is invalid');

  // The request body for a new reminder, or an error message.
  function checkReminder(b, t) {
    if (!validSubscription(b?.subscription)) return 'subscription is invalid';
    if (!b.trip || validateConfig({ trips: [b.trip] }).length) return 'trip is invalid';
    const n = tripShape(b.trip).transit.length;
    if (!Number.isInteger(b.timingIdx) || b.timingIdx < 0 || b.timingIdx >= n) return 'timingIdx is invalid';
    if (typeof b.key !== 'string' || !b.key || b.key.length > 200) return 'key is invalid';
    // The first vehicle's trip (`key` is the timing vehicle's): its cancellation before the first check.
    if (b.firstTrip != null && !(typeof b.firstTrip === 'string' && b.firstTrip && b.firstTrip.length <= 200)) return 'firstTrip is invalid';
    // `dep`: the ride's departure; past the leave-by (a late bell) the reminder is accepted until it.
    if (b.dep != null && !(Number.isFinite(b.dep) && b.dep > t && b.dep - t <= MAX_AHEAD)) return 'dep must be in the next 12 hours';
    if (!Number.isFinite(b.leaveBy) || b.leaveBy - t > MAX_AHEAD || (b.leaveBy <= t && b.dep == null)) return 'leaveBy must be in the next 12 hours';
    if (b.stopSlackMinutes != null && !(Number.isFinite(b.stopSlackMinutes) && b.stopSlackMinutes >= 0 && b.stopSlackMinutes <= 60)) return 'stopSlackMinutes is invalid';
    if (b.tripName != null && (typeof b.tripName !== 'string' || b.tripName.length > 100)) return 'tripName is invalid';
    if (b.startToken != null && !validToken(b.startToken)) return 'startToken is invalid';
    if (b.requestId != null && !(typeof b.requestId === 'string' && /^[\w-]{1,64}$/.test(b.requestId))) return 'requestId is invalid';
    if (b.dropped != null && !validDropped(b.dropped)) return 'dropped is invalid';
    if (b.stopsAt != null) return stopSharesError(b.stopsAt, n); // the legs bar's stop shares (2026-11-13)
    return null;
  }

  // ---------- the app's files ----------

  // Cache-Control: the page, the service worker and the manifest are revalidated each time;
  // `?v=<hash>` modules never change; icons for a day.
  // Staging (`env: 'staging'`, APP_ENV): nothing is cached, so a reload shows the last deploy.
  function cacheControl(url, file) {
    if (env === 'staging') return 'no-store';
    // Versioned modules, and the fonts (a changed font gets a new name).
    if ((url.searchParams.has('v') && /\.(m?js|css)$/.test(file)) || file.startsWith('fonts/')) return 'public, max-age=31536000, immutable';
    if (file.startsWith('icons/')) return 'public, max-age=86400';
    return 'no-cache';
  }

  async function serveFile(req, res, url) {
    const file = STATIC[url.pathname];
    if (!file) return reply(res, 404, { error: 'Not found' });
    let f = files.get(file);
    if (!f) {
      const body = env === 'staging' && file === 'sw.js' ? new TextEncoder().encode(STAGING_SW) : await readStaticFile(staticRoot, file);
      f = { body, etag: `"${hash(body).slice(0, 22)}"` };
      files.set(file, f);
    }
    const headers = { 'content-type': TYPES[file.split('.').pop()], 'cache-control': cacheControl(url, file), etag: f.etag };
    if (file.endsWith('.html')) Object.assign(headers, HTML_HEADERS);
    if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'content-length': f.body.length });
    res.end(req.method === 'HEAD' ? undefined : f.body);
  }

  const clientIp = req => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
  async function handle(req, res) {
    const t = now();
    const url = new URL(req.url, 'http://x');
    // The API lives under /api/; /health also answers at the root (Railway's health check).
    const isApi = url.pathname.startsWith('/api/') || url.pathname === '/health';
    if (!isApi) {
      const page = url.pathname.match(/^\/r\/([A-Za-z0-9_-]{22})$/);
      if (page && staticRoot && readStaticFile && (req.method === 'GET' || req.method === 'HEAD')) return serveSharePage(req, res, page[1], t, clientIp(req));
      if (staticRoot && readStaticFile && (req.method === 'GET' || req.method === 'HEAD')) return serveFile(req, res, url);
      return reply(res, 404, { error: 'Not found' });
    }
    const path = url.pathname === '/health' ? '/health' : url.pathname.slice(4);
    // Same origin only: the app is served from here and sends its own origin on POST and DELETE;
    // other sites can't make a visitor's browser set or cancel reminders.
    const origin = req.headers.origin;
    if (origin && origin.replace(/^https?:\/\//, '') !== req.headers.host) return reply(res, 403, { error: 'Origin not allowed' });
    const ip = clientIp(req);
    if (path.startsWith('/mbta/')) return proxyMbta(req, res, url, path, ip, t);
    if (limited(ip, t)) return reply(res, 429, { error: 'Too many requests' });

    // `commit`: the deployed commit (RAILWAY_GIT_COMMIT_SHA); `npm run staging` waits for it.
    if (req.method === 'GET' && path === '/health') return reply(res, 200, { ok: true, reminders: store.count(), commit });
    if (req.method === 'GET' && path === '/vapid') return reply(res, 200, { publicKey });
    if (req.method === 'GET' && path === '/config') return reply(res, 200, { rum: { web: rum.web ?? null, ios: rum.ios ?? null }, env });
    // Auto-route: plans from the daily network.
    if (req.method === 'GET' && path === '/plan') {
      let net;
      try { net = await transit(t); } catch (e) { log(`network: ${e.message}`); return reply(res, 503, { error: 'Network unavailable' }); }
      const q = url.searchParams;
      // Up to 4 comma-separated ids each (both sides of a street: either one), or a point
      // ("@lat,lon": an address, a place, the phone's location; ~10 m, the stops within a walk).
      const end = raw => {
        const pt = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(raw);
        if (pt) {
          const [lat, lon] = [Number(pt[1]), Number(pt[2])];
          if (!nearBoston(lat, lon)) return null;
          const key = `@${lat.toFixed(4)},${lon.toFixed(4)}`;
          return { key, ends: pointEnds(net, { lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) }), name: null };
        }
        const ids = raw.split(',');
        if (ids.length > 4 || !ids.every(id => !!(net.stops[id] || net.stations[id]))) return null;
        return { key: raw, ends: raw, name: (net.stations[ids[0]] ?? net.stops[ids[0]]).name };
      };
      const from = end(q.get('from') ?? '');
      const to = end(q.get('to') ?? '');
      if (!from || !to) return reply(res, 400, { error: 'from and to must be up to 4 stop or station ids, or @lat,lon near Boston' });
      const key = `${from.key}>${to.key}`;
      if (q.get('now') !== '1') {
        const options = plans.get(key) ?? remember(plans, key, planTrips(net, from.ends, to.ends), MAX_PLANS);
        return reply(res, 200, { from: from.name, to: to.name, options });
      }
      // Timed from now (the app's planner): the walks at a stop or station end and the stop
      // slack come from the app (a point's walks come with each option).
      const minutes = (name, dflt) => { const v = q.has(name) ? Number(q.get(name)) : NaN; return Number.isInteger(v) && v >= 0 && v <= 60 ? v : dflt; };
      const walks = { wb: minutes('wb', 5), wa: minutes('wa', 5), slack: minutes('slack', 1) };
      const tkey = `${key}#${walks.wb},${walks.wa},${walks.slack}`;
      const hit = timedPlans.get(tkey);
      if (hit && t - hit.at < TIMED_TTL) return reply(res, 200, hit.body);
      const pkey = `${key}#${TIMED_CANDIDATES}`;
      const candidates = plans.get(pkey) ?? remember(plans, pkey, planTrips(net, from.ends, to.ends, 2, TIMED_CANDIDATES), MAX_PLANS);
      const body = { from: from.name, to: to.name, ...(await timePlans(candidates, from, to, walks, t)) };
      if (!body.timedError) remember(timedPlans, tkey, { at: t, body }, MAX_TIMED);
      return reply(res, 200, body);
    }
    if (req.method === 'GET' && path === '/places') {
      const query = (url.searchParams.get('q') ?? '').trim().replace(/\s+/g, ' ');
      if (query.length < 3 || query.length > 100) return reply(res, 400, { error: 'q must be 3 to 100 characters' });
      const key = query.toLowerCase();
      const hit = places.get(key);
      if (hit && t - hit.at < PLACES_TTL) return reply(res, 200, { places: hit.places });
      const found = await searchPlaces(query, t);
      if (!found) return reply(res, 502, { error: 'Place search unavailable' });
      if (found.length) remember(places, key, { at: t, places: found }, MAX_PLACE_QUERIES); // an empty answer is asked again
      return reply(res, 200, { places: found });
    }
    if (req.method === 'GET' && path === '/nearby') {
      const lat = Number(url.searchParams.get('lat'));
      const lon = Number(url.searchParams.get('lon'));
      if (!nearBoston(lat, lon)) return reply(res, 400, { error: 'lat/lon must be near Boston' });
      try { return reply(res, 200, await nearby(lat, lon, t)); }
      catch (e) { log(`nearby: ${e.message}`); return reply(res, e.busy ? 503 : 502, { error: e.busy ? 'Busy' : 'MBTA unavailable' }); }
    }

    // A shared ride's answer (public: the link is the secret).
    const sh = path.match(/^\/shares\/([A-Za-z0-9_-]{22})$/);
    if (req.method === 'GET' && sh) {
      const rec = store.shareGet(sh[1]);
      if (!rec) return reply(res, 404, { error: 'Not found' });
      if (shareGetLimited(rec.id, t)) return reply(res, 429, { error: 'Too many requests' }, retryAfter(t));
      return reply(res, 200, await shareAnswer(rec, t), { 'cache-control': 'no-store' });
    }

    let body;
    if (req.method === 'POST' || (req.method === 'PUT' && path === '/auto-bells')) {
      try { body = JSON.parse(await readBody(req)); } catch (e) { return reply(res, e.status ?? 400, { error: e.status ? 'Body too large' : 'Invalid JSON' }); }
    }

    // The setup's test notification, sent TEST_PUSH_DELAY_MS later; one pending per subscription.
    if (req.method === 'POST' && path === '/test-push') {
      if (!validSubscription(body?.subscription)) return reply(res, 400, { error: 'subscription is invalid' });
      if (tests.length >= MAX_TESTS || tests.some(x => x.subscription.endpoint === body.subscription.endpoint)) {
        return reply(res, 429, { error: 'A test notification is already on its way' });
      }
      tests.push({ subscription: body.subscription, at: t + TEST_PUSH_DELAY_MS });
      return reply(res, 202, { at: t + TEST_PUSH_DELAY_MS });
    }

    // The iOS app's widget: the shown trip's next leave-bys as a timeline (widgetView). Stateless:
    // the widget sends the trips and the trip choice's inputs (the app writes them to the shared keychain).
    if (req.method === 'POST' && path === '/widget') {
      const err = widgetRequestError(body);
      if (err) return reply(res, 400, { error: err });
      if (!body.trips.length) return reply(res, 200, widgetView(null, [], t));
      const cfg = { trips: body.trips };
      try {
        // The ride the app follows (widgetFollow), on its own trip; ended or gone: leave times.
        // The large size (2026-11-13: `size=large`, `show=timeline|rides`): the trip's timeline for
        // followed states and "Trip timeline", with the shown ride's stop counts (legStopCounts);
        // in the bell's and walking states also the next ride (widgetNextRide, 2026-11-17: "Last
        // ride today" only when today's rows reach the end of service uncut).
        const large = url.searchParams.get('size') === 'large';
        const slack = body.stopSlackMinutes;
        // A trip's first vehicles known cancelled: the app's, and the belled one the server remembers.
        const bus = bellCancelled(body.state) ? body.state.target.legs[0] : null;
        const droppedOf = trip => droppedTrips([...(body.dropped?.[trip.id] ?? []), ...(bus && trip.id === body.state.trip ? [bus] : [])], t);
        // The shown ride: { legs, nextDay } (a next-day row counts on that day's trips).
        const timeline = async (trip, docs, { legs, nextDay }) => ({
          trip, slack, names: stopNames(...docs.scheduleDocs, ...docs.predictions, ...(docs.nextDay ?? [])),
          counts: await legStopCounts(trip, legs, nextDay ? docs.nextDay : docs.scheduleDocs, (nextDay ? nextServiceWindow(t) : scheduleWindow(t)).date),
        });
        if (body.state) {
          const trip = cfg.trips.find(x => x.id === body.state.trip);
          const { follow, docs } = await widgetFollowing(trip, body.state, slack, t, droppedOf(trip));
          if (follow) {
            // `next`: widgetView shows it in the bell's and walking states only.
            const big = large && {
              ...await timeline(trip, docs, { legs: follow.kind === 'ride' ? follow.ride.legs : follow.row.legs }),
              next: follow.row ? widgetNextRide(docs.rows, follow.row, docs.toEnd) : '',
            };
            return reply(res, 200, widgetView(trip.name, null, t, follow, big));
          }
        }
        const trip = cfg.trips[shownTrip(t, cfg, body.oneOffAt, body.override, body.lastUsed)];
        const { rows, docs } = await widgetRows(trip, slack, t, droppedOf(trip));
        const big = large && url.searchParams.get('show') === 'timeline' && rows.length ? await timeline(trip, docs, rows[0]) : null;
        return reply(res, 200, widgetView(trip.name, rows, t, null, big));
      } catch (e) {
        log(`widget: ${e.message}`);
        return reply(res, e.busy ? 503 : 502, { error: e.busy ? 'Busy' : 'MBTA unavailable' });
      }
    }

    // The setup's "Pending notifications" (debug): this phone's reminders and followed rides, each
    // with its next push, and the pushes sent to it in the last 24 h. POST, so the push endpoint
    // (a secret) stays out of URLs. Clear deletes them all; the log stays.
    if (req.method === 'POST' && (path === '/pending' || path === '/pending/clear')) {
      if (!validSubscription(body?.subscription)) return reply(res, 400, { error: 'subscription is invalid' });
      const ep = body.subscription.endpoint;
      if (path === '/pending/clear') {
        const entries = store.forEndpoint(ep);
        const ids = entries.map(e => e.id);
        const shown = entries.filter(listed).length;
        const kept = entries.filter(e => (e.cancelled || e.ending) && cardUp(e));
        for (const e of entries) if (!kept.includes(e)) endCardNow(e, t);
        store.deleteFor(ep);
        for (const id of ids) schedules.delete(id);
        for (const e of kept) store.add(onlyEnding(e, t));
        return reply(res, 200, { deleted: shown });
      }
      return reply(res, 200, { now: t, entries: store.forEndpoint(ep).filter(listed).map(e => pendingView(e, t)), log: store.logFor(ep, t - DAY) });
    }

    // The iOS app's diagnostics (registration and plugin errors), per device (a random id the app
    // keeps), for setup's "Pending notifications"; 24 h, newest APP_LOG_MAX lines.
    if (req.method === 'POST' && path === '/log') {
      if (!validDevice(body?.device)) return reply(res, 400, { error: 'device is invalid' });
      if (typeof body.source !== 'string' || !body.source || body.source.length > 40) return reply(res, 400, { error: 'source is invalid' });
      if (typeof body.message !== 'string' || body.message.length > 500) return reply(res, 400, { error: 'message is invalid' });
      store.logApp(body.device, { at: t, source: body.source, message: body.message }, t - DAY, APP_LOG_MAX);
      return reply(res, 204, undefined);
    }
    if (req.method === 'POST' && path === '/log/read') {
      if (!validDevice(body?.device)) return reply(res, 400, { error: 'device is invalid' });
      return reply(res, 200, { lines: store.appLogFor(body.device, t - DAY) });
    }

    // Auto-bell: the phone's schedules (`trips`: [{ tripRef (the trip's id), tripName, trip,
    // autoBell }]), all of them at once (empty: none). A trip keeps the day it last belled, and
    // its lookup (`pending`, done or failing) while its trip, days, time and slack are unchanged;
    // otherwise the lookup is redone (at once when past its time). The reply's `next`: when each
    // schedule's next step (lookup or bell) is due.
    if (req.method === 'PUT' && path === '/auto-bells') {
      if (!validSubscription(body?.subscription)) return reply(res, 400, { error: 'subscription is invalid' });
      if (body.startToken != null && !validToken(body.startToken)) return reply(res, 400, { error: 'startToken is invalid' });
      if (body.stopSlackMinutes != null && !(Number.isFinite(body.stopSlackMinutes) && body.stopSlackMinutes >= 0 && body.stopSlackMinutes <= 60)) return reply(res, 400, { error: 'stopSlackMinutes is invalid' });
      if (!Array.isArray(body.trips) || body.trips.length > MAX_AUTO_BELLS) return reply(res, 400, { error: `trips must be a list of at most ${MAX_AUTO_BELLS}` });
      for (const a of body.trips) {
        if (typeof a?.tripRef !== 'string' || !TRIP_ID_RE.test(a.tripRef)) return reply(res, 400, { error: 'tripRef is invalid' });
        if (typeof a.tripName !== 'string' || !a.tripName || a.tripName.length > 100) return reply(res, 400, { error: 'tripName is invalid' });
        if (!a.trip || validateConfig({ trips: [a.trip] }).length) return reply(res, 400, { error: 'trip is invalid' });
        if (!validAutoBell(a.autoBell)) return reply(res, 400, { error: 'autoBell is invalid' });
      }
      const ep = body.subscription.endpoint;
      const mine = store.autoBellsFor(ep);
      const old = new Map(mine.filter(a => a.tripRef).map(a => [a.tripRef, a]));
      // Rows from before trip ids (`index`, no `tripRef`): matched by name, once.
      const legacy = new Map(mine.filter(a => !a.tripRef).map(a => [a.tripName, a]));
      const slack = body.stopSlackMinutes ?? 1;
      const list = body.trips.map(a => {
        const kept = old.get(a.tripRef);
        const lastDate = (kept ?? legacy.get(a.tripName))?.lastDate ?? null;
        const unchanged = kept?.stopSlackMinutes === slack
          && JSON.stringify([kept.trip, kept.autoBell]) === JSON.stringify([a.trip, a.autoBell]);
        const pending = unchanged ? kept.pending ?? null : null;
        return {
          id: globalThis.crypto.randomUUID(), subscription: body.subscription, ...(body.startToken && { startToken: body.startToken }),
          stopSlackMinutes: slack, tripRef: a.tripRef, tripName: a.tripName, trip: a.trip, autoBell: a.autoBell,
          lastDate, ...(pending && { pending }), nextAt: autoBellNext(a.autoBell, lastDate, t, pending)?.at ?? null,
        };
      });
      store.replaceAutoBells(ep, list);
      log(`auto-bells: ${list.length} for a phone`);
      return reply(res, 200, { next: list.map(a => ({ tripRef: a.tripRef, at: a.nextAt })) });
    }
    // The bells the server set (auto-bell), for the app to show: [{ id, tripRef (null: from before
    // trip ids; the app deletes it), tripName, key, leaveBy, dep, headsUps, timingIdx, legs }].
    if (req.method === 'POST' && path === '/bells') {
      if (!validSubscription(body?.subscription)) return reply(res, 400, { error: 'subscription is invalid' });
      const bells = store.forEndpoint(body.subscription.endpoint).filter(e => e.kind !== 'ride' && e.auto && !e.cancelled && listed(e))
        .map(e => ({ id: e.id, tripRef: e.auto.tripRef ?? null, tripName: e.tripName, key: e.key, leaveBy: e.leaveBy, dep: e.seen?.firstDep ?? e.auto.dep, headsUps: remHeadsUps(e), timingIdx: e.timingIdx, legs: e.seen?.legs ?? e.auto.legs }));
      return reply(res, 200, { bells });
    }

    if (req.method === 'POST' && path === '/reminders') {
      const err = checkReminder(body, t);
      if (err) return reply(res, 400, { error: err });
      // A retry of the same bell attempt (its response was lost): the reminder already set.
      const mine = store.forEndpoint(body.subscription.endpoint);
      const same = body.requestId && mine.find(e => e.kind !== 'ride' && e.requestId === body.requestId);
      if (same) return reply(res, 200, { id: same.id, headsUps: remHeadsUps(same) });
      if (mine.filter(listed).length >= MAX_PER_SUBSCRIPTION) {
        return reply(res, 429, { error: `At most ${MAX_PER_SUBSCRIPTION} reminders at a time` });
      }
      const rem = {
        id: globalThis.crypto.randomUUID(), subscription: body.subscription, trip: body.trip, tripName: body.tripName ?? body.trip.name,
        stopSlackMinutes: body.stopSlackMinutes ?? 1, timingIdx: body.timingIdx, key: body.key,
        leaveBy: body.leaveBy, headsUps: headsUpsDue(body.leaveBy, t), missing: 0, nextPollAt: t, createdAt: t,
        ...(body.firstTrip && { first: { tripId: body.firstTrip, ...(body.dep != null && { dep: body.dep }) } }),
        ...(body.startToken && { startToken: body.startToken }), ...(body.leaveBy <= t && { late: true }), ...(body.stopsAt && { stopsAt: body.stopsAt }),
        ...(body.requestId && { requestId: body.requestId }), ...(body.dropped?.length && { dropped: body.dropped }),
      };
      store.add(rem);
      log(`reminder ${rem.id} for ${rem.key}, leave by ${new Date(rem.leaveBy).toISOString()}`);
      return reply(res, 201, { id: rem.id, headsUps: rem.headsUps });
    }

    // Stop alerts: the server follows a tracked ride (re-planning connections) and pushes before
    // each drop-off. PUT replaces the legs (the app switched vehicles), keeping what was sent.
    const newActivity = a => (a ? { token: a.token, last: null, sent: 0 } : null);
    // A validated update's `ride` (new legs), `activity` (a new token starts over) and `alerts`,
    // each optional; polled at the next tick.
    // New legs; a body without notes (an older page) keeps the record's for legs on the same trip.
    const withNotes = (next, was) => {
      if (next.missed || next.cancelled || !was) return next;
      const same = k => was.legs[k]?.tripId === next.legs[k]?.tripId;
      const cancelled = Object.entries(was.cancelled ?? {}).filter(([k]) => same(k));
      return rideBody({ ...next, missed: was.missed && same(was.missed.leg) ? was.missed : null, cancelled: cancelled.length ? Object.fromEntries(cancelled) : null });
    };
    const applyRideUpdate = (b, ride) => {
      if (b.ride != null) ride.ride = withNotes(rideBody(b.ride), ride.ride);
      if (b.activity && b.activity.token !== ride.activity?.token) ride.activity = newActivity(b.activity);
      if (b.alerts != null) ride.alerts = b.alerts;
      delete ride.keptUntil; // judged again at the next tick
      ride.nextPollAt = t;
    };
    if (req.method === 'POST' && path === '/rides') {
      if (!validSubscription(body?.subscription)) return reply(res, 400, { error: 'subscription is invalid' });
      const err = checkRide(body.trip, body.ride, t);
      if (err) return reply(res, 400, { error: err });
      if (body.tripName != null && (typeof body.tripName !== 'string' || body.tripName.length > 100)) return reply(res, 400, { error: 'tripName is invalid' });
      const aErr = activityError(body.activity);
      if (aErr) return reply(res, 400, { error: aErr });
      if (body.alerts != null && typeof body.alerts !== 'boolean') return reply(res, 400, { error: 'alerts is invalid' });
      // The same ride posted twice (the iOS app's native boarding and its page, 93 ms apart,
      // 2026-11-12; a retry after a lost response): one entry, its id for both, what was sent kept.
      const mine = store.forEndpoint(body.subscription.endpoint);
      const same = mine.find(e => e.kind === 'ride' && e.trip?.id === body.trip.id && e.ride?.boardedAt === body.ride.boardedAt);
      if (same) {
        applyRideUpdate(body, same);
        store.update(same);
        log(`ride ${same.id} posted again`);
        return reply(res, 200, { id: same.id });
      }
      if (mine.filter(listed).length >= MAX_PER_SUBSCRIPTION) {
        return reply(res, 429, { error: `At most ${MAX_PER_SUBSCRIPTION} reminders at a time` });
      }
      // A cancellation the ride already knows of isn't pushed again (a re-post after a restart).
      const { walkAfter } = tripShape(body.trip);
      const phase = ridePhase(body.ride, walkAfter, t);
      const seen = body.ride.cancelled?.[phase.kind === 'riding' ? phase.leg + 1 : phase.leg];
      const cancelledTrip = seen?.dep != null ? seen.trips.at(-1) : null;
      // `alerts: false`: followed only for its Live Activity (stop alerts off), no notifications.
      const ride = {
        kind: 'ride', id: globalThis.crypto.randomUUID(), subscription: body.subscription, trip: body.trip, tripName: body.tripName ?? body.trip.name,
        ride: rideBody(body.ride), alert: { sent: {}, missedDep: null, none: false, ...(cancelledTrip && { cancelledTrip }) },
        alerts: body.alerts !== false, activity: newActivity(body.activity),
        nextPollAt: t, createdAt: t,
      };
      store.add(ride);
      log(`ride ${ride.id} on ${ride.ride.legs.map(l => l.tripId).join(', ')}`);
      return reply(res, 201, { id: ride.id });
    }
    // A setup save's new copy of the trip (`trip`, same legs: new walks or transfers) and its
    // name (`tripName`), for a ride or a reminder; the error message, or null.
    const tripUpdateError = (b, entry) => {
      if (b?.tripName != null && (typeof b.tripName !== 'string' || !b.tripName || b.tripName.length > 100)) return 'tripName is invalid';
      if (b?.trip == null) return null;
      if (validateConfig({ trips: [b.trip] }).length) return 'trip is invalid';
      return legsKey(b.trip) === legsKey(entry.trip) ? null : 'trip has other legs';
    };
    const applyTripUpdate = (b, entry) => {
      if (b?.trip != null) entry.trip = b.trip;
      if (b?.tripName != null) entry.tripName = b.tripName;
      if (b?.trip != null || b?.tripName != null) entry.nextPollAt = t;
    };
    // Share my ride. POST: a new share (the device's other live shares end, `replaced`); its secret
    // comes back once. PUT (Bearer secret): a changed state, trip (same legs) or name; an `ended`
    // share revives within SHARE_RESUME_MS with `resume` (an Undo). DELETE: ends it.
    if (req.method === 'POST' && path === '/shares') {
      const err = shareRequestError(body);
      if (err) return reply(res, 400, { error: err });
      if (shareCreateLimited(ip, t)) return reply(res, 429, { error: 'Too many new shares' });
      // Only live shares count: an ended share, or one past its end, expires within a day (shareTimes).
      if (store.shareCount(t + DAY) >= maxShares) return reply(res, 503, { error: 'Too many shared rides' });
      const secret = body.secret ?? randomToken(32);
      const owner = await hashSecret(secret);
      const rec = {
        id: randomToken(16), owner, trip: shareTrip(body.trip), state: body.state, name: (body.name ?? '').trim(), slack: body.slack ?? 1,
        createdAt: t, updatedAt: t, end: null,
      };
      shareTimes(rec);
      // Already over: refused before the device's live share is replaced.
      if (legsEta(stateLegs(rec.state), tripShape(rec.trip).walkAfter) + SHARE_AFTER_MIN * MIN <= t) return reply(res, 400, { error: 'state is over' });
      for (const old of store.sharesFor(owner)) endShare(old, 'replaced', t);
      store.shareAdd(rec);
      log('share created');
      return reply(res, 201, { id: rec.id, ...(body.secret == null && { secret }) });
    }
    if (req.method === 'PUT' && sh) {
      let b;
      try { b = JSON.parse(await readBody(req)); } catch (e) { return reply(res, e.status ?? 400, { error: e.status ? 'Body too large' : 'Invalid JSON' }); }
      let rec = store.shareGet(sh[1]);
      if (!rec) return reply(res, 404, { error: 'Not found' });
      if (!(await shareAuthorized(req, rec))) return reply(res, 401, { error: 'Not authorized' });
      rec = store.shareGet(sh[1]); // read again: a DELETE may have ended it during the wait
      if (!rec) return reply(res, 404, { error: 'Not found' });
      if (sharePutLimited(rec.id, t)) return reply(res, 429, { error: 'Too many requests' }, retryAfter(t));
      if (rec.end) {
        if (!(b?.resume === true && rec.end.reason === 'ended' && t - rec.end.at <= SHARE_RESUME_MS)) return reply(res, 410, { error: 'Ended' });
        rec.end = null;
      }
      const err = shareRequestError(b ?? {}, { trip: rec.trip });
      if (err) return reply(res, 400, { error: err });
      if (b.trip != null) {
        const next = shareTrip(b.trip);
        if (legsKey(next) !== legsKey(rec.trip)) return reply(res, 400, { error: 'trip has other legs' });
        rec.trip = next;
      }
      if (b.state != null) rec.state = b.state;
      if (b.name != null) rec.name = b.name.trim();
      if (b.slack != null) rec.slack = b.slack;
      rec.updatedAt = t;
      shareTimes(rec);
      store.shareUpdate(rec);
      shareMemo.delete(rec.id);
      shareInflight.delete(rec.id);
      return reply(res, 204, undefined);
    }
    if (req.method === 'DELETE' && sh) {
      let rec = store.shareGet(sh[1]);
      if (!rec) return reply(res, 204, undefined);
      if (!(await shareAuthorized(req, rec))) return reply(res, 401, { error: 'Not authorized' });
      rec = store.shareGet(sh[1]); // read again: a PUT may have changed it during the wait
      if (!rec) return reply(res, 204, undefined);
      const q = url.searchParams;
      const reason = ['ended', 'missed', 'cancelled'].includes(q.get('reason')) ? q.get('reason') : 'stopped';
      const extra = {};
      if (reason === 'missed') {
        const legs = stateLegs(rec.state);
        const leg = legs[Number(q.get('leg'))] ?? legs[0];
        const dep = Number(q.get('dep'));
        Object.assign(extra, { vehicle: vehicleLabel(leg) ?? null, dep: Number.isFinite(dep) && q.get('dep') ? dep : leg.dep });
      }
      endShare(rec, reason, t, extra);
      return reply(res, 204, undefined);
    }

    const r = path.match(/^\/rides\/([\w-]{1,64})$/);
    if (req.method === 'PUT' && r) {
      let b;
      try { b = JSON.parse(await readBody(req)); } catch (e) { return reply(res, e.status ?? 400, { error: e.status ? 'Body too large' : 'Invalid JSON' }); }
      const ride = store.get(r[1]);
      if (ride?.kind !== 'ride') return reply(res, 404, { error: 'Not found' });
      // Each field is optional: `ride` (new legs), `activity` (its push token, which may come
      // after the POST), `alerts` (stop alerts turned on or off), `trip` and `tripName` (setup
      // saved the trip with the same legs: renamed, other walks or transfers).
      const tErr = tripUpdateError(b, ride);
      if (tErr) return reply(res, 400, { error: tErr });
      const err = b?.ride != null && checkRide(ride.trip, b.ride, t);
      if (err) return reply(res, 400, { error: err });
      const aErr = activityError(b?.activity);
      if (aErr) return reply(res, 400, { error: aErr });
      if (b?.alerts != null && typeof b.alerts !== 'boolean') return reply(res, 400, { error: 'alerts is invalid' });
      applyRideUpdate(b ?? {}, ride);
      applyTripUpdate(b, ride);
      store.update(ride);
      return reply(res, 204, undefined);
    }
    if (req.method === 'DELETE' && r) {
      const ride = store.get(r[1]);
      const found = ride?.kind === 'ride' && store.delete(r[1]);
      schedules.delete(r[1]);
      return reply(res, found ? 204 : 404, undefined);
    }

    // The ride as followed (its re-plans), for the app opened again after a while.
    if (req.method === 'GET' && r) {
      const ride = store.get(r[1]);
      return ride?.kind === 'ride' ? reply(res, 200, { ride: rideBody(ride.ride) }) : reply(res, 404, { error: 'Not found' });
    }

    const m = path.match(/^\/reminders\/([\w-]{1,64})$/);
    // Was this belled ride cancelled? Known until the end of the service day, by the reminder's id.
    if (req.method === 'GET' && m) return reply(res, 200, { cancelled: store.cancelledGet(m[1], t) });
    // The iOS app's tokens, each optional: `startToken` (iOS changed its push-to-start token) and
    // `activity: { token }` (the leave card's own token, from the app's native code after a
    // server start; it also proves the card exists). `trip` and `tripName`: setup saved the trip
    // with the same legs (its leave-by is timed with the new walks at the next check).
    if (req.method === 'PUT' && m) {
      let b;
      try { b = JSON.parse(await readBody(req)); } catch (e) { return reply(res, e.status ?? 400, { error: e.status ? 'Body too large' : 'Invalid JSON' }); }
      const rem = store.get(m[1]);
      if (!rem || rem.kind === 'ride') return reply(res, 404, { error: 'Not found' });
      if (b?.startToken != null && !validToken(b.startToken)) return reply(res, 400, { error: 'startToken is invalid' });
      if (b?.activity != null && !validToken(b.activity?.token)) return reply(res, 400, { error: 'activity is invalid' });
      if (b?.started != null && !Number.isFinite(b.started?.atStop)) return reply(res, 400, { error: 'started is invalid' });
      for (const k of ['cardDismissed', 'restartCard']) if (b?.[k] != null && typeof b[k] !== 'boolean') return reply(res, 400, { error: `${k} is invalid` });
      const tErr = tripUpdateError(b, rem);
      if (tErr) return reply(res, 400, { error: tErr });
      // `stopsAt`: the legs bar's stop shares, sent once the app has the stop lists.
      const sErr = b?.stopsAt != null && stopSharesError(b.stopsAt, tripShape(rem.trip).transit.length);
      if (sErr) return reply(res, 400, { error: sErr });
      applyTripUpdate(b, rem);
      if (b?.stopsAt) { rem.stopsAt = b.stopsAt; rem.nextPollAt = t; }
      // `cardDismissed` (the iOS app: the leave card was swiped away or is gone): the reminder's
      // next steps go out as notifications; the card isn't started again by itself.
      if (b?.cardDismissed) {
        rem.card = { tried: true, token: null, dismissed: true, error: null };
        log(`leave card dismissed for ${rem.id}`);
      }
      // `restartCard` ("Show again" in the app): a new start push at the next check; past the
      // leave-by, at "Departs in" (as a late bell).
      if (b?.restartCard) {
        if (rem.asked || rem.started || rem.ending || !rem.startToken) return reply(res, 409, { error: "The card can't start now" });
        rem.card = null;
        if (rem.left) { rem.left = false; rem.late = true; }
        rem.nextPollAt = t;
        log(`leave card restart for ${rem.id}`);
      }
      if (b?.startToken) rem.startToken = b.startToken;
      // `started: { atStop }`: "Leaving now" / "At the stop" with the bell on. No more leave
      // alerts (the app keeps the card as the walk card); the departure asks only when the at-stop
      // time misses it (else the app boards).
      if (b?.started) {
        rem.started = { atStop: b.started.atStop };
        rem.nextPollAt = t;
      }
      if (b?.activity) {
        const live = rem.card && !rem.card.tried ? rem.card : null;
        rem.card = live
          ? { ...live, token: b.activity.token, error: null }
          : { token: b.activity.token, started: t, last: null, was: null, left: false, firstDep: null, sent: 0, error: null };
        if (rem.ending) rem.nextPollAt = t; // the card a cancelled ride left: ended now
        log(`leave card token for ${rem.id}`);
      }
      store.update(rem);
      return reply(res, 204, undefined);
    }
    // `?reason=started`: the trip started without the bell ("Leaving now", "At the stop", boarding); the app keeps
    // the leave card (the walk card). Otherwise (bell off) the card ends at once.
    if (req.method === 'DELETE' && m) {
      const rem = store.get(m[1]);
      // `?reason=cancelled`: the app saw the ride cancelled; the next check tells the rider.
      if (rem && rem.kind !== 'ride' && url.searchParams.get('reason') === 'cancelled') {
        rem.cancelled = true;
        rem.cancelledAt ??= t;
        rem.nextPollAt = t;
        store.update(rem);
        store.cancelledAdd(rem.id, serviceDayEnd(t));
        return reply(res, 204, undefined);
      }
      // Cancelled: over, but its card is still to be ended.
      if ((rem?.cancelled || rem?.ending) && cardUp(rem)) {
        if (!rem.ending) store.update(onlyEnding(rem, t));
        return reply(res, 204, undefined);
      }
      if (rem && rem.kind !== 'ride' && url.searchParams.get('reason') !== 'started') endCardNow(rem, t);
      const found = store.delete(m[1]);
      schedules.delete(m[1]);
      return reply(res, found ? 204 : 404, undefined);
    }
    return reply(res, 404, { error: 'Not found' });
  }

  // ---------- share my ride (DESIGN.md "Share my ride") ----------

  // A share is its own record (not a reminder: it needs no push subscription): the trip without
  // its name or points, the app's en-route state (the widget's `state`), the sharer's name and the
  // end. `owner` is the hash of the sharing device's secret (the app keeps it; every change
  // carries it). The page's answer is timed here at each look (memoized SHARE_VIEW_TTL), so it
  // moves on with the app closed.
  const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const randomToken = n => b64url(globalThis.crypto.getRandomValues(new Uint8Array(n)));
  const hashSecret = async secret => b64url(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))));
  const shareMemo = new Map(); // id -> { at, answer }
  const shareInflight = new Map(); // id -> the answer being timed: a look meanwhile joins it
  const shareGetLimited = minuteLimiter(SHARE_GET_LIMIT); // a link's looks
  const sharePutLimited = minuteLimiter(SHARE_PUT_LIMIT); // its changes
  const shareCreateLimited = minuteLimiter(SHARE_CREATE_LIMIT, 60 * MIN); // an IP's new shares, in memory: reset by a restart
  const stateLegs = st => st.ride?.legs ?? st.target.legs;
  // The tick drops answers past their time and the limits' earlier minutes.
  function pruneShareMemo(t) {
    for (const [id, m] of shareMemo) if (t - m.at >= SHARE_VIEW_TTL) shareMemo.delete(id);
    shareGetLimited.prune(t);
    sharePutLimited.prune(t);
    shareCreateLimited.prune(t);
  }

  // The link works until SHARE_AFTER_MIN after the arrival as tracked (shareLive: a late train keeps
  // it), at most 12 h from its creation (`endsAt`); the record is kept a day longer, for the page's
  // "ended" answer.
  function shareTimes(rec) {
    rec.endsAt = rec.createdAt + SHARE_MAX_MIN * MIN;
    rec.expiresAt = (rec.end?.at ?? rec.endsAt) + DAY;
  }
  function endShare(rec, reason, t, extra = {}) {
    if (rec.end) return;
    rec.end = { reason, at: t, ...extra };
    rec.expiresAt = t + DAY;
    store.shareUpdate(rec);
    shareMemo.delete(rec.id);
    shareInflight.delete(rec.id);
  }
  // The share's live answer, or `{ over: reason }` once it is over (the time past the arrival, or
  // the belled ride cancelled).
  async function shareLive(rec, t) {
    const { transit, walkAfter, walkBefore } = tripShape(rec.trip);
    const st = withFollowed(rec.state, rec.trip);
    if (bellCancelled(st)) return { over: 'cancelled' };
    // The vehicles depend on the trip's legs only: asked for at once, beside the rows.
    const vehiclesP = Promise.all(transit.map(async l => { try { return vehiclePositions(await publicMbta('/vehicles', vehiclesQuery(l))); } catch { return []; } }));
    let docs;
    try {
      docs = await widgetDocs(rec.trip, rec.slack, t, undefined, undefined, st);
    } catch (e) {
      log(`share: ${e.message}`); // the MBTA is down: the saved legs, moved on by the clock
      docs = { predictions: transit.map(() => null), scheduleDocs: transit.map(() => null), rows: [], toEnd: false };
    }
    // The belled ride cancelled: the share is over.
    if (targetCancelled(st, rec.trip, docs, t)) return { over: 'cancelled' };
    let follow = shareFollow(st, docs.rows, walkAfter, t, { walkBefore, slack: rec.slack });
    if (follow.kind === 'ride') {
      const { phase: _, ...r } = await followRide(rec.trip, follow.ride, docs, t);
      follow = { ...follow, ...r };
      // Over SHARE_AFTER_MIN after the arrival as tracked (the saved legs when the MBTA has nothing);
      // at that time for a ride that can't be finished (no "Arrived" to show).
      if (t >= legsEta(follow.ride.legs, walkAfter) + (rideBroken(follow.ride) ? 0 : SHARE_AFTER_MIN * MIN)) return { over: 'arrived' };
    } else if (follow.kind === 'walk') {
      follow = { ...follow, enRoute: { kind: follow.enRoute.kind, at: follow.enRoute.at, atStop: follow.enRoute.atStop } };
    }
    const legs = follow.kind === 'ride' ? follow.ride.legs : follow.row.legs;
    const ids = new Set(transit.flatMap(l => [l.stop, l.alight]));
    const names = [...stopNames(...docs.scheduleDocs, ...docs.predictions)].filter(([id]) => ids.has(id));
    const date = scheduleWindow(t).date;
    const [counts, vehicles] = await Promise.all([legStopCounts(rec.trip, legs, docs.scheduleDocs, date), vehiclesP]);
    return {
      v: 1, at: t, name: rec.name, status: 'live', trip: rec.trip, slack: rec.slack, follow, walkAfter, names, counts, vehicles,
      points: legPoints(rec.trip, [...docs.predictions, ...docs.scheduleDocs].filter(Boolean)), mine: legs.map(l => l.tripId ?? null),
    };
  }
  function shareAnswer(rec, t) {
    const memo = shareMemo.get(rec.id);
    if (memo && t - memo.at < SHARE_VIEW_TTL && t >= memo.at) return memo.answer;
    const joined = shareInflight.get(rec.id);
    if (joined) return joined;
    const p = timeShare(rec, t).finally(() => { if (shareInflight.get(rec.id) === p) shareInflight.delete(rec.id); });
    shareInflight.set(rec.id, p);
    return p;
  }
  async function timeShare(rec, t) {
    let answer = null;
    if (!rec.end && t >= rec.endsAt) endShare(rec, 'arrived', t);
    // The MBTA calls take a while: the app may change or end the share meanwhile. The answer then
    // isn't used (it would end or cache a stale state): the record is read again and timed anew, up to 3
    // times; still changing after that, the last answer is returned once, neither cached nor acted on.
    const sig = r => JSON.stringify([r.state, r.trip, r.name, r.slack, r.end]);
    const ended = r => ({ v: 1, at: t, name: r.name, status: 'ended', end: r.end ?? { reason: 'ended', at: t } });
    for (let tries = 1; !rec.end; tries++) {
      const before = sig(rec);
      answer = await shareLive(rec, t);
      const latest = store.shareGet(rec.id);
      if (!latest) return ended(rec);
      if (sig(latest) !== before) {
        if (tries < 3) { rec = latest; answer = null; continue; }
        return latest.end || answer?.over ? ended(latest) : answer ?? ended(latest);
      }
      if (answer.over) { endShare(rec, answer.over, t); answer = null; }
      break;
    }
    answer ??= ended(rec);
    shareMemo.set(rec.id, { at: t, answer });
    return answer;
  }
  async function shareAuthorized(req, rec) {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    return !!m && (await hashSecret(m[1])) === rec.owner;
  }
  // `/r/<id>`: the page (share.html) with this share's link preview ("Lucas · arrives ~7:57am"), noindex.
  const escapeHtml = x => String(x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function serveSharePage(req, res, id, t, ip) {
    let f = files.get('share.html');
    if (!f) {
      const body = await readStaticFile(staticRoot, 'share.html');
      f = { body: new TextDecoder().decode(body) };
      files.set('share.html', f);
    }
    const rec = store.shareGet(id);
    let og = { title: 'Shared ride', description: 'This ride has ended' };
    // Past the IP's or the link's limit: the page, with the plain preview (a chat app's fetch is not refused).
    if (rec && (limited(ip, t) || shareGetLimited(rec.id, t))) og = { title: shareTitle(rec.name), description: 'Live on T-Minus' };
    else if (rec) {
      try {
        const v = shareView(await shareAnswer(rec, t), t);
        og = { title: v.ogTitle, description: v.ogDescription };
      } catch (e) {
        log(`share page: ${e.message}`);
        og = { title: shareTitle(rec.name), description: 'Live on T-Minus' };
      }
    }
    const html = f.body.replaceAll('{{ogTitle}}', escapeHtml(og.title)).replaceAll('{{ogDescription}}', escapeHtml(og.description));
    res.writeHead(rec ? 200 : 404, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...HTML_HEADERS,
    });
    res.end(req.method === 'HEAD' ? undefined : html);
  }

  // ---------- auto-route: timed from now ----------

  // Each candidate as a trip (its walks: a point's from the option, else the app's), its legs'
  // predictions and next-2-hours schedules (each distinct leg fetched once, through the shared
  // cache), and its first catchable row, timed on its last leg. `options`: the timed ones, ranked (timedOptions); none
  // within the window: the untimed ones with `none`; MBTA failing: the untimed ones with
  // `timedError`.
  async function timePlans(candidates, from, to, walks, t) {
    const untimed = candidates.slice(0, 3);
    if (!candidates.length) return { options: [] };
    const w = scheduleWindow(t, 5, TIMED_WINDOW_MIN);
    const win = { 'filter[date]': w.date, 'filter[min_time]': w.minTime, 'filter[max_time]': w.maxTime };
    const docs = new Map(); // leg query -> Promise<[predictions, schedules]>
    const legDocs = l => {
      const query = legQuery(l);
      const k = JSON.stringify(query);
      if (!docs.has(k)) docs.set(k, Promise.all([publicMbta('/predictions', query), publicMbta('/schedules', { ...query, ...win })]));
      return docs.get(k);
    };
    try {
      const rows = await Promise.all(candidates.map(async o => {
        const wb = typeof from.ends === 'string' ? walks.wb : o.walkBefore;
        const wa = typeof to.ends === 'string' ? walks.wa : o.walkAfter;
        const trip = formToTrip(optionToForm(o, '', '', wb, wa));
        const transit = tripShape(trip).transit;
        const got = await Promise.all(transit.map(legDocs));
        // Timed on the last leg: earlier legs take the latest vehicle that still makes it (the
        // same arrival, leaving as late as possible, not waiting 45 min at Oak Grove for the 132).
        const row = rowsFromDocs(trip, got.map(d => d[0]), got.map(d => d[1]), transit.length - 1, t, walks.slack, 3).find(r => !r.missed);
        return row && row.firstDep <= t + TIMED_WINDOW_MIN * MIN ? row : null;
      }));
      const options = timedOptions(candidates, rows, TIMED_CANDIDATES);
      return options.length ? { options, timed: true } : { options: untimed, none: true };
    } catch (e) {
      log(`timed plan: ${e.message}`);
      return { options: untimed, timedError: true };
    }
  }

  // ---------- the widget ----------

  const winOf = w => ({ 'filter[date]': w.date, 'filter[min_time]': w.minTime, 'filter[max_time]': w.maxTime });
  // Each leg's predictions and today's schedules (the shared cache), and the trip's rows from
  // them (missed ones too), timed on the leg the page would pick from schedules. `toEnd`: the
  // rows are all of today's left (the window reaches the end of service, and `count` didn't cut them).
  async function widgetDocs(trip, slack, t, count = WIDGET_ROWS + 1, get = publicMbta, state = null, dropped = []) {
    const { transit } = tripShape(trip);
    const w = scheduleWindow(t, rideBackMinutes(state, t));
    const [predictions, scheduleDocs] = await Promise.all([
      Promise.all(transit.map(l => get('/predictions', predictionQuery(l)))),
      Promise.all(transit.map(l => get('/schedules', { ...legQuery(l), ...winOf(w) }))),
    ]);
    const timing = scheduleTimingLeg(trip, scheduleDocs);
    const alerts = tripAlerts(predictions, t);
    const rows = rowsFromDocs(trip, predictions, scheduleDocs, timing, t, slack, count, null, dropped).map(r => withTripAlerts(r, alerts));
    return { predictions, scheduleDocs, timing, rows, toEnd: w.coversEndOfService && rows.length < count };
  }

  // The state with the ride as the server follows it (`rideId`: the app's own, as unguessable as the
  // record's routes need): its re-plans, made as they happened. Without the record, the state as sent.
  function withFollowed(state, trip) {
    const rec = state?.ride && state.rideId ? store.get(state.rideId) : null;
    return rec?.kind === 'ride' && rec.ride.boardedAt === state.ride.boardedAt && legsKey(rec.trip) === legsKey(trip) ? { ...state, ride: rec.ride } : state;
  }
  // Its target's first vehicle, cancelled in `docs` (widgetDocs').
  const targetCancelled = (state, trip, docs, t) => !!(state && !state.ride && state.target)
    && firstCancelled(state.target.legs, tripShape(trip).transit[0], mergeTrips(docs.predictions[0], docs.scheduleDocs[0]), t);
  const bellCancelled = state => !!(state && !state.ride && state.bellId && store.cancelledGet(state.bellId, now()));

  // The followed state now (widgetFollow), a ride with its legs refreshed by trip id, a missed
  // connection re-planned, and the ridden vehicle's stops (as checkFollowed); null: leave times.
  // Returns { follow, docs } (the docs read, for the large size's stop names).
  async function widgetFollowing(trip, state, slack, t, dropped = []) {
    const { walkAfter } = tripShape(trip);
    state = withFollowed(state, trip);
    const docs = await widgetDocs(trip, slack, t, undefined, undefined, state, dropped);
    let follow;
    if (bellCancelled(state) || targetCancelled(state, trip, docs, t)) {
      // The bell is off (leave times); walking goes on to the next ride, also from the question. Its
      // half hour runs from the departure at the latest: this state stays until the app is opened.
      const next = cancelTarget(state, Math.min(t, state.target.legs[0].dep));
      const enRoute = next && enRouteActive(next, walkAfter, t) ? next : null;
      const row = enRoute ? rowsFromDocs(trip, docs.predictions, docs.scheduleDocs, docs.timing, t, slack, undefined, enRoute, dropped).find(r => !r.missed && r.legs[0].tripId !== state.target.legs[0].tripId) : null;
      follow = row ? { kind: 'walk', row, enRoute } : null;
    } else follow = widgetFollow(state, docs.rows, walkAfter, t);
    if (follow?.kind !== 'ride') return { follow, docs };
    const { phase, ...ride } = await followRide(trip, follow.ride, docs, t);
    return { follow: phase.kind === 'done' ? null : { kind: 'ride', walkAfter, ...ride }, docs };
  }

  // A ride refreshed by trip id, a missed or cancelled connection re-planned, and the ridden vehicle's stops
  // (as checkFollowed): { ride, stops, stopsLeg, outlook }. `docs`: widgetDocs'.
  async function followRide(trip, rideIn, docs, t) {
    const { ride, phase, outlook, stops } = await refreshRide(trip, rideIn, docs.predictions, docs.scheduleDocs, publicMbta, t, 'widget stops');
    return { ride, stops, stopsLeg: phase.leg, outlook, phase };
  }

  // One look at a ride, the same for the pushes, the cards, the widget and shares: re-planned
  // (planRide), with its alerts and the ridden vehicle's stops (null without them: the minutes
  // fallback applies). `get`: whose MBTA budget it uses; `label`: for the log.
  async function refreshRide(trip, rideIn, predictions, schedules, get, t, label) {
    const { transit } = tripShape(trip);
    const maps = transit.map((l, i) => mergeTrips(predictions[i], schedules[i]));
    const { before, phase, outlook, ride: planned } = planRide(rideIn, trip, maps, null, t);
    const ride = withTripAlerts(planned, tripAlerts(predictions, t));
    let stops = null;
    if (phase.kind === 'riding') {
      const { stop, alight } = transit[phase.leg];
      try { stops = rideStops(await get('/predictions', rideStopsQuery(ride.legs[phase.leg].tripId)), alight, t, stop); } catch (e) {
        log(`${label}: ${e.message}`);
      }
    }
    return { before, ride, phase, outlook, stops };
  }

  // The trip's next WIDGET_ROWS upcoming rows (missed ones left out); once today's service runs
  // out, the next service day's first ones.
  // Returns { rows, docs } (the docs read, `nextDay` too, for the large size's stop names).
  async function widgetRows(trip, slack, t, dropped = []) {
    const { transit } = tripShape(trip);
    const w = scheduleWindow(t);
    const docs = await widgetDocs(trip, slack, t, undefined, undefined, null, dropped);
    const rows = docs.rows.filter(r => !r.missed).slice(0, WIDGET_ROWS);
    if (rows.length >= WIDGET_ROWS || !w.coversEndOfService) return { rows, docs };
    const nextDay = await Promise.all(transit.map(l => publicMbta('/schedules', { ...legQuery(l), ...winOf(nextServiceWindow(t)) })));
    return { rows: fillRows(rows, rowsFromDocs(trip, null, nextDay, docs.timing, t, slack, WIDGET_ROWS), WIDGET_ROWS), docs: { ...docs, nextDay } };
  }

  // The large widget's stop counts (2026-11-13): stops ridden per leg, from each leg's trip stop
  // list (tripStopsQuery); the count kept per trip, service date and stops (a trip's stops don't
  // change in a day). A failed fetch: no count (minutes only), tried again at the next reload.
  async function legStopCounts(trip, legs, scheduleDocs, date) {
    const { transit } = tripShape(trip);
    return Promise.all(legs.map(async (leg, i) => {
      try {
        const id = stopCountTrip(leg, transit[i], scheduleDocs?.[i] ? mergeTrips(null, scheduleDocs[i]) : null);
        if (!id) return null;
        const key = `${id}@${date}:${transit[i].stop}>${transit[i].alight}`;
        if (tripStopCounts.has(key)) return tripStopCounts.get(key);
        const count = tripStopCount(await publicMbta('/schedules', tripStopsQuery(id, date)), transit[i].stop, transit[i].alight);
        return remember(tripStopCounts, key, count, MAX_TRIP_STOP_LISTS);
      } catch (e) {
        log(`widget stop count: ${e.message}`);
        return null;
      }
    }));
  }

  // ---------- auto-route place search ----------

  // Up to MAX_PLACES { name, detail, lat, lon }: Photon, else (failed or nothing found) Nominatim;
  // null when both fail.
  // Stops and stations are left out (the picker lists them itself).
  async function searchPlaces(query, t) {
    const get = async u => {
      const r = await fetch(u, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(PLACES_TIMEOUT_MS) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    };
    let photonOk = false;
    try {
      // 15: transit stops and road pieces are dropped (no lang: "en" lost Fenway Park).
      const qs = new URLSearchParams({ q: query, limit: '15', lat: '42.36', lon: '-71.06', bbox: PLACES_BBOX.join(',') });
      const found = photonPlaces(await get(`${PHOTON}?${qs}`));
      photonOk = true;
      // Nothing but stops (600 Main St, Melrose isn't in OSM as an address): Nominatim may
      // still find the street.
      if (found.length) return found;
    } catch (e) { log(`places: Photon ${e.message}`); }
    if (t - nominatimAt < 1000) return photonOk ? [] : null;
    nominatimAt = t;
    try {
      const qs = new URLSearchParams({ q: query, format: 'jsonv2', addressdetails: '1', limit: '10', viewbox: PLACES_BBOX.join(','), bounded: '1' });
      return nominatimPlaces(await get(`${NOMINATIM}?${qs}`));
    } catch (e) { log(`places: Nominatim ${e.message}`); return null; }
  }

  // ---------- auto-route network ----------

  // The network for /plan: built on first use and daily after (3 MBTA requests; see
  // transitNetwork). A failed rebuild keeps the old one and tries again in NETWORK_RETRY_MS.
  async function transit(t) {
    if (network && t - network.at < DAY) return network.net;
    building ??= buildNetwork(t)
      // Without the ride-time sample (distance only), tried again sooner.
      .then(({ net, partial }) => { network = { net, at: partial ? now() - DAY + NETWORK_RETRY_MS : now() }; plans.clear(); return net; })
      .finally(() => { building = null; });
    try {
      return await building;
    } catch (e) {
      if (!network) throw e;
      log(`network rebuild failed (kept the old one): ${e.message}`);
      network.at = t - DAY + NETWORK_RETRY_MS;
      return network.net;
    }
  }

  // Large one-off documents, not kept in the MBTA cache.
  async function networkDoc(path, params) {
    const qs = new URLSearchParams(params);
    const res = await fetch(`${API}${path}?${qs}`, { headers: { Accept: 'application/vnd.api+json', ...keyHeader }, signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`MBTA ${path}: HTTP ${res.status}`);
    return res.json();
  }

  async function buildNetwork(t) {
    const routes = await networkDoc('/routes', {
      'filter[type]': '0,1,2,3', 'fields[route]': 'short_name,long_name,type,color,direction_destinations,sort_order',
    });
    routes.data = routes.data.filter(r => !EXCLUDED_ROUTES.has(r.id));
    const ids = routes.data.map(r => r.id).join(',');
    const patterns = await networkDoc('/route_patterns', {
      'filter[route]': ids, include: 'representative_trip.stops',
      'fields[route_pattern]': 'direction_id,canonical,typicality', 'fields[trip]': '', 'fields[stop]': 'name,latitude,longitude',
    });
    // Ride minutes from a weekday's midday trips; without them, distance at typical speeds.
    let sample = null;
    try {
      sample = await networkDoc('/schedules', {
        'filter[route]': ids, 'filter[date]': nextWeekday(t), 'filter[min_time]': '11:00', 'filter[max_time]': '13:00',
        'fields[schedule]': 'departure_time,stop_sequence',
      });
    } catch (e) { log(`network schedules: ${e.message}`); }
    const net = transitNetwork(routes, patterns, sample);
    log(`network: ${net.patterns.length} patterns, ${Object.keys(net.stops).length} stops${sample ? '' : ' (no ride-time sample)'}`);
    return { net, partial: !sample };
  }

  // ---------- nearby (setup's "Show nearby") ----------

  // A Map used as a small cache: set, dropping the oldest entry past `max`.
  function remember(map, key, value, max) {
    map.delete(key);
    map.set(key, value);
    if (map.size > max) map.delete(map.keys().next().value);
    return value;
  }

  // The routes at stops within NEARBY_ME_DEGREES of a point and each one's distance (meters,
  // whole; null without a scheduled trip there in the next hour), from 3 MBTA requests: the
  // stops (cached a day per ~50 m cell), and per stop set and hour their routes and schedules.
  async function nearby(lat, lon, t) {
    const cell = `${Math.round(lat / NEARBY_CELL)},${Math.round(lon / NEARBY_CELL)}`;
    let hit = nearbyStopsCache.get(cell);
    if (!hit || t - hit.at >= DAY) {
      const doc = await publicMbta('/stops', {
        'filter[latitude]': lat, 'filter[longitude]': lon, 'filter[radius]': NEARBY_ME_DEGREES,
        'filter[route_type]': '0,1,2,3', 'fields[stop]': 'name,latitude,longitude',
      });
      hit = remember(nearbyStopsCache, cell, { at: t, stops: doc.data }, MAX_NEARBY_STOPS);
    }
    if (!hit.stops.length) return { routes: [] };
    const ids = hit.stops.map(s => s.id).join(',');
    const w = scheduleWindow(t, 0, 60);
    const setKey = `${ids}@${w.date} ${w.minTime.slice(0, 2)}`;
    let set = nearbySetCache.get(setKey);
    if (!set) {
      const routes = await publicMbta('/routes', { 'filter[stop]': ids, 'filter[type]': '0,1,2,3', 'fields[route]': 'short_name' });
      let schedules = null;
      try {
        schedules = (await publicMbta('/schedules', {
          'filter[stop]': ids, 'filter[date]': w.date, 'filter[min_time]': w.minTime, 'filter[max_time]': w.maxTime,
          'fields[schedule]': 'stop_sequence',
        })).data;
      } catch (e) { log(`nearby schedules: ${e.message}`); }
      set = { routeIds: routes.data.map(r => r.id).filter(id => !EXCLUDED_ROUTES.has(id)), schedules };
      // Without schedules, not kept: the next call tries again.
      if (schedules) remember(nearbySetCache, setKey, set, MAX_NEARBY_SETS);
    }
    const dist = set.schedules ? routeDistances(hit.stops, set.schedules, { lat, lon }) : new Map();
    return { routes: set.routeIds.map(id => ({ id, meters: dist.has(id) ? Math.round(dist.get(id)) : null })) };
  }

  // ---------- loop ----------

  // Each leg's predictions, and its schedules (cached SCHEDULE_TTL) up to `until`.
  async function fetchDocs(rem, t, until) {
    const transit = tripShape(rem.trip).transit;
    const predictions = await Promise.all(transit.map(l => mbta('/predictions', predictionQuery(l))));
    let cached = schedules.get(rem.id);
    if (!cached || t - cached.at >= SCHEDULE_TTL) {
      // Wide enough to still hold the ride when it is hours away.
      const w = scheduleWindow(t, 30, Math.max(360, Math.ceil((until - t) / MIN) + 120));
      const win = { 'filter[date]': w.date, 'filter[min_time]': w.minTime, 'filter[max_time]': w.maxTime };
      cached = { at: t, docs: await Promise.all(transit.map(l => mbta('/schedules', { ...legQuery(l), ...win }))) };
      schedules.set(rem.id, cached);
    }
    return { predictions, schedules: cached.docs };
  }

  // Sends a push and logs it (sent or failed) for the phone's "Pending notifications"; rethrows.
  async function sendLogged(sub, ref, tripName, payload, t) {
    const entry = { at: t, ref, kind: payload.kind, tripName: tripName ?? null, title: payload.title, body: payload.body };
    // A failed log write never turns a sent push into a failed one.
    const record = extra => { try { store.logPush(sub.endpoint, { ...entry, ...extra }, t - DAY, LOG_MAX); } catch (e) { log(`push log: ${e.message}`); } };
    try {
      await send(sub, sub.endpoint.startsWith(APNS_PREFIX) ? apnsPush(payload, hash) : declarativePush(payload, publicUrl));
    } catch (e) {
      const why = e.statusCode === 410 ? 'gone' : e.statusCode === 404 ? 'not found' : e.message;
      record({ ok: false, error: `${e.statusCode ?? ''} ${why ?? ''}`.trim().slice(0, 200) });
      throw e;
    }
    record({ ok: true });
  }

  // `step`: an update's { was, earlier } (a later time replaces the notification quietly).
  async function push(rem, kind, row, t, step = {}) {
    const { title, body } = reminderText(kind, rem.tripName, row, t, step.was);
    try {
      await sendLogged(rem.subscription, rem.id, rem.tripName, { kind, title, body, tag: rem.key, renotify: !step.update || step.earlier }, t);
      log(`sent ${kind} for ${rem.id}`);
      return true;
    } catch (e) {
      log(`send ${kind} for ${rem.id} failed: ${e.statusCode ?? ''} ${e.message}`);
      return e.statusCode !== 404 && e.statusCode !== 410; // false: the subscription is gone
    }
  }

  // A commuter rail track assigned (or changed) since the last push: from this poll's
  // predictions (no request of its own). On the leave card (an alert) when it has one, else a
  // notification with its own tag (a change replaces the earlier one, not the reminder). False:
  // the subscription is gone.
  async function trackPush(rem, row, t) {
    const step = trackStep(rem.tracks, row, t);
    if (!step.push) return true;
    rem.tracks = step.sent;
    const text = trackText(row.legs[step.push.leg], step.push.was, t);
    if (rem.card?.token && !rem.started && await cardPush(rem, { event: 'update', state: leaveActivityState(row, t, { was: rem.card.was }), urgent: true, alert: text }, t)) return true;
    try {
      await sendLogged(rem.subscription, rem.id, rem.tripName, { kind: 'track', ...text, tag: `${rem.key}:track`, renotify: true }, t);
      log(`sent track for ${rem.id}`);
      return true;
    } catch (e) {
      log(`send track for ${rem.id} failed: ${e.statusCode ?? ''} ${e.message}`);
      return e.statusCode !== 404 && e.statusCode !== 410;
    }
  }

  function drop(rem) {
    store.delete(rem.id);
    schedules.delete(rem.id);
    return true;
  }

  // The departure of a reminder's ride, as last known.
  const remDep = rem => rem.seen?.firstDep ?? rem.auto?.dep ?? rem.card?.firstDep ?? rem.first?.dep;
  // Its trip's rows, without the first vehicles the app knew were cancelled (and `also`).
  const remRows = (rem, docs, t, enRoute = null, also = []) => rowsFromDocs(rem.trip, docs.predictions, docs.schedules, rem.timingIdx, t, rem.stopSlackMinutes, undefined, enRoute, [...droppedTrips(rem.dropped, t), ...also]);

  // Updates rem for its next poll; returns true when it was dropped.
  async function check(rem) {
    const t = now();
    if (rem.ending) return endCancelledCard(rem, t);
    const legs = rem.seen?.legs ?? rem.auto?.legs
      ?? (rem.first ? [{ tripId: rem.first.tripId, dep: rem.first.dep ?? Infinity }] : rem.timingIdx === 0 ? [{ tripId: rem.key, dep: Infinity }] : null);
    let docs;
    try { docs = await fetchDocs(rem, t, rem.leaveBy); } catch (e) {
      log(`${rem.id}: ${e.message}`);
      // Cancelled (the app saw it): told without the next ride after CANCELLED_WAIT_MS, or at the
      // leave-by, but not before a second try; past its departure it ends quietly.
      if (rem.cancelled) {
        rem.cancelledAt ??= t;
        const due = t >= Math.min(rem.cancelledAt + CANCELLED_WAIT_MS, rem.leaveBy);
        if (t >= (remDep(rem) ?? Infinity) || (due && rem.cancelTried)) return cancelledNow(rem, null, legs, t);
        rem.cancelTried = true;
      }
      rem.nextPollAt = t + RETRY_MS;
      return false;
    }
    rem.lastCheckAt = t;
    // Cancelled (the MBTA's record, or the app saw it): before anything else reads the ride.
    const { transit } = tripShape(rem.trip);
    if (rem.cancelled || (legs && firstCancelled(legs, transit[0], mergeTrips(docs.predictions?.[0], docs.schedules?.[0]), t))) return cancelledNow(rem, docs, legs, t);
    const found = withTripAlerts(remRows(rem, docs, t).find(r => r.key === rem.key) ?? null, tripAlerts(docs.predictions, t));
    const row = found && { ...found, legs: withStopShares(found.legs, rem.stopsAt) }; // the legs bar's dots (2026-11-13)
    // The ride as last seen (its departure, and its legs for the question once it's gone).
    if (row) rem.seen = { firstDep: row.firstDep, legs: row.legs, eta: row.eta };
    if (row && !rem.asked && !(await trackPush(rem, row, t))) return drop(rem);
    if (rem.asked) return checkAsked(rem, t);
    if (rem.started) return checkStarted(rem, row, t);
    if (rem.late && !rem.left) return startLate(rem, row, t);
    // Past the leave-by, a leave card counts down to the departure; without one, the departure
    // still asks.
    if (rem.card?.left && rem.card.token) return checkLeftCard(rem, row, t);
    if (rem.left) return checkLeft(rem, row, t);
    const step = reminderStep(rem, row, t);
    rem.leaveBy = step.leaveBy;
    rem.missing = step.missing;
    rem.headsUps = step.headsUps;
    delete rem.headsUp;
    // A leave card with its update token: the step goes to the card (with an alert) instead of
    // a notification; a failed send falls back to the notification.
    if (rem.card?.token) {
      const done = await cardStep(rem, step, row, t);
      if (done === 'dropped') return true;
      if (done === 'ending') return false;
      if (done === 'kept') return schedule(rem, t);
    } else if (row && leaveCardStarts(rem, step, t) && await startCard(rem, step, row, t)) {
      // `quiet`: only the card (and the app) showed this leave-by, no notification did.
      rem.sent = { leaveBy: step.leaveBy, ...(step.action !== 'headsUp' && { quiet: true }) };
      return schedule(rem, t);
    }
    if (step.action === 'leave') {
      if (!(await push(rem, 'leave', row, t))) return drop(rem);
      rem.left = true;
      rem.nextPollAt = t + 20_000;
      return false;
    }
    if (step.action === 'cancelled') {
      await push(rem, step.action, row, t);
      return drop(rem);
    }
    if (step.action === 'expire') return drop(rem);
    // A move only a quietly started card showed (its token never came): no notification for it.
    if (step.action === 'update' && rem.sent?.quiet) {
      rem.sent = { leaveBy: step.leaveBy, quiet: true };
      return schedule(rem, t);
    }
    if (step.action === 'headsUp' || step.action === 'update') {
      rem.sent = { leaveBy: step.leaveBy };
      if (!(await push(rem, step.action, row, t, step))) return drop(rem);
    }
    return schedule(rem, t);
  }

  // Poll again in time for the next notification (and a leave card's switch from "Leave at" to
  // the countdown, LEAVE_CARD_EARLY_MIN before the leave-by: a quiet update).
  function schedule(rem, t) {
    const marks = [rem.headsUps.length ? rem.leaveBy - Math.max(...rem.headsUps) * MIN : rem.leaveBy];
    if (rem.card && !rem.card.tried) marks.push(rem.leaveBy - LEAVE_CARD_EARLY_MIN * MIN);
    const next = t + reminderPollMs(rem.leaveBy, t);
    rem.nextPollAt = Math.min(next, ...marks.filter(m => m > t));
    return false;
  }

  // ---------- leave cards (a reminder's Live Activity, iOS Phase 3a) ----------

  // Sends a Live Activity push to `token`; the error text, or null when sent. Starts, alerts
  // and ends go to the phone's push log (sent or failed), quiet updates only when they fail
  // (`quiet`: a retry, its failure not logged there again).
  async function sendCard(rem, token, payload, t, { quiet = false } = {}) {
    const aps = payload.body.aps;
    const entry = { at: t, ref: rem.id, kind: 'activity', tripName: rem.tripName ?? null, title: `Live Activity: ${aps.alert?.title ?? aps['content-state'].title}`, body: aps.alert?.body ?? aps['content-state'].sub };
    const record = extra => { try { store.logPush(rem.subscription.endpoint, { ...entry, ...extra }, t - DAY, LOG_MAX); } catch (e) { log(`push log: ${e.message}`); } };
    try {
      await send({ endpoint: `${APNS_PREFIX}${token}` }, payload);
    } catch (e) {
      const error = `${e.statusCode ?? ''} ${e.reason ?? e.message ?? ''}`.trim().slice(0, 200);
      log(`leave card ${aps.event} for ${rem.id} failed: ${error}`);
      if (!quiet) record({ ok: false, error });
      return { error, gone: e.statusCode === 410 };
    }
    if (aps.event !== 'update' || aps.alert) record({ ok: true });
    log(`leave card ${aps.event} for ${rem.id}`);
    return null;
  }

  // When the bell is set (or at the 10-min heads-up, set over 8 h ahead): the start push, quiet
  // unless a heads-up passes now (then its alert, instead of the notification). True when sent;
  // a failure is not retried (`tried`).
  async function startCard(rem, step, row, t) {
    const state = leaveActivityState(row, t, { was: step.was });
    const headsUp = step.action === 'headsUp';
    const alert = headsUp ? reminderText('headsUp', rem.tripName, row, t, step.was) : leaveStartText(rem.tripName, row, t);
    const failed = await sendCard(rem, rem.startToken, apnsActivityPush({
      event: 'start', state, nowMs: t, attributes: { tripName: rem.tripName, reminderId: rem.id }, alert, quiet: !headsUp,
    }), t);
    if (failed) {
      if (failed.gone) delete rem.startToken;
      else rem.card = { tried: true, token: null, error: failed.error };
      return false;
    }
    rem.card = { token: null, started: t, last: state, was: step.was ?? null, left: false, firstDep: row.firstDep, sent: 1, error: null };
    return true;
  }

  // An update (or end) to the card; false when it failed (a dead token is dropped: notifications
  // take over).
  async function cardPush(rem, push, t, opts) {
    const failed = await sendCard(rem, rem.card.token, apnsActivityPush({ nowMs: t, ...push }), t, opts);
    if (failed) {
      rem.card = { ...rem.card, error: failed.error, ...(failed.gone && { token: null, dead: true }) };
      return false;
    }
    rem.card = { ...rem.card, error: null, sent: (rem.card.sent ?? 0) + 1, ...(push.event === 'update' && { last: push.state }) };
    return true;
  }

  // "Ride cancelled", with the next ride (`next`, when there is one): an alert on the leave card,
  // ended 2 min later, or else (or when that update fails) the notification. One of the two. The
  // reminder is done: returns true when it was dropped (endCancelledCard).
  async function cancelCard(rem, next, t) {
    const alert = reminderText('cancelled', rem.tripName, next, t);
    const state = leaveCancelledState(rem.card?.last, next ? alert.body : undefined);
    if (!(rem.card?.token && await cardPush(rem, { event: 'update', state, urgent: true, alert }, t))) await push(rem, 'cancelled', next, t);
    return endCancelledCard(rem, t, { state, linger: 2 * MIN });
  }

  // A leave card on the phone: with its token, or started and the token still to come (`dead`: APNs
  // said it's gone).
  const cardUp = rem => rem.kind !== 'ride' && !!rem.card && !!(rem.card.token || (rem.card.started && !rem.card.tried && !rem.card.dead));
  // A cancelled ride's reminder kept only to end its card (`ending`), until CANCELLED_KEEP_MIN after
  // the departure. `state`: what the card ends on, `linger` ms on screen.
  function onlyEnding(rem, t, { state = rem.card?.last ?? leaveCancelledState(null), linger = 0 } = {}) {
    const dep = remDep(rem);
    rem.ending ??= { state, linger, until: (Number.isFinite(dep) ? dep : t) + CANCELLED_KEEP_MIN * MIN };
    rem.nextPollAt = t;
    return rem;
  }
  // Ends a cancelled ride's card, then drops the reminder. A failed end is tried again every
  // RETRY_MS: a card left alone counts down to a vehicle that isn't coming.
  async function endCancelledCard(rem, t, card) {
    const quiet = !!rem.ending?.tried;
    const { state, linger, until } = onlyEnding(rem, t, card).ending;
    if (rem.card?.token) {
      if (await cardPush(rem, { event: 'end', state, dismissAt: t + linger }, t, { quiet })) return drop(rem);
      rem.ending.tried = true;
    }
    if (!cardUp(rem) || t >= until) return drop(rem);
    rem.nextPollAt = t + RETRY_MS;
    return false;
  }
  // The app changed the reminder during the check that told the rider: still `ending`, so nobody is
  // told twice, with the app's card (its token).
  function keepEnding(rem) {
    const cur = rem.ending && store.get(rem.id);
    return !!cur && store.update({ ...cur, ending: rem.ending, nextPollAt: rem.nextPollAt });
  }

  // The ride a reminder is for was cancelled. Before its departure the rider is told, with the next
  // ride (`docs` null: the MBTA is unreachable, without it); at or after it the card ends quietly and
  // nothing asks "Did you get on?".
  async function cancelledNow(rem, docs, legs, t) {
    store.cancelledAdd(rem.id, serviceDayEnd(t));
    if (rem.asked || t >= (remDep(rem) ?? Infinity)) return endCancelledCard(rem, t, { state: rem.card?.last ?? leaveCancelledState(null), linger: 0 });
    const enRoute = rem.started ? { at: t, atStop: rem.started.atStop } : null;
    const gone = legs?.[0]?.tripId;
    const next = docs && (remRows(rem, docs, t, enRoute, gone ? [gone] : []).find(r => !r.missed && r.legs[0].tripId !== gone) ?? null);
    return cancelCard(rem, next, t);
  }

  // A reminder step for a leave card: 'dropped', 'ending' (endCancelledCard), 'kept' (no notification), or 'fallback' (the
  // card send failed: the step's notification goes out as without a card).
  async function cardStep(rem, step, row, t) {
    const card = rem.card;
    const text = kind => reminderText(kind, rem.tripName, row, t, step.was);
    switch (step.action) {
      case 'headsUp':
      case 'update': {
        // A move over an hour ahead ("Leave at"): a quiet update, amber with "(was …)".
        const early = step.action === 'update' && leaveCardEarly(step.leaveBy, t);
        rem.sent = { leaveBy: step.leaveBy, ...(early && { quiet: true }) };
        const was = step.was ?? null;
        const ok = await cardPush(rem, { event: 'update', state: leaveActivityState(row, t, { was }), ...(!early && { urgent: true, alert: text(step.action) }) }, t);
        if (!ok) return 'fallback';
        rem.card.was = was;
        return 'kept';
      }
      case 'leave': {
        if (leavePhase(row, t) === 'gone') {
          await cardPush(rem, { event: 'end', state: leaveActivityState(row, t), dismissAt: t }, t);
          return 'fallback';
        }
        const ok = await cardPush(rem, { event: 'update', state: leaveActivityState(row, t), urgent: true, alert: text('leave') }, t);
        if (!ok && !rem.card.token) return 'fallback';
        rem.card = { ...rem.card, left: true, firstDep: row.firstDep };
        if (!ok) await push(rem, 'leave', row, t);
        rem.nextPollAt = t + 20_000;
        return 'kept';
      }
      case 'cancelled':
        return await cancelCard(rem, row, t) ? 'dropped' : 'ending';
      case 'expire':
        await cardPush(rem, { event: 'end', state: card.last ?? leaveCancelledState(null), dismissAt: t }, t);
        return drop(rem) && 'dropped';
      default: { // wait: quiet updates ("<1 minute", small moves)
        if (!row) return 'kept';
        const state = leaveActivityState(row, t, { was: card.was });
        if (JSON.stringify(state) !== JSON.stringify(card.last)) await cardPush(rem, { event: 'update', state }, t);
        return 'kept';
      }
    }
  }

  // Past the leave-by: "Leave now", then "Departs in", ended when the vehicle leaves (dismissed a
  // minute later). Lost from the predictions: ended quietly.
  async function checkLeftCard(rem, row, t) {
    const card = rem.card;
    if (!row) {
      if (rem.seen && t >= rem.seen.firstDep) return ask(rem, t);
      rem.missing = (rem.missing ?? 0) + 1;
      if (rem.missing >= REMINDER_MISSING || t >= (card.firstDep ?? rem.leaveBy) + 5 * MIN) {
        await cardPush(rem, { event: 'end', state: card.last ?? leaveCancelledState(null), dismissAt: t }, t);
        return drop(rem);
      }
      rem.nextPollAt = t + 20_000;
      return false;
    }
    rem.missing = 0;
    rem.card.firstDep = row.firstDep;
    if (leavePhase(row, t) === 'gone') return ask(rem, t);
    const state = leaveActivityState(row, t);
    if (JSON.stringify(state) !== JSON.stringify(card.last)) {
      const urgent = state.phase === 'departs' && card.last?.phase !== 'departs';
      if (!(await cardPush(rem, { event: 'update', state, urgent }, t)) && !rem.card.token) return drop(rem);
    }
    rem.nextPollAt = t + 20_000;
    return false;
  }

  // A bell set past the leave-by (`late`): no "Leave now"; the leave card starts quietly at "Departs
  // in" (not in the departure's last LIVE_SOON_MS), then the departure asks, as after "Leave now".
  async function startLate(rem, row, t) {
    if (row && rem.startToken && !rem.card && row.firstDep - t >= LIVE_SOON_MS
      && await startCard(rem, { action: 'leave', leaveBy: row.leaveBy, headsUps: [] }, row, t)) {
      rem.card = { ...rem.card, left: true, firstDep: row.firstDep };
    }
    rem.left = true;
    rem.nextPollAt = t + 20_000;
    return false;
  }

  // Past the leave-by without a card: waits for the departure (lost from the data before it:
  // dropped, as without the bell).
  async function checkLeft(rem, row, t) {
    if (rem.seen && t >= rem.seen.firstDep) return ask(rem, t);
    if (!row && ++rem.missing >= REMINDER_MISSING) return drop(rem);
    if (row) rem.missing = 0;
    rem.nextPollAt = t + 20_000;
    return false;
  }

  // After "Leaving now" / "At the stop" (`started`): quiet until the departure, then asks only if
  // the at-stop time missed it (else the app boards; the reminder is done).
  async function checkStarted(rem, row, t) {
    if (rem.seen && t >= rem.seen.firstDep) return rem.started.atStop > rem.seen.firstDep ? ask(rem, t) : drop(rem);
    if (!row && ++rem.missing >= REMINDER_MISSING) return drop(rem);
    if (row) rem.missing = 0;
    rem.nextPollAt = t + (rem.seen ? reminderPollMs(rem.seen.firstDep, t) : 20_000);
    return false;
  }

  // The departure of a belled ride: "Did you get on the 7:48am Bus 132?" (a push with the app's
  // Yes / Missed it actions; the card shows it quietly), open ASK_MINUTES. Answering in the app
  // deletes the reminder (and ends the card).
  async function ask(rem, t) {
    const seen = rem.seen;
    rem.asked = t;
    rem.nextPollAt = seen.firstDep + ASK_MINUTES * MIN;
    const { title, body } = reminderText('board', rem.tripName, seen, t);
    try {
      await sendLogged(rem.subscription, rem.id, rem.tripName, { kind: 'board', title, body, tag: rem.key, renotify: true, data: { reminderId: rem.id } }, t);
      log(`sent board for ${rem.id}`);
    } catch (e) {
      log(`send board for ${rem.id} failed: ${e.statusCode ?? ''} ${e.message}`);
    }
    if (rem.card?.token) await cardPush(rem, { event: 'update', state: askActivityState(seen, t) }, t);
    return false;
  }

  // Unanswered: the card ends and the reminder is dropped.
  async function checkAsked(rem, t) {
    if (t < rem.nextPollAt) return false;
    if (rem.card?.token) await cardPush(rem, { event: 'end', state: rem.card.last ?? askActivityState(rem.seen, t), dismissAt: t }, t);
    return drop(rem);
  }

  // Bell off, "Clear all pending": the leave card ends at once (not awaited; a failure is logged).
  function endCardNow(rem, t) {
    if (rem.kind === 'ride' || !rem.card?.token) return;
    const state = rem.card.last ?? leaveCancelledState(null);
    sendCard(rem, rem.card.token, apnsActivityPush({ event: 'end', state, nowMs: t, dismissAt: t }), t).catch(e => log(`leave card end: ${e.message}`));
  }

  // A ride's Live Activity push (to the activity's own token, through the same send). False when
  // it failed; a dead token (410) drops the activity. Failures go to the phone's push log.
  async function sendActivity(rec, payload, t) {
    try {
      await send({ endpoint: `${APNS_PREFIX}${rec.activity.token}` }, payload);
      if (rec.activity.error) rec.activity = { ...rec.activity, error: null };
      return true;
    } catch (e) {
      const error = `${e.statusCode ?? ''} ${e.reason ?? e.message ?? ''}`.trim().slice(0, 200);
      log(`activity ${payload.body.aps.event} for ${rec.id} failed: ${error}`);
      try { store.logPush(rec.subscription.endpoint, { at: t, ref: rec.id, kind: 'activity', tripName: rec.tripName ?? null, title: `Live Activity ${payload.body.aps.event}`, body: payload.body.aps['content-state'].title, ok: false, error }, t - DAY, LOG_MAX); } catch {}
      rec.activity = e.statusCode === 410 ? null : { ...rec.activity, error };
      return false;
    }
  }

  // The ride is over: the card shows "Arrived ~<eta>" and is dismissed 5 min after the ETA.
  async function activityEnd(rec, ride, walkAfter, t) {
    if (!rec.activity || rec.activity.ended) return;
    // A ride that couldn't be finished never shows "Arrived": its last card, gone at once.
    const broken = rideBroken(ride);
    if (broken) {
      const held = { kind: broken.kind === 'skipped' ? 'riding' : 'transfer', leg: broken.leg, eta: legsEta(ride.legs, walkAfter) };
      const state = rec.activity.last ?? liveActivityState(ride, held, null, transferOutlook(ride, held, [], tripShape(rec.trip).transfers, t), walkAfter, t);
      await sendActivity(rec, apnsActivityPush({ event: 'end', state, nowMs: t, dismissAt: t }), t);
      return;
    }
    const phase = ridePhase(ride, walkAfter, t);
    const state = liveActivityState(ride, { ...phase, kind: 'arrived' }, null, null, walkAfter, t);
    await sendActivity(rec, apnsActivityPush({ event: 'end', state, nowMs: t, dismissAt: Math.max(t, phase.eta) + 5 * MIN }), t);
  }

  // A followed ride's record goes: its shares, which go on for a while (SHARE_AFTER_MIN), keep the
  // ride as it was last followed.
  function forget(rec, ride) {
    for (const sh of store.sharesForRide(rec.id)) {
      if (sh.end || sh.state.ride?.boardedAt !== ride.boardedAt) continue;
      sh.state = { ...sh.state, ride: rideBody(ride) };
      store.shareUpdate(sh);
      shareMemo.delete(sh.id);
    }
    return drop(rec);
  }

  // A followed ride: refresh its legs, re-plan a missed or cancelled connection, read the ridden vehicle's
  // stops, and send what rideAlertStep decides. Returns true when it was dropped.
  async function checkFollowed(rec) {
    const t = now();
    const { walkAfter } = tripShape(rec.trip);
    const ride0 = rec.ride;
    if (rec.keptUntil) {
      if (t >= rec.keptUntil) return forget(rec, ride0);
      rec.nextPollAt = rec.keptUntil;
      return false;
    }
    let docs;
    try { docs = await fetchDocs(rec, t, ride0.legs[ride0.legs.length - 1].arr); } catch (e) {
      log(`${rec.id}: ${e.message}`);
      rec.nextPollAt = t + RETRY_MS;
      return false;
    }
    const { before, ride, phase, outlook, stops } = await refreshRide(rec.trip, ride0, docs.predictions, docs.schedules, mbta, t, rec.id);
    const step = rideAlertStep(rec.alert, ride, phase, stops, outlook, t);
    if (step.done) {
      await activityEnd(rec, ride, walkAfter, t);
      // On the last walk: kept until the card would go (5 min past the ETA), with no alerts or
      // polls, so the widget, a share and the app opened now still read the ride as re-planned.
      const until = phase.eta + 5 * MIN;
      if (!['walking', 'arrived'].includes(phase.kind) || t >= until) return forget(rec, ride);
      if (rec.activity) rec.activity = { ...rec.activity, ended: true };
      schedules.delete(rec.id);
      Object.assign(rec, { alert: step.alert, lastCheckAt: t, ride, keptUntil: until, nextPollAt: until });
      return false;
    }
    for (const s of rec.alerts === false ? [] : step.sends) {
      const stopName = stops?.stops[stops.stops.length - 1]?.name;
      const { title, body } = rideAlertText(s, { ride, before, outlook, stopName, walkAfter, nowMs: t });
      const tag = ['missed', 'cancelled', 'none'].includes(s.kind) ? `ride:${rec.id}:plan` : `ride:${rec.id}:${s.leg}`;
      try {
        await sendLogged(rec.subscription, rec.id, rec.tripName, { kind: s.kind, title, body, tag, renotify: !s.update || s.earlier }, t);
        log(`sent ${s.kind} (leg ${s.leg}) for ${rec.id}`);
      } catch (e) {
        log(`send ${s.kind} for ${rec.id} failed: ${e.statusCode ?? ''} ${e.message}`);
        if (e.statusCode === 404 || e.statusCode === 410) return forget(rec, ride);
      }
    }
    if (rec.activity) {
      const state = liveActivityState(ride, phase, stops, outlook, walkAfter, t);
      const last = rec.activity.last;
      if (JSON.stringify(state) !== JSON.stringify(last)) {
        // Urgent (priority 10, a budget iOS limits): "get off" and a missed or no connection.
        const urgent = (/^(Next stop|Get off)/.test(state.title) && !/^(Next stop|Get off)/.test(last?.title ?? '')) || (state.warn && !last?.warn) || (state.phase === 'skipped' && last?.phase !== 'skipped');
        const ok = await sendActivity(rec, apnsActivityPush({ event: 'update', state, nowMs: t, urgent }), t);
        if (ok) rec.activity = { ...rec.activity, last: state, sent: (rec.activity.sent ?? 0) + 1 };
        else if (!rec.activity && rec.alerts === false) return forget(rec, ride); // the activity is gone: nothing left to follow for
      }
    }
    rec.alert = step.alert;
    rec.lastCheckAt = t;
    rec.ride = ride; // with its notes: the next poll's card keeps them
    rec.nextPollAt = t + RIDE_POLL_MS;
    return false;
  }

  // ---------- auto-bell ----------

  // A schedule's next day, in two steps (autoBellNext's phase). The lookup, 4 h before the target,
  // finds the ride that gets there by then and sets the bell an hour before its leave-by
  // (`pending`). The bell picks again from fresh rows and posts it as the app's bell does (`auto`
  // marks it for the app's POST /bells); not when this phone already has a bell, or rides this
  // trip. The MBTA failing: tried again (the lookup backing off); the lookup still failing 2 h
  // before the target is picked and belled in one step, tried until the target.
  async function checkAutoBell(a) {
    const t = now();
    const next = autoBellNext(a.autoBell, a.lastDate, t, a.pending);
    const save = () => {
      a.nextAt = autoBellNext(a.autoBell, a.lastDate, t, a.pending)?.at ?? null;
      store.updateAutoBell(a);
    };
    const done = why => {
      if (why) log(`auto-bell ${a.id}: ${why}`);
      a.lastDate = next.date;
      a.pending = null;
      save();
    };
    if (!next || t < next.at) return save();
    let docs;
    try { docs = await widgetDocs(a.trip, a.stopSlackMinutes, t, AUTO_BELL_ROWS, mbta); } catch (e) {
      log(`auto-bell ${a.id}: ${e.message}`);
      if (next.phase === 'lookup') {
        const failed = (a.pending?.date === next.date ? a.pending.failed ?? 0 : 0) + 1;
        a.pending = { date: next.date, failed };
        a.nextAt = autoBellRetryAt(failed, t, next.target, RETRY_MS); // backing off until the fallback
      } else a.nextAt = t + RETRY_MS;
      return store.updateAutoBell(a);
    }
    if (!store.autoBellsFor(a.subscription.endpoint).some(x => x.id === a.id)) return; // replaced or removed while it waited
    const row = autoBellRow(docs.rows, next.target);
    if (!row) return done('no ride');
    const iso = ms => new Date(ms).toISOString();
    // Looked up with the bell time still ahead: wait for it (past: belled now, with these rows).
    if (next.phase === 'lookup' && row.leaveBy - AUTO_BELL_WARN_MIN * MIN > t) {
      a.pending = { date: next.date, leaveBy: row.leaveBy };
      log(`auto-bell ${a.id}: looked up ${row.key}, leave by ${iso(row.leaveBy)}`);
      return save();
    }
    const mine = store.forEndpoint(a.subscription.endpoint);
    if (mine.some(e => e.kind !== 'ride' && listed(e))) return done('a bell is already set');
    if (mine.some(e => e.kind === 'ride' && listed(e) && e.trip?.id === a.tripRef)) return done('riding this trip');
    const rem = {
      id: globalThis.crypto.randomUUID(), subscription: a.subscription, trip: a.trip, tripName: a.tripName,
      stopSlackMinutes: a.stopSlackMinutes, timingIdx: docs.timing, key: row.key,
      leaveBy: row.leaveBy, headsUps: autoBellHeadsUps(row.leaveBy, t), missing: 0, nextPollAt: t, createdAt: t,
      auto: { tripRef: a.tripRef, dep: row.firstDep, legs: row.legs },
      ...(a.startToken && { startToken: a.startToken }), ...(row.leaveBy <= t && { late: true }),
    };
    store.add(rem);
    log(`auto-bell ${a.id}: reminder ${rem.id} for ${rem.key}, leave by ${iso(rem.leaveBy)}`);
    done(null);
  }

  async function sendTests(t) {
    const due = tests.filter(x => x.at <= t);
    tests = tests.filter(x => x.at > t);
    for (const x of due) {
      try {
        await sendLogged(x.subscription, 'test', null, { kind: 'test', ...testPushText(t), tag: 'test' }, t);
        log('sent test');
      } catch (e) {
        log(`send test failed: ${e.statusCode ?? ''} ${e.message}`);
      }
    }
  }

  // Sends due test notifications and checks every reminder that is due. Overlapping calls are
  // skipped.
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      await sendTests(now());
      pruneCopies(now());
      store.sharePrune(now());
      store.cancelledPrune(now());
      pruneShareMemo(now());
      limited.prune(now());
      proxyLimited.prune(now());
      for (const a of store.dueAutoBells(now())) await checkAutoBell(a);
      for (const { id } of store.due(now())) {
        const rem = store.get(id); // read again: an earlier check's waits may have let the app change it
        if (!rem) continue;
        // A lost write leaves the row due: the next tick checks the app's version, so a push the lost
        // check sent can go out once more, with the same tag.
        if (!(await (rem.kind === 'ride' ? checkFollowed(rem) : check(rem))) && !store.update(rem) && !keepEnding(rem)) log(`${id}: changed during its check, checked again next tick`);
      }
    } finally {
      ticking = false;
    }
  }

  return {
    handler: (req, res) => handle(req, res).catch(e => { log(`error: ${e.stack}`); if (!res.headersSent) reply(res, 500, { error: 'Server error' }); }),
    tick,
  };
}
