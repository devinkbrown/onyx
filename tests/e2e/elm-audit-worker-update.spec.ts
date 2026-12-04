// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { WebSocketServer } from 'ws';
import { createWire } from './elm-audit-wire.mjs';

test.use({ ignoreHTTPSErrors: true });

async function loopbackCertificate() {
  const dir = await mkdtemp(join(tmpdir(), 'onyx-audit-tls-'));
  try {
    const keyPath = join(dir, 'key.pem');
    const certPath = join(dir, 'cert.pem');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
      '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', keyPath, '-out', certPath,
    ], { stdio: 'pipe', timeout: 10_000 });
    const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
    return { key, cert };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function checkUpdate(page: Page, context: BrowserContext, baseURL: string | undefined, withPeer: boolean) {
  if (!baseURL) throw new Error('Missing staged build origin');
  const [metadata, worker] = await Promise.all([
    fetch(new URL('/runtime-build.json', baseURL)).then(response => response.text()),
    fetch(new URL('/sw.js', baseURL)).then(response => response.text()),
  ]);
  const current = JSON.parse(metadata);
  const originalBuildId = current.buildCompatibility.buildId;
  const nextBuildId = createHash('sha256').update(metadata).digest('hex').slice(0, 32);
  const nextMetadata = JSON.stringify({
    ...current,
    buildCompatibility: { ...current.buildCompatibility, buildId: nextBuildId },
  });
  const nextWorker = worker.replace(metadata, nextMetadata);
  expect(nextWorker).not.toBe(worker);

  // Serve both build envelopes on one isolated origin. The installed worker
  // still fetches and verifies every shell asset through its normal code.
  let nextBuild = false;
  const origin = new URL(baseURL).origin;
  const wireHttp = createTlsServer(await loopbackCertificate());
  const server = createServer(async (request, response) => {
    try {
      const source = new URL(request.url ?? '/', origin);
      if (source.origin !== origin) { response.writeHead(400).end(); return; }
      if (nextBuild && source.pathname === '/sw.js') {
        response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(nextWorker);
      } else if (nextBuild && source.pathname === '/runtime-build.json') {
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(nextMetadata);
      } else {
        const upstream = await fetch(source);
        const headers = Object.fromEntries([...upstream.headers].filter(([name]) =>
          ['content-type', 'content-security-policy', 'cross-origin-opener-policy'].includes(name)));
        response.writeHead(upstream.status, headers).end(Buffer.from(await upstream.arrayBuffer()));
      }
    } catch {
      response.writeHead(502).end();
    }
  });
  await Promise.all([
    new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)),
    new Promise<void>(resolve => wireHttp.listen(0, '127.0.0.1', resolve)),
  ]);
  const testOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const wsUrl = `wss://127.0.0.1:${(wireHttp.address() as AddressInfo).port}/irc`;
  // A worker-controlled reload needs to open another real WebSocket. Stock
  // Firefox's Playwright interception only reached the first document here.
  const wireServer = new WebSocketServer({
    server: wireHttp, path: '/irc', maxPayload: 64 * 1024,
    verifyClient: ({ origin: requestOrigin }) => requestOrigin === testOrigin,
  });
  try {
    let socketCount = 0;
    wireServer.on('connection', socket => {
      socketCount += 1;
      socket.on('error', () => socket.terminate());
      createWire({ noAutoJoin: true }).handler({
        send: (line: string) => { if (socket.readyState === socket.OPEN) socket.send(line); },
        close: () => socket.close(),
        onMessage: (receive: (line: string) => void) => socket.on('message', (data, binary) => {
          if (!binary) receive(data.toString());
        }),
      });
    });
    const openRoom = async (tab: Page, nick: string) => {
      let navigations = 0;
      tab.on('framenavigated', frame => { if (frame === tab.mainFrame()) navigations += 1; });
      await tab.goto(`${testOrigin}/app/?${new URLSearchParams({ ws: wsUrl, nick, join: '#lounge' })}`);
      const conversation = tab.getByRole('region', { name: 'Conversation', exact: true });
      const composer = tab.getByLabel('Message', { exact: true });
      await expect(conversation).toHaveAttribute('data-conversation', '#lounge');
      await tab.evaluate(async () => { await navigator.serviceWorker.register('/sw.js', { scope: '/' }); });
      await expect.poll(() => tab.evaluate(() => navigator.serviceWorker.controller?.state), { timeout: 18_000 }).toBe('activated');
      const servedBuildId = () => tab.evaluate(async () =>
        (await (await fetch('/runtime-build.json')).json()).buildCompatibility.buildId);
      expect(await servedBuildId()).toBe(originalBuildId);
      return { tab, conversation, composer, servedBuildId, navigations: () => navigations };
    };
    const editor = await openRoom(page, 'pilotguest');
    const draft = 'I want to finish typing before Onyx reloads.';
    await editor.composer.fill(draft);
    const peer = withPeer ? await openRoom(await context.newPage(), 'pilotpeer') : editor;

    nextBuild = true;
    await peer.tab.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
    await expect.poll(() => peer.tab.evaluate(async () =>
      (await navigator.serviceWorker.getRegistration())?.waiting?.state)).toBe('installed');
    // Keep editing through the startup check as well as the visibility check.
    const stillEditing = expect(page.waitForEvent('framenavigated', {
      predicate: frame => frame === page.mainFrame(), timeout: 9000,
    })).rejects.toThrow(/Timeout/);
    if (withPeer) {
      await peer.tab.bringToFront();
      const blocked = await peer.tab.evaluate(async () => {
        const waiting = (await navigator.serviceWorker.getRegistration())?.waiting;
        return new Promise<boolean>(resolve => {
          const listener = (event: MessageEvent) => {
            if (event.source === waiting && event.data?.type === 'STATUS' && event.data.status === 'blocked-by-clients') finish(true);
          };
          const finish = (result: boolean) => {
            clearTimeout(timeout);
            navigator.serviceWorker.removeEventListener('message', listener);
            resolve(result);
          };
          const timeout = setTimeout(() => finish(false), 8000);
          navigator.serviceWorker.addEventListener('message', listener);
          document.dispatchEvent(new Event('visibilitychange'));
        });
      });
      expect(blocked).toBe(true);
    } else {
      await peer.tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    }
    await stillEditing;
    await expect(editor.composer).toHaveValue(draft);
    const tabs = withPeer ? [editor, peer] : [editor];
    for (const tab of tabs) {
      expect(tab.navigations()).toBe(1);
      expect(await tab.servedBuildId()).toBe(originalBuildId);
    }

    await page.bringToFront();
    await editor.composer.fill('');
    await expect.poll(() => socketCount, { timeout: 18_000 }).toBe(tabs.length * 2);
    for (const tab of tabs) {
      await expect.poll(tab.navigations, { timeout: 12_000 }).toBe(2);
      await expect(tab.conversation).toHaveAttribute('data-conversation', '#lounge');
      await expect(tab.composer).toHaveValue('');
      expect(await tab.servedBuildId()).toBe(nextBuildId);
    }
  } finally {
    for (const client of wireServer.clients) client.terminate();
    await new Promise<void>((resolve, reject) => wireServer.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    wireHttp.closeAllConnections();
    await Promise.all([
      new Promise<void>(resolve => server.close(() => resolve())),
      new Promise<void>(resolve => wireHttp.close(() => resolve())),
    ]);
  }
}

test('a waiting app update keeps the guest draft and reloads when editing ends', async ({ page, context, baseURL }) => {
  await checkUpdate(page, context, baseURL, false);
});

test('an idle tab waits for a draft in another tab and both reload onto the new build', async ({ page, context, baseURL }) => {
  await checkUpdate(page, context, baseURL, true);
});
