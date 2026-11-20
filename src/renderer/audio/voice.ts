const RATE = 16000;

/**
 * Records one spoken instruction from the microphone, only while the owner
 * asks it to. The audio stays in memory, is handed to the speech model on
 * this Mac, and is then dropped: it is never saved or sent anywhere. It has
 * its own stream, so the call audio being listened to is not touched.
 */
export class VoiceRecorder {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private chunks: Float32Array[] = [];
  private samples = 0;

  /** Automated tests: play this file as if the owner spoke it. */
  constructor(private readonly testAudioUrl?: string) {}

  get recording(): boolean {
    return this.context !== null;
  }

  /** Milliseconds recorded so far. */
  get durationMs(): number {
    return (this.samples / RATE) * 1000;
  }

  /** Throws when the microphone cannot be opened. */
  async start(): Promise<void> {
    this.release();
    this.chunks = [];
    this.samples = 0;
    const context = new AudioContext({ sampleRate: RATE });
    this.context = context;
    try {
      await context.audioWorklet.addModule(new URL('./capture.worklet.js', document.baseURI).href);
      let source: AudioNode;
      if (this.testAudioUrl) {
        const decoded = await context.decodeAudioData(await (await fetch(this.testAudioUrl)).arrayBuffer());
        const player = context.createBufferSource();
        player.buffer = decoded;
        player.start();
        source = player;
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (this.context !== context) {
          // Cancelled while the microphone was opening.
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        this.stream = stream;
        source = context.createMediaStreamSource(stream);
      }
      if (this.context !== context) return;
      const capture = new AudioWorkletNode(context, 'sarthi-capture');
      capture.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (this.context !== context) return;
        this.chunks.push(event.data);
        this.samples += event.data.length;
      };
      source.connect(capture);
      // A worklet only runs when connected onward; a muted gain keeps it silent.
      const mute = context.createGain();
      mute.gain.value = 0;
      capture.connect(mute).connect(context.destination);
    } catch (error) {
      this.release();
      throw error;
    }
  }

  /** A copy of everything recorded so far (for words shown while speaking). */
  snapshot(): Float32Array {
    const audio = new Float32Array(this.samples);
    let offset = 0;
    for (const chunk of this.chunks) {
      audio.set(chunk.subarray(0, Math.min(chunk.length, audio.length - offset)), offset);
      offset += chunk.length;
      if (offset >= audio.length) break;
    }
    return audio;
  }

  /** Stop and hand over the recording. The recorder keeps nothing. */
  stop(): Float32Array {
    const audio = this.snapshot();
    this.release();
    return audio;
  }

  /** Stop and throw the recording away. */
  cancel(): void {
    this.release();
  }

  private release(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.context?.close().catch(() => {});
    this.context = null;
    this.chunks = [];
    this.samples = 0;
  }
}
