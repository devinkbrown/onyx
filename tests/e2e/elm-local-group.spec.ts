// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Local-lab group E2EE journey: two signed-in Elm browsers against a real,
// isolated Onyx Server. Every failure throws a fixed `group_stage:<code>` so
// the lab runner can record a bounded reason without copying page text,
// credentials, message bodies, or key material into its receipt. Private
// frames (authentication, E2EEKEY, E2EEGROUP, E2EE.* relays, session tokens)
// are counted only and never retained.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { parseIRCMessage } from '../../src/lib/irc/parser';
import { parseGroupEnvelope } from '../../src/lib/e2ee/groupEnvelope';
import type { BrowserRuntimeConfig, createBrowserRuntime } from '../../elm/runtime/bootstrap';

const ROOM = '#elm-group-lab';
const LOBBY = '#elm-group-lobby';
const PLAINTEXT = 'elm-group-lab-plaintext-canary-7f3a';
const BACKUP_PASSWORD = `lab-${randomBytes(18).toString('base64url')}`;

type Role = 'founder' | 'member' | 'third' | 'fourth';
interface Actor {
  role: Role;
  account: string;
  password: string;
  nick: string;
  context: BrowserContext;
  page: Page;
  sent: string[];
  received: string[];
  privateSent: Map<string, number>;
  privateReceived: Map<string, number>;
  opened: number;
  serverName: string;
}

const actors: Partial<Record<Role, Actor>> = {};
const state = { memberDevice: null as string | null, epochBeforeRemoval: null as number | null };

function stage(code: string): Error { return new Error(`group_stage:${code}`); }
async function gate(code: string, check: () => Promise<unknown>): Promise<void> {
  try { await check(); } catch { throw stage(code); }
}

const GROUP_RELAY = /^(?:@\S+\s+)?:\S+\s+(E2EE\.(?:KEYPACKAGE|COMMIT|WELCOME))(?:\s|$)/u;
/** Classify a frame as private (counted only) or ordinary (kept in memory). */
function privateKind(frame: string): string | null {
  const relay = GROUP_RELAY.exec(frame);
  if (relay) return relay[1]!;
  let parsed: ReturnType<typeof parseIRCMessage>;
  try { parsed = parseIRCMessage(frame); } catch { return 'UNPARSED'; }
  const command = parsed.command.toUpperCase();
  if (['IDENTIFY', 'AUTHENTICATE', 'SESSION'].includes(command)) return command;
  const body = parsed.params.at(-1) ?? '';
  if (command === 'NOTICE' && /^(?:SESSION\s+(?:TOKEN|MTOKEN)|E2EEKEY\s)/u.test(body)) return body.startsWith('E2EEKEY') ? `NOTICE_E2EEKEY:${/^E2EEKEY\s+([A-Z]+)/u.exec(body)?.[1] ?? '?'}` : 'NOTICE_SESSION_TOKEN';
  if (command === 'E2EEKEY' || command === 'E2EEGROUP') return `${command}:${(parsed.params[0] ?? '').toUpperCase().replace(/[^A-Z-]/gu, '').slice(0, 16)}${command === 'E2EEGROUP' ? `:${(parsed.params[1] ?? '').replace(/[^a-z-]/gu, '').slice(0, 16)}` : ''}`;
  if ((command === 'FAIL' || command === 'WARN') && /E2EEGROUP|E2EEKEY/u.test(parsed.params.join(' '))) return `${command}_E2EE:${parsed.params[0] ?? ''}:${parsed.params[1] ?? ''}`;
  return null;
}
const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
const count = (map: Map<string, number>, prefix: string) => [...map].filter(([key]) => key.startsWith(prefix)).reduce((sum, [, n]) => sum + n, 0);
const parsedFrames = (frames: string[]) => frames.map(parseIRCMessage);

/** Firefox BiDi cannot observe native socket frames through Playwright.
 * Forward only the test's public frame subset and private command labels. */
async function observeNativeGroupWire(actor: Actor, origin: string): Promise<void> {
  type Observation = { direction: 'sent' | 'received'; privateKind?: string; publicFrame?: string };
  await actor.page.exposeFunction('onyxGroupWireObservation', (observation: Observation) => {
    const { direction, privateKind: kind, publicFrame } = observation;
    if (kind) bump(direction === 'sent' ? actor.privateSent : actor.privateReceived, kind);
    if (publicFrame) actor[direction].push(publicFrame);
  });
  await actor.page.addInitScript(({ origin, account }) => {
    const report = (window as Window & { onyxGroupWireObservation?: (observation: Observation) => Promise<void> }).onyxGroupWireObservation;
    if (!report) throw new Error('Native group wire observer unavailable');
    const publicCommands = new Set(['001', '353', '366', '818', 'CREATE', 'NAMES', 'PRIVMSG', 'PROP']);
    const observe = (direction: Observation['direction'], frame: unknown) => {
      if (typeof frame !== 'string') return;
      const match = /^(?:@\S+ +)?(?::\S+ +)?([A-Z0-9.]+)(?: +(.*))?$/u.exec(frame.trimEnd());
      if (!match) return;
      const [, command = '', params = ''] = match;
      const notice = command === 'NOTICE' ? /^\S+ +:(.*)$/u.exec(params)?.[1] : undefined;
      let kind: string | undefined;
      if (command === 'E2EEKEY' || command === 'E2EEGROUP') {
        const verb = /^[A-Z-]{1,16}(?: |$)/u.exec(params)?.[0].trimEnd();
        kind = verb ? `${command}:${verb}` : command;
      } else if (['E2EE.KEYPACKAGE', 'E2EE.COMMIT', 'E2EE.WELCOME', 'IDENTIFY', 'AUTHENTICATE', 'SESSION'].includes(command)) {
        kind = command;
      } else if (/^SESSION (?:TOKEN|MTOKEN) /u.test(notice ?? '')) {
        kind = 'NOTICE_SESSION_TOKEN';
      } else if (notice?.startsWith('E2EEKEY ')) {
        kind = `NOTICE_E2EEKEY:${/^E2EEKEY ([A-Z]{1,16})(?: |$)/u.exec(notice)?.[1] ?? '?'}`;
      }
      if (kind) void report({ direction, privateKind: kind }).catch(() => undefined);
      else if (publicCommands.has(command) || notice === `You are now identified as ${account}`) {
        void report({ direction, publicFrame: frame }).catch(() => undefined);
      }
    };
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(this.url).origin === origin) this.addEventListener('message', ({ data }) => observe('received', data));
      }
      send(data: Parameters<WebSocket['send']>[0]) {
        if (new URL(this.url).origin === origin) observe('sent', data);
        super.send(data);
      }
    };
  }, { origin, account: actor.account });
}

async function openActor(browser: Browser, role: Role, account: string, password: string, nick: string): Promise<Actor> {
  const firstWs = process.env.ONYX_ELM_LAB_WS;
  const peerWs = process.env.ONYX_ELM_LAB_GROUP_PEER_WS;
  const base = process.env.ONYX_ELM_LAB_BASE;
  if (!firstWs || !base) throw stage('lab_endpoints_missing');
  const remote = role === 'member' && peerWs !== undefined;
  const localWs = remote ? peerWs : firstWs;
  const serverName = remote ? 'node-3.local.invalid' : 'node-1.local.invalid';
  const context = await browser.newContext({ baseURL: base, ignoreHTTPSErrors: process.env.ONYX_ELM_LAB_CERT_BYPASS === '1', serviceWorkers: 'block' });
  if (peerWs) {
    // Both lab nodes are endpoints of one configured network. Inject the
    // registry through the normal runtime constructor so its checks still run.
    await context.addInitScript(({ first, peer }) => {
      type Runtime = { readonly createBrowserRuntime: typeof createBrowserRuntime };
      let runtime: Runtime | undefined;
      Object.defineProperty(window, 'OnyxRuntime', {
        configurable: true,
        get: () => runtime,
        set: (value: Runtime) => {
          const networkId = 'onyx-group-lab';
          const endpointRegistry = [
            { url: first, networkId, endpointId: 'lab-a' },
            { url: peer, networkId, endpointId: 'lab-c' },
          ];
          runtime = {
            ...value,
            createBrowserRuntime(config: BrowserRuntimeConfig) {
              const url = new URL(config.initialUrl).href;
              const selected = endpointRegistry.find(entry => entry.url === url);
              if (!selected) throw new Error('Unexpected group lab endpoint');
              return value.createBrowserRuntime({ ...config, networkId, endpointId: selected.endpointId,
                trustedEndpoints: endpointRegistry.map(entry => entry.endpointId), endpointRegistry });
            },
          };
        },
      });
    }, { first: new URL(firstWs).href, peer: new URL(peerWs).href });
  }
  const page = await context.newPage();
  const actor: Actor = { role, account, password, nick, context, page, sent: [], received: [], privateSent: new Map(), privateReceived: new Map(), opened: 0, serverName };
  if (process.env.ONYX_FIREFOX_EXECUTABLE) {
    await observeNativeGroupWire(actor, new URL(localWs).origin);
  } else {
    await context.route('**/*', async route => {
      if (new URL(route.request().url()).origin !== base) return route.abort('blockedbyclient');
      return route.continue();
    });
    await page.routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin !== localWs.replace(/\/$/u, '')) { socket.close(); return; }
      const upstream = socket.connectToServer();
      actor.opened += 1;
      socket.onMessage(frame => {
        if (typeof frame === 'string') { const kind = privateKind(frame); if (kind) bump(actor.privateSent, kind); else actor.sent.push(frame); }
        upstream.send(frame);
      });
      upstream.onMessage(frame => {
        if (typeof frame === 'string') { const kind = privateKind(frame); if (kind) bump(actor.privateReceived, kind); else actor.received.push(frame); }
        socket.send(frame);
      });
    });
  }
  await page.goto(`/app/?ws=${encodeURIComponent(localWs)}&nick=${encodeURIComponent(nick)}&join=${encodeURIComponent(LOBBY)}`);
  return actor;
}

async function signIn(actor: Actor): Promise<void> {
  const { page } = actor;
  await gate('signin_live_timeout', () => expect(page.locator('.onyx-conn-live')).toBeVisible({ timeout: 45_000 }));
  await gate('signin_wrong_node', () => expect.poll(() =>
    parsedFrames(actor.received).some(m => m.command === '001' && m.prefix === actor.serverName)).toBe(true));
  await gate('signin_lobby_join_missing', () => expect.poll(() => parsedFrames(actor.received).some(m => m.command === '366' && m.params[1] === LOBBY), { timeout: 20_000 }).toBe(true));
  await page.getByTestId('connection-open').click();
  const dialog = page.getByTestId('connection-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await dialog.locator('#connection-account').fill(actor.account);
  await dialog.locator('#connection-password').fill(actor.password);
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).last().click();
  await gate('signin_identify_not_confirmed', () => expect.poll(() => parsedFrames(actor.received).some(m => m.command === 'NOTICE' && m.params.at(-1) === `You are now identified as ${actor.account}`), { timeout: 20_000 }).toBe(true));
  await gate('signin_dialog_not_confirmed', () => expect(dialog.getByText(`Signed in as ${actor.account}.`, { exact: true })).toBeVisible());
  await dialog.getByRole('button', { name: 'Close connection dialog' }).click();
  await expect(dialog).toBeHidden();
  // Server group controls require a reusable session; issuance is an explicit user action.
  await openServices(actor);
  const attach = services(actor).getByRole('button', { name: 'Create a new attachment', exact: true });
  await gate('session_issue_control_unavailable', () => expect(attach).toBeEnabled({ timeout: 15_000 }));
  await attach.click();
  await gate('session_token_absent', () => expect.poll(() => count(actor.privateReceived, 'NOTICE_SESSION_TOKEN'), { timeout: 20_000 }).toBeGreaterThan(0));
}

async function openRoom(actor: Actor, room: string): Promise<void> {
  await gate('room_selection_unavailable', async () => {
    await actor.page.locator('#client-rooms').getByRole('button', { name: new RegExp(room) }).click({ timeout: 15_000 });
    await expect(conversation(actor)).toHaveAttribute('data-conversation', room);
  });
}

async function composerSend(actor: Actor, text: string): Promise<void> {
  const composer = actor.page.getByRole('combobox', { name: 'Message', exact: true });
  await gate('composer_input_unavailable', () => composer.fill(text, { timeout: 15_000 }));
  await gate('composer_send_unavailable', () => actor.page.getByRole('button', { name: 'Send message', exact: true }).click({ timeout: 15_000 }));
}

function services(actor: Actor) { return actor.page.locator('section.runtime-services'); }
// Local services moved from a disclosure docked under every screen to the
// Advanced panel opened from You (UI overhaul slice 2).
async function openServices(actor: Actor): Promise<void> {
  if (await services(actor).isVisible()) return;
  await actor.page.locator('.onyx-primary-nav, .onyx-mobile-nav').getByTestId('nav-you').locator('visible=true').first().click();
  await actor.page.getByTestId('you-advanced').click();
  await expect(services(actor)).toBeVisible();
}
/** Click a group control and return the settled `group.<action> — <status>` line. */
async function groupAction(actor: Actor, buttonName: string, action: string, failure: string, scope: ReturnType<typeof services> | null = null): Promise<string> {
  await openServices(actor);
  const root = services(actor);
  const button = (scope ?? root).getByRole('button', { name: buttonName, exact: true }).first();
  await gate(`${failure}_control_unavailable`, () => expect(button).toBeEnabled({ timeout: 15_000 }));
  const status = root.locator(':scope > div > p[aria-live="polite"]').first();
  const pending = root.getByText('Request pending…', { exact: true });
  await expect(pending).toHaveCount(0, { timeout: 30_000 }).catch(() => undefined);
  const before = await status.count() ? await status.textContent() : null;
  await button.click();
  // A repeated action can settle to identical text; observe the busy state or a change first.
  await expect.poll(async () => await pending.count() > 0 || (await status.count() ? await status.textContent() : null) !== before, { timeout: 3_000 }).toBe(true).catch(() => undefined);
  let line = '';
  await gate(`${failure}_result_timeout`, () => expect.poll(async () => {
    // Key updates require a recoverable encrypted backup; answer the private
    // prompt with a per-run random password that is never recorded.
    const prompt = actor.page.getByRole('dialog', { name: 'Private group backup password', exact: true });
    if (await prompt.isVisible().catch(() => false)) {
      await prompt.getByLabel('Password', { exact: true }).fill(BACKUP_PASSWORD);
      await prompt.getByRole('button', { name: 'Continue', exact: true }).click();
      return '';
    }
    if (await root.getByText('Request pending…', { exact: true }).count()) return '';
    if (!await status.count()) return '';
    line = (await status.textContent()) ?? '';
    return line.startsWith(`group.${action} — `) ? line : '';
  }, { timeout: 30_000 }).not.toBe(''));
  return line;
}
async function itemTexts(actor: Actor): Promise<string[]> { return services(actor).locator(':scope > div > ul > li').allTextContents(); }
async function refreshedHead(actor: Actor): Promise<number | null> {
  await groupAction(actor, 'Refresh trusted-device directory', 'directory-refresh', 'directory');
  const head = (await itemTexts(actor)).map(text => /Verified room head at epoch (\d+)/u.exec(text)?.[1]).find(Boolean);
  return head ? Number(head) : null;
}

test.describe.configure({ mode: 'serial', timeout: 150_000 });

/**
 * Opt-in local diagnostics under /tmp: command verbs, targets, private-frame
 * counts and the Local services status/item labels. No bodies, credentials,
 * payloads or key material are written.
 */
const debugLines: string[] = [];
async function debugSnapshot(label: string): Promise<void> {
  const dir = process.env.ONYX_ELM_LAB_GROUP_DEBUG_DIR;
  if (!dir || !dir.startsWith('/tmp/')) return;
  for (const actor of Object.values(actors)) {
    if (!actor) continue;
    const verbs = (frames: string[]) => frames.map(frame => { try { const m = parseIRCMessage(frame); return [m.command, m.params[0] ?? '', m.command === 'FAIL' || m.command === 'WARN' ? `${m.params[1] ?? ''}` : '', /^\d{3}$/u.test(m.command) ? `${m.params[1] ?? ''}:${m.params[2] ?? ''}` : ''].join(' ').trim(); } catch { return '?'; } });
    const status = await services(actor).locator(':scope > div > p[aria-live="polite"], :scope > p[aria-live="polite"]').allTextContents().catch(() => []);
    debugLines.push(JSON.stringify({ label, role: actor.role, privateSent: Object.fromEntries(actor.privateSent), privateReceived: Object.fromEntries(actor.privateReceived),
      sent: verbs(actor.sent).slice(-80), received: verbs(actor.received).filter(v => !v.startsWith('PING') && !v.startsWith('PONG')).slice(-120), status, items: await itemTexts(actor).catch(() => []),
      banner: await actor.page.locator('.onyx-session-recovery').allTextContents().catch(() => []) }));
    if (process.env.ONYX_ELM_LAB_GROUP_SCREENSHOTS === '1') await actor.page.screenshot({ path: `${dir}/${label.replace(/[^a-z0-9]+/giu, '-').slice(0, 60)}-${actor.role}.png` }).catch(() => undefined);
  }
  const { writeFile } = await import('node:fs/promises');
  await writeFile(`${dir}/group-debug.jsonl`, `${debugLines.join('\n')}\n`, { mode: 0o600 });
}

test.afterEach(async ({ browserName: _browserName }, testInfo) => { await debugSnapshot(`${testInfo.title}:${testInfo.status}`); });
test.afterAll(async () => {
  for (const actor of Object.values(actors)) await actor?.context.close().catch(() => undefined);
});

test('group: two Elm accounts sign in over the isolated local WSS listener', async ({ browser }) => {
  const a = process.env.ONYX_ELM_LAB_ACCOUNT; const ap = process.env.ONYX_ELM_LAB_PASSWORD;
  const b = process.env.ONYX_ELM_LAB_ACCOUNT_B; const bp = process.env.ONYX_ELM_LAB_PASSWORD_B;
  if (!a || !ap || !b || !bp) throw stage('lab_accounts_missing');
  actors.founder = await openActor(browser, 'founder', a, ap, 'ElmGrpFounder');
  actors.member = await openActor(browser, 'member', b, bp, 'ElmGrpMember');
  await signIn(actors.founder);
  await signIn(actors.member);
});

test('group: founder creates an encryption-required room', async () => {
  const founder = actors.founder; if (!founder) throw stage('previous_stage_missing');
  await openRoom(founder, LOBBY);
  await composerSend(founder, `/create ${ROOM}`);
  await gate('create_not_sent', () => expect.poll(() => parsedFrames(founder.sent).some(m => m.command === 'CREATE' && m.params[0] === ROOM)).toBe(true));
  await gate('create_oid_reply_missing', () => expect.poll(() => parsedFrames(founder.received).some(m => m.command === 'CREATE' && m.params[0] === ROOM && /^0[0-9a-f]{8}$/u.test(m.params[1] ?? ''))).toBe(true));
  await openRoom(founder, ROOM);
  await composerSend(founder, `/prop ${ROOM} encryption-policy :required`);
  await gate('policy_not_sent', () => expect.poll(() => parsedFrames(founder.sent).some(m => m.command === 'PROP' && m.params[0] === ROOM && m.params[1] === 'encryption-policy' && m.params[2] === 'required')).toBe(true));
  await gate('policy_not_confirmed', () => expect.poll(() => parsedFrames(founder.received).some(m => m.command === '818' && m.params[1] === ROOM && m.params[2] === 'encryption-policy' && m.params[3] === 'required')).toBe(true));
});

test('group: founder enrolls this device for room encryption', async () => {
  const founder = actors.founder; if (!founder) throw stage('previous_stage_missing');
  const line = await groupAction(founder, 'Enroll this device for room encryption', 'enroll', 'enroll');
  if (!line.startsWith('group.enroll — accepted')) throw stage('enroll_founder_not_verified');
  expect(count(founder.privateSent, 'E2EEKEY:ADD')).toBe(1);
  expect(count(founder.privateReceived, 'NOTICE_E2EEKEY:ADDED')).toBe(1);
});

// A fresh-room genesis is bound to the founder's CREATE and to an unchanged
// membership, so it is authored before anyone else joins.
test('group: founder authors the room genesis key', async () => {
  const founder = actors.founder; if (!founder) throw stage('previous_stage_missing');
  await groupAction(founder, 'Refresh trusted-device directory', 'directory-refresh', 'genesis_directory');
  const plan = services(founder).getByRole('button', { name: 'Plan a room key update', exact: true });
  if (!await plan.count()) throw stage('genesis_author_entry_unavailable');
  const planned = await groupAction(founder, 'Plan a room key update', 'author-plan', 'genesis_plan');
  if (!planned.startsWith('group.author-plan — accepted')) throw stage('genesis_plan_refused');
  const committed = await groupAction(founder, 'Confirm key update and backup', 'author-commit', 'genesis_commit');
  if (!/^group\.author-commit — (?:accepted|transport admitted|outcome unknown)/u.test(committed)) throw stage('genesis_commit_refused');
  await gate('genesis_commit_not_relayed', () => expect.poll(() => count(founder.privateSent, 'E2EEGROUP')).toBeGreaterThan(0));
  await gate('genesis_head_not_installed', () => expect.poll(() => refreshedHead(founder), { timeout: 30_000 }).toBe(1));
  const localDevice = services(founder).getByRole('listitem').filter({ hasText: `on account ${founder.account}` });
  await gate('current_device_controls_incorrect', async () => {
    await expect(localDevice.getByText('This is the device you are using.', { exact: true })).toBeVisible();
    await expect(localDevice).not.toContainText('group-current-device');
    await expect(localDevice.getByRole('button', { name: 'Review device fingerprint' })).toHaveCount(0);
    await expect(localDevice.locator('.runtime-services-device-removal')).toHaveCount(0);
  });
});

function roomPrivmsgs(frames: string[]) { return parsedFrames(frames).filter(m => m.command === 'PRIVMSG' && m.params[0] === ROOM); }
function carriesEpoch(frames: string[], epoch: number) {
  return roomPrivmsgs(frames).some(message => parseGroupEnvelope(message.params[1] ?? '')?.keyEpoch === epoch);
}
function conversation(actor: Actor) { return actor.page.getByRole('region', { name: 'Conversation', exact: true }); }

test('group: founder message is ciphertext on the wire and rendered for its author', async () => {
  const founder = actors.founder; if (!founder) throw stage('previous_stage_missing');
  await openRoom(founder, ROOM);
  await composerSend(founder, `${PLAINTEXT}-author`);
  await gate('ciphertext_not_sent', () => expect.poll(() => roomPrivmsgs(founder.sent).length, { timeout: 20_000 }).toBeGreaterThan(0));
  await gate('ciphertext_echo_missing', () => expect.poll(() => roomPrivmsgs(founder.received).length, { timeout: 20_000 }).toBeGreaterThan(0));
  if ([...founder.sent, ...founder.received].some(frame => frame.includes(PLAINTEXT))) throw stage('plaintext_on_wire');
  await gate('author_render_missing', () => expect(conversation(founder).getByText(`${PLAINTEXT}-author`, { exact: true })).toBeVisible({ timeout: 20_000 }));
});

test('group: member joins, enrolls and approves the founder key update checkpoint', async () => {
  const founder = actors.founder; const member = actors.member;
  if (!founder || !member) throw stage('previous_stage_missing');
  await openRoom(member, LOBBY);
  await composerSend(member, `/join ${ROOM}`);
  await gate('member_join_missing', () => expect.poll(() => parsedFrames(member.received).some(m => m.command === '366' && m.params[1] === ROOM)).toBe(true));
  await gate('member_policy_not_observed', () => expect.poll(() => parsedFrames(member.received).some(m => m.command === '818' && m.params[1] === ROOM && m.params[2] === 'encryption-policy' && m.params[3] === 'required')).toBe(true));
  await openRoom(member, ROOM);
  const enrolled = await groupAction(member, 'Enroll this device for room encryption', 'enroll', 'enroll');
  if (!enrolled.startsWith('group.enroll — accepted')) throw stage('enroll_member_not_verified');
  if (founder.serverName !== member.serverName) {
    // Confirm that A can see the member's presence before testing directory
    // lookup or control relay. A fresh NAMES distinguishes a missing update
    // on the browser connection from a missing server roster entry.
    const sentBefore = founder.sent.length;
    const receivedBefore = founder.received.length;
    await composerSend(founder, `/names ${ROOM}`);
    await gate('member_roster_query_not_observed', () => expect.poll(() =>
      parsedFrames(founder.sent.slice(sentBefore)).some(m => m.command === 'NAMES' && m.params[0] === ROOM)).toBe(true));
    await gate('member_roster_reply_not_observed', () => expect.poll(() =>
      parsedFrames(founder.received.slice(receivedBefore)).some(m => m.command === '366' && m.params[1] === ROOM)).toBe(true));
    await gate('member_roster_not_observed', () => expect.poll(() =>
      parsedFrames(founder.received.slice(receivedBefore)).some(m =>
        m.command === '353' && m.params[2] === ROOM && (m.params[3] ?? '').split(' ').some(entry =>
          entry.replace(/^[~&@%+!.]+/u, '').split('!')[0] === member.nick))).toBe(true));
  }
  // The founder explicitly reviews the member device fingerprint and trusts it
  // (no automatic trust), then rotates the room key so it becomes a recipient.
  const memberItem = services(founder).locator(':scope > div > ul > li').filter({ hasText: `on account ${member.account}` });
  await gate('member_directory_not_observed', () => expect.poll(async () => {
    await refreshedHead(founder);
    return memberItem.count();
  }, { timeout: 30_000, intervals: [500, 1000, 2000] }).toBe(1));
  const previewed = await groupAction(founder, 'Review device fingerprint', 'trust-preview', 'trust_preview', memberItem);
  if (!previewed.startsWith('group.trust-preview — accepted')) throw stage('trust_preview_refused');
  await gate('trust_preview_refused', () => expect(services(founder).getByText(/^Signer key fingerprint [0-9a-f]{64}\./u)).toBeVisible());
  const trusted = await groupAction(founder, 'Trust this device', 'trust-confirm', 'trust_confirm');
  if (!trusted.startsWith('group.trust-confirm — accepted')) throw stage('trust_confirm_refused');
  const head = await refreshedHead(founder);
  if (head === null) throw stage('rotation_head_unavailable');
  const rotateFrom = head;
  const planned = await groupAction(founder, 'Plan a room key update', 'author-plan', 'rotation_plan');
  if (!planned.startsWith('group.author-plan — accepted')) throw stage('rotation_plan_refused');
  await expect(services(founder).getByText(`Key update for ${ROOM} to epoch ${rotateFrom + 1}`)).toBeVisible();
  const committed = await groupAction(founder, 'Confirm key update and backup', 'author-commit', 'rotation_commit');
  if (!/^group\.author-commit — (?:accepted|transport admitted|outcome unknown)/u.test(committed)) throw stage('rotation_commit_refused');
  await gate('member_welcome_not_delivered', () => expect.poll(() => count(member.privateReceived, 'E2EE.WELCOME')).toBeGreaterThan(0));
  await gate('bootstrap_preview_unavailable', () => expect.poll(async () => {
    const line = await groupAction(member, 'Review a new room encryption checkpoint', 'bootstrap-preview', 'bootstrap_preview');
    return line.startsWith('group.bootstrap-preview — accepted');
  }, { timeout: 30_000, intervals: [1000, 2000, 3000] }).toBe(true));
  const approved = await groupAction(member, 'Trust this checkpoint for future messages', 'bootstrap-approve', 'bootstrap_approve');
  if (!approved.startsWith('group.bootstrap-approve — accepted')) throw stage('bootstrap_approve_refused');
  await gate('member_head_not_installed', () => expect.poll(() => refreshedHead(member), { timeout: 30_000 }).toBe(rotateFrom + 1));
  await gate('rotation_head_not_installed', () => expect.poll(() => refreshedHead(founder), { timeout: 30_000 }).toBe(rotateFrom + 1));
});

test('group: encrypted message is ciphertext on the wire and decrypted for the peer', async () => {
  const founder = actors.founder; const member = actors.member;
  if (!founder || !member) throw stage('previous_stage_missing');
  await openRoom(founder, ROOM); await openRoom(member, ROOM);
  const sentBefore = roomPrivmsgs(founder.sent).length; const receivedBefore = roomPrivmsgs(member.received).length;
  await composerSend(founder, `${PLAINTEXT}-peer`);
  await gate('ciphertext_not_sent', () => expect.poll(() => roomPrivmsgs(founder.sent).length, { timeout: 20_000 }).toBeGreaterThan(sentBefore));
  await gate('ciphertext_not_delivered', () => expect.poll(() => roomPrivmsgs(member.received).length, { timeout: 20_000 }).toBeGreaterThan(receivedBefore));
  if ([...founder.sent, ...founder.received, ...member.sent, ...member.received].some(frame => frame.includes(PLAINTEXT))) throw stage('plaintext_on_wire');
  await gate('peer_decryption_not_rendered', () => expect(conversation(member).getByText(`${PLAINTEXT}-peer`, { exact: true })).toBeVisible({ timeout: 20_000 }));
  // The member can send too: ciphertext on the wire, decrypted for the founder.
  const memberSentBefore = roomPrivmsgs(member.sent).length;
  await composerSend(member, `${PLAINTEXT}-member`);
  await gate('member_ciphertext_not_sent', () => expect.poll(() => roomPrivmsgs(member.sent).length, { timeout: 20_000 }).toBeGreaterThan(memberSentBefore));
  if ([...member.sent, ...founder.received].some(frame => frame.includes(PLAINTEXT))) throw stage('plaintext_on_wire');
  await gate('member_send_not_rendered', () => expect(conversation(founder).getByText(`${PLAINTEXT}-member`, { exact: true })).toBeVisible({ timeout: 20_000 }));
});

for (const { role, suffix, nick } of [
  { role: 'third', suffix: 'C', nick: 'ElmGrpThird' },
  { role: 'fourth', suffix: 'D', nick: 'ElmGrpFourth' },
] as const) {
  test(`group: ${role} member can review devices before its first key`, async ({ browser }) => {
    test.skip(process.env.ONYX_ELM_LAB_GROUP_PEER_WS !== undefined, 'Larger browser cohort shares one node');
    const account = process.env[`ONYX_ELM_LAB_ACCOUNT_${suffix}`];
    const password = process.env[`ONYX_ELM_LAB_PASSWORD_${suffix}`];
    const { founder, member, third } = actors;
    if (!account || !password || !founder || !member || (role === 'fourth' && !third)) {
      throw stage('previous_stage_missing');
    }
    const priorMembers = third ? [member, third] : [member];
    const entrant = await openActor(browser, role, account, password, nick);
    actors[role] = entrant;
    await signIn(entrant);
    await openRoom(entrant, LOBBY);
    await composerSend(entrant, `/join ${ROOM}`);
    await gate('member_join_missing', () => expect.poll(() => parsedFrames(entrant.received).some(m => m.command === '366' && m.params[1] === ROOM)).toBe(true));
    await openRoom(entrant, ROOM);
    const enrolled = await groupAction(entrant, 'Enroll this device for room encryption', 'enroll', 'enroll');
    if (!enrolled.startsWith('group.enroll — accepted')) throw stage('enroll_member_not_verified');
    const trust = async (viewer: Actor, reviewed: Actor) => {
      const device = services(viewer).getByRole('listitem').filter({ hasText: `on account ${reviewed.account}` });
      await gate('peer_device_review_unavailable', () => expect.poll(async () => {
        await refreshedHead(viewer);
        return device.getByRole('button', { name: 'Review device fingerprint' }).count();
      }, { timeout: 15_000, intervals: [500, 1000, 2000] }).toBe(1));
      if (viewer === entrant) await expect(device.locator('.runtime-services-device-removal')).toHaveCount(0);
      const preview = await groupAction(viewer, 'Review device fingerprint', 'trust-preview', 'trust_preview', device);
      if (!preview.startsWith('group.trust-preview — accepted')) throw stage('trust_preview_refused');
      await gate('trust_preview_refused', () => expect(services(viewer).getByText(/^Signer key fingerprint [0-9a-f]{64}\./u)).toBeVisible());
      const confirm = await groupAction(viewer, 'Trust this device', 'trust-confirm', 'trust_confirm');
      if (!confirm.startsWith('group.trust-confirm — accepted')) throw stage('trust_confirm_refused');
    };
    for (const peer of priorMembers) {
      await trust(entrant, peer);
      await trust(peer, entrant);
    }
    await trust(founder, entrant);
    const before = await refreshedHead(founder);
    if (before === null) throw stage('rotation_head_unavailable');
    const planned = await groupAction(founder, 'Plan a room key update', 'author-plan', 'rotation_plan');
    if (!planned.startsWith('group.author-plan — accepted')) throw stage('rotation_plan_refused');
    const committed = await groupAction(founder, 'Confirm key update and backup', 'author-commit', 'rotation_commit');
    if (!/^group\.author-commit — (?:accepted|transport admitted|outcome unknown)/u.test(committed)) throw stage('rotation_commit_refused');
    await gate('member_welcome_not_delivered', () => expect.poll(() => count(entrant.privateReceived, 'E2EE.WELCOME')).toBeGreaterThan(0));
    await gate('bootstrap_preview_unavailable', () => expect.poll(async () => {
      const line = await groupAction(entrant, 'Review a new room encryption checkpoint', 'bootstrap-preview', 'bootstrap_preview');
      return line.startsWith('group.bootstrap-preview — accepted');
    }, { timeout: 30_000, intervals: [1000, 2000, 3000] }).toBe(true));
    const approved = await groupAction(entrant, 'Trust this checkpoint for future messages', 'bootstrap-approve', 'bootstrap_approve');
    if (!approved.startsWith('group.bootstrap-approve — accepted')) throw stage('bootstrap_approve_refused');
    for (const actor of [founder, ...priorMembers, entrant]) {
      await gate('member_head_not_installed', () => expect.poll(() => refreshedHead(actor), { timeout: 30_000 }).toBe(before + 1));
    }
    await composerSend(founder, `${PLAINTEXT}-${role}`);
    await gate('ciphertext_not_sent', () => expect.poll(() => carriesEpoch(founder.sent, before + 1)).toBe(true));
    for (const actor of [...priorMembers, entrant]) {
      await gate('ciphertext_not_delivered', () => expect.poll(() => carriesEpoch(actor.received, before + 1)).toBe(true));
      await gate('peer_decryption_not_rendered', () => expect(conversation(actor).getByText(`${PLAINTEXT}-${role}`, { exact: true })).toBeVisible());
    }
    if ([founder, ...priorMembers, entrant].some(actor => [...actor.sent, ...actor.received].some(frame => frame.includes(PLAINTEXT)))) throw stage('plaintext_on_wire');
  });
}

test('group: founder removes the member device and installs a new epoch', async () => {
  const founder = actors.founder; if (!founder) throw stage('previous_stage_missing');
  const before = await refreshedHead(founder);
  if (before === null) throw stage('remove_head_unavailable');
  state.epochBeforeRemoval = before;
  const items = services(founder).locator(':scope > div > ul > li').filter({ hasText: `on account ${actors.member!.account}` });
  if (!await items.count()) throw stage('remove_entry_unavailable');
  const item = items.first();
  await item.locator('details.runtime-services-device-removal > summary').click();
  const removed = await groupAction(founder, 'Remove device and rotate room key', 'remove-device', 'remove', item as unknown as ReturnType<typeof services>);
  if (!/^group\.remove-device — (?:accepted|transport admitted|outcome unknown)/u.test(removed)) throw stage('remove_refused');
  await gate('remove_epoch_not_advanced', () => expect.poll(() => refreshedHead(founder), { timeout: 30_000 }).toBe(before + 1));
  // The removed device still receives the room's ciphertext but must not decrypt the new epoch.
  const member = actors.member!;
  await openRoom(founder, ROOM); await openRoom(member, ROOM);
  await composerSend(founder, `${PLAINTEXT}-after-removal`);
  await gate('post_removal_not_sent', () => expect.poll(() => carriesEpoch(founder.sent, before + 1)).toBe(true));
  await gate('post_removal_not_delivered', () => expect.poll(() => carriesEpoch(member.received, before + 1)).toBe(true));
  await gate('author_render_missing', () => expect(conversation(founder).getByText(`${PLAINTEXT}-after-removal`, { exact: true })).toBeVisible({ timeout: 20_000 }));
  await member.page.waitForTimeout(5_000);
  if (await conversation(member).getByText(`${PLAINTEXT}-after-removal`, { exact: true }).count()) throw stage('removed_device_decrypted');
  for (const retained of [actors.third, actors.fourth]) {
    if (!retained) continue;
    await gate('member_head_not_installed', () => expect.poll(() => refreshedHead(retained), { timeout: 30_000 }).toBe(before + 1));
    await gate('post_removal_not_delivered', () => expect.poll(() => carriesEpoch(retained.received, before + 1)).toBe(true));
    await gate('retained_device_decryption_not_rendered', () =>
      expect(conversation(retained).getByText(`${PLAINTEXT}-after-removal`, { exact: true })).toBeVisible());
    await composerSend(retained, `${PLAINTEXT}-retained-${retained.role}`);
    await gate('retained_device_reply_not_sent', () => expect.poll(() => carriesEpoch(retained.sent, before + 1)).toBe(true));
    await gate('retained_device_reply_not_rendered', () =>
      expect(conversation(founder).getByText(`${PLAINTEXT}-retained-${retained.role}`, { exact: true })).toBeVisible());
    if ([...retained.sent, ...retained.received, ...founder.received].some(frame => frame.includes(PLAINTEXT))) throw stage('plaintext_on_wire');
  }
  if ([...founder.sent, ...member.received].some(frame => frame.includes(PLAINTEXT))) throw stage('plaintext_on_wire');
});
