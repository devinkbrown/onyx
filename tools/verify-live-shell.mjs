#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Verify that every precached shell asset served at a public origin matches the
// SHA-256 recorded in that origin's sw.js. One mismatch fails the service-worker
// install, which leaves returning visitors on their previous build.
// Usage: node tools/verify-live-shell.mjs https://eshmaki.me
import { createHash } from 'node:crypto';

const origin = new URL(process.argv[2] ?? 'https://eshmaki.me').origin;
const get = async (path) => {
  const response = await fetch(new URL(path, origin), { cache: 'no-store', headers: { 'cache-control': 'no-cache' } });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};
const sw = new TextDecoder().decode(await get('/sw.js'));
const match = /const BUILD_ENVELOPE = (\{.*?\});\n/su.exec(sw);
if (!match) { console.error('sw.js has no build envelope'); process.exit(2); }
const envelope = JSON.parse(match[1]);
const failures = [];
for (const asset of envelope.buildCompatibility.shellAssets) {
  try {
    const digest = createHash('sha256').update(await get(asset.path)).digest('hex');
    if (digest !== asset.sha256.toLowerCase()) failures.push(`${asset.path}: hash mismatch`);
  } catch (error) { failures.push(String(error.message ?? error)); }
}
const metadata = new TextDecoder().decode(await get('/runtime-build.json'));
if (metadata !== JSON.stringify(envelope)) failures.push('/runtime-build.json: does not match the sw.js envelope');
// Shell documents carry their script policy as a build-stamped <meta>, and
// nginx adds the build-independent header layer (ops/nginx/eshmaki-server.conf;
// a header failure here usually means nginx was not reloaded).
for (const path of ['/', '/app/']) {
  try {
    const response = await fetch(new URL(path, origin), { cache: 'no-store', headers: { 'cache-control': 'no-cache' } });
    const body = await response.text();
    const csp = response.headers.get('content-security-policy') ?? '';
    if (!/<meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'self' 'sha256-/u.test(body)) failures.push(`${path}: no shell CSP <meta>`);
    for (const directive of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) {
      if (!csp.includes(directive)) failures.push(`${path}: Content-Security-Policy header lacks ${directive} (reload nginx?)`);
    }
    if (/sha256-/u.test(csp)) failures.push(`${path}: Content-Security-Policy header names script hashes; it must stay build-independent`);
    if (response.headers.get('cross-origin-opener-policy') !== 'same-origin') failures.push(`${path}: Cross-Origin-Opener-Policy is not same-origin (reload nginx?)`);
  } catch (error) { failures.push(`${path}: ${String(error.message ?? error)}`); }
}
console.log(`build ${envelope.buildCompatibility.buildId}: ${envelope.buildCompatibility.shellAssets.length} shell assets checked, ${failures.length} failure(s)`);
for (const failure of failures) console.log(`  FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
