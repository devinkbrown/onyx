// One idempotent narrow diagnostic for the unresolved public-route failures.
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
const continuationId = taskId + '-CONTINUE-013';
const botName = 'Onyx UI - Public Website';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const candidateSha = 'f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'website', baseSha, candidateSha,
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
  'Work as the sole Grokbot public-website writer. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deployment, GitHub, or external services unless the diagnostic proves a minimal owned-path product fix.',
  'Use disposable client base ' + baseSha + ' with the transfer-verified CONTINUE-010 candidate patch sha256 ' + candidateSha + ' (12358 decoded bytes) at /workspace/ui-web-010-transfer/UI-WEB-001-CONTINUE-010.combined.patch. Do not apply to the host.',
  'The exact Chromium run completed at 4 pass / 4 fail after about 588s. Failures: settled About navigation teardown; back/forward live-region evaluate stall; injected unknown path has empty Route not found text; terminus Back to home has empty document.title. Isolated DOM/raw-click probes looked healthy, so prove whether each failure is harness/actionability, timing, hydration, or an owned route/metadata defect.',
  'Run only one focused Playwright test at a time for failures 2-4, with existing dependencies/browsers and traces or debug logs. Do not launch the full cross-browser suite. You may use page.evaluate for diagnosis of markLiveRegion/announcer attributes, but never weaken the assertions or convert a diagnostic observation into a pass. Check whether the test helper itself waits on a hidden live region or causes a remount, and whether the title is empty because navigation is a no-op, hydration, or test teardown. Preserve all route, metadata, announcer, focus, keyboard, and 320px overflow assertions.',
  'Only if a single owned-path root cause is proven, implement the smallest complete fix in the declared website paths and return an exact lossless patch plus focused evidence. If the defect is harness-only or remains ambiguous, make no code changes and return a bounded diagnosis with artifacts and the smallest next action.',
  'Use UI-SERVER-FEATURES-001 for claims: public metadata/pre-connect is client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS is server-backed; SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect client-only; 4003, mesh partition telemetry, SESSION DROP/revoke-others, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, and live WSS unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
  'Return Scope, Changes, Evidence, Server contract, Risks, and Next steps, including exact per-test outcomes and artifact paths. No release/deployment claim. End with the exact task marker.',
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
