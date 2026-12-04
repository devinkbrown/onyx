// One idempotent QA-lead re-adjudication after Cadence shell verification.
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
const continuationId = taskId + '-CONTINUE-006';
const botName = 'Onyx QA - Test Lead';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const cadenceSha = 'b1322c6736541c30b66832e6b7d6658cbe2244e6353a1628a3924b8feb5a0793';
const websiteSha = 'f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef';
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
  'Act as independent QA lead. Do not edit source, deploy, push, touch Legal, /home/kain/onyx-server, dependencies, or the canonical client.',
  'Re-adjudicate the current candidate at exact client base ' + baseSha + '. Add the new Connected Shell Cadence screen-share honesty patch sha256 ' + cadenceSha + ' (3421 bytes; shell/AppShell/CallJoin focused 27/27 unit tests; Browser QA combined 143/143 focused tests; no multi-engine CallsHub browser or WSS claim). It changes the CallsHub action note to say mic/camera/captions remain available and screen sharing is offered only when the browser can share a display; it does not invent permission distinctions. It is unapplied to the host.',
  'Retain prior classifications: shell honesty and shell privacy accepted-for-host-apply with disposable evidence; visual foundation, zoom, and public-frame focus accepted-for-host-apply; website route/terminus candidate sha ' + websiteSha + ' still needs-retest while Website investigates Playwright default-load/locator behavior; host remains NO-SHIP. Include content’s 58-row claim matrix, Performance’s 36.69 KiB gzip / 150 KiB landing budget evidence, and Safety’s fail-closed ciphertext-preview finding as evidence only, not host green.',
  'Classify every current artifact accepted-for-host-apply, blocked, or needs-retest. Give the exact apply order and required post-apply gates. Preserve strong route/a11y assertions; timeout changes or DOM probes are not automatic release evidence. Distinguish source, patch hash/apply-check, unit, fixture, disposable browser, connected WSS, device/media, deployment, and rollback evidence. No production or deploy authorization.',
  'Use the server map exactly: SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 auth-fatal stop; rooms JOIN/INVITE/CREATE/PROP/ACCESS only where proven; Cadence MEDIA is map-proven and `/status` is voice-only; `onyx/media` CAP, SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
  'Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
