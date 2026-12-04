// One idempotent functional rebaseline for the server-aware shell candidate.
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
const taskId = 'UI-QA-FUNCTIONAL-001';
const continuationId = taskId + '-CONTINUE-002';
const botName = 'Onyx QA - Functional Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const honestySha = '39b4e6bc116c28feedad52dd26c897901b600f26fc5d0ef5d549cfe362003c5b';
const privacySha = 'd98f19e112e22a6e3ff8604997a1b1f36c9dbf1457d004b4d28993e28590328a';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaFunctional', baseSha, honestySha, privacySha,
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
  'Act as an independent functional QA tester. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or the canonical candidate. Work in a clean disposable QA tree only.',
  'Rebaseline the functional shell against client base ' + baseSha + ' using two already transfer-verified Grokbot patches: shell honesty sha256 ' + honestySha + ' (16283 bytes; removes SESSION DROP/revoke UI and makes SESSION LIST read-only with honest reclaim/backoff attrs), and shell privacy sha256 ' + privacySha + ' (12569 bytes; fail-closed secondary encrypted previews). Verify exact bytes/hashes before applying. If either artifact is unavailable/mismatched, stop and report; do not substitute the unfixed base.',
  'Exercise the functional defect F-001 from the prior report: Account/Sessions must not offer SESSION DROP or “Revoke other devices”; SESSION LIST must remain read-only; reclaim must describe account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect must be backoff/resume; mesh-partition UI must remain absent/unwired. Run the existing focused shell units and the existing session-recovery-honesty Playwright spec in Chromium if installed. Also run the focused privacy units if the candidate mounts them, but do not claim browser/WSS privacy from units.',
  'Inspect first-run Connect, account/session state, rooms/invites, messages, drafts, offline/reconnect, and failure recovery only enough to report regressions introduced by these two patches. Do not broaden into a full suite or live WSS run. Record exact candidate identity, per-suite counts, console/page errors, and the precise F-001 before/after evidence. Keep any untracked e2e file in the disposable tree only.',
  'Use the server map exactly: SESSION LIST read-only; reclaim account auth + TOKEN/MTOKEN/RESUME with onyx/session-sync; ordinary reconnect backoff/resume; auth-fatal WS 4003 stops retry; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime evidence unavailable or unknown. This is a UI honesty/privacy candidate; no Codex handoff.',
  'Return Scope, Changes (QA-only disposable), Evidence, Server contract, Risks, and Next steps. Classify F-001 as closed on the disposable candidate only, still open on the unapplied host if appropriate. No production or deployment claim. End with the exact task marker.',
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
