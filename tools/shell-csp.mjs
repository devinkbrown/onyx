// SPDX-License-Identifier: AGPL-3.0-or-later
// Content-Security-Policy for the Onyx shell documents (elm/index.html and
// every materialised route document, which share its inline scripts).
//
// Two layers, deliberately decoupled:
//  - The full policy travels INSIDE each document as a <meta>, with sha256
//    hashes of that document's own inline scripts. A document therefore always
//    carries the policy that matches it: an nginx reload before a deploy, a
//    rollback to an older snapshot (which has no meta and so no policy), and a
//    service-worker-cached copy (whose body is hash-verified) all stay bootable
//    and consistent. Header stripping on a poisoned cache entry cannot remove
//    it either, because the meta is part of the verified bytes.
//  - ops/nginx/eshmaki-server.conf (and the service worker, for the responses
//    it synthesises) adds a header policy that names no hashes and no script
//    sources, so it can never block any build's boot: object-src, base-uri,
//    form-action and frame-ancestors (which a meta CSP cannot carry).
// Multiple policies intersect.
//
// What the shell needs, and why each source is present:
//   script-src 'wasm-unsafe-eval'  the Cadence voice codec compiles WebAssembly.
//   script-src blob:               the Cadence AudioWorklet module, minted from a
//                                  constant by MediaEngine (only same-origin
//                                  script can create a blob: URL).
//   style-src 'unsafe-inline'      style attributes in the shell and in views.
//   img-src data: blob: https:     CSS data: glyphs, local previews, consented
//                                  remote images; media-src likewise.
//   connect-src 'self' wss: …      same-origin fetches, the IRC/media sockets,
//                                  and the latency probe of each mesh node in
//                                  elm/src/Nodes.elm (https://<host>/?_lat=).
//   worker-src 'self' blob:        the service worker and Cadence workers.
// No 'unsafe-eval' and no data: scripts: Elm, ports.js and the runtime bundle
// never eval in the document.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** https origins of the mesh nodes ports.js probes, from the Nodes.elm list. */
export function nodeProbeOrigins(nodesElm) {
  const origins = [];
  for (const match of nodesElm.matchAll(/\{\s*id\s*=\s*"[^"]*"\s*,\s*host\s*=\s*"([^"]+)"\s*,\s*wss\s*=\s*"wss:\/\/[^"]+"\s*\}/gu)) {
    if (!/^[a-z0-9.-]{1,253}$/u.test(match[1])) throw new Error(`unexpected node host in Nodes.elm: ${match[1]}`);
    origins.push(`https://${match[1]}`);
  }
  if (origins.length === 0) throw new Error('no mesh nodes found in elm/src/Nodes.elm');
  return [...new Set(origins)];
}

export const NODE_PROBE_ORIGINS = nodeProbeOrigins(readFileSync(new URL('../elm/src/Nodes.elm', import.meta.url), 'utf8'));

/** sha256 source expressions for every inline (non-src) <script>, in order. */
export function inlineScriptHashes(html) {
  const hashes = [];
  for (const match of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/giu)) {
    const attrs = match[1] ?? '';
    if (/\ssrc\s*=/iu.test(attrs)) continue;
    hashes.push(`'sha256-${createHash('sha256').update(match[2], 'utf8').digest('base64')}'`);
  }
  return hashes;
}

/** Ordered [directive, sources] pairs of the document (meta) policy. */
export function shellCspDirectives(hashes) {
  return [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", ...hashes, 'blob:', "'wasm-unsafe-eval'"]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:', 'https:']],
    ['media-src', ["'self'", 'blob:', 'https:']],
    ['font-src', ["'self'"]],
    ['connect-src', ["'self'", 'wss:', ...NODE_PROBE_ORIGINS]],
    ['worker-src', ["'self'", 'blob:']],
    ['manifest-src', ["'self'"]],
    ['frame-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'"]],
  ];
}

/**
 * The response-header policy for shell documents. It is build-independent on
 * purpose (no hashes, no script/connect sources): any shell, past or future,
 * boots under it, so it is safe across nginx reloads and rollbacks.
 */
export const SHELL_HEADER_DIRECTIVES = Object.freeze([
  ['object-src', ["'none'"]],
  ['base-uri', ["'none'"]],
  ['form-action', ["'self'"]],
  ['frame-ancestors', ["'none'"]],
]);

export function serializeCsp(directives) {
  return directives.map(([name, sources]) => `${name} ${sources.join(' ')}`).join('; ');
}

/** The document (meta) policy for this shell HTML. */
export function shellCsp(html) {
  return serializeCsp(shellCspDirectives(inlineScriptHashes(html)));
}

export const SHELL_HEADER_CSP = serializeCsp(SHELL_HEADER_DIRECTIVES);

export function parseCsp(policy) {
  return policy.split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, ...sources] = part.split(/\s+/u);
    return [name.toLowerCase(), sources];
  });
}

/** Insert the meta policy as the first element after <meta charset>. */
export function injectShellCspMeta(html) {
  if (/http-equiv="Content-Security-Policy"/iu.test(html)) throw new Error('shell document already carries a CSP meta');
  const charset = /<meta charset="utf-8">\n?/iu.exec(html);
  if (!charset) throw new Error('shell document has no <meta charset="utf-8">');
  const at = charset.index + charset[0].length;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${shellCsp(html)}">\n`;
  return html.slice(0, at) + meta + html.slice(at);
}

/**
 * The nginx include sets the header policy once as `set $onyx_shell_csp "…";`
 * and sends it from the Onyx locations. It must be exactly SHELL_HEADER_CSP:
 * a header that named script hashes would block every other build's boot
 * (an nginx reload ahead of a deploy, or any rollback).
 * Returns a list of problems; empty means the conf is right.
 */
export function nginxCspProblems(conf) {
  const match = /^\s*set \$onyx_shell_csp "([^"]+)";/mu.exec(conf);
  if (!match) return ['nginx conf has no `set $onyx_shell_csp "…";` line'];
  const problems = [];
  if (/sha256-|script-src|default-src/u.test(match[1])) problems.push('nginx $onyx_shell_csp must stay build-independent (no hashes, script-src or default-src)');
  if (serializeCsp(parseCsp(match[1])) !== SHELL_HEADER_CSP) problems.push(`nginx $onyx_shell_csp is "${match[1]}", expected "${SHELL_HEADER_CSP}"`);
  if (!/add_header Content-Security-Policy \$onyx_shell_csp always;/u.test(conf)) problems.push('nginx conf never sends $onyx_shell_csp');
  return problems;
}
