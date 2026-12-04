// Guarded Grokbot dispatcher for the isolated Onyx UI organization.
//
// This module never discovers or reuses ambient Cursor/Grok Bot credentials.
// Live dispatch requires an explicitly separate Onyx gateway, an isolated CLI,
// and an operator acknowledgement. Without those values it only prints a
// waiting/plan status and performs no network operation.
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import team from './team.json' with { type: 'json' };
import queue from './WORK_QUEUE.json' with { type: 'json' };
import { atomicWriteJson, validateManifest, validateWorkQueue } from './control_plane.mjs';
import { GROKBOT_CREDENTIAL_FILE, loadGrokBotAccessToken } from './credential.mjs';
import { connectGateway, gatewayCall } from './vendor/grok-bot-cli/src/gateway.js';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const runtimeRoot = path.join(here, 'runtime');
const receiptRoot = path.join(runtimeRoot, 'dispatch');
const localCli = path.join(here, 'vendor', 'grok-bot-cli', 'src', 'cli.js');
const taskSha = /^[0-9a-f]{64}$/i;
const forbiddenPath = /(?:^|\/)(?:uber|\.case)(?:\/|$)/i;

function fail(condition, code) {
  if (!condition) throw new Error(code);
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Return a safe live configuration or a non-secret waiting description.
 * Only the ONYX-prefixed variables are considered; Legal/Cursor ambient
 * variables are deliberately ignored.
 */
export function isolatedRemoteConfig(env = process.env) {
  const missing = [];
  for (const key of ['ONYX_GROKBOT_WORKSPACE', 'ONYX_GROKBOT_ISOLATION_ACK']) {
    if (!String(env[key] ?? '').trim()) missing.push(key);
  }
  const gatewayUrl = String(env.ONYX_GROKBOT_GATEWAY_URL ?? '').trim();
  const gatewayToken = String(env.ONYX_GROKBOT_GATEWAY_TOKEN ?? '').trim();
  const credentialFile = String(env.ONYX_GROKBOT_CREDENTIAL_FILE ?? '').trim();
  const explicitGateway = Boolean(gatewayUrl || gatewayToken);
  if (explicitGateway && (!gatewayUrl || !gatewayToken)) missing.push('ONYX_GROKBOT_GATEWAY_URL_AND_TOKEN');
  if (!explicitGateway && !credentialFile) missing.push('ONYX_GROKBOT_CREDENTIAL_FILE');
  if (missing.length > 0) return { status: 'waiting-for-isolated-session', missing };
  fail(env.ONYX_GROKBOT_ISOLATION_ACK === 'SEPARATE_ONYX_GROKBOT_GATEWAY', 'ISOLATION_ACK_REQUIRED');
  fail(env.ONYX_GROKBOT_WORKSPACE === '/home/kain/onyx', 'WORKSPACE_BOUNDARY');

  const cli = path.resolve(env.ONYX_GROKBOT_CLI || localCli);
  fail(!forbiddenPath.test(cli) && !forbiddenPath.test(gatewayUrl), 'LEGAL_BOUNDARY');
  fail(path.isAbsolute(cli) && fs.existsSync(cli), 'GROKBOT_CLI_NOT_FOUND');
  if (explicitGateway) {
    fail(/^https?:\/\//i.test(gatewayUrl), 'GATEWAY_URL');
    return { status: 'ready', authMode: 'gateway-token', cli, gatewayUrl, gatewayToken,
      workspace: env.ONYX_GROKBOT_WORKSPACE };
  }
  fail(path.resolve(credentialFile) === GROKBOT_CREDENTIAL_FILE, 'GROKBOT_CREDENTIAL_SOURCE');
  const credential = loadGrokBotAccessToken(env);
  return { status: 'ready', authMode: 'cursor-access-token', cli, workspace: env.ONYX_GROKBOT_WORKSPACE,
    credentialFile: credential.credentialFile, accessToken: credential.accessToken };
}

function implementationItems() {
  const order = new Map(team.bots.filter((bot) => bot.mode === 'write').map((bot, index) => [bot.key, index]));
  return queue.items
    .filter((item) => item.kind === 'implementation' && item.status !== 'done' && item.status !== 'blocked')
    .sort((left, right) => (order.get(left.bot) ?? 99) - (order.get(right.bot) ?? 99));
}

export function planDispatch({ phase = 'all', receipts = new Set() } = {}) {
  validateManifest(team);
  validateWorkQueue(queue, team);
  fail(['all', 'research', 'writer', 'qa'].includes(phase), 'DISPATCH_PHASE');

  const candidates = queue.items.filter((item) => {
    if (item.status === 'done' || item.status === 'blocked' || receipts.has(workReceiptKey(item))) return false;
    if (phase === 'writer') return item.kind === 'implementation';
    if (phase === 'qa') return item.studio === 'qa' || item.kind.startsWith('qa-');
    if (phase === 'research') return item.kind !== 'implementation' && item.studio !== 'qa';
    return item.kind !== 'implementation';
  });
  const writers = phase === 'writer' || phase === 'all' ? implementationItems()
    .filter((item) => !receipts.has(workReceiptKey(item))) : [];
  // One writer is allowed per run. Research and QA can be dispatched in their
  // bounded parallel pools, but implementation remains serial and ordered.
  const selected = phase === 'writer' ? writers.slice(0, 1) : phase === 'all'
    ? [...candidates, ...writers.slice(0, 1)] : candidates;
  return selected.filter((item, index, list) => list.findIndex((other) => other.id === item.id) === index);
}

export function workReceiptKey(item) {
  fail(item && typeof item.id === 'string' && typeof item.bot === 'string', 'DISPATCH_ITEM');
  return digest(JSON.stringify({ teamId: team.teamId, taskId: item.id, bot: item.bot, baseSha: '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc' }));
}

function receiptPath(item) {
  return path.join(receiptRoot, `${workReceiptKey(item)}.json`);
}

function existingReceipts() {
  if (!fs.existsSync(receiptRoot)) return new Set();
  return new Set(fs.readdirSync(receiptRoot)
    .filter((name) => taskSha.test(name.slice(0, -5)) && name.endsWith('.json'))
    .map((name) => name.slice(0, -5)));
}

function withGatewayEnvironment(config, fn) {
  const names = ['CURSOR_ACCESS_TOKEN', 'GROK_BOT_ACCESS_TOKEN', 'SAND_ACCESS_TOKEN',
    'GROK_BOT_GATEWAY_URL', 'GROK_BOT_GATEWAY_TOKEN', 'SAND_HOST_GATEWAY_URL',
    'SAND_HOST_GATEWAY_TOKEN', 'SAND_GATEWAY_TOKEN', 'SAND_CLIENT_VERSION'];
  const saved = new Map(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  if (config.authMode === 'cursor-access-token') {
    process.env.CURSOR_ACCESS_TOKEN = config.accessToken;
    process.env.SAND_CLIENT_VERSION = '0.44.0';
  } else {
    process.env.GROK_BOT_GATEWAY_URL = config.gatewayUrl;
    process.env.GROK_BOT_GATEWAY_TOKEN = config.gatewayToken;
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const name of names) delete process.env[name];
    for (const [name, value] of saved) process.env[name] = value;
  });
}

async function remoteAgentHealth(config) {
  return withGatewayEnvironment(config, async () => {
    const session = await connectGateway();
    const raw = await gatewayCall(session, 'listAgents', {});
    const records = Array.isArray(raw) ? raw : (raw.agents ?? []);
    return records
      .filter(record => team.bots.some(bot => bot.name === record.name) && record.isGroup !== true)
      .map(record => ({
        name: record.name,
        isRunning: record.isRunning ?? null,
        isRunningTurn: record.isRunningTurn ?? null,
        newestEntryId: record.newestEntryId ?? null,
        lastTurnOutcome: record.lastTurnSettlement?.outcome ?? null,
        lastTurnErrorCode: record.lastTurnSettlement?.errorCode ?? null,
        lastTurnErrorRetryable: record.lastTurnSettlement?.errorRetryable ?? null,
      }));
  });
}

function botFor(item) {
  const bot = team.bots.find((candidate) => candidate.key === item.bot);
  fail(bot && bot.mode !== 'handoff-only', 'DISPATCH_BOT');
  return bot;
}

const serverFeatureDesignGuardrail = [
  'Current Onyx Server design map (source-backed where available): SESSION LIST is read-only; account-authenticated reclaim uses SESSION TOKEN/MTOKEN/SESSION RESUME and onyx/session-sync; ordinary reconnect uses client backoff/resume and WS 4003 is auth-fatal; JOIN/INVITE/CREATE/PROP/ACCESS are server-backed only where the current map proves them; Cadence MEDIA is a real voice/media path and /status is voice-only; media padlock language requires active media E2EE.',
  'Treat SESSION DROP/revoke-others, mesh partition UI telemetry, crash-durable chat, a named MESSAGE_V2 CAP, ungated passkeys, live WSS/cross-node MTOKEN proof, and onyx/media CAP negotiation as unavailable or unknown unless a fresh exact source/test/runtime packet proves otherwise. Do not turn roadmap text, a build, TCP, or a model assertion into a client capability claim.',
].join(' ');

export function buildPrompt(item) {
  const bot = botFor(item);
  const mode = bot.mode === 'write' ? 'implementation' : 'read-only research or QA';
  const serverFeatureResearch = bot.key === 'serverFeatures';
  const scopeInstruction = serverFeatureResearch
    ? 'This is a bounded, read-only Onyx Server capability-research task. You may read /home/kain/onyx-server source, docs, and tests, and compare the client checkout as needed. Never modify either checkout, restart services, deploy, push, or open a PR.'
    : 'Work only in the declared Onyx UI/website scope. Do not write /home/kain/onyx-server, dependencies, deployment, GitHub, or external services.';
  return [
    `ONYX GROKBOT TASK ${item.id}`,
    `Organization: ${team.teamId}`,
    `Owner: ${bot.key} (${mode})`,
    'Workspace: /home/kain/onyx',
    'Client base SHA: 177342f2cd60dd69b7c9a27d2a6a5ed834b4becc',
    `Declared paths: ${item.paths.join(', ')}`,
    `Objective: ${item.objective}`,
    '',
    scopeInstruction,
    'Do not touch Legal workspace. Keep the isolated Onyx Grokbot session and receipts separate from Legal.',
    'Server-awareness contract: use the completed UI-SERVER-FEATURES-001 capability map when available. Design server-facing UI only around capabilities proven by current Onyx Server source, tests, metrics, or bounded runtime evidence; distinguish server-backed, client-only, unavailable, and unknown states. Do not invent protocol behavior.',
    serverFeatureDesignGuardrail,
    ...(serverFeatureResearch ? [
      'Produce a capability map covering reusable sessions/resume/migration, mesh convergence and peer health, MESSAGE_V2/Event Spine delivery and replay, identity/capability/crypto boundaries, rooms and invites, calls/Cadence, reconnect/recovery, and failure states.',
      'For every capability, cite exact /home/kain/onyx-server file:line plus an applicable test, metric, or reproducible runtime command. Separate current source truth from roadmap text and from deployed/live observations. Mark unsupported claims, open questions, and any proposed ONYX-SERVER-* handoff candidate.',
    ] : []),
    'Preserve Solid reactivity, Zustand actions, onyx: storage keys, ocean.* wire keys, E2EE fail-closed behavior, and truthful claims.',
    'Return a packet with Scope, Changes, Evidence, Server contract, Risks, and Next steps. Include exact file:line or reproducible browser/test evidence.',
    `END ONYX GROKBOT TASK ${item.id}`,
  ].join('\n');
}

async function sendOne(item, config) {
  const bot = botFor(item);
  const args = [config.cli, '--gateway', '--json', 'send', bot.name, buildPrompt(item)];
  const env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: '/home/kain',
  };
  if (config.authMode === 'cursor-access-token') {
    env.CURSOR_ACCESS_TOKEN = config.accessToken;
    env.SAND_CLIENT_VERSION = '0.44.0';
  } else {
    env.GROK_BOT_GATEWAY_URL = config.gatewayUrl;
    env.GROK_BOT_GATEWAY_TOKEN = config.gatewayToken;
  }
  const { stdout } = await execFileAsync(process.execPath, args, {
    cwd: config.workspace,
    env,
    maxBuffer: 2 * 1024 * 1024,
    timeout: 120_000,
  });
  fs.mkdirSync(receiptRoot, { recursive: true, mode: 0o700 });
  atomicWriteJson(receiptPath(item), {
    schemaVersion: 1,
    teamId: team.teamId,
    taskId: item.id,
    bot: item.bot,
    baseSha: '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc',
    dispatchedAt: new Date().toISOString(),
    responseObserved: stdout.trim().length > 0,
  });
  return { taskId: item.id, bot: item.bot, status: 'dispatched' };
}

export async function dispatch({ phase = 'all', env = process.env } = {}) {
  const config = isolatedRemoteConfig(env);
  if (config.status !== 'ready') return { status: config.status, missing: config.missing };
  const receipts = existingReceipts();
  const selected = planDispatch({ phase, receipts });
  if (selected.length === 0) return { status: 'queue-empty-or-receipted', phase, dispatched: [] };

  const readOnly = selected.filter((item) => item.kind !== 'implementation');
  const writers = selected.filter((item) => item.kind === 'implementation');
  const selectedBotNames = new Set(selected.map(item => botFor(item).name));
  let health;
  try {
    health = await remoteAgentHealth(config);
  } catch (error) {
    return { status: 'remote-health-failed', phase,
      error: String(error?.message ?? 'REMOTE_HEALTH_FAILED').slice(0, 160), dispatched: [] };
  }
  const healthByName = new Map(health.map(agent => [agent.name, agent]));
  const missingHealth = [...selectedBotNames].filter(name => !healthByName.has(name));
  if (missingHealth.length > 0) {
    return { status: 'remote-health-incomplete', phase, missing: missingHealth, dispatched: [] };
  }
  const nonRetryable = [...selectedBotNames]
    .map(name => healthByName.get(name))
    .filter(agent => agent.lastTurnOutcome === 'error' && agent.lastTurnErrorRetryable === false)
    .map(agent => ({ name: agent.name, code: agent.lastTurnErrorCode, retryable: false }));
  if (nonRetryable.length > 0) {
    return { status: 'agent-error-nonretryable', phase, errors: nonRetryable, dispatched: [] };
  }
  const results = [];
  // Bounded read-only pool. Do not fan out unbounded network calls.
  for (let start = 0; start < readOnly.length; start += 6) {
    const batch = readOnly.slice(start, start + 6);
    results.push(...await Promise.all(batch.map((item) => sendOne(item, config))));
  }
  if (writers[0]) results.push(await sendOne(writers[0], config));
  return { status: 'dispatched', phase, dispatched: results };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const scriptPath = path.resolve(fileURLToPath(import.meta.url));
if (invokedPath === scriptPath) {
  const mode = process.argv[2] ?? 'status';
  if (!['status', 'plan', 'run'].includes(mode)) throw new Error('Use status, plan, or run.');
  if (mode === 'status') {
    const config = isolatedRemoteConfig();
    console.log(JSON.stringify({ status: 'grokbot-dispatch-status', session: config.status,
      missing: config.missing ?? [], liveNetwork: false, source: path.join(here, 'WORK_QUEUE.json') }, null, 2));
  } else if (mode === 'plan') {
    const phase = process.argv[3] ?? 'all';
    const selected = planDispatch({ phase, receipts: existingReceipts() });
    console.log(JSON.stringify({ status: 'grokbot-dispatch-plan', phase,
      tasks: selected.map((item) => ({ id: item.id, bot: item.bot, kind: item.kind })),
      liveNetwork: false }, null, 2));
  } else {
    const phase = process.argv[3] ?? 'all';
    dispatch({ phase })
      .then((result) => console.log(JSON.stringify(result, null, 2)))
      .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      });
  }
}
