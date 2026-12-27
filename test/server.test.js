// The notification server (server/app.mjs) against a fake MBTA, a recording push sender, a temp
// store, and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createApp, declarativePush, apnsPush, apnsActivityPush, STAGING_SW } from '../server/app.mjs';
import { openStore } from '../server/store.mjs';
import { createMemoryStore } from '../server/memory-store.mjs';
import { nodeDeps, hash } from '../server/node-deps.mjs';
import { legQuery, predictionQuery, tripShape, shapesQuery, mbtaCacheKey } from '../core.js';
import { ridePhase } from '../core.js';

const DAY = 24 * 3600_000;
const at = hhmm => Date.parse(`2026-09-30T${hhmm}:00-04:00`);
const iso = hhmm => `2026-09-30T${hhmm}:00-04:00`;
const [trip] = JSON.parse(readFileSync('test/fixtures/bus-orange.json', 'utf8')).trips;
trip.id = 'home'; // the app gives each trip an id

const rec = (type, tripId, stop, t) => ({
  type, attributes: { arrival_time: iso(t), departure_time: iso(t) },
  relationships: { trip: { data: { id: tripId } }, stop: { data: { id: stop } } },
});

// Bus b1 7:10 (`bus` can change) → 7:25 (schedules); Orange o1 7:33 → 7:50 (predictions; `orange` can change).
async function setup({ staticRoot = null, memory = false } = {}) {
  const world = { clock: at('07:00'), bus: '07:10', orange: '07:33', orange2: null, rideStops: {}, cancelled: false, failing: false, calls: [] };
  const mbtaFetch = async (url, opts) => {
    const u = new URL(url);
    // Place search: world.photon / world.nominatim (a doc, or 'fail').
    if (u.host === 'photon.komoot.io' || u.host === 'nominatim.openstreetmap.org') {
      const which = u.host.startsWith('photon') ? 'photon' : 'nominatim';
      world.calls.push(which);
      world.placeQueries = [...(world.placeQueries ?? []), u.searchParams.get('q')];
      const doc = world[which];
      return doc === 'fail' || !doc ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => doc };
    }
    world.calls.push(u.pathname);
    (world.requests ??= []).push({ url, headers: opts?.headers ?? {} });
    await world.gate;
    if (world.failing) return { ok: false, status: world.failing === true ? 500 : world.failing };
    // Static data's Last-Modified (the MBTA sends no ETag): a matching If-Modified-Since gets 304.
    if (world.lastModified && opts?.headers?.['If-Modified-Since'] === world.lastModified) return { ok: false, status: 304 };
    const route = u.searchParams.get('filter[route]');
    let data = [];
    // "Show nearby" around Oak Grove: bus stops 5991 and 9326 and the station; 132 runs at 5991.
    if (u.searchParams.has('filter[latitude]')) {
      const stop = (id, lat, lon) => ({ type: 'stop', id, attributes: { name: id, latitude: lat, longitude: lon } });
      data = [stop('5991', 42.436927, -71.071292), stop('9326', 42.436901, -71.071145), stop('place-ogmnl', 42.43668, -71.071097)];
    }
    if (u.pathname === '/routes' && u.searchParams.has('filter[stop]')) data = [{ type: 'route', id: '132' }, { type: 'route', id: 'Orange' }];
    if (u.pathname === '/schedules' && !route) {
      if (world.nearbySchedulesFail) return { ok: false, status: 500 };
      data = [rec('schedule', 'b9', '5991', '07:20')].map(r => ({ ...r, relationships: { ...r.relationships, route: { data: { id: '132' } } } }));
    }
    if (route === '132' && u.pathname === '/schedules') data = [rec('schedule', 'b1', '25996', world.bus), rec('schedule', 'b1', '5991', '07:25')];
    // A second 132 (world.bus2: [Main St, Oak Grove]).
    if (route === '132' && u.pathname === '/schedules' && world.bus2) data.push(rec('schedule', 'b2', '25996', world.bus2[0]), rec('schedule', 'b2', '5991', world.bus2[1]));
    if (route === 'Orange' && u.pathname === '/predictions' && !world.cancelled) data = [rec('prediction', 'o1', 'place-ogmnl', world.orange), rec('prediction', 'o1', 'place-state', world.orangeArr ?? '07:50')];
    // A scheduled Orange trip with no prediction (its train predicted as an ADDED trip, or not running).
    if (route === 'Orange' && u.pathname === '/schedules' && world.orangeGhost) data = [rec('schedule', 'og', 'place-ogmnl', world.orangeGhost), rec('schedule', 'og', 'place-state', '07:47')];
    // Orange schedules only (`cancelled` for no predictions): [[trip id, Oak Grove, State], ...].
    if (route === 'Orange' && u.pathname === '/schedules' && world.orangeSchedules) data = world.orangeSchedules.flatMap(([id, d, a]) => [rec('schedule', id, 'place-ogmnl', d), rec('schedule', id, 'place-state', a)]);
    if (route === 'Orange' && u.pathname === '/predictions' && world.orange2) data.push(rec('prediction', 'o2', 'place-ogmnl', world.orange2), rec('prediction', 'o2', 'place-state', '07:56'));
    // Auto-route's network (world.network): routes, route patterns with stops, the midday sample.
    const net = world.network;
    if (net && u.pathname === '/routes' && !u.searchParams.has('filter[stop]')) return { ok: true, status: 200, json: async () => ({ data: net.routes }) };
    if (net && u.pathname === '/route_patterns') return { ok: true, status: 200, json: async () => ({ data: net.patterns, included: net.included }) };
    if (net && u.pathname === '/schedules' && u.searchParams.get('filter[min_time]') === '11:00') {
      if (net.sampleFails) return { ok: false, status: 500 };
      return { ok: true, status: 200, json: async () => ({ data: net.sample }) };
    }
    const tripId = u.searchParams.get('filter[trip]');
    // A trip's stop list (the large widget's stop counts): world.tripStops[tripId] = [[stop id, parent], ...].
    if (tripId && u.pathname === '/schedules') {
      if (world.tripStopsFail) return { ok: false, status: 500 };
      const stops = world.tripStops?.[tripId] ?? [];
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
        data: stops.map(([id], k) => ({ type: 'schedule', attributes: { stop_sequence: (k + 1) * 10 }, relationships: { stop: { data: { id } } } })),
        included: stops.map(([id, parent]) => ({ type: 'stop', id, relationships: { parent_station: { data: parent ? { id: parent } : null } } })),
      }) };
    }
    // A ridden vehicle's remaining stops (stop alerts): world.rideStops[tripId] = [[stop id, name, hh:mm], ...].
    if (tripId) {
      const stops = world.rideStops[tripId] ?? [];
      return { ok: true, json: async () => ({
        data: stops.map(([id, , t], k) => ({ type: 'prediction', attributes: { arrival_time: iso(t), departure_time: iso(t), stop_sequence: 10 + k }, relationships: { stop: { data: { id } } } })),
        included: stops.map(([id, name]) => ({ type: 'stop', id, attributes: { name } })),
      }) };
    }
    // Commuter rail (world.crTrack: the track given at North Station, '05'): train 2317, North
    // Station 7:30 → Malden Center 7:40.
    if (route === 'CR-Haverhill') {
      const crStops = [['BNT-0000', 'place-north', null], ['BNT-0000-05', 'place-north', '5'], ['BNT-0000-07', 'place-north', '7'], ['WR-0045-S', 'place-mlmnl', '1']]
        .map(([id, parent, code]) => ({ type: 'stop', id, attributes: { name: id, platform_code: code }, relationships: { parent_station: { data: { id: parent } } } }));
      const board = u.pathname === '/predictions' && world.crTrack ? `BNT-0000-${world.crTrack}` : 'BNT-0000';
      const kind = u.pathname === '/predictions' ? 'prediction' : 'schedule';
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
        data: [rec(kind, 'T1', board, '07:30'), rec(kind, 'T1', 'WR-0045-S', '07:40')],
        included: [...crStops, { type: 'trip', id: 'T1', attributes: { headsign: 'Haverhill', name: '2317' } }],
      }) };
    }
    // Explicit records: world.skipped = [[trip id, stop id, 'CANCELLED' | 'SKIPPED'], ...].
    if (u.pathname === '/predictions' && world.skipped) {
      data = data.map(r => {
        const hit = world.skipped.find(([trip, stop]) => trip === r.relationships.trip.data.id && stop === r.relationships.stop.data.id);
        return hit ? { ...r, attributes: { arrival_time: null, departure_time: null, schedule_relationship: hit[2] } } : r;
      });
      // Ones for trips without predictions (the bus: b…).
      for (const [trip, stop, rel] of world.skipped) {
        if ((trip.startsWith('b') ? '132' : 'Orange') !== route || data.some(r => r.relationships.trip.data.id === trip && r.relationships.stop.data.id === stop)) continue;
        data.push({ type: 'prediction', attributes: { arrival_time: null, departure_time: null, schedule_relationship: rel }, relationships: { trip: { data: { id: trip } }, stop: { data: { id: stop } } } });
      }
    }
    // The bus's schedules carry its headsign (an included trip); Orange's predictions don't.
    const included = route === '132' && u.pathname === '/schedules' ? [{ type: 'trip', id: 'b1', attributes: { headsign: 'Malden' } }] : [];
    return { ok: true, status: 200, headers: { get: k => (k === 'last-modified' ? world.lastModified ?? null : null) }, json: async () => ({ data, included }) };
  };
  const sent = [];
  const raw = [];
  const activity = []; // Live Activity pushes: { token, event, state, priority, dismissAt }
  world.sendStatus = null;
  world.activityStatus = null;
  const send = async (sub, payload) => {
    if (world.hang) return new Promise(() => {}); // never settles
    if (payload.headers?.['apns-push-type'] === 'liveactivity') {
      if (world.activityStatus) throw Object.assign(new Error('gone'), { statusCode: world.activityStatus });
      const { aps } = payload.body;
      return void activity.push({ token: sub.endpoint.slice(5), event: aps.event, state: aps['content-state'], priority: payload.headers['apns-priority'], dismissAt: aps['dismissal-date'] ?? null,
        ...(aps['attributes-type'] && { attributesType: aps['attributes-type'], attributes: aps.attributes }), ...(aps.alert && { alert: aps.alert.title, sound: aps.alert.sound ?? null }) });
    }
    if (world.sendStatus) throw Object.assign(new Error('gone'), { statusCode: world.sendStatus });
    raw.push(payload);
    // The fields each push is built from (`declarativePush` and `apnsPush` are checked on their own).
    if (sub.endpoint.startsWith('apns:')) {
      const { body: { kind, aps }, headers } = payload;
      return void sent.push({ kind, title: aps.alert.title, body: aps.alert.body, tag: headers['apns-collapse-id'], apns: sub.endpoint, level: aps['interruption-level'] });
    }
    const { title, body, tag, renotify, data: { kind } } = payload.notification;
    sent.push({ kind, title, body, tag, ...(renotify !== undefined && { renotify }) });
  };
  const dir = await mkdtemp(join(tmpdir(), 'leave-by-'));
  const store = memory ? createMemoryStore() : openStore(dir);
  const servers = [];
  // Another app on the same store and MBTA (a restart, or other options), and a way to call it.
  const serve = async (opts = {}) => {
    const app = createApp({ fetch: mbtaFetch, send, store, now: () => world.clock, publicKey: 'PUB', staticRoot, sendTimeoutMs: 100, ...nodeDeps, ...opts });
    const server = createServer(app.handler);
    servers.push(server);
    await new Promise(r => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (method, path, body, origin = null, headers = {}) => fetch(`${base}${path}`, {
      method, headers: { 'content-type': 'application/json', ...(origin && { origin }), ...headers }, body: body && JSON.stringify(body),
    });
    return { app, call };
  };
  const { app, call } = await serve();
  const close = () => Promise.all(servers.map(server => new Promise(r => server.close(r)))).then(() => store.close());
  return { world, sent, raw, activity, store, dir, app, call, serve, close };
}

const subscription = (n = 1) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'k', auth: 'a' } });
const reminder = (extra = {}) => ({ subscription: subscription(), trip, tripName: 'Home to office', stopSlackMinutes: 1, timingIdx: 1, key: 'o1', leaveBy: at('07:04'), ...extra });

test('a reminder sends heads-ups at 10 and 5 min, then "Leave now", asks at the departure, then is gone', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await (await s.call('GET', '/api/vapid')).json(), { publicKey: 'PUB' });
    s.world.clock = at('06:50');
    const res = await s.call('POST', '/api/reminders', reminder());
    assert.equal(res.status, 201);
    const { id, headsUps } = await res.json();
    assert.ok(id);
    assert.deepEqual(headsUps, [10, 5]);
    await s.app.tick();
    assert.deepEqual(s.sent, []);
    // Polls again no later than each heads-up time.
    assert.equal(s.store.all()[0].nextPollAt, at('06:50') + 20_000);
    s.world.clock = at('06:54');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 10 min · Home to office']);
    assert.equal(s.sent[0].body, '132 toward Malden · arrive 8:00am'); // the fixture has no labels; the headsign is included
    assert.equal(s.sent[0].tag, 'o1');
    assert.equal(s.store.all()[0].nextPollAt, at('06:54') + 20_000);
    s.world.clock = at('06:58') + 50_000;
    await s.app.tick();
    assert.equal(s.store.all()[0].nextPollAt, at('06:59')); // not past the 5-min heads-up
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => [p.title, p.renotify]), [['Leave in 10 min · Home to office', true], ['Leave in 5 min · Home to office', true]]);
    s.world.clock = at('07:04');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 10 min · Home to office', 'Leave in 5 min · Home to office', 'Leave now · Home to office']);
    // Kept for the boarding question at the departure (7:10), same tag; open 30 min.
    assert.equal(s.store.all()[0].nextPollAt, at('07:04') + 20_000);
    s.world.clock = at('07:09') + 50_000;
    await s.app.tick();
    assert.equal(s.sent.length, 3);
    s.world.clock = at('07:10') + 10_000;
    await s.app.tick();
    assert.deepEqual(s.sent[3], { kind: 'board', title: 'Did you get on the 7:10am 132?', body: 'Home to office · tap to answer', tag: 'o1', renotify: true });
    assert.equal(s.store.all()[0].nextPollAt, at('07:40'));
    s.world.clock = at('07:40');
    await s.app.tick();
    assert.equal(s.sent.length, 4);
    assert.equal(s.store.all().length, 0);
  } finally { await s.close(); }
});

test('a belled commuter rail ride: a push when its track is assigned and when it changes, from the same polls', async () => {
  const s = await setup();
  const crTrip = { name: 'Home', legs: [{ kind: 'walk', minutes: 5 }, { kind: 'transit', route: 'CR-Haverhill', label: 'CR Haverhill', direction_id: 0, stop: 'place-north', alight: 'place-mlmnl' }, { kind: 'walk', minutes: 3 }] };
  try {
    s.world.clock = at('06:30');
    assert.equal((await s.call('POST', '/api/reminders', reminder({ trip: crTrip, tripName: 'Home', timingIdx: 0, key: 'T1', leaveBy: at('07:24') }))).status, 201);
    const poll = async () => {
      const before = s.world.calls.filter(c => c === '/predictions').length;
      s.world.clock = s.store.all()[0].nextPollAt;
      await s.app.tick();
      // One /predictions per poll for the one leg: the track adds no request.
      assert.equal(s.world.calls.filter(c => c === '/predictions').length, before + 1);
    };
    await poll();
    assert.deepEqual(s.sent.filter(p => p.kind === 'track'), []);
    s.world.crTrack = '05';
    await poll();
    assert.deepEqual(s.sent.filter(p => p.kind === 'track'), [{ kind: 'track', title: 'Track 5', body: 'Haverhill Line toward Haverhill at 7:30am', tag: 'T1:track', renotify: true }]);
    await poll();
    assert.equal(s.sent.filter(p => p.kind === 'track').length, 1);
    s.world.crTrack = '07';
    await poll();
    assert.deepEqual(s.sent.filter(p => p.kind === 'track').map(p => p.title), ['Track 5', 'Now Track 7 (was 5)']);
  } finally { await s.close(); }
});

test('a reminder follows the ride: a later bus moves leave-by and the next poll', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:57'); // past the 10-min heads-up
    await s.call('POST', '/api/reminders', reminder());
    s.world.bus = '07:12';
    await s.app.tick();
    const [rem] = s.store.all();
    assert.equal(rem.leaveBy, at('07:06'));
    assert.deepEqual(rem.headsUps, [5]);
    assert.equal(rem.nextPollAt, at('06:57') + 20_000); // within 20 min: every 20 s
    s.world.clock = at('07:00') + 50_000;
    await s.app.tick();
    assert.equal(s.store.all()[0].nextPollAt, at('07:01')); // not past the heads-up time
    assert.deepEqual(s.sent, []);
  } finally { await s.close(); }
});

test('after the heads-up, a leave-by moved 2+ min updates it (same tag; quiet when later)', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:44') + 30_000;
    await s.call('POST', '/api/reminders', reminder());
    await s.app.tick();
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => [p.kind, p.renotify]), [['headsUp', true]]);
    // The bus's schedules are refetched (15 min old): 3 min later.
    s.world.bus = '07:13';
    s.world.clock = at('07:00');
    await s.app.tick();
    assert.deepEqual(s.sent.at(-1), { kind: 'update', title: 'Leave in 7 min · Home to office', body: '132 toward Malden · leave by 7:07am (was 7:04am)', tag: 'o1', renotify: false });
    assert.deepEqual(s.store.all()[0].sent, { leaveBy: at('07:07') });
    s.world.clock = at('07:01');
    await s.app.tick();
    assert.equal(s.sent.length, 2); // not again
    s.world.clock = at('07:07');
    await s.app.tick();
    assert.deepEqual(s.sent.at(-1).title, 'Leave now · Home to office');
    assert.equal(s.sent.at(-1).renotify, true);
  } finally { await s.close(); }
});

test('a vanished ride is reported cancelled after three polls; MBTA errors do not count', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:40');
    await s.call('POST', '/api/reminders', reminder());
    s.world.failing = true;
    await s.app.tick();
    assert.equal(s.store.all()[0].missing, 0);
    s.world.failing = false;
    s.world.cancelled = true;
    for (let i = 0; i < 3; i++) {
      s.world.clock = s.store.all()[0]?.nextPollAt ?? s.world.clock;
      await s.app.tick();
    }
    assert.deepEqual(s.sent.map(p => p.title), ['Ride cancelled · Home to office']);
    assert.equal(s.store.all().length, 0);
  } finally { await s.close(); }
});

test('DELETE removes a reminder; a dead subscription (410) drops it', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    assert.equal((await s.call('DELETE', `/api/reminders/${id}`)).status, 204);
    assert.equal((await s.call('DELETE', `/api/reminders/${id}`)).status, 404);
    assert.equal(s.store.all().length, 0);
    await s.call('POST', '/api/reminders', reminder());
    s.world.sendStatus = 410;
    s.world.clock = at('07:00');
    await s.app.tick();
    assert.equal(s.store.all().length, 0);
  } finally { await s.close(); }
});

test('origins, validation, and per-subscription cap', async () => {
  const s = await setup();
  try {
    assert.equal((await s.call('POST', '/api/reminders', reminder(), 'https://evil.example')).status, 403);
    // Same origin only: no CORS preflight, and the old root paths are gone.
    assert.equal((await s.call('OPTIONS', '/api/reminders', undefined, 'https://evil.example')).status, 403);
    assert.equal((await s.call('POST', '/reminders', reminder())).status, 404);
    assert.equal((await s.call('POST', '/api/reminders', reminder({ leaveBy: at('06:00') }))).status, 400); // passed
    assert.equal((await s.call('POST', '/api/reminders', reminder({ timingIdx: 2 }))).status, 400);
    assert.equal((await s.call('POST', '/api/reminders', reminder({ subscription: { endpoint: 'http://x' } }))).status, 400);
    assert.equal((await s.call('POST', '/api/reminders', reminder({ trip: { name: 'x', legs: [] } }))).status, 400);
    for (let i = 0; i < 5; i++) assert.equal((await s.call('POST', '/api/reminders', reminder())).status, 201);
    assert.equal((await s.call('POST', '/api/reminders', reminder())).status, 429);
    assert.equal((await s.call('POST', '/api/reminders', reminder({ subscription: subscription(2) }))).status, 201);
    // Set inside a heads-up's window: not that heads-up.
    s.world.clock = at('06:57');
    assert.deepEqual((await (await s.call('POST', '/api/reminders', reminder({ subscription: subscription(3) }))).json()).headsUps, [5]);
    s.world.clock = at('07:00');
    const late = await (await s.call('POST', '/api/reminders', reminder({ subscription: subscription(4) }))).json();
    assert.deepEqual(late.headsUps, []);
  } finally { await s.close(); }
});

test('/api/widget: the shown trip\'s timeline; no trips; bad requests; the MBTA failing', async () => {
  const s = await setup();
  try {
    const body = (extra = {}) => ({ trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, ...extra });
    const res = await s.call('POST', '/api/widget', body());
    assert.equal(res.status, 200);
    const v = await res.json();
    assert.equal(v.name, trip.name);
    assert.deepEqual(v.rows.map(r => [r.time, r.vehicle]), [['7:04am', '132']]);
    assert.equal(v.entries[0].at, at('07:00') / 1000);
    assert.equal(v.end, at('07:10') / 1000);
    // The shown trip: the one-off (last) unless another was picked by hand since.
    const other = { ...trip, id: 'one', name: 'One-off' };
    assert.equal((await (await s.call('POST', '/api/widget', body({ trips: [trip, other], oneOffAt: at('06:00') }))).json()).name, 'One-off');
    assert.equal((await (await s.call('POST', '/api/widget', body({ trips: [trip, other], oneOffAt: at('06:00'), override: { id: 'home', setAt: at('06:30') } }))).json()).name, trip.name);
    const none = await (await s.call('POST', '/api/widget', body({ trips: [] }))).json();
    assert.equal(none.entries[0].title, 'Plan a trip in T-Minus');
    assert.equal((await s.call('POST', '/api/widget', body({ trips: [{ name: 'x' }] }))).status, 400);
    const { id: _, ...noId } = trip;
    assert.equal((await s.call('POST', '/api/widget', body({ trips: [noId] }))).status, 400); // trips need ids
    assert.equal((await s.call('POST', '/api/widget', body({ override: { id: 0, setAt: at('06:30') } }))).status, 400);
    assert.equal((await s.call('POST', '/api/widget', body({ stopSlackMinutes: -1 }))).status, 400);
    s.world.clock = at('07:20'); // past the cached copies
    s.world.failing = true;
    assert.equal((await s.call('POST', '/api/widget', body())).status, 502);
  } finally { await s.close(); }
});

test('/api/widget size=large: the trip timeline with cached stop counts; More rides and plain answers unchanged', async () => {
  const s = await setup();
  try {
    s.world.orangeSchedules = [['o1', '07:33', '07:50']];
    s.world.tripStops = { b1: [['25996'], ['x1'], ['5991']], o1: [['70036', 'place-ogmnl'], ['70034'], ['70032'], ['70022', 'place-state']] };
    const body = (extra = {}) => ({ trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, ...extra });
    const post = async (q, b = body()) => (await s.call('POST', `/api/widget${q}`, b)).json();
    const tripCalls = () => (s.world.requests ?? []).filter(r => r.url.includes('/schedules') && r.url.includes('filter%5Btrip%5D')).length;
    const plain = await post('');
    assert.equal('timeline' in plain.rows[0], false);
    assert.deepEqual(await post('?size=large&show=rides'), plain); // More rides: no timeline, no requests
    assert.deepEqual(await post('?size=bogus&show=x'), plain);
    assert.equal(tripCalls(), 0);
    const v = await post('?size=large&show=timeline');
    const rides = v.rows[0].timeline.filter(r => r.kind === 'ride').map(r => r.text);
    assert.match(rides[0], /^132 · 2 stops · /);
    assert.match(rides[1], /^Orange Line · 3 stops · /);
    assert.equal(tripCalls(), 2);
    s.world.clock = at('07:20'); // past the 15-min schedules cache: the stop lists stay
    s.world.bus = '07:30';
    await post('?size=large&show=timeline');
    assert.equal(tripCalls(), 2);
    // A failed stop list: minutes only, still 200.
    const fresh = await setup();
    try {
      fresh.world.tripStopsFail = true;
      const r = await fresh.call('POST', '/api/widget?size=large&show=timeline', body());
      assert.equal(r.status, 200);
      assert.doesNotMatch((await r.json()).rows[0].timeline.find(x => x.kind === 'ride').text, /stops/);
    } finally { await fresh.close(); }
  } finally { await s.close(); }
});

test('declarativePush: the W3C format, the tap URL, and the old fields', () => {
  assert.deepEqual(declarativePush({ kind: 'getOff', title: 'Next stop: get off', body: 'Arrive 8:06am', tag: 'ride:r1:1', renotify: true }, 'http://localhost:8790/'), {
    web_push: 8030, mutable: true,
    notification: { title: 'Next stop: get off', body: 'Arrive 8:06am', tag: 'ride:r1:1', renotify: true, navigate: 'http://localhost:8790/', lang: 'en-US', data: { kind: 'getOff' } },
    title: 'Next stop: get off', body: 'Arrive 8:06am', tag: 'ride:r1:1', renotify: true,
  });
});

test('apnsPush: Time Sensitive with a sound, passive for quiet updates, long tags hashed to 64 bytes', () => {
  assert.deepEqual(apnsPush({ kind: 'getOff', title: 'Next stop: get off', body: 'Arrive 8:06am', tag: 'ride:r1:1', renotify: true }), {
    headers: { 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': 'ride:r1:1' },
    body: { aps: { alert: { title: 'Next stop: get off', body: 'Arrive 8:06am' }, 'interruption-level': 'time-sensitive', sound: 'default' }, kind: 'getOff' },
  });
  // A test push (no renotify): like a first send.
  assert.equal(apnsPush({ kind: 'test', title: 'T', body: 'B', tag: 'test' }).body.aps['interruption-level'], 'time-sensitive');
  const quiet = apnsPush({ kind: 'update', title: 'T', body: 'B', tag: 'o1', renotify: false });
  assert.deepEqual(quiet.body.aps, { alert: { title: 'T', body: 'B' }, 'interruption-level': 'passive' });
  assert.equal(quiet.headers['apns-priority'], '5');
  const long = 'x'.repeat(200);
  const id = apnsPush({ kind: 'leave', title: 'T', body: 'B', tag: long, renotify: true }, hash).headers['apns-collapse-id'];
  assert.ok(Buffer.byteLength(id) <= 64);
  assert.equal(id, apnsPush({ kind: 'update', title: 'T', body: 'B', tag: long }, hash).headers['apns-collapse-id']); // stable
  assert.throws(() => apnsPush({ kind: 'leave', title: 'T', body: 'B', tag: long }), /needs hash/);
  assert.equal(apnsPush({ kind: 'test', title: 'T', body: 'B', tag: 'x'.repeat(64) }).headers['apns-collapse-id'], 'x'.repeat(64));
});

test('the iOS app: an APNs token is a subscription; its pushes use apnsPush; a dead token drops the reminder', async () => {
  const s = await setup();
  try {
    const apns = n => ({ endpoint: `apns:${String(n).repeat(64)}` });
    s.world.clock = at('06:50');
    for (const bad of [{ endpoint: 'apns:abc' }, { endpoint: `apns:${'A'.repeat(64)}` }, { endpoint: `apns:${'g'.repeat(64)}` }, { endpoint: `apns:${'a'.repeat(201)}` }]) {
      assert.equal((await s.call('POST', '/api/reminders', reminder({ subscription: bad }))).status, 400, bad.endpoint);
    }
    const res = await s.call('POST', '/api/reminders', reminder({ subscription: apns(1) }));
    assert.equal(res.status, 201);
    const { id } = await res.json();
    s.world.clock = at('06:54');
    await s.app.tick();
    assert.deepEqual(s.sent, [{ kind: 'headsUp', title: 'Leave in 10 min · Home to office', body: '132 toward Malden · arrive 8:00am', tag: 'o1', apns: apns(1).endpoint, level: 'time-sensitive' }]);
    // Logged for its "Pending notifications" like a Web Push.
    const p = await (await s.call('POST', '/api/pending', { subscription: apns(1) })).json();
    assert.deepEqual(p.entries.map(e => e.id), [id]);
    assert.equal(p.log.length, 1);
    // A test push and a ride work the same way.
    assert.equal((await s.call('POST', '/api/test-push', { subscription: apns(2) })).status, 202);
    assert.equal((await s.call('POST', '/api/rides', { ...followed(), subscription: apns(2) })).status, 201);
    // APNs says the token is gone (apns.mjs maps it to 410): the reminder goes.
    s.world.sendStatus = 410;
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.ok(!s.store.all().some(e => e.id === id));
  } finally { await s.close(); }
});

test('/api/log: the iOS app\'s diagnostics per device, 24 h, newest 200; same origin', async () => {
  const s = await setup();
  try {
    const device = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    const post = (b, origin) => s.call('POST', '/api/log', b, origin);
    assert.equal((await post({ device, source: 'push', message: 'x' }, 'https://evil.example')).status, 403);
    for (const bad of [{ source: 'push', message: 'x' }, { device: 'nope', source: 'push', message: 'x' }, { device, message: 'x' },
      { device, source: '', message: 'x' }, { device, source: 's'.repeat(41), message: 'x' }, { device, source: 'push' }, { device, source: 'push', message: 'm'.repeat(501) }]) {
      assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 80));
    }
    s.world.clock = at('07:00');
    assert.equal((await post({ device, source: 'push', message: 'registration failed: no network' })).status, 204);
    s.world.clock = at('07:01');
    await post({ device: other, source: 'push', message: 'other phone' });
    const read = async d => (await (await s.call('POST', '/api/log/read', { device: d })).json()).lines;
    assert.deepEqual(await read(device), [{ at: at('07:00'), source: 'push', message: 'registration failed: no network' }]);
    assert.equal((await s.call('POST', '/api/log/read', { device: 'nope' })).status, 400);
    // 24 h later the old lines are gone (pruned on the next write); a device keeps its newest 200.
    s.world.clock = at('07:00') + 24 * 60 * 60_000 + 60_000;
    const quick = await s.serve(); // a second instance on the same store: the per-IP limit is per instance
    for (let i = 0; i < 205; i++) {
      if (i % 25 === 0) s.world.clock += 60_000; // 25 a minute stays under the per-IP limit
      assert.equal((await quick.call('POST', '/api/log', { device, source: 'keepAwake', message: String(i) })).status, 204);
    }
    const lines = await read(device);
    assert.equal(lines.length, 200);
    assert.equal(lines[0].message, '204'); // newest first
    assert.deepEqual(await read(other), []);
  } finally { await s.close(); }
});

test('a push that never finishes fails after the send timeout; the loop goes on', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    await s.call('POST', '/api/reminders', reminder());
    await s.call('POST', '/api/reminders', reminder({ subscription: subscription(2) }));
    s.world.clock = at('06:54');
    s.world.hang = true;
    await s.app.tick(); // returns: both sends time out
    const p = await (await s.call('POST', '/api/pending', { subscription: subscription() })).json();
    assert.deepEqual(p.log.map(e => [e.ok, e.error]), [[false, 'push timed out']]);
    s.world.hang = false;
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.equal(s.sent.length, 2); // the loop isn't stuck: both 5-min heads-ups go out
  } finally { await s.close(); }
});

test('a test notification is sent 10 s later, once per subscription at a time', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:41');
    assert.equal((await s.call('POST', '/api/test-push', { subscription: subscription() }, 'https://evil.example')).status, 403);
    assert.equal((await s.call('POST', '/api/test-push', { subscription: { endpoint: 'http://x' } })).status, 400);
    assert.equal((await s.call('POST', '/api/test-push', { subscription: subscription() })).status, 202);
    assert.equal((await s.call('POST', '/api/test-push', { subscription: subscription() })).status, 429);
    s.world.clock += 9_000;
    await s.app.tick();
    assert.equal(s.sent.length, 0);
    s.world.clock += 1_000;
    await s.app.tick();
    assert.deepEqual(s.sent, [{ kind: 'test', title: 'Test notification', body: 'Push works. Sent 7:41am.', tag: 'test' }]);
    // Sent as a declarative push (as JSON: no `renotify` here), with a copy for older workers.
    assert.deepEqual(JSON.parse(JSON.stringify(s.raw)), [{
      web_push: 8030, mutable: true,
      notification: { title: 'Test notification', body: 'Push works. Sent 7:41am.', tag: 'test', navigate: 'https://t-minus.lucasp.net/', lang: 'en-US', data: { kind: 'test' } },
      title: 'Test notification', body: 'Push works. Sent 7:41am.', tag: 'test',
    }]);
    assert.equal(s.store.all().length, 0); // not stored
    assert.equal((await s.call('POST', '/api/test-push', { subscription: subscription() })).status, 202);
  } finally { await s.close(); }
});

test('reminders survive a restart', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    await s.app.tick();
    const [rem] = s.store.all();
    assert.ok(rem.nextPollAt > at('06:50'));
    const reopened = openStore(s.dir);
    try {
      assert.deepEqual(reopened.all().map(r => [r.id, r.nextPollAt]), [[id, rem.nextPollAt]]);
    } finally { reopened.close(); }
  } finally { await s.close(); }
});

test('a reminder deleted during a tick is not restored', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    let release;
    s.world.gate = new Promise(r => { release = r; });
    const ticking = s.app.tick();
    assert.equal((await s.call('DELETE', `/api/reminders/${id}`)).status, 204);
    release();
    await ticking;
    assert.equal(s.store.count(), 0);
  } finally { await s.close(); }
});

test('POST /reminders with a requestId: a retry returns the first reminder', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const post = (n, requestId) => s.call('POST', '/api/reminders', { ...reminder({ subscription: subscription(n) }), ...(requestId !== undefined && { requestId }) });
    const first = await post(1, 'a1');
    assert.equal(first.status, 201);
    const { id, headsUps } = await first.json();
    const retry = await post(1, 'a1');
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { id, headsUps });
    assert.equal(s.store.forEndpoint(subscription(1).endpoint).length, 1);
    const other = await post(1, 'a2');
    assert.equal(other.status, 201);
    assert.notEqual((await other.json()).id, id);
    const phone2 = await post(2, 'a1'); // scoped per phone
    assert.equal(phone2.status, 201);
    assert.notEqual((await phone2.json()).id, id);
    assert.equal((await post(3)).status, 201); // old clients send none
    assert.equal((await post(4, 'x'.repeat(65))).status, 400);
    assert.equal((await post(4, 5)).status, 400);
    // A retry is not refused when the original filled the last slot.
    for (const k of ['z1', 'z2', 'z3', 'z4', 'z9']) assert.equal((await post(5, k)).status, 201);
    assert.equal((await post(5, 'z9')).status, 200);
    assert.equal((await post(5, 'z10')).status, 429);
  } finally { await s.close(); }
});

test('a body over 16 KB gets 413, and the connection still works', async () => {
  const s = await setup();
  try {
    const pad = 'x'.repeat(17 * 1024);
    const big = await s.call('POST', '/api/reminders', { ...reminder(), pad });
    assert.equal(big.status, 413);
    assert.equal((await big.json()).error, 'Body too large');
    assert.equal((await s.call('GET', '/api/vapid')).status, 200);
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { pad })).status, 413);
  } finally { await s.close(); }
});

test('a change the app makes during a check is kept, and the next tick checks it', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    s.world.clock = at('06:54');
    let release;
    s.world.gate = new Promise(r => { release = r; });
    const ticking = s.app.tick();
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { started: { atStop: at('07:08') } })).status, 204);
    release();
    await ticking;
    assert.deepEqual(s.store.get(id).started, { atStop: at('07:08') });
    s.world.gate = null;
    for (const t of [at('06:54') + 5000, at('06:59'), at('07:04')]) { s.world.clock = t; await s.app.tick(); }
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 10 min · Home to office']); // the stale check's; none after it started
  } finally { await s.close(); }
});

test('a ride changed during its check keeps the change', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    let release;
    s.world.gate = new Promise(r => { release = r; });
    const ticking = s.app.tick();
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { alerts: false })).status, 204);
    release();
    await ticking;
    assert.equal(s.store.get(id).alerts, false);
  } finally { await s.close(); }
});

test('auto-bell: a schedule removed while its bell step waited creates no reminder', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:30');
    withB2(s);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    let release;
    s.world.gate = new Promise(r => { release = r; });
    const ticking = s.app.tick();
    await s.call('PUT', '/api/auto-bells', { subscription: subscription(), stopSlackMinutes: 1, trips: [] });
    release();
    await ticking;
    assert.equal(autoRems(s).length, 0);
  } finally { await s.close(); }
});

test('an old reminders.json is ignored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leave-by-'));
  await writeFile(join(dir, 'reminders.json'), JSON.stringify([{ id: 'old', nextPollAt: 0 }]));
  const store = openStore(dir);
  try {
    assert.equal(store.count(), 0);
  } finally { store.close(); }
});

test('/nearby: the routes around a point with distances, cached per cell and hour', async () => {
  const s = await setup();
  try {
    const res = await s.call('GET', '/api/nearby?lat=42.4385&lon=-71.0711');
    assert.equal(res.status, 200);
    const body = await res.json();
    // 132 from its schedule at 5991 (~175 m); Orange has no schedule there (its platforms aren't in the list).
    assert.deepEqual(body.routes.map(r => r.id), ['132', 'Orange']);
    assert.ok(Math.abs(body.routes[0].meters - 175) < 10, `${body.routes[0].meters}`);
    assert.equal(Number.isInteger(body.routes[0].meters), true);
    assert.equal(body.routes[1].meters, null);
    assert.deepEqual(s.world.calls, ['/stops', '/routes', '/schedules']);
    // Again, a few meters away within the hour: no MBTA requests, distances from the new point.
    const again = await (await s.call('GET', '/api/nearby?lat=42.43852&lon=-71.0711')).json();
    assert.equal(s.world.calls.length, 3);
    assert.ok(again.routes[0].meters > body.routes[0].meters);
    // The next hour: the stop list is reused, the routes come from the proxy's static copy (a
    // day), the schedules are fetched again.
    s.world.clock = at('08:01');
    await s.call('GET', '/api/nearby?lat=42.4385&lon=-71.0711');
    assert.deepEqual(s.world.calls.slice(3), ['/schedules']);
  } finally { await s.close(); }
});

test('/nearby: bad coordinates, other origins, and failed schedules', async () => {
  const s = await setup();
  try {
    for (const q of ['', '?lat=abc&lon=1', '?lat=40.7&lon=-74', '?lat=42.4&lon=']) {
      assert.equal((await s.call('GET', `/api/nearby${q}`)).status, 400, q);
    }
    assert.equal((await s.call('GET', '/api/nearby?lat=42.4385&lon=-71.0711', undefined, 'https://evil.example')).status, 403);
    s.world.nearbySchedulesFail = true;
    const body = await (await s.call('GET', '/api/nearby?lat=42.4385&lon=-71.0711')).json();
    assert.deepEqual(body.routes, [{ id: '132', meters: null }, { id: 'Orange', meters: null }]);
    // Not kept: the next call asks for the schedules again.
    s.world.nearbySchedulesFail = false;
    const next = await (await s.call('GET', '/api/nearby?lat=42.4385&lon=-71.0711')).json();
    assert.ok(next.routes[0].meters > 0);
  } finally { await s.close(); }
});

test('the app\'s files: an allowlist from the repo root, with cache headers and ETags', async () => {
  const s = await setup({ staticRoot: process.cwd() });
  try {
    const page = await s.call('GET', '/', undefined, null);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(await page.text(), /<title>T-Minus/);
    const again = await s.call('GET', '/index.html', undefined, null, { 'if-none-match': page.headers.get('etag') });
    assert.equal(again.status, 304);
    const mod = await s.call('GET', '/core.js?v=abc', undefined, null);
    assert.equal(mod.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(mod.headers.get('content-type'), /text\/javascript/);
    assert.equal((await s.call('GET', '/sw.js', undefined, null)).headers.get('cache-control'), 'no-cache');
    assert.equal((await s.call('GET', '/icons/icon-192.png', undefined, null)).headers.get('cache-control'), 'public, max-age=86400');
    // Figtree (app.css): a changed font gets a new name, so cached for good.
    for (const w of [400, 600, 700]) {
      const font = await s.call('GET', `/fonts/figtree-${w}.woff2`, undefined, null);
      assert.equal(font.status, 200, w);
      assert.equal(font.headers.get('content-type'), 'font/woff2');
      assert.equal(font.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    }
    assert.equal((await s.call('GET', '/fonts/OFL.txt', undefined, null)).status, 404);
    // The route map's base map (built by scripts/build-basemap.mjs): revalidated, 304 when unchanged.
    const base = await s.call('GET', '/basemap.json', undefined, null);
    assert.equal(base.status, 200);
    assert.equal(base.headers.get('content-type'), 'application/json');
    assert.equal(base.headers.get('cache-control'), 'no-cache');
    assert.equal((await base.json()).v, 1);
    assert.equal((await s.call('GET', '/basemap.json', undefined, null, { 'if-none-match': base.headers.get('etag') })).status, 304);
    for (const p of ['/package.json', '/server/main.mjs', '/server/store.mjs', '/server/node-deps.mjs', '/.git/config', '/%2e%2e/package.json', '/test/server.test.js', '/DESIGN.md']) {
      assert.equal((await s.call('GET', p, undefined, null)).status, 404, p);
    }
    // The simulator loads this server and its memory store in the page (DESIGN.md "Simulator").
    for (const p of ['/server/app.mjs', '/server/memory-store.mjs', '/sim-mbta.js']) {
      const r = await s.call('GET', `${p}?v=abc`, undefined, null);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('content-type'), 'text/javascript; charset=utf-8', p);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable', p);
    }
    // Without a file reader (the simulator's in-page copy) nothing is served.
    const { call: bare } = await s.serve({ readStaticFile: null });
    assert.equal((await bare('GET', '/', undefined, null)).status, 404);
    // Loading the app doesn't count toward the API's 30 requests a minute.
    for (let i = 0; i < 40; i++) await (await s.call('GET', '/manifest.json', undefined, null)).arrayBuffer();
    assert.equal((await s.call('GET', '/api/vapid', undefined, null)).status, 200);
  } finally { await s.close(); }
});

test('the app\'s root is a real path on every OS (Windows: not /D:/...)', async () => {
  const { appRoot, readStaticFile } = await import('../server/node-deps.mjs');
  assert.match(String(await readStaticFile(appRoot, 'index.html')), /<title>T-Minus/);
  assert.match(String(await readStaticFile(appRoot, 'icons/icon.svg')), /<svg/);
});

test('staging (APP_ENV): nothing cached, and a service worker that unregisters itself; /health has the commit', async () => {
  const s = await setup({ staticRoot: process.cwd() });
  try {
    const { call } = await s.serve({ env: 'staging' });
    for (const p of ['/', '/core.js?v=abc', '/manifest.json', '/icons/icon-192.png', '/basemap.json']) {
      assert.equal((await call('GET', p, undefined, null)).headers.get('cache-control'), 'no-store', p);
    }
    const sw = await call('GET', '/sw.js', undefined, null);
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type'), /text\/javascript/);
    assert.equal(await sw.text(), STAGING_SW);
    assert.match(STAGING_SW, /registration\.unregister\(\)/);
    // The deployed commit (RAILWAY_GIT_COMMIT_SHA): npm run staging waits for it.
    assert.equal((await (await s.call('GET', '/api/health')).json()).commit, null);
    const { call: deployed } = await s.serve({ commit: 'abc123' });
    assert.equal((await (await deployed('GET', '/health')).json()).commit, 'abc123');
    // Prod serves the real one.
    assert.match(await (await s.call('GET', '/sw.js', undefined, null)).text(), /CACHE/);
  } finally { await s.close(); }
});

test('the API is under /api/ (and /health at the root), same origin only', async () => {
  const s = await setup({ staticRoot: process.cwd() });
  try {
    assert.deepEqual(await (await s.call('GET', '/api/vapid')).json(), { publicKey: 'PUB' });
    assert.equal((await s.call('GET', '/api/health')).status, 200);
    assert.equal((await s.call('GET', '/api/nearby?lat=42.4385&lon=-71.0711')).status, 200);
    assert.equal((await s.call('GET', '/api/nope')).status, 404);
    assert.equal((await s.call('GET', '/health')).status, 200);
    for (const p of ['/vapid', '/nearby?lat=42.4385&lon=-71.0711']) assert.equal((await s.call('GET', p)).status, 404, p);
    const own = `http://127.0.0.1:${new URL((await s.call('GET', '/api/health')).url).port}`;
    const created = await s.call('POST', '/api/reminders', reminder(), own);
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.equal((await s.call('DELETE', `/api/reminders/${id}`, undefined, own)).status, 204);
    const foreign = await s.call('POST', '/api/reminders', reminder(), 'https://evil.example');
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get('access-control-allow-origin'), null);
  } finally { await s.close(); }
});

// Stop alerts: bus b1 7:10 → 7:25 at Oak Grove (5991), Orange o1 7:33 → 7:50 (o2 7:39 → 7:56 when set), walk 10.
const followed = (extra = {}) => ({
  subscription: subscription(), trip, tripName: 'Home to office',
  ride: { boardedAt: at('07:10'), legs: [{ tripId: 'b1', label: 'Bus 132', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o1', label: 'Orange', dep: at('07:33'), arr: at('07:50') }] },
  ...extra,
});
test('/api/widget following: a ride (stops, connection), the bell, walking; ended: leave times', async () => {
  const s = await setup();
  try {
    const legs = [{ tripId: 'b1', label: 'Bus 132', route: '132', color: 'FFC72C', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o1', label: 'Orange', route: 'Orange', color: 'ED8B00', dep: at('07:33'), arr: at('07:50') }];
    const body = state => ({ trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state: { trip: 'home', at: at('07:00'), atStop: null, pinned: false, ...state } });
    const post = async b => (await s.call('POST', '/api/widget', b)).json();
    // Riding the bus: the stop count from its predictions, the Orange connection.
    s.world.clock = at('07:15');
    s.world.rideStops.b1 = busStops(3, '07:18');
    const ride = await post(body({ kind: 'stop', ride: { legs, boardedAt: at('07:10') } }));
    const e = ride.entries[0];
    assert.deepEqual([e.head, e.headTime, e.long, e.arrive, e.then.map(l => l.label), e.thenText, e.thenWarn], ['Get off in 3 stops', '10 min', 'Bus 132', 'arrive 8:00am', ['Orange'], 'at 7:33am', false]);
    assert.equal(ride.end, at('08:05') / 1000);
    assert.ok(s.world.calls.some(c => c === '/predictions'));
    // The large size: the ride's timeline (en route), the stops left on the bus's bar.
    s.world.tripStops = { b1: [['25996'], ['s3'], ['s4'], ['5991']] };
    const big = await (await s.call('POST', '/api/widget?size=large', body({ kind: 'stop', ride: { legs, boardedAt: at('07:10') } }))).json();
    assert.equal(big.timeline[0].kind, 'stop');
    assert.match(big.timeline[1].text, /^Bus 132 · 3 stops · /);
    assert.deepEqual([big.entries[0].tl.done, big.entries[0].tl.current, big.entries[0].tl.along.stops.map(x => x.name)], [1, 2, ['Main St', 'Lynn St']]);
    assert.equal('timeline' in ride, false);
    // No stop list (the request failed or listed nothing): minutes.
    s.world.rideStops.b1 = [];
    s.world.clock = at('07:16'); // past the cached copy
    assert.equal((await post(body({ kind: 'stop', ride: { legs, boardedAt: at('07:10') } }))).entries[0].head, 'Get off in 9 min');
    // The bell: its row's leave times, then the question.
    s.world.clock = at('07:00');
    const bell = await post(body({ kind: 'track', pinned: true, target: { key: 'b1', legs } }));
    assert.deepEqual([bell.entries[0].head, bell.entries.at(-1).head, bell.rows.length], ['Leave in 4 min', 'Did you get on?', 1]);
    // Walking: "Departs in".
    const walk = await post(body({ kind: 'leaving', atStop: at('07:08'), target: { key: 'b1', legs } }));
    assert.deepEqual([walk.entries[0].head, walk.entries[0].note], ['Departs in 10 min', 'At the stop ~7:08am · 2 min to spare']);
    // Over: leave times.
    s.world.clock = at('08:06');
    const over = await post(body({ kind: 'stop', ride: { legs, boardedAt: at('07:10') } }));
    assert.equal(over.entries[0].long, undefined);
    assert.equal((await s.call('POST', '/api/widget', { ...body({ kind: 'stop' }), state: { trip: 'nope' } })).status, 400);
  } finally { await s.close(); }
});

test('/api/widget size=large following: the next ride (bell, walking; not the question or riding), the answer\'s time, badges', async () => {
  const legs = [{ tripId: 'b1', label: 'Bus 132', route: '132', color: 'FFC72C', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o1', label: 'Orange', route: 'Orange', color: 'ED8B00', dep: at('07:33'), arr: at('07:50') }];
  const body = state => ({ trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state: { trip: 'home', at: at('07:00'), atStop: null, pinned: false, ...state } });
  const s = await setup();
  try {
    const post = async (b, q = '?size=large') => (await s.call('POST', `/api/widget${q}`, b)).json();
    s.world.bus2 = ['07:25', '07:33'];
    s.world.orange2 = '07:39';
    // The rows' keys are the timing leg's trips: with two buses and two trains, the Orange's.
    const bell = await post(body({ kind: 'track', pinned: true, target: { key: 'o1', legs } }));
    assert.ok(bell.entries.some(x => x.row >= 0) && bell.entries.filter(x => x.row >= 0).every(x => /^Next: leave 7:\d\dam$/.test(x.nextRide)));
    assert.equal(bell.entries.at(-1).head, 'Did you get on?');
    assert.equal(bell.entries.at(-1).nextRide, undefined);
    assert.equal(bell.updated, '7:00am');
    assert.ok(bell.timeline.filter(r => r.kind === 'ride').every(r => typeof r.source === 'string'));
    const plain = await post(body({ kind: 'track', pinned: true, target: { key: 'o1', legs } }), '');
    assert.equal(plain.entries.at(-1).head, 'Did you get on?'); // followed
    assert.ok(!('updated' in plain) && plain.entries.every(x => !('nextRide' in x)));
    const walk = await post(body({ kind: 'leaving', atStop: at('07:08'), target: { key: 'o1', legs } }));
    assert.ok(walk.entries.length && walk.entries.every(x => /^Next: leave/.test(x.nextRide)));
    s.world.clock = at('07:15');
    s.world.rideStops.b1 = busStops(3, '07:18');
    const ride = await post(body({ kind: 'stop', ride: { legs, boardedAt: at('07:10') } }));
    assert.ok(ride.entries.length && ride.entries.every(x => !('nextRide' in x)));
    assert.equal(ride.updated, '7:15am');
  } finally { await s.close(); }
  // No later ride, and today's rows don't reach the end of service: unknown, no line.
  const one = await setup();
  try {
    const v = await (await one.call('POST', '/api/widget?size=large', body({ kind: 'track', pinned: true, target: { key: 'b1', legs } }))).json();
    assert.ok(v.entries.length && v.entries.every(x => !('nextRide' in x)));
  } finally { await one.close(); }
});

const busStops = (n, t) => [['s1', 'Pond St', t], ['s2', 'Elm St', t], ['s3', 'Main St', t], ['s4', 'Lynn St', t], ['5991', 'Oak Grove', '07:25']].slice(5 - n);

test('a followed ride: heads-up, get off, a missed connection, get off again, then dropped', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const res = await s.call('POST', '/api/rides', followed());
    assert.equal(res.status, 201);
    const { id } = await res.json();
    s.world.rideStops.b1 = busStops(5, '07:15');
    await s.app.tick();
    assert.deepEqual(s.sent, []);
    assert.equal(s.store.get(id).nextPollAt, at('07:12') + 20_000);
    s.world.clock = at('07:18');
    s.world.rideStops.b1 = busStops(3, '07:20');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => [p.kind, p.title, p.body, p.tag]), [['headsUp', '3 stops to Oak Grove', 'Bus 132 · arrive 7:25am', `ride:${id}:0`]]);
    s.world.clock = at('07:22');
    s.world.rideStops.b1 = busStops(1);
    await s.app.tick();
    assert.deepEqual(s.sent.at(-1), { kind: 'getOff', title: 'Next stop: Oak Grove · get off', body: 'Then Orange Line at 7:33am · 3 min to spare', tag: `ride:${id}:0`, renotify: true });
    // The planned train now leaves under the transfer time (7:25 + 5) but after the bus gets in:
    // kept, tight (the get-off alert is updated, alerting since it's earlier); no missed alert.
    s.world.clock = at('07:23');
    s.world.orange = '07:28';
    await s.app.tick();
    assert.deepEqual(s.sent.at(-1), { kind: 'getOff', title: 'Next stop: Oak Grove · get off', body: 'Then Orange Line at 7:28am · tight (was 7:33am)', tag: `ride:${id}:0`, renotify: true });
    assert.deepEqual(s.store.get(id).ride.legs.map(l => l.tripId), ['b1', 'o1']);
    // It leaves before the bus gets in: re-planned to o2.
    s.world.clock = at('07:24');
    s.world.orange = '07:24';
    await s.app.tick();
    assert.deepEqual(s.sent.at(-1), { kind: 'missed', title: 'Missed the 7:24am Orange', body: 'Next: Orange 7:39am · arrive 8:06am', tag: `ride:${id}:plan`, renotify: true });
    assert.deepEqual(s.store.get(id).ride.legs.map(l => l.tripId), ['b1', 'o2']);
    s.world.clock = at('07:25');
    await s.app.tick();
    assert.equal(s.sent.length, 4); // not again
    // o2 runs 3 min late: the missed alert is updated quietly (its arrival is unchanged here).
    s.world.clock = at('07:26');
    s.world.orange2 = '07:42';
    await s.app.tick();
    assert.deepEqual(s.sent.at(-1), { kind: 'missed', title: 'Missed the 7:24am Orange', body: 'Next: Orange 7:42am (was 7:39am) · arrive 8:06am', tag: `ride:${id}:plan`, renotify: false });
    // On o2 with no stop list: get off 2 min before its arrival.
    s.world.clock = at('07:54');
    await s.app.tick();
    assert.deepEqual(s.sent.at(-1), { kind: 'getOff', title: 'Next stop: get off', body: 'Arrive ~8:06am', tag: `ride:${id}:1`, renotify: true });
    s.world.clock = at('07:57');
    await s.app.tick();
    // On the last walk: kept until 5 min past the ETA, nothing more sent.
    assert.equal(s.store.get(id).keptUntil, at('08:11'));
    s.world.clock = at('08:11');
    await s.app.tick();
    assert.equal(s.store.get(id), null);
    assert.equal(s.sent.length, 6);
  } finally { await s.close(); }
});

test('a ride posted twice (native boarding and the page): one entry, same id, sent alerts kept', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const r1 = await s.call('POST', '/api/rides', followed());
    assert.equal(r1.status, 201);
    const { id } = await r1.json();
    s.world.rideStops.b1 = busStops(5, '07:15');
    await s.app.tick();
    s.world.clock = at('07:18');
    s.world.rideStops.b1 = busStops(3, '07:20');
    await s.app.tick();
    assert.equal(s.sent.length, 1);
    const r2 = await s.call('POST', '/api/rides', followed({ activity: { token: 'ab'.repeat(32) } }));
    assert.equal(r2.status, 200);
    assert.equal((await r2.json()).id, id);
    assert.equal(s.store.forEndpoint(subscription().endpoint).filter(e => e.kind === 'ride').length, 1);
    assert.equal(s.store.get(id).activity.token, 'ab'.repeat(32));
    s.world.clock = at('07:20');
    await s.app.tick();
    assert.equal(s.sent.length, 1); // the heads-up isn't sent again
    // Another boarding of the same trip is a new ride.
    const r3 = await s.call('POST', '/api/rides', followed({ ride: { ...followed().ride, boardedAt: at('07:11') } }));
    assert.equal(r3.status, 201);
    assert.notEqual((await r3.json()).id, id);
  } finally { await s.close(); }
});

test('apnsActivityPush: liveactivity type, priority, timestamp, stale 2 min after the countdown, dismissal on end', () => {
  const nowMs = at('07:20');
  const sec = ms => ms / 1000;
  const state = { title: 'x', until: sec(at('07:25')) };
  assert.deepEqual(apnsActivityPush({ event: 'update', state, nowMs }), {
    headers: { 'apns-push-type': 'liveactivity', 'apns-priority': '5' },
    body: { aps: { timestamp: sec(nowMs), event: 'update', 'content-state': state, 'stale-date': sec(at('07:27')) } },
  });
  assert.equal(apnsActivityPush({ event: 'update', state: { title: 'x', until: 0 }, nowMs }).body.aps['stale-date'], undefined);
  const end = apnsActivityPush({ event: 'end', state: { title: 'Arrived' }, nowMs, urgent: true, dismissAt: at('07:30') });
  assert.equal(end.headers['apns-priority'], '10');
  assert.deepEqual(end.body.aps, { timestamp: sec(nowMs), event: 'end', 'content-state': { title: 'Arrived' }, 'dismissal-date': sec(at('07:30')) });
});

test('a followed ride with a Live Activity: updates on change only, urgent for get off, ends with Arrived; alerts off sends no notifications', async () => {
  const s = await setup();
  try {
    const token = 'ab'.repeat(40);
    s.world.clock = at('07:12');
    for (const bad of [{ activity: { token: 'xyz' } }, { activity: 'ab' }, { alerts: 'no' }]) {
      assert.equal((await s.call('POST', '/api/rides', followed(bad))).status, 400, JSON.stringify(bad));
    }
    const { id } = await (await s.call('POST', '/api/rides', followed({ activity: { token }, alerts: false }))).json();
    s.world.rideStops.b1 = busStops(5, '07:15');
    await s.app.tick();
    assert.equal(s.activity.length, 1);
    assert.deepEqual([s.activity[0].token, s.activity[0].event, s.activity[0].priority, s.activity[0].state.title, s.activity[0].state.stops],
      [token, 'update', '5', 'Bus 132 · 5 stops', 5]);
    s.world.clock = at('07:12') + 20_000;
    await s.app.tick();
    assert.equal(s.activity.length, 1); // unchanged: nothing sent
    s.world.clock = at('07:18');
    s.world.rideStops.b1 = busStops(3, '07:20');
    await s.app.tick();
    assert.deepEqual([s.activity.length, s.activity[1].state.title, s.activity[1].priority], [2, 'Bus 132 · 3 stops', '5']);
    s.world.clock = at('07:22');
    s.world.rideStops.b1 = busStops(1);
    await s.app.tick();
    assert.deepEqual([s.activity[2].state.title, s.activity[2].priority], ['Next stop: get off', '10']);
    assert.deepEqual(s.sent, []); // alerts off: no heads-up, no get off
    // Pending notifications shows the activity (not its token).
    const p = await (await s.call('POST', '/api/pending', { subscription: subscription() })).json();
    assert.deepEqual([p.entries[0].alerts, p.entries[0].activity], [false, { sent: 3, title: 'Next stop: get off', error: null }]);
    // The last leg ends: "Arrived" and dismissed 5 min after the ETA (7:50 + the 10-min walk), then the ride goes.
    s.world.clock = at('07:51');
    await s.app.tick();
    const end = s.activity.at(-1);
    assert.deepEqual([end.event, end.state.title, end.dismissAt], ['end', 'Arrived ~8:00am', at('08:05') / 1000]);
    assert.equal(s.store.get(id).keptUntil, at('08:05'));
    s.world.clock = at('08:05');
    await s.app.tick();
    assert.equal(s.store.get(id), null);
  } finally { await s.close(); }
});

test('a Live Activity: its token can come by PUT; a dead token drops it (and the ride, with alerts off); other errors retry', async () => {
  const s = await setup();
  try {
    const token = 'cd'.repeat(40);
    s.world.clock = at('07:12');
    s.world.rideStops.b1 = busStops(5, '07:15');
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    await s.app.tick();
    assert.equal(s.activity.length, 0);
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { activity: { token: 'nope' } })).status, 400);
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { activity: { token }, alerts: false })).status, 204);
    assert.equal(s.store.get(id).alerts, false);
    s.world.activityStatus = 500;
    await s.app.tick();
    assert.equal(s.activity.length, 0);
    assert.match(s.store.get(id).activity.error, /^500/);
    s.world.activityStatus = null;
    s.world.clock = at('07:12') + 20_000;
    await s.app.tick();
    assert.equal(s.activity.length, 1); // retried: the state was never sent
    s.world.activityStatus = 410;
    s.world.clock = at('07:18');
    s.world.rideStops.b1 = busStops(3, '07:20');
    await s.app.tick();
    assert.equal(s.store.get(id), null); // alerts off and the activity gone: nothing to follow for
    // With alerts on, the ride stays without its activity.
    const { id: id2 } = await (await s.call('POST', '/api/rides', followed({ activity: { token } }))).json();
    await s.app.tick();
    assert.equal(s.store.get(id2).activity, null);
    assert.equal(s.store.get(id2).alerts, true);
  } finally { await s.close(); }
});

test('a followed ride keeps the rider\'s pick: no switch to an earlier train, no missed alert while catchable', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const legs = [{ tripId: 'b1', label: 'Bus 132', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o2', label: 'Orange', dep: at('07:39'), arr: at('07:56'), picked: true }];
    const { id } = await (await s.call('POST', '/api/rides', followed({ ride: { boardedAt: at('07:10'), legs } }))).json();
    await s.app.tick();
    // o1 (7:33) is catchable and earlier, but o2 was picked.
    assert.deepEqual(s.store.get(id).ride.legs.map(l => [l.tripId, l.picked]), [['b1', undefined], ['o2', true]]);
    // The pick now leaves under the transfer time (7:25 + 5), after the bus gets in: kept.
    s.world.clock = at('07:20');
    s.world.orange2 = '07:27';
    await s.app.tick();
    assert.deepEqual(s.store.get(id).ride.legs.map(l => l.tripId), ['b1', 'o2']);
    assert.deepEqual(s.sent.filter(p => p.kind === 'missed'), []);
  } finally { await s.close(); }
});

test('a followed ride ignores an unpredicted scheduled train among the predicted ones (subway)', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    s.world.orangeGhost = '07:30'; // earlier than o1 (7:33) and catchable (7:25 + 5), but not predicted
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    await s.app.tick();
    assert.deepEqual(s.store.get(id).ride.legs.map(l => l.tripId), ['b1', 'o1']);
  } finally { await s.close(); }
});

test('a followed ride on a subway leg with no predictions: "~" times in its alerts', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.cancelled = true;
    s.world.orangeSchedules = [['s1', '07:20', '07:37'], ['s2', '07:36', '07:53'], ['s3', '07:42', '07:59']];
    const legs = [{ tripId: 'b1', label: 'Bus 132', dep: at('07:10'), arr: at('07:25') }, { tripId: 's1', label: 'Orange', dep: at('07:20'), arr: at('07:37'), every: '6–16' }];
    const { id } = await (await s.call('POST', '/api/rides', followed({ ride: { boardedAt: at('07:10'), legs } }))).json();
    await s.app.tick();
    // s1 leaves before the bus gets in: re-planned onto s2, shown by the headway.
    assert.deepEqual(s.sent.find(p => p.kind === 'missed'), { kind: 'missed', title: 'Missed the 7:20am Orange', body: 'Next: Orange ~7:36am · arrive ~8:03am', tag: `ride:${id}:plan`, renotify: true });
    assert.equal(s.store.get(id).ride.legs[1].every, '6–16');
  } finally { await s.close(); }
});

// Auto-route's network: bus 132 from Main St @ South St to Washington St @ Oak Grove (30 m from
// Oak Grove's platform), the Orange Line Oak Grove → State.
function smallNetwork() {
  const stop = (id, name, lat, lon, parent = null) => ({ type: 'stop', id, attributes: { name, latitude: lat, longitude: lon }, relationships: { parent_station: { data: parent ? { id: parent } : null } } });
  const pattern = (id, route, ids, attrs) => [
    { type: 'route_pattern', id, attributes: { direction_id: 0, ...attrs }, relationships: { route: { data: { id: route } }, representative_trip: { data: { id: `rt-${id}` } } } },
    { type: 'trip', id: `rt-${id}`, relationships: { stops: { data: ids.map(x => ({ id: x })) } } },
  ];
  const pats = [pattern('p132', '132', ['25996', '5991'], { typicality: 1 }), pattern('p132o', '132', ['5991', '15982'], { typicality: 1 }), pattern('pOL', 'Orange', ['70036', '70022'], { canonical: true })];
  const sched = (trip, list) => list.map(([st, t], i) => ({ attributes: { departure_time: iso(t), stop_sequence: i + 1 }, relationships: { trip: { data: { id: trip } }, stop: { data: { id: st } } } }));
  return {
    routes: [{ type: 'route', id: '132', attributes: { type: 3, short_name: '132', direction_destinations: ['Malden', 'Redstone'] } },
      { type: 'route', id: 'Orange', attributes: { type: 1, long_name: 'Orange Line', color: 'ED8B00', direction_destinations: ['Forest Hills', 'Oak Grove'] } }],
    patterns: pats.map(p => p[0]),
    included: [...pats.map(p => p[1]), stop('25996', 'Main St @ South St', 42.45, -71.07), stop('15982', 'Main St @ South St', 42.4501, -71.0701), stop('5991', 'Washington St @ Oak Grove Sta', 42.436927, -71.071292),
      stop('70036', 'Oak Grove', 42.43668, -71.071097, 'place-ogmnl'), stop('70022', 'State', 42.358978, -71.057598, 'place-state')],
    sample: [...sched('s1', [['25996', '12:00'], ['5991', '12:14']]), ...sched('s2', [['70036', '12:20'], ['70022', '12:35']])],
  };
}

test('auto-route: the network is built from 3 MBTA requests a day; plans', async () => {
  const s = await setup();
  try {
    s.world.network = smallNetwork();
    const get = async path => { const r = await s.call('GET', path); return { status: r.status, body: await r.json() }; };
    const plan = await get('/api/plan?from=25996&to=place-state');
    assert.deepEqual(plan.body, {
      from: 'Main St @ South St', to: 'State',
      options: [{
        legs: [
          { route: '132', also: [], direction_id: 0, stop: '25996', alight: '5991', stopName: 'Main St @ South St', alightName: 'Washington St @ Oak Grove Sta', stops: 1 },
          { route: 'Orange', also: [], direction_id: 0, stop: 'place-ogmnl', alight: 'place-state', stopName: 'Oak Grove', alightName: 'State', stops: 1 },
        ],
        transfers: [{ name: 'Washington St @ Oak Grove Sta → Oak Grove', meters: 32, min: 3 }],
        minutes: 14 + 3 + 15, walkBefore: 0, walkAfter: 0,
      }],
    });
    const netCalls = () => s.world.calls.filter(c => ['/routes', '/route_patterns', '/schedules'].includes(c)).length;
    assert.equal(netCalls(), 3);
    // Bad input; the same network all day (no more requests), rebuilt the next.
    assert.equal((await get('/api/plan?from=25996&to=nowhere')).status, 400);
    // Both sides of a street: the side the route needs (15982 isn't served toward Oak Grove).
    assert.deepEqual((await get('/api/plan?from=15982,25996&to=place-state')).body.options[0].legs[0].stop, '25996');
    assert.equal((await get('/api/plan?from=a,b,c,d,25996&to=place-state')).status, 400);
    assert.equal((await get('/api/stops?q=main')).status, 404); // no stop search (the app picks by route)
    assert.equal(netCalls(), 3);
    s.world.clock += 24 * 60 * 60_000;
    s.world.network.sampleFails = true; // distance only, and a failed fetch keeps no one waiting
    assert.equal((await get('/api/plan?from=25996&to=place-state')).status, 200);
    assert.equal(netCalls(), 6);
    // A failed rebuild keeps the old network.
    s.world.clock += 24 * 60 * 60_000;
    s.world.failing = true;
    const kept = await get('/api/plan?from=25996&to=place-state');
    assert.equal(kept.status, 200);
    assert.equal(kept.body.options.length, 1);
  } finally { await s.close(); }
});

test('auto-route: plans from a point (@lat,lon) use the stops within a walk, with the walks', async () => {
  const s = await setup();
  try {
    s.world.network = smallNetwork();
    const get = async path => { const r = await s.call('GET', path); return { status: r.status, body: await r.json() }; };
    // ~40 m from Main St @ South St (25996): its walk counts and comes back.
    const plan = await get('/api/plan?from=@42.4503,-71.0703&to=place-state');
    assert.equal(plan.status, 200);
    assert.equal(plan.body.from, null); // the app names a point
    assert.equal(plan.body.to, 'State');
    assert.deepEqual(plan.body.options.map(o => [o.legs[0].stop, o.walkBefore]), [['25996', 1]]);
    assert.equal((await get('/api/plan?from=@40.7,-74.0&to=place-state')).status, 400); // not near Boston
    assert.equal((await get('/api/plan?from=@abc&to=place-state')).status, 400);
    assert.deepEqual((await get('/api/plan?from=@42.30,-71.30&to=place-state')).body.options, []); // no stop within 800 m
  } finally { await s.close(); }
});

test('auto-route timed from now (now=1): first catchable rows, ranked by arrival, cached 30 s; none or failing: untimed', async () => {
  const s = await setup();
  try {
    s.world.network = smallNetwork();
    const get = async path => { const r = await s.call('GET', path); return { status: r.status, body: await r.json() }; };
    // 07:00: the 132 at 07:10 (scheduled), Orange at 07:33 (live) to State 07:50; walks 5 + 5, slack 1.
    const q = '/api/plan?from=25996&to=place-state&now=1&wb=5&wa=5&slack=1';
    const timed = await get(q);
    assert.equal(timed.body.timed, true);
    const [o] = timed.body.options;
    assert.deepEqual([o.leave, o.arrive], [at('07:04'), at('07:55')]);
    assert.deepEqual(o.deps.map(d => [d.dep, d.source]), [[at('07:10'), 'scheduled'], [at('07:33'), 'live']]);
    // Without the walks and slack: 5, 5 and 1.
    assert.equal((await get('/api/plan?from=25996&to=place-state&now=1')).body.options[0].leave, at('07:04'));
    // The untimed plan is unchanged.
    assert.equal((await get('/api/plan?from=25996&to=place-state')).body.options[0].leave, undefined);
    // Cached 30 s (the phones refresh every 60 s).
    const calls = s.world.calls.length;
    s.world.clock += 20_000;
    await get(q);
    assert.equal(s.world.calls.length, calls);
    // Nothing within 2 hours (20:00: every fake departure has left): the untimed options, with `none`.
    s.world.clock = at('20:00');
    const none = await get(q);
    assert.deepEqual([none.body.none, none.body.options.length, none.body.options[0].leave], [true, 1, undefined]);
    // The MBTA failing: untimed, with `timedError` (not cached).
    s.world.clock += 40_000;
    s.world.failing = true;
    const failed = await get(q);
    assert.deepEqual([failed.status, failed.body.timedError, failed.body.options.length], [200, true, 1]);
  } finally { await s.close(); }
});

test('public answers stop calling the MBTA past their budget (publicBudget 0)', async () => {
  const s = await setup();
  try {
    s.world.network = smallNetwork();
    const pub = await s.serve({ publicBudget: 0 });
    await pub.call('GET', '/api/plan?from=25996&to=place-state'); // builds the network
    const { id } = await (await s.call('POST', '/api/shares', shareBody())).json();
    s.world.calls = [];
    assert.equal((await (await pub.call('GET', `/api/shares/${id}`)).json()).status, 'live');
    const body = { trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null };
    const near = await pub.call('GET', '/api/nearby?lat=42.4385&lon=-71.0711');
    assert.deepEqual([near.status, await near.json()], [503, { error: 'Busy' }]);
    assert.equal((await pub.call('POST', '/api/widget', body)).status, 503);
    const plan = await pub.call('GET', '/api/plan?from=25996&to=place-state&now=1');
    const p = await plan.json();
    assert.deepEqual([plan.status, p.timedError, p.options.length > 0], [200, true, true]);
    assert.deepEqual(s.world.calls.filter(c => ['/predictions', '/schedules', '/vehicles', '/stops'].includes(c)), []);
    // The reminders' reserve is untouched.
    s.world.clock = at('06:50');
    await pub.call('POST', '/api/reminders', reminder());
    await pub.app.tick();
    assert.ok(s.world.calls.includes('/predictions'));
    // Control: the default budgets answer.
    assert.equal((await s.call('POST', '/api/widget', body)).status, 200);
  } finally { await s.close(); }
});

test('the MBTA cache stays within its byte budget (disk and memory)', async () => {
  const s = await setup();
  try {
    const tight = await s.serve({ cacheBytes: 30 }); // each fake document is 25 characters
    const key = r => mbtaCacheKey('/stops', { 'filter[route]': r });
    await tight.call('GET', '/api/mbta/stops?filter[route]=Red');
    await tight.call('GET', '/api/mbta/stops?filter[route]=Blue');
    assert.equal(s.store.cacheGet(key('Red')), null);
    assert.ok(s.store.cacheGet(key('Blue')));
    assert.ok(['Red', 'Blue'].map(r => s.store.cacheGet(key(r))?.text.length ?? 0).reduce((a, b) => a + b) <= 30);
    // Memory: Red was evicted by Blue, so Red again is a new call; with the default budget it is a copy.
    const get = async (c, r) => c.call('GET', `/api/mbta/alerts?filter[route]=${r}`);
    s.world.calls = [];
    for (const r of ['Red', 'Blue', 'Red']) await get(tight, r);
    assert.equal(s.world.calls.filter(c => c === '/alerts').length, 3);
    s.world.calls = [];
    for (const r of ['Green', 'Orange', 'Green']) await get(s, r);
    assert.equal(s.world.calls.filter(c => c === '/alerts').length, 2);
    // A broad static query is refused without an MBTA call.
    s.world.calls = [];
    assert.equal((await s.call('GET', '/api/mbta/stops?fields[stop]=name')).status, 400);
    assert.deepEqual(s.world.calls, []);
  } finally { await s.close(); }
});

test('auto-route timed: on the last leg, so the first leg is the latest that still makes it', async () => {
  const s = await setup();
  try {
    s.world.network = smallNetwork();
    // Two 132s make the 07:33 Orange: 07:10 (at Oak Grove 07:25) and 07:15 (07:28). The later one.
    s.world.bus2 = ['07:15', '07:28'];
    const r = await (await s.call('GET', '/api/plan?from=25996&to=place-state&now=1&wb=5&wa=5&slack=1')).json();
    assert.deepEqual([r.options[0].leave, r.options[0].deps[0].dep], [at('07:09'), at('07:15')]);
  } finally { await s.close(); }
});

test('places: Photon near Boston, stops left out, cached a day; Nominatim when Photon fails or finds nothing', async () => {
  const s = await setup();
  try {
    const get = async q => { const r = await s.call('GET', `/api/places?q=${encodeURIComponent(q)}`); return { status: r.status, body: await r.json() }; };
    const feature = (props, lon, lat) => ({ properties: props, geometry: { coordinates: [lon, lat] } });
    s.world.photon = { features: [
      feature({ name: 'Fenway', osm_key: 'railway', osm_value: 'halt', city: 'Boston' }, -71.1, 42.34),
      feature({ name: 'Fenway Park', osm_key: 'leisure', osm_value: 'stadium', housenumber: '4', street: 'Jersey Street', city: 'Boston' }, -71.097104, 42.346462),
      feature({ name: 'Fenway', osm_key: 'highway', osm_value: 'residential', city: 'Boston' }, -71.1, 42.345),
      feature({ name: 'Fenway', osm_key: 'highway', osm_value: 'primary', city: 'Boston' }, -71.1, 42.346), // the same street again
      feature({ osm_key: 'building', osm_value: 'yes', housenumber: '350', street: 'Washington Street', city: 'Malden' }, -71.07155, 42.43872),
      feature({ name: 'Kenmore @ Fenway', osm_key: 'highway', osm_value: 'bus_stop', city: 'Boston' }, -71.1, 42.35),
    ] };
    const r = await get('  fenway ');
    assert.deepEqual(r.body.places, [
      { name: 'Fenway Park', detail: '4 Jersey Street, Boston', lat: 42.34646, lon: -71.0971 },
      { name: 'Fenway', detail: 'street, Boston', lat: 42.345, lon: -71.1 },
      { name: '350 Washington Street', detail: 'Malden', lat: 42.43872, lon: -71.07155 },
    ]);
    assert.deepEqual(s.world.placeQueries, ['fenway']);
    await get('Fenway'); // cached (any case)
    assert.equal(s.world.calls.filter(c => c === 'photon').length, 1);
    assert.equal((await get('fe')).status, 400);
    // Photon down: Nominatim; again within a second: unavailable (its 1 request a second).
    s.world.photon = 'fail';
    s.world.nominatim = [{ name: 'Massachusetts General Hospital', category: 'amenity', type: 'hospital', lat: '42.362862', lon: '-71.068751', address: { house_number: '55', road: 'Fruit Street', city: 'Boston' } }];
    assert.deepEqual((await get('mgh')).body.places, [{ name: 'Massachusetts General Hospital', detail: '55 Fruit Street, Boston', lat: 42.36286, lon: -71.06875 }]);
    assert.equal((await get('mgh 2')).status, 502);
    // Photon with only stops: Nominatim's street.
    s.world.clock += 2000;
    s.world.photon = { features: [feature({ name: 'Main St @ Grove St', osm_key: 'highway', osm_value: 'bus_stop', city: 'Melrose' }, -71.06, 42.45)] };
    s.world.nominatim = [{ name: 'Main Street', category: 'highway', type: 'primary', lat: '42.45465', lon: '-71.06556', address: { road: 'Main Street', city: 'Melrose' } }];
    assert.deepEqual((await get('600 Main St Melrose')).body.places, [{ name: 'Main Street', detail: 'street, Melrose', lat: 42.45465, lon: -71.06556 }]);
    // Both down: 502, nothing cached.
    s.world.clock += 2000;
    s.world.nominatim = 'fail';
    s.world.photon = 'fail';
    assert.equal((await get('assembly row')).status, 502);
  } finally { await s.close(); }
});

test('auto-route: no network yet and the MBTA failing: 503', async () => {
  const s = await setup();
  try {
    s.world.failing = true;
    assert.equal((await s.call('GET', '/api/plan?from=a&to=b')).status, 503);
  } finally { await s.close(); }
});

test('rides: validation, PUT replaces the legs, DELETE, a dead subscription drops it', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    assert.equal((await s.call('POST', '/api/rides', followed(), 'https://evil.example')).status, 403);
    assert.equal((await s.call('POST', '/api/rides', followed({ subscription: { endpoint: 'http://x' } }))).status, 400);
    assert.equal((await s.call('POST', '/api/rides', followed({ ride: { boardedAt: 1, legs: [] } }))).status, 400);
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    const moved = followed().ride;
    moved.legs[1] = { tripId: 'o2', label: 'Orange', dep: at('07:39'), arr: at('07:56') };
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { ride: moved }, 'https://evil.example')).status, 403);
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { ride: { legs: [] } })).status, 400);
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { ride: moved })).status, 204);
    assert.deepEqual(s.store.get(id).ride.legs.map(l => l.tripId), ['b1', 'o2']);
    assert.equal((await s.call('PUT', '/api/rides/nope', { ride: moved })).status, 404);
    assert.equal((await s.call('DELETE', `/api/rides/${id}`)).status, 204);
    assert.equal((await s.call('DELETE', `/api/rides/${id}`)).status, 404);
    // A reminder's id isn't a ride.
    const rem = await (await s.call('POST', '/api/reminders', reminder({ leaveBy: at('07:30') }))).json();
    assert.equal((await s.call('DELETE', `/api/rides/${rem.id}`)).status, 404);
    // 410 from the push service: dropped.
    const r2 = await (await s.call('POST', '/api/rides', followed({ subscription: subscription(2) }))).json();
    s.world.rideStops.b1 = busStops(1);
    s.world.sendStatus = 410;
    s.world.clock = at('07:22');
    await s.app.tick();
    assert.equal(s.store.get(r2.id), null);
  } finally { await s.close(); }
});

test('rides and reminders: PUT takes the trip saved again with the same legs (a rename, other walks)', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    const rem = await (await s.call('POST', '/api/reminders', reminder({ leaveBy: at('07:30') }))).json();
    const renamed = structuredClone(trip);
    renamed.name = 'Renamed';
    renamed.legs.at(-1).minutes += 5;
    const otherLegs = structuredClone(trip);
    otherLegs.legs.filter(l => l.kind === 'transit').at(-1).alight = 'place-dwnxg';
    for (const path of [`/api/rides/${id}`, `/api/reminders/${rem.id}`]) {
      for (const [b, err] of [
        [{ tripName: 'x'.repeat(101) }, 'tripName is invalid'], [{ tripName: 5 }, 'tripName is invalid'], [{ tripName: '' }, 'tripName is invalid'],
        [{ trip: { name: 'x', legs: [] } }, 'trip is invalid'], [{ trip: otherLegs }, 'trip has other legs'],
      ]) {
        const res = await s.call('PUT', path, b);
        assert.equal(res.status, 400, `${path} ${JSON.stringify(b).slice(0, 40)}`);
        assert.equal((await res.json()).error, err);
      }
      const before = s.store.get(path.split('/').at(-1));
      assert.equal(before.tripName, 'Home to office'); // nothing changed by a refused PUT
      assert.equal((await s.call('PUT', path, { trip: renamed, tripName: 'Renamed' })).status, 204);
      const after = s.store.get(path.split('/').at(-1));
      assert.equal(after.tripName, 'Renamed');
      assert.equal(tripShape(after.trip).walkAfter, tripShape(trip).walkAfter + 5);
      assert.equal(after.nextPollAt, at('07:12'));
    }
    // Still kind-checked: a ride's id isn't a reminder, and the other way around.
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { tripName: 'x' })).status, 404);
    assert.equal((await s.call('PUT', `/api/rides/${rem.id}`, { tripName: 'x' })).status, 404);
  } finally { await s.close(); }
});

// The Orange leg's predictions, as the app asks the proxy for them.
const orangeQuery = () => new URLSearchParams(predictionQuery(tripShape(trip).transit[1]));

test('/api/mbta: fresh copies are shared (with reminders too); stale copies when the MBTA fails', async () => {
  const s = await setup();
  try {
    const res = await s.call('GET', `/api/mbta/predictions?${orangeQuery()}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-data-age'), null);
    assert.equal((await res.json()).data.length, 2);
    assert.deepEqual(s.world.calls, ['/predictions']);
    // Within 10 s: the copy.
    s.world.clock += 9_000;
    assert.equal((await s.call('GET', `/api/mbta/predictions?${orangeQuery()}`)).status, 200);
    assert.equal(s.world.calls.length, 1);
    // Two at once share one call.
    s.world.clock += 2_000;
    let open;
    s.world.gate = new Promise(r => { open = r; });
    const pair = Promise.all([1, 2].map(() => s.call('GET', `/api/mbta/predictions?${orangeQuery()}`)));
    await new Promise(r => setTimeout(r, 50));
    open();
    s.world.gate = null;
    assert.deepEqual((await pair).map(r => r.status), [200, 200]);
    assert.equal(s.world.calls.length, 2);
    // A reminder's poll right after reuses the Orange copy; only the bus leg is fetched.
    s.world.clock += 11_000;
    s.world.calls = [];
    await s.call('GET', `/api/mbta/predictions?${orangeQuery()}`);
    await s.call('POST', '/api/reminders', reminder());
    await s.app.tick();
    assert.equal(s.world.calls.filter(c => c === '/predictions').length, 2); // the app's Orange, the reminder's bus
    // The MBTA fails: the copy, with its age, up to 2 min; then 502.
    s.world.failing = true;
    s.world.clock += 60_000;
    const old = await s.call('GET', `/api/mbta/predictions?${orangeQuery()}`);
    assert.equal(old.status, 200);
    assert.equal(old.headers.get('x-data-age'), '60');
    assert.equal((await old.json()).data.length, 2);
    s.world.clock += 61_000;
    assert.equal((await s.call('GET', `/api/mbta/predictions?${orangeQuery()}`)).status, 502);
    // A 429 from the MBTA (the server's key is over its limit) also gets the copy.
    s.world.failing = 429;
    s.world.clock -= 61_000;
    assert.equal((await s.call('GET', `/api/mbta/predictions?${orangeQuery()}`)).headers.get('x-data-age'), '60');
  } finally { await s.close(); }
});

test('/api/mbta: static copies survive a restart and are revalidated daily', async () => {
  const s = await setup();
  try {
    s.world.lastModified = 'Mon, 05 Oct 2026 13:58:22 GMT';
    const q = 'filter[type]=0,1,3&fields[route]=short_name';
    const first = await (await s.call('GET', `/api/mbta/routes?${q}`, null, null, { 'accept-encoding': 'gzip' })).json();
    assert.deepEqual(first.data, []);
    const restarted = await s.serve();
    s.world.clock += 23 * 60 * 60_000;
    assert.equal((await restarted.call('GET', `/api/mbta/routes?${q}`)).status, 200);
    assert.deepEqual(s.world.calls, ['/routes']);
    // A day later: revalidated (304), the copy kept; the MBTA down: the copy, however old.
    s.world.clock += 2 * 60 * 60_000;
    assert.deepEqual(await (await restarted.call('GET', `/api/mbta/routes?${q}`)).json(), first);
    assert.deepEqual(s.world.calls, ['/routes', '/routes']);
    s.world.clock += 30 * 24 * 60 * 60_000;
    s.world.failing = true;
    const res = await restarted.call('GET', `/api/mbta/routes?${q}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-data-age'), String(30 * 24 * 60 * 60));
  } finally { await s.close(); }
});

test('/api/mbta/vehicles (boarding from location): proxied, cached for 5 s', async () => {
  const s = await setup();
  try {
    const path = '/api/mbta/vehicles?filter[route]=Orange&filter[direction_id]=0&fields[vehicle]=latitude,longitude,updated_at,current_status';
    assert.equal((await s.call('GET', path)).status, 200);
    assert.equal((await s.call('GET', path)).status, 200);
    assert.deepEqual(s.world.calls, ['/vehicles']);
  } finally {
    await s.close();
  }
});

test('/api/mbta/route_patterns with shapes (the route map): proxied, kept as static', async () => {
  const s = await setup();
  try {
    const path = `/api/mbta/route_patterns?${new URLSearchParams(shapesQuery('132', 1))}`;
    assert.equal((await s.call('GET', path)).status, 200);
    assert.equal((await s.call('GET', path)).status, 200);
    assert.deepEqual(s.world.calls, ['/route_patterns']);
  } finally {
    await s.close();
  }
});

test('/api/mbta: allowlist, same origin, per-IP limit, budget guard, kill switch, MBTA 4xx', async () => {
  const s = await setup();
  try {
    const status = async (path, headers = {}, origin = null, c = s.call) => (await c('GET', path, null, origin, headers)).status;
    assert.equal(await status('/api/mbta/facilities?filter[route]=Red'), 400);
    assert.equal(await status('/api/mbta/stops?filter[id]=x'), 400);
    assert.equal(await status('/api/mbta/stops?filter[route]=Red&api_key=k'), 400);
    assert.equal(await status('/api/mbta/stops?filter[route]=Red', { 'sec-fetch-site': 'cross-site' }), 403);
    assert.equal(await status('/api/mbta/stops?filter[route]=Red', {}, 'https://evil.example'), 403);
    assert.equal(await status('/api/mbta/stops?filter[route]=Red', { 'sec-fetch-site': 'same-origin' }), 200);
    assert.deepEqual(s.world.calls, ['/stops']);
    // An MBTA 400 is passed through, not cached.
    s.world.failing = 400;
    assert.equal(await status('/api/mbta/stops?filter[route]=Nope'), 400);
    s.world.failing = false;
    // 120 a minute per IP.
    const ip = { 'x-forwarded-for': '10.0.0.1' };
    for (let i = 0; i < 120; i++) assert.equal(await status('/api/mbta/stops?filter[route]=Red', ip), 200);
    const over = await s.call('GET', '/api/mbta/stops?filter[route]=Red', null, null, ip);
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers.get('retry-after')) > 0);
    s.world.clock += 60_000;
    assert.equal(await status('/api/mbta/stops?filter[route]=Red', ip), 200);
    // Past the budget: misses refused (503), copies still served.
    const tight = await s.serve({ mbtaBudget: 1 });
    assert.equal(await status('/api/mbta/stops?filter[route]=Red', {}, null, tight.call), 200); // on disk
    assert.equal(await status(`/api/mbta/predictions?${orangeQuery()}`, {}, null, tight.call), 200); // its one call
    assert.equal(await status('/api/mbta/alerts?filter[route]=Red', {}, null, tight.call), 503);
    const off = await s.serve({ proxy: false });
    assert.equal(await status('/api/mbta/stops?filter[route]=Red', {}, null, off.call), 503);
  } finally { await s.close(); }
});

test('pending notifications: this phone\'s reminders and rides with their next push, the sent log (24 h, 50), clear', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id: remId } = await (await s.call('POST', '/api/reminders', reminder())).json();
    await s.call('POST', '/api/reminders', reminder({ subscription: subscription(2) })); // another phone
    assert.equal((await s.call('POST', '/api/pending', { subscription: subscription() }, 'https://evil.example')).status, 403);
    assert.equal((await s.call('POST', '/api/pending', { subscription: { endpoint: 'http://x' } })).status, 400);
    const pending = async (n = 1) => (await s.call('POST', '/api/pending', { subscription: subscription(n) })).json();
    let p = await pending();
    assert.equal(p.entries.length, 1);
    assert.deepEqual(p.entries[0], { id: remId, kind: 'reminder', tripName: 'Home to office', createdAt: at('06:50'), lastCheckAt: null,
      next: { kind: 'headsUp', at: at('06:54'), text: 'Leave in 10 min' }, key: 'o1', leaveBy: at('07:04'), headsUps: [10, 5], route: '132' });
    assert.ok(!JSON.stringify(p).includes('"keys"')); // never the subscription's keys
    assert.deepEqual(p.log, []);
    // The heads-up is logged (one, polled late), and the next push becomes Leave now.
    s.world.clock = at('06:59');
    await s.app.tick();
    p = await pending();
    assert.deepEqual(p.log.map(l => [l.at, l.ref, l.kind, l.tripName, l.title, l.ok]), [[at('06:59'), remId, 'headsUp', 'Home to office', 'Leave in 5 min · Home to office', true]]);
    assert.equal(p.entries[0].lastCheckAt, at('06:59'));
    assert.deepEqual(p.entries[0].next, { kind: 'leave', at: at('07:04'), text: 'Leave now' });
    // A test push, and a failed one (410): logged, newest first.
    await s.call('POST', '/api/test-push', { subscription: subscription() });
    s.world.clock += 10_000;
    await s.app.tick();
    await s.call('POST', '/api/test-push', { subscription: subscription() });
    s.world.clock += 10_000;
    s.world.sendStatus = 410;
    await s.app.tick();
    s.world.sendStatus = null;
    p = await pending();
    assert.deepEqual(p.log.map(l => [l.ref, l.ok, l.error ?? null]), [['test', false, '410 gone'], ['test', true, null], [remId, true, null]]);
    // A followed ride: its next push (the heads-up, waiting on the stops left), its phase.
    s.world.clock = at('07:12');
    const { id: rideId } = await (await s.call('POST', '/api/rides', followed())).json();
    p = await pending();
    const ride = p.entries.find(e => e.id === rideId);
    assert.equal(ride.kind, 'ride');
    assert.equal(ride.phase, 'riding');
    assert.deepEqual(ride.next, { kind: 'headsUp', at: null, text: '3 stops to your stop · Bus 132' });
    assert.deepEqual(ride.ride.legs.map(l => l.tripId), ['b1', 'o1']);
    assert.equal((await pending(2)).entries.length, 1); // the other phone's own
    // Clear: this phone's entries go, the log stays; the other phone's stay.
    assert.deepEqual(await (await s.call('POST', '/api/pending/clear', { subscription: subscription() })).json(), { deleted: 2 });
    p = await pending();
    assert.deepEqual(p.entries, []);
    assert.equal(p.log.length, 3);
    assert.equal((await pending(2)).entries.length, 1);
    // 24 h later the log is gone (pruned on the next push); a phone keeps its newest 50.
    s.world.clock = at('07:12') + 24 * 60 * 60_000 + 60_000;
    for (let i = 0; i < 52; i++) {
      await s.call('POST', '/api/test-push', { subscription: subscription() });
      s.world.clock += 10_000;
      await s.app.tick();
    }
    p = await pending();
    assert.equal(p.log.length, 50);
    assert.ok(p.log.every(l => l.ref === 'test' && l.at > at('07:12') + 24 * 60 * 60_000));
  } finally { await s.close(); }
});

// The iOS app's leave card (Phase 3a): leave by 7:04, last chance 7:05, bus at 7:10.
const START = 'ef'.repeat(40);
const CARD = 'cd'.repeat(40);
const apnsSub = { endpoint: `apns:${'1'.repeat(64)}` };
const leaveReminder = (extra = {}) => reminder({ subscription: apnsSub, startToken: START, ...extra });

test('apnsActivityPush: a start carries the attributes, the alert, and asks for the card\'s token', () => {
  const nowMs = at('06:54');
  const state = { title: 'Leave in', until: at('07:04') / 1000 };
  assert.deepEqual(apnsActivityPush({ event: 'start', state, nowMs, attributes: { tripName: 'Home', reminderId: 'r1' }, alert: { title: 'T', body: 'B' } }), {
    headers: { 'apns-push-type': 'liveactivity', 'apns-priority': '10' },
    body: { aps: {
      timestamp: nowMs / 1000, event: 'start', 'content-state': state, 'attributes-type': 'RideAttributes', attributes: { tripName: 'Home', reminderId: 'r1' },
      'input-push-token': 1, alert: { title: 'T', body: 'B', sound: 'default' }, 'stale-date': at('07:06') / 1000,
    } },
  });
  // The quiet start (the bell set an hour+ ahead): the alert without a sound; no countdown, no stale date.
  const quiet = apnsActivityPush({ event: 'start', state: { title: 'Leave at 7:04am', until: 0 }, nowMs, attributes: { tripName: 'Home', reminderId: 'r1' }, alert: { title: 'T', body: 'B' }, quiet: true });
  assert.deepEqual([quiet.body.aps.alert, quiet.body.aps['stale-date'], quiet.headers['apns-priority']], [{ title: 'T', body: 'B' }, undefined, '10']);
});

test('leave card: started quietly when the bell is set, then heads-ups alert on the card, asks at departure', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:44') + 30_000; // the bus's schedules are refetched at 7:00 (15 min old)
    assert.equal((await s.call('POST', '/api/reminders', leaveReminder({ startToken: 'nope' }))).status, 400);
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.app.tick();
    assert.deepEqual(s.sent, []);
    assert.deepEqual(s.activity.map(a => [a.token, a.event, a.attributesType, a.attributes, a.alert, a.sound, a.state.title, a.state.next, a.priority]), [
      [START, 'start', 'RideAttributes', { tripName: 'Home to office', reminderId: id }, 'Leave in 19 min · Home to office', null, 'Leave in', 'Leave by 7:04am · arrive 8:00am', '10']]);
    // The card's token, from the app's native code (no Origin).
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { activity: { token: 'xyz' } })).status, 400);
    assert.equal((await s.call('PUT', '/api/reminders/nope', { activity: { token: CARD } })).status, 404);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } })).status, 204);
    let view = (await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json()).entries[0];
    assert.deepEqual(view.activity, { sent: 1, title: 'Leave in', error: null, token: true });
    // The 10- and 5-min heads-ups: alerts on the card, no notifications.
    s.world.clock = at('06:54');
    await s.app.tick();
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.deepEqual(s.sent, []);
    assert.deepEqual(s.activity.slice(1).map(a => [a.token, a.event, a.alert, a.sound, a.priority]), [
      [CARD, 'update', 'Leave in 10 min · Home to office', 'default', '10'], [CARD, 'update', 'Leave in 5 min · Home to office', 'default', '10']]);
    // The bus is 3 min later: amber, with an alert.
    s.world.bus = '07:13';
    s.world.clock = at('07:00');
    await s.app.tick();
    const moved = s.activity.at(-1);
    assert.deepEqual([moved.alert, moved.state.warn, moved.state.next], ['Leave in 7 min · Home to office', true, 'Leave by 7:07am (was 7:04am)']);
    // "<1 minute": a quiet update.
    s.world.clock = at('07:06');
    await s.app.tick();
    assert.deepEqual([s.activity.at(-1).state.soon, s.activity.at(-1).alert, s.activity.at(-1).priority], [true, undefined, '5']);
    s.world.clock = at('07:07');
    await s.app.tick();
    assert.deepEqual([s.activity.at(-1).state.title, s.activity.at(-1).alert, s.activity.at(-1).state.next], ['Leave now · departs in', 'Leave now · Home to office', 'Arrive 8:00am']);
    assert.ok(s.store.get(id), 'kept past the leave-by');
    view = (await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json()).entries[0];
    assert.deepEqual(view.next, { kind: 'board', at: at('07:13'), text: 'Did you get on?' });
    s.world.clock = at('07:09');
    await s.app.tick();
    assert.deepEqual([s.activity.at(-1).state.title, s.activity.at(-1).priority], ['Departs in', '10']);
    // At the departure: the question as a push (Yes / Missed it), the card shows it quietly.
    s.world.clock = at('07:13');
    await s.app.tick();
    const q = s.activity.at(-1);
    assert.deepEqual([q.event, q.state.phase, q.state.title, q.state.sub, q.alert, q.priority], ['update', 'ask', 'Did you get on?', '132 toward Malden left at 7:13am', undefined, '5']);
    assert.deepEqual(s.sent, [{ kind: 'board', title: 'Did you get on the 7:13am 132?', body: 'Home to office · tap to answer', tag: 'o1', apns: apnsSub.endpoint, level: 'time-sensitive' }]);
    const board = s.raw.at(-1).body;
    assert.deepEqual([board.aps.category, board.reminderId], ['board', id]);
    view = (await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json()).entries[0];
    assert.deepEqual(view.next, { kind: 'end', at: at('07:43'), text: 'Question closes' });
    // Unanswered after 30 min: the card ends, the reminder is gone.
    s.world.clock = at('07:43');
    await s.app.tick();
    assert.deepEqual([s.activity.at(-1).event, s.activity.at(-1).state.phase, s.activity.at(-1).dismissAt], ['end', 'ask', at('07:43') / 1000]);
    assert.equal(s.store.get(id), null);
    assert.equal(s.sent.length, 1);
    // The phone's push log lists the card's alerts.
    const log = (await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json()).log;
    assert.ok(log.some(l => l.title === 'Live Activity: Leave in 10 min · Home to office' && l.ok));
  } finally { await s.close(); }
});

test('a late bell (past the leave-by): accepted until the departure; a quiet "Departs in" card, no "Leave now", the question at the departure', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:06'); // leave by 7:04, bus at 7:10
    assert.equal((await s.call('POST', '/api/reminders', leaveReminder())).status, 400); // no `dep`
    assert.equal((await s.call('POST', '/api/reminders', leaveReminder({ dep: at('07:05') }))).status, 400); // gone
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder({ dep: at('07:10') }))).json();
    assert.equal(s.store.get(id).late, true);
    await s.app.tick();
    assert.deepEqual(s.sent, []); // no "Leave now"
    assert.deepEqual(s.activity.map(a => [a.event, a.alert, a.sound, a.state.phase, a.state.head, a.state.headTime]),
      [['start', 'Departs in 4 min · Home to office', null, 'departs', 'Departs in', '7:10am']]);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } })).status, 204);
    // Later changes go to the card's own token, quietly ("<1 min" in the last 80 s).
    s.world.clock = at('07:08') + 45_000;
    await s.app.tick();
    assert.deepEqual([s.activity.at(-1).token, s.activity.at(-1).state.phase, s.activity.at(-1).alert], [CARD, 'departs', undefined]);
    assert.deepEqual(s.sent, []);
    // At the departure: the question.
    s.world.clock = at('07:10');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => p.kind), ['board']);
    assert.equal(s.activity.at(-1).state.phase, 'ask');
  } finally { await s.close(); }
});

test('a late bell without a start token, or in the departure\'s last 80 s: no card, only the question', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:06');
    await s.call('POST', '/api/reminders', reminder({ dep: at('07:10') }));
    s.world.clock = at('07:08') + 50_000; // 70 s before the bus
    await s.call('POST', '/api/reminders', leaveReminder({ key: 'o1', dep: at('07:10') }));
    await s.app.tick();
    assert.deepEqual([s.sent, s.activity], [[], []]);
    s.world.clock = at('07:10');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => p.kind), ['board', 'board']);
    assert.deepEqual(s.activity, []);
  } finally { await s.close(); }
});

test('leave card: set within 10 min starts at once, quietly; no start token or a card without its token: notifications', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:57');
    await s.call('POST', '/api/reminders', leaveReminder());
    await s.app.tick();
    assert.deepEqual(s.activity.map(a => [a.event, a.alert, a.sound]), [['start', 'Leave in 7 min · Home to office', null]]);
    assert.deepEqual(s.sent, []);
    // No update token yet: the 5-min heads-up and Leave now as notifications.
    s.world.clock = at('06:59');
    await s.app.tick();
    s.world.clock = at('07:04');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 5 min · Home to office', 'Leave now · Home to office']);
    assert.equal(s.activity.length, 1);
    assert.equal(s.store.all().length, 1); // kept for the boarding question
    await s.call('DELETE', `/api/reminders/${s.store.all()[0].id}`);
    // Without a start token: as before.
    s.world.clock = at('06:50');
    await s.call('POST', '/api/reminders', reminder({ subscription: apnsSub }));
    s.world.clock = at('06:54');
    await s.app.tick();
    assert.equal(s.activity.length, 1);
    assert.equal(s.sent.at(-1).title, 'Leave in 10 min · Home to office');
  } finally { await s.close(); }
});

test('leave card: set an hour+ ahead: a quiet "Leave at" start, quiet moved update, the 60-min heads-up switches it, the 10-min heads-up alerts', async () => {
  const s = await setup();
  try {
    s.world.clock = at('05:30');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.app.tick();
    assert.deepEqual(s.sent, []);
    const start = s.activity[0];
    assert.deepEqual([start.event, start.priority, start.alert, start.sound], ['start', '10', 'Leave at 7:04am · Home to office', null]);
    assert.deepEqual([start.state.phase, start.state.title, start.state.until, start.state.island, start.state.next, start.state.warn],
      ['early', 'Leave at 7:04am', 0, 'Leave 7:04am', 'Arrive 8:00am', false]);
    const log = (await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json()).log;
    assert.ok(log.some(l => l.title === 'Live Activity: Leave at 7:04am · Home to office' && l.ok));
    await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } });
    // The bus is 3 min later, over an hour ahead: a quiet update, amber with "(was …)".
    s.world.bus = '07:13';
    s.world.clock = at('05:50');
    await s.app.tick();
    const moved = s.activity.at(-1);
    assert.deepEqual([moved.token, moved.event, moved.alert, moved.priority], [CARD, 'update', undefined, '5']);
    assert.deepEqual([moved.state.title, moved.state.warn, moved.state.island, moved.state.next], ['Leave at 7:07am', true, 'Leave 7:07am', 'Moved (was 7:04am) · arrive 8:00am']);
    assert.deepEqual(s.sent, []);
    // The next check lands on the 60-min mark: the card switches to the countdown with the
    // 60-min heads-up's alert.
    s.world.clock = at('06:06') + 30_000;
    await s.app.tick();
    assert.equal(s.store.get(id).nextPollAt, at('06:07'));
    s.world.clock = at('06:07');
    await s.app.tick();
    const switched = s.activity.at(-1);
    assert.deepEqual([switched.event, switched.alert, switched.priority], ['update', 'Leave in 60 min · Home to office', '10']);
    assert.deepEqual([switched.state.phase, switched.state.title, switched.state.until, switched.state.next, switched.state.warn],
      ['leave', 'Leave in', at('07:07') / 1000, 'Leave by 7:07am · arrive 8:00am', false]); // a heads-up ends "(was …)"
    // The 10-min heads-up still alerts, on the card.
    s.world.clock = at('06:57');
    await s.app.tick();
    assert.deepEqual([s.activity.at(-1).token, s.activity.at(-1).event, s.activity.at(-1).alert, s.activity.at(-1).priority], [CARD, 'update', 'Leave in 10 min · Home to office', '10']);
    assert.deepEqual(s.sent, []);
  } finally { await s.close(); }
});

test('leave card: no card token after a quiet start: early moves send no notification, heads-ups do', async () => {
  const s = await setup();
  try {
    s.world.clock = at('05:30');
    await s.call('POST', '/api/reminders', leaveReminder());
    await s.app.tick();
    assert.equal(s.activity.length, 1);
    s.world.bus = '07:13';
    s.world.clock = at('05:50');
    await s.app.tick();
    assert.deepEqual(s.sent, []);
    s.world.clock = at('06:57');
    await s.app.tick();
    assert.equal(s.sent.at(-1).title, 'Leave in 10 min · Home to office');
  } finally { await s.close(); }
});

test('leave card: a failed start falls back to the notification (not retried); a dead start token is dropped', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    s.world.activityStatus = 500;
    s.world.clock = at('06:54');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 10 min · Home to office']);
    assert.equal(s.store.get(id).card.tried, true);
    s.world.activityStatus = null;
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.equal(s.sent.at(-1).title, 'Leave in 5 min · Home to office');
    assert.deepEqual(s.activity, []);
    assert.equal((await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json()).entries[0].activity, undefined);
    s.world.clock = at('06:50');
    const { id: id2 } = await (await s.call('POST', '/api/reminders', leaveReminder({ key: 'o1' }))).json();
    s.world.activityStatus = 410;
    s.world.clock = at('06:54');
    await s.app.tick();
    assert.equal(s.store.get(id2).startToken, undefined);
    assert.equal(s.store.get(id2).card, undefined);
  } finally { await s.close(); }
});

test('leave card: a dead card token at the 5-min heads-up: the notification, then notifications', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    s.world.clock = at('06:54');
    await s.app.tick();
    await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } });
    s.world.activityStatus = 410;
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 5 min · Home to office']);
    assert.equal(s.store.get(id).card.token, null);
    s.world.activityStatus = null;
    s.world.clock = at('07:04');
    await s.app.tick();
    assert.equal(s.sent.at(-1).title, 'Leave now · Home to office');
    assert.equal(s.activity.length, 1); // the start only
  } finally { await s.close(); }
});

test('bell, then "Leaving now": quiet until the departure, asked there only if the at-stop time missed it', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id: ok } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    const { id: late } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.call('PUT', `/api/reminders/${late}`, { activity: { token: CARD } });
    assert.equal((await s.call('PUT', `/api/reminders/${ok}`, { started: {} })).status, 400);
    assert.equal((await s.call('PUT', `/api/reminders/${ok}`, { started: { atStop: at('07:08') } })).status, 204);
    assert.equal((await s.call('PUT', `/api/reminders/${late}`, { started: { atStop: at('07:12') } })).status, 204);
    for (const t of ['06:50', '06:54', '06:59', '07:04', '07:09']) {
      s.world.clock = at(t);
      await s.app.tick();
    }
    assert.deepEqual([s.sent, s.activity], [[], []]); // no heads-ups, no card start, no Leave now
    const view = (await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json()).entries;
    assert.deepEqual(view.map(e => e.next.kind), ['board', 'board']);
    s.world.clock = at('07:10') + 10_000;
    await s.app.tick();
    assert.equal(s.store.get(ok), null); // reached: the app boards
    assert.deepEqual(s.sent.map(p => [p.kind, p.title]), [['board', 'Did you get on the 7:10am 132?']]);
    assert.deepEqual(s.activity.map(a => [a.token, a.event, a.state.phase]), [[CARD, 'update', 'ask']]);
    // Answered in the app: deleted, the card ends.
    assert.equal((await s.call('DELETE', `/api/reminders/${late}`)).status, 204);
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(s.activity.at(-1).event, 'end');
  } finally { await s.close(); }
});

test('leave card: cancelled shows "Ride cancelled" then ends 2 min later; bell off ends it at once; a trip start keeps it', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:40');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } });
    s.world.cancelled = true;
    for (let i = 0; i < 3; i++) {
      s.world.clock = s.store.get(id)?.nextPollAt ?? s.world.clock;
      await s.app.tick();
    }
    assert.deepEqual(s.activity.map(a => [a.event, a.state.title, a.alert, a.dismissAt]), [
      ['update', 'Ride cancelled', 'Ride cancelled · Home to office', null], ['end', 'Ride cancelled', undefined, s.world.clock / 1000 + 120]]);
    assert.deepEqual(s.sent, []);
    assert.equal(s.store.get(id), null);
    s.world.cancelled = false;
    s.activity.length = 0;
    // Bell off: ended at once.
    const { id: a } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.call('PUT', `/api/reminders/${a}`, { activity: { token: CARD } });
    assert.equal((await s.call('DELETE', `/api/reminders/${a}`)).status, 204);
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(s.activity.map(x => [x.event, x.dismissAt]), [['end', s.world.clock / 1000]]);
    // A trip start (the app keeps the walk card): no push.
    const { id: b } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.call('PUT', `/api/reminders/${b}`, { activity: { token: CARD } });
    assert.equal((await s.call('DELETE', `/api/reminders/${b}?reason=started`)).status, 204);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(s.activity.length, 1);
    // "Clear all pending": ended too.
    const { id: c } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.call('PUT', `/api/reminders/${c}`, { activity: { token: CARD }, startToken: 'aa'.repeat(32) });
    assert.equal(s.store.get(c).startToken, 'aa'.repeat(32));
    await s.call('POST', '/api/pending/clear', { subscription: apnsSub });
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(s.activity.map(x => x.event), ['end', 'end']);
    // Not for a ride.
    const { id: r } = await (await s.call('POST', '/api/rides', { ...followed(), subscription: apnsSub })).json();
    assert.equal((await s.call('PUT', `/api/reminders/${r}`, { activity: { token: CARD } })).status, 404);
  } finally { await s.close(); }
});

test('the MBTA key goes in the x-api-key header, never the URL', async () => {
  const s = await setup();
  try {
    const { call } = await s.serve({ apiKey: 'secret-key' });
    assert.equal((await call('GET', '/api/mbta/stops?filter[route]=Red')).status, 200);
    assert.ok(s.world.requests.length > 0);
    for (const r of s.world.requests) {
      assert.equal(r.headers['x-api-key'], 'secret-key');
      assert.ok(!r.url.includes('secret-key') && !r.url.includes('api_key'), r.url);
    }
  } finally { await s.close(); }
});

test('GET /api/config serves the RUM IDs that are set, null otherwise', async () => {
  const s = await setup();
  try {
    assert.deepEqual(await (await s.call('GET', '/api/config')).json(), { rum: { web: null, ios: null }, env: null });
    const web = { applicationId: 'app', clientToken: 'pub' };
    const { call } = await s.serve({ rum: { web, ios: null }, env: 'staging' });
    assert.deepEqual(await (await call('GET', '/api/config')).json(), { rum: { web, ios: null }, env: 'staging' });
  } finally { await s.close(); }
});

test('an oversized trip is refused before any MBTA call', async () => {
  const s = await setup();
  try {
    const big = { ...trip, legs: Array.from({ length: 30 }, () => trip.legs.filter(l => l.kind === 'transit')).flat() };
    assert.equal((await s.call('POST', '/api/reminders', reminder({ trip: big }))).status, 400);
    assert.equal((await s.call('POST', '/api/widget', { trips: [{ ...big, id: 'big' }], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null })).status, 400);
    assert.equal((await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }, { trips: [{ tripRef: 'home', tripName: 'x', trip: big, autoBell: { days: [3], arriveBy: '08:10' } }] }))).status, 400);
    assert.equal((await s.call('POST', '/api/shares', shareBody({ trip: { ...big, id: 'home' } }))).status, 400);
    await s.app.tick();
    assert.deepEqual(s.world.calls, []);
  } finally { await s.close(); }
});

test('the server\'s own MBTA calls stop at the per-minute limit; the check retries in 20 s', async () => {
  const s = await setup();
  try {
    const tight = await s.serve({ mbtaLimit: 2 });
    s.world.clock = at('06:50');
    assert.equal((await tight.call('POST', '/api/reminders', reminder())).status, 201);
    await tight.app.tick();
    assert.deepEqual(s.world.calls, ['/predictions', '/predictions']); // the schedules were refused
    assert.equal(s.store.all()[0].nextPollAt, at('06:50') + 20_000);
    s.world.clock += 60_000;
    await s.app.tick(); // the default limit checks it normally
    assert.ok(s.world.calls.includes('/schedules'));
  } finally { await s.close(); }
});

// ---------- auto-bell ----------

// 2026-09-30 is a Wednesday (3). Bus b1 7:10 → Orange o1 7:33, arriving 8:00 (10-min walk), leave
// by 7:04; bus b2 7:20 → o2 7:40, arriving 8:06, leave by 7:14.
const autoBells = (autoBell, extra = {}) => ({ subscription: subscription(), stopSlackMinutes: 1, trips: [{ tripRef: 'home', tripName: 'Home to office', trip, autoBell }], ...extra });
const withB2 = s => { s.world.orange2 = '07:40'; s.world.bus2 = ['07:20', '07:35']; };
const autoRems = s => s.store.forEndpoint(subscription().endpoint).filter(e => e.auto);
const autoRow = s => s.store.autoBellsFor(subscription().endpoint)[0];

test('auto-bell: looked up 4 h before the target, belled 1 h before its leave-by; the app reads it from /bells', async () => {
  const s = await setup();
  try {
    s.world.clock = at('03:30');
    withB2(s);
    const put = await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    assert.equal(put.status, 200);
    assert.deepEqual((await put.json()).next, [{ tripRef: 'home', at: at('04:10') }]);
    await s.app.tick();
    assert.deepEqual(s.store.forEndpoint(subscription().endpoint), []);
    // The lookup: nothing sent; the bell set an hour before b2's 7:14 leave-by.
    s.world.clock = at('04:10');
    await s.app.tick();
    assert.deepEqual(s.store.forEndpoint(subscription().endpoint), []);
    assert.equal(autoRow(s).pending.leaveBy, at('07:14'));
    assert.equal(autoRow(s).pending.date, '2026-09-30');
    assert.equal(autoRow(s).nextAt, at('06:14'));
    s.world.clock = at('06:13');
    await s.app.tick();
    assert.equal(autoRems(s).length, 0);
    s.world.clock = at('06:14');
    await s.app.tick();
    const [rem] = s.store.forEndpoint(subscription().endpoint);
    assert.deepEqual(rem.auto.legs.map(l => l.tripId), ['b2', 'o2']); // 8:06: the later one still makes 8:10
    // The 60-min heads-up goes out on the first poll, in the same tick.
    assert.deepEqual(rem.headsUps, [10, 5]);
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 60 min · Home to office']);
    assert.equal(autoRow(s).pending, null);
    const { bells } = await (await s.call('POST', '/api/bells', { subscription: subscription() })).json();
    assert.deepEqual(bells.map(b => [b.id, b.tripRef, b.tripName, b.key, b.leaveBy]), [[rem.id, 'home', 'Home to office', rem.key, rem.leaveBy]]);
    // Sent again unchanged (the app's daily resend): the day stays done.
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    s.world.clock = at('06:15');
    await s.app.tick();
    assert.equal(autoRems(s).length, 1);
    // Next Wednesday's lookup.
    assert.equal(autoRow(s).nextAt, at('04:10') + 7 * 24 * 3600_000);
    // A bell from before trip ids (`auto.index`): listed without a tripRef (the app deletes it).
    s.store.update({ ...s.store.get(rem.id), auto: { index: 0, dep: rem.auto.dep, legs: rem.auto.legs } });
    const old = (await (await s.call('POST', '/api/bells', { subscription: subscription() })).json()).bells;
    assert.equal(old[0].tripRef, null);
  } finally { await s.close(); }
});

test('auto-bell: the ride is picked again at the bell; saved late, looked up at once; past its bell time, belled at once', async () => {
  const s = await setup();
  try {
    s.world.clock = at('04:10');
    withB2(s);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    await s.app.tick();
    assert.equal(autoRow(s).nextAt, at('06:14'));
    // b2 is gone by the bell: b1 (leave by 7:04, under an hour now) is belled.
    s.world.orange2 = null;
    s.world.bus2 = null;
    s.world.clock = at('06:14');
    await s.app.tick();
    const [rem] = autoRems(s);
    assert.deepEqual(rem.auto.legs.map(l => l.tripId), ['b1', 'o1']);
    assert.deepEqual(s.sent.map(p => p.title), ['Leave in 50 min · Home to office']);
  } finally { await s.close(); }

  const t = await setup();
  try {
    // Saved after the lookup time: looked up at once.
    t.world.clock = at('05:00');
    withB2(t);
    const put = await t.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    assert.deepEqual((await put.json()).next, [{ tripRef: 'home', at: at('05:00') }]);
    await t.app.tick();
    assert.equal(autoRems(t).length, 0);
    assert.equal(autoRow(t).nextAt, at('06:14'));
  } finally { await t.close(); }

  const u = await setup();
  try {
    // Saved after the bell time: one fetch, belled in the same tick.
    u.world.clock = at('06:30');
    withB2(u);
    await u.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    const before = u.world.calls.filter(c => c === '/predictions').length;
    await u.app.tick();
    assert.equal(autoRems(u).length, 1);
    assert.equal(u.world.calls.filter(c => c === '/predictions').length - before, 2); // one per leg
    assert.equal(autoRow(u).lastDate, '2026-09-30');
  } finally { await u.close(); }
});

test('auto-bell: the lookup failing is tried again; still failing 2 h before the target, picked and belled in one step', async () => {
  const s = await setup();
  try {
    s.world.clock = at('04:10');
    withB2(s);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    s.world.failing = true;
    await s.app.tick();
    assert.deepEqual(autoRow(s).pending, { date: '2026-09-30', failed: 1 });
    assert.equal(autoRow(s).nextAt, at('04:10') + 20_000);
    assert.equal(autoRems(s).length, 0);
    // Backing off: 40 s after the second failure; the count survives the app's resend.
    s.world.clock = at('04:10') + 20_000;
    await s.app.tick();
    assert.deepEqual(autoRow(s).pending, { date: '2026-09-30', failed: 2 });
    assert.equal(autoRow(s).nextAt, at('04:10') + 60_000);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    assert.equal(autoRow(s).pending.failed, 2);
    assert.equal(autoRow(s).nextAt, at('04:10') + 20_000); // due now: the lookup runs at once
    // Back before 6:10: an ordinary lookup.
    s.world.failing = false;
    s.world.clock = at('05:00');
    await s.app.tick();
    assert.equal(autoRow(s).pending.leaveBy, at('07:14'));
    assert.equal(autoRems(s).length, 0);
  } finally { await s.close(); }

  const t = await setup();
  try {
    t.world.clock = at('04:10');
    withB2(t);
    await t.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    t.world.failing = true;
    await t.app.tick();
    t.world.clock = at('06:10');
    await t.app.tick();
    assert.equal(autoRems(t).length, 0);
    assert.equal(autoRow(t).nextAt, at('06:10') + 20_000);
    t.world.failing = false;
    t.world.clock = at('06:11');
    await t.app.tick();
    const [rem] = autoRems(t);
    assert.deepEqual(rem.auto.legs.map(l => l.tripId), ['b2', 'o2']);
    assert.equal(autoRow(t).lastDate, '2026-09-30');
  } finally { await t.close(); }
});

test('auto-bell: no ride at the lookup ends the day', async () => {
  const s = await setup();
  try {
    s.world.clock = at('04:10');
    s.world.cancelled = true;
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    await s.app.tick();
    assert.equal(autoRems(s).length, 0);
    assert.equal(autoRow(s).lastDate, '2026-09-30');
    assert.equal(autoRow(s).pending, null);
  } finally { await s.close(); }
});

test('auto-bell: the day it last belled stays with the trip id, and with a row from before trip ids by name; a lookup stays while the trip is unchanged', async () => {
  const s = await setup();
  try {
    s.world.clock = at('05:00');
    const ep = subscription().endpoint;
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    await s.app.tick();
    assert.equal(autoRow(s).pending.leaveBy, at('07:04'));
    // Sent again unchanged (the app's daily resend): the lookup stays, no MBTA request.
    const calls = s.world.calls.length;
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    await s.app.tick();
    assert.deepEqual(autoRow(s).pending, { date: '2026-09-30', leaveBy: at('07:04') });
    assert.equal(autoRow(s).nextAt, at('06:04'));
    assert.equal(s.world.calls.length, calls);
    // Another time, or another stop slack: redone (at once).
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:20' }));
    assert.equal(autoRow(s).pending, undefined);
    assert.equal(autoRow(s).nextAt, at('05:00'));
    await s.app.tick();
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:20' }, { stopSlackMinutes: 2 }));
    assert.equal(autoRow(s).pending, undefined);
    s.store.replaceAutoBells(ep, s.store.autoBellsFor(ep).map(a => ({ ...a, lastDate: '2026-09-30' })));
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    assert.equal(s.store.autoBellsFor(ep)[0].lastDate, '2026-09-30');
    // An old row: `index`, no `tripRef`.
    s.store.replaceAutoBells(ep, s.store.autoBellsFor(ep).map(({ tripRef: _, ...a }) => ({ ...a, index: 0, lastDate: '2026-09-29' })));
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    assert.equal(s.store.autoBellsFor(ep)[0].lastDate, '2026-09-29');
    assert.equal(s.store.autoBellsFor(ep)[0].tripRef, 'home');
    // Another trip id with the same name doesn't take it.
    await s.call('PUT', '/api/auto-bells', { ...autoBells({ days: [3], arriveBy: '08:10' }), trips: [{ tripRef: 'other', tripName: 'Home to office', trip, autoBell: { days: [3], arriveBy: '08:10' } }] });
    assert.equal(s.store.autoBellsFor(ep)[0].lastDate, null);
  } finally { await s.close(); }
});

test('auto-bell: a schedule stored before the lookup (no pending) is looked up at its old time', async () => {
  const s = await setup();
  try {
    s.world.clock = at('05:00');
    withB2(s);
    const ep = subscription().endpoint;
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    s.store.replaceAutoBells(ep, s.store.autoBellsFor(ep).map(a => ({ ...a, nextAt: at('06:10') })));
    s.world.clock = at('06:10');
    await s.app.tick();
    assert.equal(autoRems(s).length, 0);
    assert.equal(autoRow(s).nextAt, at('06:14'));
    s.world.clock = at('06:14');
    await s.app.tick();
    assert.equal(autoRems(s).length, 1);
  } finally { await s.close(); }
});

test('auto-bell: not while riding the same trip (by id), checked at the bell', async () => {
  const s = await setup();
  try {
    s.world.clock = at('05:00');
    await s.call('POST', '/api/rides', followed());
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    await s.app.tick();
    assert.equal(autoRow(s).lastDate, null); // looked up, not done
    assert.equal(autoRow(s).pending.date, '2026-09-30');
    s.world.clock = at('06:04');
    await s.app.tick();
    assert.equal(autoRems(s).length, 0);
    assert.equal(autoRow(s).lastDate, '2026-09-30');
  } finally { await s.close(); }
});

test('auto-bell: no ride by the target bells the earliest after it; a bell already set skips the day', async () => {
  const s = await setup();
  try {
    // By 7:40, looked up at 5:50 (saved late): b1, arriving 8:00 (late), belled at 6:04.
    s.world.clock = at('05:50');
    withB2(s);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '07:40' }));
    await s.app.tick();
    assert.equal(autoRems(s).length, 0);
    assert.equal(autoRow(s).nextAt, at('06:04'));
    s.world.clock = at('06:04');
    await s.app.tick();
    const [late] = autoRems(s);
    assert.deepEqual(late.auto.legs.map(l => l.tripId), ['b1', 'o1']);

    const t = await setup();
    try {
      t.world.clock = at('05:50');
      await t.call('POST', '/api/reminders', reminder());
      await t.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
      await t.app.tick();
      assert.equal(autoRow(t).lastDate, null); // the lookup still runs
      t.world.clock = at('06:04');
      await t.app.tick();
      assert.equal(autoRems(t).length, 0);
      assert.equal(autoRow(t).lastDate, '2026-09-30');
    } finally { await t.close(); }
  } finally { await s.close(); }
});

test('auto-bell: requests are validated; an empty list removes them', async () => {
  const s = await setup();
  try {
    s.world.clock = at('05:00');
    for (const bad of [{ days: [], arriveBy: '08:00' }, { days: [7], arriveBy: '08:00' }, { days: [1, 1], arriveBy: '08:00' }, { days: [1], arriveBy: '8am' }]) {
      assert.equal((await s.call('PUT', '/api/auto-bells', autoBells(bad))).status, 400, JSON.stringify(bad));
    }
    for (const tripRef of [undefined, 0, 'a/b', '']) {
      const b = autoBells({ days: [1], arriveBy: '08:00' });
      assert.equal((await s.call('PUT', '/api/auto-bells', { ...b, trips: [{ ...b.trips[0], tripRef }] })).status, 400, String(tripRef));
    }
    assert.equal((await s.call('PUT', '/api/auto-bells', { ...autoBells({ days: [1], arriveBy: '08:00' }), subscription: { endpoint: 'x' } })).status, 400);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [1], arriveBy: '08:00' }));
    assert.equal(s.store.autoBellsFor(subscription().endpoint).length, 1);
    await s.call('PUT', '/api/auto-bells', { subscription: subscription(), trips: [] });
    assert.equal(s.store.autoBellsFor(subscription().endpoint).length, 0);
  } finally { await s.close(); }
});

// ---------- swiped-away leave cards ----------

test('leave card dismissed: the next heads-up is a notification; the card is not started again by itself', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.app.tick();
    await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } });
    assert.equal(s.activity.length, 1);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { cardDismissed: 'yes' })).status, 400);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { cardDismissed: true })).status, 204);
    const { entries } = await (await s.call('POST', '/api/pending', { subscription: apnsSub })).json();
    assert.equal(entries[0].cardDismissed, true);
    s.world.clock = at('06:54');
    await s.app.tick();
    assert.equal(s.sent.at(-1).title, 'Leave in 10 min · Home to office');
    assert.equal(s.activity.length, 1);
    s.world.clock = at('06:59');
    await s.app.tick();
    assert.equal(s.sent.at(-1).title, 'Leave in 5 min · Home to office');
    assert.equal(s.activity.length, 1);
  } finally { await s.close(); }
});

test('Show again (restartCard): a new start push before the leave-by, a late bell\'s card after it; not while asking', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:50');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.app.tick();
    await s.call('PUT', `/api/reminders/${id}`, { cardDismissed: true });
    s.world.clock = at('06:51');
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { restartCard: true })).status, 204);
    await s.app.tick();
    assert.deepEqual(s.activity.map(a => a.event), ['start', 'start']);
    assert.equal(s.activity.at(-1).state.title, 'Leave in');
    // Gone again, past the leave-by: started as a late bell's card.
    await s.call('PUT', `/api/reminders/${id}`, { cardDismissed: true });
    s.world.clock = at('07:04') + 30_000;
    await s.app.tick();
    assert.equal(s.sent.at(-1).title.startsWith('Leave now'), true);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { restartCard: true })).status, 204);
    await s.app.tick();
    assert.equal(s.activity.at(-1).event, 'start');
    assert.equal(s.activity.at(-1).state.phase, 'now'); // as a late bell: "Leave now", then "Departs in"
    // At the departure it asks; then no restart.
    s.world.clock = at('07:11');
    await s.app.tick();
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { restartCard: true })).status, 409);
  } finally { await s.close(); }
});

test('legs bar: stop shares ride on the ride legs into pushes, reminders\' leave cards, and the widget', async () => {
  const s = await setup();
  try {
    const token = 'ab'.repeat(40);
    s.world.clock = at('07:12');
    const withAt = (b, shares) => ({ ...b, ride: { ...b.ride, legs: b.ride.legs.map((l, i) => ({ ...l, at: shares[i] })) } });
    assert.equal((await s.call('POST', '/api/rides', withAt(followed({ activity: { token } }), [[0.5, 0.2], [0.5]]))).status, 400); // decreasing
    assert.equal((await s.call('POST', '/api/rides', withAt(followed({ activity: { token } }), ['x', [0.5]]))).status, 400);
    await s.call('POST', '/api/rides', withAt(followed({ activity: { token } }), [[0.2, 0.6], [0.5]]));
    s.world.rideStops.b1 = busStops(5, '07:15');
    await s.app.tick();
    assert.deepEqual(s.activity.at(-1).state.legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
    // Still there after another poll that changes the card.
    s.world.clock = at('07:18');
    s.world.rideStops.b1 = busStops(3, '07:20');
    await s.app.tick();
    assert.deepEqual(s.activity.at(-1).state.legs.map(l => l.at), [[0.2, 0.6], [0.5]]);
  } finally { await s.close(); }
});

test('legs bar: a reminder\'s stopsAt reaches its leave card; PUT validates it; /api/widget entries carry the bar', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:44') + 30_000;
    assert.equal((await s.call('POST', '/api/reminders', leaveReminder({ stopsAt: [[0.5]] }))).status, 400); // one leg's worth, the trip has two
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder({ stopsAt: [[0.25, 0.75], [0.5]] }))).json();
    await s.app.tick();
    assert.deepEqual(s.activity[0].state.legs.map(l => l.at), [[0.25, 0.75], [0.5]]);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { stopsAt: [[2], null] })).status, 400);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { stopsAt: [[0.1], [0.9]] })).status, 204);
    assert.deepEqual(s.store.get(id).stopsAt, [[0.1], [0.9]]);

    // The widget: a belled ride's answer has the legs once and `bar` on its entries.
    const legs = [{ tripId: 'b1', label: 'Bus 132', route: '132', color: 'FFC72C', dep: at('07:10'), arr: at('07:25'), at: [0.4] }, { tripId: 'o1', label: 'Orange', route: 'Orange', color: 'ED8B00', dep: at('07:33'), arr: at('07:50'), at: [0.3, 0.6] }];
    const body = state => ({ trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state: { trip: 'home', at: at('07:00'), atStop: null, pinned: false, ...state } });
    s.world.clock = at('07:00');
    const bell = await (await s.call('POST', '/api/widget', body({ kind: 'track', pinned: true, target: { key: 'b1', legs } }))).json();
    assert.deepEqual(bell.legs.map(l => l.at), [[0.4], [0.3, 0.6]]);
    assert.equal(bell.entries[0].bar, true);
    s.world.clock = at('07:15');
    s.world.rideStops.b1 = busStops(3, '07:18');
    const ride = await (await s.call('POST', '/api/widget', body({ kind: 'stop', ride: { legs, boardedAt: at('07:10') } }))).json();
    assert.deepEqual([ride.entries[0].bar, ride.entries[0].stops, ride.legs.map(l => l.at)], [true, 3, [[0.4], [0.3, 0.6]]]);
    const bad = await s.call('POST', '/api/widget', body({ kind: 'stop', ride: { legs: legs.map(l => ({ ...l, at: [3] })), boardedAt: at('07:10') } }));
    assert.equal(bad.status, 400);
  } finally { await s.close(); }
});

// ---------- share my ride ----------

const shareLegs = () => [
  { tripId: 'b1', label: 'Bus 132', route: '132', color: 'FFC72C', dep: at('07:10'), arr: at('07:25') },
  { tripId: 'o1', label: 'Orange', route: 'Orange', color: 'ED8B00', dep: at('07:33'), arr: at('07:50') },
];
const SECRET = 'S'.repeat(43);
const shareBody = (extra = {}) => ({
  trip: { ...trip, name: 'Home to office' }, name: 'Lucas', slack: 1,
  state: { trip: 'home', kind: 'track', at: at('07:00'), atStop: null, pinned: true, target: { key: 'b1', legs: shareLegs() } }, ...extra,
});
const auth = (secret = SECRET) => ({ authorization: `Bearer ${secret}` });
const look = async (s, id, headers = {}) => (await s.call('GET', `/api/shares/${id}`, undefined, null, headers)).json();

test('shares: ended and expired records do not count against the cap, live ones do', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:00');
    const tight = await s.serve({ maxShares: 2 });
    for (const n of [1, 2]) s.store.shareAdd({ id: `${'e'.repeat(20)}${n}`, owner: 'o', expiresAt: at('07:00') + DAY - 1 }); // ended
    const post = ip => tight.call('POST', '/api/shares', shareBody(), null, { 'x-forwarded-for': ip });
    assert.equal((await post('10.2.0.1')).status, 201);
    assert.equal((await post('10.2.0.2')).status, 201);
    assert.equal((await post('10.2.0.3')).status, 503);
  } finally { await s.close(); }
});

test('shares: one IP can start 10 an hour', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:00');
    const post = ip => s.call('POST', '/api/shares', shareBody(), null, { 'x-forwarded-for': ip });
    for (let i = 0; i < 10; i++) assert.equal((await post('10.3.0.1')).status, 201);
    assert.equal((await post('10.3.0.1')).status, 429);
    assert.equal((await post('10.3.0.2')).status, 201);
    s.world.clock += 60 * 60_000;
    assert.equal((await post('10.3.0.1')).status, 201);
  } finally { await s.close(); }
});

test('shares: created without the trip name; the answer follows the bell, then moves on with the app closed', async () => {
  const s = await setup();
  try {
    const made = await s.call('POST', '/api/shares', shareBody());
    assert.equal(made.status, 201);
    const { id, secret } = await made.json();
    assert.match(id, /^[A-Za-z0-9_-]{22}$/);
    assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
    // The first answer: the bell's row, "Shared ride" as the trip's name, nothing private.
    let v = await look(s, id);
    assert.deepEqual([v.status, v.name, v.follow.kind, v.follow.row.key, v.trip.name, v.walkAfter], ['live', 'Lucas', 'bell', 'b1', 'Shared ride', 10]);
    assert.equal(JSON.stringify(v).includes('Home to office'), false);
    assert.equal(JSON.stringify(v).includes('window'), false);
    assert.equal(JSON.stringify(s.store.sharesFor(s.store.shareGet(id).owner)).includes('Home to office'), false);
    assert.equal(v.follow.row.leaveBy, at('07:04'));
    // The departure passes, unanswered, with no change from the app: assumed on board, not confirmed.
    s.world.clock = at('07:12');
    v = await look(s, id);
    assert.deepEqual([v.follow.kind, v.follow.unconfirmed, v.follow.ride.boardedAt, v.follow.stopsLeg], ['ride', true, at('07:10'), 0]);
    assert.deepEqual(v.mine, ['b1', 'o1']);
    // Arrived; then the link ends 30 min after the arrival (08:00).
    s.world.clock = at('08:01');
    v = await look(s, id);
    assert.equal(v.status, 'live');
    s.world.clock = at('08:31');
    v = await look(s, id);
    assert.deepEqual([v.status, v.end.reason, v.trip, v.follow], ['ended', 'arrived', undefined, undefined]);
    // Kept for a day for the ended page, then pruned.
    assert.equal(s.store.shareGet(id).end.reason, 'arrived');
    s.world.clock = at('08:31') + 25 * 3600_000;
    await s.app.tick();
    assert.equal((await s.call('GET', `/api/shares/${id}`)).status, 404);
  } finally { await s.close(); }
});

test('shares: a ride ends 30 min after the arrival as tracked: a late train keeps the link', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:30');
    const ride = { legs: shareLegs(), boardedAt: at('07:10') };
    const { id } = await (await s.call('POST', '/api/shares', shareBody({ state: { ...shareBody().state, kind: 'stop', ride } }))).json();
    // The Orange train is 32 min late: State at 08:22, the walk after it to 08:32 (saved: 07:50, 08:00).
    s.world.orange = '08:05';
    s.world.orangeArr = '08:22';
    s.world.clock = at('08:31'); // past the saved arrival + 30 min
    let v = await look(s, id);
    assert.equal(v.status, 'live');
    s.world.clock = at('09:01'); // tracked arrival 08:32 + 30 min = 09:02
    v = await look(s, id);
    assert.equal(v.status, 'live');
    s.world.clock = at('09:03');
    v = await look(s, id);
    assert.deepEqual([v.status, v.end.reason], ['ended', 'arrived']);
  } finally { await s.close(); }
});

test('shares: a refused new share leaves the device\'s live share alone', async () => {
  const s = await setup();
  try {
    const first = await (await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).json();
    s.world.clock = at('08:31'); // another ride, already over: 400
    const over = shareBody({ secret: SECRET, state: { ...shareBody().state, kind: 'stop', ride: { legs: shareLegs(), boardedAt: at('07:10') } } });
    assert.equal((await s.call('POST', '/api/shares', over)).status, 400);
    assert.equal(s.store.shareGet(first.id).end, null);
    s.world.clock = at('07:00');
    assert.equal((await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).status, 201); // an accepted one replaces it
    assert.equal(s.store.shareGet(first.id).end.reason, 'replaced');
  } finally { await s.close(); }
});

test('shares: a look in flight when the app changes or ends the share doesn\'t overwrite it', async () => {
  const s = await setup();
  try {
    const { id } = await (await s.call('POST', '/api/shares', shareBody())).json();
    // The app's change reaches the store while the look waits for the MBTA (the same writes as PUT and DELETE).
    const change = f => s.store.shareUpdate(f(s.store.shareGet(id)));
    const gated = async (f, clock) => {
      let release;
      s.world.gate = new Promise(r => { release = r; });
      s.world.clock = clock;
      const pending = look(s, id);
      await new Promise(r => setTimeout(r, 50));
      change(f);
      release();
      return pending;
    };
    // Renamed: the look answers with the new name, and the share is still live.
    let v = await gated(rec => ({ ...rec, name: 'Lu', updatedAt: rec.updatedAt + 1 }), at('07:01'));
    assert.deepEqual([v.status, v.name], ['live', 'Lu']);
    assert.equal(s.store.shareGet(id).end, null);
    // Ended by the rider meanwhile: ended (stopped), not `arrived` from the old state, not a cached live answer.
    v = await gated(rec => ({ ...rec, end: { reason: 'stopped', at: at('07:02') } }), at('07:02') + 30_000);
    assert.deepEqual([v.status, v.end.reason], ['ended', 'stopped']);
    assert.equal((await look(s, id)).end.reason, 'stopped');
  } finally { await s.close(); }
});

test('shares: looks that arrive together share one timing of the answer; a change starts a new one', async () => {
  const s = await setup();
  try {
    const { id } = await (await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).json();
    let release;
    s.world.gate = new Promise(r => { release = r; });
    s.world.clock = at('07:01');
    const first = look(s, id);
    await new Promise(r => setTimeout(r, 50));
    s.world.clock = at('07:01') + 5000;
    const second = look(s, id);
    await new Promise(r => setTimeout(r, 50));
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual([a.at, b.at], [at('07:01'), at('07:01')]); // the second joined the first's timing
    // A change from the app drops the memo: the next look is timed anew.
    s.world.gate = null;
    s.world.clock = at('07:01') + 6000;
    assert.equal((await s.call('PUT', `/api/shares/${id}`, { name: 'Lu' }, null, auth(SECRET))).status, 204);
    assert.equal((await look(s, id)).at, at('07:01') + 6000);
  } finally { await s.close(); }
});

test('shares: /r/<id> counts against the IP\'s limit: over it, the page has the plain preview and no new timing', async () => {
  const s = await setup({ staticRoot: process.cwd() });
  try {
    const { id } = await (await s.call('POST', '/api/shares', shareBody({ name: 'Lucas' }))).json();
    while ((await s.call('GET', '/api/vapid')).status !== 429); // the IP's minute is used up
    s.world.clock = at('07:00') + 20_000; // the memo (15 s) has lapsed, the minute has not
    const calls = s.world.calls.length;
    const page = await s.call('GET', `/r/${id}`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /<meta property="og:title" content="Lucas shared a ride">/);
    assert.match(html, /<meta property="og:description" content="Live on T-Minus">/);
    assert.equal(s.world.calls.length, calls);
  } finally { await s.close(); }
});

test('shares: requests are validated', async () => {
  const s = await setup();
  try {
    const post = b => s.call('POST', '/api/shares', b);
    assert.equal((await post(shareBody({ trip: { name: 'x' } }))).status, 400);
    assert.equal((await post(shareBody({ state: { ...shareBody().state, pinned: false, kind: 'leaving', atStop: at('07:05') } }))).status, 400); // no bell
    assert.equal((await post(shareBody({ name: 'x'.repeat(41) }))).status, 400);
    assert.equal((await post(shareBody({ secret: 'short' }))).status, 400);
    s.world.clock = at('09:00'); // the ride is over
    assert.equal((await post(shareBody())).status, 400);
    assert.equal((await s.call('GET', '/api/shares/nope')).status, 404);
    assert.equal((await s.call('GET', `/api/shares/${'a'.repeat(22)}`)).status, 404);
    assert.equal((await s.call('POST', '/api/shares', shareBody(), 'https://evil.example')).status, 403);
  } finally { await s.close(); }
});

test('shares: a device\'s secret: it returns once, authorizes changes, and a new share ends the old', async () => {
  const s = await setup();
  try {
    const first = await (await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).json();
    assert.equal(first.secret, undefined); // the app's own secret isn't echoed
    // PUT: the secret, valid legs and state.
    const put = (id, b, h = auth()) => s.call('PUT', `/api/shares/${id}`, b, null, h);
    assert.equal((await put(first.id, { name: 'Lu' }, {})).status, 401);
    assert.equal((await put(first.id, { name: 'Lu' }, auth('T'.repeat(43)))).status, 401);
    assert.equal((await put(first.id, { trip: { ...trip, legs: trip.legs.slice(2) } })).status, 400); // other legs
    assert.equal((await put(first.id, { state: { ...shareBody().state, pinned: false, kind: 'leaving', atStop: 1 } })).status, 400);
    assert.equal((await put(first.id, { name: 'Lu' })).status, 204);
    assert.equal((await look(s, first.id)).name, 'Lu');
    assert.equal((await put('b'.repeat(22), { name: 'x' })).status, 404);
    // A new share by the same device ends the old: `replaced`, "This ride has ended".
    const second = await (await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).json();
    assert.notEqual(second.id, first.id);
    const old = await look(s, first.id);
    assert.deepEqual([old.status, old.end.reason], ['ended', 'replaced']);
    assert.equal((await put(first.id, { name: 'x' })).status, 410);
    assert.equal((await look(s, second.id)).status, 'live');
    // Another device's share stays.
    const other = await (await s.call('POST', '/api/shares', shareBody())).json();
    assert.equal((await look(s, second.id)).status, 'live');
    assert.equal((await look(s, other.id)).status, 'live');
  } finally { await s.close(); }
});

test('shares: DELETE ends it (Bearer secret); missed names the vehicle; an ended share revives within a minute', async () => {
  const s = await setup();
  try {
    const { id } = await (await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).json();
    const del = (q, h = auth()) => s.call('DELETE', `/api/shares/${id}${q}`, undefined, null, h);
    assert.equal((await del('', {})).status, 401);
    assert.equal((await look(s, id)).status, 'live');
    assert.equal((await del('?reason=missed&leg=0&dep=' + at('07:10'))).status, 204);
    let v = await look(s, id);
    assert.deepEqual([v.status, v.end.reason, v.end.vehicle, v.end.dep], ['ended', 'missed', 'Bus 132', at('07:10')]);
    assert.equal((await del('')).status, 204); // idempotent: the first end stays
    assert.equal((await look(s, id)).end.reason, 'missed');
    assert.equal((await del('', auth('T'.repeat(43)))).status, 401);
    // `missed` is final. `ended` (Cancel trip) revives within SHARE_RESUME_MS with `resume`.
    const b = await (await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).json();
    const put = (body) => s.call('PUT', `/api/shares/${b.id}`, body, null, auth());
    await s.call('DELETE', `/api/shares/${b.id}?reason=ended`, undefined, null, auth());
    assert.equal((await put({ name: 'x' })).status, 410); // no `resume`
    s.world.clock += 30_000;
    assert.equal((await put({ resume: true, state: shareBody().state })).status, 204);
    assert.equal((await look(s, b.id)).status, 'live');
    await s.call('DELETE', `/api/shares/${b.id}?reason=ended`, undefined, null, auth());
    s.world.clock += 61_000;
    assert.equal((await put({ resume: true })).status, 410);
    // Stopped: ended with no vehicle.
    const c = await (await s.call('POST', '/api/shares', shareBody({ secret: SECRET }))).json();
    await s.call('DELETE', `/api/shares/${c.id}`, undefined, null, auth());
    assert.deepEqual((await look(s, c.id)).end.reason, 'stopped');
  } finally { await s.close(); }
});

test('shares: a missed connection is re-planned at each look; the answer follows the app\'s ride', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:15');
    s.world.rideStops.b1 = busStops(3, '07:18');
    const ride = { legs: shareLegs(), boardedAt: at('07:10') };
    const { id } = await (await s.call('POST', '/api/shares', shareBody({ state: { trip: 'home', kind: 'stop', at: at('07:00'), atStop: at('07:08'), pinned: false, ride } }))).json();
    let v = await look(s, id);
    assert.deepEqual([v.follow.kind, v.follow.unconfirmed, v.follow.stopsLeg, v.follow.stops.stops.length], ['ride', undefined, 0, 3]);
    assert.equal(v.counts.length, 2);
    // Tight (the train leaves 7:28, the bus arrives 7:25): kept. Then it leaves before the bus gets
    // in: re-planned onto the later train, the miss recorded.
    s.world.clock = at('07:20');
    s.world.orange = '07:28';
    v = await look(s, id);
    assert.deepEqual([v.follow.ride.legs[1].tripId, v.follow.outlook.margin], ['o1', -2 * 60_000]);
    s.world.clock = at('07:21');
    s.world.orange = '07:24';
    s.world.orange2 = '07:40';
    v = await look(s, id);
    assert.deepEqual([v.follow.kind, v.follow.ride.legs[1].tripId, v.follow.ride.missed?.leg, v.follow.outlook.missedDep], ['ride', 'o2', 1, at('07:24')]);
  } finally { await s.close(); }
});

test('shares: viewers share one computation per 15 s; each link is limited per minute', async () => {
  const s = await setup();
  try {
    const { id } = await (await s.call('POST', '/api/shares', shareBody())).json();
    await look(s, id);
    const calls = s.world.calls.length;
    await look(s, id);
    await look(s, id);
    assert.equal(s.world.calls.length, calls); // memoized
    s.world.clock += 16_000;
    await look(s, id);
    assert.ok(s.world.calls.length >= calls); // a new answer (the MBTA copies are cached too)
    // The link's own limit: 120 looks a minute (the IP's limit is lifted by varying the address).
    let last;
    for (let i = 0; i < 125; i++) last = await s.call('GET', `/api/shares/${id}`, undefined, null, { 'x-forwarded-for': `10.0.0.${i}` });
    assert.equal(last.status, 429);
    assert.match(last.headers.get('retry-after'), /^\d+$/);
    s.world.clock += 60_000;
    assert.equal((await s.call('GET', `/api/shares/${id}`, undefined, null, { 'x-forwarded-for': '10.0.1.1' })).status, 200);
    // Changes: 20 a minute.
    const put = () => s.call('PUT', `/api/shares/${id}`, { name: 'x' }, null, { ...auth(), 'x-forwarded-for': `10.1.${Math.random()}` });
    assert.equal((await put()).status, 401); // another secret: not authorized, but not counted either
  } finally { await s.close(); }
});

test('shares: the MBTA failing still moves the page on by the clock', async () => {
  const s = await setup();
  try {
    const { id } = await (await s.call('POST', '/api/shares', shareBody())).json();
    s.world.failing = true;
    s.world.clock = at('07:20');
    const v = await look(s, id);
    assert.deepEqual([v.status, v.follow.kind, v.follow.unconfirmed], ['live', 'ride', true]);
  } finally { await s.close(); }
});

test('shares: /r/<id> serves the page with this ride\'s preview, escaped, noindex, uncached', async () => {
  const s = await setup({ staticRoot: process.cwd() });
  try {
    const { id } = await (await s.call('POST', '/api/shares', shareBody({ name: '<script>x</script> & Co' }))).json();
    const page = await s.call('GET', `/r/${id}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    // 8:00am: the ride's arrival (7:50 + the 10-min walk).
    assert.match(html, /<title>&lt;script&gt;x&lt;\/script&gt; &amp; Co · arrives 8:00am<\/title>/);
    assert.match(html, /<meta property="og:title" content="&lt;script&gt;x&lt;\/script&gt; &amp; Co · arrives 8:00am">/);
    assert.match(html, /<meta property="og:description" content="Live on T-Minus">/);
    assert.equal(html.includes('<script>x'), false);
    assert.equal(html.includes('{{'), false);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.deepEqual([page.headers.get('cache-control'), page.headers.get('x-robots-tag'), page.headers.get('referrer-policy'), page.headers.get('x-frame-options')], ['no-store', 'noindex', 'no-referrer', 'DENY']);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    // A blank name; HEAD.
    const b = await (await s.call('POST', '/api/shares', shareBody({ name: '' }))).json();
    assert.match(await (await s.call('GET', `/r/${b.id}`)).text(), /<title>Shared ride · arrives 8:00am<\/title>/);
    assert.equal((await s.call('HEAD', `/r/${b.id}`)).status, 200);
    // Ended and unknown: a generic preview, "This ride has ended", the same for both.
    await s.call('DELETE', `/api/shares/${b.id}`, undefined, null, auth(secretOf(b)));
    const unknown = await s.call('GET', `/r/${'z'.repeat(22)}`);
    assert.equal(unknown.status, 404);
    assert.match(await unknown.text(), /<meta property="og:description" content="This ride has ended">/);
    // Other paths under /r/ aren't the page.
    assert.equal((await s.call('GET', '/r/short')).status, 404);
    assert.equal((await s.call('GET', '/share.html')).status, 404);
    assert.equal((await s.call('GET', '/share.js')).status, 200);
  } finally { await s.close(); }
});
const secretOf = made => made.secret;

// ---------- cancelled connections ----------

const O1_OFF = [['o1', 'place-ogmnl', 'CANCELLED'], ['o1', 'place-state', 'CANCELLED']];
const plan = s => s.sent.filter(p => ['cancelled', 'missed', 'none'].includes(p.kind));

test('a followed ride, a cancelled connection: one push, the ride re-planned and its card keeps saying so', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const { id } = await (await s.call('POST', '/api/rides', followed({ activity: { token: 'ab'.repeat(32) } }))).json();
    await s.app.tick();
    s.world.clock = at('07:13');
    s.world.skipped = O1_OFF;
    await s.app.tick();
    assert.deepEqual(plan(s), [{ kind: 'cancelled', title: '7:33am Orange Line cancelled', body: 'Next: Orange 7:39am · arrive 8:06am', tag: `ride:${id}:plan`, renotify: true }]);
    const rec = s.store.get(id);
    assert.deepEqual([rec.ride.legs[1].tripId, rec.ride.cancelled[1].trips], ['o2', ['o1']]);
    assert.equal(s.activity.at(-1).state.thenState, 'missed');
    // Later polls: no second push, the card unchanged; the record dropped by the MBTA.
    for (const time of ['07:14', '07:15']) { s.world.clock = at(time); await s.app.tick(); }
    assert.equal(plan(s).length, 1);
    assert.match(s.store.get(id).activity.last.next, /\(cancelled 7:33am\)$/);
  } finally { await s.close(); }
});

test('a followed ride, the app re-plans first: still one push; a re-post pushes nothing', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    await s.app.tick();
    s.world.skipped = O1_OFF;
    const legs = [followed().ride.legs[0], { tripId: 'o2', label: 'Orange', dep: at('07:39'), arr: at('07:56') }];
    const noted = { boardedAt: at('07:10'), legs, cancelled: { 1: { dep: at('07:33'), label: 'Orange', trips: ['o1'] } } };
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { ride: noted })).status, 204);
    s.world.clock = at('07:13');
    await s.app.tick();
    assert.equal(plan(s).length, 1);
    // An older page's PUT without the notes keeps them for the same trips.
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { ride: { boardedAt: at('07:10'), legs } })).status, 204);
    assert.deepEqual(s.store.get(id).ride.cancelled, noted.cancelled);
    // A new record posted with the note: nothing to announce.
    await s.call('DELETE', `/api/rides/${id}`);
    await s.call('POST', '/api/rides', followed({ ride: noted }));
    s.world.clock = at('07:14');
    await s.app.tick();
    assert.equal(plan(s).length, 1);
  } finally { await s.close(); }
});

for (const [what, set] of [['cancelled', w => { w.skipped = O1_OFF; }], ['missed', w => { w.orange = '07:20'; w.orangeArr = '07:37'; }]]) {
  test(`a followed ride, a ${what} connection with no backup: one "No connection" push, held, ended at the ETA without "Arrived"`, async () => {
    const s = await setup();
    try {
      s.world.clock = at('07:12');
      const { id } = await (await s.call('POST', '/api/rides', followed({ activity: { token: 'ab'.repeat(32) } }))).json();
      await s.app.tick();
      s.world.clock = at('07:13');
      set(s.world);
      await s.app.tick();
      assert.deepEqual(plan(s).map(p => p.kind), ['none']);
      const rec = s.store.get(id);
      const eta = rec.ride.legs[1].arr + 10 * 60_000;
      for (const time of [at('07:28'), at('07:40'), eta - 30_000]) { s.world.clock = time; await s.app.tick(); }
      assert.ok(s.store.get(id), 'held until the old ETA');
      assert.equal(s.store.get(id).activity.last.head.startsWith('No connection after'), true);
      // Shown to the widget and a share while held.
      s.world.clock = eta;
      await s.app.tick();
      assert.equal(s.store.get(id), null);
      assert.equal(plan(s).length, 1);
      const end = s.activity.at(-1);
      assert.equal(end.event, 'end');
      assert.match(end.state.head, /^No connection after/);
      assert.equal(end.dismissAt, eta / 1000);
      assert.ok(s.activity.every(a => !/Arrived|Walking/.test(a.state.title)));
    } finally { await s.close(); }
  });
}

test('the widget and a share of a ride with a cancelled connection, and with none left', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const legs = [{ tripId: 'b1', label: 'Bus 132', route: '132', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o1', label: 'Orange', route: 'Orange', dep: at('07:33'), arr: at('07:50') }];
    const state = { trip: 'home', kind: 'track', at: at('07:00'), atStop: null, pinned: false, ride: { legs, boardedAt: at('07:10') } };
    const widget = async () => (await s.call('POST', '/api/widget', { trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state })).json();
    const shared = await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state });
    assert.equal(shared.status, 201);
    const { id, secret } = await shared.json();
    s.world.skipped = O1_OFF;
    let view = await widget();
    assert.deepEqual([view.entries[0].thenState, view.entries[0].thenText], ['missed', 'at 7:39am']);
    const answer = async () => (await s.call('GET', `/api/shares/${id}`)).json();
    assert.equal((await answer()).follow.ride.legs[1].tripId, 'o2');
    s.world.clock = at('07:20');
    s.world.orange2 = null;
    // The app, having seen it, sends the leg flagged: kept after the departure.
    legs[1].cancelled = true;
    assert.equal((await s.call('PUT', `/api/shares/${id}`, { state }, null, { authorization: `Bearer ${secret}` })).status, 204);
    view = await widget();
    assert.equal(view.entries[0].thenText, 'No connection after 7:30am');
    assert.ok(view.entries.every(e => !/Arrive|Walking/.test(e.head)));
    assert.equal(view.end, at('08:00') / 1000);
    assert.equal((await answer()).follow.outlook.none, true);
    s.world.clock = at('08:00');
    const over = await answer();
    assert.deepEqual([over.status, over.end.reason], ['ended', 'arrived']);
  } finally { await s.close(); }
});

// Bus b1 7:10 → 7:25, trains o1 7:33, o2 7:39 → 7:56, home 8:06; the app closed since 7:12.
const rideLegs = () => [{ tripId: 'b1', label: 'Bus 132', route: '132', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o1', label: 'Orange', route: 'Orange', dep: at('07:33'), arr: at('07:50') }];
const closedState = (extra = {}) => ({ trip: 'home', kind: 'track', at: at('07:00'), atStop: null, pinned: false, ride: { legs: rideLegs(), boardedAt: at('07:10') }, ...extra });
const widgetBody = state => ({ trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state });

test('app closed through a re-plan: the widget and a share go on with the first train that could be caught', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const { id } = await (await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state: closedState() })).json();
    s.world.skipped = O1_OFF;
    const widget = async () => (await s.call('POST', '/api/widget', widgetBody(closedState()))).json();
    const answer = async () => (await s.call('GET', `/api/shares/${id}`)).json();
    for (const [time, kind] of [['07:20', 'riding'], ['07:35', 'transfer'], ['07:42', 'riding'], ['07:58', 'walking']]) {
      s.world.clock = at(time);
      const { follow } = await answer();
      assert.deepEqual([follow.ride.legs[1].tripId, ridePhase(follow.ride, 10, at(time)).kind], ['o2', kind], time);
      assert.equal((await widget()).entries.length > 0, true, time);
    }
    // Past the old ETA (8:00): still walking home from the 7:39, then arrived.
    s.world.clock = at('08:03');
    assert.equal((await answer()).status, 'live');
    assert.match((await widget()).entries[0].head, /^(Walking|Arrive)/);
    // The schedules asked for reach back to the boarding.
    const min = s.world.requests.map(q => new URL(q.url)).filter(u => u.pathname === '/schedules').at(-1).searchParams.get('filter[min_time]');
    assert.equal(min, '07:05');
  } finally { await s.close(); }
});

test('the server\'s record of a followed ride: read by the app, the widget and a share (rideId); gone with the ride', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const { id: rideId } = await (await s.call('POST', '/api/rides', followed({ ride: { boardedAt: at('07:10'), legs: rideLegs() } }))).json();
    await s.app.tick();
    s.world.clock = at('07:13');
    s.world.skipped = O1_OFF;
    await s.app.tick();
    const state = closedState({ rideId });
    const share = await (await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state })).json();
    // The MBTA drops both the record and, once it left, the 7:39: only the server's record knows.
    s.world.skipped = null;
    s.world.orange2 = null;
    s.world.clock = at('07:42');
    const answer = async () => (await s.call('GET', `/api/shares/${share.id}`)).json();
    let got = await answer();
    assert.equal(got.follow.ride.legs[1].tripId, 'o2');
    assert.ok(!JSON.stringify(got).includes(rideId), 'the id stays private');
    const view = await (await s.call('POST', '/api/widget', widgetBody(state))).json();
    assert.equal(view.entries[0].arrive, 'arrive 8:06am');
    const read = await s.call('GET', `/api/rides/${rideId}`);
    assert.deepEqual([read.status, (await read.json()).ride.legs.map(l => l.tripId)], [200, ['b1', 'o2']]);
    assert.equal((await s.call('GET', '/api/rides/nobody')).status, 404);
    // Another ride's record (boarded at another time) isn't used.
    const other = closedState({ rideId });
    other.ride.boardedAt = at('07:11');
    assert.notEqual((await (await s.call('POST', '/api/widget', widgetBody(other))).json()).entries[0].arrive, 'arrive 8:06am');
    // Over (kept until 5 min past the ETA): the record goes; the share goes on with the ride it had.
    s.world.clock = at('08:06');
    await s.app.tick();
    assert.ok(s.store.get(rideId));
    s.world.clock = at('08:11');
    await s.app.tick();
    assert.equal(s.store.get(rideId), null);
    got = await answer();
    assert.equal(got.follow.ride.legs[1].tripId, 'o2');
  } finally { await s.close(); }
});

// ---------- a cancelled belled ride (first vehicle) ----------

const B1_OFF = [['b1', '25996', 'CANCELLED'], ['b1', '5991', 'CANCELLED']];
// A second bus (7:20 → 7:35) and its train, for the next ride.
const withNext = w => { w.bus2 = ['07:20', '07:35']; w.orange2 = '07:45'; };
const cancels = s => s.sent.filter(p => p.title.startsWith('Ride cancelled'));

test('a cancelled belled ride, before its leave-by: one push at the first poll, with the next ride', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.clock = at('06:40');
    await s.call('POST', '/api/reminders', reminder());
    await s.app.tick();
    s.world.skipped = B1_OFF;
    s.world.clock = at('06:42');
    await s.app.tick();
    assert.deepEqual(cancels(s).map(p => [p.title, p.body]), [['Ride cancelled · Home to office', 'Next: 132 · leave by 7:14am']]);
    assert.equal(s.store.all().length, 0);
  } finally { await s.close(); }
});

test('a cancelled belled ride, past "Leave now": told until the departure, quiet after it', async () => {
  for (const [time, count] of [['07:08', 1], ['07:11', 0]]) {
    const s = await setup();
    try {
      withNext(s.world);
      s.world.clock = at('07:00');
      await s.call('POST', '/api/reminders', reminder());
      await s.app.tick();
      s.world.clock = at('07:05');
      await s.app.tick();
      s.world.skipped = B1_OFF;
      s.world.clock = at(time);
      await s.app.tick();
      assert.equal(cancels(s).length, count, time);
      assert.ok(!s.sent.some(p => p.kind === 'board'), time);
      assert.equal(s.store.all().length, 0);
    } finally { await s.close(); }
  }
});

test('a cancelled belled ride, seen by the app first: one push; a repeated DELETE finds nothing', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.clock = at('06:40');
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    await s.app.tick();
    assert.equal((await s.call('DELETE', `/api/reminders/${id}?reason=cancelled`)).status, 204);
    assert.ok(s.store.get(id).cancelled);
    await s.app.tick();
    await s.app.tick();
    assert.equal(cancels(s).length, 1);
    assert.equal((await s.call('DELETE', `/api/reminders/${id}?reason=cancelled`)).status, 404);
  } finally { await s.close(); }
});

test('a cancelled first ride at its very first check, and with no next ride', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:40');
    s.world.skipped = B1_OFF;
    await s.call('POST', '/api/reminders', reminder({ timingIdx: 0, key: 'b1' }));
    await s.app.tick();
    assert.deepEqual(cancels(s).map(p => p.body), ['Open the app for the next one.']);
    assert.equal(s.store.all().length, 0);
  } finally { await s.close(); }
});

test('the first bus cancelled, not the timing train: the bell still goes off', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.bus2 = ['07:05', '07:20'];
    s.world.clock = at('06:40');
    await s.call('POST', '/api/reminders', reminder());
    await s.app.tick();
    assert.equal(s.store.all()[0].seen.legs[0].tripId, 'b1');
    s.world.skipped = B1_OFF; // the row survives with the earlier bus
    s.world.clock = at('06:42');
    await s.app.tick();
    assert.equal(cancels(s).length, 1);
    assert.equal(s.store.all().length, 0);
  } finally { await s.close(); }
});

// A belled ride with its card, cancelled at 6:57; `status`: APNs refuses activity pushes with it.
async function cancelledCard(status = null) {
  const s = await setup();
  withNext(s.world);
  s.world.clock = at('06:55');
  const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
  await s.app.tick();
  await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } });
  s.world.skipped = B1_OFF;
  s.world.activityStatus = status;
  s.activity.length = 0;
  s.world.clock = at('06:57');
  const next = async () => { s.world.clock = s.store.get(id).nextPollAt; await s.app.tick(); };
  return { s, id, next };
}

test('a cancelled belled ride with a leave card: an alert on the card, ended; a notification only if that fails', async () => {
  for (const failing of [false, true]) {
    const { s } = await cancelledCard(failing ? 500 : null);
    try {
      await s.app.tick();
      assert.equal(cancels(s).length, failing ? 1 : 0);
      if (!failing) {
        assert.deepEqual(s.activity.map(a => [a.event, a.alert ?? null, a.state.next]), [
          ['update', 'Ride cancelled · Home to office', 'Next: 132 · leave by 7:14am'],
          ['end', null, 'Next: 132 · leave by 7:14am'],
        ]);
        assert.equal(s.activity[1].dismissAt, at('06:59') / 1000);
      }
      if (!failing) assert.equal(s.store.all().length, 0);
    } finally { await s.close(); }
  }
});

test('a cancelled ride\'s card APNs refused: ended once it answers again, one notification, and out of the way meanwhile', async () => {
  const { s, id, next } = await cancelledCard(503);
  try {
    await s.app.tick();
    assert.equal(cancels(s).length, 1);
    assert.equal(s.store.get(id).nextPollAt, at('06:57') + 20_000);
    const calls = s.world.calls.length;
    await next();
    await next();
    assert.equal(s.world.calls.length, calls); // the MBTA isn't asked again
    const failures = () => s.store.logFor(leaveReminder().subscription.endpoint, 0).filter(e => e.ok === false).length;
    assert.equal(failures(), 2); // the update and the first end; the retries aren't listed
    // Not a pending reminder; its card isn't started again; a DELETE leaves the retries alone.
    const pending = await (await s.call('POST', '/api/pending', { subscription: leaveReminder().subscription })).json();
    assert.deepEqual(pending.entries, []);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { restartCard: true })).status, 409);
    assert.equal((await s.call('DELETE', `/api/reminders/${id}`)).status, 204);
    assert.ok(s.store.get(id));
    s.world.activityStatus = null;
    await next();
    assert.deepEqual(s.activity.map(a => [a.event, a.token, a.state.title]), [['end', CARD, 'Ride cancelled']]);
    assert.equal(s.store.get(id), null);
    assert.equal(cancels(s).length, 1);
  } finally { await s.close(); }
});

test('a cancelled ride\'s card that can\'t be ended: given up when its token is dead, or 30 min after the departure', async () => {
  const dead = await cancelledCard(410);
  try {
    await dead.s.app.tick();
    assert.equal(cancels(dead.s).length, 1);
    assert.equal(dead.s.store.get(dead.id), null);
  } finally { await dead.s.close(); }
  const { s, id } = await cancelledCard(503);
  try {
    await s.app.tick();
    s.world.clock = at('07:39');
    await s.app.tick();
    assert.ok(s.store.get(id));
    s.world.clock = at('07:40');
    await s.app.tick();
    assert.equal(s.store.get(id), null);
  } finally { await s.close(); }
});

test('the app writes the reminder while the rider is told: told once, the card still ended', async () => {
  for (const back of [false, true]) {
    const { s, id, next } = await cancelledCard(503);
    try {
      const push = s.sent.push;
      s.sent.push = (...a) => { s.store.update({ ...s.store.get(id), cancelled: true }); return push.apply(s.sent, a); };
      await s.app.tick();
      s.sent.push = push;
      assert.ok(s.store.get(id).ending);
      if (back) s.world.activityStatus = null;
      await next();
      assert.equal(cancels(s).length, 1);
      assert.deepEqual(s.activity.map(a => a.event), back ? ['end'] : []);
      assert.equal(!!s.store.get(id), !back);
    } finally { await s.close(); }
  }
});

test('a card started moments before the cancellation is ended once its token comes', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.clock = at('06:55');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.app.tick();
    s.activity.length = 0;
    s.world.skipped = B1_OFF;
    s.world.clock = at('06:56');
    await s.app.tick();
    assert.deepEqual([cancels(s).length, s.activity.length], [1, 0]);
    assert.equal((await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } })).status, 204);
    await s.app.tick();
    assert.deepEqual(s.activity.map(a => [a.event, a.token]), [['end', CARD]]);
    assert.deepEqual([cancels(s).length, s.store.get(id)], [1, null]);
  } finally { await s.close(); }
});

test('a ride gone from the data for three polls, its card started without a token: told, and ended once it comes', async () => {
  const s = await setup();
  try {
    s.world.clock = at('06:55');
    const { id } = await (await s.call('POST', '/api/reminders', leaveReminder())).json();
    await s.app.tick();
    s.activity.length = 0;
    s.world.cancelled = true;
    for (let i = 0; i < 3; i++) { s.world.clock = s.store.get(id).nextPollAt; await s.app.tick(); }
    assert.deepEqual([cancels(s).length, s.activity.length], [1, 0]);
    await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } });
    await s.app.tick();
    assert.deepEqual([s.activity.map(a => a.event), cancels(s).length, s.store.get(id)], [['end'], 1, null]);
  } finally { await s.close(); }
});

test('Delete and Clear in Pending notifications: a cancelled ride\'s card is still ended', async () => {
  for (const clear of [false, true]) {
    const { s, id, next } = await cancelledCard(503);
    try {
      s.world.failing = true;
      await s.call('DELETE', `/api/reminders/${id}?reason=cancelled`);
      if (clear) await s.call('POST', '/api/pending/clear', { subscription: leaveReminder().subscription });
      else await s.call('DELETE', `/api/reminders/${id}`);
      await s.app.tick();
      assert.ok(s.store.get(id).ending);
      s.world.activityStatus = null;
      await next();
      assert.deepEqual(s.activity.map(a => a.event), ['end']);
      assert.deepEqual([cancels(s).length, s.store.get(id)], [0, null]);
    } finally { await s.close(); }
  }
});

test('a cancelled ride\'s card still to be ended doesn\'t stand in the way of bells', async () => {
  const s = await setup();
  try {
    s.world.clock = at('03:30');
    withB2(s);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    const old = { id: 'old', subscription: subscription(), trip, tripName: 'x', timingIdx: 1, key: 'o1', leaveBy: at('09:00'), headsUps: [], createdAt: 0, nextPollAt: at('09:00'), auto: { tripRef: 'home', dep: at('09:10'), legs: rideLegs() }, card: { token: CARD }, ending: { state: {}, linger: 0, until: at('09:40') } };
    s.store.add(old);
    for (const time of ['04:10', '06:14']) { s.world.clock = at(time); await s.app.tick(); }
    const bells = (await (await s.call('POST', '/api/bells', { subscription: subscription() })).json()).bells;
    assert.equal(bells.length, 1);
    assert.notEqual(bells[0].id, 'old');
    assert.equal((await s.call('POST', '/api/reminders', reminder())).status, 201);
  } finally { await s.close(); }
});

test('the card says "Ride cancelled" but its end fails: tried again, no notification', async () => {
  const { s, id, next } = await cancelledCard();
  try {
    const push = s.activity.push;
    s.activity.push = (...a) => { s.world.activityStatus = 503; return push.apply(s.activity, a); }; // after the update
    await s.app.tick();
    s.activity.push = push;
    assert.deepEqual(s.activity.map(a => a.event), ['update']);
    s.world.activityStatus = null;
    await next();
    assert.deepEqual(s.activity.map(a => a.event), ['update', 'end']);
    assert.deepEqual([cancels(s).length, s.store.get(id)], [0, null]);
  } finally { await s.close(); }
});

test('cancelled as the app saw it, the MBTA unreachable: told without the next ride after 2 min, or at the leave-by', async () => {
  // [marked at, then each poll's time and the pushes sent by then]; leave by 7:04, departs 7:10.
  for (const [marked, ...polls] of [
    ['06:40:00', ['06:40:05', 0], ['06:40:25', 0], ['06:41:45', 0], ['06:42:05', 1]],
    ['07:03:30', ['07:03:35', 0], ['07:03:55', 0], ['07:04:15', 1]], // the leave-by first
    ['07:05:00', ['07:05:05', 0], ['07:05:25', 1]], // past it: one more try
    ['07:09:55', ['07:10:05', 0]], // departed: quiet
  ]) {
    const s = await setup();
    const sec = x => Date.parse(`2026-09-30T${x}-04:00`);
    try {
      withNext(s.world);
      s.world.clock = at('06:38');
      const { id } = await (await s.call('POST', '/api/reminders', leaveReminder({ firstTrip: 'b1', dep: at('07:10') }))).json();
      await s.app.tick();
      await s.call('PUT', `/api/reminders/${id}`, { activity: { token: CARD } });
      s.activity.length = 0;
      s.world.failing = true;
      s.world.clock = sec(marked);
      await s.call('DELETE', `/api/reminders/${id}?reason=cancelled`);
      const alerts = () => s.activity.filter(a => a.alert?.startsWith('Ride cancelled'));
      for (const [time, count] of polls) {
        s.world.clock = sec(time);
        await s.app.tick();
        assert.equal(alerts().length, count, `${marked} ${time}`);
      }
      assert.equal(s.activity.at(-1).event, 'end', marked); // the card never stays
      assert.equal(s.store.get(id), null);
      assert.equal(cancels(s).length, 0);
    } finally { await s.close(); }
  }
});

test('"Next" never names a bus the app knew was cancelled (`dropped`)', async () => {
  for (const [dropped, body] of [[undefined, /leave by 7:14am/], [[{ tripId: 'b2', dep: at('07:20') }], /^Open the app/], [[{ tripId: 'b2', dep: at('07:20') - DAY }], /leave by 7:14am/]]) {
    const s = await setup();
    try {
      withNext(s.world);
      s.world.clock = at('06:40');
      s.world.skipped = B1_OFF;
      assert.equal((await s.call('POST', '/api/reminders', reminder({ firstTrip: 'b1', dep: at('07:10'), dropped }))).status, 201);
      await s.app.tick();
      assert.match(cancels(s)[0].body, body);
    } finally { await s.close(); }
  }
  const s = await setup();
  try {
    const res = await s.call('POST', '/api/reminders', reminder({ dropped: [{ tripId: 7 }] }));
    assert.deepEqual([res.status, (await res.json()).error], [400, 'dropped is invalid']);
  } finally { await s.close(); }
});

test('the widget leaves out a bus known cancelled once the MBTA has dropped the record; walking goes on', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.clock = at('06:50');
    const answer = async (state, extra) => JSON.stringify((await (await s.call('POST', '/api/widget', { ...widgetBody(state), ...extra })).json()).entries);
    const gone = { dropped: { home: [{ tripId: 'b1', dep: at('07:10') }] } };
    // Leave times: the 7:10 from the schedule, unless the app knows better.
    assert.match(await answer(null), /7:10am/);
    assert.doesNotMatch(await answer(null, gone), /7:10am/);
    assert.match(await answer(null, gone), /7:20am/);
    assert.match(await answer(null, { dropped: { home: [{ tripId: 'b1', dep: at('07:10') - DAY }] } }), /7:10am/); // yesterday's
    // The belled one, known to the server only.
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    await s.call('DELETE', `/api/reminders/${id}?reason=cancelled`);
    const target = { key: 'o1', legs: rideLegs() };
    const bell = { trip: 'home', kind: 'track', at: at('06:45'), atStop: null, pinned: true, target, bellId: id };
    assert.doesNotMatch(await answer(bell), /7:10am/);
    assert.match(await answer(bell), /7:20am/);
    // Walking, also with the question open: on to the 7:20, not leave times.
    const walking = { ...bell, kind: 'leaving', atStop: at('07:05') };
    const shown = await answer(walking);
    assert.match(shown, /Walking|At the stop/);
    assert.doesNotMatch(shown, /7:10am|Leave/);
    s.world.clock = at('07:12');
    assert.doesNotMatch(await answer({ ...walking, asking: { dep: at('07:10') } }), /Did you get on|7:10am|Leave/);
    // Not for the rest of the day: half an hour after the cancelled departure.
    s.world.bus2 = ['07:55', '08:10']; s.world.orangeSchedules = [['o9', '08:15', '08:32']];
    s.world.clock = at('07:39');
    assert.match(JSON.parse(await answer(walking))[0].head, /^Departs in/);
    s.world.clock = at('07:41');
    assert.match(JSON.parse(await answer(walking))[0].head, /^Leave/);
  } finally { await s.close(); }
});

test('the widget and a share of a cancelled belled ride', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.clock = at('06:50');
    const legs = [{ tripId: 'b1', label: 'Bus 132', route: '132', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o1', label: 'Orange', route: 'Orange', dep: at('07:33'), arr: at('07:50') }];
    const bell = { trip: 'home', kind: 'track', at: at('06:45'), pinned: true, target: { key: 'o1', legs } };
    const walking = { ...bell, kind: 'leaving', atStop: at('06:55') };
    const widget = async state => (await s.call('POST', '/api/widget', { trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state })).json();
    const share = async () => (await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state: bell })).json();
    const a = await share();
    const b = await share();
    s.world.skipped = B1_OFF;
    const view = await widget(bell);
    assert.match(view.entries[0].head, /^Leave/);
    const walk = await widget(walking);
    assert.ok(walk.entries[0].head.length > 0);
    assert.doesNotMatch(JSON.stringify(walk.entries), /7:10am/);
    const answer = await (await s.call('GET', `/api/shares/${a.id}`)).json();
    assert.deepEqual([answer.status, answer.end.reason], ['ended', 'cancelled']);
    assert.equal((await s.call('DELETE', `/api/shares/${b.id}?reason=cancelled`, undefined, null, { authorization: `Bearer ${b.secret}` })).status, 204);
    assert.deepEqual((await (await s.call('GET', `/api/shares/${b.id}`)).json()).end.reason, 'cancelled');
  } finally { await s.close(); }
});

// ---------- the ridden vehicle skips the drop-off ----------

test('a followed ride, the train skips the drop-off: one push, an urgent card, held to the ETA, no "Arrived"', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    const { id } = await (await s.call('POST', '/api/rides', followed({ activity: { token: 'ab'.repeat(32) } }))).json();
    await s.app.tick();
    s.world.clock = at('07:35');
    s.world.skipped = [['o1', 'place-state', 'SKIPPED']];
    s.world.rideStops = { o1: [['place-state', 'State', '07:50']] };
    await s.app.tick();
    const skips = () => s.sent.filter(p => p.kind === 'skipped');
    assert.equal(skips().length, 1);
    assert.equal(skips()[0].tag, `ride:${id}:1`);
    assert.match(skips()[0].title, /^Not stopping at /);
    const card = s.activity.at(-1);
    assert.deepEqual([card.event, card.priority, card.state.phase, card.state.islandText], ['update', '10', 'skipped', 'Skipped']);
    // The widget and a share say the same.
    const state = { trip: 'home', kind: 'track', at: at('07:00'), atStop: null, pinned: false, ride: { legs: s.store.get(id).ride.legs, boardedAt: at('07:10') } };
    const view = await (await s.call('POST', '/api/widget', { trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state })).json();
    assert.match(view.entries[0].head, /^Not stopping at /);
    assert.equal(view.entries[0].late, true);
    const share = await (await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state })).json();
    assert.ok((await (await s.call('GET', `/api/shares/${share.id}`)).json()).follow.ride.legs[1].skipped);
    for (const time of ['07:45', '07:52']) { s.world.clock = at(time); await s.app.tick(); }
    assert.equal(skips().length, 1);
    assert.ok(s.store.get(id), 'held to the ETA');
    const eta = s.store.get(id).ride.legs[1].arr + 10 * 60_000;
    s.world.clock = eta;
    await s.app.tick();
    assert.equal(s.store.get(id), null);
    const end = s.activity.at(-1);
    assert.deepEqual([end.event, end.state.phase, end.dismissAt], ['end', 'skipped', eta / 1000]);
    assert.ok(s.sent.every(p => !/get off|stops to/.test(p.title)));
  } finally { await s.close(); }
});

test('a followed ride, a skipped stop restored: the normal card returns', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    await s.call('POST', '/api/rides', followed({ activity: { token: 'ab'.repeat(32) } }));
    await s.app.tick();
    s.world.clock = at('07:35');
    s.world.skipped = [['o1', 'place-state', 'SKIPPED']];
    await s.app.tick();
    assert.equal(s.activity.at(-1).state.phase, 'skipped');
    s.world.clock = at('07:36');
    s.world.skipped = null;
    await s.app.tick();
    assert.equal(s.activity.at(-1).state.phase, 'riding');
  } finally { await s.close(); }
});

test('a CANCELLED connection first seen 4 min after its departure: re-planned by the server, widget and share, never "Not stopping at"', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const legs = [{ tripId: 'b1', label: 'Bus 132', route: '132', dep: at('07:10'), arr: at('07:25') }, { tripId: 'o1', label: 'Orange', route: 'Orange', dep: at('07:33'), arr: at('07:50') }];
    const state = { trip: 'home', kind: 'track', at: at('07:00'), atStop: null, pinned: false, ride: { legs, boardedAt: at('07:10') } };
    const made = await (await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state })).json();
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    s.world.clock = at('07:37');
    s.world.skipped = O1_OFF;
    const view = await (await s.call('POST', '/api/widget', { trips: [trip], stopSlackMinutes: 1, oneOffAt: null, override: null, lastUsed: null, state })).json();
    assert.equal(view.entries[0].note, 'Cancelled 7:33am');
    const { follow } = await (await s.call('GET', `/api/shares/${made.id}`)).json();
    assert.deepEqual([follow.ride.legs[1].tripId, follow.ride.legs[1].skipped], ['o2', undefined]);
    await s.app.tick();
    assert.deepEqual(plan(s).map(p => [p.kind, p.title]), [['cancelled', '7:33am Orange Line cancelled']]);
    assert.ok(s.sent.every(p => !/Not stopping/.test(p.title)));
    assert.equal(s.store.get(id).ride.legs[1].tripId, 'o2');
  } finally { await s.close(); }
});

test('the first bus already cancelled at the first check, timed by the train: known by `firstTrip`', async () => {
  for (const [extra, count] of [[{ firstTrip: 'b1', dep: at('07:10') }, 1], [{}, 0]]) {
    const s = await setup();
    try {
      withNext(s.world);
      s.world.clock = at('06:40');
      s.world.skipped = B1_OFF;
      assert.equal((await s.call('POST', '/api/reminders', reminder(extra))).status, 201);
      await s.app.tick();
      assert.equal(cancels(s).length, count, JSON.stringify(extra));
    } finally { await s.close(); }
  }
  const s = await setup();
  try {
    for (const firstTrip of ['', 'x'.repeat(201), 7]) {
      const res = await s.call('POST', '/api/reminders', reminder({ firstTrip }));
      assert.deepEqual([res.status, (await res.json()).error], [400, 'firstTrip is invalid']);
    }
  } finally { await s.close(); }
});

test('a reminder marked cancelled is kept while the MBTA fails, until its departure', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.clock = at('06:40');
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    await s.app.tick();
    assert.equal((await s.call('DELETE', `/api/reminders/${id}?reason=cancelled`)).status, 204);
    s.world.failing = true;
    s.world.clock = at('06:45');
    await s.app.tick();
    assert.ok(s.store.get(id)?.cancelled);
    assert.equal(cancels(s).length, 0);
    s.world.failing = false;
    s.world.clock = at('06:46');
    await s.app.tick();
    assert.equal(cancels(s).length, 1);
    assert.equal(s.store.get(id), null);
    // Still failing at the departure: dropped quietly.
    const again = await (await s.call('POST', '/api/reminders', reminder({ requestId: 'again' }))).json();
    await s.app.tick();
    await s.call('DELETE', `/api/reminders/${again.id}?reason=cancelled`);
    s.world.failing = true;
    s.world.clock = at('07:11');
    await s.app.tick();
    assert.equal(s.store.get(again.id), null);
    assert.equal(cancels(s).length, 1);
  } finally { await s.close(); }
});

test('/bells leaves out an auto-bell reminder marked cancelled', async () => {
  const s = await setup();
  try {
    s.world.clock = at('03:30');
    withB2(s);
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '08:10' }));
    for (const time of ['04:10', '06:14']) { s.world.clock = at(time); await s.app.tick(); }
    const [rem] = autoRems(s);
    const bells = async () => (await (await s.call('POST', '/api/bells', { subscription: subscription() })).json()).bells.map(b => b.id);
    assert.deepEqual(await bells(), [rem.id]);
    await s.call('DELETE', `/api/reminders/${rem.id}?reason=cancelled`);
    assert.ok(s.store.get(rem.id).cancelled);
    assert.deepEqual(await bells(), []);
  } finally { await s.close(); }
});

test('a cancelled belled ride is remembered by its id until the end of the service day', async () => {
  const s = await setup();
  try {
    withNext(s.world);
    s.world.clock = at('06:40');
    const known = async id => (await (await s.call('GET', `/api/reminders/${id}`)).json()).cancelled;
    const { id } = await (await s.call('POST', '/api/reminders', reminder())).json();
    await s.app.tick();
    assert.equal(await known(id), false);
    s.world.skipped = B1_OFF;
    s.world.clock = at('06:42');
    await s.app.tick();
    assert.equal(s.store.get(id), null);
    assert.equal(await known(id), true);
    assert.equal(await known('other'), false);
    // Told by the app.
    s.world.skipped = null;
    const two = await (await s.call('POST', '/api/reminders', reminder({ requestId: 'two' }))).json();
    await s.call('DELETE', `/api/reminders/${two.id}?reason=cancelled`);
    assert.equal(await known(two.id), true);
    // The bell turned off by hand: nothing to remember.
    const three = await (await s.call('POST', '/api/reminders', reminder({ requestId: 'three' }))).json();
    await s.call('DELETE', `/api/reminders/${three.id}`);
    assert.equal(await known(three.id), false);
    // The widget and a share of that bell, the record of the bus gone from the MBTA: leave times, over.
    s.world.clock = at('07:12');
    const target = { key: 'o1', legs: rideLegs() };
    const state = { trip: 'home', kind: 'track', at: at('06:40'), atStop: null, pinned: true, target, bellId: id };
    const heads = async st => (await (await s.call('POST', '/api/widget', widgetBody(st))).json()).entries.map(e => e.head).join();
    assert.match(await heads({ ...state, bellId: 'other' }), /Did you get on/);
    assert.doesNotMatch(await heads(state), /Did you get on/);
    const share = await (await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state })).json();
    assert.equal((await (await s.call('GET', `/api/shares/${share.id}`)).json()).end.reason, 'cancelled');
    s.world.clock = at('03:00') + 24 * 3600_000;
    await s.app.tick();
    assert.equal(await known(id), false);
  } finally { await s.close(); }
});

// ---------- a followed ride kept after its last connection ----------

// Followed, re-planned to the 7:39 (the 7:33 cancelled), then on the last walk (7:57; eta 8:06).
async function walkedHome(s, extra = {}) {
  s.world.clock = at('07:12');
  s.world.orange2 = '07:39';
  const { id } = await (await s.call('POST', '/api/rides', followed({ ride: { boardedAt: at('07:10'), legs: rideLegs() }, ...extra }))).json();
  await s.app.tick();
  s.world.clock = at('07:13');
  s.world.skipped = O1_OFF;
  await s.app.tick();
  // The MBTA forgets both the cancellation and the train that has arrived.
  s.world.skipped = null;
  s.world.orange2 = null;
  s.world.clock = at('07:57');
  await s.app.tick();
  return id;
}

for (const memory of [false, true]) {
  test(`a followed ride on its last walk is kept until 5 min past the ETA, quietly, also after a restart (${memory ? 'memory' : 'SQLite'} store)`, async () => {
    const s = await setup({ memory });
    try {
      const rideId = await walkedHome(s, { activity: { token: 'ab'.repeat(32) } });
      assert.equal(s.store.get(rideId).keptUntil, at('08:11'));
      assert.equal(s.activity.filter(a => a.event === 'end').length, 1);
      const [pushes, cards, calls] = [s.sent.length, s.activity.length, s.world.calls.length];
      const restarted = await s.serve();
      for (const time of ['07:58', '08:05', '08:09']) {
        s.world.clock = at(time);
        await restarted.app.tick();
      }
      assert.deepEqual([s.sent.length, s.activity.length, s.world.calls.length], [pushes, cards, calls], 'no pushes, no MBTA requests');
      s.world.clock = at('07:58');
      const read = await restarted.call('GET', `/api/rides/${rideId}`);
      assert.deepEqual([read.status, (await read.json()).ride.legs.map(l => l.tripId)], [200, ['b1', 'o2']]);
      const view = await (await restarted.call('POST', '/api/widget', widgetBody(closedState({ rideId })))).json();
      assert.equal(view.entries[0].head, 'Arrive in 8 min'); // 8:06, the 7:39's
      // Not a ride being followed any more: not listed, not counted.
      const p = await (await restarted.call('POST', '/api/pending', { subscription: subscription() })).json();
      assert.deepEqual(p.entries, []);
      for (let i = 0; i < 5; i++) assert.equal((await restarted.call('POST', '/api/reminders', reminder({ requestId: `r${i}`, leaveBy: at('09:00') }))).status, 201);
      assert.equal((await restarted.call('DELETE', `/api/rides/${rideId}`)).status, 204);
      assert.equal(s.store.get(rideId), null);
    } finally { await s.close(); }
  });
}

test('a kept ride: gone at its time; a PUT or a re-post judges it again (no second "Arrived"); a new card token is ended', async () => {
  const s = await setup();
  try {
    const rideId = await walkedHome(s, { activity: { token: 'ab'.repeat(32) } });
    const ride = s.store.get(rideId).ride;
    assert.equal((await s.call('PUT', `/api/rides/${rideId}`, { ride })).status, 204);
    assert.equal(s.store.get(rideId).keptUntil, undefined);
    await s.app.tick();
    assert.equal(s.store.get(rideId).keptUntil, at('08:11'));
    const again = await (await s.call('POST', '/api/rides', followed({ ride }))).json();
    assert.equal(again.id, rideId);
    await s.app.tick();
    assert.equal(s.activity.filter(a => a.event === 'end').length, 1);
    await s.call('PUT', `/api/rides/${rideId}`, { activity: { token: 'cd'.repeat(32) } });
    await s.app.tick();
    assert.deepEqual([s.activity.filter(a => a.event === 'end').length, s.activity.at(-1).token], [2, 'cd'.repeat(32)]);
    s.world.clock = at('08:11');
    await s.app.tick();
    assert.equal(s.store.get(rideId), null);
  } finally { await s.close(); }
});

test('a kept ride isn\'t "riding this trip" for the auto-bell, and doesn\'t fill the per-phone limit of rides', async () => {
  const s = await setup();
  try {
    await walkedHome(s);
    for (let i = 1; i <= 5; i++) {
      const r = await s.call('POST', '/api/rides', followed({ ride: { boardedAt: at('07:10') + i * 60_000, legs: rideLegs() } }));
      assert.equal(r.status, 201, `ride ${i}`);
    }
    for (const e of s.store.forEndpoint(subscription().endpoint)) if (!e.keptUntil) s.store.delete(e.id);
    // 8:00: the schedule's lookup and bell in one (the target an hour on).
    s.world.clock = at('08:00');
    await s.call('PUT', '/api/auto-bells', autoBells({ days: [3], arriveBy: '09:10' }));
    s.world.bus2 = ['08:10', '08:25'];
    s.world.orange = '08:33';
    s.world.orangeArr = '08:50';
    for (const time of ['08:00', '08:01']) { s.world.clock = at(time); await s.app.tick(); }
    assert.equal(autoRems(s).length, 1);
  } finally { await s.close(); }
});

// A ride's record dropped for a dead subscription or card: its shares keep the re-plan.
for (const [what, extra, fail] of [['its push subscription gone', {}, w => { w.sendStatus = 410; }], ['its card gone, alerts off', { alerts: false, activity: { token: 'ab'.repeat(32) } }, w => { w.activityStatus = 410; }]]) {
  test(`a followed ride, ${what}: its shares keep the re-planned ride`, async () => {
    const s = await setup();
    try {
      s.world.clock = at('07:12');
      s.world.orange2 = '07:39';
      const { id: rideId } = await (await s.call('POST', '/api/rides', followed({ ride: { boardedAt: at('07:10'), legs: rideLegs() }, ...extra }))).json();
      await s.app.tick();
      const share = await (await s.call('POST', '/api/shares', { trip, name: 'Lucas', slack: 1, state: closedState({ rideId }) })).json();
      s.world.clock = at('07:13');
      s.world.skipped = O1_OFF;
      fail(s.world);
      await s.app.tick();
      assert.equal(s.store.get(rideId), null);
      assert.equal(s.store.shareGet(share.id).state.ride.legs[1].tripId, 'o2');
    } finally { await s.close(); }
  });
}

test('the widget uses the server\'s record only for a trip with the same legs', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const { id: rideId } = await (await s.call('POST', '/api/rides', followed({ ride: { boardedAt: at('07:10'), legs: rideLegs() } }))).json();
    s.world.skipped = O1_OFF;
    await s.app.tick();
    s.world.orange2 = null;
    s.world.clock = at('07:42'); // the 7:39 has left and is no longer listed: only the record has it
    const arrive = async t => (await (await s.call('POST', '/api/widget', { ...widgetBody(closedState({ rideId })), trips: [t] })).json()).entries[0].arrive;
    assert.equal(await arrive(trip), 'arrive 8:06am');
    // The trip edited to leave at another stop, under the same id.
    const edited = { ...trip, legs: trip.legs.map(l => (l.route === 'Orange' ? { ...l, alight: 'place-dwnxg' } : l)) };
    assert.notEqual(await arrive(edited), 'arrive 8:06am');
  } finally { await s.close(); }
});

test('a routine PUT with `since` and no notes keeps the server\'s cancellation notes', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:12');
    s.world.orange2 = '07:39';
    const { id } = await (await s.call('POST', '/api/rides', followed())).json();
    s.world.skipped = O1_OFF;
    await s.app.tick();
    const { cancelled, ...rest } = s.store.get(id).ride;
    assert.ok(cancelled);
    assert.equal((await s.call('PUT', `/api/rides/${id}`, { ride: { ...rest, since: { leg: 1, at: at('07:12') } } })).status, 204);
    assert.deepEqual(s.store.get(id).ride.cancelled, cancelled);
  } finally { await s.close(); }
});

test('the tick forgets cancelled bells after their service day', async () => {
  const s = await setup();
  try {
    s.world.clock = at('07:00');
    s.store.cancelledAdd('r1', at('08:00'));
    await s.app.tick();
    assert.equal(s.store.cancelledGet('r1', 0), true);
    s.world.clock = at('08:00');
    await s.app.tick();
    assert.equal(s.store.cancelledGet('r1', 0), false);
  } finally { await s.close(); }
});
