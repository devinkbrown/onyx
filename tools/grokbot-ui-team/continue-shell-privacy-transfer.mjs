// One idempotent transfer-only request for the shell privacy patch.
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
const continuationId = taskId + '-CONTINUE-005-TRANSFER-001';
const botName = 'Onyx UI - Connected Shell';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const diffSha = 'd98f19e112e22a6e3ff8604997a1b1f36c9dbf1457d004b4d28993e28590328a';
const decodedBytes = 12569;
const totalB64 = 16760;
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'shell', baseSha, diffSha,
  decodedBytes, totalB64, authenticationSource: 'existing local Grokbot/Cursor session',
  status: 'attempting', startedAt: new Date().toISOString() };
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
  'Transfer-only request for the completed shell privacy patch. Do not implement, rework, promote, attach files, wait for the Mac host, or touch server/kernel/dependencies/deployment/GitHub/Legal.',
  'Send one exact unified diff from base ' + baseSha + ' containing only src/shell/MessageView.tsx, src/shell/MessageView.test.ts, and src/shell/home/homeController.ts. Preserve the exact 12569 decoded bytes and sha256 ' + diffSha + '; total base64 is ' + totalB64 + ' bytes. Include no untracked files.',
  'Send the base64 payload inline in numbered message-body parts with exact headers UI-SHELL-001-PRIVACY-B64 part=n/N total_b64=' + totalB64 + ' decoded=' + decodedBytes + ' sha256=' + diffSha + ' followed by the payload, keeping each part comfortably below 7000 ASCII characters. Do not attach files, use file:// paths, paraphrase, or send empty bodies. After all parts, send a concise evidence packet and the on-box patch path. State that the patch is not applied to /home/kain/onyx.',
  'The design is fail-closed client privacy: relayed MESSAGE_V2 / +onyx/e2ee bodies are ciphertext unless the client boundary proves plaintext. SESSION LIST is read-only; reclaim TOKEN/MTOKEN/RESUME is source-backed but runtime-specific; crash-durable exact-once chat, named MESSAGE_V2 CAP, live WSS, mesh UI partition telemetry, SESSION DROP/revoke-others remain unavailable or unknown. No Codex handoff.',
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
