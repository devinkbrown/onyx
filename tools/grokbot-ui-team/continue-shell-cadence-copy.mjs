// One idempotent shell-writer slice for a concrete Cadence copy defect.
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
const continuationId = taskId + '-CONTINUE-006';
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
  'You are the sole Connected Shell writer. Work only in a clean disposable tree based on client ' + baseSha + '; do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or external services. Do not touch src/lib/cadence-media, src/lib/irc, src/lib/store, src/lib/e2ee, or src/lib/vault kernels.',
  'Implement the smallest UI-only correction for the Cadence audit finding: CallsHub.tsx currently says sharing “stay available” even though VoiceBar fail-closes screen sharing without getDisplayMedia/mediaAvailable (source cited CallsHub.tsx:188-189 and voice.test.tsx:1359-1360). Inspect current source rather than trusting those line numbers. Replace only the overclaim with conditional/availability-honest copy or state presentation that matches the actual client boundary; preserve the existing behavior and accessibility. If the existing error object distinguishes permission denied, missing device, or in-use, improve CallJoin failure copy using that evidence; if it does not, do not invent distinctions and leave that part unchanged.',
  'Add or update focused shell/media-adjacent tests only within your declared paths. Verify strict TypeScript, Solid reactivity, existing CallJoin/VoiceBar semantics, and no regressions. Do not change wire keys, server protocol, E2EE, or media implementation. No `onyx/media` CAP claim, no mesh-health/partition claim, no SESSION DROP/revoke UI, and no server handoff unless source-backed client-observed evidence proves one (this task has none).',
  'Return an exact patch only if the disposable focused tests pass. Transfer it losslessly in the established inline format with decoded byte count and SHA-256; state that it is not applied to /home/kain/onyx. If no safe patch is justified, return no patch with the smallest follow-up. Include Scope, Changes, Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
  'Server labels: SESSION LIST read-only; reclaim account auth + SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 auth-fatal stop; rooms JOIN/INVITE/CREATE/PROP/ACCESS only where proven; Cadence MEDIA path proven at map level; `/status` voice-only; named `onyx/media` CAP, SESSION DROP/revoke-others, mesh UI telemetry, crash-durable MESSAGE_V2, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown.',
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
