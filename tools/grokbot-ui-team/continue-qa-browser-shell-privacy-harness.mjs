// One idempotent browser-only continuation for the shell ciphertext-preview sinks.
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
const continuationId = taskId + '-CONTINUE-006';
const botName = 'Onyx QA - Browser Tester';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const diffSha = 'd98f19e112e22a6e3ff8604997a1b1f36c9dbf1457d004b4d28993e28590328a';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'qaBrowser', baseSha, diffSha,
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
  'Act as independent QA Browser Tester. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or the canonical candidate. Use only a disposable QA workspace.',
  'Start from clean client base ' + baseSha + ' and verify/apply only the shell privacy patch at /workspace/onyx-launch/UI-SHELL-001-CONTINUE-005.slice.diff, sha256 ' + diffSha + ', 12569 decoded bytes. The prior QA report is /workspace/onyx-browser-qa-001-continue-005-report.md and the lead accepted it for host apply while leaving browser privacy evidence open.',
  'The missing gap is a mounted browser harness for five secondary/durable preview sinks: topic-card, since-digest, reviewed trail, review-history, and home recap. Build the smallest disposable-only fixture or test harness using existing installed dependencies; do not add files to the patch or canonical host. Exercise sealed ONYXDM1 and ONYXROOM1 wire ciphertext, valid plaintext/decrypt-boundary cases, missing/malformed encrypted metadata, empty/failure states, and any existing safe legacy-envelope cases. Assert that ciphertext markers and raw sealed payload do not appear in visible DOM, accessible text, title, aria labels, tooltips, persisted recap, or secondary preview text; assert valid plaintext is shown only where the client proves a decrypt boundary; assert malformed encrypted metadata fails closed. Use generated fixture data only—no live WSS is required or allowed.',
  'Run Chromium, Firefox, and WebKit if installed, but do not wait indefinitely: record exact per-engine counts, skipped engines, console/page errors, fixture paths, and whether each sink was actually mounted. Do not claim production or live server E2EE proof. If the harness cannot mount a sink, report it as a gap rather than replacing browser evidence with units.',
  'Keep the server contract explicit: server HEAD 99974787cd96f86011ede9888e405526ddf5d424 was inaccessible to the refresh lane, whose vendored @06bb3500 fallback is SHA-mismatched; MESSAGE_V2/+onyx/e2ee remain client privacy boundaries here; SESSION LIST read-only; reclaim uses account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; SESSION DROP/revoke-others, mesh telemetry, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, and live WSS are unavailable or unknown. No Codex handoff.',
  'Return Scope, Changes (QA-only disposable fixture), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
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
