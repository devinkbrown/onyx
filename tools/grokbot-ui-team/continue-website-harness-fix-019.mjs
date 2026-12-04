// One idempotent Website harness-only implementation attempt.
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
const taskId = 'UI-WEB-001';
const continuationId = taskId + '-CONTINUE-019';
const botName = 'Onyx UI - Public Website';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'website', baseSha, candidateSha, candidateBytes,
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
  'You are the sole Website writer. Work only in a clean disposable tree at client base ' + baseSha + ' plus the transfer-verified product candidate ' + candidateSha + ' (' + candidateBytes + ' bytes) at /workspace/ui-web-010-transfer/UI-WEB-001-CONTINUE-010.combined.patch. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or non-website paths.',
  'Implement the smallest harness-only fix in the authorized Website E2E files: tests/e2e/public-route, tests/e2e/route-terminus.spec.ts, tests/e2e/public-route-lifecycle-announcer.spec.ts, and related Website-owned Playwright helpers only. Do not change product route, a11y, metadata, or client kernel code unless a new source-backed product defect is proven.',
  'CONTINUE-018 found: health-checked preview stayed alive; every route mounted in 8–15s; focused keyboard/About probe passed with MOUNT_OK → waitForURL(/about/) → ASSERT_TEXT_OK("About"), title `About Onyx — rooms for your people`, and focus not on the announcer. Mouse and terminus probes still hang after waitForURL in bare page.evaluate/readSnap or 10s waitForFunction. Original suite remains 4 passed / 4 failed; nav-aware variant remains unproven. The issue is harness execution-context/actionability/slow lazy mount, not a proven product defect.',
  'Inspect the passing focus probe and current helpers. Replace only the failing post-navigation locator/page.evaluate oracle pattern with a reusable bounded helper that: confirms mount within 15s, waits for the expected route URL, performs one in-page semantic wait/assert without a bare evaluate that can hang, and emits a bounded diagnostic on failure. Preserve exact About, Home, Download, Route not found text, route URLs, known titles, query/hash non-announce, focus, keyboard, overflow, and role=status/aria-live=polite/aria-atomic=true expectations. Do not inflate the existing 90s timeout, add arbitrary sleeps, delete/soften assertions, use DOM snapshots alone as pass, or hide failures.',
  'Run the original focused Chromium files first with a health-checked preview. Only if Chromium is genuinely green on the same semantic assertions, run the focused public-route lifecycle/terminus tests in Firefox and WebKit when installed. Record before/after per-test and per-engine counts, mount/URL/title/ARIA evidence, focus target, console/page errors, preview PID/health/exit, and exact changed paths. Return a lossless patch with exact SHA-256/bytes only if the harness fix is genuinely green; otherwise return diagnosis-only and the smallest next owner. No host apply or production/deploy/WSS/device claim.',
  'Server-aware boundaries: public metadata/pre-connect client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS only where proven; SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 auth-fatal stop; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff unless a source-backed client-observed server contract is proven.',
  'Return Scope, Changes, Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
