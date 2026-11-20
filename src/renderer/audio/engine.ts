import { cleanTranscript } from '../../core/audio/transcript';
import { micOnlyWarning } from '../../core/audio/watch';
import { VoiceDetector, type Utterance } from '../../core/audio/vad';
import type { Transcriber, TranscriberStatus } from './transcriber';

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
}

const RATE = 16000;
const FRAME = 320; // 20 ms at 16 kHz

export const CALL_PERMISSION_HELP =
  'SARTHI cannot hear the call. In System Settings → Privacy & Security → Screen & System Audio Recording, turn SARTHI on, then press Start again.';
export const CALL_SILENT_HELP =
  'SARTHI hears speech only through your microphone, not from the call audio, so it cannot tell the client apart from you and will not suggest replies. Turn SARTHI on in System Settings → Privacy & Security → Screen & System Audio Recording, quit and reopen SARTHI, then press Start again. Headphones also help.';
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
    void this.options.transcriber.load().catch(() => {});
    this.context = new AudioContext({ sampleRate: RATE });
    await this.context.audioWorklet.addModule(new URL('./capture.worklet.js', document.baseURI).href);
    await Promise.all([this.startCall(), this.options.listenToMic ? this.startMic() : Promise.resolve()]);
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

  private now(): number {
    return performance.timeOrigin + performance.now();
  }

  /** Feed a node into a voice detector for one source. */
  private attach(source: Source, node: AudioNode): void {
    const context = this.context!;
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
      this.attach('me', this.context!.createMediaStreamSource(stream));
      this.set({ mic: 'on' });
    } catch {
      this.set({ mic: 'error', micError: MIC_PERMISSION_HELP });
    }
  }

  /** Tests: play a recording, followed by silence, as if the client said it. */
  private async playTestCall(url: string): Promise<void> {
    const context = this.context!;
    const data = await (await fetch(url)).arrayBuffer();
    const decoded = await context.decodeAudioData(data);
    const padded = context.createBuffer(1, decoded.length + RATE * 2, RATE);
    padded.copyToChannel(decoded.getChannelData(0), 0);
    const player = context.createBufferSource();
    player.buffer = padded;
    this.attach('client', player);
    player.start();
  }

  private enqueue(source: Source, utterance: Utterance): void {
    this.options.onVoice?.(source);
    this.heard[source]++;
    this.checkCallHeard();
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

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      while (this.queue.length) {
        // The client's words matter most: transcribe them first.
        const index = Math.max(0, this.queue.findIndex((item) => item.source === 'client'));
        const [item] = this.queue.splice(index, 1);
        this.set({ queued: this.queue.length });
        try {
          const text = cleanTranscript(await this.options.transcriber.transcribe(item!.utterance.audio));
          if (text && !this.stopped) this.options.onSpeech(item!.source, text, item!.utterance.endedAt);
        } catch {
          // One failed utterance must not stop listening.
        }
      }
    } finally {
      this.working = false;
      this.idle.splice(0).forEach((resolve) => resolve());
    }
  }

  /** Finish speech in progress and wait until everything heard is transcribed. */
  async flush(): Promise<void> {
    for (const detector of this.detectors.values()) detector.flush(this.now());
    if (!this.working && this.queue.length === 0) return;
    await new Promise<void>((resolve) => this.idle.push(resolve));
  }

  stop(): void {
    this.stopped = true;
    for (const detector of this.detectors.values()) detector.flush(this.now());
    this.detectors.clear();
    this.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    this.streams = [];
    void this.context?.close();
    this.context = null;
    this.set({ call: 'off', mic: 'off' });
  }
}
