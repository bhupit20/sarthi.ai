import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError, type Provider } from '../../../src/core/ai/providers';
import { runJob } from '../../../src/core/ai/run';
import { Diagnostics } from '../../../src/core/diagnostics/diagnostics';
import { MAX_HISTORY, MAX_PENDING } from '../../../src/core/meeting/cards';
import { MeetingSession, type SessionDeps } from '../../../src/core/meeting/session';
import { DEFAULT_SETTINGS } from '../../../src/core/shared/defaults';
import type { Client, Settings } from '../../../src/core/shared/types';
import { newId, openDb, type Db } from '../../../src/core/storage/db';

/**
 * SIMULATED long meetings. Time is fake and the AI provider is scripted, so
 * these show how the session logic behaves over hours of conversation with
 * failures; they are not recordings of real meetings and say nothing about
 * audio hardware or the real NVIDIA service.
 */

const pump = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
};

/** A small repeatable random generator, so the "meeting" is the same every run. */
function lcg(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1664525 + 1013904223) % 4294967296;
    return x / 4294967296;
  };
}

const untilAborted = (signal?: AbortSignal) => new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

describe.each([
  [1, '1 hour'],
  [2, '2 hours'],
  [4, '4 hours'],
])('simulated meeting of %i hour(s)', (hours, label) => {
  let db: Db;
  let client: Client;
  let session: MeetingSession;
  let diag: Diagnostics;
  let outage = false;
  let rejectKey = false;
  let providerCalls = 0;
  let settings: Settings;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    db = await openDb(`long-${newId()}`);
    client = { id: newId(), name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 };
    await db.saveClient(client);
    outage = false;
    rejectKey = false;
    providerCalls = 0;
    settings = { ...DEFAULT_SETTINGS, keys: { claude: '', openai: '', gemini: '', nvidia: 'key' }, live: { provider: 'nvidia', model: 'nvidia/live' } };
    diag = new Diagnostics();
    // The real runner (retries, timeouts, classification) over a provider that fails in the ways NVIDIA did.
    const nvidia: Provider = {
      id: 'nvidia',
      stream: async (req, _key, onDelta) => {
        providerCalls++;
        const n = providerCalls;
        if (rejectKey) throw new ProviderError('nvidia', 401, 'rejected');
        if (outage) throw new ProviderError('nvidia', 503, 'down');
        if (n % 11 === 0) throw new ProviderError('nvidia', 504, 'gateway timeout');
        if (n % 37 === 0) {
          const error = new ProviderError('nvidia', 429, 'slow down');
          error.retryAfterMs = 1000;
          throw error;
        }
        if (n % 53 === 0) await untilAborted(req.signal);
        onDelta(`SHORT: Answer ${n}.\nDETAILED: Detail ${n}.\nSAFE: Let me check.`);
      },
    };
    const providers = { claude: nvidia, openai: nvidia, gemini: nvidia, nvidia };
    const run = ((job, req, s, cb) => runJob(job, req, s, cb, { providers, sleep: async () => {} })) as SessionDeps['run'];
    session = new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run, now: () => Date.now(), diag });
    await session.start(client.id, '');
  });
  afterEach(() => vi.useRealTimers());

  it(`${label}: keeps listening, never ends by itself, loses no line and keeps its memory bounded`, async () => {
    const random = lcg(20261125);
    let fed = 0;
    let phaseChanges = 0;
    session.subscribe((s) => {
      if (s.phase !== 'live') phaseChanges++;
    });
    const step = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await pump();
    };
    const minutes = hours * 60;
    for (let minute = 0; minute < minutes; minute++) {
      // A provider outage of ten minutes in the middle of the meeting, and a rejected key for two minutes after it.
      outage = minute >= Math.floor(minutes / 2) && minute < Math.floor(minutes / 2) + 10;
      rejectKey = minute >= Math.floor(minutes / 2) + 10 && minute < Math.floor(minutes / 2) + 12;

      for (let i = 0; i < 4; i++) {
        const isQuestion = random() < 0.45;
        const topic = `topic${minute}x${i}`;
        session.addSpeech('client', isQuestion ? `What would ${topic} change for the visit reports and who approves it?` : `We also looked at ${topic} and the schedule for it.`);
        fed++;
        await step(6000);
      }
      for (let i = 0; i < 3; i++) {
        session.addSpeech('me', `I will check ${`item${minute}y${i}`} and explain how it works in a moment.`);
        fed++;
        await step(4000);
      }
      // The owner keeps using the queue: pin, use, dismiss, look at waiting and earlier answers.
      const now = session.getState();
      if (minute % 7 === 0) session.pin();
      else if (minute % 5 === 0) session.markUsed();
      else if (minute % 3 === 0) session.dismissSuggestion();
      if (minute % 11 === 0 && now.pending[0]) session.showSuggestion(now.pending[0].id);
      if (minute % 13 === 0 && now.history[0]) session.showSuggestion(now.history[0].id);
      if (minute % 17 === 0) session.unpin();
      if (minute % 20 === 0) expect(session.getState().phase).toBe('live');
      const s = session.getState();
      expect(s.pending.length).toBeLessThanOrEqual(MAX_PENDING);
      expect(s.history.length).toBeLessThanOrEqual(MAX_HISTORY);
    }
    await step(30_000);

    // The meeting was never ended, and every line was heard and kept, whatever the AI did.
    const state = session.getState();
    expect(state.phase).toBe('live');
    expect(phaseChanges).toBe(0);
    expect(state.lineCount).toBe(fed);
    const saved = (await db.listMeetings(client.id))[0]!;
    expect(saved.transcript).toHaveLength(fed);
    expect(saved.endedAt).toBeNull();

    // The AI was asked far less often than lines were heard, and kept answering after the outage.
    expect(providerCalls).toBeLessThan(fed);
    const report = diag.report();
    expect(report.counts['suggest.request']).toBeGreaterThan(0);
    expect(report.counts['ai.retry']).toBeGreaterThan(0);
    expect(report.counts['ai.failed']).toBeGreaterThan(0);
    expect(report.counts['ai.recovered']).toBeGreaterThan(0);

    // Nothing grows without limit: the lists, the bookkeeping inside the session, and the diagnostics.
    const inside = session as unknown as { targets: Map<string, unknown>; runs: Map<string, unknown>; coverage: Map<string, unknown> };
    const cap = MAX_PENDING + MAX_HISTORY + 3;
    expect(inside.targets.size).toBeLessThanOrEqual(cap);
    expect(inside.coverage.size).toBeLessThanOrEqual(cap);
    expect(inside.runs.size).toBeLessThanOrEqual(MAX_PENDING + 2);
    expect(report.events.length).toBeLessThanOrEqual(300);
    for (const t of Object.values(report.timings)) expect(t.n).toBeLessThanOrEqual(600);

    // Ending still works, and keeps everything even when the notes cannot be written.
    outage = true;
    const ended = await session.endNow();
    expect(ended.endedAt).not.toBeNull();
    expect(session.getState().phase).toBe('ended');
    expect((await db.listMeetings(client.id))[0]!.transcript).toHaveLength(fed);
  }, 120_000);
});
