// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from '@playwright/test';

for (const width of [390, 1280]) {
  test(`network history and latest navigation work at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const exerciseTimeout = width === 390;
    if (exerciseTimeout) test.setTimeout(90_000);
    const sent: string[] = [];
    const firstCursor = 'CHATHISTORY BEFORE #history msgid=m150 50';
    let attempts = 0;
    await page.routeWebSocket('wss://history-ui.test/ws', socket => {
      let nick = 'guest';
      let batch = 0;
      const history = (start: number, end: number) => {
        const ref = `history${++batch}`;
        socket.send(`:server BATCH +${ref} chathistory #history`);
        for (let index = start; index <= end; index++) {
          const stamp = new Date(Date.UTC(2026, 9, 9, 10, 0, index)).toISOString();
          socket.send(`@batch=${ref};time=${stamp};msgid=m${index} :alice!u@h PRIVMSG #history :History message ${index}`);
        }
        socket.send(`:server BATCH -${ref}`);
      };
      socket.onMessage(message => {
        const line = String(message).trim();
        sent.push(line);
        if (line.startsWith('NICK ')) nick = line.slice(5);
        if (line.startsWith('CAP LS')) socket.send(':server CAP * LS :batch server-time chathistory');
        if (line.startsWith('CAP REQ ')) socket.send(`:server CAP ${nick} ACK ${line.slice(8)}`);
        const whoisMatch = line.match(/^WHOIS (\S+)(?: (\S+))?$/);
        const queriedNick = whoisMatch?.[2] ?? whoisMatch?.[1];
        if (queriedNick) {
          if (queriedNick.toLowerCase() === nick.toLowerCase()) {
            socket.send(`:server 311 ${nick} ${queriedNick} u h * :Guest user`);
          } else if (queriedNick.toLowerCase() === 'alice') {
            socket.send(`:server 311 ${nick} ${queriedNick} u h * :Alice`);
          } else {
            socket.send(`:server 401 ${nick} ${queriedNick} :No such nick`);
          }
          socket.send(`:server 318 ${nick} ${queriedNick} :End of /WHOIS list`);
        }
        if (line === 'CAP END') {
          socket.send(`:server 001 ${nick} :Welcome`);
          socket.send(`:server 005 ${nick} CASEMAPPING=rfc1459 PREFIX=(qaohv)~&@%+ CHANTYPES=#& STATUSMSG=!.@+ :supported`);
          socket.send(`:${nick}!u@h JOIN #history`);
        }
        if (line === 'MODE #history') socket.send(`:server 324 ${nick} #history +nt`);
        if (line === 'PROP #history') socket.send(`:server 819 ${nick} #history :End of properties`);
        if (line === 'NAMES #history') {
          socket.send(`:server 353 ${nick} = #history :${nick} alice`);
          socket.send(`:server 366 ${nick} #history :End of names`);
        }
        if (line.startsWith('CHATHISTORY LATEST #history')) history(150, 199);
        if (line === firstCursor) {
          if (++attempts === 1) socket.send(':server WARN CHATHISTORY MESSAGE_RATE_LIMITED #history :History query was throttled');
          else if (attempts === 2 && exerciseTimeout) return;
          else history(120, 149);
        }
        if (line.startsWith('CHATHISTORY BEFORE #history msgid=m120')) history(0, -1);
      });
    });
    await page.goto('/app/?ws=wss%3A%2F%2Fhistory-ui.test%2Fws&nick=guest');
    if (width < 768) await page.locator('.onyx-mobile-nav').getByTestId('nav-rooms').click();
    await page.locator('#client-rooms').getByRole('button', { name: /#history/ }).click();
    await expect(page.getByText('History message 199', { exact: true })).toBeInViewport();
    const older = page.getByRole('button', { name: 'Load older messages from the network' });
    await older.click();
    await expect(page.getByText('History is temporarily rate limited.', { exact: true })).toBeVisible();
    await expect(older).toBeEnabled();
    expect(sent.filter(line => line === firstCursor)).toHaveLength(1);
    await older.click();
    if (exerciseTimeout) {
      await expect.poll(() => attempts).toBe(2);
      await expect(older).toBeDisabled();
      await expect(page.getByText('History request timed out.', { exact: true })).toBeVisible({ timeout: 40_000 });
      await expect(older).toBeEnabled();
      await older.click();
    }
    await expect(page.getByText('History message 120', { exact: true })).toBeVisible();
    expect(sent.filter(line => line === firstCursor)).toHaveLength(exerciseTimeout ? 3 : 2);
    await page.getByRole('button', { name: 'Load older messages from the network' }).click();
    await expect.poll(() => sent.filter(line => line.startsWith('CHATHISTORY BEFORE ')))
      .toContain('CHATHISTORY BEFORE #history msgid=m120 50');
    if (exerciseTimeout) {
      await expect(older).toBeEnabled();
    } else {
      await expect(page.getByTestId('channel-intro')).toBeVisible();
      await expect(older).toHaveCount(0);
    }
  });
}

test('explicit catch-up retries an empty room and skips an unconfirmed local send', async ({ page }) => {
  const sent: string[] = [];
  const firstMessage = 'First server message found by catch-up';
  const laterMessage = 'Another server message found by catch-up';
  const localMessage = 'Local message still awaiting the server';
  await page.routeWebSocket('wss://catch-up-ui.test/ws', socket => {
    let nick = 'guest';
    let latestRequests = 0;
    const history = (ref: string, label: string | undefined, message?: { id: string; time: string; body: string }) => {
      socket.send(`${label ? `@label=${label} ` : ''}:server BATCH +${ref} chathistory #catch-up`);
      if (message) {
        socket.send(`@batch=${ref};time=${message.time};msgid=${message.id} :alice!u@h PRIVMSG #catch-up :${message.body}`);
      }
      socket.send(`:server BATCH -${ref}`);
    };
    socket.onMessage(message => {
      const raw = String(message).trim();
      const label = /^@label=([^ ;]+)/u.exec(raw)?.[1];
      const line = raw.replace(/^@[^ ]+ /u, '');
      sent.push(line);
      if (line.startsWith('NICK ')) nick = line.slice(5);
      if (line.startsWith('CAP LS')) socket.send(':server CAP * LS :batch chathistory echo-message labeled-response message-tags server-time standard-replies');
      if (line.startsWith('CAP REQ ')) socket.send(`:server CAP ${nick} ACK ${line.slice(8)}`);
      if (line === 'CAP END') {
        socket.send(`:server 001 ${nick} :Welcome`);
        socket.send(`:server 005 ${nick} CASEMAPPING=rfc1459 CHANTYPES=# PREFIX=(qaohv)~&@%+ :supported`);
        socket.send(`:${nick}!u@h JOIN #catch-up`);
      }
      if (line === 'MODE #catch-up') socket.send(`:server 324 ${nick} #catch-up +nt`);
      if (line === 'PROP #catch-up') socket.send(`:server 819 ${nick} #catch-up :End of properties`);
      if (line === 'NAMES #catch-up') {
        socket.send(`:server 353 ${nick} = #catch-up :${nick} alice`);
        socket.send(`:server 366 ${nick} #catch-up :End of names`);
      }
      if (line.startsWith('PING ')) socket.send(`:server PONG server ${line.slice(5)}`);
      if (line === 'CHATHISTORY LATEST #catch-up * 50') {
        latestRequests += 1;
        history(`latest-${latestRequests}`, label, latestRequests === 1 ? undefined : {
          id: 'first', time: '2026-10-09T10:00:00.000Z', body: firstMessage,
        });
      }
      if (line === 'CHATHISTORY AFTER #catch-up msgid=first 50') {
        history('after', label, { id: 'second', time: '2026-10-09T10:00:01.000Z', body: laterMessage });
      }
    });
  });

  await page.goto('/app/?ws=wss%3A%2F%2Fcatch-up-ui.test%2Fws&nick=guest');
  await page.locator('#client-rooms').getByRole('button', { name: /#catch-up/ }).click();
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation.getByText(/No messages yet/)).toBeVisible();
  expect(sent.filter(line => line === 'CHATHISTORY LATEST #catch-up * 50')).toHaveLength(1);

  const roomDetails = page.locator('#room-details-toggle');
  const catchUp = page.getByRole('button', { name: 'Check for newer messages' });
  await roomDetails.click();
  await expect(catchUp).toBeEnabled();
  await catchUp.click();
  await expect.poll(() => sent.filter(line => line === 'CHATHISTORY LATEST #catch-up * 50')).toHaveLength(2);
  await expect(conversation.getByText(firstMessage, { exact: true })).toBeVisible();
  await roomDetails.click();

  await page.getByLabel('Message', { exact: true }).fill(localMessage);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const localRow = conversation.getByRole('article').filter({ hasText: localMessage });
  await expect(localRow).toContainText('queued');
  await roomDetails.click();
  await catchUp.click();
  await expect.poll(() => sent.filter(line => line.startsWith('CHATHISTORY AFTER #catch-up ')))
    .toEqual(['CHATHISTORY AFTER #catch-up msgid=first 50']);
  await expect(conversation.getByText(laterMessage, { exact: true })).toHaveCount(1);
  await expect(localRow).toContainText('queued');
});

test('chat-name changes stay pending until confirmation and recover from rejection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let confirm: ((line: string) => void) | undefined;
  let nick = 'guest';
  await page.routeWebSocket('wss://identity-ui.test/ws', socket => {
    confirm = line => socket.send(line);
    socket.onMessage(message => {
      const line = String(message).trim();
      if (line.startsWith('NICK ') && line !== 'NICK taken' && line !== 'NICK freshname') nick = line.slice(5);
      if (line.startsWith('CAP LS')) socket.send(':server CAP * LS :');
      if (line === 'CAP END') socket.send(`:server 001 ${nick} :Welcome`);
      if (line === 'NICK taken') socket.send(`:server 433 ${nick} taken :Nickname in use`);
    });
  });
  await page.goto('/app/?ws=wss%3A%2F%2Fidentity-ui.test%2Fws&nick=guest');
  await expect(page.locator('.onyx-conn-live')).toBeVisible();
  const connectionOpen = page.getByTestId('connection-open');
  await expect(connectionOpen).toHaveAccessibleName(/^(Connected|Connecting…|Offline), connection settings$/);
  await connectionOpen.click();
  await page.locator('#connection-nick').fill('taken');
  await page.getByRole('button', { name: 'Use this name', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('already in use');
  await page.locator('#connection-nick').fill('freshname');
  await page.getByRole('button', { name: 'Use this name', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Waiting for confirmation…' })).toBeDisabled();
  await expect(page.locator('.onyx-connect-facts')).toContainText(nick);
  confirm!(`:${nick}!u@h NICK :freshname`);
  await expect(page.locator('.onyx-connect-success')).toHaveText('Your chat name is now freshname.');
  await expect(page.locator('.onyx-connect-facts')).toContainText('freshname');
});


for (const width of [390, 1280]) {
  test(`live messages follow the tail without moving an earlier reader at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    let inject: ((index: number) => void) | undefined;
    await page.routeWebSocket('wss://reading-ui.test/ws', socket => {
      let nick = 'guest';
      inject = index => socket.send(`:alice!u@h PRIVMSG #reading :Reading fixture message ${index} with enough text to wrap comfortably.`);
      socket.onMessage(message => {
        const line = String(message).trim();
        if (line.startsWith('NICK ')) nick = line.slice(5);
        if (line.startsWith('CAP LS')) socket.send(':server CAP * LS :');
        const whoisMatch = line.match(/^WHOIS (\S+)(?: (\S+))?$/);
        const queriedNick = whoisMatch?.[2] ?? whoisMatch?.[1];
        if (queriedNick) {
          if (queriedNick.toLowerCase() === nick.toLowerCase()) {
            socket.send(`:server 311 ${nick} ${queriedNick} u h * :Guest user`);
          } else if (queriedNick.toLowerCase() === 'alice') {
            socket.send(`:server 311 ${nick} ${queriedNick} u h * :Alice`);
          } else {
            socket.send(`:server 401 ${nick} ${queriedNick} :No such nick`);
          }
          socket.send(`:server 318 ${nick} ${queriedNick} :End of /WHOIS list`);
        }
        if (line === 'CAP END') {
          socket.send(`:server 001 ${nick} :Welcome`);
          socket.send(`:server 005 ${nick} CASEMAPPING=rfc1459 PREFIX=(qaohv)~&@%+ CHANTYPES=#& STATUSMSG=!.@+ :supported`);
          socket.send(`:${nick}!u@h JOIN #reading`);
        }
        if (line === 'MODE #reading') socket.send(`:server 324 ${nick} #reading +nt`);
        if (line === 'PROP #reading') socket.send(`:server 819 ${nick} #reading :End of properties`);
        if (line === 'NAMES #reading') {
          socket.send(`:server 353 ${nick} = #reading :${nick} alice`);
          socket.send(`:server 366 ${nick} #reading :End of names`);
        }
      });
    });
    await page.goto('/app/?ws=wss%3A%2F%2Freading-ui.test%2Fws&nick=guest');
    if (width < 768) await page.locator('.onyx-mobile-nav').getByTestId('nav-rooms').click();
    await page.locator('#client-rooms').getByRole('button', { name: /#reading/ }).click();
    for (let index = 0; index < 200; index++) inject!(index);
    const row = (index: number) => page.getByText(`Reading fixture message ${index} with enough text to wrap comfortably.`, { exact: true });
    await expect(row(199)).toBeInViewport();
    await row(120).scrollIntoViewIfNeeded();
    await expect(page.locator('.onyx-reading-bar')).toBeVisible();
    inject!(200);
    await expect(row(200)).toBeVisible();
    await expect(row(120)).toBeInViewport();
    await expect(row(200)).not.toBeInViewport();
    await page.locator('.onyx-reading-bar').getByRole('button', { name: 'Back to latest' }).click();
    await expect(row(200)).toBeInViewport();
    await expect(page.locator('.onyx-reading-bar')).toHaveCount(0);
    for (let index = 201; index < 400; index++) inject!(index);
    await expect(row(399)).toBeInViewport();
    const earlier = page.getByRole('button', { name: /Show earlier messages/ });
    await earlier.click();
    await earlier.click();
    await expect(row(1)).toBeVisible();
    await page.getByLabel('Message', { exact: true }).fill('Sent from an earlier reading window');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByText('Sent from an earlier reading window', { exact: true })).toBeInViewport();
    await expect(page.locator('.onyx-reading-bar')).toHaveCount(0);
  });
}
