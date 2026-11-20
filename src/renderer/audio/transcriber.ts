import type { WorkerReply } from './asr.worker';
import { MODEL, type LanguageScores, type TranscribeOptions } from './models';

export interface TranscriberStatus {
  state: 'idle' | 'loading' | 'ready' | 'error';
  /** 0..1 while the model downloads. */
  progress: number;
  device?: string;
  error?: string;
  /** The model files are already on this Mac (kept between restarts). */
  downloaded?: boolean;
}

/** True when the speech library's cache already holds this Whisper model. */
async function modelInCache(model: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const keys = await (await caches.open('transformers-cache')).keys();
    return keys.some((r) => r.url.includes(`/${model}/`) && r.url.includes('encoder_model'));
  } catch {
    return false;
  }
}

/** Talks to the speech worker. Transcriptions run one at a time, in order. */
export class Transcriber {
  private worker: Worker | null = null;
  private nextId = 1;
  private waiting = new Map<number, { resolve(value: never): void; reject(error: Error): void }>();
  private status: TranscriberStatus = { state: 'idle', progress: 0 };
  private loaded: Promise<void> | null = null;

  constructor(
    private readonly onStatus: (status: TranscriberStatus) => void = () => {},
    private readonly modelHost?: string,
    /** The Whisper model this worker runs (the English call model by default). */
    private readonly model: string = MODEL,
  ) {
    void modelInCache(model).then((downloaded) => {
      if (downloaded && !this.status.downloaded) this.set({ downloaded: true });
    });
  }

  getStatus(): TranscriberStatus {
    return this.status;
  }

  private set(status: Partial<TranscriberStatus>): void {
    this.status = { ...this.status, ...status };
    this.onStatus(this.status);
  }

  load(): Promise<void> {
    if (this.loaded) return this.loaded;
    this.set({ state: 'loading', progress: 0, error: undefined });
    this.worker = new Worker(new URL('./asr.worker.js', document.baseURI), { type: 'module' });
    this.loaded = new Promise<void>((resolve, reject) => {
      this.worker!.onmessage = (event: MessageEvent<WorkerReply>) => {
        const reply = event.data;
        if (reply.type === 'progress') {
          this.set({ progress: reply.total ? reply.loaded / reply.total : 0 });
        } else if (reply.type === 'ready') {
          this.set({ state: 'ready', progress: 1, device: reply.device, downloaded: true });
          resolve();
        } else if (reply.type === 'text' || reply.type === 'language') {
          (this.waiting.get(reply.id)?.resolve as ((value: unknown) => void) | undefined)?.(reply.type === 'text' ? reply.text : reply.scores);
          this.waiting.delete(reply.id);
        } else if (reply.type === 'error') {
          if (reply.id !== undefined) {
            this.waiting.get(reply.id)?.reject(new Error(reply.message));
            this.waiting.delete(reply.id);
          } else {
            this.set({ state: 'error', error: reply.message });
            this.loaded = null;
            reject(new Error(reply.message));
          }
        }
      };
      this.worker!.postMessage({ type: 'load', model: this.model, modelHost: this.modelHost });
    });
    return this.loaded;
  }

  /** The audio is handed over to the worker: pass a copy if you still need it. */
  async transcribe(audio: Float32Array, options?: TranscribeOptions): Promise<string> {
    await this.load();
    const id = this.nextId++;
    return new Promise<string>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: never) => void, reject });
      this.worker!.postMessage({ type: 'transcribe', id, audio, options }, [audio.buffer]);
    });
  }

  /** Whisper's scores for each language it was asked about (multilingual models only). */
  async detectLanguage(audio: Float32Array): Promise<LanguageScores> {
    await this.load();
    const id = this.nextId++;
    return new Promise<LanguageScores>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: never) => void, reject });
      this.worker!.postMessage({ type: 'detect', id, audio }, [audio.buffer]);
    });
  }
}
