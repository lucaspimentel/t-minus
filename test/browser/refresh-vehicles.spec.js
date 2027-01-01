// ↻ and pull-to-refresh also poll the main map's vehicles (2026-12-10); a failed vehicle poll shows
// as a note in the status line ("Map: vehicles unavailable" / "Map: rate limited"), never as the
// rows' error. DESIGN.md "Refresh", "Status line".
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openApp, tick, commute, drag, firstRow } from './helpers.js';

test.use({ hasTouch: true });
test.beforeEach(({ page }) => {
  page.on('pageerror', e => { throw e; });
});

const vehicleHits = mbta => mbta.hits.filter(h => h.path === '/vehicles');
const BUS = JSON.parse(readFileSync(new URL('./fixtures/patterns-132-1.json', import.meta.url), 'utf8'));
const busStop = id => BUS.included.find(x => x.type === 'stop' && x.id === id).attributes;
const busStops = BUS.included.find(x => x.type === 'trip').relationships.stops.data.map(s => s.id);
const vehicleAt = (id, trip, k) => ({ id, trip, route: '132', direction: 1, lat: busStop(busStops[k]).latitude, lon: busStop(busStops[k]).longitude });
const DENIED = () => {
  const no = err => setTimeout(() => err({ code: 1, PERMISSION_DENIED: 1, message: 'denied' }), 0);
  navigator.geolocation.watchPosition = (ok, err) => { no(err); return 1; };
  navigator.geolocation.getCurrentPosition = (ok, err) => no(err);
  navigator.geolocation.clearWatch = () => {};
};
const scenarioWithBus = () => ({ ...commute(), vehicles: [vehicleAt('inside', '132in-0612', 15)] });
const open = (page, extra = {}) => openApp(page, { map: true, time: '07:00', scenario: scenarioWithBus(), init: DENIED, ...extra });
const status = page => page.locator('#status');
const statusText = page => page.locator('#status-text');
const refreshBtn = page => page.locator('#refresh');

test('↻ polls the map\'s vehicles once per leg, and the vehicle moves', async ({ page }) => {
  const mbta = await open(page);
  await tick(page, 6000); // past the 5 s skip, before the next regular poll
  const before = vehicleHits(mbta).length;
  const was = await page.locator('.main-map-item [data-vehicle="inside"]').getAttribute('transform');
  mbta.scenario.vehicles[0] = vehicleAt('inside', '132in-0612', 20);
  await refreshBtn(page).click();
  await tick(page, 100);
  await expect.poll(() => vehicleHits(mbta).length).toBe(before + 2); // the 132 and the Orange Line
  await expect.poll(() => page.locator('.main-map-item [data-vehicle="inside"]').getAttribute('transform')).not.toBe(was);
});

test('↻ within 5 s of a poll sends no vehicle request', async ({ page }) => {
  const mbta = await open(page);
  const before = vehicleHits(mbta).length;
  const schedules = () => mbta.hits.filter(h => h.path === '/schedules').length;
  const was = schedules();
  await refreshBtn(page).click();
  await tick(page, 100);
  await expect.poll(schedules).toBeGreaterThan(was); // the data did refresh
  expect(vehicleHits(mbta).length).toBe(before);
});

test('a ↻ poll restarts the 10 s timer', async ({ page }) => {
  const mbta = await open(page);
  await tick(page, 6000);
  const before = vehicleHits(mbta).length;
  await refreshBtn(page).click();
  await tick(page, 100);
  await expect.poll(() => vehicleHits(mbta).length).toBe(before + 2);
  const after = before + 2;
  await tick(page, 9000); // the old timer would have fired here
  expect(vehicleHits(mbta).length).toBe(after);
  await tick(page, 2000);
  await expect.poll(() => vehicleHits(mbta).length).toBe(after + 2);
});

test('↻ keeps spinning until the vehicles answer', async ({ page }) => {
  const mbta = await open(page);
  await tick(page, 6000);
  const held = [];
  await page.route(/api-v3\.mbta\.com\/vehicles/, route => { held.push(route); });
  const schedules = () => mbta.hits.filter(h => h.path === '/schedules').length;
  const was = schedules();
  await refreshBtn(page).click();
  await expect.poll(() => held.length).toBe(2); // one per leg, held
  await expect.poll(schedules).toBeGreaterThan(was); // the data is back too
  await page.waitForTimeout(300);
  await tick(page, 2000); // past the icon's turn
  await expect(refreshBtn(page)).toHaveClass(/busy/);
  for (const r of held.splice(0)) await r.fallback();
  await tick(page, 2000);
  await expect(refreshBtn(page)).not.toHaveClass(/busy/);
  expect(mbta.hits.length).toBeGreaterThan(0);
});

test('with the map hidden ↻ sends no vehicle request', async ({ page }) => {
  const mbta = await open(page, { map: false });
  await tick(page, 6000);
  await refreshBtn(page).click();
  await tick(page, 100);
  expect(vehicleHits(mbta)).toHaveLength(0);
});

test('a pull-to-refresh polls the vehicles too', async ({ page }) => {
  const mbta = await open(page);
  await tick(page, 6000);
  const before = vehicleHits(mbta).length;
  const row = await firstRow(page); // below the map: a drag on it pans
  const release = await drag(page, [200, row.y + 10], 200);
  await release();
  await tick(page, 200);
  await expect.poll(() => vehicleHits(mbta).length).toBe(before + 2);
});

test('a failed vehicle poll adds an amber note and Retry; the next good poll clears it', async ({ page }) => {
  const mbta = await open(page);
  await expect(statusText(page)).toHaveText(/^Updated \d{1,2}:\d{2}(am|pm)$/);
  mbta.failPaths['/vehicles'] = 503;
  await tick(page, 10_000);
  await expect(statusText(page)).toHaveText(/^Updated \d{1,2}:\d{2}(am|pm) · Map: vehicles unavailable$/);
  await expect(status(page)).toHaveClass(/old/);
  await expect(page.locator('#retry')).toBeVisible();
  mbta.failPaths['/vehicles'] = null;
  await tick(page, 10_000);
  await expect(statusText(page)).not.toContainText('Map:');
  await expect(status(page)).not.toHaveClass(/old/);
  await expect(page.locator('#retry')).toBeHidden();
});

test('a 429 on the vehicles reads "Map: rate limited"; one failed leg is enough', async ({ page }) => {
  const mbta = await open(page);
  mbta.failPaths['/vehicles'] = q => (q.get('filter[route]') === '132' ? 503 : null); // the Orange Line leg answers
  await tick(page, 10_000);
  await expect(statusText(page)).toContainText('Map: vehicles unavailable');
  mbta.failPaths['/vehicles'] = q => (q.get('filter[route]') === '132' ? 503 : 429);
  await tick(page, 10_000);
  await expect(statusText(page)).toContainText('Map: rate limited');
  await expect(statusText(page)).not.toContainText('vehicles unavailable');
});

test('hiding the map clears the note', async ({ page }) => {
  const mbta = await open(page);
  mbta.failPaths['/vehicles'] = 503;
  await tick(page, 10_000);
  await expect(statusText(page)).toContainText('Map:');
  await page.getByRole('button', { name: 'Hide map' }).click();
  await tick(page, 1000);
  await expect(statusText(page)).not.toContainText('Map:');
  await expect(page.locator('#retry')).toBeHidden();
});

test('a rows error hides the note; it returns once the rows recover', async ({ page }) => {
  const mbta = await open(page);
  mbta.failPaths['/vehicles'] = 503;
  await tick(page, 10_000);
  await expect(statusText(page)).toContainText('Map: vehicles unavailable');
  mbta.mode = '503'; // everything fails, the rows' data too
  await refreshBtn(page).click();
  await tick(page, 2000);
  await expect(statusText(page)).toContainText('Stale');
  await expect(statusText(page)).not.toContainText('Map:');
  mbta.mode = 'ok';
  await page.locator('#retry').click();
  await tick(page, 2000);
  await expect(statusText(page)).toHaveText(/^Updated .* · Map: vehicles unavailable$/);
});

test('Retry with only the map note showing refreshes the data and the vehicles at once', async ({ page }) => {
  const mbta = await open(page);
  mbta.failPaths['/vehicles'] = 503;
  await tick(page, 10_000);
  await expect(statusText(page)).toContainText('Map:');
  mbta.failPaths['/vehicles'] = null;
  mbta.hits.length = 0; // a failed poll isn't cached: no 5 s wait
  await page.locator('#retry').click();
  await tick(page, 200);
  await expect.poll(() => mbta.hits.some(h => h.path === '/predictions')).toBe(true);
  await expect.poll(() => mbta.hits.some(h => h.path === '/schedules')).toBe(true);
  await expect.poll(() => vehicleHits(mbta)).toHaveLength(2);
  await expect(statusText(page)).not.toContainText('Map:');
});
