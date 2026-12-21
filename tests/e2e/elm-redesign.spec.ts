// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from '@playwright/test';

// Elm redesign smoke: the redesigned public pages render with the right
// copy, links, and interactions, and boot without console errors.
// Runs against tests/e2e/elm.config.ts (staged Elm site, no backend).

test.describe('elm redesign', () => {
  test.beforeEach(async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(String(error)));
    (page as unknown as { __elmErrors: string[] }).__elmErrors = errors;
  });

  test.afterEach(async ({ page }) => {
    const errors = (page as unknown as { __elmErrors: string[] }).__elmErrors ?? [];
    expect(errors, 'console/page errors').toEqual([]);
  });

  test('landing opens the main room and keeps the technical reference available', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle('Onyx — rooms for your community');
    await expect(page.locator('#onyx-boot-splash')).toHaveCount(0);
    const hero = page.locator('.community-hero');
    await expect(hero.getByRole('link', { name: 'Join as a guest' })).toHaveAttribute('href', '/invite/?join=%23root');
    await expect(hero.getByRole('link', { name: 'Explore rooms' })).toHaveAttribute('href', '/community/');
    const shot = hero.getByRole('img');
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await page.getByRole('contentinfo').getByRole('link', { name: /Technical reference/ }).click();
    await expect(page).toHaveURL(/\/reference\/$/);
    await expect(page.getByText('2 — 179 command spellings')).toBeVisible();
  });

  test('Community lists public rooms and retains #root while filtering', async ({ page }) => {
    const now = Math.floor(Date.now() / 1000);
    await page.route('**/stats/data/index.json', route => route.fulfill({ json: {
      generated_at: now, network: 'Onyx', node: 'fixture', users_online: 7, network_days: [],
      channels: [
        { channel: '#root', topic: 'The main room', messages: 10, active_users: 2, present: 2, last_active: now, spark: [] },
        { channel: '#garden', topic: 'Plants and seeds', messages: 2, active_users: 1, present: 1, last_active: now, spark: [] },
      ],
    } }));
    await page.goto('/community/');
    await expect(page.getByRole('link', { name: 'Join #root', exact: true })).toHaveAttribute('href', '/invite/?join=%23root');
    const garden = page.getByRole('link', { name: 'Join #garden' });
    await expect(garden).toHaveAttribute('href', '/invite/?join=%23garden');
    await page.getByLabel('Search public rooms').fill('no match');
    await expect(garden).toHaveCount(0);
    await expect(page.getByText('No rooms match that search.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Join #root', exact: true })).toBeVisible();
  });

  test('masthead menu toggles and closes on Escape', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/about/');
    const toggle = page.getByRole('button', { name: /navigation menu/i });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#public-primary-navigation.is-open')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('about renders the story and the statement', async ({ page }) => {
    await page.goto('/about/');
    await expect(page).toHaveTitle('About Onyx — rooms for your people');
    await expect(page.getByRole('heading', { name: 'Rooms for people you already like.' })).toBeVisible();
    await expect(page.locator('.site-who-row')).toHaveCount(3);
    await page.getByText('Read the full accessibility statement').click();
    await expect(page.getByRole('heading', { name: 'Reporting accessibility bugs' })).toBeVisible();
    await expect(page.locator('#a11y-reporting-title').locator('..')).toContainText('#accessibility');
  });

  test('guides renders the plan with live progress', async ({ page }) => {
    await page.goto('/guides/');
    await expect(page.getByRole('heading', { name: 'Getting started' })).toBeVisible();
    await expect(page.locator('.guides-progress__count')).toBeVisible();
  });

  test('status renders the honest sentence and a recheck', async ({ page }) => {
    await page.goto('/status/');
    await expect(page.getByRole('heading', { name: 'Are the rooms up tonight?' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible();
  });
});
