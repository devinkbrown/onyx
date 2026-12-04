// Send a single, idempotent continuation to an already-dispatched Onyx bot.
// This is for recovery from a concrete remote-workspace stall, not fan-out.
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
const taskId = process.argv[2] ?? 'UI-WEB-001';
const sequence = process.argv[3] ?? '001';
if (!/^\d{3}$/.test(sequence)) throw new Error('CONTINUATION_SEQUENCE');
const continuationId = `${taskId}-CONTINUE-${sequence}`;
const task = {
  id: 'UI-WEB-001',
  bot: 'website',
  name: 'Onyx UI - Public Website',
  baseSha: '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc',
};
if (taskId !== task.id) throw new Error('CONTINUATION_TASK');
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: task.bot, baseSha: task.baseSha,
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
  `ONYX GROKBOT CONTINUATION ${continuationId}`,
  `Original task: ${task.id}`,
  `Organization: ${team.teamId}`,
  `Client base SHA: ${task.baseSha}`,
  'The prior run is stalled repeatedly waiting for a local Mac/cloud workspace mount.',
  'Proceed in your isolated Grokbot workspace without waiting for that mount.',
  'Use the public read-only source origin https://github.com/devinkbrown/onyx.git at the exact base SHA above if a checkout is required. Do not push, open a PR, deploy, or alter any external state.',
  'Work only in the declared Public Website paths from the original task. Do not touch Legal, the server checkout, client protocol/store/E2EE/media kernels, dependencies, or deployment output.',
  'Finish the route and metadata authority slice now. If it is blocked, return one concrete blocker with evidence. Do not launch another nested cloud agent or send another progress-only message.',
  'Make the completed slice transferable: if a shared Onyx host checkout is available, promote the Grokbot changes there; otherwise include a complete unified diff plus the full contents of every new file in the packet. Do not push or open a PR.',
  'The host cannot read remote file:// attachments. Therefore put the complete unified diff inline in the message body inside a diff code fence, followed by any new-file contents that are not represented in the diff; do not attach files instead.',
  'If one inline body would exceed the channel limit, read the exact unified diff from the isolated workspace and send it as numbered message-body chunks of at most 8000 bytes each, with a total count and SHA-256 in every chunk header. Use no attachments, no truncation, and no paraphrase; end each chunk with its exact byte range so the host can reconstruct it.',
  'Retry the Grokbot host bridge CopyFromBox/Shell promotion exactly once now that the machine may have reconnected; verify the destination SHA-256 if it succeeds. Do not keep retrying indefinitely and do not push.',
  'Return a complete packet with Scope, Changes, Evidence, Server contract, Risks, and Next steps. Include exact file:line or reproducible test/browser evidence.',
  `END ONYX GROKBOT CONTINUATION ${continuationId}`,
].join('\n');

try {
  save();
  await withCredentialEnv(credential.accessToken, async () => {
    const backend = await openBackend({ gateway: true });
    const records = await backend.list();
    const matches = records.filter(record => record.name === task.name && !record.isGroup);
    fail(matches.length === 1, 'BOT_IDENTITY');
    const result = await backend.send(matches[0].name, prompt, { clientNonce: digest(continuationId) });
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
  console.log(JSON.stringify({ status: receipt.status, taskId, continuationId, receipt: receiptPath,
    recovery: receipt.status === 'attempting' ? 'verify-before-retry' : 'inspect-receipt' }));
  process.exitCode = 1;
}
