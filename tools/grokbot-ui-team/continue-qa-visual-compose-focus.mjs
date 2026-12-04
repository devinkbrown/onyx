// One idempotent final visual composition retest for target, zoom, and focus fixes.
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
const taskId = 'UI-QA-VISUAL-001';
const continuationId = taskId + '-CONTINUE-005';
const botName = 'Onyx QA - Visual Regression Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const targetSha = 'a0cb0e3e9ff29ec9273aefcb4566ec3468843174a017769154cd251e8a297000';
const zoomSha = '9eff5157fb51a50f888c5fb347f62fe5afdfe53281137565da7957dfecbfe403';
const focusSha = 'a33adaa6395952fe11d95bdf2151efab8d4a384b13e933636bf4e04d1d87f4f9';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaVisual', baseSha, targetSha, zoomSha, focusSha,
  authenticationSource: 'existing local Grokbot/Cursor session', status: 'attempting', startedAt: new Date().toISOString() };
const save = () => atomicWriteJson(receiptPath, receipt);

function withCredentialEnv(accessToken, fn) {
  const names = ['CURSOR_ACCESS_TOKEN', 'GROK_BOT_ACCESS_TOKEN', 'SAND_ACCESS_TOKEN',
    'GROK_BOT_GATEWAY_URL', 'GROK_BOT_GATEWAY_TOKEN', 'SAND_HOST_GATEWAY_URL',
    'SAND_HOST_GATEWAY_TOKEN', 'SAND_GATEWAY_TOKEN', 'GROK_BOT_GATEWAY_HEADERS', 'SAND_CLIENT_VERSION'];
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
  'Act as independent Visual QA. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or canonical source. Work in a clean disposable tree only.',
  'Compose the exact candidates on clean base ' + baseSha + '.',
  'Compose order: Visual C003 target/mineral patch sha256 ' + targetSha + ' (39241 bytes), accepted website zoom/reflow patch sha256 ' + zoomSha + ' (30992 bytes), then accepted public-frame focus patch sha256 ' + focusSha + ' (9075 bytes). Verify every identity and apply order in disposable space; locate the transfer copies in the isolated workspace and stop on any mismatch. The zoom patch owns the public-route README hunk. Do not recreate any missing patch.',
  'Retest the full composed candidate across Chromium, Firefox, and WebKit when installed: Vitest/typecheck, actual 44px target boxes at 1280x800/390x844/390x320/400% zoom, landing/product-preview overflow and 320px reflow, focus visibility/return after menu and Escape including forced colors, reduced motion, contrast, responsive navigation, and console/page errors. Preserve original assertions; do not hide overflow, soften focus checks, or treat screenshots/fixtures alone as green.',
  'Report exact identities, apply order, per-suite and per-engine pass/fail/skip counts, bounding-box minima, clientWidth/scrollWidth and overflow contributors, computed outline evidence, and artifact paths. Classify the composed candidate accepted-for-host-apply, blocked, or needs-retest. Disposable evidence is not connected WSS, device/media, deployment, rollback, or production evidence.',
  'Use the server map only for truthful UI boundaries: public/pre-connect client-only; SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; auth-fatal WS 4003 stops; rooms JOIN/INVITE/CREATE/PROP/ACCESS only where proven; Cadence MEDIA map-proven and /status voice-only; onyx/media CAP, SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff.',
  'Return Scope, Changes (QA-only disposable), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
