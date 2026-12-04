// One idempotent visual QA retest for the server-aware UI candidate.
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
const continuationId = taskId + '-CONTINUE-002';
const botName = 'Onyx QA - Visual Regression Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const visualSha = 'd794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c';
const zoomSha = '9eff5157fb51a50f888c5fb347f62fe5afdfe53281137565da7957dfecbfe403';
const focusSha = 'a33adaa6395952fe11d95bdf2151efab8d4a384b13e933636bf4e04d1d87f4f9';
const websiteSha = 'f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaVisual', baseSha,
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
  'Act as independent visual QA. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or the canonical candidate. Work in a clean disposable tree only and report evidence.',
  'Test exact client base ' + baseSha + ' with the transfer-verified visual foundation diff ' + visualSha + ', zoom/reflow diff ' + zoomSha + ', public-frame focus diff ' + focusSha + ', and website route candidate ' + websiteSha + ' where their paths do not overlap. Verify each artifact identity before applying. The earlier visual run reported 42 files / 648 unit tests and bounded Chromium 3 pass / 1 fail due a high-zoom product-preview overflow; later zoom/focus candidates reported 320x256 / 400% no-overflow and three-engine focus fixture 12/12, but all remain unapplied to the host.',
  'Run bounded visual gates across Chromium/Firefox/WebKit if installed: landing and public routes, 320x256 and 400% text zoom, no horizontal overflow, focus outline/return after menu and Escape, reduced motion, forced colors, contrast, responsive navigation, and any candidate-specific visual unit tests. Capture screenshots/metrics and exact per-engine pass/fail/skip counts. Distinguish fixture, unit, disposable preview-browser, connected WSS, and deployment evidence. Do not paper over overflow or weaken assertions.',
  'If an artifact fails, identify the smallest owning website/visual lane and exact reproduction; do not edit source. State whether each artifact is accepted-for-host-apply, blocked, or needs-retest. No production or deploy claim.',
  'Use the server map for any server-facing visual copy: public metadata/pre-connect is client-only; JOIN/INVITE/CREATE/PROP/ACCESS are server-backed only where proven; SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backs off/resumes; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime remain unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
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
