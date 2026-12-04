import type { WorkerReply } from './asr.worker';
import type { DiagSink } from '../../core/diagnostics/diagnostics';
import { MODEL, type LanguageScores, type TranscribeOptions } from './models';

export interface TranscriberStatus {
  state: 'idle' | 'loading' | 'ready' | 'error';
  /** 0..1 while the model downloads. */
  progress: number;
  device?: string;
  error?: string;
  /** The model files are already on this Mac (kept between restarts). */
  downloaded?: boolean;
  /** The speech worker crashed or hung and a new one is starting. */
  restarting?: boolean;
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

/** The parts of a Web Worker the transcriber uses, so tests can hand in a fake. */
export interface WorkerLike {
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null;
  onerror: ((event: ErrorEvent | Event) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface TranscriberOptions {
  /** Makes the speech worker; tests pass a fake. */
  createWorker?: () => WorkerLike;
  /** Counts for the diagnostics report (never audio or words). */
  diag?: DiagSink;
}

const RATE = 16000;
/** A job may take this long, or four times the length of its audio, before the worker is treated as hung. */
const JOB_MIN_MS = 20_000;
const JOB_AUDIO_FACTOR = 4;
/** Extra time for a job that has to wait for a restarted worker to load the (already downloaded) model. */
const RELOAD_ALLOWANCE_MS = 60_000;
/** Waits before each restart in a row; reset once a job succeeds. */
export const RESTART_WAITS_MS = [500, 2000, 5000, 10_000, 30_000];

export const STT_RESTARTING = 'The speech engine stopped responding. SARTHI is restarting it…';

function defaultWorker(): WorkerLike {
  return new Worker(new URL('./asr.worker.js', document.baseURI), { type: 'module' }) as unknown as WorkerLike;
}

interface Job {
  resolve(value: never): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Talks to the speech worker. Transcriptions run one at a time, in order.
 *
 * Watchdog: a worker that crashes (onerror), sends something unreadable
 * (onmessageerror) or does not answer a job in time is terminated, every job
 * waiting on it fails at once (so the listening queue moves on instead of
 * hanging), and a new worker is started after a short wait that grows with
 * repeated failures.
 */
export class Transcriber {
  private worker: WorkerLike | null = null;
  private nextId = 1;
  private waiting = new Map<number, Job>();
  private status: TranscriberStatus = { state: 'idle', progress: 0 };
  private loaded: Promise<void> | null = null;
  private rejectLoad: ((error: Error) => void) | null = null;
  /** The model has been ready at least once, so a reload only reads the cache. */
  private everReady = false;
  /** Restarts in a row without a successful job since. */
  private failures = 0;
  /** No new worker before this time (Date.now()). */
  private restartAt = 0;
  /** Bumped on every load and failure, so a delayed start that was given up on does nothing. */
  private generation = 0;
  private readonly createWorker: () => WorkerLike;
  private readonly diag?: DiagSink;

  constructor(
    private readonly onStatus: (status: TranscriberStatus) => void = () => {},
    private readonly modelHost?: string,
    /** The Whisper model this worker runs (the English call model by default). */
    private readonly model: string = MODEL,
    options: TranscriberOptions = {},
  ) {
    this.createWorker = options.createWorker ?? defaultWorker;
    this.diag = options.diag;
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
    const wait = Math.max(0, this.restartAt - Date.now());
    const restarting = this.failures > 0;
    this.set({ state: 'loading', progress: restarting ? 1 : 0, error: undefined, restarting: restarting || undefined });
    const generation = ++this.generation;
    const loaded = new Promise<void>((resolve, reject) => {
      this.rejectLoad = reject;
      const begin = (): void => {
        if (this.generation !== generation) return; // given up on while waiting
        if (restarting) this.diag?.event('stt.restart', { attempt: this.failures });
        const worker = this.createWorker();
        this.worker = worker;
        worker.onerror = (event) => {
          if ('preventDefault' in event) event.preventDefault();
          this.fail(worker, 'crash');
        };
        worker.onmessageerror = () => this.fail(worker, 'message');
        worker.onmessage = (event: MessageEvent<WorkerReply>) => {
          if (this.worker !== worker) return; // a late reply from a worker already replaced
          const reply = event.data;
          if (reply.type === 'progress') {
            this.set({ progress: reply.total ? reply.loaded / reply.total : 0 });
          } else if (reply.type === 'ready') {
            this.everReady = true;
            this.rejectLoad = null;
            this.set({ state: 'ready', progress: 1, device: reply.device, downloaded: true, restarting: undefined });
            resolve();
          } else if (reply.type === 'text' || reply.type === 'language') {
            const job = this.waiting.get(reply.id);
            this.waiting.delete(reply.id);
            if (job) {
              if (job.timer) clearTimeout(job.timer);
              this.failures = 0;
              (job.resolve as (value: unknown) => void)(reply.type === 'text' ? reply.text : reply.scores);
            }
          } else if (reply.type === 'error') {
            if (reply.id !== undefined) {
              const job = this.waiting.get(reply.id);
              this.waiting.delete(reply.id);
              if (job?.timer) clearTimeout(job.timer);
              job?.reject(new Error(reply.message));
            } else {
              this.set({ state: 'error', error: reply.message, restarting: undefined });
              this.loaded = null;
              this.rejectLoad = null;
              reject(new Error(reply.message));
            }
          }
        };
        worker.postMessage({ type: 'load', model: this.model, modelHost: this.modelHost });
      };
      if (wait > 0) setTimeout(begin, wait);
      else begin();
    });
    this.loaded = loaded;
    return loaded;
  }

  /**
   * The worker crashed or hung: stop it, fail everything waiting on it, and
   * let the next request start a new one after a back-off wait.
   */
  private fail(worker: WorkerLike | null, why: 'crash' | 'message' | 'timeout'): void {
    if (worker && this.worker !== worker) return;
    this.diag?.event(why === 'timeout' ? 'stt.timeout' : 'stt.crash', { why, waiting: this.waiting.size });
    try {
      this.worker?.terminate();
    } catch {
      // already gone
    }
    this.worker = null;
    this.loaded = null;
    this.generation++;
    this.restartAt = Date.now() + RESTART_WAITS_MS[Math.min(this.failures, RESTART_WAITS_MS.length - 1)]!;
    this.failures++;
    const error = new Error(why === 'timeout' ? 'The speech engine took too long.' : 'The speech engine stopped.');
    this.rejectLoad?.(error);
    this.rejectLoad = null;
    const jobs = [...this.waiting.values()];
    this.waiting.clear();
    for (const job of jobs) {
      if (job.timer) clearTimeout(job.timer);
      job.reject(error);
    }
    this.set({ state: 'loading', progress: 1, error: undefined, restarting: true });
    // Start the new worker now (after the back-off), so it is ready before the next words arrive.
    void this.load().catch(() => {});
  }

  /** Starts a job and fails it (restarting the worker) if no answer comes in time. */
  private run<T>(type: 'transcribe' | 'detect', audio: Float32Array, options?: TranscribeOptions): Promise<T> {
    const jobMs = Math.max(JOB_MIN_MS, JOB_AUDIO_FACTOR * ((audio.length / RATE) * 1000));
    const needsLoad = this.status.state !== 'ready';
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const job: Job = { resolve: resolve as (value: never) => void, reject };
      const arm = (ms: number): void => {
        job.timer = setTimeout(() => {
          if (this.waiting.get(id) === job) this.fail(null, 'timeout');
        }, ms);
      };
      // The very first download can take minutes, so that wait is not timed; a reload from the cache is.
      if (!needsLoad) arm(jobMs);
      else if (this.everReady) arm(jobMs + RELOAD_ALLOWANCE_MS + Math.max(0, this.restartAt - Date.now()));
      this.waiting.set(id, job);
      this.load().then(
        () => {
          if (this.waiting.get(id) !== job) return; // failed while loading
          if (!job.timer) arm(jobMs);
          const message = type === 'transcribe' ? { type, id, audio, options } : { type, id, audio };
          this.worker!.postMessage(message, [audio.buffer]);
        },
        (error: unknown) => {
          if (this.waiting.get(id) !== job) return;
          this.waiting.delete(id);
          if (job.timer) clearTimeout(job.timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  /** The audio is handed over to the worker: pass a copy if you still need it. */
  transcribe(audio: Float32Array, options?: TranscribeOptions): Promise<string> {
    return this.run<string>('transcribe', audio, options);
  }

  /** Whisper's scores for each language it was asked about (multilingual models only). */
  detectLanguage(audio: Float32Array): Promise<LanguageScores> {
    return this.run<LanguageScores>('detect', audio);
  }
}
