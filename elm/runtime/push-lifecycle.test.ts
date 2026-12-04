import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserNotificationAdapter, createPushLifecycle, type PlatformPrivateStore, type PrivatePushBinding } from './push-lifecycle';
import { makeAccountGeneration, makeConnectionGeneration, makeLocalPhysicalEpoch, makeNetworkId, makeOwnerRef, makeRequestId, type EndpointId, type OwnerSnapshot, type PlatformDeps } from './contracts';

const owner: OwnerSnapshot = {
  networkId: makeNetworkId('push-network')!, accountId: 'alice' as OwnerSnapshot['accountId'],
  accountGeneration: makeAccountGeneration(1)!, connectionGeneration: makeConnectionGeneration(1)!,
  physicalRef: makeLocalPhysicalEpoch('0123456789abcdef0123456789abcdef')!, ownerRef: makeOwnerRef('abcdefghijklmnopqrstuv')!,
};
const node = 'wss://push.test/ws' as EndpointId;

function memoryStore(): PlatformPrivateStore {
  const bindings = new Map<string, PrivatePushBinding>();
  return {
    async getBinding(_owner, at) { return bindings.get(at) ?? null; },
    async putBinding(_owner, binding) { bindings.set(binding.node, binding); },
    async deleteBinding(_owner, at) { bindings.delete(at); },
    async listBindings() { return [...bindings.values()]; },
    async putReconcileTask() {},
    async clearReconcileTask() {},
    async readWorkerSettings() { return { id: 'worker', schemaVersion: 1, previewPolicy: 'private' }; },
    async writeWorkerSettings() {},
  };
}

function harness(serviceWorker: ServiceWorkerContainer, sendWebPush: PlatformDeps['privateSendWebPush'] = () => ({ kind: 'blocked', reason: 'offline' })) {
  const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const schedule = (fn: () => void, ms: number) => {
    const timer = { fn, ms, cancelled: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  };
  const platform = {
    serviceWorker,
    notifications: {
      supported: () => true, permission: () => 'granted' as const, requestPermission: async () => 'granted' as const,
      closeOwnedNotifications: async () => {}, show: async () => {},
    },
    privateStore: memoryStore(),
    now: () => 0,
    schedule,
    build: {} as PlatformDeps['build'],
    endpoint: () => node,
    getPushConfig: () => ({ enabled: true, vapidPublicKey: new Uint8Array([4, 1, 2, 3]), node }),
    privateSendWebPush: sendWebPush,
  } satisfies PlatformDeps;
  const lifecycle = createPushLifecycle({ ownerSnapshot: () => owner, isCurrent: () => true, platform, timeoutMs: 1000 });
  const fireDue = () => { for (const timer of timers.splice(0)) if (!timer.cancelled) timer.fn(); };
  return { lifecycle, fireDue, timers };
}
const intent = (suffix: string) => ({ schemaVersion: 1 as const, requestId: makeRequestId(`push-request-${suffix}-000000000`)!, owner, consent: 'explicit-user' as const, preview: 'private' as const });
const flush = async () => { for (let index = 0; index < 5; index += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
const neverReady = () => ({ ready: new Promise<ServiceWorkerRegistration>(() => {}) }) as unknown as ServiceWorkerContainer;

afterEach(() => { vi.useRealTimers(); });

describe('push lifecycle with a service worker that never activates', () => {
  it('settles enable after the deadline and releases the mutation lock', async () => {
    const h = harness(neverReady());
    const waitForDeadline = () => vi.waitFor(() => {
      expect(h.timers.some(timer => timer.ms === 1000 && !timer.cancelled)).toBe(true);
    });
    const first = h.lifecycle.enable(intent('a'));
    await waitForDeadline();
    h.fireDue();
    await expect(first).resolves.toMatchObject({ reason: 'subscription-failed' });
    const second = h.lifecycle.enable(intent('b'));
    await waitForDeadline();
    h.fireDue();
    await expect(second).resolves.toMatchObject({ reason: 'subscription-failed' });
    h.lifecycle.dispose();
  });

  it('settles disable and reconcile instead of hanging on the local subscription lookup', async () => {
    const h = harness(neverReady());
    const disabled = h.lifecycle.disable(intent('c'));
    await flush();
    h.fireDue();
    await expect(disabled).resolves.toMatchObject({ reason: 'storage-unavailable' });
    const reconciled = h.lifecycle.reconcile(intent('d'));
    await flush(); h.fireDue(); await flush(); h.fireDue();
    await expect(reconciled).resolves.toMatchObject({ reason: 'storage-unavailable' });
    h.lifecycle.dispose();
  });

  it('bounds the notification adapter on a never-ready worker', async () => {
    vi.useFakeTimers();
    const adapter = createBrowserNotificationAdapter(neverReady(), null, 500);
    const shown = adapter.show({ title: 't', body: 'b', tag: 'onyx:x:1', route: null, previewPolicy: 'private' });
    const closed = adapter.closeOwnedNotifications(owner.ownerRef);
    const shownResult = shown.then(() => 'resolved', () => 'rejected');
    const closedResult = closed.then(() => 'resolved', () => 'rejected');
    await vi.advanceTimersByTimeAsync(600);
    await expect(shownResult).resolves.toBe('rejected');
    await expect(closedResult).resolves.toBe('rejected');
  });
});

describe('push lifecycle with a slow browser subscribe', () => {
  it('unsubscribes a subscription that arrives after the subscribe deadline', async () => {
    let resolveSubscribe: ((value: unknown) => void) | null = null;
    let unsubscribed = 0;
    const subscription = { endpoint: 'https://push.example/late', unsubscribe: async () => { unsubscribed += 1; return true; }, toJSON: () => ({}) };
    const registration = { pushManager: { getSubscription: async () => null,
      subscribe: () => new Promise(resolve => { resolveSubscribe = resolve; }) } };
    const h = harness({ ready: Promise.resolve(registration) } as unknown as ServiceWorkerContainer);
    const enabling = h.lifecycle.enable(intent('g'));
    for (let index = 0; index < 50 && resolveSubscribe === null; index += 1) await flush();
    expect(resolveSubscribe).not.toBeNull();
    h.fireDue();
    await expect(enabling).resolves.toMatchObject({ reason: 'subscription-failed' });
    expect(unsubscribed).toBe(0);
    resolveSubscribe!(subscription);
    await flush();
    expect(unsubscribed).toBe(1);
    h.lifecycle.dispose();
  });
});

describe('push lifecycle server settlement', () => {
  const readyWorker = () => {
    const subscription = { endpoint: 'https://push.example/endpoint-1', unsubscribe: async () => true, toJSON: () => ({}) };
    const registration = { pushManager: { getSubscription: async () => null, subscribe: async () => subscription } };
    return { ready: Promise.resolve(registration) } as unknown as ServiceWorkerContainer;
  };
  const enableWithReply = async (reply: { command: 'NOTICE' | 'FAIL'; failedCommand: string | null; message: string; authenticated: boolean }) => {
    let sent = 0;
    const h = harness(readyWorker(), () => { sent += 1; return { kind: 'transport-admitted' }; });
    const enabling = h.lifecycle.enable(intent('e'));
    for (let index = 0; index < 50 && sent === 0; index += 1) await flush();
    expect(sent).toBe(1);
    h.lifecycle.onServerReply({ ...reply, failureCode: null, owner, node });
    const result = await enabling;
    h.lifecycle.dispose();
    return result;
  };

  it('registers only on the exact authenticated success notice', async () => {
    await expect(enableWithReply({ command: 'NOTICE', failedCommand: null, message: 'WEBPUSH: subscription stored', authenticated: true }))
      .resolves.toMatchObject({ serverRegistration: 'registered', reason: null });
  });

  it('reports a server rejection on FAIL WEBPUSH', async () => {
    await expect(enableWithReply({ command: 'FAIL', failedCommand: 'WEBPUSH', message: 'nope', authenticated: true }))
      .resolves.toMatchObject({ serverRegistration: 'failed', reason: 'server-rejected' });
  });

  it('ignores an unauthenticated success notice and settles unknown on the deadline', async () => {
    let sent = 0;
    const h = harness(readyWorker(), () => { sent += 1; return { kind: 'transport-admitted' }; });
    const enabling = h.lifecycle.enable(intent('f'));
    for (let index = 0; index < 50 && sent === 0; index += 1) await flush();
    h.lifecycle.onServerReply({ command: 'NOTICE', failedCommand: null, failureCode: null, message: 'WEBPUSH: subscription stored', owner, node, authenticated: false });
    h.fireDue();
    await expect(enabling).resolves.toMatchObject({ serverRegistration: 'unknown', reason: 'timeout-unknown' });
    h.lifecycle.dispose();
  });
});

