// SPDX-License-Identifier: AGPL-3.0-or-later
// Minimal static file server with SPA fallback (unknown paths serve
// index.html) for local preview and Playwright e2e. Like nginx, it sends the
// build-independent shell header CSP on everything outside /assets/; the full
// policy is the <meta> the build stamps into each shell document.
//
// Usage: node tools/serve-dir.mjs <rootDir> <port>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHELL_HEADER_CSP } from './shell-csp.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

/**
 * Map a request URL to a file under root, never outside it. Unknown paths
 * fall back to index.html; a malformed or traversing path is rejected.
 */
export function resolveDirRequest(root, rawUrl) {
  const base = path.resolve(root);
  const index = path.join(base, 'index.html');
  const pathname = String(rawUrl ?? '/').split('?')[0].split('#')[0];
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return { status: 400 }; }
  if (decoded.includes('\0')) return { status: 400 };
  if (decoded === '/') return { status: 200, file: index };
  let file = path.resolve(base, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
  if (file !== base && !file.startsWith(base + path.sep)) return { status: 403 };
  try {
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { status: 200, file: index, pathname: decoded };
  } catch { return { status: 200, file: index, pathname: decoded }; }
  return { status: 200, file, pathname: decoded };
}

export function createDirServer(root) {
  const csp = SHELL_HEADER_CSP;
  return http.createServer((req, res) => {
    const hit = resolveDirRequest(root, req.url);
    if (hit.status !== 200) {
      res.writeHead(hit.status, { 'content-type': 'text/plain' });
      res.end(hit.status === 400 ? 'bad request' : 'forbidden');
      return;
    }
    fs.readFile(hit.file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      const headers = { 'content-type': MIME[path.extname(hit.file)] || 'application/octet-stream' };
      if (!String(hit.pathname ?? '').startsWith('/assets/')) {
        headers['content-security-policy'] = csp;
        headers['cross-origin-opener-policy'] = 'same-origin';
      }
      res.writeHead(200, headers);
      res.end(data);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let ROOT = null;
  let PORT = 8080;
  let HOST = '127.0.0.1';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') { continue; }
    if (arg === '--port' && args[i + 1]) { PORT = Number(args[i + 1]); i += 1; }
    else if (arg === '--host') {
      if (args[i + 1] && !args[i + 1].startsWith('--')) { HOST = args[i + 1]; i += 1; }
      else HOST = '0.0.0.0';
    } else if (arg.startsWith('--')) {
      console.error(`FAIL: unknown flag ${arg}`);
      process.exit(1);
    } else if (!ROOT) ROOT = arg;
    else PORT = Number(arg);
  }
  if (!ROOT || !Number.isFinite(PORT)) {
    console.error('FAIL: usage: node tools/serve-dir.mjs <rootDir> <port> [--port N] [--host H]');
    process.exit(1);
  }
  createDirServer(ROOT).listen(PORT, HOST, () => console.log(`serving ${ROOT} at http://${HOST}:${PORT}/`));
}
