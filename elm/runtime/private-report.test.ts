import { describe, expect, it, vi } from 'vitest';
import { createPrivateReport, type PrivateReportState } from './private-report';
import type { OwnerSnapshot, PrivateIngressEvent } from './contracts';

const owner = {
  networkId: 'test-network', accountId: 'alice', ownerRef: 'owner-a',
  accountGeneration: 1, connectionGeneration: 5, physicalRef: 'socket-a',
} as OwnerSnapshot;
const id = 'a'.repeat(32);
const receipt = 'b'.repeat(32);
const notice = (body: string, sourceKind: PrivateIngressEvent['sourceKind'] = 'server'): PrivateIngressEvent => ({
  owner, sourceKind, line: `:server.test NOTICE alice :${body}`,
});

function fixture() {
  const states: PrivateReportState[] = [];
  const send = vi.fn(() => ({ kind: 'transport-admitted' as const }));
  const scope = { owner };
  let nextId = 0;
  const report = createPrivateReport({
    isCurrent: candidate => candidate === scope.owner,
    currentEndpoint: () => 'ws-endpoint',
    currentServer: () => 'server.test',
    currentNick: () => 'alice',
    available: () => true,
    mint: () => ['a', 'c', 'd', 'e'][nextId++]!.repeat(32),
    send,
    emit: (_owner, state) => states.push(state),
  });
  return { scope, report, states, send };
}

describe('private community reporting', () => {
  it('requires a trusted recipient and correlates the durable receipt to the exact request', async () => {
    const { report, states, send } = fixture();
    report.info(owner, 'report-1');
    expect(report.consume(notice('REPORT INFO Moderators', 'user'))).toBe(false);
    await report.submit(owner, 'report-1', 'Bob', 'harassment', 'A sensitive note');
    expect(send.mock.calls).toHaveLength(1);
    expect(report.consume(notice('REPORT INFO Onyx moderators'))).toBe(true);
    expect(await report.submit(owner, 'report-1', 'Bob', 'harassment', 'A sensitive note')).toBe(true);
    expect(send).toHaveBeenLastCalledWith(owner, `REPORT SUBMIT ${id} Bob harassment :A sensitive note`);
    report.consume(notice(`REPORT STORED ${'b'.repeat(32)} ${receipt}`));
    expect(states.at(-1)?.status).toBe('sending');
    report.consume(notice(`REPORT STORED ${id} ${receipt}`));
    expect(states.at(-1)).toEqual({ flow: 'report-1', status: 'stored', recipient: 'Onyx moderators', receipt });
    expect(JSON.stringify(states)).not.toContain('A sensitive note');
    report.retire();
  });

  it('refuses another flow, oversized UTF-8 and stale ownership', async () => {
    const { report, states, send, scope } = fixture();
    report.info(owner, 'report-1');
    report.consume(notice('REPORT INFO Moderators'));
    expect(await report.submit(owner, 'report-2', 'Bob', 'other', '')).toBe(false);
    expect(await report.submit(owner, 'report-1', 'Bob', 'other', 'é'.repeat(121))).toBe(false);
    expect(states.at(-1)?.status).toBe('invalid');
    scope.owner = { ...owner, ownerRef: 'new-owner' as OwnerSnapshot['ownerRef'] };
    expect(await report.submit(owner, 'report-1', 'Bob', 'other', '')).toBe(false);
    expect(send.mock.calls).toHaveLength(1);
    report.retire();
  });

  it('reuses the attempted id across reconnect only for the same reviewed note', async () => {
    const { report, scope, send, states } = fixture();
    report.info(owner, 'report-1');
    report.consume(notice('REPORT INFO Community care'));
    await report.submit(owner, 'report-1', 'Bob', 'other', 'The note');
    report.consume({ owner, sourceKind: 'prefixless-protocol', line: 'FAIL REPORT UNAVAILABLE :Storage result unknown' });
    expect(states.at(-1)?.status).toBe('unknown');

    report.retire();
    scope.owner = { ...owner, ownerRef: 'new-owner' as OwnerSnapshot['ownerRef'] };
    report.info(scope.owner, 'report-2');
    report.consume({ ...notice('REPORT INFO Community care'), owner: scope.owner });
    expect(await report.submit(scope.owner, 'report-2', 'Bob', 'other', 'A different note')).toBe(false);
    expect(states.at(-1)?.status).toBe('retry-mismatch');
    expect(await report.submit(scope.owner, 'report-2', 'Bob', 'other', 'The note')).toBe(true);
    expect(send).toHaveBeenLastCalledWith(scope.owner, `REPORT SUBMIT ${id} Bob other :The note`);
    report.dispose();
  });
});
