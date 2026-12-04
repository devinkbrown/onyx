// One idempotent browser-QA retest for the public website candidate.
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
const continuationId = taskId + '-CONTINUE-008';
const botName = 'Onyx QA - Browser Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const candidateSha = 'f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef';
const candidateBytes = 12358;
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaBrowser', baseSha, candidateSha, candidateBytes,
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
  'Act as independent Browser QA. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or canonical source. Work in a clean disposable tree only.',
  'Verify the exact public website candidate at clean base ' + baseSha + ': decoded bytes ' + candidateBytes + ', SHA-256 ' + candidateSha + ', transfer-verified at /workspace/ui-web-010-transfer/UI-WEB-001-CONTINUE-010.combined.patch. If absent or mismatched, stop and report the exact artifact problem; do not recreate or substitute it.',
  'The Website writer reproduced the original focused Chromium suite at 4 passed / 4 failed: kicker 320x256/400%, query/hash non-announce, focus/title, and terminus keyboard/overflow passed; settled live region, back/forward, install/unknown, and terminus metadata restore failed. DOM probes later showed expected About, Route not found, and download href despite locator/URL polling returning empty, so this candidate needs a stronger navigation-aware harness check.',
  'Apply only the candidate in a disposable tree. Re-run the original focused public-route lifecycle/announcer and route-terminus journeys using navigation-aware sequencing: wait for the clicked route URL after the click, then perform one-shot in-page DOM/ARIA/title/href assertions. Preserve the exact expected strings (About, Home, Download, Route not found), route URLs, and known-route title values. Do not add arbitrary sleeps, inflate timeouts, delete assertions, replace product checks with document.querySelector-only checks, or modify product code. Capture both the original harness result and the navigation-aware result.',
  'Run Chromium first; run Firefox and WebKit if the focused harness is cheap and stable. Record per-engine pass/fail/skip counts, exact failed assertions, route URL/title, route-announcer role/aria-live/aria-atomic/textContent/innerText, focus target, href, console/page errors, and artifact paths. Classify the candidate accepted-for-host-apply, needs-retest, or blocked. A green result requires the same semantic assertions, not merely DOM snapshots. No live WSS, device, deployment, rollback, or production claim.',
  'Use the server map for honest boundaries: public metadata/pre-connect is client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS server-backed only where proven; SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 auth-fatal stop; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff unless a source-backed client-observed server contract is proven.',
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
