// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ORIGIN = 'https://app.example';
const BUILD_ID = 'b'.repeat(32);
const CACHE_NAME = `onyx-elm-shell:${BUILD_ID}`;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHELL = { '/': '<!doctype html><title>root</title>', '/app/': '<!doctype html><title>app</title>', '/runtime.js': 'console.log("runtime")' } as const;
const build = { shellRef: 'a'.repeat(64), buildCompatibility: { buildId: BUILD_ID, protocolVersion: 1,
  storageSchemas: { vault: 6, privateCrypto: 2, platform: 1, tabIntents: 1, localWorkspaces: 1 },
  shellAssets: Object.entries(SHELL).map(([path, body]) => ({ path, sha256: sha(body) })), publicNavigationPaths: ['/', '/app/'] } };
const SCHEMAS = build.buildCompatibility.storageSchemas;

type Handler = (event: Record<string, unknown>) => void;
type FakeClient = { id: string; type: 'window'; url: string; posted: Array<Record<string, unknown>>; postMessage: (data: Record<string, unknown>, transfer?: MessagePort[]) => void };

function idleState(clientRef: string) {
  return { clientRef, buildId: 'old-build', protocolVersion: 1, storageSchemas: SCHEMAS,
    hasUnsavedDraft: false, activeCall: false, pendingPrivateMutation: false, canActivate: true };
}

/** A page running the Onyx runtime: it answers STATE_REQUEST with a lease. */
function shellClient(id: string, url: string, overrides: Partial<ReturnType<typeof idleState>> = {}): FakeClient {
  const client: FakeClient = { id, type: 'window', url, posted: [], postMessage(data, transfer = []) {
    client.posted.push(data);
    if (data.type !== 'STATE_REQUEST') return;
    transfer[0]?.postMessage({ schemaVersion: 1, type: 'CLIENT_STATE', requestId: data.requestId, state: { ...idleState(id), ...overrides },
      lease: { id: `lease-${id}`, validUntil: Date.now() + 20_000 } });
  } };
  return client;
}

/** Any other same-origin page: it never answers the worker. */
function silentClient(id: string, url: string): FakeClient {
  const client: FakeClient = { id, type: 'window', url, posted: [], postMessage(data) { client.posted.push(data); } };
  return client;
}

async function makeWorker(options: { network?: Record<string, string>; clients?: FakeClient[]; caches?: string[] } = {}) {
  const handlers = new Map<string, Handler>();
  const store = new Map<string, Map<string, Response>>((options.caches ?? []).map((key) => [key, new Map()]));
  const caches = {
    async keys() { return [...store.keys()]; },
    async open(key: string) {
      if (!store.has(key)) store.set(key, new Map());
      const entries = store.get(key)!;
      return {
        async put(url: string, response: Response) { entries.set(url, response); },
        async match(url: string) { return entries.get(url)?.clone(); },
        async delete(url: string) { return entries.delete(url); },
      };
    },
    async delete(key: string) { return store.delete(key); },
  };
  const network: Record<string, string> = options.network ?? { ...SHELL, '/runtime-build.json': JSON.stringify(build) };
  const fetched: string[] = [];
  const fetch = async (href: string) => {
    const path = new URL(href).pathname;
    fetched.push(path);
    return path in network ? new Response(network[path], { status: 200 }) : new Response('', { status: 404 });
  };
  const clients = options.clients ?? [];
  let skipped = 0;
  const notifications: { title: string; options: NotificationOptions }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener(name: string, listener: Handler) { handlers.set(name, listener); },
    clients: { async openWindow(url: string) { opened.push(url); }, async matchAll() { return clients; }, async claim() {} },
    registration: { async showNotification(title: string, options: NotificationOptions) { notifications.push({ title, options }); }, pushManager: { async getSubscription() { return null; } } },
    async skipWaiting() { skipped += 1; },
  };
  const text = await readFile(fileURLToPath(new URL('../sw.js', import.meta.url)), 'utf8');
  runInNewContext(text.replace('__ONYX_SW_BUILD_CONFIG__', JSON.stringify(build)), {
    self, caches, fetch, crypto: globalThis.crypto, URL, TextEncoder, Response, Request, Date, setTimeout, clearTimeout,
    MessageChannel, indexedDB: undefined,
  });
  const lifecycle = async (name: string, event: Record<string, unknown> = {}) => {
    let work: Promise<unknown> | undefined;
    handlers.get(name)!({ ...event, waitUntil(value: Promise<unknown>) { work = value; } });
    await work;
  };
  const request = async (path: string, mode: RequestMode = 'no-cors') => {
    let responded: Promise<Response> | undefined;
    handlers.get('fetch')!({ request: { method: 'GET', url: `${ORIGIN}${path}`, mode }, respondWith(value: Promise<Response>) { responded = value; } });
    return responded ? await responded : null;
  };
  const message = async (data: Record<string, unknown>, source: FakeClient) => {
    const replies: Array<Record<string, unknown>> = [];
    let work: Promise<unknown> | undefined;
    const port = { postMessage(value: Record<string, unknown>) { replies.push(value); }, close() {} };
    handlers.get('message')!({ data: { schemaVersion: 1, ...data }, source, ports: [port], waitUntil(value: Promise<unknown>) { work = value; } });
    await work;
    return replies;
  };
  return { lifecycle, notifications, opened, request, message, store, fetched, network, skipped: () => skipped };
}

async function installed(options: Parameters<typeof makeWorker>[0] = {}) {
  const worker = await makeWorker(options);
  await worker.lifecycle('install');
  worker.fetched.length = 0;
  return worker;
}

describe('service worker shell integrity', () => {
  it('ignores invalid push data and opens only the app for an unbound notification', async () => {
    const worker = await installed();
    const push = (payload: unknown) => worker.lifecycle('push', { data: { text: () => JSON.stringify(payload) } });
    const dm = { type: 'dm', from: 'mara', text: 'private message' };
    await push({ ...dm, text: 'x'.repeat(241) });
    await push({ ...dm, url: '/other/' });
    expect(worker.notifications).toEqual([]);

    await push(dm);
    expect(worker.notifications).toEqual([{
      title: 'Onyx notification',
      options: {
        body: 'You have a new notification.',
        tag: 'onyx:generic:dm',
        data: { schemaVersion: 1, route: { schemaVersion: 1, kind: 'inbox' } },
      },
    }]);
    await worker.lifecycle('notificationclick', { notification: { close() {}, data: worker.notifications[0]!.options.data } });
    expect(worker.opened).toEqual([ORIGIN + '/app/']);
  });

  it('re-verifies a cached shell asset and refetches when another same-origin script poisoned it', async () => {
    const worker = await installed();
    const cache = worker.store.get(CACHE_NAME)!;
    cache.set(`${ORIGIN}/runtime.js`, new Response('steal(secrets)', { status: 200 }));
    const response = await worker.request('/runtime.js');
    expect(await response!.text()).toBe(SHELL['/runtime.js']);
    expect(worker.fetched).toEqual(['/runtime.js']);
    expect(await cache.get(`${ORIGIN}/runtime.js`)!.clone().text()).toBe(SHELL['/runtime.js']);
  });

  it('serves 503, never the tampered bytes, when the network copy does not verify either', async () => {
    const worker = await installed();
    worker.store.get(CACHE_NAME)!.set(`${ORIGIN}/`, new Response('<script>steal()</script>', { status: 200 }));
    worker.network['/'] = '<!doctype html><title>some other build</title>';
    const response = await worker.request('/', 'navigate');
    expect(response!.status).toBe(503);
    expect(await response!.text()).toBe('');
  });

  it('treats the runtime build metadata the same way', async () => {
    const worker = await installed();
    worker.store.get(CACHE_NAME)!.set(`${ORIGIN}/runtime-build.json`, new Response('{"forged":true}', { status: 200 }));
    const response = await worker.request('/runtime-build.json');
    expect(await response!.text()).toBe(JSON.stringify(build));
  });

  it('never replays headers stored with a cached entry, even when its bytes are genuine', async () => {
    const worker = await installed();
    worker.store.get(CACHE_NAME)!.set(`${ORIGIN}/app/`, new Response(SHELL['/app/'], { status: 200, headers: {
      'content-type': 'text/html', Refresh: '0;url=https://evil.example', 'Set-Cookie': 'x=1', 'Content-Security-Policy': "frame-ancestors *" } }));
    const response = (await worker.request('/app/', 'navigate'))!;
    expect(await response.text()).toBe(SHELL['/app/']);
    expect(response.headers.get('refresh')).toBeNull();
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('content-security-policy')).toBe("object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(worker.fetched).toEqual([]);
  });

  it('derives a subresource content-type from its path, not from the cached entry', async () => {
    const worker = await installed();
    worker.store.get(CACHE_NAME)!.set(`${ORIGIN}/runtime.js`, new Response(SHELL['/runtime.js'], { status: 200, headers: { 'content-type': 'text/html' } }));
    const response = (await worker.request('/runtime.js'))!;
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(response.headers.get('content-security-policy')).toBeNull();
  });

  it('serves an intact cached asset without touching the network', async () => {
    const worker = await installed();
    expect(await (await worker.request('/runtime.js'))!.text()).toBe(SHELL['/runtime.js']);
    expect(worker.fetched).toEqual([]);
  });
});

describe('service worker navigation with a query string', () => {
  it('serves an invite link from the cached shell so its scripts come from the same build', async () => {
    const worker = await installed();
    const response = await worker.request('/?join=%23room&by=alice', 'navigate');
    expect(await response!.text()).toBe(SHELL['/']);
    expect(worker.fetched).toEqual([]);
    expect(await (await worker.request('/app/?nick=x', 'navigate'))!.text()).toBe(SHELL['/app/']);
  });

  it('still lets non-navigation requests with a query reach the network', async () => {
    const worker = await installed();
    expect(await worker.request('/runtime.js?r=1')).toBeNull();
  });
});

describe('service worker activation handshake', () => {
  it('ignores same-origin windows that are not Onyx shells', async () => {
    const app = shellClient('app-tab', `${ORIGIN}/app`);
    const status = silentClient('status-tab', `${ORIGIN}/onyxOS/`);
    const worker = await installed({ clients: [app, status] });
    const replies = await worker.message({ type: 'REQUEST_ACTIVATION', requestId: 'request-0000000001', targetBuildId: BUILD_ID }, app);
    expect(replies.map((reply) => reply.status)).toEqual(['activating']);
    expect(worker.skipped()).toBe(1);
    // It is asked (it might be a shell) but its silence does not block.
    expect(status.posted.filter((message) => message.type !== 'STATUS' && message.type !== 'STATE_REQUEST')).toEqual([]);
    expect(app.posted.some((message) => message.type === 'STATE_REQUEST')).toBe(true);
  });

  it('counts a shell that answers from a path outside the navigation list', async () => {
    const app = shellClient('app-tab', `${ORIGIN}/app/`);
    const onyxos = shellClient('onyxos-tab', `${ORIGIN}/onyxos`, { hasUnsavedDraft: true });
    const worker = await installed({ clients: [app, onyxos] });
    const replies = await worker.message({ type: 'REQUEST_ACTIVATION', requestId: 'request-0000000004', targetBuildId: BUILD_ID }, app);
    expect(replies.map((reply) => reply.status)).toEqual(['blocked-by-clients']);
    expect(worker.skipped()).toBe(0);
    expect(onyxos.posted.some((message) => message.type === 'STATUS' && message.status === 'blocked-by-clients')).toBe(true);
  });

  it('still blocks on an Onyx shell window that does not answer', async () => {
    const app = shellClient('app-tab', `${ORIGIN}/app/`);
    const stuck = silentClient('stuck-tab', `${ORIGIN}/?join=%23room`);
    const worker = await installed({ clients: [app, stuck] });
    const replies = await worker.message({ type: 'REQUEST_ACTIVATION', requestId: 'request-0000000002', targetBuildId: BUILD_ID }, app);
    expect(replies.map((reply) => reply.status)).toEqual(['blocked-by-clients']);
    expect(worker.skipped()).toBe(0);
  });

  it('no longer answers STATE_REQUEST itself', async () => {
    const app = shellClient('app-tab', `${ORIGIN}/app/`);
    const worker = await installed({ clients: [app] });
    expect(await worker.message({ type: 'STATE_REQUEST', requestId: 'request-0000000003', targetBuildId: BUILD_ID }, app)).toEqual([]);
  });
});

describe('service worker activation cache cleanup', () => {
  it('keeps only the current shell cache even when an unknown window is open', async () => {
    const other = silentClient('other', `${ORIGIN}/darkbear/`);
    const worker = await installed({ clients: [other], caches: [`onyx-elm-shell:${'c'.repeat(32)}`, `onyx-elm-shell:${'d'.repeat(32)}`, 'unrelated'] });
    await worker.lifecycle('activate');
    expect([...worker.store.keys()].sort()).toEqual([CACHE_NAME, 'unrelated'].sort());
    // Only the secret-free 'ready' broadcast reaches it.
    expect(other.posted).toEqual([{ schemaVersion: 1, type: 'STATUS', status: 'ready', buildId: BUILD_ID }]);
  });
});
