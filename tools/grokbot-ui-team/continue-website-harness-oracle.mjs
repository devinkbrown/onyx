// One idempotent website-writer investigation for route-test harness debt.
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
const continuationId = taskId + '-CONTINUE-014';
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
  'You are the sole website writer. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or the canonical candidate. Work only in a clean disposable tree and return an optional patch for the declared website paths.',
  'Start from clean client base ' + baseSha + ' and verify/apply the already transfer-verified website candidate patch ' + candidateSha + ' (12358 decoded bytes) if available at /workspace/ui-web-010-transfer/UI-WEB-001-CONTINUE-010.combined.patch. The prior disposable evidence: DOM/ARIA route probes pass across Chromium/Firefox/WebKit; official Chromium public-route lifecycle e2e was 2 passed / 3 failed because locator text/evaluate and URL/title observations went empty even while document.querySelector/textContent/innerText and isolated navigation were correct.',
  'Investigate the remaining failures rigorously. Reproduce with the original assertions first, capture page lifecycle, route state, DOM textContent/innerText, ARIA snapshot/attributes, URL, title, console/page errors, and server fallback behavior. Determine whether the defect is product, Vite preview/SPA fallback, route materializer, or a Playwright oracle. Do not add sleeps, weaken route/title/accessibility assertions, hide failures, or replace semantic checks with vacuous checks.',
  'If and only if the evidence proves a test-harness or route-materialization defect in website-owned paths, make the smallest disposable patch that preserves strong semantic assertions; otherwise return no patch and a precise handoff. Include exact paths, diff SHA/bytes if a patch exists, original vs patched per-browser counts, and whether the patch is accepted-for-host-apply or needs further retest. Do not claim production, WSS, deployment, or server behavior.',
  'Use the server map in all copy/design decisions: public metadata/pre-connect is client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS is server-backed only when proven; SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect is backoff/resume; auth-fatal 4003, mesh UI partition telemetry, SESSION DROP/revoke-others, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, and live WSS remain unavailable or unknown. No Codex handoff unless a source-backed client-observed server contract is proven.',
  'Return Scope, Changes, Evidence, Server contract, Risks, and Next steps, ending with the exact task marker. If a patch is produced, send it in the established lossless inline transfer format and state explicitly that it is not applied to /home/kain/onyx.',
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
