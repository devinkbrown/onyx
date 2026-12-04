// One idempotent QA retest for the Visual 44px target candidate.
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
const continuationId = taskId + '-CONTINUE-003';
const botName = 'Onyx QA - Visual Regression Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const patchSha = 'a0cb0e3e9ff29ec9273aefcb4566ec3468843174a017769154cd251e8a297000';
const patchBytes = 39241;
const attachment = 'file:///home/box/sand-data/agents/91a43553-7f02-400b-b050-89ccd9a68c4b/attachments/a0cb0e3e9ff29ec9273aefcb4566ec3468843174a017769154cd251e8a297000.diff';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaVisual', baseSha, patchSha, patchBytes,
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
  'Act as independent Visual QA. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or any canonical source. Work in a clean disposable tree only.',
  'Verify the exact Visual writer candidate against clean client base ' + baseSha + '. The candidate is the combined mineral-night visual foundation plus normal-density 44px primitive target patch: decoded bytes ' + patchBytes + ', SHA-256 ' + patchSha + ', delivered as attachment ' + attachment + ' (file name on the attachment: onyx-visual-c003-CONTINUE-003.diff). If the attachment is absent, unreadable, or mismatched, stop and report that exact artifact problem; do not recreate or substitute a patch.',
  'Apply only this patch in a disposable tree. Run the relevant Vitest and strict TypeScript checks, then bounded browser/DOM visual checks across Chromium, Firefox, and WebKit when installed at 1280x800, 390x844, short 390x320, and 400% zoom. Measure actual bounding boxes for buttons, icon buttons, modal/sheet/toast close controls, tabs, and representative shell callers. Check no new document horizontal overflow, focus visibility/return, forced-colors, reduced motion, contrast, and responsive behavior. Keep compact/inline semantics where they are intentional; do not hide overlap or weaken assertions.',
  'Report exact patch identity, per-suite counts, per-engine pass/fail/skip counts, bounding-box minima, overflow results, console/page errors, and artifact paths. Classify accepted-for-host-apply, blocked, or needs-retest. Do not claim WSS, device permission, server media, deployment, or production evidence from this disposable visual run.',
  'Use the server map only for truthful UI boundaries: SESSION LIST is read-only; reclaim uses account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backs off/resumes; auth-fatal WS 4003 stops; rooms JOIN/INVITE/CREATE/PROP/ACCESS only where proven; Cadence MEDIA is map-proven and /status is voice-only; onyx/media CAP, SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, ungated passkeys, live WSS, and cross-node runtime remain unavailable or unknown. No Codex handoff unless a source-backed client-observed server contract is proven.',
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
