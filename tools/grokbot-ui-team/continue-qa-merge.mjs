// One idempotent QA adjudication request for the current Grokbot UI packets.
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
const taskId = 'UI-QA-LEAD-001';
const continuationId = `${taskId}-CONTINUE-002`;
const botName = 'Onyx QA - Test Lead';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (condition, code) => { if (!condition) throw new Error(code); };
validateManifest(team);

const receiptPath = path.join(receiptRoot, `${continuationId}.json`);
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaLead', baseSha,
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
  `ONYX GROKBOT CONTINUATION ${continuationId}`,
  `Original task: ${taskId}`,
  `Organization: ${team.teamId}`,
  `Act as the independent QA lead. Do not edit source or launch implementation. Adjudicate these Grokbot-owned artifacts against client base ${baseSha}: shell honesty diff sha256 39b4e6bc116c28feedad52dd26c897901b600f26fc5d0ef5d549cfe362003c5b (16283 bytes; 23/23 Vitest; Chromium session-recovery 2/2), visual foundation diff sha256 d794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c (26402 bytes; 42 files/648 tests; Chromium 3 pass/1 fail before the website fix), and website zoom-fix diff sha256 9eff5157fb51a50f888c5fb347f62fe5afdfe53281137565da7957dfecbfe403 (30992 bytes; 320x256 at 400% fixture measured clientWidth=scrollWidth=320; project Playwright not run because node_modules were absent). All three patches are transfer-verified and apply-checkable, but unapplied to the host candidate.`,
  'Return a candidate-level QA decision, not a code review: classify each artifact accepted-for-host-apply, blocked, or needs-retest; list the exact original reproduction and gate required after host apply; reconcile the known 115 passed / 10 failed browser baseline and the visual high-zoom failure/fix; distinguish fixture, unit, preview-browser, connected-WSS, and deployment evidence.',
  'Use the server map explicitly: SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect backs off/resumes; auth-fatal WS 4003 stops retry; mesh UI partition telemetry, SESSION DROP/revoke-others, crash-durable chat, named MESSAGE_V2 CAP, and ungated passkeys are unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
  'Sequence the next Grokbot-only UI/QA slices and state the exact no-ship blockers. Do not treat any source-only or bot self-report as release acceptance. Return Scope, Changes, Evidence, Server contract, Risks, Next steps, ending with the task marker.',
  `END ONYX GROKBOT CONTINUATION ${continuationId}`,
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
