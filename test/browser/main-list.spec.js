// Main list: rows, countdown states, expand, trip switch, status line (loading, old data,
// Retry / backoff, rate limit), refresh spinner. Times: bus 132 leaves at 7:08, 7:36, 8:04…
// (leave-by 6 min earlier: 5-min walk + 1 min early at the stop), arriving 7:57, 8:28…
// openApp waits 1 s after the first rows, hence "6 min" at 6:55 for a 7:02 leave-by.
import { test, expect } from '@playwright/test';
import { openApp, tick, tickTo, pauseClock, rowHeads, commute, CONFIG, cssColor, stateBar, NO_BAR } from './helpers.js';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

test('rows show the leave-by countdown, leg strip, arrival, and expand on tap', async ({ page }) => {
  await openApp(page, { time: '06:55' });
  expect(await rowHeads(page)).toEqual(['Leave in 6 min 7:02am', 'Leave in 34 min 7:30am', 'Leave in 1h 02m 7:58am', 'Leave in 1h 30m 8:26am']);
  const first = page.locator('.row').first();
  // The first leg with its headsign, the others without (CLAUDE.md "UI rules").
  await expect(first.locator('.strip .stop')).toHaveText(['Bus 132', 'Orange']);
  await expect(first.locator('.summary')).toContainText('arrive ~7:57am'); // Orange has no predictions: by its headway
  await expect(first.locator('.summary .chev')).toHaveText('▾');
  await expect(page.locator('#status-text')).toHaveText('Updated 6:55am');

  await first.click();
  await expect(first.locator('.row-toggle')).toHaveAttribute('aria-expanded', 'true');
  // Stops as the rail's nodes (names from the responses' included stops), each with its time;
  // each ride between its stops, as a bar in the route's color; walks and transfers short.
  const tl = first.locator('.timeline');
  await expect(tl.locator('.step.stop .n')).toHaveText(['Main St @ South St', 'Washington St opp Oak Grove Sta', 'Oak Grove', 'State']);
  await expect(tl.locator('.step.stop .t')).toHaveText(['7:08am', '7:22am', '~7:32am', '~7:47am']);
  await expect(tl.locator('.step.ride')).toHaveText([/^Bus 132 · 2 stops · 14 min\s*toward Malden\s*scheduled$/i, /^Orange Line · 1 stop · 15 min\s*toward Forest Hills\s*every 6 min$/i]);
  // The trip's headsign on its own line, the badge beside it (2026-11-17), not on the ride line.
  await expect(tl.locator('.step.ride .toward')).toHaveText([/^toward Malden\s*scheduled$/i, /^toward Forest Hills\s*every 6 min$/i]);
  await expect(tl.locator('.step.ride .toward .badge')).toHaveCount(2);
  await expect(tl.locator('.step.ride > .badge')).toHaveCount(0);
  expect(await tl.locator('.tl-leg').evaluateAll(ls => ls.map(l => l.style.getPropertyValue('--c')))).toEqual(['#FFC72C', '#ED8B00']);
  // The transfer: its walk and the time to spare ("~": the Orange Line by its headway).
  await expect(tl.locator('.step.walk')).toHaveText(['Walk 5 min · 1 min early at the stop', 'Walk 5 min · ~5 min early', 'Walk 10 min']);
  // Arrive at the end; no Leave node (the row's header has the leave-by, 2026-11-17).
  await expect(tl.locator('.step.end')).toHaveText([/^Arrive\s*~7:57am$/]);
  await expect(tl.locator('.step').first()).toHaveClass(/\bwalk\b/);
  await expect(tl.locator('.step').last()).toHaveClass(/\bend\b/);
  await expect(tl.locator('.step.walk .walk-icon')).toHaveCount(3);
  // Tapping a stop shows its full name (kept across re-renders) and doesn't collapse the row.
  const drop = tl.locator('.step.stop').nth(1);
  await drop.click();
  await expect(drop).toHaveClass(/\bfull\b/);
  await expect(first.locator('.row-toggle')).toHaveAttribute('aria-expanded', 'true');
  await tick(page, 1500);
  await expect(tl.locator('.step.stop').nth(1)).toHaveClass(/\bfull\b/);
  await tl.locator('.step.stop').nth(1).click();
  await expect(tl.locator('.step.stop').nth(1)).not.toHaveClass(/\bfull\b/);
  await expect(first.locator('.row-foot')).toContainText('Track');
  await expect(first.locator('.row-foot .chev')).toHaveText('▴');
  await first.click();
  await expect(first.locator('.timeline')).toHaveCount(0);
});

test('one expanded row at a time; the tapped row stays where it was on screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await openApp(page, { time: '06:55' });
  await pauseClock(page); // no once-a-second redraw between the measures
  const row = i => page.locator('#rows .row').nth(i);
  const open = i => row(i).locator('.row-toggle');
  await row(0).click();
  await expect(open(0)).toHaveAttribute('aria-expanded', 'true');
  // The next row, below the expanded one: scrolled into view, then tapped.
  await page.evaluate(() => document.querySelectorAll('#rows .row')[1].scrollIntoView({ block: 'center' }));
  const top = () => page.evaluate(() => document.querySelectorAll('#rows .row')[1].getBoundingClientRect().top);
  const before = await top();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await row(1).locator('.row-toggle').click();
  await expect(open(1)).toHaveAttribute('aria-expanded', 'true');
  await expect(open(0)).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#rows .timeline')).toHaveCount(1);
  await expect.poll(async () => Math.abs(await top() - before)).toBeLessThan(2);
  // Tapping the open one collapses it: none expanded.
  await row(1).locator('.row-toggle').click();
  await expect(page.locator('#rows .timeline')).toHaveCount(0);
});

test('an expanded row\'s rides show their stop count, fetched once per trip on expand', async ({ page }) => {
  const scenario = commute();
  // Orange from Oak Grove with Malden Center, Wellington and Assembly before State: 4 stops.
  for (const t of scenario.trips.filter(x => x.id.startsWith('OLin'))) t.stops.splice(1, 0, ['70034', t.stops[0][1]], ['70032', t.stops[0][1]], ['70278', t.stops[0][1]]);
  const mbta = await openApp(page, { time: '06:55', scenario, proxy: {} });
  const tripHits = () => mbta.proxyHits.filter(h => h.path === '/schedules' && h.query.has('filter[trip]'));
  expect(tripHits()).toHaveLength(0); // collapsed rows cost nothing
  const first = page.locator('.row').first();
  await first.click();
  await expect(first.locator('.timeline .step.ride')).toHaveText([/^Bus 132 · 2 stops · 14 min/, /^Orange Line · 4 stops · 15 min/]);
  expect(tripHits().map(h => h.query.get('filter[date]'))).toEqual(['2026-10-05', '2026-10-05']);
  await first.locator('.row-toggle').click();
  await first.click();
  await expect(first.locator('.timeline .step.ride')).toHaveText([/· 2 stops ·/, /· 4 stops ·/]);
  await tick(page, 1500);
  expect(tripHits()).toHaveLength(2); // kept per trip
});

test('before stop names are known, the timeline keeps its shape with "—"', async ({ page }) => {
  await openApp(page, { time: '06:55', scenario: { ...commute(), unnamed: true } });
  const first = page.locator('.row').first();
  await first.click();
  await expect(first.locator('.timeline .step.stop .n')).toHaveText(['—', '—', '—', '—']);
  await expect(first.locator('.timeline .step.stop .t')).toHaveText(['7:08am', '7:22am', '~7:32am', '~7:47am']);
});


test('only the target ride is green; later rows are neutral', async ({ page }) => {
  await openApp(page, { time: '06:55' });
  const green = await cssColor(page, '--green');
  const [first, second] = [page.locator('.row').nth(0), page.locator('.row').nth(1)];
  await expect(first).toHaveClass(/\bgreen\b.*\bcatch\b/);
  await expect(first).toHaveCSS('box-shadow', stateBar(green));
  await expect(first.locator('.big')).toHaveCSS('color', green);
  await expect(second).toHaveClass(/\bgreen\b/);
  await expect(second).not.toHaveClass(/\bcatch\b/);
  await expect(second).toHaveCSS('box-shadow', NO_BAR); // no bar on later rides
  await expect(second.locator('.big')).not.toHaveCSS('color', green);
  // The first one missed: the next becomes the target.
  await tickTo(page, '07:03:30');
  await expect(first).toHaveClass(/\bmissed\b/);
  await expect(second).toHaveClass(/\bcatch\b/);
  await expect(second.locator('.big')).toHaveCSS('color', green);
});

test('a belled row past its leave-by, or missed but still to leave, shows amber or red, not green', async ({ page }) => {
  await openApp(page, { time: '06:55' });
  await page.locator('.row-toggle').first().click();
  await page.getByRole('button', { name: 'Track', exact: true }).click();
  await tick(page, 1000);
  const first = page.locator('.row').first();
  await tickTo(page, '06:59:30');
  await expect(first).toHaveClass(/\bamber\b.*\bcatch\b.*\btracked\b/);
  await expect(first.locator('.big')).toHaveCSS('color', await cssColor(page, '--amber'));
  await tickTo(page, '07:02:30');
  await expect(first).toHaveClass(/\bhurry\b/);
  await expect(first.locator('.big')).toHaveCSS('color', await cssColor(page, '--amber'));
  await tickTo(page, '07:03:30');
  await expect(first).toHaveClass(/\bmissed\b.*\bdeparts\b/);
  await expect(first.locator('.big')).toHaveCSS('color', await cssColor(page, '--red'));
});

for (const width of [390, 360]) {
  test(`a long countdown keeps the time on its line (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openApp(page, { time: '06:55' });
    // Every time on its headline's line unless already at the smallest step, and a headline shrunk
    // only when it wouldn't fit at the size before (font-independent: CI's fonts are wider than the
    // sandbox's Inter or SF Pro).
    const check = () => page.locator('.row .big').evaluateAll(bigs => bigs.map(b => {
      const label = b.firstElementChild, at = b.querySelector('.at');
      const fits = () => at.getBoundingClientRect().top < label.getBoundingClientRect().bottom;
      const ok = fits();
      const step = b.classList.contains('fit2') ? 'fit2' : b.classList.contains('fit1') ? 'fit1' : null;
      let needed = true;
      if (step) {
        b.classList.remove(step);
        if (step === 'fit2') b.classList.add('fit1');
        needed = !fits();
        b.classList.remove('fit1');
        b.classList.add(step);
      }
      return (ok || step === 'fit2') && needed;
    }));
    expect(await rowHeads(page)).toContain('Leave in 1h 30m 8:26am');
    expect(await check()).toEqual([true, true, true, true]);
    await page.locator('#enroute').getByRole('button', { name: 'At the stop' }).click();
    await tick(page, 1000);
    expect((await rowHeads(page)).filter(h => /^Departs in 1h \d\dm /.test(h))).toHaveLength(2);
    expect(await check()).toEqual([true, true, true, true]);
  });
}

test('countdown goes green → amber → hurry (amber) → missed (red, then gray), and the missed row leaves after 5 min', async ({ page }) => {
  await openApp(page, { time: '06:55' });
  const first = page.locator('.row').first();
  await expect(first).toHaveClass(/\bgreen\b/);
  await tickTo(page, '06:59:30');
  await expect(first).toHaveClass(/\bamber\b/);
  await expect(first.locator('.big')).toContainText('Leave in 2 min');
  await tickTo(page, '07:02:30');
  await expect(first).toHaveClass(/\bhurry\b/);
  // Past the leave-by: counting to the first departure, and showing it (CLAUDE.md "UI rules").
  await expect(first.locator('.big')).toContainText('Departs in 5 min');
  await expect(first.locator('.big')).toContainText('7:08am');
  const amber = await cssColor(page, '--amber'), red = await cssColor(page, '--red');
  await expect(first.locator('.big')).toHaveCSS('color', amber);
  await expect(first).toHaveCSS('box-shadow', stateBar(amber));
  await tickTo(page, '07:03:30');
  await expect(first).toHaveClass(/\bmissed\b/);
  await expect(first).toHaveClass(/\bdeparts\b/);
  await expect(first.locator('.big')).toContainText('Departs in 4 min');
  await expect(first.locator('.big')).toHaveCSS('font-size', '28px'); // full size while still to leave
  await expect(first.locator('.big')).toHaveCSS('color', red);
  await expect(first).toHaveCSS('box-shadow', stateBar(red));
  await tickTo(page, '07:10');
  await expect(first.locator('.big')).toContainText('Missed · left 2 min ago');
  await expect(first).not.toHaveClass(/\bdeparts\b/);
  await expect(first.locator('.big')).toHaveCSS('font-size', '20px');
  await expect(first.locator('.big')).toHaveCSS('color', await cssColor(page, '--muted'));
  await tickTo(page, '07:13:30');
  await expect(page.locator('.row.missed')).toHaveCount(0);
  await expect(first.locator('.big')).toContainText('7:30am');
});

test('alerts for the trip\'s routes are listed', async ({ page }) => {
  const scenario = { ...commute(), alerts: [{ id: 'a1', effect: 'DELAY', header: 'Orange Line delays of about 10 minutes', route: 'Orange' }] };
  await openApp(page, { time: '07:00', scenario });
  await expect(page.locator('#alerts')).toContainText('DELAY');
  await expect(page.locator('#alerts')).toContainText('Orange Line delays of about 10 minutes');
});

test('switching to a trip with no data yet shows its own Loading…, then "Still loading…"', async ({ page }) => {
  const mbta = await openApp(page, { time: '07:00' });
  mbta.mode = 'hang';
  await page.locator('#toggle select').selectOption({ label: 'Office to home' });
  await expect(page.locator('#status-text')).toHaveText('Loading…');
  await expect(page.locator('.row')).toHaveCount(0);
  await expect(page.locator('.empty')).toHaveText('');
  await expect(page.locator('#enroute')).toBeHidden(); // [hidden] wins over the bar's display:flex
  await expect(page.locator('#refresh')).toHaveClass(/busy/);
  await tick(page, 6000);
  await expect(page.locator('#status-text')).toHaveText('Still loading… (MBTA is slow)');
  mbta.release();
  await expect(page.locator('.row').first()).toBeVisible();
  await expect(page.locator('#status-text')).toHaveText(/^Updated 7:00am/);
});

test('old data shows its age in amber until a refresh lands', async ({ page }) => {
  const mbta = await openApp(page, { time: '06:58' });
  mbta.mode = 'hang';
  await tick(page, 60_000); // a poll starts and hangs
  await expect(page.locator('#status-text')).toHaveText('Updated 6:58am');
  await tick(page, 90_000); // older than two 60-s intervals (leave-by is near)
  await expect(page.locator('#status-text')).toHaveText('Updated 6:58am (2 min ago)');
  await expect(page.locator('#status')).toHaveClass(/\bold\b/);
  mbta.release();
  await expect(page.locator('#status-text')).toHaveText('Updated 7:00am');
  await expect(page.locator('#status')).not.toHaveClass(/\bold\b/);
});

test('errors show Retry and back off 10 s, 20 s, 40 s', async ({ page }) => {
  const mbta = await openApp(page, { time: '07:00' });
  mbta.mode = '503';
  await page.locator('#refresh').click();
  await expect(page.locator('#status-text')).toHaveText('Stale (HTTP 503) · last updated 7:00am');
  await expect(page.locator('#retry')).toBeVisible();
  const failedAt = await page.evaluate(() => Date.now());
  mbta.hits.length = 0;
  for (let i = 0; i < 75; i++) await tick(page, 1000);
  // A hit's time is read when its route handler runs, which on a slow machine can fall in the next
  // 1-s tick: ±2 s.
  const attempts = [...new Set(mbta.hits.map(h => Math.round((h.at - failedAt) / 1000)))];
  expect(attempts.length).toBe(3);
  expect(attempts[0]).toBeGreaterThanOrEqual(8);
  expect(attempts[0]).toBeLessThanOrEqual(12);
  expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(18);
  expect(attempts[1] - attempts[0]).toBeLessThanOrEqual(22);
  expect(attempts[2] - attempts[1]).toBeGreaterThanOrEqual(38);
  expect(attempts[2] - attempts[1]).toBeLessThanOrEqual(42);

  mbta.mode = 'ok';
  await page.locator('#retry').click();
  await expect(page.locator('#status-text')).toHaveText(/^Updated /);
  await expect(page.locator('#retry-wrap')).toBeHidden();
  mbta.hits.length = 0;
  for (let i = 0; i < 30; i++) await tick(page, 1000);
  expect(mbta.hits).toHaveLength(0); // back to the normal interval
});

test('rate limiting counts down to the next minute, then retries', async ({ page }) => {
  const mbta = await openApp(page, { time: '07:00:20' });
  mbta.mode = '429';
  await page.locator('#refresh').click();
  await expect(page.locator('#status-text')).toHaveText(/^Rate limited · retry in (\d+) s · last updated 7:00am$/);
  await expect(page.locator('#retry-wrap')).toBeHidden();
  const before = Number((await page.locator('#status-text').innerText()).match(/retry in (\d+)/)[1]);
  await tick(page, 5000);
  const after = Number((await page.locator('#status-text').innerText()).match(/retry in (\d+)/)[1]);
  expect(before - after).toBe(5);
  mbta.mode = 'ok';
  await tick(page, (after + 1) * 1000);
  await expect(page.locator('#status-text')).toHaveText('Updated 7:01am');
});

test('the refresh icon spins for whole turns', async ({ page }) => {
  await openApp(page, { time: '07:00' });
  // The page clock runs in real time; pause it so test latency doesn't count as spinning.
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000);
  const refresh = page.locator('#refresh');
  await refresh.click();
  await expect(page.locator('#status-text')).toHaveText('Updated 7:00am');
  await expect(refresh).toHaveClass(/busy/);
  await tick(page, 600);
  await expect(refresh).toHaveClass(/busy/);
  await tick(page, 300); // past one 800-ms turn
  await expect(refresh).not.toHaveClass(/busy/);
});

test('late in the evening, the next service day fills the list with weekday times', async ({ page }) => {
  await openApp(page, { time: '23:30' });
  const heads = await rowHeads(page);
  expect(heads.some(h => h.includes('Tue '))).toBe(true);
});

// The MBTA's real-time display guidelines: a subway leg with no predictions shows its headway,
// not scheduled times. Office to home timed on the Orange Line (every 6 min); the bus is predicted.
test('a subway leg with no predictions shows its headway and "~" times; a predicted train brings it back', async ({ page }) => {
  const config = structuredClone(CONFIG);
  config.trips[1].timingLeg = 0;
  const scenario = commute();
  for (const t of scenario.trips) t.live = t.route === '132';
  const mbta = await openApp(page, { time: '17:00', config, scenario });
  const row = page.locator('.row:not(.missed)').first();
  await expect(row.locator('.summary .badge')).toHaveText('every 6 min');
  await expect(row.locator('.summary .arrive')).toHaveText(/^arrive \d+:\d+pm$/); // from the live bus
  await row.click();
  const tl = row.locator('.timeline');
  await expect(tl.locator('.step.ride .badge')).toHaveText(['every 6 min', 'live']);
  await expect(tl.locator('.step.stop .t')).toHaveText([/^~\d+:\d+pm$/, /^~\d+:\d+pm$/, /^\d+:\d+pm$/, /^\d+:\d+pm$/]);
  await expect(tl.locator('.step.end .t')).toHaveText([/^\d+:\d+pm$/]); // Arrive stays plain
  // Home to office ends on the Orange Line: the arrival is "~".
  await page.locator('#toggle select').selectOption('0');
  await expect(page.locator('.row .summary .arrive').first()).toHaveText(/^arrive ~\d+:\d+pm$/);
  // One Orange train predicted: predictions first, no headway.
  const one = scenario.trips.find(t => t.id === 'OLout-1729');
  one.live = true;
  mbta.scenario = scenario;
  await page.locator('#toggle select').selectOption('1');
  await page.locator('#refresh').click();
  await tick(page, 1000);
  await expect(page.locator('.row .summary .badge', { hasText: 'live' }).first()).toBeVisible(); // the 5:29 train
  await expect(page.locator('.badge', { hasText: 'every' })).toHaveCount(0);
  await expect(page.locator('.row .arrive', { hasText: '~' })).toHaveCount(0);
});

test('with only the next service day\'s trains left, rows keep SCHEDULED', async ({ page }) => {
  const config = structuredClone(CONFIG);
  config.trips[1].timingLeg = 0;
  const scenario = commute();
  for (const t of scenario.trips) t.live = t.route === '132';
  await openApp(page, { time: '23:58', config, scenario });
  await expect(page.locator('.row .summary .badge').first()).toHaveText('scheduled');
  await expect(page.locator('.badge', { hasText: 'every' })).toHaveCount(0);
});

// The header (2026-11-12): the trip picker is a select for any number of trips, with
// "Plan a trip…" after the trips; no map button and no "Plan a trip…" button.
test('crossing 3 a.m.: tomorrow\'s rows become today\'s without a reload', async ({ page }) => {
  const mbta = await openApp(page, { time: '02:58' });
  const row = page.locator('.row').first();
  await row.click();
  await expect(row.locator('.timeline')).toBeVisible();
  // The next service day's rows can't be belled.
  await expect(row.getByRole('button', { name: 'Track', exact: true })).toHaveCount(0);
  // No schedules from here on: only the prefetched ones can make these rows today's.
  mbta.failPaths['/schedules'] = 503;
  await tickTo(page, '03:00:30');
  await expect(row.getByRole('button', { name: 'Track', exact: true })).toBeVisible(); // still expanded
  await expect(row).toHaveClass(/catch/);
});

test('past 3 a.m. with no next day fetched yet, the new service date\'s schedules are asked for', async ({ page }) => {
  // One ride left in the old service day after 3:00, so the next day isn't fetched ahead.
  const scenario = commute();
  const date = '2026-10-04';
  scenario.trips.push(
    { id: 'late-132', route: '132', direction: 1, date, stops: [['25996', '27:20'], ['25997', '27:24'], ['5991', '27:34']] },
    { id: 'late-OL', route: 'Orange', direction: 0, date, stops: [['70036', '27:44'], ['70022', '27:59']] },
  );
  const mbta = await openApp(page, { time: '02:58', scenario, config: { ...CONFIG, departureCount: 1 } });
  const asked = () => mbta.hits.filter(h => h.path === '/schedules' && h.query.get('filter[date]') === '2026-10-05');
  expect(asked()).toHaveLength(0);
  await tickTo(page, '03:01:30');
  await expect.poll(() => asked().length).toBeGreaterThan(0);
});

test('the trip picker: a select even for one trip, "Plan a trip…" opens the planner and keeps the shown trip', async ({ page }) => {
  await openApp(page, { time: '07:00', config: { ...CONFIG, trips: [CONFIG.trips[0]] } });
  const picker = page.locator('header #toggle select');
  await expect(picker).toBeVisible();
  await expect(picker).toHaveAccessibleName('Trip');
  await expect(picker.locator('option')).toHaveText(['Home to office', 'Plan a trip…']);
  await expect(picker.locator('hr')).toHaveCount(1);
  await expect(page.locator('header button')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Route map' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Plan a trip…' })).toHaveCount(0);
  await picker.selectOption({ label: 'Plan a trip…' });
  await expect(page.locator('#setup')).toBeVisible();
  await expect(page.locator('#setup')).toContainText('Plan a trip');
  await expect(picker).toHaveValue('0');
  await page.locator('#setup').getByRole('button', { name: 'Cancel' }).first().click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(picker).toHaveValue('0');
  await expect(picker.locator('option:checked')).toHaveText('Home to office');
});
