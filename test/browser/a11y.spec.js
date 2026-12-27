// Accessibility: axe scans of each screen (both themes), the rows' expand buttons, keyboard
// focus kept across the once-a-second redraw, and the screen-reader announcements (#announce).
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { openApp, tick, tickTo, at, planOptions, expandOption, pickOption, CR_CONFIG, crCommute, commute } from './helpers.js';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

// Axe violations on the page. Disabled: `meta-viewport`, since iOS ignores `user-scalable=no`
// for pinch zoom and `maximum-scale=1` stops its zoom on focusing a small input.
const violations = async page => (await new AxeBuilder({ page }).disableRules(['meta-viewport']).analyze())
  .violations.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on commuter rail rows: train, track, a train's alert, a flag stop (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '17:20', config: CR_CONFIG, scenario: crCommute() });
    await page.locator('.row-toggle').first().click(); // Train 2317 · Track 5, its alert
    await page.locator('.row-toggle').nth(1).click(); // a flag stop
    await expect(page.locator('.step .flag')).toHaveCount(1);
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the main map's follow glyph (off, on) and the follow question; the button keeps focus across redraws (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.addInitScript(() => { navigator.permissions.query = async () => ({ state: 'prompt', onchange: null }); });
    const scenario = { ...commute(), vehicles: [] };
    await openApp(page, { map: true, time: '07:00', scenario });
    await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
    await tick(page, 1000);
    await tickTo(page, '07:08:30');
    const tripId = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('t-minus:en-route')))[0].ride.legs[0].tripId);
    scenario.vehicles = [{ id: 'v1', trip: tripId, route: '132', direction: 1, lat: 42.452742, lon: -71.071966 }];
    await tick(page, 20_000);
    const btn = page.locator('#rows .main-map .map-locate');
    await expect(btn).toHaveAttribute('aria-label', 'Follow Bus 132');
    expect(await violations(page)).toEqual([]); // the glyph, off
    await btn.click();
    await expect(page.locator('#follow-ask')).toBeVisible();
    expect(await violations(page)).toEqual([]); // the question
    await page.getByRole('button', { name: 'Just follow Bus 132' }).click();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(await violations(page)).toEqual([]); // the glyph, following
    await btn.focus();
    await tick(page, 3000); // the once-a-second redraw
    expect(await page.evaluate(() => document.activeElement?.dataset.focus)).toBe('main-map:locate');
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the main list (each row state), an expanded row, and setup (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '06:55' });
    expect(await violations(page)).toEqual([]);
    await page.locator('.row-toggle').first().click();
    expect(await violations(page)).toEqual([]);
    for (const t of ['06:59:30', '07:02:30', '07:03:30']) { // amber, hurry, missed (red)
      await tickTo(page, t);
      expect(await violations(page)).toEqual([]);
    }
    await tickTo(page, '07:12'); // the 7:08am bus has left: previous rides
    await page.getByRole('button', { name: 'Show previous rides ▾' }).click();
    expect(await violations(page)).toEqual([]);
    await page.locator('.row.prev .row-toggle').first().click(); // expanded: timeline, I got on
    expect(await violations(page)).toEqual([]);
    await page.locator('#open-setup').click();
    expect(await violations(page)).toEqual([]);
    await page.locator('#setup .trip-row .item').first().click();
    expect(await violations(page)).toEqual([]);
    await page.locator('#setup').getByRole('button', { name: '+ Add transit leg', exact: true }).click();
    await page.locator('#picker-search').fill('132');
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the ride card and the no-trips screen (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    // Notifications not yet allowed: the card offers "Turn on stop alerts".
    await page.addInitScript(() => Object.defineProperty(window.Notification, 'permission', { configurable: true, get: () => 'default' }));
    await openApp(page, { time: '07:00' });
    await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
    await tickTo(page, '07:08:30');
    await expect(page.locator('.ride-head')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Turn on stop alerts' })).toBeVisible();
    expect(await violations(page)).toEqual([]);
    await page.evaluate(() => localStorage.setItem('t-minus:config', JSON.stringify({ trips: [] })));
    await page.reload();
    await expect(page.locator('.empty .big-btn')).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on a cancelled connection and on "No connection after" (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const scenario = commute();
    await openApp(page, { time: '07:00', scenario });
    await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
    await tickTo(page, '07:09');
    Object.assign(scenario.trips.find(t => t.id === 'OLin-0732'), { live: true, cancelled: ['70036', '70022'] });
    await tickTo(page, '07:11');
    await expect(page.locator('.ride-outlook')).toContainText('(cancelled 7:32am)');
    expect(await violations(page)).toEqual([]);
    for (const t of scenario.trips) if (t.route === 'Orange') Object.assign(t, { live: true, cancelled: ['70036', '70022'] });
    await tickTo(page, '07:34');
    await expect(page.locator('.ride-head')).toContainText('No connection after');
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the list with a cancelled ride (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const scenario = commute();
    await openApp(page, { time: '06:55', scenario });
    await page.locator('.row-toggle').first().click();
    await page.getByRole('button', { name: 'Track', exact: true }).click();
    await tick(page, 1000);
    Object.assign(scenario.trips.find(t => t.id === '132in-0708'), { live: true, cancelled: ['25996', '5991'] });
    await tickTo(page, '06:58');
    await expect(page.locator('.row.cancelled')).toHaveCount(1);
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on a skipped drop-off (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const scenario = commute();
    await openApp(page, { time: '07:00', scenario });
    await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
    await tickTo(page, '07:33');
    Object.assign(scenario.trips.find(t => t.id === 'OLin-0732'), { live: true, cancelled: ['70022'] });
    await tickTo(page, '07:35');
    await expect(page.locator('.ride-head')).toHaveText('Not stopping at State');
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing with the bell on and on the boarding question (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '06:55' });
    await page.locator('.row-toggle').first().click();
    await page.getByRole('button', { name: 'Track', exact: true }).click();
    await tick(page, 1000);
    await expect(page.locator('.track-btn.on')).toBeVisible();
    expect(await violations(page)).toEqual([]);
    await tickTo(page, '07:08:30');
    await expect(page.locator('#enroute')).toContainText('Did you get on');
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the at-the-stop list; a row's name says what it shows (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '07:00' });
    await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
    await tick(page, 1000);
    await expect(page.getByRole('button', { name: /^Departs in 7 min, 7:08am, Bus 132, Orange, / })).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the simulator: setup's card (both sources), the SIM bar collapsed and open with its pushes (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '07:00' });
    await page.locator('#open-setup').click();
    const setup = page.locator('#setup');
    await setup.getByRole('button', { name: 'Simulator', exact: true }).click();
    await expect(setup.getByLabel('Ride (that day’s schedules)')).toBeVisible();
    expect(await violations(page)).toEqual([]);
    await setup.getByRole('button', { name: 'Test preset' }).click();
    expect(await violations(page)).toEqual([]);
    await Promise.all([page.waitForEvent('load'), setup.getByRole('button', { name: 'Start simulator' }).click()]);
    await page.locator('.row').first().waitFor();
    const bar = page.locator('#sim-bar');
    expect(await violations(page)).toEqual([]);
    await bar.getByRole('button', { name: 'Simulator controls' }).click();
    await bar.getByRole('button', { name: /^Pushes/ }).click();
    expect(await violations(page)).toEqual([]);
  });
}

test('a row is a button: its name says when to leave, and Enter expands it', async ({ page }) => {
  await openApp(page, { time: '06:55' });
  const btn = page.getByRole('button', { name: 'Leave in 6 min, 7:02am, Bus 132, Orange, scheduled, arrive ~7:57am' });
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
  await btn.focus();
  await page.keyboard.press('Enter');
  await expect(btn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.row').first().locator('.timeline')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
});

test('keyboard focus stays on the same control through the redraw', async ({ page }) => {
  await openApp(page, { time: '06:55' });
  const focused = () => page.evaluate(() => document.activeElement?.dataset.focus ?? null);
  await page.locator('.row-toggle').first().focus();
  const row = await focused();
  expect(row).toMatch(/^row:/);
  await tick(page, 2000);
  expect(await focused()).toBe(row);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Track', exact: true }).focus();
  await tick(page, 2000);
  expect(await focused()).toMatch(/^track:/);
});

test('leave-state changes and status problems are announced', async ({ page }) => {
  const mbta = await openApp(page, { time: '06:55' });
  const announced = page.locator('#announce');
  await expect(announced).toHaveText('');
  await tickTo(page, '06:59:30');
  await expect(announced).toHaveText('Leave in 2 min · 7:02am');
  await tickTo(page, '07:02:30');
  await expect(announced).toHaveText('Departs in 5 min · 7:08am');
  mbta.mode = '503';
  await page.locator('#refresh').click();
  await expect(announced).toHaveText('Stale (HTTP 503)');
});

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the Show nearby list and the sorted stops (${scheme})`, async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 42.4385, longitude: -71.0711 });
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '07:00', config: null, waitForRows: false });
    await page.locator('.empty .big-btn').click(); // the planner
    const setup = page.locator('#setup');
    await setup.getByRole('button', { name: 'Build it by hand', exact: true }).click();
    await setup.getByRole('button', { name: '+ Add transit leg', exact: true }).click();
    await setup.getByRole('button', { name: 'Show nearby stops and stations' }).click();
    await expect(setup.getByText('Near you · within 800 m')).toBeVisible();
    expect(await violations(page)).toEqual([]);
    await setup.locator('.list .item', { hasText: 'Bus 132' }).click();
    await expect(setup.locator('.list .item .dist').first()).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the auto-route planner, its picker (Places, Current location) and a one-off trip (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '07:00' });
    await page.route(/\/api\/plan\?/, route => route.fulfill({ json: { from: 'Main St @ South St', to: 'State', options: [{
      legs: [{ route: '132', also: [], direction_id: 1, stop: '25996', alight: '5991' }, { route: 'Orange', also: [], direction_id: 0, stop: 'place-ogmnl', alight: 'place-state' }],
      transfers: [{ name: 'Washington St @ Oak Grove Sta → Oak Grove', meters: 32, min: 3 }], minutes: 32,
      // Timed from now.
      leave: at('07:04'), arrive: at('07:55'), deps: [{ dep: at('07:10'), live: false }, { dep: at('07:33'), live: true }] }], timed: true } }));
    await page.route(/\/api\/places\?/, route => route.fulfill({ json: { places: [{ name: 'Fenway Park', detail: '4 Jersey Street, Boston', lat: 42.34646, lon: -71.0971 }] } }));
    await page.locator('#toggle select').selectOption({ label: 'Plan a trip…' });
    expect(await violations(page)).toEqual([]);
    await page.locator('#plan-from').click();
    await expect(page.locator('#plan-here')).toBeVisible(); // Current location
    expect(await violations(page)).toEqual([]);
    await page.locator('#picker-search').fill('fenway');
    await tick(page, 400);
    await expect(page.locator('#setup .list .item.place')).toHaveCount(1); // Places
    expect(await violations(page)).toEqual([]);
    await page.locator('#picker-search').fill('132');
    expect(await violations(page)).toEqual([]);
    await page.locator('#setup .list .item', { hasText: 'Bus 132' }).first().click();
    await expect(page.locator('#setup .list .item', { hasText: 'both sides' }).first()).toBeVisible(); // paired rows
    expect(await violations(page)).toEqual([]);
    await page.locator('#setup .list .item', { hasText: 'Main St @ South St' }).first().click();
    await page.locator('#plan-to').click();
    await page.locator('#picker-search').fill('state');
    await page.locator('#setup .list .item.station', { hasText: 'State' }).click();
    await expect(planOptions(page)).toHaveCount(1);
    expect(await violations(page)).toEqual([]);
    await expect((await expandOption(page)).locator('.step.ride')).toHaveCount(2); // the option's timeline
    expect(await violations(page)).toEqual([]);
    await pickOption(page, 0, 'See departures');
    await expect(page.locator('#oneoff')).toBeVisible();
    await tick(page, 1000);
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the empty main screen's map, with back to the trip shown (${scheme})`, async ({ page, context }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 42.4655, longitude: -71.0990 });
    await openApp(page, { map: true, time: '07:00', scenario: { ...commute(), trips: [] }, waitForRows: false });
    await expect(page.locator('#rows .main-map-item .map-here')).toHaveCount(1);
    expect(await violations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Center on my location' }).click();
    await tick(page, 300);
    await expect(page.getByRole('button', { name: 'Show the whole trip' })).toBeVisible();
    // Following you (2026-11-10): the filled arrow, its label the next tap.
    const locate = page.locator('#rows .map-locate');
    await expect(locate).toHaveAttribute('aria-pressed', 'true');
    await expect(locate).toHaveAttribute('aria-label', 'Zoom out to the area');
    expect(await violations(page)).toEqual([]);
    await locate.focus();
    await tick(page, 2000);
    expect(await page.evaluate(() => document.activeElement?.dataset.focus)).toBe('main-map:locate');
    // Focus survives the once-a-second redraw.
    await page.getByRole('button', { name: 'Show the whole trip' }).focus();
    await tick(page, 2000);
    expect(await page.evaluate(() => document.activeElement?.dataset.focus)).toBe('main-map:fit');
    expect(await violations(page)).toEqual([]);
  });

  test(`axe finds nothing on the main screen with its map, "Open the full map" focused, and hidden (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { map: true, time: '07:00' });
    await expect(page.locator('#rows .main-map-item .map-leg').first()).toBeAttached();
    expect(await violations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Open the full map' }).focus();
    await tick(page, 2000); // focus survives the redraw
    expect(await page.evaluate(() => document.activeElement?.dataset.focus)).toBe('main-map:open');
    expect(await violations(page)).toEqual([]);
    // A stop's name on a tap (2026-11-13).
    await page.evaluate(() => {
      const g = [...document.querySelectorAll('#rows .main-map .map-stop[data-stop]')].find(x => !x.hasAttribute('display') && !x.querySelector('.map-label'));
      g.querySelector('.map-hit').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await tick(page, 300);
    await expect(page.locator('#rows .main-map .map-label')).toHaveCount(4);
    expect(await violations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Hide map' }).click();
    await expect(page.getByRole('button', { name: 'Show map ▾' })).toBeFocused();
    await tick(page, 2000); // focus survives the redraw
    await expect(page.getByRole('button', { name: 'Show map ▾' })).toBeFocused();
    expect(await violations(page)).toEqual([]);
  });

  test(`axe finds nothing on the route map; a focused stop keeps focus across a redraw (${scheme})`, async ({ page, context }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 42.4655, longitude: -71.0990 });
    await openApp(page, { map: true, time: '07:00', scenario: { ...commute(), vehicles: [{ id: 'v1', trip: '132in-0708', route: '132', direction: 1, lat: 42.452742, lon: -71.071966 }] } });
    await page.locator('#rows .main-map').getByRole('button', { name: 'Open the full map' }).click();
    await tick(page, 300);
    await expect(page.locator('#map-sheet .map-vehicle')).toHaveCount(1);
    await expect(page.locator('#map-sheet .map-base')).toHaveCount(1); // the real basemap.json
    await expect(page.locator('#map-credit')).toBeVisible();
    expect(await violations(page)).toEqual([]);
    await expect(page.getByRole('button', { name: 'Show the whole map' })).toBeVisible(); // 2026-11-09
    await page.locator('#map-sheet .map-locate').click(); // following (2026-11-10)
    await tick(page, 300);
    await expect(page.locator('#map-sheet .map-locate')).toHaveAttribute('aria-pressed', 'true');
    expect(await violations(page)).toEqual([]);
    // Back to the trip once the view moves (2026-11-08).
    const box = await page.locator('#map-sheet svg.route-svg').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 300);
    await expect(page.getByRole('button', { name: 'Show the whole trip' })).toBeVisible();
    expect(await violations(page)).toEqual([]);
    // The whole map's button keeps focus across a redraw.
    await page.getByRole('button', { name: 'Show the whole map' }).focus();
    await tick(page, 2000);
    expect(await page.evaluate(() => document.activeElement?.dataset.focus)).toBe('sheet:whole');
    await page.getByRole('button', { name: 'Oak Grove', exact: true }).focus();
    await tick(page, 10_000); // a vehicle poll redraws the map
    expect(await page.evaluate(() => document.activeElement?.dataset.focus)).toBe('sheet:stop:70036');
    await page.keyboard.press('Enter');
    await expect(page.locator('#map-caption')).toHaveText('Oak Grove');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    // The trip editor's map (a picture, no buttons).
    await page.locator('#open-setup').click();
    await page.locator('#setup').getByRole('button', { name: /Home to office/ }).first().click();
    await expect(page.locator('#setup .route-map svg[role="img"]')).toBeVisible();
    await expect(page.locator('#setup .route-map .map-base')).toHaveCount(1);
    expect(await violations(page)).toEqual([]);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the "Replace <trip>?" question; Cancel puts focus back on the tapped button (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, { time: '07:00' });
    await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
    await tick(page, 1000);
    await page.locator('#toggle select').selectOption('1');
    await tick(page, 1000);
    await page.locator('#enroute').getByRole('button', { name: 'Leaving now' }).click();
    await expect(page.locator('#replace-ask')).toBeVisible();
    await expect(page.locator('#replace-ask-cancel')).toBeFocused();
    expect(await violations(page)).toEqual([]);
    await tick(page, 2000); // the rows redraw
    await page.locator('#replace-ask-cancel').click();
    expect(await page.evaluate(() => document.activeElement?.dataset.focus)).toBe('bar:Leaving now');
  });
}

const seedCancelled = ([dep, eta]) => {
  const leg = (tripId, route, d, a) => ({ tripId, route, label: route === '132' ? 'Bus 132' : route, dep: d, arr: a });
  localStorage.setItem('t-minus:cancelled', JSON.stringify({ home: [{ key: 'gone', legs: [leg('132in-gone', '132', dep, dep + 840000), leg('x', 'Orange', dep + 1440000, eta - 600000)], firstDep: dep, eta, timingIdx: 0, belled: true }] }));
};
for (const scheme of ['light', 'dark']) {
  test(`axe finds nothing on the cancelled notice (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript(seedCancelled, [at('06:45'), at('07:30')]);
    await openApp(page, { time: '06:55' });
    await expect(page.locator('.cancel-notice')).toHaveCount(1);
    expect(await violations(page)).toEqual([]);
  });
}
