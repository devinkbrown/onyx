// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { ELM_ROUTE_ENTRYPOINTS } from '../materialize-elm-routes.mjs';

type WebManifest = {
  description: string;
  id: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  display_override?: string[];
  launch_handler?: { client_mode?: string[] };
  icons?: Array<{ src: string; sizes: string; type: string; purpose: string }>;
  shortcuts?: Array<{ name: string; description: string; url: string }>;
  screenshots?: Array<{ src: string; sizes: string; form_factor: string; label: string }>;
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifestPath = join(root, 'public', 'manifest.json');
const deployScriptPath = join(root, 'deploy.sh');

function loadManifest(): WebManifest {
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as WebManifest;
}

let entryDocument = '';

describe('PWA manifest', () => {
  beforeAll(() => {
    entryDocument = readFileSync(join(root, 'elm', 'index.html'), 'utf8');
  });

  it('keeps retired wire branding out of public install and entry metadata', () => {
    const manifest = loadManifest();
    const publicMetadata = [
      manifest.description,
      ...(manifest.shortcuts ?? []).flatMap((shortcut) => [shortcut.name, shortcut.description]),
      entryDocument,
    ].join('\n');

    expect(publicMetadata).not.toMatch(/IRCXNet/i);
    expect(manifest.description).toMatch(/rooms, messages, and calls/i);
    expect(manifest.description).not.toMatch(/\bmesh\b/i);
    expect(entryDocument).toContain('<title>Onyx — rooms for your community</title>');
  });

  it('keeps installed launches on the app route with wrapper-safe display metadata', () => {
    const manifest = loadManifest();

    expect(manifest.id).toBe('/app');
    expect(manifest.start_url).toBe('/app/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.display_override).toContain('window-controls-overlay');
    expect(manifest.launch_handler?.client_mode).toContain('navigate-existing');
  });

  it('declares app shortcuts and install screenshots backed by public assets', () => {
    const manifest = loadManifest();
    const retiredScreenshotDigests = new Set([
      'c1542f755f1547ea55895c4f6fe330c40f6a3b2a8851ba0c3d66fae162b81cde',
      'ea3f78127f21dfb9b19151f249575e83da39b88406e568622d284677bd23e800',
      'a64646f03bc3b5c9dfb269b5299c881aee464248f371ebe4816033aedeba5f3d',
      '4c4b218173b70b15e7f16ba9e52be8b390f77d0f6da45e2f05d4837c849ed640',
    ]);

    expect(manifest.shortcuts?.map((shortcut) => shortcut.url)).toEqual(['/app/', '/status/', '/guidelines/']);
    expect(manifest.description).not.toMatch(/mesh telemetry/i);
    expect(manifest.screenshots?.every((shot) => !/connect/i.test(shot.label))).toBe(true);
    expect(manifest.screenshots?.map((shot) => shot.form_factor).sort()).toEqual(['narrow', 'wide']);

    for (const screenshot of manifest.screenshots ?? []) {
      expect(screenshot.label).toMatch(/^Onyx /);
      expect(screenshot.sizes).toMatch(/^\d+x\d+$/);
      const screenshotPath = join(root, 'public', screenshot.src);
      expect(existsSync(screenshotPath)).toBe(true);
      const digest = createHash('sha256').update(readFileSync(screenshotPath)).digest('hex');
      expect(retiredScreenshotDigests).not.toContain(digest);
    }
  });

  it('ships one worker with one build configuration', () => {
    const worker = readFileSync(join(root, 'elm', 'sw.js'), 'utf8');
    expect(worker.match(/__ONYX_SW_BUILD_CONFIG__/g)).toHaveLength(1);
    expect(existsSync(join(root, 'public', 'sw.js'))).toBe(false);
  });

  it('fails closed before a missing community site can erase public routes', () => {
    const deploy = readFileSync(deployScriptPath, 'utf8');
    // Pin deploy_main ordering: LANDING must exist before client build and live sync.
    const deployMain = deploy.indexOf('deploy_main() {');
    const landingGuard = deploy.indexOf('test -d "${LANDING}"', deployMain);
    const clientBuild = deploy.indexOf('build_elm_site || exit 1', deployMain);
    const liveSync = deploy.indexOf(
      'sync_live_with_rollback "${ROOT}/dist" "${live_out}" "${version}"',
      deployMain,
    );

    expect(deployMain).toBeGreaterThanOrEqual(0);
    expect(landingGuard).toBeGreaterThan(deployMain);
    expect(clientBuild).toBeGreaterThan(landingGuard);
    expect(liveSync).toBeGreaterThan(clientBuild);
    expect(deploy).toContain(
      'FAIL: ${LANDING} missing — cannot stage legacy support resources',
    );
    // Fail-closed only — no optional/bare-SPA landing path.
    expect(deploy).not.toContain('deploying the bare SPA');
    expect(deploy).not.toMatch(/if \[ -d "\$\{LANDING\}" \]/);
  });

  it('keeps landing overlays out of application-owned routes and PWA assets', () => {
    const deploy = readFileSync(deployScriptPath, 'utf8');
    // Deterministic parse of SPA_OWNED_BLOCKLIST=( ... ) — not the removed for-reserved loop.
    const blocklistMatch = deploy.match(
      /SPA_OWNED_BLOCKLIST=\(\n([\s\S]*?)\n\)/,
    );
    expect(blocklistMatch).not.toBeNull();
    const blocklist = (blocklistMatch?.[1] ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
      .sort();

    // The sibling site owns the onyxOS support path.
    const routes = ELM_ROUTE_ENTRYPOINTS.map(({ route }) => route).filter(route => route !== 'onyxos');
    expect(blocklist).toEqual([
      ...routes,
      '404.html',
      'apple-touch-icon.png',
      'assets',
      'brand',
      'codecs',
      'downloads',
      'favicon-32.png',
      'favicon.ico',
      'favicon.svg',
      'icon-192-maskable.png',
      'icon-192.png',
      'icon-512-maskable.png',
      'icon-512.png',
      'index.html',
      'manifest.json',
      'og.png',
      'opcodec_wasm.js',
      'opcodec_wasm.wasm',
      'robots.txt',
      'screenshots',
      'sitemap.xml',
      'sw.js',
    ].sort());
    // Current collision guard contract (assert_no_spa_owned_in_landing_dist).
    expect(deploy).toContain("conflicts with SPA-owned blocklist");
    expect(deploy).toContain("must not be on the legacy allowlist");
  });

});
