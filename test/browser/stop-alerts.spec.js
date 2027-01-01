// Stop alerts: a tracked ride is posted to the push server (stubbed at https://push.test; Push
// API stubbed too), updated when its vehicles change and deleted on Cancel. Without permission
// the ride card offers "Turn on stop alerts". Home to office: bus 132 7:08 → 7:22, Orange
// 7:32 → 7:47 (every 6 min).
import { test, expect } from '@playwright/test';
import { openApp, tick, tickTo, riding, openSetupPage } from './helpers.js';

const PUSH = 'https://push.test';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

// The Push API with notification permission `permission` (a tap's prompt grants it).
function pushStub() {
  return ({ server, permission }) => {
    localStorage.setItem('t-minus:push-server', JSON.stringify(server));
    window.notificationPermission = permission;
    Object.defineProperty(window.Notification, 'permission', { configurable: true, get: () => window.notificationPermission });
    window.Notification.requestPermission = async () => (window.notificationPermission = 'granted');
    const sub = { endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } };
    const pushManager = { getSubscription: async () => null, subscribe: async () => ({ toJSON: () => sub }) };
    Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', { get: () => Promise.resolve({ pushManager }) });
  };
}

async function fakeServer(page) {
  const calls = [];
  await page.context().route(`${PUSH}/**`, async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    calls.push({ method: req.method(), path, body: req.postDataJSON?.() ?? null });
    if (path === '/vapid') return route.fulfill({ json: { publicKey: 'BAAA' } });
    if (req.method() === 'POST') return route.fulfill({ status: 201, json: { id: 'ride1' } });
    return route.fulfill({ status: 204 });
  });
  return calls;
}

const card = page => page.locator('.row.ride');
const rideCalls = calls => calls.filter(c => c.path.startsWith('/rides'));

async function ride(page, permission) {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { server: PUSH, permission });
  await openApp(page, { time: '07:00' });
  await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
  await tick(page, 1000);
  await tickTo(page, '07:09');
  await expect(page.locator('.ride-head')).toHaveText(riding('Bus 132')); // off at 7:22am
  return calls;
}

test('with notifications allowed, the ride is posted, updated on a vehicle change, and deleted on Cancel', async ({ page }) => {
  const calls = await ride(page, 'granted');
  await expect.poll(() => rideCalls(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /rides']);
  const post = rideCalls(calls)[0].body;
  expect(post.subscription.endpoint).toBe('https://push.example/1');
  expect(post.tripName).toBe('Home to office');
  expect(post.ride.legs.map(l => l.tripId)).toEqual(['132in-0708', 'OLin-0732']);
  expect(post.ride.legs[1].every).toBe('6'); // no Orange predictions: the server shows "~" times too
  expect(post.ride.boardedAt).toBe(Date.parse('2026-10-05T07:08:00-04:00'));
  await expect(card(page).getByRole('button', { name: 'Turn on stop alerts' })).toHaveCount(0);
  // On the Orange Line, a different train: the server's copy is updated.
  await tickTo(page, '07:39');
  await card(page).getByRole('button', { name: 'On a different train?' }).click();
  await card(page).getByRole('button', { name: 'Orange ~7:38am' }).click();
  await tick(page, 1000);
  await expect.poll(() => rideCalls(calls).at(-1)).toMatchObject({ method: 'PUT', path: '/rides/ride1' });
  expect(rideCalls(calls).at(-1).body.ride.legs[1].dep).toBe(Date.parse('2026-10-05T07:38:00-04:00'));
  await card(page).getByRole('button', { name: 'Cancel trip' }).click();
  await expect.poll(() => rideCalls(calls).at(-1)).toMatchObject({ method: 'DELETE', path: '/rides/ride1' });
});

test('without permission, "Turn on stop alerts" asks for it, then the ride is posted', async ({ page }) => {
  const calls = await ride(page, 'default');
  const btn = card(page).getByRole('button', { name: 'Turn on stop alerts' });
  await expect(btn).toBeVisible();
  expect(rideCalls(calls)).toEqual([]);
  await btn.click();
  await tick(page, 1000);
  await expect.poll(() => rideCalls(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /rides']);
  await expect(btn).toHaveCount(0);
});

test('with notifications denied, no button and nothing posted', async ({ page }) => {
  const calls = await ride(page, 'denied');
  await tick(page, 2000);
  await expect(card(page).getByRole('button', { name: 'Turn on stop alerts' })).toHaveCount(0);
  expect(rideCalls(calls)).toEqual([]);
});

test('deleting a ride\'s alerts in Pending notifications keeps them off until Turn on stop alerts', async ({ page }) => {
  const calls = await ride(page, 'granted');
  await expect.poll(() => rideCalls(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /rides']);
  await openSetupPage(page, 'developer');
  await page.locator('#setup').getByRole('button', { name: 'Pending notifications' }).click();
  // No subscription on this stub: the ride's alert is the app's own copy only.
  const localCard = page.locator('#setup .card.pn.warn');
  await expect(localCard.locator('.det')).toHaveText('The server isn\'t following this ride (lost or already done).');
  await localCard.getByRole('button', { name: 'Delete stop alerts for Home to office' }).click();
  await expect(localCard).toHaveCount(0);
  await page.locator('#setup').getByRole('button', { name: 'Back' }).click(); // to Developer
  await page.locator('#setup').getByRole('button', { name: 'Back' }).click();
  await page.locator('#setup-done').click();
  await tick(page, 30_000);
  expect(rideCalls(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /rides', 'DELETE /rides/ride1']); // not posted again
  await card(page).getByRole('button', { name: 'Turn on stop alerts' }).click();
  await expect.poll(() => rideCalls(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /rides', 'DELETE /rides/ride1', 'POST /rides']);
  await expect(card(page).getByRole('button', { name: 'Turn on stop alerts' })).toHaveCount(0);
});

test('opened again: the server is asked for its ride before anything is written over it', async ({ page }) => {
  const calls = await ride(page, 'granted');
  await expect.poll(() => rideCalls(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /rides']);
  const sent = rideCalls(calls)[0].body.ride;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.context().route(`${PUSH}/rides/*`, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    calls.push({ method: 'GET', path: new URL(route.request().url()).pathname });
    await held;
    // The server's ride: on the 7:38.
    const bus = sent.legs[0];
    const train = { ...sent.legs[1], tripId: 'OLin-0738', dep: Date.parse('2026-10-05T07:38:00-04:00'), arr: Date.parse('2026-10-05T07:53:00-04:00'), picked: true };
    return route.fulfill({ json: { ride: { ...sent, legs: [bus, train] } }, headers: { 'access-control-allow-origin': '*' } });
  });
  // Something this page would send again (as after a change of notification settings).
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('t-minus:en-route'));
    for (const s of Object.values(all)) s.alert.sync = s.alert.sync.replace('|true|', '|false|');
    localStorage.setItem('t-minus:en-route', JSON.stringify(all));
  });
  await page.reload();
  await expect.poll(() => rideCalls(calls).some(c => c.method === 'GET')).toBe(true);
  await tick(page, 2000);
  expect(rideCalls(calls).map(c => c.method)).toEqual(['POST', 'GET']);
  release();
  await expect.poll(async () => { await tick(page, 1000); return rideCalls(calls).at(-1).method; }).toBe('PUT');
  expect(rideCalls(calls).at(-1).body.ride.legs[1].tripId).toBe('OLin-0738');
  await expect(card(page)).toContainText('7:38am');
});

// A followed ride, reloaded with the server slow to answer about it.
async function heldRide(page) {
  const calls = await ride(page, 'granted');
  await expect.poll(() => rideCalls(calls).map(c => `${c.method} ${c.path}`)).toEqual(['POST /rides']);
  await expect.poll(() => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('t-minus:en-route')))[0].alert?.id)).toBe('ride1');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.context().route(`${PUSH}/rides/*`, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    calls.push({ method: 'GET', path: new URL(route.request().url()).pathname });
    await held;
    return route.fulfill({ status: 404, json: {}, headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
  });
  const gets = () => calls.filter(c => c.method === 'GET' && c.path.startsWith('/rides/')).map(c => c.path);
  return { calls, gets, release };
}

test('back in the app while the server is still asked from before: asked again afterwards', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => !!window.isHidden }));
  const { gets, release } = await heldRide(page);
  const away = hidden => page.evaluate(h => { window.isHidden = h; document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await page.reload();
  await expect.poll(gets).toEqual(['/rides/ride1']);
  await away(true);
  await page.clock.setSystemTime(await page.evaluate(() => Date.now() + 61_000)); // no timers: the request is still out
  await away(false);
  expect(gets()).toHaveLength(1);
  release();
  await expect.poll(gets).toEqual(['/rides/ride1', '/rides/ride1']);
  await tick(page, 2000);
  expect(gets()).toHaveLength(2); // once
});

test('another trip picked while the server is asked about one: asked about that one too', async ({ page }) => {
  const { gets, release } = await heldRide(page);
  await page.route(`${PUSH}/reminders/*`, route => route.fulfill({ json: { cancelled: false }, headers: { 'access-control-allow-origin': '*' } }));
  // A bell past its departure on the other trip.
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('t-minus:en-route'));
    const dep = Date.now() - 60_000;
    all.office = { kind: 'track', at: dep - 600_000, pinned: true, bell: true, target: { key: 'k', legs: [{ tripId: 'k', label: 'Orange', dep, arr: dep + 900_000 }, { tripId: 'k2', label: 'Bus 132', dep: dep + 1_200_000, arr: dep + 1_800_000 }] } };
    localStorage.setItem('t-minus:en-route', JSON.stringify(all));
    localStorage.setItem('t-minus:reminders', JSON.stringify({ 'office/k': { id: 'r9', bell: true, dep, leaveBy: dep - 300_000 } }));
  });
  await page.reload();
  await expect.poll(gets).toEqual(['/rides/ride1']);
  const asked = page.waitForRequest(`${PUSH}/reminders/r9`, { timeout: 2000 });
  await page.locator('#toggle select').selectOption('1');
  await asked;
  release();
});
