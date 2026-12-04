// One idempotent read-only accessibility review for the route-announcer evidence.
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
const taskId = 'UI-A11Y-001';
const continuationId = taskId + '-CONTINUE-001';
const botName = 'Onyx UI - Accessibility and Reflow';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'a11y', baseSha, candidateSha,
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
  'Perform an independent read-only Accessibility and Reflow review. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deployment, GitHub, or the disposable website candidate.',
  'Review clean client base ' + baseSha + ' plus the website candidate patch sha256 ' + candidateSha + ' (12358 decoded bytes) and the route trace report UI-WEB-001-CONTINUE-013. The trace found `[data-ui="route-announcer"]` with clipped visually-hidden CSS: DOM querySelector/textContent/innerText contained the expected About or Route not found text, while Playwright locator textContent/hasText sometimes timed out or returned empty; F2 locator.evaluate hung. F4 DOM title became `Onyx — good company. Great nights.` within about 100ms while Playwright still received empty.',
  'Audit the actual route-announcer implementation and its semantics: role/live region, aria-live, aria-atomic, hidden/clipping strategy, focus order, keyboard navigation, forced colors, reduced motion, and whether a real screen reader would receive route changes. Use a disposable browser only if necessary and existing tools only. Distinguish a browser automation visibility/actionability limitation from a genuine assistive-technology defect. Do not recommend changing assertions merely to make tests pass.',
  'If an owned accessibility defect is proven, provide exact file:line evidence and the smallest owner handoff to the website/a11y implementation lane. If not proven, specify a Playwright-safe diagnostic/test-helper approach that retains semantic assertions and a manual/screen-reader acceptance gate. Do not make a product patch or a Codex handoff.',
  'Use the server-aware language boundary: public route metadata and pre-connect states are client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS are server-backed; SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; auth-fatal 4003, mesh telemetry, SESSION DROP/revoke-others, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, and live WSS are unavailable or unknown. No server feature should be implied by accessibility copy.',
  'Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps with exact browser/DOM evidence and the task marker.',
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
