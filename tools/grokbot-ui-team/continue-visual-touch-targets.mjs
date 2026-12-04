// One idempotent Visual Foundation writer slice for the measured target-size gap.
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
const taskId = 'UI-VISUAL-001';
const continuationId = taskId + '-CONTINUE-003';
const botName = 'Onyx UI - Visual Foundation';
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const priorSha = 'd794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c';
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
const receipt = { schemaVersion: 1, taskId, continuationId, bot: 'visual', baseSha, priorSha,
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
  'You are the sole Visual Foundation writer. Work only in a clean disposable tree at client base ' + baseSha + '. You may modify only your declared `src/primitives` / `src/theme` / `src/styles` / `src/backgrounds` paths and focused tests in those owned paths. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, `src/lib/*` kernels, or website/shell-owned files.',
  'Address the independent a11y measurement packet UI-QA-A11Y-001-CONTINUE-002: Onyx declares `--target-min: 44px` at `src/styles/tokens.css:108`, but default `.onyx-button--sm` is 32px, `.onyx-icon-button--sm` is 32px, `.onyx-icon-button--md` is 40px, modal/sheet/toast close controls are about 33.6px, and tabs are about 37.6px. At desktop/390px/normal density all three engines measured about 30 controls below 44 but none below WCAG AA 24; short/400% media boost already passes 44. A connected client-store stub also found GuestClaimPrompt’s `size="sm"` at 33.4px, but that caller is outside your ownership.',
  'Start from the clean base and, if available, verify/apply the prior visual candidate patch sha ' + priorSha + ' only in the disposable tree so the new diff is reproducible. Implement the smallest CSS/primitive-layer correction that makes the declared 44px product target true at normal density for the cited icon-only, close, tab, and small-button controls, without breaking compact inline text, responsive layout, focus visibility, forced colors, reduced motion, or existing variant semantics. Decide whether min-width as well as min-height is needed for icon-only controls. Do not silently solve the caller by editing GuestClaimPrompt; report any caller-specific residual. Preserve the 44px short/400% behavior and all existing design tokens.',
  'Add or update focused primitive tests/fixtures only in your ownership. Run strict type/test checks plus the relevant browser/DOM fixture across Chromium/Firefox/WebKit if available at 1280x800, 390px, short-height, and 400% zoom. Assert actual bounding boxes and no new horizontal overflow; do not weaken existing assertions or hide overlap. Return a lossless patch only if tests pass, with exact paths, decoded bytes, SHA-256, counts, and explicit statement that it is not applied to /home/kain/onyx. If CSS-only evidence cannot safely cover a caller, return diagnosis and smallest next owner instead.',
  'Server-aware UI rules remain: public metadata/pre-connect client-only; JOIN/INVITE/CREATE/PROP/ACCESS server-backed only where proven; SESSION LIST read-only; reclaim account auth + SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary backoff/resume; WS 4003 stop; Cadence MEDIA map-proven; `/status` voice-only; `onyx/media` CAP, SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable MESSAGE_V2, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. No Codex handoff for this CSS/UI task.',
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
