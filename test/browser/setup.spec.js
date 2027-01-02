// Setup: first run, adding a trip through the pickers (recorded route and stop lists), and the
// Undo toasts (discarded edits, removed leg, deleted trip, import), export.
import { test, expect } from '@playwright/test';
import { openApp, openSetupPage, CONFIG, numberInput } from './helpers.js';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
  // Dialogs only where a test expects one (`page.answerDialog`, used once).
  page.on('dialog', d => {
    const answer = page.answerDialog;
    page.answerDialog = null;
    if (!answer) throw new Error(`unexpected dialog: ${d.message()}`);
    answer(d);
  });
});

const setup = page => page.locator('#setup');
const toast = page => page.locator('#toast');
const tripNames = page => setup(page).locator('.trip-row .item b').allInnerTexts();
const storedNames = page => page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')).trips.map(t => t.name));
const button = (page, name) => setup(page).getByRole('button', { name, exact: true });

// No trips: a trip built by hand from setup (⚙ → "+ Plan a trip" → "Build it by hand"), so Save
// returns to the setup list.
async function startFirstTrip(page) {
  await page.locator('#open-setup').click();
  await button(page, '+ Plan a trip').click();
  await button(page, 'Build it by hand').click();
}

// Holds the MBTA's answers to `path` until `release()`; `asked` counts them.
async function holdAnswers(page, path) {
  let release;
  const released = new Promise(r => { release = r; });
  const held = { asked: 0, release };
  await page.route(url => url.pathname.endsWith(path), async route => { held.asked++; await released; return route.fallback(); });
  return held;
}

async function openSetup(page) {
  await openApp(page, { time: '07:00' });
  await page.locator('#open-setup').click();
  await expect(page.locator('#setup-done')).toBeVisible();
}

test('first run: build a trip with the pickers, save it, and see its rows', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  // No trips: the main screen's empty state, with Plan a trip and Import trips.
  await expect(page.locator('.empty-help')).toHaveText('Plan your commute, and T-Minus tells you when to leave.');
  await expect(page.locator('.empty .secondary-btn')).toHaveText('Import trips');
  // In dark, Import trips has the card background and border, like setup's buttons.
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('.empty .secondary-btn')).toHaveCSS('background-color', 'rgb(27, 27, 27)'); // --card
  await expect(page.locator('.empty .secondary-btn')).toHaveCSS('border-top-color', 'rgb(46, 46, 46)'); // --border
  await page.emulateMedia({ colorScheme: 'light' });
  // "Plan a trip" opens the planner; its Cancel goes back to the empty state.
  await page.locator('.empty .big-btn', { hasText: 'Plan a trip' }).click();
  await expect(setup(page).locator('.setup-head b')).toHaveText('Plan a trip');
  await expect(button(page, 'Build it by hand')).toBeVisible();
  await button(page, 'Cancel').click();
  await expect(page.locator('.empty .big-btn')).toBeVisible();
  await startFirstTrip(page);
  await expect(button(page, 'Cancel')).toBeVisible();
  // An empty trip says what to do first; Save waits for a leg; "When to show" is a row under Options.
  await expect(setup(page).locator('.legs-empty')).toContainText('No legs yet. Add the bus or train you take first.');
  await expect(button(page, 'Save')).toBeDisabled();
  await expect(button(page, '+ Add transit leg')).toHaveClass(/primary/);
  const when = setup(page).locator('#trip-when');
  await expect(when).toContainText('When chosen');
  await when.click();
  await expect(setup(page).getByLabel('Never (only when chosen)')).toBeChecked();
  await expect(setup(page).getByLabel('From')).toHaveCount(0);
  await setup(page).getByLabel('During a time window').check();
  await expect(setup(page).getByLabel('From')).toHaveValue('06:00');
  await expect(setup(page).getByLabel('Until')).toHaveValue('12:00');
  await button(page, 'Back').click();
  await expect(when).toContainText('6:00am–12:00pm');
  await when.click();
  await setup(page).getByLabel('Never (only when chosen)').check();
  await expect(setup(page).getByLabel('From')).toHaveCount(0);
  await button(page, 'Back').click();
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('132');
  await setup(page).locator('.item', { hasText: 'Bus 132' }).click();
  // The ends of the line: Malden Center is boarded only toward Redstone (first under it), not
  // listed as served both ways. (Typed once the stops have loaded: that load re-renders setup.)
  await expect(setup(page).locator('.section-head').first()).toBeVisible();
  await setup(page).locator('#picker-search').fill('Malden');
  const listed = () => setup(page).locator('.section-head, .item').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ').trim()));
  await expect.poll(async () => (await listed())[0]).toBe('toward Redstone Shopping Center'); // once the stops load
  expect((await listed()).filter(x => x.startsWith('Malden Center'))).toHaveLength(1);
  // Rail connections on the board list too (2026-11-08): each side of the street at Oak Grove.
  await setup(page).locator('#picker-search').fill('Oak Grove');
  await expect(setup(page).locator('.item', { hasText: 'Washington St opp Oak Grove Sta' }).locator('.conn')).toHaveText(['Orange', 'CR Haverhill']);
  await expect(setup(page).locator('.item', { hasText: 'Washington St @ Oak Grove Sta' }).locator('.conn')).toHaveText(['Orange', 'CR Haverhill']);
  await setup(page).locator('#picker-search').fill('Main St @ South');
  // No direction step: stops on each side of the street are listed under their direction.
  await expect(setup(page).locator('.section-head')).toHaveText(['toward Redstone Shopping Center', 'toward Malden Center Station']);
  await setup(page).locator('.item', { hasText: 'Main St @ South St' }).nth(1).click(); // toward Malden Center Station
  await expect(setup(page).locator('.section-head')).toHaveText(['toward Malden Center Station']);
  // Rail connections at the stops (Malden Center and across from Oak Grove: Orange, and the
  // Haverhill Line, which stops at Oak Grove).
  await expect(setup(page).locator('.item', { hasText: 'Washington St opp Oak Grove Sta' }).locator('.conn')).toHaveText(['Orange', 'CR Haverhill']);
  // Only the stop nearest each station: not Glen Rock Rd or 14 Summer St (~124 m away, a block off).
  await expect(setup(page).locator('.item', { hasText: 'Washington St @ Glen Rock Rd' }).locator('.conn')).toHaveCount(0);
  await expect(setup(page).locator('.item', { hasText: '14 Summer St' }).locator('.conn')).toHaveCount(0);
  await expect(setup(page).locator('.item', { hasText: 'Malden Center' }).locator('.conn')).toHaveText(['Orange', 'CR Haverhill']);
  await expect(setup(page).locator('.item', { hasText: 'Pond St @ Stone Zoo' }).locator('.conn')).toHaveCount(0);
  await setup(page).locator('.item', { hasText: 'Washington St opp Oak Grove Sta' }).click();
  await expect(setup(page)).toContainText('Main St @ South St to Washington St opp Oak Grove Sta');
  await expect(setup(page).locator('.legs-empty')).toHaveCount(0);
  await expect(button(page, 'Save')).toBeEnabled();
  await expect(button(page, '+ Add transit leg')).toHaveClass(/accent/);
  // The name comes from the stops until one is typed.
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Main St @ South St → Washington St opp Oak Grove Sta');
  await setup(page).getByLabel('Trip name').fill('Commute');
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(1);
  expect(await storedNames(page)).toEqual(['Commute']);
  await page.locator('#setup-done').click();
  await expect(page.locator('.row').first()).toBeVisible();
  await expect(page.locator('.row').first().locator('.strip')).toContainText('Bus 132');
});

test('boarding at the end of a line asks for no direction', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Orange');
  await setup(page).locator('.item', { hasText: 'Orange' }).first().click();
  await expect(setup(page).locator('.section-head')).toHaveCount(0); // stations serve both ways
  await setup(page).locator('#picker-search').fill('Oak Grove');
  await setup(page).locator('.item', { hasText: 'Oak Grove' }).click();
  await expect(setup(page).locator('.section-head')).toHaveText(['toward Forest Hills']);
  // Its own line is not a connection; Green branches merge.
  await expect(setup(page).locator('.item', { hasText: 'Haymarket' }).locator('.conn')).toHaveText('Green D/E');
  await expect(setup(page).locator('.item', { hasText: 'Wellington' }).locator('.conn')).toHaveCount(0);
  await setup(page).locator('.item', { hasText: 'Wellington' }).click();
  await expect(setup(page)).toContainText('toward Forest Hills Oak Grove to Wellington');
});

test('the next leg lists the stations and routes near the transfer; a route boards at the nearest stop', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('132');
  await setup(page).locator('.item', { hasText: 'Bus 132' }).click();
  await setup(page).locator('.item', { hasText: 'Main St @ South St' }).nth(1).click();
  await setup(page).locator('.item', { hasText: 'Washington St opp Oak Grove Sta' }).click();
  await button(page, '+ Add transit leg').click();
  await expect(setup(page)).toContainText('Near Washington St opp Oak Grove Sta');
  await expect(setup(page).locator('.section-head')).toHaveText(['Stations', 'Routes']);
  await expect(setup(page).locator('.item b')).toHaveText(['Oak Grove', 'Orange', 'CR Haverhill']); // not Bus 132, just ridden
  await button(page, 'Show all routes').click();
  await expect(setup(page).locator('.item b', { hasText: /^Bus 132$/ })).toBeVisible();
  await expect(setup(page).locator('.item b', { hasText: /^Blue$/ })).toBeVisible();
  await expect(setup(page).locator('.item b', { hasText: /^Green D$/ })).toBeVisible();
  await setup(page).locator('.item', { hasText: 'Orange' }).first().click();
  // Straight to the drop-off: Oak Grove is the nearest Orange stop, and the end of the line.
  await expect(setup(page).locator('.muted').first()).toHaveText('Orange Line · from Oak Grove');
  await expect(setup(page).locator('.section-head')).toHaveText(['toward Forest Hills']);
});

test('after the Orange Line to Oak Grove, the next leg lists the buses there; elsewhere one tap away', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('State');
  await setup(page).locator('.item.station', { hasText: /^State/ }).first().click();
  await setup(page).locator('#picker-search').fill('Oak Grove');
  await setup(page).locator('.item', { hasText: 'Oak Grove' }).first().click();
  await expect(setup(page)).toContainText('State to Oak Grove');
  // Past the Orange Line, Oak Grove has the Haverhill Line; its buses are one tap away (no
  // Orange, no Oak Grove station there).
  await button(page, '+ Add transit leg').click();
  await expect(setup(page).locator('.section-head')).toHaveText(['CR Haverhill toward Haverhill', 'CR Haverhill toward North Station']);
  await button(page, 'Buses near Oak Grove').click();
  await expect(setup(page)).toContainText('Near Oak Grove');
  await expect(setup(page).locator('.item b', { hasText: /^Bus 132$/ })).toBeVisible();
  await expect(setup(page).locator('.item b', { hasText: /^Orange$/ })).toHaveCount(0);
  await expect(setup(page).locator('.item.station')).toHaveText([/^Oak Grove\s*Orange\s*CR Haverhill$/]); // for its other line
  await button(page, 'Show all routes').click();
  await expect(setup(page).locator('.item b', { hasText: /^Orange$/ })).toBeVisible();
});

test('station-first: from a station to any station reachable without a transfer', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Oak Gro');
  await expect(setup(page).locator('.item.station')).toHaveText([/^Oak Grove\s*Orange\s*CR Haverhill$/]);
  await setup(page).locator('.item.station', { hasText: 'Oak Grove' }).click();
  await expect(setup(page).locator('.muted').first()).toHaveText('From Oak Grove · Change');
  await expect(setup(page).locator('.section-head')).toHaveText(['Orange toward Forest Hills', 'CR Haverhill toward Haverhill', 'CR Haverhill toward North Station']);
  await setup(page).locator('#picker-search').fill('Downtown');
  await setup(page).locator('.item', { hasText: 'Downtown Crossing' }).click();
  await expect(setup(page)).toContainText('Orange toward Forest Hills Oak Grove to Downtown Crossing');
  // The next leg starts from Downtown Crossing: one tap to Park Street on the Red Line.
  await button(page, '+ Add transit leg').click();
  await expect(setup(page).locator('.muted').first()).toHaveText('From Downtown Crossing · Change');
  // Not the Orange Line, just ridden; "Show Orange Line" brings it back.
  await expect(setup(page).locator('.section-head')).toHaveText(['Red toward Braintree / Ashmont', 'Red toward Alewife']);
  await expect(setup(page).locator('.arrived-note')).toHaveText('Hidden: the line you arrived on.');
  await button(page, 'Show Orange Line').click();
  await expect(setup(page).locator('.section-head')).toHaveText(['Red toward Braintree / Ashmont', 'Red toward Alewife', 'Orange toward Forest Hills', 'Orange toward Oak Grove']);
  await expect(button(page, 'Show Orange Line')).toHaveCount(0);
  await setup(page).getByRole('button', { name: 'Change' }).click();
  await expect(setup(page).locator('#picker-search')).toHaveAttribute('placeholder', 'Search stations or routes');
});

test('after the Blue Line to State, the next leg lists the Orange Line; a search still finds Blue', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  // A bus near State (as below), so "Buses near State" shows once the nearby routes have loaded:
  // that load re-renders setup, and typing during it can land in the replaced search box.
  await page.route(/\/routes\?.*filter%5Bstop%5D/, route => route.fulfill({ json: { data: [
    { type: 'route', id: '132', attributes: { short_name: '132' } }, { type: 'route', id: 'Blue', attributes: { short_name: '' } }] } }));
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Airport');
  await setup(page).locator('.item.station', { hasText: 'Airport' }).first().click();
  await setup(page).locator('#picker-search').fill('State');
  await setup(page).locator('.item', { hasText: 'State' }).first().click();
  await button(page, '+ Add transit leg').click();
  await expect(setup(page).locator('.muted').first()).toHaveText('From State · Change');
  await expect(setup(page).locator('.section-head')).toHaveText(['Orange toward Forest Hills', 'Orange toward Oak Grove']);
  await expect(button(page, 'Buses near State')).toBeVisible();
  await setup(page).locator('#picker-search').fill('Bowd');
  await expect(setup(page).locator('.section-head')).toHaveText(['Blue toward Bowdoin']);
  await setup(page).locator('#picker-search').fill('');
  await expect(button(page, 'Show Blue Line')).toBeVisible();
  await button(page, 'Show Blue Line').click();
  await expect(setup(page).locator('.section-head')).toHaveText(['Orange toward Forest Hills', 'Orange toward Oak Grove', 'Blue toward Bowdoin', 'Blue toward Wonderland']);
});

test('a station list offers the buses near the drop-off', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  // The recorded stop lists have no bus near State: say bus 132 stops there.
  await page.route(/\/routes\?.*filter%5Bstop%5D/, route => route.fulfill({ json: { data: [
    { type: 'route', id: '132', attributes: { short_name: '132' } }, { type: 'route', id: 'Blue', attributes: { short_name: '' } }] } }));
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Airport');
  await setup(page).locator('.item.station', { hasText: 'Airport' }).first().click();
  await setup(page).locator('#picker-search').fill('State');
  await setup(page).locator('.item', { hasText: 'State' }).first().click();
  await button(page, '+ Add transit leg').click();
  await expect(setup(page).locator('.section-head')).toHaveText(['Orange toward Forest Hills', 'Orange toward Oak Grove']);
  await button(page, 'Buses near State').click();
  await expect(setup(page)).toContainText('Near State');
  await expect(setup(page).locator('.item b', { hasText: /^Bus 132$/ })).toBeVisible();
});

test('the picker\'s search stays at the top, uncovered, while the list scrolls', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Oak Grove');
  await setup(page).locator('.item.station', { hasText: 'Oak Grove' }).click();
  await expect(setup(page).locator('.item', { hasText: 'Forest Hills' })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const search = setup(page).locator('#picker-search');
  await expect(search).toBeInViewport();
  const box = await search.boundingBox();
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [box.x + 2, box.y + 2]);
  expect(hit).toBe('picker-search');
  await search.fill('Wellington');
  await expect(setup(page).locator('.item')).toHaveText(['Wellington']);
});

test('station-first takes every line that makes the ride; the editor trims them', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await setup(page).getByLabel('Trip name').fill('Green');
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Government');
  await setup(page).locator('.item.station', { hasText: 'Government Center' }).click();
  // Kenmore: not every branch stops there.
  await expect(setup(page).locator('.item', { hasText: 'Kenmore' })).toContainText('Kenmore · Green B/C/D');
  await expect(setup(page).locator('.item', { hasText: 'Copley' })).toContainText('Copley · Green (any)');
  await setup(page).locator('.item', { hasText: 'Park Street' }).first().click();
  await expect(setup(page)).toContainText('Green B/C/D/E toward Boston College Government Center to Park Street');
  await setup(page).getByRole('checkbox', { name: 'Take Green D' }).click(); // re-renders without it
  await expect(setup(page)).toContainText('Green B/C/E toward');
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(1);
  const leg = await page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')).trips[0].legs.find(l => l.kind === 'transit'));
  expect([leg.route, leg.also, leg.direction_id, leg.stop, leg.alight]).toEqual(['Green-B', ['Green-C', 'Green-E'], 0, 'place-gover', 'place-pktrm']);
});

test('route-first on a branching line offers only its branch (no Ashmont → Quincy)', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Red');
  await setup(page).locator('.item', { hasText: 'Red' }).filter({ hasNot: page.locator('.conn') }).first().click();
  await setup(page).locator('#picker-search').fill('Ashmont');
  await setup(page).locator('.item', { hasText: 'Ashmont' }).click();
  await expect(setup(page).locator('.item', { hasText: 'JFK/UMass' })).toBeVisible();
  await expect(setup(page).locator('.item', { hasText: 'Quincy Center' })).toHaveCount(0);
});

test('a rail station shows only its own lines, not a nearby station\'s', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Blue');
  await setup(page).locator('.item', { hasText: 'Blue' }).first().click();
  await setup(page).locator('#picker-search').fill('Maverick');
  await setup(page).locator('.item', { hasText: 'Maverick' }).click();
  await expect(setup(page).locator('.item', { hasText: 'State' }).locator('.conn')).toHaveText(['Orange']);
  await expect(setup(page).locator('.item', { hasText: 'Government Center' }).locator('.conn')).toHaveText(['Green B/C/D/E']);
});

test('a leg can take any route between its stops (Green branches)', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await setup(page).getByLabel('Trip name').fill('Green');
  await button(page, '+ Add transit leg').click();
  await setup(page).locator('#picker-search').fill('Green B');
  await setup(page).locator('.item', { hasText: 'Green B' }).click();
  await setup(page).locator('#picker-search').fill('Government');
  await setup(page).locator('.item', { hasText: 'Government Center' }).click();
  await setup(page).locator('#picker-search').fill('Park Street');
  await expect(setup(page).locator('.section-head')).toHaveText(['toward Boston College']);
  await setup(page).locator('.item', { hasText: 'Park Street' }).click();
  await expect(setup(page).locator('b')).toContainText(['Also take']);
  const boxes = setup(page).locator('label.check');
  await expect(boxes).toHaveText(['Green C', 'Green D', 'Green E']);
  for (const box of await boxes.all()) await expect(box.locator('input')).toBeChecked();
  await boxes.nth(1).locator('input').uncheck();
  await button(page, 'Done').click();
  await expect(setup(page)).toContainText('Green B/C/E toward Boston College Government Center to Park Street');
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(1);
  const leg = await page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')).trips[0].legs.find(l => l.kind === 'transit'));
  expect([leg.route, leg.also, leg.label, leg.routeLabels]).toEqual(['Green-B', ['Green-C', 'Green-E'], 'Green', { 'Green-B': 'Green B', 'Green-C': 'Green C', 'Green-E': 'Green E' }]);
});

test('Cancel discards edits with Undo; without edits there is no toast', async ({ page }) => {
  await openSetup(page);
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Cancel').click();
  await expect(toast(page)).toBeHidden();

  await setup(page).locator('.trip-row .item').first().click();
  await setup(page).getByLabel('Trip name').fill('Changed name');
  await button(page, 'Cancel').click();
  await expect(toast(page)).toContainText('Edits discarded');
  expect(await tripNames(page)).toEqual(['Home to office', 'Office to home']);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Changed name');
});

test('a saved trip shows its time window on the "When to show" row; removing every leg brings back the hint', async ({ page }) => {
  await openSetup(page);
  await setup(page).locator('.trip-row .item').first().click();
  await expect(setup(page).locator('#trip-when')).toContainText('midnight–12:00pm');
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Home to office'); // a saved name is kept
  for (let i = 0; i < 2; i++) {
    await setup(page).getByRole('button', { name: 'Change leg 1' }).click();
    await button(page, 'Remove leg').click();
  }
  await expect(setup(page).locator('.legs-empty')).toBeVisible();
  await expect(button(page, 'Save')).toBeDisabled();
});

test("a new leg's picker closed before the rail network loads: no error, the trip stays open", async ({ page }) => {
  await openApp(page, { time: '07:00' });
  const network = await holdAnswers(page, '/route_patterns');
  await page.locator('#open-setup').click();
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, '+ Add transit leg').click();
  await button(page, 'Back').click();
  await expect(setup(page).locator('.leg-row')).toHaveCount(2);
  await expect.poll(() => network.asked).toBeGreaterThan(0);
  network.release();
  // Kept on the phone once loaded; then a turn for the closed picker's code (an error fails the
  // test: `pageerror` above).
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(k => /rail/.test(k)))).toBe(true);
  await page.evaluate(() => new Promise(r => setTimeout(r)));
  await expect(setup(page).locator('.leg-row')).toHaveCount(2);
});

test('legs: tap to change (Remove leg is in there, with Undo), ↑↓ to reorder', async ({ page }) => {
  await openSetup(page);
  await setup(page).locator('.trip-row .item').first().click();
  const legs = setup(page).locator('.leg-row');
  await expect(legs).toHaveCount(2);
  await button(page, 'Edit legs').click();
  await expect(setup(page).getByRole('button', { name: 'Move leg 1 up' })).toBeDisabled();
  await expect(setup(page).getByRole('button', { name: 'Move leg 2 down' })).toBeDisabled();
  await setup(page).getByRole('button', { name: 'Move leg 1 down' }).click();
  await expect(legs.locator('.leg-text')).toHaveText([/^Orange/, /^Bus 132/]);
  await setup(page).getByRole('button', { name: 'Move leg 2 up' }).click();
  await button(page, 'Done editing legs').click();
  // A new leg's picker has nothing to remove.
  await button(page, '+ Add transit leg').click();
  await expect(button(page, 'Remove leg')).toHaveCount(0);
  await expect(setup(page).locator('.setup-head b')).toHaveText('Where do you get off?'); // once the rail network loads
  await button(page, 'Back').click(); // the To list from State, then the search
  await button(page, 'Back').click();
  await setup(page).getByRole('button', { name: 'Change leg 2' }).click();
  await button(page, 'Remove leg').click();
  await expect(legs).toHaveCount(1);
  await expect(toast(page)).toContainText('Leg removed');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(legs).toHaveCount(2);
  await expect(numberInput(page, 'Transfer to leg 2')).toHaveValue('5 min');
});

test('Delete removes the trip at once, with Undo; a later save hides the toast', async ({ page }) => {
  await openSetup(page);
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Delete trip').click();
  expect(await tripNames(page)).toEqual(['Office to home']);
  expect(await storedNames(page)).toEqual(['Office to home']);
  await expect(toast(page)).toContainText('Trip deleted');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(2);
  expect(await tripNames(page)).toEqual(['Home to office', 'Office to home']);
  expect(await storedNames(page)).toEqual(['Home to office', 'Office to home']);

  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Delete trip').click();
  await expect(toast(page)).toBeVisible();
  await setup(page).locator('.trip-row .item').first().click();
  await setup(page).getByLabel('Trip name').fill('Renamed');
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(1);
  await expect(toast(page)).toBeHidden();
});

test('Add return trip: "A to B" swaps the ends; a name from the stops follows the reversed stops', async ({ page }) => {
  await openSetup(page);
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Add return trip').click();
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('office → Home');
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(3);
  expect(await storedNames(page)).toEqual(['Home to office', 'office → Home', 'Office to home']);
});

test('Add return trip: a name from the stops is suggested again from the stops across the street', async ({ page }) => {
  const bus = { kind: 'transit', route: '132', direction_id: 1, stop: '25996', alight: '5991', label: 'Bus 132', color: 'FFC72C' };
  await openApp(page, { time: '07:00', config: { ...CONFIG, trips: [{ name: 'Main St @ South St → Washington St opp Oak Grove Sta', legs: [bus] }] } });
  await page.locator('#open-setup').click();
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Add return trip').click();
  // 5991 and 25996 aren't served toward Malden: the stops across the street (9326, 15982).
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Washington St @ Oak Grove Station → Main St @ South St');
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(2);
  expect((await storedNames(page)).at(-1)).toBe('Washington St @ Oak Grove Station → Main St @ South St');
});

test('Add return trip before the stop names load: the name is still suggested from the stops across the street', async ({ page }) => {
  const bus = { kind: 'transit', route: '132', direction_id: 1, stop: '25996', alight: '5991', label: 'Bus 132', color: 'FFC72C' };
  const trip = { name: 'Main St @ South St → Washington St opp Oak Grove Sta', legs: [bus] };
  await openApp(page, { time: '07:00', config: { ...CONFIG, trips: [trip] } });
  const stops = await holdAnswers(page, '/stops');
  await page.locator('#open-setup').click();
  await setup(page).locator('.trip-row .item').first().click();
  await expect(setup(page).locator('.leg-text')).toContainText('to 5991'); // no names yet
  await button(page, 'Add return trip').click();
  await expect.poll(() => stops.asked).toBeGreaterThan(0);
  stops.release();
  await expect(setup(page).locator('.setup-head b')).toHaveText('New trip');
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Washington St @ Oak Grove Station → Main St @ South St');
});

// Every stop list (132 and Orange, both directions) is kept on the phone, so addReturnTrip has continued.
async function stopsLoaded(page) {
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('t-minus:stops:')).length)).toBe(4);
  await page.evaluate(() => new Promise(r => setTimeout(r)));
}

test('Add return trip, then Cancel before the stops load: the return trip does not open', async ({ page }) => {
  await openApp(page, { time: '07:00' });
  const stops = await holdAnswers(page, '/stops');
  await page.locator('#open-setup').click();
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Add return trip').click();
  await button(page, 'Cancel').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(2);
  stops.release();
  await stopsLoaded(page);
  await expect(setup(page).locator('.trip-row')).toHaveCount(2);
});

test('Add return trip, then a leg opened before the stops load: the picker stays on the original trip', async ({ page }) => {
  await openApp(page, { time: '07:00' });
  const stops = await holdAnswers(page, '/stops');
  await page.locator('#open-setup').click();
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Add return trip').click();
  await setup(page).getByRole('button', { name: 'Change leg 1' }).click();
  stops.release();
  await stopsLoaded(page);
  await button(page, 'Back').click();
  await expect(setup(page).locator('.setup-head b')).toHaveText('Edit trip');
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Home to office');
});

test('the last trip can be deleted: settings stay, Done shows the empty main screen, setup reopens as first run', async ({ page }) => {
  const one = { ...CONFIG, trips: [CONFIG.trips[0]], departureCount: 3, apiKey: 'k1' };
  await openApp(page, { time: '07:00', config: one });
  await page.locator('#open-setup').click();
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Delete trip').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(0);
  await expect(button(page, '+ Plan a trip')).toHaveClass(/primary/); // stands out with no trips
  await expect(setup(page).locator('.legs-empty')).toContainText('No trips yet.');
  await expect(toast(page)).toContainText('Trip deleted');
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')));
  expect(await stored()).toMatchObject({ trips: [], departureCount: 3, apiKey: 'k1' });
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(1);
  await expect(button(page, '+ Plan a trip')).not.toHaveClass(/primary/);
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, 'Delete trip').click();
  await expect(page.locator('#setup-done')).toBeEnabled();
  await page.locator('#setup-done').click();
  await expect(page.locator('#status-text')).toHaveText('No trips set up yet.');
  // The empty screen: a line of help and a large "Plan a trip"; no en-route bar or ↻.
  await expect(page.locator('#enroute')).toBeHidden();
  await expect(page.locator('#refresh')).toBeHidden();
  await expect(page.locator('.empty-help')).toHaveText('Plan your commute, and T-Minus tells you when to leave.');
  const setUp = page.locator('.empty .big-btn');
  await expect(setUp).toHaveText('Plan a trip');
  expect((await setUp.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await setUp.click();
  await expect(button(page, 'Build it by hand')).toBeVisible(); // the planner
  // Cancel in the planner: back to the empty state. Reopened with no trips: the same; the
  // settings are kept.
  await button(page, 'Cancel').click();
  await expect(page.locator('.empty .big-btn')).toBeVisible();
  await page.reload();
  await expect(page.locator('.empty .big-btn')).toBeVisible();
  expect(await stored()).toMatchObject({ trips: [], departureCount: 3, apiKey: 'k1' });
});

test('Reset deletes all trips and saved data after a confirm, keeping the API key', async ({ page }) => {
  await openApp(page, { time: '07:00', config: { ...CONFIG, apiKey: 'k1', departureCount: 3 } });
  await page.evaluate(() => {
    localStorage.setItem('t-minus:trip-override', JSON.stringify({ id: 'office', setAt: Date.now() }));
    localStorage.setItem('t-minus:last-trip', JSON.stringify('office'));
  });
  await openSetupPage(page, 'data');
  const reset = button(page, 'Delete all trips and settings');
  // Cancelled: nothing changes.
  page.answerDialog = d => d.dismiss();
  await reset.click();
  await button(page, 'Back').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(2);
  await openSetupPage(page, 'data');
  let asked = null;
  page.answerDialog = d => { asked = d.message(); d.accept(); };
  await reset.click();
  await expect(page.locator('.empty .big-btn')).toBeVisible(); // reloaded into the empty main screen
  expect(asked).toBe('Delete all trips and settings?');
  // t-minus:mapHidden: openApp's init script sets it again on the reload.
  const keys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('t-minus:') && k !== 't-minus:mapHidden'));
  expect(keys).toEqual(['t-minus:config']);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')))).toEqual({ trips: [], apiKey: 'k1' });
});

test('no trips: Import trips opens setup with the import box; the empty list shares the help line', async ({ page }) => {
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await page.locator('.empty .secondary-btn').click();
  await expect(page.locator('#setup-io')).toBeVisible();
  await button(page, 'Back').click();
  await expect(setup(page).locator('.legs-empty')).toHaveText(/^No trips yet\. Plan your commute, and T-Minus tells you when to leave\./);
  // Done with nothing set up: back to the empty state.
  await page.locator('#setup-done').click();
  await expect(page.locator('.empty .big-btn')).toBeVisible();
  await page.locator('.empty .secondary-btn').click();
  await setup(page).locator('textarea').fill(JSON.stringify(CONFIG));
  await button(page, 'Load').click();
  await expect(setup(page).locator('.msg')).toHaveText('Imported 2 trips.');
  await button(page, 'Back').click();
  await expect(setup(page).locator('.trip-row .item b')).toHaveText(['Home to office', 'Office to home']);
});

test('Import over existing trips can be undone, settings included', async ({ page }) => {
  await openSetup(page);
  const departures = numberInput(page, 'Departures shown');
  const rideValue = async value => {
    await openSetupPage(page, 'ride');
    await expect(departures).toHaveValue(value);
    await button(page, 'Back').click();
  };
  await rideValue('4');
  await openSetupPage(page, 'data');
  await button(page, 'Import').click();
  await setup(page).locator('textarea').fill(JSON.stringify({ ...CONFIG, trips: [CONFIG.trips[0]], departureCount: 6 }));
  await button(page, 'Load').click();
  await expect(toast(page)).toContainText('Trips replaced');
  await button(page, 'Back').click();
  expect(await tripNames(page)).toEqual(['Home to office']);
  await rideValue('6');
  // The pasted trip's id isn't kept: imported trips get new ones.
  const ids = await page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')).trips.map(t => t.id));
  expect(ids).toHaveLength(1);
  expect(ids[0]).toMatch(/^t[0-9a-z]{8}$/);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(2);
  await rideValue('4');
  expect(await storedNames(page)).toEqual(['Home to office', 'Office to home']);
});

test('Screen on while riding: on by default, saved off at once, reopening shows it off', async ({ page }) => {
  await openSetup(page);
  await openSetupPage(page, 'ride');
  const box = setup(page).getByRole('switch', { name: 'Screen on while riding' });
  await expect(box).toBeChecked();
  await box.uncheck();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')).wakeRiding)).toBe(false);
  await button(page, 'Back').click();
  await page.locator('#setup-done').click();
  await openSetupPage(page, 'ride');
  await expect(box).not.toBeChecked();
});

test('Export shows the saved config; Done leaves setup and hides a pending toast', async ({ page }) => {
  await openSetup(page);
  await openSetupPage(page, 'data');
  await button(page, 'Export').click();
  const text = await setup(page).locator('textarea').inputValue();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:config')));
  // Without the trip ids (they stay on this phone).
  expect(stored.trips.map(t => t.id)).toEqual(['home', 'office']);
  expect(JSON.parse(text)).toEqual({ ...stored, trips: stored.trips.map(({ id: _, ...t }) => t) });
  expect(text).not.toContain('"id"');
  await button(page, 'Back').click();

  await setup(page).locator('.trip-row .item').first().click();
  await setup(page).getByLabel('Trip name').fill('x');
  await button(page, 'Cancel').click();
  await expect(toast(page)).toBeVisible();
  await page.locator('#setup-done').click();
  await expect(page.locator('.row').first()).toBeVisible();
  await expect(toast(page)).toBeHidden();
});

// "Show nearby" on the first leg: ~200 m north of Oak Grove.
const NEAR_OAK_GROVE = { latitude: 42.4385, longitude: -71.0711 };
const meters = t => { const m = t.match(/([\d.]+) (m|km)$/); return m ? +m[1] * (m[2] === 'km' ? 1000 : 1) : Infinity; };

test('Show nearby lists the stations and routes around you, nearest first; a route\'s stops sort by distance', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation(NEAR_OAK_GROVE);
  await openApp(page, { time: '07:00', config: null, waitForRows: false });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await button(page, 'Show nearby stops and stations').click();
  await expect(setup(page).getByText('Near you · within 800 m')).toBeVisible();
  const items = setup(page).locator('.list .item');
  // Stations: Oak Grove (its recorded network position, ~90 m); Malden Center is ~1.3 km away.
  await expect(setup(page).locator('.list .item.station')).toHaveText([/^Oak Grove.*90 m$/]);
  // Routes: 132 (its stop on Washington St, from the schedules), Orange and the Haverhill Line
  // (the station).
  const routes = (await setup(page).locator('.list .item:not(.station)').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
  expect(routes).toHaveLength(3);
  expect(routes).toContainEqual(expect.stringMatching(/^Orange .* 90 m$/));
  expect(routes).toContainEqual(expect.stringMatching(/^CR Haverhill .* 90 m$/));
  expect(routes).toContainEqual(expect.stringMatching(/^Bus 132 .* 180 m$/)); // from the schedules
  const ds = routes.map(meters);
  expect(ds).toEqual([...ds].sort((a, b) => a - b));
  // 132: the boarding stops nearest first, with distances, within each section.
  await items.filter({ hasText: 'Bus 132' }).click();
  await expect(setup(page).getByText('Where do you board?')).toBeVisible();
  await expect(setup(page).locator('.list .section-head').first()).toBeVisible(); // the stops loaded
  const sections = await setup(page).locator('.list').evaluate(list => {
    const out = [[]];
    for (const el of list.children) {
      if (el.classList.contains('section-head')) out.push([]);
      else if (el.classList.contains('item')) out.at(-1).push(el.innerText.replace(/\s+/g, ' ').trim());
    }
    return out.filter(s => s.length);
  });
  expect(sections.length).toBeGreaterThan(1);
  for (const s of sections) {
    const d = s.map(meters);
    expect(d.every(Number.isFinite)).toBe(true);
    expect(d).toEqual([...d].sort((a, b) => a - b));
  }
  // Sections by their nearest stop: the nearest of all is at the top.
  const firsts = sections.map(s => meters(s[0]));
  expect(firsts).toEqual([...firsts].sort((a, b) => a - b));
  // Back twice: the plain first-leg list again.
  await button(page, 'Back').click();
  await button(page, 'Back').click();
  await expect(button(page, 'Show nearby stops and stations')).toBeVisible();
});

test('Show nearby without location permission says so and keeps the list', async ({ page }) => {
  // Denied explicitly: headless Chromium sometimes leaves an ungranted request pending (until the
  // app's 10 s timeout) instead of denying it.
  const init = () => {
    navigator.geolocation.getCurrentPosition = (ok, err) => setTimeout(() => err({ code: 1, PERMISSION_DENIED: 1, message: 'denied' }), 0);
  };
  await openApp(page, { time: '07:00', config: null, waitForRows: false, init });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await button(page, 'Show nearby stops and stations').click();
  await expect(setup(page).getByText('Location is off for this app.')).toBeVisible();
  await expect(setup(page).locator('.list .item', { hasText: 'Forest Hills - Oak Grove' })).toBeVisible();
});

test('Show nearby is only on the first leg', async ({ page }) => {
  await openSetup(page);
  await setup(page).locator('.trip-row .item').first().click();
  await button(page, '+ Add transit leg').click();
  await expect(setup(page).locator('#picker-search')).toBeVisible();
  await expect(button(page, 'Show nearby stops and stations')).toHaveCount(0);
});

// Route and stop lists kept on the phone (7 days, refreshed in the background).
const listHits = mbta => mbta.hits.filter(h => (h.path === '/routes' && !h.query.has('filter[stop]'))
  || (h.path === '/stops' && h.query.has('filter[route]')) || h.path === '/route_patterns');

async function warmLists(page) {
  await page.locator('#open-setup').click();
  await expect(setup(page).locator('.trip-row .item').first()).toContainText('Bus 132');
  await page.waitForFunction(() => localStorage.getItem('t-minus:stops:132/1') && localStorage.getItem('t-minus:routes:2'));
}

test('route and stop lists are kept on the phone: a later session makes no list requests', async ({ page }) => {
  const mbta = await openApp(page, { time: '07:00' });
  // Setup, a trip, Change leg 1, Bus 132: the route list, stop lists and rail network.
  const session = async () => {
    await warmLists(page);
    await setup(page).locator('.trip-row .item').first().click();
    await setup(page).getByRole('button', { name: /^Change leg 1, / }).click();
    await setup(page).locator('#picker-search').fill('132');
    await setup(page).locator('.item', { hasText: 'Bus 132' }).click();
    await expect(setup(page).locator('.list .item').first()).toBeVisible();
  };
  await session();
  await page.waitForFunction(() => localStorage.getItem('t-minus:rail-network:2'));
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('t-minus:stops:132/1')));
  expect(kept.data.data[0]).toEqual({ type: 'stop', id: expect.any(String), attributes: expect.objectContaining({ name: expect.any(String) }), relationships: { child_stops: { data: expect.any(Array) } } });
  await page.reload();
  await page.locator('.row').first().waitFor();
  const before = mbta.hits.length;
  await session();
  expect(listHits({ hits: mbta.hits.slice(before) }).map(h => `${h.path}?${h.query}`)).toEqual([]);
});

test('a copy past 7 days is used at once and refreshed in the background', async ({ page }) => {
  const mbta = await openApp(page, { time: '07:00' });
  await warmLists(page);
  await page.evaluate(() => {
    const k = 't-minus:stops:132/1';
    const c = JSON.parse(localStorage.getItem(k));
    localStorage.setItem(k, JSON.stringify({ ...c, at: Date.now() - 8 * 24 * 60 * 60_000 }));
  });
  await page.reload();
  await page.locator('.row').first().waitFor();
  mbta.mode = 'hang';
  const before = mbta.hits.length;
  await page.locator('#open-setup').click();
  // Names from the saved copy while the API holds every request.
  await expect(setup(page).locator('.trip-row .item').first()).toContainText('Bus 132');
  await expect.poll(() => mbta.hits.slice(before).filter(h => h.path === '/stops' && h.query.get('filter[route]') === '132' && h.query.get('filter[direction_id]') === '1').length).toBe(1);
  mbta.release();
  await expect.poll(() => page.evaluate(() => Date.now() - JSON.parse(localStorage.getItem('t-minus:stops:132/1')).at)).toBeLessThan(60_000);
});

test('with saved lists, setup works while the API is down', async ({ page }) => {
  const mbta = await openApp(page, { time: '07:00' });
  await warmLists(page);
  mbta.mode = '503';
  await page.reload();
  await page.locator('#open-setup').click();
  await setup(page).locator('.trip-row .item').first().click();
  await setup(page).getByRole('button', { name: /^Change leg 1, / }).click();
  await setup(page).locator('#picker-search').fill('132');
  await setup(page).locator('.item', { hasText: 'Bus 132' }).click();
  await expect(setup(page).locator('.list .item', { hasText: 'Main St @ South St' }).first()).toBeVisible();
  await button(page, 'Back').click();
  await button(page, 'Back').click();
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row')).toHaveCount(2);
  await expect(setup(page).locator('.msg.error, .errors')).toHaveCount(0);
});

test('Show nearby uses the push server\'s digest when it answers, and no MBTA schedules', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation(NEAR_OAK_GROVE);
  const mbta = await openApp(page, { time: '07:00', config: null, waitForRows: false });
  const asked = [];
  await page.route(/\/nearby\?/, route => {
    asked.push(new URL(route.request().url()).searchParams.toString());
    route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ routes: [{ id: '132', meters: 180 }, { id: 'Orange', meters: null }] }) });
  });
  await startFirstTrip(page);
  await button(page, '+ Add transit leg').click();
  await button(page, 'Show nearby stops and stations').click();
  await expect(setup(page).getByText('Near you · within 800 m')).toBeVisible();
  expect(asked).toEqual(['lat=42.4385&lon=-71.0711']);
  const routes = (await setup(page).locator('.list .item:not(.station)').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
  // Orange: no distance from the server, so its station's (the rail network).
  expect(routes).toEqual([expect.stringMatching(/^Orange .* 90 m$/), expect.stringMatching(/^Bus 132 .* 180 m$/)]);
  expect(mbta.hits.filter(h => h.query.has('filter[latitude]') || (h.path === '/schedules' && !h.query.has('filter[route]')))).toEqual([]);
});
