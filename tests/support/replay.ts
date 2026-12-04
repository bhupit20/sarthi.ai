import 'fake-indexeddb/auto';
import { vi } from 'vitest';
import type { JobRequest, RunCallbacks } from '../../src/core/ai/run';
import { Diagnostics } from '../../src/core/diagnostics/diagnostics';
import type { SuggestionCard } from '../../src/core/meeting/cards';
import { MeetingSession, type SessionDeps, type SessionState } from '../../src/core/meeting/session';
import { DEFAULT_SETTINGS } from '../../src/core/shared/defaults';
import type { Client, Job, Meeting, Settings } from '../../src/core/shared/types';
import { newId, openDb } from '../../src/core/storage/db';
import { FACTS, NEEDS_ANSWER, type MeetingScript, type TurnLabel } from './meetingScript';

/**
 * Replays a meeting script through the real MeetingSession with fake time
 * and a scripted AI, and measures what matters in a live call: which turns
 * got an answer, how often an answer was taken off screen before it could
 * be read, how many AI requests were made, how big the prompts were, and
 * whether facts from long ago still reached the prompt. SIMULATED: it says
 * nothing about audio, speech recognition or a real provider.
 *
 * Call inside a test that uses fake timers
 * (vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })).
 */

export interface ReplayMetrics {
  name: string;
  simulated: boolean;
  minutes: number;
  clientLines: number;
  ownLines: number;
  /** Client turns by label. */
  turns: Partial<Record<TurnLabel, number>>;
  /** Turns that needed an answer and got one. */
  answered: number;
  needsAnswer: number;
  /** Background talk and small talk that still got an answer card. */
  answeredNoise: number;
  noise: number;
  /** End-of-meeting notes: size of the final request, map requests made at the end, facts from the first minutes it contains. */
  finalNotesPromptChars?: number;
  finalNotesMapRequests?: number;
  finalNotesFacts?: number;
  /** The whole conversation as text (what one request had to carry before checkpoint 3). */
  fullConversationChars?: number;
  /** Turns that needed an answer and got none, for reading why. */
  unanswered: Array<{ text: string; label: TurnLabel }>;
  /** Background talk or small talk that got an answer card of its own. */
  noiseAnswered: string[];
  /** Answers pushed out of the queue unread (shown as "Missed"). */
  missed: number;
  /** An answer with replies taken off screen within 15 s without the owner acting. */
  replacedUnder15s: number;
  liveRequests: number;
  requestsPerClientLine: number;
  /** Background notes requests during the meeting. */
  segmentRequests: number;
  segmentsDone: number;
  maxLivePromptChars: number;
  /** Recall questions whose prompt contained the fact said long before. */
  recalled: number;
  recallQuestions: number;
  /** Lines kept in the session (the owner's lines that only echo the call are dropped). */
  keptLines: number;
  /** Lines saved in the database at the end; must equal keptLines. */
  savedLines: number;
  /** The session left 'live' by itself at some point (it must never). */
  endedByItself: boolean;
}

const pump = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
};

/** A plausible summariser: repeats the amounts and dates it was given under "Numbers and dates". */
function fakeNotes(user: string): string {
  const numbers = [...new Set(user.match(/\$[\d,]+|\b\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December)\b/g) ?? [])];
  return `Topics:\n- Store work\nDecided:\n- None\nNumbers and dates:\n${numbers.length ? numbers.map((n) => `- ${n}`).join('\n') : '- None'}\nOpen questions:\n- None`;
}

const full = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const key = (text: string) => full(text).slice(0, 40);

export async function replayMeeting(script: MeetingScript, o: { ownerUsesAnswers?: boolean } = {}): Promise<ReplayMetrics> {
  const db = await openDb(`replay-${newId()}`);
  const client: Client = { id: newId(), name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 };
  await db.saveClient(client);
  const settings: Settings = { ...DEFAULT_SETTINGS, keys: { claude: '', openai: '', gemini: '', nvidia: 'key' } };
  const calls: Array<{ job: Job; req: JobRequest }> = [];
  const run = ((job: Job, req: JobRequest, _s: Settings, cb: RunCallbacks) => {
    calls.push({ job, req });
    if (job === 'summary') cb.onDelta(fakeNotes(req.user));
    else cb.onDelta('SHORT: Sure, I can do that.\nDETAILED: Sure, I can do that, and here is how.\nSAFE: Let me check and confirm.');
    return Promise.resolve();
  }) as SessionDeps['run'];
  const diag = new Diagnostics();
  const session = new MeetingSession({ db, getSettings: async () => settings, getProfile: async () => ({ text: '' }), run, now: () => Date.now(), diag });
  await session.start(client.id, '');
  const startedAt = Date.now();

  // Every question an answer card was made for, and when answers left the screen.
  const questions = new Set<string>();
  /** The same questions in full, for telling a card about a remark alone from a card that starts with it. */
  const fullQuestions = new Set<string>();
  const cards = (s: SessionState): SuggestionCard[] => [...s.pending, ...s.history, ...(s.pinned ? [s.pinned] : [])];
  let endedByItself = false;
  let current: { id: string | null; since: number; replies: boolean } = { id: null, since: 0, replies: false };
  let lastOwnerAction = 0;
  let replacedUnder15s = 0;
  session.subscribe((s) => {
    if (s.phase !== 'live') endedByItself = true;
    if (s.lastClientText && (s.suggesting || s.suggestions.short)) {
      questions.add(key(s.lastClientText));
      fullQuestions.add(full(s.lastClientText));
    }
    for (const card of cards(s)) {
      questions.add(key(card.question));
      fullQuestions.add(full(card.question));
    }
    if (s.currentId !== current.id) {
      const now = Date.now();
      if (current.id && current.replies && now - current.since < 15_000 && lastOwnerAction < current.since) replacedUnder15s++;
      current = { id: s.currentId, since: now, replies: Boolean(s.suggestions.short) };
    } else if (!current.replies && s.suggestions.short) {
      current = { ...current, since: Date.now(), replies: true };
    }
  });

  const recallPrompts: Array<{ text: string; expect: string[] }> = [];
  const turns: Partial<Record<TurnLabel, number>> = {};
  const labelled: Array<{ text: string; label: TurnLabel }> = [];
  let clientLines = 0;
  let ownLines = 0;
  for (const line of script.lines) {
    const wait = startedAt + line.offsetMs - Date.now();
    if (wait > 0) {
      await vi.advanceTimersByTimeAsync(wait);
      await pump();
    }
    // The owner reads the answer on screen for a while, then marks it used, as a real user would.
    if (o.ownerUsesAnswers !== false) {
      const s = session.getState();
      if (s.currentId && s.suggestions.short && Date.now() - current.since > 20_000) {
        lastOwnerAction = Date.now();
        session.markUsed();
      }
    }
    if (line.speaker === 'Me') {
      session.addSpeech('me', line.text);
      ownLines++;
    } else {
      session.addSpeech('client', line.text);
      clientLines++;
      if (line.label) {
        turns[line.label] = (turns[line.label] ?? 0) + 1;
        labelled.push({ text: line.text, label: line.label });
        if (line.label === 'recall') recallPrompts.push({ text: line.text, expect: line.expect ?? [] });
      }
    }
  }
  await vi.advanceTimersByTimeAsync(30_000);
  await pump();

  const live = calls.filter((c) => c.job === 'live');
  const segmentCalls = calls.filter((c) => c.job === 'summary' && c.req.user.startsWith('Minutes '));
  const needs = labelled.filter((t) => NEEDS_ANSWER.includes(t.label));
  const noise = labelled.filter((t) => t.label === 'background' || t.label === 'smalltalk');
  // A turn counts as answered when an answer card's question contains it.
  const answeredBy = (text: string) => [...questions].some((q) => q.includes(key(text).slice(0, 30)) || key(text).includes(q.slice(0, 30)));
  // Background talk or small talk counts as answered only when a card is mostly that line (not a question it was part of).
  const answeredAlone = (text: string) => {
    const k = full(text);
    return [...fullQuestions].some((q) => q === k || (q.includes(k) && q.length <= k.length * 1.5));
  };
  const recalled = recallPrompts.filter((r) => live.some((c) => c.req.user.includes(r.text) && r.expect.every((e) => c.req.user.includes(e)))).length;
  const state = session.getState();
  const meeting = state.meeting as Meeting;
  const lastLine = script.lines.at(-1);
  const result: ReplayMetrics = {
    name: script.name,
    simulated: script.simulated,
    minutes: Math.round((lastLine?.offsetMs ?? 0) / 60_000),
    clientLines,
    ownLines,
    turns,
    answered: needs.filter((t) => answeredBy(t.text)).length,
    needsAnswer: needs.length,
    answeredNoise: noise.filter((t) => answeredAlone(t.text)).length,
    noise: noise.length,
    unanswered: needs.filter((t) => !answeredBy(t.text)),
    noiseAnswered: noise.filter((t) => answeredAlone(t.text)).map((t) => t.text),
    missed: state.history.filter((c) => c.status === 'missed').length,
    replacedUnder15s,
    liveRequests: live.length,
    requestsPerClientLine: clientLines ? live.length / clientLines : 0,
    segmentRequests: segmentCalls.length,
    segmentsDone: (meeting.segments ?? []).filter((s) => s.status === 'done').length,
    maxLivePromptChars: Math.max(0, ...live.map((c) => c.req.user.length)),
    recalled,
    recallQuestions: recallPrompts.length,
    keptLines: state.lineCount,
    savedLines: (await db.listMeetings(client.id))[0]?.transcript.length ?? 0,
    endedByItself,
  };
  // The end-of-meeting notes: one request for a short meeting, notes of parts + one final request for a long one.
  const before = calls.length;
  await session.endNow();
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(1000);
    await pump();
  }
  const end = calls.slice(before).filter((c) => c.job === 'summary');
  const final = end.filter((c) => !c.req.user.startsWith('Minutes ')).at(-1);
  result.finalNotesPromptChars = final ? final.req.system.length + final.req.user.length : 0;
  result.finalNotesMapRequests = end.filter((c) => c.req.user.startsWith('Minutes ')).length;
  result.finalNotesFacts = final ? Object.values(FACTS).filter((f) => f.expect.every((e) => final.req.user.includes(e))).length : 0;
  result.fullConversationChars = meeting.transcript.reduce((n, l) => n + l.text.length + (l.own ? 4 : l.speaker.length + 2) + 1, 0);
  return result;
}

/** One line per meeting, for the test log. */
export function formatMetrics(m: ReplayMetrics): string {
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : 'n/a');
  return [
    `${m.simulated ? 'SIMULATED' : 'REPLAY'} ${m.name} (${m.minutes} min):`,
    `client lines ${m.clientLines}, answered ${m.answered}/${m.needsAnswer} (${pct(m.answered, m.needsAnswer)})`,
    `noise answered ${m.answeredNoise}/${m.noise} (${pct(m.answeredNoise, m.noise)})`,
    `missed ${m.missed}, replaced <15 s ${m.replacedUnder15s}`,
    `live requests ${m.liveRequests} (${m.requestsPerClientLine.toFixed(2)}/client line), notes requests ${m.segmentRequests} (${m.segmentsDone} done)`,
    `max live prompt ${m.maxLivePromptChars} chars, recalled ${m.recalled}/${m.recallQuestions}, saved ${m.savedLines}/${m.keptLines} lines`,
    `end notes: final request ${m.finalNotesPromptChars ?? 0} chars (whole conversation ${m.fullConversationChars ?? 0}), ${m.finalNotesMapRequests ?? 0} extra part notes, facts ${m.finalNotesFacts ?? 0}/${Object.keys(FACTS).length}`,
  ].join(' | ');
}
