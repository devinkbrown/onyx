import { describe, expect, it } from 'vitest';
import { createNotificationRouter, notificationCopy, type AllowedNotificationRoute } from './notification-router';
import { makeAccountGeneration, makeConnectionGeneration, makeLocalPhysicalEpoch, makeNetworkId, makeOwnerRef, type OwnerSnapshot } from './contracts';

const networkId = makeNetworkId('push-network')!;
const guest: OwnerSnapshot = {
  networkId, accountId: null, accountGeneration: makeAccountGeneration(0)!, connectionGeneration: makeConnectionGeneration(1)!,
  physicalRef: makeLocalPhysicalEpoch('0123456789abcdef0123456789abcdef')!, ownerRef: makeOwnerRef('abcdefghijklmnopqrstuv')!,
};
const inbox: AllowedNotificationRoute = { schemaVersion: 1, networkId, ownerRef: null, bindingRef: null, kind: 'inbox', conversationId: null };

function router(encoded: string | null) {
  const navigated: string[] = [];
  const service = createNotificationRouter({
    ownerSnapshot: () => guest, isCurrent: () => true, transport: {} as never,
    notifications: {} as never, networkId: () => networkId,
    applicationOrigin: 'https://app.example', allowedApplicationPaths: ['/app', '/app/inbox'],
    encodeApplicationRoute: () => encoded,
    navigate: async path => { navigated.push(path); return true; },
  });
  return { service, navigated };
}

describe('notification navigation sink', () => {
  it.each([
    '//evil.example/app',
    '/\\evil.example/app',
    '/%2f%2fevil.example',
    '/app?redirect=https://evil.example',
    '/app?network=a&next=/x',
    '/app\u0000',
    '/app\n',
    'https://evil.example/app',
    'app',
    '/app/../evil',
    '/other',
    `/app?network=${'x'.repeat(2100)}`,
    '',
  ])('refuses to navigate to %j', async path => {
    const { service, navigated } = router(path);
    expect(await service.activate(inbox, guest)).toBe('unavailable');
    expect(navigated).toEqual([]);
  });

  it('navigates to an allowlisted same-origin path with known query keys', async () => {
    const { service, navigated } = router('/app/inbox?network=push-network&kind=inbox');
    expect(await service.activate(inbox, guest)).toBe('authentication-required');
    expect(navigated).toEqual(['https://app.example/app/inbox?network=push-network&kind=inbox']);
  });

  it('rejects a malformed route before any navigation', async () => {
    const { service, navigated } = router('/app');
    expect(await service.activate({ ...inbox, conversationId: '#room' as never }, guest)).toBe('invalid-route');
    expect(await service.activate({ ...inbox, bindingRef: 'x'.repeat(129) }, guest)).toBe('invalid-route');
    expect(navigated).toEqual([]);
  });
});

describe('notification payload bounds', () => {
  const { service } = router('/app');
  it.each([
    null, [], 'dm',
    { type: 'dm', from: 'mika', text: 'hi', extra: 1 },
    { type: 'dm', from: '#room', text: 'hi' },
    { type: 'dm', from: 'mi ka', text: 'hi' },
    { type: 'dm', from: 'mika', text: 'x'.repeat(241) },
    { type: 'dm', from: 'mika', text: 'line\nbreak' },
    { type: 'mention', from: 'mika', text: 'hi' },
    { type: 'mention', from: 'mika', text: 'hi', channel: 'room' },
    { type: 'call', from: 'mika', text: 'hi', channel: `#${'r'.repeat(128)}` },
    { type: 'other', from: 'mika', text: 'hi' },
  ])('rejects %j', payload => {
    expect(service.decode(payload)).toBeNull();
  });

  it('decodes a bounded payload without a private binding to the inbox only', () => {
    expect(service.decode({ type: 'dm', from: 'mika', text: 'hello' })).toEqual(inbox);
    expect(service.decode({ type: 'mention', from: 'mika', text: 'hello', channel: '#room' })).toEqual(inbox);
  });

  it('never reveals message text under the private or sender-only policies, or for DMs', () => {
    const payload = { type: 'mention' as const, from: 'mika', text: 'secret words', channel: '#room' };
    expect(JSON.stringify(notificationCopy(payload, 'private'))).not.toContain('secret');
    expect(JSON.stringify(notificationCopy(payload, 'sender-only'))).not.toContain('secret');
    expect(JSON.stringify(notificationCopy({ type: 'dm', from: 'mika', text: 'secret words' }, 'message-preview'))).not.toContain('secret');
    expect(notificationCopy(payload, 'message-preview').body).toBe('secret words');
  });
});
