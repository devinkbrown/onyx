// One idempotent fallback for UI-SHELL-001 when its nested implementation
// agent cannot be launched. The existing Grokbot bot remains the only UI
// worker; this script does not edit product or server files.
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
const sequence = process.argv[2] ?? '001';
if (!/^\d{3}$/.test(sequence)) throw new Error('CONTINUATION_SEQUENCE');
const taskId = 'UI-SHELL-001';
const continuationId = `${taskId}-CONTINUE-${sequence}`;
const botName = 'Onyx UI - Connected Shell';
validateManifest(team);

const fail = (condition, code) => { if (!condition) throw new Error(code); };
const digest = value => createHash('sha256').update(value).digest('hex');
const receiptPath = path.join(receiptRoot, `${continuationId}.json`);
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'shell',
  baseSha: '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc',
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

const transferPrompt = [
  `ONYX GROKBOT CONTINUATION ${continuationId}`,
  `Original task: ${taskId}`,
  `Organization: ${team.teamId}`,
  'Stop further implementation for now. This is a transfer-only request for the already completed sessions-honesty slice; do not launch agents, rework the slice, or start another UI slice.',
  'The host cannot read attachments or file:// paths. Send the complete existing UI-SHELL-001-slice.diff as four lossless inline base64 message bodies, parts 1/4 through 4/4, each with the same SHA-256 39b4e6bc116c28feedad52dd26c897901b600f26fc5d0ef5d549cfe362003c5b and exact part ordering. Do not attach parts and do not send empty message bodies.',
  'After the four parts, send a short packet stating the base SHA, the 23 passed Vitest tests, and that the server map was used. Do not edit /home/kain/onyx-server, deploy, push, or open a PR.',
  `END ONYX GROKBOT CONTINUATION ${continuationId}`,
].join('\n');

const prompt = sequence === '001' ? [
  `ONYX GROKBOT CONTINUATION ${continuationId}`,
  `Original task: ${taskId}`,
  `Organization: ${team.teamId}`,
  'The nested cloud implementation agent is unavailable because Grokbot reports usage exhausted. Do not launch another nested agent and do not wait for On-demand usage.',
  'Proceed directly in your isolated Grokbot workspace against the public client at exact base SHA 177342f2 if the checkout is needed. Complete one bounded connected-shell slice now, or return one concrete blocker with evidence.',
  'Use the UI-SERVER-FEATURES-001 map: model only account-authenticated SESSION TOKEN/MTOKEN + SESSION RESUME and ordinary backoff/recovery. Do not add SESSION DROP, revoke-other-devices, mesh-partition telemetry, crash-durable delivery, or unsupported capabilities.',
  'Write only the declared shell paths: src/shell, src/app, tests/e2e/app-shell. Never edit the server, client kernels, dependencies, deployment, GitHub, or Legal workspace.',
  'Return Scope, Changes, Evidence, Server contract, Risks, and Next steps. If changes exist, make them transferable with a complete diff or lossless numbered message-body chunks of at most 8000 bytes; do not rely on file:// attachments.',
  `END ONYX GROKBOT CONTINUATION ${continuationId}`,
].join('\n') : transferPrompt;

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
