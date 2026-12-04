// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test, type WebSocketRoute } from '@playwright/test';
import { normalizeCase, parseIRCMessage } from '../../src/lib/irc/parser';

test('Elm browser registers over the isolated local WSS listener', async ({ page, context, baseURL, browser }) => {
  const localWs = process.env.ONYX_ELM_LAB_WS;
  if (!localWs || !baseURL) throw new Error('local_lab_endpoints_missing');
  await page.setViewportSize({ width: 390, height: 844 });
  const sent: string[] = [];
  const received: string[] = [];
  let opened = 0;
  const guestConnection: { socket?: WebSocketRoute } = {};
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== baseURL) return route.abort('blockedbyclient');
    if (route.request().isNavigationRequest() && url.pathname === '/app/' && !url.searchParams.has('ws')) {
      // Keep the invite's navigation and identity intact while pinning the lab listener.
      url.searchParams.set('ws', localWs);
      return route.fulfill({ status: 302, headers: { location: url.href } });
    }
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url());
    if (url.origin !== localWs.replace(/\/$/, '')) { socket.close(); return; }
    guestConnection.socket = socket;
    const upstream = socket.connectToServer();
    opened += 1;
    socket.onMessage(frame => {
      if (typeof frame === 'string' && !isPrivateAuthenticationFrame(frame)) sent.push(frame);
      upstream.send(frame);
    });
    upstream.onMessage(frame => {
      if (typeof frame === 'string' && !isPrivateAuthenticationFrame(frame)) received.push(frame);
      socket.send(frame);
    });
  });
  const nick = process.env.ONYX_ELM_LAB_NICK || 'ElmLabGuest';
  const room = '#elm-lab-guest';
  const parseFrames = (frames: string[]) => frames.map(parseIRCMessage);
  await page.goto(`/invite/?join=${encodeURIComponent(room)}`);
  await page.getByLabel('Display name').fill(nick);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.locator('.onyx-conn-live')).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => opened).toBeGreaterThan(0);
  await expect.poll(() => parseFrames(sent).some(message => message.command === 'CAP' && message.params[0] === 'LS')).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.command === '001')).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.command === '005')).toBe(true);
  await expect.poll(() => parseFrames(sent).some(message => message.command === 'CAP' && message.params[0] === 'END')).toBe(true);

  const sentMessages = parseFrames(sent);
  const capLsIndex = sentMessages.findIndex(message => message.command === 'CAP' && message.params[0] === 'LS');
  const nickIndex = sentMessages.findIndex(message => message.command === 'NICK');
  const userIndex = sentMessages.findIndex(message => message.command === 'USER');
  expect(capLsIndex).toBeGreaterThanOrEqual(0);
  expect(nickIndex).toBeGreaterThan(capLsIndex);
  expect(userIndex).toBeGreaterThan(capLsIndex);

  await expect.poll(() => parseFrames(sent).some(message => message.command === 'JOIN' && message.params[0] === room)).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.command === 'JOIN' && message.nick === nick && message.params[0] === room)).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.command === '366' && message.params[0] === nick && message.params[1] === room)).toBe(true);
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toHaveAttribute('data-conversation', room);

  const canary = 'elm-lab-guest-send-canary';
  const composer = page.getByLabel('Message', { exact: true });
  const isCanaryPrivmsg = (message: ReturnType<typeof parseIRCMessage>) =>
    message.command === 'PRIVMSG' && message.params[0] === room && message.params[1] === canary;
  await composer.fill(canary);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => parseFrames(sent).some(isCanaryPrivmsg)).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.nick === nick && isCanaryPrivmsg(message))).toBe(true);
  await expect(page.getByText(canary, { exact: true })).toBeVisible();
  expect(sent.every(frame => !frame.includes('\r') && !frame.includes('\n'))).toBe(true);
  // The server echo confirms the send: the row must stop saying "queued".
  const guestRow = page.locator('.onyx-message', { hasText: canary });
  await expect(guestRow.locator('.onyx-pending-note'), JSON.stringify({ sent: sent.filter(f => f.includes(canary)), echo: received.filter(f => f.includes(canary)) })).toHaveCount(0, { timeout: 10_000 });

  const host = await browser.newPage({ baseURL, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  try {
    await host.route('**/*', route => new URL(route.request().url()).origin === baseURL
      ? route.continue()
      : route.abort('blockedbyclient'));
    await host.routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin === new URL(localWs).origin) socket.connectToServer();
      else void socket.close();
    });
    await host.goto(`/app/?${new URLSearchParams({ ws: localWs, nick: 'ElmLabHost', join: room })}`);
    const hostConversation = host.getByRole('region', { name: 'Conversation', exact: true });
    await expect(hostConversation).toHaveAttribute('data-conversation', room);

    const hostReply = 'Welcome to the lab room!';
    const hostComposer = host.getByLabel('Message', { exact: true });
    // A successful first send to the host proves both clients joined before the reply.
    const followUp = 'Can you see my message?';
    await composer.fill(followUp);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(hostConversation.getByText(followUp, { exact: true })).toHaveCount(1);
    await hostComposer.fill(hostReply);
    await host.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Conversation', exact: true }).getByText(hostReply, { exact: true })).toHaveCount(1);

    await page.getByTestId('nav-home').locator('visible=true').click();
    const home = page.getByTestId('home');
    await expect(home).toBeVisible();
    await expect.poll(() => parseFrames(received).some(message => message.command === '800' && message.params[1] === '1')).toBe(true);
    await home.getByRole('button', { name: 'Browse rooms', exact: true }).click();
    const directory = page.getByRole('dialog', { name: 'Browse rooms' });
    await expect(directory).toBeVisible();
    await expect.poll(() => parseFrames(sent).some(message => message.command === 'LISTX')).toBe(true);
    await expect.poll(() => parseFrames(received).some(message => message.command === '812' && message.params[1] === room)).toBe(true);
    await expect.poll(() => parseFrames(received).some(message => message.command === '817')).toBe(true);
    await expect(directory.getByText(room, { exact: true })).toBeVisible();
    await directory.getByRole('button', { name: 'Close room browser' }).click();
    await expect(directory).toBeHidden();
    if (!guestConnection.socket) throw new Error('guest_socket_missing');
    await guestConnection.socket.close({ code: 1001 });
    await expect(page.locator('.onyx-conn-live')).toHaveCount(0);
    const missed = 'A message sent while the guest was offline';
    await hostComposer.fill(missed);
    await host.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(hostConversation.getByText(missed, { exact: true })).toHaveCount(1);

    const roomsNav = page.getByTestId('nav-rooms').locator('visible=true');
    await expect(roomsNav).toHaveAccessibleName(/1 conversation with unread/);
    await roomsNav.click();
    await page.locator('#client-rooms').getByRole('button', { name: /#elm-lab-guest.*1 unread message/ }).click();
    const divider = page.getByRole('separator', { name: 'New messages' });
    await expect(divider).toBeVisible();
    const firstUnread = divider.locator('xpath=ancestor::li[1]/following-sibling::li[1]').locator('.onyx-body');
    await expect(firstUnread).toHaveText(missed);

    await page.reload();
    const returned = page.getByRole('region', { name: 'Conversation', exact: true });
    await expect(returned).toHaveAttribute('data-conversation', room);
    await expect(returned.locator('.onyx-message .onyx-body')).toHaveText([canary, followUp, hostReply, missed]);
  } finally {
    await host.close();
  }
});

test('Elm browser identifies a private account and sends an authenticated canary', async ({ page, context, baseURL }) => {
  const localWs = process.env.ONYX_ELM_LAB_WS;
  const account = process.env.ONYX_ELM_LAB_ACCOUNT;
  const password = process.env.ONYX_ELM_LAB_PASSWORD;
  if (!localWs || !baseURL || !account || !password) throw new Error('local_lab_endpoints_missing');
  const room = '#elm-lab-guest';
  const canary = 'elm-lab-auth-send-canary';
  const policyRoom = '#elm-lab-policy';
  const rejectedCanary = 'elm-lab-auth-rejected-canary';
  const sent: string[] = [];
  const received: string[] = [];
  const parseFrames = (frames: string[]) => frames.map(parseIRCMessage);
  const intercepted = { echo: null as string | null, release: null as (() => void) | null };
  let opened = 0;
  let currentNick = 'ElmLabGuest';
  let caseMapping: string | null = null;
  let identifyCommandSent = false;
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== baseURL) return route.abort('blockedbyclient');
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => {
    if (new URL(socket.url()).origin !== localWs.replace(/\/$/u, '')) { socket.close(); return; }
    const upstream = socket.connectToServer();
    opened += 1;
    socket.onMessage(frame => {
      if (typeof frame === 'string') {
        const parsed = parseIRCMessage(frame);
        if (parsed.command === 'IDENTIFY' && (parsed.params.length === 2 || parsed.params[0] === '*ATTACH' && parsed.params.length === 3)) {
          identifyCommandSent = true;
        }
        if (!isPrivateAuthenticationFrame(frame)) sent.push(frame);
        // Let the normal composer admit the message, then withdraw membership before
        // the server receives it. The daemon generates the rejection on the real socket.
        if (parsed.command === 'PRIVMSG' && parsed.params[0] === policyRoom && parsed.params[1] === rejectedCanary) {
          upstream.send(`PART ${policyRoom} :test membership change`);
        }
      }
      upstream.send(frame);
    });
    upstream.onMessage(frame => {
      if (typeof frame === 'string') {
        if (!isPrivateAuthenticationFrame(frame)) received.push(frame);
        const parsed = parseIRCMessage(frame);
        if (parsed.command === '001' && parsed.params[0]) currentNick = parsed.params[0];
        if (parsed.command === '005') {
          const advertised = parsed.params.find(value => value.startsWith('CASEMAPPING='))?.slice('CASEMAPPING='.length).toLowerCase();
          if (advertised) caseMapping = advertised;
        }
        if (parsed.command === 'NICK' && parsed.nick?.toLowerCase() === currentNick.toLowerCase() && parsed.params[0]) currentNick = parsed.params[0];
        if (parsed.command === 'PRIVMSG' && parsed.nick?.toLowerCase() === currentNick.toLowerCase() && parsed.params[0] === room && parsed.params[1] === canary) {
          intercepted.echo = frame;
          intercepted.release = () => socket.send(frame);
          return;
        }
      }
      socket.send(frame);
    });
  });

  await page.goto(`/app/?ws=${encodeURIComponent(localWs)}&nick=ElmLabGuest&join=${encodeURIComponent(room)}`);
  await expect(page.locator('.onyx-conn-live')).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => opened).toBeGreaterThan(0);
  await expect.poll(() => parseFrames(received).some(message => message.command === '001')).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.command === '005')).toBe(true);
  if (!caseMapping || !['ascii', 'strict-rfc1459', 'rfc1459'].includes(caseMapping)) throw new Error('owner_scoped_outbox_admission_missing');
  await expect.poll(() => parseFrames(sent).some(message => message.command === 'JOIN' && message.params[0] === room)).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.command === 'JOIN' && message.params[0] === room)).toBe(true);
  await expect.poll(() => parseFrames(received).some(message => message.command === '366' && message.params[1] === room)).toBe(true);
  await page.getByTestId('connection-open').click();
  const dialog = page.getByTestId('connection-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await dialog.locator('#connection-account').fill(account);
  await dialog.locator('#connection-password').fill(password);
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).last().click();
  await expect.poll(() => parseFrames(received).some(message => message.command === 'NOTICE' && message.params.at(-1) === `You are now identified as ${account}`)).toBe(true);
  await expect(dialog.getByText(`Signed in as ${account}.`, { exact: true })).toBeVisible();
  expect(identifyCommandSent).toBe(true);
  await dialog.getByRole('button', { name: 'Close connection dialog' }).click();
  await expect(dialog).toBeHidden();
  await page.locator('#client-rooms').getByRole('button', { name: new RegExp(room) }).click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toHaveAttribute('data-conversation', room);
  // A signed-in, connected account can start the room's voice call.
  const callButton = page.locator('.onyx-call-toggle');
  await expect(callButton, `call title: ${await callButton.getAttribute('title').catch(() => 'missing')}`).toBeEnabled({ timeout: 10_000 });

  await expect.poll(() => parseFrames(received).some(frame =>
    frame.command === 'CAP' && frame.params[1] === 'ACK' && /(?:^| )draft\/multiline(?:=| |$)/u.test(frame.params[2] ?? ''))).toBe(true);
  const isCanaryPrivmsg = (message: ReturnType<typeof parseIRCMessage>) =>
    message.command === 'PRIVMSG' && message.params[0] === room && message.params[1] === canary;
  const composer = page.getByLabel('Message', { exact: true });
  const beforeCanary = sent.length;
  await composer.fill(`\n   \n${canary}\n\n`);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => parseFrames(sent).filter(isCanaryPrivmsg).length).toBe(1);
  expect(parseFrames(sent).find(isCanaryPrivmsg)?.tags.label).toBeTruthy();
  expect(parseFrames(sent.slice(beforeCanary)).filter(frame => frame.command === 'BATCH')).toHaveLength(0);
  await expect.poll(() => intercepted.echo !== null).toBe(true);

  const namespace = `custom:${new URL(localWs).origin}${new URL(localWs).pathname}`;
  const ownerKey = JSON.stringify([namespace, 'account', account.toLowerCase()]);
  if (!caseMapping || !['ascii', 'strict-rfc1459', 'rfc1459'].includes(caseMapping)) throw new Error('owner_scoped_outbox_admission_missing');
  const journalRowsInState = (conversation: string, states: string[]) => page.evaluate(async ({ owner, target, states }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('onyx-vault');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('owner_scoped_outbox_admission_missing'));
    });
    try {
      if (!db.objectStoreNames.contains('outbox_owned')) throw new Error('owner_scoped_outbox_admission_missing');
      const rows = await new Promise<number>((resolve, reject) => {
        const tx = db.transaction('outbox_owned', 'readonly');
        const store = tx.objectStore('outbox_owned');
        if (!store.indexNames.contains('by-owner')) throw new Error('owner_scoped_outbox_admission_missing');
        let matches = 0;
        const request = store.index('by-owner').openCursor(owner);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) { resolve(matches); return; }
          const row = cursor.value as { operation?: unknown; targetKey?: unknown; state?: unknown; dispatchAttempt?: { nonce: unknown }; claimNonce?: unknown };
          const state = row.state === 'discarded' && row.dispatchAttempt?.nonce && row.dispatchAttempt.nonce === row.claimNonce ? 'server-rejected' : row.state;
          if (row.operation === 'privmsg' && row.targetKey === target && typeof state === 'string' && states.includes(state)) matches += 1;
          cursor.continue();
        };
        request.onerror = () => reject(new Error('owner_scoped_outbox_admission_missing'));
      });
      return rows;
    } finally { db.close(); }
  }, { owner: ownerKey, target: JSON.stringify([namespace, caseMapping, normalizeCase(conversation, caseMapping!)]), states });
  const admittedCanaryRows = () => journalRowsInState(room, ['transport-admitted', 'delivery-unknown', 'server-accepted']);
  await expect.poll(admittedCanaryRows, { timeout: 12_000 }).toBeGreaterThan(0);
  expect(parseFrames(received).some(message => message.command === 'NOTICE' && message.params.at(-1) === `You are now identified as ${account}`)).toBe(true);
  expect(intercepted.echo).not.toBeNull();
  const authRow = page.locator('.onyx-message', { hasText: canary });
  await expect(authRow).toHaveCount(1);
  await expect(authRow.locator('.onyx-pending-note')).toContainText('queued');
  intercepted.release?.();
  if (intercepted.echo) {
    const authEcho = parseIRCMessage(intercepted.echo);
    expect(authEcho.nick?.toLowerCase()).toBe(currentNick.toLowerCase());
    expect(isCanaryPrivmsg(authEcho)).toBe(true);
  }
  await expect(page.getByText(canary, { exact: true })).toBeVisible();
  // Once the held echo is released, the signed-in row must stop saying "queued".
  await expect(authRow.locator('.onyx-pending-note'), JSON.stringify({ sent: sent.filter(f => f.includes(canary)), echo: intercepted.echo })).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(() => journalRowsInState(room, ['server-accepted'])).toBeGreaterThan(0);

  const multiline = ['First multiline lab message', 'Second multiline lab message'];
  const beforeMultiline = sent.length;
  const beforeMultilineEcho = received.length;
  await composer.fill(multiline.join('\n'));
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const multilineSent = () => parseFrames(sent.slice(beforeMultiline));
  await expect.poll(() => multilineSent().filter(frame => frame.command === 'BATCH' && frame.params[1] === 'draft/multiline').length).toBe(1);
  for (const line of multiline) {
    await expect.poll(() => parseFrames(received.slice(beforeMultilineEcho)).filter(frame =>
      frame.command === 'PRIVMSG' && frame.params[0] === room && frame.params[1] === line && Boolean(frame.tags.msgid) && !frame.tags.label).length).toBe(1);
    await expect(page.locator('.onyx-message').filter({ hasText: line })).toHaveCount(1);
  }
  await expect(composer).toHaveValue('');
  await expect(page.getByText('Delivery outcome unknown. Check the conversation before sending this message again.', { exact: true })).toBeVisible();
  await expect.poll(() => journalRowsInState(room, ['delivery-unknown'])).toBe(1);

  // Exercise the Home fallback with no saved session, in the same browser profile.
  await page.evaluate(() => sessionStorage.removeItem('onyx:tab-session-credential-v2'));
  sent.length = 0;
  await page.goto(`/app/?ws=${encodeURIComponent(localWs)}&nick=ElmLabResume`);
  await expect(page.locator('.onyx-conn-live')).toBeVisible({ timeout: 45_000 });
  const home = page.getByTestId('home');
  await expect(home).toBeVisible();
  const resume = home.getByRole('region', { name: 'Continue reading' });
  await expect(resume).toHaveCount(0);
  await page.getByTestId('connection-open').click();
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await dialog.locator('#connection-account').fill(account);
  await dialog.locator('#connection-password').fill(password);
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).last().click();
  await expect(dialog.getByText(`Signed in as ${account}.`, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close connection dialog' }).click();
  const resumeRoom = resume.getByRole('button', { name: `${room}, Room`, exact: true });
  await expect(resumeRoom).toBeEnabled();
  const joinCount = () => parseFrames(sent).filter(message => message.command === 'JOIN' && message.params[0] === room).length;
  expect(joinCount()).toBe(0);
  await resumeRoom.click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toHaveAttribute('data-conversation', room);
  expect(joinCount()).toBe(1);

  await composer.fill(`/create ${policyRoom}`);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.locator('#client-rooms').getByRole('button', { name: new RegExp(policyRoom) }).click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toHaveAttribute('data-conversation', policyRoom);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#room-details-toggle').click();
  const history = page.getByRole('group', { name: 'Server history access' });
  const consent = page.getByRole('group', { name: 'Room AI consent flags' });
  await expect(history.getByRole('button', { name: 'Normal room visibility' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Server-side AI is off by default.', { exact: true })).toBeVisible();
  const confirmPolicy = async (control: ReturnType<typeof page.getByRole>, key: string, value: string) => {
    await control.click();
    await expect.poll(() => parseFrames(sent).some(frame =>
      frame.command === 'PROP' && frame.params[0] === policyRoom && frame.params[1] === key && frame.params[2] === value)).toBe(true);
    await expect.poll(() => parseFrames(received).some(frame =>
      frame.command === '818' && frame.params[1] === policyRoom && frame.params[2] === key && frame.params[3] === value)).toBe(true);
    await expect(control).toHaveAttribute('aria-pressed', value === '0' ? 'false' : 'true');
  };
  await confirmPolicy(history.getByRole('button', { name: 'Room members and network operators' }), 'history-policy', 'members');
  await confirmPolicy(consent.getByRole('button', { name: 'Allow server-side AI on eligible plaintext' }), 'server-ai-ok', '1');
  const localOnly = consent.getByRole('button', { name: 'Allow only on-device AI' });
  await confirmPolicy(localOnly, 'local-only', '1');
  await expect(page.getByText('Only on-device AI is permitted.', { exact: true })).toBeVisible();
  const noAi = consent.getByRole('button', { name: 'Disallow AI processing' });
  await confirmPolicy(noAi, 'no-ai', '1');
  await expect(page.getByText('AI processing is disallowed.', { exact: true })).toBeVisible();
  await confirmPolicy(noAi, 'no-ai', '0');
  await expect(page.getByText('Only on-device AI is permitted.', { exact: true })).toBeVisible();
  await confirmPolicy(localOnly, 'local-only', '0');
  await expect(page.getByText('Server-side AI is permitted for eligible plaintext.', { exact: true })).toBeVisible();

  const policyJoinCount = () => parseFrames(sent).filter(frame => frame.command === 'JOIN' && frame.params[0] === policyRoom).length;
  const joinsBeforeDeletion = policyJoinCount();
  const rawPolicy = async (args: string) => {
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    const sentBefore = sent.length;
    await composer.fill(`/prop ${policyRoom} ${args}`);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const command = () => parseFrames(sent.slice(sentBefore)).find(frame =>
      frame.command === 'PROP' && frame.params[0] === policyRoom);
    await expect.poll(() => command()?.tags.label).toBeTruthy();
    await expect.poll(() => parseFrames(received).some(frame =>
      frame.command === '819' && frame.params[1] === policyRoom && frame.tags.label === command()?.tags.label)).toBe(true);
    await page.locator('#room-details-toggle').click();
  };
  await rawPolicy('history-policy :');
  await expect(history.getByRole('button', { name: 'Normal room visibility' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Server-side AI is permitted for eligible plaintext.', { exact: true })).toBeVisible();
  await rawPolicy('SET server-ai-ok');
  await expect(page.getByText('Server-side AI is off by default.', { exact: true })).toBeVisible();
  await confirmPolicy(localOnly, 'local-only', '1');
  await rawPolicy('CLEAR');
  await expect(page.getByText('Server-side AI is off by default.', { exact: true })).toBeVisible();
  expect(policyJoinCount()).toBe(joinsBeforeDeletion);

  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Members', exact: true }).click();
  await page.getByRole('button', { name: 'Moderation', exact: true }).click();
  const moderation = page.getByRole('dialog', { name: 'Room moderation' });
  await moderation.getByRole('button', { name: 'Access', exact: true }).click();
  const access = moderation.getByRole('region', { name: 'Room access rules' });
  await access.getByRole('button', { name: 'Load access rules' }).click();
  await expect(access.getByText('No access rules.', { exact: true })).toBeVisible();
  await expect(access.getByRole('option', { name: 'Founder', exact: true })).toHaveCount(1);
  await access.getByLabel('Nickname or host mask').fill('ElmLabRule');
  await access.getByLabel('Duration in seconds (optional)').fill('120');
  await access.getByRole('button', { name: 'Add access rule' }).click();
  const rules = access.getByRole('list', { name: 'Current access rules' });
  await expect(rules).toContainText('ElmLabRule!*@*');
  await expect.poll(() => parseFrames(sent).some(frame =>
    frame.command === 'ACCESS' && frame.params.join(' ') === `${policyRoom} ADD DENY ElmLabRule!*@* 120`)).toBe(true);
  await expect.poll(() => parseFrames(received).some(frame =>
    frame.command === '801' && frame.params[1] === policyRoom && frame.params[3] === 'ElmLabRule!*@*')).toBe(true);
  await access.getByRole('button', { name: 'Review removal of Deny rule for ElmLabRule!*@*' }).click();
  const review = access.getByRole('group', { name: 'Review access rule removal' });
  await expect(review).toBeVisible();
  await expect(review.getByRole('button', { name: 'Cancel' })).toBeFocused();
  expect(parseFrames(sent).some(frame => frame.command === 'ACCESS' && frame.params[1] === 'DELETE')).toBe(false);
  await review.getByRole('button', { name: 'Remove rule', exact: true }).click();
  await expect(access.getByText('No access rules.', { exact: true })).toBeVisible();
  await expect(access.getByRole('button', { name: 'Refresh access rules' })).toBeFocused();
  await expect.poll(() => parseFrames(received).some(frame =>
    frame.command === '802' && frame.params[1] === policyRoom && frame.params[3] === 'ElmLabRule!*@*')).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.keyboard.press('Escape');
  await expect(access).toBeHidden();
  await page.getByRole('button', { name: 'Close members', exact: true }).click();
  await composer.fill(rejectedCanary);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const rejectedSends = () => parseFrames(sent).filter(frame => frame.command === 'PRIVMSG' && frame.params[1] === rejectedCanary);
  await expect.poll(() => rejectedSends()[0]?.tags.label).toBeTruthy();
  await expect.poll(() => parseFrames(received).some(frame => ['403', '404'].includes(frame.command)
    && frame.params[1] === policyRoom && frame.tags.label === rejectedSends()[0]?.tags.label)).toBe(true);
  await expect(page.getByText('Message not delivered', { exact: true })).toBeVisible();
  await expect.poll(() => journalRowsInState(policyRoom, ['server-rejected'])).toBe(1);
  expect(rejectedSends()).toHaveLength(1);
});

function isPrivateAuthenticationFrame(frame: string): boolean {
  const command = parseIRCMessage(frame).command;
  return command === 'IDENTIFY' || command === 'AUTHENTICATE';
}

test('the local server terminates a client binary WebSocket frame', async ({ page, context, baseURL }) => {
  const localWs = process.env.ONYX_ELM_LAB_WS;
  if (!localWs || !baseURL) throw new Error('local_lab_endpoints_missing');
  let didCloseResolve: (() => void) | undefined;
  let closed = false;
  const didClose = new Promise<void>(resolve => { didCloseResolve = resolve; });
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL) {
        super(url, 'text.ircv3.net');
      }
    };
  });
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== baseURL) return route.abort('blockedbyclient');
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url());
    if (url.origin !== localWs.replace(/\/$/, '')) { socket.close(); return; }
    const upstream = socket.connectToServer();
    upstream.onClose(() => { closed = true; didCloseResolve?.(); });
    socket.onMessage(frame => {
      if (typeof frame === 'string' && frame.startsWith('CAP LS')) upstream.send(Buffer.from([0x00, 0xff, 0x10]));
      upstream.send(frame);
    });
    upstream.onMessage(frame => socket.send(frame));
  });
  await page.goto(`/app/?ws=${encodeURIComponent(localWs)}&nick=ElmLabBinary`);
  await Promise.race([didClose, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('binary_frame_not_terminated')), 12_000))]);
  expect(closed).toBe(true);
});
