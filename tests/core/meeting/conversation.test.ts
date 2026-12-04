import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../../../src/core/ai/providers';
import type { JobRequest, RunCallbacks } from '../../../src/core/ai/run';
import { MAX_HISTORY, MAX_PENDING, MIN_READ_MS } from '../../../src/core/meeting/cards';
import { MeetingSession, SAVE_EVERY_MS, type SessionDeps } from '../../../src/core/meeting/session';
import { DEFAULT_SETTINGS } from '../../../src/core/shared/defaults';
import type { Client, Job, Settings } from '../../../src/core/shared/types';
import { newId, openDb, type Db } from '../../../src/core/storage/db';

interface Call {
  job: Job;
  req: JobRequest;
  cb: RunCallbacks;
  resolve(): void;
  reject(e: unknown): void;
}

const pump = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

describe('conversation management', () => {
  let db: Db;
  let client: Client;
  let calls: Call[];
  let session: MeetingSession;
  let settings: Settings;

  const live = () => calls.filter((c) => c.job === 'live');
  const tick = async (ms: number) => {
    vi.advanceTimersByTime(ms);
    await pump();
  };
  const clientSays = async (text: string) => {
    session.addSpeech('client', text);
    await pump();
  };
  /** Stream a full set of replies into a request and finish it. */
  const answer = async (call: Call | undefined, short: string) => {
    call!.cb.onDelta(`SHORT: ${short}\nDETAILED: ${short} More detail here.\nSAFE: Let me check and confirm.`);
    call!.resolve();
    await pump();
  };
  const state = () => session.getState();

  async function startSession(over: Partial<Settings> = {}) {
    settings = { ...DEFAULT_SETTINGS, ...over };
    calls = [];
    const run = ((job: Job, req: JobRequest, _s: Settings, cb: RunCallbacks) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ job, req, cb, resolve, reject });
        req.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
      })) as SessionDeps['run'];
    session = new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: 'I build web apps.' }), run, now: () => Date.now() });
    await session.start(client.id, '');
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    db = await openDb(`conversation-${newId()}`);
    client = { id: newId(), name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 };
    await db.saveClient(client);
    await startSession();
  });
  afterEach(() => vi.useRealTimers());

  describe('waiting for the end of a thought', () => {
    it('answers a question that arrives in pieces once, with all of it', async () => {
      await clientSays('Can we reuse the existing visit module');
      await tick(1000);
      expect(live()).toHaveLength(0);
      await clientSays('for the holiday porter workflow?');
      await tick(699);
      expect(live()).toHaveLength(0);
      await tick(1);
      expect(live()).toHaveLength(1);
      expect(live()[0]!.req.user).toContain('reuse the existing visit module for the holiday porter workflow?');
    });

    it('waits a short time after a clear question and longer when the sentence sounds cut off', async () => {
      await clientSays('How long would the reporting change take?');
      await tick(699);
      expect(live()).toHaveLength(0);
      await tick(1);
      expect(live()).toHaveLength(1);
      await answer(live()[0], 'About two days.');
      await session.dismissSuggestion();
      await clientSays('Can we also move the reports to the new screen and');
      await tick(1699);
      expect(live()).toHaveLength(1);
      await tick(1);
      expect(live()).toHaveLength(2);
    });

    it('does not answer small talk, and keeps a waiting question when small talk follows it', async () => {
      await clientSays('Okay, thanks.');
      await tick(5000);
      expect(live()).toHaveLength(0);
      expect(state().skipped).toBe('Okay, thanks.');
      await clientSays('Can we reuse the visit module for the porter?');
      await clientSays('Okay.');
      await tick(1000);
      expect(live()).toHaveLength(1);
    });

    it('answers a long monologue after at most twelve seconds', async () => {
      await clientSays('Can we reuse the visit module for the porter and');
      for (let i = 0; i < 15; i++) {
        await tick(1500);
        await clientSays(`and then there is also part number ${i} of the discussion and`);
      }
      expect(live().length).toBeGreaterThanOrEqual(1);
    });

    it('follows the timing the owner chose', async () => {
      await startSession({ replyTiming: 'quick' });
      await clientSays('How long would the reporting change take?');
      await tick(299);
      expect(live()).toHaveLength(0);
      await tick(1);
      expect(live()).toHaveLength(1);
      await startSession({ replyTiming: 'patient' });
      await clientSays('How long would the reporting change take?');
      await tick(1199);
      expect(live()).toHaveLength(0);
      await tick(1);
      expect(live()).toHaveLength(1);
    });

    it('Suggest now does not wait', async () => {
      await clientSays('Can we reuse the visit module for the porter and');
      session.suggestNow();
      await pump();
      expect(live()).toHaveLength(1);
      await tick(5000);
      expect(live()).toHaveLength(1);
    });
  });

  describe('protecting the answer on screen', () => {
    it('keeps the answer while a new question arrives, and answers that question in the background', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes, we can reuse it.');
      expect(state().suggestions.short).toBe('Yes, we can reuse it.');

      await clientSays('And how long would the reporting change take?');
      await tick(700);
      expect(live()).toHaveLength(2);
      // The reading answer is untouched; the new question waits with its own answer.
      expect(state().suggestions.short).toBe('Yes, we can reuse it.');
      expect(state().pending).toHaveLength(1);
      expect(state().pending[0]!.question).toContain('reporting change');
      expect(state().pending[0]!.question).not.toContain('holiday porter');

      await answer(live()[1], 'About two days.');
      expect(state().suggestions.short).toBe('Yes, we can reuse it.');
      expect(state().pending[0]).toMatchObject({ status: 'ready', suggestions: { short: 'About two days.' } });
    });

    it('brings the waiting answer up when the shown one is dismissed or used', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes, we can reuse it.');
      await clientSays('And how long would the reporting change take?');
      await tick(700);
      await answer(live()[1], 'About two days.');

      session.dismissSuggestion();
      expect(state().suggestions.short).toBe('About two days.');
      expect(state().pending).toHaveLength(0);
      expect(state().history).toHaveLength(1);
      expect(state().history[0]).toMatchObject({ status: 'dismissed', suggestions: { short: 'Yes, we can reuse it.' } });

      session.markUsed();
      expect(state().suggestions).toEqual({});
      expect(state().history.map((c) => c.status)).toEqual(['used', 'dismissed']);
    });

    it('never decides an answer was used just because the owner spoke; only Used does', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes, we can reuse it.');
      session.addSpeech('me', 'I think that works well, and I will explain how in a moment.');
      await tick(MIN_READ_MS * 5);
      await clientSays('Great. What about the invoice reports?');
      await tick(700);
      expect(state().suggestions.short).toBe('Yes, we can reuse it.');
      expect(state().pending).toHaveLength(1);
      expect(state().history).toHaveLength(0);
      session.markUsed();
      expect(state().history[0]).toMatchObject({ status: 'used', suggestions: { short: 'Yes, we can reuse it.' } });
      expect(state().lastClientText).toBe('Great. What about the invoice reports?');
    });

    it('keeps an answer for a minimum time to read, even when the owner has already spoken', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes, we can reuse it.');
      session.addSpeech('me', 'I think that works well, and I will explain how in a moment.');
      await tick(MIN_READ_MS - 3000);
      await clientSays('Great. What about the invoice reports?');
      await tick(700);
      // Less than twelve seconds since the replies appeared: the new question waits.
      expect(state().suggestions.short).toBe('Yes, we can reuse it.');
      expect(state().pending).toHaveLength(1);
    });

    it('does not count an acknowledgement as an answer', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes, we can reuse it.');
      session.addSpeech('me', 'Okay, one moment.');
      await clientSays('And what about the invoice reports?');
      await tick(700);
      expect(state().suggestions.short).toBe('Yes, we can reuse it.');
      expect(state().pending).toHaveLength(1);
    });

    it('does not replace an answer that is still being written for a question that has no text yet', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      const first = live()[0]!;
      expect(state().suggesting).toBe(true);
      // A new question before the first words arrive: the first answer keeps being written (a slow
      // provider may be seconds away from its first token) and the new question waits its turn.
      await clientSays('And also the reporting part, how long would that take?');
      await tick(8000);
      expect(first.req.signal!.aborted).toBe(false);
      expect(state().pending).toHaveLength(1);
      expect(state().pending[0]!.question).toContain('reporting part');
      expect(live()).toHaveLength(2);
      await answer(first, 'Yes, we can reuse it.');
      expect(state().suggestions.short).toBe('Yes, we can reuse it.');
      expect(live()).toHaveLength(2);
    });

    it('writes waiting answers one at a time, oldest first', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      expect(live()).toHaveLength(2);
      await clientSays('Where will the servers be hosted?');
      await tick(700);
      // The first waiting answer is being written, so the next question waits without a request of its own.
      expect(state().pending).toHaveLength(2);
      expect(live()).toHaveLength(2);
      expect(live()[1]!.req.signal!.aborted).toBe(false);
      await answer(live()[1], 'Around five thousand.');
      expect(live()).toHaveLength(3);
      await clientSays('Who approves the visit reports?');
      await tick(700);
      expect(state().pending).toHaveLength(3);
      expect(live()).toHaveLength(3);
      await answer(live()[2], 'In the EU.');
      expect(live()).toHaveLength(4);
      expect(state().pending.map((c) => c.suggestions.short)).toEqual(['Around five thousand.', 'In the EU.', undefined]);
    });

    it('folds a follow-up into a waiting question that has not started yet', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      await clientSays('Where will the servers be hosted?');
      await tick(700);
      await clientSays('Who approves the visit reports?');
      await tick(700);
      expect(state().pending).toHaveLength(2);
      expect(state().pending[1]!.question).toContain('servers');
      expect(state().pending[1]!.question).toContain('visit reports');
      expect(live()).toHaveLength(2);
    });

    it('writes an unanswered waiting question at once when the owner shows it', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      await clientSays('Where will the servers be hosted?');
      await tick(700);
      expect(live()).toHaveLength(2);
      session.showSuggestion(state().pending[1]!.id);
      await pump();
      expect(state()).toMatchObject({ lastClientText: 'Where will the servers be hosted?', suggesting: true });
      expect(live()).toHaveLength(3);
    });
  });

  describe('the queue', () => {
    const questions = [
      'How much would the mobile app cost?',
      'Where will the servers be hosted?',
      'Who approves the visit reports?',
      'When can we start the testing phase?',
      'What about the invoice export format?',
      'Can we add single sign on later?',
    ];

    it('keeps questions in order, at most four waiting, and moves the oldest to the history', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      for (const [i, q] of questions.entries()) {
        await clientSays(q);
        await tick(700);
        expect(live()).toHaveLength(i + 2);
        await answer(live()[i + 1], `Answer ${i + 1}`);
      }
      expect(state().pending).toHaveLength(MAX_PENDING);
      expect(state().pending.map((c) => c.suggestions.short)).toEqual(['Answer 3', 'Answer 4', 'Answer 5', 'Answer 6']);
      // Never lost silently: the oldest waiting answer is kept in the history as missed.
      expect(state().history[0]).toMatchObject({ status: 'missed', suggestions: { short: 'Answer 2' } });
      expect(state().suggestions.short).toBe('Yes.');
    });

    it('lets the owner look at a waiting or an earlier answer without losing the one on screen', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      await answer(live()[1], 'Around five thousand.');
      const waiting = state().pending[0]!;

      session.showSuggestion(waiting.id);
      expect(state().suggestions.short).toBe('Around five thousand.');
      expect(state().pending).toHaveLength(0);
      expect(state().history[0]).toMatchObject({ status: 'ready', suggestions: { short: 'Yes.' } });

      session.showSuggestion(state().history[0]!.id);
      expect(state().suggestions.short).toBe('Yes.');
      expect(state().history[0]).toMatchObject({ status: 'ready', suggestions: { short: 'Around five thousand.' } });
    });

    it('keeps only a short history', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      for (let i = 0; i < MAX_HISTORY + 5; i++) {
        session.addSpeech('me', `Yes of course I will explain the part number ${i} right now.`);
        await clientSays(`Question number ${i} about topic${i} and subject${i}: what is the status?`);
        await tick(700);
        await answer(live().at(-1), `Answer ${i}`);
      }
      expect(state().history.length).toBeLessThanOrEqual(MAX_HISTORY);
    });
  });

  describe('pinning', () => {
    it('keeps a pinned answer while newer questions come and go', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes, reuse it.');
      session.pin();
      expect(state().pinned).toMatchObject({ status: 'pinned', suggestions: { short: 'Yes, reuse it.' } });
      expect(state().suggestions).toEqual({});

      // The free screen takes the next question directly.
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      await answer(live()[1], 'Around five thousand.');
      expect(state().suggestions.short).toBe('Around five thousand.');
      expect(state().pending).toHaveLength(0);

      await clientSays('Where will the servers be hosted?');
      await tick(700);
      expect(state().pending).toHaveLength(1);
      expect(state().pinned!.suggestions.short).toBe('Yes, reuse it.');
      expect(state().suggestions.short).toBe('Around five thousand.');
    });

    it('unpinning returns it to the screen, or to the history when the screen is busy', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes, reuse it.');
      session.pin();
      session.unpin();
      expect(state().pinned).toBeNull();
      expect(state().suggestions.short).toBe('Yes, reuse it.');

      session.pin();
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      await answer(live()[1], 'Around five thousand.');
      session.unpin();
      expect(state().suggestions.short).toBe('Around five thousand.');
      expect(state().history[0]).toMatchObject({ status: 'ready', suggestions: { short: 'Yes, reuse it.' } });
    });

    it('a new pin sends the old pinned answer to the history', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'First.');
      session.pin();
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      await answer(live()[1], 'Second.');
      session.pin();
      expect(state().pinned!.suggestions.short).toBe('Second.');
      expect(state().history[0]).toMatchObject({ suggestions: { short: 'First.' } });
    });
  });

  describe('duplicates', () => {
    it('does not answer the same question twice', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      expect(live()).toHaveLength(1);
      expect(state().pending).toHaveLength(0);
    });

    it('does not answer a question that is already waiting, or one that was just dismissed', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      expect(live()).toHaveLength(2);
      session.addSpeech('me', 'Let me check the mobile app cost for you in a second here.');
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      expect(live()).toHaveLength(2);
    });
  });

  describe('when the AI fails', () => {
    it('keeps listening and writing the transcript, and tries again at the next question', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      live()[0]!.reject(new ProviderError('nvidia', 504, 'gateway timeout'));
      await pump();
      expect(state()).toMatchObject({ phase: 'live', suggesting: false, errorKind: 'ai' });
      expect(state().error).toContain('NVIDIA');

      // The meeting goes on: lines are heard, saved, and the next question is answered.
      await clientSays('Sorry, I will ask in a different way. Who approves the visit reports?');
      await clientSays('And one more thing about the schedule.');
      await tick(700);
      expect(state().lineCount).toBe(3);
      // Saved within a few seconds (one write for several lines).
      await tick(SAVE_EVERY_MS);
      expect((await db.listMeetings(client.id))[0]!.transcript).toHaveLength(3);
      expect(live()).toHaveLength(2);
      await answer(live()[1], 'The project owner.');
      expect(state()).toMatchObject({ error: null, errorKind: null });
      expect(state().suggestions.short).toBe('The project owner.');
    });

    it('shows a calm note while the AI recovers', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      live()[0]!.cb.onStatus!({ kind: 'retry', provider: 'nvidia', reason: 'timeout', attempt: 1, waitMs: 400 });
      expect(state().aiNotice).toEqual({ kind: 'info', text: 'NVIDIA is slow. Trying again…' });
      live()[0]!.cb.onStatus!({ kind: 'switch', provider: 'nvidia', to: 'gemini', reason: 'server' });
      expect(state().aiNotice!.text).toBe('NVIDIA did not answer. Switching to Gemini…');
      live()[0]!.cb.onStatus!({ kind: 'recovered', provider: 'gemini' });
      expect(state().aiNotice).toEqual({ kind: 'ok', text: 'Answered by Gemini after a hiccup.' });
      await answer(live()[0], 'Yes.');
      expect(state()).toMatchObject({ phase: 'live', error: null });
    });

    it('a failure in a waiting answer does not touch the one on screen', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      await answer(live()[0], 'Yes.');
      await clientSays('How much would the mobile app cost?');
      await tick(700);
      live()[1]!.reject(new ProviderError('nvidia', 503, 'down'));
      await pump();
      expect(state().suggestions.short).toBe('Yes.');
      expect(state().error).toBeNull();
      expect(state().pending[0]!.error).toContain('NVIDIA');
    });
  });

  describe('ending a meeting', () => {
    it('saves the transcript at once and writes the notes in the background', async () => {
      await clientSays('We need the first version by Friday.');
      const finished = await session.endNow();
      expect(finished.endedAt).not.toBeNull();
      expect(state()).toMatchObject({ phase: 'ended', summarising: true });
      expect((await db.listMeetings(client.id))[0]).toMatchObject({ summary: null });
      expect(await db.unfinishedMeetings()).toEqual([]);

      const notes = calls.find((c) => c.job === 'summary')!;
      notes.cb.onDelta('Summary\nWe agreed Friday.\n\n=== PHRASES ===\n- I will send it.');
      notes.resolve();
      await pump();
      expect(state()).toMatchObject({ summarising: false });
      expect((await db.listMeetings(client.id))[0]!.summary).toContain('We agreed Friday.');
    });

    it('keeps the meeting when the notes cannot be written, and says so', async () => {
      await clientSays('We need the first version by Friday.');
      await session.endNow();
      await pump();
      calls.find((c) => c.job === 'summary')!.reject(new ProviderError('nvidia', 504, 'gateway timeout'));
      await pump();
      expect(state()).toMatchObject({ phase: 'ended', summarising: false, errorKind: 'ai' });
      expect(state().error).toContain('The meeting is saved');
      expect((await db.listMeetings(client.id))[0]!.transcript).toHaveLength(1);
    });

    it('stops everything that was running', async () => {
      await clientSays('Can we reuse the visit module for the holiday porter?');
      await tick(700);
      const request = live()[0]!;
      await session.endNow();
      expect(request.req.signal!.aborted).toBe(true);
      await clientSays('Can we also reuse the report module for the porter?');
      await tick(5000);
      expect(live()).toHaveLength(1);
    });
  });
});
