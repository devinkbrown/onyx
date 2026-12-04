// Offline-only Onyx UI team control-plane primitives.
// Remote Grok Bot and Codex calls intentionally live outside this module.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const shaPattern = /^[0-9a-f]{7,64}$/i;
const hashPattern = /^[0-9a-f]{64}$/i;
const forbiddenPath = /(^|\/)(?:\.git|out|dist|node_modules|\.env[^/]*|.*\.key)(?:\/|$)/i;
const forbiddenRoot = /(?:\/home\/kain\/uber(?:\/|$)|\/home\/kain\/\.case(?:\/|$))/;

const fail = (condition, code) => { if (!condition) throw new Error(code); };
const digest = value => createHash('sha256').update(value).digest('hex');

function relativePath(value) {
  fail(typeof value === 'string' && value.trim(), 'PATH_REQUIRED');
  fail(!path.isAbsolute(value), 'RELATIVE_PATH_REQUIRED');
  const normalized = path.posix.normalize(value.replaceAll(path.sep, '/'));
  fail(normalized !== '.' && !normalized.startsWith('../') && normalized !== '..', 'PATH_ESCAPE');
  fail(!forbiddenPath.test(normalized), 'FORBIDDEN_PATH');
  return normalized;
}

function pathOverlap(left, right) {
  return left === right || left.startsWith(right + '/') || right.startsWith(left + '/');
}

export function validateManifest(team, {
  clientCheckout = '/home/kain/onyx',
  serverCheckout = '/home/kain/onyx-server',
} = {}) {
  fail(team && team.schemaVersion === 1 && team.teamId === 'onyx-ui-launch-20260910', 'MANIFEST_SCHEMA');
  fail(team.uiExecutionProvider === 'grokbot' && team.serverExecutionProvider === 'codex', 'PROVIDER_BOUNDARY');
  fail(team.grokbotExecution?.provider === 'grokbot' && team.grokbotExecution.command === 'gbot' &&
    team.grokbotExecution.mode === 'isolated-ui-session' && team.grokbotExecution.uiOwner === 'grokbot' &&
    team.grokbotExecution.verificationOwner === 'grokbot' &&
    team.grokbotExecution.maxConcurrentResearch === 6 && team.grokbotExecution.maxConcurrentQa === 6 &&
    team.grokbotExecution.remoteDispatch === 'disabled-by-default' &&
    team.grokbotExecution.legalIsolation === 'never-share-legal-session-or-receipts', 'GROKBOT_EXECUTION_BOUNDARY');
  fail(team.codexPolicy?.scope === 'server-only' &&
    team.codexPolicy.trigger === 'proven-client-observed-server-contract' &&
    team.codexPolicy.uiWork === 'excluded' &&
    team.codexPolicy.verificationWork === 'excluded-unless-explicitly-requested', 'CODEX_USAGE_BOUNDARY');
  fail(team.serverAwarenessPolicy?.status === 'grokbot-read-only-research' &&
    team.serverAwarenessPolicy.sourceCheckout === serverCheckout &&
    team.serverAwarenessPolicy.researchOwner === 'serverFeatures' &&
    team.serverAwarenessPolicy.writeOwner === 'codex-server-integrator' &&
    team.serverAwarenessPolicy.writeAccess === 'none' &&
    team.serverAwarenessPolicy.handoffTrigger === 'proven-client-observed-server-contract' &&
    typeof team.serverAwarenessPolicy.designRule === 'string' && team.serverAwarenessPolicy.designRule.trim(), 'SERVER_AWARENESS_BOUNDARY');
  fail(team.execution?.clientCheckout === clientCheckout && team.execution?.serverCheckout === serverCheckout &&
    team.execution.maxGroupMembers === 6 && team.execution.maxConcurrentWriters === 1 &&
    team.execution.deployment === 'disabled-by-default' && team.execution.productionWriter === './deploy.sh', 'EXECUTION_BOUNDARY');
  fail(typeof team.commonInstructions === 'string' && team.commonInstructions.includes('Do not touch /home/kain/uber') &&
    team.commonInstructions.includes('out/'), 'COMMON_BOUNDARY');
  fail(Array.isArray(team.bots) && team.bots.length >= 8 && Array.isArray(team.groups) && team.groups.length >= 4, 'ROSTER_SHAPE');

  const keys = new Set();
  const names = new Set();
  const writers = [];
  for (const bot of team.bots) {
    fail(bot && typeof bot.key === 'string' && bot.key.trim() && !keys.has(bot.key), 'BOT_KEY');
    fail(typeof bot.name === 'string' && bot.name.trim() && !names.has(bot.name.toLowerCase()), 'BOT_NAME');
    keys.add(bot.key); names.add(bot.name.toLowerCase());
    fail(['read-only', 'write', 'handoff-only'].includes(bot.mode), 'BOT_MODE');
    fail(Array.isArray(bot.ownedPaths), 'BOT_PATHS');
    const normalized = bot.ownedPaths.map(relativePath);
    if (bot.mode === 'write') {
      fail(normalized.length > 0, 'WRITER_SCOPE_EMPTY');
      writers.push({ key: bot.key, paths: normalized });
    } else fail(normalized.length === 0, 'NON_WRITER_SCOPE');
    for (const ownerPath of normalized) {
      fail(!forbiddenRoot.test(ownerPath), 'LEGAL_PATH_BOUNDARY');
      fail(!ownerPath.startsWith('src/lib/irc') && !ownerPath.startsWith('src/lib/store') &&
        !ownerPath.startsWith('src/lib/e2ee') && !ownerPath.startsWith('src/lib/vault') &&
        !ownerPath.startsWith('src/lib/cadence-media'), 'KERNEL_PATH_BOUNDARY');
    }
  }
  for (let i = 0; i < writers.length; i += 1) {
    for (let j = i + 1; j < writers.length; j += 1) {
      fail(!writers[i].paths.some(left => writers[j].paths.some(right => pathOverlap(left, right))), 'WRITER_OVERLAP');
    }
  }

  const groupNames = new Set();
  for (const group of team.groups) {
    fail(group && typeof group.key === 'string' && typeof group.name === 'string' && group.name.trim() &&
      !groupNames.has(group.name.toLowerCase()), 'GROUP_NAME');
    groupNames.add(group.name.toLowerCase());
    fail(Array.isArray(group.members) && group.members.length >= 2 && group.members.length <= 6 &&
      new Set(group.members).size === group.members.length && group.members.every(key => keys.has(key)), 'GROUP_MEMBERS');
  }
  const organization = team.organization;
  fail(organization?.name === 'Onyx Experience Organization' && organization.type === 'studio-network' &&
    organization.decisionOwner === 'grokbot-ui-launch-lead' && Array.isArray(organization.studios) &&
    organization.studios.length >= 6 && Array.isArray(organization.councils) && organization.councils.length >= 3 &&
    Array.isArray(organization.workflow) && organization.workflow.length >= 8, 'ORGANIZATION_SHAPE');
  const studioNames = new Set();
  const studioKeys = new Set();
  for (const studio of organization.studios) {
    fail(studio && typeof studio.key === 'string' && !studioKeys.has(studio.key) &&
      typeof studio.name === 'string' && studio.name.trim() && !studioNames.has(studio.name.toLowerCase()) &&
      keys.has(studio.lead) && Array.isArray(studio.members) && studio.members.length >= 2 && studio.members.length <= 6 &&
      studio.members.includes(studio.lead) && new Set(studio.members).size === studio.members.length &&
      studio.members.every(key => keys.has(key)) && Array.isArray(studio.outputs) && studio.outputs.length > 0, 'STUDIO_SHAPE');
    studioKeys.add(studio.key); studioNames.add(studio.name.toLowerCase());
  }
  const councilKeys = new Set();
  for (const council of organization.councils) {
    fail(council && typeof council.key === 'string' && !councilKeys.has(council.key) &&
      typeof council.name === 'string' && council.name.trim() && Array.isArray(council.chairs) &&
      council.chairs.length >= 2 && council.chairs.every(key => keys.has(key)) &&
      typeof council.purpose === 'string' && council.purpose.trim(), 'COUNCIL_SHAPE');
    councilKeys.add(council.key);
  }
  const qaTesters = team.bots.filter(bot => bot.role === 'qa-tester');
  fail(qaTesters.length >= 3 && qaTesters.every(bot => bot.mode === 'read-only' && bot.ownedPaths.length === 0), 'QA_ROSTER');
  const qaStudio = organization.studios.find(studio => studio.key === 'qa');
  fail(qaStudio && qaTesters.every(bot => qaStudio.members.includes(bot.key)), 'QA_STUDIO');
  const serverFeatures = team.bots.find(bot => bot.key === 'serverFeatures');
  fail(serverFeatures && serverFeatures.mode === 'read-only' && serverFeatures.ownedPaths.length === 0 &&
    serverFeatures.instructions.includes(serverCheckout) && /never edit/i.test(serverFeatures.instructions), 'SERVER_FEATURE_BOT');
  const serverResearch = team.groups.find(group => group.key === 'serverResearch');
  fail(serverResearch && serverResearch.members.includes('serverFeatures') &&
    serverResearch.members.length <= team.execution.maxGroupMembers, 'SERVER_FEATURE_GROUP');
  const serverStudio = organization.studios.find(studio => studio.key === 'serverAwareness');
  fail(serverStudio && serverStudio.lead === 'serverFeatures' && serverStudio.members.includes('serverFeatures'), 'SERVER_FEATURE_STUDIO');
  return {
    teamId: team.teamId,
    bots: team.bots.length,
    groups: team.groups.length,
    writers: writers.map(({ key, paths }) => ({ key, paths })),
    grokbot: `${team.grokbotExecution.provider}/${team.grokbotExecution.mode}`,
    qaTesters: qaTesters.map(bot => bot.key),
    studios: organization.studios.length,
    councils: organization.councils.length,
    deployment: team.execution.deployment,
  };
}

export function workKey({ taskId, baseSha, ownerKey, ownedPaths }) {
  fail(typeof taskId === 'string' && taskId.trim() && shaPattern.test(baseSha) &&
    typeof ownerKey === 'string' && ownerKey.trim() && Array.isArray(ownedPaths), 'INVALID_WORK');
  const paths = ownedPaths.map(relativePath).sort();
  return digest(JSON.stringify([taskId.trim(), baseSha.toLowerCase(), ownerKey.trim(), paths]));
}

export function duplicateWork(work, prior) {
  fail(Array.isArray(prior), 'INVALID_PRIORS');
  const key = workKey(work);
  return { workKey: key, duplicate: prior.some(item => workKey(item) === key) };
}

export function classifyReport(report, expected) {
  const result = { schemaVersion: 1, state: 'OBSERVATION_SCHEMA_HOLD', totalEntries: 0, candidates: 0,
    matchingEntries: 0, completeReports: 0, rejectedCandidates: 0 };
  fail(typeof expected?.taskId === 'string' && expected.taskId.trim() &&
    typeof expected.ownerKey === 'string' && expected.ownerKey.trim() && shaPattern.test(expected.baseSha) &&
    Array.isArray(expected.requiredSections) && expected.requiredSections.length > 0 &&
    expected.requiredSections.every(section => typeof section === 'string' && section.trim()) &&
    typeof expected.endMarker === 'string' && expected.endMarker.trim(), 'INVALID_EXPECTATION');
  if (!report || report.schemaVersion !== 1 || !Array.isArray(report.entries) || typeof report.truncated !== 'boolean') return result;
  if (report.entries.some(entry => !entry || !['user', 'assistant', 'tool'].includes(entry.role) ||
    typeof entry.id !== 'string' || !entry.id || typeof entry.text !== 'string')) return result;
  result.totalEntries = report.entries.length;
  const seen = new Set();
  for (const entry of report.entries) {
    if (entry.role !== 'assistant') continue;
    result.candidates += 1;
    if (entry.taskId !== expected.taskId || entry.ownerKey !== expected.ownerKey || entry.baseSha !== expected.baseSha) {
      result.rejectedCandidates += 1; continue;
    }
    result.matchingEntries += 1;
    const lines = entry.text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const markerAt = lines.indexOf(expected.endMarker);
    const headers = expected.requiredSections.map(section => lines.indexOf(section));
    const ordered = headers.every((index, position) => index >= 0 && (position === 0 || index > headers[position - 1]));
    const hasBodies = ordered && headers.every((index, position) => {
      const end = position + 1 < headers.length ? headers[position + 1] : markerAt;
      return end > index + 1 && lines.slice(index + 1, end).length > 0;
    });
    const valid = markerAt === lines.length - 1 && ordered && hasBodies;
    const entryHash = digest(entry.text);
    if (valid && !seen.has(entryHash)) { result.completeReports += 1; seen.add(entryHash); }
  }
  result.state = result.completeReports > 1 ? 'MULTIPLE_REPORTS_HOLD' :
    report.truncated ? 'TASK_OUTSIDE_OBSERVED_WINDOW' :
    result.completeReports === 1 ? 'REPORT_RECEIVED' :
    !result.totalEntries ? 'NO_ENTRIES_OBSERVED' :
    result.matchingEntries ? 'PARTIAL_REPORT' : 'NO_MATCHING_REPORT';
  return result;
}

export function validateServerHandoff(handoff) {
  fail(handoff && handoff.schemaVersion === 1 && typeof handoff.handoffId === 'string' &&
    /^ONYX-SERVER-[A-Z0-9-]+$/.test(handoff.handoffId), 'HANDOFF_ID');
  fail(shaPattern.test(handoff.clientBaseSha) && shaPattern.test(handoff.serverBaseSha), 'HANDOFF_SHA');
  fail(handoff.authorization === 'codex-server-integrator' && handoff.status === 'proposed', 'HANDOFF_AUTHORITY');
  fail(typeof handoff.requestedBehavior === 'string' && handoff.requestedBehavior.trim(), 'HANDOFF_BEHAVIOR');
  fail(Array.isArray(handoff.serverOwnedPaths) && handoff.serverOwnedPaths.length > 0, 'HANDOFF_PATHS');
  for (const ownerPath of handoff.serverOwnedPaths) {
    const normalized = relativePath(ownerPath);
    fail(/^(?:src|tests|tools|docs)\//.test(normalized), 'HANDOFF_SCOPE');
  }
  fail(Array.isArray(handoff.evidence) && handoff.evidence.length > 0 && handoff.evidence.every(item =>
    item && ['source', 'command', 'browser', 'test'].includes(item.kind) &&
    typeof item.location === 'string' && item.location.trim() && typeof item.result === 'string' && item.result.trim()), 'HANDOFF_EVIDENCE');
  const serialized = JSON.stringify(handoff);
  fail(!/(?:password|token|cookie|secret|privateKey|accessKey)/i.test(serialized), 'HANDOFF_SECRET');
  return { handoffId: handoff.handoffId, serverOwnedPaths: handoff.serverOwnedPaths, evidence: handoff.evidence.length };
}

export function validateWorkQueue(queue, team) {
  fail(queue && queue.schemaVersion === 1 && queue.teamId === team.teamId &&
    queue.owner === 'grokbot' && queue.serverPolicy?.status === 'excluded' &&
    queue.serverPolicy.owner === 'codex-server-integrator' &&
    queue.codexPolicy?.scope === 'server-only' && queue.codexPolicy.uiTasks === 'excluded' &&
    queue.codexPolicy.routineUiVerification === 'grokbot-owned' &&
    queue.usagePolicy?.serialWriters === 1 && queue.usagePolicy.reuseEvidence === true &&
    queue.usagePolicy.retestOnlyChangedSlices === true, 'QUEUE_BOUNDARY');
  fail(Array.isArray(queue.excludedBots) && queue.excludedBots.length === 1 &&
    queue.excludedBots[0] === 'serverBridge', 'QUEUE_SERVER_SCOPE');
  fail(queue.serverAwareness?.status === 'required' && queue.serverAwareness.owner === 'serverFeatures' &&
    queue.serverAwareness.sourceCheckout === team.execution.serverCheckout && queue.serverAwareness.writeAccess === 'none' &&
    typeof queue.serverAwareness.requiredOutput === 'string' && queue.serverAwareness.requiredOutput.trim(), 'QUEUE_SERVER_AWARENESS');
  fail(Array.isArray(queue.items) && queue.items.length >= team.bots.length - queue.excludedBots.length, 'QUEUE_SHAPE');
  const botKeys = new Set(team.bots.map(bot => bot.key));
  const ids = new Set();
  const assigned = new Set();
  const states = new Set(['queued', 'active', 'qa', 'blocked', 'done', 'needs-codex']);
  for (const item of queue.items) {
    fail(item && typeof item.id === 'string' && item.id.trim() && !ids.has(item.id) &&
      typeof item.studio === 'string' && item.studio.trim() && typeof item.bot === 'string' &&
      botKeys.has(item.bot) && !queue.excludedBots.includes(item.bot) && !assigned.has(item.bot) &&
      typeof item.kind === 'string' && item.kind.trim() && states.has(item.status) &&
      Array.isArray(item.paths) && item.paths.every(ownerPath => {
        const normalized = relativePath(ownerPath);
        return !normalized.startsWith('src/daemon') && !normalized.startsWith('server/') &&
          !normalized.startsWith('out/') && !normalized.startsWith('deploy');
      }) && typeof item.objective === 'string' && item.objective.trim(), 'QUEUE_ITEM');
    ids.add(item.id); assigned.add(item.bot);
  }
  return {
    teamId: queue.teamId,
    owner: queue.owner,
    items: queue.items.length,
    assignedBots: [...assigned],
    excludedBots: queue.excludedBots,
    active: queue.items.filter(item => item.status === 'active').map(item => item.id),
  };
}

export function atomicWriteJson(filename, value, { io = fs, nonce = randomUUID() } = {}) {
  fail(path.isAbsolute(filename) && /^[a-zA-Z0-9-]+$/.test(nonce), 'INVALID_OUTPUT');
  const serialized = JSON.stringify(value, null, 2);
  const temp = path.join(path.dirname(filename), `.${path.basename(filename)}.${nonce}.tmp`);
  let fd; let created = false; let renamed = false; let failure; let cleanupError;
  try {
    fd = io.openSync(temp, 'wx', 0o600); created = true;
    io.writeFileSync(fd, serialized + '\n'); io.fsyncSync(fd); io.closeSync(fd); fd = undefined;
    io.renameSync(temp, filename); created = false; renamed = true;
    const directory = io.openSync(path.dirname(filename), 'r');
    try { io.fsyncSync(directory); } finally { io.closeSync(directory); }
  } catch (error) {
    failure = error;
    if (renamed) { error.committed = true; error.durable = false; }
  }
  try { if (fd !== undefined) io.closeSync(fd); } catch (error) { cleanupError = error; }
  if (created) { try { io.unlinkSync(temp); } catch (error) { cleanupError ??= error; } }
  if (failure) { if (cleanupError) failure.cleanupError = cleanupError; throw failure; }
  if (cleanupError) throw cleanupError;
}
