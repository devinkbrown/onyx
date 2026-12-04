// One idempotent launch-lead synthesis after the current website/visual QA deltas.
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
const taskId = 'UI-RESEARCH-001';
const continuationId = taskId + '-CONTINUE-003';
const botName = 'Onyx UI - Launch Lead';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'lead', baseSha,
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
  'Original task: UI-RESEARCH-001',
  'Organization: ' + team.teamId,
  'Act as read-only Launch Lead. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or any canonical source. Do not launch a competing writer while Website remains the sole website writer. Synthesize evidence and sequence the next bounded UI/website work only.',
  'Current client base is ' + baseSha + '. Website CONTINUE-016 is diagnosis-only: original focused Chromium 4 passed / 4 failed; shared oracle retest 3 passed / 5 failed; expected DOM sometimes appeared in diagnostic dumps while Playwright locator/URL polling went empty; no accepted product patch and the route candidate remains needs-retest. Browser CONTINUE-008 is now independently running a navigation-aware retest of the exact candidate sha256 f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef, 12358 bytes.',
  'Visual CONTINUE-003 produced a disposable-only combined mineral/44px primitive candidate sha256 a0cb0e3e9ff29ec9273aefcb4566ec3468843174a017769154cd251e8a297000, 39241 bytes. Visual QA has verified identity, applied it only in disposable space, passed TypeScript, and is running the unit and three-engine target/overflow gates. Prior shell honesty/privacy, visual, zoom, and public-frame focus packets were accepted-for-host-apply in disposable evidence only; host remains NO-SHIP.',
  'Use the current claim matrix, performance packet, safety packet, media/Cadence packet, a11y touch-target audit, and server feature map as evidence. Keep a precise matrix of accepted-for-host-apply, needs-retest, blocked, and unknown. Choose the smallest next work slice after the two active QA results, respecting one writer per path set and reusing evidence. Prioritize public-route harness resolution, target-size regression, truthful server-facing copy, and release gates in that order only if evidence supports it. Do not recommend host apply, deploy, push, or Codex work without the required gates.',
  'Server-aware boundaries are mandatory: public metadata/pre-connect is client-only; JOIN/INVITE/CREATE/PROP/ACCESS server-backed only where proven; SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; WS 4003 auth-fatal stop; Cadence MEDIA map-proven and /status voice-only; onyx/media CAP, SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. Codex is server-only and only after a source-backed client-observed contract.',
  'Return Scope, Changes (none), Evidence, Decision matrix, Next bounded assignments, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
