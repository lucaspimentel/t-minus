// The planner with buses: From/To in the leg picker's plan mode (stations, a route then its stop,
// Show nearby), the T-Minus server's /api/plan (stubbed here; the server's own tests cover the
// search), and the fallback when the server fails.
import { test, expect } from '@playwright/test';
import { openApp, tick, at, planOptions, optionLines, expandOption, pickOption } from './helpers.js';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

const setup = page => page.locator('#setup');
const button = (page, name) => setup(page).getByRole('button', { name, exact: true });
const options = planOptions;
const lines = optionLines;
const title = page => setup(page).locator('.setup-head b');

const PLAN = {
  from: 'Main St @ South St', to: 'State',
  options: [{
    legs: [
      { route: '132', also: [], direction_id: 1, stop: '25996', alight: '5991', stopName: 'Main St @ South St', alightName: 'Washington St @ Oak Grove Sta', stops: 9 },
      { route: 'Orange', also: [], direction_id: 0, stop: 'place-ogmnl', alight: 'place-state', stopName: 'Oak Grove', alightName: 'State', stops: 8 },
    ],
    transfers: [{ name: 'Washington St @ Oak Grove Sta → Oak Grove', meters: 32, min: 3 }],
    minutes: 32, walkBefore: 0, walkAfter: 0,
  }],
};

// Timed (the server's live times): "See departures" needs them.
const TIMED = () => ({ ...PLAN, timed: true, options: [{ ...PLAN.options[0], leave: at('07:02'), arrive: at('07:50'),
  deps: [{ dep: at('07:08'), arr: at('07:18'), source: 'scheduled' }] }] });

async function stubPlan(page, answer = () => PLAN) {
  const calls = [];
  await page.route(/\/api\/plan\?/, route => {
    calls.push(new URL(route.request().url()).search);
    return route.fulfill({ json: answer() });
  });
  return calls;
}

// A field's picker: a station by name, or a route then one of its stops.
async function pickStation(page, field, query, name) {
  await setup(page).locator(`#plan-${field}`).click();
  await setup(page).locator('#picker-search').fill(query);
  await setup(page).locator('.list .item.station', { hasText: name }).first().click();
}
async function pickStop(page, field, route, stop) {
  await setup(page).locator(`#plan-${field}`).click();
  await setup(page).locator('#picker-search').fill(route);
  await setup(page).locator('.list .item', { hasText: `Bus ${route}` }).first().click();
  await setup(page).locator('.list .item', { hasText: stop }).first().click();
}

test('setup: a route\'s stop to a station; the pick opens in the editor with the walk as the transfer', async ({ page }) => {
  await openApp(page, { time: '07:00' });
  const calls = await stubPlan(page);
  await page.locator('#open-setup').click();
  await button(page, '+ Plan a trip').click();
  // From: the leg picker, titled for the field; stations and routes, no bus stop names.
  await setup(page).locator('#plan-from').click();
  await expect(title(page)).toHaveText('From');
  await setup(page).locator('#picker-search').fill('state');
  await expect(setup(page).locator('.list .item.station')).toHaveText([/^State\s*Orange\s*Blue$/]);
  await setup(page).locator('#picker-search').fill('132');
  await setup(page).locator('.list .item', { hasText: 'Bus 132' }).first().click();
  await expect(title(page)).toHaveText('From: where do you board?');
  // The two sides of a street are one row; a stop without a partner says which way it goes.
  await expect(setup(page).locator('.list .item', { hasText: 'Main St @ South St' })).toHaveText(['Main St @ South St · both sides']);
  await expect(setup(page).locator('.list .item', { hasText: '349 Washington St' })).toHaveText(['349 Washington St · toward Redstone Shopping Center only']);
  // Rail connections (2026-11-08): a row near a station lists its lines, once for both sides.
  await expect(setup(page).locator('.list .item', { hasText: 'Oak Grove' }).locator('.conn')).toHaveText(['Orange', 'CR Haverhill']);
  await expect(setup(page).locator('.list .item', { hasText: 'Main St @ South St' }).locator('.conn')).toHaveCount(0);
  await setup(page).locator('.list .item', { hasText: 'Main St @ South St' }).click();
  await expect(setup(page).locator('#plan-from')).toHaveText(/^Main St @ South St\s*Bus 132\s*Change$/);
  await pickStation(page, 'to', 'state', 'State');
  await expect(lines(page, 0)).toHaveText(['~42 min', /^Bus 132\s*Orange$/]);
  const tl = await expandOption(page);
  await expect(tl.locator('.step.stop .n')).toHaveText(['Main St @ South St', 'Washington St @ Oak Grove Sta', 'Oak Grove', 'State']);
  await expect(tl.locator('.step.walk')).toHaveText(['Walk 5 min', 'Walk 3 min to transfer', 'Walk 5 min']);
  await expect(tl.locator('.step.ride')).toHaveText(['Bus 132 · 9 stops', 'Orange Line · 8 stops']); // the plan's stop counts
  expect(calls).toEqual(['?from=15982%2C25996&to=place-state&now=1&wb=5&wa=5&slack=1']); // both sides: the server picks
  await pickOption(page);
  await expect(setup(page).getByLabel('Trip name')).toHaveValue('Main St @ South St → State');
  await expect(setup(page).getByLabel('Transfer to leg 2', { exact: true })).toHaveValue('3 min');
  await expect(setup(page).locator('.leg-item')).toHaveText([/Bus 132.*Main St @ South St to Washington St/, /Orange.*Oak Grove to State/]);
  await button(page, 'Save').click();
  await expect(setup(page).locator('.trip-row .item b')).toHaveText(['Home to office', 'Office to home', 'Main St @ South St → State']);
});

test('main screen: a one-off trip from a bus stop has the bus and the train', async ({ page }) => {
  await openApp(page, { time: '07:00' });
  await stubPlan(page, TIMED);
  await page.locator('#toggle select').selectOption({ label: 'Plan a trip…' });
  await pickStop(page, 'from', '132', 'Main St @ South St');
  await pickStation(page, 'to', 'state', 'State');
  await pickOption(page, 0, 'See departures');
  await tick(page, 1000);
  await expect(page.locator('#oneoff')).toBeVisible();
  await expect(page.locator('.row .strip').first()).toHaveText(/Bus 132\s*Orange/);
  await expect(page.locator('.row:not(.missed) .big').first()).toContainText('7:02am'); // the 7:08 bus
});

test('Show nearby in the picker; To by route lists the stops you can get off at; Back returns to the planner', async ({ page }) => {
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 42.4367, longitude: -71.0711 });
  await openApp(page, { time: '07:00' });
  await stubPlan(page);
  await page.locator('#toggle select').selectOption({ label: 'Plan a trip…' });
  await setup(page).locator('#plan-from').click();
  await button(page, 'Show nearby stops and stations').click();
  await setup(page).locator('.list .item.station', { hasText: 'Oak Grove' }).click();
  await expect(setup(page).locator('#plan-from')).toContainText('Oak Grove');
  await setup(page).locator('#plan-to').click();
  await expect(title(page)).toHaveText('To');
  await button(page, 'Back').click();
  await expect(setup(page).locator('#plan-to')).toHaveText('Choose a stop or station');
  await setup(page).locator('#plan-to').click();
  await setup(page).locator('#picker-search').fill('132');
  await setup(page).locator('.list .item', { hasText: 'Bus 132' }).first().click();
  await expect(title(page)).toHaveText('To: where do you get off?');
  await setup(page).locator('.list .item', { hasText: 'Main St @ South St' }).first().click();
  await expect(setup(page).locator('#plan-to')).toHaveText(/^Main St @ South St\s*Bus 132\s*Change$/);
});

test('without the server: stations still plan in the browser (rail only); a bus stop needs the server', async ({ page }) => {
  await openApp(page, { time: '07:00' });
  await page.route(/\/api\/plan\?/, route => route.fulfill({ status: 503, json: { error: 'Network unavailable' } }));
  await page.locator('#toggle select').selectOption({ label: 'Plan a trip…' });
  await pickStation(page, 'from', 'oak gr', 'Oak Grove');
  await pickStation(page, 'to', 'state', 'State');
  await expect(lines(page, 0)).toHaveText(['8 stops', /^Orange$/]);
  await pickStop(page, 'from', '132', 'Main St @ South St');
  await expect(setup(page)).toContainText('Needs the T-Minus server.');
});
