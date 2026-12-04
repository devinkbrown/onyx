// One idempotent refresh of the read-only Onyx Server capability map.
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
const taskId = 'UI-SERVER-FEATURES-001';
const continuationId = taskId + '-CONTINUE-002';
const botName = 'Onyx UI - Server Feature Map';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'serverFeatures',
  clientBaseSha: clientBaseSha, serverHeadSha,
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
  'Refresh the read-only Onyx Server capability map against the current local source checkout /home/kain/onyx-server at exact HEAD ' + serverHeadSha + ', compared with client base ' + clientBaseSha + '. Never edit either checkout, restart services, deploy, push, open a PR, or touch Legal. If that source is unavailable in your isolated workspace, use the closest vendored source only as a fallback and clearly mark the SHA mismatch.',
  'Revalidate each UI-relevant claim with exact server file:line plus an applicable test, metric, or reproducible command: reusable sessions and SESSION TOKEN/MTOKEN/SESSION RESUME/SESSION LIST; session-sync/autojoin and migration; Mooring mesh links/peer/quorum/partition behavior; MESSAGE_V2/Event Spine relay, ACK, replay, retention, and durability; CAP LIST and identity/crypto; rooms/JOIN/INVITE/CREATE/PROP/ACCESS; Cadence calls/media; reconnect and auth-fatal 4003; shutdown and failure states. Distinguish source/test evidence from live runtime/deployment evidence.',
  'Return a UI consumption matrix for website, shell, trust, content, calls, recovery, QA, and release: proven server-backed, client-only, unavailable, and unknown. Explicitly reject claims that are not proven, including SESSION DROP/revoke-others if absent, crash-durable exact-once chat if absent, a named MESSAGE_V2 CAP if absent, mesh partition UI telemetry if absent, ungated passkeys, and live cross-node MTOKEN behavior without runtime proof. State which UI states and copy should be designed now, what must remain disclosed, and whether any bounded ONYX-SERVER-* Codex candidate is justified by a proven client-observed contract.',
  'Publish the refreshed concise matrix to the Onyx UI - Server Feature Research group if available so website, shell, trust, release, and QA consume the current source truth. Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
