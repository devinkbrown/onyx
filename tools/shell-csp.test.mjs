// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment node
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHELL_HEADER_CSP, injectShellCspMeta, inlineScriptHashes, nginxCspProblems, nodeProbeOrigins, parseCsp, shellCsp } from './shell-csp.mjs';
import { ELM_ROUTE_ENTRYPOINTS, stampElmNotFoundMetadata, stampElmRouteMetadata } from './materialize-elm-routes.mjs';
import { stampShellCsp } from './build-elm-site.mjs';

const ROOT = new URL('..', import.meta.url);
const indexHtml = readFileSync(new URL('elm/index.html', ROOT), 'utf8');
const nginxConfPath = new URL('ops/nginx/eshmaki-server.conf', ROOT);
const nginxConf = readFileSync(nginxConfPath, 'utf8');

function metaPolicy(html) {
  const match = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/u.exec(html);
  return match ? Object.fromEntries(parseCsp(match[1])) : null;
}

describe('shell content security policy', () => {
  it('lets the latency probe reach every mesh node in Nodes.elm, and nothing else over https', () => {
    expect(nodeProbeOrigins('[ { id = "b", host = "eshmaki.me", wss = "wss://eshmaki.me:8080" }\n    , { id = "c", host = "node.example", wss = "wss://node.example" } ]'))
      .toEqual(['https://eshmaki.me', 'https://node.example']);
    expect(() => nodeProbeOrigins('{ id = "x", host = "a b", wss = "wss://x" }')).toThrow();
    const connect = Object.fromEntries(parseCsp(shellCsp(indexHtml)))['connect-src'];
    expect(connect).toContain('https://eshmaki.me');
    expect(connect).not.toContain('https:');
  });

  it('hashes only inline scripts', () => {
    const html = '<script>a()</script><script src="/app.js"></script><script>\nb()\n</script>';
    expect(inlineScriptHashes(html)).toEqual(["'sha256-qVpDBgj7bpq5hMAcGp3AOc79J3Y1Z4HvySTwKrWDoy4='", expect.stringMatching(/^'sha256-/u)]);
    expect(inlineScriptHashes(indexHtml)).toHaveLength(3);
  });

  it('injects a strict meta policy ahead of every script and allows each inline script by hash', () => {
    const stamped = injectShellCspMeta(indexHtml);
    const policy = metaPolicy(stamped);
    expect(policy).not.toBeNull();
    expect(stamped.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(stamped.indexOf('<script'));
    for (const hash of inlineScriptHashes(indexHtml)) expect(policy['script-src']).toContain(hash);
    expect(policy['script-src']).not.toContain("'unsafe-inline'");
    expect(policy['script-src']).not.toContain("'unsafe-eval'");
    expect(policy['script-src']).not.toContain('data:');
    expect(policy['script-src']).toContain('blob:');
    expect(policy['object-src']).toEqual(["'none'"]);
    expect(policy['base-uri']).toEqual(["'none'"]);
    expect(policy['connect-src']).toEqual(["'self'", 'wss:', 'https://eshmaki.me']);
    expect(policy['frame-ancestors']).toBeUndefined();
    expect(() => injectShellCspMeta(stamped)).toThrow();
  });

  it('keeps the policy valid for every materialised route document and the 404', () => {
    const base = injectShellCspMeta(indexHtml);
    const documents = [base, stampElmNotFoundMetadata(base), ...ELM_ROUTE_ENTRYPOINTS.map((entry) => stampElmRouteMetadata(base, entry))];
    for (const html of documents) {
      const policy = metaPolicy(html);
      for (const hash of inlineScriptHashes(html)) expect(policy['script-src']).toContain(hash);
    }
  });

  it('the nginx conf in ops/ sends the build-independent header policy, with frame-ancestors', () => {
    expect(nginxCspProblems(nginxConf)).toEqual([]);
    expect(nginxConf).toContain(`set $onyx_shell_csp "${SHELL_HEADER_CSP}";`);
    expect(SHELL_HEADER_CSP).toBe("object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  });

  it('the header policy never blocks any shell build, so reloads and rollbacks stay bootable', () => {
    // An older shell (no meta, different inline scripts) and this one both pass:
    // the header names no script, style, connect or default sources at all.
    const names = parseCsp(SHELL_HEADER_CSP).map(([name]) => name);
    for (const name of ['default-src', 'script-src', 'style-src', 'connect-src', 'img-src', 'worker-src']) expect(names).not.toContain(name);
    expect(SHELL_HEADER_CSP).not.toMatch(/sha256-/u);
  });

  it('flags an nginx policy that names hashes or drifts', () => {
    const [first] = inlineScriptHashes(indexHtml);
    const hashed = nginxConf.replace(`set $onyx_shell_csp "${SHELL_HEADER_CSP}";`, `set $onyx_shell_csp "script-src 'self' ${first}; ${SHELL_HEADER_CSP}";`);
    expect(nginxCspProblems(hashed)[0]).toMatch(/build-independent/u);
    expect(nginxCspProblems(nginxConf.replace("form-action 'self'", 'form-action *'))).toHaveLength(1);
    expect(nginxCspProblems(nginxConf.replaceAll('add_header Content-Security-Policy $onyx_shell_csp always;', ''))).toEqual(['nginx conf never sends $onyx_shell_csp']);
  });

  it('the service worker synthesises the same header policy for the shell documents it serves', () => {
    const sw = readFileSync(new URL('elm/sw.js', ROOT), 'utf8');
    expect(sw).toContain(`const SHELL_HEADER_CSP = "${SHELL_HEADER_CSP}";`);
  });

  it('the build refuses to run when the nginx header policy drifts, and stamps the meta otherwise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'onyx-csp-'));
    writeFileSync(join(dir, 'index.html'), indexHtml);
    writeFileSync(join(dir, 'nginx.conf'), nginxConf.replace("base-uri 'none'", "base-uri 'self'"));
    await expect(stampShellCsp(dir, join(dir, 'nginx.conf'))).rejects.toThrow(/wrong shell CSP/u);
    writeFileSync(join(dir, 'nginx.conf'), nginxConf);
    writeFileSync(join(dir, 'index.html'), indexHtml.replace('Dependency-free by design.', 'Edited.'));
    await stampShellCsp(dir, join(dir, 'nginx.conf'));
    const stamped = readFileSync(join(dir, 'index.html'), 'utf8');
    for (const hash of inlineScriptHashes(stamped)) expect(metaPolicy(stamped)['script-src']).toContain(hash);
  });
});
