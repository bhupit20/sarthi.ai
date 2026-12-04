import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoApiKeyError, ProviderError } from '../../../src/core/ai/providers';
import type { JobRequest, RunCallbacks } from '../../../src/core/ai/run';
import { MeetingSession, SAVE_EVERY_MS, draftFollowUp, errorMessage, type SessionDeps } from '../../../src/core/meeting/session';
import { DEFAULT_SETTINGS } from '../../../src/core/shared/defaults';
import type { PreparedAnswer } from '../../../src/core/meeting/prepared';
import type { Client, Job, Settings } from '../../../src/core/shared/types';
import { newId, openDb, type Db } from '../../../src/core/storage/db';
import { planIndex } from '../../../src/core/project/indexer';

interface Call {
  job: Job;
  req: JobRequest;
  cb: RunCallbacks;
  resolve(): void;
  reject(e: unknown): void;
}

function fakeRun() {
  const calls: Call[] = [];
  const run = ((job: Job, req: JobRequest, _s: Settings, cb: RunCallbacks) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ job, req, cb, resolve, reject });
      req.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
    })) as SessionDeps['run'];
  return { run, calls };
}

/** Let IndexedDB and promise chains finish (setImmediate stays real). */
const settle = async () => {
  // The session waits a moment for the client to finish a thought before it asks for replies.
  vi.advanceTimersByTime(3000);
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

describe('MeetingSession', () => {
  let db: Db;
  let client: Client;
  let calls: Call[];
  let session: MeetingSession;
  let settings: Settings;
  let prepared: PreparedAnswer[];

  /** The client's voice from the call audio, or the owner's microphone ("You"). */
  const say = async (_blockId: string, speaker: string, text: string) => {
    session.addSpeech(speaker === 'You' ? 'me' : 'client', text);
    await settle();
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    db = await openDb(`session-${newId()}`);
    client = { id: newId(), name: 'Acme Co', notes: 'Redesign project.', importedNotes: '', meetCodes: [], createdAt: 1 };
    await db.saveClient(client);
    settings = { ...DEFAULT_SETTINGS, myMeetName: 'Bhupinder Singh' };
    prepared = [{ id: 'p', keywords: 'price, cost', answer: 'A standard store is $900.' }];
    const fake = fakeRun();
    calls = fake.calls;
    session = new MeetingSession({
      db,
      getSettings: async () => settings,
      getProfile: async () => ({ text: 'I build Shopify stores.' }),
      getPrepared: async () => prepared,
      run: fake.run,
      now: () => Date.now(),
    });
    await session.start(client.id, 'abc-defg-hij');
  });
  afterEach(() => vi.useRealTimers());

  it('starts live and remembers which client this Meet link belongs to', async () => {
    expect(session.getState().phase).toBe('live');
    expect((await db.findClientByMeetCode('abc-defg-hij'))?.id).toBe(client.id);
  });

  it('asks for replies when the client finishes a sentence and streams them into the state', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.job).toBe('live');
    expect(calls[0]!.req.system).toContain('Acme Co');
    expect(calls[0]!.req.system).toContain('I build Shopify stores.');
    expect(calls[0]!.req.user).toContain('When can you deliver the first version?');
    expect(session.getState()).toMatchObject({ lastClientText: 'When can you deliver the first version?', suggesting: true });

    calls[0]!.cb.onProvider('claude');
    calls[0]!.cb.onDelta('SHORT: By Fri');
    expect(session.getState().suggestions).toEqual({ short: 'By Fri' });
    calls[0]!.cb.onDelta('day.\nDETAILED: We can deliver by Friday.\nSAFE: Let me check.');
    calls[0]!.resolve();
    await settle();
    expect(session.getState()).toMatchObject({
      suggestions: { short: 'By Friday.', detailed: 'We can deliver by Friday.', safe: 'Let me check.' },
      suggesting: false,
      provider: 'claude',
      error: null,
    });
  });

  describe('with documents', () => {
    const addDoc = async (name: string, clientId: string, text: string) => {
      const id = newId();
      await db.saveDocument(
        { id, name, kind: 'text', clientId, addedAt: 1, chars: text.length, passages: 1 },
        [{ id: newId(), docId: id, clientId, docName: name, index: 0, text }],
      );
    };
    const fresh = async () => {
      const fake = fakeRun();
      const s = new MeetingSession({
        db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run: fake.run, now: () => Date.now(),
      });
      await s.start(client.id, '');
      return { s, calls: fake.calls };
    };

    it('sends the passages that fit the question and names their documents', async () => {
      await addDoc('Pricing.pdf', '', 'A custom Shopify theme costs $2,500, paid 50% upfront.');
      await addDoc('Process.docx', client.id, 'Revisions: two rounds are included after the first version.');
      const { s, calls: c } = await fresh();
      s.addSpeech('client', 'How much would a custom theme cost us?');
      await settle();
      expect(c[0]!.req.user).toContain('From my documents');
      expect(c[0]!.req.user).toContain('[1] From "Pricing.pdf":\nA custom Shopify theme costs $2,500');
      expect(c[0]!.req.user).not.toContain('Revisions');
      expect(s.getState().sources).toEqual(['Pricing.pdf']);
    });

    it('never uses another client\'s documents', async () => {
      await addDoc('Other client brief.docx', 'someone-else', 'Their custom theme budget is $10,000.');
      const { s, calls: c } = await fresh();
      s.addSpeech('client', 'What is the budget for the custom theme?');
      await settle();
      expect(c[0]!.req.user).not.toContain('$10,000');
      expect(c[0]!.req.user).not.toContain('From my documents');
      expect(s.getState().sources).toEqual([]);
    });
  });

  it('times the first reply from when the client stopped talking, including the wait for the end of the thought', async () => {
    const spokeAt = Date.now();
    session.addSpeech('client', 'When can you deliver the first version?', spokeAt);
    // A clear question is answered after a short wait (700 ms in the balanced setting).
    vi.advanceTimersByTime(700);
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    expect(session.getState().replyMs).toBeNull();
    vi.advanceTimersByTime(1500);
    calls[0]!.cb.onDelta('SHORT: By Friday.');
    expect(session.getState().replyMs).toBe(2200);
    vi.advanceTimersByTime(800);
    calls[0]!.cb.onDelta('\nDETAILED: We can deliver by Friday.');
    expect(session.getState().replyMs).toBe(2200);
  });

  it('keeps writing the first answer when the client speaks again, and queues the new question', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    const firstSignal = calls[0]!.req.signal!;
    await say('b2', 'Sarah', 'Actually what is the total price?');
    // An answer with no words yet is not thrown away: a slow provider may be seconds from its first token.
    expect(firstSignal.aborted).toBe(false);
    expect(calls).toHaveLength(2);
    expect(session.getState().pending.map((c) => c.question)).toEqual(['Actually what is the total price?']);
    calls[0]!.cb.onDelta('SHORT: first answer');
    expect(session.getState().suggestions).toEqual({ short: 'first answer' });
    calls[1]!.cb.onDelta('SHORT: second answer');
    expect(session.getState().pending[0]!.suggestions).toEqual({ short: 'second answer' });
    await settle();
    expect(session.getState().error).toBeNull();
  });

  it('saves the meeting as a draft within a few seconds of the first line, before the meeting ends', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    await settle();
    const drafts = await db.unfinishedMeetings();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ clientId: client.id, endedAt: null });
    expect(drafts[0]!.transcript.map((l) => l.text)).toEqual(['When can you deliver the first version?']);
  });

  it('explains a missing API key and keeps working for the next sentence', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    calls[0]!.reject(new NoApiKeyError());
    await settle();
    expect(session.getState()).toMatchObject({ error: 'Add an API key in Settings to get suggestions.', suggesting: false });
    await say('b2', 'Sarah', 'And what is the total price?');
    expect(calls).toHaveLength(2);
    expect(session.getState().error).toBeNull();
  });

  it('Suggest now asks again for the last thing the client said', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    calls[0]!.resolve();
    session.suggestNow();
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.req.user).toContain('When can you deliver the first version?');
  });

  it('turns a rough typed note into a sentence', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    const done = session.quickType('delivery friday, 2 revisions free');
    await settle();
    const call = calls[1]!;
    expect(call.job).toBe('live');
    expect(call.req.user).toContain('delivery friday, 2 revisions free');
    expect(session.getState().quickType).toMatchObject({ rough: 'delivery friday, 2 revisions free', busy: true });
    call.cb.onDelta('We can deliver by Friday, ');
    call.cb.onDelta('with two free revisions.');
    call.resolve();
    await done;
    expect(session.getState().quickType).toEqual({
      rough: 'delivery friday, 2 revisions free', result: 'We can deliver by Friday, with two free revisions.', busy: false,
    });
    // Quick-type does not cancel the reply suggestions.
    expect(calls[0]!.req.signal!.aborted).toBe(false);
  });

  it('ends by saving the transcript and a summary', async () => {
    await say('b1', 'Sarah', 'We need the first version by Friday.');
    session.addSpeech('me', 'Okay');
    const ending = session.end();
    await settle();
    // The meeting is already saved and ended while its notes are being written.
    expect(session.getState()).toMatchObject({ phase: 'ended', summarising: true });
    const summaryCall = calls.find((c) => c.job === 'summary')!;
    expect(summaryCall.req.user).toContain('Client: We need the first version by Friday.');
    expect(summaryCall.req.user).toContain('Me: Okay');
    summaryCall.cb.onDelta('Decided\n- First version by Friday\n\n=== PHRASES ===\n- I\'ll send it by Friday.\n- Does that work for you?');
    summaryCall.resolve();
    const meeting = await ending;
    expect(meeting.endedAt).not.toBeNull();
    expect(meeting.summary).toBe('Decided\n- First version by Friday');
    expect(meeting.practice).toEqual(["I'll send it by Friday.", 'Does that work for you?']);
    expect(session.getState()).toMatchObject({ phase: 'ended', summarising: false });
    expect(await db.unfinishedMeetings()).toEqual([]);
    expect((await db.listMeetings(client.id))[0]).toMatchObject({ summary: 'Decided\n- First version by Friday' });
  });

  it('stores promises and facts from the summary as proposals to review', async () => {
    await say('b1', 'Sarah', 'Our budget is $5,000 and I will send the logo tomorrow.');
    const ending = session.end();
    await settle();
    const summaryCall = calls.find((c) => c.job === 'summary')!;
    expect(summaryCall.req.system).toContain('=== REVIEW ===');
    summaryCall.cb.onDelta('Decided\n- None\n\n=== REVIEW ===\nME | Send the homepage mockup | Friday\nCLIENT | Send the logo | tomorrow\nFACT | budget | $5,000\n\n=== PHRASES ===\n- Sure.');
    summaryCall.resolve();
    const meeting = await ending;
    expect(meeting.summary).toBe('Decided\n- None');
    const review = await db.listReview(client.id);
    expect(review.map((r) => [r.kind, r.status, r.meetingId === meeting.id])).toEqual([
      ['commitment', 'proposed', true],
      ['commitment', 'proposed', true],
      ['fact', 'proposed', true],
    ]);
    expect((await db.getClient(client.id))!.profile).toBeUndefined();
  });

  it('uses confirmed commitments and project facts in replies, never unreviewed proposals', async () => {
    await db.saveClient({ ...client, profile: { budget: '$5,000', stack: 'Shopify Plus' } });
    const base = { clientId: client.id, meetingId: 'old', createdAt: 1, kind: 'commitment' as const, owner: 'me' as const, due: 'Friday' };
    await db.saveReviewItem({ ...base, id: 'c1', text: 'Send the homepage mockup', status: 'confirmed' });
    await db.saveReviewItem({ ...base, id: 'c2', text: 'Give a 20% discount', status: 'proposed' });
    await db.saveReviewItem({ ...base, id: 'c3', text: 'Set up the domain', status: 'done' });
    const fake = fakeRun();
    const s2 = new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run: fake.run, now: () => Date.now() });
    await s2.start(client.id, '');
    s2.addSpeech('client', 'When will we see the homepage?');
    await settle();
    const system = fake.calls[0]!.req.system;
    expect(system).toContain('## Project facts\n- Tech stack: Shopify Plus\n- Budget: $5,000');
    expect(system).toContain('- I will: Send the homepage mockup (by Friday)');
    expect(system).not.toContain('20% discount');
    expect(system).not.toContain('Set up the domain');
  });

  it('adds the Hindi meaning when switched on, and keeps it through a rewrite', async () => {
    await say('b1', 'Sarah', 'When can you start the project?');
    calls[0]!.cb.onDelta('SHORT: Monday.\nDETAILED: We can start Monday.\nSAFE: Let me check.');
    calls[0]!.resolve();
    await settle();
    session.setHindi(true);
    await settle();
    expect(calls[1]!.req.user).toContain('"HINDI:"');
    calls[1]!.cb.onDelta('SHORT: Monday.\nDETAILED: We can start Monday.\nSAFE: Let me check.\nHINDI: आप कब शुरू करेंगे?');
    calls[1]!.resolve();
    await settle();
    expect(session.getState().suggestions.hindi).toBe('आप कब शुरू करेंगे?');
    session.refine('shorter');
    await settle();
    expect(calls[2]!.req.user).not.toContain('"HINDI:"');
    calls[2]!.cb.onDelta('SHORT: Monday.\nDETAILED: Monday works.\nSAFE: I will check.');
    expect(session.getState().suggestions.hindi).toBe('आप कब शुरू करेंगे?');
  });

  it('asks about a screenshot with the screen job and keeps no picture', async () => {
    await say('b1', 'Sarah', 'Can you see the checkout error?');
    void session.askScreen('data:image/jpeg;base64,QUJD', 'What is this error?');
    await settle();
    const call = calls.find((c) => c.job === 'screen')!;
    expect(call.req.images).toEqual(['data:image/jpeg;base64,QUJD']);
    expect(call.req.user).toContain('My question: What is this error?');
    expect(call.req.system).toContain('Acme Co');
    call.cb.onDelta('A 404 on checkout.\nSAY: I see it, I will fix it today.');
    call.resolve();
    await settle();
    expect(session.getState().screen).toEqual({ question: 'What is this error?', answer: 'A 404 on checkout.', say: 'I see it, I will fix it today.', busy: false });
    expect(JSON.stringify(session.getState())).not.toContain('QUJD');
    session.dismissScreen();
    expect(session.getState().screen).toBeNull();
  });

  it('drafts a follow-up email on request, streams it and keeps it with the meeting', async () => {
    await say('b1', 'Sarah', 'Please send the mockup by Friday.');
    const ending = session.end();
    await settle();
    calls.find((c) => c.job === 'summary')!.cb.onDelta('Summary\nWe agreed on a mockup.');
    calls.find((c) => c.job === 'summary')!.resolve();
    const meeting = await ending;
    const drafts: string[] = [];
    const drafting = draftFollowUp(session['deps'] as SessionDeps, meeting, (d) => drafts.push(d.subject));
    await settle();
    const call = calls.filter((c) => c.job === 'summary')[1]!;
    expect(call.req.system).toContain('follow-up email');
    expect(call.req.user).toContain('We agreed on a mockup.');
    call.cb.onDelta('Subject: Mockup by Friday\n\nHi Sarah,\nThanks for today.');
    call.resolve();
    const saved = await drafting;
    expect(drafts.at(-1)).toBe('Mockup by Friday');
    expect(saved.followUp).toEqual({ subject: 'Mockup by Friday', body: 'Hi Sarah,\nThanks for today.' });
    expect((await db.listMeetings(client.id))[0]!.followUp).toEqual(saved.followUp);
  });

  it('still finishes and keeps the transcript when the summary fails', async () => {
    await say('b1', 'Sarah', 'We need the first version by Friday.');
    const ending = session.end();
    await settle();
    calls.find((c) => c.job === 'summary')!.reject(new ProviderError('claude', 500, 'down'));
    const meeting = await ending;
    expect(meeting.summary).toBeNull();
    expect(meeting.endedAt).not.toBeNull();
    expect(session.getState()).toMatchObject({ phase: 'ended' });
    expect(session.getState().error).toContain('summary');
    expect((await db.listMeetings(client.id))[0]!.transcript).toHaveLength(1);
  });

  it('does not ask the AI to summarise a meeting where nothing was said', async () => {
    const meeting = await session.end();
    expect(calls).toHaveLength(0);
    expect(meeting).toMatchObject({ summary: null, transcript: [] });
  });

  it('ignores speech after the meeting has ended', async () => {
    await session.end();
    await say('b9', 'Sarah', 'One more thing about the project');
    expect(calls).toHaveLength(0);
  });

  it('does not ask for replies to small talk, and says so', async () => {
    await say('b1', 'Sarah', 'Okay that works for me');
    expect(calls).toHaveLength(0);
    expect(session.getState()).toMatchObject({ skipped: 'Okay that works for me', lineCount: 1, suggesting: false });
  });

  it('keeps the replies on screen when small talk follows a question', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    calls[0]!.cb.onDelta('SHORT: By Friday.');
    calls[0]!.resolve();
    await say('b2', 'Sarah', 'No rush, take your time');
    expect(calls).toHaveLength(1);
    expect(session.getState()).toMatchObject({
      lastClientText: 'When can you deliver the first version?',
      suggestions: { short: 'By Friday.' },
      skipped: 'No rush, take your time',
    });
  });

  it('Suggest now answers small talk that was skipped', async () => {
    await say('b1', 'Sarah', 'Okay that works for me');
    session.suggestNow();
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.req.user.trimEnd().endsWith('Okay that works for me')).toBe(true);
    expect(session.getState()).toMatchObject({ lastClientText: 'Okay that works for me', skipped: null });
  });

  it('replies to everything when the owner chose that', async () => {
    settings = { ...settings, replyTo: 'everything' };
    await session.start(client.id, 'abc-defg-hij');
    await say('b1', 'Sarah', 'Okay that works for me');
    expect(calls).toHaveLength(1);
  });

  it('shows my prepared answer at once when the client uses its words, and still asks the AI', async () => {
    await say('b1', 'Sarah', 'So the cost is fine then');
    expect(session.getState().prepared).toMatchObject({ id: 'p', answer: 'A standard store is $900.' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.req.system).toContain('A standard store is $900.');
  });

  it('does not give the prepared answer to a next question about something else', async () => {
    await say('b1', 'Sarah', 'What is the total price?');
    expect(session.getState().prepared?.id).toBe('p');
    await say('b2', 'Sarah', 'And when can you start?');
    // The first question keeps its prepared answer; the waiting one has none.
    expect(session.getState().prepared?.id).toBe('p');
    expect(session.getState().pending[0]!.prepared).toBeNull();
  });

  it('records the owner\'s own speech without asking for replies', async () => {
    await say('m1', 'You', 'I will send the design tomorrow');
    expect(calls).toHaveLength(0);
    expect(session.getState().transcript).toMatchObject([{ speaker: 'Me', own: true }]);
  });

  it('labels call audio as the client', async () => {
    await say('c1', 'Sarah', 'When can you deliver the first version?');
    expect(session.getState().transcript).toMatchObject([{ speaker: 'Client', own: false }]);
  });

  it('drops microphone lines that only repeat the call playing through the speakers', async () => {
    await say('c1', 'Sarah', 'When can you deliver the first version of the store?');
    await say('m1', 'You', 'when can you deliver the first version of the store');
    await say('m2', 'You', 'I can deliver it by Friday');
    expect(session.getState().transcript.map((l) => l.text)).toEqual([
      'When can you deliver the first version of the store?',
      'I can deliver it by Friday',
    ]);
  });

  it('reports whether it is listening', () => {
    session.setListening(true);
    expect(session.getState().listening).toBe(true);
    session.setListening(false);
    expect(session.getState().listening).toBe(false);
  });

  it('Suggest now explains when nothing has been heard from the call yet', async () => {
    session.suggestNow();
    await settle();
    expect(calls).toHaveLength(0);
    expect(session.getState().error).toMatch(/Nothing heard from the call yet/);
  });

  it('continues an unfinished meeting with its earlier lines', async () => {
    await say('c1', 'Sarah', 'We need the first version by Friday.');
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    await settle();
    const [draft] = await db.unfinishedMeetings();
    const second = new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run: (async () => {}) as SessionDeps['run'], now: () => Date.now() });
    await second.resume(draft!);
    expect(second.getState()).toMatchObject({ phase: 'live', lineCount: 1 });
    second.addSpeech('client', 'And the price is important too');
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    await settle();
    expect((await db.unfinishedMeetings())[0]!.transcript).toHaveLength(2);
  });

  it('writes many lines as one save, and saves everything at once when the meeting ends', async () => {
    const puts = vi.spyOn(db, 'saveMeeting');
    puts.mockClear();
    session.addSpeech('client', 'We looked at the store.');
    session.addSpeech('me', 'Okay, good.');
    session.addSpeech('client', 'The colours are fine.');
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    expect(puts).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SAVE_EVERY_MS);
    await settle();
    expect(puts).toHaveBeenCalledTimes(1);
    session.addSpeech('client', 'One last thing before we stop.');
    const ended = await session.endNow();
    expect(ended.transcript).toHaveLength(4);
    const saved = (await db.listMeetings(client.id))[0]!;
    expect(saved.transcript).toHaveLength(4);
    expect(saved.endedAt).not.toBeNull();
  });

  it('answers a second thought as its own waiting question once the first is being written', async () => {
    await say('b1', 'Sarah', 'We need the store redesigned.');
    await say('b2', 'Sarah', 'Can you also do the mobile version?');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.req.signal!.aborted).toBe(false);
    expect(session.getState().lastClientText).toBe('We need the store redesigned.');
    expect(session.getState().pending.map((c) => c.question)).toEqual(['Can you also do the mobile version?']);
    // The earlier line is still context for the waiting answer.
    expect(calls[1]!.req.user).toContain('We need the store redesigned.');
  });

  it('starts a fresh turn after I answer', async () => {
    await say('b1', 'Sarah', 'What is the total price?');
    await say('m1', 'You', 'It is nine hundred dollars for the full store.');
    await say('b2', 'Sarah', 'And when can you start?');
    // The first answer is still being written, so the follow-up waits as its own question.
    expect(session.getState().pending[0]!.question).toBe('And when can you start?');
    // The earlier question is kept as context for the follow-up.
    expect(calls[1]!.req.user).toContain('What is the total price?');
  });

  it('lists several questions for the AI and shows what it noticed', async () => {
    await say('b1', 'Sarah', 'What would it cost? And how long would it take?');
    expect(calls[0]!.req.user).toContain('1. What would it cost?');
    expect(calls[0]!.req.user).toContain('2. And how long would it take?');
    expect(session.getState().intent).toEqual(['2 questions']);
  });

  it('flags a concern so the reply acknowledges it', async () => {
    await say('b1', 'Sarah', "Honestly that's more than we budgeted, it seems expensive.");
    expect(session.getState().intent).toContain('Concern');
    expect(calls[0]!.req.user).toMatch(/concern or objection/);
  });

  it('does not ask for replies to call housekeeping', async () => {
    await say('b1', 'Sarah', 'Let me share my screen.');
    expect(calls).toHaveLength(0);
    expect(session.getState().skipped).toBe('Let me share my screen.');
  });

  it('Suggest now answers the latest client turn after I already replied', async () => {
    await say('b1', 'Sarah', 'Can you start on Monday?');
    calls[0]!.resolve();
    await say('m1', 'You', 'Yes, Monday works for me.');
    session.suggestNow();
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.req.user.trimEnd().endsWith('Can you start on Monday?')).toBe(true);
  });

  it('rewrites the replies on screen, keeping them until the new ones arrive', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    calls[0]!.cb.onDelta('SHORT: By Friday.\nDETAILED: I can deliver by Friday.\nSAFE: Let me check.');
    calls[0]!.resolve();
    await settle();

    session.refine('shorter');
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.req.user).toContain('My current replies are:\nSHORT: By Friday.');
    expect(calls[1]!.req.user).toMatch(/Make each reply shorter/);
    expect(calls[1]!.req.user.trimEnd().endsWith('When can you deliver the first version?')).toBe(true);
    expect(session.getState()).toMatchObject({ refining: 'shorter', suggesting: true, suggestions: { short: 'By Friday.' } });

    calls[1]!.cb.onDelta('SHORT: Fri');
    expect(session.getState().suggestions).toEqual({ short: 'Fri' });
    calls[1]!.resolve();
    await settle();
    expect(session.getState()).toMatchObject({ refining: null, suggesting: false });
  });

  it('keeps the old replies when a rewrite fails', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    calls[0]!.cb.onDelta('SHORT: By Friday.');
    calls[0]!.resolve();
    await settle();
    session.refine('professional');
    await settle();
    calls[1]!.reject(new ProviderError('claude', 500, 'down'));
    await settle();
    expect(session.getState()).toMatchObject({ suggestions: { short: 'By Friday.' }, refining: null, suggesting: false });
    expect(session.getState().error).toContain('down');
  });

  it('rewriting with nothing on screen simply asks for replies', async () => {
    await say('b1', 'Sarah', 'Okay that works for me');
    session.refine('natural');
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.req.user).not.toContain('My current replies');
  });

  it('a new client question supersedes a rewrite in progress', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    calls[0]!.cb.onDelta('SHORT: By Friday.');
    calls[0]!.resolve();
    await settle();
    session.refine('detailed');
    await settle();
    await say('m1', 'You', 'I can deliver it by Friday afternoon.');
    // The answer has been on screen long enough to read; a newer question may now take its place.
    vi.advanceTimersByTime(12_000);
    await say('b2', 'Sarah', 'Great. What about hosting?');
    // The answer on screen (and its rewrite) stays until I mark it used; the new question waits.
    expect(calls[1]!.req.signal!.aborted).toBe(false);
    expect(session.getState()).toMatchObject({ lastClientText: 'When can you deliver the first version?', refining: 'detailed' });
    expect(session.getState().pending.map((c) => c.question)).toEqual(['Great. What about hosting?']);
    session.markUsed();
    await settle();
    expect(session.getState().lastClientText).toBe('Great. What about hosting?');
  });

  it('writes replies in my default style and follows my own rules', async () => {
    settings = { ...settings, replyStyle: 'business', customInstructions: '- Never commit to pricing without approval.' };
    await session.start(client.id, '');
    await say('b1', 'Sarah', 'What is the total price?');
    expect(session.getState().style).toBe('business');
    expect(calls[0]!.req.system).toContain('Business expert');
    expect(calls[0]!.req.system).toContain('- Never commit to pricing without approval.');
  });

  it('switching style during the call writes the replies on screen again in that style', async () => {
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    calls[0]!.cb.onDelta('SHORT: By Friday.');
    calls[0]!.resolve();
    await settle();
    session.setStyle('safe');
    await settle();
    expect(session.getState().style).toBe('safe');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.req.system).toContain('Safe: all three replies stay careful');
    expect(calls[1]!.req.user.trimEnd().endsWith('When can you deliver the first version?')).toBe(true);
    // Quick-type uses the new style too.
    void session.quickType('friday ok');
    await settle();
    expect(calls[2]!.req.system).toContain('Safe: all three replies stay careful');
  });

  it('switching style before anything was said only changes later replies', async () => {
    session.setStyle('short');
    await settle();
    expect(calls).toHaveLength(0);
    await say('b1', 'Sarah', 'When can you start?');
    expect(calls[0]!.req.system).toContain('Short answers');
  });

  it('does not take its own read-aloud voice for the client or the owner', async () => {
    const reply = 'Sure, I can deliver the first version by Friday next week.';
    session.speaking(reply, Date.now());
    // The voice comes back through the call audio and the microphone.
    await say('b1', 'Client', 'I can deliver the first version by Friday');
    await say('b2', 'You', 'by Friday next week');
    expect(session.getState().transcript).toHaveLength(0);
    // Real speech during the voice still counts.
    await say('b3', 'Client', 'Great, and what about the mobile app?');
    expect(session.getState().transcript.map((l) => l.text)).toEqual(['Great, and what about the mobile app?']);
  });

  it('listens normally again a few seconds after the voice stops', async () => {
    const reply = 'The first version will be ready by Friday.';
    session.speaking(reply, Date.now());
    session.speaking(null, Date.now());
    await say('b1', 'Client', 'ready by Friday');
    expect(session.getState().transcript).toHaveLength(0);
    vi.advanceTimersByTime(5000);
    session.addSpeech('client', 'ready by Friday', Date.now());
    await settle();
    expect(session.getState().transcript.map((l) => l.text)).toEqual(['ready by Friday']);
  });

  it('turns a spoken instruction into a new answer and keeps the replies as they were', async () => {
    await say('b1', 'Client', 'Can you add visit tracking to the app?');
    calls[0]!.cb.onDelta('SHORT: Yes.\nDETAILED: Yes, we can add visit tracking.\nSAFE: Let me check.');
    calls[0]!.resolve();
    await settle();
    const replies = session.getState().suggestions;

    session.voiceStart('refine', 'detailed');
    expect(session.getState().voice).toMatchObject({ phase: 'recording', original: 'Yes, we can add visit tracking.' });
    session.voicePartial('Is answer ko');
    expect(session.getState().voice!.heard).toBe('Is answer ko');
    session.voiceTranscribing();
    session.voiceLanguage('Hinglish');
    session.voiceHeard('Is answer ko thoda technical banao aur pehle Visit module check karenge');
    await settle();
    const ask = calls[1]!;
    expect(ask.job).toBe('live');
    expect(ask.req.user).toContain('Yes, we can add visit tracking.');
    expect(ask.req.user).toContain('(in Hinglish)');
    expect(ask.req.user).toContain('Can you add visit tracking to the app?');
    ask.cb.onDelta('INSTRUCTION: Make it technical.\nANSWER: We should first review the existing Visit');
    expect(session.getState().voice).toMatchObject({ phase: 'thinking', instruction: 'Make it technical.' });
    ask.cb.onDelta(' module.');
    ask.resolve();
    await settle();
    expect(session.getState().voice).toMatchObject({ phase: 'done', answer: 'We should first review the existing Visit module.' });
    expect(session.getState().suggestions).toEqual(replies);
    expect(session.getState().transcript).toHaveLength(1);
  });

  it('says so when no words were caught, and can retry or cancel', async () => {
    session.voiceStart('translate', 'short');
    session.voiceHeard('   ');
    expect(session.getState().voice).toMatchObject({ phase: 'error', error: expect.stringContaining('did not catch any words') });
    session.voiceRetry();
    expect(calls).toHaveLength(0);

    session.voiceStart('translate', 'short');
    session.voiceHeard('haan Friday tak de dunga');
    await settle();
    calls[0]!.reject(new ProviderError('claude', 429, 'slow down'));
    await settle();
    expect(session.getState().voice).toMatchObject({ phase: 'error', error: 'Claude rate limit reached. Try again in a moment.' });
    session.voiceRetry();
    await settle();
    expect(calls).toHaveLength(2);
    session.voiceCancel();
    await settle();
    expect(session.getState().voice).toBeNull();
    // A late answer after cancelling changes nothing.
    calls[1]!.cb.onDelta('ANSWER: late');
    expect(session.getState().voice).toBeNull();
  });

  it('answers technical questions with this client\'s project code, never another client\'s', async () => {
    const mk = (id: string, clientId: string, name: string) => ({
      id, clientId, name, description: '', frameworks: ['laravel' as const], exclude: { dirs: [], patterns: [] }, createdAt: 1,
      sources: [{ id: 's', kind: 'folder' as const, label: name, status: 'ready' as const, syncedAt: 1, files: 1, symbols: 1, skipped: 0 }],
    });
    const visit = '<?php\nclass VisitController {\n  public function end(Visit $visit) {\n    $visit->duration_minutes = $visit->started_at->diffInMinutes(now());\n  }\n}';
    const fm = mk('fm', client.id, 'FacilityMate');
    await db.saveProject(fm);
    await db.applyIndex('fm', 's', planIndex(fm, 's', [{ path: 'app/Http/Controllers/VisitController.php', text: visit, size: visit.length, hash: 'a' }], new Map()));
    const other = { id: newId(), name: 'Other Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 };
    await db.saveClient(other);
    const secret = mk('sp', other.id, 'SecretApp');
    await db.saveProject(secret);
    const code = '<?php\nclass VisitDurationSecret { function visit_duration_end() {} }';
    await db.applyIndex('sp', 's', planIndex(secret, 's', [{ path: 'app/VisitDurationSecret.php', text: code, size: code.length, hash: 'b' }], new Map()));

    // The project index is read when the meeting starts.
    const fake = fakeRun();
    session = new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run: fake.run, now: () => Date.now() });
    await session.start(client.id, '');
    session.addSpeech('client', 'How do you calculate the visit duration when a visit ends?');
    await settle();
    const ask = fake.calls[0]!;
    expect(ask.req.system).toContain("## This client's software (I have its source code)\n- FacilityMate. Built with Laravel.");
    expect(ask.req.user).toContain("From this client's project code");
    expect(ask.req.user).toContain('app/Http/Controllers/VisitController.php:1-6');
    expect(ask.req.user).toContain('diffInMinutes');
    expect(ask.req.user).not.toContain('VisitDurationSecret');
    expect(ask.req.system).not.toContain('SecretApp');
    expect(session.getState().codeSources).toEqual(['app/Http/Controllers/VisitController.php:2']);
  });

  it('notifies subscribers of every change', async () => {
    const seen: string[] = [];
    const stop = session.subscribe((s) => seen.push(s.lastClientText));
    await say('b1', 'Sarah', 'When can you deliver the first version?');
    stop();
    await say('b2', 'Sarah', 'And what is the total price?');
    expect(seen).toContain('When can you deliver the first version?');
    expect(seen).not.toContain('And what is the total price?');
  });
});

describe('errorMessage', () => {
  it('writes plain messages for the common failures', () => {
    expect(errorMessage(new NoApiKeyError())).toBe('Add an API key in Settings to get suggestions.');
    expect(errorMessage(new ProviderError('openai', 401, 'x'))).toBe('The OpenAI API key was rejected. Check it in Settings.');
    expect(errorMessage(new ProviderError('gemini', 403, 'x'))).toBe('The Gemini API key was rejected. Check it in Settings.');
    expect(errorMessage(new ProviderError('claude', 429, 'x'))).toBe('Claude rate limit reached. Try again in a moment.');
    expect(errorMessage(new ProviderError('claude', 500, 'x'))).toBe('Could not get an answer from Claude: x');
    expect(errorMessage(new DOMException('c', 'AbortError'))).toBe('');
    expect(errorMessage(new Error('weird'))).toBe('Could not get an answer (network problem).');
  });
});
