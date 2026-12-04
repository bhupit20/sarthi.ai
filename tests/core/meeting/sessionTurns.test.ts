import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobRequest, RunCallbacks } from '../../../src/core/ai/run';
import { MeetingSession, type SessionDeps } from '../../../src/core/meeting/session';
import { DEFAULT_SETTINGS } from '../../../src/core/shared/defaults';
import type { Client, Job, Settings } from '../../../src/core/shared/types';
import { newId, openDb } from '../../../src/core/storage/db';

interface Call {
  job: Job;
  req: JobRequest;
  cb: RunCallbacks;
  resolve(): void;
}

const REPLIES = 'SHORT: Sure.\nDETAILED: Sure, here is how.\nSAFE: Let me check.';
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

/** Checkpoint 2: who a turn is for, SKIP from the model, follow-up threads, the owner starting to speak, meeting mode. */
describe('MeetingSession turn handling', () => {
  let calls: Call[];
  let session: MeetingSession;
  let settings: Settings;

  const start = async (patch: Partial<Settings> = {}) => {
    const db = await openDb(`turns-${newId()}`);
    const client: Client = { id: newId(), name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 };
    await db.saveClient(client);
    settings = { ...DEFAULT_SETTINGS, myMeetName: 'Allen Smith', ...patch };
    calls = [];
    const run = ((job: Job, req: JobRequest, _s: Settings, cb: RunCallbacks) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ job, req, cb, resolve });
        req.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
      })) as SessionDeps['run'];
    session = new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run, now: () => Date.now() });
    await session.start(client.id, '');
  };
  /** Speak, then wait long enough for any reply to be asked for. */
  const say = async (who: 'client' | 'me', text: string, wait = 8000) => {
    session.addSpeech(who, text);
    vi.advanceTimersByTime(wait);
    await flush();
  };
  const answer = async (call: Call, text = REPLIES) => {
    call.cb.onDelta(text);
    call.resolve();
    await flush();
  };
  const live = () => calls.filter((c) => c.job === 'live');

  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('skips a remark to a colleague by name, says why, and answers it on request', async () => {
    await start();
    await say('client', 'Rahul, can you send the sheet to Priya after this call?');
    expect(live()).toHaveLength(0);
    expect(session.getState()).toMatchObject({ skipped: 'Rahul, can you send the sheet to Priya after this call?', skippedWhy: 'talking to Rahul' });

    session.answerSkipped();
    await flush();
    expect(live()).toHaveLength(1);
    expect(live()[0]!.req.user).not.toContain('SKIP:');
    expect(session.getState()).toMatchObject({ skipped: null, lastClientText: 'Rahul, can you send the sheet to Priya after this call?' });
  });

  it('asks clear questions without SKIP and lets the model decline unsure turns', async () => {
    await start();
    await say('client', 'When can you deliver the first version?');
    expect(live()[0]!.req.user).not.toContain('SKIP:');
    await answer(live()[0]!);
    session.markUsed();
    await say('me', 'The first version can be ready in three weeks.');

    await say('client', 'We also went through the catalogue with the marketing people last week.');
    const unsure = live()[1]!;
    expect(unsure.req.user).toContain('SKIP:');
    unsure.cb.onDelta('SKIP: talking to a colleague');
    // Nothing that looks like a reply reaches the screen meanwhile.
    expect(session.getState().suggestions).toEqual({});
    unsure.resolve();
    await flush();
    expect(session.getState()).toMatchObject({
      skipped: 'We also went through the catalogue with the marketing people last week.',
      skippedWhy: 'talking to a colleague',
      suggesting: false,
      currentId: null,
    });
    expect(session.getState().history.map((c) => c.question)).not.toContain('We also went through the catalogue with the marketing people last week.');
  });

  it('shows normal replies to an unsure turn as usual', async () => {
    await start();
    await say('client', 'We also went through the catalogue with the marketing people last week.');
    await answer(live()[0]!);
    expect(session.getState()).toMatchObject({ suggestions: { short: 'Sure.' }, skipped: null });
  });

  it('answers a clear waiting question at once when the owner starts speaking', async () => {
    await start();
    session.addSpeech('client', 'How long would the migration take, roughly, if we');
    vi.advanceTimersByTime(200);
    await flush();
    expect(live()).toHaveLength(0);
    await say('me', 'Good question, it depends on the number of products.', 0);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.req.user).toContain('How long would the migration take');
  });

  it('drops an unsure waiting turn to the Skipped line when the owner answers it', async () => {
    await start();
    session.addSpeech('client', 'We also went through the catalogue with the marketing people last');
    vi.advanceTimersByTime(200);
    await flush();
    await say('me', 'Right, that sounds good to me, thanks for checking with them.', 10_000);
    expect(live()).toHaveLength(0);
    expect(session.getState()).toMatchObject({ skippedWhy: 'you answered it yourself' });
    expect(session.getState().skipped).toContain('We also went through the catalogue');
  });

  it('leaves a remark to a colleague out of the question that follows it', async () => {
    await start();
    await say('client', 'Amit, please send him the export file after the call.');
    await say('client', 'We are worried the new theme will be slow on phones.');
    expect(live()).toHaveLength(1);
    expect(session.getState().lastClientText).toBe('We are worried the new theme will be slow on phones.');
  });

  it('sends the answer on screen with a follow-up to it', async () => {
    await start();
    await say('client', 'How long would the desktop store take?');
    await answer(live()[0]!, 'SHORT: About three weeks.\nDETAILED: Three weeks.\nSAFE: Let me check.');
    await say('me', 'About three weeks for desktop.');
    await say('client', 'And for mobile?');
    const follow = live().at(-1)!;
    expect(follow.req.user).toContain('This follows up the earlier question "How long would the desktop store take?"');
    expect(follow.req.user).toContain('The reply I was shown: "About three weeks."');
    expect(follow.req.user).toContain('What I have said since: "About three weeks for desktop."');
  });

  describe('in group mode', () => {
    it('skips plain statements and asks with SKIP allowed for questions without "you"', async () => {
      await start({ meetingMode: 'group' });
      await say('client', 'We also went through the catalogue with the marketing people last week.');
      expect(live()).toHaveLength(0);
      expect(session.getState().skippedWhy).toBe('general conversation');
      await say('client', 'How long will the migration take?');
      expect(live()).toHaveLength(1);
      expect(live()[0]!.req.user).toContain('SKIP:');
    });

    it('answers questions that name the owner without SKIP', async () => {
      await start({ meetingMode: 'group' });
      await say('client', 'Allen, how long will the migration take?');
      expect(live()).toHaveLength(1);
      expect(live()[0]!.req.user).not.toContain('SKIP:');
    });
  });
});
