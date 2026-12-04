// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, it } from 'vitest';
import type { OwnerSnapshot, RequestId } from './contracts';
import { createWorkerLifecycle, type BuildCompatibility, type ClientActivationState } from './worker-lifecycle';

const SCHEMAS = { vault: 5, privateCrypto: 2, platform: 1, tabIntents: 1, localWorkspaces: 1 } as const;
const OLD_BUILD = 'a'.repeat(32);
const NEW_BUILD = 'b'.repeat(32);
const owner = { networkId: 'onyx-main', accountId: null, accountGeneration: 0, connectionGeneration: 0, physicalRef: null, ownerRef: 'owner-1' } as unknown as OwnerSnapshot;
const build: BuildCompatibility = { buildId: OLD_BUILD, protocolVersion: 1, storageSchemas: SCHEMAS, shellAssets: [], publicNavigationPaths: ['/app/'] };
const idle: ClientActivationState = { clientRef: 'client-1', buildId: OLD_BUILD, protocolVersion: 1, storageSchemas: SCHEMAS,
  hasUnsavedDraft: false, activeCall: false, pendingPrivateMutation: false, canActivate: true };
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => { for (let i = 0; i < 10; i += 1) await tick(); };

/**
 * A waiting worker that runs the real handshake shape: STATE_REQUEST to the
 * page, then 'activating', then skipWaiting. Per the SW spec the page sees
 * controllerchange while the worker is still 'activating'.
 */
class FakeWorker {
  state: ServiceWorkerState = 'installed';
  container!: FakeContainer;
  lose = false;
  postMessage(raw: unknown, transfer: Transferable[] = []): void {
    const message = raw as Record<string, unknown>;
    const port = transfer[0] as MessagePort | undefined;
    if (message.type === 'HELLO') {
      port?.postMessage({ schemaVersion: 1, type: 'STATUS', status: 'ready', buildId: NEW_BUILD, protocolVersion: 1, storageSchemas: SCHEMAS });
      return;
    }
    if (message.type !== 'REQUEST_ACTIVATION' || !port) return;
    void this.container.stateRequest(this, String(message.requestId), String(message.targetBuildId)).then(() => {
      port.postMessage({ schemaVersion: 1, type: 'STATUS', requestId: message.requestId, targetBuildId: message.targetBuildId,
        buildId: NEW_BUILD, status: 'activating', reason: null, pendingClients: 0, leaseIds: [] });
      setTimeout(() => this.container.activate(this), 5);
    });
  }
}

class FakeContainer {
  controller: ServiceWorker | null = null;
  readonly worker = new FakeWorker();
  readonly listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  readonly registration = { installing: null, waiting: this.worker as unknown as ServiceWorker, active: null } as unknown as ServiceWorkerRegistration;
  constructor() { this.worker.container = this; }
  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void { this.listeners.get(type)?.delete(listener); }
  async register(): Promise<ServiceWorkerRegistration> { return this.registration; }
  async getRegistration(): Promise<ServiceWorkerRegistration> { return this.registration; }
  dispatch(type: string, event: Partial<MessageEvent>): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event as MessageEvent);
  }
  /** The worker asks this page for its state over a fresh channel. */
  stateRequest(source: FakeWorker, requestId: string, targetBuildId: string): Promise<Record<string, unknown>> {
    const channel = new MessageChannel();
    return new Promise((resolve) => {
      channel.port1.onmessage = (event) => { channel.port1.close(); resolve(event.data as Record<string, unknown>); };
      this.dispatch('message', { data: { schemaVersion: 1, type: 'STATE_REQUEST', requestId: requestId.padEnd(16, '0'), targetBuildId },
        source: source as unknown as ServiceWorker, ports: [channel.port2] });
    });
  }
  /** skipWaiting: controller flips while the worker is still 'activating'. */
  activate(worker: FakeWorker): void {
    (this.registration as { waiting: ServiceWorker | null }).waiting = null;
    (this.registration as { active: ServiceWorker | null }).active = worker as unknown as ServiceWorker;
    worker.state = 'activating';
    this.controller = worker as unknown as ServiceWorker;
    this.dispatch('controllerchange', {});
  }
}

const disposers: Array<() => void> = [];
afterEach(() => { while (disposers.length) disposers.pop()!(); });

function lifecycle(container: FakeContainer) {
  const leases = { acquired: 0, released: 0 };
  const activatedBuilds: string[] = [];
  const service = createWorkerLifecycle({
    ownerSnapshot: () => owner, isCurrent: () => true, currentClientRef: 'client-1', timeoutMs: 250,
    platform: { serviceWorker: container as unknown as ServiceWorkerContainer, build } as never,
    acquireActivationLease: async () => { leases.acquired += 1; let done = false; return () => { if (!done) { done = true; leases.released += 1; } }; },
    onActivationCommitted: buildId => { activatedBuilds.push(buildId); },
  });
  disposers.push(() => service.dispose());
  service.reportClientState(idle);
  return { service, leases, activatedBuilds };
}
const req = (id: string) => ({ schemaVersion: 1 as const, requestId: id as RequestId, owner });

describe('worker lifecycle activation lease', () => {
  it('releases the lease and reports ready when controllerchange arrives while the worker is still activating', async () => {
    const container = new FakeContainer();
    const { service, leases } = lifecycle(container);
    expect((await service.register(req('register-000000001'))).status).toBe('waiting');
    const result = await service.requestActivation({ ...req('activate-000000001'), targetBuildId: NEW_BUILD, action: 'when-safe' });
    expect(container.worker.state).toBe('activating');
    expect(result.status).toBe('ready');
    expect(leases).toEqual({ acquired: 1, released: 1 });
  });

  it('recognizes a peer activation before local registration and reports the leased takeover once', async () => {
    const container = new FakeContainer();
    const { leases, activatedBuilds } = lifecycle(container);
    const reply = await container.stateRequest(container.worker, 'other-tab-request', NEW_BUILD);
    expect(reply.lease).not.toBeNull();
    expect(leases).toEqual({ acquired: 1, released: 0 });
    container.dispatch('controllerchange', {});
    expect(activatedBuilds).toEqual([]);
    container.activate(container.worker);
    expect(leases.released).toBe(1);
    container.dispatch('controllerchange', {});
    expect(activatedBuilds).toEqual([NEW_BUILD]);
  });

  it('releases on the activated worker\'s job-less ready broadcast', async () => {
    const container = new FakeContainer();
    const { service, leases } = lifecycle(container);
    await service.register(req('register-000000003'));
    await container.stateRequest(container.worker, 'other-tab-request', NEW_BUILD);
    container.dispatch('message', { data: { schemaVersion: 1, type: 'STATUS', status: 'ready', buildId: NEW_BUILD }, source: container.worker as unknown as ServiceWorker, ports: [] });
    expect(leases.released).toBe(1);
  });

  it('does not report a takeover when the requesting worker already controls the tab', async () => {
    const container = new FakeContainer();
    container.activate(container.worker);
    const { activatedBuilds, leases } = lifecycle(container);
    await container.stateRequest(container.worker, 'already-controlling', NEW_BUILD);
    container.dispatch('message', { data: { schemaVersion: 1, type: 'STATUS', status: 'ready', buildId: NEW_BUILD },
      source: container.worker as unknown as ServiceWorker, ports: [] });
    expect(leases.released).toBe(1);
    expect(activatedBuilds).toEqual([]);
  });

  it('releases the lease when it expires even if every STATUS is lost', async () => {
    const container = new FakeContainer();
    const { service, leases } = lifecycle(container);
    await service.register(req('register-000000004'));
    const reply = await container.stateRequest(container.worker, 'lost-status-request', NEW_BUILD);
    const validUntil = (reply.lease as { validUntil: number }).validUntil;
    await settle();
    expect(leases.released).toBe(0);
    // Still held just past validUntil: the worker's final check may have
    // passed a moment earlier and skipWaiting can still be in flight.
    await tick(Math.max(0, validUntil - Date.now()) + 50);
    expect(leases.released).toBe(0);
    await tick(1800);
    expect(leases.released).toBe(1);
  });
});
