// Kept out of helpers.js: a unit test (sim-mbta.test.js) imports that one, and CI's unit job has
// no npm packages.
import { expect } from '@playwright/test';
import { openSetupPage, numberInput, stubPushServer } from './helpers.js';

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
