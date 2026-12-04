// Read-only health probe for the isolated Onyx Grokbot roster.
// It never prints credentials, prompts, descriptions, or remote paths.
import { connectGateway, gatewayCall } from './vendor/grok-bot-cli/src/gateway.js';
import { GROKBOT_CREDENTIAL_FILE, loadGrokBotAccessToken } from './credential.mjs';
import team from './team.json' with { type: 'json' };

const required = (name) => {
  const value = String(process.env[name] ?? '').trim();
  if (!value) throw new Error(name);
  return value;
};

const names = ['CURSOR_ACCESS_TOKEN', 'GROK_BOT_ACCESS_TOKEN', 'SAND_ACCESS_TOKEN',
  'GROK_BOT_GATEWAY_URL', 'GROK_BOT_GATEWAY_TOKEN', 'SAND_HOST_GATEWAY_URL',
  'SAND_HOST_GATEWAY_TOKEN', 'SAND_GATEWAY_TOKEN', 'SAND_CLIENT_VERSION'];
const saved = new Map(names.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
const output = { schemaVersion: 1, teamId: team.teamId, status: 'unknown', agents: [], errors: [] };

try {
  required('ONYX_GROKBOT_WORKSPACE');
  if (process.env.ONYX_GROKBOT_WORKSPACE !== '/home/kain/onyx') throw new Error('WORKSPACE_BOUNDARY');
  if (process.env.ONYX_GROKBOT_ISOLATION_ACK !== 'SEPARATE_ONYX_GROKBOT_GATEWAY') throw new Error('ISOLATION_ACK_REQUIRED');
  if (process.env.ONYX_GROKBOT_CREDENTIAL_FILE !== GROKBOT_CREDENTIAL_FILE) throw new Error('GROKBOT_CREDENTIAL_SOURCE');
  const credential = loadGrokBotAccessToken(process.env);
  for (const name of names) delete process.env[name];
  process.env.CURSOR_ACCESS_TOKEN = credential.accessToken;
  process.env.SAND_CLIENT_VERSION = '0.44.0';

  const plannedNames = new Set(team.bots.map(bot => bot.name));
  const session = await connectGateway();
  const raw = await gatewayCall(session, 'listAgents', {});
  const records = Array.isArray(raw) ? raw : (raw.agents ?? []);
  output.agents = records
    .filter(record => plannedNames.has(record.name) && record.isGroup !== true)
    .map(record => ({
      name: record.name,
      isActive: record.isActive ?? null,
      isRunning: record.isRunning ?? null,
      isRunningTurn: record.isRunningTurn ?? null,
      newestEntryId: record.newestEntryId ?? null,
      lastActivityAt: record.lastActivityAt ?? null,
      lastTurnOutcome: record.lastTurnSettlement?.outcome ?? null,
      lastTurnErrorCode: record.lastTurnSettlement?.errorCode ?? null,
      lastTurnErrorRetryable: record.lastTurnSettlement?.errorRetryable ?? null,
    }));
  output.status = output.agents.length === team.bots.length ? 'roster-visible' : 'roster-incomplete';
  output.errors = output.agents
    .filter(agent => agent.lastTurnOutcome === 'error')
    .map(agent => ({ name: agent.name, code: agent.lastTurnErrorCode, retryable: agent.lastTurnErrorRetryable }));
  if (output.errors.some(error => error.retryable === false)) output.status = 'agent-error-nonretryable';
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = output.status === 'agent-error-nonretryable' ? 2 : 0;
} catch (error) {
  output.status = 'probe-failed';
  output.errors = [{ code: String(error?.message ?? 'UNKNOWN').slice(0, 120) }];
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = 1;
} finally {
  for (const name of names) delete process.env[name];
  for (const [name, value] of saved) process.env[name] = value;
}
