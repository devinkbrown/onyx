// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  CadenceVoxDecoder, CadenceVisDecoder,
  OpcodecWasm,
  yuv420ToRgba,
  CADENCEVOX_FRAME_48K,
  type CadenceVoxQuality,
} from './OpcodecWasm';
import {
  DEFAULT_SPATIAL_POSITION,
  SPATIAL_ROOM_RADIUS,
  applyListenerOrientation,
  applyToPanner,
  padToPosition,
  positionToStereoPan,
  supportsHrtf,
  type SpatialAudioPosition,
} from './spatialAudio';
import type { CadencePeerState, MediaKind } from './types';
import { BoundedPlayoutClock } from './PlayoutClock';

// -------------------------------------------------------------------
// Per-peer decoder state
// -------------------------------------------------------------------

export interface PeerMedia {
  state:          CadencePeerState;
  audDec:         CadenceVoxDecoder | null;
  vidDec:         CadenceVisDecoder | null;
  screenVidDec:   CadenceVisDecoder | null;
  audCtx:         AudioContext | null;
  vidCanvas:      HTMLCanvasElement | null;
  screenCanvas:   HTMLCanvasElement | null;
  screenStream:   MediaStream | null;
  panner:         PeerPannerNode | null;
  outputGain:     GainNode | null;
  lastKeyW:       number;
  lastKeyH:       number;
  lastScreenKeyW: number;
  lastScreenKeyH: number;
  videoW:         number;
  videoH:         number;
  screenW:        number;
  screenH:        number;
  videoFps:       number;
  screenFps:      number;
  /** Cached ImageData for camera video rendering — avoids per-frame allocation. */
  vidImageData:   ImageData | null;
  /** Cached ImageData for screen video rendering — avoids per-frame allocation. */
  screenImageData: ImageData | null;
  playout: BoundedPlayoutClock;
  outputState: 'applied' | 'unsupported' | 'rejected' | 'pending' | 'deferred';
}
export interface AudioOutputEffect {
  /** Output-device selection result. */
  readonly state: 'applied' | 'unsupported' | 'rejected' | 'deferred';
  readonly reason: string | null;
  readonly contexts: number;
  /** Private device ID used only to bind observations to their request. */
  readonly deviceId: string | null;
  /** Gain is set synchronously and is independent from setSinkId support. */
  readonly volumeState: 'applied' | 'deferred';
  readonly volume: number;
}

type PeerPannerNode = PannerNode | StereoPannerNode;

// Max concurrent peers tracked before we start refusing new entries.
// Bounds memory growth from a flood of spurious MEDIA commands.
const MAX_PEERS = 64;
export const MAX_PEER_VIDEO_WIDTH = 3840;
export const MAX_PEER_VIDEO_HEIGHT = 2160;
export const MAX_PEER_VIDEO_FPS = 60;
const SPATIAL_FALLBACK_SPREAD = 0.6;
const SPATIAL_ROLLOFF_FACTOR = 1;

function boundedEvenDimension(value: number, fallback: number, maximum: number): number {
  const candidate = Number.isFinite(value) ? Math.trunc(value) : fallback;
  const clamped = Math.max(2, Math.min(maximum, candidate));
  return clamped - (clamped % 2);
}

// -------------------------------------------------------------------
// Registry — creates, tracks, and tears down per-peer state
// -------------------------------------------------------------------

export class PeerRegistry {
  private peers = new Map<string, PeerMedia>();
  private detachedPeers = new WeakSet<PeerMedia>();
  private spatialPositions = new Map<string, SpatialAudioPosition>();
  private listenerConfigured = new WeakSet<AudioContext>();
  private sharedAudCtx: AudioContext | null = null;

  /** Accumulated inter-arrival jitter (EMA) */
  lastJitterMs = 0;
  private lastDecodeAt = 0;

  private wasm: OpcodecWasm | null = null;
  private readonly sampleRate: number;
  private readonly audioQuality: () => CadenceVoxQuality;
  private readonly videoW: number;
  private readonly videoH: number;
  private readonly speakingRms: number;
  private outputDeviceId: string | null = null;
  private outputVolume = 0.8;
  private deafened = false;

  readonly peerLevels    = new Map<string, number>();
  readonly decodeErrors  = new Map<string, number>();

  onPeerStateChanged?: (state: CadencePeerState) => void;
  onPeerLeft?:         (nick: string) => void;
  onPeerSpeaking?:     (nick: string, speaking: boolean) => void;

  constructor(opts: {
    sampleRate:   number;
    audioQuality: () => CadenceVoxQuality;
    videoW:       number;
    videoH:       number;
    speakingRms:  number;
  }) {
    this.sampleRate   = opts.sampleRate;
    this.audioQuality = opts.audioQuality;
    this.videoW       = opts.videoW;
    this.videoH       = opts.videoH;
    this.speakingRms  = opts.speakingRms;
  }

  setWasm(wasm: OpcodecWasm) { this.wasm = wasm; }

  private createPeerMedia(nick: string, channel: string | null, kind: MediaKind): PeerMedia {
    return {
      state: { nick, channel, kind, speaking: false, muted: false, hasVideo: false, canvas: null },
      audDec: null, vidDec: null, audCtx: null,
      screenVidDec: null, vidCanvas: null, screenCanvas: null, screenStream: null,
      panner: null, outputGain: null, lastKeyW: 0, lastKeyH: 0, lastScreenKeyW: 0, lastScreenKeyH: 0,
      outputState: 'deferred',
      videoW: this.videoW, videoH: this.videoH, screenW: this.videoW, screenH: this.videoH,
      videoFps: 60, screenFps: 60,
      vidImageData: null, screenImageData: null,
      playout: new BoundedPlayoutClock(),
    };
  }

  private isDetached(pm: PeerMedia): boolean {
    return this.detachedPeers.has(pm);
  }

  private safeDestroy(decoder: { destroy: () => void } | null): void {
    try { decoder?.destroy(); } catch { /* teardown best-effort */ }
  }

  private safeDisconnect(node: { disconnect: () => void } | null): void {
    try { node?.disconnect(); } catch { /* teardown best-effort */ }
  }

  private safeClose(ctx: AudioContext | null): void {
    try { ctx?.close().catch(() => {}); } catch { /* teardown best-effort */ }
  }

  private safeStopStream(stream: MediaStream | null): void {
    for (const track of stream?.getTracks() ?? []) {
      try { track.stop(); } catch { /* teardown best-effort */ }
    }
  }

  get(nick: string): PeerMedia | undefined {
    return this.peers.get(nick.toLowerCase());
  }

  getOrCreate(nick: string, channel: string | null, kind: MediaKind): PeerMedia {
    const key = nick.toLowerCase();
    let pm = this.peers.get(key);
    if (pm) return pm;

    // Guard against unbounded peer map growth from malformed streams.
    if (this.peers.size >= MAX_PEERS) {
      // Return a transient, detached PeerMedia so callers never get null,
      // but do not register it so it doesn't consume tracked state.
      const detached = this.createPeerMedia(nick, channel, kind);
      this.detachedPeers.add(detached);
      return detached;
    }

    pm = this.createPeerMedia(nick, channel, kind);
    this.peers.set(key, pm);
    this.updateSpatialAudio();
    this.onPeerStateChanged?.(pm.state);
    return pm;
  }

  remove(nick: string) {
    const key = nick.toLowerCase();
    const pm  = this.peers.get(key);
    if (!pm) return;
    const stateNick = pm.state.nick;
    // Mark the peer detached BEFORE releasing resources. A media frame for this
    // nick that was already in flight (decode is async) would otherwise re-enter
    // decodeAudio/decodeVideo after teardown and lazily re-create an AudioContext
    // and decoder on a peer no longer in the map — an unreachable context/track
    // that nothing will ever close again (the "leaked after hangup" class). Every
    // decode entry point no-ops on a detached peer, so this closes that hole.
    this.detachedPeers.add(pm);
    this.safeDestroy(pm.audDec);
    this.safeDestroy(pm.vidDec);
    this.safeDestroy(pm.screenVidDec);
    if (pm.audCtx && pm.audCtx !== this.sharedAudCtx) this.safeClose(pm.audCtx);
    this.safeDisconnect(pm.panner);
    this.safeDisconnect(pm.outputGain);
    pm.audCtx = null;
    this.safeStopStream(pm.screenStream);
    this.peers.delete(key);
    this.peerLevels.delete(key);
    this.decodeErrors.delete(key);
    // Drop any manual spatial position too: keeping it leaks memory across peer
    // churn and, worse, would silently re-apply this Bob's pan to a different
    // person who later grabs the recycled nick.
    this.spatialPositions.delete(key);
    this.updateSpatialAudio();
    this.onPeerLeft?.(stateNick);
  }

  reset(nick: string) {
    const pm = this.peers.get(nick.toLowerCase());
    if (!pm) return;
    this.safeDestroy(pm.audDec);       pm.audDec       = null;
    this.safeDestroy(pm.vidDec);       pm.vidDec       = null;
    this.safeDestroy(pm.screenVidDec); pm.screenVidDec = null;
    if (pm.audCtx && pm.audCtx !== this.sharedAudCtx) this.safeClose(pm.audCtx);
    this.safeDisconnect(pm.panner);    pm.panner       = null;
    this.safeDisconnect(pm.outputGain); pm.outputGain  = null;
    pm.audCtx = null;
    this.safeStopStream(pm.screenStream);
    pm.screenStream  = null;
    pm.screenCanvas  = null;
    pm.vidCanvas     = null;
    pm.state.canvas  = null;
    pm.vidImageData   = null;
    pm.screenImageData = null;
    this.decodeErrors.set(nick.toLowerCase(), 0);
  }

  all(): IterableIterator<PeerMedia> {
    return this.peers.values();
  }

  allNicks(): IterableIterator<string> {
    return this.peers.keys();
  }

  clear() {
    for (const nick of Array.from(this.peers.keys())) this.remove(nick);
    this.safeClose(this.sharedAudCtx);
    this.sharedAudCtx = null;
  }

  getScreenStream(nick: string): MediaStream | null {
    return this.peers.get(nick.toLowerCase())?.screenStream ?? null;
  }

  async setOutput(deviceId: string | null, volume: number): Promise<AudioOutputEffect> {
    this.outputDeviceId = deviceId;
    this.outputVolume = Math.max(0, Math.min(1, volume));
    const pending: Promise<PeerMedia['outputState']>[] = [];
    for (const pm of this.peers.values()) {
      if (pm.outputGain) pm.outputGain.gain.value = this.deafened ? 0 : this.outputVolume;
      if (pm.audCtx) pending.push(this.applySink(pm));
    }
    if (pending.length === 0) return { state: 'deferred', reason: null, contexts: 0, deviceId, volumeState: 'deferred', volume: this.outputVolume };
    const results = await Promise.all(pending);
    const state = results.every(result => result === 'applied') ? 'applied'
      : results.some(result => result === 'rejected') ? 'rejected'
        : results.some(result => result === 'unsupported') ? 'unsupported' : 'deferred';
    return { state, reason: state === 'unsupported' ? 'set-sink-id-unavailable' : state === 'rejected' ? 'set-sink-id-rejected' : null,
      contexts: pending.length, deviceId, volumeState: 'applied', volume: this.outputVolume };
  }

  outputEffect(): AudioOutputEffect {
    const peers = Array.from(this.peers.values()).filter(peer => peer.audCtx);
    if (!peers.length) return { state: 'deferred', reason: null, contexts: 0, deviceId: this.outputDeviceId, volumeState: 'deferred', volume: this.outputVolume };
    const results = peers.map(peer => peer.outputState);
    const state = results.every(result => result === 'applied') ? 'applied'
      : results.some(result => result === 'rejected') ? 'rejected'
        : results.some(result => result === 'unsupported') ? 'unsupported' : 'deferred';
    return { state, reason: state === 'unsupported' ? 'set-sink-id-unavailable' : state === 'rejected' ? 'set-sink-id-rejected' : null,
      contexts: peers.length, deviceId: this.outputDeviceId, volumeState: 'applied', volume: this.outputVolume };
  }

  setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    for (const pm of this.peers.values()) {
      if (pm.outputGain) pm.outputGain.gain.value = deafened ? 0 : this.outputVolume;
      if (pm.audCtx) {
        if (deafened) pm.audCtx.suspend().catch(() => {});
        else pm.audCtx.resume().catch(() => {});
      }
    }
  }

  setVideoParams(nick: string, width: number, height: number, kind: MediaKind, fps = 60): void {
    const pm = this.getOrCreate(nick, null, kind);
    if (this.isDetached(pm)) return;
    const safeWidth = boundedEvenDimension(width, this.videoW, MAX_PEER_VIDEO_WIDTH);
    const safeHeight = boundedEvenDimension(height, this.videoH, MAX_PEER_VIDEO_HEIGHT);
    const safeFps = Number.isFinite(fps)
      ? Math.max(1, Math.min(MAX_PEER_VIDEO_FPS, Math.trunc(fps)))
      : MAX_PEER_VIDEO_FPS;
    if (kind === 'screen') {
      if (pm.screenW !== safeWidth || pm.screenH !== safeHeight) {
        this.safeDestroy(pm.screenVidDec);
        pm.screenVidDec  = null;
        pm.screenCanvas  = null;
        pm.screenImageData = null;
        this.safeStopStream(pm.screenStream);
        pm.screenStream  = null;
      }
      pm.screenW   = safeWidth;
      pm.screenH   = safeHeight;
      pm.screenFps = safeFps;
    } else {
      if (pm.videoW !== safeWidth || pm.videoH !== safeHeight) {
        this.safeDestroy(pm.vidDec);
        pm.vidDec       = null;
        pm.vidCanvas    = null;
        pm.vidImageData  = null;
        pm.state.canvas = null;
      }
      pm.videoW   = safeWidth;
      pm.videoH   = safeHeight;
      pm.videoFps = safeFps;
    }
    pm.state.kind     = kind;
    pm.state.hasVideo = true;
    this.onPeerStateChanged?.(pm.state);
  }

  totalFramesDecoded(): number {
    let n = 0;
    for (const pm of this.peers.values()) n += pm.audDec?.framesDecoded ?? 0;
    return n;
  }
  totalVideoFramesDecoded(): number {
    let n = 0;
    for (const pm of this.peers.values()) n += (pm.vidDec?.framesDecoded ?? 0) + (pm.screenVidDec?.framesDecoded ?? 0);
    return n;
  }

  // ----------------------------------------------------------------
  // Decode helpers
  // ----------------------------------------------------------------

  async decodeAudio(pm: PeerMedia, frame: Uint8Array): Promise<void> {
    if (!this.wasm || this.isDetached(pm)) return;
    if (!pm.audDec) pm.audDec = this.wasm.audioDecoder(this.sampleRate, this.audioQuality());
    if (!pm.audCtx) {
      if (!this.sharedAudCtx || (this.sharedAudCtx.state as string) === 'closed') {
        this.sharedAudCtx = new AudioContext({ sampleRate: this.sampleRate });
      }
      pm.audCtx = this.sharedAudCtx;
      void this.applySink(pm);
    }
    // Autoplay policy (notably iOS) creates contexts suspended and can
    // later move them to `interrupted`; without a resume the playout
    // clock never advances and scheduled sources stay silent.
    if (pm.audCtx.state === 'suspended' || (pm.audCtx.state as string) === 'interrupted') {
      void pm.audCtx.resume().catch(() => {});
    }

    let pcm: Int16Array;
    try {
      pcm = pm.audDec.decode(frame);
    } catch {
      const key = pm.state.nick.toLowerCase();
      this.decodeErrors.set(key, (this.decodeErrors.get(key) ?? 0) + 1);
      return;
    }

    const ctx = pm.audCtx;
    // CadenceVoxDecoder returns CADENCEVOX_FRAME_48K mono Int16 samples.
    // Create a stereo AudioBuffer and copy the same mono data to both channels.
    const buf = ctx.createBuffer(2, CADENCEVOX_FRAME_48K, this.sampleRate);
    const monoSamples = Math.min(pcm.length, CADENCEVOX_FRAME_48K);
    for (let ch = 0; ch < 2; ch++) {
      const out = buf.getChannelData(ch);
      for (let i = 0; i < monoSamples; i++) {
        out[i] = pcm[i]! / 32768;
      }
    }

    /* RMS energy for VAD level metering (mono signal) */
    let sumSq = 0;
    for (let i = 0; i < monoSamples; i++) { const s = pcm[i]! / 32768; sumSq += s * s; }
    const rms = Math.sqrt(sumSq / Math.max(1, monoSamples));
    this.peerLevels.set(pm.state.nick.toLowerCase(), Math.min(1, rms / 0.1));

    /* Inter-arrival jitter (EMA) */
    const now = Date.now();
    if (this.lastDecodeAt > 0) {
      const iat      = now - this.lastDecodeAt;
      const expected = (CADENCEVOX_FRAME_48K / this.sampleRate) * 1000;
      const diff     = Math.abs(iat - expected);
      this.lastJitterMs = this.lastJitterMs * 0.9 + diff * 0.1;
    }
    this.lastDecodeAt = now;

    const prevSpeaking = pm.state.speaking;
    pm.state.speaking  = rms > this.speakingRms;
    if (pm.state.speaking !== prevSpeaking) {
      this.onPeerSpeaking?.(pm.state.nick, pm.state.speaking);
      this.onPeerStateChanged?.(pm.state);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (!pm.panner) {
      pm.panner = this.createPeerPanner(ctx);
      const saved = this.spatialPositions.get(pm.state.nick.toLowerCase());
      if (saved) this.applyPositionToPeer(pm, saved, positionToStereoPan(saved));
      else this.updateSpatialAudio();
    }
    if (!pm.outputGain) {
      pm.outputGain = ctx.createGain();
      pm.outputGain.gain.value = this.deafened ? 0 : this.outputVolume;
      pm.panner.connect(pm.outputGain);
      pm.outputGain.connect(ctx.destination);
    }
    src.connect(pm.panner);
    const duration = monoSamples / this.sampleRate;
    const decision = pm.playout.enqueue(ctx.currentTime, duration);
    if (decision.action === 'drop') return;
    src.onended = () => pm.playout.complete();
    src.start(decision.at);
  }

  getAudioPlayoutCounters() {
    let underruns = 0, late = 0, dropped = 0, queued = 0;
    for (const peer of this.peers.values()) {
      const value = peer.playout.snapshot(); underruns += value.underruns; late += value.late; dropped += value.dropped; queued += value.queued;
    }
    return { underruns, late, dropped, queued };
  }

  private async applySink(pm: PeerMedia): Promise<PeerMedia['outputState']> {
    if (!pm.audCtx) { pm.outputState = 'deferred'; return pm.outputState; }
    const ctxWithSink = pm.audCtx as AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };
    if (typeof ctxWithSink.setSinkId !== 'function') {
      pm.outputState = this.outputDeviceId === null ? 'applied' : 'unsupported';
      return pm.outputState;
    }
    pm.outputState = 'pending';
    try { await ctxWithSink.setSinkId(this.outputDeviceId ?? ''); pm.outputState = 'applied'; }
    catch { pm.outputState = 'rejected'; }
    return pm.outputState;
  }

  async recoverAudio(): Promise<{ readonly state: 'applied' | 'deferred' | 'rejected'; readonly reason: string | null }> {
    if (this.deafened) return { state: 'deferred', reason: 'deafened' };
    const observed = Array.from(this.peers.entries()).flatMap(([key, peer]) => peer.audCtx ? [{ key, peer, context: peer.audCtx }] : []);
    if (!observed.length) return { state: 'deferred', reason: null };
    try {
      await Promise.all(observed.map(({ context }) => context.state === 'closed' ? Promise.reject(new Error('closed')) : context.resume()));
      if (this.deafened) return { state: 'deferred', reason: 'deafened' };
      const stillOwnedAndRunning = observed.every(({ key, peer, context }) => this.peers.get(key) === peer && !this.isDetached(peer)
        && peer.audCtx === context && context.state === 'running');
      return stillOwnedAndRunning ? { state: 'applied', reason: null } : { state: 'rejected', reason: 'playout-context-changed' };
    }
    catch { return { state: 'rejected', reason: 'playout-context-resume-failed' }; }
  }

  async decodeVideo(pm: PeerMedia, frame: Uint8Array, ftype: string): Promise<void> {
    if (!this.wasm || this.isDetached(pm)) return;
    const isKey = ftype === 'KEYFRAME';
    const W = pm.videoW || this.videoW, H = pm.videoH || this.videoH;

    // Don't feed a delta frame into a non-existent decoder — the codec
    // needs a keyframe to establish its reference frame.
    if (!pm.vidDec && !isKey) return;

    if (!pm.vidDec || (isKey && (pm.lastKeyW !== W || pm.lastKeyH !== H))) {
      this.safeDestroy(pm.vidDec);
      pm.vidDec       = this.wasm.videoDecoder(W, H);
      pm.lastKeyW     = W;
      pm.lastKeyH     = H;
      pm.vidImageData  = null;   // dimensions changed; cached ImageData is stale
    }

    let planes: { y: Uint8Array; u: Uint8Array; v: Uint8Array } | null;
    try {
      planes = pm.vidDec.decode(frame);
    } catch {
      const key = pm.state.nick.toLowerCase();
      this.decodeErrors.set(key, (this.decodeErrors.get(key) ?? 0) + 1);
      this.safeDestroy(pm.vidDec);
      pm.vidDec = null;   // force re-sync on next keyframe
      return;
    }
    if (!planes) return;

    if (!pm.vidCanvas) {
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      pm.vidCanvas    = c;
      pm.state.canvas = c;
      pm.state.hasVideo = true;
      this.onPeerStateChanged?.(pm.state);
    }
    const ctx2 = pm.vidCanvas.getContext('2d');
    if (!ctx2) return;

    // Reuse the cached ImageData to avoid a large heap allocation every frame.
    if (!pm.vidImageData || pm.vidImageData.width !== W || pm.vidImageData.height !== H) {
      pm.vidImageData = ctx2.createImageData(W, H);
    }
    yuv420ToRgba(planes.y, planes.u, planes.v, W, H, pm.vidImageData.data);
    ctx2.putImageData(pm.vidImageData, 0, 0);
  }

  async decodeScreenVideo(pm: PeerMedia, frame: Uint8Array, ftype: string): Promise<void> {
    if (!this.wasm || this.isDetached(pm)) return;
    const isKey = ftype === 'KEYFRAME';
    const W = pm.screenW || this.videoW, H = pm.screenH || this.videoH;

    // Don't feed a delta frame into a non-existent decoder.
    if (!pm.screenVidDec && !isKey) return;

    if (!pm.screenVidDec || (isKey && (pm.lastScreenKeyW !== W || pm.lastScreenKeyH !== H))) {
      this.safeDestroy(pm.screenVidDec);
      pm.screenVidDec   = this.wasm.videoDecoder(W, H);
      pm.lastScreenKeyW = W;
      pm.lastScreenKeyH = H;
      pm.screenImageData = null;  // dimensions changed; cached ImageData is stale
    }

    let planes: { y: Uint8Array; u: Uint8Array; v: Uint8Array } | null;
    try {
      planes = pm.screenVidDec.decode(frame);
    } catch {
      const key = pm.state.nick.toLowerCase();
      this.decodeErrors.set(key, (this.decodeErrors.get(key) ?? 0) + 1);
      this.safeDestroy(pm.screenVidDec);
      pm.screenVidDec = null;   // force re-sync on next keyframe
      return;
    }
    if (!planes) return;

    if (!pm.screenCanvas) {
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      pm.screenCanvas = c;
      pm.screenStream = (c as HTMLCanvasElement & { captureStream(fps?: number): MediaStream })
        .captureStream(pm.screenFps || 60);
      pm.state.hasVideo = true;
      this.onPeerStateChanged?.(pm.state);
    }
    const ctx2 = pm.screenCanvas.getContext('2d');
    if (!ctx2) return;

    // Reuse cached ImageData.
    if (!pm.screenImageData || pm.screenImageData.width !== W || pm.screenImageData.height !== H) {
      pm.screenImageData = ctx2.createImageData(W, H);
    }
    yuv420ToRgba(planes.y, planes.u, planes.v, W, H, pm.screenImageData.data);
    ctx2.putImageData(pm.screenImageData, 0, 0);
  }

  // ----------------------------------------------------------------
  // Spatial audio (HRTF panning with stereo fallback)
  // ----------------------------------------------------------------

  private isHrtfPanner(node: PeerPannerNode): node is PannerNode {
    return 'positionX' in node && 'positionY' in node && 'positionZ' in node;
  }

  private isStereoPanner(node: PeerPannerNode): node is StereoPannerNode {
    return 'pan' in node;
  }

  private configureListener(ctx: AudioContext): void {
    if (this.listenerConfigured.has(ctx)) return;
    applyListenerOrientation(ctx.listener);
    this.listenerConfigured.add(ctx);
  }

  private createPeerPanner(ctx: AudioContext): PeerPannerNode {
    if (supportsHrtf()) {
      try {
        this.configureListener(ctx);
        const panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = SPATIAL_ROOM_RADIUS;
        panner.maxDistance = SPATIAL_ROOM_RADIUS * MAX_PEERS;
        panner.rolloffFactor = SPATIAL_ROLLOFF_FACTOR;
        return panner;
      } catch {
        return ctx.createStereoPanner();
      }
    }
    return ctx.createStereoPanner();
  }

  private ensurePanner(pm: PeerMedia): PeerPannerNode | null {
    if (!pm.audCtx) return null;
    if (!pm.panner) pm.panner = this.createPeerPanner(pm.audCtx);
    return pm.panner;
  }

  private applyPositionToPeer(pm: PeerMedia, pos: SpatialAudioPosition, stereoPan: number): void {
    const panner = this.ensurePanner(pm);
    if (!panner) return;
    if (this.isHrtfPanner(panner)) {
      applyToPanner(panner, pos);
      return;
    }
    if (this.isStereoPanner(panner)) {
      panner.pan.value = stereoPan;
    }
  }

  /**
   * Apply a manual stereo pan (-1..+1) for a specific nick.
   * Used by the SpatialPad UI for listener-centric panning.
   * Falls back silently if no AudioContext exists yet for the peer.
   */
  setPanForNick(nick: string, pan: number): void {
    const key = nick.toLowerCase();
    const clampedPan = Math.max(-1, Math.min(1, pan));
    const pos = padToPosition({ x: clampedPan, y: 0 });
    this.spatialPositions.set(key, pos);
    for (const pm of this.peers.values()) {
      if (pm.state.nick.toLowerCase() !== key) continue;
      this.applyPositionToPeer(pm, pos, clampedPan);
      return;
    }
  }

  setPositionForNick(nick: string, pos: SpatialAudioPosition): void {
    const key = nick.toLowerCase();
    this.spatialPositions.set(key, pos);
    for (const pm of this.peers.values()) {
      if (pm.state.nick.toLowerCase() !== key) continue;
      this.applyPositionToPeer(pm, pos, positionToStereoPan(pos));
      return;
    }
  }

  private updateSpatialAudio() {
    const list = Array.from(this.peers.values());
    list.forEach((pm, idx) => {
      if (!pm.audCtx) return;
      const panValue = list.length <= 1
        ? 0
        : ((idx / Math.max(1, list.length - 1)) * 2 - 1) * SPATIAL_FALLBACK_SPREAD;
      const explicitPosition = this.spatialPositions.get(pm.state.nick.toLowerCase());
      const defaultPos = list.length <= 1
        ? DEFAULT_SPATIAL_POSITION
        : padToPosition({ x: panValue, y: 0 });
      const pos = explicitPosition ?? defaultPos;
      this.applyPositionToPeer(pm, pos, explicitPosition ? positionToStereoPan(explicitPosition) : panValue);
    });
  }
}
