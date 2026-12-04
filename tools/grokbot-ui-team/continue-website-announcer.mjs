// One idempotent continuation for the public-route announcer/navigation defect.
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
const continuationId = taskId + '-CONTINUE-011';
const botName = 'Onyx UI - Public Website';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const priorSha = 'f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'website', baseSha, priorSha,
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
  'Continue as the sole Grokbot public-website writer from a clean disposable client base ' + baseSha + '. Do not edit /home/kain/onyx, /home/kain/onyx-server, dependencies, deployment, GitHub, or Legal.',
  'The prior combined terminus patch is transfer-verified at sha256 ' + priorSha + ', 12358 decoded bytes, at /workspace/ui-web-010-transfer/UI-WEB-001-CONTINUE-010.combined.patch. Apply it only to a disposable tree and diagnose the remaining original browser failures: route-announcer missing/unstable after settled navigation, back/forward, install/unknown paths, and route-terminus unknown-to-known title restore receiving an empty title. Treat the exact 90-second timeouts and error artifacts as evidence, not as permission to weaken assertions or add arbitrary sleeps.',
  'If the defect is real, implement the smallest complete fix within website-owned paths: src/routes, src/ui/public, src/ui/navigation/publicRouteManifest.ts, src/ui/navigation/publicRouteManifest.test.ts, tools/materialize-route-entrypoints.mjs, tests/e2e/public-route, tests/e2e/route-terminus.spec.ts, and tests/e2e/public-route-lifecycle-announcer.spec.ts. Preserve Solid navigation, hard-load/client metadata parity, accessible announcements, focus behavior, and existing route semantics. If this is only a disposable preview/harness problem, return the exact reproduction and do not invent a product fix.',
  'Run the focused route-terminus, public-route-lifecycle-announcer, terminus-kicker-overflow, and relevant unit checks with already-installed dependencies/browsers only. Capture per-engine counts, route-announcer DOM/attribute evidence, document.title at each transition, console/page errors, and exact patch identity from ' + baseSha + '. No release or deployment claim.',
  'Use UI-SERVER-FEATURES-001 for all server-facing copy/state: public metadata and pre-connect preview are client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS are server-backed; SESSION LIST is read-only; reclaim uses account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect is client-only; auth-fatal 4003, mesh UI partition telemetry, SESSION DROP/revoke-others, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, and live WSS remain unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
  'Return Scope, Changes, Evidence, Server contract, Risks, and Next steps. If changed, include a lossless patch with untracked files. End with the exact task marker.',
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
