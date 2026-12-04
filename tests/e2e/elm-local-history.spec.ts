// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from '@playwright/test';
import { assertLocalElmLive } from './elm-local-support';
import { parseIRCMessage } from '../../src/lib/irc/parser';

type HistoryFrames = { sent: string[]; received: string[] };
type HistoryWindow = Window & { onyxHistoryFrames?: HistoryFrames };

test('Elm browser establishes a real WSS connection for the selected history cohort', async ({ page, context }) => {
  await assertLocalElmLive(page, context);
  await expect(page.locator('.onyx-conn-live')).toBeVisible();
});

test('Elm pages through real server history in order', async ({ page, context }) => {
  const room = process.env.ONYX_ELM_LAB_HISTORY_ROOM;
  const prefix = process.env.ONYX_ELM_LAB_HISTORY_PREFIX;
  if (!room || !prefix) throw new Error('history_fixture_missing');

  const playwrightFrames: HistoryFrames = { sent: [], received: [] };
  const firefox = Boolean(process.env.ONYX_FIREFOX_EXECUTABLE);
  if (firefox) {
    await page.addInitScript(({ room, prefix }) => {
      // BiDi does not emit native WebSocket frame events. Observe the real
      // socket without replacing its connection, protocol, or message data.
      const frames: HistoryFrames = { sent: [], received: [] };
      (window as HistoryWindow).onyxHistoryFrames = frames;
      window.WebSocket = class extends WebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          this.addEventListener('message', ({ data }) => {
            if (typeof data === 'string' && frames.received.length < 160
              && (data.includes(` PRIVMSG ${room} :${prefix}`) || data.includes(' draft/chathistory-targets'))) {
              frames.received.push(data);
            }
          });
        }
        send(data: Parameters<WebSocket['send']>[0]) {
          if (typeof data === 'string' && frames.sent.length < 8 && /^(?:@\S+ )?CHATHISTORY /u.test(data)) {
            frames.sent.push(data);
          }
          super.send(data);
        }
      };
    }, { room, prefix });
  } else {
    page.on('websocket', socket => {
      socket.on('framesent', ({ payload }) => {
        if (typeof payload === 'string' && /^(?:@\S+ )?CHATHISTORY /u.test(payload)) playwrightFrames.sent.push(payload);
      });
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string'
          && (payload.includes(` PRIVMSG ${room} :${prefix}`) || payload.includes(' draft/chathistory-targets'))) playwrightFrames.received.push(payload);
      });
    });
  }
  const historyWire = async () => {
    const frames = firefox ? await page.evaluate(() => (window as HistoryWindow).onyxHistoryFrames) : playwrightFrames;
    if (!frames) throw new Error('history_frame_recorder_missing');
    const sent = frames.sent.map(parseIRCMessage);
    const targetsLabel = sent.find(message => message.params[0] === 'TARGETS')?.tags.label;
    const history = sent.filter(message => message.params[1] === room);
    for (const message of history) expect(message.tags.label).toMatch(/^history-/u);
    const requests = history.map(message => message.params);
    const replayIds = new Map<string, string>();
    for (const payload of frames.received) {
      const { command, params, tags } = parseIRCMessage(payload);
      const body = params[1];
      if (command === 'PRIVMSG' && params[0] === room && body?.startsWith(prefix) && tags.batch && tags.msgid) {
        replayIds.set(body, tags.msgid);
      }
    }
    const gotTargetBatch = targetsLabel !== undefined && frames.received.map(parseIRCMessage).some(message =>
      message.command === 'BATCH' && message.params[1] === 'draft/chathistory-targets' && message.tags.label === targetsLabel);
    return { requests, replayIds, targetsLabel, gotTargetBatch };
  };

  await assertLocalElmLive(page, context, room);
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toHaveAttribute('data-conversation', room);
  const rows = conversation.locator('.onyx-message .onyx-body').filter({ hasText: prefix });
  const expected = Array.from({ length: 80 }, (_, index) => `${prefix}${index}`);
  await expect(rows.last()).toHaveText(`${prefix}79`);
  const firstPageCount = await rows.count();
  expect(firstPageCount).toBeGreaterThan(0);
  expect(firstPageCount).toBeLessThan(50);
  const firstPage = expected.slice(-firstPageCount);
  await expect(rows).toHaveText(firstPage);
  await expect.poll(async () => (await historyWire()).gotTargetBatch).toBe(true);
  const first = await historyWire();
  expect(first.targetsLabel).toMatch(/^history-targets-/u);
  expect(first.requests).toEqual([['LATEST', room, '*', '50']]);
  const beforeId = first.replayIds.get(firstPage[0]!);
  expect(beforeId).toBeTruthy();

  const older = conversation.getByRole('button', { name: 'Load older messages from the network' });
  await older.click();
  await expect(rows).toHaveText(expected);
  const second = await historyWire();
  expect(second.requests).toEqual([['LATEST', room, '*', '50'], ['BEFORE', room, `msgid=${beforeId}`, '50']]);
  const earliestId = second.replayIds.get(`${prefix}0`);
  expect(earliestId).toBeTruthy();
  await older.click();
  await expect(conversation.getByTestId('channel-intro')).toBeVisible();
  expect((await historyWire()).requests[2]).toEqual(['BEFORE', room, `msgid=${earliestId}`, '50']);
  await expect(rows).toHaveText(expected);
  await expect(older).toHaveCount(0);
});

test('Elm opens an archived search hit through real server history', async ({ page, context }) => {
  const room = process.env.ONYX_ELM_LAB_HISTORY_ROOM;
  const prefix = process.env.ONYX_ELM_LAB_HISTORY_PREFIX;
  if (!room || !prefix) throw new Error('history_fixture_missing');

  await assertLocalElmLive(page, context, room);
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation.getByText(prefix + '79', { exact: true })).toBeVisible();
  await expect(conversation.getByRole('button', { name: 'Load older messages from the network' })).toBeEnabled();
  const archived = conversation.getByRole('article', { name: new RegExp(prefix + '10') });
  await expect(archived).toHaveCount(0);

  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const panel = page.getByRole('search', { name: 'Message search' });
  // The numeric suffix is an indexed word. The fixture's hyphens separate words.
  await panel.getByRole('searchbox').fill('10');
  await panel.getByRole('button', { name: 'Search full server history' }).click();
  await panel.getByRole('list', { name: 'Archived message results' }).getByRole('button', { name: new RegExp(prefix + '10') }).click();
  await expect(panel).toHaveCount(0);
  await expect(archived).toBeFocused();
  await expect(conversation.getByText(prefix + '11', { exact: true })).toBeVisible();
});

test('Elm releases a targetless real server history refusal', async ({ page, context }) => {
  const room = process.env.ONYX_ELM_LAB_HISTORY_DENIED_ROOM;
  if (!room) throw new Error('history_denied_fixture_missing');

  await assertLocalElmLive(page, context, room);
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toHaveAttribute('data-conversation', room);
  const composer = page.getByLabel('Message', { exact: true });
  await composer.fill('Live message in the history policy fixture');
  await composer.press('Enter');
  await expect(conversation.getByText('Live message in the history policy fixture', { exact: true })).toBeVisible();

  const denial = page.getByRole('status').filter({ hasText: 'The server denied access to history.' });
  if (await denial.count()) await denial.getByRole('button', { name: 'Dismiss The server denied access to history.' }).click();
  const older = conversation.getByRole('button', { name: 'Load older messages from the network' });
  await expect(older).toBeEnabled();
  await older.click();
  await expect(denial).toBeVisible();
  await expect(older).toBeEnabled();
  await expect(conversation.getByText('Live message in the history policy fixture', { exact: true })).toBeVisible();
});
