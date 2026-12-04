// One idempotent browser retest for the cross-browser public-frame focus fix.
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
const taskId = 'UI-QA-BROWSER-001';
const continuationId = `${taskId}-CONTINUE-003`;
const botName = 'Onyx QA - Browser Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const focusSha = 'a33adaa6395952fe11d95bdf2151efab8d4a384b13e933636bf4e04d1d87f4f9';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaBrowser', baseSha, focusSha,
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
  `Run an independent browser retest only; do not edit /home/kain/onyx or any canonical source. The candidate is base ${baseSha} with transfer-verified shell 39b4e6bc116c28feedad52dd26c897901b600f26fc5d0ef5d549cfe362003c5b, visual d794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c, and website zoom 9eff5157fb51a50f888c5fb347f62fe5afdfe53281137565da7957dfecbfe403. The public-frame focus fix is the exact six-path diff sha256 ${focusSha} (9075 bytes; base64 transfer 12100 bytes). Locate its transfer copy under the isolated /workspace area or verify that it is already in the disposable QA candidate before running tests; if its identity is absent or mismatched, stop and report the mismatch rather than improvising a patch.`,
  'If the focus diff is available, apply it only to a disposable QA candidate/worktree for this retest; do not edit the host checkout, deploy, push, or modify the canonical source. Run the original tests/e2e/landing-route-high-zoom-reflow.spec.ts and tests/e2e/app-shell/session-recovery-honesty.spec.ts across Chromium, Firefox, and WebKit when already installed. Also run the focused public-frame focus fixture/spec if its existing dependencies support it. Do not install dependencies and do not run a broad suite.',
  'Return candidate identity and exact commands, pass/fail/skipped counts by browser, 320x256 / 400% document clientWidth versus scrollWidth, focus outline/computed-style evidence after the menu/Escape focus sequence including forced colors, shell session-honesty result, console/page errors, and whether the focus fix removes the Firefox/WebKit failure without masking the original assertion. Distinguish fixture, focused unit, preview-browser, connected-WSS, and deployment evidence.',
  'Keep the server map explicit: SESSION LIST is read-only; reclaim is account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync gating; ordinary reconnect backs off/resumes; auth-fatal WS 4003 stops retry; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable chat, named MESSAGE_V2 CAP, and ungated passkeys are unavailable or unknown. No Codex handoff unless a client-observed server contract is proven.',
  'Return Scope, Changes (QA-only disposable candidate), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
