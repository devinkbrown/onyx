// Dispatch two bounded read-only candidate audits without widening the UI scope.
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
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (condition, code) => { if (!condition) throw new Error(code); };
validateManifest(team);

const tasks = [
  {
    taskId: 'UI-SECURITY-001', continuationId: 'UI-SECURITY-001-CONTINUE-001',
    botKey: 'security', botName: 'Onyx UI - Safety Boundaries',
    prompt: [
      'Act as the read-only safety-boundary reviewer for the current Grokbot UI candidate. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or external services; use a disposable tree only if needed.',
      'Audit exact client base ' + baseSha + ' and the current transfer-verified candidate packets, especially shell honesty sha 39b4e6bc116c28feedad52dd26c897901b600f26fc5d0ef5d549cfe362003c5b, shell privacy sha d98f19e112e22a6e3ff8604997a1b1f36c9dbf1457d004b4d28993e28590328a, and website candidate sha f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef. Review all relevant UI sinks: sealed ONYXDM1/ONYXROOM1 ciphertext and malformed metadata, rich text/link preview/XSS boundaries, vault and local storage confidentiality, session/reclaim identity copy, E2EE locked/error states, media disclosure, and any unsupported capability claims.',
      'Use source/test/browser evidence, identify exact file:line and severity, and distinguish proven unit or fixture behavior from AppShell/WSS and deployment gaps. Block unsafe shortcuts. Propose the smallest UI-owned follow-up for each finding, but do not create a patch. No Codex handoff unless an actual client-observed server contract is proven.',
      'Server map is mandatory: SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; auth-fatal WS 4003 stops retry; SESSION DROP/revoke-others, mesh UI partition telemetry, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime are unavailable or unknown. Treat relayed MESSAGE_V2/+onyx/e2ee bodies as ciphertext unless the client boundary proves plaintext.',
      'Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
    ].join('\n'),
  },
  {
    taskId: 'UI-PERF-001', continuationId: 'UI-PERF-001-CONTINUE-001',
    botKey: 'performance', botName: 'Onyx UI - Performance and Payload',
    prompt: [
      'Act as the read-only performance and payload reviewer for the current Grokbot UI candidate. Do not edit /home/kain/onyx, /home/kain/onyx-server, Legal, dependencies, deploy, push, or external services; use a disposable tree only if needed.',
      'Audit exact client base ' + baseSha + ' and the candidate stack represented by visual sha d794b08a45d5ee3820c98ade9cda3e7d353005aa8098ce580e391b9a38cb854c, zoom sha 9eff5157fb51a50f888c5fb347f62fe5afdfe53281137565da7957dfecbfe403, public focus sha a33adaa6395952fe11d95bdf2151efab8d4a384b13e933636bf4e04d1d87f4f9, website sha f04512ce8c52c3bc46e646bc6a25adee4a6272d8c4cc4cd9ba92429a2d08a8ef, and shell/privacy packets where they affect first paint or reactivity. Inspect landing eagerness, CSS/font/asset weight, public route chunk boundaries, stale-chunk recovery, Solid subscriptions and Zustand actions, layout shift/overflow, media/device permission deferral, and any existing site or bundle budgets.',
      'Use actual measurements when dependencies or a disposable build are available; otherwise report the exact blocker and source-level evidence. Separate source proposals from runnable budget evidence and do not invent performance numbers. Return the smallest ranked UI-owned changes with route/surface, expected impact, regression gate, and owner. No code patch, no production/deployment claim.',
      'Use the server map in copy and interaction analysis: public metadata/pre-connect is client-only; JOIN/INVITE/CREATE/PROP/ACCESS server-backed only where proven; SESSION LIST read-only; reclaim account auth plus SESSION TOKEN/MTOKEN/SESSION RESUME with onyx/session-sync; ordinary reconnect backoff/resume; 4003 stop; mesh UI telemetry, SESSION DROP/revoke-others, crash-durable chat, named MESSAGE_V2 CAP, ungated passkeys, live WSS, and cross-node runtime unavailable or unknown. Do not treat a TCP socket or WSS absence as a performance pass.',
      'Return Scope, Changes (none), Evidence, Server contract, Risks, and Next steps, ending with the exact task marker.',
    ].join('\n'),
  },
];

fail(process.env.ONYX_GROKBOT_WORKSPACE === '/home/kain/onyx', 'WORKSPACE_BOUNDARY');
fail(process.env.ONYX_GROKBOT_ISOLATION_ACK === 'SEPARATE_ONYX_GROKBOT_GATEWAY', 'ISOLATION_ACK_REQUIRED');
fail(path.resolve(String(process.env.ONYX_GROKBOT_CREDENTIAL_FILE ?? '')) === GROKBOT_CREDENTIAL_FILE, 'GROKBOT_CREDENTIAL_SOURCE');
const credential = loadGrokBotAccessToken(process.env);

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

async function sendOne(backend, task) {
  const receiptPath = path.join(receiptRoot, task.continuationId + '.json');
  fs.mkdirSync(receiptRoot, { recursive: true, mode: 0o700 });
  if (fs.existsSync(receiptPath)) {
    const prior = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    if (prior.status === 'attempting') throw new Error(task.continuationId + ':CONTINUATION_OUTCOME_UNCERTAIN');
    return { taskId: task.taskId, status: 'already-sent' };
  }
  const receipt = { schemaVersion: 1, taskId: task.taskId, continuationId: task.continuationId,
    bot: task.botKey, baseSha, authenticationSource: 'existing local Grokbot/Cursor session',
    status: 'attempting', startedAt: new Date().toISOString() };
  const save = () => atomicWriteJson(receiptPath, receipt);
  save();
  try {
    const records = await backend.list();
    const matches = records.filter(record => record.name === task.botName && !record.isGroup);
    fail(matches.length === 1, task.botKey + ':BOT_IDENTITY');
    const result = await backend.send(task.botName, [
      'ONYX GROKBOT CONTINUATION ' + task.continuationId,
      'Original task: ' + task.taskId,
      'Organization: ' + team.teamId,
      task.prompt,
      'END ONYX GROKBOT CONTINUATION ' + task.continuationId,
    ].join('\n'), { clientNonce: digest(task.continuationId) });
    receipt.status = 'dispatched';
    receipt.remoteResultKeys = result?.result && typeof result.result === 'object' ? Object.keys(result.result).sort() : [];
    receipt.finishedAt = new Date().toISOString();
    save();
    return { taskId: task.taskId, status: 'dispatched' };
  } catch (error) {
    receipt.status = 'incomplete';
    receipt.error = { name: error?.name ?? 'Error', code: String(error?.message ?? 'UNKNOWN').slice(0, 120) };
    receipt.finishedAt = new Date().toISOString();
    save();
    throw error;
  }
}

try {
  const result = await withCredentialEnv(credential.accessToken, async () => {
    const backend = await openBackend({ gateway: true });
    return Promise.all(tasks.map(task => sendOne(backend, task)));
  });
  console.log(JSON.stringify({ status: 'dispatched', tasks: result }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
