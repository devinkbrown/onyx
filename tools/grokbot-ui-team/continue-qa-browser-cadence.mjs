// One idempotent browser-QA verification for the Cadence shell copy patch.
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
const taskId = 'UI-QA-BROWSER-001';
const continuationId = taskId + '-CONTINUE-007';
const botName = 'Onyx QA - Browser Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const patchSha = 'b1322c6736541c30b66832e6b7d6658cbe2244e6353a1628a3924b8feb5a0793';
const patchBytes = 3421;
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaBrowser', baseSha, patchSha,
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
  'Act as independent Browser QA. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or the canonical candidate. Work in a clean disposable tree only.',
  'Verify the Connected Shell Cadence screen-share honesty patch at `/workspace/onyx-launch/UI-SHELL-001-CONTINUE-006/patch.diff`, expected decoded bytes ' + patchBytes + ' and SHA-256 ' + patchSha + ', against clean client base ' + baseSha + '. If absent or mismatched, stop and report the exact missing artifact; do not substitute another patch.',
  'Apply only that patch in a disposable tree. Independently run the focused CallsHub/AppShell/CallJoin browser-adjacent and unit checks, and if the harness permits exercise the rendered CallsHub/VoiceBar state with mediaAvailable false and true. Verify that the old “sharing stay available” overclaim is absent, that screen sharing is disclosed conditionally/ honestly, that existing mic/camera/captions copy remains correct, that no permission distinctions were invented, and that keyboard/ARIA behavior is intact. Use DOM-visible text and computed state as evidence; no screenshot-only claim. Do not claim live WSS, device permission behavior, or server media semantics unless actually exercised.',
  'Report exact patch identity, candidate SHA, per-suite counts, browser engine/counts/skips, console/page errors, and any reproduction. Classify accepted-for-host-apply, blocked, or needs-retest. The patch is UI-only and remains unapplied to /home/kain/onyx.',
  'Use the server map: Cadence MEDIA path is proven at map level; `/status` is voice-only; `onyx/media` CAP is unavailable/unknown; SESSION LIST read-only; reclaim TOKEN/MTOKEN/RESUME with onyx/session-sync; ordinary backoff/resume; WS 4003 stop; SESSION DROP/revoke-others, mesh UI telemetry, crash-durable MESSAGE_V2, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
  'Return Scope, Changes (QA-only disposable), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
