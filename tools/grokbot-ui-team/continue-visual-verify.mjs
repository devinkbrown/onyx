// One idempotent verification request for the Grokbot-owned visual slice.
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
const taskId = 'UI-VISUAL-001';
const continuationId = `${taskId}-VERIFY-001`;
const botName = 'Onyx UI - Visual Foundation';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const diffSha = 'd794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c';
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (condition, code) => { if (!condition) throw new Error(code); };
validateManifest(team);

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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'visual', baseSha, diffSha,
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
  `Original task: ${taskId}`,
  `Organization: ${team.teamId}`,
  `The visual artifact is transfer-verified at base ${baseSha}, diff SHA ${diffSha}. In the same isolated Grokbot workspace, keep the mineral-night visual patch exactly as-is and run a focused verification pass; do not edit, reformat, regenerate, or apply a different patch.`,
  'Run the existing focused theme/styles/primitives/background tests that produced the reported 648 passing tests. Then, if already-installed dependencies and browsers support it, build a preview and run a bounded Chromium Playwright smoke over the existing public-route and app-shell specs that exercise the changed visual surfaces. Do not install dependencies, wait for a host mount, or write deployment output.',
  'Report exact commands, candidate/base/diff identity, pass/fail/skipped counts, browser/viewport details, console/page errors, and any residual Astra/ocean token split, overflow, contrast, reduced-motion, or responsive issue. Distinguish source/unit/browser evidence; do not convert Vitest into browser acceptance.',
  'Use the server map for honesty: sessions use TOKEN/MTOKEN/RESUME with session-sync; mesh UI partition telemetry is unavailable; MESSAGE_V2 is not crash-durable and has no named client CAP; Cadence MEDIA is real; unsupported claims stay unavailable/unknown. No server, kernel, dependency, deployment, GitHub, or Legal changes.',
  'Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
  `END ONYX GROKBOT CONTINUATION ${continuationId}`,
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
