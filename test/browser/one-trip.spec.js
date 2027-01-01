// One trip at a time (DESIGN.md "One trip at a time"): "Replace <trip>?" before tracking another
// trip while one is under way, silent endings otherwise, the retried DELETEs and the sweep of
// leftover rides. The push server (stubbed at https://push.test) keeps state: rides are one per
// trip id and boarding time. Home to office: bus 132 7:08 → 7:22, Orange 7:32 → 7:47, a 10-min
// walk; the other trip is "Office to home".
import { test, expect } from '@playwright/test';
import { openApp, tick, tickTo, at, pickOption, commute, CONFIG, openSetupPage } from './helpers.js';
import { series } from './fake-mbta.js';

const PUSH = 'https://push.test';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

// The Push API with notification permission `permission`; permission prompts note the event they
// came from (window.prompts).
function pushStub({ server, permission }) {
  localStorage.setItem('t-minus:push-server', JSON.stringify(server));
  window.permission = permission;
  window.prompts = [];
  Object.defineProperty(window.Notification, 'permission', { configurable: true, get: () => window.permission });
  window.Notification.requestPermission = async () => {
    window.prompts.push(window.event?.target?.id ?? null);
    return (window.permission = 'granted');
  };
  const sub = { endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } };
  const pushManager = { getSubscription: async () => ({ toJSON: () => sub }), subscribe: async () => ({ toJSON: () => sub }) };
  Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', { get: () => Promise.resolve({ pushManager }) });
}

// The planner's answer for Oak Grove → State (the one-off).
const TIMED_OAK_STATE = () => ({ from: 'Oak Grove', to: 'State', timed: true, options: [{
  legs: [{ route: 'Orange', also: [], direction_id: 0, stop: 'place-ogmnl', alight: 'place-state', stopName: 'Oak Grove', alightName: 'State', stops: 8 }],
  transfers: [], minutes: 15, walkBefore: 0, walkAfter: 0, leave: at('07:02'), arrive: at('07:28'),
  deps: [{ dep: at('07:08'), arr: at('07:23'), source: 'scheduled' }],
}] });

// `failDeletes` / `failPosts`: answered 503. `holdDeletes` / `holdPosts` / `holdPuts`: not
// answered until `release()`. `log`: every call.
async function fakeServer(page) {
  const server = { log: [], rides: new Map(), bells: [], failDeletes: false, failPosts: false, holdDeletes: false, holdPosts: false, holdPuts: false, held: [], n: 0 };
  server.release = () => { server.holdDeletes = server.holdPosts = server.holdPuts = false; for (const f of server.held.splice(0)) f(); };
  const hold = () => new Promise(r => server.held.push(r));
  await page.context().route(`${PUSH}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname, method = req.method();
    const body = req.postDataJSON?.() ?? null;
    server.log.push({ method, path, search: url.search, body });
    const headers = { 'access-control-allow-origin': '*' };
    const answer = (status, json) => route.fulfill({ status, headers, ...(json && { json }) });
    if (path === '/vapid') return answer(200, { publicKey: 'BAAA' });
    if (path === '/bells') return answer(200, { bells: server.bells });
    if (path === '/plan') return answer(200, TIMED_OAK_STATE());
    if (method === 'DELETE') {
      if (server.holdDeletes) await hold();
      if (server.failDeletes) return answer(503, { error: 'down' });
      if (path.startsWith('/rides/')) for (const [k, id] of server.rides) if (path === `/rides/${id}`) server.rides.delete(k);
      return answer(204);
    }
    if (method === 'POST' && path === '/rides') {
      const key = `${body.trip.id}/${body.ride.boardedAt}`;
      if (!server.rides.has(key)) server.rides.set(key, `ride${++server.n}`);
      const id = server.rides.get(key);
      if (server.holdPosts) await hold();
      if (server.failPosts) return answer(503, { error: 'down' });
      return answer(201, { id });
    }
    if (method === 'PUT' && server.holdPuts) await hold();
    if (method === 'POST' && path === '/reminders') return answer(201, { id: `r${++server.n}`, headsUps: [10, 5] });
    return answer(204);
  });
  return server;
}

const calls = (server, method, prefix = '/') => server.log.filter(c => c.method === method && c.path.startsWith(prefix));
const deletes = server => calls(server, 'DELETE').map(c => c.path + c.search);
const dialog = page => page.locator('#replace-ask');
const bar = page => page.locator('#enroute');
const toast = page => page.locator('#toast');
const card = page => page.locator('.row.ride');
const stored = (page, key) => page.evaluate(k => JSON.parse(localStorage.getItem(k)), `t-minus:${key}`);
const tracked = async page => Object.keys(await stored(page, 'en-route') ?? {});
const picked = page => page.locator('#toggle select');
const select = async (page, i) => { await picked(page).selectOption(String(i)); await tick(page, 1000); };
const inBar = async (page, name) => { await bar(page).getByRole('button', { name, exact: true }).click(); await tick(page, 1000); };
const answerDialog = async (page, name) => { await dialog(page).getByRole('button', { name, exact: true }).click(); await tick(page, 1000); };

// The first row still to catch, expanded; its Track button tapped.
async function track(page) {
  const row = page.locator('#rows .row:not(.missed):not(.prev)').first();
  if (await row.locator('.row-toggle').getAttribute('aria-expanded') !== 'true') await row.locator('.row-toggle').click();
  await row.getByRole('button', { name: 'Track', exact: true }).click();
  await tick(page, 1000);
}
// "Show previous rides", the first expanded, "I got on".
async function gotOn(page) {
  await page.getByRole('button', { name: 'Show previous rides ▾' }).click();
  await page.locator('.row.prev .row-toggle').first().click();
  await page.locator('.row.prev').getByRole('button', { name: /^I got on/ }).click();
  await tick(page, 1000);
}

async function start(page, { permission = 'granted', time = '07:00', init = null, seed = null, scenario = commute() } = {}) {
  const server = await fakeServer(page);
  await page.addInitScript(pushStub, { server: PUSH, permission });
  if (seed) await page.addInitScript(s => { if (localStorage.getItem('t-minus:seeded')) return; localStorage.setItem('t-minus:seeded', '1'); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v)); }, seed);
  await openApp(page, { time, scenario, ...(init && { init }) });
  return server;
}
// Home to office boarded (bus 132 7:08) and its stop alerts posted (with notifications).
async function board(page) {
  await inBar(page, 'At the stop');
  await tickTo(page, '07:08:30');
  await expect(card(page)).toBeVisible();
}
async function riding(page, opts) {
  const server = await start(page, opts);
  await board(page);
  await expect.poll(async () => (await stored(page, 'en-route')).home.alert?.id).toBe('ride1');
  return server;
}

test('tracking another trip while riding asks first; Replace ends the ride and tracks the new one', async ({ page }) => {
  const server = await riding(page);
  await select(page, 1);
  await expect(dialog(page)).toBeHidden(); // picking a trip never asks
  const before = await stored(page, 'en-route');
  await track(page);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('heading')).toHaveText('Replace Home to office?');
  await expect(dialog(page).locator('#replace-ask-text')).toHaveText("You're riding it now. Its alerts will stop.");
  expect(await stored(page, 'en-route')).toEqual(before);
  expect(deletes(server)).toEqual([]);
  await answerDialog(page, 'Replace');
  await expect.poll(() => deletes(server)).toEqual(['/rides/ride1']);
  expect(await tracked(page)).toEqual(['office']);
  expect((await stored(page, 'en-route')).office.bell).toBe(true);
  await expect.poll(async () => Object.keys(await stored(page, 'reminders') ?? {}).map(k => k.split('/')[0])).toEqual(['office']);
  expect(calls(server, 'POST', '/reminders')).toHaveLength(1);
});

test('Cancel, Escape and the backdrop change nothing', async ({ page }) => {
  const server = await riding(page);
  await select(page, 1);
  const before = await stored(page, 'en-route');
  for (const close of [
    () => dialog(page).getByRole('button', { name: 'Cancel' }).click(),
    () => page.keyboard.press('Escape'),
    () => page.mouse.click(10, 10),
  ]) {
    await track(page);
    await expect(dialog(page)).toBeVisible();
    await close();
    await tick(page, 1000);
    await expect(dialog(page)).toBeHidden();
    expect(await stored(page, 'en-route')).toEqual(before);
    expect(await stored(page, 'reminders') ?? {}).toEqual({});
  }
  expect(deletes(server)).toEqual([]);
  expect(calls(server, 'POST', '/reminders')).toEqual([]);
});

test('"Leaving now", "At the stop", "I got on" and Yes ask while another trip is under way', async ({ page }) => {
  await riding(page);
  await select(page, 1);
  const before = await stored(page, 'en-route');
  for (const tap of [() => inBar(page, 'Leaving now'), () => inBar(page, 'At the stop'), () => gotOn(page)]) {
    await tap();
    await expect(dialog(page)).toBeVisible();
    await answerDialog(page, 'Cancel');
    expect(await stored(page, 'en-route')).toEqual(before);
  }
  // The other trip's boarding question (a bell the server set).
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('t-minus:en-route'));
    const now = Date.now();
    all.office = { kind: 'track', at: now, pinned: true, bell: true, target: { key: 'k', legs: all.home.ride.legs }, asking: { dep: now - 60_000 } };
    localStorage.setItem('t-minus:en-route', JSON.stringify(all));
  });
  await tick(page, 1000);
  await inBar(page, 'Yes');
  await expect(dialog(page)).toBeVisible();
  await answerDialog(page, 'Replace');
  expect(await tracked(page)).toEqual(['office']);
  expect((await stored(page, 'en-route')).office.ride).toBeTruthy();
});

test('the text says where you are: on the way to the stop, at the stop', async ({ page }) => {
  await start(page);
  await inBar(page, 'Leaving now');
  await select(page, 1);
  await inBar(page, 'At the stop');
  await expect(dialog(page).locator('#replace-ask-text')).toHaveText("You're on your way to the stop.");
  await answerDialog(page, 'Cancel');
  await select(page, 0);
  await inBar(page, 'At the stop');
  await expect(dialog(page)).toBeHidden(); // the trip under way itself
  await select(page, 1);
  await inBar(page, 'Leaving now');
  await expect(dialog(page).locator('#replace-ask-text')).toHaveText("You're at the stop.");
});

test('no dialog: the other trip only belled (its bell and reminder go)', async ({ page }) => {
  const server = await start(page);
  await track(page);
  await expect.poll(async () => Object.keys(await stored(page, 'reminders') ?? {}).length).toBe(1);
  await select(page, 1);
  await inBar(page, 'At the stop');
  await expect(dialog(page)).toBeHidden();
  expect(await tracked(page)).toEqual(['office']);
  expect(await stored(page, 'reminders')).toEqual({});
  await expect.poll(() => deletes(server)).toEqual(['/reminders/r1']);
});

test('no dialog: the other ride is on its final walk; it is ended', async ({ page }) => {
  const server = await riding(page);
  await tickTo(page, '07:50');
  await select(page, 1);
  await inBar(page, 'At the stop');
  await expect(dialog(page)).toBeHidden();
  expect(await tracked(page)).toEqual(['office']);
  await expect.poll(() => deletes(server)).toEqual(['/rides/ride1']);
});

test('"I got on" after Replace: Undo brings the replaced ride back, shown and posted again', async ({ page }) => {
  const server = await riding(page);
  await select(page, 1);
  await gotOn(page);
  await answerDialog(page, 'Replace');
  expect(await tracked(page)).toEqual(['office']);
  await expect(toast(page)).toContainText('Tracking started');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await tick(page, 2000);
  expect(await tracked(page)).toEqual(['home']);
  await expect(picked(page)).toHaveValue('0');
  await expect(card(page)).toBeVisible();
  await expect.poll(() => calls(server, 'POST', '/rides').filter(c => c.body.trip.id === 'home')).toHaveLength(2);
});

// iOS Safari outside the Home Screen app: no Notification API (CI's WebKit, 2026-12-23: the tap did nothing).
test('no Notification API: the question still opens, and Replace works', async ({ page }) => {
  await openApp(page, { time: '07:00', init: () => { delete window.Notification; } });
  expect(await page.evaluate(() => 'Notification' in window)).toBe(false);
  await inBar(page, 'At the stop');
  await picked(page).selectOption('1');
  await inBar(page, 'At the stop');
  await expect(page.locator('#replace-ask-text')).toHaveText("You're at the stop.");
  await page.locator('#replace-ask-ok').click();
  await expect(page.locator('#replace-ask')).toBeHidden();
  await expect.poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('t-minus:en-route'))))).toEqual(['office']);
});
test('an older Undo toast goes with the next start', async ({ page }) => {
  await start(page);
  await inBar(page, 'At the stop');
  await inBar(page, 'Cancel');
  await expect(toast(page)).toContainText('Tracking cancelled');
  await picked(page).selectOption('1');
  await bar(page).getByRole('button', { name: 'At the stop' }).click();
  expect(await toast(page).isHidden()).toBe(true); // at once, not by its 5 s timeout
});

test('the tapped row gone by the time of Replace: the old ride goes on', async ({ page }) => {
  const server = await riding(page);
  await select(page, 1);
  await track(page);
  await expect(dialog(page)).toBeVisible();
  await tickTo(page, '07:50'); // past that row's Orange
  await answerDialog(page, 'Replace');
  await expect(toast(page)).toHaveText('That ride has left');
  expect(await tracked(page)).toEqual(['home']);
  expect(deletes(server)).toEqual([]);
});

test('the shown trip stays while the dialog is open (a window starting)', async ({ page }) => {
  await start(page, { time: '11:55' });
  await select(page, 1);
  await inBar(page, 'At the stop');
  await select(page, 0);
  await inBar(page, 'At the stop');
  await expect(dialog(page)).toBeVisible();
  await tickTo(page, '12:01');
  await expect(picked(page)).toHaveValue('0');
  await answerDialog(page, 'Cancel');
  await expect(picked(page)).toHaveValue('1'); // and then it switches
});

test('notifications not asked yet: Replace\'s tap asks', async ({ page }) => {
  await start(page, { permission: 'default' });
  await board(page);
  await select(page, 1);
  await track(page);
  expect(await page.evaluate(() => window.prompts)).toEqual([]);
  await answerDialog(page, 'Replace');
  expect(await page.evaluate(() => window.prompts)).toEqual(['replace-ask-ok']);
});

test('a DELETE that fails is sent again every 30 s, across a reload, until the server has it', async ({ page }) => {
  const server = await riding(page);
  server.failDeletes = true;
  await card(page).getByRole('button', { name: 'Cancel trip' }).click();
  await expect.poll(() => deletes(server)).toEqual(['/rides/ride1']);
  await tick(page, 20_000);
  expect(deletes(server)).toHaveLength(1);
  await tick(page, 20_000);
  await expect.poll(() => deletes(server)).toHaveLength(2);
  await page.reload();
  await page.locator('.row').first().waitFor();
  server.failDeletes = false;
  await tick(page, 40_000);
  await expect.poll(async () => await stored(page, 'push-deletes')).toEqual([]);
  expect(deletes(server).length).toBeGreaterThanOrEqual(3);
});

test('a reminder\'s ?reason=started survives the retry', async ({ page }) => {
  const server = await start(page);
  await inBar(page, 'At the stop');
  server.failDeletes = true;
  server.bells = [{ id: 'b1', tripRef: 'home', key: 'k', legs: [], leaveBy: at('07:05'), dep: at('07:08'), headsUps: [], timingIdx: 0 }];
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => deletes(server)).toEqual(['/reminders/b1?reason=started']);
  await tick(page, 40_000);
  await expect.poll(() => deletes(server)).toEqual(['/reminders/b1?reason=started', '/reminders/b1?reason=started']);
});

test('Undo of Cancel trip with its DELETE failed: the same ride id comes back and is not deleted', async ({ page }) => {
  const server = await riding(page);
  server.failDeletes = true;
  await card(page).getByRole('button', { name: 'Cancel trip' }).click();
  await expect.poll(() => deletes(server)).toHaveLength(1);
  server.failDeletes = false;
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await tick(page, 2000);
  await expect.poll(async () => (await stored(page, 'en-route')).home.alert?.id).toBe('ride1');
  await tick(page, 60_000);
  expect(deletes(server)).toHaveLength(1);
});

test('Undo of Cancel trip with its DELETE still out: posted only once it answers', async ({ page }) => {
  const server = await riding(page);
  server.holdDeletes = true;
  await card(page).getByRole('button', { name: 'Cancel trip' }).click();
  await expect.poll(() => deletes(server)).toHaveLength(1);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await tick(page, 3000);
  expect(calls(server, 'POST', '/rides')).toHaveLength(1);
  server.release();
  await tick(page, 2000);
  await expect.poll(() => calls(server, 'POST', '/rides')).toHaveLength(2);
  await expect.poll(async () => (await stored(page, 'en-route')).home.alert?.id).toBe('ride2');
});

test('Replace while the ride is being posted: it is deleted once its id is known', async ({ page }) => {
  const server = await start(page);
  server.holdPosts = true;
  await board(page);
  await expect.poll(() => calls(server, 'POST', '/rides')).toHaveLength(1);
  await select(page, 1);
  await track(page);
  await answerDialog(page, 'Replace');
  expect(deletes(server)).toEqual([]);
  server.release();
  await tick(page, 2000);
  await expect.poll(() => deletes(server)).toEqual(['/rides/ride1']);
});

// Another next connection than the planned one: the ride is PUT again.
async function pickConnection(page) {
  await card(page).getByRole('button', { name: 'Different connection?' }).click();
  await card(page).getByRole('button', { name: /^Orange/ }).first().click();
  await tick(page, 1000);
}

test('switching the first leg while the ride is being updated: the same ride gets the new legs', async ({ page }) => {
  // A 7:02 bus too: boarded, with the 7:08 one then listed as "On a different bus?".
  const scenario = commute();
  scenario.trips.push(...series({ prefix: 'early', route: '132', direction: 1, first: '07:02', every: 1, count: 1, stops: [['25996', 0], ['25997', 4], ['5991', 14]] }));
  const server = await riding(page, { scenario });
  server.holdPuts = true;
  await pickConnection(page);
  await expect.poll(() => calls(server, 'PUT', '/rides')).toHaveLength(1);
  const { boardedAt } = (await stored(page, 'en-route')).home.ride;
  await card(page).getByRole('button', { name: 'On a different bus?' }).click();
  await card(page).getByRole('button', { name: /^Bus 132/ }).first().click();
  await tick(page, 1000);
  const { ride } = (await stored(page, 'en-route')).home;
  expect(ride.boardedAt).not.toBe(boardedAt);
  server.release();
  await tick(page, 2000);
  await expect.poll(() => calls(server, 'PUT', '/rides')).toHaveLength(2);
  const put = calls(server, 'PUT', '/rides')[1];
  expect(put.path).toBe('/rides/ride1');
  expect(put.body.ride.boardedAt).toBe(ride.boardedAt);
  expect(put.body.ride.legs.map(l => l.tripId)).toEqual(ride.legs.map(l => l.tripId));
  expect(deletes(server)).toEqual([]);
  expect(calls(server, 'POST', '/rides')).toHaveLength(1);
});

test('Cancel trip while the ride is being updated: deleted once the update answers', async ({ page }) => {
  const server = await riding(page);
  server.holdPuts = true;
  await pickConnection(page);
  await expect.poll(() => calls(server, 'PUT', '/rides')).toHaveLength(1);
  await card(page).getByRole('button', { name: 'Cancel trip' }).click();
  await tick(page, 6000);
  expect(deletes(server)).toEqual([]);
  server.release();
  await expect.poll(() => deletes(server)).toEqual(['/rides/ride1']);
});

// Office to home's boarding question (a bell the server set), while Home to office rides.
async function askOffice(page) {
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('t-minus:en-route'));
    const now = Date.now();
    all.office = { kind: 'track', at: now, pinned: true, bell: true, target: { key: 'k', legs: all.home.ride.legs }, asking: { dep: now - 60_000 } };
    localStorage.setItem('t-minus:en-route', JSON.stringify(all));
  });
}

test('Replace after the boarding question closed: the old ride goes on', async ({ page }) => {
  const server = await riding(page);
  await select(page, 1);
  await askOffice(page);
  await tick(page, 1000);
  await inBar(page, 'Yes');
  await expect(dialog(page)).toBeVisible();
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('t-minus:en-route'));
    delete all.office;
    localStorage.setItem('t-minus:en-route', JSON.stringify(all));
  });
  await answerDialog(page, 'Replace');
  await expect(toast(page)).toHaveText('Question closed');
  expect(await tracked(page)).toEqual(['home']);
  expect(deletes(server)).toEqual([]);
});

test('Replace for "At the stop" after the tracked ride left: the old ride goes on', async ({ page }) => {
  const server = await riding(page);
  await select(page, 1);
  await inBar(page, 'At the stop');
  await expect(dialog(page)).toBeVisible();
  await askOffice(page); // meanwhile the belled ride departed
  await answerDialog(page, 'Replace');
  await expect(toast(page)).toHaveText('Your tracked ride has left');
  expect(await tracked(page)).toEqual(['home', 'office']);
  expect(deletes(server)).toEqual([]);
});

test('picking another trip while the ride is being posted: kept', async ({ page }) => {
  const server = await start(page);
  server.holdPosts = true;
  await board(page);
  await expect.poll(() => calls(server, 'POST', '/rides')).toHaveLength(1);
  await select(page, 1);
  server.release();
  await tick(page, 2000);
  await expect.poll(async () => (await stored(page, 'en-route')).home.alert?.id).toBe('ride1');
  expect(deletes(server)).toEqual([]);
});

test('a server bell whose DELETE is still queued is not adopted again', async ({ page }) => {
  const server = await start(page);
  await track(page);
  await expect.poll(async () => Object.keys(await stored(page, 'reminders') ?? {}).length).toBe(1);
  const state = (await stored(page, 'en-route')).home;
  server.failDeletes = true;
  await page.locator('.row.tracked').getByRole('button', { name: 'Tracking' }).click();
  await expect.poll(() => deletes(server)).toEqual(['/reminders/r1']);
  server.bells = [{ id: 'r1', tripRef: 'home', key: state.target.key, legs: state.target.legs, leaveBy: at('07:02'), dep: at('07:08'), headsUps: [], timingIdx: 0 }];
  const asked = calls(server, 'POST', '/bells').length;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => calls(server, 'POST', '/bells').length).toBeGreaterThan(asked);
  await tick(page, 1000);
  expect(await tracked(page)).toEqual([]);
  expect(await stored(page, 'reminders')).toEqual({});
});

test('a finished ride on a trip not shown is cleared 30 min after its end, with no DELETE', async ({ page }) => {
  const server = await riding(page); // arrive 7:47, the walk to 7:57, "Arrived" to 8:02
  await select(page, 1);
  await tickTo(page, '08:27');
  expect(await tracked(page)).toEqual(['home']);
  await tickTo(page, '08:35');
  await expect.poll(() => tracked(page)).toEqual([]);
  expect(deletes(server)).toEqual([]);
});

test('a finished one-off not shown leaves the picker; its share is forgotten, not ended', async ({ page }) => {
  const trip = { ...CONFIG.trips[1], id: 'oneoff01', name: 'Somewhere' };
  const legs = [{ tripId: 'a', dep: at('05:00'), arr: at('05:10') }, { tripId: 'b', dep: at('05:20'), arr: at('05:30') }];
  const server = await start(page, { seed: {
    't-minus:one-off': { trip, at: at('04:50') },
    't-minus:trip-override': { id: 'home', setAt: at('06:59') },
    't-minus:en-route': { oneoff01: { kind: 'stop', at: at('04:55'), atStop: at('04:55'), ride: { legs, boardedAt: at('05:00') } } },
    't-minus:share': { secret: 's', share: { id: 'share1', tripRef: 'oneoff01', sentAt: at('05:00') } },
  } });
  await tick(page, 2000);
  await expect(picked(page).locator('option')).toHaveText(['Home to office', 'Office to home', 'Plan a trip…']);
  expect(await stored(page, 'one-off')).toBeNull();
  expect(await tracked(page)).toEqual([]);
  expect((await stored(page, 'share')).share).toBeNull();
  expect(calls(server, 'DELETE', '/shares')).toEqual([]);
});

test('"Delete all trips and settings" with DELETEs failing: sent by the next launch', async ({ page }) => {
  const server = await riding(page);
  server.bells = [{ id: 'b9', tripRef: 'office', key: 'k', legs: [{ tripId: 'x', dep: at('17:00'), arr: at('17:10') }], leaveBy: at('16:50'), dep: at('17:00'), headsUps: [], timingIdx: 0 }];
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(async () => Object.keys(await stored(page, 'reminders') ?? {}).length).toBe(1);
  server.failDeletes = true;
  await openSetupPage(page, 'data');
  page.once('dialog', d => d.accept());
  server.bells = [];
  await page.locator('#setup').getByRole('button', { name: 'Delete all trips and settings' }).click();
  await page.locator('.empty').waitFor();
  await expect.poll(() => deletes(server).length).toBe(2); // both refused before the server is back
  server.failDeletes = false;
  const sent = deletes(server).length;
  await tick(page, 40_000);
  await expect.poll(async () => await stored(page, 'push-deletes')).toEqual([]);
  expect(deletes(server).slice(sent).sort()).toEqual(['/reminders/b9', '/rides/ride1']);
});

// The one-off, Oak Grove → State, from "Plan a trip…".
async function plan(page) {
  await page.locator('#toggle select').selectOption({ label: 'Plan a trip…' });
  const setup = page.locator('#setup');
  for (const [field, query, name] of [['from', 'oak gr', 'Oak Grove'], ['to', 'state', 'State']]) {
    await setup.locator(`#plan-${field}`).click();
    await setup.locator('#picker-search').fill(query);
    await setup.locator('.list .item', { hasText: name }).first().click();
  }
  await expect(setup).toContainText('Pick one to see its departures or save it');
  await pickOption(page, 0, 'See departures');
  await tick(page, 1000);
}

test('"See departures" asks when the one-off it replaces is under way', async ({ page }) => {
  await start(page);
  await plan(page);
  await inBar(page, 'At the stop');
  const id = (await stored(page, 'one-off')).trip.id;
  await plan(page);
  await expect(dialog(page).getByRole('heading')).toHaveText('Replace Oak Grove → State?');
  await answerDialog(page, 'Cancel');
  await expect(page.locator('#setup')).toBeVisible();
  expect((await stored(page, 'one-off')).trip.id).toBe(id);
  await pickOption(page, 0, 'See departures');
  await answerDialog(page, 'Replace');
  await expect(page.locator('#setup')).toBeHidden();
  expect((await stored(page, 'one-off')).trip.id).not.toBe(id);
  expect(await tracked(page)).toEqual([]);
});

test('"See departures" with a saved trip under way: no dialog', async ({ page }) => {
  await start(page);
  await inBar(page, 'At the stop');
  await plan(page);
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('#oneoff')).toBeVisible();
  expect(await tracked(page)).toEqual(['home']);
});
