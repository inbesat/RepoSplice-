// P-233: choosing the two repositories and their files.

import { expect, test } from '@playwright/test';
import { addBothSources, installApiFixtures, selectOneFilePerSlot } from './helpers.js';

test('choose repositories and files, and keep them after a reload', async ({ page }) => {
  await installApiFixtures(page);
  await page.goto('/');
  const steps = page.getByRole('navigation', { name: 'Merge steps' });
  await expect(steps.getByRole('link')).toHaveCount(1);

  await addBothSources(page);
  await selectOneFilePerSlot(page);
  await expect(page.getByTestId('slot-counts')).toHaveText(/1.*1/);
  await expect(steps).toContainText('1 + 1 file');

  await page.reload();
  await page.getByRole('link', { name: 'Continue to Run' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Describe what to build');
});

test('the page fits a phone, with the steps at the bottom', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installApiFixtures(page);
  await page.goto('/');
  await addBothSources(page);
  for (const path of ['/sources', '/select', '/stitch', '/review', '/history', '/settings']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
  }
  await expect(page.getByTestId('bottom-stepper')).toBeInViewport();
});
