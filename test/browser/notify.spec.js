// The bell: leave-time reminders through the push server (stubbed here at https://push.test;
// Push API stubbed too). Home to office at 6:50: the 7:08 bus 132 means leave by 7:02.
import { test, expect } from '@playwright/test';
import { openApp, tick, tickTo, commute, at } from './helpers.js';

const PUSH = 'https://push.test';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

// The Push API (permission, the service worker's pushManager) and the push server's address.
function pushStub({ supported = true, server = PUSH } = {}) {
  return ({ supported, server }) => {
    if (server != null) localStorage.setItem('t-minus:push-server', JSON.stringify(server));
    if (!supported) { delete window.PushManager; return; }
    // Not yet asked (the headless shell says 'denied', which pins without notifications).
    Object.defineProperty(window.Notification, 'permission', { configurable: true, get: () => 'default' });
    window.Notification.requestPermission = async () => 'granted';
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
    calls.push({ method: req.method(), path, search: new URL(req.url()).search, body: req.postDataJSON?.() ?? null });
    const cors = { 'access-control-allow-origin': '*' };
    if (path === '/vapid') return route.fulfill({ json: { publicKey: 'BAAA' }, headers: cors });
    if (req.method() === 'POST') return route.fulfill({ status: 201, json: { id: 'r1', headsUps: [10, 5] }, headers: cors });
    return route.fulfill({ status: 204, headers: cors });
  });
  return calls;
}

const firstRow = page => page.locator('.row').first();

// The bell ("🔔 Track"): pins the ride and sets its reminders where notifications work.
const bell = (row, name = 'Track') => row.getByRole('button', { name, exact: true });

// A late bell (past the leave-by, before the departure): the reminder is still set, with the
// departure, so the server starts the card at "Departs in" and asks at the departure.
test('a bell past the leave-by still sets the reminder, with the departure', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '07:04' }); // leave by 7:02, bus at 7:08
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect(firstRow(page).locator('.track-btn.on')).toHaveText('Tracking');
  await expect.poll(() => calls.find(c => c.method === 'POST')?.body).toMatchObject({
    key: '132in-0708', leaveBy: Date.parse('2026-10-05T07:02:00-04:00'), dep: Date.parse('2026-10-05T07:08:00-04:00'),
  });
});

test('the bell sets a reminder: Tracking on the button, a bell on the collapsed row; tap again to cancel', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  const on = firstRow(page).locator('.track-btn.on');
  await expect(on).toHaveText('Tracking');
  await expect(on).toHaveAttribute('aria-pressed', 'true');
  await expect(firstRow(page)).toHaveClass(/tracked/);
  const post = calls.find(c => c.method === 'POST');
  expect(post.path).toBe('/reminders');
  expect(post.body).toMatchObject({ key: '132in-0708', timingIdx: 0, tripName: 'Home to office', leaveBy: Date.parse('2026-10-05T07:02:00-04:00'), stopSlackMinutes: 1 });
  expect(post.body.subscription.endpoint).toBe('https://push.example/1');
  expect(post.body.trip.legs).toHaveLength(5);
  // Collapsed, a bell beside the badge; other rows have none.
  await firstRow(page).locator('.big').click();
  await expect(firstRow(page).locator('.summary .bell')).toHaveCount(1);
  await expect(page.locator('.row').nth(1).locator('.bell')).toHaveCount(0);
  // Kept across a reload, also past the leave-by (until the boarding question closes).
  await page.reload();
  await page.locator('.row').first().waitFor();
  await tick(page, 12 * 60_000 + 1000); // 7:02:01
  await expect(firstRow(page).locator('.summary .bell')).toHaveCount(1);
  await firstRow(page).click();
  await bell(firstRow(page), 'Tracking').click();
  await expect(bell(firstRow(page))).toBeVisible();
  await expect(page.locator('.bell, .row.tracked')).toHaveCount(0);
  expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/reminders/r1' });
});

test('one bell at a time: another departure\'s bell cancels the first one\'s reminder', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect(firstRow(page).locator('.track-btn.on')).toHaveCount(1);
  const second = page.locator('.row').nth(1);
  await second.click();
  await bell(second).click();
  await expect.poll(() => calls.some(c => c.method === 'DELETE' && c.path === '/reminders/r1')).toBe(true);
  await expect.poll(() => calls.filter(c => c.method === 'POST' && c.path === '/reminders').length).toBe(2);
  await expect(page.locator('.row.tracked')).toHaveCount(1);
  await expect(page.locator('.track-btn.on')).toHaveCount(1);
});

test('without push (a Safari tab), the bell pins only, with a hint; without a server, too', async ({ page }) => {
  await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: false, server: PUSH });
  await openApp(page, { time: '06:50' });
  await firstRow(page).click();
  await expect(firstRow(page).locator('.push-hint')).toHaveCount(0);
  await bell(firstRow(page)).click();
  await expect(firstRow(page).locator('.track-btn.on')).toHaveText('Tracking');
  await expect(firstRow(page).locator('.push-hint')).toHaveText('Notifications are off: tracking in the app only. Add to Home Screen to get them.');
});

test('no push server configured: the bell pins only', async ({ page }) => {
  await page.addInitScript(pushStub(), { supported: true, server: '' });
  await openApp(page, { time: '06:50' });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect(firstRow(page).locator('.push-hint')).toHaveText('Notifications are off: tracking in the app only.');
  await expect(page.locator('#enroute')).toContainText('Tracking');
});

test('a server error shows a toast with Retry; the pin stays', async ({ page }) => {
  await page.context().route(`${PUSH}/**`, route => route.fulfill({ status: 500, json: { error: 'trip is invalid' }, headers: { 'access-control-allow-origin': '*' } }));
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect(page.locator('#toast')).toContainText("Couldn't set the reminder: trip is invalid");
  await expect(bell(firstRow(page), 'Tracking')).toBeEnabled();
  await expect(firstRow(page).locator('.summary .bell')).toHaveCount(0);
});

test('reminders from before the bell ("Notify me", no pin) are cancelled at load', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('t-minus:reminders', JSON.stringify({ 'home/132in-0708': { id: 'old', leaveBy: Date.now() + 600_000, headsUps: [5], timingIdx: 0, key: '132in-0708' } }));
    }
  });
  await openApp(page, { time: '06:50' });
  await expect.poll(() => calls.some(c => c.method === 'DELETE' && c.path === '/reminders/old')).toBe(true);
  await expect(page.locator('.bell')).toHaveCount(0);
});

// Setup's "Send test notification in 10 s": the server sends it; nothing is stored here.
const testButton = page => page.getByRole('button', { name: 'Send test notification in 10 s' });
async function openSetupScreen(page) {
  await page.locator('#open-setup').click();
  await page.locator('#setup-done').waitFor();
}

test('setup sends a test notification through the server', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await openSetupScreen(page);
  await testButton(page).click();
  await expect(page.locator('#toast span')).toHaveText('Test notification in 10 s. Lock the phone to check.');
  await expect(page.locator('#toast button')).toBeHidden();
  const post = calls.find(c => c.method === 'POST');
  expect(post).toMatchObject({ path: '/test-push', body: { subscription: { endpoint: 'https://push.example/1' } } });
});

test('setup test notification: disabled with a hint without push', async ({ page }) => {
  await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: false, server: PUSH });
  await openApp(page, { time: '06:50' });
  await openSetupScreen(page);
  await expect(testButton(page)).toBeDisabled();
  await expect(page.locator('#setup .push-hint:not(.reset-note)')).toHaveText('Add to Home Screen to get notifications.');
});

test('setup test notification: absent without a push server', async ({ page }) => {
  await page.addInitScript(pushStub(), { supported: true, server: '' });
  await openApp(page, { time: '06:50' });
  await openSetupScreen(page);
  await expect(page.locator('#setup-done')).toBeVisible();
  await expect(testButton(page)).toHaveCount(0);
});

test('Reset in setup cancels pending reminders on the server', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await setReminder(page, firstRow(page));
  await page.locator('#open-setup').click();
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: 'Delete all trips and settings' }).click();
  await expect.poll(() => calls.some(c => c.method === 'DELETE' && c.path === '/reminders/r1')).toBe(true);
});

async function setReminder(page, row) {
  await row.click();
  await bell(row).click();
  await expect(row.locator('.track-btn.on')).toBeVisible();
  await expect(row.locator('.summary .bell, .track-btn.on')).toHaveCount(1);
}
const posted = calls => calls.some(c => c.method === 'POST' && c.path === '/reminders');

for (const name of ['Leaving now', 'At the stop']) {
  test(`${name} with the bell keeps its reminder, marked started (no more leave alerts)`, async ({ page }) => {
    const calls = await fakeServer(page);
    await page.addInitScript(pushStub(), { supported: true, server: PUSH });
    await openApp(page, { time: '06:50' });
    await setReminder(page, firstRow(page));
    await expect.poll(() => posted(calls)).toBe(true);
    await page.locator('#enroute').getByRole('button', { name, exact: true }).click();
    await expect.poll(() => calls.some(c => c.method === 'PUT' && c.path === '/reminders/r1')).toBe(true);
    // The at-stop time: now, or now + the 5-min walk (the page clock runs on: within a minute).
    const atStop = calls.find(c => c.method === 'PUT').body.started.atStop - Date.parse(`2026-10-05T${name === 'At the stop' ? '06:50' : '06:55'}:00-04:00`);
    expect(atStop >= 0 && atStop < 60_000).toBe(true);
    expect(calls.some(c => c.method === 'DELETE')).toBe(false);
    await expect(page.locator('.track-btn.on')).toHaveCount(1);
  });
}

test('answering the boarding question deletes the reminder (Yes boards)', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await setReminder(page, firstRow(page));
  await expect.poll(() => posted(calls)).toBe(true);
  await tickTo(page, '07:08:30');
  await expect(page.locator('#enroute')).toContainText('Did you get on the 7:08am Bus 132?');
  expect(calls.some(c => c.method === 'DELETE')).toBe(false);
  await page.locator('#enroute').getByRole('button', { name: 'Yes' }).click();
  await expect(page.locator('.row.ride')).toHaveCount(1);
  await expect.poll(() => calls.some(c => c.method === 'DELETE' && c.path === '/reminders/r1')).toBe(true);
});

test('I got on cancels the reminders; its Undo sets them again', async ({ page }) => {
  // Office to home at 5:43pm (see rides-more.spec.js): a reminder on the next ride, then the 5:41pm train.
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '17:43' });
  const row = page.locator('.row:not(.missed)').first();
  await setReminder(page, row);
  await expect.poll(() => posted(calls)).toBe(true);
  const post = calls.find(c => c.method === 'POST' && c.path === '/reminders');
  await page.locator('#rows').getByRole('button', { name: 'Show previous rides ▾', exact: true }).click();
  await page.locator('.row.prev', { hasText: '5:41pm' }).locator('.row-toggle').click();
  await page.getByRole('button', { name: 'I got on the 5:41pm Orange' }).click();
  await expect.poll(() => calls.some(c => c.method === 'DELETE' && c.path === '/reminders/r1')).toBe(true);
  await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => calls.filter(c => c.method === 'POST' && c.path === '/reminders').length).toBe(2);
  const again = calls.filter(c => c.method === 'POST' && c.path === '/reminders')[1];
  expect(again.body).toMatchObject({ key: post.body.key, leaveBy: post.body.leaveBy, timingIdx: post.body.timingIdx });
  await expect(page.locator('.row.ride')).toHaveCount(0);
  await expect(page.locator('.row.tracked')).toHaveCount(1);
});

test('a cancelled belled ride: the bell goes off, the row stays muted, one DELETE with reason=cancelled', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  const scenario = commute();
  await openApp(page, { time: '06:50', scenario });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect(firstRow(page).locator('.track-btn.on')).toHaveText('Tracking');
  // The server's way to know a cancellation before its first look (timed by another leg too).
  expect(calls.find(c => c.method === 'POST' && c.path === '/reminders').body.firstTrip).toBe('132in-0708');
  const bus = scenario.trips.find(t => t.id === '132in-0708');
  Object.assign(bus, { live: true, cancelled: ['25996', '5991'] });
  await tickTo(page, '06:53');
  const row = page.locator('.row.cancelled');
  await expect(row.locator('.big')).toHaveText('Cancelled · 7:08am');
  await expect(row.locator('button')).toHaveCount(0);
  await expect(page.locator('.bell, .row.tracked')).toHaveCount(0);
  await expect.poll(() => calls.filter(c => c.method === 'DELETE').map(c => c.path + c.search)).toEqual(['/reminders/r1?reason=cancelled']);
  // Kept across a reload, then gone 5 minutes after it was due.
  await page.reload();
  await expect(page.locator('.row.cancelled')).toHaveCount(1);
  await tickTo(page, '07:14');
  await expect(page.locator('.row.cancelled')).toHaveCount(0);
});

// Two rides can share a key (the timing vehicle's trip): each cancelled first bus is kept.
test('a second cancelled ride with the same key does not replace the first', async ({ page }) => {
  await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await page.addInitScript(([dep, eta]) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    const leg = (tripId, route, d, a) => ({ tripId, route, label: route, dep: d, arr: a });
    localStorage.setItem('t-minus:cancelled', JSON.stringify({ home: [{ key: '132in-0708', legs: [leg('132in-gone', '132', dep, dep + 840000), leg('x', 'Orange', dep + 1440000, eta - 600000)], firstDep: dep, eta, timingIdx: 0, belled: true }] }));
  }, [at('06:52'), at('07:41')]);
  const scenario = commute();
  await openApp(page, { time: '06:50', scenario });
  const row = page.locator('.row:not(.cancelled)').first();
  await row.click();
  await bell(row).click();
  await expect(row.locator('.track-btn.on')).toHaveText('Tracking');
  Object.assign(scenario.trips.find(t => t.id === '132in-0708'), { live: true, cancelled: ['25996', '5991'] });
  await tickTo(page, '06:53');
  await expect(page.locator('.row.cancelled .big')).toHaveText(['Cancelled · 6:52am', 'Cancelled · 7:08am']);
});

test('a cancelled ride that comes back is a normal row again, without its bell', async ({ page }) => {
  await fakeServer(page);
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  const scenario = commute();
  await openApp(page, { time: '06:50', scenario });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect(firstRow(page).locator('.track-btn.on')).toHaveText('Tracking');
  const bus = scenario.trips.find(t => t.id === '132in-0708');
  Object.assign(bus, { live: true, cancelled: ['25996', '5991'] });
  await tickTo(page, '06:53');
  await expect(page.locator('.row.cancelled')).toHaveCount(1);
  bus.cancelled = [];
  await tickTo(page, '06:55');
  await expect(page.locator('.row.cancelled')).toHaveCount(0);
  await expect(firstRow(page)).toContainText('7:02am'); // the 7:08's leave-by
  await expect(page.locator('.bell, .row.tracked')).toHaveCount(0);
});

// The app closed through the whole cancellation; the MBTA dropped its record, so only the schedule's
// copy of the bus is left. The server knows (GET /reminders/:id).
async function reopened(page, time, { answer, hang = false, init = null } = {}) {
  const calls = await fakeServer(page);
  await page.context().route(`${PUSH}/reminders/*`, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    calls.push({ method: 'GET', path: new URL(route.request().url()).pathname, search: '' });
    if (hang) return; // never answers
    if (!answer) return route.abort();
    return route.fulfill({ json: answer, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect(firstRow(page).locator('.track-btn.on')).toHaveText('Tracking');
  await expect.poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('t-minus:reminders') ?? '{}')).length)).toBe(1);
  const url = page.url();
  await page.goto('/manifest.json');
  await page.clock.setSystemTime(at(time));
  if (init) await page.addInitScript(init); // after the page clock, which replaces some globals
  await page.goto(url);
  return calls;
}
const notice = page => page.locator('.cancel-notice');
const question = page => page.locator('#enroute').getByText('Did you get on');

test('a belled bus cancelled while the app was closed: the server is asked, and a notice shows instead of the question', async ({ page }) => {
  const calls = await reopened(page, '07:15', { answer: { cancelled: true } });
  await tick(page, 2000);
  await expect(notice(page).locator('span')).toHaveText('Your 7:08am bus was cancelled');
  await expect(question(page)).toHaveCount(0);
  await expect(page.locator('.row.cancelled, .row.ride, .bell')).toHaveCount(0);
  expect(calls.filter(c => c.method === 'GET' && c.path === '/reminders/r1')).toHaveLength(1);
  // Closed: gone, also after a reload.
  await notice(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.row').first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test('the notice goes by itself 30 min after the departure', async ({ page }) => {
  await reopened(page, '07:36', { answer: { cancelled: true } });
  await tick(page, 2000);
  await expect(notice(page)).toHaveCount(1);
  await tickTo(page, '07:38:30');
  await expect(notice(page)).toHaveCount(0);
});

test('reopened within 5 min of the departure: the muted row, then nothing', async ({ page }) => {
  await reopened(page, '07:10', { answer: { cancelled: true } });
  await tick(page, 2000);
  await expect(page.locator('.row.cancelled .big')).toHaveText('Cancelled · 7:08am');
  await expect(notice(page)).toHaveCount(0);
  await tickTo(page, '07:14');
  await expect(page.locator('.row.cancelled')).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
});

for (const [what, opts] of [['says it was not cancelled', { answer: { cancelled: false } }], ['is unreachable', {}], ['does not answer', { hang: true }]]) {
  test(`reopened after the departure, the server ${what}: the question`, async ({ page }) => {
    await reopened(page, '07:10', opts);
    if (opts.hang) { await tick(page, 1000); await expect(question(page)).toHaveCount(0); await page.waitForTimeout(3200); }
    await tick(page, 2000);
    await expect(question(page)).toHaveCount(1);
    await expect(notice(page)).toHaveCount(0);
  });
}

test('a belled trip that wasn\'t the one shown at launch: the server is asked when it is', async ({ page }) => {
  const calls = await fakeServer(page);
  await page.context().route(`${PUSH}/reminders/*`, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    calls.push({ method: 'GET', path: new URL(route.request().url()).pathname, search: '' });
    return route.fulfill({ json: { cancelled: true }, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.addInitScript(pushStub(), { supported: true, server: PUSH });
  await openApp(page, { time: '06:50' });
  await firstRow(page).click();
  await bell(firstRow(page)).click();
  await expect.poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('t-minus:reminders') ?? '{}')).length)).toBe(1);
  await page.locator('#toggle select').selectOption('1');
  const url = page.url();
  await page.goto('/manifest.json');
  await page.clock.setSystemTime(at('07:15'));
  await page.goto(url);
  await tick(page, 2000);
  expect(calls.filter(c => c.method === 'GET' && c.path === '/reminders/r1')).toHaveLength(0);
  await page.locator('#toggle select').selectOption('0');
  await tick(page, 2000);
  await expect(page.locator('.cancel-notice span')).toHaveText('Your 7:08am bus was cancelled');
  await expect(page.locator('#enroute').getByText('Did you get on')).toHaveCount(0);
});

test('the server asked without AbortSignal.timeout: the page goes on by itself', async ({ page }) => {
  await reopened(page, '07:10', { answer: { cancelled: false }, init: () => { delete AbortSignal.timeout; } });
  await tick(page, 2000);
  await expect(question(page)).toHaveCount(1);
});
