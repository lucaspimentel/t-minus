// Setup's screens (DESIGN.md "Setup view"): settings save at once, focus and typed values
// survive redraws and leaving a screen, Back and scroll, the edit modes' Undo, and the
// sub-screens of the trip editor.
import { test, expect } from '@playwright/test';
import { openApp, openSetupPage, numberInput, CONFIG, AUTO_BELL_STUB, tick } from './helpers.js';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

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
  await openApp(page);
  let release;
  const held = new Promise(r => { release = r; });
  await page.context().route(/\/routes\?/, async route => { await held; await route.fallback(); });
  await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes('routes')).forEach(k => localStorage.removeItem(k)));
  await page.locator('#open-setup').click();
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
  await page.context().route('https://push.test/**', route => route.fulfill({ json: {}, headers: { 'access-control-allow-origin': '*' } }));
  const trips = [0, 1, 2, 3].flatMap(i => CONFIG.trips.map(t => ({ ...t, id: `${t.id}${i}`, name: `${t.name} ${i}` })));
  await open(page, { config: { ...CONFIG, trips } });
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

test('trips edit mode: move, delete, Undo; it ends on leaving the list, and a setting change hides the toast', async ({ page }) => {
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
  await expect(toast(page)).toBeHidden();
  await back(page);
  await expect(button(page, 'Edit trips')).toBeVisible();
  await expect(button(page, 'Delete Home to office')).toHaveCount(0);
});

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
    await openSetupPage(page, 'data');
    await button(page, 'Import').click();
    await setup(page).locator('textarea').fill(JSON.stringify({ ...CONFIG, shareName }));
    await button(page, 'Load').click();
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
  await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(2);
  await page.waitForTimeout(1500);
  await tick(page, 2000);
  expect(puts.length).toBe(2);
  expect(puts[1].stopSlackMinutes).toBe(slack);
  expect(await page.evaluate(() => window.asked)).toBe(0);
});
