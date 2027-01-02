// Setup's screens (DESIGN.md "Setup view"): settings save at once, focus and typed values
// survive redraws and leaving a screen, Back and scroll, the edit modes' Undo, and the
// sub-screens of the trip editor.
import { test, expect } from '@playwright/test';
import { openApp, openSetupPage, numberInput, CONFIG, AUTO_BELL_STUB, stubPushServer, tick } from './helpers.js';
import { layoutViolations } from './layout-checks.js';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

const EIGHT_TRIPS = { ...CONFIG, trips: [0, 1, 2, 3].flatMap(i => CONFIG.trips.map(t => ({ ...t, id: `${t.id}${i}`, name: `${t.name} ${i}` }))) };

const setup = page => page.locator('#setup');
const button = (page, name) => setup(page).getByRole('button', { name, exact: true });
const back = page => button(page, 'Back').click();
const toast = page => page.locator('#toast');
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')));
const openTrip = page => setup(page).locator('.trip-row .item').first().click();

async function open(page, opts) {
  await openApp(page, opts);
  await page.locator('#open-setup').click();
}
// Opens setup with the requests for `kinds` ('stops', 'routes') held until released (the MBTA's
// own: the server's proxy, asked first, fails at once). `hold()` puts the requests made from then
// on behind a new gate and returns its release. `settled()`: every released request was answered
// and what waited for it has run (nothing new for 50 ms).
async function openHeld(page, kinds, opts) {
  await openApp(page, opts);
  let gate, release, count = 0, released = 0, answered = 0;
  const hold = () => { gate = new Promise(r => { release = r; }); return release; };
  const first = hold();
  const url = new RegExp(`api-v3\\.mbta\\.com/(${kinds.join('|')})\\?`);
  await page.context().route(url, async route => { count++; await gate; released++; await route.fallback(); });
  page.on('requestfinished', r => { if (url.test(r.url())) answered++; });
  await page.locator('#open-setup').click();
  const settled = async () => {
    let before;
    do {
      await expect.poll(() => released > 0 && answered === released).toBe(true);
      before = released;
      await page.waitForTimeout(50);
    } while (released !== before || answered !== released);
  };
  return { release: first, hold, requests: () => count, settled };
}
const transitLegs = async page => (await stored(page)).trips[0].legs.filter(l => l.kind === 'transit').length;
const loadImport = async (page, cfg) => {
  await openSetupPage(page, 'data');
  await button(page, 'Import').click();
  await setup(page).locator('textarea').fill(JSON.stringify(cfg));
  await button(page, 'Load').click();
};
// A click that does not move focus first, as a real one would.
const clickInPlace = (page, name) => page.evaluate(n => [...document.querySelectorAll('#setup button')].find(b => b.textContent === n).click(), name);

test('a number setting saves at once, stays within its range, and keeps its value when emptied', async ({ page }) => {
  await open(page);
  await openSetupPage(page, 'ride');
  const departures = numberInput(page, 'Departures shown');
  await button(page, 'Increase Departures shown').click();
  expect((await stored(page)).departureCount).toBe(5);
  await button(page, 'Decrease Departures shown').click();
  await button(page, 'Decrease Departures shown').click();
  expect((await stored(page)).departureCount).toBe(3);
  await departures.fill('99');
  await departures.blur();
  await expect(departures).toHaveValue('8');
  expect((await stored(page)).departureCount).toBe(8);
  await expect(button(page, 'Increase Departures shown')).toHaveAttribute('aria-disabled', 'true');
  await departures.fill('0');
  await departures.blur();
  await expect(departures).toHaveValue('1');
  await departures.fill('');
  await departures.blur();
  await expect(departures).toHaveValue('1');
  expect((await stored(page)).departureCount).toBe(1);
});

test('focus stays on + through repeated taps, and on a half-typed field through a background redraw', async ({ page }) => {
  const { release } = await openHeld(page, ['routes']);
  await openSetupPage(page, 'ride');
  const plus = button(page, 'Increase Departures shown');
  await plus.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
  await expect(plus).toBeFocused();
  await expect(numberInput(page, 'Departures shown')).toHaveValue('7');
  const early = numberInput(page, 'Early at the stop');
  await early.focus();
  await page.keyboard.type('12');
  await page.keyboard.press('ArrowLeft');
  await early.evaluate(el => { window.oldInput = el; });
  release();
  await expect.poll(() => page.evaluate(() => !window.oldInput.isConnected)).toBe(true); // redrawn
  await expect(early).toBeFocused();
  await expect(early).toHaveValue('12');
  expect(await early.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([1, 1]);
});

test('what was typed is saved when the screen is left while the field is focused', async ({ page }) => {
  await open(page);
  await openSetupPage(page, 'ride');
  await setup(page).getByLabel('Your name').fill('Sam');
  await clickInPlace(page, 'Back');
  await expect(page.locator('#setup-ride')).toBeVisible();
  expect((await stored(page)).shareName).toBe('Sam');
  await openSetupPage(page, 'developer');
  await setup(page).getByLabel('MBTA API key (optional)').fill('k123');
  await clickInPlace(page, 'Back');
  await expect(page.locator('#setup-developer')).toBeVisible();
  expect((await stored(page)).apiKey).toBe('k123');
  await openTrip(page);
  await numberInput(page, 'Walk to first stop').fill('9');
  await clickInPlace(page, 'Save');
  await expect.poll(async () => (await stored(page)).trips[0].legs[0].minutes).toBe(9);
});

test('Back from Pending notifications lands on Developer; the list keeps its scroll position', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await page.addInitScript(AUTO_BELL_STUB);
  await stubPushServer(page);
  await open(page, { config: EIGHT_TRIPS });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBeGreaterThan(0);
  await page.evaluate(() => document.querySelector('#setup-developer').click());
  await expect(button(page, 'Reload app')).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await button(page, 'Pending notifications').click();
  await back(page);
  await expect(button(page, 'Reload app')).toBeVisible();
  await back(page);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
});

test('trips edit mode: move, delete, Undo; it ends on leaving the list, and a setting change keeps the toast', async ({ page }) => {
  await open(page);
  const names = () => setup(page).locator('.trip-row b').allTextContents();
  await button(page, 'Edit trips').click();
  await button(page, 'Move Home to office down').click();
  expect(await names()).toEqual(['Office to home', 'Home to office']);
  expect((await stored(page)).trips.map(t => t.id)).toEqual(['office', 'home']);
  await button(page, 'Delete Office to home').click();
  expect((await stored(page)).trips.map(t => t.id)).toEqual(['home']);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  expect((await stored(page)).trips.map(t => t.id)).toEqual(['office', 'home']);
  await button(page, 'Delete Office to home').click();
  await expect(toast(page)).toBeVisible();
  await openSetupPage(page, 'ride');
  await button(page, 'Increase Early at the stop').click();
  const slack = (await stored(page)).stopSlackMinutes;
  expect(slack).toBe(CONFIG.stopSlackMinutes + 1);
  await expect(toast(page)).toBeVisible();
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  expect((await stored(page)).trips.map(t => t.id)).toEqual(['office', 'home']);
  expect((await stored(page)).stopSlackMinutes).toBe(slack);
  await back(page);
  await expect(button(page, 'Edit trips')).toBeVisible();
  await expect(button(page, 'Delete Home to office')).toHaveCount(0);
});

test('Undo tapped while a typed name is uncommitted restores the trip and keeps the name', async ({ page }) => {
  await open(page);
  await button(page, 'Edit trips').click();
  await button(page, 'Delete Office to home').click();
  await openSetupPage(page, 'ride');
  await setup(page).getByLabel('Your name').fill('Sam');
  await toast(page).getByRole('button', { name: 'Undo' }).click(); // a real click: it blurs the field first
  expect((await stored(page)).trips.map(t => t.id)).toEqual(['home', 'office']);
  expect((await stored(page)).shareName).toBe('Sam');
});

test('a changed setting hides "Trips replaced", whose Undo would take it back', async ({ page }) => {
  await open(page);
  await loadImport(page, CONFIG);
  await expect(toast(page)).toContainText('Trips replaced');
  await back(page);
  await openSetupPage(page, 'ride');
  await expect(toast(page)).toBeVisible();
  await button(page, 'Increase Early at the stop').click();
  await expect(toast(page)).toBeHidden({ timeout: 1000 });
});

test('the toast\'s Undo is a 44 px target', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page);
  await button(page, 'Edit trips').click();
  await button(page, 'Delete Office to home').click();
  await expect(toast(page)).toContainText('Trip deleted');
  expect(await layoutViolations(page)).toEqual([]);
});

test('Save hides a pending Undo while it checks stops', async ({ page }) => {
  const { release } = await openHeld(page, ['stops', 'routes']);
  await openTrip(page);
  await button(page, 'Edit legs').click();
  await button(page, 'Remove leg 2').click();
  await expect(toast(page)).toContainText('Leg removed');
  await button(page, 'Save').click();
  await expect(setup(page)).toContainText('Checking stops…');
  await expect(toast(page)).toBeHidden({ timeout: 1000 });
  release();
  await expect.poll(() => transitLegs(page)).toBe(1);
});

test('while Save checks stops, Cancel is off and the edit is saved', async ({ page }) => {
  const { release } = await openHeld(page, ['stops']);
  await openTrip(page);
  await setup(page).getByLabel('Trip name').fill('Renamed');
  await button(page, 'Save').click();
  await expect(setup(page)).toContainText('Checking stops…');
  await expect(button(page, 'Cancel')).toBeDisabled();
  await clickInPlace(page, 'Cancel');
  await expect(setup(page)).toContainText('Edit trip');
  release();
  await expect(button(page, '+ Plan a trip')).toBeVisible();
  await expect(toast(page)).toBeHidden();
  expect((await stored(page)).trips[0].name).toBe('Renamed');
});

test('setup closed while stop names load does not draw over setup opened again', async ({ page }) => {
  const { release, hold, requests, settled } = await openHeld(page, ['stops']);
  await expect.poll(requests).toBeGreaterThan(0);
  await page.locator('#setup-done').click();
  hold(); // the second view's own requests stay held: only the closed view gets its answers
  await page.locator('#open-setup').click();
  await openTrip(page);
  await setup(page).getByLabel('Trip name').fill('Half typed');
  release();
  await settled();
  await expect(setup(page)).toContainText('Edit trip');
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Half typed');
});

test('an import hides a pending Undo while it checks stops', async ({ page }) => {
  const { release } = await openHeld(page, ['stops', 'routes']);
  await button(page, 'Edit trips').click();
  await button(page, 'Delete Office to home').click();
  await expect(toast(page)).toContainText('Trip deleted');
  await loadImport(page, CONFIG);
  await expect(setup(page)).toContainText('Checking stops…');
  await expect(toast(page)).toBeHidden({ timeout: 1000 });
  release();
  await expect(toast(page)).toContainText('Trips replaced');
});

test('a walk typed while "Add return trip" loads is not carried into the return trip', async ({ page }) => {
  const { release } = await openHeld(page, ['stops']);
  await openTrip(page);
  await button(page, 'Add return trip').click();
  await numberInput(page, 'Walk to first stop').fill('33'); // left focused: an uncommitted draft
  release();
  await expect(setup(page)).toContainText('Return trip for');
  await expect(numberInput(page, 'Walk to first stop')).toHaveValue('10 min');
  await button(page, 'Save').click();
  await expect.poll(async () => (await stored(page)).trips.length).toBe(3);
  expect((await stored(page)).trips[1].legs[0].minutes).toBe(10);
});

test('"Add return trip" still loading is dropped by Cancel', async ({ page }) => {
  const { release, settled } = await openHeld(page, ['stops']);
  await openTrip(page);
  await button(page, 'Add return trip').click();
  await button(page, 'Cancel').click();
  release();
  await expect(setup(page).locator('.trip-row').first()).toContainText('Bus 132');
  await settled();
  await expect(button(page, '+ Plan a trip')).toBeVisible();
  await expect(setup(page)).not.toContainText('Return trip for');
});

test('"Add return trip" still loading is dropped by opening a leg', async ({ page }) => {
  const { release, settled } = await openHeld(page, ['stops']);
  await openTrip(page);
  await button(page, 'Add return trip').click();
  await setup(page).locator('.leg-item').first().click();
  await expect(setup(page).locator('#picker-search')).toBeVisible();
  release();
  await settled();
  await expect(setup(page).locator('#picker-search')).toBeVisible();
  await back(page);
  await expect(setup(page)).toContainText('Edit trip');
  await expect(setup(page)).not.toContainText('Return trip for');
});

test('"Add return trip" still loading is dropped by Save', async ({ page }) => {
  // One transit leg: "Add return trip" asks for both its stop lists at once, before Save asks.
  const [trip, other] = CONFIG.trips;
  const oneLeg = { ...trip, legs: [...trip.legs.slice(0, 2), trip.legs.at(-1)] };
  const { release, hold, requests, settled } = await openHeld(page, ['stops'], { config: { ...CONFIG, trips: [oneLeg, other] } });
  await openTrip(page);
  await expect.poll(requests).toBeGreaterThan(0);
  const opened = requests(); // the names' stop lists
  await button(page, 'Add return trip').click();
  await expect.poll(requests).toBe(opened + 2);
  const releaseSave = hold();
  await button(page, 'Save').click();
  await expect(setup(page)).toContainText('Checking stops…');
  release(); // the return trip's stops arrive while Save still waits for its own
  await settled();
  await expect(setup(page)).toContainText('Checking stops…');
  await expect(setup(page)).not.toContainText('Return trip for');
  releaseSave();
  await expect(button(page, '+ Plan a trip')).toBeVisible();
  expect((await stored(page)).trips.length).toBe(2);
});

// Three transit legs, the last one pinned.
const PINNED = (() => {
  const [first, ...rest] = CONFIG.trips;
  const legs = [...first.legs];
  legs.splice(-1, 0, { kind: 'transfer', minutes: 3 },
    { kind: 'transit', route: 'Orange', direction_id: 0, stop: 'place-state', alight: 'place-dwnxg', label: 'Orange', color: 'ED8B00' });
  return { ...CONFIG, trips: [{ ...first, legs, timingLeg: 2 }, ...rest] };
})();

for (const [chosen, choices] of [['Bus 132', ['Bus 132']], ['Automatic', ['Bus 132', /^Automatic/]]]) {
  test(`Undo of a removed pinned leg keeps "${chosen}" chosen since`, async ({ page }) => {
    await open(page, { config: PINNED, waitForRows: false });
    await openTrip(page);
    await button(page, 'Edit legs').click();
    await button(page, 'Remove leg 3').click();
    await setup(page).locator('#trip-timing').click();
    for (const name of choices) await setup(page).getByRole('radio', { name }).check();
    await back(page);
    await toast(page).getByRole('button', { name: 'Undo' }).click();
    await expect(setup(page).locator('.leg-row')).toHaveCount(3);
    await expect(setup(page).locator('#trip-timing .row-value')).toHaveText(chosen);
  });
}

test('Undo of a removed leg keeps the walk changed before it, and the timing pin', async ({ page }) => {
  await open(page);
  await openTrip(page);
  await setup(page).locator('#trip-timing').click();
  await setup(page).getByRole('radio', { name: 'Orange' }).check();
  await back(page);
  await button(page, 'Increase Walk to first stop').click();
  const walk = await numberInput(page, 'Walk to first stop').inputValue();
  await button(page, 'Edit legs').click();
  await button(page, 'Remove leg 2').click();
  await expect(setup(page).locator('#trip-timing')).toHaveCount(0);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(numberInput(page, 'Walk to first stop')).toHaveValue(walk);
  await expect(setup(page).locator('#trip-timing')).toContainText('Orange');
  await expect(setup(page).locator('#trip-timing')).not.toContainText('Automatic');
});

test('a sub-screen\'s edits are discarded by Cancel and come back with Undo', async ({ page }) => {
  await open(page);
  await openTrip(page);
  const when = setup(page).locator('#trip-when');
  const saved = await when.locator('.row-value').textContent();
  await when.click();
  await setup(page).getByLabel('Never (only when chosen)').check();
  await back(page);
  await expect(when).toContainText('When chosen');
  await button(page, 'Cancel').click();
  await openTrip(page);
  await expect(when.locator('.row-value')).toHaveText(saved);
  await when.click();
  await setup(page).getByLabel('Never (only when chosen)').check();
  await back(page);
  await button(page, 'Cancel').click();
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(when).toContainText('When chosen');
});

test('an imported name is kept through Done and reopening, and after Undo', async ({ page }) => {
  await open(page, { config: { ...CONFIG, shareName: 'Old' } });
  const name = async () => {
    await openSetupPage(page, 'ride');
    const value = await setup(page).getByLabel('Your name').inputValue();
    await back(page);
    return value;
  };
  const load = async shareName => {
    await loadImport(page, { ...CONFIG, shareName });
    await expect(toast(page)).toBeVisible();
    await back(page);
  };
  expect(await name()).toBe('Old');
  await load('New');
  expect(await name()).toBe('New');
  await page.locator('#setup-done').click();
  await page.locator('#open-setup').click();
  expect(await name()).toBe('New');
  expect((await stored(page)).shareName).toBe('New');
  await load('Newer');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  expect(await name()).toBe('New');
  await page.locator('#setup-done').click();
  await page.locator('#open-setup').click();
  expect(await name()).toBe('New');
  expect((await stored(page)).shareName).toBe('New');
});

test('quick taps on "Early at the stop" send the auto-bells once, with the last value, without asking for notifications', async ({ page }) => {
  const puts = [];
  await page.addInitScript(AUTO_BELL_STUB);
  await page.addInitScript(() => {
    window.asked = 0;
    window.Notification.requestPermission = async () => { window.asked++; return 'granted'; };
  });
  await page.context().route('https://push.test/**', route => {
    const req = route.request();
    if (req.method() === 'PUT') puts.push(req.postDataJSON());
    return route.fulfill({ json: { bells: [], next: [] }, headers: { 'access-control-allow-origin': '*' } });
  });
  const config = { ...CONFIG, trips: [{ ...CONFIG.trips[0], autoBell: { days: [1], arriveBy: '09:00' } }, CONFIG.trips[1]] };
  await open(page, { config });
  await expect.poll(() => puts.length).toBe(1); // the launch's
  await openSetupPage(page, 'ride');
  const plus = button(page, 'Increase Early at the stop');
  for (let i = 0; i < 3; i++) await plus.click();
  const slack = (await stored(page)).stopSlackMinutes;
  await tick(page, 1500); // past the 1 s wait
  await expect.poll(() => puts.length).toBe(2);
  await tick(page, 2000);
  expect(puts.length).toBe(2);
  expect(puts[1].stopSlackMinutes).toBe(slack);
  expect(await page.evaluate(() => window.asked)).toBe(0);
});

const whenTimes = page => Promise.all(['From', 'Until'].map(l => setup(page).getByLabel(l, { exact: true }).inputValue()));
const pickWhen = (page, label) => setup(page).getByLabel(label).check();

test('"When to show" brings back its times while the editor is open, and never stores them', async ({ page }) => {
  await open(page);
  await openTrip(page);
  const when = setup(page).locator('#trip-when');
  await when.click();
  await setup(page).getByLabel('From', { exact: true }).fill('07:15');
  await setup(page).getByLabel('Until', { exact: true }).fill('09:45');
  await pickWhen(page, 'Never (only when chosen)');
  await pickWhen(page, "When I'm near its first stop");
  await back(page);
  await when.click();
  await pickWhen(page, 'During a time window');
  expect(await whenTimes(page)).toEqual(['07:15', '09:45']);
  // The return trip has no window: it starts at the default.
  await pickWhen(page, 'Never (only when chosen)');
  await back(page);
  await button(page, 'Add return trip').click();
  await when.click();
  await pickWhen(page, 'During a time window');
  expect(await whenTimes(page)).toEqual(['06:00', '12:00']);
  await back(page);
  await button(page, 'Cancel').click();
  // Saved as "Never": no times are stored, and reopening starts at the default.
  await openTrip(page);
  await when.click();
  await pickWhen(page, 'Never (only when chosen)');
  await back(page);
  await button(page, 'Save').click();
  await expect(button(page, '+ Plan a trip')).toBeVisible();
  const trip = (await stored(page)).trips[0];
  expect(trip.window ?? null).toBeNull();
  expect(JSON.stringify(trip)).not.toMatch(/times|opener|\d\d:\d\d/);
  await openTrip(page);
  await when.click();
  await pickWhen(page, 'During a time window');
  expect(await whenTimes(page)).toEqual(['06:00', '12:00']);
});

// Focus on `row`, with or without its ring.
async function focusedRow(page, row, ring) {
  await expect(row).toBeFocused();
  expect(await row.evaluate(el => getComputedStyle(el).outlineStyle), 'focus ring').toBe(ring ? 'solid' : 'none');
}

test('Back returns focus to the row that opened the screen', async ({ page }) => {
  await page.addInitScript(AUTO_BELL_STUB);
  await stubPushServer(page);
  await open(page);
  for (const id of ['ride', 'data', 'developer']) {
    await openSetupPage(page, id);
    await back(page);
    await focusedRow(page, setup(page).locator(`#setup-${id}`), false);
  }
  await openSetupPage(page, 'developer');
  await button(page, 'Pending notifications').click();
  await back(page);
  await focusedRow(page, button(page, 'Pending notifications'), false);
  await back(page);
  await openTrip(page);
  for (const id of ['when', 'timing', 'autobell']) {
    await setup(page).locator(`#trip-${id}`).click();
    await back(page);
    await focusedRow(page, setup(page).locator(`#trip-${id}`), false);
  }
  const leg = setup(page).locator('.leg-item').nth(1);
  await leg.click();
  while (await setup(page).locator('#picker-search').count()) await back(page);
  await focusedRow(page, leg, false);
  await button(page, '+ Add transit leg').click();
  while (await setup(page).locator('#picker-search').count()) await back(page);
  await focusedRow(page, button(page, '+ Add transit leg'), false);
});

test('Save and Cancel return focus to the trip\'s row; after a key press it shows a ring', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await open(page, { config: EIGHT_TRIPS });
  const row = i => setup(page).locator('.trip-row .item').nth(i);
  await row(6).click();
  await button(page, 'Cancel').click();
  await focusedRow(page, row(6), false);
  // The list comes back where it was left, not where focusing the row would put it.
  await row(7).evaluate(el => { window.scrollTo(0, 0); el.click(); });
  await button(page, 'Save').click();
  await focusedRow(page, row(7), false);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await row(1).focus();
  await page.keyboard.press('Enter');
  await button(page, 'Cancel').focus();
  await page.keyboard.press('Enter');
  await focusedRow(page, row(1), true);
  // A deleted trip has no row: nothing is focused.
  await row(1).click();
  await button(page, 'Delete trip').click();
  await expect(button(page, '+ Plan a trip')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
});

// Chromium draws no ring after a click anyway. A modifier key makes it match :focus-visible, as
// an engine that rings focus put back by script would: `data-quiet` still keeps the ring off.
test('the row focused after a tap stays without a ring until it loses focus', async ({ page }) => {
  await open(page);
  await openSetupPage(page, 'ride');
  await back(page);
  const row = setup(page).locator('#setup-ride');
  await page.keyboard.press('Shift');
  expect(await row.evaluate(el => el.matches(':focus-visible'))).toBe(true);
  await focusedRow(page, row, false);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await focusedRow(page, row, true);
});
