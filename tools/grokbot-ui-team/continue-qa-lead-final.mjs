// One idempotent final QA-lead decision after the completed visual composition and browser watchdog.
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
const continuationId = taskId + '-CONTINUE-008';
const botName = 'Onyx QA - Test Lead';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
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
    'SAND_HOST_GATEWAY_TOKEN', 'SAND_GATEWAY_TOKEN', 'GROK_BOT_GATEWAY_HEADERS', 'SAND_CLIENT_VERSION'];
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
  'Act as independent QA lead. Do not edit source, deploy, push, touch Legal, /home/kain/onyx-server, dependencies, or the canonical client. This is evidence-only adjudication.',
  'Use exact client base ' + baseSha + '. Retain prior accepted-for-host-apply packets: shell honesty 39b4e6bc…, shell privacy d98f19e1…, visual foundation d794b08a…, website zoom 9eff5157…, public-frame focus a33adaa6…, and Cadence screen-share honesty b1322c6736541c30b66832e6b7d6658cbe2244e6353a1628a3924b8feb5a0793. All are unapplied to the host and disposable-only evidence.',
  'Consume Visual CONTINUE-005 as final: exact C003 target/mineral → ZOOM → focus order; 45/665 Vitest, TypeScript pass, ≥44px boxes across Chromium/Firefox/WebKit and 1280x800/390x844/390x320/400% zoom, 6/6 fixtures, SPA 18 pass / 0 fail / 6 policy skips, landing overflow/focus green ×3, outline solid 3px under forced colors. Classify the composed visual stack accepted-for-host-apply but not production proof.',
  'Consume Browser CONTINUE-009-WATCHDOG: exact website candidate f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef / 12358 bytes matched; original Chromium 4 pass / 4 fail and navigation-aware 3 pass / 5 fail; preview server ELIFECYCLE, no Firefox/WebKit, no final CONTINUE-008 packet; candidate needs-retest. Keep Website CONTINUE-016 diagnosis-only and needs-retest.',
  'Classify every current artifact accepted-for-host-apply, needs-retest, blocked, pending, or unknown. State the exact clean-base apply order, README ownership/overlap strategy, and post-apply gates: git apply --check, full pnpm site:check, three-engine Playwright on the applied composition, public-route lifecycle/terminus, landing overflow/focus, shell honesty/privacy, connected WSS/device/media only where claims depend, package/deploy/rollback. Do not certify a host or production release from disposable evidence.',
  'Sequence the next Grokbot-only UI/QA slice. Prefer the smallest health-checked website retest to clear the preview crash and preserve semantic assertions; do not launch a second Website writer while the path owner is unchanged. No Codex unless a source-backed client-observed server contract is actually proven.',
  'Use server-aware truth: public/pre-connect client-only; JOIN/INVITE/CREATE/PROP/ACCESS server-backed where proven; SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 auth-fatal stop; Cadence MEDIA map-proven and /status voice-only; onyx/media CAP, SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown.',
  'Return Scope, Changes (none), Evidence, Decision matrix, Exact apply order, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
