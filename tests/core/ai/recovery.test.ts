import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODELS, DEFAULT_SETTINGS } from '../../../src/core/shared/defaults';
import type { ProviderId, Settings } from '../../../src/core/shared/types';
import { ProviderError, classifyError, httpError, parseRetryAfter, type AiStatus, type ChatRequest, type Provider } from '../../../src/core/ai/providers';
import { buildAttempts, runJob } from '../../../src/core/ai/run';

const settings = (keys: Partial<Record<ProviderId, string>>, over: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  keys: { claude: '', openai: '', gemini: '', nvidia: '', ...keys },
  ...over,
});
const nvidiaOnly = (over: Partial<Settings> = {}) =>
  settings({ nvidia: 'n' }, { live: { provider: 'nvidia', model: DEFAULT_MODELS.nvidia.live }, summary: { provider: 'nvidia', model: 'google/gemma-4-31b-it' }, ...over });

type Step = (req: ChatRequest, onDelta: (t: string) => void) => Promise<void>;
const untilAborted = (req: ChatRequest) =>
  new Promise<void>((_, reject) => req.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

/** A provider that plays one step per call, then repeats the last one. */
function scripted(script: Partial<Record<ProviderId, Step[]>>) {
  const calls: Array<{ id: ProviderId; model: string }> = [];
  const counts: Partial<Record<ProviderId, number>> = {};
  const make = (id: ProviderId): Provider => ({
    id,
    stream: async (req, _key, onDelta) => {
      calls.push({ id, model: req.model });
      const steps = script[id] ?? [async (_r, d) => d(`from ${id}`)];
      const n = counts[id] ?? 0;
      counts[id] = n + 1;
      await steps[Math.min(n, steps.length - 1)]!(req, onDelta);
    },
  });
  return { providers: { claude: make('claude'), openai: make('openai'), gemini: make('gemini'), nvidia: make('nvidia') }, calls };
}

const fail = (status: number | null, message = 'boom', retryAfterMs: number | null = null): Step => async () => {
  const error = new ProviderError('nvidia', status, message);
  error.retryAfterMs = retryAfterMs;
  throw error;
};
const say = (text: string): Step => async (_r, d) => d(text);

function run(job: 'live' | 'summary', s: Settings, providers: ReturnType<typeof scripted>['providers'], extra: Parameters<typeof runJob>[4] = {}, signal?: AbortSignal) {
  const deltas: string[] = [];
  const statuses: AiStatus[] = [];
  const waits: number[] = [];
  const done = runJob(
    job,
    { system: 's', user: 'u', maxTokens: 10, signal },
    s,
    { onDelta: (t) => deltas.push(t), onProvider: () => {}, onStatus: (st) => statuses.push(st) },
    { providers, sleep: async (ms) => void waits.push(ms), ...extra },
  );
  return { deltas, statuses, waits, done };
}

describe('error classes', () => {
  it('sorts failures into the kinds the runner handles', () => {
    expect(classifyError(new ProviderError('nvidia', 401, 'x'))).toBe('auth');
    expect(classifyError(new ProviderError('nvidia', 403, 'x'))).toBe('auth');
    expect(classifyError(new ProviderError('nvidia', 429, 'x'))).toBe('rate');
    expect(classifyError(new ProviderError('nvidia', 504, 'x'))).toBe('timeout');
    expect(classifyError(new ProviderError('nvidia', 503, 'x'))).toBe('server');
    expect(classifyError(new ProviderError('nvidia', 404, 'x'))).toBe('other');
    expect(classifyError(new ProviderError('nvidia', null, 'x'))).toBe('network');
    expect(classifyError(new ProviderError('nvidia', null, 'x', 'empty'))).toBe('empty');
    expect(classifyError(new TypeError('Failed to fetch'))).toBe('network');
  });

  it('reads how long the provider asked us to wait', async () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:05 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(5000);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('soon')).toBeNull();
    const res = new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'retry-after': '2' } });
    const error = await httpError('nvidia', res, 'key');
    expect(error).toMatchObject({ status: 429, retryAfterMs: 2000 });
  });
});

describe('the options that are tried', () => {
  it('puts the quick model after a slow one on the same provider for notes, not for live replies', () => {
    expect(buildAttempts('summary', nvidiaOnly()).map((a) => a.model)).toEqual(['google/gemma-4-31b-it', DEFAULT_MODELS.nvidia.live]);
    expect(buildAttempts('live', nvidiaOnly()).map((a) => a.model)).toEqual([DEFAULT_MODELS.nvidia.live]);
    const two = settings({ claude: 'c', gemini: 'g' }, { summary: { provider: 'claude', model: DEFAULT_MODELS.claude.summary } });
    expect(buildAttempts('summary', two).map((a) => `${a.provider}:${a.model}`)).toEqual([
      `claude:${DEFAULT_MODELS.claude.summary}`, `claude:${DEFAULT_MODELS.claude.live}`,
      `gemini:${DEFAULT_MODELS.gemini.summary}`,
    ]);
  });
});

describe('recovery', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('retries a temporary failure on the only provider and tells the screen it recovered', async () => {
    for (const status of [504, 503, 500, 429, null]) {
      const { providers, calls } = scripted({ nvidia: [fail(status), say('answer')] });
      const { deltas, statuses, done } = run('live', nvidiaOnly(), providers);
      await done;
      expect(deltas).toEqual(['answer']);
      expect(calls).toHaveLength(2);
      expect(statuses.map((s) => s.kind)).toEqual(['retry', 'recovered']);
    }
  });

  it('waits as long as the provider asked, up to a limit', async () => {
    const { providers } = scripted({ nvidia: [fail(429, 'slow', 2500), say('ok')] });
    const { waits, done } = run('live', nvidiaOnly(), providers);
    await done;
    expect(waits).toEqual([2500]);
    // Too long to wait in the middle of a call: stop and report it.
    const long = scripted({ nvidia: [fail(429, 'slow', 60_000), say('ok')] });
    const r = run('live', nvidiaOnly(), long.providers);
    await expect(r.done).rejects.toMatchObject({ status: 429 });
    expect(long.calls).toHaveLength(1);
    expect(r.waits).toEqual([]);
  });

  it('never loops forever: a limited number of retries, then the error', async () => {
    const live = scripted({ nvidia: [fail(503)] });
    const a = run('live', nvidiaOnly(), live.providers);
    await expect(a.done).rejects.toMatchObject({ status: 503 });
    expect(live.calls).toHaveLength(2); // the first try and one retry
    const notes = scripted({ nvidia: [fail(503)] });
    const b = run('summary', nvidiaOnly({ summary: { provider: 'nvidia', model: DEFAULT_MODELS.nvidia.live } }), notes.providers);
    await expect(b.done).rejects.toMatchObject({ status: 503 });
    expect(notes.calls).toHaveLength(3); // the first try and two retries
    expect(b.waits).toEqual([1500, 3000]);
  });

  it('does not retry a rejected key or a bad request', async () => {
    for (const status of [401, 403, 400, 404]) {
      const { providers, calls } = scripted({ nvidia: [fail(status)] });
      await expect(run('live', nvidiaOnly(), providers).done).rejects.toMatchObject({ status });
      expect(calls).toHaveLength(1);
    }
  });

  it('switches at once to another provider instead of waiting, and says so', async () => {
    const s = settings({ nvidia: 'n', gemini: 'g' }, { live: { provider: 'nvidia', model: DEFAULT_MODELS.nvidia.live } });
    const { providers, calls } = scripted({ nvidia: [fail(401, 'bad key')], gemini: [say('from gemini')] });
    const { deltas, statuses, waits, done } = run('live', s, providers);
    await done;
    expect(deltas).toEqual(['from gemini']);
    expect(calls.map((c) => c.id)).toEqual(['nvidia', 'gemini']);
    expect(waits).toEqual([]);
    expect(statuses).toEqual([{ kind: 'switch', provider: 'nvidia', to: 'gemini', reason: 'auth' }, { kind: 'recovered', provider: 'gemini' }]);
  });

  it('gives up on a provider that never starts answering, then retries once', async () => {
    const { providers, calls } = scripted({ nvidia: [untilAborted, say('late but here')] });
    const { deltas, statuses, done } = run('live', nvidiaOnly(), providers);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(deltas).toEqual(['late but here']);
    expect(calls).toHaveLength(2);
    expect(statuses[0]).toMatchObject({ kind: 'retry', reason: 'timeout' });
  });

  it('cuts off a stream that stalls after it started, without switching away from the text on screen', async () => {
    const { providers, calls } = scripted({
      nvidia: [async (req, d) => { d('partial'); await untilAborted(req); }],
    });
    const { deltas, done } = run('live', nvidiaOnly(), providers);
    const outcome = done.catch((e) => e);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await outcome).toMatchObject({ provider: 'nvidia', kind: 'timeout' });
    expect(deltas).toEqual(['partial']);
    expect(calls).toHaveLength(1);
  });

  it('uses the same provider\'s quick model when the slow notes model does not start', async () => {
    const { providers, calls } = scripted({ nvidia: [untilAborted, say('notes')] });
    const { deltas, statuses, done } = run('summary', nvidiaOnly(), providers);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(deltas).toEqual(['notes']);
    expect(calls.map((c) => c.model)).toEqual(['google/gemma-4-31b-it', DEFAULT_MODELS.nvidia.live]);
    expect(statuses.map((s) => s.kind)).toEqual(['slow', 'switch', 'recovered']);
  });

  it('stops waiting when the caller cancels during a retry', async () => {
    const controller = new AbortController();
    const { providers } = scripted({ nvidia: [fail(503)] });
    const sleep = (_ms: number, signal?: AbortSignal) => new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('c', 'AbortError'))));
    const { done } = run('live', nvidiaOnly(), providers, { sleep }, controller.signal);
    const outcome = done.catch((e) => e);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect((await outcome).name).toBe('AbortError');
  });
});
