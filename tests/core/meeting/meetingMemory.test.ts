import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../../../src/core/ai/providers';
import type { JobRequest, RunCallbacks } from '../../../src/core/ai/run';
import { Diagnostics } from '../../../src/core/diagnostics/diagnostics';
import { SEGMENT_FORCE_MS, SEGMENT_MS, SEGMENT_RETRY_MS } from '../../../src/core/meeting/segments';
import { MeetingSession, SAVE_EVERY_MS, SEGMENT_CHECK_MS, type SessionDeps } from '../../../src/core/meeting/session';
import { DEFAULT_SETTINGS } from '../../../src/core/shared/defaults';
import type { Client, Job, Settings } from '../../../src/core/shared/types';
import { newId, openDb, type Db } from '../../../src/core/storage/db';

/** Running notes of a meeting, written in the background while it runs (fake time, scripted AI). */

interface Call {
  job: Job;
  req: JobRequest;
}

const pump = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

const BUDGET = 'Our budget is $12,500 for the whole store, and launch is on 3 March.';

describe('meeting memory', () => {
  let db: Db;
  let client: Client;
  let settings: Settings;
  let calls: Call[];
  let summaryMode: 'ok' | 'fail' | 'hang';
  let liveMode: 'ok' | 'hang';
  let diag: Diagnostics;
  let session: MeetingSession;

  const run = ((job: Job, req: JobRequest, _s: Settings, cb: RunCallbacks) => {
    calls.push({ job, req });
    const hang = () =>
      new Promise<void>((_, reject) => req.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError'))));
    if (job === 'summary') {
      if (summaryMode === 'hang') return hang();
      if (summaryMode === 'fail') return Promise.reject(new ProviderError('nvidia', 503, 'down'));
      const facts = req.user.includes('$12,500') ? '- Budget $12,500\n- Launch 3 March' : '- None';
      cb.onDelta(`Topics:\n- Store work\nDecided:\n- Keep the current theme\nNumbers and dates:\n${facts}\nOpen questions:\n- None`);
      return Promise.resolve();
    }
    if (liveMode === 'hang') return hang();
    cb.onDelta('SHORT: Sure.\nDETAILED: Sure, in detail.\nSAFE: Let me check.');
    return Promise.resolve();
  }) as SessionDeps['run'];

  const newSession = () =>
    new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run, now: () => Date.now(), diag });

  /** The client talks for `minutes`, a 70-character sentence every 10 s. */
  const talk = async (s: MeetingSession, minutes: number, first?: string) => {
    for (let i = 0; i < minutes * 6; i++) {
      s.addSpeech('client', i === 0 && first ? first : `We went through part ${i} of the store pages and the product photos today.`);
      await vi.advanceTimersByTimeAsync(10_000);
      await pump();
    }
  };
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await pump();
  };
  /** Requests for a stretch's notes (not the notes written when the meeting ends). */
  const summaries = () => calls.filter((c) => c.job === 'summary' && c.req.user.startsWith('Minutes '));
  const lastLive = () => calls.filter((c) => c.job === 'live').at(-1)!;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    db = await openDb(`memory-${newId()}`);
    client = { id: newId(), name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 };
    await db.saveClient(client);
    settings = { ...DEFAULT_SETTINGS, keys: { claude: '', openai: '', gemini: '', nvidia: 'key' } };
    calls = [];
    summaryMode = 'ok';
    liveMode = 'ok';
    diag = new Diagnostics();
    session = newSession();
    await session.start(client.id, '');
  });
  afterEach(() => vi.useRealTimers());

  it('sums up each stretch in the background and gives later replies the facts from it', async () => {
    await talk(session, 3, BUDGET);
    // Early in the meeting there are no notes yet: the recent conversation is enough.
    expect(lastLive().req.user).not.toContain('Notes from earlier in this meeting');
    await talk(session, 14);
    await wait(SEGMENT_CHECK_MS);
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0]!.req.user).toContain('$12,500');
    const segments = session.getState().meeting!.segments!;
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ from: 0, status: 'done' });
    expect(segments[0]!.notes).toContain('Budget $12,500');

    // Much later the budget is far outside the recent conversation, but still known.
    await talk(session, 20);
    session.addSpeech('client', 'So what did we say about the budget for the store?');
    await wait(3000);
    const user = lastLive().req.user;
    expect(user).toContain('Notes from earlier in this meeting');
    expect(user).toContain('Budget $12,500');
    expect(user.indexOf('Notes from earlier')).toBeLessThan(user.indexOf('The conversation so far'));
    expect(session.getState().phase).toBe('live');
  });

  it('keeps the notes with the saved meeting and has them again after a resume', async () => {
    await talk(session, 17, BUDGET);
    await wait(SEGMENT_CHECK_MS + SAVE_EVERY_MS);
    const [draft] = await db.unfinishedMeetings();
    expect(draft!.segments).toHaveLength(1);
    expect(draft!.segments![0]!.status).toBe('done');

    const second = newSession();
    await second.resume(draft!);
    await talk(second, 20);
    second.addSpeech('client', 'Remind me, what was the budget again?');
    await wait(3000);
    expect(lastLive().req.user).toContain('Budget $12,500');
  });

  it('never stops the meeting when notes fail, and tries the stretch again later', async () => {
    summaryMode = 'fail';
    await talk(session, 17, BUDGET);
    await wait(SEGMENT_CHECK_MS);
    let segments = session.getState().meeting!.segments!;
    // One stretch, tried and failed (perhaps more than once), never a new stretch per failure.
    expect(segments).toHaveLength(1);
    expect(segments[0]!.status).toBe('failed');
    expect(segments[0]!.attempts).toBeGreaterThanOrEqual(1);
    expect(segments[0]!.retryAt).toBeGreaterThan(Date.now() - 1);
    expect(session.getState()).toMatchObject({ phase: 'live', error: null });
    expect(diag.report().counts['segment.failed']).toBe(segments[0]!.attempts);

    summaryMode = 'ok';
    await wait(SEGMENT_RETRY_MS.at(-1)! + SEGMENT_CHECK_MS);
    segments = session.getState().meeting!.segments!;
    expect(segments[0]).toMatchObject({ status: 'done' });
    expect(segments[0]!.notes).toContain('$12,500');
  });

  it('does not send notes while an answer is being written, unless they are long overdue', async () => {
    liveMode = 'hang';
    await talk(session, 16, BUDGET);
    await wait(SEGMENT_CHECK_MS);
    expect(summaries()).toHaveLength(0);
    await wait(SEGMENT_FORCE_MS);
    expect(summaries()).toHaveLength(1);
  });

  it('ends cleanly while notes are being written: the stretch stays to be done, the transcript is saved', async () => {
    summaryMode = 'hang';
    await talk(session, 16, BUDGET);
    expect(summaries().length).toBeGreaterThanOrEqual(1);
    const failedBefore = diag.report().counts['segment.failed'] ?? 0;
    const ended = await session.endNow();
    expect(ended.segments).toHaveLength(1);
    expect(ended.segments![0]!.status).not.toBe('done');
    await pump();
    // Ending is not a failure of the notes.
    expect(diag.report().counts['segment.failed'] ?? 0).toBe(failedBefore);
    expect(summaries().every((c) => c.req.signal?.aborted)).toBe(true);
    const saved = (await db.listMeetings(client.id))[0]!;
    expect(saved.transcript.length).toBe(16 * 6);
    expect(saved.endedAt).not.toBeNull();
  });

  it('keeps notes to their own meeting and client', async () => {
    await talk(session, 17, BUDGET);
    await wait(SEGMENT_CHECK_MS);
    await session.endNow();
    const other: Client = { id: newId(), name: 'Other Ltd', notes: '', importedNotes: '', meetCodes: [], createdAt: 2 };
    await db.saveClient(other);
    const next = newSession();
    await next.start(other.id, '');
    expect(next.getState().meeting!.segments ?? []).toHaveLength(0);
    next.addSpeech('client', 'What is the budget for this one?');
    await wait(3000);
    expect(lastLive().req.user).not.toContain('$12,500');
    expect(lastLive().req.user).not.toContain('Notes from earlier');
  });

  it('starts nothing in a short meeting', async () => {
    await talk(session, 10, BUDGET);
    await wait(SEGMENT_MS);
    // Nobody spoke after minute ten: the stretch is due by time, but only now and only once.
    expect(summaries().length).toBeLessThanOrEqual(1);
    expect(session.getState().phase).toBe('live');
  });
});
