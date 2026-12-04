// Continue bounded read-only Grokbot research/QA lanes that have not produced
// a complete packet. This is deliberately not a writer dispatcher.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import team from './team.json' with { type: 'json' };
import queue from './WORK_QUEUE.json' with { type: 'json' };
import { atomicWriteJson, validateManifest, validateWorkQueue } from './control_plane.mjs';
import { GROKBOT_CREDENTIAL_FILE, loadGrokBotAccessToken } from './credential.mjs';
import { openBackend } from './vendor/grok-bot-cli/src/commands.js';

process.umask(0o077);
const here = path.dirname(fileURLToPath(import.meta.url));
const receiptRoot = path.join(here, 'runtime', 'continuations');
const baseSha = '177342f2cd60dd69b7c9a27d2a6a5ed834b4becc';
const requested = process.argv.slice(2);
const defaultKeys = ['a11y', 'release', 'qaLead', 'qaFunctional', 'qaPerformance'];
const keys = requested.length > 0 ? requested : defaultKeys;
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (condition, code) => { if (!condition) throw new Error(code); };

validateManifest(team);
validateWorkQueue(queue, team);
const selected = keys.map(key => {
  const bot = team.bots.find(candidate => candidate.key === key);
  const item = queue.items.find(candidate => candidate.bot === key);
  fail(bot && item && bot.mode === 'read-only' && item.kind !== 'implementation', 'READ_ONLY_TASK_REQUIRED');
  return { bot, item };
});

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

function promptFor({ bot, item }, continuationId) {
  return [
    `ONYX GROKBOT CONTINUATION ${continuationId}`,
    `Original task: ${item.id}`,
    `Organization: ${team.teamId}`,
    `Owner: ${bot.key} (read-only)` ,
    `Client candidate SHA: ${baseSha}`,
    'The prior pass has not yet produced a complete evidence packet. Finish this bounded read-only task now; do not launch a nested agent, wait for a Mac mount, or send another progress-only update.',
    `Use the exact task objective: ${item.objective}`,
    'Use the UI-SERVER-FEATURES-001 capability map when a server-facing claim appears. Label each claim proven, client-only, unavailable, or unknown; do not claim SESSION DROP, crash-durable MESSAGE_V2, mesh UI telemetry, unsupported CAP names, or ungated passkeys.',
    `Inspect only the declared evidence scope: ${item.paths.length > 0 ? item.paths.join(', ') : '(read-only source inspection; no owned files)'}. Do not edit UI source, /home/kain/onyx-server, dependencies, deployment, GitHub, or Legal workspace.`,
    'Return a complete packet with Scope, Changes, Evidence, Server contract, Risks, and Next steps. State the actual SHA/source used, mismatches, commands or browser evidence, expected versus actual defects, severity, and retest status. A missing candidate or unavailable browser is a risk, not a pass.',
    `END ONYX GROKBOT CONTINUATION ${continuationId}`,
  ].join('\n');
}

async function sendOne(backend, selectedTask) {
  const { bot, item } = selectedTask;
  const continuationId = `${item.id}-CONTINUE-001`;
  const receiptPath = path.join(receiptRoot, `${continuationId}.json`);
  if (fs.existsSync(receiptPath)) {
    const prior = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    if (prior.status === 'attempting') throw new Error(`${continuationId}:CONTINUATION_OUTCOME_UNCERTAIN`);
    return { taskId: item.id, bot: bot.key, status: 'already-sent' };
  }
  const receipt = { schemaVersion: 1, taskId: item.id, continuationId, bot: bot.key,
    baseSha, authenticationSource: 'existing local Grokbot/Cursor session', status: 'attempting',
    startedAt: new Date().toISOString() };
  const save = () => atomicWriteJson(receiptPath, receipt);
  fs.mkdirSync(receiptRoot, { recursive: true, mode: 0o700 });
  save();
  try {
    const records = await backend.list();
    const matches = records.filter(record => record.name === bot.name && !record.isGroup);
    fail(matches.length === 1, `${bot.key}:BOT_IDENTITY`);
    const result = await backend.send(bot.name, promptFor(selectedTask, continuationId), {
      clientNonce: digest(continuationId),
    });
    receipt.status = 'dispatched';
    receipt.remoteResultKeys = result?.result && typeof result.result === 'object' ? Object.keys(result.result).sort() : [];
    receipt.finishedAt = new Date().toISOString();
    save();
    return { taskId: item.id, bot: bot.key, status: 'dispatched' };
  } catch (error) {
    receipt.status = 'incomplete';
    receipt.error = { name: error?.name ?? 'Error', code: String(error?.message ?? 'UNKNOWN').slice(0, 120) };
    receipt.finishedAt = new Date().toISOString();
    save();
    throw error;
  }
}

try {
  fail(process.env.ONYX_GROKBOT_WORKSPACE === '/home/kain/onyx', 'WORKSPACE_BOUNDARY');
  fail(process.env.ONYX_GROKBOT_ISOLATION_ACK === 'SEPARATE_ONYX_GROKBOT_GATEWAY', 'ISOLATION_ACK_REQUIRED');
  fail(path.resolve(String(process.env.ONYX_GROKBOT_CREDENTIAL_FILE ?? '')) === GROKBOT_CREDENTIAL_FILE, 'GROKBOT_CREDENTIAL_SOURCE');
  const credential = loadGrokBotAccessToken(process.env);
  const result = await withCredentialEnv(credential.accessToken, async () => {
    const backend = await openBackend({ gateway: true });
    return Promise.all(selected.map(task => sendOne(backend, task)));
  });
  console.log(JSON.stringify({ status: 'dispatched', tasks: result }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
