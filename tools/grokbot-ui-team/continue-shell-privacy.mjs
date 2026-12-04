// One idempotent Grokbot-owned shell privacy slice.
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
const taskId = 'UI-SHELL-001';
const continuationId = taskId + '-CONTINUE-005';
const botName = 'Onyx UI - Connected Shell';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'shell', baseSha,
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
  'Work as the sole Grokbot writer for one bounded shell privacy slice from a clean disposable client base ' + baseSha + '. Do not edit /home/kain/onyx, /home/kain/onyx-server, dependencies, deployment, GitHub, or Legal.',
  'The read-only trust audit found a high-severity client defect: encrypted wire text can escape through secondary MessageView previews even though the primary body is locked. Reproduce against the exact base first. Implement the smallest complete fail-closed fix only in shell-owned paths src/shell and tests/e2e/app-shell (tests may also be placed beside the touched shell units). Route every plaintext ?? text preview through hasEncryptedMessageBoundary plus the existing locked placeholder/dmListPreviewText behavior, covering readableMessageText, reviewed context trail, since-digest, review-history persistence, and topic-card preview. Align the primary MsgBody gate with hasEncryptedMessageBoundary rather than msg.encrypted alone, including a legacy-envelope regression. Do not merely redact one render path: prove no ONYXDM1/ONYXROOM1 ciphertext reaches these secondary previews or durable review-history state.',
  'Add focused tests mirroring the existing MessageView encrypted-label coverage for each sink and legacy envelope. Preserve normal plaintext rendering, accessibility labels, selection, reply context, topic navigation, and E2EE fail-closed behavior. Do not change cryptographic primitives, IndexedDB schemas, protocol/store code, or unrelated attachment-copy work in this slice. If the finding cannot be reproduced at the exact base, return an evidence packet without inventing a patch.',
  'Use UI-SERVER-FEATURES-001 while designing: server-relayed MESSAGE_V2/Event Spine content and +onyx/e2ee/onyx/e2ee bodies must be treated as ciphertext unless the client boundary proves plaintext; crash-durable exact-once chat, named MESSAGE_V2 CAP, live WSS behavior, and mesh UI partition telemetry are unavailable or unknown. SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync are source-backed but runtime-specific; SESSION LIST is read-only; ordinary reconnect is client-only; auth-fatal 4003 and SESSION DROP/revoke-others remain unknown or unavailable. This is client privacy work, so no Codex handoff unless a new client-observed server contract is proven.',
  'Run focused shell unit tests and relevant existing E2E checks using already-installed dependencies only. Return Scope, Changes, Evidence, Server contract, Risks, and Next steps, with exact source/test evidence, candidate SHA, changed paths, and a lossless patch identity including untracked files. End with the exact task marker.',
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
