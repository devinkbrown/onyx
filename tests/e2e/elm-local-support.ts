// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, type Page, type BrowserContext } from '@playwright/test';

export async function assertLocalElmLive(page: Page, context: BrowserContext, room?: string): Promise<void> {
  const localWs = process.env.ONYX_ELM_LAB_WS;
  const base = process.env.ONYX_ELM_LAB_BASE;
  if (!localWs || !base) throw new Error('local_lab_endpoints_missing');
  if (!process.env.ONYX_FIREFOX_EXECUTABLE) {
    await context.route('**/*', async route => {
      if (new URL(route.request().url()).origin !== base) return route.abort('blockedbyclient');
      return route.continue();
    });
    await page.routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).origin !== new URL(localWs).origin) { socket.close(); return; }
      socket.connectToServer();
    });
  }
  const params = new URLSearchParams({ ws: localWs, nick: process.env.ONYX_ELM_LAB_NICK || 'ElmLabGuest' });
  if (room) params.set('join', room);
  await page.goto(`/app/?${params}`);
  await expect(page.locator('.onyx-conn-live')).toBeVisible({ timeout: 45_000 });
}
