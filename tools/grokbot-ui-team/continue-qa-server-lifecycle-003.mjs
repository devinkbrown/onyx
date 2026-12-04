// Bounded Grokbot QA design pass for server-facing UI lifecycle fixtures.
// Read-only, idempotent, and separate from product writers.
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
const taskId = 'UI-QA-FUNCTIONAL-001';
const continuationId = taskId + '-CONTINUE-004';
const botName = 'Onyx QA - Functional Tester';
const clientBaseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const serverHeadSha = '99974787cd96f86011ede9888e405526ddf5d424';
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
const receipt = {
  schemaVersion: 1,
  taskId,
  continuationId,
  bot: 'qaFunctional',
  clientBaseSha,
  serverHeadSha,
  authenticationSource: 'existing local Grokbot/Cursor session',
  status: 'attempting',
  startedAt: new Date().toISOString(),
};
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
  'You are the read-only Functional QA tester. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deployment, GitHub, or external services. Do not launch a nested agent or compete with the Website writer.',
  'Create a server-aware functional QA fixture and assertion audit for the current Onyx client redesign. Cover: public-to-connected boundary; Home/Rooms/Messages; SESSION LIST read-only; account-authenticated reclaim with SESSION TOKEN/MTOKEN/SESSION RESUME and onyx/session-sync autojoin gating; normal reconnect backoff/resume; WS 4003 auth-fatal stop; JOIN/INVITE/CREATE/PROP/ACCESS; Cadence MEDIA/device permission and /status voice-only; E2EE locked/readability states; and explicit unknown/unavailable recovery.',
  'For every fixture, map server-backed versus client-only versus unavailable versus unknown, the exact UI copy/state expected, the source/test or bounded runtime evidence required, the focused assertion and failure evidence, and the owner. Refuse SESSION DROP/revoke-others, mesh partition UI telemetry, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, live WSS/cross-node MTOKEN proof, and onyx/media CAP negotiation unless a fresh exact source/test/runtime packet proves them.',
  'Use client base SHA ' + clientBaseSha + ' and server HEAD ' + serverHeadSha + ' when reachable. If the isolated workspace cannot verify current server source/runtime, preserve the existing fallback map and mark the mismatch/runtime gap plainly. Do not convert source-only or roadmap evidence into a passing browser test. Do not modify tests in this pass; return proposed test cases and the smallest next QA owner.',
  'Return Scope, Changes, Evidence, Server contract, Risks, and Next steps, with a compact fixture matrix and an explicit Codex handoff decision. End with the exact marker ' + continuationId + '.',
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
