// Shared setup for the browser specs: a commute config, a matching fake MBTA scenario, and
// helpers to open the app at a given time and move the page clock.
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { fakeMbta, series } from './fake-mbta.js';

// The unit tests' commute (bus 132 + Orange Line both ways), with the labels and colors
// setup stores on each leg.
export const CONFIG = (() => {
  const cfg = JSON.parse(readFileSync(new URL('../fixtures/bus-orange.json', import.meta.url), 'utf8'));
  cfg.trips.forEach((t, i) => { t.id = ['home', 'office'][i]; }); // the app's trip ids
  for (const t of cfg.trips) {
    for (const l of t.legs) {
      if (l.kind === 'transit') Object.assign(l, l.route === '132' ? { label: 'Bus 132', color: 'FFC72C' } : { label: 'Orange', color: 'ED8B00' });
    }
  }
  return cfg;
})();

export const MONDAY = '2026-10-05';
// Epoch ms of a local time on the test Monday ('07:12' or '07:12:30').
export const at = (t, date = MONDAY) => new Date(`${date}T${t.length === 5 ? `${t}:00` : t}-04:00`).getTime();

// Weekday service for both trips (stop ids as in CONFIG; Orange uses child platforms so the
// parent-station mapping is exercised). Home to office: bus 132 every 28 min from 5:44 (14-min
// ride), Orange every 6 min from 5:20 (15-min ride). Office to home: Orange from 5:23, bus 132
// every 28 min from 5:50 (12-min ride). Pass `live` to give every trip predictions.
export function commute({ live } = {}) {
  return {
    trips: [
      ...series({ prefix: '132in', route: '132', direction: 1, first: '05:44', every: 28, count: 40, stops: [['25996', 0], ['25997', 4], ['5991', 14]], live }),
      ...series({ prefix: 'OLin', route: 'Orange', direction: 0, first: '05:20', every: 6, count: 190, stops: [['70036', 0], ['70022', 15]], live }),
      ...series({ prefix: 'OLout', route: 'Orange', direction: 1, first: '05:23', every: 6, count: 190, stops: [['70023', 0], ['70036', 15]], live }),
      ...series({ prefix: '132out', route: '132', direction: 0, first: '05:50', every: 28, count: 40, stops: [['9326', 0], ['15982', 12]], live }),
    ],
    alerts: [],
  };
}

// Records Screen Wake Lock requests/releases instead of touching the screen: window.wakeHeld.
export const WAKE_STUB = () => {
  window.wakeHeld = false;
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
    window.wakeHeld = true;
    return { released: false, release() { this.released = true; window.wakeHeld = false; return Promise.resolve(); } };
  } } });
};

// Opens the app at `time` (local, on `date`) with `config` saved and the fake MBTA serving
// `scenario`; waits for the first rows unless `waitForRows` is false. The server's MBTA proxy
// is unreachable (the app calls the fake MBTA directly) unless `proxy` gives its answers
// (`mbta.serveProxy`).
// `map`: the main screen's map shown (2026-11-12). Off by default: its vehicle polls every 10 s
// make long clock jumps slow, so specs about other things start with it hidden ("Show map ▾").
export async function openApp(page, { time = '07:00', date = MONDAY, config = CONFIG, scenario = commute(), waitForRows = true, init, proxy = null, map = false, url = '/' } = {}) {
  const now = at(time, date);
  const mbta = await fakeMbta(page.context(), scenario, { now });
  if (proxy) await mbta.serveProxy(page, proxy);
  else await page.route(/\/mbta\/\w+\?/, route => route.abort());
  // The push server's "Show nearby" digest is unreachable unless a spec stubs it (page.route),
  // so specs never call Railway and setup takes its MBTA fallback.
  await page.context().route(/\/nearby\?/, route => route.abort());
  await page.addInitScript(c => { if (c && !localStorage.getItem('t-minus:config')) localStorage.setItem('t-minus:config', c); },
    config ? JSON.stringify(config) : null);
  if (!map) await page.addInitScript(() => { if (localStorage.getItem('t-minus:mapHidden') == null) localStorage.setItem('t-minus:mapHidden', 'true'); });
  if (init) await page.addInitScript(init);
  await page.clock.install({ time: now });
  await page.goto(url);
  if (waitForRows) {
    await page.locator('.row').first().waitFor();
    await tick(page, 1000);
  }
  return mbta;
}

// A trip of `commute()` the MBTA marks cancelled at both its stops (`patch`: other fields on top).
export const cancelTrip = (t, patch = {}) => Object.assign(t, { live: true, cancelled: t.route === 'Orange' ? ['70036', '70022'] : ['25996', '5991'], ...patch });
export const tripOf = (scenario, id) => scenario.trips.find(t => t.id === id);
// A belled ride cancelled earlier, as the page keeps it (core.js cancelledEntry); a reload keeps its changes.
export const seedCancelled = (page, dep) => page.addInitScript(dep => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  const leg = (tripId, label, d) => ({ tripId, route: label, label, dep: d, arr: d + 840_000 });
  localStorage.setItem('t-minus:cancelled', JSON.stringify({ home: [{ legs: [leg('132in-gone', 'Bus 132', dep), leg('x', 'Orange', dep + 1440_000)], firstDep: dep, belled: true }] }));
}, dep);

// Advances the page clock (timers fire), then lets the fake API's replies and the render land.
export async function tick(page, ms) {
  await page.clock.runFor(ms);
  await page.waitForTimeout(100);
}

// Pauses the page clock (it runs in real time after `page.clock.install`) a moment ahead of now.
// `pauseAt` only goes forward, and the clock keeps running between reading `Date.now()` and the
// pause, so on a slow runner a 10 ms lead was already in the past ("Cannot fast-forward to the
// past"): read the time again and retry with a longer lead.
// It pauses every page of the context, and their clocks drift apart (8 s in share.spec.js): the latest counts.
export async function pauseClock(page) {
  for (const lead of [50, 500, 2000]) {
    try {
      const clocks = await Promise.all(page.context().pages().map(p => p.evaluate(() => Date.now())));
      await page.clock.pauseAt(Math.max(...clocks) + lead);
      return;
    } catch (e) {
      if (!/fast-forward to the past/.test(e.message) || lead === 2000) throw e;
    }
  }
}

// Runs `fn` with the page clock paused, then lets it run again: for clicks on what the once-a-second
// redraw replaces (on a slow runner the button detaches before the click, or between press and
// release, which is no click). Not around axe: it waits on page timers.
export async function frozen(page, fn) {
  await pauseClock(page);
  await fn();
  await page.clock.resume();
}

// Advances the page clock to a local time on the test day (timers, polls and renders run).
export async function tickTo(page, time, date = MONDAY) {
  const now = await page.evaluate(() => Date.now());
  const target = at(time, date);
  if (target > now) await tick(page, target - now);
}

// `tickTo` for a long way on an open map: 10 s hops, each due timer firing once per hop, so the
// polls run but not every once-a-second redraw (26 min with two pages took 38 s with `tickTo`).
export async function hopTo(page, time, date = MONDAY) {
  const target = at(time, date);
  for (;;) {
    const left = target - await page.evaluate(() => Date.now());
    if (left <= 0) break;
    await page.clock.fastForward(Math.min(left, 10_000));
  }
  await page.waitForTimeout(100);
}

export const statusText = page => page.locator('#status-text').innerText();
export const rowHeads = page => page.locator('.row .big').allInnerTexts().then(t => t.map(s => s.replace(/\s+/g, ' ').trim()));

// The first row's position, read in the page in one go: a locator's boundingBox() is null when the
// once-a-second redraw replaces the row between finding and measuring it.
export const firstRow = page => page.evaluate(() => {
  const { x, y, width, height } = document.querySelector('.row').getBoundingClientRect();
  return { x, y, width, height };
});

// A one-finger drag from (x, y) down by dy px, as real touch events (Chromium's CDP input).
// Returns release(), which lifts the finger; pass { release: true } to lift it at once.
export async function drag(page, [x, y], dy, { release = false, steps = 10 } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await touch('touchStart', [{ x, y }]);
  for (let i = 1; i <= steps; i++) await touch('touchMove', [{ x, y: y + dy * i / steps }]);
  const lift = () => touch('touchEnd', []);
  if (release) await lift();
  return lift;
}

// The ride card's headline while riding: "Bus 132 · 2 stops · 12 min" (the stop count once the
// vehicle's stops are loaded; the minutes depend on how long the test took). Without a count, also
// "Next stop: get off" (only the drop-off left).
export const riding = (vehicle, stops = null) => stops == null
  ? new RegExp(`^(${vehicle} · (\\d+ stops? · )?(\\d+|<1) min|Next stop: get off)$`)
  : new RegExp(`^${vehicle} · ${stops} stops? · (\\d+|<1) min$`);

// Auto-route options (setup.js): cards like the rows. `optionLines` is a collapsed card's head
// and route strip; `pickOption` expands one and taps its button ("See departures" / "Review and
// save").
export const planOptions = page => page.locator('#setup #plan-options > .row');
export const optionLines = (page, i) => planOptions(page).nth(i).locator('.opt-head, .row-toggle > .detail:not(.summary), .strip');
export async function expandOption(page, i = 0) {
  const toggle = planOptions(page).nth(i).locator('.row-toggle');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  return planOptions(page).nth(i).locator('.timeline');
}
// `action`: an option's 'Save trip' (the trip editor) or 'See departures' (a one-off).
export async function pickOption(page, i = 0, action = 'Save trip') {
  await expandOption(page, i);
  await planOptions(page).nth(i).locator('.row-foot').getByRole('button', { name: action, exact: true }).click();
}

// Commuter rail: North Station → Malden Center on the Haverhill Line (one trip, 10-min walk
// before, 5 after).
export const CR_CONFIG = {
  departureCount: 4, stopSlackMinutes: 1,
  trips: [{
    id: 'cr',
    name: 'Office to home',
    legs: [
      { kind: 'walk', minutes: 10 },
      { kind: 'transit', route: 'CR-Haverhill', direction_id: 0, stop: 'place-north', alight: 'place-mlmnl', label: 'CR Haverhill', color: '80276C' },
      { kind: 'walk', minutes: 5 },
    ],
  }],
};

// Haverhill Line trains at North Station (BNT-0000) and Malden Center (WR-0045-S):
// 2317 at 5:48pm (live, given Track 5, a per-train delay alert), 2319 at 6:15pm (no pickup at
// North Station: not shown), 2321 at 6:48pm (a flag stop at Malden Center), 2323 at 7:30pm.
export function crCommute() {
  const stops = (dep, arr) => [['BNT-0000', dep], ['WR-0045-S', arr]];
  return {
    platforms: { 'BNT-0000-05': '5' },
    trips: [
      { id: 'T2317', route: 'CR-Haverhill', direction: 0, name: '2317', stops: stops('17:48', '17:58'), live: true, track: { 'BNT-0000': 'BNT-0000-05' } },
      { id: 'T2319', route: 'CR-Haverhill', direction: 0, name: '2319', stops: stops('18:15', '18:25'), pickup: { 'BNT-0000': 1 } },
      { id: 'T2321', route: 'CR-Haverhill', direction: 0, name: '2321', stops: stops('18:48', '18:58'), dropOff: { 'WR-0045-S': 3 } },
      { id: 'T2323', route: 'CR-Haverhill', direction: 0, name: '2323', stops: stops('19:30', '19:40') },
    ],
    alerts: [
      { id: 'a-2317', effect: 'DELAY', header: 'Train 2317 is 5-10 minutes behind schedule', route: 'CR-Haverhill', trip: 'T2317' },
    ],
  };
}

// The computed color of a custom property ("--green") as getComputedStyle reports colors.
export const cssColor = (page, v) => page.evaluate(v => {
  const d = document.createElement('div');
  d.style.color = `var(${v})`;
  document.body.append(d);
  const c = getComputedStyle(d).color;
  d.remove();
  return c;
}, v);
// A row's state bar as its computed box-shadow (app.css .row: a 3 px inset shadow); NO_BAR: none.
export const stateBar = color => `${color} 3px 0px 0px 0px inset`;
export const NO_BAR = stateBar('rgba(0, 0, 0, 0)');

// Setup's sub-screens ('ride', 'permissions', 'data', 'developer'), opening setup if it's closed.
export async function openSetupPage(page, id) {
  if (await page.locator('#setup').isHidden()) await page.locator('#open-setup').click();
  await page.locator(`#setup-${id}`).click();
}
// A number control's input ("Walk to first stop"); exact: its buttons' names contain the label.
export const numberInput = (page, name) => page.locator('#setup').getByLabel(name, { exact: true });

// The Push API with a subscription already made, and the push server's address (unreachable):
// what setup needs to offer Auto-bell. An init script.
export const AUTO_BELL_STUB = () => {
  localStorage.setItem('t-minus:push-server', JSON.stringify('https://push.test'));
  Object.defineProperty(window.Notification, 'permission', { configurable: true, get: () => 'granted' });
  window.Notification.requestPermission = async () => 'granted';
  const sub = { endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } };
  const pushManager = { getSubscription: async () => ({ toJSON: () => sub }), subscribe: async () => ({ toJSON: () => sub }) };
  Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', { get: () => Promise.resolve({ pushManager }) });
};

// The push server answers everything with {}.
export const stubPushServer = page => page.context().route('https://push.test/**', route => route.fulfill({ json: {}, headers: { 'access-control-allow-origin': '*' } }));

// Walks setup's screens from the main screen (with `AUTO_BELL_STUB` and CONFIG's trips),
// calling `check(name)` on each: for the accessibility and layout specs.
export async function walkSetup(page, check) {
  await stubPushServer(page);
  const setup = page.locator('#setup');
  const button = name => setup.getByRole('button', { name, exact: true });
  const back = () => button('Back').click();
  await page.locator('#open-setup').click();
  await button('Edit trips').click();
  await expect(button('Delete Home to office')).toBeVisible();
  await check('trip list, edit mode');
  await button('Done editing trips').click();
  await openSetupPage(page, 'ride');
  await expect(numberInput(page, 'Departures shown')).toHaveValue('4');
  await check('Ride settings');
  await back();
  await openSetupPage(page, 'data');
  await button('Import').click();
  await expect(page.locator('#setup-io')).toBeVisible();
  await check('Data, import box');
  await back();
  await openSetupPage(page, 'developer');
  await expect(button('Reload app')).toBeVisible();
  await check('Developer');
  await back();
  await setup.locator('.trip-row .item').first().click();
  await expect(setup.locator('.leg-item').first()).toContainText('toward');
  await check('trip editor');
  await button('Edit legs').click();
  await expect(button('Remove leg 1')).toBeVisible();
  await check('trip editor, legs edit mode');
  await button('Done editing legs').click();
  await setup.locator('#trip-when').click();
  await expect(setup.getByLabel('Until')).toBeVisible();
  await check('When to show, a window');
  await back();
  await setup.locator('#trip-timing').click();
  await expect(setup.getByRole('radio').first()).toBeChecked();
  await check('Leave-by based on');
  await back();
  await setup.locator('#trip-autobell').click();
  await setup.getByLabel('Mon').check();
  await expect(setup.getByLabel('Arrive by')).toHaveValue('09:00');
  await check('Auto-bell');
  await back();
  await button('Cancel').click();
  await button('+ Plan a trip').click();
  await expect(numberInput(page, 'Walk to first stop')).toHaveValue('5 min');
  await check('planner');
}
