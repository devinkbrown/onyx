// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  OpcodecWasm, CadenceVoxEncoder, CadenceVisEncoder,
  rgbaToYuv420,
  CADENCEVOX_FRAME_48K,
  type CadenceVoxQuality,
} from './OpcodecWasm';
import { MooringSession } from './MooringSession';
import { MooringGroup } from './MooringGroup';
import {
  deviceKeys,
  fromB64url,
  toB64url,
  type DeviceKeys,
} from '@/lib/e2ee/dmCipher';
import { deviceSigningKeys, type DeviceSigningKeys } from '@/lib/e2ee/deviceSign';
import { TeardownGuard } from './teardownGuard';
import {
  MAX_PEER_VIDEO_FPS,
  MAX_PEER_VIDEO_HEIGHT,
  MAX_PEER_VIDEO_WIDTH,
  PeerRegistry,
} from './PeerRegistry';
import { CadenceCodec, type CadenceCodecTag, decodeCadenceFrame, encodeCadenceFrame } from './cadenceFrame';
import { createMonoResampler } from './resample';
import { appendMediaMac, importMediaMacKey } from './mediaMac';
import { MediaStreamRouter, mediaStreamId } from './mediaStream';
import {
  constrainHighResolutionQuality,
  highResolutionCapability,
} from './mediaCapabilities';
import {
  boundedReaction,
  decodeInlineBase64,
  parseChannelRoster,
  parseKickTarget,
  parseMediaRoster,
  parseNegotiatedAudioBitrate,
  parseRoomStats,
  parseSuggestedBitrate,
} from './mediaControlPayload';
import type { IRCMessage } from '../irc/types';
import type {
  CallState, VoiceCallState, MediaKind,
  CadencePeerState, CadenceRoomStats, NetworkQualityTier,
  CadenceMediaCallbacks, CadenceChannelInfo, MediaIdentityAdapter, MediaIdentityContext, MediaPublicIdentity,
} from './types';

// WS media-plane Cadence band ids: media bands are >= 64. band_id discriminates
// how a relayed datagram's payload is handled (the codec tag is informational).
const WS_BAND_AUDIO = 64;          // cadencevox audio, plaintext
const WS_BAND_VIDEO = 65;          // cadencevis video
const WS_BAND_E2EE_AUDIO = 66;     // cadencevox audio, client group-encrypted ciphertext
const WS_BAND_E2EE_VIDEO = 67;     // cadencevis video/screen, client group-encrypted ciphertext
const MEDIA_CALL_NONCE_BYTES = 32;
const MEDIA_ATTACHMENT_BYTES = 16;
const MEDIA_SIGNING_PUBLIC_BYTES = 32;
const MEDIA_SIGNATURE_BYTES = 64;
const MEDIA_HANDSHAKE_UNSIGNED_BYTES = 1 + MEDIA_ATTACHMENT_BYTES + 65 + 65
  + MEDIA_CALL_NONCE_BYTES + MEDIA_SIGNING_PUBLIC_BYTES;
const MEDIA_HANDSHAKE_BYTES = MEDIA_HANDSHAKE_UNSIGNED_BYTES + MEDIA_SIGNATURE_BYTES;
const MEDIA_HANDSHAKE_VERSION = 2;
const MAX_MEDIA_TRACKED_PEERS = 64;
const MAX_MEDIA_NICK_LENGTH = 128;
const MAX_MEDIA_CHANNEL_LENGTH = 256;
const MAX_MEDIA_SUBTYPE_LENGTH = 512;
const MAX_PENDING_WASM_FRAMES = 8;
const MAX_MEDIA_CONTROL_PAYLOAD_CHARS = 64 * 1024;
const LARGE_INLINE_MEDIA_SUBTYPES = new Set<string>();

interface AudioCapturePipeline {
  readonly context: AudioContext;
  encoder: CadenceVoxEncoder;
  quality: CadenceVoxQuality;
  noiseSuppress: boolean;
  readonly source: MediaStreamAudioSourceNode;
  readonly processor: AudioWorkletNode | ScriptProcessorNode;
  activate(): void;
  dispose(): void;
}

interface StagedAudioOperation {
  readonly cancelled: Promise<false>;
  readonly cancel: () => void;
  readonly transfer: () => void;
  readonly setPipeline: (pipeline: AudioCapturePipeline) => void;
  readonly setCleanup: (cleanup: () => void) => void;
  readonly isCancelled: () => boolean;
}

function validMediaToken(value: string, maxLength: number): boolean {
  return value.length > 0
    && value.length <= maxLength
    && !/[\u0000-\u0020\u007f]/u.test(value);
}

function deleteCaseInsensitive(source: Set<string>, value: string): void {
  const key = value.toLowerCase();
  for (const candidate of source) {
    if (candidate.toLowerCase() === key) source.delete(candidate);
  }
}

/** Authenticated context for a media payload. The relay needs these outer
 * fields for routing, but cannot alter them without making GCM verification
 * fail at every recipient. */
function mediaE2eeAad(
  channel: string,
  sender: string,
  kind: 'audio' | 'video',
  keyframe: boolean,
): Uint8Array {
  return new TextEncoder().encode(
    `onyx-media-e2ee-v1\u0000${channel.toLowerCase()}\u0000${sender.toLowerCase()}\u0000${kind}\u0000${keyframe ? 1 : 0}`,
  );
}

function bytesHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function mediaPairwiseInfo(
  channel: string,
  localPublic: Uint8Array,
  localNonce: Uint8Array,
  peerPublic: Uint8Array,
  peerNonce: Uint8Array,
): string {
  const participants = [
    `${bytesHex(localPublic)}:${bytesHex(localNonce)}`,
    `${bytesHex(peerPublic)}:${bytesHex(peerNonce)}`,
  ].sort();
  return `onyx-media-e2ee-v2:${channel.toLowerCase()}:${participants.join(':')}`;
}

function mediaGroupWrapAad(
  channel: string,
  leader: string,
  target: string,
  epoch: number,
): Uint8Array {
  return new TextEncoder().encode(
    `onyx-media-group-wrap-v2\u0000${channel.toLowerCase()}\u0000${leader.toLowerCase()}\u0000${target.toLowerCase()}\u0000${epoch}`,
  );
}

function mediaHandshakeTranscript(channel: string, unsigned: Uint8Array): Uint8Array {
  const prefix = new TextEncoder().encode('onyx-media-handshake-v2\u0000');
  const channelBytes = new TextEncoder().encode(channel);
  for (let i = 0; i < channelBytes.length; i++) {
    const byte = channelBytes[i]!;
    if (byte >= 0x41 && byte <= 0x5a) channelBytes[i] = byte + 0x20;
  }
  const transcript = new Uint8Array(prefix.length + channelBytes.length + 1 + unsigned.length);
  transcript.set(prefix, 0);
  transcript.set(channelBytes, prefix.length);
  transcript[prefix.length + channelBytes.length] = 0;
  transcript.set(unsigned, prefix.length + channelBytes.length + 1);
  return transcript;
}

async function mediaTrustBinding(staticPublic: Uint8Array, signingPublic: Uint8Array): Promise<string> {
  const material = new Uint8Array(staticPublic.length + signingPublic.length);
  material.set(staticPublic, 0);
  material.set(signingPublic, staticPublic.length);
  return toB64url(new Uint8Array(await crypto.subtle.digest('SHA-256', material)));
}

function mediaFrameSignatureTranscript(
  epoch: number,
  attachment: Uint8Array,
  aad: Uint8Array,
  ciphertext: Uint8Array,
): Uint8Array {
  const domain = new TextEncoder().encode('onyx-media-frame-signature-v2\u0000');
  const out = new Uint8Array(
    domain.length + 4 + MEDIA_ATTACHMENT_BYTES + aad.length + ciphertext.length,
  );
  out.set(domain, 0);
  new DataView(out.buffer).setUint32(domain.length, epoch, false);
  out.set(attachment, domain.length + 4);
  out.set(aad, domain.length + 4 + MEDIA_ATTACHMENT_BYTES);
  out.set(ciphertext, domain.length + 4 + MEDIA_ATTACHMENT_BYTES + aad.length);
  return out;
}

export type { CallState, VoiceCallState, MediaKind, CadencePeerState, CadenceRoomStats, NetworkQualityTier, CadenceMediaCallbacks, CadenceChannelInfo };

// The mounted engine is a cross-module globalThis-backed singleton. The
// accessors live in `@/lib/mediaEngineMount` so the eager store can read the
// mounted engine WITHOUT statically pulling this heavy module into the initial
// bundle. Re-exported here to preserve this module's public surface for the
// lazy-loaded media call sites (useCadenceMedia, VoiceBar) and their tests.
export {
  getMountedCadenceMediaEngine,
  setMountedCadenceMediaEngine,
} from '@/lib/mediaEngineMount';

// -------------------------------------------------------------------
// Internal constants
// -------------------------------------------------------------------

const SAMPLE_RATE    = 48000;
const AUDIO_CHANNELS = 2;
const AUDIO_QUALITY: CadenceVoxQuality = 2;
const VIDEO_QUALITY  = 70;
const VIDEO_FPS      = 60;
const VIDEO_WIDTH    = 1920;
const VIDEO_HEIGHT   = 1080;
const SCREEN_FPS     = 60;
const SCREEN_WIDTH   = 3840;
const SCREEN_HEIGHT  = 2160;
const SPEAKING_RMS   = 0.012;
const SPEAKING_POLL_MS = 120;

// Legacy IRC media frames (MCHUNK/* chunks and AUDIO_FRAME / VIDEO_FRAME /
// VIDEO_KEYFRAME subtypes) carry no signed-v2 sender binding or room AAD, so
// the fail-closed E2EE engine drops them all; media travels on the binary
// datagram path. There is no chunk reassembler to bound.
const WASM_URL   = '/opcodec_wasm.js';

type VideoCaptureProfile = {
  width: number;
  height: number;
  fps: number;
  quality: number;
  profile: 'camera' | 'screen';
  screenShare?: boolean;
};

type StreamQuality = 'auto' | '1080p60' | '4k60';

const CAMERA_PROFILE: VideoCaptureProfile = {
  width: VIDEO_WIDTH,
  height: VIDEO_HEIGHT,
  fps: VIDEO_FPS,
  quality: VIDEO_QUALITY,
  profile: 'camera',
};

const CAMERA_PROFILE_4K60: VideoCaptureProfile = {
  width: SCREEN_WIDTH,
  height: SCREEN_HEIGHT,
  fps: SCREEN_FPS,
  quality: 82,
  profile: 'camera',
};

const SCREEN_PROFILE_4K60: VideoCaptureProfile = {
  width: SCREEN_WIDTH,
  height: SCREEN_HEIGHT,
  fps: SCREEN_FPS,
  quality: 85,
  profile: 'screen',
  screenShare: true,
};

const SCREEN_PROFILE_1080P60: VideoCaptureProfile = {
  width: 1920,
  height: 1080,
  fps: 60,
  quality: 82,
  profile: 'screen',
  screenShare: true,
};

/* Adaptive bitrate thresholds */
const BW_TIER_GOOD  = 300_000;
const BW_TIER_FAIR  = 150_000;
const BW_TIER_POOR  =  60_000;
const BW_AUDIO_ONLY =  30_000;

// -------------------------------------------------------------------
// Minimal msgpack helpers
// -------------------------------------------------------------------

function msgpackArray1(a: string): Uint8Array {
  const enc = new TextEncoder();
  const aB = enc.encode(a);
  const out = new Uint8Array(1 + 1 + aB.length);
  let i = 0;
  out[i++] = 0x91; out[i++] = 0xa0 | (aB.length & 0x1f); out.set(aB, i);
  return out;
}

function videoProfileFor(kind: MediaKind, quality: StreamQuality = '4k60', broadcast = false): VideoCaptureProfile {
  const effectiveQuality = constrainHighResolutionQuality(quality, highResolutionCapability.current());
  if (kind === 'screen') {
    if (effectiveQuality === '1080p60' || effectiveQuality === 'auto') return SCREEN_PROFILE_1080P60;
    return SCREEN_PROFILE_4K60;
  }
  if (kind === 'video' && broadcast && effectiveQuality === '4k60') return CAMERA_PROFILE_4K60;
  return CAMERA_PROFILE;
}

function parseVideoJoinPayload(payload: string): VideoCaptureProfile {
  const [wRaw, hRaw, qRaw, fpsRaw, screenRaw] = payload.trim().split(/\s+/);
  const screenShare = screenRaw === 'screen' || screenRaw === 'true' || screenRaw === '1';
  const fallback = screenShare ? SCREEN_PROFILE_4K60 : CAMERA_PROFILE;
  const width = Number.parseInt(wRaw ?? '', 10);
  const height = Number.parseInt(hRaw ?? '', 10);
  const quality = Number.parseInt(qRaw ?? '', 10);
  const fps = Number.parseInt(fpsRaw ?? '', 10);
  const boundedEven = (value: number, fallbackValue: number, maximum: number): number => {
    if (!Number.isFinite(value) || value <= 0) return fallbackValue;
    const clamped = Math.max(2, Math.min(maximum, Math.trunc(value)));
    return clamped - (clamped % 2);
  };
  return {
    width: boundedEven(width, fallback.width, MAX_PEER_VIDEO_WIDTH),
    height: boundedEven(height, fallback.height, MAX_PEER_VIDEO_HEIGHT),
    quality: Number.isFinite(quality) ? Math.max(0, Math.min(100, quality)) : fallback.quality,
    fps: Number.isFinite(fps) && fps > 0
      ? Math.max(1, Math.min(MAX_PEER_VIDEO_FPS, fps))
      : fallback.fps,
    profile: screenShare ? 'screen' : 'camera',
    screenShare,
  };
}

// -------------------------------------------------------------------
// Main engine
// -------------------------------------------------------------------

export type LocalRecordingStartResult =
  | { started: true }
  | { started: false; reason: 'no-media' | 'already-recording' | 'finalizing' | 'unavailable' | 'failed' };

/** Local-only capture. Chunks stay with this session until the blob is consumed. */
type LocalRecordingSession = {
  recorder: MediaRecorder;
  chunks: Blob[];
  mimeType: string;
  stopped: Promise<void>;
  markStopped: () => void;
  stopSettled: boolean;
  finalize: Promise<Blob | null> | null;
  blob: Blob | null;
};

/** Narrow private protocol adapter implemented by the authenticated transport
 * owner. Cadence does not cast a different socket implementation to IRCClient. */
export interface CadenceMediaClientPort {
  readonly currentNick: string;
  readonly extraMessageHandlers: Set<(message: IRCMessage) => void>;
  readonly binaryHandlers: Set<(data: Uint8Array) => void>;
  sendRaw(command: string, ...params: string[]): boolean;
  sendBinary(bytes: Uint8Array): boolean;
  send?(line: string): boolean;
}

/** MCHUNK/* chunks and `AUDIO_FRAME|VIDEO_FRAME|VIDEO_KEYFRAME/<nick>`. */
export function isLegacyMediaFrameSubtype(subtype: string): boolean {
  if (subtype.startsWith('MCHUNK/')) return true;
  const slash = subtype.indexOf('/');
  if (slash < 0) return false;
  const legacyType = subtype.slice(0, slash);
  return legacyType === 'AUDIO_FRAME' || legacyType === 'VIDEO_FRAME' || legacyType === 'VIDEO_KEYFRAME';
}

export class CadenceMediaEngine {
  private client: CadenceMediaClientPort | null = null;
  private readonly cb: CadenceMediaCallbacks;
  private readonly defaultKind: MediaKind;

  // --- WS media plane (browser media over binary WebSocket frames) ----------
  /** Server-issued per-stream MAC key for the active call. Null until an
   *  `EVENT <nick> MEDIA MACKEY <#chan> <b64>` arrives — i.e. the server opted
   *  in (`[media].ws_media_relay`). While null, sendFrame stays a no-op. */
  private wsMediaKey: CryptoKey | null = null;
  private wsMyNick = '';
  private wsAudSeq = 0;
  private wsVidSeq = 0;
  private readonly streamRouter = new MediaStreamRouter();
  /** Client this engine's media handlers are currently registered on. */
  private boundMediaClient: CadenceMediaClientPort | null = null;
  // Stable references so they can be added to / removed from the client's
  // subscriber sets across setClient transitions.
  private readonly onMediaServerMessageBound = (msg: IRCMessage) => this.handleMediaServerMessage(msg);
  private readonly onMediaDatagramBound = (data: Uint8Array) => this.handleMediaDatagram(data);

  private wasm:      OpcodecWasm | null = null;
  private wasmReady  = false;
  private wasmPromise: Promise<OpcodecWasm> | null = null;
  private wasmFrameFlushScheduled = false;
  private pendingWasmFrames = new Map<string, {
    nick: string;
    channel: string;
    ftype: string;
    frame: Uint8Array;
    generation: number;
  }>();

  private localStream: MediaStream | null = null;
  private localKind:   MediaKind | null   = null;
  private screenShareStream: MediaStream | null = null;
  private activeRoom:  string | null      = null;
  private callState:   CallState          = 'idle';
  private callWith     = '';

  private audEnc: CadenceVoxEncoder | null = null;
  private localMuted = false;
  private vidEnc: CadenceVisEncoder | null = null;
  private localVideoProfile: VideoCaptureProfile | null = null;

  private audioCtx:     AudioContext | null = null;
  private audioWorklet: AudioWorkletNode | ScriptProcessorNode | null = null;
  private audioPipeline: AudioCapturePipeline | null = null;
  private stagedAudioOperations = new Set<StagedAudioOperation>();
  private vidFrameTimer: ReturnType<typeof setInterval> | null = null;
  private vidCanvas:    HTMLCanvasElement | null = null;
  private vidCapture:   HTMLVideoElement | null  = null;

  /* Worker-path state (Chromium: MediaStreamTrackProcessor + OffscreenCanvas) */
  private vidWorker:    Worker | null = null;
  private videoOperationGeneration = 0;
  private workerReady   = false;
  /* Cloned video track retained on the MAIN thread in the readable-stream
   * worker path (MediaStreamTrackProcessor consumes it here; only its
   * `.readable` is transferred). Terminating the worker does NOT stop this
   * clone — it is an independent handle on the camera source — so it must be
   * stopped explicitly on teardown or the camera stays live. Null in the
   * transferable-track path, where the clone is moved into the worker and dies
   * with terminate(). */
  private vidWorkerTrack: MediaStreamTrack | null = null;

  private speakingCtx:   AudioContext | null = null;
  private speakingTimer: ReturnType<typeof setInterval> | null = null;

  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly RING_TIMEOUT_MS = 30_000;

  private readonly registry = new PeerRegistry({
    sampleRate:   SAMPLE_RATE,
    audioQuality: () => this.audioQuality,
    videoW:       VIDEO_WIDTH,
    videoH:       VIDEO_HEIGHT,
    speakingRms:  SPEAKING_RMS,
  });


  private localFid = 0;

  private presenceList      = new Set<string>();
  private negotiatedBitrate = new Map<string, number>();
  private audioLevelTimer: ReturnType<typeof setInterval> | null = null;
  private mooringSessions = new Map<string, MooringSession>();
  private mooringPeerNonces = new Map<string, string>();
  private peerMediaSigningKeys = new Map<string, CryptoKey>();
  // The value is the attachment lifecycle captured when async WebCrypto work
  // starts. Detach/leave advances that lifecycle so a late continuation can
  // never resurrect a retired physical attachment.
  private pendingMooringPeers = new Map<string, number>();
  private mooringPeerLifecycles = new Map<string, number>();
  private mooringGroupKey: MooringGroup | null = null;
  private mooringGroupKeyPromise: Promise<MooringGroup> | null = null;
  private mediaE2eeEpoch = 0;
  private mediaE2eeGeneration = 0;
  private selfDetachedEpochFloor: {
    room: string;
    epoch: number;
    participants: Set<string>;
  } | null = null;
  private mediaCallNonce: Uint8Array | null = null;
  private readonly mediaAttachmentId = crypto.getRandomValues(new Uint8Array(MEDIA_ATTACHMENT_BYTES));
  private mediaEphemeralKeyPair: CryptoKeyPair | null = null;
  private mediaEphemeralKeyPairPromise: Promise<CryptoKeyPair> | null = null;
  private mediaSigningIdentity: DeviceSigningKeys | null = null;
  private mediaSigningIdentityPromise: Promise<DeviceSigningKeys> | null = null;
  // Fences async crypto write-backs so a continuation scheduled during call A
  // cannot resurrect/clobber E2EE key state after hangup or into a later call.
  private readonly callGuard = new TeardownGuard();
  private mediaIdentity: DeviceKeys | null = null;
  private mediaIdentityPromise: Promise<DeviceKeys> | null = null;
  private scopedPublicIdentity: MediaPublicIdentity | null = null;
  private scopedPublicIdentityPromise: Promise<MediaPublicIdentity> | null = null;
  private readonly identityAdapter: MediaIdentityAdapter | null;
  private readonly identityContextProvider: (() => MediaIdentityContext | null) | null;
  private callRef = crypto.randomUUID();
  private callOperationGeneration = 0;
  private incomingKind: MediaKind;

  /* PTT */
  private pttMode   = false;
  private pttActive = false;

  /* Recording */
  private recLive: LocalRecordingSession | null = null;
  private recFinalizing: LocalRecordingSession | null = null;
  private nearCapacityFired = false;

  /* Adaptive network */
  private suggestedBps     = 0;
  private observedNetworkTier: NetworkQualityTier | null = null;
  private qualityPolicy: import('./types').MediaQualityPolicy = 'auto';
  private networkTier: NetworkQualityTier = 0;
  private prevNetworkTier: NetworkQualityTier = 0;
  private videoSkipCount   = 0;
  private audioQuality: CadenceVoxQuality = AUDIO_QUALITY;

  private lastLossRate  = 0;
  private lastDecodeAt  = 0;

  constructor(callbacks: CadenceMediaCallbacks, options: { kind: MediaKind; identityAdapter?: MediaIdentityAdapter; identityContext?: () => MediaIdentityContext | null } = { kind: 'video' }) {
    this.cb          = callbacks;
    this.defaultKind = options.kind;
    this.incomingKind = options.kind;
    this.identityAdapter = options.identityAdapter ?? null;
    this.identityContextProvider = options.identityContext ?? null;

    this.registry.onPeerStateChanged = s => this.cb.onPeerState?.(s);
    this.registry.onPeerLeft         = n => this.cb.onPeerLeft(n);
    this.registry.onPeerSpeaking     = (n, s) => this.cb.onPeerSpeaking?.(n, s);

    // This is deliberately fire-and-forget. A first call never waits on a
    // browser capability advisory; once cached, later 4K capture choices may
    // conservatively use the existing 1080p profile instead.
    highResolutionCapability.prime();
  }

  setClient(client: CadenceMediaClientPort | null) {
    const prev = this.client;
    const replacedClient = Boolean(prev && client && prev !== client);
    this.client = client;
    // Move the media-plane subscriptions to the new client (binary datagrams +
    // EVENT MEDIA MACKEY/JOIN/ROSTER), tolerating repeat calls with the same client.
    if (this.boundMediaClient && this.boundMediaClient !== client) {
      this.boundMediaClient.binaryHandlers.delete(this.onMediaDatagramBound);
      this.boundMediaClient.extraMessageHandlers.delete(this.onMediaServerMessageBound);
      this.boundMediaClient = null;
    }
    if (client && this.boundMediaClient !== client) {
      client.binaryHandlers.add(this.onMediaDatagramBound);
      client.extraMessageHandlers.add(this.onMediaServerMessageBound);
      this.boundMediaClient = client;
    }
    // A direct client replacement is an owner/connection boundary. Never carry
    // camera tracks, peer state, MAC keys, or call routing into the replacement
    // session, even when the store swaps clients without an intermediate null.
    if (replacedClient) { this.setIdle(); return; }
    if (!client && this.callState !== 'idle') { this.setIdle(); return; }
    if (client && !prev && this.callState === 'in_call' && this.activeRoom) {
      const room = this.activeRoom;
      setTimeout(() => {
        if (this.client && this.activeRoom === room) {
          this.mediaframeCmd(room, 'VOICE_JOIN', `${SAMPLE_RATE} ${AUDIO_CHANNELS}`);
          this.publishMuteState(room);
          if (this.localKind === 'video' || this.localKind === 'screen') {
            const profile = this.localVideoProfile ?? videoProfileFor(this.localKind);
            this.mediaframeCmd(
              room,
              'VIDEO_JOIN',
              `${profile.width} ${profile.height} ${profile.quality} ${profile.fps}${profile.screenShare ? ' screen' : ''}`,
            );
          }
          this.mediaframeCmd(room, 'ROSTER');
        }
      }, 500);
    }
  }

  /** Private binary ingress from the authenticated physical transport. */
  receiveBinary(data: Uint8Array): void { this.handleMediaDatagram(data); }

  getNetworkStats(): {
    suggestedBps: number; tier: NetworkQualityTier;
    jitterMs: number; lossRate: number;
    framesEncoded: number; framesDecoded: number;
    dtxSuppressedCount: number; noiseDb: number;
  } {
    return {
      suggestedBps:       this.suggestedBps,
      tier:               this.networkTier,
      jitterMs:           this.registry.lastJitterMs,
      lossRate:           this.lastLossRate,
      framesEncoded:      this.audEnc?.framesEncoded ?? 0,
      framesDecoded:      this.registry.totalFramesDecoded(),
      dtxSuppressedCount: this.audEnc?.dtxSuppressedCount ?? 0,
      noiseDb:            this.audEnc?.getNoiseDb() ?? -100,
    };
  }

  getMediaCounters() {
    const playout = this.registry.getAudioPlayoutCounters();
    return {
      audioUnderruns: playout.underruns, queuedAudioFrames: playout.queued,
      lateAudioFrames: playout.late, droppedAudioFrames: playout.dropped,
      droppedVideoFrames: null,
      encodedAudioFrames: this.audEnc?.framesEncoded ?? null,
      decodedAudioFrames: this.registry.totalFramesDecoded(),
      encodedVideoFrames: this.vidEnc?.framesEncoded ?? null,
      decodedVideoFrames: this.registry.totalVideoFramesDecoded(),
    };
  }

  getLocalStream()  { return this.localStream; }
  getLocalKind()    { return this.localKind; }
  getCallState()    { return { callState: this.callState, callWith: this.callWith, callChannel: this.activeRoom }; }
  getCallRef() { return this.callRef; }
  setQualityPolicy(policy: import('./types').MediaQualityPolicy): void {
    this.qualityPolicy = policy;
    this.applyQualityTier(this.observedNetworkTier ?? this.networkTier);
    if (policy === 'audio-priority' && (this.vidEnc || this.vidWorker)) this.stopVideoCapture();
  }
  getQualityObservation(): import('./types').MediaQualityObservation {
    const inCall = this.callState === 'in_call';
    const encodingVideo = !!(this.vidEnc || this.vidWorker);
    return {
      observedNetworkTier: this.observedNetworkTier,
      observedAudioQuality: this.audEnc && this.audioQuality !== 3 ? this.audioQuality : null,
      videoState: encodingVideo ? 'encoding' : inCall && this.audEnc ? 'audio-only' : inCall ? 'unknown' : 'inactive',
    };
  }

  getPeers(): Map<string, CadencePeerState> {
    const out = new Map<string, CadencePeerState>();
    for (const pm of this.registry.all()) out.set(pm.state.nick, pm.state);
    return out;
  }

  getPresenceList(): string[] { return Array.from(this.presenceList); }

  async setOutput(deviceId: string | null, volumePercent: number): Promise<import('./PeerRegistry').AudioOutputEffect> {
    return this.registry.setOutput(deviceId, volumePercent / 100);
  }
  getOutputEffect(): import('./PeerRegistry').AudioOutputEffect { return this.registry.outputEffect(); }

  async recoverAudio(): Promise<{ readonly state: 'applied' | 'deferred' | 'rejected'; readonly reason: string | null }> {
    const captureContext = this.audioCtx;
    const speakingContext = this.speakingCtx;
    const contexts = [captureContext, speakingContext].filter((context): context is AudioContext => !!context);
    try {
      // Start every owned resume in this call stack so browser transient
      // activation reaches capture, VAD, and remote playout contexts together.
      const captureResumes = contexts.map(context => {
        if (context.state === 'closed') return Promise.reject(new Error('closed'));
        try { return context.resume(); } catch (error) { return Promise.reject(error); }
      });
      const playoutRecovery = this.registry.recoverAudio();
      await Promise.all(captureResumes);
      const localContextsStillRunning = this.audioCtx === captureContext && this.speakingCtx === speakingContext
        && contexts.every(context => context.state === 'running');
      if (!localContextsStillRunning) return { state: 'rejected', reason: 'capture-context-changed' };
      const output = await playoutRecovery;
      if (output.state === 'rejected') return output;
      if (output.state === 'deferred' && output.reason !== null) return output;
      if (this.audioCtx !== captureContext || this.speakingCtx !== speakingContext
        || contexts.some(context => context.state !== 'running')) return { state: 'rejected', reason: 'capture-context-changed' };
      if (!contexts.length && output.state === 'deferred') return { state: 'deferred', reason: null };
      return { state: 'applied', reason: null };
    } catch { return { state: 'rejected', reason: 'capture-context-resume-failed' }; }
  }

  /** Replace only the active microphone track while keeping the call, video
   * publication, and mute state. The old microphone is stopped after the new
   * encoder source is running successfully. */
  async replaceAudioInput(stream: MediaStream, preacquiredContext: AudioContext | null): Promise<boolean> {
    const prior = this.localStream;
    const room = this.activeRoom;
    const priorKind = this.localKind;
    if (this.callState !== 'in_call' || !room || !prior || !priorKind || priorKind === 'screen') return false;
    const newAudioTracks = stream.getAudioTracks().filter(track => track.readyState === 'live');
    const replacement = newAudioTracks[0];
    if (!replacement) return false;
    const oldAudioTracks = prior.getAudioTracks();
    const oldVideoTracks = prior.getVideoTracks().filter(track => track.readyState === 'live');
    const combined = new MediaStream([replacement, ...oldVideoTracks]);
    const staged = this.registerStagedAudioOperation(stream.getTracks(), preacquiredContext);
    const operation = this.callOperationGeneration;
    const socket = this.client;
    const current = () => this.callOperationGeneration === operation && this.activeRoom === room && this.client === socket && this.callState === 'in_call';
    let transferred = false;
    try {
      const preparation = this.prepareAudioPipeline(combined, preacquiredContext, () => current() && !staged.isCancelled(), staged.setCleanup)
        .then(pipeline => { if (staged.isCancelled()) { pipeline.dispose(); return null; } staged.setPipeline(pipeline); return pipeline; }, error => {
          if (staged.isCancelled()) return null;
          throw error;
        });
      const pipeline = await Promise.race([preparation, staged.cancelled]);
      if (!pipeline || staged.isCancelled() || !current()) { staged.cancel(); return false; }
      // Perform all allocations that can fail before transferring stream
      // ownership. The old encoder and local stream remain live on failure.
      this.reconcileAudioPipelineQuality(pipeline);
      // Read mute from the still-owned old track at the exact ownership
      // transfer point, after all setup awaits have completed.
      replacement.enabled = !this.localMuted && (oldAudioTracks.length === 0 || oldAudioTracks.every(track => track.enabled));
      if (!current() || staged.isCancelled()) return false;
      this.localStream = combined;
      this.localKind = priorKind;
      staged.transfer();
      this.installAudioPipeline(pipeline);
      transferred = true;
      combined.getTracks().forEach(track => track.addEventListener('ended', () => {
        if (this.localStream !== combined) return;
        if (track.kind === 'audio') {
          this.stopAudioCapture();
          this.cb.onError('Local microphone ended');
        }
        if (combined.getTracks().every(item => item.readyState === 'ended')) this.releaseMedia();
      }, { once: true }));
      oldAudioTracks.forEach(track => { try { track.stop(); } catch { /* best-effort */ } });
      for (const track of stream.getTracks()) if (track !== replacement) { try { track.stop(); } catch { /* best-effort */ } }
      try { this.cb.onLocalStream(combined); } catch { /* isolate observers from media ownership */ }
      if (!current()) return false;
      this.startSpeakingMeter(combined);
      return true;
    } catch {
      if (!transferred) {
        staged.cancel();
      }
      return false;
    }
  }

  private registerStagedAudioOperation(ownedTracks: readonly MediaStreamTrack[], context: AudioContext | null): StagedAudioOperation {
    let cancelled = false;
    let pipeline: AudioCapturePipeline | null = null;
    let cleanup: (() => void) | null = null;
    let settle!: (value: false) => void;
    const cancelledPromise = new Promise<false>(resolve => { settle = resolve; });
    const stopOwnedTracks = () => { for (const track of ownedTracks) { try { track.stop(); } catch { /* best-effort */ } } };
    const closeContext = () => { if (context && context.state !== 'closed') void context.close().catch(() => {}); };
    const operation: StagedAudioOperation = {
      cancelled: cancelledPromise,
      isCancelled: () => cancelled,
      setPipeline(value) { if (cancelled) value.dispose(); else pipeline = value; },
      setCleanup(value) { if (cancelled) value(); else cleanup = value; },
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        this.stagedAudioOperations.delete(operation);
        try { pipeline?.dispose(); } catch { /* staged resources are best-effort */ }
        try { cleanup?.(); } catch { /* partial staged resources are best-effort */ }
        pipeline = null; cleanup = null;
        stopOwnedTracks(); closeContext(); settle(false);
      },
      transfer: () => {
        if (cancelled) return;
        this.stagedAudioOperations.delete(operation);
        pipeline = null; cleanup = null;
      },
    };
    this.stagedAudioOperations.add(operation);
    return operation;
  }

  private cancelStagedAudioOperations(): void {
    for (const operation of [...this.stagedAudioOperations]) operation.cancel();
  }

  setDeafened(deafened: boolean): void {
    this.registry.setDeafened(deafened);
    if (this.activeRoom) this.mediaframeCmd(this.activeRoom, deafened ? 'DEAFEN' : 'UNDEAFEN');
  }

  /** Local media E2EE fingerprint for out-of-band TOFU display. */
  async getLocalMediaE2eeFingerprint(): Promise<string> {
    const session = await this.createMooringSession();
    try {
      return await session.getFingerprint();
    } finally {
      session.destroy();
    }
  }

  private identityContext(): MediaIdentityContext | null {
    const context = this.identityContextProvider?.() ?? null;
    return context && context.callRef === this.callRef && this.activeRoom
      && context.conversationId.toLowerCase() === this.activeRoom.toLowerCase() ? context : null;
  }
  private sameIdentityContext(a: MediaIdentityContext | null, b: MediaIdentityContext | null): boolean {
    return !!a && !!b && a.callRef === b.callRef && a.conversationId === b.conversationId
      && a.owner.ownerRef === b.owner.ownerRef && a.owner.accountGeneration === b.owner.accountGeneration
      && a.owner.connectionGeneration === b.owner.connectionGeneration;
  }

  private ensureScopedPublicIdentity(): Promise<MediaPublicIdentity> {
    if (!this.identityAdapter) return Promise.reject(new Error('Scoped media identity adapter unavailable'));
    const context = this.identityContext();
    if (!context) return Promise.reject(new Error('Scoped media identity context unavailable'));
    if (this.scopedPublicIdentity && this.scopedPublicIdentity.directoryRevision) return Promise.resolve(this.scopedPublicIdentity);
    if (!this.scopedPublicIdentityPromise) {
      const room = this.activeRoom;
      const callRef = this.callRef;
      this.scopedPublicIdentityPromise = this.identityAdapter.getPublicIdentity(context).then(identity => {
        if (!identity || !identity.deviceId || !identity.directoryRevision || identity.ecdhPublicRaw.byteLength !== 65 || identity.signingPublicRaw.byteLength !== MEDIA_SIGNING_PUBLIC_BYTES) throw new Error('Scoped media identity unavailable');
        if (this.activeRoom !== room || this.callRef !== callRef || !this.sameIdentityContext(this.identityContext(), context)) throw new Error('Media identity context changed');
        this.scopedPublicIdentity = identity;
        return identity;
      }).catch(error => { this.scopedPublicIdentityPromise = null; throw error; });
    }
    return this.scopedPublicIdentityPromise;
  }

  private ensureMediaIdentity(): Promise<DeviceKeys> {
    if (this.identityAdapter) return Promise.reject(new Error('Legacy media identity is disabled for scoped calls'));
    if (this.mediaIdentity) return Promise.resolve(this.mediaIdentity);
    // Reuse the account-published DM ECDH identity. A separate, unadvertised
    // media key would let a malicious relay substitute both handshake halves.
    if (!this.mediaIdentityPromise) {
      this.mediaIdentityPromise = deviceKeys()
        .then((keys) => {
          if (!keys) throw new Error('Durable E2EE device identity unavailable');
          this.mediaIdentity = keys;
          return keys;
        })
        .catch((error) => {
          this.mediaIdentityPromise = null;
          throw error;
        });
    }
    return this.mediaIdentityPromise;
  }

  private async ensureIdentityReady(): Promise<void> {
    if (this.identityAdapter) { await this.ensureScopedPublicIdentity(); return; }
    await this.ensureMediaIdentity();
    await this.ensureMediaSigningIdentity();
  }

  getScreenStream(nick: string): MediaStream | null {
    return this.registry.getScreenStream(nick);
  }

  resetPeerStream(nick: string) { this.registry.reset(nick); }

  // ----------------------------------------------------------------
  // WASM bootstrap
  // ----------------------------------------------------------------

  private ensureWasm(): Promise<OpcodecWasm> {
    if (this.wasm) return Promise.resolve(this.wasm);
    if (!this.wasmPromise) {
      this.wasmPromise = OpcodecWasm.load(WASM_URL)
        .then((wasm) => {
          this.wasm = wasm;
          this.wasmReady = true;
          this.registry.setWasm(wasm);
          this.wasmPromise = null;
          return wasm;
        })
        .catch((error: unknown) => {
          this.wasmPromise = null;
          throw error;
        });
    }
    return this.wasmPromise;
  }

  // ----------------------------------------------------------------
  // Media capture
  // ----------------------------------------------------------------

  private mediaAllowed(kind: MediaKind) {
    if (kind === 'voice') return this.cb.enableVoiceCalls?.() ?? true;
    return this.cb.enableVideoCalls?.() ?? true;
  }

  /**
   * Adopt a stream already acquired under a user gesture (desktop Chromium
   * drops transient activation across awaits — AppShell captures first).
   */
  private adoptLocalStream(stream: MediaStream, kind: MediaKind): MediaStream {
    if (this.localStream && this.localStream !== stream) this.releaseMedia();
    this.localStream = stream;
    this.localKind = kind;
    this.applyLocalMute(stream);
    this.cb.onLocalStream(stream);
    stream.getTracks().forEach((t) => {
      t.addEventListener('ended', () => {
        if (this.localStream !== stream) return;
        if (kind === 'screen') {
          this.releaseMedia();
          return;
        }
        if (stream.getTracks().every((x) => x.readyState === 'ended')) this.releaseMedia();
      });
    });
    return stream;
  }

  private async capture(
    kind: MediaKind,
    quality: StreamQuality = '4k60',
    broadcast = false,
    selectedProfile?: VideoCaptureProfile,
    isOperationCurrent: () => boolean = () => true,
  ): Promise<MediaStream> {
    if (!isOperationCurrent()) throw new Error('Media call operation retired');
    if (this.localStream && this.localKind === kind) return this.localStream;
    if (this.localStream) this.releaseMedia();
    if (!this.mediaAllowed(kind)) throw new Error(`${kind} media is disabled`);
    const devs = navigator.mediaDevices;
    if (!devs) throw new Error('Media devices unavailable');
    const profile = selectedProfile ?? videoProfileFor(kind, quality, broadcast);
    const settings = this.cb.getMediaSettings?.();

    if (kind === 'screen') {
      const stream = await devs.getDisplayMedia({
        video: {
          width: { ideal: profile.width, max: profile.width },
          height: { ideal: profile.height, max: profile.height },
          frameRate: { ideal: profile.fps, max: profile.fps },
        },
        audio: true,
      });
      if (!isOperationCurrent()) { stream.getTracks().forEach(track => track.stop()); throw new Error('Media call operation retired'); }
      return this.adoptLocalStream(stream, kind);
    }

    // Constraint ladder: preferred devices → soft ideals → bare audio/video.
    // Stale `{ exact: deviceId }` from another machine/session is a common
    // desktop "Join video does nothing" failure mode.
    const attempts: MediaStreamConstraints[] = [
      {
        audio: {
          ...(settings?.inputDeviceId ? { deviceId: { exact: settings.inputDeviceId } } : {}),
          noiseSuppression: settings?.noiseSuppression ?? true,
          echoCancellation: settings?.echoCancellation ?? true,
        },
        video: kind === 'video'
          ? {
              ...(settings?.cameraDeviceId ? { deviceId: { exact: settings.cameraDeviceId } } : {}),
              width: { ideal: profile.width, max: profile.width },
              height: { ideal: profile.height, max: profile.height },
              frameRate: { ideal: profile.fps, max: profile.fps },
            }
          : false,
      },
      {
        audio: {
          noiseSuppression: settings?.noiseSuppression ?? true,
          echoCancellation: settings?.echoCancellation ?? true,
        },
        video: kind === 'video'
          ? {
              width: { ideal: Math.min(profile.width, 1280) },
              height: { ideal: Math.min(profile.height, 720) },
              frameRate: { ideal: Math.min(profile.fps, 30) },
            }
          : false,
      },
      {
        audio: true,
        video: kind === 'video',
      },
    ];

    let lastError: unknown;
    for (const constraints of attempts) {
      try {
        const stream = await devs.getUserMedia(constraints);
        if (!isOperationCurrent()) { stream.getTracks().forEach(track => track.stop()); throw new Error('Media call operation retired'); }
        return this.adoptLocalStream(stream, kind);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(`${kind} media capture failed`);
  }

  private releaseMedia() {
    if (this.callState === 'in_call' && this.activeRoom) {
      const ch = this.activeRoom;
      if (this.screenShareStream || this.localKind === 'voice' || this.localKind === 'video') this.mediaframeCmd(ch, 'VOICE_LEAVE');
      if (this.localKind === 'video') this.mediaframeCmd(ch, 'VIDEO_LEAVE');
      if (this.localKind === 'screen') this.mediaframeCmd(ch, 'VIDEO_LEAVE');
    }
    this.stopAudioCapture();
    this.stopVideoCapture();
    this.stopSpeakingMeter();
    this.localStream?.getTracks().forEach(t => t.stop());
    this.localStream = null;
    this.localKind   = null;
    this.screenShareStream?.getTracks().forEach(t => t.stop());
    this.screenShareStream = null;
    this.localVideoProfile = null;
    this.cb.onLocalStream(null);
  }

  // ----------------------------------------------------------------
  // Audio capture + encode loop
  // ----------------------------------------------------------------

  private async prepareAudioPipeline(stream: MediaStream, preacquiredContext: AudioContext | null | undefined,
    isOperationCurrent: () => boolean, registerCleanup?: (cleanup: () => void) => void): Promise<AudioCapturePipeline> {
    // Retain a gesture-created context before ensureWasm's first await so a
    // call retirement can close it even while codec setup is pending.
    let context: AudioContext | null = preacquiredContext ?? null;
    let encoder: CadenceVoxEncoder | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let processor: AudioWorkletNode | ScriptProcessorNode | null = null;
    let workletSink: GainNode | null = null;
    let quality: CadenceVoxQuality;
    let noiseSuppress: boolean;
    let activated = false;
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      activated = false;
      try { processor?.disconnect(); } catch { /* already disconnected */ }
      try { workletSink?.disconnect(); } catch { /* already disconnected */ }
      if (processor && 'port' in processor) processor.port.onmessage = null;
      if (processor && 'onaudioprocess' in processor) processor.onaudioprocess = null;
      try { source?.disconnect(); } catch { /* already disconnected */ }
      if (context && context.state !== 'closed') void context.close().catch(() => {});
      try { encoder?.destroy(); } catch { /* encoder teardown is best effort */ }
    };
    registerCleanup?.(dispose);
    try {
      if (!isOperationCurrent()) throw new Error('Media call operation retired');
      let wasm: OpcodecWasm;
      try {
        wasm = await this.ensureWasm();
        if (!isOperationCurrent()) throw new Error('Media call operation retired');
        const mq = this.cb.getMediaQuality?.();
        quality = this.audioQuality;
        noiseSuppress = mq?.noiseSuppress ?? true;
        encoder = wasm.audioEncoder(SAMPLE_RATE, quality, noiseSuppress);
      } catch {
        if (!isOperationCurrent()) throw new Error('Media call operation retired');
        this.cb.onError('Codec unavailable — audio capture disabled');
        throw new Error('Codec unavailable — audio capture disabled');
      }
      if (!isOperationCurrent()) throw new Error('Media call operation retired');
      context = preacquiredContext ?? new AudioContext({ sampleRate: SAMPLE_RATE });
      if (context.state === 'closed') throw new Error('Gesture-authorized audio context is closed');
      try { await context.resume(); }
      catch { throw new Error('Audio context could not resume'); }
      if (!isOperationCurrent() || context.state !== 'running') throw new Error('Audio context could not resume');
      source = context.createMediaStreamSource(stream);
      const frameSize = CADENCEVOX_FRAME_48K * AUDIO_CHANNELS;
      let useWorklet = false;
      try {
        // A blob: URL, not data:, so the shell CSP can allow it (script-src
        // blob:) without admitting data: scripts.
        const workletUrl = URL.createObjectURL(new Blob([AUDIO_WORKLET_CODE], { type: 'text/javascript' }));
        try { await context.audioWorklet.addModule(workletUrl); }
        finally { URL.revokeObjectURL(workletUrl); }
        if (!isOperationCurrent()) throw new Error('Media call operation retired');
        useWorklet = true;
      } catch (error) { if (!isOperationCurrent()) throw error; /* ScriptProcessor fallback */ }
      if (!isOperationCurrent()) throw new Error('Media call operation retired');
      if (useWorklet) {
        const node = new AudioWorkletNode(context, 'cadencevox-capture', { processorOptions: { frameSize } });
        processor = node;
        node.port.onmessage = event => { if (activated && this.audioPipeline?.processor === node) this.onAudioFrame(event.data as Int16Array); };
        source.connect(node);
        // Safari/iOS only pulls a worklet that reaches the destination;
        // route it through a silent gain so process() actually runs.
        workletSink = context.createGain();
        workletSink.gain.value = 0;
        node.connect(workletSink);
        workletSink.connect(context.destination);
      } else {
        const proc = context.createScriptProcessor(4096, 1, 1);
        processor = proc;
        let accumulator = new Float32Array(0);
        const resampler = createMonoResampler(context.sampleRate, SAMPLE_RATE);
        proc.onaudioprocess = event => {
          if (!activated || this.audioPipeline?.processor !== proc) return;
          const channel = resampler.push(event.inputBuffer.getChannelData(0));
          const merged = new Float32Array(accumulator.length + channel.length);
          merged.set(accumulator, 0); merged.set(channel, accumulator.length); accumulator = merged;
          let offset = 0;
          while (accumulator.length - offset >= CADENCEVOX_FRAME_48K) {
            const samples = new Int16Array(frameSize);
            for (let sample = 0; sample < CADENCEVOX_FRAME_48K; sample++) {
              const value = Math.max(-1, Math.min(1, accumulator[offset + sample]!));
              samples[sample * 2] = value * 32767; samples[sample * 2 + 1] = value * 32767;
            }
            this.onAudioFrame(samples); offset += CADENCEVOX_FRAME_48K;
          }
          accumulator = accumulator.slice(offset);
        };
        source.connect(proc); proc.connect(context.destination);
      }
      if (!isOperationCurrent()) throw new Error('Media call operation retired');
      const candidate: AudioCapturePipeline = {
        context: context!, get encoder() { return encoder!; }, set encoder(value) { encoder = value; },
        quality, noiseSuppress,
        source: source!, processor: processor!,
        activate() { activated = true; }, dispose,
      };
      return candidate;
    } catch (error) {
      dispose();
      if (error instanceof Error && error.message === 'Audio context could not resume' && isOperationCurrent()) this.cb.onError('Audio context could not resume');
      throw error;
    }
  }

  private installAudioPipeline(pipeline: AudioCapturePipeline): void {
    const previous = this.audioPipeline;
    this.audioPipeline = pipeline;
    this.audioCtx = pipeline.context;
    this.audioWorklet = pipeline.processor;
    this.audEnc = pipeline.encoder;
    pipeline.activate();
    try { previous?.dispose(); } catch { /* old pipeline teardown is best effort */ }
  }

  /** Bring a staged encoder up to the policy that is current at the exact
   * ownership transfer point. Network observations may change while browser
   * capture setup is awaiting permission/context/worklet readiness. */
  private reconcileAudioPipelineQuality(pipeline: AudioCapturePipeline): void {
    const targetQuality = this.audioQuality;
    const targetNoiseSuppression = this.cb.getMediaQuality?.()?.noiseSuppress ?? pipeline.noiseSuppress;
    if (pipeline.quality === targetQuality && pipeline.noiseSuppress === targetNoiseSuppression) return;
    const wasm = this.wasm;
    if (!wasm) throw new Error('Codec unavailable — audio capture disabled');
    const next = wasm.audioEncoder(SAMPLE_RATE, targetQuality, targetNoiseSuppression);
    const previous = pipeline.encoder;
    pipeline.encoder = next;
    pipeline.quality = targetQuality;
    pipeline.noiseSuppress = targetNoiseSuppression;
    try { previous.destroy(); } catch { /* staged encoder teardown is best effort */ }
  }

  private async startAudioCapture(stream: MediaStream, preacquiredContext?: AudioContext | null,
    isOperationCurrent: () => boolean = () => true, retireCallOnCodecFailure = true): Promise<void> {
    if (!isOperationCurrent()) return;
    const staged = this.registerStagedAudioOperation(stream.getTracks(), preacquiredContext ?? null);
    let pipeline: AudioCapturePipeline | null;
    try {
      const preparation = this.prepareAudioPipeline(stream, preacquiredContext, () => isOperationCurrent() && !staged.isCancelled(), staged.setCleanup)
        .then(value => { if (staged.isCancelled()) { value.dispose(); return null; } staged.setPipeline(value); return value; }, error => {
          if (staged.isCancelled()) return null;
          throw error;
        });
      const prepared = await Promise.race([preparation, staged.cancelled]);
      pipeline = prepared === false ? null : prepared;
    }
    catch (error) {
      staged.cancel();
      if (isOperationCurrent() && retireCallOnCodecFailure && error instanceof Error && error.message.startsWith('Codec unavailable')) this.setIdle();
      throw error;
    }
    if (!pipeline || staged.isCancelled() || !isOperationCurrent()) { staged.cancel(); return; }
    try { this.reconcileAudioPipelineQuality(pipeline); }
    catch (error) {
      staged.cancel();
      if (retireCallOnCodecFailure && error instanceof Error && error.message.startsWith('Codec unavailable')) this.setIdle();
      throw error;
    }
    staged.transfer();
    this.installAudioPipeline(pipeline);
  }

  private onAudioFrame(i16: Int16Array) {
    if (!this.audEnc || !this.activeRoom) return;
    const encoded = this.audEnc.encode(i16);
    if (!encoded || !encoded.length) return;
    this.sendFrame(this.activeRoom, 'AUDIO', encoded);
  }

  private stopAudioCapture() {
    const pipeline = this.audioPipeline;
    const processor = this.audioWorklet;
    const context = this.audioCtx;
    const encoder = this.audEnc;
    this.audioPipeline = null;
    this.audioWorklet = null;
    this.audioCtx = null;
    this.audEnc = null;
    if (pipeline) pipeline.dispose();
    else {
      try { processor?.disconnect(); } catch { /* already disconnected */ }
      void context?.close().catch(() => {});
      encoder?.destroy();
    }
  }

  // ----------------------------------------------------------------
  // Video capture + encode loop
  //
  // Two paths:
  //
  //  Worker path (Chromium — preferred)
  //    Requires MediaStreamTrackProcessor + OffscreenCanvas.  The video track
  //    is handed off to videoEncodeWorker.ts which owns the full
  //    capture → YUV → WASM-encode pipeline off the main thread.  Encoded
  //    Uint8Array frames are posted back here and forwarded to sendFrame().
  //
  //  Fallback path (Safari / Firefox)
  //    The original setInterval / drawImage / getImageData / rgbaToYuv420 loop
  //    runs on the main thread exactly as before, with adaptive downscaling
  //    added for tiers 1-3.
  // ----------------------------------------------------------------

  /** True when MediaStreamTrackProcessor and OffscreenCanvas are both available. */
  private static supportsWorkerCapture(): boolean {
    return (
      typeof (globalThis as Record<string, unknown>).MediaStreamTrackProcessor === 'function' &&
      typeof OffscreenCanvas !== 'undefined'
    );
  }

  private async startVideoCapture(
    stream: MediaStream,
    profile: VideoCaptureProfile = CAMERA_PROFILE,
    isCallCurrent: () => boolean = () => true,
  ) {
    if (!isCallCurrent()) return;
    this.stopVideoCapture();
    const generation = this.videoOperationGeneration;
    this.localVideoProfile = profile;

    if (CadenceMediaEngine.supportsWorkerCapture()) {
      await this.startVideoCaptureWorker(stream, profile, generation, isCallCurrent);
    } else {
      await this.startVideoCaptureFallback(stream, profile, generation, isCallCurrent);
    }
  }

  // ── Worker path ──────────────────────────────────────────────────

  private async startVideoCaptureWorker(
    stream: MediaStream,
    profile: VideoCaptureProfile,
    generation: number,
    isCallCurrent: () => boolean,
  ): Promise<void> {
    if (generation !== this.videoOperationGeneration || !isCallCurrent()) return;
    /* Pre-load WASM on the main thread too (for VIDEO_KEYREQ fallback and
     * any future main-thread codec use). Fire-and-forget. */
    this.ensureWasm().catch(() => {});

    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      /* No video track — fall back silently. */
      await this.startVideoCaptureFallback(stream, profile, generation, isCallCurrent);
      return;
    }

    /* Spawn the encode worker. Vite resolves the URL at bundle time and code-
     * splits the worker module. It MUST be a module worker (`type: 'module'`):
     * videoEncodeWorker.ts uses ES `import`, which a classic worker rejects with
     * "Cannot use import statement outside a module" (breaks video encoding). */
    const worker = new Worker(new URL('./videoEncodeWorker.ts', import.meta.url), { type: 'module' });
    this.vidWorker   = worker;
    this.workerReady = false;

    /* Handle frames and diagnostics posted back from the worker. */
    worker.onmessage = (event: MessageEvent) => {
      if (generation !== this.videoOperationGeneration || !isCallCurrent()) return;
      const msg = event.data as {
        type: 'encoded' | 'ready' | 'error';
        data?: Uint8Array;
        ftype?: 'KEYFRAME' | 'FRAME';
        msg?: string;
      };
      if (msg.type === 'ready') {
        this.workerReady = true;
        return;
      }
      if (msg.type === 'error') {
        console.warn('[cadence/worker]', msg.msg);
        /* Research R5 — fail closed: never leave silent black video when the
         * encode worker exhausts the codec ladder or cannot load WASM. */
        this.handleVideoCodecFailure(msg.msg ?? 'Video encoder failed');
        return;
      }
      if (msg.type === 'encoded' && msg.data && msg.ftype && this.activeRoom) {
        /* Keyframe gate: when tier >= 2 only forward keyframes. */
        if (this.networkTier >= 2 && msg.ftype !== 'KEYFRAME') return;
        this.sendFrame(this.activeRoom, msg.ftype, msg.data);
      }
    };

    worker.onerror = (ev) => {
      if (generation !== this.videoOperationGeneration || !isCallCurrent()) return;
      console.error('[cadence/worker] uncaught:', ev.message);
      this.handleVideoCodecFailure(ev.message || 'Video encode worker crashed');
    };

    /* Clone the video track so the worker can consume it independently via
     * MediaStreamTrackProcessor without interfering with the original stream. */
    const clonedTrack = videoTrack.clone();

    const initBase = {
      type:       'init' as const,
      wasmUrl:    WASM_URL,
      encWidth:   profile.width,
      encHeight:  profile.height,
      encQuality: profile.quality,
      encProfile: profile.profile,
      encFps:     profile.fps,
    };

    /* A MediaStreamTrack is NOT transferable in every Chromium. Prefer
     * transferring the raw track when the platform supports it; otherwise
     * create the MediaStreamTrackProcessor here and transfer its `.readable`
     * (a ReadableStream IS transferable). If neither works, fall back to the
     * main-thread capture path so the join never crashes. */
    if (CadenceMediaEngine.supportsTransferableMediaStreamTrack()) {
      try {
        worker.postMessage(
          { ...initBase, track: clonedTrack },
          [clonedTrack] as unknown as Transferable[],
        );
        return;
      } catch {
        /* Track transfer rejected at runtime — fall through to readable path. */
      }
    }

    const ProcessorCtor = (globalThis as Record<string, unknown>).MediaStreamTrackProcessor as
      | (new (opts: { track: MediaStreamTrack }) => { readable: ReadableStream })
      | undefined;
    if (ProcessorCtor) {
      try {
        const processor = new ProcessorCtor({ track: clonedTrack });
        const readable = processor.readable;
        worker.postMessage(
          { ...initBase, readable },
          [readable] as unknown as Transferable[],
        );
        /* The clone stays live on this thread feeding the processor; retain it
         * so stopVideoCapture() can stop it (worker terminate alone won't). */
        this.vidWorkerTrack = clonedTrack;
        return;
      } catch {
        /* readable transfer failed too — fall through to main-thread path. */
      }
    }

    /* Last resort: tear down the worker and use the main-thread encode loop. */
    clonedTrack.stop();
    worker.postMessage({ type: 'stop' });
    worker.terminate();
    this.vidWorker   = null;
    this.workerReady = false;
    await this.startVideoCaptureFallback(stream, profile, generation, isCallCurrent);
  }

  /** True when a MediaStreamTrack can be structured-cloned/transferred to a worker. */
  private static supportsTransferableMediaStreamTrack(): boolean {
    const Ctor = (globalThis as Record<string, unknown>).MediaStreamTrack as
      | { prototype?: { transfer?: unknown } }
      | undefined;
    // Chromium exposes `MediaStreamTrack.prototype.transfer` (the
    // transferable-streams / serializable-track API) only when tracks may be
    // moved across realms. Absence means postMessage transfer will throw
    // DataCloneError, so we must use the readable-stream path instead.
    return typeof Ctor?.prototype?.transfer === 'function';
  }

  // ── Fallback path (main thread — Safari / Firefox) ────────────────

  private async startVideoCaptureFallback(
    stream: MediaStream,
    profile: VideoCaptureProfile,
    generation: number,
    isCallCurrent: () => boolean,
  ): Promise<void> {
    if (generation !== this.videoOperationGeneration || !isCallCurrent()) return;
    let wasm: OpcodecWasm;
    try {
      wasm = await this.ensureWasm();
    } catch (err) {
      if (generation !== this.videoOperationGeneration || !isCallCurrent()) return;
      this.handleVideoCodecFailure(
        `Codec unavailable — video capture disabled: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    if (generation !== this.videoOperationGeneration || !isCallCurrent()) return;
    let encoder: CadenceVisEncoder;
    try {
      encoder = wasm.videoEncoder(
        profile.width,
        profile.height,
        profile.quality,
        profile.profile,
        profile.fps,
      );
    } catch (err) {
      if (generation !== this.videoOperationGeneration || !isCallCurrent()) return;
      /* Main-thread path has no size ladder — surface the same fail-closed toast. */
      this.handleVideoCodecFailure(
        `Encoder init failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    const video = document.createElement('video');
    video.srcObject = stream; video.muted = true;
    try { await video.play(); }
    catch (error) { encoder.destroy(); video.srcObject = null; throw error; }
    if (generation !== this.videoOperationGeneration || !isCallCurrent()) { video.pause(); video.srcObject = null; encoder.destroy(); return; }
    this.vidEnc = encoder;
    this.vidCapture = video;
    const canvas = document.createElement('canvas');
    canvas.width = profile.width; canvas.height = profile.height;
    this.vidCanvas = canvas;
    this.vidFrameTimer = setInterval(() => this.onVideoTick(), 1000 / profile.fps);
  }

  /**
   * Research R5 — codec init/ladder exhaust must not leave a silent black
   * publish path. Tear down the broken encoder and surface via onError (toast).
   */
  private handleVideoCodecFailure(message: string): void {
    this.stopVideoCapture();
    this.cb.onError(message);
  }

  /**
   * Main-thread fallback tick: drawImage → getImageData → rgbaToYuv420 → encode.
   * Only used when MediaStreamTrackProcessor / OffscreenCanvas are unavailable
   * (Safari, Firefox).
   *
   * Adaptive degradation in this path:
   *   Tier 0 — every frame,  full profile resolution
   *   Tier 1 — every 2nd frame (frame-skip), downscale canvas to 1080p cap
   *   Tier 2 — every 4th frame (keyframe-gate), downscale canvas to 720p cap
   *   Tier 3 — every 4th frame, downscale canvas to 480p cap
   */
  private onVideoTick() {
    if (!this.vidEnc || !this.vidCapture || !this.vidCanvas || !this.activeRoom) return;
    this.videoSkipCount++;
    const skipMod = this.networkTier === 0 ? 1 : this.networkTier === 1 ? 2 : 4;
    if (this.videoSkipCount % skipMod !== 0) return;
    const keyframeOnly = this.networkTier >= 2;

    /* Adaptive downscale: resize the draw canvas to the tier resolution cap.
     * This reduces getImageData payload and speeds up rgbaToYuv420 proportionally. */
    const profile = this.localVideoProfile!;
    const capW =
      this.networkTier === 0 ? profile.width
      : this.networkTier === 1 ? Math.min(profile.width, 1920)
      : this.networkTier === 2 ? Math.min(profile.width, 1280)
      : Math.min(profile.width, 854);
    const aspectRatio = profile.height / profile.width;
    const rawH = Math.round(capW * aspectRatio);
    /* Force even dimensions (YUV420 planes require even width/height). */
    const drawW = capW % 2 === 0 ? capW : capW - 1;
    const drawH = rawH % 2 === 0 ? rawH : rawH - 1;

    if (this.vidCanvas.width !== drawW || this.vidCanvas.height !== drawH) {
      /* Dimensions changed — rebuild canvas and encoder at new size. */
      if (this.wasm) {
        try {
          this.vidEnc.destroy();
          this.vidEnc = this.wasm.videoEncoder(
            drawW, drawH, profile.quality, profile.profile, profile.fps,
          );
        } catch (err) {
          /* Research R5 — fail closed on tier-driven encoder rebuild. */
          this.handleVideoCodecFailure(
            `Encoder init failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return;
        }
      }
      this.vidCanvas.width  = drawW;
      this.vidCanvas.height = drawH;
    }

    const ctx = this.vidCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(this.vidCapture, 0, 0, drawW, drawH);
    const { y, u, v } = rgbaToYuv420(
      ctx.getImageData(0, 0, drawW, drawH).data,
      drawW, drawH,
    );
    const encoded = this.vidEnc.encode(y, u, v, keyframeOnly);
    if (!encoded.length) return;
    const ftype = encoded[0] === 0xFF ? 'KEYFRAME' : 'FRAME';
    if (keyframeOnly && ftype !== 'KEYFRAME') return;
    this.sendFrame(this.activeRoom, ftype, encoded);
  }

  private stopVideoCapture() {
    this.videoOperationGeneration++;
    /* Worker path teardown. */
    if (this.vidWorker) {
      this.vidWorker.postMessage({ type: 'stop' });
      this.vidWorker.terminate();
      this.vidWorker   = null;
      this.workerReady = false;
    }
    /* Stop the main-thread clone retained by the readable-stream path. The
     * worker terminate above does not release it (it is an independent handle
     * on the camera source); without this the camera light stays on. */
    if (this.vidWorkerTrack) {
      this.vidWorkerTrack.stop();
      this.vidWorkerTrack = null;
    }
    /* Fallback path teardown. */
    if (this.vidFrameTimer) clearInterval(this.vidFrameTimer);
    this.vidFrameTimer = null;
    this.vidCapture?.pause();
    if (this.vidCapture) this.vidCapture.srcObject = null;
    this.vidCapture = null; this.vidCanvas = null;
    this.vidEnc?.destroy(); this.vidEnc = null;
    this.localVideoProfile = null;
  }

  // ----------------------------------------------------------------
  // Speaking meter (local VAD)
  // ----------------------------------------------------------------

  private startSpeakingMeter(stream: MediaStream) {
    this.stopSpeakingMeter();
    try {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      let wasSpeaking = false;
      this.speakingCtx = ctx;
      this.speakingTimer = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        let sum = 0; for (const s of data) sum += s * s;
        const speaking = Math.sqrt(sum / data.length) > SPEAKING_RMS;
        if (speaking === wasSpeaking) return;
        wasSpeaking = speaking;
        this.cb.onPeerSpeaking?.('local', speaking);
      }, SPEAKING_POLL_MS);
    } catch { /* no-op */ }
  }

  private stopSpeakingMeter() {
    if (this.speakingTimer) clearInterval(this.speakingTimer);
    this.speakingTimer = null;
    this.speakingCtx?.close().catch(() => {});
    this.speakingCtx = null;
  }

  // ----------------------------------------------------------------
  // Frame send (Cadence media transport)
  // ----------------------------------------------------------------

  private static toB64(data: Uint8Array): string {
    let s = ''; const len = data.length;
    for (let i = 0; i < len; i++) s += String.fromCharCode(data[i]!);
    return btoa(s);
  }

  /**
   * Transmit one encoded media frame over the WS media plane: wrap it in a
   * Cadence datagram, append the per-stream MAC, and send a binary WebSocket
   * frame. No-op until the server has issued a MAC key (ws_media_relay on), so
   * on servers without the WS media plane this stays the historical no-op.
   */
  private sendFrame(channel: string, ftype: string, data: Uint8Array) {
    const client = this.client;
    if (!client || !this.wsMediaKey || channel !== this.activeRoom || !this.wsMyNick) return;
    if (!data.length) return;

    // Media is fail-closed: audio/video/screen payloads do not leave this
    // client until a client-held group key is established. The server-issued
    // MAC authenticates the relay transport but is not an E2EE key.
    if (ftype === 'AUDIO' || ftype === 'KEYFRAME' || ftype === 'FRAME') {
      const group = this.mooringGroupKey;
      if (!group) {
        this.reportMediaE2ee(false, true);
        return;
      }
      const protectedType = ftype === 'AUDIO'
        ? 'E2EE_AUDIO'
        : ftype === 'KEYFRAME' ? 'E2EE_KEYFRAME' : 'E2EE_VIDEO';
      const generation = this.callGuard.capture();
      const groupGeneration = this.mediaE2eeGeneration;
      const groupEpoch = this.mediaE2eeEpoch;
      const macKey = this.wsMediaKey;
      const callGeneration = this.callGuard.capture();
      const kind = ftype === 'AUDIO' ? 'audio' : 'video';
      const keyframe = ftype === 'KEYFRAME';
      const aad = mediaE2eeAad(channel, this.wsMyNick, kind, keyframe);
      group.encrypt(data, aad)
        .then(async (ciphertext) => {
          if (!this.callGuard.isCurrent(callGeneration) || this.activeRoom !== channel || this.client !== client || this.wsMediaKey !== macKey) return;
          const canonical = mediaFrameSignatureTranscript(groupEpoch, this.mediaAttachmentId, aad, ciphertext);
          const identityContext = this.identityContext();
          const signatureBytes = this.identityAdapter
            ? identityContext ? await this.identityAdapter.signFrame(identityContext, canonical) : null
            : new Uint8Array(await crypto.subtle.sign('Ed25519', (await this.ensureMediaSigningIdentity()).keyPair.privateKey, canonical as BufferSource));
          if (!signatureBytes || signatureBytes.byteLength !== MEDIA_SIGNATURE_BYTES) throw new Error('Media frame signature unavailable');
          const signature = signatureBytes;
          const signedCiphertext = new Uint8Array(
            MEDIA_ATTACHMENT_BYTES + ciphertext.length + MEDIA_SIGNATURE_BYTES,
          );
          signedCiphertext.set(this.mediaAttachmentId, 0);
          signedCiphertext.set(ciphertext, MEDIA_ATTACHMENT_BYTES);
          signedCiphertext.set(signature, MEDIA_ATTACHMENT_BYTES + ciphertext.length);
          if (this.callGuard.isCurrent(generation) && this.callGuard.isCurrent(callGeneration)
            && this.activeRoom === channel
            && this.client === client
            && this.wsMediaKey === macKey
            && this.mooringGroupKey === group
            && this.mediaE2eeGeneration === groupGeneration
            && this.mediaE2eeEpoch === groupEpoch) {
            this.sendFrame(channel, protectedType, signedCiphertext);
          }
        })
        .catch(() => {
          if (this.mooringGroupKey === group
            && this.mediaE2eeGeneration === groupGeneration
            && this.mediaE2eeEpoch === groupEpoch
            && this.activeRoom === channel) {
            this.reportMediaE2ee(false, true);
          }
        });
      return;
    }

    let bandId: number;
    let codec: CadenceCodecTag;
    let keyframe = false;
    let kind: 'audio' | 'video';
    switch (ftype) {
      case 'AUDIO':          bandId = WS_BAND_AUDIO;       codec = CadenceCodec.cadencevoxAudio; kind = 'audio'; break;
      case 'KEYFRAME':       bandId = WS_BAND_VIDEO;       codec = CadenceCodec.cadencevisVideo; keyframe = true; kind = 'video'; break;
      case 'FRAME':          bandId = WS_BAND_VIDEO;       codec = CadenceCodec.cadencevisVideo; kind = 'video'; break;
      case 'E2EE_AUDIO':     bandId = WS_BAND_E2EE_AUDIO; codec = CadenceCodec.cadencevoxAudio; kind = 'audio'; break;
      case 'E2EE_KEYFRAME':  bandId = WS_BAND_E2EE_VIDEO; codec = CadenceCodec.cadencevisVideo; keyframe = true; kind = 'video'; break;
      case 'E2EE_VIDEO':     bandId = WS_BAND_E2EE_VIDEO; codec = CadenceCodec.cadencevisVideo; kind = 'video'; break;
      default: return;
    }

    // Sequence is assigned synchronously (before the async MAC) so per-stream
    // ordering is stable even if two sends race.
    const sequence = (kind === 'audio' ? this.wsAudSeq++ : this.wsVidSeq++) >>> 0;
    const frame = encodeCadenceFrame({
      bandId,
      streamId: mediaStreamId(channel, this.wsMyNick, kind),
      sequence,
      timestamp: Date.now(),
      keyframe,
      codec,
      payload: data,
    });

    const key = this.wsMediaKey;
    const callGeneration = this.callGuard.capture();
    const room = this.activeRoom;
    const epoch = this.mediaE2eeEpoch;
    appendMediaMac(key, frame)
      .then((datagram) => {
        if (this.client === client && this.activeRoom === room && room === channel && this.wsMediaKey === key
          && this.mediaE2eeEpoch === epoch && this.callGuard.isCurrent(callGeneration)) client.sendBinary(datagram);
      })
      .catch(() => { /* a MAC failure drops one media frame; loss-tolerant */ });
  }

  /** Observe MEDIA control events to drive the WS media plane. EVENT MEDIA orders
   * fields as `<verb> <#chan> [detail...]`, covering caller-targeted replies
   * (MACKEY, ROSTER) and live presence/E2EE feed (JOIN, LEAVE, E2EE-HANDSHAKE,
   * E2EE-GROUPKEY, E2EE-DETACH, speaking state, hands). */
  private handleMediaServerMessage(msg: IRCMessage) {
    let channel: string | undefined;
    let verb: string | undefined;
    let detailParams: readonly string[] = [];
    if (msg.command === 'EVENT' && (msg.params[1] ?? '').toUpperCase() === 'MEDIA') {
      verb = msg.params[2]?.toUpperCase();
      channel = msg.params[3];
      detailParams = msg.params.slice(4);
    } else {
      return;
    }
    // Channel tokens on EVENT lines may differ in case from activeRoom.
    if (!channel || !verb || channel.toLowerCase() !== (this.activeRoom ?? '').toLowerCase()) return;

    const firstToken = detailParams[0]?.trim().split(/\s+/u)[0] ?? '';
    const trailingFromFirst = (): string => {
      if (detailParams.length === 0) return '';
      if (detailParams.length === 1) {
        const idx = detailParams[0]!.search(/\s/u);
        return idx >= 0 ? detailParams[0]!.slice(idx + 1).trim() : '';
      }
      return detailParams.slice(1).join(' ');
    };

    if (verb === 'MACKEY') {
      const b64 = firstToken;
      if (!b64) return;
      const macKey = decodeInlineBase64(b64, 64);
      if (!macKey) return;
      const operation = this.callOperationGeneration;
      const room = this.activeRoom;
      const client = this.client;
      if (!room || !client) { macKey.fill(0); return; }
      this.wsMyNick = this.client?.currentNick ?? this.wsMyNick;
      this.wsAudSeq = 0;
      this.wsVidSeq = 0;
      // Never wipe the peer map on MACKEY re-issue (video JOIN re-sends MACKEY).
      // Ensure the local nick is routable, then keep every already-seen peer.
      if (this.wsMyNick) this.streamRouter.addParticipant(this.wsMyNick);
      void importMediaMacKey(macKey)
        .then((key) => {
          if (this.callOperationGeneration !== operation || this.activeRoom !== room || this.client !== client || this.callState !== 'in_call') return;
          this.wsMediaKey = key;
        })
        .catch(() => {})
        .finally(() => macKey.fill(0));
    } else if (verb === 'JOIN') {
      if (firstToken) {
        this.streamRouter.addParticipant(firstToken);
        const localNick = this.getLocalNick();
        if (!localNick || firstToken.toLowerCase() !== localNick.toLowerCase()) {
          this.handleMediaMessage(firstToken, channel, 'JOIN', trailingFromFirst());
        }
      }
    } else if (verb === 'ROSTER') {
      if (firstToken) this.streamRouter.addParticipant(firstToken);
    } else if (verb === 'LEAVE') {
      if (firstToken) {
        this.streamRouter.removeParticipant(firstToken);
        this.handleMediaMessage(firstToken, channel, 'MEDIA_BYE', '');
      }
    } else if (verb === 'E2EE-HANDSHAKE' || verb === 'E2EE-GROUPKEY' || verb === 'E2EE-DETACH') {
      if (firstToken) this.handleMediaMessage(firstToken, channel, verb, trailingFromFirst());
    } else if (verb === 'SPEAKING' || verb === 'SILENT') {
      if (firstToken) {
        this.handleMediaMessage(firstToken, channel, 'SPEAKING', `${firstToken} ${verb === 'SPEAKING' ? '1' : '0'}`);
      }
    }
  }

  /**
   * Decode one inbound media datagram and route it to the sending peer.
   *
   * Per-participant MAC tags are verified on the **server** at ingress
   * (`handleWsMediaDatagram` + sender's MACKEY). Relayed frames keep the
   * sender's tag; receivers cannot re-verify with their own MACKEY. Authenticity
   * for peers is E2EE (group AES-GCM + Ed25519) under the TLS WS hop.
   * `decodeCadenceFrame` tolerates an optional trailing 16-byte tag.
   */
  private handleMediaDatagram(data: Uint8Array) {
    const room = this.activeRoom;
    if (!room) return;
    const frame = decodeCadenceFrame(data);
    if (!frame) return;
    const src = this.streamRouter.resolve(frame.streamId);
    if (!src) return; // unknown stream (not a current roster participant)

    if (frame.bandId === WS_BAND_E2EE_AUDIO || frame.bandId === WS_BAND_E2EE_VIDEO) {
      const groupKey = this.mooringGroupKey;
      if (!groupKey) return; // can't decrypt without the group key
      const groupGeneration = this.mediaE2eeGeneration;
      const groupEpoch = this.mediaE2eeEpoch;
      const payload = frame.payload;
      if (payload.length < MEDIA_ATTACHMENT_BYTES + 12 + 16 + MEDIA_SIGNATURE_BYTES) return;
      const encryptedKind = frame.bandId === WS_BAND_E2EE_AUDIO ? 'audio' : 'video';
      const senderAttachment = toB64url(payload.slice(0, MEDIA_ATTACHMENT_BYTES));
      const ciphertext = payload.slice(MEDIA_ATTACHMENT_BYTES, -MEDIA_SIGNATURE_BYTES);
      const signature = payload.slice(-MEDIA_SIGNATURE_BYTES);
      const senderSigningKey = this.peerMediaSigningKeys.get(
        `${src.nick.toLowerCase()}:${senderAttachment}`,
      );
      if (!senderSigningKey) return;
      const aad = mediaE2eeAad(room, src.nick, encryptedKind, frame.keyframe);
      crypto.subtle.verify(
        'Ed25519',
        senderSigningKey,
        signature as BufferSource,
        mediaFrameSignatureTranscript(
          groupEpoch,
          payload.slice(0, MEDIA_ATTACHMENT_BYTES),
          aad,
          ciphertext,
        ) as BufferSource,
      ).then((valid) => {
        if (!valid) throw new Error('Media sender signature rejected');
        return groupKey.decrypt(ciphertext, aad);
      })
        .then((plaintext) => {
          if (this.mooringGroupKey !== groupKey
            || this.mediaE2eeGeneration !== groupGeneration
            || this.mediaE2eeEpoch !== groupEpoch
            || this.activeRoom !== room) return;
          this.reportMediaE2ee(true, false);
          if (frame.bandId === WS_BAND_E2EE_AUDIO) {
            const pm = this.registry.getOrCreate(src.nick, room, 'voice');
            void this.registry.decodeAudio(pm, plaintext);
          } else {
            const pm = this.registry.getOrCreate(src.nick, room, 'video');
            void this.registry.decodeVideo(pm, plaintext, frame.keyframe ? 'KEYFRAME' : 'FRAME');
          }
        })
        .catch(() => {
          if (this.mooringGroupKey === groupKey
            && this.mediaE2eeGeneration === groupGeneration
            && this.mediaE2eeEpoch === groupEpoch
            && this.activeRoom === room) {
            this.reportMediaE2ee(false, true);
          }
        });
      return;
    }
    // Plaintext Cadence bands (64/65) are intentionally fail-closed on the
    // browser plane: server WS admission requires an E2EE attachment prefix.
    this.reportMediaE2ee(false, true);
  }

  private mediaframeCmd(channel: string, subtype: string, payload = '') {
    if (!this.client) return;
    switch (subtype) {
      case 'VOICE_JOIN':
        this.client.sendRaw('MEDIA', 'JOIN', channel, 'voice');
        // Browser path is Cadence frames over the authenticated WS binary plane,
        // not a WebRTC peer offer.
        this.client.sendRaw('MEDIA', 'OFFER', channel, 'cadencevox,cadencevis');
        break;
      case 'VIDEO_JOIN':
        this.client.sendRaw('MEDIA', 'JOIN', channel, payload.includes('screen') ? 'screen' : 'video');
        this.client.sendRaw('MEDIA', 'OFFER', channel, 'cadencevox,cadencevis');
        break;
      case 'VOICE_LEAVE':
        // Full hangup: leave the media room entirely.
        this.client.sendRaw('MEDIA', 'LEAVE', channel);
        break;
      case 'VIDEO_LEAVE':
        // Camera-off must NOT leave the voice room. Stop publishing video kind
        // while remaining a voice participant (MUTE video is the server verb).
        this.client.sendRaw('MEDIA', 'MUTE', channel, 'video');
        break;
      case 'MUTE':
      case 'UNMUTE':
        this.client.sendRaw('MEDIA', subtype, channel, 'voice');
        break;
      case 'ROSTER':
        this.client.sendRaw('MEDIA', 'ROSTER', channel);
        break;
      case 'REACTION':
        if (payload) this.client.sendRaw('MEDIA', 'REACT', channel, payload);
        break;
      default:
        break;
    }
  }

  // ----------------------------------------------------------------
  // Public join / leave
  // ----------------------------------------------------------------

  async joinVoice(channel: string, preacquired?: MediaStream | null, preacquiredAudioContext?: AudioContext | null) {
    this.setActiveRoom(channel);
    const operation = this.advanceCallOperationGeneration();
    const socket = this.client;
    const current = () => this.callOperationGeneration === operation && this.activeRoom === channel && this.client === socket;
    let stream: MediaStream | null = preacquired ?? null;
    let transferred = false;
    try {
      // WS media requires enrolled device identity + signing keys before any
      // E2EE frame is admitted by the server. Fail before capture when missing.
      await this.ensureIdentityReady();
      if (!current()) throw new Error('Media call operation retired');
      if (preacquired) { if (!current()) throw new Error('Media call operation retired'); stream = this.adoptLocalStream(preacquired, 'voice'); transferred = true; }
      else stream = await this.capture('voice', '4k60', false, undefined, current);
      await this.ensureWasm();
      if (!current()) throw new Error('Media call operation retired');
      this.setActiveRoom(channel);
      // Solo-ready group key so encode is live immediately; peers get a
      // redistributed epoch when the deterministic leader rotates on JOIN.
      await this.ensureLocalMediaGroupKey();
      if (!current()) throw new Error('Media call operation retired');
      this.mediaframeCmd(channel, 'VOICE_JOIN', `${SAMPLE_RATE} ${AUDIO_CHANNELS}`);
      this.publishMuteState(channel);
      this.mediaframeCmd(channel, 'ROSTER');
      await this.sendMooringHandshake(channel);
      if (!current()) throw new Error('Media call operation retired');
      await this.startAudioCapture(stream, preacquiredAudioContext, current);
      if (!current()) throw new Error('Media call operation retired');
      this.startSpeakingMeter(stream);
    } catch (err) {
      // Release a half-started join so the store's null-stream rollback is honest
      // and a retry is not blocked by a stale localStream.
      const failedCurrentCall = current();
      if (failedCurrentCall) { try { this.leaveRoom(channel); } catch { /* best-effort */ } }
      if (stream && (!transferred || this.localStream !== stream)) stream.getTracks().forEach(track => track.stop());
      if (preacquiredAudioContext && this.audioCtx !== preacquiredAudioContext) void preacquiredAudioContext.close().catch(() => {});
      if (failedCurrentCall) this.cb.onError(`Voice join failed: ${err}`);
      // Rethrow: swallowing made desktop failures look like a no-op click when
      // the toast path was slow or the provisional panel stayed stuck.
      throw err instanceof Error ? err : new Error(`Voice join failed: ${String(err)}`);
    }
  }

  async joinVideo(channel: string, preacquired?: MediaStream | null, preacquiredAudioContext?: AudioContext | null) {
    this.setActiveRoom(channel);
    const operation = this.advanceCallOperationGeneration();
    const socket = this.client;
    const current = () => this.callOperationGeneration === operation && this.activeRoom === channel && this.client === socket;
    let stream: MediaStream | null = preacquired ?? null;
    let transferred = false;
    try {
      await this.ensureIdentityReady();
      if (!current()) throw new Error('Media call operation retired');
      if (preacquired) { stream = this.adoptLocalStream(preacquired, 'video'); transferred = true; }
      else stream = await this.capture('video', '4k60', false, undefined, current);
      const profile = videoProfileFor('video');
      await this.ensureWasm();
      if (!current()) throw new Error('Media call operation retired');
      this.setActiveRoom(channel);
      await this.ensureLocalMediaGroupKey();
      if (!current()) throw new Error('Media call operation retired');
      this.mediaframeCmd(channel, 'VOICE_JOIN', `${SAMPLE_RATE} ${AUDIO_CHANNELS}`);
      this.publishMuteState(channel);
      this.mediaframeCmd(channel, 'VIDEO_JOIN',
        `${profile.width} ${profile.height} ${profile.quality} ${profile.fps}`);
      this.mediaframeCmd(channel, 'ROSTER');
      await this.sendMooringHandshake(channel);
      if (!current()) throw new Error('Media call operation retired');
      await this.startAudioCapture(stream, preacquiredAudioContext, current);
      if (!current()) throw new Error('Media call operation retired');
      await this.startVideoCapture(stream, profile, current);
      if (!current()) throw new Error('Media call operation retired');
      this.startSpeakingMeter(stream);
    } catch (err) {
      const failedCurrentCall = current();
      if (failedCurrentCall) { try { this.leaveRoom(channel); } catch { /* best-effort */ } }
      if (stream && (!transferred || this.localStream !== stream)) stream.getTracks().forEach(track => track.stop());
      if (preacquiredAudioContext && this.audioCtx !== preacquiredAudioContext) void preacquiredAudioContext.close().catch(() => {});
      if (failedCurrentCall) this.cb.onError(`Video join failed: ${err}`);
      throw err instanceof Error ? err : new Error(`Video join failed: ${String(err)}`);
    }
  }

  leaveRoom(channel: string) {
    const ch = channel || this.activeRoom || '';
    // One LEAVE hangs up every published kind. Do not also emit VIDEO_LEAVE
    // (that now means "mute video", not hangup).
    if (this.screenShareStream || this.localKind === 'voice' || this.localKind === 'video' || this.localKind === 'screen') {
      this.mediaframeCmd(ch, 'VOICE_LEAVE');
    }
    this.setIdle();
  }

  setMuted(muted: boolean) {
    this.localMuted = muted;
    if (!this.activeRoom) return;
    this.applyLocalMute(this.localStream);
    this.mediaframeCmd(this.activeRoom, muted ? 'MUTE' : 'UNMUTE');
  }

  private applyLocalMute(stream: MediaStream | null) {
    stream?.getAudioTracks().forEach(track => { track.enabled = !this.localMuted; });
  }

  private publishMuteState(room: string) {
    if (this.localMuted) this.mediaframeCmd(room, 'MUTE');
  }

  async startCamera(channel?: string) {
    const target = channel ?? this.activeRoom;
    if (!target) { this.cb.onError('No active room for camera'); return; }
    await this.joinVideo(target);
  }

  stopCamera() {
    if (!this.activeRoom || this.localKind !== 'video' || !this.localStream) return;
    this.stopVideoCapture();
    this.localStream.getVideoTracks().forEach(t => t.stop());
    this.mediaframeCmd(this.activeRoom, 'VIDEO_LEAVE');
    this.localKind = 'voice';
    this.cb.onLocalStream(this.localStream);
  }

  requestKeyframe(channel: string) { this.mediaframeCmd(channel, 'VIDEO_KEYREQ'); }

  // ----------------------------------------------------------------
  // Wave-2 public API
  // ----------------------------------------------------------------

  setPushToTalk(enabled: boolean) {
    this.pttMode = enabled;
    if (!enabled) { this.pttActive = false; this.applyPttMute(false); }
    else { this.applyPttMute(true); }
  }

  pttPress()   { if (!this.pttMode) return; this.pttActive = true;  this.applyPttMute(false); }
  pttRelease() { if (!this.pttMode) return; this.pttActive = false; this.applyPttMute(true); }

  private applyPttMute(muted: boolean) {
    this.localStream?.getAudioTracks().forEach(t => { t.enabled = !muted; });
  }

  sendReaction(emoji: string) {
    if (!this.activeRoom) return;
    this.mediaframeCmd(this.activeRoom, 'REACTION', emoji);
  }

  kickParticipant(targetNick: string, reason = '') {
    if (!this.activeRoom) return;
    this.mediaframeCmd(this.activeRoom, 'VOICE_KICK',
      JSON.stringify({ target: targetNick, reason }));
  }

  startRecording(): LocalRecordingStartResult {
    if (!this.localStream) return { started: false, reason: 'no-media' };
    if (this.recLive) return { started: false, reason: 'already-recording' };
    // A previous capture still waiting for onstop must not mix into a new one.
    if (this.recFinalizing && this.recFinalizing.blob == null) return { started: false, reason: 'finalizing' };
    if (typeof MediaRecorder === 'undefined') return { started: false, reason: 'unavailable' };
    this.recFinalizing = null;
    try {
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('video/webm;codecs=opus') ? 'video/webm;codecs=opus' : 'audio/webm';
      const rec = new MediaRecorder(this.localStream, { mimeType });
      const session: LocalRecordingSession = {
        recorder: rec,
        chunks: [],
        mimeType,
        stopped: Promise.resolve(),
        markStopped: () => {},
        stopSettled: false,
        finalize: null,
        blob: null,
      };
      session.stopped = new Promise<void>((resolve) => {
        session.markStopped = () => {
          if (session.stopSettled) return;
          session.stopSettled = true;
          resolve();
        };
      });
      const onData = (event: BlobEvent): void => {
        if (event.data.size > 0) session.chunks.push(event.data);
      };
      const onStop = () => { session.markStopped(); };
      if (typeof rec.addEventListener === 'function') {
        rec.addEventListener('dataavailable', onData);
        rec.addEventListener('stop', onStop);
      } else {
        rec.ondataavailable = onData;
        rec.onstop = onStop;
      }
      rec.start(1000);
      this.recLive = session;
    } catch { return { started: false, reason: 'failed' }; }
    if (this.activeRoom) this.mediaframeCmd(this.activeRoom, 'RECORD_START');
    return { started: true };
  }

  async stopRecording(): Promise<Blob | null> {
    const session = this.recFinalizing ?? this.recLive;
    const blob = await this.finalizeLocalRecording(this.activeRoom);
    if (this.recFinalizing === session) this.recFinalizing = null;
    return blob;
  }

  async startScreenShare(channel?: string) {
    const target = channel ?? this.activeRoom;
    if (!target) { this.cb.onError('No active room for screen share'); return; }
    await this.startBroadcast(target, 'screen', '4k60');
  }

  async startBroadcast(channel: string, kind: 'camera' | 'screen', quality: StreamQuality = '4k60', preacquired?: MediaStream, preacquiredAudioContext?: AudioContext | null) {
    this.setActiveRoom(channel);
    const operation = this.advanceCallOperationGeneration();
    const socket = this.client;
    const current = () => this.callOperationGeneration === operation && this.activeRoom === channel && this.client === socket;
    let stream: MediaStream | null = preacquired ?? null;
    let transferred = false;
    try {
      await this.ensureIdentityReady();
      if (!current()) throw new Error('Media call operation retired');
      const mediaKind: MediaKind = kind === 'screen' ? 'screen' : 'video';
      const profile = videoProfileFor(mediaKind, quality, true);
      if (kind === 'screen') {
        if (!preacquired) throw new Error('Screen sharing requires a trusted preacquired display stream');
        stream = preacquired;
        this.screenShareStream?.getTracks().forEach(track => track.stop());
        this.screenShareStream = stream;
        transferred = true;
        stream.getVideoTracks().forEach(track => track.addEventListener('ended', () => {
          if (this.screenShareStream === stream) this.stopScreenShare();
        }, { once: true }));
      } else if (preacquired) {
        stream = this.adoptLocalStream(preacquired, mediaKind);
        transferred = true;
      } else stream = await this.capture(mediaKind, quality, true, profile, current);
      if (!current()) throw new Error('Media call operation retired');
      await this.ensureWasm();
      if (!current()) throw new Error('Media call operation retired');
      await this.ensureLocalMediaGroupKey();
      if (!current()) throw new Error('Media call operation retired');
      if (kind !== 'screen' && stream.getAudioTracks().length > 0) {
        this.mediaframeCmd(channel, 'VOICE_JOIN', `${SAMPLE_RATE} ${AUDIO_CHANNELS}`);
        this.publishMuteState(channel);
        await this.startAudioCapture(stream, preacquiredAudioContext, current);
        if (!current()) throw new Error('Media call operation retired');
        this.startSpeakingMeter(stream);
      }
      this.mediaframeCmd(channel, 'VIDEO_JOIN',
        `${profile.width} ${profile.height} ${profile.quality} ${profile.fps}${profile.screenShare ? ' screen' : ''}`);
      this.mediaframeCmd(channel, 'ROSTER');
      if (!current()) throw new Error('Media call operation retired');
      await this.sendMooringHandshake(channel);
      if (!current()) throw new Error('Media call operation retired');
      await this.startVideoCapture(stream, profile, current);
      if (!current()) throw new Error('Media call operation retired');
    } catch (err) {
      if (current()) this.cb.onError(`Stream start failed: ${err}`);
      if (stream && (!transferred || (kind === 'screen' ? this.screenShareStream !== stream : this.localStream !== stream))) stream.getTracks().forEach(track => track.stop());
      if (current() && kind === 'screen' && stream !== null && this.screenShareStream === stream) { this.screenShareStream.getTracks().forEach(track => track.stop()); this.screenShareStream = null; }
      if (preacquiredAudioContext && this.audioCtx !== preacquiredAudioContext) void preacquiredAudioContext.close().catch(() => {});
      throw err instanceof Error ? err : new Error(`Stream start failed: ${String(err)}`);
    }
  }

  stopBroadcast(channel?: string) {
    const target = channel ?? this.activeRoom ?? '';
    if (this.screenShareStream) { this.stopScreenShare(); return; }
    if (target) {
      this.mediaframeCmd(target, 'VIDEO_LEAVE');
      this.mediaframeCmd(target, 'VOICE_LEAVE');
    }
    this.setIdle();
  }

  stopScreenShare(): void {
    if (!this.screenShareStream) return;
    this.advanceCallOperationGeneration();
    this.stopVideoCapture();
    this.screenShareStream.getTracks().forEach(track => track.stop());
    this.screenShareStream = null;
    if (this.activeRoom) this.mediaframeCmd(this.activeRoom, 'VIDEO_LEAVE');
    if (this.localStream?.getVideoTracks().length) {
      this.localKind = 'video';
      const operation = this.callOperationGeneration;
      const room = this.activeRoom;
      void this.startVideoCapture(this.localStream, videoProfileFor('video'), () => this.callOperationGeneration === operation && this.activeRoom === room).catch(() => {});
      this.setCallState('in_call', this.client?.currentNick ?? '', this.activeRoom);
    } else if (this.localStream) {
      this.localKind = 'voice';
      this.setCallState('in_call', this.client?.currentNick ?? '', this.activeRoom);
    } else {
      this.localKind = null;
      this.setCallState('idle', '', null);
      this.cb.onLocalStream(null);
    }
  }

  // ----------------------------------------------------------------
  // 1:1 signalling (legacy compat)
  // ----------------------------------------------------------------

  async startCall(nick: string, kind: MediaKind = this.defaultKind) {
    if (this.callState !== 'idle') { this.cb.onError('Already in a session'); return; }
    try {
      const stream = await this.capture(kind);
      await this.ensureWasm();
      this.setCallState('ringing_out', nick, null);
      this.startRingTimer(nick);
      void nick; void kind;
      this.sendMooringHandshake(nick).catch(() => {});
      if (kind === 'voice' || kind === 'video') { await this.startAudioCapture(stream); this.startSpeakingMeter(stream); }
      if (kind === 'video') await this.startVideoCapture(stream);
    } catch (err) { this.cb.onError(`Call start failed: ${err}`); }
  }

  hangup(nick: string)   { void nick; this.setIdle(); }
  rejectCall(nick: string) { void nick; this.setIdle(); }

  noteIncomingCall(nick: string, kind: MediaKind = this.defaultKind) {
    this.incomingKind = kind;
    this.setCallState('ringing_in', nick, null);
    this.startRingTimer(nick);
  }

  /** Local-preview stereo pan for a remote peer (SpatialPad UI). */
  setPeerPan(nick: string, pan: number): void {
    this.registry.setPanForNick(nick, pan);
  }

  async acceptIncomingCall() {
    if (!this.callWith) return;
    try {
      const kind = this.incomingKind;
      const stream = await this.capture(kind);
      await this.ensureWasm();
      this.clearRingTimer();
      this.activeRoom = this.callWith;
      this.setCallState('in_call', this.callWith, null);
      this.mediaframeCmd(this.callWith, 'ACCEPT');
      this.mediaframeCmd(this.callWith, 'VOICE_JOIN', `${SAMPLE_RATE} ${AUDIO_CHANNELS}`);
      this.publishMuteState(this.callWith);
      if (kind === 'video') {
        const profile = videoProfileFor('video');
        this.mediaframeCmd(this.callWith, 'VIDEO_JOIN', `${profile.width} ${profile.height} ${profile.quality} ${profile.fps}`);
      }
      this.sendMooringHandshake(this.callWith).catch(() => {});
      if (kind === 'voice' || kind === 'video') {
        await this.startAudioCapture(stream); this.startSpeakingMeter(stream);
      }
      if (kind === 'video') await this.startVideoCapture(stream);
    } catch (err) { this.cb.onError(`Accept failed: ${err}`); }
  }

  // ----------------------------------------------------------------
  // Inbound message dispatcher
  // ----------------------------------------------------------------

  handleMediaMessage(fromNick: string, channel: string, subtype: string, payload: string) {
    if (
      !validMediaToken(fromNick, MAX_MEDIA_NICK_LENGTH)
      || !validMediaToken(channel, MAX_MEDIA_CHANNEL_LENGTH)
      || !validMediaToken(subtype, MAX_MEDIA_SUBTYPE_LENGTH)
    ) return;
    if (isLegacyMediaFrameSubtype(subtype)) {
      // Legacy IRC media frames have no signed-v2 sender binding or room AAD.
      // They are never accepted inside the fail-closed E2EE engine.
      return;
    }

    if (subtype === 'AUDIO' || subtype === 'KEYFRAME' || subtype === 'FRAME') {
      // Unsigned plaintext downgrade path: intentionally rejected.
      return;
    }

    if (
      payload.length > MAX_MEDIA_CONTROL_PAYLOAD_CHARS
      && !LARGE_INLINE_MEDIA_SUBTYPES.has(subtype)
    ) return;

    this.handleControl(fromNick, channel, subtype, payload);
  }

  private handleControl(fromNick: string, channel: string, subtype: string, payload: string) {
    // Server EVENT verb is `JOIN` with kind in the detail (`voice|video|screen`).
    // Legacy peer control used VOICE_JOIN / VIDEO_JOIN — accept both.
    const kindToken = payload.trim().split(/\s+/u)[0]?.toLowerCase() ?? '';
    const joinSubtype =
      subtype === 'JOIN'
        ? (kindToken === 'video' || kindToken === 'screen' ? 'VIDEO_JOIN' : 'VOICE_JOIN')
        : subtype;

    switch (joinSubtype) {
      case 'VOICE_JOIN': {
        this.streamRouter.addParticipant(fromNick);
        const pm = this.registry.getOrCreate(fromNick, channel, 'voice');
        this.cb.onPeerState?.(pm.state);
        if (this.callState === 'in_call' && this.activeRoom) {
          const localNick = this.getLocalNick();
          if (fromNick.toLowerCase() !== localNick.toLowerCase()) {
            this.sendMooringHandshake(this.activeRoom).catch(() => {
              this.reportMediaE2ee(false, true);
            });
          }
        }
        break;
      }
      case 'VIDEO_JOIN': {
        this.streamRouter.addParticipant(fromNick);
        const profile = parseVideoJoinPayload(payload);
        const pm = this.registry.getOrCreate(fromNick, channel, 'video');
        this.registry.setVideoParams(fromNick, profile.width, profile.height, profile.screenShare ? 'screen' : 'video', profile.fps);
        this.cb.onPeerState?.(pm.state);
        if (this.callState === 'in_call' && this.activeRoom) {
          const localNick = this.getLocalNick();
          if (fromNick.toLowerCase() !== localNick.toLowerCase()) {
            this.sendMooringHandshake(this.activeRoom).catch(() => {
              this.reportMediaE2ee(false, true);
            });
          }
        }
        break;
      }
      case 'VOICE_LEAVE':
      case 'VIDEO_LEAVE': {
        const pm = this.registry.get(fromNick);
        if (pm) {
          if (subtype === 'VIDEO_LEAVE') {
            pm.vidDec?.destroy(); pm.vidDec = null; pm.vidCanvas = null;
            pm.screenVidDec?.destroy(); pm.screenVidDec = null; pm.screenCanvas = null;
            pm.screenStream?.getTracks().forEach(t => t.stop()); pm.screenStream = null;
            pm.state.canvas = null; pm.state.hasVideo = false;
          }
          else { pm.audDec?.destroy(); pm.audDec = null; }
          this.cb.onPeerState?.(pm.state);
        }
        break;
      }
      case 'VIDEO_KEYREQ':
        /* Worker path: forward a keyreq message; the worker will force the
         * next encode to be a keyframe. */
        if (this.vidWorker) {
          this.vidWorker.postMessage({ type: 'keyreq' });
        } else if (this.vidEnc && this.activeRoom && this.vidCapture && this.vidCanvas) {
          /* Fallback path: encode a keyframe synchronously on the main thread. */
          const ctx = this.vidCanvas.getContext('2d', { willReadFrequently: true });
          const w = this.vidCanvas.width;
          const h = this.vidCanvas.height;
          if (ctx) {
            ctx.drawImage(this.vidCapture, 0, 0, w, h);
            const { y, u, v } = rgbaToYuv420(
              ctx.getImageData(0, 0, w, h).data, w, h);
            const encoded = this.vidEnc.encode(y, u, v, true);
            if (encoded.length) this.sendFrame(this.activeRoom, 'KEYFRAME', encoded);
          }
        }
        break;
      case 'MUTE':
      case 'VOICE_MUTE': {
        const muteNick = payload.trim() || fromNick;
        const pm = this.registry.get(muteNick) ?? this.registry.get(fromNick);
        if (pm) { pm.state.muted = true; this.cb.onPeerState?.(pm.state); }
        break;
      }
      case 'UNMUTE':
      case 'VOICE_UNMUTE': {
        const unmuteNick = payload.trim() || fromNick;
        const pm = this.registry.get(unmuteNick) ?? this.registry.get(fromNick);
        if (pm) { pm.state.muted = false; this.cb.onPeerState?.(pm.state); }
        break;
      }
      case 'DEAFEN': {
        const pm = this.registry.get(fromNick);
        if (pm) { pm.state.muted = true; this.cb.onPeerState?.(pm.state); }
        break;
      }
      case 'UNDEAFEN': {
        const pm = this.registry.get(fromNick);
        if (pm) { pm.state.muted = false; this.cb.onPeerState?.(pm.state); }
        break;
      }
      case 'ROSTER': {
        const roster = parseMediaRoster(payload);
        if (!roster) break;
        for (const nick of roster.voice) this.registry.getOrCreate(nick, channel, 'voice');
        for (const nick of roster.video) this.registry.getOrCreate(nick, channel, 'video');
        break;
      }
      case 'STATS': {
        const stats = parseRoomStats(payload);
        if (stats) this.cb.onRoomStats?.(channel, stats);
        break;
      }
      case 'MEDIA_STATS': {
        const bps = parseSuggestedBitrate(payload);
        if (bps !== null) this.applyNetworkBitrate(bps);
        break;
      }
      case 'NEGO_OFFER': {
        if (this.activeRoom) {
          const answer = JSON.stringify({ codecs: ['opus'], max_bitrate_kbps: 128 });
          this.sendFrame(this.activeRoom, 'NEGO_ANSWER', new TextEncoder().encode(answer));
        }
        break;
      }
      case 'NEGO_ANSWER': {
        const bitrate = parseNegotiatedAudioBitrate(payload);
        if (bitrate !== null) {
          const peerKey = fromNick.toLowerCase();
          if (
            this.negotiatedBitrate.has(peerKey)
            || this.negotiatedBitrate.size < MAX_MEDIA_TRACKED_PEERS
          ) this.negotiatedBitrate.set(peerKey, bitrate);
          (this.audEnc as unknown as { setBitrate?: (n: number) => void })
            ?.setBitrate?.(bitrate * 1000);
        }
        break;
      }
      case 'PRESENCE': {
        const available = payload === '1' || payload.toLowerCase() === 'true';
        const alreadyPresent = [...this.presenceList]
          .find(candidate => candidate.toLowerCase() === fromNick.toLowerCase());
        if (available) {
          if (!alreadyPresent && this.presenceList.size >= MAX_MEDIA_TRACKED_PEERS) break;
          if (alreadyPresent) this.presenceList.delete(alreadyPresent);
          this.presenceList.add(fromNick);
        } else {
          deleteCaseInsensitive(this.presenceList, fromNick);
        }
        this.cb.onPresence?.(fromNick, available);
        break;
      }
      case 'SCREEN_DATA': {
        // Fail closed: plaintext inline screen frames are rejected.
        break;
      }
      case 'SCREEN_MUTE': {
        const pm = this.registry.get(fromNick);
        if (pm) { pm.state.muted = true; this.cb.onPeerState?.(pm.state); }
        break;
      }
      case 'SCREEN_UNMUTE': {
        const pm = this.registry.get(fromNick);
        if (pm) { pm.state.muted = false; this.cb.onPeerState?.(pm.state); }
        break;
      }
      case 'SCREEN_LEAVE': {
        const nick = payload.trim() || fromNick;
        const pm = this.registry.get(nick);
        if (pm) {
          pm.screenVidDec?.destroy(); pm.screenVidDec = null;
          pm.screenStream?.getTracks().forEach(t => t.stop());
          pm.screenStream = null;
          pm.screenCanvas = null; pm.state.hasVideo = false;
          this.cb.onPeerState?.(pm.state);
        }
        break;
      }
      case 'REACTION': {
        const reaction = boundedReaction(payload);
        if (reaction) this.cb.onReaction?.(fromNick, reaction);
        break;
      }
      case 'RECORD_START':
      case 'RECORD_STOP':
        this.cb.onRecordingAlert?.(fromNick, subtype === 'RECORD_START');
        break;
      case 'VOICE_KICK':
      case 'VIDEO_KICK': {
        const target = parseKickTarget(payload);
        if (!target) break;
        const myNick = this.getLocalNick();
        if (!myNick || target.toLowerCase() === myNick.toLowerCase()) {
          this.setIdle();
          this.cb.onError(`You were removed from ${subtype === 'VOICE_KICK' ? 'voice' : 'video'} by ${fromNick}`);
        }
        break;
      }
      case 'CHANNEL_INFO': {
        const roster = parseChannelRoster(payload);
        if (!roster) break;
        for (const nick of roster) this.registry.getOrCreate(nick, channel, 'voice');
        if (roster.length >= 24 && !this.nearCapacityFired) {
          this.nearCapacityFired = true; this.cb.onRoomNearFull?.();
        }
        break;
      }
      case 'CHANNEL_INFO_RESP': {
        const b = decodeInlineBase64(payload, 64);
        if (b && b.length >= 9) {
          const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
          this.cb.onChannelInfo?.(channel, {
            voiceCount: view.getUint8(0), voiceMax:   view.getUint8(1),
            videoCount: view.getUint8(2), videoMax:   view.getUint8(3),
            flags:      view.getUint32(4, false),
          });
        }
        break;
      }
      case 'MEDIA_PONG':
      case 'MEDIA_PONG2': {
        try {
          const sentAt = parseInt(subtype === 'MEDIA_PONG2' ? payload.split(':')[0]! : payload, 10);
          if (!isNaN(sentAt)) this.cb.onNetworkQuality?.(this.networkTier, Date.now() - sentAt);
        } catch { /* */ }
        break;
      }
      case 'MEDIA_PING2':
        if (this.client && this.activeRoom && payload.length <= 128)
          this.client.send?.(`MEDIA ${this.activeRoom} MEDIA_PONG2 :${payload}`);
        break;
      case 'E2EE-HANDSHAKE': {
        const handshake = decodeInlineBase64(payload, MEDIA_HANDSHAKE_BYTES);
        if (!handshake || handshake.length !== MEDIA_HANDSHAKE_BYTES) break;
        if (handshake[0] !== MEDIA_HANDSHAKE_VERSION) break;
        const peerAttachment = handshake.slice(1, 1 + MEDIA_ATTACHMENT_BYTES);
        const peerStaticPublic = handshake.slice(1 + MEDIA_ATTACHMENT_BYTES, 1 + MEDIA_ATTACHMENT_BYTES + 65);
        const peerEphemeralPublic = handshake.slice(1 + MEDIA_ATTACHMENT_BYTES + 65, 1 + MEDIA_ATTACHMENT_BYTES + 130);
        const peerNonce = handshake.slice(1 + MEDIA_ATTACHMENT_BYTES + 130, 1 + MEDIA_ATTACHMENT_BYTES + 130 + MEDIA_CALL_NONCE_BYTES);
        const peerSigningPublic = handshake.slice(MEDIA_HANDSHAKE_UNSIGNED_BYTES - MEDIA_SIGNING_PUBLIC_BYTES, MEDIA_HANDSHAKE_UNSIGNED_BYTES);
        const peerSignature = handshake.slice(MEDIA_HANDSHAKE_UNSIGNED_BYTES);
        const peerAttachmentB64 = toB64url(peerAttachment);
        if (peerAttachmentB64 === toB64url(this.mediaAttachmentId)) break;
        const peerKey = `${fromNick.toLowerCase()}:${peerAttachmentB64}`;
        if (this.selfDetachedEpochFloor?.room === channel.toLowerCase()) {
          this.selfDetachedEpochFloor.participants.add(peerKey);
        }
        // A self-detached engine observes signed attachment membership and
        // epochs but owns no active call transcript until a fresh local JOIN.
        if (!this.activeRoom || channel.toLowerCase() !== this.activeRoom.toLowerCase()) break;
        const existing = this.mooringSessions.get(peerKey);
        const nonceHex = bytesHex(peerNonce);
        if (existing?.established && this.mooringPeerNonces.get(peerKey) === nonceHex) {
          this.maybeDistributeMooringGroup().catch(() => this.reportMediaE2ee(false, true));
          break;
        }
        if (existing) {
          existing.destroy();
          this.mooringSessions.delete(peerKey);
          this.mooringPeerNonces.delete(peerKey);
        }
        if (this.pendingMooringPeers.has(peerKey)) break;
        if (
          this.mooringSessions.size + this.pendingMooringPeers.size
          >= MAX_MEDIA_TRACKED_PEERS
        ) break;
        const peerLifecycle = this.mooringPeerLifecycles.get(peerKey) ?? 0;
        this.mooringPeerLifecycles.set(peerKey, peerLifecycle);
        this.pendingMooringPeers.set(peerKey, peerLifecycle);
        const shouldReply = true;
        const hsGen = this.callGuard.capture();
        let created: MooringSession | null = null;
        let retained = false;
        const session = this.createMooringSession().then((candidate) => {
          created = candidate;
          return candidate;
        });
        session.then(async vs => {
          const incomingIdentityContext = this.identityContext();
          const localEphemeral = await this.ensureMediaEphemeralKeyPair();
          const localPublic = new Uint8Array(await crypto.subtle.exportKey('raw', localEphemeral.publicKey));
          const localNonce = this.mediaCallNonce;
          if (!localPublic || !localNonce || !this.activeRoom || channel.toLowerCase() !== this.activeRoom.toLowerCase()) {
            throw new Error('Media E2EE call transcript unavailable');
          }
          const signingKey = await crypto.subtle.importKey(
            'raw',
            peerSigningPublic,
            'Ed25519',
            false,
            ['verify'],
          );
          await crypto.subtle.importKey(
            'raw',
            peerStaticPublic,
            { name: 'ECDH', namedCurve: 'P-256' },
            false,
            [],
          );
          const signatureValid = await crypto.subtle.verify(
            'Ed25519',
            signingKey,
            peerSignature as BufferSource,
            mediaHandshakeTranscript(
              channel,
              handshake.slice(0, MEDIA_HANDSHAKE_UNSIGNED_BYTES),
            ) as BufferSource,
          );
          if (!signatureValid) throw new Error('Media E2EE handshake signature rejected');
          const transcript = mediaHandshakeTranscript(channel, handshake.slice(0, MEDIA_HANDSHAKE_UNSIGNED_BYTES));
          if (this.identityAdapter) {
            if (!incomingIdentityContext) throw new Error('Scoped peer verification context unavailable');
            const verified = await this.identityAdapter.verifyPeerBinding(incomingIdentityContext, {
              peerNick: fromNick, attachmentId: peerAttachment, ecdhPublicRaw: peerStaticPublic,
              signingPublicRaw: peerSigningPublic, handshakeTranscript: transcript, signature: peerSignature,
            });
            if (!verified) throw new Error('Media peer is not in the verified device directory');
            if (!this.callGuard.isCurrent(hsGen) || !this.sameIdentityContext(this.identityContext(), incomingIdentityContext)
              || this.mooringPeerLifecycles.get(peerKey) !== peerLifecycle || !this.activeRoom || channel.toLowerCase() !== this.activeRoom.toLowerCase()) {
              throw new Error('Media peer verification context changed');
            }
          } else {
            if (!this.cb.verifyPeerMediaKey) throw new Error('Verified peer directory unavailable');
            const peerPublicB64url = toB64url(peerStaticPublic);
            const trustBinding = await mediaTrustBinding(peerStaticPublic, peerSigningPublic);
            if (!(await this.cb.verifyPeerMediaKey(fromNick, peerPublicB64url, peerAttachmentB64, trustBinding))) {
              throw new Error('Media E2EE peer key is not trusted');
            }
          }
          await vs.ingestPeerKey(
            peerEphemeralPublic,
            mediaPairwiseInfo(channel, localPublic, localNonce, peerEphemeralPublic, peerNonce),
          );
          // Only persist a TOFU pin after WebCrypto has accepted the P-256
          // point and the transcript-derived pairwise session is established.
          // Hangup (or a rejoin) happened while we were establishing — drop this
          // session instead of resurrecting it into an idle/new call.
          if (!this.callGuard.isCurrent(hsGen)
            || this.mooringPeerLifecycles.get(peerKey) !== peerLifecycle || !this.activeRoom || channel.toLowerCase() !== this.activeRoom.toLowerCase()
            || this.identityAdapter && !this.sameIdentityContext(this.identityContext(), incomingIdentityContext)) {
            vs.destroy();
            return;
          }
          this.mooringSessions.set(peerKey, vs);
          this.mooringPeerNonces.set(peerKey, nonceHex);
          this.peerMediaSigningKeys.set(peerKey, signingKey);
          retained = true;
          if (shouldReply) {
            const room = this.activeRoom;
            if (room) await this.sendMooringHandshake(room);
          }
          if (this.cb.onMooringState) {
            const fp = await vs.getFingerprint();
            this.cb.onMooringState(fromNick, vs.epoch, fp);
          }
          /* A newly authenticated member changes the group. Rotate so the new
           * participant cannot decrypt ciphertext emitted before their join. */
          if (this.activeRoom) {
            const update = this.rotateMooringGroupAfterMembershipChange();
            update.catch(() => this.reportMediaE2ee(false, true));
          }
        }).catch(() => {}).finally(() => {
          if (!retained) created?.destroy();
          if (this.pendingMooringPeers.get(peerKey) === peerLifecycle) {
            this.pendingMooringPeers.delete(peerKey);
          }
        });
        break;
      }
      case 'E2EE-GROUPKEY': {
        /* Current wire: `<sender-attachment> <target-nick>
         * <target-attachment> <epoch> <base64(wrapped_key)>`. */
        const wireParts = payload.trim().split(/\s+/);
        if (wireParts.length !== 5) break;
        const senderAttachment = wireParts[0]!;
        const targetNick = wireParts[1]!;
        const targetAttachment = wireParts[2]!;
        const epoch = Number.parseInt(wireParts[3]!, 10);
        const wrappedB64 = wireParts[4]!;
        if (!Number.isSafeInteger(epoch) || epoch < 1 || epoch > 0xffffffff) break;
        const myNick = this.getLocalNick().toLowerCase();
        const myAttachment = toB64url(this.mediaAttachmentId);
        const senderKey = `${fromNick.toLowerCase()}:${senderAttachment}`;
        const detachedFloor = this.selfDetachedEpochFloor;
        const remainingLeader = detachedFloor
          ? [...detachedFloor.participants].sort()[0] ?? null
          : null;
        if (detachedFloor
          && detachedFloor.room === channel.toLowerCase()
          && remainingLeader === senderKey
          && epoch > detachedFloor.epoch) {
          // While detached we cannot unwrap a key addressed to a remaining
          // member, but the server authenticated this exact sender attachment.
          // Observe only the leader that remained after our retirement.
          detachedFloor.epoch = epoch;
          if (this.activeRoom?.toLowerCase() === detachedFloor.room) {
            const localGroup = this.mooringGroupKey;
            const collidesWithLocalGroup = localGroup !== null && epoch >= this.mediaE2eeEpoch;
            if (epoch > this.mediaE2eeEpoch) this.mediaE2eeEpoch = epoch;
            if (collidesWithLocalGroup) {
              // A delayed remaining-leader rotation can arrive after rejoin
              // already created the same numeric epoch. Retire that unaccepted
              // local key and immediately redistribute at the observed floor+1.
              this.mediaE2eeGeneration++;
              localGroup?.destroy();
              this.mooringGroupKey = null;
              this.mooringGroupKeyPromise = null;
              this.reportMediaE2ee(false, true);
              this.maybeDistributeMooringGroup().catch(() => {
                this.reportMediaE2ee(false, true);
              });
            }
          }
        }
        if (targetNick.toLowerCase() !== myNick || targetAttachment !== myAttachment) break;
        const wrapped = decodeInlineBase64(wrappedB64, 256);
        if (!wrapped) break;
        const vs = this.mooringSessions.get(senderKey);
        if (vs?.established) {
          const myKey = `${myNick}:${myAttachment}`;
          const establishedNicks = [myKey, ...this.mooringSessions.keys()].sort();
          if (senderKey !== establishedNicks[0]) break;
          if (epoch <= this.mediaE2eeEpoch) break;
          const gkGen = this.callGuard.capture();
          const groupGeneration = this.mediaE2eeGeneration;
          MooringGroup.importKey(
            wrapped,
            vs,
            mediaGroupWrapAad(channel, senderKey, myKey, epoch),
          ).then(group => {
            // Reject a group key that arrived after teardown / into a new call.
            if (!this.callGuard.isCurrent(gkGen)
              || groupGeneration !== this.mediaE2eeGeneration
              || epoch <= this.mediaE2eeEpoch) { group.destroy(); return; }
            this.mooringGroupKey?.destroy();
            this.mooringGroupKey = group;
            this.mediaE2eeEpoch = epoch;
            this.reportMediaE2ee(true, false);
          }).catch(() => {});
        }
        break;
      }
      case 'VOICE_DATA': {
        break;
      }
      case 'VIDEO_DATA': {
        break;
      }
      case 'MEDIA_BYE': {
        const peerKey = fromNick.toLowerCase();
        this.registry.remove(fromNick);
        deleteCaseInsensitive(this.presenceList, fromNick);
        this.negotiatedBitrate.delete(peerKey);
        if (this.selfDetachedEpochFloor?.room === channel.toLowerCase()) {
          const prefix = `${peerKey}:`;
          for (const attachmentKey of this.selfDetachedEpochFloor.participants) {
            if (attachmentKey.startsWith(prefix)) {
              this.selfDetachedEpochFloor.participants.delete(attachmentKey);
            }
          }
        }
        this.removeMooringPeerAttachments(peerKey);
        this.rotateMooringGroupAfterMembershipChange().catch(() => {
          this.reportMediaE2ee(false, true);
        });
        break;
      }
      case 'E2EE-DETACH': {
        const attachment = payload.trim();
        if (!/^[A-Za-z0-9_-]{22}$/u.test(attachment)) break;
        const localNick = this.getLocalNick();
        if (localNick
          && fromNick.toLowerCase() === localNick.toLowerCase()
          && attachment === toB64url(this.mediaAttachmentId)) {
          // The server retired this physical publisher (account/nick/channel
          // authority changed while a same-nick sibling kept the call alive).
          // Peer-only cleanup cannot represent that boundary: destroy the
          // entire local transcript and require a fresh MEDIA JOIN/handshake.
          const detachedRoom = this.activeRoom;
          const detachedEpoch = this.mediaE2eeEpoch;
          const participants = new Set([
            ...this.mooringSessions.keys(),
            ...this.pendingMooringPeers.keys(),
          ]);
          this.setIdle();
          if (detachedRoom) {
            // Peers retain a monotonic epoch floor for this still-live call.
            // Keep it outside active key state so a same-room rejoin creates
            // epoch n+1 instead of replaying epoch 1 into peers at epoch n.
            this.selfDetachedEpochFloor = {
              room: detachedRoom.toLowerCase(),
              epoch: detachedEpoch,
              participants,
            };
          }
          break;
        }
        const peerKey = `${fromNick.toLowerCase()}:${attachment}`;
        if (this.selfDetachedEpochFloor?.room === channel.toLowerCase()) {
          this.selfDetachedEpochFloor.participants.delete(peerKey);
        }
        const session = this.mooringSessions.get(peerKey);
        const wasPending = this.pendingMooringPeers.has(peerKey);
        this.retireMooringPeer(peerKey);
        session?.destroy();
        this.mooringSessions.delete(peerKey);
        this.mooringPeerNonces.delete(peerKey);
        this.peerMediaSigningKeys.delete(peerKey);
        if (!session && !wasPending) break;
        this.rotateMooringGroupAfterMembershipChange().catch(() => {
          this.reportMediaE2ee(false, true);
        });
        break;
      }
      // Speaking control events repeat the current value for as long as a peer
      // holds the floor. Emitting on every repeat rebuilds the store's peer map
      // and re-renders the call stage many times per talk burst, so — like the
      // local VAD meter and the decode-path detector — only edges are reported.
      case 'SPEAKING': {
        const parts = payload.split(' ');
        const peerNick = parts[0] ?? fromNick;
        const speaking = (parts[2] ?? parts[1] ?? '0') === '1';
        const pm = this.registry.get(peerNick);
        if (pm && pm.state.speaking !== speaking) {
          pm.state.speaking = speaking;
          this.cb.onPeerState?.(pm.state); this.cb.onPeerSpeaking?.(peerNick, speaking);
        }
        break;
      }
      case 'VOICE_ACTIVITY':
      case 'VOICE_SPEAKING': {
        const speaking = payload === '1' || payload === 'true';
        const pm = this.registry.get(fromNick);
        if (pm && pm.state.speaking !== speaking) {
          pm.state.speaking = speaking;
          this.cb.onPeerState?.(pm.state);
        }
        break;
      }
      case 'RECORD_REQ':
        this.cb.onRecordConsent?.(fromNick);
        break;
      case 'CAPACITY_WARN':
        if (!this.nearCapacityFired) { this.nearCapacityFired = true; this.cb.onRoomNearFull?.(); }
        break;
      case 'RING':
        this.registry.getOrCreate(fromNick, null, 'voice');
        this.noteIncomingCall(fromNick, payload === 'video' ? 'video' : 'voice');
        break;
      case 'ACCEPT':
        this.clearRingTimer();
        this.activeRoom = fromNick;
        this.setCallState('in_call', fromNick, null);
        this.mediaframeCmd(fromNick, 'VOICE_JOIN', `${SAMPLE_RATE} ${AUDIO_CHANNELS}`);
        this.publishMuteState(fromNick);
        if (this.localKind === 'video') {
          const profile = this.localVideoProfile ?? videoProfileFor('video');
          this.mediaframeCmd(fromNick, 'VIDEO_JOIN', `${profile.width} ${profile.height} ${profile.quality} ${profile.fps}`);
        }
        this.sendMooringHandshake(fromNick).catch(() => {});
        break;
      case 'REJECT':
      case 'HANGUP':
      case 'LEAVE': {
        this.registry.remove(fromNick);
        const detachedObserver = this.selfDetachedEpochFloor;
        if (subtype === 'LEAVE'
          && !this.activeRoom
          && detachedObserver?.room === channel.toLowerCase()) {
          const prefix = `${fromNick.toLowerCase()}:`;
          for (const peerKey of detachedObserver.participants) {
            if (peerKey.startsWith(prefix)) detachedObserver.participants.delete(peerKey);
          }
          break;
        }
        if (!this.activeRoom || subtype !== 'LEAVE') {
          this.setIdle();
        } else {
          const peerKey = fromNick.toLowerCase();
          this.removeMooringPeerAttachments(peerKey);
          this.rotateMooringGroupAfterMembershipChange().catch(() => {
            this.reportMediaE2ee(false, true);
          });
        }
        break;
      }
    }
  }

  private queueFrameUntilWasm(
    nick: string,
    channel: string,
    ftype: string,
    frame: Uint8Array,
  ): void {
    const mediaKind = ftype === 'AUDIO' ? 'audio' : 'video';
    const key = `${nick.toLowerCase()}:${mediaKind}`;
    const existing = this.pendingWasmFrames.get(key);
    // A retained keyframe is more useful than a later delta frame while the
    // decoder is booting. Audio/latest keyframes still replace older entries.
    if (!(existing?.ftype === 'KEYFRAME' && ftype === 'FRAME')) {
      this.pendingWasmFrames.delete(key);
      while (this.pendingWasmFrames.size >= MAX_PENDING_WASM_FRAMES) {
        const oldest = this.pendingWasmFrames.keys().next().value as string | undefined;
        if (!oldest) break;
        this.pendingWasmFrames.delete(oldest);
      }
      this.pendingWasmFrames.set(key, {
        nick,
        channel,
        ftype,
        frame,
        generation: this.callGuard.capture(),
      });
    }
    if (this.wasmFrameFlushScheduled) return;
    this.wasmFrameFlushScheduled = true;
    void this.ensureWasm()
      .then(() => {
        const queued = [...this.pendingWasmFrames.values()];
        this.pendingWasmFrames.clear();
        for (const pending of queued) {
          if (!this.callGuard.isCurrent(pending.generation)) continue;
          this.dispatchFrame(pending.nick, pending.channel, pending.ftype, pending.frame);
        }
      })
      .catch(() => {
        this.pendingWasmFrames.clear();
      })
      .finally(() => {
        this.wasmFrameFlushScheduled = false;
      });
  }

  private dispatchFrame(nick: string, channel: string, ftype: string, frame: Uint8Array) {
    if (!this.wasmReady) {
      this.queueFrameUntilWasm(nick, channel, ftype, frame);
      return;
    }
    const kind: MediaKind = ftype === 'AUDIO' ? 'voice' : 'video';
    const pm = this.registry.getOrCreate(nick, channel, kind);

    const onErr = (type: MediaKind, err: unknown) => {
      const peerKey = nick.toLowerCase();
      const count = (this.registry.decodeErrors.get(peerKey) ?? 0) + 1;
      this.registry.decodeErrors.set(peerKey, count);
      this.cb.onDecodeError?.(nick, type, err);
      if (count > 5) this.registry.reset(nick);
    };

    if (ftype === 'AUDIO') {
      this.registry.decodeAudio(pm, frame).catch(err => onErr('voice', err));
    } else if (pm.state.kind === 'screen') {
      this.registry.decodeScreenVideo(pm, frame, ftype).catch(err => onErr('screen', err));
    } else {
      this.registry.decodeVideo(pm, frame, ftype).catch(err => onErr('video', err));
    }
  }

  // ----------------------------------------------------------------
  // State helpers
  // ----------------------------------------------------------------

  private unloadHandler: (() => void) | null = null;

  private setActiveRoom(channel: string) {
    const newRoom = this.activeRoom === null || this.activeRoom.toLowerCase() !== channel.toLowerCase();
    const detachedEpochFloor = this.selfDetachedEpochFloor?.room === channel.toLowerCase()
      ? this.selfDetachedEpochFloor.epoch
      : 0;
    if (this.selfDetachedEpochFloor?.room !== channel.toLowerCase()) {
      this.selfDetachedEpochFloor = null;
    }
    const changedRoom = this.activeRoom !== null && newRoom;
    if (changedRoom && this.callState !== 'idle') this.setIdle();
    if (newRoom || this.activeRoom === null) {
      this.advanceCallOperationGeneration();
      this.callRef = crypto.randomUUID();
      this.scopedPublicIdentity = null;
      this.scopedPublicIdentityPromise = null;
    }
    if (changedRoom) {
      this.callGuard.bump();
      this.mediaE2eeGeneration++;
      for (const session of this.mooringSessions.values()) session.destroy();
      this.mooringSessions.clear();
      this.mooringPeerNonces.clear();
      this.peerMediaSigningKeys.clear();
      this.pendingMooringPeers.clear();
      this.mooringPeerLifecycles.clear();
      this.mooringGroupKey?.destroy();
      this.mooringGroupKey = null;
      this.mooringGroupKeyPromise = null;
      this.mediaEphemeralKeyPair = null;
      this.mediaEphemeralKeyPairPromise = null;
    }
    this.activeRoom = channel;
    if (newRoom || !this.mediaCallNonce) {
      this.mediaCallNonce = crypto.getRandomValues(new Uint8Array(MEDIA_CALL_NONCE_BYTES));
    }
    this.setCallState('in_call', '', channel);
    // Drop any prior call's MAC key/stream map; the new call's MACKEY repopulates.
    this.wsMediaKey = null;
    this.wsAudSeq = 0;
    this.wsVidSeq = 0;
    // Bind routing to this channel with an empty peer set so later
    // addParticipant (MACKEY/JOIN) can resolve stream ids. clear() alone
    // leaves channel='' and silently drops every addParticipant.
    this.streamRouter.setRoster(channel, []);
    if (newRoom) {
      this.mediaE2eeEpoch = detachedEpochFloor;
      this.reportMediaE2ee(false, true);
    }
    if (!this.audioLevelTimer) {
      this.audioLevelTimer = setInterval(() => {
        for (const [nick, level] of this.registry.peerLevels)
          this.cb.onAudioLevel?.(nick, level);
      }, 100);
    }
    if (!this.unloadHandler && typeof window !== 'undefined') {
      this.unloadHandler = () => {
        if (this.activeRoom) this.leaveRoom(this.activeRoom);
        else if (this.callWith) this.hangup(this.callWith);
      };
      window.addEventListener('beforeunload', this.unloadHandler);
    }
  }

  private getLocalNick(): string {
    return this.cb.getLocalNick?.() ?? '';
  }

  private removeMooringPeerAttachments(nick: string): void {
    const prefix = `${nick.toLowerCase()}:`;
    for (const [key, session] of this.mooringSessions) {
      if (!key.startsWith(prefix)) continue;
      this.retireMooringPeer(key);
      session.destroy();
      this.mooringSessions.delete(key);
      this.mooringPeerNonces.delete(key);
      this.peerMediaSigningKeys.delete(key);
    }
    for (const key of [...this.pendingMooringPeers.keys()]) {
      if (key.startsWith(prefix)) this.retireMooringPeer(key);
    }
  }

  private retireMooringPeer(peerKey: string): void {
    const lifecycle = this.mooringPeerLifecycles.get(peerKey) ?? 0;
    this.mooringPeerLifecycles.set(peerKey, lifecycle + 1);
    this.pendingMooringPeers.delete(peerKey);
  }

  private async createMooringSession(): Promise<MooringSession> {
    return MooringSession.fromKeyPair(await this.ensureMediaEphemeralKeyPair());
  }

  private ensureMediaEphemeralKeyPair(): Promise<CryptoKeyPair> {
    if (this.mediaEphemeralKeyPair) return Promise.resolve(this.mediaEphemeralKeyPair);
    if (!this.mediaEphemeralKeyPairPromise) {
      this.mediaEphemeralKeyPairPromise = crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits'],
      ).then((pair) => {
        this.mediaEphemeralKeyPair = pair;
        return pair;
      }).catch((error) => {
        this.mediaEphemeralKeyPairPromise = null;
        throw error;
      });
    }
    return this.mediaEphemeralKeyPairPromise;
  }

  private ensureMediaSigningIdentity(): Promise<DeviceSigningKeys> {
    if (this.mediaSigningIdentity) return Promise.resolve(this.mediaSigningIdentity);
    if (!this.mediaSigningIdentityPromise) {
      this.mediaSigningIdentityPromise = deviceSigningKeys()
        .then((keys) => {
          if (!keys) throw new Error('Durable media signing identity unavailable');
          this.mediaSigningIdentity = keys;
          return keys;
        })
        .catch((error) => {
          this.mediaSigningIdentityPromise = null;
          throw error;
        });
    }
    return this.mediaSigningIdentityPromise;
  }

  private async sendMooringHandshake(channel: string): Promise<void> {
    const client = this.client;
    if (!client || !channel || channel !== this.activeRoom) return;
    const generation = this.callGuard.capture();
    const callRef = this.callRef;
    const identityContext = this.identityContext();
    const scopedIdentity = this.identityAdapter ? await this.ensureScopedPublicIdentity() : null;
    if (!this.callGuard.isCurrent(generation) || callRef !== this.callRef || channel !== this.activeRoom || client !== this.client
      || this.identityAdapter && !this.sameIdentityContext(this.identityContext(), identityContext)) return;
    const id = this.identityAdapter ? null : await this.ensureMediaIdentity();
    if (!this.callGuard.isCurrent(generation) || callRef !== this.callRef || channel !== this.activeRoom || client !== this.client) return;
    const staticPublic = scopedIdentity?.ecdhPublicRaw ?? (id ? fromB64url(id.publicB64) : null);
    if (!staticPublic) throw new Error('Invalid local E2EE public key');
    const ephemeral = await this.ensureMediaEphemeralKeyPair();
    if (!this.callGuard.isCurrent(generation) || callRef !== this.callRef || channel !== this.activeRoom || client !== this.client) return;
    const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
    const signing = this.identityAdapter ? null : await this.ensureMediaSigningIdentity();
    if (!this.callGuard.isCurrent(generation) || callRef !== this.callRef || channel !== this.activeRoom || client !== this.client) return;
    if (!this.mediaCallNonce) {
      this.mediaCallNonce = crypto.getRandomValues(new Uint8Array(MEDIA_CALL_NONCE_BYTES));
    }
    const unsigned = new Uint8Array(MEDIA_HANDSHAKE_UNSIGNED_BYTES);
    let offset = 0;
    unsigned[offset++] = MEDIA_HANDSHAKE_VERSION;
    unsigned.set(this.mediaAttachmentId, offset); offset += MEDIA_ATTACHMENT_BYTES;
    unsigned.set(staticPublic, offset); offset += 65;
    unsigned.set(ephemeralPublic, offset); offset += 65;
    unsigned.set(this.mediaCallNonce, offset); offset += MEDIA_CALL_NONCE_BYTES;
    unsigned.set(scopedIdentity?.signingPublicRaw ?? signing!.publicRaw, offset);
    const transcript = mediaHandshakeTranscript(channel, unsigned);
    const signatureBytes = this.identityAdapter
      ? identityContext ? await this.identityAdapter.signHandshake(identityContext, transcript) : null
      : new Uint8Array(await crypto.subtle.sign('Ed25519', signing!.keyPair.privateKey, transcript as BufferSource));
    if (!this.callGuard.isCurrent(generation) || callRef !== this.callRef || channel !== this.activeRoom || client !== this.client
      || this.identityAdapter && !this.sameIdentityContext(this.identityContext(), identityContext)) return;
    if (!signatureBytes || signatureBytes.byteLength !== MEDIA_SIGNATURE_BYTES) throw new Error('Media handshake signature unavailable');
    const signature = signatureBytes;
    const handshake = new Uint8Array(MEDIA_HANDSHAKE_BYTES);
    handshake.set(unsigned, 0);
    handshake.set(signature, MEDIA_HANDSHAKE_UNSIGNED_BYTES);
    if (channel !== this.activeRoom || this.client !== client) return;
    client.sendRaw('MEDIA', 'E2EE-HANDSHAKE', channel, CadenceMediaEngine.toB64(handshake));
  }

  private reportMediaE2ee(active: boolean, degraded: boolean): void {
    this.cb.onMediaE2eeState?.(active, degraded, active ? this.mediaE2eeEpoch : 0);
  }

  private setCallState(state: CallState, nick: string, channel: string | null) {
    this.callState = state; this.callWith = nick;
    if (channel !== null) this.activeRoom = channel;
    this.cb.onCallState(state, nick, channel ?? this.activeRoom);
  }

  private advanceCallOperationGeneration(): number {
    this.cancelStagedAudioOperations();
    this.callOperationGeneration++;
    return this.callOperationGeneration;
  }

  private setIdle() {
    this.advanceCallOperationGeneration();
    this.clearRingTimer();
    this.stopAudioCapture(); this.stopVideoCapture(); this.stopSpeakingMeter();
    if (this.audioLevelTimer) { clearInterval(this.audioLevelTimer); this.audioLevelTimer = null; }
    this.registry.peerLevels.clear();
    this.registry.decodeErrors.clear();
    // Invalidate any in-flight crypto continuations before dropping references
    // so a late handshake/group-key promise can't resurrect key material into
    // an idle engine or bleed a previous call's group key into the next call.
    this.callGuard.bump();
    this.pendingWasmFrames.clear();
    for (const vs of this.mooringSessions.values()) vs.destroy();
    this.mooringSessions.clear();
    this.mooringPeerNonces.clear();
    this.peerMediaSigningKeys.clear();
    this.pendingMooringPeers.clear();
    this.mooringPeerLifecycles.clear();
    this.presenceList.clear();
    this.negotiatedBitrate.clear();
    this.mooringGroupKey?.destroy();
    this.mooringGroupKey = null;
    this.mooringGroupKeyPromise = null;
    this.mediaE2eeGeneration++;
    this.mediaE2eeEpoch = 0;
    this.mediaCallNonce = null;
    this.selfDetachedEpochFloor = null;
    this.mediaEphemeralKeyPair = null;
    this.mediaEphemeralKeyPairPromise = null;
    this.reportMediaE2ee(false, false);
    // WS media plane teardown.
    this.wsMediaKey = null;
    this.wsMyNick = '';
    this.wsAudSeq = 0;
    this.wsVidSeq = 0;
    this.streamRouter.clear();
    this.suggestedBps = 0; this.networkTier = 0; this.videoSkipCount = 0;
    this.audioQuality = AUDIO_QUALITY; this.nearCapacityFired = false;
    this.pttMode = false; this.pttActive = false;
    // Stop the recorder now (while the stream still exists) but keep this
    // session's chunks until stopRecording consumes the blob. Call-end must
    // not drop the save, and must not wait for onstop before releasing media.
    this.finalizeLocalRecording(this.activeRoom);
    if (this.unloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.unloadHandler);
      this.unloadHandler = null;
    }
    this.registry.clear();
    this.callState = 'idle'; this.callWith = ''; this.activeRoom = null;
    this.releaseMedia();
    this.cb.onCallState('idle', '', null);
  }

  /** Coalesce recorder.stop; preserve chunks until the returned blob is consumed. */
  private finalizeLocalRecording(room: string | null): Promise<Blob | null> {
    const session = this.recFinalizing ?? this.recLive;
    if (!session) return Promise.resolve(null);
    if (session.finalize) return session.finalize;
    if (this.recLive === session) this.recLive = null;
    this.recFinalizing = session;
    const recordRoom = room && room.length > 0 ? room : null;
    session.finalize = (async () => {
      const rec = session.recorder;
      const recorderIsActive = (): boolean => rec.state !== 'inactive';
      if (recorderIsActive()) {
        try {
          rec.stop();
          // Existing mediaframeCmd default is a no-op for RECORD_STOP (no new protocol).
          // Only emit while the captured room is still a real session.
          if (recordRoom) this.mediaframeCmd(recordRoom, 'RECORD_STOP');
        } catch {
          // Lifetime onstop still wins if it is already queued. Force-complete
          // only when stop failed while the recorder is still live, so the UI
          // cannot hang waiting for an onstop that will never run.
          if (!session.stopSettled && recorderIsActive()) session.markStopped();
        }
      }
      await session.stopped;
      if (!session.blob) {
        session.blob = new Blob(session.chunks, { type: session.mimeType });
        session.chunks.length = 0;
      }
      return session.blob;
    })();
    return session.finalize;
  }

  private startRingTimer(target: string) {
    this.clearRingTimer();
    this.ringTimer = setTimeout(() => {
      if (this.callState === 'ringing_out' || this.callState === 'ringing_in') {
        this.hangup(target); this.cb.onError('Media request timed out');
      }
    }, CadenceMediaEngine.RING_TIMEOUT_MS);
  }

  private clearRingTimer() {
    if (this.ringTimer) clearTimeout(this.ringTimer);
    this.ringTimer = null;
  }

  private applyNetworkBitrate(bps: number) {
    this.suggestedBps = bps;
    const observed: NetworkQualityTier =
      bps >= BW_TIER_GOOD ? 0 : bps >= BW_TIER_FAIR ? 1 : bps >= BW_TIER_POOR ? 2 : 3;
    const observationChanged = observed !== this.observedNetworkTier;
    this.observedNetworkTier = observed;
    this.applyQualityTier(observed);
    if (observationChanged) this.cb.onNetworkQuality?.(observed, bps);
  }

  private applyQualityTier(observed: NetworkQualityTier) {
    const policyFloor = this.qualityPolicy === 'balanced' ? 1 : this.qualityPolicy === 'audio-priority' ? 2 : 0;
    const tier = Math.max(observed, policyFloor) as NetworkQualityTier;
    if (tier !== this.networkTier) {
      this.prevNetworkTier = this.networkTier;
      this.networkTier = tier;

      /* Notify the encode worker of the new tier so it can update its draw
       * canvas resolution.  The fallback path reads this.networkTier directly
       * inside onVideoTick(). */
      if (this.vidWorker) {
        this.vidWorker.postMessage({ type: 'tier', tier });
      }

      if (tier < this.prevNetworkTier && this.activeRoom) {
        for (const pm of this.registry.all()) {
          if (pm.vidDec) this.sendFrame(this.activeRoom, 'VIDEO_KEYREQ', msgpackArray1(pm.state.nick));
        }
      }
      if (this.screenShareStream) {
        const videoTrack = this.screenShareStream.getVideoTracks()[0];
        if (videoTrack) {
          const c: MediaTrackConstraints =
            tier === 0 ? {} : tier === 1 ? { width: 1280, height: 720 }
            : tier === 2 ? { width: 854, height: 480 } : { width: 640, height: 360 };
          videoTrack.applyConstraints(c).catch(() => {});
        }
      }
      const targetQ: CadenceVoxQuality = tier <= 1 ? 2 : tier === 2 ? 1 : 0;
      if (targetQ !== this.audioQuality) {
        this.audioQuality = targetQ;
      }
      if (targetQ !== this.audioPipeline?.quality && this.audEnc && this.wasm) {
        const previousEncoder = this.audEnc;
        const noiseSuppress = this.audioPipeline?.noiseSuppress ?? this.cb.getMediaQuality?.()?.noiseSuppress ?? true;
        const nextEncoder = this.wasm.audioEncoder(SAMPLE_RATE, targetQ, noiseSuppress);
        if (this.audioPipeline) { this.audioPipeline.encoder = nextEncoder; this.audioPipeline.quality = targetQ; }
        this.audEnc = nextEncoder;
        previousEncoder.destroy();
      }
      if ((this.qualityPolicy === 'audio-priority' || (this.qualityPolicy === 'auto' && this.suggestedBps < BW_AUDIO_ONLY)) && (this.vidEnc || this.vidWorker)) this.stopVideoCapture();
    }
  }

  /**
   * Create a room group key even with zero peers so encode is not stuck
   * "degraded" in solo preview, and the first peer can receive a distribution
   * immediately when they become the non-leader (or we re-run as leader).
   */
  private async ensureLocalMediaGroupKey(): Promise<void> {
    if (this.mooringGroupKey) {
      this.reportMediaE2ee(true, false);
      return;
    }
    const gen = this.callGuard.capture();
    const groupGeneration = this.mediaE2eeGeneration;
    if (!this.mooringGroupKeyPromise) {
      this.mooringGroupKeyPromise = MooringGroup.create()
        .then((g) => {
          if (!this.callGuard.isCurrent(gen)
            || groupGeneration !== this.mediaE2eeGeneration) {
            g.destroy();
            return g;
          }
          this.mooringGroupKey = g;
          this.mediaE2eeEpoch = Math.max(1, this.mediaE2eeEpoch + 1);
          this.reportMediaE2ee(true, false);
          return g;
        })
        .catch((err) => {
          this.mooringGroupKeyPromise = null;
          throw err;
        });
    }
    await this.mooringGroupKeyPromise;
    if (!this.callGuard.isCurrent(gen) || groupGeneration !== this.mediaE2eeGeneration) {
      throw new Error('Call ended while preparing media encryption');
    }
  }

  private async maybeDistributeMooringGroup() {
    if (!this.activeRoom || !this.client) return;
    const established = [...this.mooringSessions.entries()].filter(([, vs]) => vs.established);
    if (established.length === 0) return;
    const myNick = this.getLocalNick();
    if (!myNick) return;
    // Exactly one participant owns group-key creation. Every client computes
    // the same leader from authenticated nick identity, avoiding duelling keys.
    const myKey = `${myNick.toLowerCase()}:${toB64url(this.mediaAttachmentId)}`;
    const leader = [myKey, ...established.map(([attachment]) => attachment)]
      .sort()[0];
    if (leader !== myKey) {
      this.reportMediaE2ee(false, true);
      return;
    }
    const gen = this.callGuard.capture();
    const groupGeneration = this.mediaE2eeGeneration;
    /* Create or reuse group key. Memoize the in-flight creation so two
     * concurrent handshakes resolving in the same tick can't each build a
     * separate group key (the second would clobber the first, making the
     * first peer's traffic undecryptable). */
    let group = this.mooringGroupKey;
    if (!group) {
      if (!this.mooringGroupKeyPromise) {
        this.mooringGroupKeyPromise = MooringGroup.create()
          .then(g => {
            // If the call was torn down while creating, don't install the key.
            if (!this.callGuard.isCurrent(gen)
              || groupGeneration !== this.mediaE2eeGeneration) { g.destroy(); return g; }
            this.mooringGroupKey = g;
            this.mediaE2eeEpoch = Math.max(1, this.mediaE2eeEpoch + 1);
            this.reportMediaE2ee(true, false);
            return g;
          })
          .catch(err => { this.mooringGroupKeyPromise = null; throw err; });
      }
      group = await this.mooringGroupKeyPromise;
    }
    // A hangup/rejoin during key creation invalidates this distribution pass.
    if (!this.callGuard.isCurrent(gen) || groupGeneration !== this.mediaE2eeGeneration) return;
    for (const [attachmentKey, vs] of established) {
      const separator = attachmentKey.lastIndexOf(':');
      if (separator <= 0) continue;
      const nick = attachmentKey.slice(0, separator);
      const targetAttachment = attachmentKey.slice(separator + 1);
      const wrapped = await group.exportKeyFor(
        vs,
        mediaGroupWrapAad(this.activeRoom, myKey, attachmentKey, this.mediaE2eeEpoch),
      );
      const b64 = CadenceMediaEngine.toB64(wrapped);
      if (!this.callGuard.isCurrent(gen)
        || groupGeneration !== this.mediaE2eeGeneration
        || this.mooringGroupKey !== group
        || !this.activeRoom) return;
      this.client?.sendRaw(
        'MEDIA',
        'E2EE-GROUPKEY',
        this.activeRoom,
        toB64url(this.mediaAttachmentId),
        nick,
        targetAttachment,
        String(this.mediaE2eeEpoch),
        b64,
      );
    }
  }

  /** Rotate the room key after a departure. The deterministic leader creates
   * and redistributes; everyone else drops the old key and waits fail-closed. */
  private async rotateMooringGroupAfterMembershipChange(): Promise<void> {
    this.mediaE2eeGeneration++;
    this.mooringGroupKey?.destroy();
    this.mooringGroupKey = null;
    this.mooringGroupKeyPromise = null;
    this.reportMediaE2ee(false, this.mooringSessions.size > 0);
    if (this.mooringSessions.size > 0) await this.maybeDistributeMooringGroup();
  }

  destroy() {
    this.setIdle();
  }
}

// ----------------------------------------------------------------
// AudioWorklet processor (inlined as data-URL)
// ----------------------------------------------------------------

const AUDIO_WORKLET_CODE = `
class CadenceVoxCapture extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    // frameSize is the interleaved-stereo sample count the encoder expects
    // (CADENCEVOX_FRAME_48K * 2). The mic delivers MONO, so accumulate half that
    // many mono samples per frame, then duplicate each into L and R. The
    // previous code accumulated the full stereo count of mono samples and
    // copied 1:1, which the encoder read as alternating L/R — decimating
    // each channel to 24 kHz with aliasing.
    const stereoFrame = opts.processorOptions.frameSize || 1920;
    this._mono = stereoFrame >> 1;
    this._buf = new Float32Array(this._mono);
    this._pos = 0;
    // iOS may run the context at a hardware rate other than 48 kHz;
    // linearly resample the mono input to 48 kHz before framing.
    this._ratio = sampleRate > 0 ? sampleRate / 48000 : 1;
    this._queue = [];
    this._read = 0;
  }
  _emit(v) {
    this._buf[this._pos] = Math.max(-1, Math.min(1, v));
    this._pos += 1;
    if (this._pos === this._mono) {
      const i16 = new Int16Array(this._mono * 2);
      for (let j = 0; j < this._mono; j++) {
        const s = this._buf[j] * 32767;
        i16[j * 2]     = s;
        i16[j * 2 + 1] = s;
      }
      this.port.postMessage(i16, [i16.buffer]);
      this._pos = 0;
    }
  }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) this._queue.push(ch[i]);
    while (this._read + 1 < this._queue.length) {
      const at = Math.floor(this._read);
      const frac = this._read - at;
      this._emit(this._queue[at] * (1 - frac) + this._queue[at + 1] * frac);
      this._read += this._ratio;
    }
    const whole = Math.floor(this._read);
    if (whole > 0) { this._queue = this._queue.slice(whole); this._read -= whole; }
    return true;
  }
}
registerProcessor('cadencevox-capture', CadenceVoxCapture);
`;

// ----------------------------------------------------------------
// Convenience subclasses
// ----------------------------------------------------------------

export class VideoEngine extends CadenceMediaEngine {
  constructor(callbacks: CadenceMediaCallbacks) { super(callbacks, { kind: 'video' }); }
}

export class VoiceEngine extends CadenceMediaEngine {
  constructor(callbacks: CadenceMediaCallbacks) { super(callbacks, { kind: 'voice' }); }
}
