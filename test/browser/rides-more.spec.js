// The list's extra rides: "Show previous rides" (first-leg vehicles that left in the last
// 15 min, drawn like upcoming rows, with "I got on" when expanded) and "Show more rides" (4 more rows per tap).
// Office to home at 5:43pm: Orange from State every 6 min (5:29, 5:35, 5:41 have left; 15-min
// ride), 5-min transfer, bus 132 from Oak Grove at 5:58 and 6:26 (12-min ride), 5-min walk.
import { test, expect } from '@playwright/test';
import { openApp, tick, tickTo, riding, commute } from './helpers.js';

test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

const listBtn = (page, name) => page.locator('#rows').getByRole('button', { name, exact: true });
const prevRows = page => page.locator('.row.prev');
const toast = page => page.locator('#toast');

test('previous rides list the trains that left in the last 15 min, in place of the missed row', async ({ page }) => {
  // 5:39pm: the 5:35pm train (the missed row's) left 4 min ago; 5:23pm left 16 min ago.
  await openApp(page, { time: '17:39' });
  await expect(prevRows(page)).toHaveCount(0);
  await expect(page.locator('.row.missed')).toHaveCount(1);
  await listBtn(page, 'Show previous rides ▾').click();
  await expect(prevRows(page).locator('.big')).toHaveText([
    /Missed · left 10 min ago\s*5:29pm/, /Missed · left 4 min ago\s*5:35pm/]);
  // A gap between the previous rides and the next row.
  // (positions are read in one go: a redraw between two reads detaches the rows)
  await expect.poll(() => page.evaluate(() => {
    const last = [...document.querySelectorAll('.row.prev')].at(-1), next = document.querySelector('#rows > li.row:not(.prev)');
    return next.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
  })).toBeGreaterThanOrEqual(22);
  await expect(prevRows(page).locator('.strip')).toHaveText([/Orange\s*Bus 132/, /Orange\s*Bus 132/]);
  await expect(prevRows(page).locator('.summary .arrive')).toHaveText(['arrive 6:15pm', 'arrive 6:15pm']);
  await expect(prevRows(page).locator('.badge')).toHaveCount(2);
  await expect(prevRows(page).getByRole('button', { name: /^I got on/ })).toHaveCount(0); // collapsed
  // Expanded: the timeline from boarding (no Leave or walk to the stop), I got on left of ▴.
  const row = prevRows(page).nth(1);
  await row.locator('.row-toggle').click();
  await expect(row.locator('.timeline')).not.toContainText('Leave');
  await expect(row.locator('.timeline')).not.toContainText('early at the stop');
  await expect(row.locator('.timeline .step.stop .n')).toHaveText(['State', 'Oak Grove', 'Washington St @ Oak Grove Station', 'Main St @ South St']);
  const got = row.locator('.row-foot').getByRole('button', { name: 'I got on the 5:35pm Orange' });
  await expect(got).toBeVisible();
  await expect.poll(() => row.locator('.row-foot').evaluate(foot => {
    const x = sel => foot.querySelector(sel).getBoundingClientRect().x;
    return x('.chev') - x('button[aria-label^="I got on"]');
  })).toBeGreaterThan(0);
  await row.locator('.row-toggle').click();
  await expect(got).toHaveCount(0);
  await expect(page.locator('.row.missed')).toHaveCount(0); // its 5:35pm train is listed above
  await listBtn(page, 'Hide previous rides ▴').click();
  await expect(prevRows(page)).toHaveCount(0);
  await expect(page.locator('.row.missed')).toHaveCount(1);
});

test('a missed ride that has not left yet stays while previous rides are open', async ({ page }) => {
  // 5:30pm: the 5:35pm train is missed (10-min walk) but leaves in 4-5 min; 5:17pm, 5:23pm and 5:29pm have left.
  await openApp(page, { time: '17:30' });
  await expect(page.locator('.row.missed .big')).toContainText('Departs in 4 min');
  await listBtn(page, 'Show previous rides ▾').click();
  await expect(prevRows(page).locator('.big .at')).toHaveText(['5:17pm', '5:23pm', '5:29pm']);
  await expect(page.locator('.row.missed')).toHaveCount(1);
});

test('I got on tracks that ride from its departure, with Undo', async ({ page }) => {
  await openApp(page, { time: '17:43' });
  await listBtn(page, 'Show previous rides ▾').click();
  await prevRows(page).filter({ hasText: '5:41pm' }).locator('.row-toggle').click();
  await page.getByRole('button', { name: 'I got on the 5:41pm Orange' }).click();
  await tick(page, 500);
  await expect(page.locator('.ride-head')).toHaveText(riding('Orange')); // off at 5:56pm
  await expect(page.locator('.ride-outlook')).toContainText('Bus 132');
  await expect(page.locator('.ride-outlook')).toContainText('6:26pm');
  await expect(toast(page)).toContainText('Tracking started');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await tick(page, 500);
  await expect(page.locator('.row.ride')).toHaveCount(0);
  await expect(listBtn(page, 'Show previous rides ▾')).toBeVisible();
});

test('the expanded missed row has I got on once its train has left', async ({ page }) => {
  // 5:30pm: the 5:35pm train is still to leave: no I got on.
  await openApp(page, { time: '17:30' });
  const missed = page.locator('.row.missed');
  await missed.locator('.row-toggle').click();
  await expect(missed.locator('.row-foot')).toBeVisible();
  await expect(missed.getByRole('button', { name: /^I got on/ })).toHaveCount(0);
  // 5:38pm (3 min after it left): collapsed, no button; expanded, I got on.
  await tickTo(page, '17:38');
  await missed.locator('.row-toggle').click();
  await expect(missed.locator('.row-foot')).toHaveCount(0);
  await expect(missed.getByRole('button', { name: /^I got on/ })).toHaveCount(0);
  await missed.locator('.row-toggle').click();
  await missed.getByRole('button', { name: 'I got on the 5:35pm Orange' }).click();
  await tick(page, 500);
  await expect(page.locator('.ride-head')).toHaveText(riding('Orange'));
  await expect(page.locator('.ride-outlook')).toContainText('Bus 132');
  await expect(page.locator('.ride-outlook')).toContainText('5:58pm');
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await tick(page, 500);
  await expect(page.locator('.row.ride')).toHaveCount(0);
  await expect(page.locator('.row.missed')).toHaveCount(1);
});

test('a subway train predicted as an ADDED trip shows once, live, not next to its scheduled twin', async ({ page }) => {
  // The 5:35pm Orange runs as ADDED-1 (predictions only); its scheduled trip has no prediction.
  // The other Orange trains are predicted under their scheduled ids.
  const scenario = commute();
  for (const t of scenario.trips) if (t.route === 'Orange' && t.direction === 1) t.live = t.id !== 'OLout-1735';
  scenario.trips.push({ id: 'ADDED-1', route: 'Orange', direction: 1, added: true, live: true, stops: [['70023', '17:35'], ['70036', '17:50']] });
  await openApp(page, { time: '17:30', scenario });
  const at535 = page.locator('#rows > li.row', { hasText: '5:35pm' });
  await expect(at535).toHaveCount(1);
  await expect(at535.locator('.badge')).toHaveText('live');
  // 5:38pm: it has left (no prediction now; the app remembers it), listed once among the previous rides.
  await tickTo(page, '17:38');
  await listBtn(page, 'Show previous rides ▾').click();
  await expect(prevRows(page).locator('.big .at')).toHaveText(['5:29pm', '5:35pm']);
  await expect(at535).toHaveCount(1);
  await expect(at535.locator('.badge')).toHaveText('live');
});

test('Show more rides adds 4 rows per tap', async ({ page }) => {
  await openApp(page, { time: '17:43' });
  const rows = page.locator('#rows > li.row');
  await expect(rows).toHaveCount(4);
  await listBtn(page, 'Show more rides ▾').click();
  await expect(rows).toHaveCount(8);
  await expect(rows.nth(7).locator('.big')).toContainText('9:06pm');
  // "Show fewer rides" beside it: all the extras at once, back at the top, focus on "Show more".
  await listBtn(page, 'Show more rides ▾').click();
  await expect(rows).toHaveCount(12);
  await expect(listBtn(page, 'Show fewer rides ▴')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const y = text => [...document.querySelectorAll('#rows button')].find(b => b.textContent.trim() === text).getBoundingClientRect().y;
    return Math.abs(y('Show more rides ▾') - y('Show fewer rides ▴'));
  })).toBeLessThan(2);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await listBtn(page, 'Show fewer rides ▴').click();
  await expect(rows).toHaveCount(4);
  await expect(listBtn(page, 'Show fewer rides ▴')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(listBtn(page, 'Show more rides ▾')).toBeFocused();
  // No more rides to add: "Show fewer" alone.
  while (await listBtn(page, 'Show more rides ▾').count()) await listBtn(page, 'Show more rides ▾').click();
  await expect(listBtn(page, 'Show fewer rides ▴')).toHaveCount(1);
  // Switching trips resets it.
  await page.locator('#toggle select').selectOption({ label: 'Home to office' });
  await page.locator('#toggle select').selectOption({ label: 'Office to home' });
  await expect(rows).toHaveCount(4);
});

test('rides read as one divided list; previous rides are their own card', async ({ page }) => {
  await openApp(page, { time: '17:39' });
  await listBtn(page, 'Show previous rides ▾').click();
  await expect(prevRows(page)).toHaveCount(2);
  // Per row: its card, its rounded corners (top-left/bottom-left), its top border, and how far
  // below the previous row it starts (0: touching, the upper row's border the divider). The rows
  // redraw every second, so read them in one evaluate.
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#rows > li.row')].map((li, i, all) => {
    const cs = getComputedStyle(li);
    const gap = i ? Math.round(li.getBoundingClientRect().top - all[i - 1].getBoundingClientRect().bottom) : null;
    return `${li.classList.contains('prev') ? 'prev' : 'next'} ${cs.borderTopLeftRadius}/${cs.borderBottomLeftRadius} top ${cs.borderTopWidth} gap ${gap === null ? '-' : gap >= 22 ? '22+' : gap}`;
  }))).toEqual([
    'prev 12px/0px top 1px gap -',
    'prev 0px/12px top 0px gap 0',
    'next 12px/0px top 1px gap 22+', // a new card after the previous rides
    'next 0px/0px top 0px gap 0',
    'next 0px/12px top 0px gap 0',
  ]);
});
