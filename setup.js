// Full-screen setup view: a list of trips and rows leading to sub-screens (Ride settings,
// Permissions, Data, Developer), one trip's editor (with its own sub-screens) and the leg picker
// (station-first for subway and light rail, route-first for buses; the direction follows from
// the stops picked). Each trip is saved on its own, and each setting as it changes. Pure helpers live in core.js; this module owns the DOM
// and the setup-time requests.
import {
  validateConfig, checkStops, stopQueries, stopsKey, locateLegs, tripLabel, tripToForm, formToTrip, routeLabel, routeEnds, shortRouteLabel, labelLegs,
  searchRoutes, searchStops, boardGroups, dropOffGroups, stopPairs, alightGroups, railConnections, stopConnections, groupConnections, rowConnections, servesInOrder, commonLabel, legRoutes,
  railNetwork, networkStation, railStopsFrom, searchStations, reachableFrom, legBetween, trimRoutes, planRoutes, planToForm, optionToForm, optionKey, stopCountText, optionSteps, sourceText, formatTime, distanceMeters, defaultTransferMinutes, departureCount, stopSlackMinutes, wakeMinutes, wakeRiding,
  reverseTrip, sameLegsAs, newTripId, withTripIds, withoutTripIds, nearestStop, windowLabel, autoBellLabel, AUTO_BELL_DAYS, dayName, withoutArrived, lineLabel, NO_TRIPS_HELP, EXCLUDED_ROUTES,
  autoBellSummary, clampNumber, stepNumber, permissionsSummary, shareNameOk, MAX_DEPARTURE_COUNT,
  scheduleWindow, formatDistance, routeDistances, byDistance, NEARBY_ME_METERS, NEARBY_ME_DEGREES, trimStopsDoc, isStale,
} from './core.js?v=3ec0048a87';

const ROUTE_LIMIT = 60;
const PLACE_MIN_CHARS = 3; // auto-route's place search: the server's minimum
const PLACE_DEBOUNCE_MS = 300;

// Session caches (kept across openSetup calls; route and stop lists rarely change), backed by
// copies kept on the phone (`keptCopy`).
let routesPromise = null;
const stopDocs = new Map(); // stopsKey → /stops doc (trip order, with child_stops; trimmed)
// The subway and light-rail network (railNetwork): station-first legs and the connections shown
// in the drop-off lists. One request.
// Kept copies' keys: ":2" since commuter rail joined (2026-11-01); the older copies are removed.
const RAIL_KEY = 't-minus:rail-network:2';
const ROUTES_KEY = 't-minus:routes:2';
try { localStorage.removeItem('t-minus:rail-network'); localStorage.removeItem('t-minus:routes'); } catch { /* storage off */ }
export const SAVED_TTL = 7 * 24 * 60 * 60_000;

// Data kept on the phone (localStorage `{ at, data }`): the saved copy at once, and past `ttl`
// a fresh one fetched in the background for next time (a failure there is ignored). Without a
// copy, the fetch is awaited and saved. Storage errors (quota, private mode) are ignored.
// Runs redraw(), then scrolls the page so the tapped element (found again by find()) stays where it
// was on screen: expanding one row collapses another above it (one expanded at a time, 2026-11-09).
export function keepInPlace(el, redraw, find) {
  const before = el.getBoundingClientRect().top;
  redraw();
  const after = find()?.getBoundingClientRect().top;
  if (after != null && after !== before) window.scrollBy(0, after - before);
}

export function keptCopy(key, ttl, fetcher) {
  let copy = null;
  try { copy = JSON.parse(localStorage.getItem(key)); } catch {}
  const fetchAndKeep = () => fetcher().then(data => {
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), data })); } catch {}
    return data;
  });
  if (copy?.data == null) return fetchAndKeep();
  if (isStale(copy.at, Date.now(), ttl)) fetchAndKeep().catch(() => {});
  return Promise.resolve(copy.data);
}
let railNet = null;
let railStops = null; // railStopsFrom(railNet), for railConnections
let railPromise = null;
const NEARBY_STATION_METERS = 300;

function h(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v; // property, so a textarea's content is set too
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...children.flat().filter(c => c != null && c !== false));
  return e;
}

// A new trip has no name until its legs suggest one (tripScreen); Save falls back to "Trip N".
const emptyTrip = () => ({ name: '', window: null, near: false, timingLeg: null, walkBefore: 5, walkAfter: 5, transit: [] });
// `wait`: a message shown while something runs ("Checking stops…"), drawn as a waiting line.
const info = (text, wait = false) => ({ text, err: false, wait });
const errs = list => list.map(text => ({ text, err: true }));
// A waiting line: the loading ring (hidden from screen readers), then the text.
const waitLine = (text, cls = 'muted') => h('div', { class: `${cls} wait` }, h('span', { class: 'wait-ring', 'aria-hidden': 'true' }), text);
const message = m => (m.wait ? waitLine(m.text, 'msg') : h('div', { class: m.err ? 'msg err' : 'msg' }, m.text));

// A line icon in the text color (the edit mode's delete button).
function trashIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of [['viewBox', '0 0 24 24'], ['aria-hidden', 'true'], ['class', 'icon']]) svg.setAttribute(k, v);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3');
  svg.append(path);
  return svg;
}
const chevron = () => h('span', { class: 'go', 'aria-hidden': 'true' }, '›');

// Setup's grouped rows: a card of rows, and a small title over it with an optional text button.
const group = (props, ...children) => h('div', { ...props, class: props.class ? `group ${props.class}` : 'group' }, ...children);
const groupHead = (title, button = null) => h('div', { class: 'group-head' }, h('span', {}, title), button);
// A row that opens another screen: the label, a value on the right, a chevron.
const navRow = ({ id, label, value = null, off = false, onclick }) => h('button', { type: 'button', class: 'group-row', id, 'data-focus': id, onclick },
  h('span', { class: 'row-label' }, label), ' ', value && h('span', { class: off ? 'row-value perm-off' : 'row-value' }, value), chevron());

// Radius for next-leg suggestions, in degrees (~300 m).
const NEARBY_RADIUS = 0.003;

// `onSave(config, warning, { settings })` stores a config and keeps setup open (`settings`: one
// app-wide setting changed, the trips didn't); `onClose()` leaves setup.
// `timingFor(i)` returns the timing leg the app currently uses for saved trip i (or null).
// `toast(text, action, onAction)` / `hideToast()`: the app's Undo toast.
// `testPush`: { supported, send() } for "Send test notification" (null: no push server).
// `pushDebug`: { supported, load(), remove(entry), clearAll() } for "Pending notifications" (null: no
// push server); load() resolves to { now, entries, log } from the server (entries null without a
// push subscription) and `local`, the app's own copies ({ id, kind, tripName, leaveBy? }); in the
// iOS app also `token` (its APNs device token, or null) and `appLog` ([{ at, source, message }]).
// `startImport`: open on Data with the import box (the main screen's "Import trips").
// `onReset(apiKey)`: "Delete all trips and settings" (after a confirm); the app reloads.
// `plan`: open on the planner ("Plan a trip" on the main screen); its Cancel, and Save or Cancel in
// a trip it starts, close setup. `onOneOff(trip)`: an option's "See departures", handed back as a
// one-off trip (labeled, not saved). `onClose({ show, note })`: `show` is a just-saved trip's index,
// `note` a toast for the main screen.
// `planApi(path, params)`: the T-Minus server's /stops and /plan (buses); null: rail only, in the browser.
// `permissions` (the iOS app, a build with them; else null): { get(), allowNotifications(),
// allowLocation() → Promise<state | null>, openSettings() } for the Permissions screen,
// state: { notifications: 'authorized' | 'denied' | 'notDetermined' | 'provisional', liveActivities,
// location: 'notDetermined' | 'whenInUse' | 'always' | 'denied', precise } (null: hidden).
// `boardingLog` (a build with boarding from location; else null): () → Promise<[{ at, line }]>,
// the "Boarding log" screen.
export function openSetup({ root, config, api, onSave, onClose, timingFor = () => null, toast: showToast = () => {}, hideToast = () => {}, testPush = null, pushDebug = null, nearby = null, onReset = null, startImport = false, plan = false, onOneOff = () => {}, planApi = null, timeline = null, routeMap = null, autoBell = false, permissions = null, boardingLog: loadBoardingLog = null, simulator = null, serverSwitch = null }) {
  let saved = config ?? null;
  const appFields = cfg => ({
    departureCount: cfg ? departureCount(cfg) : 4,
    stopSlackMinutes: cfg ? stopSlackMinutes(cfg) : 1,
    wakeMinutes: cfg ? wakeMinutes(cfg) : 10,
    wakeRiding: cfg ? wakeRiding(cfg) : true,
    apiKey: cfg?.apiKey ?? '',
  });
  // The app-wide settings as saved; `shareName` is "Your name", for shared rides (unset in a saved
  // config until asked or typed here).
  const settings = () => ({ ...appFields(saved), shareName: saved?.shareName ?? '' });
  const savedTrips = () => saved?.trips ?? [];
  // The trip being edited: `idx` is its saved index (null for a new trip, inserted at `insertAt`).
  // `initial`: the form as opened (JSON), to tell whether Cancel discards edits (null: always).
  // `sub`: the open sub-screen (null | 'when' | 'timing' | 'autobell'); `legsEdit`: edit mode.
  // Also on it, never in the form (so never saved or exported): `opener`, the list row's
  // data-focus that Save and Cancel go back to, and `times`, the last time window while the
  // trip shows another way.
  const editor = (idx, insertAt, form, messages = []) => {
    form.autoBell ??= { days: [], arriveBy: '' };
    return { idx, insertAt, form, messages, initial: JSON.stringify(form), sub: null, legsEdit: false };
  };
  // `editing.origin`: where a new trip's Save and Cancel go back to ('main': close setup).
  let editing = null;
  // The planner: { from, to ({ id, name, routes: [{ id, label, color }] }, picked in the leg picker's
  // plan mode), plan ({ key, loading, options, error, local }), walkBefore, walkAfter, origin
  // ('main': opened from the main screen, else 'setup') }.
  const newPlanner = origin => ({ from: null, to: null, walkBefore: 5, walkAfter: 5, origin });
  let planner = plan ? newPlanner('main') : null;
  let routes = null;
  // { legIdx (null = new leg), step, query, near, ... }. Steps: 'search' (stations and routes);
  // station-first 'to' { from }; route-first 'board' → 'alight' → 'also' { route, board, alight,
  // direction, also: [{ route, checked }] (other routes for the same ride) }.
  // `near`: { name, lat, lon, routeIds } around the previous leg's drop-off, for suggestions.
  let picker = null;
  // "Pending notifications" (debug): { loading, error, data, busy (the entry id being deleted) }.
  let pending = null;
  let perms = null; // permissions.get()'s state once loaded (null: hidden)
  let permBusy = false; // an Allow is asking
  let boardingLog = null; // the "Boarding log" screen: { lines, error }
  // Developer › Simulator (DESIGN.md "Simulator"), opened by its button (nothing loads before):
  // { source ('trip' | 'preset'), trip (index), date,
  // start ('before' | 'at'), rides ({ key, loading, error, list: [{ label, leaveBy }] }), ride
  // (index), presets ([{ id, name }] once loaded), preset (index), busy }.
  let sim = null;
  let serverBusy = false; // Developer › Server: a switch in flight (the app reloads on the other host)
  // The open sub-screen of the list: null | 'ride' | 'permissions' | 'data' | 'developer' (Pending
  // notifications and the Boarding log open from 'developer').
  let page = startImport ? 'data' : null;
  let tripsEdit = false; // the trip list's edit mode
  let listMessages = [];
  let dataMessages = []; // Data: import progress and errors
  let busy = false;
  let closed = false; // after close(): late answers must not draw into the shared root
  let undoRestoresAll = false; // the toast's Undo restores the whole config (an import), settings included
  // Setup's toasts (each replaces the last): `restoresAll` says what its Undo restores.
  const toast = (text, action, onAction, restoresAll = false) => {
    undoRestoresAll = restoresAll;
    showToast(text, action, onAction);
  };

  // ---------- drafts ----------

  // Typed text not yet committed (key: the field's data-focus → { text, commit }). Committed when
  // the field loses focus and before anything that leaves the screen or reads the values: a tap
  // doesn't reliably blur a field on iOS, and WebKit fires no blur for a removed one.
  const drafts = new Map();
  let rendering = false; // inside render's replaceChildren: its blurs and focuses are not the user's
  let focusNext = null; // the data-focus to focus after the next render
  // Back, Save or Cancel: focus goes back to the row that opened the screen (none left: nowhere).
  // After a tap or click it takes no focus ring (`data-quiet`, until it loses focus).
  let quietNext = false;
  let byPointer = false; // the last click: a tap or a mouse, not a key
  const onClick = e => { byPointer = e.detail > 0; };
  const returnFocus = key => { focusNext = key; quietNext = byPointer; };
  const focusEl = key => root.querySelector(`[data-focus="${CSS.escape(key)}"]`);

  function commitField(key) {
    const d = drafts.get(key);
    if (!d) return;
    drafts.delete(key); // first: a commit can lead back here
    d.commit(d.text);
    focusEl(key)?.sync?.(); // in place: never a redraw, which would swallow the tap that blurred it
  }
  function commitDrafts() { for (const key of [...drafts.keys()]) commitField(key); }
  // Every navigation: commit what's typed, change the state, draw.
  function go(change) {
    commitDrafts();
    change();
    render();
  }

  // An input whose typed text is a draft until committed. `show(focused)`: what it holds without
  // a draft. `input.sync()` sets it again in place.
  function draftInput(key, { show, commit, onfocus = null, onkeydown = null, sync = null, ...attrs }) {
    const input = h('input', {
      ...attrs,
      'data-focus': key,
      oninput: e => { drafts.set(key, { text: e.target.value, commit }); },
      onfocus: () => { if (!rendering) onfocus?.(input); },
      onblur: () => { if (rendering) return; commitField(key); input.sync(); },
      onkeydown: e => { if (e.key === 'Enter') input.blur(); else onkeydown?.(e); },
    });
    input.sync = () => {
      input.value = drafts.get(key)?.text ?? show(document.activeElement === input);
      sync?.();
    };
    input.value = drafts.get(key)?.text ?? show(false);
    return input;
  }

  // "− value +". The value is one input: "5 min" at rest, only the digits while focused, typed
  // text clamped to the range. `get`/`set`: the value; `zero`: how 0 reads ("Off"). A stored
  // value out of range (imported) stays until changed. Buttons and typing update in place.
  function numberControl({ key, label, name = label, get, set, min, max, unit = 'min', zero = null }) {
    const id = `num:${key}`;
    const format = v => (zero != null && v === 0 ? zero : unit ? `${v} ${unit}` : String(v));
    const status = h('span', { class: 'sr-only', role: 'status' });
    const apply = v => { if (v != null && v !== get()) set(v); };
    const step = delta => {
      commitField(id); // typed, then stepped
      apply(stepNumber(get(), delta, min, max));
      input.sync();
      status.textContent = format(get());
    };
    const button = (delta, text, verb, suffix) => h('button', {
      type: 'button', 'aria-label': `${verb} ${name}`, 'data-focus': `${id}:${suffix}`, onclick: () => step(delta),
    }, text);
    const minus = button(-1, '−', 'Decrease', '-');
    const plus = button(1, '+', 'Increase', '+');
    let justFocused = false;
    const input = draftInput(id, {
      type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', 'aria-label': name,
      show: focused => (focused ? String(get()) : format(get())),
      commit: text => apply(clampNumber(text, min, max)),
      onfocus: el => { el.value = drafts.get(id)?.text ?? String(get()); el.select(); justFocused = true; },
      onkeydown: e => {
        const delta = { ArrowUp: 1, ArrowDown: -1 }[e.key];
        if (!delta) return;
        e.preventDefault();
        step(delta);
      },
      sync: () => {
        minus.setAttribute('aria-disabled', String(get() <= min));
        plus.setAttribute('aria-disabled', String(get() >= max));
      },
    });
    // The click that focuses keeps the selection.
    input.addEventListener('mouseup', e => { if (justFocused) e.preventDefault(); justFocused = false; });
    input.sync();
    return h('div', { class: 'num' }, minus, input, plus, status);
  }
  const numberRow = opts => h('div', { class: 'group-row' }, h('span', { class: 'row-label' }, opts.label), numberControl(opts));

  // A checkmark row (a native checkbox or radio).
  const checkRow = ({ type = 'checkbox', label, lead = null, checked, focus, name = null, ariaLabel = null, onchange }) => h('label', { class: 'group-row check-row' },
    h('input', { type, name, checked, 'aria-label': ariaLabel, 'data-focus': focus, onchange }),
    h('span', { class: 'row-label' }, lead, label));

  // A time input that keeps its value when emptied (the rows that show it would read broken).
  function timeRow(label, focus, get, set) {
    return h('label', { class: 'group-row' }, h('span', { class: 'row-label' }, label),
      h('input', {
        type: 'time', value: get(), 'data-focus': focus,
        oninput: e => { if (e.target.value !== '' || get() === '') set(e.target.value); },
        onchange: e => { if (e.target.value === '') e.target.value = get(); },
      }));
  }


  const loadRoutes = () => (routesPromise ??= keptCopy(ROUTES_KEY, SAVED_TTL, () => api('/routes', {
    'filter[type]': '0,1,2,3',
    'fields[route]': 'short_name,long_name,type,color,direction_names,direction_destinations,sort_order',
  }).then(doc => doc.data.filter(r => !EXCLUDED_ROUTES.has(r.id)))).catch(e => { routesPromise = null; throw e; }));

  async function loadStops(route, direction) {
    const key = stopsKey(route, direction);
    if (!stopDocs.has(key)) {
      stopDocs.set(key, await keptCopy(`t-minus:stops:${key}`, SAVED_TTL, () => api('/stops', {
        'filter[route]': route,
        'filter[direction_id]': direction,
        'fields[stop]': 'name,latitude,longitude',
        include: 'child_stops',
      }).then(trimStopsDoc)));
    }
    return stopDocs.get(key);
  }

  // The rail network (route types 0, 1 and 2), kept on the phone (`keptCopy`): canonical route
  // patterns with their stations in order.
  function loadRailNetwork() {
    const use = net => { railNet = net; railStops = railStopsFrom(net); return net; };
    if (railNet) return Promise.resolve(railNet);
    return (railPromise ??= keptCopy(RAIL_KEY, SAVED_TTL, () => loadRoutes()
      .then(rs => {
        const rail = rs.filter(r => r.attributes?.type <= 2 && !EXCLUDED_ROUTES.has(r.id));
        return api('/route_patterns', {
          'filter[route]': rail.map(r => r.id).join(','), 'filter[canonical]': 'true',
          include: 'representative_trip.stops', 'fields[route_pattern]': 'direction_id', 'fields[trip]': '',
          'fields[stop]': 'name,latitude,longitude',
        }).then(doc => railNetwork(doc, rail));
      }))
      .then(use)
      .catch(e => { railPromise = null; throw e; }));
  }

  // Loads names for the legs in the saved trips and the form (and the route list) in the background.
  function loadNames() {
    loadRoutes().then(r => { routes = r; render(); }).catch(() => {});
    const pairs = new Set([
      ...savedTrips().flatMap(t => t.legs.filter(l => l.kind === 'transit').map(l => stopsKey(l.route, l.direction_id))),
      ...(editing?.form.transit ?? []).map(l => stopsKey(l.route, l.direction_id)),
    ]);
    for (const key of pairs) {
      const [route, dir] = key.split('/');
      loadStops(route, Number(dir)).then(render).catch(() => {});
    }
  }

  const routeById = id => routes?.find(r => r.id === id);
  // Colored dot plus short label ("● Bus 132"), from the route list or the leg's stored look.
  const dot = color => color && h('span', { class: 'dot', style: `background:#${color}` });
  const shortName = id => (routeById(id) ? shortRouteLabel(routeById(id)) : id);
  const routeTag = l => {
    const r = routeById(l.route);
    const label = l.also?.length ? commonLabel(legRoutes(l).map(shortName)) : r ? shortRouteLabel(r) : (l.label ?? l.route);
    return [h('span', { class: 'tag' }, dot(r?.attributes?.color ?? l.color), label)];
  };
  const destination = (routeId, dir) => routeById(routeId)?.attributes?.direction_destinations?.[dir] ?? `direction ${dir}`;

  // Name of a stop id (or of the station a child platform belongs to); `dir` null: either direction.
  function stopName(route, dir, id) {
    for (const d of dir == null ? [0, 1] : [dir]) {
      const doc = stopDocs.get(stopsKey(route, d));
      const s = doc?.data?.find(x => x.id === id || x.relationships?.child_stops?.data?.some(c => c.id === id));
      if (s) return s.attributes?.name ?? id;
    }
    return networkStation(railNet, id)?.name ?? id; // station-first legs load no stop lists
  }
  const bothDocs = route => [0, 1].map(d => stopDocs.get(stopsKey(route, d)));

  function parentMap(...docs) {
    const map = new Map();
    for (const doc of docs) {
      for (const s of doc?.data ?? []) for (const c of s.relationships?.child_stops?.data ?? []) map.set(c.id, s.id);
    }
    return map;
  }

  // Validates and stop-checks `cfg` (stops only for the trip indices in `only`, default all),
  // then saves it. Returns the error list (empty on success).
  async function checkAndPersist(cfg, only) {
    const errors = validateConfig(cfg);
    if (errors.length) return errors;
    let warning = null;
    try {
      await Promise.all(stopQueries(cfg, only).map(q => loadStops(q.route, q.direction_id)));
      const stopErrors = checkStops(cfg, stopDocs, only);
      if (stopErrors.length) return stopErrors;
    } catch (e) {
      // Wrong stops block the save; an unreachable API does not.
      warning = `Saved, but couldn't verify stops: ${e.message || e}`;
    }
    routes ??= await loadRoutes().catch(() => null);
    persist(cfg, warning);
    return [];
  }

  // Every save refreshes the legs' stored labels and colors when the route list is loaded.
  // `settings`: one app-wide setting changed (the list's messages stay).
  function persist(cfg, warning = null, { settings: onlySettings = false } = {}) {
    // A later save makes a pending Undo stale; a changed setting does so only for an import's Undo.
    if (!onlySettings || undoRestoresAll) { hideToast(); undoRestoresAll = false; }
    if (routes) cfg = labelLegs(cfg, routes);
    cfg = locateLegs(cfg, stopDocs); // first-stop coordinates for "near" trips
    cfg = withTripIds(cfg).cfg; // every saved trip has an id (new ones get theirs in saveTrip)
    saved = cfg;
    onSave(cfg, warning, { settings: onlySettings });
    if (!onlySettings) listMessages = warning ? [info(warning)] : [];
  }

  // Saves a changed app-wide setting at once. False (and a toast) when the config rejects it.
  function saveSettings(patch) {
    const now = settings();
    if (Object.entries(patch).every(([k, v]) => now[k] === v)) return true;
    const cfg = { trips: [], ...saved, ...appFields(saved), ...patch }; // settings alone are fine
    const errors = validateConfig(cfg);
    if (errors.length) { toast(errors[0]); return false; }
    persist(cfg, null, { settings: true });
    return true;
  }

  function moveItem(list, i, delta) {
    const j = i + delta;
    if (j < 0 || j >= list.length) return false;
    [list[i], list[j]] = [list[j], list[i]];
    return true;
  }

  // ---------- list screen ----------

  function openTrip(idx) {
    hideToast(); // a pending Undo would shift the index being edited
    go(() => {
      editing = { ...editor(idx, idx, tripToForm(savedTrips()[idx])), opener: `trip:${savedTrips()[idx].id}:open` };
      listMessages = [];
    });
  }

  function planTrip() {
    go(() => {
      planner = newPlanner('setup');
      listMessages = [];
      loadRailNetwork().then(render).catch(() => {});
    });
  }

  // "Build it by hand" (in the planner): an empty trip, back to where the planner was opened.
  function addTrip(origin) {
    hideToast();
    go(() => {
      const n = savedTrips().length;
      planner = null;
      editing = { ...editor(null, n, emptyTrip(n)), origin, opener: 'plan-trip' };
      listMessages = [];
    });
  }

  function moveTrip(i, delta) {
    const trips = [...savedTrips()];
    if (!moveItem(trips, i, delta)) return;
    persist({ ...saved, trips });
    render();
  }

  // Deletes saved trip `idx`; returns the Undo (the trips only: settings changed since are kept).
  function removeTrip(idx) {
    const prev = savedTrips();
    persist({ ...saved, trips: prev.filter((_, i) => i !== idx) });
    return () => { persist({ ...saved, trips: prev }); render(); };
  }

  // Leaves setup (every change is saved already).
  function done() {
    commitDrafts();
    onClose();
  }

  let ioArea = startImport ? { mode: 'import', text: '' } : null; // { mode: 'export' | 'import', text }

  async function exportConfig() {
    commitDrafts();
    const text = JSON.stringify(withoutTripIds(saved), null, 2); // ids stay on this phone
    try {
      await navigator.clipboard.writeText(text);
      ioArea = { mode: 'export', text, note: 'Copied to the clipboard.' };
    } catch {
      ioArea = { mode: 'export', text, note: 'Copy the JSON below.' };
    }
    render();
  }

  // Replaces every trip (and the app-wide fields it sets) after the same checks as Save.
  async function importConfig(text) {
    let cfg;
    try { cfg = JSON.parse(text); } catch (e) { dataMessages = errs([`Invalid JSON: ${e.message}`]); return render(); }
    const key = settings().apiKey.trim();
    if (cfg && typeof cfg === 'object' && !cfg.apiKey && key) cfg = { ...cfg, apiKey: key };
    if (Array.isArray(cfg?.trips)) cfg = withTripIds(withoutTripIds(cfg)).cfg; // imported trips get new ids
    const prev = savedTrips().length ? saved : null; // first run: nothing to undo
    hideToast(); // an older Undo would be overwritten by what was captured
    busy = true;
    dataMessages = [info('Checking stops…', true)];
    render();
    const errors = await checkAndPersist(cfg);
    busy = false;
    if (errors.length) { dataMessages = errs(errors); return render(); }
    ioArea = null;
    // A stop-check warning (persist's list message) is shown here instead.
    dataMessages = [info(`Imported ${cfg.trips.length} trip${cfg.trips.length === 1 ? '' : 's'}.`), ...listMessages];
    listMessages = [];
    loadNames();
    render();
    if (prev) {
      toast('Trips replaced', 'Undo', () => {
        persist(prev);
        dataMessages = [];
        ioArea = null;
        loadNames();
        render();
      }, true);
    }
  }

  function tripRow(t, i, n) {
    const transit = t.legs.filter(l => l.kind === 'transit');
    const chain = transit.length ? transit.flatMap((l, j) => [j > 0 && ' → ', ...routeTag(l)]) : ['No transit legs'];
    const main = h('div', { class: 'trip-main' },
      h('b', {}, t.name), ' ',
      h('div', { class: 'muted' }, t.near ? 'Near first stop' : windowLabel(t.window)), ' ',
      h('div', { class: 'muted' }, ...chain),
      autoBell && autoBellLabel(t.autoBell) && h('div', { class: 'muted' }, ' ', autoBellLabel(t.autoBell)));
    if (!tripsEdit) {
      return h('div', { class: 'trip-row group-row' },
        h('button', { type: 'button', class: 'item', 'data-focus': `trip:${t.id}:open`, onclick: () => openTrip(i) }, main, chevron()));
    }
    const arrow = (delta, way, glyph, end) => h('button', {
      type: 'button', 'aria-label': `Move ${t.name} ${way}`, 'data-focus': `trip:${t.id}:${way}`,
      'aria-disabled': String(end), onclick: () => { if (!end) moveTrip(i, delta); },
    }, glyph);
    return h('div', { class: 'trip-row group-row' },
      h('div', { class: 'item' }, main),
      arrow(-1, 'up', '↑', i === 0),
      arrow(1, 'down', '↓', i === n - 1),
      h('button', {
        type: 'button', class: 'danger', 'aria-label': `Delete ${t.name}`, 'data-focus': `trip:${t.id}:delete`,
        onclick: () => {
          const undo = removeTrip(i);
          if (!savedTrips().length) tripsEdit = false;
          focusNext = savedTrips().length ? 'edit:trips' : 'plan-trip';
          render();
          toast('Trip deleted', 'Undo', undo);
        },
      }, trashIcon()));
  }

  // The text button that turns a group's edit mode on and off.
  const editToggle = (what, on, onclick) => h('button', {
    type: 'button', class: 'link', 'aria-label': on ? `Done editing ${what}` : `Edit ${what}`, 'data-focus': `edit:${what}`, onclick,
  }, on ? 'Done' : 'Edit');

  // ---------- Boarding from location (the iOS app) ----------

  function locationHint(status) {
    return status === 'always' ? 'Detects arriving at the stop of a belled ride, which bus or train you got on, and getting off.'
      : status === 'whenInUse' ? "Detects arriving at the stop after Leaving now, and which bus or train you got on. Allow Always to detect arriving at a belled ride's stop without tapping Leaving now."
        : status === 'denied' ? 'Location is off for T-Minus.'
          : 'Lets T-Minus tell which bus or train you got on. Your location stays on this phone.';
  }
  function allow(kind) {
    permBusy = true;
    render();
    (kind === 'location' ? permissions.allowLocation() : permissions.allowNotifications())
      .then(p => { if (p) perms = p; }, () => {})
      .finally(() => { permBusy = false; render(); });
  }
  // One row: the label, then the state (amber when off) or an Allow button.
  function permRow(label, value, { off = false, button = null } = {}) {
    return h('div', { class: 'perm-row group-row' }, h('span', { class: 'row-label' }, label), button ?? h('span', { class: off ? 'row-value perm-off' : 'row-value' }, value));
  }
  function permissionsBlock() {
    const p = perms;
    const allowBtn = (kind, label) => h('button', { type: 'button', id: `allow-${kind}`, 'aria-label': `Allow ${label}`, 'data-focus': `allow-${kind}`, disabled: permBusy, onclick: () => allow(kind) }, 'Allow');
    const n = p.notifications;
    const loc = p.location;
    const located = loc === 'always' || loc === 'whenInUse';
    return group({ id: 'permissions' },
      permRow('Notifications', n === 'denied' ? 'Off' : 'On', { off: n === 'denied', button: n === 'notDetermined' ? allowBtn('notifications', 'notifications') : null }),
      permRow('Live Activities', p.liveActivities ? 'On' : 'Off', { off: !p.liveActivities }),
      permRow('Location', { always: 'Always', whenInUse: 'While Using', denied: 'Off' }[loc], { off: loc === 'denied', button: loc === 'notDetermined' ? allowBtn('location', 'location') : null }),
      h('div', { class: 'push-hint', id: 'location-hint' }, locationHint(loc)),
      permRow('Precise Location', located ? (p.precise ? 'On' : 'Off') : '—', { off: located && !p.precise }),
      h('button', { type: 'button', class: 'perm-settings group-row', 'data-focus': 'ios-settings', onclick: () => permissions.openSettings() }, h('span', { class: 'row-label' }, 'iOS Settings'), chevron()));
  }
  function openBoardingLog() {
    go(() => { boardingLog = { lines: null, error: null }; });
    const b = boardingLog;
    loadBoardingLog().then(lines => { if (boardingLog === b) b.lines = lines; }, e => { if (boardingLog === b) b.error = e.message || String(e); })
      .finally(() => { if (boardingLog === b) render(); });
  }
  function boardingLogScreen() {
    const b = boardingLog;
    const lines = [...(b.lines ?? [])].reverse();
    const now = Date.now();
    const text = () => lines.map(l => `${new Date(l.at).toISOString()} ${l.line}`).join('\n');
    return [
      h('div', { class: 'setup-head' },
        h('button', { type: 'button', 'data-focus': 'back', onclick: () => go(() => { boardingLog = null; returnFocus('boarding-log'); }) }, 'Back'),
        h('b', {}, 'Boarding log'),
        h('button', { type: 'button', disabled: !lines.length, onclick: () => navigator.clipboard.writeText(text()).then(() => toast('Copied'), () => toast("Couldn't copy")) }, 'Copy')),
      b.error ? h('div', { class: 'msg err' }, `Couldn't load: ${b.error}`)
        : !b.lines ? waitLine('Loading…')
          : !lines.length ? h('div', { class: 'msg' }, 'Nothing logged in the last 7 days.')
            : h('div', { class: 'card boarding-log' }, lines.map(l => h('div', {}, h('span', { class: 'muted' }, formatTime(l.at, now)), ' ', l.line))),
    ];
  }

  // ---------- Developer › Simulator ----------

  // A ride on a fake clock with fake data (DESIGN.md "Simulator"): a saved trip's ride replayed
  // from a date's real schedules, or a test preset. `simulator` (index.html): { active, defaultDate,
  // presets() → [{ id, name }], rides(tripIdx, date) → [{ label, leaveBy }], start(opts) }.
  function simCard() {
    if (simulator.active) {
      return h('div', { class: 'card sim-card' }, h('b', {}, 'Simulator'),
        h('div', { class: 'sim-hint' }, 'Running: your trips, bells and pushes are untouched. End it with ✕ on the SIM bar.'));
    }
    if (sim === 'open') sim = null;
    sim ??= { source: savedTrips().length ? 'trip' : 'preset', trip: 0, date: simulator.defaultDate, start: 'before', rides: null, ride: 0, presets: null, preset: 0, busy: false };
    if (!sim.presets) {
      sim.presets = [];
      simulator.presets().then(list => { sim.presets = list; render(); }, () => {});
    }
    const trips = savedTrips();
    const s = sim;
    const toggle = (label, items, value, set) => h('div', { class: 'toggle sim-toggle', role: 'group', 'aria-label': label },
      items.map(([v, text]) => h('button', { type: 'button', 'aria-pressed': String(value === v), 'data-focus': `sim:${label}:${v}`, onclick: () => { set(v); render(); } }, text)));
    const body = [];
    if (s.source === 'trip') {
      const key = `${s.trip}|${s.date}`;
      if (trips[s.trip] && s.date && s.rides?.key !== key) {
        const r = { key, loading: true, error: null, list: [] };
        s.rides = r;
        s.ride = 0;
        simulator.rides(s.trip, s.date).then(list => { r.list = list; s.ride = Math.max(0, list.findIndex(x => x.leaveBy >= Date.now())); },
          e => { r.error = e.message || String(e); }).finally(() => { r.loading = false; if (sim?.rides === r) render(); });
      }
      body.push(
        h('label', { class: 'field' }, 'Trip',
          h('select', { 'data-focus': 'sim:trip', onchange: e => { s.trip = Number(e.target.value); render(); } },
            trips.map((t, i) => h('option', { value: String(i), selected: i === s.trip }, t.name)))),
        h('label', { class: 'field' }, 'Date',
          h('input', { type: 'date', value: s.date, 'data-focus': 'sim:date', onchange: e => { s.date = e.target.value; render(); } })),
        s.rides?.loading ? waitLine('Loading that day’s rides…', 'msg')
          : s.rides?.error ? h('div', { class: 'msg err' }, `Couldn't load the rides: ${s.rides.error}`, ' ', h('button', { type: 'button', onclick: () => { s.rides = null; render(); } }, 'Retry'))
            : s.rides && !s.rides.list.length ? h('div', { class: 'msg' }, 'No rides that day.')
              : s.rides && h('label', { class: 'field' }, 'Ride (that day’s schedules)',
                h('select', { 'data-focus': 'sim:ride', onchange: e => { s.ride = Number(e.target.value); } },
                  s.rides.list.map((r, i) => h('option', { value: String(i), selected: i === s.ride }, r.label)))),
        h('div', { class: 'field' }, 'Start', toggle('Start', [['before', '15 min before leave-by'], ['at', 'At leave-by']], s.start, v => { s.start = v; })),
      );
    } else {
      body.push(h('label', { class: 'field' }, 'Preset',
        h('select', { 'data-focus': 'sim:preset', onchange: e => { s.preset = Number(e.target.value); } },
          s.presets.map((p, i) => h('option', { value: String(i), selected: i === s.preset }, p.name)))));
    }
    const ready = s.source === 'trip' ? !!s.rides?.list?.[s.ride] : !!s.presets[s.preset];
    const start = () => {
      commitDrafts();
      s.busy = true;
      render();
      const opts = s.source === 'trip'
        ? { mode: 'trip', tripIdx: s.trip, date: s.date, leaveBy: s.rides.list[s.ride].leaveBy, early: s.start === 'before' }
        : { mode: 'preset', presetId: s.presets[s.preset].id };
      simulator.start(opts).catch(e => { s.busy = false; toast(`Couldn't start: ${e.message || e}`); render(); });
    };
    return h('div', { class: 'card sim-card' },
      h('b', {}, 'Simulator'),
      h('div', { class: 'sim-hint' }, 'Play a ride on a fake clock with fake data. Your trips, bells and pushes are untouched.'),
      trips.length ? toggle('Source', [['trip', 'Saved trip'], ['preset', 'Test preset']], s.source, v => { s.source = v; }) : null,
      ...body,
      h('button', { type: 'button', class: 'primary', 'data-focus': 'sim:start', disabled: !ready || s.busy, onclick: start }, s.busy ? 'Starting…' : 'Start simulator'));
  }

  // ---------- Pending notifications (debug) ----------

  // Loaded on open and on ↻ only. A late answer for a closed screen is dropped.
  function loadPending() {
    const p = pending;
    p.loading = true;
    p.error = null;
    render();
    pushDebug.load().then(data => { if (pending === p) p.data = data; }, e => { if (pending === p) p.error = e.message || String(e); })
      .finally(() => { if (pending !== p) return; p.loading = false; render(); });
  }
  function openPending() {
    commitDrafts();
    pending = {};
    loadPending();
  }
  function deletePending(e) {
    const p = pending;
    p.busy = e.id;
    render();
    pushDebug.remove(e).then(() => { if (pending === p) { p.busy = null; loadPending(); } }, err => {
      if (pending !== p) return;
      p.busy = null;
      toast(`Couldn't delete: ${err.message || err}`);
      render();
    });
  }
  function clearPending() {
    if (!confirm('Delete all pending notifications?')) return;
    const p = pending;
    p.busy = 'all';
    render();
    pushDebug.clearAll().then(() => { if (pending === p) { p.busy = null; loadPending(); } }, err => {
      if (pending !== p) return;
      p.busy = null;
      toast(`Couldn't clear: ${err.message || err}`);
      render();
    });
  }

  // Layout: a card per server entry (what was sent, what's next, details), the app's own copies the
  // server doesn't have (amber), the last 24 h of sent pushes, and Clear all.
  function pendingScreen() {
    const p = pending;
    const head = h('div', { class: 'setup-head' },
      h('button', { type: 'button', 'data-focus': 'back', onclick: () => go(() => { pending = null; returnFocus('pending'); }) }, 'Back'),
      h('b', {}, 'Pending notifications'),
      h('button', { type: 'button', 'aria-label': 'Refresh', disabled: !!p.loading, onclick: loadPending }, '↻'));
    if (!p.data) {
      return [head, p.error
        ? [h('div', { class: 'msg err' }, `Couldn't load: ${p.error}`), h('div', { class: 'btns' }, h('button', { type: 'button', onclick: loadPending }, 'Retry'))]
        : waitLine('Loading…')];
    }
    const { now, entries, log = [], local = [], token, appLog } = p.data;
    const t = ms => formatTime(ms, now ?? Date.now());
    const serverIds = new Set((entries ?? []).map(e => e.id));
    const localIds = new Set(local.map(l => l.id));
    const onlyLocal = local.filter(l => !serverIds.has(l.id));
    const kindName = e => (e.kind === 'ride' ? 'Stop alerts' : 'Leave reminder');
    const line = (when, ...text) => h('div', { class: 'pn-line' }, h('span', { class: 'w' }, when), h('span', {}, ...text));
    const sentMark = l => (l.ok ? h('span', { class: 'ok' }, '✓ sent ') : h('span', { class: 'bad' }, `✕ failed${l.error ? `: ${l.error}` : ''} `));
    const del = e => h('div', { class: 'pn-foot' }, h('button', {
      type: 'button', class: 'danger', 'aria-label': `Delete ${kindName(e).toLowerCase()} for ${e.tripName}`, disabled: !!p.busy, onclick: () => deletePending(e),
    }, p.busy === e.id ? 'Deleting…' : 'Delete'));
    const card = e => {
      const legs = e.ride?.legs ?? [];
      const title = e.kind === 'ride'
        ? `${e.tripName} · ${legs.map(l => l.label ?? l.route ?? '?').join(' → ')}`
        : `${e.tripName}${e.route ? ` · ${e.route}` : ''}`;
      const next = e.next;
      const details = e.kind === 'ride'
        ? legs.map(l => `${l.tripId} ${t(l.dep)}→${t(l.arr)}${l.source === 'live' ? ' live' : ''}`).join(' · ')
        : `Leave by ${t(e.leaveBy)} · row ${e.key}${e.cardDismissed ? ' · card dismissed' : ''}`;
      return h('div', { class: 'card pn' },
        h('div', { class: 'k' }, kindName(e), e.phase ? ` · ${e.phase}` : ''),
        h('div', { class: 't1' }, title),
        ...log.filter(l => l.ref === e.id).reverse().map(l => line(t(l.at), sentMark(l), `“${l.title}”`)),
        next ? line(next.at == null ? 'later' : `${next.approx ? '~' : ''}${t(next.at)}`, `next: “${next.text}”${next.at == null ? ' (when 3 stops are left)' : ''}`)
          : line('', 'Nothing more to send'),
        h('div', { class: 'det' }, `${details} · checked ${e.lastCheckAt ? t(e.lastCheckAt) : 'not yet'}`),
        !localIds.has(e.id) && h('div', { class: 'det' }, 'Not saved on this phone.'),
        del(e));
    };
    const localCard = l => h('div', { class: 'card pn warn' },
      h('div', { class: 'k' }, kindName(l)),
      h('div', { class: 't1' }, l.tripName, l.leaveBy != null ? ` · leave by ${t(l.leaveBy)}` : ''),
      h('div', { class: 'det' }, l.kind === 'ride' ? 'The server isn\'t following this ride (lost or already done).' : 'The server has no such reminder (lost or already done).'),
      del(l));
    const logRow = l => h('div', { class: 'e' }, h('span', { class: 'w' }, t(l.at)),
      h('span', {}, sentMark(l), l.title, l.tripName && !l.title.includes(l.tripName) ? ` · ${l.tripName}` : ''));
    return [head,
      entries == null && !local.length && h('div', { class: 'msg' }, 'No notifications set up on this phone.'),
      entries != null && h('div', { class: 'muted section' }, `On the server · checked ${t(now)}`),
      entries != null && (entries.length ? entries.map(card) : h('div', { class: 'muted' }, 'Nothing pending.')),
      onlyLocal.length > 0 && h('div', { class: 'muted section' }, 'Only on this phone'),
      onlyLocal.map(localCard),
      entries != null && h('div', { class: 'muted section' }, 'Sent · last 24 h'),
      entries != null && (log.length ? h('div', { class: 'card pn-log' }, ...log.map(logRow)) : h('div', { class: 'muted' }, 'Nothing sent in the last 24 h.')),
      // The iOS app: its APNs device token (the end, to match against the server's log) and the
      // app log (registration and plugin errors).
      appLog && h('div', { class: 'muted section' }, 'This app · last 24 h'),
      appLog && h('div', { class: 'muted' }, token ? `Device token …${token.slice(-8)}` : 'No device token yet (allow notifications first).'),
      appLog && (appLog.length
        ? h('div', { class: 'card pn-log' }, ...appLog.map(l => h('div', { class: 'e' }, h('span', { class: 'w' }, t(l.at)), h('span', {}, `${l.source}: ${l.message}`))))
        : h('div', { class: 'muted' }, 'No app errors in the last 24 h.')),
      (entries?.length || local.length) ? [
        h('div', { class: 'btns pn-clear' }, h('button', { type: 'button', class: 'danger', disabled: !!p.busy, onclick: clearPending }, p.busy === 'all' ? 'Clearing…' : 'Clear all pending')),
        h('div', { class: 'push-hint' }, 'Deletes pending reminders and stop alerts on the server and on this phone. The sent log stays.')] : null,
    ];
  }

  // Developer › Server (the iOS app; DESIGN.md "Staging"): production or staging, set through the
  // app (ServerSwitch.swift), which reloads on the other host. `server`: { staging, until, set }.
  function serverCard(server) {
    const pick = staging => {
      if (staging === server.staging || serverBusy) return;
      commitDrafts();
      serverBusy = true;
      render();
      server.set(staging).catch(e => { serverBusy = false; toast(`Couldn't switch: ${e.message}`); render(); });
    };
    return h('div', { class: 'card sim-card server-card' }, h('b', {}, 'Server'),
      h('div', { class: 'toggle sim-toggle', role: 'group', 'aria-label': 'Server' },
        [[false, 'Production'], [true, 'Staging']].map(([v, text]) => h('button', { type: 'button', 'aria-pressed': String(server.staging === v), disabled: serverBusy, 'data-focus': `server-${v}`, onclick: () => pick(v) }, text))),
      h('div', { class: 'sim-hint' }, server.staging
        ? `${server.until ? `On staging until ${formatTime(server.until, Date.now())}` : 'On staging'}, then back to production. Bells, Live Activities and the widget keep running on production.`
        : 'Staging loads staging.t-minus.lucasp.net to check UI changes. Bells, Live Activities and the widget stay on production. Goes back to production after 2 h. Also in iOS Settings › T\u2011Minus.'));
  }

  function listScreen() {
    const trips = savedTrips();
    const planRow = (cls, label = '+ Plan a trip') => h('button', { type: 'button', class: cls, 'data-focus': 'plan-trip', onclick: planTrip }, label);
    const perm = perms && permissionsSummary(perms);
    const nav = (id, label, value, off) => navRow({ id: `setup-${id}`, label, value, off, onclick: () => go(() => { page = id; }) });
    return [
      h('div', { class: 'setup-head' },
        h('span'),
        h('b', {}, 'Setup'),
        h('button', { type: 'button', class: 'primary', id: 'setup-done', 'data-focus': 'done', disabled: busy, onclick: done }, 'Done')),
      ...listMessages.map(message),
      groupHead('Trips', trips.length > 0 && editToggle('trips', tripsEdit, () => go(() => { tripsEdit = !tripsEdit; }))),
      // No trips (the last one deleted): the add button stands out, as in an empty trip's legs.
      trips.length
        ? group({ class: 'trips' }, ...trips.map((t, i) => tripRow(t, i, trips.length)), planRow('group-row add accent'))
        : h('div', { class: 'legs-empty' }, `No trips yet. ${NO_TRIPS_HELP}`, planRow('primary add')),
      groupHead('More'),
      group({},
        nav('ride', 'Ride settings'),
        perm && nav('permissions', 'Permissions', perm.text, perm.off),
        nav('data', 'Data', 'Export, import, reset'),
        nav('developer', 'Developer')),
    ];
  }

  // A sub-screen's header: Back, the title.
  const subHead = (title, back) => h('div', { class: 'setup-head' },
    h('button', { type: 'button', 'data-focus': 'back', onclick: () => go(back) }, 'Back'), h('b', {}, title), h('span'));
  const pageHead = title => subHead(title, () => { returnFocus(`setup-${page}`); page = null; });

  function rideScreen() {
    const s = settings();
    const number = (key, field, label, min, max, extra = {}) => numberRow({ key, label, min, max, get: () => settings()[field], set: v => saveSettings({ [field]: v }), ...extra });
    const name = draftInput('name', {
      type: 'text', maxlength: '40', autocomplete: 'given-name', placeholder: 'Optional', 'aria-label': 'Your name',
      show: () => settings().shareName,
      commit: text => {
        const value = text.trim();
        if (!shareNameOk(value)) toast("That name has characters that can't be used");
        else saveSettings({ shareName: value });
      },
    });
    return [
      pageHead('Ride settings'),
      group({},
        number('departures', 'departureCount', 'Departures shown', 1, MAX_DEPARTURE_COUNT, { unit: '' }),
        number('slack', 'stopSlackMinutes', 'Early at the stop', 0, 60),
        number('wake', 'wakeMinutes', 'Screen on before leave-by', 0, 120, { zero: 'Off' }),
        h('label', { class: 'group-row' }, h('span', { class: 'row-label' }, 'Screen on while riding'),
          h('input', { type: 'checkbox', role: 'switch', checked: s.wakeRiding, 'data-focus': 'wake-riding', onchange: e => { saveSettings({ wakeRiding: e.target.checked }); } })),
        h('label', { class: 'group-row' }, h('span', { class: 'row-label' }, 'Your name'), name)),
      h('div', { class: 'muted group-note' }, 'Your name shows on rides you share.'),
    ];
  }

  function permissionsScreen() {
    return [pageHead('Permissions'), perms && permissionsBlock()];
  }

  function dataScreen() {
    const action = (label, onclick, props = {}) => h('button', { type: 'button', class: 'group-row', 'data-focus': label, onclick, ...props }, label);
    return [
      pageHead('Data'),
      ...dataMessages.map(message),
      group({},
        saved && action('Export', exportConfig),
        action('Import', () => { ioArea = { mode: 'import', text: '' }; dataMessages = []; render(); })),
      ioArea && h('div', { class: 'card io-card' },
        ioArea.note && h('div', { class: 'msg' }, ioArea.note),
        h('textarea', { id: 'setup-io', 'data-focus': 'io', 'aria-label': 'Trips config (JSON)', readOnly: ioArea.mode === 'export', value: ioArea.text, placeholder: 'Paste a trips config (JSON)', oninput: e => { ioArea.text = e.target.value; } }),
        ioArea.mode === 'import' && h('button', { type: 'button', 'data-focus': 'load', disabled: busy, onclick: () => importConfig(ioArea.text) }, 'Load')),
      onReset && group({ class: 'danger-group' }, action('Delete all trips and settings', () => {
        commitDrafts();
        if (confirm('Delete all trips and settings?')) onReset(settings().apiKey.trim());
      }, { class: 'group-row danger' })),
      onReset && h('div', { class: 'push-hint reset-note' }, 'Removes trips, settings and saved data. Keeps the MBTA API key.'),
    ];
  }

  function developerScreen() {
    const server = serverSwitch?.() ?? null;
    const key = draftInput('api-key', {
      // Masked so the key isn't exposed on screen (or in screenshots).
      type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'MBTA API key (optional)',
      show: () => settings().apiKey,
      commit: text => { saveSettings({ apiKey: text.trim() }); },
    });
    return [
      pageHead('Developer'),
      group({},
        h('label', { class: 'group-row stack' }, h('span', { class: 'row-label' }, 'MBTA API key (optional)'), key,
          h('span', { class: 'row-note' }, 'Used only when the T-Minus server is unreachable.')),
        // Reloads the page (the service worker is network-first, so this picks up a new version).
        // From the top: a reload from down here came up half unpainted in the iOS app (2026-11-17).
        h('button', { type: 'button', class: 'group-row', 'data-focus': 'reload', onclick: () => { commitDrafts(); window.scrollTo(0, 0); location.reload(); } }, 'Reload app')),
      testPush && groupHead('Notifications'),
      testPush && group({},
        h('button', { type: 'button', class: 'group-row', 'data-focus': 'test-push', disabled: !testPush.supported, onclick: () => testPush.send() }, 'Send test notification in 10 s'),
        !testPush.supported && h('div', { class: 'push-hint' }, 'Add to Home Screen to get notifications.'),
        pushDebug && h('button', { type: 'button', class: 'group-row', 'data-focus': 'pending', disabled: !pushDebug.supported, onclick: openPending }, h('span', { class: 'row-label' }, 'Pending notifications'), chevron()),
        loadBoardingLog && h('button', { type: 'button', class: 'group-row', 'data-focus': 'boarding-log', onclick: openBoardingLog }, h('span', { class: 'row-label' }, 'Boarding log'), chevron())),
      (simulator || server) && groupHead('Testing'),
      server && serverCard(server),
      simulator && !sim && !simulator.active && group({},
        h('button', { type: 'button', class: 'group-row', 'data-focus': 'simulator', 'aria-expanded': 'false', onclick: () => { sim = 'open'; render(); } }, 'Simulator')),
      simulator && (sim || simulator.active) && simCard(),
    ];
  }

  // ---------- auto-route ----------

  // From and To (each picked in the leg picker: a station, a route's stop, or Show nearby), the
  // walks, then up to 3 ways: the server's plans (`planApi`: buses and rail), else (or when it
  // fails, between two stations) rail only, in the browser (planRoutes). Setup opens the pick in
  // the trip editor; the main screen gets a one-off trip.
  // A leg's routes as one label and color ("Bus 132", "Orange").
  const routeLook = (ids, colorOf) => {
    const look = id => { const r = routeById(id); const l = railNet?.lines.find(x => x.id === id); return { label: r ? shortRouteLabel(r) : l?.label ?? id, color: r?.attributes?.color ?? l?.color }; };
    return { label: commonLabel(ids.map(id => look(id).label), true), color: colorOf ?? look(ids[0]).color };
  };
  const placeTags = place => place.point
    ? [place.detail && h('span', { class: 'muted' }, `· ${place.detail}`)]
    : place.routes.map(r => h('span', { class: 'tag conn' }, dot(r.color), r.label));
  // An address, a place or the phone's location: planned from the stops within a walk ("@lat,lon").
  const pointPlace = (lat, lon, name, detail) => ({ id: `@${lat},${lon}`, name, detail, point: { lat, lon }, routes: [] });
  // A station from the rail network, as the server describes places.
  const stationPlace = id => {
    const st = networkStation(railNet, id);
    return { id: st?.id ?? id, name: st?.name ?? id, routes: railConnections({ id: st?.id ?? id }, railStops).map(c => ({ id: c.label, label: c.label, color: c.color })) };
  };

  function setPlace(key, place) {
    const p = planner;
    p[key] = place;
    loadPlan();
    render();
  }

  // From or To: the leg picker in plan mode (`planField`): stations, routes then a stop, or
  // Show nearby; the pick returns to the planner.
  function openPlanPicker(key) {
    go(() => {
      picker = { legIdx: null, planField: key, step: 'search', query: '' };
      loadRoutes().then(r => { routes = r; render(); }).catch(e => { if (picker) picker.error = e.message || String(e); render(); });
    });
  }
  function pickPlace(place) {
    const key = picker.planField;
    picker = null;
    setPlace(key, place);
  }

  // The ways between From and To: the server's, else (stations only) the browser's rail search.
  function loadPlan() {
    const p = planner;
    if (!p.from || !p.to) { p.plan = null; return; }
    const key = `${p.from.id}>${p.to.id}`;
    if (p.plan?.key === key) return;
    const local = () => {
      const a = networkStation(railNet, p.from.id);
      const b = networkStation(railNet, p.to.id);
      return a && b ? { key, local: true, options: planRoutes(railNet, a.id, b.id) } : { key, error: 'Needs the T-Minus server.' };
    };
    if (!planApi) { p.plan = local(); return; }
    p.plan = { key, loading: true };
    planApi('/plan', planQuery(p)).then(r => ({ key, options: r.options, from: r.from, to: r.to, ...timedFields(r) }), local)
      .then(plan => {
        if (planner !== p || p.plan?.key !== key) return;
        // Timed: the 3 best (times as of the answer; no refresh, so the list never changes under you).
        if (plan.timed) plan.options = plan.options.slice(0, 3);
        p.plan = plan;
        render();
      });
  }

  // Live times from now (the server times up to 8 candidates), for "See departures"; a saved trip
  // keeps only the route.
  const planQuery = p => ({ from: p.from.id, to: p.to.id, now: 1, wb: p.walkBefore, wa: p.walkAfter, slack: settings().stopSlackMinutes });
  const timedFields = r => ({ ...(r.timed && { timed: true }), ...(r.none && { none: true }), ...(r.timedError && { timedError: true }) });

  function plannerScreen() {
    const p = planner;
    const head = h('div', { class: 'setup-head' },
      h('button', { type: 'button', 'data-focus': 'cancel', onclick: () => { if (p.origin === 'main') onClose(); else go(() => { planner = null; returnFocus('plan-trip'); }); } }, 'Cancel'),
      h('b', {}, 'Plan a trip'), h('span'));
    if (!railNet) {
      loadRailNetwork().then(render).catch(e => { listMessages = errs([`Couldn't load stations: ${e.message || e}`]); render(); });
      return [head, ...listMessages.map(message), waitLine('Loading stations…')];
    }
    if (!routes) loadRoutes().then(rs => { routes = rs; render(); }).catch(() => {});
    const field = (key, label) => h('div', { class: 'field' }, label,
      h('button', { type: 'button', class: 'item', id: `plan-${key}`, 'data-focus': `plan-${key}`, onclick: () => openPlanPicker(key) },
        ...(p[key] ? [h('span', { class: 'main' }, p[key].name, ' '), ...placeTags(p[key]), h('span', { class: 'change' }, 'Change')] : ['Choose a stop or station'])));
    // A point end's walk is the option's own; otherwise the field's.
    const walks = o => [p.from.point ? o.walkBefore ?? 0 : p.walkBefore, p.to.point ? o.walkAfter ?? 0 : p.walkAfter];
    // `action`: 'departures' (a one-off on the main screen) or 'save' (the trip editor, prefilled).
    const pick = (o, action) => {
      commitDrafts(); // a typed walk
      const plan = p.plan;
      const [wb, wa] = walks(o);
      // Your location has no name of its own: the trip is named from the first (or last) stop.
      const fromName = p.from.current ? o.legs[0].stopName ?? p.from.name : p.from.name;
      const toName = p.to.current ? o.legs.at(-1).alightName ?? p.to.name : p.to.name;
      const form = plan.local ? planToForm(railNet, o, wb, wa) : optionToForm(o, fromName, toName, wb, wa);
      if (action === 'departures') {
        const cfg = { trips: [formToTrip(form)] };
        loadRoutes().then(rs => { routes = rs; }).catch(() => {}).finally(() => onOneOff((routes ? labelLegs(cfg, routes) : cfg).trips[0]));
        return;
      }
      hideToast();
      go(() => {
        planner = null;
        const n = savedTrips().length;
        editing = { ...editor(null, n, form), origin: p.origin, opener: 'plan-trip' };
        editing.initial = null; // Cancel asks before dropping a planned trip
      });
    };
    const lineOf = id => railNet.lines.find(l => l.id === id);
    const stationName = id => networkStation(railNet, id)?.name ?? id;
    // An option as a card like a main-list row. Head: "Arrive 8:48pm · ~44 min" and "Leave 8:03pm
    // (in 44 min)", or "~40 min" untimed. Collapsed: its routes and the first ride's badge;
    // expanded (a tap): its timeline (Leave, walks, rides, transfers, Arrive), "See departures"
    // (timed only) and "Save trip".
    const optionCard = (o, local) => {
      const [wb, wa] = walks(o);
      const board = l => (local ? stationName(l.stop) : l.stopName ?? l.stop);
      const alight = l => (local ? stationName(l.alight) : l.alightName ?? l.alight);
      const k = optionKey(o);
      const open = p.plan.open === k; // expanded (p.plan.open: one optionKey, 2026-11-09)
      const tags = o.legs.map(l => routeLook([l.route, ...l.also], local ? lineOf(l.route)?.color : null));
      const now = Date.now();
      const inMin = o.leave != null && Math.round((o.leave - now) / 60_000);
      const head = o.arrive != null
        ? [h('b', { class: 'opt-head' }, `Arrive ${formatTime(o.arrive, now)} · ~${Math.round((o.arrive - o.leave) / 60_000)} min`),
          h('div', { class: 'detail' }, inMin > 0 ? `Leave ${formatTime(o.leave, now)} (in ${inMin} min)` : 'Leave now')]
        : [h('b', { class: 'opt-head' }, o.minutes != null ? `~${o.minutes + wb + wa} min` : stopCountText(o.stops))];
      const first = o.deps?.[0];
      const toggle = h('button', { type: 'button', class: 'row-toggle', 'aria-expanded': String(open), 'data-focus': `option:${k}` }, ...head,
        !open && h('div', { class: 'strip' }, ...tags.flatMap(t => [h('span', { class: 'seg' }), h('span', { class: 'stop' }, dot(t.color), t.label)]), h('span', { class: 'seg' })),
        !open && h('div', { class: 'detail summary' }, first ? h('span', { class: `badge ${first.source}` }, sourceText(first)) : h('span'), h('span', { class: 'chev' }, '▾')));
      const card = h('li', { class: 'row option', onclick: () => keepInPlace(card, () => { p.plan.open = open ? null : k; render(); }, () => root.querySelector(`[data-focus="${CSS.escape(`option:${k}`)}"]`)?.closest('li')) }, toggle);
      if (open) {
        const legs = o.legs.map((l, i) => ({ ...tags[i], from: board(l), to: alight(l) }));
        // The route map, both end walks from a place's point (kept here, never saved): a picture,
        // as in the trip editor (2026-11-08; only the 🗺 sheet pans and zooms).
        const end = id => { const st = railNet && networkStation(railNet, id); return st ? { lat: st.lat, lon: st.lon, name: st.name } : null; };
        card.append(routeMap?.(o.legs.map((l, i) => ({ route: l.route, direction_id: l.direction_id, stop: l.stop, alight: l.alight, color: tags[i].color, label: tags[i].label })),
          { start: p.from.point ? { ...p.from.point, name: p.from.name } : null, end: p.to.point ? { ...p.to.point, name: p.to.name } : null, points: o.legs.map(l => ({ board: end(l.stop), alight: end(l.alight) })), static: true }, `option:${k}`) ?? '');
        card.append(timeline?.(optionSteps(o, { walkBefore: wb, walkAfter: wa, slack: settings().stopSlackMinutes, legs }), `option:${k}`) ?? '',
          h('div', { class: 'row-foot' },
            o.arrive != null && h('button', { type: 'button', class: 'track-btn', 'data-focus': `pick:${k}:departures`, onclick: e => { e.stopPropagation(); pick(o, 'departures'); } }, 'See departures'),
            h('button', { type: 'button', class: 'track-btn', 'data-focus': `pick:${k}:save`, onclick: e => { e.stopPropagation(); pick(o, 'save'); } }, 'Save trip'),
            h('span', { class: 'chev' }, '▴')));
      }
      return card;
    };
    const plan = p.plan;
    const optionList = !plan ? []
      : plan.loading ? [waitLine('Finding ways…', 'muted section')]
        : plan.error ? [h('div', { class: 'msg' }, plan.error)]
          : plan.options.length
            ? [plan.none && h('div', { class: 'msg' }, 'Nothing runs in the next 2 hours.'),
              plan.timedError && h('div', { class: 'msg' }, 'Times unavailable.'),
              h('div', { class: 'muted section' }, plan.options.some(o => o.arrive != null) ? 'Pick one to see its departures or save it' : 'Pick one to save it'),
              h('ul', { class: 'rows', id: 'plan-options' }, ...plan.options.map(o => optionCard(o, plan.local)))]
            : [h('div', { class: 'msg' }, plan.local ? 'No way on the subway with 2 transfers or fewer.' : 'No way with 2 transfers or fewer.')];
    return [head,
      h('div', { class: 'card' },
        field('from', 'From'),
        field('to', 'To')),
      // A point end's walks come with each option. Changing a walk doesn't re-query or redraw.
      (!p.from?.point || !p.to?.point) && group({},
        !p.from?.point && numberRow({ key: 'plan:before', label: 'Walk to first stop', min: 0, max: 60, get: () => p.walkBefore, set: v => { p.walkBefore = v; } }),
        !p.to?.point && numberRow({ key: 'plan:after', label: 'Walk from last stop', min: 0, max: 60, get: () => p.walkAfter, set: v => { p.walkAfter = v; } })),
      ...optionList,
      h('div', { class: 'muted section by-hand' }, 'No good way? ',
        h('button', { type: 'button', class: 'link', onclick: () => addTrip(p.origin) }, 'Build it by hand'))];
  }

  // ---------- trip screen ----------

  async function saveTrip() {
    commitDrafts();
    const pos = editing.idx ?? editing.insertAt;
    if (!editing.form.name.trim()) editing.form.name = `Trip ${pos + 1}`;
    // A new trip gets an id; an edited one keeps its own.
    const id = editing.idx != null ? savedTrips()[editing.idx].id : newTripId(savedTrips().map(t => t.id));
    const trip = { id, ...formToTrip(editing.form) };
    const trips = [...savedTrips()];
    if (editing.idx != null) trips[pos] = trip; else trips.splice(pos, 0, trip);
    const dup = sameLegsAs(trips, trip); // saved all the same, with a note
    const base = saved ?? appFields(saved);
    hideToast(); // an older Undo would be overwritten by what was captured
    busy = true;
    editing.messages = [info('Checking stops…', true)];
    render();
    // Only this trip's stops are checked; the others were checked when saved.
    const errors = await checkAndPersist({ ...base, trips }, [pos]);
    busy = false;
    if (errors.length) {
      // This trip's own messages drop its label; messages about other trips keep theirs.
      const own = `${tripLabel(trips, pos)}: `;
      editing.messages = errs(errors.map(m => (m.startsWith(own) ? m.slice(own.length) : m)));
      return render();
    }
    const { origin, opener } = editing;
    editing = null;
    if (origin === 'main') return onClose({ show: pos, note: dup ? `Trip saved · same legs as '${dup.name}'` : null }); // the main screen shows the new trip
    returnFocus(opener);
    if (dup) listMessages = [...listMessages, info(`Same legs as '${dup.name}'`)];
    render();
  }

  function deleteTrip() {
    commitDrafts();
    const undo = removeTrip(editing.idx);
    editing = null;
    render();
    toast('Trip deleted', 'Undo', undo);
  }

  // Cancel in the editor: edits are discarded, with Undo when there were any.
  function cancelEdit() {
    commitDrafts(); // before comparing
    // With no trips there is no list to go back to (back to the main screen's empty state), nor
    // from a trip planned on the main screen.
    if (!savedTrips().length || editing.origin === 'main') { editing = null; return onClose(); }
    const { idx, insertAt, form, initial, opener, times } = editing;
    const changed = JSON.stringify(form) !== initial;
    editing = null;
    returnFocus(opener);
    render();
    if (changed) {
      toast('Edits discarded', 'Undo', () => {
        go(() => {
          editing = { idx, insertAt, form, initial, opener, times, messages: [], sub: null, legsEdit: false };
          picker = planner = pending = boardingLog = null;
          page = null;
          loadNames();
        });
      });
    }
  }

  // Opens the reversed trip as a new trip after this one. A reversed bus stop is usually not
  // served in the other direction (the stop across the street is), so each stop missing from
  // the new direction's list is replaced by that list's nearest stop.
  async function addReturnTrip() {
    commitDrafts();
    hideToast();
    const ed = editing;
    const { idx, form, suggested } = ed;
    const back = tripToForm(reverseTrip(formToTrip(form)));
    // A name from the stops is suggested again from the reversed (maybe replaced) stops.
    if (!form.name.trim() || form.name === suggested || form.name === stopSuggestion(form)) back.name = '';
    const replaced = [];
    try {
      for (const leg of back.transit) {
        const [fromDoc, toDoc] = await Promise.all([loadStops(leg.route, 1 - leg.direction_id), loadStops(leg.route, leg.direction_id)]);
        const has = id => toDoc.data.some(s => s.id === id || s.relationships?.child_stops?.data?.some(c => c.id === id));
        for (const field of ['stop', 'alight']) {
          if (has(leg[field])) continue;
          const original = fromDoc.data.find(s => s.id === leg[field]);
          const near = original && nearestStop(toDoc.data, original.attributes.latitude, original.attributes.longitude);
          if (near) {
            replaced.push(`${stopName(leg.route, 1 - leg.direction_id, leg[field])} → ${near.attributes.name}`);
            leg[field] = near.id;
          }
        }
      }
    } catch { /* offline: keep the reversed ids; Save's stop check reports them */ }
    // Left, or busy with something else, while the stops loaded: the request is dropped.
    if (closed || editing !== ed || picker || busy) return;
    commitDrafts(); // typed meanwhile: into the old form, not the new screen
    editing = {
      idx: null, insertAt: idx + 1, form: back, initial: null, sub: null, legsEdit: false, // a generated draft: Cancel offers Undo
      opener: ed.opener,
      messages: [info(`Return trip for "${form.name}".` +
        (replaced.length ? ` Matched stops across the street: ${replaced.join('; ')}.` : '') + ' Review it, then Save.')],
    };
    shown = null; // a different trip: start at the top
    loadNames();
    render();
  }

  // The name suggested from the stops: first board stop → last drop-off ('' without legs).
  function stopSuggestion(t) {
    const first = t.transit[0], last = t.transit.at(-1);
    return first ? `${stopName(first.route, first.direction_id, first.stop)} → ${stopName(last.route, last.direction_id, last.alight)}` : '';
  }

  function legSummary(l) {
    return [
      h('b', { class: 'leg-name' }, ...routeTag(l), ` toward ${destination(l.route, l.direction_id)}`), ' ',
      h('span', { class: 'muted' }, stopName(l.route, l.direction_id, l.stop)), ' ',
      h('span', { class: 'muted' }, `to ${stopName(l.route, l.direction_id, l.alight)}`),
    ];
  }

  // Choosing "near" asks for location now (the iOS prompt), not later on the main screen.
  function askLocation() {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(() => {}, err => {
      if (err.code !== err.PERMISSION_DENIED || !editing) return;
      editing.messages = errs(['Location is off for this app; this trip will only show when chosen or last used.']);
      render();
    }, { maximumAge: 5 * 60_000, timeout: 10_000 });
  }

  // Removes leg j of the trip being edited (from its "Change leg" screen or edit mode), with Undo.
  // Undo puts that leg (and its timing pin) back and keeps edits made since.
  function removeLeg(j) {
    commitDrafts();
    const ed = editing, t = ed.form;
    const leg = t.transit[j];
    const pinned = t.timingLeg === j;
    const choice = ed.timingChoices;
    if (pinned) t.timingLeg = null; else if (t.timingLeg > j) t.timingLeg--;
    t.transit.splice(j, 1);
    if (!picker) focusNext = t.transit.length ? 'edit:legs' : 'add-leg';
    picker = null;
    if (!t.transit.length) ed.legsEdit = false;
    render();
    toast('Leg removed', 'Undo', () => {
      if (editing !== ed) return;
      commitDrafts();
      const i = Math.min(j, t.transit.length);
      if (Number.isInteger(t.timingLeg) && t.timingLeg >= i) t.timingLeg++;
      t.transit.splice(i, 0, leg);
      if (pinned && ed.timingChoices === choice) t.timingLeg = i; // unless chosen since
      render();
    });
  }

  // The leg whose departure sets the leave-by when none is pinned: the one the app uses now.
  const automaticLeg = () => {
    const current = editing.idx != null ? timingFor(editing.idx) : null;
    return current != null ? editing.form.transit[current] : null;
  };
  const openSub = sub => go(() => { editing.sub = sub; });
  const editorMessages = () => editing.messages.map(message);

  // The route group: the walk, each leg (with its route checkmarks) and transfer, the walk.
  function routeRows(t) {
    const edit = editing.legsEdit;
    const walk = (key, label, field) => numberRow({ key, label, min: 0, max: 120, get: () => t[field], set: v => { t[field] = v; } });
    // Moving or removing legs keeps a pinned timing leg on the same leg (or unpins it).
    const moveLeg = (j, delta) => {
      const k = j + delta;
      if (k < 0 || k >= t.transit.length) return;
      commitDrafts();
      if (t.timingLeg === j) t.timingLeg = k; else if (t.timingLeg === k) t.timingLeg = j;
      moveItem(t.transit, j, delta);
      focusNext = `leg:${k}:${delta < 0 ? 'up' : 'down'}`;
      render();
    };
    const legRow = (l, j) => {
      const text = h('div', { class: 'leg-text' }, legSummary(l));
      if (!edit) {
        // Named with its visible text in order ("Change leg 1, Bus 132 toward …").
        return h('div', { class: 'leg-row group-row' },
          h('button', { type: 'button', class: 'item leg-item', 'data-focus': `leg:${j}:open`, 'aria-label': `Change leg ${j + 1}, ${text.textContent}`, onclick: () => openPicker(j) }, text, chevron()));
      }
      const arrow = (delta, way, glyph, end) => h('button', {
        type: 'button', 'aria-label': `Move leg ${j + 1} ${way}`, 'data-focus': `leg:${j}:${way}`,
        'aria-disabled': String(end), onclick: () => { if (!end) moveLeg(j, delta); },
      }, glyph);
      return h('div', { class: 'leg-row group-row' },
        h('div', { class: 'leg-item' }, text),
        arrow(-1, 'up', '↑', j === 0),
        arrow(1, 'down', '↓', j === t.transit.length - 1),
        h('button', { type: 'button', class: 'danger', 'aria-label': `Remove leg ${j + 1}`, 'data-focus': `leg:${j}:delete`, onclick: () => removeLeg(j) }, trashIcon()));
    };
    // A leg on several routes: each can be dropped (one always stays).
    const routeChecks = (l, j) => l.also?.length > 0 && h('div', { class: 'leg-routes' }, ...legRoutes(l).map(r => checkRow({
      label: shortName(r), lead: dot(routeById(r)?.attributes?.color), checked: true, ariaLabel: `Take ${shortName(r)}`, focus: `route:${j}:${r}`,
      onchange: () => {
        Object.assign(l, trimRoutes(l, legRoutes(l).filter(x => x !== r)));
        if (!l.also.length) delete l.also;
        render();
      },
    })));
    const addLeg = cls => h('button', { type: 'button', class: cls, 'data-focus': 'add-leg', onclick: () => openPicker(null) }, '+ Add transit leg');
    return group({ class: 'route' },
      walk('walkBefore', 'Walk to first stop', 'walkBefore'),
      ...t.transit.flatMap((l, j) => [
        j > 0 && numberRow({ key: `transfer:${j}`, label: 'Transfer', name: `Transfer to leg ${j + 1}`, min: 0, max: 120, get: () => l.transferBefore, set: v => { l.transferBefore = v; } }),
        legRow(l, j),
        routeChecks(l, j),
      ]),
      !t.transit.length && h('div', { class: 'legs-empty' }, 'No legs yet. Add the bus or train you take first.', addLeg('primary add')),
      walk('walkAfter', 'Walk from last stop', 'walkAfter'),
      t.transit.length > 0 && addLeg('group-row add accent'));
  }

  function tripScreen() {
    const t = editing.form;
    // Name from the stops ("Wyoming Ave @ Fellsway E → State") until one is typed.
    const suggestion = stopSuggestion(t);
    if (!t.name || t.name === editing.suggested) { t.name = suggestion; editing.suggested = suggestion; }
    const isSaved = editing.idx != null;
    const pinned = Number.isInteger(t.timingLeg) ? t.transit[t.timingLeg] : null;
    const options = [
      navRow({ id: 'trip-when', label: 'When to show', value: t.near ? 'Near first stop' : windowLabel(t.window), onclick: () => openSub('when') }),
      t.transit.length > 1 && navRow({ id: 'trip-timing', label: 'Leave-by based on', value: pinned ? shortName(pinned.route) : 'Automatic', onclick: () => openSub('timing') }),
      // Auto-bell (where the bell can notify).
      autoBell && navRow({ id: 'trip-autobell', label: 'Auto-bell', value: autoBellSummary(t.autoBell), onclick: () => openSub('autobell') }),
    ];
    return [
      h('div', { class: 'setup-head' },
        h('button', { type: 'button', 'data-focus': 'cancel', onclick: cancelEdit }, 'Cancel'),
        h('b', {}, isSaved ? 'Edit trip' : 'New trip'),
        h('button', { type: 'button', class: 'primary', id: 'setup-save', 'data-focus': 'save', disabled: busy || !t.transit.length, onclick: saveTrip }, 'Save')),
      ...editorMessages(),
      groupHead('Name'),
      group({},
        h('div', { class: 'group-row' },
          h('input', { type: 'text', class: 'trip-name', 'aria-label': 'Trip name', 'data-focus': 'trip-name', value: t.name, placeholder: 'Name (suggested from your stops)', oninput: e => { t.name = e.target.value; } }))),
      groupHead('Route', t.transit.length > 0 && editToggle('legs', editing.legsEdit, () => go(() => { editing.legsEdit = !editing.legsEdit; }))),
      routeRows(t),
      t.transit.length > 0 && routeMap?.(t.transit.map(l => ({ ...l, color: l.color ?? routeById(l.route)?.attributes?.color ?? null })), { static: true }, 'editor'),
      groupHead('Options'),
      group({}, ...options),
      isSaved && group({ class: 'trip-actions' },
        t.transit.length > 0 && h('button', { type: 'button', class: 'group-row add accent', 'data-focus': 'return', onclick: addReturnTrip }, 'Add return trip'),
        h('button', { type: 'button', class: 'group-row danger', 'data-focus': 'delete', onclick: deleteTrip }, 'Delete trip')),
    ];
  }

  // The editor's sub-screens change the form only: Save stores it, Cancel discards it.
  const editorHead = title => subHead(title, () => { returnFocus(`trip-${editing.sub}`); editing.sub = null; });

  function whenScreen() {
    const t = editing.form;
    const mode = t.window ? 'window' : t.near ? 'near' : 'never';
    const setMode = m => {
      if (t.window) editing.times = t.window; // picked again, the same times
      t.window = m === 'window' ? (editing.times ?? { from: '06:00', to: '12:00' }) : null;
      t.near = m === 'near';
      if (t.near) askLocation();
      render();
    };
    const windowTime = (key, label) => timeRow(label, `time:${key}`,
      () => (t.window?.[key] === '24:00' ? '00:00' : (t.window?.[key] ?? '')),
      v => { t.window = { ...t.window, [key]: v }; });
    return [
      editorHead('When to show'),
      ...editorMessages(),
      group({}, ...[['window', 'During a time window'], ['near', "When I'm near its first stop"], ['never', 'Never (only when chosen)']]
        .map(([m, label]) => checkRow({ type: 'radio', name: 'when', label, checked: mode === m, focus: `when:${m}`, onchange: () => setMode(m) }))),
      mode === 'window' && group({}, windowTime('from', 'From'), windowTime('to', 'Until')),
    ];
  }

  function timingScreen() {
    const t = editing.form;
    const auto = automaticLeg();
    const row = (value, label, lead) => checkRow({
      type: 'radio', name: 'timing', label, lead, checked: (t.timingLeg ?? null) === value, focus: `timing:${value ?? 'auto'}`,
      onchange: () => { t.timingLeg = value; editing.timingChoices = (editing.timingChoices ?? 0) + 1; render(); },
    });
    return [
      editorHead('Leave-by based on'),
      group({},
        row(null, `Automatic${auto ? ` (currently ${shortName(auto.route)})` : ''}`),
        ...t.transit.map((l, j) => row(j, shortName(l.route), dot(routeById(l.route)?.attributes?.color ?? l.color)))),
    ];
  }

  function autoBellScreen() {
    const ab = (editing.form.autoBell ??= { days: [], arriveBy: '' });
    return [
      editorHead('Auto-bell'),
      group({ class: 'auto-bell' }, ...AUTO_BELL_DAYS.map(d => checkRow({
        label: dayName(d), checked: ab.days.includes(d), focus: `day:${d}`,
        onchange: () => {
          ab.days = ab.days.includes(d) ? ab.days.filter(x => x !== d) : [...ab.days, d];
          if (ab.days.length && !ab.arriveBy) ab.arriveBy = '09:00';
          render();
        },
      }))),
      group({}, timeRow('Arrive by', 'time:arrive', () => ab.arriveBy, v => { ab.arriveBy = v; })),
      h('div', { class: 'muted group-note' }, 'Bells the last ride that gets you there by then, an hour before you need to leave. No days: off.'),
    ];
  }

  // ---------- picker ----------

  // One search for stations and routes. A later leg whose previous one ended at a rail station
  // opens straight on the drop-off list from that station ("Change" leads to the search).
  function openPicker(legIdx) {
    commitDrafts();
    hideToast(); // a pending Undo would shift the legs being changed
    picker = { legIdx, step: 'search', query: '' };
    loadRoutes().then(r => { routes = r; render(); }).catch(e => { if (picker) picker.error = e.message || String(e); render(); });
    const prev = legIdx == null ? editing.form.transit.at(-1) : null;
    // The line just ridden is left out of the lists until "Show …" or a search.
    if (prev) picker.arrived = legRoutes(prev);
    const opened = picker;
    loadRailNetwork().then(net => {
      const st = prev && networkStation(net, prev.alight);
      // Only if another line leaves from there (at Oak Grove after the Orange Line, the nearby
      // stations and routes instead: the buses).
      const other = st && withoutArrived(reachableFrom(net, st.id), picker.arrived).shown.length > 0;
      if (other && picker === opened && !picker.query) picker = { ...picker, step: 'to', from: st.id, dropOff: st.id };
      if (picker) render();
    }, () => {});
    if (prev) {
      picker.nearLoading = true;
      const done = near => { if (picker && picker.legIdx == null) { picker.near = near; picker.nearLoading = false; render(); } };
      loadNearby(prev).then(done, () => done(null));
    }
    render();
  }

  // Routes serving stops within NEARBY_RADIUS of the previous leg's drop-off stop. Uses the stop's
  // location (a street bus stop has no parent station linking it to the nearby subway station).
  async function loadNearby(prev) {
    const doc = await loadStops(prev.route, prev.direction_id);
    const stop = doc.data.find(s => s.id === prev.alight || s.relationships?.child_stops?.data?.some(c => c.id === prev.alight));
    const { latitude: lat, longitude: lon, name } = stop?.attributes ?? {};
    if (lat == null || lon == null) return null;
    const nearby = await api('/stops', {
      'filter[latitude]': lat, 'filter[longitude]': lon, 'filter[radius]': NEARBY_RADIUS,
      'filter[route_type]': '0,1,2,3', 'fields[stop]': 'name',
    });
    if (!nearby.data.length) return null;
    const served = await api('/routes', {
      'filter[stop]': nearby.data.map(s => s.id).join(','), 'filter[type]': '0,1,2,3', 'fields[route]': 'short_name',
    });
    return { name, lat, lon, routeIds: served.data.map(r => r.id).filter(id => !EXCLUDED_ROUTES.has(id)) };
  }

  // "Show nearby" (first leg): the routes at stops within NEARBY_ME_METERS of `here`, with each
  // route's distance from the next hour's schedules at those stops (none if that fails). The
  // push server's digest (`nearby`) first; on any failure, the 3 MBTA requests from here.
  async function loadNearMe(here) {
    if (nearby) {
      try {
        const { routes: found } = await nearby(here);
        return { here, routeIds: found.map(r => r.id), dist: new Map(found.filter(r => r.meters != null).map(r => [r.id, r.meters])) };
      } catch { /* the MBTA directly */ }
    }
    const stops = await api('/stops', {
      'filter[latitude]': here.lat, 'filter[longitude]': here.lon, 'filter[radius]': NEARBY_ME_DEGREES,
      'filter[route_type]': '0,1,2,3', 'fields[stop]': 'name,latitude,longitude',
    });
    if (!stops.data.length) return { here, routeIds: [], dist: new Map() };
    const ids = stops.data.map(s => s.id).join(',');
    const served = await api('/routes', { 'filter[stop]': ids, 'filter[type]': '0,1,2,3', 'fields[route]': 'short_name' });
    served.data = served.data.filter(r => !EXCLUDED_ROUTES.has(r.id));
    let dist = new Map();
    try {
      const w = scheduleWindow(Date.now(), 0, 60);
      const sched = await api('/schedules', {
        'filter[stop]': ids, 'filter[date]': w.date, 'filter[min_time]': w.minTime, 'filter[max_time]': w.maxTime,
        'fields[schedule]': 'stop_sequence',
      });
      dist = routeDistances(stops.data, sched.data, here);
    } catch { /* routes without distances */ }
    return { here, routeIds: served.data.map(r => r.id), dist };
  }

  // Asks for the position (the permission prompt on first use), then loads what is near it.
  function showNearMe() {
    picker = { ...picker, meLoading: true, meError: null };
    render();
    const fail = msg => { if (picker) { picker = { ...picker, meLoading: false, meError: msg }; render(); } };
    if (!navigator.geolocation) return fail("Couldn't get your location.");
    const opened = picker;
    navigator.geolocation.getCurrentPosition(pos => {
      loadNearMe({ lat: pos.coords.latitude, lon: pos.coords.longitude }).then(me => {
        if (picker?.legIdx !== opened.legIdx || picker.step !== 'search') return;
        picker = { ...picker, me, here: me.here, meLoading: false };
        render();
      }, e => fail(e.message || String(e)));
    }, err => fail(err.code === err.PERMISSION_DENIED ? 'Location is off for this app.' : "Couldn't get your location."),
    { maximumAge: 60_000, timeout: 10_000 });
  }

  // A route is chosen: load both directions' stops. For a new leg, board at the stop nearest
  // the previous drop-off (skipping to the drop-off step); Back still leads to the board list.
  async function chooseRoute(route) {
    picker = { ...picker, route, step: 'board', query: '', loading: true, alight: null };
    render();
    try {
      const docs = await Promise.all([0, 1].map(d => loadStops(route.id, d)));
      const near = picker.near && nearestStop(docs.flatMap(d => d.data), picker.near.lat, picker.near.lon);
      if (near && alightGroups(...docs, near.id).length) picker = { ...picker, board: near.id, step: 'alight' };
    } catch (e) { picker.error = e.message || String(e); }
    picker.loading = false;
    render();
  }

  // Other routes that also go from the board stop to the drop-off in this direction (the Green
  // Line branches between Government Center and Park Street): routes at both stops, whose stop
  // list has them in order. 2 requests plus one per candidate (cached per route/direction).
  async function findAlso(route, direction, board, alight) {
    const at = id => api('/routes', { 'filter[stop]': id, 'filter[type]': '0,1,2,3', 'fields[route]': 'short_name' })
      .then(doc => new Set(doc.data.map(r => r.id).filter(id => !EXCLUDED_ROUTES.has(id))));
    const [a, b] = await Promise.all([at(board), at(alight)]);
    const candidates = [...a].filter(id => id !== route && b.has(id));
    const ok = await Promise.all(candidates.map(id => loadStops(id, direction).then(doc => servesInOrder(doc, board, alight), () => false)));
    return candidates.filter((_, i) => ok[i]);
  }

  // The drop-off is chosen: offer the other routes for the same ride, if any, else finish.
  async function chooseAlight(alight, direction) {
    picker = { ...picker, alight, direction, loading: true };
    render();
    let also = [];
    try { also = await findAlso(picker.route.id, direction, picker.board, alight); } catch { /* offline: just this route */ }
    if (picker?.alight !== alight) return; // Back while checking
    if (!also.length) { finishLeg(alight, direction); return; }
    picker = { ...picker, step: 'also', also: also.map(route => ({ route, checked: true })), loading: false, query: '' };
    render();
  }

  // Station-first: from the picked station to `toId`, on every line that makes the ride.
  function chooseTo(toId, routes = null) {
    const leg = legBetween(railNet, picker.from, toId, routes);
    if (!leg) return;
    picker = { ...picker, route: { id: leg.route }, board: picker.from, also: leg.also.map(route => ({ route, checked: true })) };
    finishLeg(toId, leg.direction);
  }

  function finishLeg(alight, direction) {
    const trip = editing.form;
    const also = (picker.also ?? []).filter(a => a.checked).map(a => a.route);
    const leg = { route: picker.route.id, direction_id: direction, stop: picker.board, alight, ...(also.length && { also }), transferBefore: 0 };
    if (picker.legIdx == null) {
      const prev = trip.transit[trip.transit.length - 1];
      if (prev) {
        const parents = parentMap(stopDocs.get(stopsKey(prev.route, prev.direction_id)), stopDocs.get(stopsKey(leg.route, leg.direction_id)));
        for (const [child, parent] of Object.entries(railNet?.parents ?? {})) if (!parents.has(child)) parents.set(child, parent);
        leg.transferBefore = defaultTransferMinutes(prev.alight, leg.stop, parents);
      }
      trip.transit.push(leg);
    } else {
      leg.transferBefore = trip.transit[picker.legIdx].transferBefore;
      trip.transit[picker.legIdx] = leg;
    }
    picker = null;
    render();
  }

  // Dot-labels for rail lines ("● Orange", "● Green B/C/D/E").
  const lineTags = list => list.flatMap(c => [' ', h('span', { class: 'tag conn' }, dot(c.color), c.label)]);
  // A list button with its distance at the right ("120 m"), read after the name.
  const withDist = (button, span) => {
    button.replaceChildren(h('span', { class: 'main' }, ...button.childNodes), span);
    button.classList.add('has-dist');
    return button;
  };
  const stationLines = (id, exclude = []) => lineTags(railConnections({ id }, railStops, exclude));

  // Auto-route's Places (addresses and named places, through the T-Minus server): searched once
  // the query has PLACE_MIN_CHARS and typing pauses PLACE_DEBOUNCE_MS; the list redraws when they
  // arrive. Rows for the Places section, or null (not in plan mode, or too short).
  let pickerListEl = null;
  let placeTimer = null;
  function placesFor(raw) {
    const q = raw.trim().replace(/\s+/g, ' ');
    if (!picker.planField || !planApi || q.length < PLACE_MIN_CHARS) return null;
    const heading = h('div', { class: 'muted section-head' }, 'Places');
    const got = picker.places;
    if (got?.q !== q) {
      // A token, not the picker object: picker updates copy it.
      const token = {};
      picker.places = { q, loading: true, token };
      clearTimeout(placeTimer);
      placeTimer = setTimeout(() => {
        planApi('/places', { q }).then(r => ({ q, list: r.places }), () => ({ q, error: true })).then(res => {
          if (picker?.places?.token !== token) return;
          picker.places = res;
          if (picker.query.trim().replace(/\s+/g, ' ') === q) pickerListEl?.replaceChildren(...pickerList());
        });
      }, PLACE_DEBOUNCE_MS);
      return [heading, waitLine('Searching places…')];
    }
    if (got.loading) return [heading, waitLine('Searching places…')];
    if (got.error) return [heading, h('div', { class: 'muted' }, 'Place search is unavailable right now.')];
    if (!got.list.length) return [heading, h('div', { class: 'muted' }, 'No places found.')];
    return [heading, ...got.list.map(pl => h('button', { type: 'button', class: 'item place', onclick: () => pickPlace(pointPlace(pl.lat, pl.lon, pl.name, pl.detail)) },
      h('b', {}, pl.name), pl.detail && h('span', { class: 'muted' }, ` · ${pl.detail}`)))];
  }

  // Auto-route's "Current location": the phone's position as From or To.
  function useMyLocation() {
    picker = { ...picker, hereLoading: true, hereError: null };
    render();
    const opened = picker;
    const fail = msg => { if (picker === opened) { picker = { ...picker, hereLoading: false, hereError: msg }; render(); } };
    if (!navigator.geolocation) return fail("Couldn't get your location.");
    navigator.geolocation.getCurrentPosition(pos => {
      if (picker !== opened) return;
      const round = x => Number(x.toFixed(5));
      pickPlace({ ...pointPlace(round(pos.coords.latitude), round(pos.coords.longitude), 'Current location', null), current: true });
    }, err => fail(err.code === err.PERMISSION_DENIED ? 'Location is off for this app.' : "Couldn't get your location."),
    { maximumAge: 60_000, timeout: 10_000 });
  }

  function pickerList() {
    const q = picker.query;
    const heading = text => h('div', { class: 'muted section-head' }, text);
    if (picker.step === 'search') {
      if (!routes) return [picker.error ? h('div', { class: 'muted' }, picker.error) : waitLine('Loading routes…')];
      const found = searchRoutes(routes, q);
      const routeButton = r => h('button', { type: 'button', class: 'item', onclick: () => chooseRoute(r) }, dot(r.attributes.color), h('b', {}, shortRouteLabel(r)), routeEnds(r) && h('span', { class: 'muted' }, ` ${routeEnds(r)}`));
      const stationButton = st => h('button', { type: 'button', class: 'item station', onclick: () => {
        if (picker.planField) return pickPlace(stationPlace(st.id));
        picker = { ...picker, step: 'to', from: st.id, query: '' };
        render();
      } }, h('b', {}, st.name), ...stationLines(st.id));
      const showAll = h('button', { type: 'button', class: 'add', onclick: () => { picker.allRoutes = true; render(); } }, 'Show all routes');
      // The first leg of the trip (a new trip's first, or changing leg 1).
      const firstLeg = !!picker.planField || picker.legIdx === 0 || (picker.legIdx == null && !editing.form.transit.length);
      if (q.trim()) {
        const stations = railNet ? searchStations(railNet, q).slice(0, 8) : [];
        const places = placesFor(q);
        return [
          stations.length ? heading('Stations') : null, ...stations.map(stationButton),
          (stations.length || places) && found.length ? heading('Routes') : null,
          ...found.slice(0, ROUTE_LIMIT).map(routeButton),
          found.length > ROUTE_LIMIT ? h('div', { class: 'muted' }, `${found.length - ROUTE_LIMIT} more; refine the search.`) : null,
          ...(places ?? []),
        ].filter(Boolean);
      }
      if (!picker.allRoutes) {
        // A next leg: the stations and routes near the previous drop-off (you transfer there).
        if (picker.nearLoading) return [waitLine('Finding routes nearby…')];
        if (picker.near) {
          const here = { lat: picker.near.lat, lon: picker.near.lon };
          // Not a station whose only lines are the one just ridden (it would list nothing).
          const stations = (railNet?.stations ?? []).filter(st => st.lat != null && distanceMeters(here, st) <= NEARBY_STATION_METERS
            && withoutArrived(reachableFrom(railNet, st.id), picker.arrived).shown.length > 0);
          const nearRoutes = found.filter(r => picker.near.routeIds.includes(r.id) && !picker.arrived?.includes(r.id));
          if (stations.length || nearRoutes.length) {
            return [
              h('div', { class: 'muted' }, `Near ${picker.near.name}`),
              stations.length ? heading('Stations') : null, ...stations.map(stationButton),
              nearRoutes.length ? heading('Routes') : null, ...nearRoutes.map(routeButton),
              showAll,
            ].filter(Boolean);
          }
        } else if (picker.me) {
          // A first leg after "Show nearby": stations, then routes, nearest first.
          const { here, dist } = picker.me;
          const distSpan = m => h('span', { class: 'dist' }, m == null ? '—' : formatDistance(m));
          const stations = byDistance(railNet?.stations ?? [], here, st => st)
            .filter(x => x.meters != null && x.meters <= NEARBY_ME_METERS);
          // A rail line without a scheduled stop nearby in the next hour: its nearest station.
          const railDist = id => stations.find(x => x.item.routes.includes(id))?.meters ?? null;
          const nearRoutes = found.filter(r => picker.me.routeIds.includes(r.id))
            .map((r, i) => ({ r, i, m: dist.get(r.id) ?? railDist(r.id) }))
            .sort((a, b) => (a.m ?? Infinity) - (b.m ?? Infinity) || a.i - b.i);
          return [
            h('div', { class: 'muted' }, `Near you · within ${formatDistance(NEARBY_ME_METERS)}`),
            stations.length ? heading('Stations') : null,
            ...stations.map(x => withDist(stationButton(x.item), distSpan(x.meters))),
            nearRoutes.length ? heading('Routes') : null,
            ...nearRoutes.map(x => withDist(routeButton(x.r), distSpan(x.m))),
            !stations.length && !nearRoutes.length ? h('div', { class: 'muted' }, 'No stops found nearby.') : null,
            showAll,
          ].filter(Boolean);
        } else {
          // A first leg: the rail lines; type to find a station or a bus route. "Show nearby"
          // lists what is around you (location asked on tap, each time).
          const searchesPlaces = picker.planField && planApi;
          return [
            // Auto-route's From or To: plan from (or to) where you are.
            searchesPlaces && h('button', { type: 'button', class: 'item', id: 'plan-here', disabled: !!picker.hereLoading, onclick: useMyLocation },
              h('b', {}, 'Current location'), h('span', { class: 'muted' }, picker.hereLoading ? ' · finding your location…' : ` · plan ${picker.planField} where you are`)),
            picker.hereError ? h('div', { class: 'muted' }, picker.hereError) : null,
            firstLeg ? h('button', { type: 'button', class: 'add', disabled: !!picker.meLoading, onclick: showNearMe },
              picker.meLoading ? 'Finding your location…' : 'Show nearby stops and stations') : null,
            picker.meError ? h('div', { class: 'muted' }, picker.meError) : null,
            h('div', { class: 'muted' }, searchesPlaces ? 'Type a station (e.g. Oak Grove), a route (e.g. 132), an address or a place.' : 'Type a station (e.g. Oak Grove) or a route (e.g. 132).'),
            ...found.filter(r => r.attributes?.type <= 1).map(routeButton), showAll].filter(Boolean);
        }
      }
      return [
        ...found.slice(0, ROUTE_LIMIT).map(routeButton),
        found.length > ROUTE_LIMIT ? h('div', { class: 'muted' }, `${found.length - ROUTE_LIMIT} more; refine the search.`) : null,
      ].filter(Boolean);
    }
    if (picker.step === 'to') {
      // Station-first drop-off: stations reachable without a transfer, per line and direction;
      // on a line with branches, which ones stop ("Green B/C/D", or "Green (any)" for all).
      if (!railNet) return [waitLine('Loading stations…')];
      const all = reachableFrom(railNet, picker.from);
      const { shown, hidden } = q.trim() || picker.showArrived ? { shown: all, hidden: [] } : withoutArrived(all, picker.arrived);
      const label = id => railNet.lines.find(l => l.id === id)?.label ?? id;
      const showArrived = hidden.length ? [h('div', { class: 'muted arrived-note' }, 'Hidden: the line you arrived on.'),
        h('button', { type: 'button', class: 'add', onclick: () => { picker.showArrived = true; render(); } },
          `Show ${lineLabel({ label: commonLabel(hidden.map(g => g.label)) })}`)] : [];
      // A next leg: the buses near the drop-off, one tap away (the "Near …" list).
      const buses = picker.near && picker.from === picker.dropOff && (routes ?? []).some(r => r.attributes?.type === 3 && picker.near.routeIds.includes(r.id) && !picker.arrived?.includes(r.id));
      const fromName = networkStation(railNet, picker.from)?.name ?? picker.from;
      const busesNear = buses ? [h('button', { type: 'button', class: 'add', onclick: () => { picker = { ...picker, step: 'search', query: '' }; render(); } }, `Buses near ${fromName}`)] : [];
      return [...shown.flatMap(g => {
        const found = searchStops(g.stations.map(st => ({ ...st, attributes: { name: st.name } })), q);
        if (!found.length) return [];
        return [h('div', { class: 'muted section-head' }, dot(g.color), `${g.label} toward ${g.toward.join(' / ')}`),
          ...found.map(st => h('button', { type: 'button', class: 'item', onclick: () => chooseTo(st.id, g.routes) },
            st.name,
            g.routes.length > 1 && h('span', { class: 'muted' }, ` · ${st.routes.length < g.routes.length ? commonLabel(st.routes.map(label)) : `${g.label} (any)`}`),
            ...stationLines(st.id, g.routes)))];
      }), ...showArrived, ...busesNear];
    }
    const docs = bothDocs(picker.route.id);
    if (picker.loading && picker.alight) return [waitLine('Checking other routes…')];
    if (picker.loading || !docs[0] || !docs[1]) return [picker.error ? h('div', { class: 'muted' }, picker.error) : waitLine('Loading stops…')];
    const toward = d => `toward ${destination(picker.route.id, d)}`;
    // The board and planner lists tag each stop with its rail lines too (2026-11-08), like the
    // drop-off list (loaded in the background; none if that fails).
    if (!railStops) loadRailNetwork().then(() => { if (['board', 'alight'].includes(picker?.step)) render(); }, () => {});
    if (picker.step === 'board') {
      // Stops served both ways first, then each direction's own (the two sides of a street).
      if (picker.planField) return planStopRows(docs);
      const { both, only } = boardGroups(...docs);
      // Tags from the whole list, so they don't move while searching.
      const conn = groupConnections({ both, only }, railStops, [picker.route.id]);
      const pick = s => h('button', { type: 'button', class: 'item', onclick: () => {
        picker = { ...picker, board: s.id, step: 'alight', query: '' };
        render();
      } }, s.attributes?.name ?? s.id, ...lineTags(conn.get(s.id) ?? []));
      const sections = [{ head: null, stops: searchStops(both, q) },
        ...only.map((list, d) => ({ head: heading(toward(d)), stops: searchStops(list, q) }))].filter(s => s.stops.length);
      const here = picker.here;
      if (!here) return sections.flatMap(s => [s.head, ...s.stops.map(pick)].filter(Boolean));
      // After "Show nearby": nearest first, with distances; the section with the nearest stop
      // comes first (at a terminal, the stop you'd board is often one direction's own).
      const ranked = sections.map(s => ({ ...s, near: byDistance(s.stops, here, st => ({ lat: st.attributes?.latitude, lon: st.attributes?.longitude })) }))
        .sort((a, b) => (a.near[0].meters ?? Infinity) - (b.near[0].meters ?? Infinity));
      return ranked.flatMap((s, i) => [
        // The both-ways section has no heading; moved below another, it gets one.
        s.head ?? (i > 0 ? heading('Both directions') : null),
        ...s.near.map(x => withDist(pick(x.item), h('span', { class: 'dist' }, x.meters == null ? '—' : formatDistance(x.meters))))].filter(Boolean));
    }
    // Drop-off: the stops after the board stop, per direction it serves (one at the end of a
    // line), each with the rail lines there (loaded in the background; none if that fails).
    // A rail route's per-direction stop list merges its branches: keep only the stations the
    // network says are reachable from the board stop on this route (no Ashmont → Quincy).
    const onNetwork = railNet?.lines.some(l => l.id === picker.route.id);
    const reach = d => new Set(reachableFrom(railNet, picker.board).filter(g => g.direction === d)
      .flatMap(g => g.stations.filter(st => st.routes.includes(picker.route.id)).map(st => st.id)));
    return alightGroups(...docs, picker.board).flatMap(g => {
      const ok = onNetwork ? reach(g.direction) : null;
      const stops = ok ? g.stops.filter(s => ok.has(s.id)) : g.stops;
      // Tags from the whole direction list, so they don't move while searching.
      const conn = stopConnections(stops, railStops, [picker.route.id]);
      const found = searchStops(stops, q);
      return found.length ? [heading(toward(g.direction)), ...found.map(s => h('button', { type: 'button', class: 'item', onclick: () => chooseAlight(s.id, g.direction) },
        s.attributes?.name ?? s.id, ...lineTags(conn.get(s.id) ?? [])))] : [];
    });
  }

  // Auto-route's stop list for a route: the two sides of a street as one row (stopPairs; the
  // planner picks the side), "toward … only" for a stop without a partner. From lists stops you
  // can board, To those you can get off at. After "Show nearby", nearest first.
  function planStopRows(docs) {
    const r = picker.route;
    const groups = picker.planField === 'to' ? dropOffGroups(...docs) : boardGroups(...docs);
    const all = [...groups.both, ...groups.only.flat()];
    const byId = new Map(all.map(s => [s.id, s]));
    const conn = groupConnections(groups, railStops, [r.id]);
    const q = picker.query.trim().toLowerCase();
    let rows = stopPairs(groups).filter(row => !q || (row.names ?? [row.name]).some(n => n.toLowerCase().includes(q)));
    const here = picker.here;
    const meters = row => (here ? Math.min(...row.ids.map(id => { const a = byId.get(id)?.attributes ?? {}; return Number.isFinite(a.latitude) ? distanceMeters(here, { lat: a.latitude, lon: a.longitude }) : Infinity; })) : null);
    if (here) rows = rows.map(row => ({ ...row, m: meters(row) })).sort((a, b) => a.m - b.m);
    return rows.map(row => {
      const note = row.both ? ' · both sides' : row.toward != null ? ` · toward ${destination(r.id, row.toward)} only` : '';
      const b = h('button', { type: 'button', class: 'item', onclick: () => pickPlace({ id: row.ids.join(','), name: row.name, routes: [{ id: r.id, label: shortRouteLabel(r), color: r.attributes?.color }] }) },
        row.name, note && h('span', { class: 'muted' }, note), ...lineTags(rowConnections(conn, row.ids)));
      return here && Number.isFinite(row.m) ? withDist(b, h('span', { class: 'dist' }, formatDistance(row.m))) : b;
    });
  }

  function pickerScreen() {
    const plan = { from: { search: 'From', board: 'From: where do you board?' }, to: { search: 'To', board: 'To: where do you get off?' } }[picker.planField];
    const titles = { search: picker.legIdx == null ? 'Add a leg' : 'Change leg', to: 'Where do you get off?', board: 'Where do you board?', alight: 'Where do you get off?', also: 'Also take', ...plan };
    const back = () => {
      const prev = { search: null, to: 'search', board: 'search', alight: 'board', also: 'alight' }[picker.step];
      // The nearby list goes back to the plain first-leg list.
      if (picker.step === 'search' && picker.me && !picker.allRoutes) picker = { ...picker, me: null, here: null, query: '' };
      else if (prev) { picker = { ...picker, step: prev, query: '' }; } else {
        const { planField, legIdx } = picker;
        returnFocus(planField ? `plan-${planField}` : legIdx == null ? 'add-leg' : `leg:${legIdx}:open`);
        picker = null;
      }
      render();
    };
    const head = h('div', { class: 'setup-head' },
      h('button', { type: 'button', onclick: back }, 'Back'), h('b', {}, titles[picker.step]), h('span'));
    const fromStation = picker.step === 'to' && (networkStation(railNet, picker.from)?.name ?? picker.from);
    const context = picker.step === 'to' ? h('div', { class: 'muted' }, `From ${fromStation} · `,
      h('button', { type: 'button', class: 'link', onclick: () => { picker = { ...picker, step: 'search', query: '' }; render(); } }, 'Change'))
      : picker.step !== 'search' && picker.route && h('div', { class: 'muted' },
      [routeLabel(picker.route), picker.board && `from ${stopName(picker.route.id, null, picker.board)}`,
        picker.step === 'also' && `to ${stopName(picker.route.id, picker.direction, picker.alight)}`].filter(Boolean).join(' · '));
    if (picker.step === 'also') {
      return [h('div', { class: 'picker-top' }, head, context),
        h('div', { class: 'muted' }, 'These also make this ride. Any checked route counts.'),
        h('div', { class: 'list' }, ...picker.also.map(a => h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: a.checked, onchange: e => { a.checked = e.target.checked; } }),
          dot(routeById(a.route)?.attributes?.color), shortName(a.route)))),
        h('button', { type: 'button', class: 'primary add', onclick: () => finishLeg(picker.alight, picker.direction) }, 'Done')];
    }
    const list = h('div', { class: 'list' }, pickerList());
    const search = h('input', {
      type: 'search', id: 'picker-search',
      placeholder: picker.step === 'search' ? (picker.planField && planApi ? 'Search stations, routes, places' : 'Search stations or routes') : picker.step === 'to' ? 'Search stations' : 'Search stops',
      value: picker.query, oninput: e => { picker.query = e.target.value; list.replaceChildren(...pickerList()); },
    });
    pickerListEl = list;
    // Header, context and search stay at the top while the list scrolls under them (and iOS's
    // scroll for the keyboard can't slide the search under the header).
    // Changing an existing leg: removing it lives here, as "Delete trip" lives in the trip editor.
    const remove = picker.legIdx != null && (picker.step === 'search' || picker.step === 'to')
      && h('button', { type: 'button', class: 'danger add', onclick: () => removeLeg(picker.legIdx) }, 'Remove leg');
    return [h('div', { class: 'picker-top' }, head, context, search), list, remove];
  }

  // The list, a trip and Developer keep their scroll position while something they opened is up;
  // everything else (and each picker step) starts at the top.
  let shown = null;
  const scrollY = { list: 0, trip: 0, 'page:developer': 0 };
  const screenName = () => (picker ? `picker:${picker.step}` : editing ? (editing.sub ? `trip:${editing.sub}` : 'trip')
    : planner ? 'plan' : pending ? 'pending' : boardingLog ? 'boarding-log' : page ? `page:${page}` : 'list');
  const screenContent = () => (picker ? pickerScreen()
    : editing ? ({ when: whenScreen, timing: timingScreen, autobell: autoBellScreen }[editing.sub] ?? tripScreen)()
      : planner ? plannerScreen() : pending ? pendingScreen() : boardingLog ? boardingLogScreen()
        : ({ ride: rideScreen, permissions: permissionsScreen, data: dataScreen, developer: developerScreen }[page] ?? listScreen)());
  function render() {
    if (closed) return;
    const screen = screenName();
    const same = screen === shown;
    if (!same) {
      if (shown in scrollY) scrollY[shown] = window.scrollY;
      // Edit mode and Data's box end with their screen.
      if (shown === 'list') tripsEdit = false;
      if (shown === 'trip' && editing) editing.legsEdit = false;
      if (shown === 'page:data') { ioArea = null; dataMessages = []; }
    }
    // Focus survives the redraw: the same control (by data-focus), with its text selection.
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focusNext ?? (same && !picker ? active?.dataset.focus : null);
    const selection = !focusNext && focusKey && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    const quiet = focusNext ? quietNext : !!focusKey && active.hasAttribute('data-quiet');
    focusNext = null;
    quietNext = false;
    rendering = true;
    try {
      root.replaceChildren(...screenContent().flat(2).filter(Boolean));
      // While stops are checked, nothing on the editor or Data can change what was captured.
      if (busy && (editing || page === 'data')) for (const el of root.querySelectorAll('button, input, textarea')) el.disabled = true;
      const target = focusKey ? focusEl(focusKey) : null;
      if (target) {
        if (quiet) {
          target.setAttribute('data-quiet', '');
          target.addEventListener('blur', () => target.removeAttribute('data-quiet'), { once: true });
        }
        target.focus({ preventScroll: true });
        target.sync?.();
        if (selection) target.setSelectionRange(...selection);
      }
    } finally {
      rendering = false;
    }
    if (!same) {
      const restore = screen === 'list' || (screen === 'trip' && /^(picker|trip):/.test(shown ?? ''))
        || (screen === 'page:developer' && (shown === 'pending' || shown === 'boarding-log'));
      window.scrollTo(0, restore ? scrollY[screen] : 0);
    }
    shown = screen;
    if (picker && picker.step !== 'also') root.querySelector('#picker-search')?.focus({ preventScroll: true });
  }

  // Put away or closed with a field still focused: what was typed is kept.
  const onHide = () => { if (document.visibilityState === 'hidden') commitDrafts(); };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', commitDrafts);
  root.addEventListener('click', onClick, true);

  root.hidden = false;
  loadNames();
  render();
  permissions?.get().then(p => { perms = p; render(); }, () => {});
  // Closing drops the planner and the pending list, and stops rendering, so a late answer never
  // redraws over the next setup view (they share `root`).
  return {
    close() {
      closed = true;
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', commitDrafts);
      root.removeEventListener('click', onClick, true);
      drafts.clear();
      planner = null; pending = null; boardingLog = null; permissions = null; loadBoardingLog = null; root.hidden = true; root.replaceChildren();
    },
    // Back in the app (e.g. from iOS Settings): the new states.
    refreshPermissions(p) { if (permissions && p) { perms = p; render(); } },
  };
}
