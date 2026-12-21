// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from '@playwright/test';
import { openRoot, openRooms } from './elm-audit-support';

test('read-marker updates keep ordinary messages out of a mentions-only room badge', async ({ page }) => {
  const wire = await openRoot(page);
  const composer = page.getByLabel('Message', { exact: true });
  await composer.fill('/notify mentions');
  await composer.press('Enter');
  await page.getByTestId('nav-home').locator('visible=true').click();
  const stamp = new Date(Date.now() + 1000).toISOString();
  wire.push(
    `@time=${stamp};msgid=marker-plain :mara!m@h PRIVMSG #root :No mention here`,
    `@time=${stamp};msgid=marker-ping :mara!m@h PRIVMSG #root :kai, a mention here`,
    `:onyx.test MARKREAD #root timestamp=${new Date(Date.now() + 500).toISOString()}`,
  );
  await openRooms(page);
  await expect(page.locator('#client-rooms').getByRole('button', { name: /^#root, .*1 unread message, 1 mention/ })).toBeVisible();
});

test('leaving a room keeps later history unread', async ({ page }) => {
  const wire = await openRoot(page);
  const goHome = () => page.getByTestId('nav-home').locator('visible=true').click();
  await goHome();
  const unread = page.getByTestId('home').getByRole('button', { name: '#quiet, Room, 1 unread' });
  const before = new Date(Date.now() - 10_000).toISOString();
  const after = new Date(Date.now() - 5_000).toISOString();
  wire.push(`@time=${before};msgid=direct-open-loaded :mara!m@h PRIVMSG #quiet :Ready to read`);
  await unread.click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true }).getByText('Ready to read', { exact: true })).toBeVisible();
  await goHome();
  await expect(unread).toHaveCount(0);
  wire.push(
    ':onyx.test BATCH +open-late chathistory #quiet',
    `@batch=open-late;time=${after};msgid=direct-open-late :mara!m@h PRIVMSG #quiet :Fetched after leaving`,
    ':onyx.test BATCH -open-late',
  );
  await expect(unread).toBeVisible();
});

test('Home catch-up leaves messages from a later replay unread', async ({ page }) => {
  const wire = await openRoot(page);
  await page.getByTestId('nav-home').locator('visible=true').click();
  const home = page.getByTestId('home');
  const before = new Date(Date.now() - 10_000).toISOString();
  const after = new Date(Date.now() - 5_000).toISOString();
  wire.push(`@time=${before};msgid=loaded-before-catch-up :mara!m@h PRIVMSG #quiet :Already loaded`);
  const unread = home.getByRole('button', { name: '#quiet, Room, 1 unread' });
  await expect(unread).toBeVisible();
  await home.getByRole('button', { name: 'Mark all caught up' }).click();
  await expect(unread).toHaveCount(0);
  wire.push(
    ':onyx.test BATCH +catchup-late chathistory #quiet',
    `@batch=catchup-late;time=${after};msgid=loaded-after-catch-up :mara!m@h PRIVMSG #quiet :Loaded later`,
    ':onyx.test BATCH -catchup-late',
  );
  await expect(unread).toBeVisible();
});

test('a malformed read marker keeps a background mention unread', async ({ page }) => {
  const wire = await openRoot(page);
  await page.getByTestId('nav-home').locator('visible=true').click();
  const home = page.getByTestId('home');
  wire.push(
    `@time=${new Date().toISOString()};msgid=marker-mention :mara!m@h PRIVMSG #quiet :kai, please read this`,
    ':onyx.test MARKREAD #quiet timestamp=bad',
    `@time=${new Date().toISOString()};msgid=marker-later :mara!m@h PRIVMSG #quiet :A follow-up`,
  );
  await expect(home.getByRole('button', { name: '#quiet, Room, 1 mention' })).toBeVisible();
  await page.getByTestId('inbox-bell').click();
  const inbox = page.getByRole('dialog', { name: 'Notification inbox' });
  const mention = inbox.getByTestId('inbox-row').filter({ hasText: 'kai, please read this' });
  await expect(mention).toBeVisible();
  await expect(mention.getByText('Unread', { exact: true })).toHaveCount(1);
});

test('Home resumes the last room and catches up unread rooms and messages', async ({ page }) => {
  const wire = await openRoot(page);
  const home = page.getByTestId('home');
  const goHome = () => page.getByTestId('nav-home').locator('visible=true').click();
  const quietMessage = (id: string, body: string) =>
    `@time=${new Date().toISOString()};msgid=${id} :mara!m@h PRIVMSG #quiet :${body}`;
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });

  await goHome();
  await expect(home.getByRole('region', { name: 'Continue reading' }).getByRole('button', { name: '#root, Room' })).toBeVisible();
  wire.push(quietMessage('home-quiet', 'Notes from the quiet room.'));
  const unreadRooms = home.getByRole('region', { name: 'Unread rooms' });
  await unreadRooms.getByRole('button', { name: '#quiet, Room, 1 unread' }).click();
  await expect(conversation).toHaveAttribute('data-conversation', '#quiet');
  await expect(conversation.getByRole('separator', { name: 'New messages' })).toBeVisible();

  await goHome();
  const resume = home.getByRole('region', { name: 'Continue reading' });
  await expect(resume.getByRole('button', { name: '#quiet, Room' })).toBeVisible();
  wire.push(quietMessage('home-later', 'Another note for later.'));
  await expect(unreadRooms.getByRole('button', { name: '#quiet, Room, 1 unread' })).toBeVisible();
  await expect(home.getByRole('region', { name: 'Needs you' }).getByRole('button', { name: /nova, Direct message/ })).toBeVisible();
  await home.getByRole('button', { name: 'Mark all caught up' }).click();

  await expect(home.getByRole('heading', { level: 2 })).toBeFocused();
  await expect(unreadRooms).toHaveCount(0);
  await expect(home.getByRole('region', { name: 'Needs you' })).toHaveCount(0);
  await expect(home.getByRole('button', { name: 'Mark all caught up' })).toHaveCount(0);
  await resume.getByRole('button', { name: '#quiet, Room' }).click();
  await expect(conversation.getByText('Another note for later.', { exact: true })).toBeVisible();
  await expect(conversation.getByRole('separator', { name: 'New messages' })).toHaveCount(0);
});

test('catching up keeps chats reachable and room filters stay out of Messages', async ({ page }) => {
  const wire = await openRoot(page);
  const go = (tab: string) => page.getByTestId('nav-' + tab).locator('visible=true').click();
  await go('home');
  const home = page.getByTestId('home');
  const rows = home.locator('.onyx-home-row');
  await expect(home.getByRole('button', { name: /nova, Direct message/ })).toBeVisible();
  expect.soft(await home.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await home.getByRole('button', { name: 'Mark all caught up' }).click();
  await expect.soft(rows).toHaveCount(6, { timeout: 1500 });
  await expect.soft(home.getByRole('button', { name: 'nova, Direct message', exact: true })).toHaveCount(1, { timeout: 1000 });
  await go('rooms');
  await page.getByTestId('rail-filter-favorites').click();
  await go('messages');
  const rail = page.locator('#client-rooms');
  await expect.soft(page.getByTestId('rail-filter-favorites')).toHaveCount(0, { timeout: 1000 });
  await expect.soft(page.getByTestId('rail-filter-all')).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
  wire.push(':zoe!z@h PRIVMSG kai :First note', ':zoe!z@h PRIVMSG kai :Are you there?');
  const first = rail.locator('.onyx-rail-conversation').first();
  await expect(first).toHaveAttribute('title', 'zoe');
  await expect(first.locator('.onyx-rail-preview')).toHaveText('Are you there?');
  await first.click();
  await expect(page.locator('.onyx-thread-pane')).toHaveAttribute('data-conversation', 'zoe');
});
