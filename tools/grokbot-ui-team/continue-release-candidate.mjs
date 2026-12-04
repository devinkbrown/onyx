// One idempotent launch-verification refresh for the current Grokbot UI candidate.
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
const taskId = 'UI-RELEASE-001';
const continuationId = taskId + '-CONTINUE-002';
const botName = 'Onyx UI - Launch Verification';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'release', baseSha,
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
  'Act as independent Launch Verification. Do not edit source, deploy, push, touch Legal, /home/kain/onyx-server, dependencies, or the canonical client.',
  'Refresh the candidate-bound release matrix at exact client base ' + baseSha + ' using the latest Grokbot packets. Accepted-for-host-apply artifacts: visual foundation d794b08a…, shell honesty 39b4e6bc…, shell privacy d98f19e1…, website zoom 9eff5157…, public-frame focus a33adaa6…, and Cadence screen-share honesty b1322c6736541c30b66832e6b7d6658cbe2244e6353a1628a3924b8feb5a0793 (3421 bytes; 143/143 focused checks). Website route/terminus f04512ce… remains needs-retest; the Website writer has an in-flight CONTINUE-014 harness investigation with no final packet yet.',
  'Do a read-only release-gate audit, not an implementation. Identify the exact candidate composition, patch/hash/apply-check evidence, unit/fixture/disposable-browser evidence, missing host re-test evidence, full typecheck/lint/test/build evidence, original three-engine route/a11y gates, privacy/AppShell and device/WSS gates, production artifact/rollback/deployment evidence, and any stale oracles. Preserve strong assertions and do not authorize host apply, release, deploy, or push.',
  'Use server-aware labels: public metadata/pre-connect client-only; JOIN/INVITE/CREATE/PROP/ACCESS server-backed only where proven; SESSION LIST read-only; reclaim account auth + SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 auth-fatal stop; Cadence MEDIA map-proven and `/status` voice-only; `onyx/media` CAP, SESSION DROP/revoke-others, mesh UI telemetry, crash-durable MESSAGE_V2, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff unless a source-backed client-observed contract is proven.',
  'Return a precise NO-SHIP or conditional-gate decision, exact next commands/order, and what evidence would change it. Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
