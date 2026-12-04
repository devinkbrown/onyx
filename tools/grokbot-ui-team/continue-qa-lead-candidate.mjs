// One idempotent QA-lead adjudication for the current server-aware UI candidate.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import team from './team.json' with { type: 'json' };
import { atomicWriteJson, validateManifest } from './control_plane.mjs';
import { GROKBOT_CREDENTIAL_FILE, loadGrokBotAccessToken } from './credential.mjs';
import { openBackend } from './vendor/grok-bot-cli/src/commands.js';

process.umask(0o077);
const here = path.dirname(fileURLToPath(import.meta.url));
const receiptRoot = path.join(here, 'runtime', 'continuations');
const taskId = 'UI-QA-LEAD-001';
const continuationId = taskId + '-CONTINUE-005';
const botName = 'Onyx QA - Test Lead';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const honestySha = '39b4e6bc116c28feedad52dd26c897901b600f26fc5d0ef5d549cfe362003c5b';
const privacySha = 'd98f19e112e22a6e3ff8604997a1b1f36c9dbf1457d004b4d28993e28590328a';
const websiteSha = 'f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef';
const visualSha = 'd794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c';
const zoomSha = '9eff5157fb51a50f888c5fb347f62fe5afdfe53281137565da7957dfecbfe403';
const focusSha = 'a33adaa6395952fe11d95bdf2151efab8d4a384b13e933636bf4e04d1d87f4f9';
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (condition, code) => { if (!condition) throw new Error(code); };
validateManifest(team);

const receiptPath = path.join(receiptRoot, continuationId + '.json');
fs.mkdirSync(receiptRoot, { recursive: true, mode: 0o700 });
if (fs.existsSync(receiptPath)) {
  const prior = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  if (prior.status === 'attempting') throw new Error('CONTINUATION_OUTCOME_UNCERTAIN');
  console.log(JSON.stringify({ status: 'already-sent', taskId, continuationId, receipt: receiptPath }));
  process.exit(0);
}

fail(process.env.ONYX_GROKBOT_WORKSPACE === '/home/kain/onyx', 'WORKSPACE_BOUNDARY');
fail(process.env.ONYX_GROKBOT_ISOLATION_ACK === 'SEPARATE_ONYX_GROKBOT_GATEWAY', 'ISOLATION_ACK_REQUIRED');
fail(path.resolve(String(process.env.ONYX_GROKBOT_CREDENTIAL_FILE ?? '')) === GROKBOT_CREDENTIAL_FILE, 'GROKBOT_CREDENTIAL_SOURCE');
const credential = loadGrokBotAccessToken(process.env);
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaLead', baseSha,
  authenticationSource: 'existing local Grokbot/Cursor session', status: 'attempting', startedAt: new Date().toISOString() };
const save = () => atomicWriteJson(receiptPath, receipt);

function withCredentialEnv(accessToken, fn) {
  const names = ['CURSOR_ACCESS_TOKEN', 'GROK_BOT_ACCESS_TOKEN', 'SAND_ACCESS_TOKEN',
    'GROK_BOT_GATEWAY_URL', 'GROK_BOT_GATEWAY_TOKEN', 'SAND_HOST_GATEWAY_URL',
    'SAND_HOST_GATEWAY_TOKEN', 'SAND_GATEWAY_TOKEN', 'GROK_BOT_GATEWAY_HEADERS',
    'SAND_CLIENT_VERSION'];
  const saved = new Map(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  process.env.CURSOR_ACCESS_TOKEN = accessToken;
  process.env.SAND_CLIENT_VERSION = '0.44.0';
  return Promise.resolve().then(fn).finally(() => {
    for (const name of names) delete process.env[name];
    for (const [name, value] of saved) process.env[name] = value;
  });
}

const prompt = [
  'ONYX GROKBOT CONTINUATION ' + continuationId,
  'Original task: ' + taskId,
  'Organization: ' + team.teamId,
  'Act as the independent QA lead. Do not edit source, deploy, push, or touch Legal, /home/kain/onyx-server, or the canonical client. Adjudicate the current Grokbot UI candidate against exact client base ' + baseSha + '.',
  'Candidate artifacts: shell honesty diff ' + honestySha + ' (16283 bytes; prior disposable focused shell 23/23 Vitest and honesty Chromium 2/2), shell privacy diff ' + privacySha + ' (12569 bytes; prior disposable 5 files / 101 unit tests), website route/terminus candidate ' + websiteSha + ' (12358 bytes; disposable DOM/ARIA probes green across Chromium/Firefox/WebKit but official Chromium lifecycle e2e 2 pass / 3 harness-oracle failures), visual foundation diff ' + visualSha + ' (26402 bytes; 42 files / 648 tests; bounded Chromium 3 pass / 1 fail before later website fix), website zoom diff ' + zoomSha + ' (30992 bytes; 320x256 / 400% fixture clientWidth=scrollWidth=320), and public-frame focus diff ' + focusSha + ' (9075 bytes; disposable three-engine focus fixture 12/12). All artifacts are transfer-verified but remain unapplied to the host.',
  'Use the latest QA packets: functional CONTINUE-002 closes F-001 only on the disposable candidate (focused shell 4 files / 49 tests, Connect spot 3 passed / 79 skipped, honesty Chromium 2/2; privacy units only); accessibility CONTINUE-001 says the route live region is semantically correct across three engines and classifies remaining official Playwright failures as harness/oracle debt. Reconcile these without converting disposable, fixture, source, or unit evidence into host or release evidence.',
  'Return a candidate-level decision for every artifact: accepted-for-host-apply, blocked, or needs-retest. Give the smallest exact host-apply order and required post-apply gates, including combined shell honesty/privacy units, the original unweakened route assertions, three-engine public-route/accessibility probes, full applicable test suite, WSS-connected verification where claims depend on it, and deployment/rollback evidence. The host is still NO-SHIP and must remain so unless those gates are independently green.',
  'Server-awareness is mandatory: SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect backs off/resumes; auth-fatal WS 4003 stops retry; rooms JOIN/INVITE/CREATE/PROP/ACCESS are server-backed only where proven; media is Cadence/MEDIA, not an invented CAP. SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime claims are unavailable or unknown. No Codex handoff unless a client-observed server contract is proven; none is proven by these packets.',
  'Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
  'END ONYX GROKBOT CONTINUATION ' + continuationId,
].join('\n');

try {
  save();
  await withCredentialEnv(credential.accessToken, async () => {
    const backend = await openBackend({ gateway: true });
    const records = await backend.list();
    const matches = records.filter(record => record.name === botName && !record.isGroup);
    fail(matches.length === 1, 'BOT_IDENTITY');
    const result = await backend.send(botName, prompt, { clientNonce: digest(continuationId) });
    receipt.status = 'dispatched';
    receipt.remoteResultKeys = result?.result && typeof result.result === 'object' ? Object.keys(result.result).sort() : [];
  });
  receipt.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify({ status: receipt.status, taskId, continuationId, receipt: receiptPath }));
} catch (error) {
  receipt.status = 'incomplete';
  receipt.error = { name: error?.name ?? 'Error', code: String(error?.message ?? 'UNKNOWN').slice(0, 120) };
  receipt.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify({ status: receipt.status, taskId, continuationId, receipt: receiptPath }));
  process.exitCode = 1;
}
