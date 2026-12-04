// Idempotently provision the Onyx-only Grokbot roster through the copied CLI.
// This creates missing Onyx identities only; it never updates or deletes records.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import team from './team.json' with { type: 'json' };
import { atomicWriteJson, validateManifest } from './control_plane.mjs';
import { isolatedRemoteConfig } from './dispatch.mjs';
import { openBackend } from './vendor/grok-bot-cli/src/commands.js';

process.umask(0o077);
const here = path.dirname(fileURLToPath(import.meta.url));
const receiptRoot = path.join(here, 'runtime', 'provision');
const mode = process.argv[2] ?? 'check';
if (!['check', 'create', 'verify'].includes(mode)) throw new Error('Use check, create, or verify.');

const fail = (condition, code) => { if (!condition) throw new Error(code); };
const digest = value => createHash('sha256').update(value).digest('hex');
const allPlanned = [...team.bots, ...team.groups];
const expectedDescription = item => `${team.commonInstructions}\n\nROLE OR TEAM:\n${item.instructions}`;
const isGroup = item => team.groups.includes(item);
const keyOf = name => String(name).trim().toLowerCase();

validateManifest(team);
fs.mkdirSync(receiptRoot, { recursive: true, mode: 0o700 });
const receiptPath = path.join(receiptRoot, `provision-${Date.now()}-${mode}.json`);
const receipt = {
  schemaVersion: 1,
  teamId: team.teamId,
  mode,
  startedAt: new Date().toISOString(),
  authenticationSource: 'existing local Grokbot/Cursor session',
  created: [],
  existing: [],
  verified: 0,
  status: 'started',
};
const save = () => atomicWriteJson(receiptPath, receipt);

function relevantRecords(records) {
  const byName = new Map();
  for (const record of records) {
    const key = keyOf(record.name);
    if (byName.has(key)) throw new Error('REMOTE_DUPLICATE_NAME');
    byName.set(key, record);
  }
  for (const record of records) {
    if (/^onyx (?:ui|qa) - /i.test(record.name) && !allPlanned.some(item => keyOf(item.name) === keyOf(record.name))) {
      throw new Error('UNPLANNED_ONYX_IDENTITY');
    }
  }
  return byName;
}

function preflight(byName) {
  for (const item of allPlanned) {
    const record = byName.get(keyOf(item.name));
    if (!record) continue;
    fail(record.name === item.name, 'IDENTITY_CASE_MISMATCH');
    fail(record.isGroup === isGroup(item), 'IDENTITY_KIND_CONFLICT');
    fail(record.description === expectedDescription(item), 'IDENTITY_DESCRIPTION_CONFLICT');
    if (!isGroup(item)) fail(record.title === item.title, 'IDENTITY_TITLE_CONFLICT');
    receipt.existing.push({ name: record.name, id: record.id, kind: isGroup(item) ? 'group' : 'bot' });
  }
}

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

async function verify(backend) {
  const records = await backend.list();
  const byName = relevantRecords(records);
  const botIds = new Map();
  for (const bot of team.bots) {
    const record = byName.get(keyOf(bot.name));
    fail(record && !record.isGroup && record.name === bot.name && record.title === bot.title &&
      record.description === expectedDescription(bot), 'BOT_VERIFY');
    botIds.set(bot.key, record.id);
  }
  for (const group of team.groups) {
    const record = byName.get(keyOf(group.name));
    const expectedMembers = group.members.map(key => botIds.get(key)).sort();
    fail(record && record.isGroup && record.name === group.name && record.description === expectedDescription(group) &&
      JSON.stringify([...record.memberIds].sort()) === JSON.stringify(expectedMembers), 'GROUP_VERIFY');
  }
  receipt.verified = allPlanned.length;
  return { records: records.length };
}

async function readOnly() {
  const config = isolatedRemoteConfig(process.env);
  fail(config.status === 'ready' && config.authMode === 'cursor-access-token', 'ISOLATED_CONFIG');
  return withCredentialEnv(config.accessToken, async () => {
    const backend = await openBackend({ gateway: true });
    const records = await backend.list();
    const byName = relevantRecords(records);
    preflight(byName);
    if (mode === 'verify') await verify(backend);
    receipt.status = mode === 'verify' ? 'verified' : 'check-complete';
    return { records: records.length };
  });
}

async function create() {
  const config = isolatedRemoteConfig(process.env);
  fail(config.status === 'ready' && config.authMode === 'cursor-access-token', 'ISOLATED_CONFIG');
  return withCredentialEnv(config.accessToken, async () => {
    const backend = await openBackend({ gateway: true });
    let records = await backend.list();
    let byName = relevantRecords(records);
    preflight(byName);
    const ids = new Map();
    for (const bot of team.bots) {
      let record = byName.get(keyOf(bot.name));
      if (!record) {
        receipt.attempting = { method: 'createAgent', kind: 'bot', name: bot.name };
        save();
        record = await backend.createAgent({ name: bot.name, title: bot.title, description: expectedDescription(bot) });
        fail(record?.id, 'CREATE_BOT_IDENTITY');
        receipt.created.push({ name: record.name, id: record.id, kind: 'bot', descriptionSha256: digest(record.description) });
        delete receipt.attempting;
        save();
        records = await backend.list();
        byName = relevantRecords(records);
        record = byName.get(keyOf(bot.name));
      }
      fail(record && !record.isGroup && record.name === bot.name && record.title === bot.title &&
        record.description === expectedDescription(bot), 'BOT_READBACK');
      ids.set(bot.key, record.id);
    }
    for (const group of team.groups) {
      let record = byName.get(keyOf(group.name));
      if (!record) {
        receipt.attempting = { method: 'createGroup', kind: 'group', name: group.name };
        save();
        record = await backend.createGroup({ name: group.name, description: expectedDescription(group),
          memberIds: group.members.map(key => ids.get(key)) });
        fail(record?.id, 'CREATE_GROUP_IDENTITY');
        receipt.created.push({ name: record.name, id: record.id, kind: 'group', descriptionSha256: digest(record.description) });
        delete receipt.attempting;
        save();
        records = await backend.list();
        byName = relevantRecords(records);
        record = byName.get(keyOf(group.name));
      }
      fail(record && record.isGroup && record.name === group.name && record.description === expectedDescription(group) &&
        JSON.stringify([...record.memberIds].sort()) === JSON.stringify(group.members.map(key => ids.get(key)).sort()), 'GROUP_READBACK');
    }
    await verify(backend);
    receipt.status = 'verified';
    return { records: records.length };
  });
}

try {
  const result = mode === 'create' ? await create() : await readOnly();
  receipt.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify({ status: receipt.status, mode, created: receipt.created.length,
    existing: receipt.existing.length, verified: receipt.verified, remoteRecords: result.records,
    receipt: receiptPath }));
} catch (error) {
  receipt.status = 'incomplete';
  receipt.error = { name: error?.name ?? 'Error', code: String(error?.message ?? 'UNKNOWN').slice(0, 120) };
  receipt.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify({ status: receipt.status, mode, created: receipt.created.length,
    existing: receipt.existing.length, verified: receipt.verified, receipt: receiptPath,
    recovery: receipt.attempting ? 'verify-before-retry' : 'inspect-receipt' }));
  process.exitCode = 1;
}
