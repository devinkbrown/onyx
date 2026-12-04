// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDirServer, resolveDirRequest } from './serve-dir.mjs';
import { SHELL_HEADER_CSP } from './shell-csp.mjs';

let parent;
let root;
let server;
let port;

// fetch() normalises `..`; send the raw request line like any local process could.
function rawGet(path) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  parent = mkdtempSync(join(tmpdir(), 'onyx-serve-dir-'));
  root = join(parent, 'dist');
  mkdirSync(join(root, 'assets'), { recursive: true });
  mkdirSync(join(root, 'invite'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><script>boot()</script><title>shell</title>');
  writeFileSync(join(root, 'assets', 'chunk.js'), 'chunk');
  writeFileSync(join(root, 'invite', 'index.html'), '<!doctype html><title>invite document</title>');
  writeFileSync(join(parent, 'secret.txt'), 'outside the served root');
  server = createDirServer(root);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

describe('serve-dir (pnpm dev / preview / e2e server)', () => {
  it('never serves a file outside the root through an encoded traversal', async () => {
    const res = await rawGet('/..%2fsecret.txt');
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('outside the served root');
    expect(resolveDirRequest(root, '/..%2f..%2fetc%2fpasswd').status).toBe(403);
    expect(resolveDirRequest(root, '/%2e%2e/secret.txt').status).toBe(403);
  });

  it('answers a malformed escape with 400 and keeps serving', async () => {
    expect((await rawGet('/%E0%A4%A')).status).toBe(400);
    expect((await rawGet('/a%00b')).status).toBe(400);
    const res = await rawGet('/');
    expect(res.status).toBe(200);
    expect(res.body).toContain('<title>shell</title>');
  });

  it('keeps the SPA fallback and sends the shell CSP outside /assets/', async () => {
    const route = await rawGet('/app/?nick=x');
    expect(route.body).toContain('<title>shell</title>');
    // The header is the build-independent layer; script hashes live in the
    // document's own <meta> policy.
    expect(route.headers['content-security-policy']).toBe(SHELL_HEADER_CSP);
    expect(route.headers['cross-origin-opener-policy']).toBe('same-origin');
    const asset = await rawGet('/assets/chunk.js');
    expect(asset.body).toBe('chunk');
    expect(asset.headers['content-security-policy']).toBeUndefined();
  });

  it('serves the materialized route document for precache and invite navigation', async () => {
    const precache = await rawGet('/invite/');
    expect(precache.body).toBe('<!doctype html><title>invite document</title>');
    expect((await rawGet('/invite/?join=%23room')).body).toBe(precache.body);
  });
});
