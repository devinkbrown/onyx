// One idempotent QA-lead adjudication for the current cross-browser candidate.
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
const continuationId = taskId + '-CONTINUE-003';
const botName = 'Onyx QA - Test Lead';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const focusSha = 'a33adaa6395952fe11d95bdf2151efab8d4a384b13e933636bf4e04d1d87f4f9';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaLead', baseSha, focusSha,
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
  'Act as the independent QA lead. Do not edit source, deploy, push, or change the host candidate. Adjudicate the current Grokbot UI candidate at client base ' + baseSha + ': shell diff 39b4e6bc116c28feedad52dd26c897901b600f26fc5d0ef5d549cfe362003c5b (16283 bytes; focused 23/23 Vitest; Chromium session honesty 2/2), visual diff d794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c (26402 bytes; 42 files/648 tests; bounded Chromium 3 pass/1 fail before website fix), website zoom diff 9eff5157fb51a50f888c5fb347f62fe5afdfe53281137565da7957dfecbfe403 (30992 bytes; fixture clientWidth=scrollWidth=320 at 320x256/400%; project Playwright unavailable in that workspace), and public-frame focus diff ' + focusSha + ' (9075 bytes; six paths; transfer and apply-check verified).',
  'Fresh independent disposable QA candidate /workspace/onyx-qa-continue-003 contains the first three artifacts plus the focus diff (README hunk intentionally skipped because the zoom artifact already owns that README). Original landing-route-high-zoom-reflow, session-recovery-honesty, and public-frame focus fixture ran across Chromium/Firefox/WebKit: 12 passed / 0 failed / 0 skipped; focused PublicFrame unit 12 passed; document clientWidth=scrollWidth=320 with no overflow contributors; outlineStyle=solid, outline width=3px, offset=3px in all three engines after menu/Escape focus and forced-colors; no console/page errors. /home/kain/onyx and /workspace/onyx-177342f2 were untouched. Classify each artifact accepted-for-host-apply, blocked, or needs-retest, and state whether the disposable result clears the earlier Firefox/WebKit focus failures without weakening the original assertion.',
  'Give an exact host-apply and retest order, including the README merge ownership, candidate identity, required original three-engine browser gates, focused unit gates, shell recovery gate, and the evidence still missing for connected WSS and deployment. Distinguish source patch, apply-check, focused unit, fixture, disposable preview-browser, connected-WSS, and deployment evidence. Do not authorize a release or silently treat a disposable candidate as production.',
  'Keep the server map explicit: SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect backs off/resumes; auth-fatal WS 4003 stops retry; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable chat, named MESSAGE_V2 CAP, and ungated passkeys are unavailable or unknown. No Codex handoff unless a client-observed server contract is proven; this packet contains no such proof.',
  'Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
