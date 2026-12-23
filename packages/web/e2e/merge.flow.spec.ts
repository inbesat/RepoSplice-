// P-233: a whole merge, from choosing repositories to the new one, and the ways out.

import { expect, test, type Page } from '@playwright/test';
import {
  addBothSources,
  installApiFixtures,
  selectOneFilePerSlot,
  type FakeServer,
} from './helpers.js';

async function runToReview(page: Page): Promise<FakeServer> {
  const server = await installApiFixtures(page);
  await page.goto('/');
  await addBothSources(page);
  await selectOneFilePerSlot(page);
  await page.getByRole('link', { name: 'Continue to Run' }).click();
  await page.getByLabel('What should the combined project do?').fill('Use beta in alpha');
  await page.getByRole('button', { name: 'Run the merge' }).click();
  await expect(page.getByRole('heading', { name: 'Running the merge' })).toBeVisible();
  await page.waitForURL('**/review');
  await expect(page.getByRole('heading', { name: 'Review the proposal' })).toBeVisible();
  return server;
}

test('run, review, create', async ({ page }) => {
  const server = await runToReview(page);
  expect(server.sent('/api/merge')).toEqual([
    {
      sourceA: 'local-a',
      sourceB: 'local-b',
      selectionA: ['src/alpha.ts'],
      selectionB: ['src/beta.ts'],
      prompt: 'Use beta in alpha',
    },
  ]);
  await expect(page.getByText('export const alpha = 2;')).toBeVisible();

  await page.getByRole('button', { name: 'Create repository' }).click();
  const question = page.getByRole('dialog', { name: 'Create this repository?' });
  expect(server.sent('/api/merge/approve')).toHaveLength(0);
  await question.getByRole('button', { name: 'Create repository' }).click();
  await page.waitForURL('**/results');
  await expect(page.getByTestId('output-path')).toHaveText('/project/out/new-repo');
});

test('leave a file out: it must be tested again before it can be created', async ({ page }) => {
  const server = await runToReview(page);
  await page.getByRole('checkbox', { name: /repo-a\/src\/index\.ts/ }).click();
  await expect(page.getByRole('button', { name: 'Create repository' })).toBeDisabled();
  await page.getByRole('button', { name: 'Update without 1 file' }).click();
  await page.getByRole('button', { name: 'Update and test again' }).click();
  await expect(page.getByRole('heading', { name: 'Changing the proposal' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create repository' })).toBeEnabled();
  expect(server.sent('/api/merge/revise')).toEqual([{ exclude: ['repo-a/src/index.ts'] }]);
});

test('discard: nothing is created and the request is kept', async ({ page }) => {
  const server = await runToReview(page);
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByLabel(/Reason/).fill('Wrong direction');
  await page.getByRole('button', { name: 'Discard proposal' }).click();
  await expect(page.getByRole('heading', { name: 'Nothing is waiting for review' })).toBeVisible();
  await page.getByRole('link', { name: 'Go to Run' }).click();
  await expect(page.getByText(/Wrong direction/)).toBeVisible();
  await expect(page.getByLabel('What should the combined project do?')).toHaveValue(
    'Use beta in alpha'
  );
  expect(server.sent('/api/merge/reject')).toEqual([{ reason: 'Wrong direction' }]);
});
