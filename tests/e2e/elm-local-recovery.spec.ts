// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from '@playwright/test';
import { assertLocalElmLive } from './elm-local-support';
import { parseIrcLine, RawIrcClient } from '../../elm/tools/lab/raw-irc.mjs';

type ConnectionProbe = {
  registrations: number;
  credentialsIssued: number;
  resumeAttempts: number;
  resumeConfirmed: number;
  resumeReplyCode: string;
  legacyConfirmed: number;
  nickConfirmed: number;
  deliveredCanaries: number;
  mediaSockets: number;
  closeCurrent: () => void;
};

const exact = process.env.ONYX_ELM_LAB_EXACT === '1';

test(exact ? 'Restores an authenticated attachment and sends a room message'
  : 'Explicitly continues in a new legacy attachment', async ({ page, context, browserName }) => {
  test.setTimeout(120_000);
  const { ONYX_ELM_LAB_RECOVERY_ACCOUNT: account, ONYX_ELM_LAB_RECOVERY_PASSWORD: password, ONYX_ELM_LAB_WS: endpoint } = process.env;
  if (!account || !password || !endpoint) throw new Error('local_lab_endpoints_missing');
  const room = '#elm-lab-recovery';
  const canary = 'Recovered attachment room canary';
  await page.addInitScript(({ endpoint, account, room, canary }) => {
    const probe: ConnectionProbe = {
      registrations: 0, credentialsIssued: 0, resumeAttempts: 0, resumeConfirmed: 0, resumeReplyCode: '', legacyConfirmed: 0, nickConfirmed: 0, deliveredCanaries: 0, mediaSockets: 0,
      closeCurrent: () => {},
    };
    Object.defineProperty(window, 'onyxConnectionProbe', { value: probe });
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(url).origin !== new URL(endpoint).origin) return;
        this.addEventListener('open', () => {
          if (this.protocol === 'onyx.irc-media.v1') probe.mediaSockets += 1;
        });
        this.addEventListener('message', ({ data }) => {
          if (typeof data !== 'string') return;
          if (/^(?:@\S+ )?:\S+ 001 /u.test(data)) {
            probe.registrations += 1;
            probe.closeCurrent = () => this.close(1000);
          }
          const renamed = /^(?:@\S+ )?:\S+ NICK :?(\S+)\s*$/u.exec(data)?.[1];
          if (renamed?.toLowerCase() === account.toLowerCase()) probe.nickConfirmed += 1;
          if (/^(?:@\S+ )?:\S+ NOTICE \S+ :SESSION (?:TOKEN|MTOKEN) /u.test(data)) probe.credentialsIssued += 1;
          if (/^(?:@\S+ )?:\S+ NOTICE \S+ :SESSION RESUME: (?:already attached to this (?:exact |mesh )?session|attached to (?:live |replicated )(?:mesh )?session|(?:exact )?session (?:restored|reclaimed)(?: \(cross-server\))?)\s*$/u.test(data)) probe.resumeConfirmed += 1;
          if (/^(?:@\S+ )?:\S+ NOTICE \S+ :SESSION RESUME: legacy session (?:state cloned into|attached as) a new attachment\s*$/u.test(data)) probe.legacyConfirmed += 1;
          if (probe.resumeAttempts > 0) {
            const reply = /(?:^| )(?:(?:FAIL|WARN) SESSION )([A-Z_]+)(?:[ :\r\n]|$)/u.exec(data)?.[1];
            if (reply) probe.resumeReplyCode = reply;
          }
          if (data.trimEnd().endsWith(` PRIVMSG ${room} :${canary}`)) probe.deliveredCanaries += 1;
        });
      }
      send(data: Parameters<WebSocket['send']>[0]) {
        if (typeof data === 'string' && data.startsWith('SESSION RESUME ') && new URL(this.url).origin === new URL(endpoint).origin) {
          probe.resumeAttempts += 1;
        }
        super.send(data);
      }
    };
  }, { endpoint, account, room, canary });

  const count = (key: Exclude<keyof ConnectionProbe, 'closeCurrent' | 'resumeReplyCode'>) => page.evaluate((key) =>
    (window as Window & { onyxConnectionProbe?: ConnectionProbe }).onyxConnectionProbe?.[key] ?? 0, key);
  const signIn = async () => {
    await page.getByTestId('connection-open').click();
    const dialog = page.getByTestId('connection-dialog');
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await dialog.locator('#connection-account').fill(account);
    await dialog.locator('#connection-password').fill(password);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).last().click();
    await expect(dialog.getByText(`Signed in as ${account}.`, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close connection dialog' }).click();
  };
  const openAdvanced = async () => {
    await page.getByTestId('nav-you').locator('visible=true').click();
    await page.getByTestId('you-advanced').click();
  };
  const services = page.locator('section.runtime-services');
  const listAttachments = services.getByRole('button', { name: 'List saved attachments', exact: true });
  const savedLocalAttachment = services.getByRole('listitem').filter({ hasText: exact ? /local-exact attachment from/u : /local-logical attachment from/u });
  const restore = savedLocalAttachment.getByRole('button', { name: exact ? 'Restore this saved attachment' : 'Continue with a new attachment', exact: true });

  await assertLocalElmLive(page, context, room);
  await expect.poll(() => count('registrations'), { message: 'initial IRC welcome' }).toBe(1);
  if (browserName === 'firefox') {
    await expect.poll(() => count('mediaSockets'), { message: 'binary media protocol negotiated' }).toBe(1);
  }
  await signIn();
  await expect.poll(() => count('nickConfirmed'), { message: 'daemon confirmed the account nickname' }).toBe(1);
  await test.step('Sign-in obtains a usable attachment credential', async () => {
    await expect.poll(() => count('credentialsIssued'), { message: 'password sign-in issues a resume credential' }).toBeGreaterThan(0);
    await openAdvanced();
    await listAttachments.click();
    await expect(restore).toBeEnabled();
    if (exact) {
      expect(await page.evaluate(() => localStorage.getItem('onyx:session-credentials-v2') === null
        && sessionStorage.getItem('onyx:tab-session-credential-v2') !== null)).toBe(true);
    } else {
      await services.getByRole('button', { name: 'Remember future attachment credentials on this device', exact: true }).click();
      await expect(services.getByText(/^session\.remember — accepted/u)).toBeVisible();
    }
    await page.getByRole('button', { name: 'Close Advanced' }).click();
  });

  await test.step('Reconnect and recover the saved session', async () => {
    if (exact) {
      await page.goto(`/app/?ws=${encodeURIComponent(endpoint)}&nick=ElmLabReload`);
    } else {
      await page.evaluate(() => (window as Window & { onyxConnectionProbe?: ConnectionProbe }).onyxConnectionProbe?.closeCurrent());
    }
    await expect.poll(() => count('registrations'), { timeout: 30_000, message: 'socket registers again after disconnect' }).toBe(exact ? 1 : 2);
    await expect(page.locator('.onyx-conn-live')).toBeVisible();
    await signIn();
    await openAdvanced();
    if (!exact) {
      expect(await count('resumeAttempts')).toBe(0);
      await listAttachments.click();
      await expect(savedLocalAttachment.getByText('This legacy credential can start a new attachment from saved session state.')).toBeVisible();
      await restore.click({ timeout: 15_000 });
    }
    await expect.poll(() => count('resumeAttempts'), { message: 'exactly one resume command sent' }).toBe(1);
    await expect.poll(() => page.evaluate((exact) => {
      const probe = (window as Window & { onyxConnectionProbe?: ConnectionProbe }).onyxConnectionProbe;
      return { confirmed: (exact ? probe?.resumeConfirmed : probe?.legacyConfirmed) ?? 0, replyCode: probe?.resumeReplyCode ?? '' };
    }, exact), { message: 'daemon confirmed resume' }).toMatchObject({ confirmed: 1 });
    await expect(services.getByRole('status').getByText('The server confirmed the recovery outcome.')).toBeVisible();
    await page.getByRole('button', { name: 'Close Advanced' }).click();
  });

  await page.getByTestId('nav-rooms').locator('visible=true').click();
  await page.locator('#client-rooms').getByRole('button', { name: new RegExp(room) }).click();
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toHaveAttribute('data-conversation', room);
  await page.getByRole('combobox', { name: 'Message', exact: true }).fill(canary);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => count('deliveredCanaries'), { message: 'room message delivered after recovery' }).toBe(1);
  const row = conversation.locator('.onyx-message').filter({ hasText: canary });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.onyx-pending-note')).toHaveCount(0);
});

test('Password sign-in attaches to the live account across nodes without publishing a temporary nickname', async ({ page }) => {
  test.setTimeout(90_000);
  const { ONYX_ELM_LAB_ACCOUNT_ATTACH_NAME: account, ONYX_ELM_LAB_ACCOUNT_ATTACH_PASSWORD: password, ONYX_ELM_LAB_WS: endpoint,
    ONYX_ELM_LAB_ACCOUNT_ATTACH_TLS_A: sideA, ONYX_ELM_LAB_ACCOUNT_ATTACH_TLS_B: sideB } = process.env;
  test.skip(!sideA || !sideB || !exact, 'requires the two-node exact foundation lab');
  if (!account || !password || !endpoint || !sideA || !sideB) throw new Error('local_lab_endpoints_missing');

  const room = '#root';
  const guest = 'BrowserAttachFixture';
  const browserCanary = 'Browser sibling message';
  const existingCanary = 'Existing sibling message';
  const peerRegistrar = new RawIrcClient(Number(sideB), 'peer-account-registrar');
  const existing = new RawIrcClient(Number(sideB), 'existing-password-account');
  const observer = new RawIrcClient(Number(sideA), 'root-observer');
  try {
    await observer.guest('RootAttachObserver');
    test.skip(!observer.seen.some((line: string) => /(?:^| )ACCOUNTATTACH(?: |$)/u.test(line)), 'server predates password attachment');
    await peerRegistrar.guest('PeerAttachRegistrar');
    await peerRegistrar.registerAccount(account, password);
    peerRegistrar.close();
    await existing.login(account, password, account, '', { requireOper: true });
    await observer.join(room);
    await existing.join(room);
    await existing.tokens();
    await existing.command(`PRIVMSG ${room} :${existingCanary}`, (line: string) => line.endsWith(` :${existingCanary}`));
    await observer.waitFor((line: string) => line.endsWith(` :${existingCanary}`));
    const observedBefore = observer.seen.length;

    await page.goto(`/app/?ws=${encodeURIComponent(endpoint)}&nick=${guest}&join=%23guest-attach-fixture`);
    await expect(page.locator('.onyx-conn-live')).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toHaveAttribute(
      'data-conversation', '#guest-attach-fixture',
    );
    await page.getByTestId('connection-open').click();
    const dialog = page.getByTestId('connection-dialog');
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await dialog.locator('#connection-account').fill(account);
    await dialog.locator('#connection-password').fill(password);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).last().click();
    await expect(dialog.getByText(`Signed in as ${account}.`, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close connection dialog' }).click();
    await page.getByTestId('nav-rooms').locator('visible=true').click();
    await page.locator('#client-rooms').getByRole('button', { name: /#root/u }).click();
    const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
    await expect(conversation).toHaveAttribute('data-conversation', room);
    await page.getByRole('combobox', { name: 'Message', exact: true }).fill(browserCanary);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const fromAccount = (body: string) => (line: string) => {
      const message = parseIrcLine(line);
      return message.command === 'PRIVMSG' && message.nick === account && message.params[0] === room && message.params[1] === body;
    };
    await existing.waitFor(fromAccount(browserCanary));
    await observer.waitFor(fromAccount(browserCanary));
    await page.close();
    const afterClose = 'Existing sibling stays visible after browser close';
    await existing.command(`PRIVMSG ${room} :${afterClose}`, (line: string) => line.endsWith(` :${afterClose}`));
    await observer.waitFor(fromAccount(afterClose));
    await existing.ping('existing-sibling-stays-connected');
    await observer.ping('observer-drained');

    const published = observer.seen.slice(observedBefore).map(parseIrcLine).filter(message =>
      message.nick === guest || message.command === 'QUIT'
        || (message.params[0] === room && ['JOIN', 'PART'].includes(message.command))
        || (message.params[0] === room && message.command === 'MODE' && message.params[1]?.includes('Y')));

    expect(published).toEqual([]);
  } finally {
    peerRegistrar.close();
    observer.close();
    existing.close();
  }
});
