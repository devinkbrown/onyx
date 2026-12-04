// One idempotent QA-lead adjudication for the shell ciphertext-preview privacy slice.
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
const continuationId = taskId + '-CONTINUE-004';
const botName = 'Onyx QA - Test Lead';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const diffSha = 'd98f19e112e22a6e3ff8604997a1b1f36c9dbf1457d004b4d28993e28590328a';
const diffBytes = 12569;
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaLead', baseSha, diffSha,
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
  'Act as the independent QA lead. Do not edit source, deploy, push, apply to the host candidate, or touch Legal. Adjudicate the shell ciphertext-preview privacy candidate from base ' + baseSha + '.',
  'The candidate patch is /workspace/onyx-launch/UI-SHELL-001-CONTINUE-005.slice.diff with sha256 ' + diffSha + ' and exactly ' + diffBytes + ' decoded bytes. Transfer and apply-check were verified before this review. The disposable QA report is /workspace/onyx-browser-qa-001-continue-005-report.md.',
  'QA evidence: disposable identity matched the clean base plus patch; reverse dry-run was clean; focused Vitest ran 5 files / 101 passed / 0 failed, covering MessageView, MessageView.thread, PinnedMessages, HomeBriefingView, and Composer. The QA tester specifically reports that a browser harness for topic-card, since-digest, reviewed trail, review-history, and home recap was missing; live WSS dm-e2ee was unavailable and was not run. Treat units as units and browser/WSS gaps as gaps.',
  'Review the candidate boundaries: sealed ONYXDM1/ONYXROOM1 wire ciphertext must never surface in secondary or durable preview sinks; plaintext should remain available only when the client has a valid decrypt boundary; absent or malformed encrypted metadata must fail closed. Check that the patch is narrow, does not claim server guarantees, and does not weaken E2EE rendering.',
  'Classify the patch as accepted-for-host-apply, blocked, or needs-retest. If accepted, state the exact host apply order and required focused unit plus browser regression gates; do not authorize production release or silently convert unit evidence into browser proof. If blocked or needs-retest, give the smallest next disposable QA action.',
  'Keep the current server map explicit: server HEAD 99974787cd96f86011ede9888e405526ddf5d424 was not accessible to the Grokbot research lane; its fallback used vendored @06bb3500 and is SHA-mismatched. SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect backs off/resumes; auth-fatal WS 4003 stops retry; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable chat, named MESSAGE_V2 CAP, and ungated passkeys are unavailable or unknown. This privacy slice is client-only and contains no Codex handoff.',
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
