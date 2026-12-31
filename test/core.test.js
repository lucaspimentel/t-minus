import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateConfig, TRIP_ID_RE, newTripId, withTripIds, withoutTripIds, tripIndex, reminderKeyOf, reminderRef, tripReminders, staleServerEntries, legsKey, sameLegsAs, setupSavePlan, tripShape, scheduleWindow, mergeTrips, legVehicles, averageHeadway, pickTimingLeg,
  tripRows, rememberLive, withRemembered, liveKey, storeLive, loadLive, nextPush, rowState, targetRow, timelineSteps, stopNames, startEnRoute, tripStarted, pinTarget, isSubwayRoute, predictionsFirst, tripVehicles, subwayHeadway, legTime, sourceText, unpinTarget, advanceEnRoute, answerBoarding, askAnswerMatches, migrateEnRoute, askActivityState, boardingQuestion, enRouteActive, enRouteStatus, trackLegs, ridePhase, canUndoBoarding, legBoardedAt, replanFrom, rideHeadline, rideStops, getOffText, shownStops, transferOutlook, outlookText, otherVehicles, connectionChoices, vehicleNoun, previousRides, switchLeg, rideAlertStep, rideAlertText, liveActivityState, islandLabel, checkRide, pickTrip, inWindow, countdownState, pollIntervalMs, dataAgeText, retryDelayMs, rateLimitDelayMs, pullOffset, PULL_MAX, pageVersion, isNewerPage, scrubApiKey, rumInitOptions, isStagingHost, stagingPlugins, STAGING_BLOCKED,
  filterAlerts, expandStops, childToParentMap, commuteEntities, formatCountdown, countdownLabel, statusProblem, vehicleNote, rowAriaLabel, formatDistance, routeDistances, byDistance, trimStopsDoc, isStale,
  nextServiceWindow, rollServiceDay, fillRows, formatTime, departureCount, stopSlackMinutes, wakeMinutes, wakeRiding, keepAwake, keepAwakeRiding, stopQueries, checkStops, stopsKey, tripLabel,
  tripToForm, formToTrip, locateLegs, distanceMeters, pickByLocation, routeLabel, routeEnds, searchRoutes, searchStops, stopsAfter, boardGroups, dropOffGroups, alightGroups, stopPairs, normalStopName, commonLabel, railConnections, servesInOrder, legRoutes, vehicleLabel, onVehicle,
  railNetwork, networkStation, railStopsFrom, searchStations, reachableFrom, legBetween, trimRoutes, planRoutes, planToForm, transitNetwork, planTrips, pointEnds, timedOptions, optionSteps, transferText, shownMinutes, rideMinutes, widgetNextRide, optionKey, nextWeekday, optionToForm, defaultTransferMinutes,
  boardingRefetchDue, RIDE_BOARDING_REFETCH_MS, RIDE_BOARDING_REFETCH_FOR_MS,
  reverseTrip, returnName, nearestStop, windowLabel, shortRouteLabel, labelLegs,
  validAutoBell, bostonMs, autoBellNext, autoBellHeadsUps, autoBellRetryAt, autoBellRow, autoBellLabel, autoBellTrips, autoBellSummary, clampNumber, stepNumber, permissionsSummary,
  MBTA_PROXY_PATHS, CACHE_CLASSES, proxyRequestError, mbtaCacheKey, NEARBY_ME_DEGREES, shapesQuery, rideStopsQuery, tripStopsQuery, tripStopCount, tripStopShares, withStopShares, legAtError, stopSharesError, stopCountTrip, stopCountText, rideLine,
  legQuery, predictionQuery, rowsFromDocs, reminderStep, reminderText, reminderPollMs, headsUpsDue, HEADS_UP_MINS, remHeadsUps, UPDATE_MIN, testPushText,
  lineLabel, toward, vehicleArrow, withoutArrived, stopConnections, groupConnections, rowConnections,
  planRide, rideBroken, withoutCancelled, knownCancelled, rideBody, widgetStateError,
  shownTrip, widgetRequest, widgetRequestError, scheduleTimingLeg, widgetView, widgetTimeline, widgetTimelineMarks, WIDGET_HORIZON_MIN, widgetState, widgetFollow,
  enRouteByClock, tripUnderWay, tripsUnderWay, leftoverTrips, LEFTOVER_MIN, replaceTripText, keptPushDeletes, addPushDelete, pushDeletePath, PUSH_DELETE_KEEP_MS, PUSH_DELETE_MAX,
  toMinute, leavePhase, leaveActivityState, modeEmoji, tripMarker, leaveCancelledState, walkActivityState, leaveCardStarts, LEAVE_CARD_MIN, LEAVE_CARD_EARLY_MIN, LEAVE_CARD_MAX_MIN, leaveCardEarly, leaveStartText, firstVehicleLine,
} from '../core.js';

const MIN = 60_000;
// 2026-09-30 is EDT (UTC-4).
const at = hhmm => Date.parse(`2026-09-30T${hhmm}:00-04:00`);
const iso = hhmm => `2026-09-30T${hhmm}:00-04:00`;

function rec(type, trip, stop, arr, dep, extra = {}) {
  return {
    type,
    attributes: { arrival_time: arr && iso(arr), departure_time: dep && iso(dep), ...extra },
    relationships: { trip: { data: { id: trip } }, stop: { data: { id: stop } } },
  };
}
const doc = (data, included = []) => ({ data, included });
const stopInc = (id, parent) => ({ type: 'stop', id, relationships: { parent_station: { data: parent ? { id: parent } : null } } });
// Vehicle fixture: [tripId, dep HH:MM, arr HH:MM, source].
const veh = (tripId, dep, arr, source = 'scheduled') => ({ tripId, dep: at(dep), arr: at(arr), source });

const EXAMPLE = JSON.parse(readFileSync('test/fixtures/bus-orange.json', 'utf8'));
const [homeToOffice, officeToHome] = EXAMPLE.trips;
// EXAMPLE with trip ids (the app assigns them on load).
const WITH_IDS = { ...EXAMPLE, trips: EXAMPLE.trips.map((t, i) => ({ ...t, id: ['home', 'office'][i] })) };

// ---------- config ----------

test('example config is valid', () => {
  assert.deepEqual(validateConfig(EXAMPLE), []);
});

test('validateConfig: no trips is valid (settings kept); trips must be an array', () => {
  assert.deepEqual(validateConfig({ trips: [], apiKey: 'k', departureCount: 3 }), []);
  assert.deepEqual(validateConfig({ apiKey: 'k' }), ['trips must be an array.']);
});

test('validateConfig rejects the old format and bad legs, windows, timingLeg', () => {
  assert.deepEqual(validateConfig({ commutes: [] }),
    ['This is the old config format (commutes); rebuild it as trips in setup.']);
  const cfg = structuredClone(EXAMPLE);
  delete cfg.trips[0].legs[1].alight;
  cfg.trips[0].window = { from: '25:00', to: '12:00' };
  cfg.trips[1].timingLeg = 2;
  cfg.trips[1].legs[0].minutes = -1;
  assert.deepEqual(validateConfig(cfg), [
    'Trip "Home to office": legs[1].stop and .alight are required.',
    'Trip "Home to office": window must be { "from": "HH:MM", "to": "HH:MM" } (to may be 24:00).',
    'Trip "Office to home": legs[0].minutes must be a number >= 0.',
    'Trip "Office to home": timingLeg must be a transit leg index from 0 to 1.',
  ]);
  assert.deepEqual(validateConfig({ trips: [{ name: 'x', legs: [{ kind: 'walk', minutes: 3 }] }] }),
    ['Trip "x": needs at least one transit leg.']);
});

test('validateConfig: at most 8 transit legs and 4,000 characters per trip', () => {
  const [base] = structuredClone(EXAMPLE).trips;
  const bus = base.legs.find(l => l.kind === 'transit');
  const transfer = { kind: 'transfer', minutes: 5 };
  const chain = n => Array.from({ length: n }, (_, i) => (i ? [transfer, { ...bus }] : [{ ...bus }])).flat();
  const cfg = trip => ({ trips: [trip] });
  assert.deepEqual(validateConfig(cfg({ ...base, legs: chain(8) })), []);
  assert.deepEqual(validateConfig(cfg({ ...base, legs: chain(9) })), ['Trip "Home to office": has more than 8 transit legs.']);
  // A realistic Green Line trip with every optional field stays valid.
  const green = { ...bus, route: 'Green-B', also: ['Green-C', 'Green-D', 'Green-E'], routeLabels: { 'Green-B': 'B', 'Green-C': 'C', 'Green-D': 'D', 'Green-E': 'E' }, lat: 42.35, lon: -71.06, label: 'Green', color: '00843D' };
  const real = { ...base, name: 'n'.repeat(100), window: { from: '06:00', to: '10:00' }, timingLeg: 0, autoBell: { days: [1, 2], arriveBy: '09:00' }, legs: chain(4).map(l => (l.kind === 'transit' ? { ...green } : l)) };
  assert.deepEqual(validateConfig(cfg(real)), []);
  assert.match(validateConfig(cfg({ ...base, name: 'x'.repeat(5000) })).join('\n'), /is too large \(over 4000 characters\)\./);
});

test('departureCount and stopSlackMinutes default and validate', () => {
  const { departureCount: _, stopSlackMinutes: __, ...bare } = EXAMPLE;
  assert.equal(departureCount(bare), 4);
  assert.equal(stopSlackMinutes(bare), 1);
  assert.deepEqual(validateConfig(bare), []);
  assert.deepEqual(validateConfig({ ...EXAMPLE, departureCount: 6 }), []);
  for (const bad of [0, 9, 2.5, '4']) {
    assert.ok(validateConfig({ ...EXAMPLE, departureCount: bad }).some(e => e.startsWith('departureCount')));
  }
});

test('wakeMinutes default and validate', () => {
  assert.equal(wakeMinutes(EXAMPLE), 10);
  assert.deepEqual(validateConfig({ ...EXAMPLE, wakeMinutes: 0 }), []);
  for (const bad of [-1, 'x']) assert.deepEqual(validateConfig({ ...EXAMPLE, wakeMinutes: bad }), ['wakeMinutes must be a number >= 0.']);
});

test('keepAwake: from N min before leave-by until the last chance', () => {
  const row = { leaveBy: at('08:00'), lastChance: at('08:01') };
  const awake = (t, rows = [row], minutes = 10) => keepAwake(rows, at(t), minutes);
  assert.equal(keepAwake([row], at('07:50') - 1000, 10), false);
  assert.equal(awake('07:50'), true);
  assert.equal(keepAwake([row], at('08:00') + 30_000, 10), true);
  assert.equal(awake('08:01'), false);
  assert.equal(awake('07:55', [row], 0), false);
  assert.equal(awake('07:55', [{ ...row, missed: true }]), false);
  const next = { leaveBy: at('08:08'), lastChance: at('08:09') };
  assert.equal(awake('08:02', [{ ...row, missed: true }, next]), true);
  assert.equal(awake('08:02', []), false);
});

test('keepAwakeRiding: while riding and transferring, not on the final walk', () => {
  const ride = { boardedAt: at('07:40'), legs: [{ dep: at('07:40'), arr: at('07:54') }, { dep: at('08:02'), arr: at('08:20') }] };
  const awake = (t, on = true) => keepAwakeRiding(ride, 5, at(t), on);
  assert.equal(awake('07:41'), true);
  assert.equal(awake('07:56'), true); // transfer
  assert.equal(awake('08:10'), true);
  assert.equal(awake('08:22'), false); // walking
  assert.equal(awake('08:30'), false); // arrived
  assert.equal(awake('07:41', false), false);
});

test('wakeRiding: on unless turned off; validated as a boolean', () => {
  assert.equal(wakeRiding({ trips: [] }), true);
  assert.equal(wakeRiding({ trips: [], wakeRiding: false }), false);
  assert.deepEqual(validateConfig({ trips: [], wakeRiding: false }), []);
  assert.deepEqual(validateConfig({ trips: [], wakeRiding: 'no' }), ['wakeRiding must be true or false.']);
});

test('tripShape splits walk, transfer, and transit legs', () => {
  const s = tripShape(officeToHome);
  assert.deepEqual(s.transit.map(l => l.route), ['Orange', '132']);
  assert.equal(s.walkBefore, 10);
  assert.equal(s.walkAfter, 5);
  assert.deepEqual(s.transfers, [5]);
  // A missing transfer leg between two transit legs counts as 0.
  const noTransfer = { legs: [homeToOffice.legs[1], homeToOffice.legs[3]] };
  assert.deepEqual(tripShape(noTransfer).transfers, [0]);
});

// ---------- time ----------

test('scheduleWindow handles service day past midnight', () => {
  assert.deepEqual(scheduleWindow(at('10:00')),
    { date: '2026-09-30', minTime: '09:55', maxTime: '16:00', coversEndOfService: false });
  // Windows reaching 22:00 extend to the end of the service day (28:00).
  assert.deepEqual(scheduleWindow(at('17:30')),
    { date: '2026-09-30', minTime: '17:25', maxTime: '28:00', coversEndOfService: true });
  const lateNight = Date.parse('2026-10-01T00:40:00-04:00');
  assert.deepEqual(scheduleWindow(lateNight),
    { date: '2026-09-30', minTime: '24:35', maxTime: '30:40', coversEndOfService: true });
});

test('nextServiceWindow targets the morning after the current service date', () => {
  assert.deepEqual(nextServiceWindow(at('23:40')), { date: '2026-10-01', minTime: '03:00', maxTime: '12:00' });
  // 00:40 on Oct 1 is still the Sep 30 service day, so the next one is Oct 1.
  assert.deepEqual(nextServiceWindow(Date.parse('2026-10-01T00:40:00-04:00')),
    { date: '2026-10-01', minTime: '03:00', maxTime: '12:00' });
  assert.equal(nextServiceWindow(Date.parse('2026-10-01T03:10:00-04:00')).date, '2026-10-02');
});

// ---------- trip selection ----------

test('inWindow handles normal, midnight-crossing, and whole-day windows', () => {
  const m = hhmm => { const [h, mm] = hhmm.split(':').map(Number); return h * 60 + mm; };
  assert.ok(inWindow(m('11:59'), { from: '00:00', to: '12:00' }));
  assert.ok(!inWindow(m('12:00'), { from: '00:00', to: '12:00' }));
  assert.ok(inWindow(m('23:59'), { from: '12:00', to: '24:00' }));
  assert.ok(inWindow(m('01:00'), { from: '22:00', to: '02:00' }));
  assert.ok(!inWindow(m('03:00'), { from: '22:00', to: '02:00' }));
  assert.ok(inWindow(m('03:00'), { from: '06:00', to: '06:00' }));
});

test('location: near trips, first-stop coordinates, pickByLocation, precedence', () => {
  // Config: near is exclusive with window; coordinates are numbers.
  const near = structuredClone(EXAMPLE);
  near.trips.forEach(t => { delete t.window; t.near = true; });
  assert.deepEqual(validateConfig(near), []);
  const both = structuredClone(near);
  both.trips[0].window = { from: '06:00', to: '12:00' };
  assert.deepEqual(validateConfig(both), [`Trip "${both.trips[0].name}": can't have both near and window.`]);
  const bad = structuredClone(near);
  bad.trips[0].near = 'yes';
  bad.trips[0].legs[1].lat = 'x';
  assert.deepEqual(validateConfig(bad), [
    `Trip "${bad.trips[0].name}": legs[1].lat must be a number.`, `Trip "${bad.trips[0].name}": near must be true if present.`]);

  // locateLegs: board stop (or a child platform) → coordinates; unloaded docs keep what they have.
  const stopsDoc = (...stops) => ({ data: stops.map(([id, lat, lon, children = []]) => ({
    id, attributes: { latitude: lat, longitude: lon }, relationships: { child_stops: { data: children.map(c => ({ id: c })) } } })) });
  const docs = new Map([
    ['132/1', stopsDoc(['25996', 42.43, -71.07], ['5991', 42.44, -71.08])],
    ['Orange/1', stopsDoc(['place-ogmnl', 42.437, -71.071, ['70036']])],
  ]);
  const cfg = { trips: [{ name: 'T', near: true, legs: [
    { kind: 'transit', route: '132', direction_id: 1, stop: '25996', alight: '5991' },
    { kind: 'transit', route: 'Orange', direction_id: 1, stop: '70036', alight: 'place-state' },
    { kind: 'transit', route: '99', direction_id: 0, stop: 'a', alight: 'b', lat: 1, lon: 2 }] }] };
  const located = locateLegs(cfg, docs).trips[0].legs;
  assert.deepEqual(located.map(l => [l.lat, l.lon]), [[42.43, -71.07], [42.437, -71.071], [1, 2]]);
  // Coordinates survive the setup form.
  assert.deepEqual(formToTrip(tripToForm({ ...cfg.trips[0], legs: located })), { ...cfg.trips[0], legs: located });

  // distanceMeters: 0.01° latitude ≈ 1113 m.
  assert.equal(Math.round(distanceMeters({ lat: 42.40, lon: -71.07 }, { lat: 42.41, lon: -71.07 })), 1113);

  // pickByLocation: within 1 km and 2x closer than a different first stop.
  const trip = (name, lat, stop = name, extra = { near: true }) =>
    ({ name, ...extra, legs: [{ kind: 'transit', route: 'R', direction_id: 0, stop, alight: 'z', lat, lon: -71.07 }] });
  const home = trip('home', 42.400);
  const work = trip('work', 42.360);
  const pos = lat => ({ lat, lon: -71.07 });
  assert.equal(pickByLocation([home, work], pos(42.401)), 0);
  assert.equal(pickByLocation([home, work], pos(42.361)), 1);
  assert.equal(pickByLocation([home, work], pos(42.420)), -1); // 2.2 km from home
  assert.equal(pickByLocation([home, trip('close', 42.405)], pos(42.4025)), -1); // no clear winner
  assert.equal(pickByLocation([trip('a', 42.400, 's'), trip('b', 42.400, 's')], pos(42.401)), 0); // same stop: list order
  assert.equal(pickByLocation([trip('w', 42.400, 'w', { window: { from: '06:00', to: '12:00' } })], pos(42.401)), -1);
  assert.equal(pickByLocation([{ name: 'x', near: true, legs: [] }], pos(42.4)), -1);

  // pickTrip: override > location > window > last used.
  const cfgW = { trips: [{ ...work, id: 'w', near: undefined, window: { from: '06:00', to: '12:00' } }, { ...home, id: 'h' }] };
  assert.equal(pickTrip(at('08:00'), cfgW, null, 'w', 1), 1);
  assert.equal(pickTrip(at('08:00'), cfgW, null, 'h', -1), 0);
  assert.equal(pickTrip(at('08:00'), cfgW, { id: 'w', setAt: at('07:59') }, 'h', 1), 0);
});

test('trip ids: validation, newTripId, withTripIds, withoutTripIds, reminder keys, stale server entries', () => {
  const two = { trips: EXAMPLE.trips.map((t, i) => ({ ...t, id: `t${i}` })) };
  assert.deepEqual(validateConfig(EXAMPLE), []); // optional
  assert.deepEqual(validateConfig(two, { requireIds: true }), []);
  assert.deepEqual(validateConfig(EXAMPLE, { requireIds: true }).length, 2);
  assert.match(validateConfig(EXAMPLE, { requireIds: true })[0], /id is required\.$/);
  const bad = structuredClone(two);
  bad.trips[0].id = 'a/b';
  bad.trips[1].id = 't1';
  assert.match(validateConfig(bad)[0], /id must be 1-40 letters, digits, "_" or "-"\.$/);
  const dup = structuredClone(two);
  dup.trips[1].id = 't0';
  assert.deepEqual(validateConfig(dup).length, 1);
  assert.match(validateConfig(dup)[0], /id is used by another trip\.$/);

  // newTripId: 't' + 8 base36 characters, not one already taken.
  const seq = (...xs) => { let i = 0; return () => xs[i++ % xs.length]; };
  assert.equal(newTripId([], seq(0)), 't00000000');
  assert.notEqual(newTripId(['t00000000'], seq(0, 0, 0, 0, 0, 0, 0, 0, 0.5)), 't00000000');
  assert.match(newTripId(), TRIP_ID_RE);

  // withTripIds: keeps valid unique ids, fills the rest; `added` says whether anything changed.
  const kept = withTripIds(two);
  assert.equal(kept.added, false);
  assert.equal(kept.cfg, two);
  const filled = withTripIds(EXAMPLE);
  assert.equal(filled.added, true);
  assert.ok(filled.cfg.trips.every(t => TRIP_ID_RE.test(t.id)));
  assert.notEqual(filled.cfg.trips[0].id, filled.cfg.trips[1].id);
  assert.equal(EXAMPLE.trips[0].id, undefined); // not mutated
  const fixed = withTripIds(dup).cfg;
  assert.equal(fixed.trips[0].id, 't0');
  assert.notEqual(fixed.trips[1].id, 't0');
  assert.notEqual(withTripIds({ trips: [{ ...EXAMPLE.trips[0], id: 'a/b' }] }).cfg.trips[0].id, 'a/b');
  assert.notEqual(withTripIds({ trips: [{ ...EXAMPLE.trips[0], id: 't0' }] }, Math.random, ['t0']).cfg.trips[0].id, 't0'); // taken
  assert.deepEqual(withTripIds({ trips: [] }), { cfg: { trips: [] }, added: false });
  assert.deepEqual(withTripIds(null), { cfg: null, added: false });
  // withoutTripIds: for export.
  assert.deepEqual(withoutTripIds(two), { trips: EXAMPLE.trips });
  assert.equal(withoutTripIds(null), null);
  assert.equal(tripIndex(two.trips, 't1'), 1);
  assert.equal(tripIndex(two.trips, 'x'), -1);
  assert.equal(tripIndex(two.trips, null), -1);
  // Ids aren't copied through the form (a return trip is a new trip).
  assert.equal(formToTrip(tripToForm(two.trips[0])).id, undefined);
  assert.equal(reverseTrip(two.trips[0]).id, undefined);
  assert.equal(labelLegs(two, []).trips[0].id, 't0');
  assert.equal(locateLegs(two, new Map()).trips[1].id, 't1');

  // Reminder keys.
  assert.equal(reminderKeyOf('t0', '132in-0708'), 't0/132in-0708');
  assert.equal(reminderRef('t0/132in/0708'), 't0');
  assert.equal(reminderRef('t0'), 't0');
  assert.deepEqual(tripReminders({ 't0/a': 1, 't1/b': 2, 't0/c': 3 }, 't0'), { 't0/a': 1, 't0/c': 3 });
  assert.deepEqual(tripReminders(null, 't0'), {});

  // What the server holds: reminders and ride alerts.
  assert.deepEqual(staleServerEntries({ '0/a': { id: 'r0' }, '1/b': {} }, { 0: { alert: { id: 'ride0' } }, 1: { kind: 'track' }, 2: null }),
    [{ kind: 'reminder', id: 'r0' }, { kind: 'ride', id: 'ride0' }]);
  assert.deepEqual(staleServerEntries(null, undefined), []);
});

test('legsKey and sameLegsAs: the transit legs only', () => {
  const home = { ...homeToOffice, id: 'home' };
  const k = legsKey(home);
  const edit = f => { const t = structuredClone(home); f(t); return legsKey(t); };
  // Not: names, ids, walks, transfers, window, auto-bell, timing leg, labels, colors.
  assert.equal(edit(t => {
    t.name = 'x'; t.id = 'y'; t.window = { from: '01:00', to: '02:00' }; t.autoBell = { days: [1], arriveBy: '08:00' }; t.timingLeg = 1;
    for (const l of t.legs) {
      if (l.kind === 'transit') { l.label = 'L'; l.color = '000000'; l.routeLabels = { a: 'b' }; } else l.minutes += 3;
    }
  }), k);
  const transit = t => t.legs.filter(l => l.kind === 'transit');
  assert.equal(edit(t => { transit(t)[0].also = ['b', 'a']; }), edit(t => { transit(t)[0].also = ['a', 'b']; }));
  for (const f of [
    t => { transit(t)[0].route = 'x'; }, t => { transit(t)[0].also = ['x']; }, t => { transit(t)[0].direction_id = 1 - transit(t)[0].direction_id; },
    t => { transit(t)[0].stop = 'x'; }, t => { transit(t)[1].alight = 'x'; }, t => { t.legs = t.legs.filter(l => l !== transit(t)[1]); },
    t => { const [a, b] = transit(t); const i = t.legs.indexOf(a), j = t.legs.indexOf(b); t.legs[i] = b; t.legs[j] = a; },
  ]) assert.notEqual(edit(f), k);
  // sameLegsAs: another trip with the same legs, not itself.
  const copy = { ...structuredClone(home), id: 'copy', name: 'Copy' };
  const other = { ...officeToHome, id: 'office' };
  assert.equal(sameLegsAs([home, other], copy), home);
  assert.equal(sameLegsAs([home, other], home), null);
  assert.equal(sameLegsAs([other], copy), null);
});

test('setupSavePlan: kept, changed, continued as the one-off, dropped', () => {
  const home = { ...homeToOffice, id: 'home' };
  const office = { ...officeToHome, id: 'office' };
  const legsEdited = t => { const c = structuredClone(t); c.legs.filter(l => l.kind === 'transit').at(-1).alight = 'x'; return c; };
  const walked = t => { const c = structuredClone(t); c.legs.at(-1).minutes += 5; return c; };
  const riding = { kind: 'stop', at: 1, atStop: 1, ride: { legs: [], boardedAt: 10 } };
  const leaving = { kind: 'leaving', at: 20, atStop: 25 };
  const bell = { kind: 'track', at: 5, pinned: true, bell: true, target: { key: 'k', legs: [] } };
  const plan = o => setupSavePlan({ oldTrips: [home, office], ...o });

  // Rename and a walk change: kept, changed (renamed or not).
  const renamed = { ...walked(home), name: 'Renamed' };
  assert.deepEqual(plan({ newTrips: [renamed, walked(office)], enRoute: { home: riding }, reminders: { 'office/k': { id: 'r' } } }),
    { keep: ['home', 'office'], changed: [{ ref: 'home', trip: renamed, renamed: true }, { ref: 'office', trip: walked(office), renamed: false }], toOneOff: null, drop: [], oneOff: 'keep' });
  // A pure reorder: kept, nothing changed.
  assert.deepEqual(plan({ newTrips: [office, home], enRoute: { home: riding }, cacheRefs: ['office'] }),
    { keep: ['home', 'office'], changed: [], toOneOff: null, drop: [], oneOff: 'keep' });
  // Legs edited while riding; deleted while Leaving now: the one-off.
  assert.equal(plan({ newTrips: [legsEdited(home), office], enRoute: { home: riding } }).toOneOff, 'home');
  assert.deepEqual(plan({ newTrips: [office], enRoute: { home: leaving } }), { keep: [], changed: [], toOneOff: 'home', drop: [], oneOff: 'keep' });
  // Deleted with only a bell; legs edited with only a cache; leftovers: dropped.
  assert.deepEqual(plan({ newTrips: [office], enRoute: { home: bell }, reminders: { 'home/k': { id: 'r' } } }).drop, ['home']);
  assert.deepEqual(plan({ newTrips: [legsEdited(home), office], cacheRefs: ['home'] }).drop, ['home']);
  assert.deepEqual(plan({ newTrips: [home, office], enRoute: { gone: riding } }).drop, ['gone']);

  // An existing one-off: replaced when untracked; a started one is ranked.
  const one = { ...structuredClone(office), id: 'one', name: 'One-off' };
  assert.deepEqual(plan({ newTrips: [office], oneOff: one, enRoute: { home: riding }, cacheRefs: ['one'] }),
    { keep: [], changed: [], toOneOff: 'home', drop: ['one'], oneOff: 'replace' });
  assert.deepEqual(plan({ newTrips: [office], oneOff: one, enRoute: { home: leaving, one: riding } }),
    { keep: [], changed: [], toOneOff: null, drop: ['home'], oneOff: 'keep' }); // a ride first
  assert.deepEqual(plan({ newTrips: [office], oneOff: one, enRoute: { home: riding, one: leaving } }),
    { keep: [], changed: [], toOneOff: 'home', drop: ['one'], oneOff: 'replace' });
  const both = { home: { ...leaving, at: 20 }, office: { ...leaving, at: 30 } };
  assert.equal(setupSavePlan({ oldTrips: [home, office], newTrips: [], enRoute: both }).toOneOff, 'office'); // the latest
  assert.equal(setupSavePlan({ oldTrips: [home, office], newTrips: [], enRoute: both, shownRef: 'home' }).toOneOff, 'home'); // the shown one
  assert.deepEqual(setupSavePlan({ oldTrips: [home, office], newTrips: [], enRoute: both, shownRef: 'home' }).drop, ['office']);

  // The one-off's id back as a saved trip (setup's Undo of a delete): absorbed with the same legs.
  const back = { ...structuredClone(home), id: 'home' };
  assert.deepEqual(setupSavePlan({ oldTrips: [office], newTrips: [back, office], oneOff: home, enRoute: { home: riding } }),
    { keep: ['home'], changed: [], toOneOff: null, drop: [], oneOff: 'absorb' });
  assert.deepEqual(setupSavePlan({ oldTrips: [office], newTrips: [legsEdited(home), office], oneOff: home, enRoute: { home: riding } }),
    { keep: [], changed: [], toOneOff: null, drop: ['home'], oneOff: 'drop' });
});

test('rollServiceDay: at 03:00 the prefetched next day becomes today', () => {
  const t = iso => Date.parse(iso);
  const schedules = { date: '2026-10-02', docs: ['today'] };
  const nextDay = { date: '2026-10-03', docs: ['tomorrow'] };
  const at3 = t('2026-10-03T03:00:00-04:00');
  assert.equal(rollServiceDay({ schedules, nextDay }, t('2026-10-03T02:59:00-04:00')), null);
  assert.deepEqual(rollServiceDay({ schedules, nextDay }, at3), { schedules: nextDay, nextDay: null });
  assert.equal(rollServiceDay({ schedules: nextDay, nextDay: null }, at3), null);
  assert.equal(rollServiceDay({ schedules, nextDay: { date: '2026-10-02' } }, at3), null);
  assert.equal(rollServiceDay({ schedules, nextDay: null }, at3), null);
  assert.equal(rollServiceDay({ schedules: null, nextDay }, at3), null);
});

test('pickTrip: windows, overlap order, override expiry, last used', () => {
  assert.equal(pickTrip(at('08:00'), EXAMPLE, null, null), 0);
  assert.equal(pickTrip(at('13:00'), EXAMPLE, null, null), 1);

  const trips = (...windows) => ({ trips: windows.map((window, i) => ({ id: `t${i}`, name: `t${i}`, legs: [], ...(window && { window }) })) });
  // Overlapping windows: the first trip in the list wins.
  assert.equal(pickTrip(at('11:00'), trips({ from: '06:00', to: '12:00' }, { from: '10:00', to: '14:00' }), null, null), 0);
  // No window matches: last used, else the first trip.
  const none = trips(null, null, null);
  assert.equal(pickTrip(at('11:00'), none, null, 't2'), 2);
  assert.equal(pickTrip(at('11:00'), none, null, 't7'), 0); // no such trip
  // Without any windows, a manual choice holds indefinitely.
  assert.equal(pickTrip(at('23:00'), none, { id: 't1', setAt: at('06:00') }, 't2'), 1);
  // A pick or last used whose trip is gone is ignored.
  assert.equal(pickTrip(at('23:00'), none, { id: 'gone', setAt: at('06:00') }, 't2'), 2);

  // A manual switch holds until the next window starts after it was set.
  const cfg = trips({ from: '06:00', to: '09:00' }, { from: '09:00', to: '18:00' }, null);
  const override = { id: 't2', setAt: at('07:00') };
  assert.equal(pickTrip(at('08:59'), cfg, override, null), 2);
  assert.equal(pickTrip(at('09:00'), cfg, override, null), 1);
});

test('pickTrip: a pick across the DST changes', () => {
  // Trip 0 holds by hand until the other trip's window (from `from`) starts.
  const cfg = from => ({ trips: [{ id: 't0', name: 't0', legs: [] }, { id: 't1', name: 't1', legs: [], window: { from, to: '18:00' } }] });
  const t = iso => Date.parse(iso);
  const endsAt = (from, setAt, end) => {
    const c = cfg(from);
    const override = { id: 't0', setAt: t(setAt) };
    assert.equal(pickTrip(t(end) - 1, c, override, 't1'), 0, `held until ${end}`);
    assert.equal(pickTrip(t(end), c, override, 't1'), 1, `ended at ${end}`); // the window, or else the last used
  };
  // Spring forward, 2026-03-08: 2:00 EST is 3:00 EDT.
  endsAt('03:30', '2026-03-08T01:30:00-05:00', '2026-03-08T03:30:00-04:00');
  endsAt('02:30', '2026-03-08T01:30:00-05:00', '2026-03-08T03:00:00-04:00');
  // Fall back, 2026-11-01: 1:00-1:59 happens twice.
  endsAt('01:30', '2026-11-01T00:30:00-04:00', '2026-11-01T01:30:00-04:00');
  endsAt('01:30', '2026-11-01T01:40:00-04:00', '2026-11-01T01:30:00-05:00');
  endsAt('03:30', '2026-11-01T00:30:00-04:00', '2026-11-01T03:30:00-05:00');
  // An ordinary day; a pick exactly at the start holds until the next day's.
  endsAt('09:00', '2026-10-02T07:00:00-04:00', '2026-10-02T09:00:00-04:00');
  endsAt('09:00', '2026-10-02T09:00:00-04:00', '2026-10-03T09:00:00-04:00');
});

// ---------- trips ----------

test('mergeTrips: prediction beats schedule; parent ids mapped; skipped stops dropped', () => {
  const sched = doc([
    rec('schedule', 't1', '70023', '17:00', '17:01'),
    rec('schedule', 't2', '70023', '17:05', '17:06'),
  ], [stopInc('70023', 'place-state')]);
  const pred = doc([
    rec('prediction', 't1', '70023', '17:02', '17:03'),
    rec('prediction', 't2', '70023', null, null, { schedule_relationship: 'SKIPPED' }),
  ], [stopInc('70023', 'place-state')]);
  const trips = mergeTrips(pred, sched);
  const t1 = trips.get('t1').get('place-state');
  assert.equal(t1.source, 'live');
  assert.equal(t1.dep, at('17:03'));
  assert.equal(trips.get('t1').get('70023'), t1);
  assert.ok(trips.get('t2').get('place-state').cancelled);
});

test('legVehicles pairs board and alight times per vehicle trip', () => {
  const leg = officeToHome.legs[1]; // Orange place-state → place-ogmnl
  const included = [stopInc('70023', 'place-state'), stopInc('70036', 'place-ogmnl')];
  const trips = mergeTrips(
    doc([rec('prediction', 'o2', '70023', '17:15', '17:16'), rec('prediction', 'o2', '70036', '17:32', null),
      rec('prediction', 'o3', '70023', null, null, { schedule_relationship: 'SKIPPED' })], included),
    doc([rec('schedule', 'o1', '70023', '17:10', '17:11'), rec('schedule', 'o1', '70036', '17:27', '17:27'),
      rec('schedule', 'o3', '70023', '17:20', '17:21'), rec('schedule', 'o3', '70036', '17:37', '17:37'),
      rec('schedule', 'o4', '70023', '17:25', '17:26')], included));
  // o3 is skipped at the board stop; o4 has no alight time.
  assert.deepEqual(legVehicles(trips, leg), [
    { tripId: 'o1', dep: at('17:11'), arr: at('17:27'), source: 'scheduled' },
    { tripId: 'o2', dep: at('17:16'), arr: at('17:32'), source: 'live' },
  ]);
});

test('averageHeadway and pickTimingLeg with hysteresis and override', () => {
  assert.equal(averageHeadway([veh('a', '08:00', '08:05'), veh('b', '08:30', '08:35'), veh('c', '09:00', '09:05')]), 30 * MIN);
  assert.equal(averageHeadway([veh('a', '08:00', '08:05')]), Infinity);

  assert.equal(pickTimingLeg([30 * MIN, 5 * MIN], null, null), 0);
  assert.equal(pickTimingLeg([5 * MIN, 30 * MIN], null, null), 1);
  // Keep the previous leg unless the candidate is at least 1.5x longer.
  assert.equal(pickTimingLeg([20 * MIN, 25 * MIN], 0, null), 0);
  assert.equal(pickTimingLeg([20 * MIN, 30 * MIN], 0, null), 1);
  // A leg with fewer than 2 departures (Infinity) wins.
  assert.equal(pickTimingLeg([30 * MIN, Infinity], 0, null), 1);
  // The pinned override wins; out-of-range overrides are ignored.
  assert.equal(pickTimingLeg([30 * MIN, 5 * MIN], null, 1), 1);
  assert.equal(pickTimingLeg([30 * MIN, 5 * MIN], null, 5), 0);
});

test('tripRows: the leave-by is cut to its shown minute, so answers seconds apart count to the same one', () => {
  const trip = { legs: [{ kind: 'walk', minutes: 5 }, homeToOffice.legs[1], { kind: 'walk', minutes: 2 }] };
  const rowAt = dep => tripRows(trip, [[{ tripId: 'b2', dep, arr: dep + 10 * 60_000, source: 'live' }]], 0, at('07:21'), 1)[0];
  const dep = at('07:40') + 50_000; // 7:40:50, shown "7:40am"
  const [a, b] = [rowAt(dep), rowAt(dep - 40_000)]; // 7:40:50 and 7:40:10
  assert.equal(a.leaveBy, at('07:34')); // 7:34:50 cut to 7:34:00
  assert.equal(b.leaveBy, a.leaveBy);
  assert.equal(a.lastChance, dep - 5 * 60_000);
  assert.equal(a.firstDep, dep);
  assert.equal(leaveActivityState(a, at('07:21')).countTo, at('07:34') / 1000);
});

test('tripStarted: leaving, at the stop or a ride; not plain tracking', () => {
  const row = { key: 'b1', legs: [] };
  assert.equal(tripStarted(null), false);
  const tracked = pinTarget(null, row, at('07:00'));
  assert.equal(tripStarted(tracked), false);
  assert.equal(tripStarted(startEnRoute('leaving', at('07:01'), 5, tracked)), true);
  assert.equal(tripStarted(startEnRoute('stop', at('07:01'), 5)), true);
  assert.equal(tripStarted({ ...tracked, ride: { legs: [], boardedAt: at('07:08') } }), true);
  assert.equal(tripStarted({ kind: 'track', at: at('07:00'), ride: { legs: [], boardedAt: at('07:08') } }), true);
});

// ---------- leave-by ----------

test('tripRows: single leg with stop slack, hurry window, and ETA', () => {
  const trip = { legs: [{ kind: 'walk', minutes: 5 }, homeToOffice.legs[1], { kind: 'walk', minutes: 2 }] };
  const buses = [veh('b1', '07:10', '07:20'), veh('b2', '07:40', '07:50', 'live'), veh('b3', '08:10', '08:21')];
  const rows = tripRows(trip, [buses], 0, at('07:21'), 1); // b1 left 11 min ago
  assert.deepEqual(rows.map(r => r.key), ['b2', 'b3']);
  assert.equal(rows[0].leaveBy, at('07:34')); // 07:40 - 5 walk - 1 slack
  assert.equal(rows[0].lastChance, at('07:35')); // 07:40 - 5 walk
  assert.equal(rows[0].firstDep, at('07:40'));
  assert.equal(rows[0].eta, at('07:52'));
  assert.deepEqual(rows[0].legs, [{ route: '132', label: '132', color: null, dep: at('07:40'), arr: at('07:50'), source: 'live', tripId: 'b2' }]);
  // Past leave-by but before the last chance: the row stays (hurry: "Departs in", amber).
  assert.deepEqual(tripRows(trip, [buses], 0, at('07:34'), 1).map(r => r.key), ['b2', 'b3']);
  assert.equal(countdownState(at('07:34'), rows[0].leaveBy, rows[0].lastChance, rows[0].firstDep), 'hurry');
  // From the last chance until 5 min after it leaves: missed, first, counting toward `count`.
  const missedAt = t => tripRows(trip, [buses], 0, at(t), 1).map(r => [r.key, !!r.missed]);
  assert.deepEqual(missedAt('07:35'), [['b2', true], ['b3', false]]);
  assert.deepEqual(missedAt('07:44'), [['b2', true], ['b3', false]]);
  assert.deepEqual(missedAt('07:45'), [['b3', false]]);
  assert.deepEqual(tripRows(trip, [buses], 0, at('07:36'), 1, 2).map(r => r.key), ['b2', 'b3']);
  assert.deepEqual(tripRows(trip, [buses], 0, at('07:36'), 1, 1).map(r => r.key), ['b3']);
  // Count limit.
  assert.equal(tripRows(trip, [buses], 0, at('07:15'), 1, 1).length, 1);
});

test('tripRows: train then bus picks the latest viable train and skips unreachable buses', () => {
  const trains = [veh('o1', '17:11', '17:27'), veh('o2', '17:16', '17:32', 'live'),
    veh('o3', '17:21', '17:37'), veh('o9', '18:01', '18:17')];
  const buses = [veh('b0', '17:05', '17:15'), veh('b1', '17:40', '17:50'), veh('b2', '17:57', '18:07'),
    veh('b3', '18:39', '18:49')];
  const rows = tripRows(officeToHome, [trains, buses], 1, at('17:00'), 1);
  // b0 leaves before any train can arrive.
  assert.deepEqual(rows.map(r => r.key), ['b1', 'b2', 'b3']);
  // b1 17:40 - 5 transfer: latest train arriving by 17:35 is o2; 17:16 - 10 walk - 1 slack.
  assert.equal(rows[0].legs[0].dep, at('17:16'));
  assert.equal(rows[0].leaveBy, at('17:05'));
  assert.equal(rows[0].lastChance, at('17:06'));
  assert.equal(rows[0].eta, at('17:55'));
  // Each leg keeps its own source.
  assert.deepEqual(rows[0].legs.map(l => l.source), ['live', 'scheduled']);
  assert.equal(rows[1].legs[0].dep, at('17:21'));
  assert.equal(rows[2].legs[0].dep, at('18:01'));
  // At 17:08, o2 (17:16) can't be reached with a 10-minute walk and o3 arrives too late
  // for b1, so b1 is missed (until 5 min after o2 leaves), shown first.
  const late = tripRows(officeToHome, [trains, buses], 1, at('17:08'), 1);
  assert.deepEqual(late.map(r => [r.key, !!r.missed]), [['b1', true], ['b2', false], ['b3', false]]);
  assert.equal(late[0].firstDep, at('17:16'));
  assert.deepEqual(tripRows(officeToHome, [trains, buses], 1, at('17:21'), 1).map(r => r.key), ['b2', 'b3']);
});

test('tripRows: bus then train takes the earliest onward train for the ETA', () => {
  const buses = [veh('b1', '07:40', '07:50', 'live'), veh('b2', '23:32', '23:45')];
  const trains = [veh('o1', '07:52', '08:07'), veh('o2', '07:56', '08:11'), veh('o3', '08:00', '08:15')];
  const rows = tripRows(homeToOffice, [buses, trains], 0, at('07:15'), 1);
  // o1 leaves before arrival + 5 transfer (07:55); b2 has no onward train and is skipped.
  assert.deepEqual(rows.map(r => r.key), ['b1']);
  assert.equal(rows[0].legs[1].dep, at('07:56'));
  assert.equal(rows[0].eta, at('08:21')); // 08:11 + 10 walk
  assert.equal(rows[0].leaveBy, at('07:34'));
});

test('tripRows: three legs chain backwards and forwards around a middle timing leg', () => {
  const route = r => ({ kind: 'transit', route: r, direction_id: 0, stop: `${r}-in`, alight: `${r}-out` });
  const trip = { legs: [{ kind: 'walk', minutes: 2 }, route('A'), { kind: 'transfer', minutes: 3 },
    route('B'), { kind: 'transfer', minutes: 3 }, route('C'), { kind: 'walk', minutes: 4 }] };
  const a = [veh('a1', '08:00', '08:10'), veh('a2', '08:05', '08:15'), veh('a3', '08:12', '08:20'), veh('a4', '08:20', '08:28')];
  const b = [veh('b1', '08:30', '08:45')];
  const c = [veh('c1', '08:47', '09:00'), veh('c2', '08:50', '09:05')];
  const [row] = tripRows(trip, [a, b, c], 1, at('07:50'), 1);
  // Latest A arriving by 08:27 is a3; earliest C leaving at or after 08:48 is c2.
  assert.deepEqual(row.legs.map(l => [l.route, l.dep]), [['A', at('08:12')], ['B', at('08:30')], ['C', at('08:50')]]);
  assert.equal(row.leaveBy, at('08:09'));
  assert.equal(row.eta, at('09:09'));
  assert.equal(row.timingIdx, 1);
});

test('en route: reachability from the at-stop time, no leave-by', () => {
  const trip = { legs: [{ kind: 'walk', minutes: 5 }, homeToOffice.legs[1]] };
  const buses = [veh('b2', '07:40', '07:50'), veh('b3', '08:10', '08:20')];
  const rowsAt = (t, en) => tripRows(trip, [buses], 0, at(t), 1, 4, en);
  const states = (t, en) => rowsAt(t, en).map(r => [r.key, rowState(at(t), r)]);

  // Leaving at 07:30 (normal leave-by 07:34): at the stop 07:35, b2 reachable until it leaves.
  const leaving = startEnRoute('leaving', at('07:30'), 5);
  assert.deepEqual(leaving, { kind: 'leaving', at: at('07:30'), atStop: at('07:35') });
  const [r2] = rowsAt('07:30', leaving);
  assert.equal(r2.leaveBy, null);
  assert.equal(r2.lastChance, at('07:40'));
  assert.deepEqual(states('07:39', leaving), [['b2', 'enroute'], ['b3', 'enroute']]);
  assert.deepEqual(states('07:40', leaving), [['b2', 'missed'], ['b3', 'enroute']]);
  // Leaving at 07:37: at the stop 07:42, after b2 leaves: b2 is missed right away.
  assert.deepEqual(states('07:37', startEnRoute('leaving', at('07:37'), 5)), [['b2', 'missed'], ['b3', 'enroute']]);
  // At the stop at 07:38 (normal last chance was 07:35): b2 is reachable; the first tap is kept.
  const stop = startEnRoute('stop', at('07:38'), 5, leaving);
  assert.deepEqual(stop, { kind: 'stop', at: at('07:30'), atStop: at('07:38') });
  assert.deepEqual(states('07:38', stop), [['b2', 'enroute'], ['b3', 'enroute']]);

  // Before boarding the mode lasts 30 min from the first tap.
  assert.equal(enRouteActive(leaving, 0, at('07:59')), true);
  assert.equal(enRouteActive(leaving, 0, at('08:00')), false);

  // Labels, status, polling, wake lock.
  assert.equal(countdownLabel('enroute', 6 * MIN), 'Departs in 6 min');
  assert.equal(countdownLabel('enroute', 86 * MIN), 'Departs in 1h 26m');
  assert.equal(enRouteStatus(leaving, at('07:31')), 'Walking · at the stop ~7:35am');
  assert.equal(enRouteStatus(leaving, at('07:36')), 'Walking · at the stop ~7:35am');
  assert.equal(enRouteStatus(stop, at('07:39')), 'At the stop since 7:38am');
  assert.equal(pollIntervalMs(rowsAt('07:00', leaving), at('07:00')), 60_000);
  assert.equal(keepAwake(rowsAt('07:30', leaving), at('07:30'), 10), false);
});

test('tracking: boarding, live leg times, phases, Missed it re-plan', () => {
  const trip = homeToOffice; // walk 5, 132, transfer 5, Orange, walk 10
  const { transit, transfers } = tripShape(trip);
  const buses = [veh('b1', '07:12', '07:26'), veh('b2', '07:40', '07:54')];
  const trains = [veh('o1', '07:31', '07:46'), veh('o2', '07:36', '07:51'), veh('o3', '08:00', '08:15')];
  const stop = startEnRoute('stop', at('07:10'), 5);
  const rowsAt = (t, en) => tripRows(trip, [buses, trains], 0, at(t), 1, 4, en);
  assert.deepEqual(rowsAt('07:10', stop)[0].legs.map(l => l.tripId), ['b1', 'o1']);

  // Target re-taken while reachable; boarding when it departs.
  let s = advanceEnRoute(stop, rowsAt('07:10', stop), at('07:10'));
  assert.equal(s.target.key, 'b1');
  assert.equal(s.ride, undefined);
  s = advanceEnRoute(s, rowsAt('07:12', s), at('07:12'));
  assert.deepEqual([s.ride.boardedAt, s.ride.legs.map(l => l.tripId), s.target], [at('07:12'), ['b1', 'o1'], undefined]);
  assert.equal(advanceEnRoute(s, [], at('07:20')), s);
  // No boarding if the target was unreachable (at the stop after it left).
  const late = { kind: 'leaving', at: at('07:05'), atStop: at('07:13'), target: { key: 'b1', legs: s.ride.legs } };
  assert.equal(advanceEnRoute(late, rowsAt('07:12', late), at('07:12')).ride, undefined);

  // Phases and headlines (walk after 10 min: ETA 07:56).
  const ride = s.ride;
  const at_ = t => ridePhase(ride, 10, at(t));
  assert.deepEqual(at_('07:20'), { kind: 'riding', leg: 0, eta: at('07:56') });
  assert.equal(at_('07:27').kind, 'transfer');
  assert.deepEqual([at_('07:32').kind, at_('07:32').leg], ['riding', 1]);
  assert.equal(at_('07:50').kind, 'walking');
  assert.equal(at_('07:58').kind, 'arrived');
  assert.equal(at_('08:01').kind, 'done');
  assert.equal(rideHeadline(at_('07:20'), ride, at('07:20')), '132 · 6 min'); // no stop list: minutes only
  const st = (n, vehicle = null) => ({ vehicle, stops: Array.from({ length: n }, (_, k) => ({ name: `S${k}`, dropOff: k === n - 1 })) });
  assert.equal(rideHeadline(at_('07:20'), ride, at('07:20'), st(9)), '132 · 9 stops · 6 min');
  assert.equal(rideHeadline(at_('07:20'), ride, at('07:25') + 30_000, st(2)), '132 · 2 stops · <1 min');
  // Only the drop-off left: the cue to get off instead.
  assert.equal(rideHeadline(at_('07:20'), ride, at('07:25'), st(1)), 'Next stop: get off');
  assert.equal(rideHeadline(at_('07:20'), ride, at('07:26'), st(1, { status: 'STOPPED_AT', name: 'S0', atDropOff: true })), 'Get off here');
  // In the transfer: a departure row's countdown and time.
  assert.deepEqual(rideHeadline(at_('07:27'), ride, at('07:27')), { text: 'Orange in 4 min', at: '7:31am' });
  assert.deepEqual(rideHeadline(at_('07:27'), ride, at('07:30') + 30_000), { text: 'Orange in <1 min', at: '7:31am' });
  assert.equal(rideHeadline(at_('07:50'), ride, at('07:50')), 'Walking · arrive 7:56am');
  assert.equal(rideHeadline(at_('07:58'), ride, at('07:58')), 'Arrived ~7:56am');
  assert.equal(enRouteActive(s, 10, at('08:00')), true);
  assert.equal(enRouteActive(s, 10, at('08:01')), false);

  // Missed it: 2 min after each boarding.
  assert.equal(canUndoBoarding(ride, at_('07:13'), at('07:13')), true);
  assert.equal(canUndoBoarding(ride, at_('07:14'), at('07:14')), false);
  assert.equal(canUndoBoarding(ride, at_('07:32'), at('07:32')), true);
  assert.equal(canUndoBoarding(ride, at_('07:27'), at('07:27')), false);
  // Boarded: the boarding tap for the first leg, the departure for later ones.
  assert.equal(legBoardedAt(ride, at_('07:13')), ride.boardedAt);
  assert.equal(legBoardedAt(ride, at_('07:32')), ride.legs[1].dep);

  // Live times by trip id; a departed vehicle keeps its dep; memory before schedules.
  const live = mergeTrips(
    { data: [{ attributes: { arrival_time: iso('07:29'), departure_time: null }, relationships: { trip: { data: { id: 'b1' } }, stop: { data: { id: transit[0].alight } } } }] },
    null);
  const sched = mergeTrips(null, { data: [{ attributes: { arrival_time: iso('07:31'), departure_time: iso('07:31') }, relationships: { trip: { data: { id: 'o1' } }, stop: { data: { id: transit[1].stop } } } }] });
  const memory = [new Map(), new Map([['o1', { dep: at('07:33'), arr: at('07:48') }]])];
  const legs = trackLegs(ride.legs, transit, [live, sched], memory);
  assert.deepEqual(legs.map(l => [l.dep, l.arr, l.source, l.arrSource]), [
    [at('07:12'), at('07:29'), 'scheduled', 'live'], [at('07:33'), at('07:48'), 'live', 'live']]);
  assert.deepEqual(trackLegs(ride.legs, transit, [], null), ride.legs);
  // After a reload (no memory), a leg's stored live times win over its schedule's.
  const liveLegs = ride.legs.map(l => ({ ...l, dep: l.dep + 17 * 60_000, arr: l.arr + 17 * 60_000, source: 'live', arrSource: 'live' }));
  const sched0 = mergeTrips(null, { data: [{ attributes: { arrival_time: iso('07:12'), departure_time: iso('07:12') }, relationships: { trip: { data: { id: ride.legs[0].tripId } }, stop: { data: { id: transit[0].stop } } } }] });
  assert.deepEqual(trackLegs(liveLegs, transit, [sched0, sched], null).map(l => [l.dep, l.source]),
    [[liveLegs[0].dep, 'live'], [liveLegs[1].dep, 'live']]);

  // Re-plan after missing leg 1 at 07:32: o2 (07:36) skipping o1; nothing after 08:00.
  assert.deepEqual(replanFrom([buses, trains], 1, at('07:32'), transfers, 'o1').map(v => v.tripId), ['o2']);
  assert.deepEqual(replanFrom([buses, trains], 0, at('07:13'), transfers, 'b1').map(v => v.tripId), ['b2', 'o3']);
  assert.equal(replanFrom([buses, trains], 1, at('08:01'), transfers), null);
});

test('the bar and the boarding question: the line in full, the headsign only while tracking', () => {
  const now = at('07:00');
  const leg = extra => ({ label: 'Orange', color: 'ED8B00', tripId: 'o1', dep: at('07:40'), arr: at('07:55'), source: 'scheduled', ...extra });
  const bar = extra => enRouteStatus({ kind: 'track', target: { legs: [leg(extra)] } }, now);
  // The bar is a text line: `lineLabel`, then the time, then the headsign; "~" from `legTime`, as
  // the rows (a headway leg).
  assert.equal(bar({}), 'Tracking Orange Line 7:40am');
  assert.equal(bar({ every: '6' }), 'Tracking Orange Line ~7:40am');
  assert.equal(bar({ headsign: 'Oak Grove' }), 'Tracking Orange Line 7:40am toward Oak Grove');
  // Buses, commuter rail (no track in the bar) and a Green branch, which keeps its letter.
  assert.equal(bar({ label: 'Bus 132', headsign: 'Malden' }), 'Tracking Bus 132 7:40am toward Malden');
  assert.equal(bar({ label: 'CR Haverhill', headsign: 'Haverhill', track: '5' }), 'Tracking Haverhill Line 7:40am toward Haverhill');
  assert.equal(bar({ routeLabels: { 'Green-D': 'Green D' }, vehicleRoute: 'Green-D', headsign: 'Boston College' }), 'Tracking Green Line D 7:40am toward Boston College');
  assert.equal(enRouteStatus({ kind: 'track' }, now), 'Tracking'); // the target row is gone
  // The boarding question names the line, with no headsign and no track (the push's title too).
  const ask = extra => boardingQuestion(leg(extra), now);
  assert.equal(ask({}), 'Did you get on the 7:40am Orange Line?');
  assert.equal(ask({ headsign: 'Oak Grove' }), 'Did you get on the 7:40am Orange Line?'); // the headsign is ignored
  assert.equal(ask({ label: 'Bus 132', headsign: 'Malden' }), 'Did you get on the 7:40am Bus 132?');
  assert.equal(ask({ label: 'CR Haverhill', headsign: 'Haverhill', track: '5' }), 'Did you get on the 7:40am Haverhill Line?');
  assert.equal(ask({ label: '132' }), 'Did you get on the 7:40am 132?'); // the server's fixtures label by route id
});

test('The bell: pinned target, asked at departure', () => {
  const trip = homeToOffice;
  const buses = [veh('b1', '07:12', '07:26'), veh('b2', '07:40', '07:54')];
  const trains = [veh('o1', '07:31', '07:46'), veh('o3', '08:00', '08:15')];
  const rowsAt = (t, en) => tripRows(trip, [buses, trains], 0, at(t), 1, 4, en);
  const [r1, r2] = rowsAt('07:00', null);

  // From the normal list: kind 'track', no at-stop time.
  const tracked = pinTarget(null, r2, at('07:00'));
  assert.deepEqual([tracked.kind, tracked.pinned, tracked.bell, tracked.target.key, tracked.atStop], ['track', true, true, 'b2', undefined]);
  assert.equal(enRouteStatus(tracked, at('07:00')), 'Tracking 132 7:40am');
  // Not re-targeted when b1 departs; no 30-min cap before b2 departs.
  let s = advanceEnRoute(tracked, rowsAt('07:12', null), at('07:12'));
  assert.deepEqual([s.ride, s.target.key], [undefined, 'b2']);
  assert.equal(enRouteActive(s, 10, at('07:39')), true);
  // At b2's departure: asked, not boarded; the question stays ASK_MINUTES.
  s = advanceEnRoute(s, rowsAt('07:40', null), at('07:40'));
  assert.deepEqual([s.ride, s.asking, s.target.key], [undefined, { dep: at('07:40') }, 'b2']);
  assert.equal(enRouteStatus(s, at('07:41')), 'Did you get on the 7:40am 132?'); // a bus label: unchanged by lineLabel
  assert.equal(advanceEnRoute(s, rowsAt('07:50', null), at('07:50')), s);
  assert.equal(enRouteActive(s, 10, at('08:09')), true);
  assert.equal(enRouteActive(s, 10, at('08:10')), false);
  // Yes: the ride from the departure; "Missed it": plain tracking ends.
  const yes = answerBoarding(s, true);
  assert.deepEqual([yes.ride.boardedAt, yes.ride.legs.map(l => l.tripId), yes.pinned, yes.bell, yes.asking, yes.target], [at('07:40'), ['b2', 'o3'], undefined, undefined, undefined, undefined]);
  assert.equal(answerBoarding(s, false), null);
  assert.equal(answerBoarding(tracked, true), tracked); // nothing asked
  // The card's Yes / Missed it (`dep` in seconds): only for the open question's departure, within 5 min.
  const sec = hhmm => at(hhmm) / 1000;
  assert.deepEqual([sec('07:40'), sec('07:45'), sec('07:35'), sec('07:46'), sec('07:34')].map(d => askAnswerMatches(s, d)), [true, true, true, false, false]);
  assert.equal(askAnswerMatches(tracked, sec('07:40')), false); // nothing asked (closed or answered)
  assert.equal(askAnswerMatches(s, NaN), false);
  assert.equal(askAnswerMatches(null, sec('07:40')), false);

  // Keeping an en-route state; "Leaving now" afterwards keeps the pin and the bell.
  const stop = startEnRoute('stop', at('07:05'), 5);
  const pinned = pinTarget(stop, r2, at('07:06'));
  assert.deepEqual([pinned.kind, pinned.atStop, pinned.target.key], ['stop', at('07:05'), 'b2']);
  const leaving = startEnRoute('leaving', at('07:08'), 5, tracked);
  assert.deepEqual([leaving.pinned, leaving.bell, leaving.target.key], [true, true, 'b2']);
  // Unpinning: plain tracking ends; an en-route state stays, without the pin.
  assert.equal(unpinTarget(tracked), null);
  assert.deepEqual(unpinTarget(pinned), { kind: 'stop', at: stop.at, atStop: at('07:05') });
  assert.deepEqual([unpinTarget(leaving).kind, unpinTarget(leaving).pinned, unpinTarget(leaving).target], ['leaving', undefined, undefined]);
  // After "Leaving now": boards when reachable, else asks; "Missed it" keeps the en-route state.
  const ok = advanceEnRoute(pinned, rowsAt('07:40', pinned), at('07:40'));
  assert.deepEqual([ok.ride.boardedAt, ok.pinned, ok.bell, ok.target], [at('07:40'), undefined, undefined, undefined]);
  const late = pinTarget({ kind: 'leaving', at: at('07:10'), atStop: at('07:15') }, r1, at('07:10'));
  const asked = advanceEnRoute(late, rowsAt('07:12', late), at('07:12'));
  assert.deepEqual([asked.ride, asked.asking], [undefined, { dep: at('07:12') }]);
  assert.deepEqual(answerBoarding(asked, false), { kind: 'leaving', at: at('07:10'), atStop: at('07:15') });
  // A new pin replaces an asked one.
  assert.equal(pinTarget(asked, r2, at('07:13')).asking, undefined);

  // Saved pins from before the bell are dropped (an en-route state stays, unpinned).
  const old = { 0: { ...tracked, bell: undefined, name: 'A' }, 1: { ...pinned, bell: undefined, name: 'B' }, 2: { ...tracked, name: 'C' }, 3: { kind: 'track', at: 1, ride: { legs: [] }, pinned: true, name: 'D' } };
  assert.deepEqual(migrateEnRoute(old), { 1: { kind: 'stop', at: stop.at, atStop: at('07:05'), name: 'B' }, 2: old[2], 3: old[3] });
});

test('transfer outlook, auto re-plan, and switching to a later vehicle', () => {
  const { transfers } = tripShape(homeToOffice); // transfer 5
  const buses = [veh('b1', '07:12', '07:26'), veh('b2', '07:40', '07:54')];
  const trains = [veh('o0', '07:28', '07:43'), veh('o1', '07:31', '07:46'), veh('o2', '07:36', '07:51'), veh('o3', '08:00', '08:15')];
  const leg = (v, route) => ({ route, label: route, color: null, tripId: v.tripId, dep: v.dep, arr: v.arr, source: 'scheduled' });
  const ride = (bus, train) => ({ boardedAt: bus.dep, legs: [leg(bus, 'Bus 132'), leg(train, 'Orange')] });
  const riding0 = { kind: 'riding', leg: 0 };
  const vs = [buses, trains];
  const now = at('07:20');

  // Comfortable / tight (b1 arrives 07:26 + 5 = 07:31).
  const ok = transferOutlook(ride(buses[0], trains[2]), riding0, [buses, [trains[0], trains[2], trains[3]]], transfers, now);
  assert.deepEqual([ok.leg, ok.margin, ok.missedDep, ok.none], [1, 5 * MIN, null, false]);
  assert.deepEqual(outlookText(ok, ride(buses[0], trains[2]), now), { text: 'Then Orange Line at 7:36am · 5 min to spare', warn: false, late: false });
  const tight = transferOutlook(ride(buses[0], trains[1]), riding0, vs, transfers, now);
  assert.equal(outlookText(tight, ride(buses[0], trains[1]), now).text, 'Then Orange Line at 7:31am · tight');
  // In the transfer, under the headline: no vehicle or time (the line without a headsign).
  assert.deepEqual(outlookText(ok, ride(buses[0], trains[2]), now, { transfer: true }), { text: 'Orange Line · 5 min to spare', warn: false, late: false });
  assert.deepEqual(outlookText(tight, ride(buses[0], trains[1]), now, { transfer: true }), { text: 'Orange Line · tight', warn: true, late: false });
  // Under the transfer time but after the arrival (o0 leaves 07:28, b1 arrives 07:26): kept, tight
  // (the transfer time is an estimate).
  const r0 = ride(buses[0], trains[0]);
  const short = transferOutlook(r0, riding0, vs, transfers, now);
  assert.deepEqual([short.legs[1].tripId, short.missedDep, short.margin], ['o0', null, -3 * MIN]);
  assert.equal(outlookText(short, r0, now).text, 'Then Orange Line at 7:28am · tight');
  // Missed: leaves before the arrival (z0 at 07:25); earliest feasible after 07:31 is o1, never an earlier vehicle.
  const z0 = veh('z0', '07:25', '07:40');
  const r = ride(buses[0], z0);
  const missed = transferOutlook(r, riding0, [buses, [z0, ...trains]], transfers, now);
  assert.deepEqual([missed.legs[1].tripId, missed.missedDep, missed.margin], ['o1', at('07:25'), 0]);
  assert.equal(outlookText(missed, r, now).text, 'Then Orange Line at 7:31am (missed 7:25am)');
  assert.equal(outlookText(missed, r, now, { transfer: true }).text, 'Orange Line (missed 7:25am)');
  // Missed and none are red (`late`), tight amber only.
  assert.deepEqual([outlookText(missed, r, now).warn, outlookText(missed, r, now).late], [true, true]);
  assert.deepEqual([outlookText(tight, ride(buses[0], trains[1]), now).warn, outlookText(tight, ride(buses[0], trains[1]), now).late], [true, false]);
  assert.deepEqual(outlookText({ ...missed, none: true }, r, now), { text: 'No connection after 7:31am', warn: true, late: true });
  // After the switch is stored, the text keeps saying what was missed.
  const stored = { ...r, legs: missed.legs, missed: { leg: 1, dep: at('07:25') } };
  assert.equal(outlookText(transferOutlook(stored, riding0, vs, transfers, now), stored, now).text, 'Then Orange Line at 7:31am (missed 7:25am)');
  // Also missed: already left (during the transfer, o0 at 07:28 seen at 07:29).
  assert.equal(transferOutlook(r0, { kind: 'transfer', leg: 1 }, vs, transfers, at('07:29')).missedDep, at('07:28'));
  // Also during the transfer; nothing after the last train; no next leg.
  const late = { ...ride(buses[1], trains[3]), legs: [{ ...leg(buses[1], 'Bus 132'), arr: at('08:10') }, leg(trains[3], 'Orange')] };
  const none = transferOutlook(late, { kind: 'transfer', leg: 1 }, vs, transfers, now);
  assert.equal(none.none, true);
  assert.equal(outlookText(none, late, now).text, 'No connection after 8:15am');
  assert.equal(outlookText(none, late, now, { transfer: true }).text, 'No connection after 8:15am');
  assert.equal(transferOutlook(r, { kind: 'riding', leg: 1 }, vs, transfers), null);
  assert.equal(transferOutlook(r, { kind: 'walking', leg: 2 }, vs, transfers), null);

  // Earlier connection: the planned o3 (8:00) still works, but o1 (7:31) is catchable: switch,
  // silently (no missedDep), even when tight.
  const slow = ride(buses[0], trains[3]);
  const earlier = transferOutlook(slow, riding0, vs, transfers, now);
  assert.deepEqual([earlier.earlier, earlier.legs[1].tripId, earlier.margin, earlier.missedDep], [true, 'o1', 0, null]);
  assert.equal(outlookText(earlier, slow, now).text, 'Then Orange Line at 7:31am · tight');
  // Under EARLIER_MIN sooner: kept.
  const near = [buses, [veh('p1', '07:35', '07:50'), veh('p2', '07:36', '07:51')]];
  const kept = transferOutlook(ride(buses[0], near[1][1]), riding0, near, transfers, now);
  assert.deepEqual([kept.earlier, kept.legs[1].tripId], [undefined, 'p2']);
  // The rider's pick (`picked`) is kept even with an earlier catchable vehicle.
  const pickedRide = { ...slow, legs: [slow.legs[0], { ...slow.legs[1], picked: true }] };
  const keptPick = transferOutlook(pickedRide, riding0, vs, transfers, now);
  assert.deepEqual([keptPick.earlier, keptPick.legs[1].tripId], [undefined, 'o3']);
  // In the transfer with `needed` past: a vehicle that already left isn't picked.
  const waiting = ride(buses[0], trains[3]);
  const atPlatform = transferOutlook(waiting, { kind: 'transfer', leg: 1 }, vs, transfers, at('07:33'));
  assert.deepEqual([atPlatform.earlier, atPlatform.legs[1].tripId], [true, 'o2']);

  // Other vehicles of a leg: left in the last 15 min, earlier or later than the assumed one.
  assert.deepEqual(otherVehicles(buses, leg(buses[0], 'Bus 132'), at('07:45')).map(v => v.tripId), ['b2']);
  assert.deepEqual(otherVehicles(buses, leg(buses[0], 'Bus 132'), at('07:39')), []);
  assert.deepEqual(otherVehicles(trains, leg(trains[1], 'Orange'), at('07:37')).map(v => v.tripId), ['o0', 'o2']);
  assert.deepEqual(otherVehicles(trains, leg(trains[1], 'Orange'), at('07:44')).map(v => v.tripId), ['o2']); // o0 left 16 min ago
  // On a later leg, not before the previous leg's arrival (b1 arrives 07:26): o0 leaves 07:28, kept.
  assert.deepEqual(otherVehicles(trains, leg(trains[1], 'Orange'), at('07:37'), at('07:26')).map(v => v.tripId), ['o0', 'o2']);
  assert.deepEqual(otherVehicles(trains, leg(trains[1], 'Orange'), at('07:37'), at('07:28')).map(v => v.tripId), ['o2']);
  assert.deepEqual(otherVehicles(trains, leg(trains[2], 'Orange'), at('07:37'), at('07:31')), []);
  assert.deepEqual([vehicleNoun(leg(buses[0], 'Bus 132')), vehicleNoun(leg(trains[0], 'Orange')), vehicleNoun({ label: 'Silver SL1' })], ['bus', 'train', 'bus']);
  // Switching re-plans the later legs from the new arrival (07:54 + 5 → o3 at 08:00); the switched
  // leg is the rider's pick, the re-planned ones aren't.
  const sw = switchLeg(stored, 0, buses[1], vs, transfers);
  assert.deepEqual([sw.legs.map(l => l.tripId), sw.boardedAt, sw.missed], [['b2', 'o3'], at('07:40'), undefined]);
  assert.deepEqual(sw.legs.map(l => l.picked), [true, undefined]);
  const sw2 = switchLeg(sw, 1, trains[3], vs, transfers);
  assert.deepEqual(sw2.legs.map(l => l.picked), [true, true]);
  assert.equal('picked' in onVehicle(sw2.legs[1], trains[2]), false); // a new vehicle isn't the pick
  // Connection choices: up to 4 of the next leg from a time, other than the planned one.
  const many = [...trains, veh('o4', '08:10', '08:25'), veh('o5', '08:20', '08:35')];
  assert.deepEqual(connectionChoices(many, leg(trains[2], 'Orange'), at('07:29')).map(v => v.tripId), ['o1', 'o3', 'o4', 'o5']);
  assert.deepEqual(connectionChoices(trains, leg(trains[3], 'Orange'), at('07:26')).map(v => v.tripId), ['o0', 'o1', 'o2']);
  // In the transfer, first the ones that already left after the previous leg's arrival (as otherVehicles), then from now.
  assert.deepEqual(connectionChoices(many, leg(trains[3], 'Orange'), at('07:37'), at('07:26')).map(v => v.tripId), ['o0', 'o1', 'o2', 'o4', 'o5']);
  assert.deepEqual(connectionChoices(many, leg(trains[3], 'Orange'), at('07:37'), at('07:31')).map(v => v.tripId), ['o2', 'o4', 'o5']);
  assert.deepEqual(connectionChoices(many, leg(trains[3], 'Orange'), at('07:44'), at('07:26')).map(v => v.tripId), ['o1', 'o2', 'o4', 'o5']); // o0 left 16 min ago
});

test('rideStops: remaining stops to the drop-off and the vehicle', () => {
  const pred = (stop, seq, t) => ({ attributes: { arrival_time: iso(t), departure_time: iso(t), stop_sequence: seq },
    relationships: { stop: { data: { id: stop } }, vehicle: { data: { id: 'v1' } } } });
  const stop = (id, name, parent) => ({ type: 'stop', id, attributes: { name },
    relationships: { parent_station: { data: parent ? { id: parent } : null } } });
  const vehicle = (status, seq) => ({ type: 'vehicle', id: 'v1', attributes: { current_status: status, current_stop_sequence: seq } });
  const doc = (v, ...extra) => ({
    data: [pred('70030', 120, '07:40'), pred('70026', 100, '07:35'), pred('70028', 110, '07:37'), pred('70036', 130, '07:44'), ...extra],
    included: [stop('70026', 'Sullivan Square', 'place-sull'), stop('70028', 'Malden Center', 'place-mlmnl'),
      stop('70030', 'Wellington', 'place-welln'), stop('70036', 'Oak Grove', 'place-ogmnl'), ...(v ? [v] : [])],
  });
  const r = rideStops(doc(vehicle('IN_TRANSIT_TO', 100)), 'place-ogmnl', at('07:30'));
  assert.deepEqual(r.vehicle, { status: 'IN_TRANSIT_TO', name: 'Sullivan Square', atDropOff: false });
  assert.deepEqual(r.stops.map(x => [x.name, x.dropOff]), [
    ['Sullivan Square', false], ['Malden Center', false], ['Wellington', false], ['Oak Grove', true]]);
  assert.equal(r.stops[3].time, at('07:44'));
  assert.equal(r.stops[0].last, at('07:35')); // the later of arrival and departure: a stop is listed until 30 s after it
  // Drop-off by child id; stops after it are cut; stale entries skipped; no vehicle.
  const after = pred('70099', 140, '07:47');
  const r2 = rideStops(doc(null, after), '70030', at('07:36'));
  assert.deepEqual(r2.stops.map(x => x.name), ['Malden Center', 'Wellington']);
  assert.equal(r2.vehicle, null);
  // Stopped at a stop: named by the vehicle, not listed (kept while its departure is ahead).
  const stopped = rideStops(doc(vehicle('STOPPED_AT', 110)), 'place-ogmnl', at('07:30'));
  assert.equal(stopped.vehicle.name, 'Malden Center');
  assert.deepEqual(stopped.stops.map(x => x.name), ['Sullivan Square', 'Wellington', 'Oak Grove']);
  const dwell = { ...pred('70026', 100, '07:35'), attributes: { arrival_time: iso('07:35'), departure_time: iso('07:38'), stop_sequence: 100 } };
  const d = doc(null);
  d.data[1] = dwell;
  assert.equal(rideStops(d, 'place-ogmnl', at('07:37')).stops[0].name, 'Sullivan Square');
  assert.equal(rideStops(d, 'place-ogmnl', at('07:37')).stops[0].last, at('07:38'));
  assert.equal(rideStops(doc(null), 'place-state', at('07:30')), null);
  assert.equal(rideStops(null, 'place-ogmnl', at('07:30')), null);
  // Stopped at the drop-off (a child platform of it).
  assert.equal(rideStops(doc(vehicle('STOPPED_AT', 130)), 'place-ogmnl', at('07:30')).vehicle.atDropOff, true);
  assert.equal(rideStops(doc(vehicle('IN_TRANSIT_TO', 130)), 'place-ogmnl', at('07:30')).vehicle.atDropOff, false);
});

test('rideStops: the stops left start after the boarding stop; the vehicle before leaving it is `boarding`', () => {
  const pred = (stop, seq, t) => ({ attributes: { arrival_time: iso(t), departure_time: iso(t), stop_sequence: seq },
    relationships: { stop: { data: { id: stop } }, vehicle: { data: { id: 'v1' } } } });
  const stop = (id, name, parent) => ({ type: 'stop', id, attributes: { name },
    relationships: { parent_station: { data: parent ? { id: parent } : null } } });
  const vehicle = (status, seq) => ({ type: 'vehicle', id: 'v1', attributes: { current_status: status, current_stop_sequence: seq } });
  // Wonderland side: Wood Island (90), Airport (100, boarding), Maverick, Aquarium, State (drop-off).
  const doc = (v, from = 0) => ({
    data: [pred('70043', 90, '11:48'), pred('70045', 100, '11:50'), pred('70047', 110, '11:52'), pred('70049', 120, '11:55'), pred('70051', 130, '11:56')].slice(from),
    included: [stop('70043', 'Wood Island', 'place-wimnl'), stop('70045', 'Airport', 'place-aport'), stop('70047', 'Maverick', 'place-mvbcl'),
      stop('70049', 'Aquarium', 'place-aqucl'), stop('70051', 'State', 'place-state'), ...(v ? [v] : [])],
  });
  const names = r => r.stops.map(x => x.name);
  // Approaching the boarding stop (by parent station or platform id): it isn't listed; the vehicle is there.
  for (const board of ['place-aport', '70045']) {
    const r = rideStops(doc(vehicle('INCOMING_AT', 100)), 'place-state', at('11:49'), board);
    assert.deepEqual(names(r), ['Maverick', 'Aquarium', 'State']);
    assert.deepEqual(r.vehicle, { status: 'INCOMING_AT', name: 'Airport', atDropOff: false, boarding: true });
  }
  // The stop the user saw twice (2026-11-10): Airport a minute past, still in the doc.
  assert.deepEqual(names(rideStops(doc(vehicle('IN_TRANSIT_TO', 100)), 'place-state', at('11:50') + 20_000, 'place-aport')), ['Maverick', 'Aquarium', 'State']);
  // Stopped at the boarding stop: no "At Airport" on the bar; `boarding` names it.
  const stopped = rideStops(doc(vehicle('STOPPED_AT', 100)), 'place-state', at('11:49'), 'place-aport');
  assert.deepEqual(names(stopped), ['Maverick', 'Aquarium', 'State']);
  assert.deepEqual(stopped.vehicle, { status: 'STOPPED_AT', name: 'Airport', atDropOff: false, boarding: true });
  // Still before it (at Wood Island): named by the boarding stop; Wood Island isn't listed.
  const before = rideStops(doc(vehicle('STOPPED_AT', 90)), 'place-state', at('11:47'), 'place-aport');
  assert.deepEqual(names(before), ['Maverick', 'Aquarium', 'State']);
  assert.equal(before.vehicle.name, 'Airport');
  assert.equal(before.vehicle.boarding, true);
  // Past it: as before, no `boarding`.
  const past = rideStops(doc(vehicle('IN_TRANSIT_TO', 110)), 'place-state', at('11:50'), 'place-aport');
  assert.deepEqual(names(past), ['Maverick', 'Aquarium', 'State']);
  assert.deepEqual(past.vehicle, { status: 'IN_TRANSIT_TO', name: 'Maverick', atDropOff: false });
  // The boarding stop no longer in the doc: from the first stop listed.
  const gone = rideStops(doc(vehicle('IN_TRANSIT_TO', 110), 2), 'place-state', at('11:51'), 'place-aport');
  assert.deepEqual(names(gone), ['Maverick', 'Aquarium', 'State']);
  assert.equal(gone.vehicle.boarding, undefined);
  // No boarding stop given: from the first stop left.
  assert.deepEqual(names(rideStops(doc(null), 'place-state', at('11:49'))), ['Airport', 'Maverick', 'Aquarium', 'State']);
  // The drop-off isn't taken for the boarding stop; a boarding stop after the drop-off is ignored.
  assert.deepEqual(names(rideStops(doc(null), 'place-aqucl', at('11:47'), 'place-state')), ['Wood Island', 'Airport', 'Maverick', 'Aquarium']);
});

test('getOffText: only with the drop-off left; "Get off here" while stopped there', () => {
  const s = (name, dropOff = false) => ({ id: name, name, time: 0, dropOff });
  const three = [s('Sullivan Square'), s('Wellington'), s('Oak Grove', true)];
  assert.equal(getOffText({ vehicle: { status: 'STOPPED_AT', name: 'Malden Center', atDropOff: false }, stops: three }), null);
  assert.equal(getOffText({ vehicle: null, stops: [s('Oak Grove', true)] }), 'Next stop: get off');
  assert.equal(getOffText({ vehicle: { status: 'IN_TRANSIT_TO', name: 'Oak Grove', atDropOff: false }, stops: [s('Oak Grove', true)] }), 'Next stop: get off');
  assert.equal(getOffText({ vehicle: { status: 'STOPPED_AT', name: 'Oak Grove', atDropOff: true }, stops: [s('Oak Grove', true)] }), 'Get off here');
});

test('timelineSteps: walks, legs, each transfer\'s walk and time to spare, arrival; no Leave', () => {
  const buses = [veh('b1', '10:24', '10:34', 'live')];
  const trains = [veh('o1', '10:43', '10:57', 'live')];
  const [row] = tripRows(homeToOffice, [buses, trains], 0, at('10:00'), 1);
  const texts = steps => steps.map(s => (s.kind === 'leg' ? `[${s.leg.route} ${s.leg.source}]`
    : s.kind === 'end' ? `${s.label} ${formatTime(s.time, at('10:00'))}` : s.text));
  assert.deepEqual(texts(timelineSteps(row, homeToOffice, 1, at('10:00'))), [
    'Walk 5 min · 1 min early at the stop', '[132 live]', 'Walk 5 min · 4 min early', '[Orange live]', // no Leave: the row's header has it
    'Walk 10 min', 'Arrive 11:07am',
  ]);
  assert.equal(timelineSteps(row, homeToOffice, 0, at('10:00'))[0].text, 'Walk 5 min');
  // A headway next leg: "~" on the time to spare; a gap shorter than the walk: short.
  const headway = { ...row, legs: [row.legs[0], { ...row.legs[1], every: 6 }] };
  assert.equal(timelineSteps(headway, homeToOffice, 1, at('10:00'))[2].text, 'Walk 5 min · ~4 min early');
  const short = { ...row, legs: [row.legs[0], { ...row.legs[1], dep: row.legs[0].arr + 3 * 60_000 }] };
  assert.equal(timelineSteps(short, homeToOffice, 1, at('10:00'))[2].text, 'Walk 5 min · 2 min short');
  // En route: no first walk.
  assert.equal(texts(timelineSteps({ ...row, enRoute: true }, homeToOffice, 1, at('10:00')))[0], '[132 live]');
  // No walks configured: slack only, then "Arrive"; the 5 min transfer with a 30 s gap: short (rounded down).
  const bare = { legs: homeToOffice.legs.filter(l => l.kind !== 'walk') };
  const tight = { ...row, legs: [row.legs[0], { ...row.legs[1], dep: row.legs[0].arr + 30_000 }], eta: at('10:57') };
  assert.deepEqual(texts(timelineSteps(tight, bare, 1, at('10:00'))), [
    '1 min early at the stop', '[132 live]', 'Walk 5 min · 5 min short', '[Orange live]', 'Arrive 10:57am',
  ]);
  assert.equal(timelineSteps(tight, bare, 0, at('10:00'))[0].kind, 'leg');

  // With stop names: each leg's first and last stop (the walks stay short), and its duration.
  const names = stopNames(
    doc([], [stopInc('25996'), stopInc('5991'), stopInc('70036', 'place-ogmnl'), stopInc('70022', 'place-state')]
      .map((st, i) => ({ ...st, attributes: { name: ['Main St @ South St', 'Washington St opp Oak Grove Sta', 'Oak Grove', 'State'][i] } }))));
  assert.deepEqual([names.get('place-ogmnl'), names.get('70036'), names.get('5991')], ['Oak Grove', 'Oak Grove', 'Washington St opp Oak Grove Sta']);
  const named = timelineSteps(row, homeToOffice, 1, at('10:00'), names);
  assert.deepEqual(texts(named), texts(timelineSteps(row, homeToOffice, 1, at('10:00'))));
  assert.deepEqual([named[1].from, named[1].to, named[1].minutes, named[3].from, named[3].to, named[3].minutes],
    ['Main St @ South St', 'Washington St opp Oak Grove Sta', '10 min', 'Oak Grove', 'State', '14 min']);
  assert.deepEqual([timelineSteps(row, homeToOffice, 1, at('10:00'))[1].from, timelineSteps(row, homeToOffice, 1, at('10:00'))[3].to], [null, null]);
  // Walking icons: walks over 0 min and every transfer; none for slack only or "Arrive".
  const walking = steps => steps.filter(st => st.kind === 'walk').map(st => !!st.walking);
  assert.deepEqual(walking(named), [true, true, true]);
  assert.deepEqual(walking(timelineSteps(tight, bare, 1, at('10:00'))), [false, true]);
  assert.deepEqual(walking(timelineSteps({ ...row, enRoute: true }, homeToOffice, 1, at('10:00'))), [true, true]);
});

test('tripRows: only the most recent missed ride', () => {
  const trip = { legs: [{ kind: 'walk', minutes: 5 }, homeToOffice.legs[1]] };
  const buses = [veh('b1', '07:30', '07:40'), veh('b2', '07:33', '07:43'), veh('b3', '07:50', '08:00')];
  assert.deepEqual(tripRows(trip, [buses], 0, at('07:36'), 1).map(r => [r.key, !!r.missed]), [['b2', true], ['b3', false]]);
});

test('rememberLive and withRemembered keep a departed ride on its last live time', () => {
  const live = [veh('b2', '07:42', '07:52', 'live')];
  let mem = rememberLive(null, [live], at('07:30'));
  // The prediction is gone after it leaves: the memory keeps it.
  mem = rememberLive(mem, [[]], at('07:43'));
  const scheduled = [veh('b2', '07:40', '07:50'), veh('b1', '07:41', '07:51'), veh('b3', '08:10', '08:20', 'live')];
  assert.deepEqual(withRemembered([scheduled], mem)[0].map(v => [v.tripId, v.dep, v.source]),
    [['b1', at('07:41'), 'scheduled'], ['b2', at('07:42'), 'live'], ['b3', at('08:10'), 'live']]);
  // A current prediction wins over the memory.
  const predicted = [veh('b2', '07:44', '07:54', 'live')];
  assert.equal(withRemembered([predicted], mem)[0][0].dep, at('07:44'));
  // Dropped 30 min after it left.
  assert.equal(rememberLive(mem, [[]], at('08:12'))[0].size, 0);
  assert.deepEqual(withRemembered([scheduled], null), [scheduled]);
});

test('isSubwayRoute: heavy and light rail by route id', () => {
  for (const id of ['Red', 'Orange', 'Blue', 'Mattapan', 'Green-B', 'Green-E']) assert.equal(isSubwayRoute(id), true, id);
  for (const id of ['132', '741', 'CR-Haverhill', 'Boat-F4', 'Green']) assert.equal(isSubwayRoute(id), false, id);
});

// State, toward Oak Grove, 10:05pm (live API, 2026-10-09): the 10:09pm train is predicted only as
// ADDED-1584988985 (10:09:05), its scheduled trip 77822004 (10:09) has no prediction; 77822012
// (10:14) is predicted at 10:21.
test('predictionsFirst: on a subway leg, unpredicted scheduled trips give way to live ones', () => {
  const orange = officeToHome.legs[1];
  const bus = officeToHome.legs[3];
  const now = at('22:05');
  const vs = [veh('77822092', '22:03', '22:18'), { ...veh('ADDED-1584988985', '22:09', '22:24'), dep: at('22:09') + 5000, source: 'live', added: true },
    veh('77822004', '22:09', '22:24'), veh('77822020', '22:19', '22:34'), veh('77822012', '22:21', '22:36', 'live'),
    veh('77822036', '22:30', '22:45')];
  // 10:03 (before now, before the first live time) and 10:30 (after the last) stay.
  assert.deepEqual(predictionsFirst(vs, orange, now).map(v => v.tripId), ['77822092', 'ADDED-1584988985', '77822012', '77822036']);
  // A bus leg, or no live times: unchanged.
  assert.deepEqual(predictionsFirst(vs, bus, now), vs);
  const sched = vs.filter(v => v.source !== 'live');
  assert.deepEqual(predictionsFirst(sched, orange, now), sched);
  // A leg with `also` routes counts only if all are subway.
  assert.deepEqual(predictionsFirst(vs, { ...orange, also: ['132'] }, now), vs);
});

test('subwayHeadway: gaps between scheduled departures in the next hour on a subway leg without predictions', () => {
  const orange = officeToHome.legs[1];
  const now = at('22:00');
  const every6 = ['22:03', '22:09', '22:15'].map((d, i) => veh(`s${i}`, d, d));
  assert.equal(subwayHeadway(every6, orange, now), '6');
  const mixed = ['21:50', '22:05', '22:13', '22:26', '23:30'].map((d, i) => veh(`s${i}`, d, d));
  assert.equal(subwayHeadway(mixed, orange, now), '8–13'); // 9:50 (past) and 11:30 (after the hour) don't count
  // A bus leg, any live vehicle, or fewer than two departures in the hour: none.
  assert.equal(subwayHeadway(every6, officeToHome.legs[3], now), null);
  assert.equal(subwayHeadway([...every6, veh('l', '22:20', '22:35', 'live')], orange, now), null);
  assert.equal(subwayHeadway([veh('a', '22:03', '22:18'), veh('b', '23:30', '23:45')], orange, now), null);
  // Two branches at the same minute (Green Line) aren't a 0-min gap.
  assert.equal(subwayHeadway(['22:03', '22:03', '22:09'].map((d, i) => veh(`s${i}`, d, d)), orange, now), '6');
});

test('tripVehicles: a subway leg with predictions fetched but none tags its vehicles with the headway', () => {
  const transit = [officeToHome.legs[1]];
  const included = [stopInc('70023', 'place-state'), stopInc('70036', 'place-ogmnl')];
  const sched = doc([rec('schedule', 's1', '70023', '22:09', '22:09'), rec('schedule', 's1', '70036', '22:24', '22:24'),
    rec('schedule', 's2', '70023', '22:15', '22:15'), rec('schedule', 's2', '70036', '22:30', '22:30')], included);
  const every = vs => vs[0].map(v => [v.tripId, v.source, v.every]);
  assert.deepEqual(every(tripVehicles(transit, [mergeTrips(doc([]), sched)], null, at('22:05'))), [['s1', 'scheduled', '6'], ['s2', 'scheduled', '6']]);
  // Predictions not fetched (offline, the next service day): plain schedules.
  assert.deepEqual(every(tripVehicles(transit, [mergeTrips(null, sched)], null, at('22:05'))), [['s1', 'scheduled', undefined], ['s2', 'scheduled', undefined]]);
  // One predicted train: predictions first, no headway.
  const one = doc([rec('prediction', 's2', '70023', '22:16', '22:16'), rec('prediction', 's2', '70036', '22:31', '22:31')], included);
  assert.deepEqual(every(tripVehicles(transit, [mergeTrips(one, sched)], null, at('22:05'))), [['s2', 'live', undefined]]);
});

test('legTime, sourceText: "~" and "every N min" for a leg shown by its headway', () => {
  const now = at('22:00');
  assert.equal(legTime({ every: '6' }, at('22:09'), now), '~10:09pm');
  assert.equal(legTime({}, at('22:09'), now), '10:09pm');
  assert.equal(sourceText({ source: 'scheduled', every: '8–13' }), 'every 8–13 min');
  assert.equal(sourceText({ source: 'live' }), 'live');
});

test('headway legs: "~" on their times and what depends on them (timeline, outlook, pushes); live legs stay plain', () => {
  const now = at('17:00');
  const trains = [{ ...veh('o1', '17:17', '17:32'), every: '6' }];
  const buses = [veh('b1', '17:58', '18:10', 'live')];
  const [row] = tripRows(officeToHome, [trains, buses], 0, now, 1);
  assert.equal(row.legs[0].every, '6');
  const steps = timelineSteps(row, officeToHome, 1, now);
  assert.deepEqual(steps.filter(s => s.kind === 'leg').map(s => s.approx), [true, false]);
  assert.equal(steps.at(-1).approx, false); // arrival from the live bus
  const [last] = tripRows(homeToOffice, [[veh('b0', '17:20', '17:34', 'live')], [{ ...veh('o2', '17:45', '18:00'), every: '6' }]], 0, now, 1);
  assert.equal(timelineSteps(last, homeToOffice, 1, now).at(-1).approx, true);
  // Outlook, transfer headline, tracking status, reminder and stop alert texts.
  const ride = { boardedAt: at('17:20'), legs: last.legs };
  const outlook = { leg: 1, needed: at('17:39'), margin: 6 * MIN, legs: ride.legs, missedDep: null, none: false };
  assert.match(outlookText(outlook, ride, at('17:30')).text, /^Then Orange Line at ~5:45pm/);
  assert.deepEqual(rideHeadline({ kind: 'transfer', leg: 1 }, ride, at('17:36')), { text: 'Orange in 9 min', at: '~5:45pm' });
  assert.equal(enRouteStatus({ kind: 'track', target: { legs: row.legs } }, now), 'Tracking Orange Line ~5:17pm'); // no headsign here, see the bar test
  assert.equal(reminderText('leave', 'Home', row, now).body, 'Orange Line at ~5:17pm');
  assert.equal(rideAlertText({ kind: 'missed', leg: 1 }, { ride, outlook: { ...outlook, missedDep: at('17:39') }, walkAfter: 10, nowMs: at('17:40') }).body,
    'Next: Orange ~5:45pm · arrive ~6:10pm');
  assert.equal(checkRide(homeToOffice, { ...ride, legs: ride.legs.map(l => ({ ...l, every: 'x'.repeat(11) })) }, now), 'ride leg every is invalid');
});

test('tripVehicles: an ADDED train that has left stays live from memory; its scheduled twin stays out', () => {
  const transit = [officeToHome.legs[1]];
  const included = [stopInc('70023', 'place-state'), stopInc('70036', 'place-ogmnl')];
  const sched = doc([rec('schedule', 's1', '70023', '22:09', '22:09'), rec('schedule', 's1', '70036', '22:24', '22:24'),
    rec('schedule', 's2', '70023', '22:14', '22:14'), rec('schedule', 's2', '70036', '22:29', '22:29')], included);
  const before = doc([rec('prediction', 'ADDED-1', '70023', '22:09', '22:09', { schedule_relationship: 'ADDED' }),
    rec('prediction', 'ADDED-1', '70036', '22:24', '22:24', { schedule_relationship: 'ADDED' }),
    rec('prediction', 's2', '70023', '22:15', '22:15'), rec('prediction', 's2', '70036', '22:30', '22:30')], included);
  const live = mergeTrips(before, null);
  let mem = rememberLive(null, [legVehicles(live, transit[0])], at('22:05'));
  assert.equal(mem[0].get('ADDED-1').added, true);
  const ids = vs => vs[0].map(v => [v.tripId, v.source]);
  assert.deepEqual(ids(tripVehicles(transit, [mergeTrips(before, sched)], mem, at('22:05'))), [['ADDED-1', 'live'], ['s2', 'live']]);
  // 10:11pm: the ADDED train left (no board prediction); s2 is still predicted.
  const after = doc([rec('prediction', 'ADDED-1', '70036', '22:24', '22:24', { schedule_relationship: 'ADDED' }),
    rec('prediction', 's2', '70023', '22:15', '22:15'), rec('prediction', 's2', '70036', '22:30', '22:30')], included);
  mem = rememberLive(mem, [legVehicles(mergeTrips(after, null), transit[0])], at('22:11'));
  assert.deepEqual(ids(tripVehicles(transit, [mergeTrips(after, sched)], mem, at('22:11'))), [['ADDED-1', 'live'], ['s2', 'live']]);
  // Without the memory (e.g. just opened), the scheduled twin is all there is.
  assert.deepEqual(ids(tripVehicles(transit, [mergeTrips(after, sched)], null, at('22:11'))), [['s1', 'scheduled'], ['s2', 'live']]);
  // A remembered ADDED train not yet due but no longer predicted (cancelled) isn't added back.
  assert.deepEqual(ids(tripVehicles(transit, [mergeTrips(after, sched)], mem, at('22:08'))), [['s2', 'live']]);
});

test('countdownState boundaries', () => {
  const leave = at('08:00');
  const last = at('08:01');
  const dep = at('08:06');
  assert.equal(countdownState(at('07:56'), leave, last, dep), 'green');
  assert.equal(countdownState(at('07:57'), leave, last, dep), 'amber');
  assert.equal(countdownState(at('08:00'), leave, last, dep), 'hurry');
  assert.equal(countdownState(at('08:01'), leave, last, dep), 'missed');
  assert.equal(countdownState(at('08:10'), leave, last, dep), 'missed');
  assert.equal(countdownState(at('08:11'), leave, last, dep), 'hidden');
  assert.equal(countdownState(at('08:00'), null, last, dep), 'none');
});

test('retryDelayMs: 10 s doubling, capped at the poll interval', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(n => retryDelayMs(n, 120_000)), [10_000, 20_000, 40_000, 80_000, 120_000]);
  assert.equal(retryDelayMs(4, 60_000), 60_000);
});

test('rateLimitDelayMs: to the next whole minute + 1 s', () => {
  const m = Date.UTC(2026, 9, 5, 11, 0);
  assert.equal(rateLimitDelayMs(m), 61_000);
  assert.equal(rateLimitDelayMs(m + 20_000), 41_000);
  assert.equal(rateLimitDelayMs(m + 59_500), 1_500);
});

test('dataAgeText: the age once older than two poll intervals', () => {
  const t0 = at('07:00');
  assert.equal(dataAgeText(t0, 60_000, t0 + 114_000), null);
  assert.equal(dataAgeText(t0, 60_000, t0 + 150_000), '2 min ago');
  assert.equal(dataAgeText(t0, 120_000, t0 + 200_000), null);
  assert.equal(dataAgeText(t0, 120_000, t0 + 25 * 60_000), '25 min ago');
  assert.equal(dataAgeText(t0, 120_000, t0 + 65 * 60_000), '1h 05m ago');
});

test('shownStops: up to 5 as is; else next 2, the count, the last two; all when expanded', () => {
  const stops = n => Array.from({ length: n }, (_, i) => ({ id: `s${i}` }));
  assert.deepEqual(shownStops(stops(5)), stops(5));
  assert.deepEqual(shownStops(stops(15)), [{ id: 's0' }, { id: 's1' }, { more: 11 }, { id: 's13' }, { id: 's14' }]);
  assert.deepEqual(shownStops(stops(6)), [{ id: 's0' }, { id: 's1' }, { more: 2 }, { id: 's4' }, { id: 's5' }]);
  assert.deepEqual(shownStops(stops(15), true), stops(15));
});

test('pageVersion and isNewerPage: the footer version of a fetched page', () => {
  const page = v => `<main><footer class="version">${v}</footer></main>`;
  assert.equal(pageVersion(page('Version 2026-10-02 · c712cb1543')), 'Version 2026-10-02 · c712cb1543');
  assert.equal(pageVersion('<h1>Not found</h1>'), null);
  assert.equal(isNewerPage(page('Version B'), 'Version A'), true);
  assert.equal(isNewerPage(page('Version A'), 'Version A'), false);
  assert.equal(isNewerPage('<h1>Application failed to respond</h1>', 'Version A'), false);
});

test('pullOffset: half the finger distance, capped, never negative', () => {
  assert.equal(pullOffset(0), 0);
  assert.equal(pullOffset(-30), 0);
  assert.equal(pullOffset(100), 50);
  assert.equal(pullOffset(500), PULL_MAX);
});

test('pollIntervalMs: 60s within 15 minutes of leave-by, otherwise 120s', () => {
  const dep = at('09:00');
  assert.equal(pollIntervalMs([{ leaveBy: at('08:45'), lastChance: dep }], at('08:30')), 60_000);
  assert.equal(pollIntervalMs([{ leaveBy: at('08:46'), lastChance: dep }], at('08:30')), 120_000);
  assert.equal(pollIntervalMs([], at('08:30')), 120_000);
});

test('fillRows tops up from the next service day without trip id collisions', () => {
  const trip = { legs: [{ kind: 'walk', minutes: 5 }, homeToOffice.legs[1]] };
  const tomorrow = hhmm => Date.parse(`2026-10-01T${hhmm}:00-04:00`);
  const today = [veh('b1', '23:32', '23:45')];
  // GTFS trip ids repeat across days: same id 'b1' tomorrow morning.
  const next = ['06:03', '06:33', '06:51'].map((t, i) => ({
    tripId: i === 0 ? 'b1' : `b${i + 1}`, dep: tomorrow(t), arr: tomorrow(t) + 10 * MIN, source: 'scheduled',
  }));
  const now = at('23:20');
  const rows = fillRows(tripRows(trip, [today], 0, now, 1), tripRows(trip, [next], 0, now, 1));
  assert.deepEqual(rows.map(r => r.key), ['b1', 'b1', 'b2', 'b3']);
  assert.deepEqual(rows.map(r => !!r.nextDay), [false, true, true, true]);
  assert.equal(rows[1].firstDep, tomorrow('06:03'));
  const full = [{ key: 'x' }, { key: 'y' }, { key: 'z' }];
  assert.deepEqual(fillRows(full, [{ key: 'n' }], 3).map(r => r.key), ['x', 'y', 'z']);
});

// ---------- alerts ----------

test('filterAlerts keeps service-impacting alerts on configured stops only', () => {
  const alert = (id, effect, entities, period = [{ start: iso('06:00'), end: null }]) => ({
    id, attributes: { effect, header: id, severity: 5, active_period: period, informed_entity: entities },
  });
  const alerts = doc([
    alert('jackson', 'STATION_ISSUE', [{ route: 'Orange', stop: 'place-jaksn' }]),
    alert('jackson-shuttle', 'SHUTTLE', [{ route: 'Orange', stop: 'place-jaksn' }]),
    alert('state-delay', 'DELAY', [{ route: 'Orange', stop: '70023' }]),
    alert('bus-detour', 'DETOUR', [{ route: '132' }]),
    alert('future', 'DETOUR', [{ route: '132' }], [{ start: iso('20:00'), end: null }]),
    alert('other-route', 'DELAY', [{ route: '137' }]),
  ]);
  const { routes, stops } = commuteEntities(officeToHome);
  const expanded = expandStops(stops, childToParentMap(doc([], [stopInc('70023', 'place-state')])));
  const ids = filterAlerts(alerts, routes, expanded, at('12:00')).map(a => a.id);
  assert.deepEqual(ids.sort(), ['bus-detour', 'state-delay']);
});

// ---------- formatting ----------

test('countdownLabel text per state', () => {
  assert.equal(countdownLabel('green', 12 * MIN + 30_000), 'Leave in 12 min');
  assert.equal(countdownLabel('amber', 150_000), 'Leave in 2 min');
  assert.equal(countdownLabel('amber', 59_000), 'Leave in <1 min');
  assert.equal(countdownLabel('hurry', 45_000), 'Departs in <1 min');
  assert.equal(countdownLabel('missed', 150_000), 'Departs in 2 min');
  assert.equal(countdownLabel('missed', 30_000), 'Departs in <1 min');
  assert.equal(countdownLabel('missed', -30_000), 'Missed · left <1 min ago');
  assert.equal(countdownLabel('missed', -3 * MIN - 10_000), 'Missed · left 3 min ago');
  assert.equal(countdownLabel('enroute', 150_000), 'Departs in 2 min');
  assert.equal(countdownLabel('none', 0), 'No connection');
});

test('targetRow: the pinned row, else the first row still to catch', () => {
  // leaveBy 07:10, lastChance 07:12, firstDep 07:15 for 'a'; each later row 30 min later.
  const row = (key, h, extra = {}) => ({ key, leaveBy: at(h), lastChance: at(h) + 2 * MIN, firstDep: at(h) + 5 * MIN, ...extra });
  const rows = [row('a', '07:10'), row('b', '07:40'), row('c', '08:10')];
  const key = (r) => r?.key ?? null;
  assert.equal(key(targetRow(rows, at('07:00'))), 'a'); // green
  assert.equal(key(targetRow(rows, at('07:08'))), 'a'); // amber
  assert.equal(key(targetRow(rows, at('07:11'))), 'a'); // red
  assert.equal(key(targetRow(rows, at('07:13'))), 'b'); // a missed
  // En route: the first reachable one; missed skipped.
  const en = rows.map(r => ({ ...r, leaveBy: null, enRoute: true }));
  assert.equal(key(targetRow(en, at('07:00'))), 'a');
  assert.equal(key(targetRow(en, at('07:12'))), 'b');
  // A pin wins; a missing pin or a pinned next-day row: none.
  assert.equal(key(targetRow(rows, at('07:00'), 'b')), 'b');
  assert.equal(key(targetRow(rows, at('07:00'), 'zz')), null);
  assert.equal(key(targetRow([row('a', '07:10', { nextDay: true })], at('07:00'), 'a')), null);
  // Only next-day rows: the first is the answer.
  assert.equal(key(targetRow([row('n1', '07:10', { nextDay: true }), row('n2', '07:40', { nextDay: true })], at('07:00'))), 'n1');
  // "No connection" skipped; all missed: none.
  assert.equal(key(targetRow([row('x', '07:10', { leaveBy: null }), row('b', '07:40')], at('07:00'))), 'b');
  assert.equal(key(targetRow(rows, at('08:13'))), null);
});

test('windowLabel formats trip windows for the setup list', () => {
  assert.equal(windowLabel(null), 'When chosen');
  assert.equal(windowLabel({ from: '06:00', to: '12:00' }), '6:00am–12:00pm');
  assert.equal(windowLabel({ from: '12:00', to: '24:00' }), '12:00pm–midnight');
  assert.equal(windowLabel({ from: '22:30', to: '02:15' }), '10:30pm–2:15am');
  assert.equal(windowLabel({ from: '00:00', to: '09:05' }), 'midnight–9:05am');
});

test('formatCountdown shows whole minutes, rounding down', () => {
  assert.equal(formatCountdown(7 * MIN + 10_000), '7 min'); // 7:10 left → 7
  assert.equal(formatCountdown(8 * MIN - 1_000), '7 min');
  assert.equal(formatCountdown(8 * MIN), '8 min');
  assert.equal(formatCountdown(59_000), '<1 min');
  assert.equal(formatCountdown(0), '0 min');
  assert.equal(formatCountdown(-5), '0 min');
  assert.equal(formatCountdown(60 * MIN + 59_000), '1h 00m');
  assert.equal(formatCountdown(62 * MIN + 3_000), '1h 02m');
});

test('formatTime is compact with am/pm, adding the weekday only across a date change', () => {
  const now = at('23:20');
  assert.equal(formatTime(at('23:32'), now), '11:32pm');
  assert.equal(formatTime(Date.parse('2026-10-01T06:03:00-04:00'), now), 'Thu 6:03am');
  assert.equal(formatTime(at('23:32')), '11:32pm');
  assert.equal(formatTime(at('12:05')), '12:05pm');
  assert.equal(formatTime(Date.parse('2026-10-01T00:10:00-04:00')), '12:10am');
});

// ---------- config vs. API ----------

// /stops?filter[route]&filter[direction_id]&include=child_stops fixtures, in trip order,
// modeled on live responses (132 lists child street stops, Orange lists parent stations).
const stopsDoc = stops => ({
  data: stops.map(s => (typeof s === 'string' ? { id: s } : {
    id: s.id, relationships: { child_stops: { data: s.children.map(id => ({ id })) } },
  })),
});
const liveStops = () => new Map([
  [stopsKey('132', 1), stopsDoc(['25989', '25996', '5991', 'place-mlmnl'])],
  [stopsKey('132', 0), stopsDoc(['place-mlmnl', '9326', '15982', '15989'])],
  [stopsKey('Orange', 0), stopsDoc([
    { id: 'place-ogmnl', children: ['70036'] }, { id: 'place-state', children: ['70022', '70023'] }, 'place-forhl'])],
  [stopsKey('Orange', 1), stopsDoc([
    'place-forhl', { id: 'place-state', children: ['70022', '70023'] }, { id: 'place-ogmnl', children: ['70036'] }])],
]);

test('stopQueries lists unique route/direction pairs', () => {
  assert.deepEqual(stopQueries(EXAMPLE).map(q => stopsKey(q.route, q.direction_id)).sort(),
    ['132/0', '132/1', 'Orange/0', 'Orange/1']);
});

test('checkStops accepts the example config and child platform ids', () => {
  assert.deepEqual(checkStops(EXAMPLE, liveStops()), []);
  const cfg = structuredClone(EXAMPLE);
  cfg.trips[1].legs[1].stop = '70023';
  assert.deepEqual(checkStops(cfg, liveStops()), []);
});

test('checkStops reports unknown stops, wrong direction, and unknown routes', () => {
  const badStop = structuredClone(EXAMPLE);
  badStop.trips[1].legs[3].stop = '99999';
  assert.deepEqual(checkStops(badStop, liveStops()),
    ['Trip "Office to home": route 132: stop "99999" is not served by route 132 in direction 0.']);
  // `only` checks a subset of trips but still labels them against the full list.
  assert.deepEqual(checkStops(badStop, liveStops(), [0]), []);
  assert.deepEqual(checkStops(badStop, liveStops(), [1]),
    ['Trip "Office to home": route 132: stop "99999" is not served by route 132 in direction 0.']);
  assert.deepEqual(stopQueries(badStop, [1]).map(q => stopsKey(q.route, q.direction_id)).sort(), ['132/0', 'Orange/1']);

  const swapped = structuredClone(EXAMPLE);
  swapped.trips[1].legs[1].direction_id = 0;
  assert.deepEqual(checkStops(swapped, liveStops()),
    ['Trip "Office to home": route Orange: stop "place-state" comes after alight "place-ogmnl" in direction 0; direction_id is probably wrong.']);

  const badRoute = structuredClone(EXAMPLE);
  badRoute.trips[0].legs[1].route = '999x';
  const errors = checkStops(badRoute, new Map([...liveStops(), [stopsKey('999x', 1), stopsDoc([])]]));
  assert.deepEqual(errors, ['Trip "Home to office": route 999x: no stops for route "999x" in direction 1; check route and direction_id.']);
});

test('tripLabel uses the name, adding the position for missing or shared names', () => {
  const trips = [{ name: 'Home' }, { name: 'Work' }, { name: ' Home ' }, { name: '' }, {}];
  assert.equal(tripLabel(trips, 1), 'Trip "Work"');
  assert.equal(tripLabel(trips, 0), 'Trip 1 "Home"');
  assert.equal(tripLabel(trips, 2), 'Trip 3 "Home"');
  assert.equal(tripLabel(trips, 3), 'Trip 4');
  assert.equal(tripLabel(trips, 4), 'Trip 5');
  assert.deepEqual(validateConfig({ trips: [{ legs: [] }] }),
    ['Trip 1: name is required.', 'Trip 1: needs at least one transit leg.']);
});

// ---------- setup form model ----------

test('tripToForm / formToTrip round-trip the example and simpler shapes', () => {
  for (const trip of EXAMPLE.trips) assert.deepEqual(formToTrip(tripToForm(trip)), trip);
  const form = tripToForm(officeToHome);
  assert.equal(form.walkBefore, 10);
  assert.equal(form.walkAfter, 5);
  assert.deepEqual(form.transit.map(t => [t.route, t.transferBefore]), [['Orange', 0], ['132', 5]]);

  const single = { name: 'Bus', legs: [homeToOffice.legs[1]] };
  assert.deepEqual(formToTrip(tripToForm(single)), single);
  // A missing transfer stays missing; a pinned timing leg survives.
  const route = r => ({ kind: 'transit', route: r, direction_id: 0, stop: `${r}-in`, alight: `${r}-out` });
  const three = { name: 'Three', timingLeg: 2, legs: [{ kind: 'walk', minutes: 2 }, route('A'), route('B'),
    { kind: 'transfer', minutes: 4 }, route('C')] };
  assert.deepEqual(formToTrip(tripToForm(three)), three);
});

test('routeLabel and searchRoutes', () => {
  const r = (id, type, short, long, order) => ({ id, attributes: { type, short_name: short, long_name: long, sort_order: order } });
  const routes = [r('132', 3, '132', 'Redstone Shopping Center - Malden Center Station', 51320),
    r('Orange', 1, '', 'Orange Line', 10020), r('Green-B', 0, 'B', 'Green Line B', 10032)];
  assert.deepEqual(routes.map(routeLabel), ['132', 'Orange Line', 'Green Line B']);
  assert.deepEqual(searchRoutes(routes).map(x => x.id), ['Orange', 'Green-B', '132']);
  assert.deepEqual(searchRoutes(routes, 'orange').map(x => x.id), ['Orange']);
  assert.deepEqual(searchRoutes(routes, ' MALDEN ').map(x => x.id), ['132']);
  assert.deepEqual(searchRoutes(routes, '13').map(x => x.id), ['132']);
  assert.deepEqual(searchRoutes(routes, 'bus').map(x => x.id), ['132']);
});

test('routeEnds', () => {
  const r = (type, long, dd) => ({ attributes: { type, long_name: long, direction_destinations: dd } });
  assert.equal(routeEnds(r(3, 'Redstone Shopping Center - Malden Center Station', ['Redstone', 'Malden Center'])),
    'Redstone Shopping Center - Malden Center Station');
  assert.equal(routeEnds(r(1, 'Orange Line', ['Forest Hills', 'Oak Grove'])), 'Forest Hills - Oak Grove');
  assert.equal(routeEnds(r(0, 'Green Line B', ['Boston College', 'Government Center'])), 'Boston College - Government Center');
  assert.equal(routeEnds(r(1, 'Orange Line', undefined)), '');
  const routes = [{ id: 'Red', attributes: { type: 1, long_name: 'Red Line', direction_destinations: ['Ashmont/Braintree', 'Alewife'] } }];
  assert.deepEqual(searchRoutes(routes, 'alewife').map(x => x.id), ['Red']);
});

test('shortRouteLabel and labelLegs', () => {
  const r = (id, type, short, long, color) => ({ id, attributes: { type, short_name: short, long_name: long, color } });
  const routes = [r('132', 3, '132', 'Redstone Shopping Center - Malden Center Station', 'FFC72C'),
    r('741', 3, 'SL1', 'Logan Airport Terminals - South Station', '7C878E'),
    r('708', 3, 'CT3', 'Beth Israel Deaconess Hospital - Andrew Station', 'FFC72C'),
    r('Orange', 1, '', 'Orange Line', 'ED8B00'), r('Green-B', 0, 'B', 'Green Line B', '00843D'),
    r('Mattapan', 0, '', 'Mattapan Line', 'DA291C')];
  assert.deepEqual(routes.map(shortRouteLabel), ['Bus 132', 'Silver SL1', 'Bus CT3', 'Orange', 'Green B', 'Mattapan']);

  const labeled = labelLegs(EXAMPLE, routes);
  assert.deepEqual(labeled.trips[0].legs.filter(l => l.kind === 'transit').map(l => [l.label, l.color]),
    [['Bus 132', 'FFC72C'], ['Orange', 'ED8B00']]);
  assert.deepEqual(validateConfig(labeled), []);
  // Unknown routes keep their stored look; stale labels are refreshed.
  const stale = structuredClone(labeled);
  stale.trips[0].legs[1].label = 'old';
  assert.equal(labelLegs(stale, routes).trips[0].legs[1].label, 'Bus 132');
  assert.equal(labelLegs(stale, []).trips[0].legs[1].label, 'old');
  // Labels and colors survive the setup form and reversing.
  for (const trip of labeled.trips) assert.deepEqual(formToTrip(tripToForm(trip)), trip);
  assert.deepEqual(reverseTrip(labeled.trips[0]).legs.filter(l => l.kind === 'transit').map(l => l.label), ['Orange', 'Bus 132']);
  const bad = structuredClone(labeled);
  bad.trips[0].legs[1].color = 'orange';
  assert.ok(validateConfig(bad).some(e => e.includes('.color')));
});

test('multi-route legs (also): config, labels, queries, vehicles', () => {
  const leg = { kind: 'transit', route: 'Green-B', also: ['Green-C', 'Green-D'], direction_id: 0, stop: 'place-gover', alight: 'place-pktrm' };
  const cfg = { trips: [{ name: 'Green', legs: [leg] }] };
  assert.deepEqual(validateConfig(cfg), []);
  assert.deepEqual(legRoutes(leg), ['Green-B', 'Green-C', 'Green-D']);
  assert.deepEqual([...commuteEntities(cfg.trips[0]).routes], ['Green-B', 'Green-C', 'Green-D']);
  assert.deepEqual(stopQueries(cfg).map(q => q.route), ['Green-B', 'Green-C', 'Green-D']);
  const bad = structuredClone(cfg);
  bad.trips[0].legs[0].also = ['Green-B'];
  assert.ok(validateConfig(bad).some(e => e.includes('.also')));
  // Labels: the shared part for the leg, each route's own for its vehicles.
  const route = (id, long) => ({ id, attributes: { type: 0, long_name: long, color: '00843D' } });
  const labeled = labelLegs(cfg, [route('Green-B', 'Green Line B'), route('Green-C', 'Green Line C'), route('Green-D', 'Green Line D')]).trips[0].legs[0];
  assert.deepEqual([labeled.label, labeled.color, labeled.routeLabels], ['Green', '00843D', { 'Green-B': 'Green B', 'Green-C': 'Green C', 'Green-D': 'Green D' }]);
  assert.deepEqual(formToTrip(tripToForm({ name: 'Green', legs: [labeled] })).legs[0], labeled);
  // Stop check covers every route: Green-D missing its stop list.
  const sd = ids => ({ data: ids.map(id => ({ id })) });
  const byKey = new Map([['Green-B/0', sd(['place-gover', 'place-pktrm'])], ['Green-C/0', sd(['place-gover', 'place-pktrm'])]]);
  assert.deepEqual(checkStops(cfg, byKey).length, 1);
  assert.ok(checkStops(cfg, byKey)[0].includes('Green-D'));
  // Vehicles carry their route; the planned leg names it.
  const routed = (r, route) => ({ ...r, relationships: { ...r.relationships, route: { data: { id: route } } } });
  const sched = doc([routed(rec('schedule', 't1', 'place-gover', '07:00', '07:00'), 'Green-D'), routed(rec('schedule', 't1', 'place-pktrm', '07:02', '07:02'), 'Green-D')]);
  const [v] = legVehicles(mergeTrips(null, sched), leg);
  assert.equal(v.route, 'Green-D');
  const planned = onVehicle({ label: 'Green', routeLabels: labeled.routeLabels }, v);
  assert.equal(vehicleLabel(planned), 'Green D');
  assert.equal(vehicleLabel({ label: 'Orange' }), 'Orange');
  assert.equal(servesInOrder(sd(['a', 'b', 'c']), 'a', 'c'), true);
  assert.equal(servesInOrder(sd(['a', 'b', 'c']), 'c', 'a'), false);
});

test('rail network: station search, reachable stations per branch, legs between stations', () => {
  const net = railNetwork(JSON.parse(readFileSync('test/browser/fixtures/rail-network.json', 'utf8')),
    JSON.parse(readFileSync('test/browser/fixtures/routes.json', 'utf8')).data);
  assert.deepEqual(net.lines.map(l => l.label), ['Red', 'Mattapan', 'Orange', 'Green B', 'Green C', 'Green D', 'Green E', 'Blue', 'CR Haverhill']);
  assert.deepEqual(networkStation(net, '70036')?.id, 'place-ogmnl'); // a platform
  assert.equal(networkStation(net, '5991'), null); // a bus stop
  assert.deepEqual(searchStations(net, 'park').map(s => s.name).slice(0, 1), ['Park Street']);
  assert.deepEqual(searchStations(net, ''), []);
  assert.ok(railStopsFrom(net).find(l => l.route === 'Orange').stops.some(s => s.id === 'place-ogmnl'));

  const brief = groups => groups.map(g => [g.label, g.direction, g.toward.join('/'), g.stations.length]);
  // Oak Grove: the end of the Orange Line, one way; the Haverhill Line both ways.
  assert.deepEqual(brief(reachableFrom(net, 'place-ogmnl')), [['Orange', 0, 'Forest Hills', 19], ['CR Haverhill', 0, 'Haverhill', 12], ['CR Haverhill', 1, 'North Station', 2]]);
  // JFK/UMass southbound: both branches in one group; Ashmont never reaches Quincy.
  const jfk = reachableFrom(net, 'place-jfk');
  assert.deepEqual(brief(jfk)[0], ['Red', 0, 'Braintree/Ashmont', 9]);
  assert.ok(!reachableFrom(net, 'place-asmnl').some(g => g.stations.some(s => s.id === 'place-qnctr')));
  assert.equal(legBetween(net, 'place-asmnl', 'place-qnctr'), null);
  // Government Center → Park Street: any Green branch; Kenmore only on some.
  const gov = reachableFrom(net, 'place-gover').find(g => g.label === 'Green' && g.direction === 0);
  assert.deepEqual(gov.stations.find(s => s.id === 'place-pktrm').routes, ['Green-B', 'Green-C', 'Green-D', 'Green-E']);
  assert.deepEqual(gov.stations.find(s => s.id === 'place-kencl').routes, ['Green-B', 'Green-C', 'Green-D']);
  assert.deepEqual(legBetween(net, 'place-gover', 'place-pktrm'), { route: 'Green-B', also: ['Green-C', 'Green-D', 'Green-E'], direction: 0 });
  assert.deepEqual(legBetween(net, '70036', 'place-dwnxg'), { route: 'Orange', also: [], direction: 0 });
  assert.deepEqual(legBetween(net, 'place-dwnxg', 'place-ogmnl'), { route: 'Orange', also: [], direction: 1 });
  // Trimming routes keeps at least one, the first kept becoming primary.
  const leg = { route: 'Green-B', also: ['Green-C', 'Green-D'] };
  assert.deepEqual(trimRoutes(leg, ['Green-C', 'Green-D']), { route: 'Green-C', also: ['Green-D'] });
  assert.deepEqual(trimRoutes(leg, []), { route: 'Green-B', also: ['Green-C', 'Green-D'] });
});

test('planRoutes: station to station on rail, fewest transfers, then fewest stops', () => {
  const net = railNetwork(JSON.parse(readFileSync('test/browser/fixtures/rail-network.json', 'utf8')),
    JSON.parse(readFileSync('test/browser/fixtures/routes.json', 'utf8')).data);
  const brief = (a, b) => planRoutes(net, a, b).map(o => [o.legs.map(l => [l.route, ...l.also].join('/')).join(' > '), o.transfers.join(', '), o.stops]);
  // A 2-transfer option is kept for riding fewer stops.
  assert.deepEqual(brief('place-ogmnl', 'place-knncl'), [
    ['Orange > Red', 'Downtown Crossing', 12],
    ['Orange > Green-D/Green-E > Red', 'Haymarket, Park Street', 11],
    ['Orange > Green-D/Green-E > Red', 'North Station, Park Street', 11],
  ]);
  // Direct: the Green branches serving both stations in one leg; detours with more stops dropped.
  assert.deepEqual(brief('place-pktrm', 'place-kencl'), [['Green-B/Green-C/Green-D', '', 5]]);
  // A change between Green branches, but no riding past Copley and back.
  assert.deepEqual(brief('place-hsmnl', 'place-kencl'), [['Green-E > Green-B/Green-C/Green-D', 'Copley', 13]]);
  // The same route the other way (Braintree to Ashmont via JFK/UMass).
  assert.deepEqual(brief('place-brntn', 'place-asmnl'), [['Red > Red', 'JFK/UMass', 9]]);
  // Platforms map to their stations; 3 transfers is beyond the limit; same station or off the network: none.
  assert.deepEqual(brief('70036', 'place-dwnxg'), [['Orange', '', 9]]);
  assert.deepEqual(brief('place-matt', 'place-wondl'), []);
  assert.equal(planRoutes(net, 'place-matt', 'place-wondl', 3).length > 0, true);
  assert.deepEqual(brief('place-ogmnl', 'place-ogmnl'), []);
  // Each leg carries its stops; they add up to the option's.
  const kendall = planRoutes(net, 'place-ogmnl', 'place-knncl');
  assert.deepEqual(kendall.map(o => o.legs.map(l => l.stops)), [[9, 3], [7, 2, 2], [6, 3, 2]]);
  for (const o of kendall) assert.equal(o.legs.reduce((n, l) => n + l.stops, 0), o.stops);
  assert.deepEqual(brief('5991', 'place-ogmnl'), []);
  // The editor's form: named from the stations, walks given, 3 min to change within a station.
  assert.deepEqual(planToForm(net, planRoutes(net, 'place-ogmnl', 'place-knncl')[1], 5, 7), {
    name: 'Oak Grove → Kendall/MIT', window: null, near: false, timingLeg: null, walkBefore: 5, walkAfter: 7,
    transit: [
      { route: 'Orange', direction_id: 0, stop: 'place-ogmnl', alight: 'place-haecl', transferBefore: 0 },
      { route: 'Green-D', also: ['Green-E'], direction_id: 0, stop: 'place-haecl', alight: 'place-pktrm', transferBefore: 3 },
      { route: 'Red', direction_id: 1, stop: 'place-pktrm', alight: 'place-knncl', transferBefore: 3 },
    ],
  });
});

// Network fixtures: /routes, /stops and /route_patterns records (with the representative trip).
const route = (id, type, dest) => ({ type: 'route', id, attributes: { type, short_name: type === 3 ? id : '', long_name: type === 3 ? '' : `${id} Line`, color: 'ABCDEF', direction_destinations: dest } });
const stop = (id, name, lat, lon, parent = null) => ({ type: 'stop', id, attributes: { name, latitude: lat, longitude: lon }, relationships: { parent_station: { data: parent ? { id: parent } : null } } });
const pattern = (id, r, dir, ids, attrs) => [
  { type: 'route_pattern', id, attributes: { direction_id: dir, ...attrs }, relationships: { route: { data: { id: r } }, representative_trip: { data: { id: `rt-${id}` } } } },
  { type: 'trip', id: `rt-${id}`, relationships: { stops: { data: ids.map(x => ({ id: x })) } } },
];

// A small network: bus B1 (and B3 along the same street) to a stop by Hub station, the Orange
// Line Hub → Mid → End, bus B2 from beside Mid to Zed; B4 from Far (300 m from End: too far to walk).
function smallNetwork() {
  const pats = [
    pattern('b1', 'B1', 0, ['a1', 'a2', 'hb'], { typicality: 1 }),
    pattern('b3', 'B3', 0, ['a1', 'a2', 'hb'], { typicality: 1 }),
    pattern('b2x', 'B2', 0, ['m1', 'a1'], { typicality: 3 }), // not typical: left out
    pattern('or', 'Orange', 0, ['o1', 'o2', 'o3'], { canonical: true }),
    pattern('b2', 'B2', 0, ['m1', 'z1'], { typicality: 1 }),
    pattern('b4', 'B4', 0, ['far', 'w1'], { typicality: 1 }),
  ];
  const stops = [stop('a1', 'Elm St', 42.40, -71.10), stop('a2', 'Oak St', 42.40, -71.09), stop('hb', 'Hub Busway', 42.41, -71.0803),
    stop('o1', 'Hub', 42.4102, -71.0800, 'place-hub'), stop('o2', 'Mid', 42.42, -71.08, 'place-mid'), stop('o3', 'End', 42.43, -71.08, 'place-end'),
    stop('m1', 'Mid Busway', 42.4204, -71.0804), stop('z1', 'Zed Sq', 42.42, -71.06), stop('far', 'Far St', 42.4327, -71.08), stop('w1', 'West St', 42.44, -71.09)];
  const sched = (trip, r, list) => list.map(([st, t], i) => ({ attributes: { departure_time: iso(t), stop_sequence: i + 1 }, relationships: { trip: { data: { id: trip } }, stop: { data: { id: st } }, route: { data: { id: r } } } }));
  return transitNetwork(
    { data: [route('B1', 3, ['Hub', 'Elm']), route('B2', 3, ['Zed', 'Mid']), route('B3', 3, ['Hub', 'Elm']), route('B4', 3, ['West', 'Far']), route('Orange', 1, ['End', 'Hub'])] },
    { data: pats.map(p => p[0]), included: [...pats.map(p => p[1]), ...stops] },
    { data: [...sched('t1', 'B1', [['a1', '12:00'], ['a2', '12:04'], ['hb', '12:10']]), ...sched('t2', 'B1', [['a1', '12:30'], ['a2', '12:36'], ['hb', '12:42']])] });
}

test('transitNetwork: typical bus and canonical rail patterns, median minutes from the sample, distance otherwise', () => {
  const net = smallNetwork();
  assert.deepEqual(net.patterns.map(p => p.route), ['B1', 'B3', 'Orange', 'B2', 'B4']);
  assert.deepEqual(net.patterns[0].mins, [5, 6]); // medians of 4/6 and 6/6
  assert.ok(Math.abs(net.patterns[2].mins[0] - 1.113 / 30 * 60) < 0.05); // Orange: ~1.1 km at 30 km/h
  assert.deepEqual(net.stations['place-mid'], { id: 'place-mid', name: 'Mid', lat: 42.42, lon: -71.08 });
  assert.equal(net.routes.B1.label, 'Bus B1');
});

test('planTrips: bus to rail to bus, walks up to 250 m between stops, routes riding along', () => {
  const net = smallNetwork();
  const [hub] = planTrips(net, 'a1', 'place-mid');
  assert.deepEqual(hub.legs, [
    { route: 'B1', also: ['B3'], direction_id: 0, stop: 'a1', alight: 'hb', stopName: 'Elm St', alightName: 'Hub Busway', stops: 2 },
    { route: 'Orange', also: [], direction_id: 0, stop: 'place-hub', alight: 'place-mid', stopName: 'Hub', alightName: 'Mid', stops: 1 },
  ]);
  assert.deepEqual(hub.transfers, [{ name: 'Hub Busway → Hub', meters: 33, min: 3 }]);
  assert.equal(hub.minutes, 11 + 3 + 2); // B1 11, change 3, Orange ~2.2
  const [zed] = planTrips(net, 'a1', 'z1');
  assert.deepEqual(zed.legs.map(l => [l.route, l.stop, l.alight]), [['B1', 'a1', 'hb'], ['Orange', 'place-hub', 'place-mid'], ['B2', 'm1', 'z1']]);
  assert.deepEqual(zed.transfers.map(t => t.name), ['Hub Busway → Hub', 'Mid → Mid Busway']);
  // Far St is ~300 m from End: no walk there, so West St can't be reached; same place: none.
  assert.deepEqual(planTrips(net, 'a1', 'w1'), []);
  assert.deepEqual(planTrips(net, 'a1', 'a1'), []);
  assert.deepEqual(planTrips(net, 'nowhere', 'z1'), []);
  // At most 2 transfers.
  assert.deepEqual(planTrips(net, 'a1', 'z1', 1), []);
  // Comma-separated ids: either side of a street.
  assert.deepEqual(planTrips(net, 'nowhere,a1', 'z1')[0].legs[0].stop, 'a1');
  // Walks count twice in the ranking: riding one more stop to the one by the station beats
  // getting off 200 m away (1 min sooner by bus).
  const near = transitNetwork({ data: [route('B5', 3, ['Hub', 'Elm']), route('Orange', 1, ['End', 'Hub'])] }, {
    data: [pattern('b5', 'B5', 0, ['e1', 'far2', 'by'], { typicality: 1 })[0], pattern('or', 'Orange', 0, ['o1', 'o2'], { canonical: true })[0]],
    included: [pattern('b5', 'B5', 0, ['e1', 'far2', 'by'], {})[1], pattern('or', 'Orange', 0, ['o1', 'o2'], {})[1],
      stop('e1', 'Elm St', 42.40, -71.10), stop('far2', 'Back St', 42.4084, -71.0790), stop('by', 'By Hub', 42.4100, -71.0800),
      stop('o1', 'Hub', 42.4102, -71.0800, 'place-hub'), stop('o2', 'Mid', 42.42, -71.08, 'place-mid')],
  }, null);
  near.patterns[0].mins = [10, 1];
  assert.deepEqual(planTrips(near, 'e1', 'place-mid')[0].legs[0].alight, 'by');
  // The same routes getting off at the same station: one option, whichever bus stop you walk to.
  const twoStops = transitNetwork({ data: [route('Q', 3, ['Qz', 'Mid']), route('Orange', 1, ['End', 'Hub'])] }, {
    data: [pattern('q', 'Q', 0, ['q1', 'q2', 'qz'], { typicality: 1 })[0], pattern('or', 'Orange', 0, ['o1', 'o2'], { canonical: true })[0]],
    included: [pattern('q', 'Q', 0, ['q1', 'q2', 'qz'], {})[1], pattern('or', 'Orange', 0, ['o1', 'o2'], {})[1],
      stop('q1', 'Mid Busway', 42.4204, -71.0804), stop('q2', 'Up St', 42.4215, -71.0800), stop('qz', 'Q Sq', 42.43, -71.06),
      stop('o1', 'Hub', 42.4102, -71.0800, 'place-hub'), stop('o2', 'Mid', 42.42, -71.08, 'place-mid')],
  }, null);
  const viaMid = planTrips(twoStops, 'place-hub', 'qz');
  assert.deepEqual(viaMid.map(o => o.legs.map(l => [l.route, l.stop])), [[['Orange', 'place-hub'], ['Q', 'q1']]]);
  // The editor's form: the walk's minutes as the transfer.
  const form = optionToForm(zed, 'Elm St', 'Zed Sq', 5, 4);
  assert.equal(form.name, 'Elm St → Zed Sq');
  assert.deepEqual(form.transit.map(l => [l.route, l.also, l.transferBefore]), [['B1', ['B3'], 0], ['Orange', undefined, 3], ['B2', undefined, 3]]);
});

test('planTrips: expected waits at changes rank a frequent line above a slightly faster rare one', () => {
  // Waits: half the gap between the sample's departures (2 hours), capped at 30; none sampled: 30.
  const dep = (trip, r, st, t) => ({ attributes: { departure_time: iso(t), stop_sequence: 1 }, relationships: { trip: { data: { id: trip } }, stop: { data: { id: st } }, route: { data: { id: r } } } });
  const net = transitNetwork({ data: [route('A', 3, ['X', 'S']), route('F', 3, ['D', 'X']), route('R', 3, ['D', 'X'])] }, {
    data: ['a', 'f', 'r'].map(id => ({ type: 'route_pattern', id, attributes: { direction_id: 0, typicality: 1 }, relationships: { route: { data: { id: id.toUpperCase() } }, representative_trip: { data: { id: `rt-${id}` } } } })),
    included: [
      { type: 'trip', id: 'rt-a', relationships: { stops: { data: [{ id: 's' }, { id: 'x' }] } } },
      { type: 'trip', id: 'rt-f', relationships: { stops: { data: [{ id: 'x' }, { id: 'd' }] } } },
      { type: 'trip', id: 'rt-r', relationships: { stops: { data: [{ id: 'x' }, { id: 'd' }] } } },
      stop('s', 'S St', 42.40, -71.20), stop('x', 'X Sq', 42.41, -71.20), stop('d', 'D St', 42.42, -71.20),
    ],
  }, { data: [...Array.from({ length: 12 }, (_, i) => dep(`f${i}`, 'F', 'x', `11:${String(i * 10 % 60).padStart(2, '0')}`)), dep('r0', 'R', 'x', '11:00'), dep('r1', 'R', 'x', '12:00')] });
  assert.deepEqual(net.patterns.map(p => [p.route, p.waits]), [['A', [30, 30]], ['F', [5, 30]], ['R', [30, 30]]]);
  net.patterns[0].mins = [10];
  net.patterns[1].mins = [12];
  net.patterns[2].mins = [10];
  // F: 12 min + 5 wait beats R: 10 min + 30 wait (R rides along); minutes leave the wait out.
  assert.deepEqual(planTrips(net, 's', 'd').map(o => [o.legs[1].route, o.legs[1].also, o.minutes]), [['F', ['R'], 10 + 3 + 12]]);
});

test('planTrips: changes at different stops of one bus street are one option', () => {
  // A stops at x1 then x2; B at y1 (by x1) then y2 (by x2): change at either pair, no station near.
  const net = transitNetwork({ data: [route('A', 3, ['N', 'S']), route('B', 3, ['D', 'N'])] }, {
    data: [pattern('a', 'A', 0, ['s', 'x1', 'x2'], { typicality: 1 })[0], pattern('b', 'B', 0, ['y1', 'y2', 'd'], { typicality: 1 })[0]],
    included: [pattern('a', 'A', 0, ['s', 'x1', 'x2'], {})[1], pattern('b', 'B', 0, ['y1', 'y2', 'd'], {})[1],
      stop('s', 'S St', 42.40, -71.20), stop('x1', 'X1', 42.41, -71.20), stop('x2', 'X2', 42.42, -71.20),
      stop('y1', 'Y1', 42.4101, -71.2001), stop('y2', 'Y2', 42.4201, -71.2001), stop('d', 'D St', 42.40, -71.25)],
  }, null);
  assert.equal(planTrips(net, 's', 'd').length, 1);
});

test('planTrips: no walking back to a station ridden through; branches with their own platforms ride along', () => {
  // L rides A → B → C (C 190 m past B); M leaves B for E; bus N from beside E (n1, or n2 a bit
  // farther) to D. Every option changes at B, none rides to C and walks back to B.
  const lines = transitNetwork({ data: [route('L', 1, ['C', 'A']), route('M', 1, ['E', 'B']), route('N', 3, ['D', 'E']), route('G1', 0, ['Y', 'X']), route('G2', 0, ['Y', 'X'])] }, {
    data: [pattern('l', 'L', 0, ['la', 'lb', 'lc'], { canonical: true })[0], pattern('m', 'M', 0, ['mb', 'me'], { canonical: true })[0],
      pattern('n', 'N', 0, ['n1', 'n2', 'nd'], { typicality: 1 })[0],
      pattern('g1', 'G1', 0, ['gx', 'gy1'], { canonical: true })[0], pattern('g2', 'G2', 0, ['gx', 'gy2'], { canonical: true })[0]],
    included: [pattern('l', 'L', 0, ['la', 'lb', 'lc'], {})[1], pattern('m', 'M', 0, ['mb', 'me'], {})[1], pattern('n', 'N', 0, ['n1', 'n2', 'nd'], {})[1],
      pattern('g1', 'G1', 0, ['gx', 'gy1'], {})[1], pattern('g2', 'G2', 0, ['gx', 'gy2'], {})[1],
      stop('la', 'A', 42.30, -71.10, 'place-a'), stop('lb', 'B', 42.31, -71.10, 'place-b'), stop('lc', 'C', 42.3118, -71.10, 'place-c'),
      stop('mb', 'B', 42.3101, -71.1001, 'place-b'), stop('me', 'E', 42.33, -71.12, 'place-e'),
      stop('n1', 'N1', 42.3301, -71.12), stop('n2', 'N2', 42.3315, -71.12), stop('nd', 'D St', 42.35, -71.12),
      stop('gx', 'X', 42.35, -71.05, 'place-x'), stop('gy1', 'Y', 42.36, -71.05, 'place-y'), stop('gy2', 'Y', 42.3601, -71.0501, 'place-y')],
  }, null);
  const options = planTrips(lines, 'place-a', 'nd');
  assert.ok(options.length);
  assert.deepEqual(options.map(o => o.transfers[0].name), options.map(() => 'B'));
  // G1 and G2 stop at their own platforms at Y: one leg, the other riding along.
  assert.deepEqual(planTrips(lines, 'place-x', 'place-y').map(o => [o.legs[0].route, o.legs[0].also]), [['G1', ['G2']]]);
});

// A network from bare patterns ([id, route, type, stops]) and stops ([id, lat, lon, parent?]), with
// set ride minutes per hop and waits per stop.
function bareNetwork(pats, stops, mins = 5, wait = 5) {
  const rs = [...new Set(pats.map(p => p[1]))].map(r => route(r, pats.find(p => p[1] === r)[2], ['To', 'From']));
  const ps = pats.map(([id, r, type, ids, dir = 0]) => pattern(id, r, dir, ids, type === 3 ? { typicality: 1 } : { canonical: true }));
  const net = transitNetwork({ data: rs }, { data: ps.map(p => p[0]), included: [...ps.map(p => p[1]), ...stops.map(([id, lat, lon, parent]) => stop(id, id.toUpperCase(), lat, lon, parent))] }, null);
  for (const p of net.patterns) { p.mins = p.stops.slice(1).map(() => mins); p.waits = p.stops.map(() => wait); }
  return net;
}

test('pointEnds: the nearest stop of each pattern within 800 m, with walk minutes', () => {
  const net = smallNetwork();
  // a1 is ~330 m from the point, a2 ~490 m: B1 and B3 both stop at a1 first. Walk: × 1.3, 80 m/min.
  const ends = pointEnds(net, { lat: 42.40, lon: -71.096 });
  assert.deepEqual(ends.map(e => e.id), ['a1']);
  assert.equal(ends[0].min, Math.ceil(ends[0].meters * 1.3 / 80));
  assert.ok(ends[0].meters > 300 && ends[0].meters < 360);
  assert.deepEqual(pointEnds(net, { lat: 42.40, lon: -71.096 }, 200), []);
  // From a point: walks count; the walk to the first stop comes back as walkBefore.
  // a1 is one stop (~5 min) before a2 on B1: a 1-min walk to a1 beats a 9-min walk to a2.
  const [o] = planTrips(net, [{ id: 'a1', min: 1 }, { id: 'a2', min: 9 }], 'place-mid');
  assert.equal(o.legs[0].stop, 'a1');
  assert.equal(o.walkBefore, 1);
  assert.equal(o.walkAfter, 0);
  const [back] = planTrips(net, 'place-hub', [{ id: 'o2', min: 4 }]);
  assert.deepEqual([back.legs[0].alight, back.walkAfter], ['place-mid', 4]);
});

test('planTrips: ranked by total minutes with 5 per transfer; no route twice; one option per line\'s branches', () => {
  const stops = [['s', 42.30, -71.10], ['x', 42.31, -71.10], ['d', 42.32, -71.10], ['q1', 42.3101, -71.1001], ['q2', 42.3102, -71.1002]];
  // Direct D: 8 hops of 5 = 40 min. A to x (10) then F to d (10): 10 + 3 + 5 wait + 10 + 5 = 33.
  // (Rail, so the bus weight stays out of it.)
  const net = bareNetwork([['d', 'D', 1, ['s', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'd']], ['a', 'A', 1, ['s', 'm8', 'x']], ['f', 'F', 1, ['x', 'm9', 'd']]],
    [...stops, ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => [`m${i}`, 42.5 + i / 100, -71.5])]);
  assert.deepEqual(planTrips(net, 's', 'd').map(o => o.legs.map(l => l.route).join('>')), ['A>F', 'D']);
  net.patterns[0].mins = net.patterns[0].mins.map(() => 3.875); // direct: 31 min, under 28 + 5 for the transfer
  assert.deepEqual(planTrips(net, 's', 'd').map(o => o.legs.map(l => l.route).join('>')), ['D', 'A>F']);
  // L out and L back (other direction): never.
  const loop = bareNetwork([['l0', 'L', 3, ['s', 'x']], ['l1', 'L', 3, ['x', 'd'], 1]], stops);
  assert.deepEqual(planTrips(loop, 's', 'd'), []);
  // A route riding along on one leg isn't ridden again on the next (G2 rides along s → x, then G2).
  const along = bareNetwork([['g1', 'G1', 3, ['s', 'x']], ['g2', 'G2', 3, ['s', 'x', 'd']]], stops);
  assert.deepEqual(planTrips(along, 's', 'd').map(o => o.legs.map(l => [l.route, ...l.also].join('/')).join('>')), ['G2']);
  // Two branches of one line from two bus stops by x: one option.
  const branches = bareNetwork([['a', 'A', 3, ['s', 'x']], ['b1', 'T-1', 3, ['q1', 'd']], ['b2', 'T-2', 3, ['q2', 'd']]], stops);
  assert.equal(planTrips(branches, 's', 'd').length, 1);
});

test('planTrips: no walk from one station to another (a new fare), but Downtown Crossing to Park Street', () => {
  // L1 to A's platform, then L2 from B's (~170 m away).
  const walk = (a, b) => bareNetwork([['l1', 'L1', 1, ['s', 'la']], ['l2', 'L2', 1, ['lb', 'd']]],
    [['s', 42.30, -71.10], ['la', 42.31, -71.10, a], ['lb', 42.3115, -71.10, b], ['d', 42.33, -71.10]]);
  assert.deepEqual(planTrips(walk('place-a', 'place-b'), 's', 'd'), []); // Chinatown to Boylston
  assert.equal(planTrips(walk('place-dwnxg', 'place-pktrm'), 's', 'd').length, 1); // inside the gates
  assert.equal(planTrips(walk('place-a', undefined), 's', 'd').length, 1); // to a bus stop: fine
  // Downtown Crossing → Park Street only when no option on the same lines changes within a station.
  const both = bareNetwork([['l1', 'L1', 1, ['s', 'la', 'lh']], ['l2', 'L2', 1, ['lh2', 'lb', 'd']]],
    [['s', 42.30, -71.10], ['la', 42.31, -71.10, 'place-dwnxg'], ['lb', 42.3115, -71.10, 'place-pktrm'],
      ['lh', 42.35, -71.15, 'place-haecl'], ['lh2', 42.3501, -71.1501, 'place-haecl'], ['d', 42.33, -71.10]]);
  assert.deepEqual(planTrips(both, 's', 'd').map(o => o.transfers[0].name), ['LH']); // Haymarket's stand-in
});

test('planTrips: bus minutes weigh more: of two ways equal on paper, more of it on the subway first', () => {
  // R (subway) s → x → y; bus B from x (2 hops) or B2 from y (1 hop): 5 + 3 + 10 = 10 + 3 + 5 = 18 min.
  const net = bareNetwork([['r', 'R', 1, ['s', 'x', 'y']], ['b', 'B', 3, ['xb', 'm', 'd']], ['b2', 'B2', 3, ['yb', 'd']]],
    [['s', 42.30, -71.10, 'place-s'], ['x', 42.31, -71.10, 'place-x'], ['y', 42.32, -71.10, 'place-y'], ['xb', 42.31, -71.10, 'place-x'],
      ['yb', 42.32, -71.10, 'place-y'], ['m', 42.33, -71.12], ['d', 42.34, -71.10]]);
  assert.deepEqual(planTrips(net, 's', 'd').map(o => [o.transfers[0].name, o.minutes]), [['Y', 18], ['X', 18]]);
});

test('planTrips: an option with more transfers than one above it, and no faster, is left out', () => {
  // R to x, then bus B to d (18 min); or R, bus C to y, bus D to d (21 min, one more transfer).
  const net = bareNetwork([['r', 'R', 1, ['s', 'x']], ['b', 'B', 3, ['x', 'm', 'd']], ['c', 'C', 3, ['x', 'y']], ['dd', 'D', 3, ['y', 'd']]],
    [['s', 42.30, -71.10], ['x', 42.31, -71.10], ['m', 42.32, -71.12], ['y', 42.32, -71.08], ['d', 42.33, -71.10]]);
  assert.deepEqual(planTrips(net, 's', 'd').map(o => [o.legs.map(l => l.route).join('>'), o.minutes]), [['R>B', 18]]);
  // Faster with the extra transfer: kept.
  net.patterns[1].mins = [10, 10];
  assert.deepEqual(planTrips(net, 's', 'd').map(o => [o.legs.map(l => l.route).join('>'), o.minutes]), [['R>B', 28], ['R>C>D', 21]]);
});

test('timedOptions: by arrival, then fewer transfers, then the search order; no row: dropped', () => {
  const opt = (id, n) => ({ legs: [{ route: id, stop: 'a', alight: 'b' }], transfers: new Array(n).fill({}) });
  const row = (leaveBy, eta, live) => ({ leaveBy, eta, legs: [{ dep: leaveBy + 5, arr: eta - 5, source: live ? 'live' : 'scheduled', ...(live && { headsign: 'Forest Hills' }) }] });
  const opts = [opt('A', 1), opt('B', 2), opt('C', 1), opt('D', 0), opt('E', 0)];
  const out = timedOptions(opts, [row(10, 50, true), row(5, 40, false), row(12, 50, false), null, row(20, 50, false)]);
  assert.deepEqual(out.map(o => o.legs[0].route), ['B', 'E', 'A', 'C']);
  assert.deepEqual([out[0].leave, out[0].arrive, out[0].deps], [5, 40, [{ dep: 10, arr: 35, source: 'scheduled' }]]);
  assert.deepEqual(out[2].deps, [{ dep: 15, arr: 45, source: 'live', headsign: 'Forest Hills' }]);
  assert.equal(timedOptions(opts, [null, null, null, null, null]).length, 0);
  assert.equal(timedOptions(opts, [row(1, 2), row(1, 3), row(1, 4), row(1, 5), row(1, 6)], 3).length, 3);
  assert.equal(optionKey(opts[0]), 'A@a>b');
});

test('optionSteps: a timed option as timeline steps; untimed: no times, transfers by their walk', () => {
  const M = 60_000;
  const legs = [{ label: 'Bus 132', color: 'FFC72C', from: 'Main St @ South St', to: 'Washington St opp Oak Grove Sta' },
    { label: 'Orange', color: 'ED8B00', from: 'Oak Grove', to: 'State' }];
  const o = { legs: [{}, {}], transfers: [{ name: 'x', meters: 96, min: 3 }] };
  const timed = { ...o, leave: 0, arrive: 45 * M, deps: [{ dep: 4 * M, arr: 15 * M, source: 'live', headsign: 'Malden' }, { dep: 22 * M, arr: 40 * M, source: 'scheduled' }] };
  const steps = optionSteps(timed, { walkBefore: 3, walkAfter: 5, slack: 1, legs });
  assert.deepEqual(steps.map(s => s.kind === 'leg' ? `${s.leg.label} ${s.minutes} ${s.leg.source} ${s.from}>${s.to}` : s.kind === 'walk' ? s.text : `${s.label} ${s.time}`), [
    'Leave 0', 'Walk 3 min · 1 min early at the stop', 'Bus 132 11 min live Main St @ South St>Washington St opp Oak Grove Sta',
    'Walk 3 min · 4 min early', 'Orange 18 min scheduled Oak Grove>State', 'Walk 5 min', `Arrive ${45 * M}`]);
  assert.deepEqual(steps[2].leg, { label: 'Bus 132', color: 'FFC72C', dep: 4 * M, arr: 15 * M, source: 'live', headsign: 'Malden' });
  const plain = optionSteps(o, { walkBefore: 3, walkAfter: 0, slack: 1, legs });
  assert.deepEqual(plain.map(s => s.text ?? s.time ?? s.minutes ?? null), [null, 'Walk 3 min', null, 'Walk 3 min to transfer', null, null]);
  assert.deepEqual(plain[2].leg, { label: 'Bus 132', color: 'FFC72C' });
  // Rail only (the browser's search): transfers are station names, in the station.
  assert.equal(optionSteps({ legs: [{}, {}], transfers: ['Oak Grove'] }, { walkBefore: 0, walkAfter: 0, legs })[2].text, 'Transfer');
  // Timed, in the station: no walk, the time to spare; "~" before a headway leg.
  const rail = { legs: [{}, {}], transfers: ['Oak Grove'], leave: 0, arrive: 45 * M, deps: [{ dep: 4 * M, arr: 15 * M, source: 'live' }, { dep: 21 * M, arr: 40 * M, source: 'live', every: 6 }] };
  assert.equal(optionSteps(rail, { walkBefore: 0, walkAfter: 0, legs })[2].text, 'Transfer · ~6 min early');
});

test('transferText: the walk and the time to spare from the shown times; short; "~" for a headway', () => {
  const M = 60_000;
  const T = 100 * 60 * M; // a whole minute; seconds are added to it
  assert.equal(transferText(T, T + 6 * M, 2), 'Walk 2 min · 4 min early');
  assert.equal(transferText(T, T + 5 * M, 5), 'Walk 5 min · 0 min early');
  assert.equal(transferText(T, T + 3 * M, 5), 'Walk 5 min · 2 min short');
  assert.equal(transferText(T, T + 6 * M, 0), 'Transfer · 6 min early');
  assert.equal(transferText(T, T + 30_000, 0), 'Transfer · 0 min early');
  assert.equal(transferText(T, T - 2 * M, 0), 'Transfer · 2 min short');
  assert.equal(transferText(T, T + 6 * M, 2, true), 'Walk 2 min · ~4 min early');
  assert.equal(transferText(T, T + 3 * M, 5, true), 'Walk 5 min · ~2 min short');
  // The shown times decide: arrive 6:31:40, leave 6:39:20, walk 5 reads "3 min early" (6:31 → 6:39).
  assert.equal(transferText(T + 40_000, T + 8 * M + 20_000, 5), 'Walk 5 min · 3 min early');
  assert.equal(transferText(T, T + 6 * M + 50_000, 2), 'Walk 2 min · 4 min early');
  assert.equal(transferText(T + 50_000, T + 3 * M + 20_000, 3), 'Walk 3 min · 0 min early'); // x:00:50 → x:03:20 is shown as 3 min
  assert.equal(transferText(T + 50_000, T + 2 * M + 20_000, 3), 'Walk 3 min · 1 min short');
});

test('shownMinutes and rideMinutes: whole minutes between the shown times', () => {
  const M = 60_000;
  const T = 100 * 60 * M;
  assert.equal(shownMinutes(T + 50_000, T + 15 * M + 20_000), 15); // 6:16:50 → 6:31:20 is shown as 15 min (14 exact)
  assert.equal(shownMinutes(T + 10_000, T + 15 * M + 5_000), 15);
  assert.equal(shownMinutes(T, T), 0);
  assert.equal(rideMinutes(T + 50_000, T + 15 * M + 20_000), '15 min');
  assert.equal(rideMinutes(T, T + 65 * M), '1h 05m');
  assert.equal(rideMinutes(T + 50_000, T + 70_000), '1 min');
  assert.equal(rideMinutes(T, T + 30_000), '0 min');
});

test('nextWeekday: today on a weekday, else Monday', () => {
  assert.equal(nextWeekday(Date.parse('2026-10-09T09:00:00-04:00')), '2026-10-09'); // Friday
  assert.equal(nextWeekday(Date.parse('2026-10-10T09:00:00-04:00')), '2026-10-12'); // Saturday
  assert.equal(nextWeekday(Date.parse('2026-10-11T23:00:00-04:00')), '2026-10-12'); // Sunday
});

test('stopPairs: the two sides of a street as one place (names normalized, or within 25 m)', () => {
  assert.equal(normalStopName('132 Brookline Ave opp Fullerton St'), normalStopName('Brookline Ave @ Fullerton St'));
  assert.equal(normalStopName('Longwood Ave @ Brookline Ave'), normalStopName('Brookline Ave @ Longwood Ave'));
  // The recorded 132: Main St @ South St on both sides; 349 Washington St has no partner.
  const docs = ['0', '1'].map(d => JSON.parse(readFileSync(`test/browser/fixtures/stops-132-${d}.json`, 'utf8')));
  const rows = stopPairs(boardGroups(...docs));
  const row = name => rows.find(r => r.name === name);
  assert.deepEqual(row('Main St @ South St'), { ids: ['15982', '25996'], name: 'Main St @ South St', names: ['Main St @ South St', 'Main St @ South St'], both: true, toward: null });
  assert.deepEqual(row('Washington St @ Francis St').names, ['Washington St opp Francis St', 'Washington St @ Francis St']); // the "@" name shown
  assert.deepEqual(row('349 Washington St'), { ids: ['5967'], name: '349 Washington St', both: false, toward: 0 });
  assert.equal(rows.filter(r => r.both).length, 24);
  // Made up: the same name 3.5 km apart (a loop) stays apart; two names 20 m apart pair; a stop pairs once.
  const st = (id, name, lat, lon) => ({ id, attributes: { name, latitude: lat, longitude: lon } });
  const made = stopPairs({ both: [], only: [
    [st('a', 'Mass Ave @ Albany St', 42.330, -71.07), st('b', 'Summer St @ Lincoln St', 42.400, -71.07)],
    [st('c', 'Mass Ave @ Albany St', 42.361, -71.07), st('d', 'Summer St @ Chestnut St', 42.40015, -71.07), st('e', 'Summer St opp Lincoln St', 42.40016, -71.07)],
  ] });
  assert.deepEqual(made.map(r => [r.ids, r.both, r.toward]), [[['a'], false, 0], [['b', 'd'], true, null], [['c'], false, 1], [['e'], false, 1]]);
});

test('commonLabel: shared words, then the rest', () => {
  assert.equal(commonLabel(['Green B', 'Green C', 'Green D', 'Green E']), 'Green B/C/D/E');
  assert.equal(commonLabel(['Green B', 'Green D'], true), 'Green');
  assert.equal(commonLabel(['Bus 136', 'Bus 137'], true), 'Bus 136/137');
  assert.equal(commonLabel(['Silver SL1', 'Silver SL2'], true), 'Silver SL1/SL2');
  assert.equal(commonLabel(['Orange', 'Bus 132'], true), 'Orange/Bus 132');
  assert.equal(commonLabel(['Orange', 'Orange']), 'Orange');
  assert.equal(commonLabel([]), '');
});

test('railConnections: same station or within 200 m, own routes left out, branches merged', () => {
  const st = (id, lat, lon) => ({ id, lat, lon });
  const rail = [
    { route: 'Orange', label: 'Orange', color: 'ED8B00', stops: [st('place-ogmnl', 42.43668, -71.07097), st('place-haecl', 42.36279, -71.05829)] },
    { route: 'Green-C', label: 'Green C', color: '00843D', stops: [st('place-haecl', 42.36279, -71.05829)] },
    { route: 'Green-D', label: 'Green D', color: '00843D', stops: [st('place-haecl', 42.36279, -71.05829)] },
    { route: 'Red', label: 'Red', color: 'DA291C', stops: [st('place-pktrm', 42.35639, -71.0624)] },
  ];
  const stop = (id, lat, lon) => ({ id, attributes: { latitude: lat, longitude: lon } });
  // A bus stop across the street from Oak Grove (~30 m).
  assert.deepEqual(railConnections(stop('5991', 42.436927, -71.071292), rail), [{ label: 'Orange', color: 'ED8B00' }]);
  assert.deepEqual(railConnections(stop('5991', 42.436927, -71.071292), rail, ['Orange']), []);
  // Haymarket: the station itself (no coordinates needed), Green branches merged.
  assert.deepEqual(railConnections(stop('place-haecl'), rail, ['Orange']), [{ label: 'Green C/D', color: '00843D' }]);
  // Two or more commuter rail lines: "Commuter Rail"; one keeps its name.
  const cr = (route, label) => ({ route, label, color: '80276C', stops: [st('place-sstat', 42.352271, -71.055242)] });
  const south = [{ route: 'Red', label: 'Red', color: 'DA291C', stops: [st('place-sstat', 42.352271, -71.055242)] },
    cr('CR-Fairmount', 'CR Fairmount'), cr('CR-Worcester', 'CR Framingham/Worcester'), cr('CR-Providence', 'CR Providence/Stoughton')];
  assert.deepEqual(railConnections(stop('place-sstat'), south), [{ label: 'Red', color: 'DA291C' }, { label: 'Commuter Rail', color: '80276C' }]);
  assert.deepEqual(railConnections(stop('place-sstat'), south.slice(0, 2)), [{ label: 'Red', color: 'DA291C' }, { label: 'CR Fairmount', color: '80276C' }]);
  // ~700 m from Park Street: none.
  assert.deepEqual(railConnections(stop('x', 42.3627, -71.0624), rail), []);
  // Stations connect by id only: State and Government Center are ~155 m apart.
  const blue = [
    { route: 'Blue', label: 'Blue', color: '003DA5', stops: [st('place-state', 42.358978, -71.057598), st('place-gover', 42.359705, -71.059215)] },
    { route: 'Orange', label: 'Orange', color: 'ED8B00', stops: [st('place-state', 42.358978, -71.057598)] },
    { route: 'Green-B', label: 'Green B', color: '00843D', stops: [st('place-gover', 42.359705, -71.059215)] },
  ];
  assert.deepEqual(railConnections(stop('place-state', 42.358978, -71.057598), blue, ['Blue']), [{ label: 'Orange', color: 'ED8B00' }]);
  assert.deepEqual(railConnections(stop('place-gover', 42.359705, -71.059215), blue, ['Blue']), [{ label: 'Green B', color: '00843D' }]);
  // A bus stop between them still sees both.
  assert.deepEqual(railConnections(stop('bus', 42.3593, -71.0584), blue).map(c => c.label), ['Blue', 'Orange', 'Green B']);
});

test('boardGroups and alightGroups: no direction step', () => {
  const s = (id, children = []) => ({ id, attributes: { name: id }, relationships: { child_stops: { data: children.map(c => ({ id: c })) } } });
  // Orange: parent stations in both directions; Oak Grove is a terminus.
  const orange0 = { data: [s('place-ogmnl', ['70036']), s('place-mlmnl'), s('place-welln'), s('place-forhl')] };
  const orange1 = { data: [s('place-forhl'), s('place-welln'), s('place-mlmnl'), s('place-ogmnl', ['70035'])] };
  const g = boardGroups(orange0, orange1);
  // A terminus is boarded only toward the other end (not listed as served both ways).
  assert.deepEqual(g.both.map(x => x.id), ['place-mlmnl', 'place-welln']);
  assert.deepEqual(g.only.map(l => l.map(x => x.id)), [['place-ogmnl'], ['place-forhl']]);
  const fromOak = alightGroups(orange0, orange1, 'place-ogmnl');
  assert.deepEqual(fromOak.map(x => [x.direction, x.stops.map(y => y.id)]), [[0, ['place-mlmnl', 'place-welln', 'place-forhl']]]);
  assert.deepEqual(alightGroups(orange0, orange1, '70036')[0].stops.length, 3); // child platform id
  assert.deepEqual(alightGroups(orange0, orange1, 'place-mlmnl').map(x => [x.direction, x.stops.length]), [[0, 2], [1, 1]]);
  // Bus: shared terminals (each boarded one way only), separate sides of the street.
  const bus0 = { data: [s('T'), s('a0'), s('b0'), s('M')] };
  const bus1 = { data: [s('M'), s('b1'), s('a1'), s('T')] };
  const b = boardGroups(bus0, bus1);
  assert.deepEqual([b.both.map(x => x.id), b.only.map(l => l.map(x => x.id))], [[], [['T', 'a0', 'b0'], ['M', 'b1', 'a1']]]);
  assert.deepEqual(alightGroups(bus0, bus1, 'b1').map(x => [x.direction, x.stops.map(y => y.id)]), [[1, ['a1', 'T']]]);
  assert.deepEqual(alightGroups(bus0, bus1, 'nope'), []);
  assert.deepEqual(boardGroups(null, bus1).only[1].length, 3); // not its last stop
  // Getting off (auto-route's To by route): each direction without its first stop.
  const d = dropOffGroups(bus0, bus1);
  assert.deepEqual([d.both.map(x => x.id), d.only.map(l => l.map(x => x.id))], [[], [['a0', 'b0', 'M'], ['b1', 'a1', 'T']]]);
  assert.deepEqual(dropOffGroups(orange0, orange1).both.map(x => x.id), ['place-mlmnl', 'place-welln']);
});

test('searchStops, stopsAfter, and defaultTransferMinutes', () => {
  const s = (id, name) => ({ id, attributes: { name } });
  const stops = [s('25989', 'Redstone Shopping Center Access Rd'), s('25996', 'Main St @ South St'),
    s('5991', 'Washington St opp Oak Grove Sta'), s('place-mlmnl', 'Malden Center')];
  assert.deepEqual(searchStops(stops, 'main st').map(x => x.id), ['25996']);
  assert.equal(searchStops(stops, '').length, 4);
  assert.deepEqual(stopsAfter(stops, '25996').map(x => x.id), ['5991', 'place-mlmnl']);
  assert.deepEqual(stopsAfter(stops, 'nope'), []);

  const parentOf = new Map([['70036', 'place-ogmnl'], ['70023', 'place-state']]);
  assert.equal(defaultTransferMinutes('70036', 'place-ogmnl', parentOf), 3);
  assert.equal(defaultTransferMinutes('5991', 'place-ogmnl', parentOf), 5);
  assert.equal(defaultTransferMinutes(null, 'place-ogmnl', parentOf), 5);
});

test('reverseTrip flips legs, directions, stops, and walks', () => {
  const back = reverseTrip(homeToOffice);
  assert.deepEqual(back, {
    name: 'office → Home',
    legs: [
      { kind: 'walk', minutes: 10 },
      { kind: 'transit', route: 'Orange', direction_id: 1, stop: 'place-state', alight: 'place-ogmnl' },
      { kind: 'transfer', minutes: 5 },
      { kind: 'transit', route: '132', direction_id: 0, stop: '5991', alight: '25996' },
      { kind: 'walk', minutes: 5 },
    ],
  });
  // Transfers stay between the same pair of legs; a pinned timing leg follows its leg.
  const route = r => ({ kind: 'transit', route: r, direction_id: 0, stop: `${r}-in`, alight: `${r}-out` });
  const three = { name: 'T', timingLeg: 0, legs: [route('A'), { kind: 'transfer', minutes: 2 }, route('B'),
    { kind: 'transfer', minutes: 7 }, route('C')] };
  const r3 = reverseTrip(three);
  assert.deepEqual(r3.legs.map(l => (l.kind === 'transit' ? l.route : l.minutes)), ['C', 7, 'B', 2, 'A']);
  assert.equal(r3.timingLeg, 2);
  assert.equal(r3.name, 'T (return)');
});

test('returnName swaps the ends of "A → B" or "A to B", else adds (return)', () => {
  const cases = [
    ['Oak Grove → State', 'State → Oak Grove'],
    ['Oak Grove to State', 'State → Oak Grove'],
    ['Main St @ South St to State', 'State → Main St @ South St'],
    ['Commute', 'Commute (return)'],
    ['A → B → C', 'A → B → C (return)'],
    ['A to B to C', 'A to B to C (return)'],
    ['A to B → C', 'A to B → C (return)'],
    ['Toronto', 'Toronto (return)'],
    ['Home To Office', 'Home To Office (return)'],
    ['', ''],
    ['  ', ''],
  ];
  for (const [name, want] of cases) assert.equal(returnName(name), want, name);
});

test('nearestStop picks the closest stop with coordinates', () => {
  const s = (id, lat, lon) => ({ id, attributes: { latitude: lat, longitude: lon } });
  // Bus stop 5991 at Oak Grove; the Orange Line station is ~30 m away.
  const orange = [s('place-mlmnl', 42.426632, -71.07411), s('place-ogmnl', 42.43668, -71.071097), s('nocoords', null, null)];
  assert.equal(nearestStop(orange, 42.436927, -71.071292).id, 'place-ogmnl');
  assert.equal(nearestStop([], 42.4, -71.0), null);
});

// ---------- reminders ----------

test('legQuery: every route of the leg, both stops, sparse fields', () => {
  const q = legQuery({ kind: 'transit', route: 'Green-B', also: ['Green-C'], direction_id: 0, stop: 'place-gover', alight: 'place-pktrm' });
  assert.equal(q['filter[route]'], 'Green-B,Green-C');
  assert.equal(q['filter[direction_id]'], 0);
  assert.equal(q['filter[stop]'], 'place-gover,place-pktrm');
  assert.equal(q.include, 'stop,trip');
  assert.equal(q['fields[trip]'], 'headsign,name');
  assert.equal(q['fields[stop]'], 'name,parent_station,platform_code,latitude,longitude');
  assert.equal(q['fields[schedule]'], 'arrival_time,departure_time,pickup_type,drop_off_type');
  // Predictions also name their alerts (per-train delays); schedules refuse include=alerts.
  const p = predictionQuery({ kind: 'transit', route: 'Green-B', also: ['Green-C'], direction_id: 0, stop: 'place-gover', alight: 'place-pktrm' });
  assert.equal(p.include, 'stop,trip,alerts');
  assert.equal(p['filter[stop]'], 'place-gover,place-pktrm');
  assert.ok(p['fields[alert]'].includes('informed_entity'));
  assert.equal(proxyRequestError('/predictions', Object.entries(p).map(([k, v]) => [k, String(v)])), null);
});

test('rowsFromDocs: rows from raw predictions and schedules', () => {
  const bus = doc([rec('schedule', 'b1', '25996', '07:10', '07:10'), rec('schedule', 'b1', '5991', '07:25', '07:25')]);
  const orange = doc([rec('prediction', 'o1', 'place-ogmnl', '07:32', '07:33'), rec('prediction', 'o1', 'place-state', '07:50', '07:50')]);
  const [row] = rowsFromDocs(homeToOffice, [null, orange], [bus, null], 1, at('07:00'), 1);
  assert.equal(row.key, 'o1');
  assert.equal(row.leaveBy, at('07:04')); // 7:10 bus - 5 min walk - 1 min slack
  assert.deepEqual(row.legs.map(l => l.source), ['scheduled', 'live']);
  // `lastLive`: the bus's remembered live times over its schedule; `dropped`: no such bus.
  const lastLive = [new Map([['b1', { dep: at('07:12'), arr: at('07:26') }]]), new Map()];
  const rows = (...more) => rowsFromDocs(homeToOffice, [null, orange], [bus, null], 1, at('07:00'), 1, 4, null, ...more);
  assert.equal(rows([], lastLive)[0].firstDep, at('07:12'));
  assert.deepEqual(rows(['b1'], lastLive), []);
});

test('reminderStep: heads-ups at 10 and 5 min, then leave; times follow the row', () => {
  const rem = { leaveBy: at('07:14'), headsUps: [10, 5], missing: 0 };
  assert.deepEqual(reminderStep(rem, { leaveBy: at('07:14') }, at('07:00')), { action: 'wait', leaveBy: at('07:14'), missing: 0, headsUps: [10, 5] });
  assert.deepEqual(reminderStep(rem, { leaveBy: at('07:14') }, at('07:04')), { action: 'headsUp', leaveBy: at('07:14'), missing: 0, headsUps: [5] });
  const after10 = { ...rem, headsUps: [5], sent: { leaveBy: at('07:14') } };
  assert.equal(reminderStep(after10, { leaveBy: at('07:14') }, at('07:08')).action, 'wait');
  assert.deepEqual(reminderStep(after10, { leaveBy: at('07:14') }, at('07:09')), { action: 'headsUp', leaveBy: at('07:14'), missing: 0, headsUps: [] });
  // Delayed: the heads-up waits for the new time.
  assert.deepEqual(reminderStep(rem, { leaveBy: at('07:16') }, at('07:05')), { action: 'wait', leaveBy: at('07:16'), missing: 0, headsUps: [10, 5] });
  assert.equal(reminderStep({ ...rem, headsUps: [] }, { leaveBy: at('07:14') }, at('07:10')).action, 'wait');
  assert.deepEqual(reminderStep({ ...rem, headsUps: [] }, { leaveBy: at('07:14') }, at('07:14')), { action: 'leave', leaveBy: at('07:14'), missing: 0, headsUps: [] });
  // A late poll past both: one heads-up.
  assert.deepEqual(reminderStep(rem, { leaveBy: at('07:14') }, at('07:10')), { action: 'headsUp', leaveBy: at('07:14'), missing: 0, headsUps: [] });
  // Earlier than expected and already due: straight to "Leave now".
  assert.equal(reminderStep(rem, { leaveBy: at('07:05') }, at('07:06')).action, 'leave');
  // The 5-min heads-up after a moved time carries the one last shown.
  assert.deepEqual(reminderStep(after10, { leaveBy: at('07:17') }, at('07:12')), { action: 'headsUp', leaveBy: at('07:17'), missing: 0, headsUps: [], was: at('07:14') });
});

test('remHeadsUps: reminders saved with headsUp (5 min only)', () => {
  assert.deepEqual(HEADS_UP_MINS, [60, 10, 5]);
  assert.deepEqual(remHeadsUps({ headsUp: true }), [5]);
  assert.deepEqual(remHeadsUps({ headsUp: false }), []);
  assert.deepEqual(remHeadsUps({ headsUps: [10, 5], headsUp: false }), [10, 5]);
  assert.equal(reminderStep({ leaveBy: at('07:14'), headsUp: true, missing: 0 }, { leaveBy: at('07:14') }, at('07:05')).action, 'wait');
  assert.equal(reminderStep({ leaveBy: at('07:14'), headsUp: true, missing: 0 }, { leaveBy: at('07:14') }, at('07:09')).action, 'headsUp');
});

test('reminderStep: a ride missing three polls in a row is cancelled; long past, it expires', () => {
  const rem = { leaveBy: at('07:14'), headsUps: [10, 5], missing: 0 };
  const a = reminderStep(rem, null, at('07:00'));
  assert.deepEqual(a, { action: 'wait', leaveBy: at('07:14'), missing: 1, headsUps: [10, 5] });
  assert.equal(reminderStep({ ...rem, missing: 1 }, null, at('07:00')).action, 'wait');
  assert.equal(reminderStep({ ...rem, missing: 2 }, null, at('07:00')).action, 'cancelled');
  assert.equal(reminderStep({ ...rem, missing: 1 }, { leaveBy: at('07:14') }, at('07:00')).missing, 0);
  assert.equal(reminderStep(rem, null, at('07:24')).action, 'expire');
});

test('reminderStep: after the heads-up, a leave-by moved UPDATE_MIN+ min is an update', () => {
  assert.equal(UPDATE_MIN, 2);
  const rem = { leaveBy: at('07:14'), headsUps: [], missing: 0, sent: { leaveBy: at('07:14') } };
  assert.deepEqual(reminderStep(rem, { leaveBy: at('07:17') }, at('07:10')),
    { action: 'update', leaveBy: at('07:17'), missing: 0, headsUps: [], update: true, was: at('07:14'), earlier: false });
  // After the 10-min heads-up too.
  assert.equal(reminderStep({ ...rem, headsUps: [5] }, { leaveBy: at('07:17') }, at('07:06')).action, 'update');
  assert.equal(reminderStep(rem, { leaveBy: at('07:12') }, at('07:10')).earlier, true);
  assert.equal(reminderStep(rem, { leaveBy: at('07:15') }, at('07:10')).action, 'wait'); // 1 min: jitter
  assert.equal(reminderStep(rem, { leaveBy: at('07:10') }, at('07:10')).action, 'leave'); // due: "Leave now" instead
  // Before the heads-up (or a reminder saved before updates existed): no update.
  assert.equal(reminderStep({ ...rem, headsUps: [10, 5], sent: undefined }, { leaveBy: at('07:20') }, at('07:05')).action, 'wait');
  assert.equal(reminderStep({ ...rem, sent: undefined }, { leaveBy: at('07:20') }, at('07:10')).action, 'wait');
});

test('headsUpsDue, reminderText, reminderPollMs', () => {
  assert.deepEqual(headsUpsDue(at('07:14'), at('07:03')), [10, 5]);
  assert.deepEqual(headsUpsDue(at('07:14'), at('07:06')), [5]);
  assert.deepEqual(headsUpsDue(at('07:14'), at('07:09')), []);
  const row = { leaveBy: at('07:14'), eta: at('07:58'), legs: [{ label: 'Bus 132', dep: at('07:20') }] };
  // Before the leave-by: the vehicle and the arrival, not the departure (CLAUDE.md "UI rules").
  assert.deepEqual(reminderText('headsUp', 'Home to office', row, at('07:09')), { title: 'Leave in 5 min · Home to office', body: 'Bus 132 · arrive 7:58am' });
  assert.equal(reminderText('headsUp', 'Home to office', { ...row, eta: undefined }, at('07:09')).body, 'Bus 132');
  assert.equal(reminderText('headsUp', 'Home to office', { ...row, legs: [{ ...row.legs[0], every: 6 }] }, at('07:09')).body, 'Bus 132 · arrive ~7:58am');
  assert.deepEqual(reminderText('headsUp', 'Home to office', row, at('07:09'), at('07:11')), { title: 'Leave in 5 min · Home to office', body: 'Bus 132 · leave by 7:14am (was 7:11am)' });
  assert.deepEqual(reminderText('leave', 'Home to office', row, at('07:14')), { title: 'Leave now · Home to office', body: 'Bus 132 at 7:20am' });
  assert.deepEqual(reminderText('update', 'Home to office', { ...row, leaveBy: at('07:12') }, at('07:10'), at('07:14')),
    { title: 'Leave in 2 min · Home to office', body: 'Bus 132 · leave by 7:12am (was 7:14am)' });
  assert.deepEqual(reminderText('cancelled', 'Home to office', null, at('07:00')), { title: 'Ride cancelled · Home to office', body: 'Open the app for the next one.' });
  assert.equal(reminderPollMs(at('07:30'), at('07:00')), 60_000);
  assert.equal(reminderPollMs(at('07:15'), at('07:00')), 20_000);
});

test('testPushText', () => {
  assert.deepEqual(testPushText(at('07:41')), { title: 'Test notification', body: 'Push works. Sent 7:41am.' });
});

test('headsigns: from included trips onto vehicles, legs, outlook and push text', () => {
  const trip = (id, headsign) => ({ type: 'trip', id, attributes: { headsign } });
  const sched = doc([rec('schedule', 'o1', 'a', '07:30', '07:30'), rec('schedule', 'o1', 'b', '07:45', '07:45'),
    rec('schedule', 'o2', 'a', '07:40', '07:40'), rec('schedule', 'o2', 'b', '07:55', '07:55'),
    rec('schedule', 'o3', 'a', '07:50', '07:50'), rec('schedule', 'o3', 'b', '08:05', '08:05')], [trip('o1', 'Forest Hills')]);
  const pred = doc([rec('prediction', 'o2', 'a', '07:41', '07:41'), rec('prediction', 'o2', 'b', '07:56', '07:56')], [trip('o2', 'Ruggles')]);
  const vs = legVehicles(mergeTrips(pred, sched), { stop: 'a', alight: 'b' });
  assert.deepEqual(vs.map(v => v.headsign), ['Forest Hills', 'Ruggles', undefined]); // schedule, prediction, none
  assert.equal(onVehicle({ label: 'Orange', headsign: 'Forest Hills' }, vs[1]).headsign, 'Ruggles');
  assert.equal(toward({ headsign: 'Forest Hills' }), 'toward Forest Hills');
  assert.equal(toward({}), '');
  assert.equal(vehicleArrow({ label: 'Bus 132', headsign: 'Malden' }), 'Bus 132 → Malden');
  assert.equal(vehicleArrow({ label: 'Orange' }), 'Orange');
  assert.equal(vehicleArrow({ label: 'Green B/C', routeLabels: { 'Green-B': 'Green B' }, vehicleRoute: 'Green-B', headsign: 'Boston College' }), 'Green B → Boston College');
  assert.equal(vehicleArrow({ label: 'Green', headsign: 'Boston College' }, 'Green'), 'Green → Boston College');
  const leg = { label: 'Orange', headsign: 'Forest Hills', dep: at('07:32') };
  assert.equal(outlookText({ legs: [leg], leg: 0, margin: 5 * MIN }, {}, at('07:20')).text, 'Then Orange Line toward Forest Hills at 7:32am · 5 min to spare');
  assert.equal(outlookText({ legs: [leg], leg: 0, margin: 5 * MIN }, {}, at('07:20'), { transfer: true }).text, 'Toward Forest Hills · 5 min to spare');
  assert.equal(reminderText('leave', 'Home', { legs: [{ label: 'Bus 132', headsign: 'Malden', dep: at('07:08') }] }, at('07:02')).body, 'Bus 132 toward Malden at 7:08am');
});

test('lineLabel: subway lines get "Line"', () => {
  const l = (label, extra) => lineLabel({ label, ...extra });
  assert.equal(l('Orange'), 'Orange Line');
  assert.equal(l('Red'), 'Red Line');
  assert.equal(l('Green'), 'Green Line');
  assert.equal(l('Green B'), 'Green Line B');
  assert.equal(l('Green B/C'), 'Green Line B/C');
  assert.equal(l('Green', { routeLabels: { 'Green-D': 'Green D' }, vehicleRoute: 'Green-D' }), 'Green Line D');
  assert.equal(l('Bus 132'), 'Bus 132');
  assert.equal(l('Silver SL1'), 'Silver SL1');
  assert.equal(l('Mattapan Trolley'), 'Mattapan Trolley');
  assert.equal(l('Blueberry'), 'Blueberry');
});

test('withoutArrived: the next leg leaves out the routes just ridden', () => {
  const g = (key, routes) => ({ key, routes });
  const state = [g('Orange/0', ['Orange']), g('Orange/1', ['Orange']), g('Blue/0', ['Blue']), g('Blue/1', ['Blue'])];
  const keys = r => ({ shown: r.shown.map(x => x.key), hidden: r.hidden.map(x => x.key) });
  assert.deepEqual(keys(withoutArrived(state, ['Blue'])), { shown: ['Orange/0', 'Orange/1'], hidden: ['Blue/0', 'Blue/1'] });
  assert.deepEqual(keys(withoutArrived(state, null)), { shown: ['Orange/0', 'Orange/1', 'Blue/0', 'Blue/1'], hidden: [] });
  // Green-B at Kenmore: C and D stay; a B-only group goes; "any" needs every branch ridden.
  const kenmore = [g('B', ['Green-B']), g('C', ['Green-C']), g('D', ['Green-D']), g('any', ['Green-B', 'Green-C', 'Green-D', 'Green-E'])];
  assert.deepEqual(keys(withoutArrived(kenmore, ['Green-B'])), { shown: ['C', 'D', 'any'], hidden: ['B'] });
  assert.deepEqual(withoutArrived(kenmore, ['Green-B', 'Green-C', 'Green-D', 'Green-E']).shown, []);
});

test('stopConnections: each station tags only the nearest stop of the list (or itself)', () => {
  const st = (id, lat, lon) => ({ id, lat, lon });
  // Orange at its platform coordinates (as the rail network has them).
  const rail = [
    { route: 'Orange', label: 'Orange', color: 'ED8B00', stops: [st('place-ogmnl', 42.437735, -71.070875), st('place-mlmnl', 42.426677, -71.074381)] },
    { route: 'Green-C', label: 'Green C', color: '00843D', stops: [st('place-haecl', 42.36279, -71.05829)] },
    { route: 'Green-D', label: 'Green D', color: '00843D', stops: [st('place-haecl', 42.36279, -71.05829)] },
  ];
  const stop = (id, lat, lon) => ({ id, attributes: { latitude: lat, longitude: lon } });
  // Bus 132 toward Malden (live coordinates): Glen Rock Rd and 14 Summer St are ~124 m from a
  // platform but not where you transfer.
  const toMalden = [stop('5990', 42.438768, -71.071435), stop('5991', 42.436927, -71.071292), stop('5992', 42.43545, -71.071995),
    stop('5069', 42.430028, -71.074376), stop('5070', 42.427777, -71.074151), stop('place-mlmnl', 42.426632, -71.07411)];
  const tags = stopConnections(toMalden, rail);
  assert.deepEqual([...tags.keys()].sort(), ['5991', 'place-mlmnl']);
  assert.deepEqual(tags.get('5991'), [{ label: 'Orange', color: 'ED8B00' }]);
  // Without the station in the list, the nearest stop within 200 m takes it (14 Summer St).
  assert.deepEqual([...stopConnections(toMalden.slice(0, -1), rail).keys()].sort(), ['5070', '5991']);
  // Excluded routes, and nothing within 200 m.
  assert.equal(stopConnections(toMalden, rail, ['Orange']).size, 0);
  assert.equal(stopConnections([stop('x', 42.3627, -71.0624)], rail).size, 0);
  // A station in the list: its lines, branches merged.
  assert.deepEqual(stopConnections([stop('place-haecl')], rail).get('place-haecl'), [{ label: 'Green C/D', color: '00843D' }]);
});

test('groupConnections, rowConnections: board lists tag each side of the street; a paired row once', () => {
  const st = (id, lat, lon) => ({ id, lat, lon });
  const rail = [
    { route: 'Orange', label: 'Orange', color: 'ED8B00', stops: [st('place-ogmnl', 42.437735, -71.070875)] },
    { route: 'Blue', label: 'Blue', color: '003DA5', stops: [st('place-wondl', 42.41342, -70.991648)] },
  ];
  const stop = (id, lat, lon) => ({ id, attributes: { latitude: lat, longitude: lon } });
  // Both sides of the street near Oak Grove: one in each direction's own list.
  const in0 = stop('5991', 42.436927, -71.071292), in1 = stop('5990', 42.438768, -71.071435);
  const both = [stop('w', 42.4134, -70.9917)];
  const conn = groupConnections({ both, only: [[in0], [in1]] }, rail);
  assert.deepEqual(conn.get('5991'), [{ label: 'Orange', color: 'ED8B00' }]);
  assert.deepEqual(conn.get('5990'), [{ label: 'Orange', color: 'ED8B00' }]);
  assert.deepEqual(conn.get('w'), [{ label: 'Blue', color: '003DA5' }]); // found in both directions, listed once
  // stopConnections over the whole list would have tagged one side only.
  assert.equal(stopConnections([...both, in0, in1], rail).has('5990'), false);
  assert.equal(groupConnections({ both, only: [[in0], [in1]] }, rail, ['Orange', 'Blue']).size, 0);
  // A paired row: each line once, in order.
  assert.deepEqual(rowConnections(conn, ['5991', '5990', 'w', 'none']), [{ label: 'Orange', color: 'ED8B00' }, { label: 'Blue', color: '003DA5' }]);
  assert.deepEqual(rowConnections(conn, []), []);
});

test('statusProblem: errors, the rate limit and notices, without times', () => {
  assert.equal(statusProblem({}), '');
  assert.equal(statusProblem({ lastOk: 1 }), '');
  assert.equal(statusProblem({ lastError: 'HTTP 500' }), 'Error: HTTP 500');
  assert.equal(statusProblem({ lastError: 'HTTP 500', lastOk: 1 }), 'Stale (HTTP 500)');
  assert.equal(statusProblem({ lastError: 'HTTP 429', lastOk: 1, rateLimited: true }), 'Rate limited');
  assert.equal(statusProblem({ notice: 'No service', locationOff: true, savedCopy: true }), 'No service · Location off · Saved copy');
  assert.equal(statusProblem({ lastError: 'x', lastOk: 1, savedCopy: true }), 'Stale (x)'); // as the status line shows it
  assert.equal(statusProblem({ lastOk: 1, mbtaDown: true, savedCopy: true }), 'MBTA down · Saved copy');
});

test('statusProblem: the map note leads the notices; a data error alone wins', () => {
  assert.equal(statusProblem({ lastOk: 1, mapNote: 'Map: vehicles unavailable' }), 'Map: vehicles unavailable');
  assert.equal(statusProblem({ lastOk: 1, mapNote: 'Map: rate limited', mbtaDown: true }), 'Map: rate limited · MBTA down');
  assert.equal(statusProblem({ lastError: 'x', lastOk: 1, mapNote: 'Map: rate limited' }), 'Stale (x)');
});

test('vehicleNote: null when every leg answered; a 429 wins over other failures', () => {
  const ok = { status: 'fulfilled', value: {} };
  const down = { status: 'rejected', reason: new Error('HTTP 503') };
  const limited = { status: 'rejected', reason: Object.assign(new Error('Rate limited (429)'), { rateLimited: true }) };
  assert.equal(vehicleNote([]), null);
  assert.equal(vehicleNote([ok, ok]), null);
  assert.equal(vehicleNote([ok, down]), 'Map: vehicles unavailable');
  assert.equal(vehicleNote([down, down]), 'Map: vehicles unavailable');
  assert.equal(vehicleNote([limited, ok]), 'Map: rate limited');
  assert.equal(vehicleNote([down, limited]), 'Map: rate limited');
});

test('rowAriaLabel', () => {
  assert.equal(rowAriaLabel('Leave in 5 min', '7:04am', '7:50am'), 'Leave in 5 min, 7:04am, arrive 7:50am');
  assert.equal(rowAriaLabel('Departs in 1 min', '7:06am', '7:50am', true), 'Departs in 1 min, 7:06am, arrive 7:50am, reminder set');
  // The collapsed row's visible text in order: legs, badge, arrival; the bell (an image) last.
  assert.equal(rowAriaLabel('Leave in 6 min', '7:02am', '~7:57am', false, ['Bus 132', 'Orange', 'scheduled']),
    'Leave in 6 min, 7:02am, Bus 132, Orange, scheduled, arrive ~7:57am');
  assert.equal(rowAriaLabel('Leave in 2 min', '7:24am', '~7:41am', true, ['Orange', 'every 6 min']),
    'Leave in 2 min, 7:24am, Orange, every 6 min, arrive ~7:41am, reminder set');
});

test('formatDistance: meters to 10 m under a kilometer, else km', () => {
  assert.equal(formatDistance(0), '0 m');
  assert.equal(formatDistance(124), '120 m');
  assert.equal(formatDistance(126), '130 m');
  assert.equal(formatDistance(994), '990 m');
  assert.equal(formatDistance(996), '1.0 km');
  assert.equal(formatDistance(3420), '3.4 km');
});

test('routeDistances: each route at its nearest stop; unknown stops ignored', () => {
  const here = { lat: 42.4385, lon: -71.0711 };
  const stop = (id, lat, lon) => ({ id, attributes: { latitude: lat, longitude: lon } });
  const stops = [stop('a', 42.4385, -71.0711), stop('b', 42.4367, -71.0711), stop('c', null, null)];
  const sch = (route, s) => ({ relationships: { route: { data: { id: route } }, stop: { data: { id: s } } } });
  const d = routeDistances(stops, [sch('132', 'b'), sch('132', 'a'), sch('136', 'b'), sch('99', 'zzz'), sch('101', 'c')], here);
  assert.equal(d.get('132'), 0);
  assert.ok(Math.abs(d.get('136') - 200) < 5);
  assert.equal(d.has('99'), false);
  assert.equal(d.has('101'), false);
});

test('byDistance: nearest first, stable, items without coordinates last', () => {
  const here = { lat: 42.4385, lon: -71.0711 };
  const items = [{ id: 'far', lat: 42.45, lon: -71.0711 }, { id: 'none' }, { id: 'near', lat: 42.4386, lon: -71.0711 }, { id: 'near2', lat: 42.4386, lon: -71.0711 }];
  const out = byDistance(items, here, x => (x.lat == null ? null : x));
  assert.deepEqual(out.map(x => x.item.id), ['near', 'near2', 'far', 'none']);
  assert.equal(out[3].meters, null);
  assert.ok(out[0].meters > 10 && out[0].meters < 12);
});

test('trimStopsDoc keeps ids, names, coordinates and child ids; drops included records', () => {
  const doc = JSON.parse(readFileSync('test/browser/fixtures/stops-Orange-0.json', 'utf8'));
  doc.included = [{ type: 'stop', id: 'node-x', attributes: { name: 'Entrance' } }];
  const t = trimStopsDoc(doc);
  assert.equal(t.included, undefined);
  assert.equal(t.data.length, doc.data.length);
  const og = t.data.find(s => s.id === 'place-ogmnl');
  assert.deepEqual(og.attributes, { name: 'Oak Grove', latitude: 42.43668, longitude: -71.071097 });
  assert.ok(og.relationships.child_stops.data.some(c => c.id === '70036'));
  assert.deepEqual(Object.keys(og.relationships.child_stops.data[0]), ['id']);
  assert.deepEqual(trimStopsDoc(null), { data: [] });
});

test('isStale: past the ttl, or no time', () => {
  assert.equal(isStale(1000, 1500, 1000), false);
  assert.equal(isStale(1000, 2000, 1000), true);
  assert.equal(isStale(undefined, 2000, 1000), true);
});

test('previousRides: first-leg vehicles that left in the last 15 min, with their connections', () => {
  // Bus 132 (transfer 5) then Orange.
  const buses = [veh('b0', '07:00', '07:14'), veh('b1', '07:12', '07:26'), veh('b2', '07:20', '07:34'), veh('b3', '07:40', '07:54')];
  const trains = [veh('o1', '07:31', '07:46'), veh('o2', '07:36', '07:51')];
  const rides = previousRides(homeToOffice, [buses, trains], at('07:24'));
  // b0 left 24 min ago (out of the window), b3 not yet; b2 (07:34 + 5) has no train after: skipped.
  assert.deepEqual(rides.map(r => [r.key, r.legs.map(l => l.tripId)]), [['b1', ['b1', 'o1']]]);
  const [r] = rides;
  assert.deepEqual([r.firstDep, r.eta], [at('07:12'), at('07:46') + 10 * MIN]);
  assert.deepEqual([r.legs[0].label, r.legs[0].dep, r.legs[1].route], ['132', at('07:12'), 'Orange']);
  // Window edges: leaving now and 15 min ago are in (b2 now has o3).
  const both = [buses, [...trains, veh('o3', '07:40', '07:55')]];
  assert.deepEqual(previousRides(homeToOffice, both, at('07:20')).map(r => r.key), ['b1', 'b2']);
  assert.deepEqual(previousRides(homeToOffice, both, at('07:27')).map(r => r.key), ['b1', 'b2']);
  assert.deepEqual(previousRides(homeToOffice, both, at('07:35')).map(r => r.key), ['b2']); // b1 left 23 min ago
});

test('rideAlertStep: heads-up at 3 stops, get off at 1, the time fallback, missed connections, done', () => {
  const leg = (tripId, dep, arr, label) => ({ route: label, label, tripId, dep: at(dep), arr: at(arr), source: 'live' });
  const ride = { boardedAt: at('07:10'), legs: [leg('b1', '07:10', '07:25', 'Bus 132'), leg('o1', '07:33', '07:50', 'Orange')] };
  const riding0 = { kind: 'riding', leg: 0, eta: at('08:00') };
  const stops = n => ({ vehicle: null, stops: Array.from({ length: n }, (_, k) => ({ name: `S${k}`, dropOff: k === n - 1 })) });
  const step = (alert, n, t, phase = riding0, outlook = null) => rideAlertStep(alert, ride, phase, n == null ? null : stops(n), outlook, at(t));
  const kinds = r => r.sends.map(x => x.kind);

  let r = step({}, 6, '07:12');
  assert.deepEqual([kinds(r), r.done, r.alert.sent[0].first], [[], false, 6]);
  r = step(r.alert, 3, '07:18');
  assert.deepEqual(r.sends, [{ kind: 'headsUp', leg: 0, n: 3 }]);
  r = step(r.alert, 2, '07:20');
  assert.deepEqual(kinds(r), []); // not twice
  r = step(r.alert, 1, '07:22');
  assert.deepEqual(r.sends, [{ kind: 'getOff', leg: 0 }]);
  assert.deepEqual(kinds(step(r.alert, 1, '07:23')), []);
  // Boarded within 2 stops of the drop-off: no heads-up.
  r = step({}, 3, '07:12');
  assert.deepEqual(kinds(r), []);
  assert.deepEqual(kinds(step(r.alert, 1, '07:20')), ['getOff']);
  // No stop list: get off GET_OFF_MIN before the arrival.
  assert.deepEqual(kinds(step({}, null, '07:22')), []);
  assert.deepEqual(kinds(step({}, null, '07:23')), ['getOff']);
  // The second leg is tracked separately.
  const riding1 = { kind: 'riding', leg: 1, eta: at('08:00') };
  assert.deepEqual(step(r.alert, 1, '07:48', riding1).sends, [{ kind: 'getOff', leg: 1 }]);
  // A missed connection once per missed departure; no connection once.
  const missed = { leg: 1, missedDep: at('07:33'), legs: ride.legs };
  r = step({}, 5, '07:20', riding0, missed);
  assert.deepEqual(kinds(r), ['missed']);
  assert.deepEqual(kinds(step(r.alert, 5, '07:21', riding0, missed)), []);
  assert.deepEqual(kinds(step(r.alert, 5, '07:22', riding0, { ...missed, missedDep: at('07:39') })), ['missed']);
  const none = { leg: 1, none: true, needed: at('07:30') };
  r = step({}, 5, '07:20', riding0, none);
  assert.deepEqual([kinds(r), kinds(step(r.alert, 5, '07:21', riding0, none))], [['none'], []]);
  // In the transfer: nothing; walking, or 3 h after boarding: done.
  assert.deepEqual(step({}, null, '07:30', { kind: 'transfer', leg: 1 }).done, false);
  assert.equal(step({}, null, '07:55', { kind: 'walking', leg: 2 }).done, true);
  assert.equal(step({}, 6, '10:10').done, true);
});

test('rideAlertStep: sent alerts are updated as times move UPDATE_MIN+ min', () => {
  const leg = (tripId, dep, arr) => ({ route: 'Orange', label: 'Orange', tripId, dep: at(dep), arr: at(arr), source: 'live' });
  const ride = (arr0, dep1) => ({ boardedAt: at('07:10'), legs: [leg('b1', '07:10', arr0), leg('o1', dep1, '07:50')] });
  const riding0 = { kind: 'riding', leg: 0 };
  const stops = n => ({ vehicle: null, stops: Array.from({ length: n }, (_, k) => ({ name: `S${k}`, dropOff: k === n - 1 })) });
  const outlook = (r, extra = {}) => ({ leg: 1, needed: r.legs[0].arr, margin: 5 * MIN, legs: r.legs, missedDep: null, none: false, ...extra });
  const step = (alert, r, n, t, phase = riding0, o = outlook(r)) => rideAlertStep(alert, r, phase, n == null ? null : stops(n), o, at(t));

  // The heads-up's arrival: 1 min is jitter; 2+ min later updates quietly, earlier alerts.
  let r = step({}, ride('07:25', '07:33'), 6, '07:12');
  r = step(r.alert, ride('07:25', '07:33'), 3, '07:18');
  assert.equal(r.alert.sent[0].arr, at('07:25'));
  assert.deepEqual(step(r.alert, ride('07:26', '07:33'), 3, '07:19').sends, []);
  r = step(r.alert, ride('07:27', '07:33'), 3, '07:19');
  assert.deepEqual(r.sends, [{ kind: 'headsUp', leg: 0, n: 3, update: true, was: at('07:25'), earlier: false }]);
  assert.equal(step(r.alert, ride('07:25', '07:33'), 2, '07:20').sends[0].earlier, true);
  // The get-off's next departure, through the transfer; not after the next leg is boarded.
  r = step(r.alert, ride('07:27', '07:33'), 1, '07:25');
  assert.deepEqual([r.sends, r.alert.sent[0].nextDep], [[{ kind: 'getOff', leg: 0 }], at('07:33')]);
  const transfer = { kind: 'transfer', leg: 1 };
  assert.deepEqual(step(r.alert, ride('07:27', '07:34'), null, '07:28', transfer).sends, []);
  const moved = step(r.alert, ride('07:27', '07:36'), null, '07:28', transfer);
  assert.deepEqual(moved.sends, [{ kind: 'getOff', leg: 0, update: true, was: at('07:33'), earlier: false }]);
  assert.deepEqual(step(moved.alert, ride('07:27', '07:36'), null, '07:29', transfer).sends, []);
  assert.deepEqual(step(r.alert, ride('07:27', '07:40'), 5, '07:40', { kind: 'riding', leg: 1 }, null).sends, []);
  // A missed connection's replacement; its later moves are missed-alert updates, not get-off ones.
  const r0 = ride('07:30', '07:33');
  const replaced = ride('07:30', '07:38');
  r = step({ sent: { 0: { first: 6, getOff: true, nextDep: at('07:33') } } }, r0, null, '07:31', transfer, outlook(r0, { missedDep: at('07:33'), legs: replaced.legs }));
  assert.deepEqual(r.sends, [{ kind: 'missed', leg: 1, missedDep: at('07:33') }]);
  assert.deepEqual(r.alert.missedNext, { leg: 1, dep: at('07:38') });
  const later = ride('07:30', '07:41');
  assert.deepEqual(step(r.alert, later, null, '07:32', transfer).sends,
    [{ kind: 'missed', leg: 1, missedDep: at('07:33'), update: true, was: at('07:38'), earlier: false }]);
  assert.deepEqual(step(r.alert, ride('07:30', '07:39'), null, '07:32', transfer).sends, []);
});

test('rideAlertText: heads-up, get off (transfer / last leg), missed, no connection', () => {
  const leg = (tripId, dep, arr, label, headsign) => ({ route: label, label, tripId, dep: at(dep), arr: at(arr), source: 'live', headsign });
  const ride = { boardedAt: at('17:41'), legs: [leg('o1', '17:41', '17:56', 'Orange'), leg('b1', '18:26', '18:38', 'Bus 132', 'Redstone')] };
  const ctx = (extra = {}) => ({ ride, outlook: null, stopName: 'Oak Grove', walkAfter: 5, nowMs: at('17:50'), ...extra });
  assert.deepEqual(rideAlertText({ kind: 'headsUp', leg: 0, n: 3 }, ctx()), { title: '3 stops to Oak Grove', body: 'Orange Line · arrive 5:56pm' });
  const outlook = { leg: 1, needed: at('18:01'), margin: 25 * MIN, legs: ride.legs, missedDep: null, none: false };
  assert.deepEqual(rideAlertText({ kind: 'getOff', leg: 0 }, ctx({ outlook })),
    { title: 'Next stop: Oak Grove · get off', body: 'Then Bus 132 toward Redstone at 6:26pm · 25 min to spare' });
  assert.deepEqual(rideAlertText({ kind: 'getOff', leg: 1 }, ctx({ stopName: 'Main St @ South St' })),
    { title: 'Next stop: Main St @ South St · get off', body: 'Arrive ~6:43pm' });
  assert.equal(rideAlertText({ kind: 'getOff', leg: 1 }, ctx({ stopName: undefined })).title, 'Next stop: get off');
  const replanned = [ride.legs[0], leg('b2', '18:54', '19:06', 'Bus 132')];
  assert.deepEqual(rideAlertText({ kind: 'missed', leg: 1 }, ctx({ outlook: { ...outlook, legs: replanned, missedDep: at('18:26') } })),
    { title: 'Missed the 6:26pm Bus 132', body: 'Next: Bus 132 6:54pm · arrive 7:11pm' });
  // Updates show the time last sent; a missed alert's update names the departure it missed.
  assert.equal(rideAlertText({ kind: 'headsUp', leg: 0, n: 3, update: true, was: at('17:54') }, ctx()).body, 'Orange Line · arrive 5:56pm (was 5:54pm)');
  assert.equal(rideAlertText({ kind: 'getOff', leg: 0, update: true, was: at('18:22') }, ctx({ outlook })).body,
    'Then Bus 132 toward Redstone at 6:26pm · 25 min to spare (was 6:22pm)');
  assert.deepEqual(rideAlertText({ kind: 'missed', leg: 1, missedDep: at('18:20'), update: true, was: at('18:50') }, ctx({ outlook: { ...outlook, legs: replanned } })),
    { title: 'Missed the 6:20pm Bus 132', body: 'Next: Bus 132 6:54pm (was 6:50pm) · arrive 7:11pm' });
  assert.equal(rideAlertText({ kind: 'none', leg: 1 }, ctx({ outlook: { ...outlook, none: true } })).title, 'No connection after 6:01pm');
});

test('islandLabel: subway initials, bus and Silver Line numbers', () => {
  assert.deepEqual(['Orange', 'Red', 'Green B', 'Bus 132', 'Silver SL1', 'Mattapan'].map(label => islandLabel({ label })),
    ['OL', 'RL', 'GL B', '132', 'SL1', 'M']);
  assert.equal(islandLabel({ label: 'Green', routeLabels: { 'Green-D': 'Green D' }, vehicleRoute: 'Green-D' }), 'GL D');
});

test('liveActivityState: riding, get off, transfer, missed and no connection, walking, arrived', () => {
  const leg = (tripId, dep, arr, label, color, headsign) => ({ route: label, label, color, tripId, dep: at(dep), arr: at(arr), source: 'live', headsign });
  const ride = { boardedAt: at('17:41'), legs: [leg('o1', '17:41', '17:56', 'Orange', 'ED8B00'), leg('b1', '18:06', '18:18', 'Bus 132', 'FFC72C', 'Redstone')] };
  const sec = hhmm => at(hhmm) / 1000;
  const stops = n => ({ vehicle: null, stops: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: i === n - 1 ? 'Oak Grove' : `S${i}`, time: 0, dropOff: i === n - 1 })) });
  const outlook = { leg: 1, needed: at('18:01'), margin: 5 * MIN, legs: ride.legs, missedDep: null, none: false };
  const riding = liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(4), outlook, 5, at('17:50'));
  assert.deepEqual(riding, {
    phase: 'riding', warn: false, late: false, nextLate: false, color: 'ED8B00', label: 'OL', title: 'Orange · 4 stops', until: sec('17:56'), stops: 4,
    sub: 'Get off 5:56pm at Oak Grove', next: 'Then Bus 132 toward Redstone at 6:06pm · 5 min to spare', nextWarn: false,
    legs: [{ color: 'ED8B00', dep: sec('17:41'), arr: sec('17:56') }, { color: 'FFC72C', dep: sec('18:06'), arr: sec('18:18') }], soon: false,
    // The leave card's layout (2026-10-31): "Get off in 4 stops · 6 min", "● Orange Line to Oak
    // Grove" (2026-11-06: the drop-off in the headsign's place), "then ● Bus 132 at 6:06pm" with
    // the trip's arrival.
    head: 'Get off in 4 stops', countTo: sec('17:56'), countAfter: true, headTime: '', long: 'Orange Line', headsign: '', right: 'arrive 6:23pm',
    dropOff: 'Oak Grove', note: '', emoji: '🚇', islandText: '4 stops', then: [{ label: 'Bus 132', color: 'FFC72C' }], thenText: 'at 6:06pm', thenState: '',
  });
  const card = st => [st.head, st.countTo, st.countAfter, st.headTime, st.long, st.headsign, st.right, st.note, st.emoji, st.islandText, st.then.map(l => l.label).join(), st.thenText, st.nextWarn];
  // A tight connection: the time amber (`thenState`; `nextWarn` for older builds), the headline not (`warn`).
  const tight = liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(4), { ...outlook, margin: MIN }, 5, at('17:50'));
  assert.deepEqual([tight.next, tight.nextWarn, tight.warn], ['Then Bus 132 toward Redstone at 6:06pm · tight', true, false]);
  assert.deepEqual([tight.thenText, tight.thenState, tight.nextWarn], ['at 6:06pm', 'tight', true]);
  assert.deepEqual([tight.late, tight.nextLate], [false, false]);
  // The last 80 s: "<1 minute" on the card.
  assert.equal(liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(1), outlook, 5, at('17:56') - 81_000).soon, false);
  assert.equal(liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(1), outlook, 5, at('17:56') - 80_000).soon, true);
  assert.equal(liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(1), outlook, 5, at('17:57')).soon, true); // late: still
  const getOff = liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(1), outlook, 5, at('17:55'));
  assert.equal(getOff.title, 'Next stop: get off');
  assert.deepEqual(card(getOff).slice(0, 3).concat(getOff.islandText), ['Get off next stop', sec('17:56'), true, 'next']);
  const here = liveActivityState(ride, { kind: 'riding', leg: 0 }, { ...stops(1), vehicle: { atDropOff: true } }, outlook, 5, at('17:56'));
  assert.deepEqual([here.head, here.countTo, here.islandText], ['Get off here', 0, 'here']);
  const noStops = liveActivityState(ride, { kind: 'riding', leg: 1 }, null, null, 5, at('18:10'));
  assert.deepEqual([noStops.title, noStops.stops, noStops.sub, noStops.next], ['Bus 132', -1, 'Arrive 6:18pm', 'Arrive ~6:23pm']);
  // No stop list: minutes; the last leg: no connection line.
  assert.deepEqual(card(noStops), ['Get off in', sec('18:18'), false, '', 'Bus 132', 'Redstone', 'arrive 6:23pm', '', '🚌', '', '', '', false]);
  const transfer = liveActivityState(ride, { kind: 'transfer', leg: 1 }, null, outlook, 5, at('17:58'));
  assert.deepEqual([transfer.title, transfer.label, transfer.until, transfer.sub, transfer.warn], ['Bus 132', '132', sec('18:06'), 'Toward Redstone · 6:06pm · 5 min to spare', false]);
  assert.deepEqual(card(transfer), ['Bus 132 in', sec('18:06'), false, '6:06pm', 'Bus 132', 'Redstone', 'arrive 6:23pm', '5 min to spare', '🚌', '', '', '', false]);
  const tightTransfer = liveActivityState(ride, { kind: 'transfer', leg: 1 }, null, { ...outlook, margin: MIN }, 5, at('17:58'));
  assert.deepEqual([tightTransfer.sub, tightTransfer.warn], ['Toward Redstone · 6:06pm · tight', true]);
  assert.equal(tightTransfer.note, 'tight');
  assert.equal(tightTransfer.late, false); // amber, not red
  assert.equal(liveActivityState(ride, { kind: 'transfer', leg: 1 }, null, null, 5, at('17:58')).sub, 'Toward Redstone · 6:06pm');
  const replanned = [ride.legs[0], leg('b2', '18:14', '18:26', 'Bus 132', 'FFC72C')];
  const missed = liveActivityState(ride, { kind: 'transfer', leg: 1 }, null, { ...outlook, legs: replanned, missedDep: at('18:06') }, 5, at('18:07'));
  assert.deepEqual([missed.title, missed.warn, missed.until, missed.sub, missed.next], ['Missed the 6:06pm · next 6:14pm', true, sec('18:14'), 'Bus 132 · 6:14pm', 'Arrive ~6:31pm']);
  assert.deepEqual([missed.head, missed.headTime, missed.note, missed.right], ['Bus 132 in', '6:14pm', 'Missed the 6:06pm', 'arrive 6:31pm']);
  assert.equal(missed.late, true); // red
  const missedAhead = liveActivityState(ride, { kind: 'riding', leg: 0 }, null, { ...outlook, legs: replanned, missedDep: at('18:06') }, 5, at('17:50'));
  assert.deepEqual([missedAhead.warn, missedAhead.next], [true, 'Then Bus 132 at 6:14pm (missed 6:06pm)']);
  assert.deepEqual([missedAhead.thenText, missedAhead.thenState, missedAhead.nextWarn, missedAhead.right], ['at 6:14pm', 'missed', true, 'arrive 6:31pm']);
  assert.deepEqual([missedAhead.late, missedAhead.nextLate], [true, false]); // the time red via thenState
  // The app re-plans itself (ride.missed): the same card.
  const appRide = { ...ride, legs: replanned, missed: { leg: 1, dep: at('18:06') } };
  const appAhead = liveActivityState(appRide, { kind: 'riding', leg: 0 }, null, { ...outlook, legs: replanned }, 5, at('17:50'));
  assert.deepEqual([appAhead.warn, appAhead.next], [true, 'Then Bus 132 at 6:14pm (missed 6:06pm)']);
  assert.deepEqual([appAhead.thenText, appAhead.thenState], ['at 6:14pm', 'missed']);
  const appMissed = liveActivityState(appRide, { kind: 'transfer', leg: 1 }, null, { ...outlook, legs: replanned }, 5, at('18:07'));
  assert.deepEqual([appMissed.title, appMissed.warn], ['Missed the 6:06pm · next 6:14pm', true]);
  const none = liveActivityState(ride, { kind: 'transfer', leg: 1 }, null, { ...outlook, none: true }, 5, at('18:07'));
  assert.deepEqual([none.title, none.warn, none.next], ['No connection after 6:01pm', true, 'Open the app for another way.']);
  assert.deepEqual([none.head, none.long, none.note], ['No connection after 6:01pm', '', 'Open the app for another way.']);
  assert.equal(none.late, true);
  const noneAhead = liveActivityState(ride, { kind: 'riding', leg: 0 }, null, { ...outlook, none: true }, 5, at('17:50'));
  assert.deepEqual([noneAhead.then, noneAhead.thenText, noneAhead.thenState, noneAhead.nextWarn], [[], 'No connection after 6:01pm', '', true]);
  assert.deepEqual([noneAhead.late, noneAhead.nextLate], [true, true]); // the whole line red
  const walking = liveActivityState(ride, { kind: 'walking', leg: 2 }, null, null, 5, at('18:20'));
  assert.deepEqual([walking.label, walking.title, walking.until, walking.sub], ['🚶', 'Walking', sec('18:23'), 'Arrive ~6:23pm']);
  assert.deepEqual(card(walking), ['Arrive in', sec('18:23'), false, '6:23pm', '', '', '', '', '🚶', '', '', '', false]);
  const arrived = liveActivityState(ride, { kind: 'arrived', leg: 2 }, null, null, 5, at('18:24'));
  assert.deepEqual([arrived.title, arrived.until, arrived.color, arrived.soon], ['Arrived ~6:23pm', 0, '', false]);
  assert.deepEqual(card(arrived), ['Arrived', 0, false, '6:23pm', '', '', '', '', '', '', '', '', false]);
});

test('checkRide: the trip, one leg per transit leg, times, and a ride ending soon', () => {
  const now = at('07:00');
  const legs = [{ tripId: 'b1', dep: at('07:10'), arr: at('07:25'), label: 'Bus 132' }, { tripId: 'o1', dep: at('07:33'), arr: at('07:50') }];
  const ride = { legs, boardedAt: at('07:10') };
  assert.equal(checkRide(homeToOffice, ride, now), null);
  assert.equal(checkRide({ name: 'x' }, ride, now), 'trip is invalid');
  assert.equal(checkRide(homeToOffice, { ...ride, legs: legs.slice(1) }, now), 'ride.legs must match the trip');
  assert.equal(checkRide(homeToOffice, { ...ride, legs: [{ ...legs[0], tripId: 7 }, legs[1]] }, now), 'ride leg tripId is invalid');
  assert.equal(checkRide(homeToOffice, { ...ride, legs: [{ ...legs[0], arr: at('07:00') }, legs[1]] }, now), 'ride leg times are invalid');
  assert.equal(checkRide(homeToOffice, { ...ride, legs: [{ ...legs[0], label: 5 }, legs[1]] }, now), 'ride leg label is invalid');
  assert.equal(checkRide(homeToOffice, { ...ride, boardedAt: 'x' }, now), 'ride.boardedAt is invalid');
  assert.equal(checkRide(homeToOffice, ride, at('14:00')), 'the ride must end in the next 6 hours');
});

test('proxyRequestError: the allowlist of paths and parameters', () => {
  const [trip] = JSON.parse(readFileSync('test/fixtures/bus-orange.json', 'utf8')).trips;
  const leg = tripShape(trip).transit[1];
  // What the app and the server send passes.
  assert.equal(proxyRequestError('/predictions', Object.entries(legQuery(leg))), null);
  assert.equal(proxyRequestError('/predictions', Object.entries(rideStopsQuery('t1'))), null);
  assert.equal(proxyRequestError('/alerts', [['filter[route]', '132,Orange'], ['filter[datetime]', 'NOW'], ['fields[alert]', 'effect']]), null);
  assert.equal(proxyRequestError('/route_patterns', [['filter[route]', 'Red'], ['filter[canonical]', 'true'], ['include', 'representative_trip.stops'], ['fields[trip]', '']]), null);
  assert.equal(proxyRequestError('/facilities', []), 'path is not allowed');
  assert.equal(proxyRequestError('/vehicles', [['filter[route]', 'Orange'], ['fields[vehicle]', 'latitude']]), null);
  assert.equal(proxyRequestError('/toString', []), 'path is not allowed');
  assert.equal(proxyRequestError('/stops', [['api_key', 'k']]), 'api_key is not allowed');
  assert.equal(proxyRequestError('/alerts', [['filter[stop]', 'x']]), 'filter[stop] is not allowed');
  assert.equal(proxyRequestError('/stops', [['filter[route]', 'a'], ['filter[route]', 'b']]), 'filter[route] is repeated');
  assert.equal(proxyRequestError('/stops', [['filter[route]', 'x'.repeat(2001)]]), 'filter[route] is too long');
  assert.deepEqual(Object.fromEntries(Object.entries(MBTA_PROXY_PATHS).map(([p, v]) => [p, v.cache])), {
    '/predictions': 'predictions', '/schedules': 'schedules', '/alerts': 'alerts', '/routes': 'static', '/stops': 'static', '/route_patterns': 'static', '/vehicles': 'vehicles',
  });
  assert.equal(CACHE_CLASSES.predictions.stale, 2 * 60_000);
  // Static lists too broad to keep need a route or a point, and a small radius.
  assert.equal(proxyRequestError('/stops', [['fields[stop]', 'name']]), 'filter[route] or filter[latitude] is required');
  assert.equal(proxyRequestError('/route_patterns', [['filter[canonical]', 'true']]), 'filter[route] is required');
  const at = r => [['filter[latitude]', '42.4'], ['filter[longitude]', '-71.0'], ['filter[radius]', r]];
  assert.equal(proxyRequestError('/stops', at('1')), 'filter[radius] is too large');
  assert.equal(proxyRequestError('/stops', at('abc')), 'filter[radius] is too large');
  assert.equal(proxyRequestError('/stops', at(String(NEARBY_ME_DEGREES))), null);
  assert.equal(proxyRequestError('/stops', at('0.003')), null);
  assert.equal(proxyRequestError('/stops', [['filter[route]', 'Red'], ['filter[direction_id]', '0'], ['fields[stop]', 'name'], ['include', 'child_stops']]), null);
  assert.ok(Object.entries(shapesQuery('132', 1)).length > 0 && proxyRequestError('/route_patterns', Object.entries(shapesQuery('132', 1))) === null);
});

test('mbtaCacheKey: sorted parameters, without the API key', () => {
  assert.equal(mbtaCacheKey('/stops', { 'filter[route]': 'Red', 'fields[stop]': 'name', api_key: 'k' }), '/stops?fields%5Bstop%5D=name&filter%5Broute%5D=Red');
  assert.equal(mbtaCacheKey('/stops', { 'fields[stop]': 'name', 'filter[route]': 'Red' }), mbtaCacheKey('/stops', { 'filter[route]': 'Red', 'fields[stop]': 'name' }));
  assert.equal(mbtaCacheKey('/routes', { 'filter[type]': 3 }), '/routes?filter%5Btype%5D=3');
});

test('remembered live times survive a reload, per trip legs, pruned after 30 min', () => {
  const t0 = Date.UTC(2026, 9, 13, 13, 40);
  const transit = [{ route: '132', stop: 's1', alight: 's2' }, { route: 'Orange', stop: 'o1', alight: 'o2' }];
  const key = liveKey(transit);
  assert.notEqual(key, liveKey([{ ...transit[0], alight: 's3' }, transit[1]]));
  const memory = [new Map([['b1', { dep: t0, arr: t0 + 11 * 60_000, route: '132' }]]), new Map()];
  const old = { [liveKey([transit[1]])]: [[['o9', { dep: t0 - 40 * 60_000, arr: t0 }]]] };
  const stored = JSON.parse(JSON.stringify(storeLive(old, key, memory, t0)));
  assert.deepEqual(Object.keys(stored), [key]); // the stale trip's entries are gone
  assert.deepEqual(loadLive(stored, key, t0 + 60_000), memory);
  assert.deepEqual(loadLive(stored, key, t0 + 31 * 60_000), [new Map(), new Map()]);
  assert.equal(loadLive(stored, liveKey([transit[1]]), t0), null);
  assert.equal(loadLive(null, key, t0), null);
});

test('nextPush: a reminder\'s heads-up then Leave now; a ride\'s heads-up, then get off, per leg', () => {
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUps: [10, 5] }, at('06:50')), { kind: 'headsUp', at: at('06:54'), text: 'Leave in 10 min' });
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUps: [5] }, at('06:55')), { kind: 'headsUp', at: at('06:59'), text: 'Leave in 5 min' });
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUp: true }, at('06:50')), { kind: 'headsUp', at: at('06:59'), text: 'Leave in 5 min' });
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUps: [] }, at('07:00')), { kind: 'leave', at: at('07:04'), text: 'Leave now' });
  // A leave card past its leave-by: it ends when the vehicle leaves.
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUps: [], card: { left: true, firstDep: at('07:10') } }, at('07:05')), { kind: 'board', at: at('07:10'), text: 'Did you get on?' });
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUps: [], left: true, seen: { firstDep: at('07:11') } }, at('07:05')), { kind: 'board', at: at('07:11'), text: 'Did you get on?' });
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUps: [5], started: { atStop: 1 }, seen: { firstDep: at('07:11') } }, at('07:00')), { kind: 'board', at: at('07:11'), text: 'Did you get on? (if late)' });
  assert.deepEqual(nextPush({ leaveBy: at('07:04'), headsUps: [], asked: at('07:11'), seen: { firstDep: at('07:11') } }, at('07:12')), { kind: 'end', at: at('07:41'), text: 'Question closes' });
  const trip = { name: 'Home to office', legs: [{ kind: 'walk', minutes: 5 }, { kind: 'transit', route: '132', stop: 's1', alight: 's2' },
    { kind: 'transfer', minutes: 5 }, { kind: 'transit', route: 'Orange', stop: 'o1', alight: 'o2' }, { kind: 'walk', minutes: 10 }] };
  const ride = { boardedAt: at('07:08'), legs: [
    { tripId: 'b1', route: '132', label: '132', dep: at('07:08'), arr: at('07:22') }, { tripId: 'o1', route: 'Orange', label: 'Orange', dep: at('07:32'), arr: at('07:47') }] };
  const e = alert => ({ kind: 'ride', trip, ride, alert: { sent: alert } });
  assert.deepEqual(nextPush(e({}), at('07:10')), { kind: 'headsUp', at: null, text: '3 stops to your stop · 132' });
  // The heads-up sent, or a short ride (3 stops or fewer when first seen): get off ~2 min before the arrival.
  assert.deepEqual(nextPush(e({ 0: { first: 9, headsUp: true } }), at('07:15')), { kind: 'getOff', at: at('07:20'), approx: true, text: 'Next stop: get off · 132' });
  assert.equal(nextPush(e({ 0: { first: 2 } }), at('07:15')).kind, 'getOff');
  // In the transfer: the next leg's alerts.
  assert.deepEqual(nextPush(e({ 0: { first: 9, headsUp: true, getOff: true } }), at('07:25')), { kind: 'headsUp', at: null, text: '3 stops to your stop · Orange Line' });
  assert.equal(nextPush(e({ 0: { getOff: true }, 1: { first: 9, headsUp: true, getOff: true } }), at('07:46')), null);
  assert.equal(nextPush(e({}), at('07:50')), null); // walking: nothing left
});

// The leave card (Phase 3a): the mockup's times (leave by 7:39, last chance 7:42, bus at 7:48, arrive 8:25).
const leaveRow = () => ({
  key: 'b1', leaveBy: at('07:39'), lastChance: at('07:42'), firstDep: at('07:48'), eta: at('08:25'), timingIdx: 1,
  legs: [{ route: '132', label: 'Bus 132', color: 'FFC72C', headsign: 'Malden', tripId: 'b1', dep: at('07:48'), arr: at('08:02') },
    { route: 'Orange', label: 'Orange', color: 'ED8B00', tripId: 'o1', dep: at('08:06'), arr: at('08:15') }],
});
// ActivityKit decodes pushed content into RideState (ios/App/Shared/RideState.swift): a missing
// required field drops the push silently on the phone.
const RIDE_STATE_KEYS = ['phase', 'warn', 'color', 'label', 'title', 'until', 'stops', 'sub', 'next', 'legs'];
const hasRideStateKeys = st => RIDE_STATE_KEYS.every(k => st[k] !== undefined && st[k] !== null);

test('leaveActivityState: leave in, moved, leave now, departs, gone', () => {
  const row = leaveRow();
  const sec = hhmm => at(hhmm) / 1000;
  assert.deepEqual(['07:30', '07:39', '07:42', '07:48'].map(h => leavePhase(row, at(h))), ['before', 'now', 'departs', 'gone']);
  const before = leaveActivityState(row, at('07:30'));
  assert.deepEqual(before, {
    phase: 'leave', warn: false, late: false, color: 'FFC72C', label: '132', title: 'Leave in', until: sec('07:39'), stops: -1,
    sub: 'Bus 132 toward Malden', next: 'Leave by 7:39am · arrive 8:25am',
    legs: [{ color: 'FFC72C', dep: sec('07:48'), arr: sec('08:02') }, { color: 'ED8B00', dep: sec('08:06'), arr: sec('08:15') }],
    island: 'Leave', join: ' ', soon: false,
    head: 'Leave in', countTo: sec('07:39'), headTime: '7:39am', long: 'Bus 132', headsign: 'Malden', right: 'arrive 8:25am', note: '', emoji: '🚶', then: [{ label: 'Orange', color: 'ED8B00' }], thenText: '',
  });
  const moved = leaveActivityState({ ...row, leaveBy: at('07:36') }, at('07:30'), { was: at('07:39') });
  assert.deepEqual([moved.warn, moved.next, moved.headTime, moved.note], [true, 'Leave by 7:36am (was 7:39am)', '7:36am', 'Moved (was 7:39am)']);
  assert.equal(leaveActivityState(row, at('07:39') - 81_000).soon, false);
  assert.equal(leaveActivityState(row, at('07:39') - 80_000).soon, true);
  const now = leaveActivityState(row, at('07:40'));
  // Past the leave-by: the departure, counted down to (CLAUDE.md "UI rules").
  assert.deepEqual([now.phase, now.title, now.join, now.until, now.warn, now.island, now.sub, now.next, now.soon],
    ['now', 'Leave now · departs in', ' ', sec('07:48'), true, 'Leave now', 'Bus 132 toward Malden at 7:48am', 'Arrive 8:25am', false]);
  assert.equal(now.sub, firstVehicleLine(row, at('07:40')));
  // Amber to the last chance, red past it (`late`; `warn` stays for older builds); gone: muted by phase.
  assert.deepEqual([now.warn, now.late], [true, false]);
  // The new layout: no "Leave now", straight to the departure.
  assert.deepEqual([now.head, now.countTo, now.headTime, now.right, now.note, now.emoji], ['Departs in', sec('07:48'), '7:48am', 'arrive 8:25am', '', '🚌']);
  const departs = leaveActivityState(row, at('07:46'));
  assert.deepEqual([departs.phase, departs.title, departs.until, departs.warn, departs.island, departs.sub, departs.next],
    ['departs', 'Departs in', sec('07:48'), true, 'Departs', 'Bus 132 toward Malden at 7:48am', 'Arrive 8:25am']);
  assert.deepEqual([departs.head, departs.countTo, departs.headTime, departs.right, departs.emoji], ['Departs in', sec('07:48'), '7:48am', 'arrive 8:25am', '🚌']);
  assert.deepEqual([departs.warn, departs.late], [true, true]);
  const gone = leaveActivityState(row, at('07:48'));
  assert.deepEqual([gone.warn, gone.late], [true, false]);
  assert.deepEqual([gone.phase, gone.title, gone.until, gone.island, gone.sub], ['gone', 'Missed · left 7:48am', 0, '', 'Bus 132 toward Malden']);
  assert.deepEqual([gone.head, gone.countTo, gone.headTime, gone.long, gone.right, gone.note, gone.emoji], ['Missed · left 7:48am', 0, '', 'Bus 132', '', '', '']);
  const cancelled = leaveCancelledState(before);
  assert.deepEqual([cancelled.phase, cancelled.title, cancelled.sub, cancelled.next, cancelled.until, cancelled.color], ['cancelled', 'Ride cancelled', '', 'Open the app for the next one.', 0, 'FFC72C']);
  assert.deepEqual([cancelled.head, cancelled.countTo, cancelled.long, cancelled.right, cancelled.note, cancelled.emoji], ['Ride cancelled', 0, '', '', 'Open the app for the next one.', '']);
  assert.deepEqual([leaveCancelledState(null).head, leaveCancelledState(null).long], ['Ride cancelled', '']);
  assert.deepEqual([leaveCancelledState(departs).late, leaveCancelledState({ ...departs, nextLate: true }).nextLate], [false, false]);
  const ask = askActivityState(row, at('07:50'));
  assert.deepEqual([ask.phase, ask.title, ask.sub, ask.next, ask.until, ask.island, ask.warn, ask.soon, ask.label],
    ['ask', 'Did you get on?', 'Bus 132 toward Malden left at 7:48am', 'Tap to answer', 0, 'Got on?', false, false, '132']);
  // The departure beside the question, the trip's arrival on the line (2026-10-31).
  assert.deepEqual([ask.head, ask.countTo, ask.headTime, ask.long, ask.headsign, ask.right, ask.note, ask.emoji], ['Did you get on?', 0, 'left 7:48am', 'Bus 132', 'Malden', 'arrive 8:25am', '', '']);
  assert.equal(ask.askDep, row.firstDep / 1000); // the Yes / Missed it links' departure
  assert.deepEqual(askActivityState({ legs: row.legs, firstDep: row.firstDep, eta: row.eta }, at('07:50')), ask); // the server's saved row
  assert.equal(askActivityState({ legs: row.legs, firstDep: row.firstDep }, at('07:50')).right, ''); // saved before the arrival was
  for (const st of [before, moved, now, departs, gone, cancelled, leaveCancelledState(null), ask]) assert.ok(hasRideStateKeys(st), st.phase);
  assert.deepEqual(reminderText('board', 'Home to office', row, at('07:49')), { title: 'Did you get on the 7:48am Bus 132?', body: 'Home to office · tap to answer' });
});

test('modeEmoji: 🚌 bus and Silver Line, 🚇 subway, 🚊 light rail, 🚆 commuter rail', () => {
  const e = label => modeEmoji({ label });
  assert.deepEqual(['Bus 132', 'Silver SL1', 'Red', 'Orange', 'Blue', 'Green B', 'Green', 'Mattapan', 'CR Haverhill', 'CR', 'Boat'].map(e), ['🚌', '🚌', '🚇', '🚇', '🚇', '🚊', '🚊', '🚊', '🚆', '🚆', '']);
  assert.equal(modeEmoji({ label: 'Green', vehicleRoute: 'Green-D', routeLabels: { 'Green-D': 'Green D' } }), '🚊');
});

test('tripMarker: 🔔 while belled, the ridden leg\'s mode while riding, else none', () => {
  const t = s => at(s);
  assert.equal(tripMarker(null, 0, t('07:00')), '');
  assert.equal(tripMarker({ kind: 'track', at: t('07:00') }, 0, t('07:00')), '');
  assert.equal(tripMarker({ kind: 'leaving', at: t('07:00') }, 0, t('07:00')), ''); // started without the bell
  assert.equal(tripMarker({ kind: 'track', bell: true, pinned: true }, 0, t('07:00')), '🔔');
  assert.equal(tripMarker({ kind: 'leaving', bell: true, pinned: true }, 0, t('07:00')), '🔔');
  const ride = { boardedAt: t('07:48'), legs: [
    { label: 'Bus 132', route: '132', dep: t('07:48'), arr: t('08:05') },
    { label: 'Orange', route: 'Orange', dep: t('08:10'), arr: t('08:25') }] };
  const m = now => tripMarker({ kind: 'track', ride }, 5, t(now));
  assert.deepEqual(['07:50', '08:07', '08:15', '08:27', '09:00'].map(m), ['🚌', '🚌', '🚇', '🚇', '']);
  const one = leg => tripMarker({ ride: { boardedAt: t('07:48'), legs: [{ dep: t('07:48'), arr: t('08:05'), ...leg }] } }, 0, t('07:50'));
  assert.equal(one({ label: 'Green B', route: 'Green-B' }), '🚊');
  assert.equal(one({ label: 'CR Haverhill', route: 'CR-Haverhill' }), '🚆');
  assert.equal(one({ label: 'Ferry', route: 'Boat-F1' }), '⛴');
  assert.equal(one({ label: 'Shuttle', route: 'Shuttle-X' }), '🔔');
});

test('walkActivityState: on the way, at the stop, late', () => {
  const row = { ...leaveRow(), leaveBy: null, enRoute: true };
  const leaving = walkActivityState(row, { kind: 'leaving', at: at('07:38'), atStop: at('07:45') }, at('07:40'));
  assert.deepEqual([leaving.phase, leaving.title, leaving.join, leaving.until, leaving.island, leaving.sub, leaving.next, leaving.warn],
    ['walk', 'Bus 132 in', ' ', at('07:48') / 1000, 'Departs', 'At the stop ~7:45am · 3 min to spare', 'Arrive 8:25am', false]);
  assert.equal(leaving.late, false);
  assert.deepEqual([leaving.head, leaving.countTo, leaving.headTime, leaving.right, leaving.note, leaving.emoji],
    ['Departs in', at('07:48') / 1000, '7:48am', 'arrive 8:25am', 'At the stop ~7:45am · 3 min to spare', '🚌']);
  assert.ok(hasRideStateKeys(leaving));
  // A headway leg: the arrival is an estimate ("~").
  assert.equal(walkActivityState({ ...row, legs: [{ ...row.legs[0], every: 6 }] }, { kind: 'leaving', at: at('07:38'), atStop: at('07:45') }, at('07:40')).next, 'Arrive ~8:25am');
  assert.equal(walkActivityState(row, { kind: 'leaving', at: at('07:38'), atStop: at('07:45') }, at('07:46')).sub, 'At the stop ~7:45am · 3 min to spare');
  assert.equal(walkActivityState(row, { kind: 'stop', at: at('07:44'), atStop: at('07:44') }, at('07:44')).sub, 'At the stop since 7:44am · 4 min to spare');
  const late = walkActivityState(row, { kind: 'leaving', at: at('07:43'), atStop: at('07:50') }, at('07:44'));
  assert.deepEqual([late.sub, late.warn, late.note], ['At the stop ~7:50am · 2 min late', true, 'At the stop ~7:50am · 2 min late']);
  assert.equal(late.late, true); // red
});

test('walkActivityState: seconds late or to spare', () => {
  const row = { ...leaveRow(), leaveBy: null, enRoute: true };
  const walk = seconds => walkActivityState(row, { kind: 'leaving', at: at('07:40'), atStop: row.firstDep + seconds * 1000 }, at('07:40'));
  const of = s => [s.sub.split(' · ')[1], s.warn, s.late];
  assert.deepEqual(of(walk(-40)), ['0 min to spare', false, false]);
  assert.deepEqual(of(walk(0)), ['0 min to spare', false, false]);
  assert.deepEqual(of(walk(20)), ['1 min late', true, true]);
  assert.deepEqual(of(walk(61)), ['2 min late', true, true]);
});

test('leaveCardStarts: at once when set within 8 h; set further ahead, at the 10-min heads-up', () => {
  const H = 60 * 60_000;
  const rem = { startToken: 'ab'.repeat(32), leaveBy: at('07:39'), headsUps: [10, 5], createdAt: at('05:00') };
  const step = (action, headsUps, leaveBy = at('07:39')) => ({ action, leaveBy, headsUps });
  assert.equal(LEAVE_CARD_MIN, 10);
  assert.equal(LEAVE_CARD_MAX_MIN, 480);
  // At once (the first check after the bell), early or not.
  assert.equal(leaveCardStarts(rem, step('wait', [10, 5]), at('05:00')), true);
  assert.equal(leaveCardStarts(rem, step('wait', [10, 5]), at('07:20')), true);
  assert.equal(leaveCardStarts({ ...rem, createdAt: at('07:39') - 8 * H }, step('wait', [10, 5]), at('07:39') - 8 * H), true); // exactly 8 h
  // Set over 8 h ahead: at the 10-min heads-up, as before.
  const far = { ...rem, createdAt: at('07:39') - 9 * H };
  assert.equal(leaveCardStarts(far, step('wait', [10, 5]), at('07:20')), false);
  assert.equal(leaveCardStarts(far, step('headsUp', [5]), at('07:30')), true);
  assert.equal(leaveCardStarts(far, step('headsUp', []), at('07:35')), true); // a late poll: both passed
  assert.equal(leaveCardStarts({ ...far, headsUps: [5] }, step('wait', [5]), at('07:31')), true);
  // No createdAt (older reminders): counted from now.
  const { createdAt: _, ...old } = rem;
  assert.equal(leaveCardStarts(old, step('wait', [10, 5]), at('07:20')), true);
  assert.equal(leaveCardStarts(old, step('wait', [10, 5]), at('07:39') - 9 * H), false);
  assert.equal(leaveCardStarts({ ...rem, startToken: undefined }, step('headsUp', [5]), at('07:30')), false);
  assert.equal(leaveCardStarts({ ...rem, card: { token: null } }, step('headsUp', [5]), at('07:30')), false);
  assert.equal(leaveCardStarts({ ...rem, headsUps: [] }, step('leave', []), at('07:39')), false);
  assert.equal(leaveCardStarts(rem, step('update', [5]), at('07:31')), false);
});

test('leaveActivityState: early (an hour or more ahead): "Leave at", no countdown; moved; then the countdown', () => {
  const row = leaveRow();
  const sec = hhmm => at(hhmm) / 1000;
  assert.equal(LEAVE_CARD_EARLY_MIN, 60);
  const early = leaveActivityState(row, at('06:30'));
  assert.deepEqual(early, {
    phase: 'early', warn: false, late: false, color: 'FFC72C', label: '132', title: 'Leave at 7:39am', until: 0, stops: -1,
    sub: 'Bus 132 toward Malden', next: 'Arrive 8:25am',
    legs: [{ color: 'FFC72C', dep: sec('07:48'), arr: sec('08:02') }, { color: 'ED8B00', dep: sec('08:06'), arr: sec('08:15') }],
    island: 'Leave 7:39am', join: ' ', soon: false,
    // The new layout counts down from the start ("Leave in 1h 9m · 7:39am").
    head: 'Leave in', countTo: sec('07:39'), headTime: '7:39am', long: 'Bus 132', headsign: 'Malden', right: 'arrive 8:25am', note: '', emoji: '🚶', then: [{ label: 'Orange', color: 'ED8B00' }], thenText: '',
  });
  assert.ok(hasRideStateKeys(early));
  assert.equal(leaveCardEarly(row.leaveBy, at('06:39') - 1000), true);
  assert.equal(leaveActivityState(row, at('06:39') - 1000).phase, 'early');
  const switched = leaveActivityState(row, at('06:39')); // exactly 60 min: the countdown
  assert.deepEqual([switched.phase, switched.title, switched.until, switched.next], ['leave', 'Leave in', sec('07:39'), 'Leave by 7:39am · arrive 8:25am']);
  const moved = leaveActivityState({ ...row, leaveBy: at('07:36') }, at('06:00'), { was: at('07:39') });
  assert.deepEqual([moved.title, moved.warn, moved.island, moved.next, moved.until], ['Leave at 7:36am', true, 'Leave 7:36am', 'Moved (was 7:39am) · arrive 8:25am', 0]);
  assert.deepEqual([moved.countTo, moved.headTime, moved.note], [sec('07:36'), '7:36am', 'Moved (was 7:39am)']);
  assert.deepEqual(leaveStartText('Home to office', row, at('06:30')), { title: 'Leave at 7:39am · Home to office', body: 'Bus 132 toward Malden at 7:48am' });
  // A late bell (past the leave-by): the departure.
  assert.deepEqual(leaveStartText('Home to office', row, at('07:40')), { title: 'Departs in 8 min · Home to office', body: 'Bus 132 toward Malden at 7:48am' });
  assert.deepEqual(leaveStartText('Home to office', row, at('07:30')), reminderText('headsUp', 'Home to office', row, at('07:30')));
});

test('scrubApiKey drops api_key from a URL and leaves others alone', () => {
  assert.equal(scrubApiKey('https://api-v3.mbta.com/stops?filter%5Broute%5D=Red&api_key=k'), 'https://api-v3.mbta.com/stops?filter%5Broute%5D=Red');
  assert.equal(scrubApiKey('https://api-v3.mbta.com/stops?api_key=k'), 'https://api-v3.mbta.com/stops');
  assert.equal(scrubApiKey('https://t-minus.lucasp.net/api/config'), 'https://t-minus.lucasp.net/api/config');
  assert.equal(scrubApiKey(undefined), undefined);
});

test('rumInitOptions: null without IDs; same-origin /api/ gets trace headers; version from the footer', () => {
  const origin = 'https://t-minus.lucasp.net';
  assert.equal(rumInitOptions(null, 'Version 2026-10-24 · 4430fa3647', origin), null);
  assert.equal(rumInitOptions({ applicationId: 'a' }, 'Version 2026-10-24 · 4430fa3647', origin), null);
  const o = rumInitOptions({ applicationId: 'a', clientToken: 'pub' }, 'Version 2026-10-24 · 4430fa3647', origin);
  assert.deepEqual(
    { ...o, allowedTracingUrls: undefined, beforeSend: undefined },
    {
      applicationId: 'a', clientToken: 'pub', site: 'datadoghq.com', service: 't-minus-web', env: 'prod', version: '4430fa3647',
      sessionSampleRate: 100, sessionReplaySampleRate: 0, trackResources: true, trackUserInteractions: false, trackLongTasks: false,
      allowedTracingUrls: undefined, beforeSend: undefined,
    });
  const [{ match, propagatorTypes }] = o.allowedTracingUrls;
  assert.deepEqual(propagatorTypes, ['datadog', 'tracecontext']);
  assert.equal(match(`${origin}/api/mbta/stops?x=1`), true);
  assert.equal(match(`${origin}/index.html`), false);
  assert.equal(match('https://api-v3.mbta.com/api/stops'), false);
  const event = { resource: { url: 'https://api-v3.mbta.com/stops?api_key=k' } };
  assert.equal(o.beforeSend(event), true);
  assert.equal(event.resource.url, 'https://api-v3.mbta.com/stops');
});

test('stop counts: from the trip\'s stop list (not stop_sequence), borrowed trips, ride lines', () => {
  const M = 60_000;
  // Orange-like: sequences 1, 10, 20, 30, 40 on child platforms, given out of order.
  const rec = (id, seq) => ({ type: 'schedule', attributes: { stop_sequence: seq }, relationships: { stop: { data: { id } } } });
  const plat = (id, parent) => ({ type: 'stop', id, relationships: { parent_station: { data: { id: parent } } } });
  const doc = {
    data: [rec('p3', 20), rec('p1', 1), rec('p5', 40), rec('p2', 10), rec('p4', 30)],
    included: [plat('p1', 'place-a'), plat('p4', 'place-d')],
  };
  assert.equal(tripStopCount(doc, 'place-a', 'place-d'), 3);
  assert.equal(tripStopCount(doc, 'p4', 'p5'), 1);
  assert.equal(tripStopCount(doc, 'place-d', 'place-a'), null); // wrong order
  assert.equal(tripStopCount(doc, 'nowhere', 'p5'), null);
  assert.equal(tripStopCount({ data: [] }, 'p1', 'p2'), null);
  assert.equal(tripStopCount(null, 'p1', 'p2'), null);
  assert.deepEqual(tripStopsQuery('t1', '2026-10-05'), {
    'filter[trip]': 't1', 'filter[date]': '2026-10-05', include: 'stop', 'fields[schedule]': 'stop_sequence,arrival_time,departure_time', 'fields[stop]': 'parent_station' });
  assert.equal(proxyRequestError('/schedules', Object.entries(tripStopsQuery('t1', '2026-10-05'))), null);

  // The trip to count: its own when scheduled, else the scheduled one closest in time.
  const at = (trip, stop, ms) => ({ type: 'schedule', attributes: { departure_time: new Date(ms).toISOString(), arrival_time: new Date(ms).toISOString() },
    relationships: { trip: { data: { id: trip } }, stop: { data: { id: stop } } } });
  const t0 = Date.parse('2026-10-05T12:00:00Z');
  const sched = mergeTrips(null, { data: [at('s1', 'a', t0), at('s1', 'b', t0 + 10 * M), at('s2', 'a', t0 + 6 * M), at('s2', 'b', t0 + 16 * M)] });
  const leg = { stop: 'a', alight: 'b' };
  assert.equal(stopCountTrip({ tripId: 's1', dep: t0 }, leg, sched), 's1');
  assert.equal(stopCountTrip({ tripId: 'ADDED-1', dep: t0 + 5 * M }, leg, sched), 's2');
  assert.equal(stopCountTrip({ tripId: 'ADDED-1', dep: t0 + 5 * M }, leg, null), 'ADDED-1');
  assert.equal(stopCountTrip({ tripId: 'ADDED-1', dep: t0 }, leg, new Map()), null);

  // The ride line: stops and minutes when known.
  const orange = { label: 'Orange', route: 'Orange' };
  assert.equal(stopCountText(1), '1 stop');
  assert.equal(rideLine({ leg: orange, stops: 13, minutes: '12 min' }), 'Orange Line · 13 stops · 12 min');
  assert.equal(rideLine({ leg: orange, stops: 1, minutes: '12 min' }), 'Orange Line · 1 stop · 12 min');
  assert.equal(rideLine({ leg: orange, minutes: '12 min' }), 'Orange Line · 12 min');
  assert.equal(rideLine({ leg: orange, stops: 13, minutes: null }), 'Orange Line · 13 stops');
  assert.equal(rideLine({ leg: orange, minutes: null }), 'Orange Line');

  // Timeline steps carry the counts given (rows) or the option legs' (auto-route).
  const trip = { legs: [{ kind: 'transit', route: '132', direction_id: 1, stop: 'x', alight: 'y' }, { kind: 'transfer', minutes: 3 },
    { kind: 'transit', route: 'Orange', direction_id: 0, stop: 'y2', alight: 'z' }] };
  const row = { leaveBy: 0, eta: 40 * M, legs: [{ label: 'Bus 132', dep: 0, arr: 10 * M }, { label: 'Orange', dep: 15 * M, arr: 30 * M }] };
  const legSteps = c => timelineSteps(row, trip, 0, 0, new Map(), c).filter(s => s.kind === 'leg').map(s => s.stops);
  assert.deepEqual(legSteps([2, 1]), [2, 1]);
  assert.deepEqual(legSteps([null, 4]), [undefined, 4]);
  assert.deepEqual(legSteps(), [undefined, undefined]);
  const legs = [{ label: 'Bus 132' }, { label: 'Orange' }];
  const opt = optionSteps({ legs: [{ stops: 9 }, {}], transfers: [] }, { walkBefore: 0, walkAfter: 0, legs });
  assert.deepEqual(opt.filter(s => s.kind === 'leg').map(s => s.stops), [9, undefined]);
});

test('shownTrip: the one-off unless another trip was picked by hand since; else pickTrip', () => {
  const cfg = { trips: [{ id: 'a', name: 'a', legs: [] }, { id: 'b', name: 'b', legs: [] }, { id: 'o', name: 'one-off', legs: [] }] };
  assert.equal(shownTrip(at('08:00'), cfg, at('07:00'), null, 'a'), 2);
  assert.equal(shownTrip(at('08:00'), cfg, at('07:00'), { id: 'a', setAt: at('06:00') }, 'b'), 2); // picked before the one-off
  assert.equal(shownTrip(at('08:00'), cfg, at('07:00'), { id: 'a', setAt: at('07:30') }, 'b'), 0);
  assert.equal(shownTrip(at('08:00'), cfg, at('07:00'), { id: 'o', setAt: at('07:30') }, 'b'), 2);
  assert.equal(shownTrip(at('08:00'), cfg, at('07:00'), { id: 'gone', setAt: at('07:30') }, 'b'), 2); // its trip is gone
  assert.equal(shownTrip(at('08:00'), cfg, null, null, 'b'), 1);
});

test('widgetRequest / widgetRequestError: the trips and the choice\'s inputs', () => {
  const cfg = { ...WITH_IDS, stopSlackMinutes: 2 };
  const b = widgetRequest(cfg, null, { id: 'office', setAt: 5 }, 'office');
  assert.deepEqual(Object.keys(b), ['trips', 'stopSlackMinutes', 'oneOffAt', 'override', 'lastUsed', 'state']);
  assert.equal(b.state, null);
  assert.equal(b.stopSlackMinutes, 2);
  assert.equal(widgetRequestError(b), null);
  assert.equal(widgetRequestError(widgetRequest(null, null, null, null)), null); // no trips
  assert.equal(widgetRequestError({ ...b, trips: [{ name: 'x' }] }), 'trips is invalid');
  assert.equal(widgetRequestError({ ...b, stopSlackMinutes: 99 }), 'stopSlackMinutes is invalid');
  assert.equal(widgetRequestError({ ...b, override: { id: 1, setAt: 5 } }), 'override is invalid');
  assert.equal(widgetRequestError({ ...b, override: { index: 1, setAt: 5 } }), 'override is invalid');
  assert.equal(widgetRequestError({ ...b, lastUsed: 1 }), 'lastUsed is invalid');
  assert.equal(widgetRequestError({ ...b, trips: EXAMPLE.trips }), 'trips is invalid'); // without ids
  assert.equal(widgetRequest(cfg, null, null, 1).lastUsed, null);
  assert.equal(widgetRequestError(null), 'trips is invalid');
  // `dropped`: only the saved trips' non-empty lists.
  const d = [{ tripId: 'b1', dep: 5 }];
  const sent = widgetRequest(cfg, null, null, null, null, { home: d, office: [], gone: d });
  assert.deepEqual(sent.dropped, { home: d });
  assert.equal(widgetRequestError(sent), null);
  for (const dropped of ['x', [], { home: 'x' }, { home: [{ tripId: '', dep: 5 }] }, { home: [{ tripId: 'b1' }] }]) {
    assert.equal(widgetRequestError({ ...b, dropped }), 'dropped is invalid', JSON.stringify(dropped));
  }
});

test('droppedList, droppedTrips: the cancelled first vehicles, until 30 min after their departure', () => {
  const entry = { legs: [{ tripId: 'b1' }, { tripId: 'o1' }], firstDep: at('07:10'), belled: true };
  const list = droppedList([entry], at('07:39'));
  assert.deepEqual(list, [{ tripId: 'b1', dep: at('07:10') }]);
  assert.deepEqual(droppedList([entry], at('07:40')), []);
  assert.deepEqual(droppedTrips(list, at('07:39')), ['b1']);
  assert.deepEqual(droppedTrips(list, at('07:40')), []); // trip ids repeat every day
  assert.deepEqual([droppedTrips(null, 0), droppedList(null, 0)], [[], []]);
  assert.equal(droppedList(Array(30).fill(entry), at('07:00')).length, 20);
  assert.equal(validDropped(Array(21).fill(list[0])), false);
});

test('widgetState: the one state the widget follows, ride first; only what the server needs', () => {
  const trips = WITH_IDS.trips;
  const legs = leaveRow().legs.map(l => ({ ...l, stopName: 'x' }));
  const target = { key: 'b1', legs };
  const bell = { kind: 'track', at: at('07:00'), pinned: true, bell: true, target };
  const walk = { kind: 'leaving', at: at('07:30'), atStop: at('07:40'), target };
  const ride = { kind: 'stop', at: at('07:30'), atStop: at('07:40'), ride: { legs, boardedAt: at('07:48'), missed: { leg: 1, dep: at('08:06') } }, alert: { id: 'a' } };
  assert.equal(widgetState({}, trips), null);
  assert.equal(widgetState({ home: { kind: 'track', at: 1 } }, trips), null); // a pin without a target
  const b = widgetState({ office: bell }, trips);
  assert.deepEqual(b, { trip: 'office', kind: 'track', at: at('07:00'), atStop: null, pinned: true, target: { key: 'b1', legs: leaveRow().legs } });
  assert.equal(widgetState({ home: walk, office: bell }, trips).kind, 'leaving');
  const r = widgetState({ home: ride, office: bell }, trips);
  assert.deepEqual(r.ride, { legs: leaveRow().legs, boardedAt: at('07:48'), missed: { leg: 1, dep: at('08:06') } });
  assert.equal(widgetState({ gone: walk, 0: ride }, trips), null); // states for ids no trip has
  const body = st => widgetRequest(WITH_IDS, null, null, null, st);
  for (const st of [b, r, widgetState({ home: walk }, trips)]) assert.equal(widgetRequestError(body(st)), null);
  assert.equal(widgetRequestError(body({ ...b, trip: 'nope' })), 'state.trip is invalid');
  assert.equal(widgetRequestError(body({ ...b, trip: 1 })), 'state.trip is invalid');
  assert.equal(widgetRequestError(body({ ...b, kind: 'x' })), 'state is invalid');
  assert.equal(widgetRequestError(body({ ...b, target: { key: 'b1', legs: legs.slice(1) } })), 'state.target is invalid');
  assert.equal(widgetRequestError(body({ ...r, ride: { ...r.ride, boardedAt: 'x' } })), 'state.ride is invalid');
  assert.equal(widgetRequestError(body({ ...b, target: undefined })), 'state is invalid');
  assert.equal(widgetRequestError(body('x')), 'state is invalid');
});

test('widgetFollow: ride, the question, walking, the bell; each until its end', () => {
  const row = leaveRow();
  const target = { key: 'b1', legs: row.legs };
  const bell = { kind: 'track', at: at('07:00'), atStop: null, pinned: true, target };
  const walk = { kind: 'leaving', at: at('07:30'), atStop: at('07:44'), pinned: false, target };
  // The bell: its row until the departure, then the question for ASK_MINUTES.
  assert.deepEqual(widgetFollow(bell, [row], 10, at('07:30')), { kind: 'bell', row });
  assert.equal(widgetFollow(bell, [], 10, at('07:30')), null); // the row is gone: leave times
  assert.deepEqual(widgetFollow(bell, [], 10, at('07:50')), { kind: 'ask', row: { legs: row.legs, firstDep: at('07:48'), eta: at('08:25') } });
  assert.equal(widgetFollow(bell, [], 10, at('08:18')), null);
  assert.equal(widgetFollow({ ...bell, asking: { dep: at('07:49') } }, [], 10, at('07:50')).row.firstDep, at('07:49'));
  // Walking: to the departure; at the stop in time: boarded; late: none (or the question when belled).
  assert.deepEqual(widgetFollow(walk, [row], 10, at('07:35')), { kind: 'walk', row, enRoute: walk });
  assert.deepEqual(widgetFollow(walk, [], 10, at('07:50')), { kind: 'ride', ride: { legs: row.legs, boardedAt: at('07:48') } });
  assert.equal(widgetFollow({ ...walk, atStop: at('07:49') }, [], 10, at('07:50')), null);
  assert.equal(widgetFollow({ ...walk, atStop: at('07:49'), pinned: true }, [], 10, at('07:50')).kind, 'ask');
  assert.equal(widgetFollow({ ...walk, target: { ...target, legs: row.legs.map(l => ({ ...l, dep: l.dep + 3600_000, arr: l.arr + 3600_000 })) } }, [], 10, at('08:01')), null); // 30 min after the tap
  // A ride: planned first (planRide), which says whether it is over.
  const ride = { legs: row.legs, boardedAt: at('07:48') };
  assert.deepEqual(widgetFollow({ ...walk, ride }, [], 10, at('08:29')), { kind: 'ride', ride });
  assert.deepEqual(widgetFollow({ ...walk, ride }, [], 10, at('08:30')), { kind: 'ride', ride });
  assert.equal(widgetFollow(null, [], 10, at('08:00')), null);
});

test('widgetView following: the bell, walking, the question, riding (stops, connection), the transfer, the end', () => {
  const row = leaveRow();
  const when = (hhmm, s = 0) => (at(hhmm) + s * 1000) / 1000;
  const shownAt = (v, sec) => v.entries.filter(e => e.at <= sec).at(-1);
  const look = e => [e.head, e.headTime, e.long, e.headsign, e.arrive, e.note, e.then.map(l => l.label).join(), e.thenText, e.warn, e.thenWarn];
  // The bell: the belled row's leave times, then the question at its departure.
  const bell = widgetView('Home → Work', null, at('07:30'), { kind: 'bell', row });
  assert.deepEqual(bell.rows.map(r => r.time), ['7:39am']);
  assert.deepEqual([shownAt(bell, when('07:30')).head, shownAt(bell, when('07:30')).headTime], ['Leave in 9 min', '7:39am']);
  assert.deepEqual(look(shownAt(bell, when('07:49'))), ['Did you get on?', 'left 7:48am', 'Bus 132', 'Malden', 'arrive 8:25am', '', 'Orange', '', false, false]);
  assert.equal(shownAt(bell, when('07:49')).dep, row.firstDep / 1000); // the widget's Yes / Missed it
  assert.equal(shownAt(bell, when('07:30')).dep, undefined);
  assert.equal(bell.end, when('08:18'));
  // Walking: "Departs in", the at-stop note; amber once late.
  const walk = { kind: 'leaving', at: at('07:30'), atStop: at('07:44'), pinned: false };
  const w = widgetView('Home → Work', [], at('07:40'), { kind: 'walk', row, enRoute: walk });
  assert.deepEqual(look(w.entries[0]), ['Departs in 8 min', '7:48am', 'Bus 132', 'Malden', 'arrive 8:25am', 'At the stop ~7:44am · 4 min to spare', 'Orange', '', false, false]);
  assert.equal(shownAt(w, when('07:44')).note, 'At the stop ~7:44am · 4 min to spare');
  assert.deepEqual([w.end, w.refresh], [when('07:48'), when('07:48')]);
  const lateWalk = widgetView('Home → Work', [], at('07:40'), { kind: 'walk', row, enRoute: { ...walk, atStop: at('07:50') } });
  assert.deepEqual([lateWalk.entries[0].warn, lateWalk.entries[0].note], [true, 'At the stop ~7:50am · 2 min late']);
  assert.deepEqual([w.entries[0].late, lateWalk.entries[0].late], [false, true]); // red once late
  // Riding: "Get off in 3 stops · 9 min" from the reload's stop times, one fewer at each stop;
  // the connection line; the transfer; walking; arrived.
  const ride = { legs: row.legs, boardedAt: at('07:48') };
  const stops = { vehicle: null, stops: [{ id: 'a', name: 'A', time: at('07:56'), dropOff: false }, { id: 'b', name: 'B', time: at('07:59'), dropOff: false }, { id: 'c', name: 'Oak Grove', time: at('08:02'), dropOff: true }] };
  const outlook = { leg: 1, needed: at('08:04'), margin: 2 * MIN, legs: row.legs, missedDep: null, none: false };
  const r = widgetView('Home → Work', [], at('07:53'), { kind: 'ride', ride, walkAfter: 10, stops, stopsLeg: 0, outlook });
  assert.deepEqual(look(r.entries[0]), ['Get off in 3 stops', '9 min', 'Bus 132', '', 'arrive 8:25am', '', 'Orange', 'at 8:06am', false, false]);
  assert.equal(r.entries[0].dropOff, 'Oak Grove'); // "● Bus 132 to Oak Grove"
  assert.deepEqual([shownAt(r, when('07:56', 1)).head, shownAt(r, when('07:56', 1)).headTime], ['Get off in 2 stops', '5 min']);
  assert.deepEqual([shownAt(r, when('07:59', 1)).head, shownAt(r, when('07:59', 1)).headTime], ['Get off next stop', '2 min']);
  assert.deepEqual(look(shownAt(r, when('08:02', 1))), ['Orange in 3 min', '8:06am', 'Orange Line', '', 'arrive 8:25am', '2 min to spare', '', '', false, false]);
  assert.deepEqual(look(shownAt(r, when('08:07'))).slice(0, 4), ['Get off in 8 min', '', 'Orange Line', '']); // no stop list for the next leg
  assert.deepEqual(look(shownAt(r, when('08:16'))).slice(0, 3), ['Arrive in 9 min', '8:25am', '']);
  assert.deepEqual(look(shownAt(r, when('08:26'))).slice(0, 3), ['Arrived', '8:25am', '']);
  assert.equal(r.end, when('08:30'));
  assert.equal(r.refresh, when('07:56', 5)); // 3 stops left: at each stop
  assert.deepEqual(r.entries.map(e => e.at), [...r.entries.map(e => e.at)].sort((a, b) => a - b));
  // A tight connection: the time amber, the headline not; more than 3 stops: every 5 min.
  const many = { vehicle: null, stops: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, time: at('07:54') + i * 80_000, dropOff: i === 5 })) };
  const tight = widgetView('Home → Work', [], at('07:50'), { kind: 'ride', ride, walkAfter: 10, stops: many, stopsLeg: 0, outlook: { ...outlook, margin: MIN } });
  assert.deepEqual([...look(tight.entries[0]).slice(7), tight.entries[0].thenState], ['at 8:06am', false, true, 'tight']);
  assert.equal(tight.refresh, when('07:55'));
  // At the drop-off at the reload: "Get off here".
  const here = widgetView('Home → Work', [], at('08:01'), { kind: 'ride', ride, walkAfter: 10, stops: { vehicle: { atDropOff: true }, stops: stops.stops.slice(2) }, stopsLeg: 0, outlook });
  assert.deepEqual([here.entries[0].head, here.entries[0].headTime], ['Get off here', '']);
  // No connection: the whole line red (`thenLate`), the headline not (riding); missed: the time
  // red (`thenState`), no `thenLate`.
  const noConn = widgetView('Home → Work', [], at('07:53'), { kind: 'ride', ride, walkAfter: 10, stops, stopsLeg: 0, outlook: { ...outlook, none: true } });
  assert.deepEqual([noConn.entries[0].thenText, noConn.entries[0].thenWarn, noConn.entries[0].thenLate, noConn.entries[0].late, noConn.entries[0].warn], ['No connection after 8:04am', true, true, false, false]);
  const missedConn = widgetView('Home → Work', [], at('07:53'), { kind: 'ride', ride, walkAfter: 10, stops, stopsLeg: 0, outlook: { ...outlook, missedDep: at('08:01') } });
  assert.deepEqual([missedConn.entries[0].thenState, 'thenLate' in missedConn.entries[0], missedConn.entries[0].late], ['missed', false, false]);
  assert.equal('thenLate' in r.entries[0], false);
});

test('widgetView following: a stop counts until 30 s after its departure (`last`), as the cards and the island', () => {
  const row = leaveRow();
  const when = (hhmm, s = 0) => (at(hhmm) + s * 1000) / 1000;
  const shownAt = (v, sec) => v.entries.filter(e => e.at <= sec).at(-1);
  const ride = { legs: row.legs, boardedAt: at('07:48') };
  const stops = { vehicle: null, stops: [
    { id: 'a', name: 'A', time: at('07:56'), last: at('07:57'), dropOff: false },
    { id: 'b', name: 'B', time: at('07:59'), last: at('07:59'), dropOff: false },
    { id: 'c', name: 'Oak Grove', time: at('08:02'), last: at('08:02'), dropOff: true }] };
  const follow = { kind: 'ride', ride, walkAfter: 10, stops, stopsLeg: 0, outlook: null };
  const r = widgetView('Home → Work', [], at('07:53'), follow);
  assert.equal(shownAt(r, when('07:56', 1)).head, 'Get off in 3 stops'); // arrived at 7:56, dwelling until 7:57
  assert.equal(shownAt(r, when('07:57', 29)).head, 'Get off in 3 stops');
  assert.equal(shownAt(r, when('07:57', 31)).head, 'Get off in 2 stops');
  assert.equal(shownAt(r, when('07:59', 31)).head, 'Get off next stop');
  assert.equal(r.refresh, when('07:57', 35)); // 3 left: the next drop, with the usual 5 s
  // The large size's stops left follow the same rule.
  const large = { trip: { name: 't', legs: [{ kind: 'walk', minutes: 5 }, { kind: 'transit', route: '132', direction_id: 0, stop: '25996', alight: '5991' }, { kind: 'transit', route: 'Orange', direction_id: 0, stop: '70036', alight: 'place-state' }, { kind: 'walk', minutes: 10 }] }, slack: 1, names: new Map(), counts: [] };
  const lr = widgetView('Home → Work', [], at('07:53'), follow, large);
  const along = sec => lr.entries.filter(e => e.at <= sec).at(-1).tl.along.stops.map(x => x.name);
  assert.deepEqual(along(when('07:57', 10)), ['A', 'B']);
  assert.deepEqual(along(when('07:57', 31)), ['B']);
});

const TL_NAMES = new Map([['25996', 'Main St @ South St'], ['5991', 'Washington St opp Oak Grove Sta'], ['place-ogmnl', 'Oak Grove'], ['place-state', 'State']]);
const tlText = rows => rows.map(r => [r.kind, r.name ?? r.text, r.time ?? r.toward ?? ''].join('|'));

test('widgetTimeline: the app timeline as text rows, no Leave; en route without the first walk', () => {
  const trip = EXAMPLE.trips[0];
  const tl = widgetTimeline(leaveRow(), trip, 2, TL_NAMES, [6, null]);
  assert.deepEqual(tlText(tl.rows), [
    'walk|Walk 5 min · 2 min early at the stop|', 'stop|Main St @ South St|7:48am', 'ride|Bus 132 · 6 stops · 14 min|toward Malden',
    'stop|Washington St opp Oak Grove Sta|8:02am', 'walk|Walk 5 min · 1 min short|', 'stop|Oak Grove|8:06am', 'ride|Orange Line · 9 min|',
    'stop|State|8:15am', 'walk|Walk 10 min|', 'end|Arrive|8:25am',
  ]);
  assert.deepEqual(tl.legs, [{ from: 1, ride: 2, to: 3 }, { from: 5, ride: 6, to: 7 }]);
  assert.deepEqual([tl.rows[1].color, tl.rows[1].bar, tl.rows[3].bar], ['FFC72C', 'start', 'end']);
  const enRoute = widgetTimeline(leaveRow(), trip, 2, new Map(), [], { enRoute: true });
  assert.equal(enRoute.rows[0].name, '—'); // unknown stop
  assert.equal(enRoute.rows[0].kind, 'stop'); // no first walk
  // A headway leg: "~" on its times and the arrival; a flag stop.
  const row = leaveRow();
  row.legs[1] = { ...row.legs[1], every: 6, flag: 'alight' };
  const h = widgetTimeline(row, trip, 0, TL_NAMES).rows;
  assert.deepEqual([h[5].time, h.at(-1).time, h[7].name], ['~8:06am', '~8:25am', 'State · Flag stop']);
  // The app's badge on each timed ride row (2026-11-17); "~" on the headway leg's transfer.
  assert.deepEqual([tl.rows[2].source, tl.rows[6].source], [undefined, undefined]); // leaveRow's legs carry no source
  const sourced = leaveRow();
  sourced.legs = [{ ...sourced.legs[0], source: 'scheduled' }, { ...sourced.legs[1], source: 'live', every: 6 }];
  const sr = widgetTimeline(sourced, trip, 0, TL_NAMES).rows;
  assert.deepEqual([sr[2].source, sr[6].source, sr[4].text], ['scheduled', 'every 6 min', 'Walk 5 min · ~1 min short']);
});

test('widgetTimelineMarks: done, current and the hidden time per phase; the stops left on the bar', () => {
  const tl = widgetTimeline(leaveRow(), EXAMPLE.trips[0], 0, TL_NAMES, [], { enRoute: true });
  // stop 0, ride 1, stop 2, transfer 3, stop 4, ride 5, stop 6, walk 7, Arrive 8
  for (const k of ['departs', 'walk', 'ask']) assert.deepEqual(widgetTimelineMarks(tl, k), { done: 0, current: 0, hide: 0 });
  assert.deepEqual(widgetTimelineMarks(tl, 'leave'), { done: 0, current: 0, hide: -1 });
  const stop = (i, dropOff = false) => ({ id: `s${i}`, name: `S${i}`, time: at('07:50') + i * MIN, dropOff });
  const five = { vehicle: null, stops: [1, 2, 3, 4].map(i => stop(i)).concat(stop(5, true)) };
  const m = widgetTimelineMarks(tl, 'ride', { kind: 'riding', leg: 0 }, five);
  assert.deepEqual([m.done, m.current, m.hide, m.along.after, m.along.veh], [1, 2, 2, 1, 'gap']);
  assert.deepEqual(m.along.stops, [1, 2, 3, 4].map(i => ({ name: `S${i}`, time: formatTime(at('07:50') + i * MIN) })));
  const seven = { vehicle: { boarding: true }, stops: [1, 2, 3, 4, 5, 6].map(i => stop(i)).concat(stop(7, true)) };
  const m7 = widgetTimelineMarks(tl, 'ride', { kind: 'riding', leg: 0 }, seven, true);
  assert.deepEqual(m7.along.stops.map(s => s.name ?? s.more), ['S1', 'S2', '… 3 more', 'S6']);
  assert.equal(m7.along.veh, 'board');
  assert.equal(widgetTimelineMarks(tl, 'ride', { kind: 'riding', leg: 0 }, { vehicle: { atDropOff: true }, stops: [stop(5, true)] }).along.veh, '');
  assert.equal(widgetTimelineMarks(tl, 'ride', { kind: 'riding', leg: 1 }).along, undefined);
  assert.deepEqual(widgetTimelineMarks(tl, 'ride', { kind: 'riding', leg: 1 }), { done: 5, current: 2, hide: 6 });
  assert.deepEqual(widgetTimelineMarks(tl, 'ride', { kind: 'transfer', leg: 1 }), { done: 3, current: 2, hide: 4 });
  assert.deepEqual(widgetTimelineMarks(tl, 'ride', { kind: 'walking', leg: 2 }), { done: 7, current: 2, hide: 8 });
  assert.equal(widgetTimelineMarks(tl, 'ride', { kind: 'arrived', leg: 2 }), null);
  // No final walk: Arrive alone is current.
  const bare = widgetTimeline(leaveRow(), { legs: EXAMPLE.trips[0].legs.slice(0, 4) }, 0, TL_NAMES, [], { enRoute: true });
  assert.deepEqual(widgetTimelineMarks(bare, 'ride', { kind: 'walking', leg: 2 }), { done: 7, current: 1, hide: 7 });
});

test('widgetView large: the leave rows\' timeline (Trip timeline only), the departs entries hide the boarding time; following', () => {
  const trip = EXAMPLE.trips[0];
  const large = { trip, slack: 0, names: TL_NAMES, counts: [6, 8] };
  const rows = [leaveRow(), { ...leaveRow(), key: 'b2', leaveBy: at('07:51'), lastChance: at('07:54'), firstDep: at('08:00') }];
  const plain = widgetView('Home → Work', rows, at('07:30'));
  const v = widgetView('Home → Work', rows, at('07:30'), null, large);
  assert.equal(v.rows[0].timeline[2].text, 'Bus 132 · 6 stops · 14 min');
  assert.equal(v.rows[1].timeline[2].text, 'Bus 132 · 14 min'); // later rows: no count
  const shownAt = sec => v.entries.filter(e => e.at <= sec).at(-1);
  assert.deepEqual(shownAt(at('07:30') / 1000).tl, { done: 0, current: 0, hide: -1 });
  assert.deepEqual(shownAt(at('07:40') / 1000).tl, { done: 0, current: 0, hide: 1 }); // "Departs": the boarding stop's time
  assert.deepEqual(v.entries.map(({ tl, ...e }) => e), plain.entries); // the rest as before
  // Riding: the stops left advance with the existing stop entries; the drop-off's time hidden.
  const stops = { vehicle: null, stops: [{ id: 'a', name: 'A', time: at('07:56'), dropOff: false }, { id: 'b', name: 'B', time: at('07:59'), dropOff: false }, { id: 'c', name: 'Oak Grove', time: at('08:02'), dropOff: true }] };
  const follow = { kind: 'ride', ride: { legs: leaveRow().legs, boardedAt: at('07:48') }, walkAfter: 10, stops, stopsLeg: 0, outlook: null };
  const r = widgetView('Home → Work', [], at('07:53'), follow, large);
  const base = widgetView('Home → Work', [], at('07:53'), follow);
  assert.deepEqual(r.entries.map(e => e.at), base.entries.map(e => e.at)); // no added entries
  assert.equal(r.timeline[0].kind, 'stop'); // en route: no first walk
  const at2 = sec => r.entries.filter(e => e.at <= sec).at(-1).tl;
  assert.deepEqual(at2(at('07:53') / 1000).along.stops.map(s => s.name), ['A', 'B']);
  assert.deepEqual(at2(at('07:57') / 1000).along.stops.map(s => s.name), ['B']);
  assert.equal(at2(at('07:57') / 1000).hide, 2);
  assert.deepEqual(at2(at('08:03') / 1000), { done: 3, current: 2, hide: 4 }); // the transfer
  assert.deepEqual(at2(at('08:16') / 1000), { done: 7, current: 2, hide: 8 }); // the final walk
  assert.equal(at2(at('08:26') / 1000), undefined); // arrived: no timeline
  assert.equal('timeline' in base, false);
  // Walking and the bell's question: the target's timeline, the boarding time hidden.
  const w = widgetView('Home → Work', [], at('07:40'), { kind: 'walk', row: leaveRow(), enRoute: { kind: 'leaving', at: at('07:30'), atStop: at('07:44') } }, large);
  assert.deepEqual([w.timeline[0].name, w.entries[0].tl.hide], ['Main St @ South St', 0]);
  const bell = widgetView('Home → Work', null, at('07:30'), { kind: 'bell', row: leaveRow() }, large);
  assert.equal(bell.rows[0].timeline[0].kind, 'walk');
  assert.equal(bell.timeline[0].kind, 'stop');
  assert.deepEqual(bell.entries.filter(e => e.at <= at('07:49') / 1000).at(-1).tl, { done: 0, current: 0, hide: 0 });
  // 2026-11-17: `updated` on large answers only; `nextRide` on the bell's row entries and the walk's.
  assert.equal(v.updated, '7:30am');
  assert.equal('updated' in plain, false);
  const next = { ...large, next: 'Next: leave 7:51am' };
  const nb = widgetView('Home → Work', null, at('07:30'), { kind: 'bell', row: leaveRow() }, next);
  assert.ok(nb.entries.filter(e => e.row >= 0).every(e => e.nextRide === 'Next: leave 7:51am'));
  assert.ok(nb.entries.filter(e => e.row < 0).length > 0 && nb.entries.filter(e => e.row < 0).every(e => !('nextRide' in e))); // the question
  assert.equal(nb.updated, '7:30am');
  const plainBell = widgetView('Home → Work', null, at('07:30'), { kind: 'bell', row: leaveRow() });
  assert.ok(!('updated' in plainBell) && plainBell.entries.every(e => !('nextRide' in e)));
  const nw = widgetView('Home → Work', [], at('07:40'), { kind: 'walk', row: leaveRow(), enRoute: { kind: 'leaving', at: at('07:30'), atStop: at('07:44') } }, next);
  assert.ok(nw.entries.length && nw.entries.every(e => e.nextRide === 'Next: leave 7:51am'));
  const nr = widgetView('Home → Work', [], at('07:53'), follow, next);
  assert.ok(nr.entries.every(e => !('nextRide' in e)) && nr.updated === '7:53am');
});

test('widgetNextRide: the next catchable ride after the followed one; Last ride today; unknown', () => {
  const r1 = leaveRow();
  const r2 = { ...leaveRow(), key: 'b2', leaveBy: at('07:51'), firstDep: at('08:00') };
  const r3 = { ...leaveRow(), key: 'b3', leaveBy: at('08:06'), firstDep: at('08:15') };
  assert.equal(widgetNextRide([r1, r2, r3], r1, false), 'Next: leave 7:51am');
  assert.equal(widgetNextRide([r1, { ...r2, missed: true }, r3], r1, false), 'Next: leave 8:06am');
  assert.equal(widgetNextRide([r1, { ...r3, nextDay: true }], r1, true), 'Last ride today');
  assert.equal(widgetNextRide([r1], r1, true), 'Last ride today');
  assert.equal(widgetNextRide([r1], r1, false), ''); // the rows may not reach the end of service
  const { key: _, ...walking } = r2; // no key: by departure
  assert.equal(widgetNextRide([r1, r2, r3], walking, false), 'Next: leave 8:06am');
});

test('scheduleTimingLeg: the longest headway from schedules, or the pinned leg', () => {
  const trip = { name: 't', legs: [{ kind: 'transit', route: 'A', direction_id: 0, stop: 's1', alight: 's2' }, { kind: 'transit', route: 'B', direction_id: 0, stop: 's3', alight: 's4' }] };
  const sched = (route, stop, alight, times) => doc(times.flatMap((h, i) => [rec('schedule', `${route}${i}`, stop, h, h), rec('schedule', `${route}${i}`, alight, `${h.slice(0, 3)}${String(Number(h.slice(3)) + 5).padStart(2, '0')}`, null)]));
  const docs = [sched('A', 's1', 's2', ['08:00', '08:05', '08:10']), sched('B', 's3', 's4', ['08:00', '08:20', '08:40'])];
  assert.equal(scheduleTimingLeg(trip, docs), 1);
  assert.equal(scheduleTimingLeg({ ...trip, timingLeg: 0 }, docs), 0);
});

test('widgetView: per-minute countdowns, leave now, departs, the next row; early; next day; empty', () => {
  const row = (lb, lc, dep, eta, extra = {}) => ({ ...leaveRow(), leaveBy: at(lb), lastChance: at(lc), firstDep: at(dep), eta: at(eta), ...extra });
  const now = at('07:29') + 30_000;
  const v = widgetView('Home → Work', [row('07:39', '07:42', '07:48', '08:25'), row('07:51', '07:54', '08:00', '08:37')], now);
  // Rows: the leave-by (CLAUDE.md "UI rules").
  // The medium rows' vehicle without its headsign; the small size's line with it (CLAUDE.md "UI rules").
  assert.deepEqual(v.rows[0], { time: '7:39am', vehicle: 'Bus 132', short: 'Bus 132', color: 'FFC72C', label: '132', line: 'Bus 132 → Malden', long: 'Bus 132', headsign: 'Malden', arrive: 'arrive 8:25am', arriveTitle: 'Arrive 8:25am', then: [{ label: 'Orange', color: 'ED8B00' }] });
  const when = (hhmm, s = 0) => (at(hhmm) + s * 1000) / 1000;
  const shown = sec => v.entries.filter(e => e.at <= sec).at(-1);
  const pick = e => [e.row, e.title, e.count, e.warn, e.late];
  const medium = e => [e.head, e.line, e.rowTime, e.next, e.headTime];
  assert.equal(v.entries[0].at, now / 1000);
  assert.deepEqual(pick(shown(now / 1000)), [0, 'Leave 7:39am', 'in 9 min', false, false]);
  assert.deepEqual(medium(shown(now / 1000)), ['Leave in 9 min', undefined, undefined, 'Arrive 8:25am', '7:39am']);
  assert.deepEqual(pick(shown(when('07:30', 30))), [0, 'Leave 7:39am', 'in 8 min', false, false]);
  assert.deepEqual(pick(shown(when('07:38', 30))), [0, 'Leave 7:39am', 'in <1 min', false, false]);
  // Past the leave-by: the departure, counted down to (no "Leave now"); amber until the last
  // chance, then red (`late`), the same countdown.
  assert.deepEqual(pick(shown(when('07:39'))), [0, 'Departs', 'in 9 min', true, false]);
  assert.deepEqual(pick(shown(when('07:40', 30))), [0, 'Departs', 'in 7 min', true, false]);
  assert.deepEqual(pick(shown(when('07:41', 59))), [0, 'Departs', 'in 6 min', true, false]);
  assert.ok(v.entries.some(e => e.at === when('07:42')), 'an entry at the last chance');
  assert.deepEqual(pick(shown(when('07:42'))), [0, 'Departs', 'in 6 min', true, true]);
  assert.deepEqual(medium(shown(when('07:40', 30))), ['Departs in 7 min', 'Bus 132 → Malden at 7:48am', '7:48am', 'Arrive 8:25am', '7:48am']);
  assert.ok(!v.entries.some(e => /Leave now/.test(`${e.title} ${e.head}`)));
  // No Lock Screen fields (the Lock Screen sizes are gone, 2026-10-31).
  assert.ok(!v.entries.some(e => ['lock', 'lockSub', 'inline', 'circle', 'circleSub', 'ring'].some(k => k in e)));
  assert.deepEqual(pick(shown(when('07:43', 10))), [0, 'Departs', 'in 4 min', true, true]);
  assert.deepEqual(medium(shown(when('07:43', 10))), ['Departs in 4 min', 'Bus 132 → Malden at 7:48am', '7:48am', 'Arrive 8:25am', '7:48am']);
  assert.deepEqual(pick(shown(when('07:48'))), [1, 'Leave 7:51am', 'in 3 min', false, false]);
  assert.equal(v.end, when('08:00'));
  assert.equal(v.refresh, when('07:39')); // the next leave-by, sooner than 10 min
  assert.equal(widgetView('Home → Work', [row('07:39', '07:42', '07:48', '08:25')], at('07:40')).refresh, when('07:42')); // the last chance
  assert.deepEqual(v.entries.map(e => e.at), [...v.entries.map(e => e.at)].sort((a, b) => a - b));

  // More than an hour ahead: the time, the medium header counting; then the countdown.
  const far = widgetView('Work → Home', [row('17:12', '17:15', '17:20', '18:01', { legs: [{ ...leaveRow().legs[1], dep: at('17:20') }] })], at('15:58'));
  assert.deepEqual(pick(far.entries[0]), [0, 'Leave 5:12pm', '', false, false]);
  assert.deepEqual([far.entries[0].head, far.entries[0].headTime, far.rows[0].long, far.rows[0].short], ['Leave in 1h 14m', '5:12pm', 'Orange Line', 'Orange']);
  assert.deepEqual(far.rows[0].then, []); // one leg: nothing after it
  const farAt = sec => far.entries.filter(e => e.at <= sec).at(-1);
  assert.deepEqual([farAt(when('16:00', 30)).head, farAt(when('16:00', 30)).count], ['Leave in 1h 11m', '']);
  assert.deepEqual([farAt(when('16:12', 1)).at, farAt(when('16:12', 1)).count], [when('16:12', 1), 'in 59 min']);
  assert.equal(far.refresh, when('16:08'));

  // Today's service over: "No more today" with the first leave-by until its countdown.
  const late = widgetView('Home → Work', [row('05:12', '05:15', '05:21', '06:00', { nextDay: true })].map(r => ({ ...r, leaveBy: r.leaveBy + 86400_000, lastChance: r.lastChance + 86400_000, firstDep: r.firstDep + 86400_000, eta: r.eta + 86400_000 })), at('23:30'));
  assert.deepEqual([late.entries[0].title, late.entries[0].next, late.entries[0].headTime], ['No more today', 'First 5:12am', '']);
  assert.equal(late.end, at('23:30') / 1000 + WIDGET_HORIZON_MIN * 60); // the horizon comes first

  // Late at night: no weekday on any time, though the next rows and the arrivals are tomorrow.
  const day = r => ({ ...r, leaveBy: r.leaveBy + 86400_000, lastChance: r.lastChance + 86400_000, firstDep: r.firstDep + 86400_000, eta: r.eta + 86400_000 });
  const night = widgetView('Home → Office', [
    row('23:20', '23:23', '23:30', '23:59', { eta: at('23:30') + 38 * 60_000 }),
    day(row('05:57', '06:00', '06:05', '06:45', { nextDay: true })), day(row('06:27', '06:30', '06:35', '07:15', { nextDay: true })),
  ], at('23:02'));
  assert.deepEqual(night.rows.map(r => [r.time, r.vehicle, r.arrive]), [['11:20pm', 'Bus 132', 'arrive 12:08am'], ['5:57am', 'Bus 132', 'arrive 6:45am'], ['6:27am', 'Bus 132', 'arrive 7:15am']]);
  const weekday = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/;
  for (const e of night.entries) for (const k of ['title', 'count', 'head', 'next', 'line', 'rowTime']) assert.doesNotMatch(String(e[k] ?? ''), weekday, k);
  assert.equal(night.entries.find(e => e.title === 'Departs').line, 'Bus 132 → Malden at 11:30pm');

  const none = widgetView('Home → Work', [], at('23:30'));
  assert.deepEqual([none.entries.length, none.entries[0].title, none.entries[0].next, none.end], [1, 'No more today', '', null]);
  const noTrips = widgetView(null, [], at('23:30'));
  assert.deepEqual([noTrips.name, noTrips.entries[0].title, noTrips.end], ['', 'Plan a trip in T-Minus', null]);
});

// ---------- auto-bell ----------

test('auto-bell: validation, labels, the form, and the trips sent to the server', () => {
  assert.equal(validAutoBell({ days: [2, 4], arriveBy: '10:00' }), true);
  for (const bad of [null, {}, { days: [], arriveBy: '10:00' }, { days: [7], arriveBy: '10:00' }, { days: [2, 2], arriveBy: '10:00' }, { days: [2], arriveBy: '' }, { days: [2], arriveBy: '24:00' }]) {
    assert.equal(validAutoBell(bad), false, JSON.stringify(bad));
  }
  assert.equal(autoBellLabel({ days: [4, 2], arriveBy: '10:00' }), '🔔 Tue Thu · by 10:00am');
  assert.equal(autoBellLabel({ days: [0, 1], arriveBy: '19:05' }), '🔔 Mon Sun · by 7:05pm');
  assert.equal(autoBellLabel(undefined), '');
  const trip = { name: 'Home to office', legs: [{ kind: 'transit', route: '132', direction_id: 0, stop: 'a', alight: 'b' }] };
  // The form always has the field; no days (or no time) saves none.
  const form = tripToForm(trip);
  assert.deepEqual(form.autoBell, { days: [], arriveBy: '' });
  assert.equal('autoBell' in formToTrip(form), false);
  const on = formToTrip({ ...form, autoBell: { days: [4, 2], arriveBy: '10:00' } });
  assert.deepEqual(on.autoBell, { days: [2, 4], arriveBy: '10:00' });
  assert.deepEqual(tripToForm(on).autoBell, { days: [2, 4], arriveBy: '10:00' });
  assert.deepEqual(validateConfig({ trips: [on] }), []);
  assert.equal(validateConfig({ trips: [{ ...on, autoBell: { days: [9], arriveBy: '10:00' } }] }).length, 1);
  assert.deepEqual(autoBellTrips({ trips: [{ ...trip, id: 'a' }, { ...on, id: 'b' }] }), [{ tripRef: 'b', tripName: 'Home to office', trip: { ...on, id: 'b' }, autoBell: on.autoBell }]);
  assert.deepEqual(autoBellTrips(null), []);
});

test('auto-bell: looked up 4 h before the target, belled 1 h before the leave-by, in Boston time; a done day is skipped', () => {
  assert.equal(new Date(bostonMs('2026-11-03', 600)).toISOString(), '2026-11-03T15:00:00.000Z');
  assert.equal(new Date(bostonMs('2026-07-01', 600)).toISOString(), '2026-07-01T14:00:00.000Z');
  const est = hm => Date.parse(`2026-11-03T${hm}:00-05:00`);
  const ab = { days: [2, 4], arriveBy: '10:00' }; // Tue, Thu
  const target = est('10:00');
  assert.deepEqual(autoBellNext(ab, null, est('05:00')), { date: '2026-11-03', target, phase: 'lookup', at: est('06:00') });
  // Saved after the lookup time: now.
  assert.deepEqual(autoBellNext(ab, null, est('07:00')), { date: '2026-11-03', target, phase: 'lookup', at: est('07:00') });
  // Looked up: an hour before its leave-by; past that: now.
  const looked = { date: '2026-11-03', leaveBy: est('09:16'), key: 'r' };
  assert.deepEqual(autoBellNext(ab, null, est('07:00'), looked), { date: '2026-11-03', target, phase: 'bell', at: est('08:16'), leaveBy: est('09:16') });
  assert.equal(autoBellNext(ab, null, est('08:30'), looked).at, est('08:30'));
  // A late ride (leave-by after the target) is still belled after the target.
  const late = autoBellNext(ab, null, est('10:05'), { date: '2026-11-03', leaveBy: est('10:20') });
  assert.equal(late.date, '2026-11-03');
  assert.equal(late.phase, 'bell');
  assert.equal(autoBellNext(ab, null, est('10:20'), { date: '2026-11-03', leaveBy: est('10:20') }).date, '2026-11-05');
  // The lookup failing: tried again until 2 h before the target, then picked and belled at once.
  const failed = { date: '2026-11-03', failed: true };
  assert.deepEqual(autoBellNext(ab, null, est('07:30'), failed), { date: '2026-11-03', target, phase: 'lookup', at: est('07:30') });
  assert.deepEqual(autoBellNext(ab, null, est('08:00'), failed), { date: '2026-11-03', target, phase: 'bell', at: est('08:00') });
  assert.equal(autoBellNext(ab, null, est('09:00'), failed).phase, 'bell');
  // Another date's pending state is ignored.
  assert.equal(autoBellNext(ab, null, est('07:00'), { date: '2026-11-05', leaveBy: est('09:16') }).phase, 'lookup');
  // Done today, or past the target: Thursday.
  const thu = autoBellNext(ab, '2026-11-03', est('09:00'));
  assert.deepEqual([thu.date, thu.phase, thu.at], ['2026-11-05', 'lookup', Date.parse('2026-11-05T06:00:00-05:00')]);
  assert.equal(autoBellNext(ab, null, est('10:00')).date, '2026-11-05');
  // Saturday → Tuesday.
  assert.equal(autoBellNext(ab, null, Date.parse('2026-11-07T12:00:00-05:00')).date, '2026-11-10');
  assert.equal(autoBellNext({ days: [], arriveBy: '10:00' }, null, est('07:00')), null);
  // EDT, and the day the clocks change.
  assert.equal(autoBellNext({ days: [3], arriveBy: '10:00' }, null, Date.parse('2026-06-30T09:00:00-04:00')).at, Date.parse('2026-07-01T06:00:00-04:00'));
  assert.equal(autoBellNext({ days: [0], arriveBy: '10:00' }, null, Date.parse('2026-03-07T12:00:00-05:00')).at, Date.parse('2026-03-08T06:00:00-04:00'));
  // Not before 03:00 for a morning target (before then the schedules are the previous day's).
  assert.equal(autoBellNext({ days: [2], arriveBy: '06:30' }, null, Date.parse('2026-11-02T20:00:00-05:00')).at, est('03:00'));
  assert.equal(autoBellNext({ days: [2], arriveBy: '02:00' }, null, Date.parse('2026-11-02T20:00:00-05:00')).at, Date.parse('2026-11-02T22:00:00-05:00'));
});

test('auto-bell: a failing lookup backs off, 10 min at most, and not past the fallback', () => {
  const target = Date.parse('2026-11-03T10:00:00-05:00');
  const t = Date.parse('2026-11-03T06:00:00-05:00');
  assert.deepEqual([1, 2, 3, 4].map(n => autoBellRetryAt(n, t, target, 20_000) - t), [20_000, 40_000, 80_000, 160_000]);
  assert.equal(autoBellRetryAt(6, t, target, 20_000) - t, 10 * 60_000); // 640 s capped
  assert.equal(autoBellRetryAt(20, t, target, 20_000) - t, 10 * 60_000);
  // Near the fallback (8:00): no later than it.
  const late = Date.parse('2026-11-03T07:55:00-05:00');
  assert.equal(autoBellRetryAt(9, late, target, 20_000), Date.parse('2026-11-03T08:00:00-05:00'));
});

test('auto-bell: every heads-up while the leave-by is ahead (the 60-min one at the bell)', () => {
  const t = Date.parse('2026-11-03T08:16:00-05:00');
  assert.deepEqual(autoBellHeadsUps(t + 60 * 60_000, t), [60, 10, 5]);
  assert.deepEqual(autoBellHeadsUps(t + 45 * 60_000, t), [60, 10, 5]);
  assert.deepEqual(autoBellHeadsUps(t, t), []);
  assert.deepEqual(autoBellHeadsUps(t - 1, t), []);
});

test('auto-bell: the ride is the last one arriving by the target, else the earliest after it', () => {
  const row = (key, eta, extra = {}) => ({ key, eta, leaveBy: eta - 40, ...extra });
  assert.equal(autoBellRow([row('a', 900), row('b', 980), row('c', 1010)], 1000).key, 'b');
  assert.equal(autoBellRow([row('a', 900), row('b', 980, { missed: true })], 1000).key, 'a');
  assert.equal(autoBellRow([row('c', 1030), row('d', 1010)], 1000).key, 'd');
  assert.equal(autoBellRow([], 1000), null);
});

test('tripStopShares: each intermediate stop\'s share of the leg\'s time; [] adjacent; null when unknown', () => {
  const t0 = Date.parse('2026-10-05T12:00:00Z');
  const rec = (id, seq, arrMin, depMin) => ({ type: 'schedule', attributes: { stop_sequence: seq,
    arrival_time: arrMin == null ? null : new Date(t0 + arrMin * MIN).toISOString(), departure_time: depMin == null ? null : new Date(t0 + depMin * MIN).toISOString() },
  relationships: { stop: { data: { id } } } });
  const plat = (id, parent) => ({ type: 'stop', id, relationships: { parent_station: { data: { id: parent } } } });
  // Boards at 0 (departs 1), stops at 3, 6, 9, drops at 11.
  const doc = { data: [rec('p4', 40, 11, 11), rec('p1', 1, 0, 1), rec('p3', 30, 9, 9), rec('p2', 10, 3, 3), rec('p25', 20, 6, 6)],
    included: [plat('p1', 'place-a'), plat('p4', 'place-d')] };
  const shares = tripStopShares(doc, 'place-a', 'place-d');
  assert.deepEqual(shares, [0.2, 0.5, 0.8]);
  assert.equal(shares.length, tripStopCount(doc, 'place-a', 'place-d') - 1);
  assert.deepEqual(tripStopShares(doc, 'p3', 'p4'), []);
  assert.equal(tripStopShares(doc, 'place-d', 'place-a'), null); // wrong order
  assert.equal(tripStopShares(doc, 'nowhere', 'p4'), null);
  assert.equal(tripStopShares(null, 'p1', 'p2'), null);
  // A missing time or a span that isn't positive.
  const noTime = { data: [rec('a', 1, 0, 0), rec('b', 2, null, null), rec('c', 3, 10, 10)] };
  assert.equal(tripStopShares(noTime, 'a', 'c'), null);
  assert.equal(tripStopShares({ data: [rec('a', 1, 5, 5), rec('b', 2, 5, 5), rec('c', 3, 5, 5)] }, 'a', 'c'), null);
  // A trip listed under two routes counts once; shares never decrease.
  const twice = { data: [rec('a', 1, 0, 0), rec('a', 1, 0, 0), rec('b', 2, 4, 4), rec('b', 2, 4, 4), rec('c', 3, 8, 8)] };
  assert.deepEqual(tripStopShares(twice, 'a', 'c'), [0.5]);
});

test('stop shares: validation, withStopShares', () => {
  assert.equal(legAtError([0, 0.5, 1]), null);
  assert.equal(legAtError([]), null);
  for (const bad of ['x', [0.5, 0.4], [-0.1], [1.1], [NaN], Array(81).fill(0.5), null]) assert.equal(legAtError(bad), 'at is invalid');
  assert.equal(stopSharesError([[0.5], null], 2), null);
  assert.equal(stopSharesError([[0.5]], 2), 'stopsAt must match the trip');
  assert.equal(stopSharesError([[2], null], 2), 'stopsAt is invalid');
  const legs = [{ a: 1 }, { a: 2, at: [0.1] }];
  assert.equal(withStopShares(legs, null), legs);
  assert.deepEqual(withStopShares(legs, [[0.3], [0.9]]), [{ a: 1, at: [0.3] }, { a: 2, at: [0.1] }]); // its own kept
  assert.deepEqual(withStopShares(legs, [null, null]), legs);
});

test('legs bar: stop shares ride on card states, replanned legs, leave cards, the widget; size guard', () => {
  const mk = (tripId, dep, arr, label, color, shares) => ({ route: label, label, color, tripId, dep: at(dep), arr: at(arr), source: 'live', ...(shares && { at: shares }) });
  const ride = { boardedAt: at('17:41'), legs: [mk('o1', '17:41', '17:56', 'Orange', 'ED8B00', [0.2, 0.6]), mk('b1', '18:06', '18:18', 'Bus 132', 'FFC72C', [0.5])] };
  const stops = n => ({ vehicle: null, stops: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `S${i}`, time: 0, dropOff: i === n - 1 })) });
  const riding = liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(3), null, 5, at('17:50'));
  assert.deepEqual(riding.legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  // A replanned leg (no `at` of its own) takes its position's from the ride.
  const replanned = { leg: 1, needed: at('18:01'), margin: 5 * MIN, missedDep: null, none: false, legs: [ride.legs[0], { ...mk('b2', '18:12', '18:24', 'Bus 132', 'FFC72C') }] };
  assert.deepEqual(liveActivityState(ride, { kind: 'riding', leg: 0 }, stops(3), replanned, 5, at('17:50')).legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  // Without shares: unchanged (no `at` key).
  const plain = { boardedAt: ride.boardedAt, legs: ride.legs.map(({ at: _, ...l }) => l) };
  assert.deepEqual(liveActivityState(plain, { kind: 'riding', leg: 0 }, stops(3), null, 5, at('17:50')).legs.map(l => Object.keys(l)), [['color', 'dep', 'arr'], ['color', 'dep', 'arr']]);
  // Leave and walk cards and the question carry the row legs' shares.
  const row = { key: 'k', leaveBy: at('17:30'), firstDep: at('17:41'), eta: at('18:23'), legs: ride.legs };
  assert.deepEqual(leaveActivityState(row, at('17:20')).legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  assert.deepEqual(askActivityState(row, at('17:42')).legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  // Too big for APNs: the shares go, the legs stay.
  const big = n => Array.from({ length: n }, (_, i) => Math.round(i / n * 1000) / 1000);
  const huge = { boardedAt: ride.boardedAt, legs: Array.from({ length: 8 }, (_, i) => mk(`t${i}`, '17:41', '17:56', 'Orange', 'ED8B00', big(80))) };
  const trimmed = liveActivityState(huge, { kind: 'riding', leg: 0 }, stops(3), null, 5, at('17:50'));
  assert.equal(trimmed.legs.some(l => 'at' in l), false);
  assert.ok(JSON.stringify(trimmed).length < 3500);
  assert.equal(JSON.stringify(riding).length < 3500, true);
  // checkRide rejects a bad `at`.
  const trip = { id: 'abc123', name: 'T', legs: [{ kind: 'transit', route: 'Orange', direction_id: 0, stop: 'a', alight: 'b' }, { kind: 'transfer', minutes: 3 }, { kind: 'transit', route: '132', direction_id: 1, stop: 'c', alight: 'd' }] };
  const posted = (l0at) => ({ boardedAt: ride.boardedAt, legs: ride.legs.map((l, i) => ({ ...l, ...(i === 0 && { at: l0at }) })) });
  assert.equal(checkRide(trip, posted([0.1, 0.2]), at('17:45')), null);
  assert.equal(checkRide(trip, posted([0.3, 0.2]), at('17:45')), 'ride leg at is invalid');
});

test('widget: stop shares survive widgetState, reach server rows, and followed entries carry the bar', () => {
  const mk = (tripId, dep, arr, label, color, shares) => ({ route: label, label, color, tripId, dep: at(dep), arr: at(arr), source: 'live', ...(shares && { at: shares }) });
  const trips = [{ id: 'abc123', name: 'Office to home', legs: [{ kind: 'transit', route: 'Orange', direction_id: 0, stop: 'a', alight: 'b' }, { kind: 'transfer', minutes: 3 }, { kind: 'transit', route: '132', direction_id: 1, stop: 'c', alight: 'd' }] }];
  const legs = [mk('o1', '17:41', '17:56', 'Orange', 'ED8B00', [0.2, 0.6]), mk('b1', '18:06', '18:18', 'Bus 132', 'FFC72C', [0.5])];
  const st = widgetState({ abc123: { kind: 'track', at: at('17:00'), bell: true, target: { key: 'k', legs } } }, trips);
  assert.deepEqual(st.target.legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  // The server's rows have none: the request's are copied by position.
  const row = { key: 'k', leaveBy: at('17:30'), firstDep: at('17:41'), eta: at('18:23'), legs: legs.map(({ at: _, ...l }) => l) };
  const follow = widgetFollow(st, [row], 5, at('17:20'));
  assert.deepEqual(follow.row.legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  // The belled view: legs once, `bar` on its entries; plain leave times have neither.
  const bell = widgetView('Office to home', null, at('17:20'), follow);
  assert.deepEqual(bell.legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  assert.ok(bell.entries.filter(e => e.row >= 0).every(e => e.bar === true));
  const plainView = widgetView('Office to home', [row], at('17:20'));
  assert.equal('legs' in plainView, false);
  assert.equal(plainView.entries.some(e => 'bar' in e), false);
  // Riding: `stops` while stops are left; the question has no bar.
  const ride = { boardedAt: at('17:41'), legs };
  const stops = { vehicle: null, stops: [3, 4, 5].map((m, i) => ({ id: `s${i}`, name: `S${i}`, time: at('17:4') + m * MIN, dropOff: i === 2 })) };
  const riding = widgetView('Office to home', null, at('17:45'), { kind: 'ride', ride, walkAfter: 5, stops, stopsLeg: 0, outlook: null });
  assert.deepEqual(riding.legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  assert.ok(riding.entries.every(e => e.bar === true));
  assert.ok(riding.entries.some(e => e.stops > 0));
  const asking = widgetView('Office to home', null, at('17:45'), { kind: 'ask', row: { legs, firstDep: at('17:41'), eta: at('18:23') } });
  assert.ok(asking.entries.every(e => !('bar' in e)));
});

test('isStagingHost: staging.<anything> only', () => {
  assert.equal(isStagingHost('staging.t-minus.lucasp.net'), true);
  assert.equal(isStagingHost('staging.localhost'), true);
  assert.equal(isStagingHost('t-minus.lucasp.net'), false);
  assert.equal(isStagingHost('localhost'), false);
  assert.equal(isStagingHost('mystaging.example'), false);
  assert.equal(isStagingHost(undefined), false);
});

test('stagingPlugins: side effects off ("unimplemented"), lists empty, the rest through (proxied plugins too)', async () => {
  const calls = [];
  // Like Capacitor's plugins: proxies whose methods exist only on access.
  const lazy = name => new Proxy({}, { get: (_, k) => async a => { calls.push(`${name}.${String(k)}`); return { a }; } });
  const p = stagingPlugins(new Proxy({}, { get: (_, k) => lazy(String(k)) }));
  for (const k of STAGING_BLOCKED) await assert.rejects(p.TMinus[k]({}), e => e.code === 'UNIMPLEMENTED', k);
  await assert.rejects(p.PushNotifications.register(), e => e.code === 'UNIMPLEMENTED');
  assert.deepEqual(await p.TMinus.liveActivityList(), { activities: [] });
  assert.deepEqual(await p.TMinus.liveActivityDismissed(), { activities: [] });
  assert.deepEqual(await p.TMinus.boardingPending(), { action: null });
  assert.deepEqual(await p.TMinus.permissionsStatus(1), { a: 1 });
  await p.TMinus.keepAwake({ on: true });
  await p.TMinus.serverSet({ staging: false });
  await p.PushNotifications.checkPermissions();
  await p.Geolocation.getCurrentPosition();
  assert.deepEqual(calls, ['TMinus.permissionsStatus', 'TMinus.keepAwake', 'TMinus.serverSet', 'PushNotifications.checkPermissions', 'Geolocation.getCurrentPosition']);
});

test('boardingRefetchDue: every 15 s while the stops show the vehicle at the boarding stop, up to 3 min', () => {
  const nowMs = 10_000_000;
  const boarding = { vehicle: { boarding: true } };
  const run = (o = {}) => boardingRefetchDue({ stops: boarding, fetchedAt: nowMs - RIDE_BOARDING_REFETCH_MS, since: nowMs - 60_000, nowMs, ...o });
  assert.equal(run(), true);
  assert.equal(run({ fetchedAt: nowMs - RIDE_BOARDING_REFETCH_MS + 1 }), false);
  assert.equal(run({ since: nowMs - RIDE_BOARDING_REFETCH_FOR_MS }), false);
  assert.equal(run({ since: nowMs - RIDE_BOARDING_REFETCH_FOR_MS + 1 }), true);
  assert.equal(run({ stops: { vehicle: { status: 'IN_TRANSIT_TO' } } }), false);
  assert.equal(run({ stops: { vehicle: null } }), false);
  assert.equal(run({ stops: null }), false);
});

// ---------- share my ride ----------
import { shareTrip, followState, shareRequestError, shareFollow, shareEndText, shareView, shareTitle, SHARE_AFTER_MIN, mapLegs } from '../core.js';

const shareHome = () => ({ ...WITH_IDS.trips[0], name: '243 Condor St → Work', near: true, autoBell: { days: [1], arriveBy: '09:00' }, legs: WITH_IDS.trips[0].legs.map(l => (l.kind === 'transit' ? { ...l, lat: 42.4, lon: -71.1 } : l)) });
const shareLegs = () => leaveRow().legs.map(l => ({ ...l, source: 'scheduled' }));
const shareNames = [['25996', 'Main St @ South St'], ['5991', 'Washington St opp Oak Grove Sta'], ['place-ogmnl', 'Oak Grove'], ['place-state', 'State']];
const shareBell = () => ({ trip: 'home', kind: 'track', at: at('07:00'), atStop: null, pinned: true, target: { key: 'b1', legs: shareLegs() } });
const shareAnswer = (follow, extra = {}) => ({ v: 1, at: at('07:10'), name: 'Lucas', status: 'live', trip: shareTrip(shareHome()), follow, walkAfter: 10, names: shareNames, counts: [], slack: 1, ...extra });

test('shareTrip: legs and id only; no name, window, points, auto-bell', () => {
  const t = shareTrip(shareHome());
  assert.deepEqual(Object.keys(t).sort(), ['id', 'legs', 'name']);
  assert.equal(t.name, 'Shared ride');
  assert.equal(JSON.stringify(t).includes('Condor'), false);
  assert.equal(JSON.stringify(t).includes('42.4'), false);
  assert.equal(JSON.stringify(t).includes('autoBell'), false);
  assert.deepEqual(t.legs[1], { kind: 'transit', route: '132', direction_id: 1, stop: '25996', alight: '5991' });
  assert.deepEqual(shareTrip({ ...shareHome(), timingLeg: 1 }).timingLeg, 1);
  assert.equal(validateConfig({ trips: [t] }, { requireIds: true }).length, 0);
});

test('followState: one trip\'s state in the widget\'s shape; widgetState uses it', () => {
  const s = { kind: 'track', at: 1, pinned: true, bell: true, target: { key: 'b1', legs: shareLegs() } };
  assert.deepEqual(followState('home', s), widgetState({ home: s }, WITH_IDS.trips));
  assert.equal(followState('home', null), null);
  assert.equal(followState('home', { kind: 'track', at: 1 }), null);
  assert.equal(followState('home', { kind: 'track', at: 1, bell: true }), null); // the bell without a target
});

test('shareRequestError: trip, state with the bell or a ride, name, slack, secret', () => {
  const trip = shareTrip(shareHome());
  const ok = { trip, state: shareBell(), name: 'Lucas', slack: 1 };
  assert.equal(shareRequestError(ok), null);
  assert.equal(shareRequestError({ ...ok, name: undefined }), null);
  assert.equal(shareRequestError(null), 'body is invalid');
  assert.equal(shareRequestError({ ...ok, trip: { ...trip, id: undefined } }), 'trip is invalid');
  assert.equal(shareRequestError({ ...ok, trip: undefined }), 'trip is invalid');
  assert.equal(shareRequestError({ ...ok, state: { ...shareBell(), trip: 'nope' } }), 'state.trip is invalid');
  assert.equal(shareRequestError({ ...ok, state: undefined }), 'state is invalid');
  // No sharing without the bell: a walk that isn't pinned; a ride is fine.
  const walk = { ...shareBell(), kind: 'leaving', atStop: at('07:44'), pinned: false };
  assert.equal(shareRequestError({ ...ok, state: walk }), 'state is not belled');
  assert.equal(shareRequestError({ ...ok, state: { ...walk, ride: { legs: shareLegs(), boardedAt: at('07:48') } } }), null);
  assert.equal(shareRequestError({ ...ok, name: 'x'.repeat(41) }), 'name is invalid');
  assert.equal(shareRequestError({ ...ok, name: 'a\nb' }), 'name is invalid');
  assert.equal(shareRequestError({ ...ok, name: 'Ana 👨‍👩‍👧' }), null); // the joiner of an emoji sequence
  assert.equal(shareRequestError({ ...ok, name: 5 }), 'name is invalid');
  assert.equal(shareRequestError({ ...ok, slack: 99 }), 'slack is invalid');
  assert.equal(shareRequestError({ ...ok, secret: 'short' }), 'secret is invalid');
  assert.equal(shareRequestError({ ...ok, secret: 'a'.repeat(43) }), null);
  // An update: every field optional.
  assert.equal(shareRequestError({}, { trip }), null);
  assert.equal(shareRequestError({ state: shareBell() }, { trip }), null);
  assert.equal(shareRequestError({ state: { ...walk } }, { trip }), 'state is not belled');
  assert.equal(shareRequestError({ name: 'x'.repeat(41) }, { trip }), 'name is invalid');
  assert.deepEqual([shareTitle('Lucas'), shareTitle('')], ['Lucas shared a ride', 'Shared ride']);
  // An update's state is checked against the stored trip.
  assert.equal(shareRequestError({ state: { ...shareBell(), trip: 'nope' } }, { trip }), 'state.trip is invalid');
});

test('validateConfig: shareName is text of up to 40 characters', () => {
  assert.equal(validateConfig({ ...WITH_IDS, shareName: 'Lucas' }).length, 0);
  assert.equal(validateConfig({ ...WITH_IDS, shareName: '' }).length, 0);
  assert.match(validateConfig({ ...WITH_IDS, shareName: 5 })[0], /shareName/);
  assert.match(validateConfig({ ...WITH_IDS, shareName: 'x'.repeat(41) })[0], /shareName/);
  assert.equal(validateConfig({ ...WITH_IDS, shareName: 'Ana 👨‍👩‍👧 🏴󠁧󠁢󠁥󠁮󠁧󠁿' }).length, 0); // emoji joiners and tags
  assert.match(validateConfig({ ...WITH_IDS, shareName: 'a\nb' })[0], /shareName/);
  assert.match(validateConfig({ ...WITH_IDS, shareName: 'a\u202eb' })[0], /shareName/); // a bidi override
});

test('shareFollow: a row rebuilt from the saved legs has a minute-aligned leave-by', () => {
  const bell = shareBell();
  const dep = bell.target.legs[0].dep + 50_000;
  bell.target.legs = bell.target.legs.map((l, i) => i ? l : { ...l, dep });
  const f = shareFollow(bell, [], 10, at('07:30'), { walkBefore: 5, slack: 1 });
  assert.equal(f.kind, 'bell');
  assert.equal(f.row.leaveBy, toMinute(dep) - 6 * 60_000);
  assert.equal(f.row.lastChance, dep - 5 * 60_000);
});

test('shareFollow: the bell, the walk, assumed boarding past the departure, the ride, the end', () => {
  const row = leaveRow();
  const bell = shareBell();
  const walk = { ...bell, kind: 'leaving', atStop: at('07:44') };
  // The bell: its row until the departure; then boarded, "unconfirmed", however long ago (no ASK_MINUTES).
  assert.deepEqual(shareFollow(bell, [row], 10, at('07:30')), { kind: 'bell', row });
  const after = shareFollow(bell, [row], 10, at('07:50'));
  assert.deepEqual([after.kind, after.unconfirmed, after.ride.boardedAt], ['ride', true, at('07:48')]);
  assert.equal(shareFollow(bell, [row], 10, at('08:10')).unconfirmed, true); // past ASK_MINUTES (30 min after 07:48 is 08:18)
  assert.equal(shareFollow(bell, [row], 10, at('08:20')).unconfirmed, true);
  // The question: assumed boarded at the asked departure.
  const asked = shareFollow({ ...bell, asking: { dep: at('07:49') } }, [row], 10, at('07:50'));
  assert.deepEqual([asked.unconfirmed, asked.ride.boardedAt], [true, at('07:49')]);
  // A row the schedules no longer list: rebuilt from the saved legs, with the leave-by.
  const gone = shareFollow(bell, [], 10, at('07:30'), { walkBefore: 5, slack: 1 });
  assert.deepEqual([gone.kind, gone.row.leaveBy, gone.row.firstDep, gone.row.eta], ['bell', at('07:42'), at('07:48'), at('08:25')]);
  assert.equal(gone.row.lastChance, at('07:43')); // the departure less the walk, as the app's rows
  // Walking: to the departure; at the stop in time: boarded, confirmed; late: unconfirmed.
  assert.deepEqual(shareFollow(walk, [row], 10, at('07:35')), { kind: 'walk', row, enRoute: walk });
  const boarded = shareFollow(walk, [row], 10, at('07:50'));
  assert.deepEqual([boarded.kind, boarded.unconfirmed], ['ride', undefined]);
  assert.equal(shareFollow({ ...walk, atStop: at('07:49') }, [row], 10, at('07:50')).unconfirmed, true);
  // A ride stays a ride at any time: the server ends it SHARE_AFTER_MIN after the arrival as tracked
  // (a late train keeps the link), so a stale saved arrival (08:25) doesn't end it here.
  const ride = { legs: row.legs, boardedAt: at('07:48') };
  assert.equal(shareFollow({ ...walk, ride }, [], 10, at('08:30')).kind, 'ride');
  assert.equal(shareFollow({ ...walk, ride }, [], 10, at('09:30')).kind, 'ride');
  assert.equal(shareFollow(bell, [row], 10, at('08:56')).kind, 'ride');
  assert.equal(SHARE_AFTER_MIN, 30);
});

test('shareEndText: the missed vehicle and its time, else ended', () => {
  assert.equal(shareEndText({ reason: 'missed', vehicle: 'Bus 132', dep: at('07:36') }, at('07:40')), 'Missed Bus 132 7:36am');
  assert.equal(shareEndText({ reason: 'missed' }, at('07:40')), 'This ride has ended');
  for (const reason of ['stopped', 'ended', 'replaced', 'arrived']) assert.equal(shareEndText({ reason }, at('07:40')), 'This ride has ended');
  assert.equal(shareEndText(null, at('07:40')), 'This ride has ended');
});

test('shareView: the headline, the phase lines, colors, the note, the timeline, the footer, the preview', () => {
  const row = leaveRow();
  const bell = shareAnswer({ kind: 'bell', row });
  // Before leaving: "Arrives in 1h 55m · ~8:25am" (rounded down), the leave-by, the vehicle.
  let v = shareView(bell, at('07:30'));
  assert.equal(v.title, 'Lucas shared a ride');
  assert.deepEqual([v.headline, v.phase, v.note, v.color], ['Arrives in 55 min · 8:25am', 'Leaves at 7:39am for Bus 132 at 7:48am', '', 'green']);
  assert.equal(shareView(bell, at('07:30') + 59_000).headline, 'Arrives in 54 min · 8:25am'); // 54 min 1 s left
  assert.equal(shareView(bell, at('07:37')).color, 'amber'); // within 3 min of the leave-by
  assert.equal(shareView(bell, at('07:40')).color, 'amber'); // past the leave-by
  assert.equal(shareView(bell, at('07:43')).color, 'red'); // past the last chance
  // The Arrive row has no time (the headline has it); the other rows keep theirs.
  const end = v.steps.at(-1);
  assert.deepEqual([end.kind, end.time], ['end', null]);
  assert.equal(v.steps.filter(s => s.kind === 'leg').length, 2);
  assert.equal(v.steps[0].text, 'Walk 5 min · 1 min early at the stop'); // the bell's row has the slack
  assert.deepEqual([v.footer, v.ogTitle, v.ogDescription], ['Updated 7:10am · the link ends 30 min after arrival', 'Lucas · arrives 8:25am', 'Live on T-Minus']);
  assert.equal(v.live, true);
  // A blank name: neutral wording.
  const anon = shareView({ ...bell, name: '' }, at('07:30'));
  assert.deepEqual([anon.title, anon.ogTitle], ['Shared ride', 'Shared ride · arrives 8:25am']);
  // Walking: to the stop, named; red once late.
  const walkSt = { kind: 'leaving', at: at('07:30'), atStop: at('07:44'), pinned: true };
  const walk = shareAnswer({ kind: 'walk', row, enRoute: walkSt });
  v = shareView(walk, at('07:40'));
  assert.deepEqual([v.phase, v.color], ['Walking to Main St @ South St for Bus 132 at 7:48am', 'green']);
  assert.equal(v.steps[0].kind, 'leg'); // en route: no first walk
  assert.equal(shareView(shareAnswer({ kind: 'walk', row, enRoute: { ...walkSt, atStop: at('07:50') } }), at('07:40')).color, 'red');
  // 20 s late is late.
  assert.equal(shareView(shareAnswer({ kind: 'walk', row, enRoute: { ...walkSt, atStop: row.firstDep + 20_000 } }), at('07:40')).color, 'red');
  assert.equal(shareView({ ...walk, names: [] }, at('07:40')).phase, 'Walking for Bus 132 at 7:48am');
  // Riding, not confirmed; with stops left, and with minutes only.
  const ride = { legs: row.legs, boardedAt: at('07:48') };
  const stops = { vehicle: null, stops: [{ id: 'a', name: 'A', time: at('07:56'), dropOff: false }, { id: 'c', name: 'Oak', time: at('08:02'), dropOff: true }] };
  const riding = shareAnswer({ kind: 'ride', ride, unconfirmed: true, stops, stopsLeg: 0, outlook: { leg: 1, needed: at('08:04'), margin: 4 * MIN, legs: row.legs, missedDep: null, none: false } });
  v = shareView(riding, at('07:53'));
  assert.deepEqual([v.phase, v.note, v.color, v.ridePhase.kind], ['On Bus 132 · 2 stops to Washington St opp Oak Grove Sta', 'not confirmed', 'green', 'riding']);
  assert.equal(v.headline, 'Arrives in 32 min · 8:25am');
  assert.equal(shareView({ ...riding, follow: { ...riding.follow, stops: null, unconfirmed: false } }, at('07:53')).phase, 'On Bus 132 · 9 min to Washington St opp Oak Grove Sta');
  assert.equal(shareView({ ...riding, follow: { ...riding.follow, unconfirmed: false } }, at('07:53')).note, '');
  // A tight connection is amber, a missed or missing one red.
  const outlook = o => shareAnswer({ ...riding.follow, outlook: { ...riding.follow.outlook, ...o } });
  assert.equal(shareView(outlook({ margin: 1 * MIN }), at('07:53')).color, 'amber');
  assert.equal(shareView(outlook({ missedDep: at('08:00') }), at('07:53')).color, 'red');
  assert.equal(shareView(outlook({ none: true }), at('07:53')).color, 'red');
  // The transfer, the last ride and the final walk.
  v = shareView(riding, at('08:03'));
  assert.deepEqual([v.phase, v.ridePhase.kind], ['Changing at Washington St opp Oak Grove Sta for Orange at 8:06am', 'transfer']);
  v = shareView(riding, at('08:10'));
  assert.equal(v.phase, 'On Orange · 5 min to State');
  v = shareView(riding, at('08:20'));
  assert.deepEqual([v.phase, v.ridePhase.kind], ['Walking from State', 'walking']);
  // Arrived: the time without "~", gray-on-text color, no phase line, no note.
  v = shareView(riding, at('08:27'));
  assert.deepEqual([v.headline, v.color, v.phase, v.note], ['Arrived 8:25am', 'text', '', '']);
  assert.equal(v.ogTitle, 'Lucas · arrives 8:25am');
});

test('shareView: ended shares say why, without the trip', () => {
  const ended = reason => ({ v: 1, at: at('07:10'), name: 'Lucas', status: 'ended', end: reason });
  let v = shareView(ended({ reason: 'missed', vehicle: 'Bus 132', dep: at('07:36') }), at('07:40'));
  assert.deepEqual([v.live, v.text, v.title, v.ogDescription], [false, 'Missed Bus 132 7:36am', 'Lucas shared a ride', 'Missed Bus 132 7:36am']);
  v = shareView({ ...ended({ reason: 'stopped' }), name: '' }, at('07:40'));
  assert.deepEqual([v.text, v.title, v.ogTitle], ['This ride has ended', 'Shared ride', 'Shared ride']);
});

test('mapLegs: the transit legs the route map draws', () => {
  assert.deepEqual(mapLegs(WITH_IDS.trips[0]).map(l => [l.route, l.label, l.color]), [['132', '132', null], ['Orange', 'Orange', null]]);
});

// ---------- one trip at a time ----------

const oneTrips = [
  { id: 'home', name: 'Home to office', legs: [{ kind: 'transit', route: '132' }, { kind: 'walk', minutes: 10 }] },
  { id: 'office', name: 'Office to home', legs: [{ kind: 'transit', route: 'Orange' }, { kind: 'walk', minutes: 5 }] },
];
const oneLegs = (dep, arr) => [{ tripId: 'v1', dep: at(dep), arr: at(arr) }];
const oneRide = (dep, arr) => ({ kind: 'stop', at: at('07:00'), atStop: at('07:00'), ride: { legs: oneLegs(dep, arr), boardedAt: at(dep) } });
const oneStop = (dep, extra = {}) => ({ kind: 'stop', at: at('07:00'), atStop: at('07:00'), target: { key: 'v1', legs: oneLegs(dep, '07:30') }, ...extra });
const oneBell = dep => ({ kind: 'track', at: at('07:00'), pinned: true, bell: true, target: { key: 'v1', legs: oneLegs(dep, '07:30') } });

test('enRouteByClock: a departure boards or asks, as advanceEnRoute does', () => {
  const pinned = oneStop('07:08', { pinned: true, kind: 'leaving', atStop: at('07:05') });
  assert.equal(enRouteByClock(pinned, at('07:05')), pinned); // not departed
  assert.deepEqual(enRouteByClock(pinned, at('07:09')).ride, { legs: oneLegs('07:08', '07:30'), boardedAt: at('07:08') });
  const missed = enRouteByClock({ ...pinned, atStop: at('07:10') }, at('07:09'));
  assert.deepEqual(missed.asking, { dep: at('07:08') });
  const late = oneStop('07:45'); // unpinned, its departure after the mode's 30 min
  assert.equal(enRouteByClock(late, at('07:50')), late);
  assert.ok(enRouteByClock(oneStop('07:08'), at('07:09')).ride);
  const ride = oneRide('07:08', '07:30');
  assert.equal(enRouteByClock(ride, at('09:00')), ride);
  const bell = oneBell('07:08');
  assert.equal(enRouteByClock(bell, at('07:05')), bell);
  assert.equal(enRouteByClock(null, at('07:05')), null);
});

test('tripUnderWay: riding, transfer, "Leaving now" / "At the stop"; nothing else', () => {
  const under = (s, t) => tripUnderWay(s, 10, at(t));
  const ride = oneRide('07:08', '07:30');
  assert.equal(under(ride, '07:20'), true);
  const two = { ...ride, ride: { legs: [...ride.ride.legs, { tripId: 'v2', dep: at('07:40'), arr: at('07:50') }], boardedAt: at('07:08') } };
  assert.equal(under(two, '07:35'), true); // transfer
  assert.equal(under(oneStop('07:20'), '07:10'), true);
  assert.equal(under({ ...oneStop('07:20'), kind: 'leaving' }, '07:10'), true);
  assert.equal(under({ ...oneStop('07:20'), kind: 'leaving', pinned: true, bell: true }, '07:10'), true);
  assert.equal(under(oneBell('07:20'), '07:10'), false);
  assert.equal(under({ ...oneBell('07:08'), asking: { dep: at('07:08') } }, '07:10'), false);
  assert.equal(under(ride, '07:35'), false); // walking
  assert.equal(under(ride, '07:42'), false); // arrived
  assert.equal(under(ride, '08:00'), false); // done
  assert.equal(under({ ...oneStop('07:45'), kind: 'leaving' }, '07:31'), false); // expired
  assert.equal(under(null, '07:10'), false);
  assert.equal(under(oneStop('07:08', { pinned: true, kind: 'leaving' }), '17:00'), false); // this morning's
});

test('tripsUnderWay: other known trips, rides first, then the latest', () => {
  const all = { home: oneStop('07:20'), office: { ...oneRide('07:08', '07:30') }, gone: oneRide('07:08', '07:30') };
  const list = tripsUnderWay(all, oneTrips, null, at('07:10'));
  assert.deepEqual(list.map(x => [x.ref, x.trip.name]), [['office', 'Office to home'], ['home', 'Home to office']]);
  assert.deepEqual(tripsUnderWay(all, oneTrips, 'office', at('07:10')).map(x => x.ref), ['home']);
  const two = { home: oneRide('07:01', '07:30'), office: oneRide('07:08', '07:30') };
  assert.deepEqual(tripsUnderWay(two, oneTrips, null, at('07:10')).map(x => x.ref), ['office', 'home']);
  assert.ok(tripsUnderWay({ home: oneStop('07:08') }, oneTrips, null, at('07:09'))[0].state.ride); // by the clock
  assert.deepEqual(tripsUnderWay(null, oneTrips, null, at('07:10')), []);
});

test('leftoverTrips: LEFTOVER_MIN after the end; never a bell', () => {
  assert.equal(LEFTOVER_MIN, 30);
  // Arrival 7:30 + 10 min walk + 5 min arrived: over at 7:45.
  const all = { home: oneRide('07:08', '07:30'), gone: oneRide('07:08', '07:30') };
  assert.deepEqual(leftoverTrips(all, oneTrips, at('08:14')), []);
  assert.deepEqual(leftoverTrips(all, oneTrips, at('08:16')), ['home']);
  assert.deepEqual(leftoverTrips({ home: oneBell('07:08') }, oneTrips, at('17:00')), []);
  const expired = { office: { ...oneStop('07:45'), kind: 'leaving' } }; // over at 7:30
  assert.deepEqual(leftoverTrips(expired, oneTrips, at('07:59')), []);
  assert.deepEqual(leftoverTrips(expired, oneTrips, at('08:01')), ['office']);
});

test('replaceTripText: where the rider is, then what will stop', () => {
  assert.equal(replaceTripText(oneRide('07:08', '07:30')), "You're riding it now.");
  assert.equal(replaceTripText({ kind: 'leaving' }, {}), "You're on your way to the stop.");
  assert.equal(replaceTripText({ kind: 'stop' }), "You're at the stop.");
  const ride = oneRide('07:08', '07:30');
  assert.equal(replaceTripText(ride, { alerts: true }), "You're riding it now. Its alerts will stop.");
  assert.equal(replaceTripText(ride, { alerts: true, share: true }), "You're riding it now. Its alerts and shared link will stop.");
  assert.equal(replaceTripText(ride, { alerts: true, activity: true, share: true }), "You're riding it now. Its alerts, Live Activity and shared link will stop.");
});

test('push delete queue: by id, expiry, cap, malformed, path', () => {
  const now = at('07:00');
  const a = addPushDelete(null, { kind: 'rides', id: 'x' }, now);
  assert.deepEqual(a, [{ kind: 'rides', id: 'x', at: now }]);
  const b = addPushDelete(a, { kind: 'reminders', id: 'y', started: true }, now + 1);
  assert.deepEqual(addPushDelete(b, { kind: 'rides', id: 'x', key: 'k' }, now + 2).map(d => [d.id, d.key, d.at]), [['y', undefined, now + 1], ['x', 'k', now + 2]]);
  assert.deepEqual(keptPushDeletes(a, now + PUSH_DELETE_KEEP_MS - 1), a);
  assert.deepEqual(keptPushDeletes(a, now + PUSH_DELETE_KEEP_MS), []);
  const many = Array.from({ length: PUSH_DELETE_MAX + 5 }, (_, i) => ({ kind: 'rides', id: `r${i}`, at: now }));
  assert.deepEqual([keptPushDeletes(many, now).length, keptPushDeletes(many, now)[0].id], [PUSH_DELETE_MAX, 'r5']);
  assert.deepEqual(keptPushDeletes('x', now), []);
  assert.deepEqual(keptPushDeletes([null, {}, { kind: 'x', id: 'a', at: now }, { kind: 'rides', at: now }, { kind: 'rides', id: 'a' }], now), []);
  assert.equal(pushDeletePath({ kind: 'rides', id: 'x' }), '/rides/x');
  assert.equal(pushDeletePath({ kind: 'reminders', id: 'y', started: true }), '/reminders/y?reason=started');
});

test('widgetState with nowMs: states over by the clock come last', () => {
  const done = oneRide('07:08', '07:30'), bell = oneBell('09:00'), live = oneRide('08:50', '09:10');
  assert.equal(widgetState({ home: done, office: bell }, oneTrips, at('08:55')).trip, 'office');
  assert.equal(widgetState({ home: live, office: bell }, oneTrips, at('08:55')).trip, 'home');
  assert.equal(widgetState({ home: done }, oneTrips, at('08:55')).trip, 'home'); // nothing dropped
  assert.equal(widgetState({ home: done, office: bell }, oneTrips).trip, 'home'); // as before without nowMs
});

// ---------- cancelled connections ----------

// Home to office: bus 132 (b1, 7:12 → 7:26), then the Orange Line (transfer 5): o1 7:31, o2 7:36, o3 8:00.
const CX = (() => {
  const { transit } = tripShape(homeToOffice);
  const bus = { b1: ['07:12', '07:26'] };
  const trains = { o1: ['07:31', '07:46'], o2: ['07:36', '07:51'], o3: ['08:00', '08:15'] };
  const out = (t, kind) => ({ kind: 'CANCELLED', stops: [transit[1].stop, transit[1].alight], ...kind });
  const stop = id => ({ type: 'stop', id, attributes: { name: id === transit[1].alight ? 'State' : 'Stop' } });
  // `live`: train ids predicted; `off`: { [id]: the cancelled stops (0 board, 1 alight) }; `rel`: what those
  // records say; `sched`: ids in the schedules.
  const maps = ({ live = ['o1', 'o2', 'o3'], off = {}, rel = 'SKIPPED', sched = [], times = {} } = {}) => {
    const recs = (type, id, i, [dep, arr], cancel = []) => [transit[i].stop, transit[i].alight].map((s, k) => (cancel.includes(k)
      ? rec(type, id, s, null, null, { schedule_relationship: rel })
      : rec(type, id, s, k ? arr : dep, k ? arr : dep)));
    const all = { ...trains, ...times };
    const train = mergeTrips(
      doc(live.flatMap(id => recs('prediction', id, 1, all[id], off[id])), [stop(transit[1].stop), stop(transit[1].alight)]),
      doc(sched.flatMap(id => recs('schedule', id, 1, trains[id]))));
    return [mergeTrips(doc(recs('prediction', 'b1', 0, bus.b1)), null), train];
  };
  const leg = (tripId, [dep, arr], label, route) => ({ route, label, color: null, tripId, dep: at(dep), arr: at(arr), source: 'live' });
  const ride = (train = 'o1', extra = {}) => ({ boardedAt: at('07:12'), legs: [leg('b1', bus.b1, 'Bus 132', '132'), { ...leg(train, trains[train], 'Orange', 'Orange'), ...extra }] });
  const plan = (r, m, t) => planRide(r, homeToOffice, m, null, at(t));
  return { transit, maps, ride, plan, out, leg };
})();
const legIds = r => r.legs.map(l => l.tripId);

test('trackLegs: a cancelled connection is flagged until a live prediction returns', () => {
  const { transit, maps, ride } = CX;
  const track = (r, m, t = '07:20') => trackLegs(r.legs, transit, m, null, at(t))[1];
  // Either stop, before boarding.
  assert.equal(track(ride(), maps({ off: { o1: [0, 1] } })).cancelled, true);
  assert.equal(track(ride(), maps({ off: { o1: [0] } })).cancelled, true);
  assert.equal(track(ride(), maps({ off: { o1: [1] } })).cancelled, true);
  assert.equal(track(ride(), maps({ off: { o1: [1] } })).skipped, undefined); // not boarded yet: cancelled, not skipped
  // Just after its departure the boarding stop still counts; later the assumed boarding stands.
  assert.equal(track(ride(), maps({ off: { o1: [0] } }), '07:32').cancelled, true);
  assert.equal('cancelled' in track(ride(), maps({ off: { o1: [0] } }), '07:34'), false);
  // A prediction that merely disappears never sets it, nor clears it; nor does a schedule.
  assert.equal('cancelled' in track(ride(), maps({ live: [], sched: ['o1'] })), false);
  const flagged = ride('o1', { cancelled: true });
  assert.equal(track(flagged, maps({ live: [] })).cancelled, true);
  assert.equal(track(flagged, maps({ live: [], sched: ['o1'] })).cancelled, true);
  assert.equal('cancelled' in track(flagged, maps()), false); // live again
});

test('transferOutlook: a cancelled connection is re-planned, picked or not', () => {
  const { maps, ride, plan } = CX;
  for (const extra of [{}, { picked: true }]) {
    const p = plan(ride('o1', extra), maps({ off: { o1: [0, 1] } }), '07:20');
    assert.deepEqual(legIds(p.ride), ['b1', 'o2']);
    assert.deepEqual([p.outlook.missedDep, p.outlook.dropped], [null, { 1: { dep: at('07:31'), label: 'Orange Line', tripId: 'o1' } }]);
    assert.deepEqual(p.ride.cancelled, { 1: { dep: at('07:31'), label: 'Orange Line', trips: ['o1'] } });
    assert.equal('cancelled' in p.ride.legs[1], false);
    assert.equal('picked' in p.ride.legs[1], false);
    assert.equal(p.ride.missed, undefined);
  }
  // The search starts now when the arrival + transfer is past.
  const late = plan(ride('o1'), maps({ off: { o1: [0] } }), '07:32');
  assert.deepEqual([legIds(late.ride), late.phase.kind], [['b1', 'o2'], 'transfer']);
});

test('planRide: a restored original switches back only when 2+ min sooner and not picked; the note goes', () => {
  const { maps, ride, plan } = CX;
  const gone = plan(ride(), maps({ off: { o1: [0, 1] } }), '07:20').ride;
  const back = plan(gone, maps(), '07:21');
  assert.deepEqual([legIds(back.ride), back.ride.cancelled], [['b1', 'o1'], undefined]);
  // Under 2 min sooner: the replacement stays.
  const near = plan(gone, maps({ times: { o1: ['07:35', '07:50'] } }), '07:21');
  assert.deepEqual([legIds(near.ride), near.ride.cancelled], [['b1', 'o2'], undefined]);
  // A picked replacement stays.
  const picked = { ...gone, legs: gone.legs.map((l, i) => (i ? { ...l, picked: true } : l)) };
  const kept = plan(picked, maps(), '07:21');
  assert.deepEqual([legIds(kept.ride), kept.ride.cancelled], [['b1', 'o2'], undefined]);
});

test('planRide: the record dropped, the schedule\'s copy of the cancelled trip isn\'t offered', () => {
  const { maps, ride, plan, transit } = CX;
  const gone = plan(ride(), maps({ off: { o1: [0, 1] } }), '07:20').ride;
  const p = plan(gone, maps({ live: ['o2', 'o3'], sched: ['o1'] }), '07:21');
  assert.deepEqual(p.vehicles[1].map(v => v.tripId), ['o2', 'o3']);
  assert.deepEqual(legIds(p.ride), ['b1', 'o2']);
  // A live record brings it back.
  const vs = withoutCancelled([[], [{ tripId: 'o1' }]], knownCancelled(gone), maps(), transit);
  assert.deepEqual(vs[1], [{ tripId: 'o1' }]);
});

test('planRide: a third vehicle cancelled changes the ETA at once; its note waits until it is next', () => {
  const trip = { id: 't', name: 't', legs: [...homeToOffice.legs.slice(0, -1), { kind: 'transfer', minutes: 2 }, { kind: 'transit', route: '87', stop: 'x', alight: 'y' }, { kind: 'walk', minutes: 1 }] };
  const { transit } = tripShape(trip);
  const third = (off) => mergeTrips(doc([['c1', '07:50', '07:55'], ['c2', '08:00', '08:05']].flatMap(([id, d, a]) => [
    ...(off.includes(id) ? [rec('prediction', id, 'x', null, null, { schedule_relationship: 'CANCELLED' })] : [rec('prediction', id, 'x', d, d)]),
    rec('prediction', id, 'y', a, a)])), null);
  const two = CX.maps();
  const base = CX.ride();
  const ride = { ...base, legs: [...base.legs, CX.leg('c1', ['07:50', '07:55'], '87', '87')] };
  const p = planRide(ride, trip, [...two, third(['c1'])], null, at('07:20'));
  assert.equal(transit.length, 3);
  assert.deepEqual([legIds(p.ride), p.phase.eta], [['b1', 'o1', 'c2'], at('08:06')]);
  assert.equal(p.ride.cancelled[2].dep, at('07:50'));
  assert.equal(outlookText(p.outlook, p.ride, at('07:20')).late, false); // the next connection is fine
  assert.deepEqual(rideAlertStep({}, p.ride, p.phase, null, p.outlook, at('07:20')).sends, []);
  // Riding the second: now it is next.
  const q = planRide(p.ride, trip, [...two, third(['c1'])], null, at('07:35'));
  assert.match(outlookText(q.outlook, q.ride, at('07:35')).text, /\(cancelled 7:50am\)$/);
  assert.deepEqual(rideAlertStep({}, q.ride, q.phase, null, q.outlook, at('07:35')).sends.map(s => s.kind), ['cancelled']);
});

test('ridePhase: no connection holds in the transfer until the old ETA, then done (cancelled or missed)', () => {
  const { maps, ride, plan } = CX;
  const cancelled = plan(ride(), maps({ live: ['o1'], off: { o1: [0, 1] } }), '07:20').ride;
  // Missed with no later train: the bus runs past o1's departure.
  const missed = { boardedAt: at('07:12'), legs: [{ ...ride().legs[0], arr: at('07:33') }, ride().legs[1]] };
  for (const r of [cancelled, missed]) {
    const eta = at('07:56');
    const at_ = t => ridePhase(r, 10, at(t));
    assert.equal(at_('07:20').kind, 'riding');
    assert.deepEqual(['07:34', '07:47', '07:55', '07:56', '08:30'].map(t => [at_(t).kind, at_(t).leg]),
      [['transfer', 1], ['transfer', 1], ['transfer', 1], ['done', 2], ['done', 2]]);
    assert.equal(at_('07:34').eta, eta);
    assert.deepEqual(rideBroken(r), { kind: 'noConnection', leg: 1 });
  }
  // A pick that leaves before the arrival is the rider's word.
  assert.equal(rideBroken({ ...missed, legs: [missed.legs[0], { ...missed.legs[1], picked: true }] }), null);
  // A vehicle appearing re-plans.
  const p = plan(cancelled, maps({ live: ['o3'] }), '07:40');
  assert.deepEqual([legIds(p.ride), rideBroken(p.ride), p.phase.kind], [['b1', 'o3'], null, 'transfer']);
});

test('a cancelled connection\'s words: the outlook, the cards, the headline, the share page, the widget', () => {
  const { maps, ride, plan } = CX;
  const off = maps({ off: { o1: [0, 1] } });
  const p = plan(ride(), off, '07:20');
  const riding = plan(p.ride, off, '07:21');
  assert.deepEqual(outlookText(riding.outlook, riding.ride, at('07:21')), { text: 'Then Orange Line at 7:36am (cancelled 7:31am)', warn: true, late: true });
  const card = liveActivityState(riding.ride, riding.phase, null, riding.outlook, 10, at('07:21'));
  assert.deepEqual([card.late, card.nextLate, card.nextWarn, card.thenState, card.thenText], [true, false, true, 'missed', 'at 7:36am']);
  const t = plan(p.ride, off, '07:28');
  assert.deepEqual(outlookText(t.outlook, t.ride, at('07:28'), { transfer: true }).text, 'Orange Line (cancelled 7:31am)');
  const held = liveActivityState(t.ride, t.phase, null, t.outlook, 10, at('07:28'));
  assert.deepEqual([held.note, held.title, held.late], ['Cancelled 7:31am', 'Cancelled 7:31am · next 7:36am', true]);
  // No backup.
  const none = plan(ride(), maps({ live: ['o1'], off: { o1: [0, 1] } }), '07:28');
  assert.equal(rideHeadline(none.phase, none.ride, at('07:28'), null, none.outlook), 'No connection after 7:31am');
  const lost = liveActivityState(none.ride, none.phase, null, none.outlook, 10, at('07:28'));
  assert.deepEqual([lost.head, lost.late, lost.countTo], ['No connection after 7:31am', true, 0]);
  const follow = { kind: 'ride', ride: none.ride, outlook: none.outlook };
  const view = t2 => shareView({ v: 1, at: at('07:28'), name: 'Lucas', status: 'live', trip: shareTrip({ ...homeToOffice, id: 'home' }), follow, walkAfter: 10, names: [], counts: [] }, at(t2));
  assert.deepEqual([view('07:28').headline, view('07:28').color, view('07:28').phase], ['No connection after 7:31am', 'red', '']);
  const past = view('07:57');
  assert.deepEqual([past.headline, past.color, past.ogTitle, past.ogDescription], ['No connection after 7:31am', 'red', 'Lucas shared a ride', 'No connection after 7:31am']);
  const widget = widgetView('Home', [], at('07:28'), { kind: 'ride', ride: none.ride, walkAfter: 10, outlook: none.outlook });
  assert.deepEqual([widget.entries[0].head, widget.entries[0].late], ['No connection after 7:31am', true]);
  assert.equal(widget.end, at('07:56') / 1000); // not 5 min past: no "Arrived"
  assert.ok(widget.entries.every(e => !/Arrive|Walking/.test(e.head)));
});

test('rideAlertStep: a cancelled connection pushes once', () => {
  const { maps, ride, plan } = CX;
  let r = ride();
  let alert = {};
  const poll = (m, t) => {
    const p = plan(r, m, t);
    r = p.ride;
    const step = rideAlertStep(alert, p.ride, p.phase, null, p.outlook, at(t));
    alert = step.alert;
    return step.sends.map(s => [s.kind, s.update ?? false, rideAlertText(s, { ride: p.ride, before: p.before, outlook: p.outlook, walkAfter: 10, nowMs: at(t) })]);
  };
  const off = maps({ off: { o1: [0, 1] } });
  const [[kind, , text]] = poll(off, '07:15');
  assert.deepEqual([kind, text], ['cancelled', { title: '7:31am Orange Line cancelled', body: 'Next: Orange 7:36am · arrive 8:01am' }]);
  assert.deepEqual(poll(off, '07:16'), []);
  // The replacement moves: an update of the same push.
  const moved = poll(maps({ off: { o1: [0, 1] }, times: { o2: ['07:39', '07:54'] } }), '07:17');
  assert.deepEqual(moved.map(x => [x[0], x[1], x[2].title]), [['cancelled', true, '7:31am Orange Line cancelled']]);
  assert.match(moved[0][2].body, /^Next: Orange 7:39am \(was 7:36am\)/);
  // Restored: nothing; cancelled again: told again.
  assert.deepEqual(poll(maps(), '07:18'), []);
  assert.equal(alert.cancelledTrip, undefined);
  assert.deepEqual(poll(off, '07:19').map(x => x[0]), ['cancelled']);
  // Already re-planned by the app (the notes and the new leg in the ride): once.
  r = plan(ride(), off, '07:20').ride;
  alert = {};
  assert.deepEqual(poll(off, '07:20').map(x => x[0]), ['cancelled']);
  assert.deepEqual(poll(off, '07:21'), []);
});

test('a ride\'s notes: validated, carried, and optional', () => {
  const { maps, ride, plan } = CX;
  const noted = plan(ride(), maps({ off: { o1: [0, 1] } }), '07:20').ride;
  const trip = { ...homeToOffice, id: 'home' };
  assert.equal(checkRide(trip, noted, at('07:20')), null);
  assert.equal(checkRide(trip, ride(), at('07:20')), null);
  assert.deepEqual(JSON.parse(JSON.stringify(noted.cancelled)), noted.cancelled);
  const bad = extra => checkRide(trip, { ...noted, ...extra }, at('07:20'));
  assert.equal(bad({ cancelled: [] }), 'ride.cancelled is invalid');
  assert.equal(bad({ cancelled: { 0: { trips: [] } } }), 'ride.cancelled is invalid');
  assert.equal(bad({ cancelled: { 1: { trips: Array(11).fill('x') } } }), 'ride.cancelled is invalid');
  assert.equal(bad({ cancelled: { 1: { trips: [], label: 'x'.repeat(101) } } }), 'ride.cancelled is invalid');
  assert.equal(bad({ missed: { leg: 2, dep: 1 } }), 'ride.missed is invalid');
  assert.equal(bad({ legs: [noted.legs[0], { ...noted.legs[1], cancelled: 1 }] }), 'ride leg cancelled is invalid');
  assert.equal(bad({ legs: [noted.legs[0], { ...noted.legs[1], skipped: 'x'.repeat(101) }] }), 'ride leg skipped is invalid');
  const state = followState('home', { kind: 'track', at: 1, ride: noted });
  assert.deepEqual([state.ride.cancelled, rideBody(noted).cancelled], [noted.cancelled, noted.cancelled]);
  assert.equal('cancelled' in rideBody(ride()), false);
  assert.equal(widgetStateError(state, [trip]), null);
  assert.equal(widgetStateError({ ...state, ride: { ...state.ride, cancelled: 3 } }, [trip]), 'state.ride is invalid');
  // Another vehicle picked: the note's time goes, the trips stay.
  const picked = switchLeg(noted, 1, veh('o3', '08:00', '08:15'), [[], []], [5]);
  assert.deepEqual(picked.cancelled, { 1: { trips: ['o1'] } });
  // Aboard it: the words go, the trips stay (kept out if this one is cancelled too).
  const aboard = plan(noted, maps({ off: { o1: [0, 1] } }), '07:40');
  assert.deepEqual([aboard.phase.kind, aboard.ride.cancelled, aboard.ride.missed], ['riding', { 1: { trips: ['o1'] } }, undefined]);
});

// ---------- a cancelled belled ride (first vehicle) ----------

import { firstCancelled, keptCancelled, cancelledRowShown, cancelTarget } from '../core.js';

test('firstCancelled: the boarding stop any time, the drop-off only before the departure', () => {
  const at = t => Date.parse(`2026-09-30T${t}:00-04:00`);
  const leg = { stop: 'a', alight: 'b' };
  const legs = [{ tripId: 'T', dep: at('07:10') }];
  const map = (board, alight) => new Map([['T', new Map([['a', board], ['b', alight]])]]);
  const ok = { dep: at('07:10'), source: 'live' };
  const off = { cancelled: true };
  assert.equal(firstCancelled(legs, leg, map(off, ok), at('07:00')), true);
  assert.equal(firstCancelled(legs, leg, map(off, ok), at('07:20')), true);
  assert.equal(firstCancelled(legs, leg, map(ok, off), at('07:09')), true);
  assert.equal(firstCancelled(legs, leg, map(ok, off), at('07:10')), false);
  assert.equal(firstCancelled(legs, leg, map(ok, ok), at('07:00')), false);
  assert.equal(firstCancelled([{ tripId: 'other', dep: at('07:10') }], leg, map(off, off), at('07:00')), false);
  assert.equal(firstCancelled(legs, leg, new Map(), at('07:00')), false);
  assert.equal(firstCancelled(undefined, leg, map(off, off), at('07:00')), false);
});

test('keptCancelled drops old entries, changed trips and vehicles running again', () => {
  const at = t => Date.parse(`2026-09-30T${t}:00-04:00`);
  const transit = [{ stop: 'a', alight: 'b' }];
  const entry = (trip, dep, extra = {}) => ({ key: trip, legs: [{ tripId: trip }], firstDep: at(dep), belled: true, ...extra });
  const live = new Map([['T2', new Map([['a', { source: 'live', dep: at('07:20') }]])], ['T3', new Map([['a', { source: 'scheduled', dep: at('07:20') }]])]]);
  const kept = keptCancelled([entry('T1', '07:00'), entry('T2', '07:00'), entry('T3', '07:00'), entry('T4', '06:00'), { ...entry('T5', '07:00'), legs: [{ tripId: 'T5' }, {}] }], [live], transit, at('07:10'));
  assert.deepEqual(kept.map(e => e.key), ['T1', 'T3']);
  assert.deepEqual(keptCancelled(null, [], transit, at('07:10')), []);
  assert.equal(cancelledRowShown(entry('T1', '07:00'), at('07:04')), true);
  assert.equal(cancelledRowShown(entry('T1', '07:00'), at('07:05')), false);
  assert.equal(cancelledRowShown(entry('T1', '07:00', { belled: false }), at('07:01')), false);
});

test('cancelTarget: the bell goes off; a walk goes on, plain tracking ends', () => {
  const target = { key: 'k', legs: [] };
  const walking = { kind: 'leaving', at: 1, atStop: 5, pinned: true, bell: true, target };
  assert.deepEqual(cancelTarget(walking, 9), { kind: 'leaving', at: 9, atStop: 5 });
  assert.deepEqual(cancelTarget({ ...walking, kind: 'stop', asking: { dep: 3 } }, 9), { kind: 'stop', at: 9, atStop: 5 });
  assert.equal(cancelTarget({ kind: 'track', at: 1, pinned: true, bell: true, target }, 9), null);
});

test('reminderText cancelled: the next ride, by its leave-by or its departure', () => {
  const at = t => Date.parse(`2026-09-30T${t}:00-04:00`);
  const row = { leaveBy: at('07:19'), firstDep: at('07:36'), eta: at('08:00'), legs: [{ route: '132', label: 'Bus 132', headsign: 'Malden', dep: at('07:36') }] };
  assert.deepEqual(reminderText('cancelled', 'Home', row, at('07:00')), { title: 'Ride cancelled · Home', body: 'Next: Bus 132 toward Malden · leave by 7:19am' });
  assert.equal(reminderText('cancelled', 'Home', row, at('07:20')).body, 'Next: Bus 132 toward Malden at 7:36am');
  assert.equal(reminderText('cancelled', 'Home', { ...row, leaveBy: null }, at('07:00')).body, 'Next: Bus 132 toward Malden at 7:36am');
  assert.equal(reminderText('cancelled', 'Home', null, at('07:00')).body, 'Open the app for the next one.');
});

test('cancelled: the card line, the DELETE and the share words', () => {
  assert.equal(leaveCancelledState(null, 'Next: x').next, 'Next: x');
  assert.equal(leaveCancelledState(null).note, 'Open the app for the next one.');
  assert.equal(pushDeletePath({ kind: 'reminders', id: 'a', cancelled: true }), '/reminders/a?reason=cancelled');
  assert.equal(shareEndText({ reason: 'cancelled' }, 0), 'This ride was cancelled');
  assert.equal(nextPush({ kind: 'reminder', cancelled: true }, 0), null);
});

test('trackLegs: a whole trip CANCELLED cancels an assumed boarding whenever it is seen, never a known one', () => {
  const { transit, maps, ride, plan } = CX;
  const whole = maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' });
  const track = (r, t) => trackLegs(r.legs, transit, whole, null, at(t))[1];
  // First looked at 5 min after the departure (the app was closed): re-planned, not "Not stopping at".
  const late = track(ride(), '07:35');
  assert.deepEqual([late.cancelled, late.skipped], [true, undefined]);
  const p = plan(ride(), whole, '07:35');
  assert.deepEqual([legIds(p.ride), p.phase.kind, p.ride.cancelled[1].trips, rideBroken(p.ride)], [['b1', 'o2'], 'transfer', ['o1'], null]);
  // The same records as SKIPPED are the ridden train missing the drop-off.
  const skip = trackLegs(ride().legs, transit, maps({ off: { o1: [0, 1] } }), null, at('07:36'))[1];
  assert.deepEqual([skip.cancelled, skip.skipped], [undefined, 'State']);
  // Known to be aboard (picked and left, or got off it): neither cancelled nor skipped.
  for (const extra of [{ picked: true }, { off: at('07:40') }]) {
    for (const t of ['07:32', '07:36']) {
      const kept = track(ride('o1', extra), t);
      assert.deepEqual([kept.cancelled, kept.skipped], [undefined, undefined], JSON.stringify([extra, t]));
    }
  }
  // Picked, but not left yet: cancelled all the same.
  assert.equal(track(ride('o1', { picked: true }), '07:20').cancelled, true);
  // The first leg of a ride is boarded: a CANCELLED record changes nothing.
  const bus = mergeTrips(doc(['a', 'b'].map((_, k) => rec('prediction', 'b1', [transit[0].stop, transit[0].alight][k], null, null, { schedule_relationship: 'CANCELLED' }))), null);
  const first = trackLegs(ride().legs, transit, [bus, maps()[1]], null, at('07:20'))[0];
  assert.deepEqual([first.cancelled, first.skipped], [undefined, undefined]);
});

test('trackLegs: a skipped record first seen after the leg arrived doesn\'t take the ride back', () => {
  const { transit, maps, ride } = CX;
  const skip = maps({ off: { o1: [1] } });
  const track = (r, t) => trackLegs(r.legs, transit, skip, null, at(t))[1];
  assert.equal(track(ride(), '07:47').skipped, 'State'); // o1 arrives 7:46: under 2 min after
  assert.equal(track(ride(), '07:48').skipped, undefined);
  assert.equal(ridePhase({ ...ride(), legs: trackLegs(ride().legs, transit, skip, null, at('07:50')) }, 10, at('07:50')).kind, 'walking');
  // Already flagged: held.
  assert.equal(track(ride('o1', { skipped: 'State' }), '07:50').skipped, 'State');
});

test('trackLegs: a CANCELLED record first seen after the leg was seen to end doesn\'t take the ride back', () => {
  const { maps, ride, plan } = CX;
  const whole = maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' });
  // Walking since 7:46, seen by a look at 7:47 (`rode`): the late record changes nothing.
  const seen = plan(ride(), maps(), '07:47').ride;
  assert.equal(seen.legs[1].rode, true);
  const p = plan(seen, whole, '07:50');
  assert.deepEqual([legIds(p.ride), p.ride.legs[1].cancelled, p.phase.kind], [['b1', 'o1'], undefined, 'walking']);
  // Not by a look with old data, nor one without any live time.
  assert.equal('rode' in planRide(ride(), homeToOffice, maps(), null, at('07:47'), { fresh: false }).ride.legs[1], false);
  assert.equal('rode' in plan(ride(), maps({ live: [], sched: ['o1'] }), '07:47').ride.legs[1], false);
  // A ride nobody looked at meanwhile: the first train that could be caught, never a transfer again.
  for (const t of ['07:47', '07:50']) {
    const q = plan(ride(), whole, t);
    assert.deepEqual([legIds(q.ride), q.phase.kind, q.phase.leg], [['b1', 'o2'], 'riding', 1], t);
  }
  assert.equal(plan(ride(), whole, '07:52').phase.kind, 'walking');
});

const STALE = ['07:20', '07:29', '07:35', '07:39', '07:45', '07:50'];
test('planRide: after a cancelled connection the rider is on the first train that could be caught, however late the look', () => {
  const { maps, ride, plan } = CX;
  const whole = maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' });
  let kept = ride();
  for (const t of STALE) {
    const stale = plan(ride(), whole, t);
    kept = plan(kept, whole, t).ride;
    assert.deepEqual([legIds(stale.ride), legIds(kept)], [['b1', 'o2'], ['b1', 'o2']], t);
    assert.equal(stale.phase.kind, t < '07:26' ? 'riding' : t < '07:36' ? 'transfer' : 'riding', t);
    // Aboard the replacement: no connection line about it.
    if (t >= '07:36') assert.deepEqual([stale.phase.leg, stale.outlook], [1, null], t);
  }
});

test('planRide: after a missed connection the same', () => {
  const { maps, ride, plan } = CX;
  // The bus arrives 7:28, after the 7:27 train left; from 7:33 on foot: the 7:36.
  const missed = () => { const r = ride('o1'); return { ...r, legs: [{ ...r.legs[0], tripId: 'gone', arr: at('07:28') }, { ...r.legs[1], dep: at('07:27'), arr: at('07:42') }] }; };
  const m = maps({ times: { o1: ['07:27', '07:42'] } });
  for (const t of ['07:29', '07:35', '07:39', '07:45', '07:50']) assert.deepEqual(legIds(plan(missed(), m, t).ride), ['gone', 'o2'], t);
});

test('planRide: a connection listed after "No connection" counts from when it appeared', () => {
  const { maps, ride, plan } = CX;
  const off = { o1: [0, 1] };
  const none = maps({ live: ['o1'], off, rel: 'CANCELLED' });
  let r = plan(ride(), none, '07:33').ride;
  assert.deepEqual(r.since, { leg: 1, at: at('07:33') });
  r = plan(r, none, '07:38').ride;
  assert.equal(r.since.at, at('07:38'));
  // Old data moves nothing.
  assert.equal(planRide(r, homeToOffice, none, null, at('07:45'), { fresh: false }).ride.since.at, at('07:38'));
  // The 7:36, listed only now: it had left already.
  const late = plan(r, maps({ live: ['o1', 'o2'], off, rel: 'CANCELLED' }), '07:39');
  assert.deepEqual([late.outlook.none, late.phase.kind], [true, 'transfer']);
  // The 8:00: waited for, then assumed boarded, also by a look long after it left.
  const o3 = maps({ live: ['o1', 'o3'], off, rel: 'CANCELLED' });
  assert.deepEqual([legIds(plan(r, o3, '07:40').ride), plan(r, o3, '07:40').phase.kind], [['b1', 'o3'], 'transfer']);
  assert.deepEqual([legIds(plan(r, o3, '08:05').ride), plan(r, o3, '08:05').phase.kind], [['b1', 'o3'], 'riding']);
});

test('planRide: the assumed train cancelled too: re-planned again, neither offered back', () => {
  const { maps, ride, plan } = CX;
  const one = maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' });
  const two = maps({ off: { o1: [0, 1], o2: [0, 1] }, rel: 'CANCELLED' });
  const aboard = plan(ride(), one, '07:37').ride;
  const p = plan(aboard, two, '07:39');
  assert.deepEqual([legIds(p.ride), p.phase.kind, p.ride.cancelled[1].trips], [['b1', 'o3'], 'transfer', ['o1', 'o2']]);
  // The records dropped: the schedule's copies stay out.
  assert.deepEqual(legIds(plan(p.ride, maps({ live: ['o3'], sched: ['o1', 'o2'] }), '07:40').ride), ['b1', 'o3']);
});

test('"Missed it" and a pick while waiting: a later re-plan never puts the rider on an earlier train', () => {
  const { maps, ride, plan } = CX;
  const m = maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' });
  const vs = plan(ride(), m, '07:37').vehicles;
  const missed = missLeg({ kind: 'track', ride: plan(ride(), m, '07:37').ride }, 1, vs, [5], at('07:37')).state.ride;
  const picked = switchLeg(plan(ride(), m, '07:35').ride, 1, vs[1].find(v => v.tripId === 'o3'), vs, [5], at('07:37'));
  for (const r of [missed, picked]) {
    assert.deepEqual([legIds(r), r.since], [['b1', 'o3'], { leg: 1, at: at('07:37') }]);
    const p = plan(r, maps({ off: { o1: [0, 1], o3: [0, 1] }, rel: 'CANCELLED' }), '07:45');
    assert.deepEqual([p.outlook.none, p.phase.kind], [true, 'transfer']);
  }
});

test('planRide: of two cancelled trips, restoring one keeps the other out', () => {
  const { maps, ride, plan } = CX;
  const off = ids => ({ off: Object.fromEntries(ids.map(id => [id, [0, 1]])), rel: 'CANCELLED' });
  let r = plan(ride(), maps(off(['o1'])), '07:20').ride;
  r = plan(r, maps(off(['o1', 'o2'])), '07:21').ride;
  assert.deepEqual([legIds(r), r.cancelled[1].trips], [['b1', 'o3'], ['o1', 'o2']]);
  // The first one's record dropped, the second back: onto the second; the first stays out.
  const b = plan(r, maps({ live: ['o2', 'o3'], sched: ['o1'] }), '07:22');
  assert.deepEqual([legIds(b.ride), b.ride.cancelled], [['b1', 'o2'], { 1: { trips: ['o1'] } }]);
  assert.equal(outlookText(b.outlook, b.ride, at('07:22')).late, false);
  assert.deepEqual(legIds(plan(b.ride, maps({ live: ['o2', 'o3'], sched: ['o1'] }), '07:23').ride), ['b1', 'o2']);
  // The first one restored, the second still cancelled: back on the first, no stale note.
  const a = plan(r, maps(off(['o2'])), '07:22');
  assert.deepEqual([legIds(a.ride), a.ride.cancelled], [['b1', 'o1'], { 1: { trips: ['o2'] } }]);
  assert.doesNotMatch(outlookText(a.outlook, a.ride, at('07:22')).text, /cancelled/);
  const next = plan(a.ride, maps(off(['o2'])), '07:23');
  assert.doesNotMatch(outlookText(next.outlook, next.ride, at('07:23')).text, /cancelled/);
});

test('mergeTrips: a live time wins over a skipped record at the same station, in either order', () => {
  const parents = [stopInc('p1', 'place-x'), stopInc('p2', 'place-x')];
  const skipped = rec('prediction', 't1', 'p1', null, null, { schedule_relationship: 'SKIPPED' });
  const moved = rec('prediction', 't1', 'p2', '07:30', '07:30');
  for (const data of [[skipped, moved], [moved, skipped]]) {
    const stops = mergeTrips(doc(data, parents), doc([rec('schedule', 't1', 'p1', '07:28', '07:28')], parents)).get('t1');
    assert.deepEqual([stops.get('place-x').cancelled, stops.get('place-x').dep], [undefined, at('07:30')], data[0].relationships.stop.data.id);
    assert.equal(stops.get('p1').cancelled, true); // that platform
  }
  // Skipped only: the station is skipped, schedule or not.
  assert.equal(mergeTrips(doc([skipped], parents), doc([rec('schedule', 't1', 'p1', '07:28', '07:28')], parents)).get('t1').get('place-x').cancelled, true);
});

// ---------- the ridden vehicle skips the drop-off ----------

import { skippedText, skippedRide } from '../core.js';

test('a skipped drop-off: flagged while ridden, held past the arrival, over at the ETA', () => {
  const { transit, maps, ride, plan } = CX;
  const skip = maps({ off: { o1: [1] } });
  const flagged = trackLegs(ride().legs, transit, skip, null, at('07:33'))[1];
  assert.equal(flagged.skipped, 'State');
  assert.equal(flagged.cancelled, undefined);
  // Gone from the feed: kept. Predicted again: cleared.
  assert.equal(trackLegs([flagged, flagged], transit, maps({ live: [] }), null, at('07:34'))[1].skipped, 'State');
  assert.equal(trackLegs([ride().legs[0], flagged], transit, maps(), null, at('07:34'))[1].skipped, undefined);
  // Before its departure it's a cancelled connection instead.
  const early = trackLegs(ride().legs, transit, skip, null, at('07:20'))[1];
  assert.deepEqual([early.cancelled, early.skipped], [true, undefined]);
  const r = plan(ride(), skip, '07:33');
  assert.equal(r.outlook, null);
  assert.deepEqual(rideBroken(r.ride), { kind: 'skipped', leg: 1 });
  const eta = r.phase.eta;
  for (const t of ['07:45', '07:47']) assert.deepEqual([ridePhase(r.ride, 10, at(t)).kind, ridePhase(r.ride, 10, at(t)).leg], ['riding', 1], t);
  assert.equal(ridePhase(r.ride, 10, eta).kind, 'done');
  assert.equal(skippedRide({ ...r.ride.legs[1], off: at('07:40') }), false);
  assert.equal(ridePhase({ ...r.ride, legs: [r.ride.legs[0], { ...r.ride.legs[1], off: at('07:40') }] }, 10, at('07:42')).kind, 'walking');
  assert.equal(skippedText({ skipped: true }), 'Not stopping at your stop');
});

test('a skipped drop-off on every surface: words, red, no countdown or arrival', () => {
  const { maps, ride, plan } = CX;
  const r = plan(ride(), maps({ off: { o1: [1] } }), '07:33');
  const phase = r.phase;
  assert.equal(rideHeadline(phase, r.ride, at('07:33')), 'Not stopping at State');
  const state = liveActivityState(r.ride, phase, null, r.outlook, 10, at('07:33'));
  assert.deepEqual([state.phase, state.head, state.title, state.islandText, state.warn, state.late, state.countTo, state.until, state.soon, state.right, state.thenText, state.next], ['skipped', 'Not stopping at State', 'Not stopping at State', 'Skipped', true, true, 0, 0, false, '', '', '']);
  assert.ok(state.long);
  const widget = widgetView('Home', [], at('07:33'), { kind: 'ride', ride: r.ride, walkAfter: 10, outlook: r.outlook });
  assert.deepEqual([widget.entries[0].head, widget.entries[0].late, widget.entries[0].arrive], ['Not stopping at State', true, '']);
  assert.equal(widget.end, Math.round(phase.eta / 1000));
  const view = shareView({ status: 'live', name: 'Lucas', at: at('07:33'), trip: homeToOffice, walkAfter: 10, follow: { kind: 'ride', ride: r.ride, walkAfter: 10, outlook: null }, names: [], counts: [] }, at('07:34'));
  assert.deepEqual([view.headline, view.color, view.phase, view.ogDescription], ['Not stopping at State', 'red', '', 'Not stopping at State']);
});

test('a skipped drop-off pushes once, without the get-off alerts, and the normal ride returns', () => {
  const { maps, ride, plan } = CX;
  const r = plan(ride(), maps({ off: { o1: [1] } }), '07:33');
  let alert = { sent: {} };
  const step = (ride, t) => {
    const out = rideAlertStep(alert, ride, ridePhase(ride, 10, at(t)), null, null, at(t));
    alert = out.alert;
    return out.sends.map(s => s.kind);
  };
  assert.deepEqual(step(r.ride, '07:33'), ['skipped']);
  assert.deepEqual(step(r.ride, '07:45'), []);
  assert.deepEqual(rideAlertText({ kind: 'skipped', leg: 1 }, { ride: r.ride, outlook: null, stopName: null, walkAfter: 10, nowMs: at('07:33') }),
    { title: 'Not stopping at State', body: 'Orange Line skips your stop' });
  // Restored: the usual alerts; skipped again: no second push.
  const normal = plan(r.ride, maps(), '07:34');
  assert.equal(normal.ride.legs[1].skipped, undefined);
  assert.deepEqual(step(normal.ride, '07:45'), ['getOff']);
  assert.deepEqual(step(r.ride, '07:45'), []);
});

test('a stuck ride\'s timeline keeps no time that no longer holds, on the large widget and the share page', () => {
  const { maps, ride, plan } = CX;
  const names = [['place-ogmnl', 'Oak Grove']];
  const show = (r, t) => {
    const follow = { kind: 'ride', ride: r.ride, walkAfter: 10, outlook: r.outlook };
    const large = widgetView('Home', [], at(t), follow, { trip: homeToOffice, slack: 1, names: new Map(names), counts: [] });
    const share = shareView({ status: 'live', name: 'Lucas', at: at(t), trip: homeToOffice, walkAfter: 10, follow, names, counts: [] }, at(t));
    const rows = large.timeline;
    const walks = steps => steps.filter(s => s.kind === 'walk').map(s => s.text);
    const legs = share.steps.filter(s => s.kind === 'leg');
    return {
      stops: rows.filter(x => x.kind === 'stop').map(x => x.time),
      rides: rows.filter(x => x.kind === 'ride').map(x => / min$/.test(x.text)),
      end: rows.at(-1).time, walks: walks(rows), shareWalks: walks(share.steps),
      shareTimes: legs.flatMap(s => [s.leg.dep, s.leg.arr]).map(x => x != null), shareEnd: share.steps.at(-1).time, footer: share.footer,
    };
  };
  const skipped = show(plan(ride(), maps({ off: { o1: [1] } }), '07:33'), '07:33');
  assert.deepEqual(skipped.stops, ['7:12am', '7:26am', '7:31am', '']);
  assert.deepEqual([skipped.rides, skipped.end, skipped.shareEnd], [[true, false], '', null]);
  assert.deepEqual(skipped.shareTimes, [true, true, true, false]);
  assert.equal(skipped.footer, 'Updated 7:33am');
  const none = { off: { o1: [0, 1], o2: [0, 1], o3: [0, 1] } };
  const held = show(plan(ride(), maps(none), '07:27'), '07:27');
  assert.deepEqual(held.stops, ['7:12am', '7:26am', '', '']);
  assert.deepEqual([held.rides, held.end, held.shareEnd], [[true, false], '', null]);
  assert.deepEqual(held.shareTimes, [true, true, false, false]);
  const transfer = held.walks.find(w => !/^Walk 10/.test(w));
  assert.doesNotMatch(transfer, /early|short/);
  assert.ok(held.shareWalks.includes(transfer));
  assert.equal(held.footer, 'Updated 7:27am');
  // Still riding with no connection ahead: the same, the ridden bus's times kept.
  const ahead = show(plan(ride(), maps(none), '07:20'), '07:20');
  assert.deepEqual([ahead.stops, ahead.rides, ahead.end, ahead.shareEnd, ahead.shareTimes, ahead.footer],
    [['7:12am', '7:26am', '', ''], [true, false], '', null, [true, true, false, false], 'Updated 7:20am']);
});

test('transferOutlook: a cancelled or missed connection is re-planned from when it was needed, also after that', () => {
  const { maps, ride, plan } = CX;
  // 7:37, needed 7:31: o2 (7:36) has left, with the rider.
  assert.deepEqual(legIds(plan(ride('o1', { cancelled: true }), maps(), '07:37').ride), ['b1', 'o1']); // restored: it stays
  assert.deepEqual(legIds(plan(ride('o1', { cancelled: true }), maps({ live: ['o2', 'o3'] }), '07:37').ride), ['b1', 'o2']);
  assert.deepEqual(legIds(plan(ride('o1'), maps(), '07:37').ride), ['b1', 'o1']); // riding it
  assert.deepEqual(legIds(plan(ride('o1'), maps({ live: ['o2', 'o3'], times: { o2: ['07:36', '07:51'] } }), '07:30').ride), ['b1', 'o1']);
});

test('rideAlertStep: losing the replacement again is announced again', () => {
  const { maps, ride, plan } = CX;
  const none = maps({ off: { o1: [0, 1], o2: [0, 1], o3: [0, 1] } });
  let alert = { sent: {} };
  let r = ride();
  const step = (m, t) => {
    const p = plan(r, m, t);
    r = p.ride;
    const out = rideAlertStep(alert, p.ride, p.phase, null, p.outlook, at(t));
    alert = out.alert;
    return out.sends.map(s => s.kind).filter(k => k !== 'getOff');
  };
  assert.deepEqual(step(none, '07:20'), ['none']);
  assert.deepEqual(step(none, '07:21'), []);
  assert.deepEqual(step(maps({ off: { o1: [0, 1] } }), '07:22'), ['cancelled']);
  assert.deepEqual(step(none, '07:23'), ['none']);
});

test('no connection while still riding: no arrival on any surface; the badge gone; back once one appears', () => {
  const { maps, ride, plan } = CX;
  const none = maps({ off: { o1: [0, 1], o2: [0, 1], o3: [0, 1] } });
  const r = ride('o1', { every: '6', source: 'scheduled' });
  const p = plan(r, none, '07:20');
  assert.deepEqual([p.phase.kind, p.outlook.none, stuckRide(p.ride, p.phase, p.outlook)], ['riding', true, { kind: 'noConnection', leg: 1 }]);
  const card = liveActivityState(p.ride, p.phase, null, p.outlook, 10, at('07:20'));
  assert.deepEqual([card.phase, card.right, card.thenText, card.nextLate, card.next, card.countTo], ['riding', '', 'No connection after 7:31am', true, 'No connection after 7:31am', at('07:26') / 1000]);
  const follow = { kind: 'ride', ride: p.ride, walkAfter: 10, outlook: p.outlook };
  const names = new Map();
  const large = widgetView('Home', [], at('07:20'), follow, { trip: homeToOffice, slack: 1, names, counts: [] });
  assert.deepEqual([large.entries[0].arrive, large.entries[0].thenText, large.entries[0].thenLate], ['', 'No connection after 7:31am', true]);
  assert.deepEqual(large.timeline.filter(x => x.kind === 'ride').map(x => x.source), ['live', undefined]);
  const share = shareView({ status: 'live', name: 'Lucas', at: at('07:20'), trip: homeToOffice, walkAfter: 10, follow, names: [], counts: [] }, at('07:20'));
  assert.deepEqual([share.headline, share.color, share.phase, share.ridePhase.kind, share.ridePhase.leg, share.ogDescription],
    ['No connection after 7:31am', 'red', '', 'riding', 0, 'No connection after 7:31am']);
  const leg = timelineSteps({ legs: p.ride.legs, eta: p.phase.eta, enRoute: true, stuck: { kind: 'noConnection', leg: 1 } }, homeToOffice, 0, at('07:20')).filter(s => s.kind === 'leg')[1];
  assert.deepEqual([leg.leg.source, leg.leg.every, leg.approx, leg.leg.label], [null, null, false, 'Orange']);
  // One appears: the times are back.
  const back = plan(p.ride, maps({ off: { o1: [0, 1] } }), '07:21');
  assert.match(liveActivityState(back.ride, back.phase, null, back.outlook, 10, at('07:21')).right, /^arrive /);
  assert.equal(stuckRide(back.ride, back.phase, back.outlook), null);
});

import { missLeg, stuckRide, cancelledNoticeShown, cancelledNoticeText, rideTold, syncLegs, adoptRide, stateSig, rideBackMinutes, serviceDayEnd, cancelledEntry, droppedList, droppedTrips, validDropped } from '../core.js';

test('the cancelled notice: 5 to 30 min after the departure, unless the row was seen or it was closed; never with the row', () => {
  const entry = { belled: true, firstDep: at('07:12'), legs: [{ label: 'Bus 132' }] };
  for (const [t, row, notice] of [['07:00', true, false], ['07:16', true, false], ['07:17', false, true], ['07:41', false, true], ['07:42', false, false]]) {
    assert.deepEqual([cancelledRowShown(entry, at(t)), cancelledNoticeShown(entry, at(t))], [row, notice], t);
  }
  for (const extra of [{ seen: true }, { belled: false }]) assert.equal(cancelledNoticeShown({ ...entry, ...extra }, at('07:20')), false);
  assert.equal(cancelledNoticeText(entry, at('07:20')), 'Your 7:12am bus was cancelled');
  assert.equal(cancelledNoticeText({ ...entry, legs: [{ label: 'Orange' }] }, at('07:20')), 'Your 7:12am train was cancelled');
});

test('followState: the server\'s ride and bell ids, only while they are this ride\'s and this bell\'s', () => {
  const ride = CX.ride();
  const s = { kind: 'track', at: 1, ride, alert: { id: 'ride-1', sync: 'b1,o1|true|null|0' } };
  assert.equal(followState('home', s).rideId, 'ride-1');
  assert.equal(rideTold({ ...s, ride: CX.ride('o2') }), false); // the server doesn't know the switch yet
  assert.equal('rideId' in followState('home', { ...s, ride: CX.ride('o2') }), false);
  const target = { key: 'o1', legs: ride.legs };
  const bell = { kind: 'track', at: 1, pinned: true, bell: true, target, bellId: 'rem-1' };
  assert.equal(followState('home', bell).bellId, 'rem-1');
  assert.equal('bellId' in followState('home', { ...bell, bell: false, kind: 'stop', atStop: 1 }), false);
  const trip = { ...homeToOffice, id: 'home' };
  assert.equal(widgetStateError(followState('home', bell), [trip]), null);
  assert.equal(widgetStateError({ ...followState('home', bell), bellId: 'a b' }, [trip]), 'state.bellId is invalid');
  assert.equal(stateSig({ ride: { since: { leg: 1, at: 1 }, k: 1 } }), stateSig({ ride: { since: { leg: 1, at: 2 }, k: 1 } }));
});

test('adoptRide: the server\'s plan of the same ride, without its alerts', () => {
  const mine = CX.ride();
  const theirs = { ...CX.ride('o2'), cancelled: { 1: { trips: ['o1'] } } };
  theirs.legs[1].alerts = ['x'];
  const got = adoptRide(mine, theirs);
  assert.deepEqual([legIds(got), got.cancelled, 'alerts' in got.legs[1]], [['b1', 'o2'], theirs.cancelled, false]);
  assert.equal(adoptRide(mine, { ...theirs, boardedAt: 1 }), mine);
  assert.equal(adoptRide(mine, null), mine);
});

test('cancelledEntry and knownCancelled', () => {
  const legs = [{ tripId: 'b1', dep: at('07:12') }, { tripId: 'o1' }];
  assert.deepEqual(cancelledEntry({ target: { key: 'k', legs }, bell: true }), { legs, firstDep: at('07:12'), belled: true });
  assert.equal(cancelledEntry({ target: { key: 'k', legs } }).belled, false);
  assert.deepEqual(knownCancelled(null, ['b0']), [['b0']]);
  assert.deepEqual(knownCancelled({ legs: [{ tripId: 'b1' }, { tripId: 'o2', cancelled: true }], cancelled: { 1: { trips: ['o1'] } } }, ['b0']), [['b0'], ['o1', 'o2']]);
});

test('rideBackMinutes and serviceDayEnd', () => {
  assert.equal(rideBackMinutes(null, at('07:45')), 5);
  assert.equal(rideBackMinutes({ ride: { boardedAt: at('07:12') } }, at('07:45')), 38);
  assert.equal(rideBackMinutes({ ride: { boardedAt: at('07:12') } }, at('07:20'), 30), 30);
  assert.equal(rideBackMinutes({ ride: { boardedAt: at('07:12') } }, at('12:00')), 180);
  // By whole minutes, whatever the seconds: every look in a minute asks for the same schedules.
  for (const s of [0, 20, 40, 59]) assert.equal(rideBackMinutes({ ride: { boardedAt: at('07:12') + 37_000 } }, at('07:45') + s * 1000), 38);
  assert.equal(serviceDayEnd(at('07:00')), at('03:00') + 24 * 3600_000);
  assert.equal(serviceDayEnd(at('02:59')), at('03:00'));
});

test('planRide: past the old ETA, a cancelled connection is re-planned for an hour, a finished ride never', () => {
  const { maps, ride, plan } = CX;
  const whole = maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' });
  // The old ETA is 7:56; aboard the 7:36 until 7:51, home 8:01.
  assert.deepEqual([legIds(plan(ride(), whole, '08:02').ride), plan(ride(), whole, '08:02').phase.kind], [['b1', 'o2'], 'arrived']);
  const old = plan(ride(), maps({ off: { o1: [0, 1] }, rel: 'CANCELLED', times: { o3: ['09:10', '09:25'] } , live: ['o3'] }), '09:00');
  assert.deepEqual([old.phase.kind, old.outlook], ['done', null]);
  assert.equal(plan(ride(), maps(), '08:10').phase.kind, 'done');
});

test('planRide: a rider seen waiting is never put on a train that left before that look', () => {
  const { maps, ride, plan } = CX;
  const m = maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' });
  const first = plan(ride(), m, '07:27');
  // The 8:00 picked at 7:27; the looks at 7:37 and 7:40 (the 7:36 gone) see them still waiting.
  let r = switchLeg(first.ride, 1, first.vehicles[1].find(v => v.tripId === 'o3'), first.vehicles, [5], at('07:27'));
  for (const t of ['07:37', '07:40']) r = plan(r, m, t).ride;
  assert.deepEqual(r.since, { leg: 1, at: at('07:40') });
  // The 8:00 cancelled: nothing left that they could have caught, not the 7:36.
  const p = plan(r, maps({ off: { o1: [0, 1], o3: [0, 1] }, rel: 'CANCELLED' }), '07:45');
  assert.deepEqual([p.outlook.none, p.phase.kind], [true, 'transfer']);
});

test('"Missed it" within the departure\'s minute: a later look never moves "waiting since" back to it', () => {
  const { maps, ride, plan } = CX;
  const tap = at('07:31') + 30_000; // the 7:31 left 30 s ago
  const look = (r, m, t) => planRide(r, homeToOffice, m, null, t);
  const m = maps();
  const missed = missLeg({ kind: 'track', ride: ride() }, 1, plan(ride(), m, '07:31').vehicles, [5], tap).state.ride;
  const seen = look(missed, m, tap).ride;
  assert.deepEqual([legIds(seen), seen.since], [['b1', 'o2'], { leg: 1, at: tap }]);
  // The 7:36 cancelled: on to the 8:00, not back to the train that was missed.
  const next = look(seen, maps({ off: { o2: [0, 1] }, rel: 'CANCELLED' }), at('07:34'));
  assert.deepEqual(legIds(next.ride), ['b1', 'o3']);
});

test('planRide: looks under 2 min apart count as one: a train first listed after it left isn\'t assumed', () => {
  const { maps, ride } = CX;
  const r = { ...ride(), since: { leg: 1, at: at('07:35') } };
  const p = planRide(r, homeToOffice, maps({ off: { o1: [0, 1] }, rel: 'CANCELLED' }), null, at('07:36') + 30_000);
  assert.deepEqual([legIds(p.ride), p.phase.kind], [['b1', 'o3'], 'transfer']);
});

test('"Got off" is something the server must hear of: not told until sent', () => {
  const ride = CX.ride();
  const s = { kind: 'track', at: 1, ride, alert: { id: 'ride-1', sync: 'b1,o1|true|null|0' } };
  const off = { ...s, ride: { ...ride, legs: ride.legs.map((l, i) => (i ? l : { ...l, off: at('07:25') })) } };
  assert.equal(rideTold(off), false);
  assert.equal('rideId' in followState('home', off), false);
  assert.equal(rideTold({ ...off, alert: { id: 'ride-1', sync: `${syncLegs(off.ride)}|true|null|0` } }), true);
  assert.equal(syncLegs(ride), 'b1,o1'); // without it, as before: rides already sent aren't sent again
});

test('clampNumber: typed text as a whole number in range', () => {
  assert.equal(clampNumber('7', 0, 120), 7);
  assert.equal(clampNumber('7 min', 0, 120), 7);
  assert.equal(clampNumber('99', 1, 8), 8);
  assert.equal(clampNumber('0', 1, 8), 1);
  assert.equal(clampNumber('-3', 0, 60), 0);
  assert.equal(clampNumber('2,5', 0, 60), 3);
  assert.equal(clampNumber('2.4', 0, 60), 2);
  assert.equal(clampNumber('', 0, 60), null);
  assert.equal(clampNumber('min', 0, 60), null);
});

test('stepNumber: one tap, from a fraction to the next whole number', () => {
  assert.equal(stepNumber(5, 1, 0, 120), 6);
  assert.equal(stepNumber(5, -1, 0, 120), 4);
  assert.equal(stepNumber(2.5, 1, 0, 120), 3);
  assert.equal(stepNumber(2.5, -1, 0, 120), 2);
  assert.equal(stepNumber(0, -1, 0, 120), 0);
  assert.equal(stepNumber(8, 1, 1, 8), 8);
  assert.equal(stepNumber(200, -1, 0, 120), 120);
  assert.equal(stepNumber(NaN, 1, 1, 8), 1);
});

test('permissionsSummary: off first, then not asked, else all on', () => {
  const on = { notifications: 'authorized', liveActivities: true, location: 'always', precise: true };
  const s = patch => permissionsSummary({ ...on, ...patch });
  assert.deepEqual(s({}), { text: 'All on', off: false });
  assert.deepEqual(s({ notifications: 'provisional', location: 'whenInUse' }), { text: 'All on', off: false });
  assert.deepEqual(s({ notifications: 'denied' }), { text: 'Notifications off', off: true });
  assert.deepEqual(s({ liveActivities: false }), { text: 'Live Activities off', off: true });
  assert.deepEqual(s({ location: 'denied', precise: false }), { text: 'Location off', off: true });
  assert.deepEqual(s({ precise: false }), { text: 'Precise Location off', off: true });
  assert.deepEqual(s({ notifications: 'denied', location: 'denied' }), { text: '2 off', off: true });
  assert.deepEqual(s({ notifications: 'denied', location: 'notDetermined' }), { text: 'Notifications off', off: true });
  assert.deepEqual(s({ location: 'notDetermined', precise: false }), { text: 'Not set', off: false });
  assert.deepEqual(s({ notifications: 'notDetermined' }), { text: 'Not set', off: false });
});

test('autoBellSummary: the Auto-bell row', () => {
  assert.equal(autoBellSummary(undefined), 'Off');
  assert.equal(autoBellSummary({ days: [], arriveBy: '09:00' }), 'Off');
  assert.equal(autoBellSummary({ days: [5, 4, 3, 2, 1], arriveBy: '09:00' }), 'Weekdays, 9:00am');
  assert.equal(autoBellSummary({ days: [6, 0], arriveBy: '09:00' }), 'Weekends, 9:00am');
  assert.equal(autoBellSummary({ days: [0, 1, 2, 3, 4, 5, 6], arriveBy: '00:05' }), 'Every day, 12:05am');
  assert.equal(autoBellSummary({ days: [4, 2], arriveBy: '10:00' }), 'Tue Thu, 10:00am');
});
