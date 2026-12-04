import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMediaCapture } from './media-capture';
import { makeAccountGeneration, makeConnectionGeneration, makeLocalPhysicalEpoch, makeNetworkId, makeOwnerRef } from './contracts';
import type { OwnerSnapshot } from './contracts';

function makeOwner(): OwnerSnapshot {
  return {
    networkId: makeNetworkId('custom:wss://capture.test/irc')!, accountId: null,
    accountGeneration: makeAccountGeneration(0)!, connectionGeneration: makeConnectionGeneration(1)!,
    physicalRef: makeLocalPhysicalEpoch('0123456789abcdef0123456789abcdef')!,
    ownerRef: makeOwnerRef('abcdefghijklmnopqrstuv')!,
  };
}

function streamWithTrack() {
  const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
}

describe('media capture activity ownership', () => {
  it('counts pending and live leases and clears released or claimed leases', async () => {
    const owner = makeOwner();
    const captured = streamWithTrack();
    let resolveCapture!: (stream: MediaStream) => void;
    const broker = createMediaCapture({
      ownerSnapshot: () => owner, isCurrent: candidate => candidate.ownerRef === owner.ownerRef,
      mediaDevices: { getUserMedia: () => new Promise<MediaStream>(resolve => { resolveCapture = resolve; }) } as unknown as MediaDevices,
      now: () => 10,
    });
    const intent = { ref: 'capture-reference-0001', owner, kind: 'voice' as const, room: 'soundcheck' };
    expect(broker.prepareFromGesture(intent).available).toBe(true);
    expect(broker.hasActiveWork(owner)).toBe(true);
    resolveCapture(captured.stream);
    await Promise.resolve();
    await Promise.resolve();
    expect(broker.hasActiveWork(owner)).toBe(true);
    broker.release(intent.ref, owner, intent.room);
    expect(captured.track.readyState).toBe('ended');
    expect(broker.hasActiveWork(owner)).toBe(false);

    const second = streamWithTrack();
    // A separate broker makes the claim transfer observable without restarting
    // the previously closed lease.
    const claimedBroker = createMediaCapture({
      ownerSnapshot: () => owner, isCurrent: candidate => candidate.ownerRef === owner.ownerRef,
      mediaDevices: { getUserMedia: async () => second.stream } as unknown as MediaDevices,
      now: () => 10,
    });
    const claimedIntent = { ...intent, ref: 'capture-reference-0002' };
    claimedBroker.prepareFromGesture(claimedIntent);
    await Promise.resolve();
    await Promise.resolve();
    const lease = await claimedBroker.claim(claimedIntent.ref, owner, claimedIntent.room);
    expect(lease?.stream).toBe(second.stream);
    expect(claimedBroker.hasActiveWork(owner)).toBe(false);
    second.track.stop();
    claimedBroker.dispose();
    broker.dispose();
  });

  it('expires stale leases during activity checks and rejects stale owners', async () => {
    const owner = makeOwner();
    const staleOwner = { ...owner, ownerRef: makeOwnerRef('bcdefghijklmnopqrstuvw')! };
    let now = 10;
    const captured = streamWithTrack();
    const broker = createMediaCapture({
      ownerSnapshot: () => owner, isCurrent: candidate => candidate.ownerRef === owner.ownerRef,
      mediaDevices: { getUserMedia: async () => captured.stream } as unknown as MediaDevices,
      now: () => now, lifetimeMs: 1000,
    });
    const intent = { ref: 'capture-reference-0003', owner, kind: 'voice' as const, room: 'soundcheck' };
    broker.prepareFromGesture(intent);
    await Promise.resolve();
    await Promise.resolve();
    expect(broker.hasActiveWork(staleOwner)).toBe(false);
    expect(broker.hasActiveWork(owner)).toBe(true);
    now += 1001;
    expect(broker.hasActiveWork(owner)).toBe(false);
    expect(captured.track.readyState).toBe('ended');
    broker.dispose();
  });
});

describe('media capture expiry during the permission prompt', () => {
  afterEach(() => { vi.useRealTimers(); });
  const setup = (audioContextFactory?: () => AudioContext) => {
    vi.useFakeTimers();
    const owner = makeOwner();
    const captured = streamWithTrack();
    let resolveCapture!: (stream: MediaStream) => void;
    let clock = 0;
    const broker = createMediaCapture({
      ownerSnapshot: () => owner, isCurrent: candidate => candidate.ownerRef === owner.ownerRef,
      mediaDevices: { getUserMedia: () => new Promise<MediaStream>(resolve => { resolveCapture = resolve; }) } as unknown as MediaDevices,
      now: () => clock, lifetimeMs: 10_000, ...(audioContextFactory ? { audioContextFactory } : {}),
    });
    const intent = { ref: 'capture-reference-slow-grant', owner, kind: 'voice' as const, room: '#room' };
    const advance = async (ms: number) => { clock += ms; await vi.advanceTimersByTimeAsync(ms); };
    return { owner, captured, broker, intent, advance, resolve: (stream: MediaStream) => resolveCapture(stream) };
  };

  it('still hands over the stream when the user grants permission after the claim lifetime', async () => {
    const h = setup();
    expect(h.broker.prepareFromGesture(h.intent).available).toBe(true);
    await h.advance(10_001);
    h.resolve(h.captured.stream);
    await h.advance(0);
    const lease = await h.broker.claim(h.intent.ref, h.owner, h.intent.room);
    expect(lease?.stream).toBe(h.captured.stream);
    expect(h.captured.track.readyState).toBe('live');
    h.broker.dispose();
  });

  it('keeps a pending claim alive through a slow grant', async () => {
    const h = setup();
    h.broker.prepareFromGesture(h.intent);
    const claiming = h.broker.claim(h.intent.ref, h.owner, h.intent.room);
    await h.advance(30_000);
    h.resolve(h.captured.stream);
    await expect(claiming).resolves.toMatchObject({ stream: h.captured.stream });
    h.broker.dispose();
  });

  it('ends a claim and stops the microphone if the audio context never starts', async () => {
    const close = vi.fn(async () => {});
    const h = setup(() => ({
      state: 'suspended',
      resume: () => new Promise<void>(() => {}),
      close,
    }) as unknown as AudioContext);
    h.broker.prepareFromGesture(h.intent);
    const claiming = h.broker.claim(h.intent.ref, h.owner, h.intent.room);
    await h.advance(30_000);
    h.resolve(h.captured.stream);
    await h.advance(0);
    expect(h.captured.track.readyState).toBe('live');
    await h.advance(10_001);
    await expect(claiming).resolves.toBeNull();
    expect(h.captured.track.readyState).toBe('ended');
    expect(close).toHaveBeenCalledOnce();
    h.broker.dispose();
  });

  it('settles a cancelled claim before permission resolves and stops any late stream', async () => {
    const h = setup();
    h.broker.prepareFromGesture(h.intent);
    const claiming = h.broker.claim(h.intent.ref, h.owner, h.intent.room);
    h.broker.release(h.intent.ref, h.owner, h.intent.room);
    await expect(claiming).resolves.toBeNull();
    h.resolve(h.captured.stream);
    await h.advance(0);
    expect(h.captured.track.readyState).toBe('ended');
    h.broker.dispose();
  });

  it('expires an unclaimed resolved stream after the short lifetime', async () => {
    const h = setup();
    h.broker.prepareFromGesture(h.intent);
    h.resolve(h.captured.stream);
    await h.advance(0);
    await h.advance(10_001);
    expect(h.captured.track.readyState).toBe('ended');
    expect(await h.broker.claim(h.intent.ref, h.owner, h.intent.room)).toBeNull();
    h.broker.dispose();
  });
});
