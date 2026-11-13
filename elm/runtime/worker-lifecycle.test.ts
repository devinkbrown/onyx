// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerLifecycle, type ClientActivationState } from './worker-lifecycle';
import { makeAccountGeneration, makeConnectionGeneration, makeLocalPhysicalEpoch, makeNetworkId, makeOwnerRef, type OwnerSnapshot, type PlatformDeps } from './contracts';

const owner: OwnerSnapshot = {
  networkId: makeNetworkId('worker-network')!, accountId: 'alice' as OwnerSnapshot['accountId'],
  accountGeneration: makeAccountGeneration(1)!, connectionGeneration: makeConnectionGeneration(1)!,
  physicalRef: makeLocalPhysicalEpoch('0123456789abcdef0123456789abcdef')!, ownerRef: makeOwnerRef('abcdefghijklmnopqrstuv')!,
};
const schemas = { vault: 5, privateCrypto: 2, platform: 1, tabIntents: 1, localWorkspaces: 1 } as const;
const clientState: ClientActivationState = {
  clientRef: 'client-1', buildId: 'build-1', protocolVersion: 1, storageSchemas: schemas,
  hasUnsavedDraft: false, activeCall: false, pendingPrivateMutation: false, canActivate: true,
};
const REQUEST_ID = 'worker-request-0000000001';
const TARGET = 'build-2';

interface FakeWorker { state: string; posted: unknown[]; postMessage(message: unknown): void }
const fakeWorker = (state = 'installed'): FakeWorker => ({ state, posted: [], postMessage(message) { this.posted.push(message); } });
interface FakePort { posted: Array<Record<string, unknown>>; closed: boolean; postMessage(message: Record<string, unknown>): void; close(): void }
const fakePort = (): FakePort => ({ posted: [], closed: false, postMessage(message) { this.posted.push(message); }, close() { this.closed = true; } });

function harness() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const worker = fakeWorker();
  const container = {
    controller: worker as unknown,
    addEventListener(type: string, listener: (event: unknown) => void) {
      const set = listeners.get(type) ?? new Set(); set.add(listener); listeners.set(type, set);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) { listeners.get(type)?.delete(listener); },
  };
  let acquired = 0;
  let released = 0;
  const lifecycle = createWorkerLifecycle({
    ownerSnapshot: () => owner, isCurrent: () => true, currentClientRef: 'client-1', timeoutMs: 250,
    platform: { serviceWorker: container as unknown as ServiceWorkerContainer,
      build: { buildId: 'build-1', protocolVersion: 1, storageSchemas: schemas } } as unknown as PlatformDeps,
    acquireActivationLease: async () => { acquired += 1; return () => { released += 1; }; },
  });
  const emit = (type: string, event: unknown) => { for (const listener of [...(listeners.get(type) ?? [])]) listener(event); };
  const stateRequest = (source: unknown, requestId = REQUEST_ID) => {
    const port = fakePort();
    emit('message', { data: { schemaVersion: 1, type: 'STATE_REQUEST', requestId, targetBuildId: TARGET }, ports: [port], source });
    return port;
  };
  const workerStatus = (status: string, source: unknown = worker) =>
    emit('message', { data: { schemaVersion: 1, type: 'STATUS', status, buildId: TARGET, targetBuildId: TARGET, requestId: REQUEST_ID }, ports: [], source });
  return { lifecycle, worker, container, emit, stateRequest, workerStatus, listeners,
    get acquired() { return acquired; }, get released() { return released; } };
}
const flush = async () => { for (let index = 0; index < 5; index += 1) await new Promise(resolve => setTimeout(resolve, 0)); };

afterEach(() => { vi.restoreAllMocks(); });

describe('worker lifecycle activation lease', () => {
  it('acquires a lease for a state request from the controlling worker and reports the lease', async () => {
    const h = harness();
    h.lifecycle.reportClientState(clientState);
    const port = h.stateRequest(h.worker);
    await flush();
    expect(h.acquired).toBe(1);
    expect(port.closed).toBe(true);
    expect(port.posted).toHaveLength(1);
    expect(port.posted[0]).toMatchObject({ type: 'CLIENT_STATE', requestId: REQUEST_ID, state: { canActivate: true } });
    expect(port.posted[0]!.lease).toMatchObject({ id: expect.any(String) as string });
    h.lifecycle.dispose();
  });

  it('refuses a state request from a worker it does not know, without taking a lease', async () => {
    const h = harness();
    h.lifecycle.reportClientState(clientState);
    const port = h.stateRequest(fakeWorker());
    await flush();
    expect(h.acquired).toBe(0);
    expect(port.closed).toBe(true);
    expect(port.posted).toEqual([]);
    h.lifecycle.dispose();
  });

  it.each(['blocked-by-clients', 'cancelled', 'failed', 'ready'])('releases the lease on a %s STATUS from the lease worker', async (status) => {
    const h = harness();
    h.lifecycle.reportClientState(clientState);
    h.stateRequest(h.worker);
    await flush();
    h.workerStatus('activating');
    expect(h.released).toBe(0);
    h.workerStatus(status, fakeWorker());
    expect(h.released).toBe(0);
    h.workerStatus(status);
    expect(h.released).toBe(1);
    h.lifecycle.dispose();
    expect(h.released).toBe(1);
  });

  // controllerchange fires while the new worker is still 'activating' (SW
  // spec); the controller identity is what counts.
  it('releases on controllerchange only once the lease worker is the controller', async () => {
    const h = harness();
    h.lifecycle.reportClientState(clientState);
    h.stateRequest(h.worker);
    await flush();
    h.worker.state = 'installed';
    h.emit('controllerchange', {});
    expect(h.released).toBe(0);
    h.container.controller = fakeWorker('activating');
    h.worker.state = 'activating';
    h.emit('controllerchange', {});
    expect(h.released).toBe(0);
    h.container.controller = fakeWorker('activated');
    h.worker.state = 'activated';
    h.emit('controllerchange', {});
    expect(h.released).toBe(0);
    h.container.controller = h.worker;
    h.emit('controllerchange', {});
    expect(h.released).toBe(1);
    h.lifecycle.dispose();
  });

  it('stops advertising a lease once it has expired', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const h = harness();
    h.lifecycle.reportClientState(clientState);
    const first = h.stateRequest(h.worker);
    await flush();
    expect(first.posted[0]!.lease).not.toBeNull();
    now += 60_000;
    const second = h.stateRequest(h.worker);
    await flush();
    expect(h.acquired).toBe(1);
    expect(second.posted[0]).toMatchObject({ lease: null });
    h.lifecycle.dispose();
  });

  it('does not grant a second job a lease while one is held, and dispose releases and detaches', async () => {
    const h = harness();
    h.lifecycle.reportClientState(clientState);
    h.stateRequest(h.worker);
    await flush();
    const other = h.stateRequest(h.worker, 'worker-request-0000000002');
    await flush();
    expect(h.acquired).toBe(1);
    expect(other.posted[0]).toMatchObject({ lease: null, state: { canActivate: false } });
    h.lifecycle.dispose();
    expect(h.released).toBe(1);
    expect([...(h.listeners.get('message') ?? [])]).toHaveLength(0);
    expect([...(h.listeners.get('controllerchange') ?? [])]).toHaveLength(0);
  });
});
