// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it, vi } from 'vitest';
import { CadenceMediaEngine } from './MediaEngine';
import type { CadenceMediaCallbacks } from './types';

function makeCallbacks(): CadenceMediaCallbacks {
  return {
    onCallState() {},
    onPeerLeft() {},
    onLocalStream() {},
    onError() {},
  };
}

describe('CadenceMediaEngine server EVENT MEDIA routing', () => {
  it('registers remote participants from tokenized and space-joined JOIN/ROSTER events and forwards E2EE verbs', () => {
    const engine = new CadenceMediaEngine(makeCallbacks(), { kind: 'voice' });
    const internal = engine as unknown as {
      activeRoom: string | null;
      streamRouter: { setRoster(ch: string, nicks: string[]): void; resolve(id: number): { nick: string; kind: string } | null; size?: number };
      handleMediaServerMessage(msg: { command: string; params: string[]; tags: Record<string, string>; prefix: string | null; raw: string }): void;
      handleMediaMessage: (from: string, ch: string, sub: string, payload: string) => void;
    };
    internal.activeRoom = '#room';
    internal.streamRouter.setRoster('#room', []);
    const spy = vi.spyOn(internal, 'handleMediaMessage').mockImplementation(() => {});

    // Tokenized JOIN (new cadence-transport-adapter format)
    internal.handleMediaServerMessage({
      command: 'EVENT',
      params: ['me', 'MEDIA', 'JOIN', '#room', 'alice', 'voice'],
      tags: {},
      prefix: 'irc.example',
      raw: '',
    });
    // Legacy space-joined ROSTER format
    internal.handleMediaServerMessage({
      command: 'EVENT',
      params: ['me', 'MEDIA', 'ROSTER', '#room', 'bob voice,-video default 0 0 - consent=0'],
      tags: {},
      prefix: 'irc.example',
      raw: '',
    });
    // E2EE-GROUPKEY with tokenized params
    internal.handleMediaServerMessage({
      command: 'EVENT',
      params: ['me', 'MEDIA', 'E2EE-GROUPKEY', '#room', 'alice', 'att1', 'me', 'att2', '3', 'd3JhcA=='],
      tags: {},
      prefix: 'irc.example',
      raw: '',
    });
    // E2EE-HANDSHAKE with tokenized params
    internal.handleMediaServerMessage({
      command: 'EVENT',
      params: ['me', 'MEDIA', 'E2EE-HANDSHAKE', '#room', 'alice', 'aGFuZHNoYWtl'],
      tags: {},
      prefix: 'irc.example',
      raw: '',
    });
    // E2EE-DETACH
    internal.handleMediaServerMessage({
      command: 'EVENT',
      params: ['me', 'MEDIA', 'E2EE-DETACH', '#room', 'alice', 'AAAAAAAAAAAAAAAAAAAAAA'],
      tags: {},
      prefix: 'irc.example',
      raw: '',
    });

    expect(spy).toHaveBeenCalledWith('alice', '#room', 'JOIN', 'voice');
    expect(spy).toHaveBeenCalledWith('alice', '#room', 'E2EE-GROUPKEY', 'att1 me att2 3 d3JhcA==');
    expect(spy).toHaveBeenCalledWith('alice', '#room', 'E2EE-HANDSHAKE', 'aGFuZHNoYWtl');
    expect(spy).toHaveBeenCalledWith('alice', '#room', 'E2EE-DETACH', 'AAAAAAAAAAAAAAAAAAAAAA');
    // Verify FNV-1a32 stream ids actually resolve for both alice and bob (no whitespace rejection)
    const fnv = (channel: string, nick: string, kind: string) => {
      const bytes = new TextEncoder().encode(`${channel}\0${nick}\0${kind}`);
      let h = 0x811c9dc5;
      for (const b of bytes) {
        const f = b >= 0x41 && b <= 0x5a ? b + 0x20 : b;
        h ^= f;
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    };
    expect(internal.streamRouter.resolve(fnv('#room', 'alice', 'audio'))).toEqual({ nick: 'alice', kind: 'audio' });
    expect(internal.streamRouter.resolve(fnv('#room', 'bob', 'audio'))).toEqual({ nick: 'bob', kind: 'audio' });
  });
});
