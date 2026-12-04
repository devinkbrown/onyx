// One idempotent continuation for the authorized public-route E2E rebaseline.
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
const continuationId = taskId + '-CONTINUE-010';
const botName = 'Onyx UI - Public Website';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const priorDiffSha = '8774d7b7a4fd2c1e32f46e00acfa955ac00e324ec5dc24d6fd643607237ba7a3';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'website', baseSha, priorDiffSha,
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
  'QA verified the terminus patch ' + priorDiffSha + ' on a disposable candidate: the kicker overflow is green across Chromium/Firefox/WebKit, and NotFound/pageMeta focused units are green, but metadata-restore expectations in tests/e2e/route-terminus.spec.ts:38,40,56 still use stale home-title strings. The separate public-route-lifecycle-announcer.spec.ts also carries the stale home title. The website ownership map now explicitly includes both files. Locate and verify the prior terminus patch at /workspace/ui-web-009-transfer/UI-WEB-001-CONTINUE-009.terminus.patch, apply it only in a disposable tree, then update only those authorized E2E expectations to the current PUBLIC_HOME_TITLE/source authority. Do not weaken route, navigation, or metadata assertions and do not change unrelated baseline failures.',
  'Run the original route-terminus and public-route-lifecycle-announcer checks plus terminus-kicker-overflow across Chromium, Firefox, and WebKit when installed, and focused NotFound/pageMeta units if available. Record any Chromium timeout or navigation flake separately from stale-expectation failures. Return exact candidate identity, changed paths, before/after counts, console/page errors, and a lossless patch identity from base ' + baseSha + '. Preserve untracked files. No release or deployment claim.',
  'Use UI-SERVER-FEATURES-001 for server-facing design. Public metadata and pre-connect previews are client-only; post-connect JOIN/INVITE/CREATE/PROP/ACCESS are server-backed; SESSION LIST is read-only; reclaim uses account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect backs off/resumes; auth-fatal WS 4003, mesh UI partition telemetry, SESSION DROP/revoke-others, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, and live WSS remain unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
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
