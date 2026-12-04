import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import team from './team.json' with { type: 'json' };
import { validateManifest, workKey, duplicateWork, classifyReport, validateServerHandoff, validateWorkQueue, atomicWriteJson } from './control_plane.mjs';
import queue from './WORK_QUEUE.json' with { type: 'json' };

test('the UI roster is isolated and Grokbot-owned', () => {
  const summary = validateManifest(team);
  assert.equal(summary.grokbot, 'grokbot/isolated-ui-session');
  assert.equal(summary.deployment, 'disabled-by-default');
  assert.equal(summary.writers.length, 3);
  assert.deepEqual(summary.writers.map(item => item.key), ['website', 'shell', 'visual']);
  assert.equal(summary.studios, 10);
  assert.equal(summary.councils, 3);
  assert.deepEqual(summary.qaTesters, ['qaLead', 'qaFunctional', 'qaBrowser', 'qaA11y', 'qaVisual', 'qaPerformance']);
});

test('writer paths cannot overlap or enter client kernels', () => {
  assert.throws(() => validateManifest({ ...team, bots: team.bots.map(bot =>
    bot.key === 'release' ? { ...bot, mode: 'write', ownedPaths: ['src/shell'] } : bot) }), /WRITER_OVERLAP/);
  assert.throws(() => validateManifest({ ...team, bots: team.bots.map(bot =>
    bot.key === 'lead' ? { ...bot, mode: 'write', ownedPaths: ['src/lib/store'] } : bot) }), /KERNEL_PATH_BOUNDARY/);
  assert.throws(() => validateManifest({ ...team, commonInstructions: 'touch /home/kain/uber/.case and out/' }), /COMMON_BOUNDARY/);
});

test('work keys identify duplicate tasks deterministically', () => {
  const work = { taskId: 'ONYX-UI-1', baseSha: '177342f2', ownerKey: 'website', ownedPaths: ['src/routes'] };
  assert.equal(workKey(work), workKey({ ...work, ownedPaths: ['src/routes'] }));
  assert.equal(duplicateWork(work, [work]).duplicate, true);
  assert.equal(duplicateWork({ ...work, ownerKey: 'shell' }, [work]).duplicate, false);
});

test('reports require exact task identity, sections, and marker', () => {
  const expected = { taskId: 'ONYX-UI-1', ownerKey: 'website', baseSha: '177342f2',
    requiredSections: ['Scope', 'Changes', 'Evidence', 'Server contract', 'Risks', 'Next'], endMarker: 'END ONYX UI-1' };
  const text = 'Scope\npublic routes\nChanges\nnew copy\nEvidence\npnpm test\nServer contract\nnone\nRisks\nopen\nNext\nreview\nEND ONYX UI-1';
  const report = { schemaVersion: 1, truncated: false, entries: [{ id: 'a', role: 'assistant', ...expected, text }] };
  assert.equal(classifyReport(report, expected).state, 'REPORT_RECEIVED');
  assert.equal(classifyReport({ ...report, truncated: true }, expected).state, 'TASK_OUTSIDE_OBSERVED_WINDOW');
  assert.equal(classifyReport({ ...report, entries: [{ ...report.entries[0], ownerKey: 'shell' }] }, expected).state, 'NO_MATCHING_REPORT');
});

test('server handoffs are Codex-owned and evidence-backed', () => {
  const handoff = { schemaVersion: 1, handoffId: 'ONYX-SERVER-SESSION-1', clientBaseSha: '177342f2', serverBaseSha: 'ae78d490',
    authorization: 'codex-server-integrator', status: 'proposed', requestedBehavior: 'Preserve session continuity during the observed transition.',
    serverOwnedPaths: ['src/daemon/server.zig'], evidence: [{ kind: 'test', location: 'tests/e2e/app-shell/session-resume.spec.ts:1', result: 'reproduces the missing behavior' }] };
  assert.deepEqual(validateServerHandoff(handoff), { handoffId: handoff.handoffId, serverOwnedPaths: handoff.serverOwnedPaths, evidence: 1 });
  assert.throws(() => validateServerHandoff({ ...handoff, requestedBehavior: 'send token=secret' }), /HANDOFF_SECRET/);
  assert.throws(() => validateServerHandoff({ ...handoff, serverOwnedPaths: ['/home/kain/uber/private'] }), /RELATIVE_PATH_REQUIRED/);
});

test('the organization requires bounded studios and councils', () => {
  assert.throws(() => validateManifest({ ...team, organization: { ...team.organization, studios: [] } }), /ORGANIZATION_SHAPE/);
  assert.throws(() => validateManifest({ ...team, organization: { ...team.organization, studios: team.organization.studios.map((studio, index) =>
    index === 1 ? { ...studio, lead: 'unknown' } : studio) } }), /STUDIO_SHAPE/);
  assert.throws(() => validateManifest({ ...team, organization: { ...team.organization, councils: team.organization.councils.map((council, index) =>
    index === 0 ? { ...council, chairs: ['unknown', 'lead'] } : council) } }), /COUNCIL_SHAPE/);
});

test('QA testers cannot become writers or leave the QA studio', () => {
  assert.throws(() => validateManifest({ ...team, bots: team.bots.map(bot =>
    bot.key === 'qaFunctional' ? { ...bot, mode: 'write', ownedPaths: ['src/routes'] } : bot) }), /QA_ROSTER|WRITER_OVERLAP/);
  assert.throws(() => validateManifest({ ...team, bots: team.bots.map(bot =>
    bot.key === 'qaFunctional' ? { ...bot, ownedPaths: ['tests/e2e'] } : bot) }), /NON_WRITER_SCOPE/);
  assert.throws(() => validateManifest({ ...team, organization: { ...team.organization, studios: team.organization.studios.filter(studio => studio.key !== 'qa') } }), /QA_STUDIO/);
});

test('the saved queue keeps Grokbot UI work busy and excludes server work', () => {
  const summary = validateWorkQueue(queue, team);
  assert.equal(summary.owner, 'grokbot');
  assert.equal(summary.items, 17);
  assert.equal(summary.excludedBots[0], 'serverBridge');
  assert.equal(new Set(summary.assignedBots).size, 17);
  assert.ok(summary.assignedBots.includes('serverFeatures'));
  assert.equal(queue.serverAwareness.writeAccess, 'none');
  assert.throws(() => validateWorkQueue({ ...queue, excludedBots: [] }, team), /QUEUE_SERVER_SCOPE/);
  assert.throws(() => validateWorkQueue({ ...queue, items: [...queue.items, { ...queue.items[0], id: 'DUPLICATE' }] }, team), /QUEUE_ITEM/);
});

test('receipt writes are atomic and private by default', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onyx-ui-team-'));
  const target = path.join(root, 'receipt.json');
  atomicWriteJson(target, { status: 'prepared' }, { nonce: 'test-receipt' });
  assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), { status: 'prepared' });
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  fs.rmSync(root, { recursive: true, force: true });
});
