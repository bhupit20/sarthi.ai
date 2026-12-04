import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Transcriber, RESTART_WAITS_MS, type WorkerLike } from '../../src/renderer/audio/transcriber';
import { ListeningEngine, MAX_QUEUE } from '../../src/renderer/audio/engine';

/**
 * SIMULATION: a fake speech worker driven by fake timers. These tests prove
 * the watchdog logic, not that the real Whisper worker crashes this way.
 */
class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  onmessageerror: WorkerLike['onmessageerror'] = null;
  posted: Array<{ type: string; id?: number }> = [];
  terminated = false;
  /** Answer 'load' with 'ready' straight away. */
  constructor(private readonly autoReady = true) {}
  postMessage(message: unknown): void {
    const m = message as { type: string; id?: number };
    this.posted.push(m);
    if (m.type === 'load' && this.autoReady) queueMicrotask(() => this.reply({ type: 'ready', device: 'wasm' }));
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  crash(): void {
    this.onerror?.(new Event('error'));
  }
  jobs(): number[] {
    return this.posted.filter((m) => m.type === 'transcribe').map((m) => m.id!);
  }
}

const audio = (seconds: number) => new Float32Array(16000 * seconds);

describe('Transcriber watchdog', () => {
  let workers: FakeWorker[];
  let events: Array<{ type: string; data?: Record<string, unknown> }>;
  let t: Transcriber;

  beforeEach(() => {
    vi.useFakeTimers();
    workers = [];
    events = [];
    t = new Transcriber(() => {}, undefined, undefined, {
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      diag: { event: (type, data) => events.push({ type, data }), timing: () => {} },
    });
  });
  afterEach(() => vi.useRealTimers());

  async function ready(): Promise<void> {
    await t.load();
    expect(t.getStatus().state).toBe('ready');
  }

  it('transcribes normally through the worker', async () => {
    await ready();
    const p = t.transcribe(audio(2));
    await vi.advanceTimersByTimeAsync(0);
    workers[0]!.reply({ type: 'text', id: workers[0]!.jobs()[0], text: 'hello' });
    await expect(p).resolves.toBe('hello');
  });

  it('fails waiting jobs at once when the worker crashes, then starts a new worker', async () => {
    await ready();
    const p = t.transcribe(audio(2));
    await vi.advanceTimersByTimeAsync(0);
    workers[0]!.crash();
    await expect(p).rejects.toThrow('stopped');
    expect(workers[0]!.terminated).toBe(true);
    expect(t.getStatus()).toMatchObject({ state: 'loading', restarting: true });
    expect(events.map((e) => e.type)).toContain('stt.crash');

    const q = t.transcribe(audio(1));
    // Back-off before the new worker.
    await vi.advanceTimersByTimeAsync(RESTART_WAITS_MS[0]! - 1);
    expect(workers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(workers).toHaveLength(2);
    expect(events.map((e) => e.type)).toContain('stt.restart');
    await vi.advanceTimersByTimeAsync(0);
    workers[1]!.reply({ type: 'text', id: workers[1]!.jobs()[0], text: 'back' });
    await expect(q).resolves.toBe('back');
    expect(t.getStatus()).toMatchObject({ state: 'ready' });
    expect(t.getStatus().restarting).toBeUndefined();
  });

  it('treats an unreadable message as a crash', async () => {
    await ready();
    const p = t.transcribe(audio(1));
    await vi.advanceTimersByTimeAsync(0);
    workers[0]!.onmessageerror?.({} as MessageEvent);
    await expect(p).rejects.toThrow();
    expect(workers[0]!.terminated).toBe(true);
  });

  it('times a hung job out after max(20 s, 4x the audio) and restarts the worker', async () => {
    await ready();
    const short = t.transcribe(audio(2));
    const shortDone = short.catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(workers[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await shortDone).toBeInstanceOf(Error);
    expect(events.map((e) => e.type)).toContain('stt.timeout');
    expect(workers[0]!.terminated).toBe(true);
  });

  it('gives long audio four times its length', async () => {
    await ready();
    const long = t.transcribe(audio(10)).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(39_000);
    expect(workers[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await long).toBeInstanceOf(Error);
  });

  it('ignores late replies from a worker it has replaced', async () => {
    await ready();
    const p = t.transcribe(audio(1)).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(0);
    const oldId = workers[0]!.jobs()[0];
    workers[0]!.crash();
    await p;
    const q = t.transcribe(audio(1));
    await vi.advanceTimersByTimeAsync(RESTART_WAITS_MS[0]!);
    workers[0]!.reply({ type: 'text', id: oldId, text: 'stale' });
    workers[1]!.reply({ type: 'text', id: workers[1]!.jobs()[0], text: 'fresh' });
    await expect(q).resolves.toBe('fresh');
  });

  it('backs off longer with each failure in a row and resets after a success', async () => {
    await ready();
    for (let i = 0; i < 3; i++) {
      const p = t.transcribe(audio(1)).catch(() => null);
      await vi.advanceTimersByTimeAsync(i === 0 ? 0 : RESTART_WAITS_MS[i - 1]!);
      workers.at(-1)!.crash();
      await p;
    }
    expect(workers).toHaveLength(3);
    const p = t.transcribe(audio(1));
    await vi.advanceTimersByTimeAsync(RESTART_WAITS_MS[2]! - 1);
    expect(workers).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(workers).toHaveLength(4);
    workers[3]!.reply({ type: 'text', id: workers[3]!.jobs()[0], text: 'ok' });
    await expect(p).resolves.toBe('ok');
    // A success resets the back-off.
    const q = t.transcribe(audio(1)).catch(() => null);
    await vi.advanceTimersByTimeAsync(0);
    workers[3]!.crash();
    await q;
    void t.transcribe(audio(1)).catch(() => null);
    await vi.advanceTimersByTimeAsync(RESTART_WAITS_MS[0]!);
    expect(workers).toHaveLength(5);
  });

  it('keeps going through a simulated 2-hour session with a crash every 10 minutes', async () => {
    await ready();
    let ok = 0;
    let failed = 0;
    for (let minute = 0; minute < 120; minute++) {
      const p = t.transcribe(audio(3)).then(
        () => ok++,
        () => failed++,
      );
      await vi.advanceTimersByTimeAsync(1000); // covers the first back-off wait
      const w = workers.at(-1)!;
      const id = w.jobs().at(-1);
      if (minute % 10 === 9) w.crash();
      else w.reply({ type: 'text', id, text: 'line' });
      await p;
      await vi.advanceTimersByTimeAsync(59_000);
    }
    expect(failed).toBe(12);
    expect(ok).toBe(108);
    expect(workers).toHaveLength(13);
    expect(t.getStatus().state).toBe('ready');
  });
});

describe('ListeningEngine backlog', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function engineWith(transcribe: (a: Float32Array) => Promise<string>) {
    const events: Array<{ type: string; data?: Record<string, unknown> }> = [];
    const heard: string[] = [];
    const transcriber = { transcribe, getStatus: () => ({ state: 'ready', progress: 1 }), load: async () => {} } as unknown as Transcriber;
    const engine = new ListeningEngine({
      transcriber,
      onSpeech: (source, text) => heard.push(`${source}:${text}`),
      onStatus: () => {},
      pauseMs: 800,
      listenToMic: true,
      diag: { event: (type, data) => events.push({ type, data }), timing: () => {} },
    });
    const enqueue = (source: 'client' | 'me', n: number) =>
      (engine as unknown as { enqueue(s: string, u: unknown): void }).enqueue(source, { audio: new Float32Array([n]), endedAt: 0 });
    return { engine, events, heard, enqueue };
  }

  it('caps the backlog, dropping my own oldest lines before the client\'s', async () => {
    const pending: Array<(text: string) => void> = [];
    const { events, enqueue } = engineWith(() => new Promise((resolve) => pending.push(resolve)));
    enqueue('client', 0); // taken by the worker at once
    for (let i = 1; i <= MAX_QUEUE; i++) enqueue(i % 2 ? 'me' : 'client', i);
    expect(events.filter((e) => e.type === 'stt.dropped')).toHaveLength(0);
    enqueue('client', 999);
    const dropped = events.filter((e) => e.type === 'stt.dropped');
    expect(dropped).toHaveLength(1);
    expect(dropped[0]!.data).toMatchObject({ source: 'me' });
  });

  it('flush gives up after its deadline instead of hanging on a stuck engine', async () => {
    const { engine, events, enqueue } = engineWith(() => new Promise(() => {}));
    enqueue('client', 1);
    let result: boolean | undefined;
    void engine.flush(8000).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(7999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
    expect(events.map((e) => e.type)).toContain('stt.flush-timeout');
  });

  it('flush resolves as soon as the backlog is done', async () => {
    const { engine, heard, enqueue } = engineWith(async () => 'hello there');
    enqueue('client', 1);
    await expect(engine.flush()).resolves.toBe(true);
    expect(heard).toEqual(['client:hello there']);
  });

  it('a failed line does not stop the lines after it', async () => {
    let n = 0;
    const { engine, heard, enqueue } = engineWith(async () => {
      n++;
      if (n === 1) throw new Error('The speech engine stopped.');
      return `line ${n}`;
    });
    enqueue('client', 1);
    enqueue('client', 2);
    await engine.flush();
    expect(heard).toEqual(['client:line 2']);
  });
});
