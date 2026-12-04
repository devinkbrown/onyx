// One idempotent Website writer attempt for a strong, diagnostic route oracle.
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
const continuationId = taskId + '-CONTINUE-016';
const botName = 'Onyx UI - Public Website';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const productSha = 'f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'website', baseSha, productSha,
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
  'You are the sole Website writer. Work only in a clean disposable tree at client base ' + baseSha + ' plus the transfer-verified product candidate ' + productSha + ' at /workspace/ui-web-010-transfer/UI-WEB-001-CONTINUE-010.combined.patch. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or any non-website path.',
  'CONTINUE-015 diagnosed the prior CONTINUE-014 run as finished, not hung: focused Chromium was 4 passed / 4 failed. Install/download, focus/title, keyboard/no-overflow passed; settled live-region, query/hash, back/forward announce, and unknown→known→back/forward metadata restore failed. DOM snapshots/ARIA showed About/Route not found while locator/waitForFunction oracles timed out; domcontentloaded mounted in about 14s. Its experimental timeout/oracle diff sha 1ad7f5cbe996f36b3e472de318a271a5374c1aa6dd38b690a84018ece5ccffa4 (16081 bytes) is not accepted and must not be reused as a pass.',
  'Make one smallest Website-owned e2e-oracle attempt. First reproduce the original assertions on the clean product candidate. Then, only if evidence supports it, introduce a single shared in-page diagnostic/semantic helper in the authorized route lifecycle/terminus test files that records textContent, innerText, title, href/location, route state, and ARIA attributes on timeout while asserting the same original expected strings and title values. Do not add arbitrary sleeps, use timeout inflation as a fix, delete/soften assertions, or treat DOM snapshots alone as a green suite. Prefer one bounded focused run; do not start a broad suite or modify product a11y code.',
  'Run the original focused Chromium files and, if the harness is cheap, the same helper on Firefox/WebKit. Record original vs patched per-engine counts, exact failed assertions, console/page errors, and artifact paths. Produce a lossless patch only if the focused semantic suite becomes genuinely green or the patch gives a reproducible stronger diagnosis without weakening checks; otherwise return diagnosis only and mark the product candidate needs-retest. State exact diff SHA/bytes and that no patch is applied to /home/kain/onyx.',
  'Use the server map: public metadata/pre-connect client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS server-backed only where proven; SESSION LIST read-only; reclaim account auth + SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 stop; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff unless a source-backed client-observed server contract is proven.',
  'Return Scope, Changes, Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
