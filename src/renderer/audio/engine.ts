import { cleanTranscript } from '../../core/audio/transcript';
import { micOnlyWarning } from '../../core/audio/watch';
import { VoiceDetector, type Utterance } from '../../core/audio/vad';
import type { DiagSink } from '../../core/diagnostics/diagnostics';
import type { Transcriber, TranscriberStatus } from './transcriber';
import type { TranscribeOptions } from './models';

export type Source = 'client' | 'me';
type StreamState = 'off' | 'starting' | 'on' | 'error';

export interface EngineStatus {
  call: StreamState;
  mic: StreamState;
  callError?: string;
  micError?: string;
  model: TranscriberStatus;
  /** Utterances waiting to be transcribed. */
  queued: number;
}

export interface EngineOptions {
  transcriber: Transcriber;
  /** How every utterance is transcribed (a Hinglish client: as spoken). */
  transcribeOptions?: TranscribeOptions;
  onSpeech(source: Source, text: string, at: number): void;
  onStatus(status: EngineStatus): void;
  pauseMs: number;
  listenToMic: boolean;
  /** Automated tests only: play this file as the call instead of the Mac's audio. */
  testCallAudioUrl?: string;
  /**
   * Whether macOS allows SARTHI to record system audio. Without it macOS may
   * still hand over a stream, but a silent one.
   */
  checkCallPermission?(): Promise<boolean>;
  /** Someone started or stopped speaking, before the words are transcribed. */
  onVoice?(source: Source): void;
  /** Counts and timings for the diagnostics report (never audio or words). */
  diag?: DiagSink;
}

const RATE = 16000;
const FRAME = 320; // 20 ms at 16 kHz
/** Waits between attempts to get an audio source back, then every 30 s, up to MAX_RECONNECTS in a row. */
const RECONNECT_WAITS_MS = [1000, 3000, 8000, 20_000];
const RECONNECT_EVERY_MS = 30_000;
const MAX_RECONNECTS = 12;
/** An audio device change is acted on once things have settled, and at most this often. */
const DEVICE_CHANGE_SETTLE_MS = 1500;
const MIN_BETWEEN_RECONNECTS_MS = 10_000;
/** How often the watchdog looks, and how long call frames may stop before the source is reconnected. */
const WATCHDOG_MS = 5000;
const FRAMES_STOPPED_MS = 12_000;
/** The call is quiet while the microphone is not: after this long, say so and try once more. */
const CALL_QUIET_MS = 8 * 60_000;
const CALL_QUIET_MIC_LINES = 6;
/** Utterances waiting to be transcribed are capped; past this the oldest of my own lines go first. */
export const MAX_QUEUE = 60;
/** flush() never waits longer than this by default, so End and Suggest Now cannot hang on a stuck speech engine. */
export const FLUSH_MAX_MS = 15_000;

export const CALL_PERMISSION_HELP =
  'SARTHI cannot hear the call. In System Settings → Privacy & Security → Screen & System Audio Recording, turn SARTHI on, then press Start again.';
export const CALL_SILENT_HELP =
  'SARTHI hears speech only through your microphone, not from the call audio, so it cannot tell the client apart from you and will not suggest replies. Turn SARTHI on in System Settings → Privacy & Security → Screen & System Audio Recording, quit and reopen SARTHI, then press Start again. Headphones also help.';
export const CALL_STOPPED_HELP = 'The call audio stopped (for example the sound output changed). SARTHI is connecting to it again…';
export const CALL_QUIET_HELP =
  'SARTHI has not heard the client for a while, but it hears you. If they are talking, press “Reconnect call audio”.';
export const MIC_STOPPED_HELP = 'The microphone stopped. SARTHI is connecting to it again…';
export const MIC_PERMISSION_HELP =
  'SARTHI cannot hear your microphone. In System Settings → Privacy & Security → Microphone, turn SARTHI on.';

/**
 * Listens to the call (the Mac's audio output: the client) and the
 * microphone (the owner), cuts each into utterances at pauses, and
 * transcribes them on this Mac. Client speech is transcribed first.
 */
export class ListeningEngine {
  private context: AudioContext | null = null;
  private streams: MediaStream[] = [];
  private detectors = new Map<Source, VoiceDetector>();
  private queue: Array<{ source: Source; utterance: Utterance }> = [];
  private working = false;
  private idle: Array<() => void> = [];
  private stopped = false;
  /** Utterances heard from each source since listening started. */
  private heard: Record<Source, number> = { client: 0, me: 0 };
  /** The audio graph of each source, so it can be taken apart and built again without leaks. */
  private nodes = new Map<Source, { source: AudioNode; capture: AudioWorkletNode; mute: GainNode }>();
  private streamOf = new Map<Source, MediaStream>();
  /** When the last block of audio arrived from each source. */
  private lastFrameAt: Record<Source, number> = { client: 0, me: 0 };
  private reconnectTimers = new Map<Source, ReturnType<typeof setTimeout>>();
  private reconnects: Record<Source, number> = { client: 0, me: 0 };
  private lastReconnectAt = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private deviceTimer: ReturnType<typeof setTimeout> | null = null;
  private onDeviceChange: (() => void) | null = null;
  /** Utterances heard from the microphone since the call audio last produced one. */
  private micSinceClient = 0;
  private lastClientAt = 0;
  /** Sources heard as silence for now (the owner's microphone while they give SARTHI a spoken instruction). */
  private muted = new Set<Source>();
  private status: EngineStatus;

  constructor(private readonly options: EngineOptions) {
    this.status = { call: 'off', mic: 'off', model: options.transcriber.getStatus(), queued: 0 };
  }

  private set(patch: Partial<EngineStatus>): void {
    this.status = { ...this.status, ...patch };
    this.options.onStatus(this.status);
  }

  modelStatus(model: TranscriberStatus): void {
    this.set({ model });
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.heard = { client: 0, me: 0 };
    this.reconnects = { client: 0, me: 0 };
    this.micSinceClient = 0;
    this.lastClientAt = Date.now();
    void this.options.transcriber.load().catch(() => {});
    const context = new AudioContext({ sampleRate: RATE });
    this.context = context;
    // macOS can pause the audio engine (sleep, a device change); the meeting must not go deaf when that happens.
    context.onstatechange = () => {
      this.options.diag?.event('audio.context', { state: context.state });
      if (!this.stopped && context.state !== 'running' && context.state !== 'closed') void context.resume().catch(() => {});
    };
    await context.audioWorklet.addModule(new URL('./capture.worklet.js', document.baseURI).href);
    await Promise.all([this.startCall(), this.options.listenToMic ? this.startMic() : Promise.resolve()]);
    this.watchdog = setInterval(() => this.checkAudio(), WATCHDOG_MS);
    // The sound output changed (headphones, a Bluetooth device): the call audio tap can go silent, so connect it again.
    this.onDeviceChange = () => {
      if (this.deviceTimer) clearTimeout(this.deviceTimer);
      this.deviceTimer = setTimeout(() => {
        this.deviceTimer = null;
        if (this.stopped || Date.now() - this.lastReconnectAt < MIN_BETWEEN_RECONNECTS_MS) return;
        this.options.diag?.event('audio.devicechange');
        void this.reconnect('client', 'devicechange');
      }, DEVICE_CHANGE_SETTLE_MS);
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange);
  }

  /**
   * Treat one source as silent without stopping it. The other source, and
   * transcription, carry on as before.
   */
  setMuted(source: Source, muted: boolean): void {
    if (muted) this.muted.add(source);
    else this.muted.delete(source);
  }

  setPauseMs(ms: number): void {
    for (const detector of this.detectors.values()) detector.setPauseMs(ms);
  }

  /**
   * The wall clock. (performance.now() stops while the Mac sleeps, which left
   * saved line times many hours behind the real time after a night's sleep.)
   */
  private now(): number {
    return Date.now();
  }

  /** Feed a node into a voice detector for one source. */
  private attach(source: Source, node: AudioNode): void {
    const context = this.context!;
    this.detach(source);
    const detector = new VoiceDetector({
      sampleRate: RATE,
      pauseMs: this.options.pauseMs,
      onUtterance: (utterance) => this.enqueue(source, utterance),
      onVoiceStart: () => this.options.onVoice?.(source),
    });
    this.detectors.set(source, detector);
    const capture = new AudioWorkletNode(context, 'sarthi-capture');
    let pending = new Float32Array(0);
    capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
      this.lastFrameAt[source] = Date.now();
      const joined = new Float32Array(pending.length + event.data.length);
      joined.set(pending);
      // Muted: silence of the same length, so the detector ends any utterance normally.
      if (!this.muted.has(source)) joined.set(event.data, pending.length);
      let offset = 0;
      while (joined.length - offset >= FRAME) {
        detector.push(joined.slice(offset, offset + FRAME), this.now());
        offset += FRAME;
      }
      pending = joined.slice(offset);
    };
    node.connect(capture);
    // A worklet only runs when connected onward; a muted gain keeps it silent.
    const mute = context.createGain();
    mute.gain.value = 0;
    capture.connect(mute).connect(context.destination);
    this.nodes.set(source, { source: node, capture, mute });
    this.lastFrameAt[source] = Date.now();
  }

  /** Take one source's audio graph apart; anything it had heard so far is finished off first. */
  private detach(source: Source): void {
    const nodes = this.nodes.get(source);
    if (nodes) {
      nodes.capture.port.onmessage = null;
      for (const node of [nodes.source, nodes.capture, nodes.mute]) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      this.nodes.delete(source);
    }
    this.detectors.get(source)?.flush(this.now());
    this.detectors.delete(source);
  }

  private stopStream(source: Source): void {
    const stream = this.streamOf.get(source);
    if (!stream) return;
    stream.getTracks().forEach((t) => t.stop());
    this.streams = this.streams.filter((s) => s !== stream);
    this.streamOf.delete(source);
  }

  private async startCall(): Promise<void> {
    this.set({ call: 'starting', callError: undefined });
    try {
      if (this.options.testCallAudioUrl) {
        await this.playTestCall(this.options.testCallAudioUrl);
      } else {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        stream.getVideoTracks().forEach((t) => t.stop());
        if (stream.getAudioTracks().length === 0) throw new Error('no call audio');
        this.streams.push(stream);
        this.streamOf.set('client', stream);
        stream.getAudioTracks()[0]!.addEventListener('ended', () => this.onTrackEnded('client', stream));
        this.attach('client', this.context!.createMediaStreamSource(stream));
      }
      this.set({ call: 'on' });
      const real = !this.options.testCallAudioUrl;
      if (real && this.options.checkCallPermission && !(await this.options.checkCallPermission().catch(() => true))) {
        this.set({ callError: CALL_PERMISSION_HELP });
      }
    } catch {
      this.set({ call: 'error', callError: CALL_PERMISSION_HELP });
    }
  }

  private async startMic(): Promise<void> {
    this.set({ mic: 'starting', micError: undefined });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.streams.push(stream);
      this.streamOf.set('me', stream);
      stream.getAudioTracks()[0]?.addEventListener('ended', () => this.onTrackEnded('me', stream));
      this.attach('me', this.context!.createMediaStreamSource(stream));
      this.set({ mic: 'on' });
    } catch {
      this.set({ mic: 'error', micError: MIC_PERMISSION_HELP });
    }
  }

  /**
   * Tests: play a recording, followed by silence, as if the client said it.
   * Like a real call stream, the source keeps delivering (silent) audio after
   * the recording ends. A bare buffer source stops delivering frames once it
   * finishes, which the audio watchdog rightly treats as a dead stream and
   * reconnects, replaying the recording every ~12 s, so the call never went quiet.
   */
  private async playTestCall(url: string): Promise<void> {
    const context = this.context!;
    const data = await (await fetch(url)).arrayBuffer();
    const decoded = await context.decodeAudioData(data);
    const padded = context.createBuffer(1, decoded.length + RATE * 2, RATE);
    padded.copyToChannel(decoded.getChannelData(0), 0);
    const player = context.createBufferSource();
    player.buffer = padded;
    const silence = context.createConstantSource();
    silence.offset.value = 0;
    const call = context.createGain();
    player.connect(call);
    silence.connect(call);
    this.attach('client', call);
    silence.start();
    player.start();
  }

  private enqueue(source: Source, utterance: Utterance): void {
    this.options.onVoice?.(source);
    this.heard[source]++;
    if (source === 'client') {
      this.micSinceClient = 0;
      this.lastClientAt = Date.now();
      if (this.status.callError === CALL_QUIET_HELP) this.set({ callError: undefined });
    } else {
      this.micSinceClient++;
    }
    this.checkCallHeard();
    if (this.queue.length >= MAX_QUEUE) {
      // The speech engine has fallen far behind: keep the client's words, drop my own oldest lines first.
      const mine = this.queue.findIndex((item) => item.source === 'me');
      const [dropped] = this.queue.splice(mine >= 0 ? mine : 0, 1);
      this.options.diag?.event('stt.dropped', { source: dropped!.source, queued: this.queue.length });
    }
    this.queue.push({ source, utterance });
    this.set({ queued: this.queue.length });
    void this.work();
  }

  /**
   * The microphone keeps hearing speech while the call audio hears nothing:
   * the call is only reaching SARTHI through the speakers. Say so, and clear
   * the warning once the call audio starts working.
   */
  private checkCallHeard(): void {
    const warn = micOnlyWarning(this.heard, this.status.call === 'on');
    if (warn === false && this.status.callError === CALL_SILENT_HELP) this.set({ callError: undefined });
    else if (warn === true && !this.status.callError) this.set({ callError: CALL_SILENT_HELP });
  }

  /** A source's audio track ended (device unplugged or changed, the system stopped sharing): connect it again. */
  private onTrackEnded(source: Source, stream: MediaStream): void {
    if (this.stopped || this.streamOf.get(source) !== stream) return;
    this.options.diag?.event(`audio.${source === 'client' ? 'call' : 'mic'}.ended`);
    if (source === 'client') this.set({ call: 'error', callError: CALL_STOPPED_HELP });
    else this.set({ mic: 'error', micError: MIC_STOPPED_HELP });
    this.scheduleReconnect(source);
  }

  /** Try to get a source back: a few quick tries, then slowly, and not forever. */
  private scheduleReconnect(source: Source): void {
    if (this.stopped || this.reconnectTimers.has(source)) return;
    const attempt = this.reconnects[source];
    if (attempt >= MAX_RECONNECTS) {
      this.options.diag?.event('audio.reconnect.gave-up', { source });
      return;
    }
    const wait = RECONNECT_WAITS_MS[attempt] ?? RECONNECT_EVERY_MS;
    this.reconnectTimers.set(
      source,
      setTimeout(() => {
        this.reconnectTimers.delete(source);
        void this.reconnect(source, 'retry');
      }, wait),
    );
  }

  /**
   * Connect one audio source again without touching the other, the
   * transcription queue, or anything already heard.
   */
  async reconnect(source: Source, why: string = 'manual'): Promise<void> {
    if (this.stopped || !this.context) return;
    this.lastReconnectAt = Date.now();
    this.reconnects[source]++;
    this.options.diag?.event(`audio.${source === 'client' ? 'call' : 'mic'}.reconnect`, { why, attempt: this.reconnects[source] });
    if (this.context.state === 'suspended') await this.context.resume().catch(() => {});
    this.detach(source);
    this.stopStream(source);
    if (source === 'client') await this.startCall();
    else if (this.options.listenToMic) await this.startMic();
    const status = source === 'client' ? this.status.call : this.status.mic;
    if (status === 'on') {
      this.reconnects[source] = 0;
      this.options.diag?.event(`audio.${source === 'client' ? 'call' : 'mic'}.back`);
    } else {
      this.scheduleReconnect(source);
    }
  }

  /** The owner asks for the call audio to be connected again. */
  reconnectCall(): Promise<void> {
    this.reconnects.client = 0;
    return this.reconnect('client', 'manual');
  }

  /** Runs every few seconds: audio that stopped arriving, and a call that has gone quiet while the owner is heard. */
  private checkAudio(): void {
    if (this.stopped || !this.context) return;
    const now = Date.now();
    if (this.context.state === 'suspended') void this.context.resume().catch(() => {});
    for (const source of ['client', 'me'] as const) {
      if (!this.nodes.has(source) || this.reconnectTimers.has(source)) continue;
      if (now - this.lastFrameAt[source] > FRAMES_STOPPED_MS && this.context.state === 'running') {
        this.options.diag?.event('audio.frames-stopped', { source });
        this.lastFrameAt[source] = now;
        void this.reconnect(source, 'frames-stopped');
      }
    }
    if (this.status.call === 'on' && !this.status.callError && now - this.lastClientAt > CALL_QUIET_MS && this.micSinceClient >= CALL_QUIET_MIC_LINES) {
      this.options.diag?.event('audio.call.quiet', { minutes: Math.round((now - this.lastClientAt) / 60_000) });
      // One quiet try to bring it back; if the client is only silent nothing is lost. The hint stays until they are heard.
      this.lastClientAt = now;
      this.micSinceClient = 0;
      void this.reconnect('client', 'quiet').then(() => {
        if (!this.stopped && this.status.call === 'on') this.set({ callError: CALL_QUIET_HELP });
      });
    }
  }

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      while (this.queue.length && !this.stopped) {
        // The client's words matter most: transcribe them first.
        const index = Math.max(0, this.queue.findIndex((item) => item.source === 'client'));
        const [item] = this.queue.splice(index, 1);
        this.set({ queued: this.queue.length });
        const began = Date.now();
        this.options.diag?.timing('stt.queue', Math.max(0, began - item!.utterance.endedAt));
        try {
          const text = cleanTranscript(await this.options.transcriber.transcribe(item!.utterance.audio, this.options.transcribeOptions));
          this.options.diag?.timing('stt.transcribe', Date.now() - began);
          if (text && !this.stopped) this.options.onSpeech(item!.source, text, item!.utterance.endedAt);
        } catch {
          // One failed utterance must not stop listening.
          this.options.diag?.event('stt.failed');
        }
      }
    } finally {
      this.working = false;
      this.idle.splice(0).forEach((resolve) => resolve());
    }
  }

  /**
   * Finish speech in progress and wait until everything heard is transcribed,
   * but never longer than `maxWaitMs`. Returns false if it gave up waiting.
   */
  async flush(maxWaitMs: number = FLUSH_MAX_MS): Promise<boolean> {
    for (const detector of this.detectors.values()) detector.flush(this.now());
    if (!this.working && this.queue.length === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = await Promise.race([
      new Promise<boolean>((resolve) => this.idle.push(() => resolve(true))),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), maxWaitMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!done) this.options.diag?.event('stt.flush-timeout', { queued: this.queue.length });
    return done;
  }

  stop(): void {
    this.stopped = true;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    if (this.deviceTimer) clearTimeout(this.deviceTimer);
    this.deviceTimer = null;
    if (this.onDeviceChange) navigator.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange);
    this.onDeviceChange = null;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const detector of this.detectors.values()) detector.flush(this.now());
    this.detectors.clear();
    // Whatever is still waiting would be ignored anyway once stopped.
    this.queue = [];
    this.set({ queued: 0 });
    this.nodes.clear();
    this.streamOf.clear();
    this.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    this.streams = [];
    void this.context?.close();
    this.context = null;
    this.set({ call: 'off', mic: 'off' });
  }
}
