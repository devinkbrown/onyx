// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test, type Locator, type WebSocketRoute } from '@playwright/test';

const room = '#root';
const welcome = 'Welcome to #root. Introduce yourself when you are ready.';
const greeting = 'Hello from the invite';
const reply = 'Glad you made it!';
const missed = 'One more message while you were away';
const unread = 'A new message while you were on Home';
const draft = 'I will finish typing this later';

test('a narrow invite keeps its primary action visible and gives roomless links a clear recovery', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route(/^https?:\/\//, route => new URL(route.request().url()).origin === baseURL
    ? route.continue()
    : route.abort());
  await page.routeWebSocket('**/*', socket => { void socket.close(); });
  const longRoom = `#${'long'.repeat(14)}`;
  const query = new URLSearchParams({ join: longRoom, by: 'river', topic: 'Tonight’s discussion' });
  await page.goto(`/invite/?${query}`);
  await expect(page.getByRole('heading', { level: 1, name: `Join ${longRoom}` })).toBeVisible();
  await expect(page.getByTestId('invite-join')).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('Inviter named in this link: river', { exact: true })).toBeVisible();
  await expect(page.getByText('Topic from this invite: Tonight’s discussion', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

  await page.goto('/invite/?join=%23');
  await expect(page.getByText(/This invite has no room/)).toBeVisible();
  const open = page.getByTestId('invite-join');
  await expect(open).toHaveAccessibleName('Open Onyx');
  await open.click();
  await expect(page).toHaveURL(/\/app\/$/);
});

test('a guest can join #root from the homepage, chat, reconnect, and return through Home', async ({ page, context, baseURL, hasTouch }) => {
  const activate = (control: Locator) => hasTouch ? control.tap() : control.click();
  const history: string[] = [];
  const sent: string[] = [];
  let socket: WebSocketRoute | undefined;
  let offline = false;
  const addMessage = (nick: string, body: string) => {
    const row = `time=${new Date(Date.now() + history.length).toISOString()};msgid=invite-${history.length + 1} :${nick}!u@h PRIVMSG ${room} :${body}`;
    history.push(row);
    return row;
  };
  const welcomeRow = addMessage('mara', welcome);

  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL
    ? route.continue()
    : route.abort());
  await page.routeWebSocket('**/*', route => {
    if (new URL(route.url()).origin !== 'wss://eshmaki.me:8080' || offline) {
      void route.close();
      return;
    }
    socket = route;
    let nick = '';
    let registered = false;
    route.onMessage(frame => {
      const line = String(frame).trim();
      const bare = line.replace(/^@\S+ /u, '');
      sent.push(bare);
      if (bare.startsWith('NICK ')) {
        const next = bare.slice(5);
        if (registered && next === 'taken') {
          route.send(`:server.test 433 ${nick} ${next} :Nickname is already in use`);
        } else {
          if (registered) route.send(`:${nick}!u@h NICK ${next}`);
          nick = next;
        }
      }
      if (bare.startsWith('CAP LS')) route.send(':server.test CAP * LS :server-time message-tags labeled-response echo-message batch draft/chathistory chathistory draft/read-marker onyx/session-sync');
      if (bare.startsWith('CAP REQ :')) route.send(`:server.test CAP * ACK :${bare.slice(9)}`);
      if (bare === 'CAP END' && !registered) {
        registered = true;
        route.send(`:server.test 001 ${nick} :Welcome`);
        route.send(`:server.test 005 ${nick} CASEMAPPING=rfc1459 CHANTYPES=# CHATHISTORY=200 MSGREFTYPES=msgid IRCX :supported`);
      }
      if (bare === `JOIN ${room}`) {
        route.send(`:${nick}!u@h JOIN ${room}`);
        route.send(`:server.test 332 ${nick} ${room} :A welcome room for Onyx`);
      }
      if (bare === `NAMES ${room}`) {
        route.send(`:server.test 353 ${nick} = ${room} :${nick} mara`);
        route.send(`:server.test 366 ${nick} ${room} :End of names`);
      }
      if (bare === `MODE ${room}`) route.send(`:server.test 324 ${nick} ${room} +nt`);
      if (bare === `PROP ${room}`) route.send(`:server.test 818 ${nick} ${room} PINS :invite-1`);
      if (bare === `PROP ${room}`) route.send(`:server.test 819 ${nick} ${room} :End of properties`);
      if (bare === `MARKREAD ${room}`) route.send(`MARKREAD ${room} *`);
      if (bare.startsWith('CHATHISTORY ') && bare.split(' ')[2] === room) {
        route.send(`:server.test BATCH +return chathistory ${room}`);
        for (const row of history) route.send(`@batch=return;${row}`);
        route.send(':server.test BATCH -return');
      }
      if (bare.startsWith(`PRIVMSG ${room} :`)) {
        const tags = line.startsWith('@') ? `${line.split(' ')[0].slice(1)};` : '';
        route.send(`@${tags}${addMessage(nick, bare.slice(`PRIVMSG ${room} :`.length))}`);
      }
      if (bare.startsWith('PING ')) route.send(`:server.test PONG server ${bare.slice(5)}`);
    });
  });

  const invite = `/invite/?join=${encodeURIComponent(room)}`;
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  const composer = page.getByLabel('Message', { exact: true });

  await page.goto('/');
  await activate(page.getByRole('link', { name: 'Join as a guest', exact: true }));
  await expect(page.getByRole('heading', { name: 'Join #root' })).toBeVisible();
  const displayName = page.getByLabel('Display name');
  await displayName.fill('invalid name');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await activate(page.getByRole('button', { name: 'Join', exact: true }));
  const nameError = page.getByRole('alert');
  await expect(nameError).toContainText(/name/i);
  await expect(displayName).toBeFocused();
  await expect(displayName).toHaveAttribute('aria-invalid', 'true');
  await expect(displayName).toHaveAccessibleDescription(await nameError.innerText());
  await displayName.fill('taken');
  await expect(displayName).not.toHaveAttribute('aria-invalid', 'true');
  await activate(page.getByRole('button', { name: 'Join', exact: true }));
  const gate = page.getByTestId('connect');
  await expect(gate.getByRole('alert')).toContainText('already in use');
  await expect(gate.getByLabel('Room')).toHaveValue(room);
  expect(sent).not.toContain(`JOIN ${room}`);
  await gate.getByLabel('Display name').fill('pilotguest');
  await activate(gate.getByRole('button', { name: 'Join', exact: true }));
  await expect(conversation).toHaveAttribute('data-conversation', room);
  await expect(page.getByTestId('room-welcome')).toContainText('Welcome to #root');
  await expect(page.getByTestId('room-welcome')).toContainText('A welcome room for Onyx');
  socket?.send(`@${welcomeRow}`);
  await expect(conversation.getByText(welcome, { exact: true })).toBeVisible();
  await activate(page.getByTestId('room-welcome').getByRole('button', { name: 'Read pinned messages' }));
  const pins = page.getByRole('dialog', { name: /pinned messages/i });
  await expect(pins).toContainText(welcome);
  await activate(pins.getByRole('button', { name: /close/i }));
  await activate(page.getByRole('button', { name: 'Dismiss welcome' }));
  await expect(composer).toBeEnabled();
  expect(sent).toContain('NICK pilotguest');
  await composer.fill(greeting);
  await activate(page.getByRole('button', { name: 'Send message', exact: true }));
  await expect.poll(() => sent.filter(line => line.startsWith(`PRIVMSG ${room} :`))).toEqual([`PRIVMSG ${room} :${greeting}`]);
  const greetingRow = conversation.locator('.onyx-message', { hasText: greeting });
  await expect(greetingRow).toHaveCount(1);
  await expect(greetingRow.locator('.onyx-pending-note')).toHaveCount(0);
  socket?.send(`@${addMessage('mara', reply)}`);
  await expect(conversation.getByText(reply, { exact: true })).toBeVisible();

  await composer.fill(draft);
  offline = true;
  await socket?.close({ code: 1001 });
  await expect(page.locator('.onyx-conn-live')).toHaveCount(0);
  await expect(composer).toHaveValue(draft);
  await activate(page.getByTestId('nav-home').locator('visible=true'));
  await expect(page.getByTestId('home')).toBeVisible();
  addMessage('mara', missed);
  const joinCount = sent.filter(line => line === `JOIN ${room}`).length;
  offline = false;
  await expect.poll(() => sent.filter(line => line === `JOIN ${room}`).length, { timeout: 20_000 }).toBeGreaterThan(joinCount);

  const openUnreadRoom = async () => {
    const roomsNav = page.getByTestId('nav-rooms').locator('visible=true');
    await expect(roomsNav).toHaveAccessibleName(/1 conversation with unread/);
    const unreadRoom = page.getByTestId('home').getByRole('button', { name: /#root.*1 unread/ });
    await expect(unreadRoom).toBeVisible();
    await activate(unreadRoom);
  };
  const expectUnreadDivider = async (body: string) => {
    const divider = conversation.getByRole('separator', { name: 'New messages' });
    await expect(divider).toBeVisible();
    const firstUnread = divider.locator('xpath=ancestor::li[1]/following-sibling::li[1]').locator('.onyx-body');
    await expect(firstUnread).toHaveText(body);
  };

  await openUnreadRoom();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(draft);
  await expect(conversation.getByText(missed, { exact: true })).toBeVisible();
  await expectUnreadDivider(missed);
  expect(sent.filter(line => line.startsWith(`PRIVMSG ${room} :`))).toEqual([`PRIVMSG ${room} :${greeting}`]);

  await activate(page.getByTestId('nav-home').locator('visible=true'));
  await expect(page.getByTestId('home')).toBeVisible();
  socket?.send(`@${addMessage('mara', unread)}`);
  await openUnreadRoom();
  await expectUnreadDivider(unread);

  // Return through the original link using the accepted name.
  await page.goto(`${invite}&as=pilotguest`);
  await expect(displayName).toHaveValue('pilotguest');
  await displayName.press('Enter');
  await expect(conversation).toHaveAttribute('data-conversation', room);
  const expected = [welcome, greeting, reply, missed, unread];
  await expect(conversation.locator('.onyx-message .onyx-body')).toHaveText(expected);
});
