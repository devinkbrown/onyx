// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VoiceEngine, isLegacyMediaFrameSubtype } from './MediaEngine';
import type { CadenceMediaCallbacks } from './types';

function engine() {
  const calls: string[] = [];
  const callbacks = {
    onCallState: () => { calls.push('call-state'); },
    onPeerLeft: () => { calls.push('peer-left'); },
    onLocalStream: () => { calls.push('local-stream'); },
    onError: () => { calls.push('error'); },
  } as CadenceMediaCallbacks;
  return { engine: new VoiceEngine(callbacks), calls };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('legacy IRC media frames', () => {
  it.each(['MCHUNK/AUDIO/7/1/3', 'MCHUNK/x', 'AUDIO_FRAME/mika', 'VIDEO_FRAME/mika', 'VIDEO_KEYFRAME/mika', 'AUDIO_FRAME/'])(
    'classifies %j as a legacy frame subtype', subtype => {
      expect(isLegacyMediaFrameSubtype(subtype)).toBe(true);
    });

  it.each(['AUDIO', 'MACKEY', 'E2EE-HANDSHAKE', 'JOIN', 'AUDIO_FRAMES'])('does not classify %j as a legacy frame subtype', subtype => {
    expect(isLegacyMediaFrameSubtype(subtype)).toBe(false);
  });

  it('ignores legacy frames without reassembly state or a GC interval', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const { engine: media, calls } = engine();
    for (const subtype of ['MCHUNK/AUDIO/7/1/2', 'MCHUNK/AUDIO/7/2/2', 'AUDIO_FRAME/mika', 'VIDEO_KEYFRAME/mika']) {
      media.handleMediaMessage('mika', '#room', subtype, 'AAAA');
    }
    expect(calls).toEqual([]);
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect('assembler' in media).toBe(false);
    expect('gcTimer' in media).toBe(false);
    media.destroy();
  });
});
