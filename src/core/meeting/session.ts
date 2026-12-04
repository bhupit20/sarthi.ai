import { NoApiKeyError, ProviderError, isAbort } from '../ai/providers';
import type { runJob } from '../ai/run';
import type { AiStatus } from '../ai/types';
import type { DiagSink } from '../diagnostics/diagnostics';
import { PROVIDER_NAMES } from '../shared/types';
import { isEcho } from '../audio/echo';
import { isOwnVoice, OWN_VOICE_TAIL_MS } from './speech';
import { buildVoiceUser, parseVoiceAnswer, type SpokenLanguage, type VoiceMode, type VoiceState, type VoiceTarget } from './voice';
import type { Meeting, Profile, ProviderId, ReplyStyle, Settings, Suggestions, TranscriptLine } from '../shared/types';
import { newId, type Db } from '../storage/db';
import { KnowledgeIndex, formatPassages } from '../knowledge/search';
import { projectOutline } from '../project/indexer';
import { CodeIndex, evidenceSources, formatEvidence } from '../project/search';
import { parseReview } from '../memory/review';
import { LIMITS } from '../shared/defaults';
import { DUPLICATE_WINDOW_MS, MAX_HISTORY, MAX_PENDING, PENDING_MAX_AGE_MS, hasReplies, isRepeat, isSameTurn, trim, type CardStatus, type SuggestionCard } from './cards';
import { analyseIntent, intentGuidance, intentLabels } from './intent';
import { MAX_HOLD_MS, replyWaitMs, turnShape, type ReplyTiming } from './turnGate';
import { matchPrepared, type PreparedAnswer } from './prepared';
import {
  buildFollowUpPrompt, buildQuickTypeUser, buildScreenUser, splitEmail, buildSuggestUser, buildSummaryPrompt, buildSystem, parseSkip, parseSuggestions, splitScreenAnswer, splitSummary,
  type Memory, type RefineKind,
} from './prompts';
import { latestClientTurn } from './turns';
import { MAP_CONCURRENCY, buildReduceUser, fallbackExcerpt, fitsOneRequest, planParts, type NotesPart } from './notes';
import { classifyTurn, ownerNames, type MeetingMode } from './turnClass';
import {
  SEGMENT_MAX_TOKENS, SEGMENT_TIMEOUT_MS, buildSegmentPrompt, cleanSegmentNotes, dueSegment, meetingMemory, retryDue, retryWait,
} from './segments';
import type { MeetingSegment } from '../shared/types';

export interface SessionState {
  phase: 'idle' | 'live' | 'ending' | 'ended';
  /** True while the call audio and microphone are being listened to. */
  listening: boolean;
  lastClientText: string;
  suggestions: Suggestions;
  suggesting: boolean;
  quickType: { rough: string; result: string; busy: boolean } | null;
  /** The provider that is answering (or answered) the current suggestions. */
  provider: ProviderId | null;
  /** Plain English, shown in the panel. */
  error: string | null;
  lineCount: number;
  transcript: TranscriptLine[];
  meeting: Meeting | null;
  /** The owner's own prepared answer that fits what the client just said. */
  prepared: PreparedAnswer | null;
  /** The latest client remark that was heard but judged to need no reply. */
  skipped: string | null;
  /** Why it was skipped ("talking to Rahul", "small talk", or the AI's reason). */
  skippedWhy: string | null;
  /** What was noticed in the client's words ("2 questions", "Concern"). */
  intent: string[];
  /** Set while the replies on screen are being rewritten. */
  refining: RefineKind | null;
  /** How replies sound in this session. */
  style: ReplyStyle;
  /**
   * Milliseconds from the client finishing (or the owner pressing a button)
   * to the first reply on screen. Null until a reply arrives.
   */
  replyMs: number | null;
  /** Documents whose passages were sent with the current replies. */
  sources: string[];
  /** Project code sent with the current replies, as "path:line". */
  codeSources: string[];
  /** The client's words are also shown in simple Hindi. */
  hindi: boolean;
  /** The latest question about a screenshot. The picture itself is never kept. */
  screen: { question: string; answer: string; say: string; busy: boolean } | null;
  /** A spoken instruction and the English answer it produced. The suggested replies are never changed by it. */
  voice: VoiceState | null;
  /** The answer on screen: its id (null when nothing is shown). */
  currentId: string | null;
  /** Questions that came while an answer was on screen; each has its own answer being written or ready. */
  pending: SuggestionCard[];
  /** Earlier answers, newest first. */
  history: SuggestionCard[];
  /** An answer the owner pinned; it stays until unpinned. */
  pinned: SuggestionCard | null;
  /** A calm note about the AI while it recovers ("NVIDIA is slow. Trying again…"). */
  aiNotice: { kind: 'info' | 'ok'; text: string } | null;
  /** 'ai' when `error` is about an AI request: the meeting itself is still running. */
  errorKind: 'ai' | null;
  /** The meeting is saved and its notes are being written in the background. */
  summarising: boolean;
}

export interface SessionDeps {
  db: Db;
  getSettings(): Promise<Settings>;
  getProfile(): Promise<Profile>;
  getPrepared?(): Promise<PreparedAnswer[]>;
  run: typeof runJob;
  now(): number;
  /** Counts and timings for the diagnostics report (never text). */
  diag?: DiagSink;
}

/**
 * The meeting is written to the database at most this often while it runs
 * (and at once when it ends). Rewriting the whole meeting on every line
 * made thousands of ever-larger writes over a long call; a crash now loses
 * at most this much of the transcript.
 */
export const SAVE_EVERY_MS = 5000;
/** How often the session looks for a stretch of the meeting to sum up. */
export const SEGMENT_CHECK_MS = 30_000;

const MAX_TOKENS = { suggest: 1024, quickType: 1024, summary: 4096, screen: 700, followUp: 1200, voice: 900 };

export function errorMessage(error: unknown): string {
  if (isAbort(error)) return '';
  if (error instanceof NoApiKeyError) return 'Add an API key in Settings to get suggestions.';
  if (error instanceof ProviderError) {
    const name = PROVIDER_NAMES[error.provider];
    if (error.status === 401 || error.status === 403) return `The ${name} API key was rejected. Check it in Settings.`;
    if (error.status === 429) return `${name} rate limit reached. Try again in a moment.`;
    return `Could not get an answer from ${name}: ${error.message}`;
  }
  return 'Could not get an answer (network problem).';
}

async function loadMemory(deps: SessionDeps, meeting: Meeting): Promise<Memory> {
  const [profile, client, meetings, prepared, review] = await Promise.all([
    deps.getProfile(),
    deps.db.getClient(meeting.clientId),
    deps.db.listMeetings(meeting.clientId),
    deps.getPrepared?.() ?? [],
    deps.db.listReview(meeting.clientId).catch(() => []),
  ]);
  if (!client) throw new Error('This client no longer exists.');
  return { profile, client, prepared, review, pastMeetings: meetings.filter((m) => m.id !== meeting.id && m.endedAt !== null) };
}

/**
 * Draft the follow-up email for a saved meeting and keep it with the meeting.
 * `onText` receives the draft as it is written. Nothing is ever sent.
 */
export async function draftFollowUp(
  deps: SessionDeps,
  meeting: Meeting,
  onText: (draft: { subject: string; body: string }) => void = () => {},
  signal?: AbortSignal,
): Promise<Meeting> {
  const [memory, settings] = await Promise.all([loadMemory(deps, meeting), deps.getSettings()]);
  const { system, user } = buildFollowUpPrompt(memory, meeting, settings.myMeetName);
  let text = '';
  await deps.run('summary', { system, user, maxTokens: MAX_TOKENS.followUp, signal }, settings, {
    onDelta: (t) => {
      text += t;
      onText(splitEmail(text));
    },
    onProvider: () => {},
  });
  const followUp = splitEmail(text);
  if (!followUp.body) throw new Error('The email came back empty. Try again.');
  const saved: Meeting = { ...meeting, followUp };
  await deps.db.saveMeeting(saved);
  return saved;
}

/**
 * The map step for a long meeting: notes for every part that has none yet,
 * MAP_CONCURRENCY at a time, each tried twice. A part whose notes still
 * cannot be written goes to the final request as a cut of its own words, so
 * nothing is silently lost. New notes are kept with the meeting, so writing
 * the summary again does not repeat them.
 */
async function mapParts(
  deps: SessionDeps,
  settings: Settings,
  meeting: Meeting,
  clientName: string,
): Promise<{ parts: Array<NotesPart & { notes: string }>; segments: MeetingSegment[] }> {
  const plan = planParts(meeting.transcript, meeting.segments);
  const written: MeetingSegment[] = [];
  const minuteOf = (at: number) => Math.max(0, Math.round((at - meeting.startedAt) / 60_000));
  const write = async (part: NotesPart): Promise<string> => {
    if (part.notes) return part.notes;
    const lines = meeting.transcript.slice(part.from, part.to);
    const { system, user } = buildSegmentPrompt(lines, { clientName, minuteFrom: minuteOf(lines[0]!.at), minuteTo: minuteOf(lines.at(-1)!.at) });
    for (let attempt = 0; attempt < 2; attempt++) {
      let text = '';
      try {
        await deps.run('summary', { system, user, maxTokens: SEGMENT_MAX_TOKENS }, settings, { onDelta: (t) => (text += t), onProvider: () => {} });
      } catch {
        continue;
      }
      const notes = cleanSegmentNotes(text);
      if (notes) {
        written.push({ id: newId(), from: part.from, to: part.to, startedAt: lines[0]!.at, endedAt: lines.at(-1)!.at, notes, status: 'done', attempts: attempt });
        return notes;
      }
    }
    deps.diag?.event('notes.part-failed');
    return `(Notes for this part could not be written; some of its words:)\n${fallbackExcerpt(lines)}`;
  };
  const out: string[] = new Array(plan.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(MAP_CONCURRENCY, plan.length) }, async () => {
      while (next < plan.length) {
        const i = next++;
        out[i] = await write(plan[i]!);
      }
    }),
  );
  deps.diag?.event('notes.map', { parts: plan.length, written: written.length });
  const segments = [...(meeting.segments ?? []), ...written].sort((a, b) => a.from - b.from);
  return { parts: plan.map((p, i) => ({ ...p, notes: out[i]! })), segments };
}

/** Write (or rewrite) the summary of a saved meeting. Throws if the AI call fails. */
export async function summarise(deps: SessionDeps, meeting: Meeting): Promise<Meeting> {
  const memory = await loadMemory(deps, meeting);
  const settings = await deps.getSettings();
  const prompt = buildSummaryPrompt(memory, meeting.transcript);
  const { system } = prompt;
  let { user } = prompt;
  let segments = meeting.segments;
  // A long meeting is summed up from the notes of its parts (map), then in one final request (reduce).
  if (!fitsOneRequest(meeting.transcript)) {
    const reduced = await mapParts(deps, settings, meeting, memory.client.name);
    user = buildReduceUser(meeting.transcript, reduced.parts, meeting.startedAt);
    segments = reduced.segments;
  }
  let text = '';
  await deps.run('summary', { system, user, maxTokens: MAX_TOKENS.summary }, settings, {
    onDelta: (t) => (text += t),
    onProvider: () => {},
  });
  const { summary, practice, review } = splitSummary(text);
  const done: Meeting = { ...meeting, segments, endedAt: meeting.endedAt ?? deps.now(), summary: summary || null, practice };
  await deps.db.saveMeeting(done);
  // Promises and new facts wait for the owner's review; nothing is confirmed here.
  const proposals = parseReview(review, { clientId: meeting.clientId, meetingId: meeting.id, now: deps.now(), newId });
  await deps.db.replaceProposals(meeting.id, proposals);
  return done;
}

const INITIAL: SessionState = {
  phase: 'idle',
  listening: false,
  lastClientText: '',
  suggestions: {},
  suggesting: false,
  quickType: null,
  provider: null,
  error: null,
  lineCount: 0,
  transcript: [],
  meeting: null,
  prepared: null,
  skipped: null,
  skippedWhy: null,
  intent: [],
  refining: null,
  style: 'natural',
  replyMs: null,
  sources: [],
  codeSources: [],
  screen: null,
  hindi: false,
  voice: null,
  currentId: null,
  pending: [],
  history: [],
  pinned: null,
  aiNotice: null,
  errorKind: null,
  summarising: false,
};

/** What the replies on screen answer, kept so they can be rewritten. */
interface ReplyTarget {
  focus: string;
  /** The turn was not clearly meant for the owner: the model may answer "SKIP: <why>" instead of replies. */
  allowSkip?: boolean;
  guidance: string;
  labels: string[];
  /** Matching passages from the owner's documents, ready for the prompt. */
  knowledge: string;
  sources: string[];
  /** Matching code from this client's projects, ready for the prompt. */
  code: string;
  codeSources: string[];
}

/** At most this much of the answer on screen goes with a follow-up question. */
const THREAD_CHARS = 1500;

/** One meeting from start to saved summary. Knows nothing about the UI or Chrome. */
export class MeetingSession {
  private state: SessionState = INITIAL;
  private listeners = new Set<(s: SessionState) => void>();
  private meeting: Meeting | null = null;
  private system = '';
  /** Increases with every suggestion request; only the newest may touch the state. */
  private suggestSeq = 0;
  private suggestAbort: AbortController | null = null;
  private quickAbort: AbortController | null = null;
  private screenAbort: AbortController | null = null;
  private voiceAbort: AbortController | null = null;
  private saving: Promise<void> = Promise.resolve();
  private prepared: PreparedAnswer[] = [];
  private replyToEverything = false;
  /** The newest thing the client said, whether or not it got replies. */
  private latestClientText = '';
  private target: ReplyTarget | null = null;
  private memory: Memory | null = null;
  private knowledge = new KnowledgeIndex([]);
  /** This client's project code only, loaded when the meeting starts (never searched from disk during the call). */
  private code = new CodeIndex([]);
  /** The client words the last automatic request answered, so the same words are not answered twice. */
  private lastAsked = '';
  /** What the Mac is reading aloud (or just read), so it is not taken for speech. */
  private spoken: { text: string; until: number } | null = null;
  /** How long to wait for the client to finish a thought. */
  private timing: ReplyTiming = 'balanced';
  /** A reply is due once the client has been quiet long enough. */
  private trigger: { prepared: PreparedAnswer | null; since: number; strong: boolean } | null = null;
  /** One client or a group call (Settings → Replies). */
  private mode: MeetingMode = 'one';
  /** Names the owner goes by in the call. */
  private names: string[] = [];
  /** When the owner last spoke (0: not yet). */
  private lastOwnAt = 0;
  /** Client lines judged not meant for the owner: left out of the question a later card answers. */
  private quiet = new WeakSet<TranscriptLine>();
  private triggerTimer: ReturnType<typeof setTimeout> | null = null;
  private currentId: string | null = null;
  /** When the answer on screen appeared. */
  private currentSince = 0;
  /** The owner has spoken since the answer on screen appeared: a newer question may take its place. */
  private ownerSpoke = false;
  /** When the replies on screen first appeared (0: none yet). */
  private repliesSince = 0;
  /** What each answer was written for, so it can be rewritten after it moves between lists. */
  private targets = new Map<string, ReplyTarget>();
  /** The request writing each answer. */
  private runs = new Map<string, AbortController>();
  /** How much of the transcript each answer was written for (its length when the request started). */
  private coverage = new Map<string, number>();
  private summaryDone: Promise<void> = Promise.resolve();
  /** The next save of the running meeting, when one is due. */
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** The next look for a stretch to sum up. */
  private segmentTimer: ReturnType<typeof setTimeout> | null = null;
  /** The background request writing a stretch's notes (one at a time). */
  private segmentAbort: AbortController | null = null;

  constructor(private readonly deps: SessionDeps) {}

  subscribe(fn: (s: SessionState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getState(): SessionState {
    return this.state;
  }

  private set(patch: Partial<SessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  async start(clientId: string, meetCode: string): Promise<void> {
    if (meetCode) await this.deps.db.linkMeetCode(clientId, meetCode);
    const meeting: Meeting = {
      id: newId(), clientId, meetCode, startedAt: this.deps.now(), endedAt: null, transcript: [], summary: null,
    };
    await this.begin(meeting);
    await this.deps.db.saveMeeting(meeting);
  }

  /** Continue a meeting that never finished (for example the panel was closed). */
  async resume(meeting: Meeting): Promise<void> {
    await this.begin({ ...meeting, endedAt: null, transcript: [...meeting.transcript] });
  }

  private async begin(meeting: Meeting): Promise<void> {
    const [loaded, settings, passages, code, projects] = await Promise.all([
      loadMemory(this.deps, meeting),
      this.deps.getSettings(),
      // Documents for every client plus this client's own: never another client's.
      this.deps.db.passagesFor(meeting.clientId).catch(() => []),
      // Code of this client's projects only.
      this.deps.db.codeFor(meeting.clientId).catch(() => ({ chunks: [], symbols: [] })),
      this.deps.db.listProjects(meeting.clientId).catch(() => []),
    ]);
    this.knowledge = new KnowledgeIndex(passages);
    this.code = new CodeIndex(code.chunks, code.symbols);
    const outlines = projects.map((p) => projectOutline(p, code.symbols.filter((sym) => sym.projectId === p.id)));
    const memory: Memory = { ...loaded, style: settings.replyStyle, instructions: settings.customInstructions, projects: outlines };
    this.memory = memory;
    this.meeting = meeting;
    this.system = buildSystem(memory);
    this.prepared = memory.prepared ?? [];
    this.replyToEverything = settings.replyTo === 'everything';
    this.mode = settings.meetingMode === 'group' ? 'group' : 'one';
    this.names = ownerNames(settings.myMeetName ?? '');
    this.lastOwnAt = 0;
    const lastClient = [...meeting.transcript].reverse().find((l) => !l.own);
    this.latestClientText = lastClient?.text ?? '';
    this.target = null;
    this.lastAsked = '';
    this.timing = settings.replyTiming ?? 'balanced';
    this.resetCards();
    this.set({
      ...INITIAL,
      phase: 'live',
      listening: this.state.listening,
      transcript: meeting.transcript,
      lineCount: meeting.transcript.length,
      lastClientText: lastClient?.text ?? '',
      meeting,
      style: memory.style ?? 'natural',
      hindi: settings.clientInHindi === true,
    });
    this.scheduleSegmentCheck();
  }

  /**
   * Change how replies sound for the rest of this session. Replies already
   * on screen are written again in the new style.
   */
  setStyle(style: ReplyStyle): void {
    if (!this.memory || this.state.phase !== 'live' || style === this.state.style) return;
    this.memory = { ...this.memory, style };
    this.system = buildSystem(this.memory);
    this.set({ style });
    const { short, detailed, safe } = this.state.suggestions;
    if (this.target && (short || detailed || safe || this.state.suggesting)) this.suggest({ again: true });
  }

  /** Show (or stop showing) the client's words in Hindi; the replies on screen are asked for again to add it. */
  setHindi(on: boolean): void {
    if (this.state.phase !== 'live' || on === this.state.hindi) return;
    this.set({ hindi: on });
    const { short, detailed, safe, hindi } = this.state.suggestions;
    if (on && !hindi && this.target && (short || detailed || safe || this.state.suggesting)) this.suggest({ again: true });
  }

  setListening(listening: boolean): void {
    if (listening !== this.state.listening) this.set({ listening });
  }

  dismissError(): void {
    if (this.state.error) this.set({ error: null, errorKind: null });
  }

  /**
   * The Mac started reading `text` aloud, or (with null) stopped. Lines that
   * repeat it while it plays, and a few seconds after, are its own voice.
   */
  speaking(text: string | null, at: number = this.deps.now()): void {
    if (text) this.spoken = { text, until: Number.POSITIVE_INFINITY };
    else if (this.spoken) this.spoken = { ...this.spoken, until: at + OWN_VOICE_TAIL_MS };
  }

  /**
   * Something was said. `client` is the call audio, `me` the owner's
   * microphone. Microphone text that repeats what the client just said is the
   * call playing through speakers, and is dropped.
   */
  addSpeech(source: 'client' | 'me', text: string, at: number = this.deps.now()): void {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean || !this.meeting || this.state.phase !== 'live') return;
    if (this.spoken && at <= this.spoken.until && isOwnVoice(clean, this.spoken.text)) return;
    if (source === 'me') {
      const recentClient = this.meeting.transcript.filter((l) => !l.own).slice(-5);
      if (isEcho(clean, recentClient, at)) return;
    }
    this.onLine({ speaker: source === 'client' ? 'Client' : 'Me', text: clean, at, own: source === 'me' });
  }

  private onLine(line: TranscriptLine): void {
    if (!this.meeting) return;
    this.meeting = { ...this.meeting, transcript: [...this.meeting.transcript, line] };
    this.scheduleSave();
    this.set({ transcript: this.meeting.transcript, lineCount: this.meeting.transcript.length, meeting: this.meeting });
    this.checkSegments();
    if (line.own) {
      this.onOwnLine(line);
      return;
    }
    this.latestClientText = line.text;
    if (this.state.phase !== 'live') return;
    // A prepared answer matches at once; it also means the remark needs a reply.
    const prepared = matchPrepared(line.text, this.prepared);
    // Judge the newest sentence on its own: small talk after a question keeps the replies on screen.
    const turn = latestClientTurn(this.meeting.transcript);
    const before = turn.lines.length > 1 ? turn.lines[turn.lines.length - 2]!.text : turn.previous;
    const decision = classifyTurn({
      text: line.text,
      previous: before,
      names: this.names,
      sinceOwnerSpoke: this.lastOwnAt > 0 ? line.at - this.lastOwnAt : null,
      cardShown: this.currentId !== null && hasReplies(this.state.suggestions),
      mode: this.mode,
    });
    this.deps.diag?.event('turn.class', { kind: decision.kind, confidence: decision.confidence });
    // Small talk after a question that is already waiting ("okay") neither answers it nor delays it.
    if (this.trigger !== null && decision.kind === 'smalltalk') return;
    // More words of a question that is already waiting extend the wait instead of starting another answer
    // (a remark to a colleague in the middle does too: the question it interrupts still gets its answer).
    const continuing = this.trigger !== null && analyseIntent(turn.text, turn.previous).needsReply;
    if (prepared || this.replyToEverything || decision.confidence !== 'none' || continuing) {
      this.scheduleTrigger(prepared, turn.text, Boolean(prepared) || this.replyToEverything || decision.confidence === 'strong');
    } else {
      this.quiet.add(line);
      this.set({ skipped: line.text, skippedWhy: decision.why });
    }
  }

  /**
   * The owner spoke. Speaking never decides that the answer on screen was
   * used ("let me think about that" is not an answer): only Used, Dismiss
   * or Show moves it. A clear question still waiting for the client to
   * finish is answered at once (the owner is already replying); an unsure
   * one is dropped to the Skipped line, where Answer still gets replies.
   */
  private onOwnLine(line: TranscriptLine): void {
    this.lastOwnAt = line.at;
    const trigger = this.trigger;
    if (!trigger || this.state.phase !== 'live') return;
    if (trigger.strong) {
      if (this.triggerTimer) clearTimeout(this.triggerTimer);
      this.deps.diag?.event('turn.owner-started', { fired: true });
      this.fireTrigger();
      return;
    }
    this.cancelTrigger();
    this.deps.diag?.event('turn.owner-started', { fired: false });
    const focus = latestClientTurn(this.state.transcript.slice(0, -1)).text || this.latestClientText;
    if (focus) this.set({ skipped: focus, skippedWhy: 'you answered it yourself' });
  }

  /**
   * The client said something that needs a reply. Wait until the thought
   * sounds finished (a short wait after a clear question, longer when the
   * sentence is cut off), so a question that arrives in pieces is answered
   * once. A long monologue is answered after MAX_HOLD_MS anyway.
   */
  private scheduleTrigger(prepared: PreparedAnswer | null, turnText: string, strong = true): void {
    const now = this.deps.now();
    const since = this.trigger?.since ?? now;
    // Once any part of the turn was clearly for the owner, the whole turn is.
    this.trigger = { prepared: prepared ?? this.trigger?.prepared ?? null, since, strong: strong || (this.trigger?.strong ?? false) };
    const shape = turnShape(turnText);
    const wanted = prepared ? Math.min(replyWaitMs(shape, this.timing), 300) : replyWaitMs(shape, this.timing);
    const wait = Math.max(0, Math.min(wanted, MAX_HOLD_MS - (now - since)));
    if (this.triggerTimer) clearTimeout(this.triggerTimer);
    this.triggerTimer = setTimeout(() => this.fireTrigger(), wait);
    this.deps.diag?.event('turn.wait', { shape, waitMs: wait });
  }

  private cancelTrigger(): void {
    if (this.triggerTimer) clearTimeout(this.triggerTimer);
    this.triggerTimer = null;
    this.trigger = null;
  }

  private fireTrigger(): void {
    const trigger = this.trigger;
    this.triggerTimer = null;
    this.trigger = null;
    if (!trigger || this.state.phase !== 'live') return;
    this.deps.diag?.timing('turn.wait', this.deps.now() - trigger.since);
    this.suggest({ prepared: trigger.prepared, auto: true, allowSkip: !trigger.strong });
  }

  /** Replies for the remark on the Skipped line, even though it did not seem to need one. */
  answerSkipped(): void {
    if (this.state.phase !== 'live' || !this.state.skipped) return;
    this.cancelTrigger();
    this.suggest({ focus: this.state.skipped });
  }

  /**
   * The model said the turn was not meant for the owner ("SKIP: talking to
   * a colleague"). Its card goes away and the remark shows on the Skipped
   * line with an Answer button; nothing else on screen moves.
   */
  private decline(id: string, focus: string, why: string): void {
    this.deps.diag?.event('suggest.declined');
    this.stopRun(id);
    this.targets.delete(id);
    this.coverage.delete(id);
    if (id === this.currentId) {
      this.clearScreen();
      this.set({ skipped: focus, skippedWhy: why });
      this.promoteNext();
      return;
    }
    this.set({ pending: this.state.pending.filter((c) => c.id !== id), skipped: focus, skippedWhy: why });
  }

  /** Save the running meeting within SAVE_EVERY_MS (one write for many lines). */
  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveDraft();
    }, SAVE_EVERY_MS);
  }

  /** Writes happen one after another so an older save can never land last. */
  private saveDraft(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const snapshot = this.meeting;
    if (!snapshot) return;
    this.saving = this.saving.then(() => this.deps.db.saveMeeting(snapshot)).catch(() => {});
  }

  suggestNow(): void {
    if (this.state.phase !== 'live') return;
    if (!this.state.transcript.some((l) => !l.own)) {
      this.set({ error: 'Nothing heard from the call yet. Check that SARTHI can hear the call in Settings → Listening.' });
      return;
    }
    this.cancelTrigger();
    this.suggest();
  }

  /**
   * Rewrite the replies on screen: new wording, shorter, more detailed, more
   * natural or more professional. They answer the same client words as before.
   */
  refine(kind: RefineKind): void {
    if (this.state.phase !== 'live') return;
    const { short, detailed, safe } = this.state.suggestions;
    if (!this.target || !(short || detailed || safe)) {
      this.suggestNow();
      return;
    }
    this.suggest({ refine: kind });
  }

  /**
   * What the client said since the owner last answered, and what it needs.
   * With `since`, only the client's words from that point in the transcript:
   * a waiting question covers what came after the answer before it.
   */
  private currentTarget(since = 0, forced?: string): ReplyTarget {
    const transcript = this.state.transcript;
    const turn = latestClientTurn(since > 0 ? transcript.slice(since) : transcript);
    const previous = since > 0 ? ([...transcript.slice(0, since)].reverse().find((l) => !l.own)?.text ?? '') : turn.previous;
    // "Amit, send him the file. Okay. We are worried about speed." asks about speed only.
    const lines = [...turn.lines];
    while (lines.length > 1 && this.quiet.has(lines[0]!)) lines.shift();
    const turnText = lines.map((l) => l.text).join(' ');
    const focus = forced ?? (turnText || (since > 0 ? '' : this.latestClientText));
    const intent = analyseIntent(focus, previous);
    const thread = intent.followUp ? this.threadContext() : '';
    // A follow-up ("And for mobile?") is searched together with what it follows.
    const query = intent.followUp && previous ? `${previous} ${focus}` : focus;
    const hits = this.knowledge.search(query);
    const codeHits = this.code.search(query, 4);
    return {
      focus,
      guidance: [intentGuidance(intent, previous), thread].filter(Boolean).join('\n'),
      labels: intentLabels(intent),
      knowledge: formatPassages(hits, LIMITS.knowledgeChars),
      sources: [...new Set(hits.map((h) => h.passage.docName))],
      code: formatEvidence(codeHits, LIMITS.codeChars),
      codeSources: evidenceSources(codeHits),
    };
  }

  /**
   * A follow-up builds on the answer on screen: the question it answered,
   * the short reply shown, and what the owner said since (THREAD_CHARS at most).
   */
  private threadContext(): string {
    if (!this.currentId || !hasReplies(this.state.suggestions)) return '';
    const shown = this.state.suggestions.short ?? this.state.suggestions.safe ?? '';
    const said = this.state.transcript
      .filter((l) => l.own && l.at >= this.currentSince)
      .map((l) => l.text)
      .join(' ');
    const text = `This follows up the earlier question "${this.state.lastClientText}". The reply I was shown: "${shown}".${said ? ` What I have said since: "${said}".` : ''} Build on that; do not repeat it.`;
    return text.length > THREAD_CHARS ? `${text.slice(0, THREAD_CHARS - 1)}…` : text;
  }

  /**
   * Ask for replies. An automatic request never takes the place of an
   * answer the owner can still read: its question waits in the queue and is
   * answered in the background. `again` writes the same question's answer
   * once more (after a style change); `refine` rewrites it in place.
   */
  private suggest(opts: { prepared?: PreparedAnswer | null; auto?: boolean; refine?: RefineKind; again?: boolean; allowSkip?: boolean; focus?: string } = {}): void {
    const refine = opts.refine && this.target ? opts.refine : undefined;
    const again = !refine && opts.again === true && this.target !== null;
    const automatic = opts.auto === true && !refine;
    const showing = hasReplies(this.state.suggestions);
    // An answer on screen is never replaced automatically, and neither is one still being written for the
    // screen (its first words may be seconds away on a slow provider): the new question waits in the queue.
    const writing = this.currentId !== null && this.state.suggesting && !this.state.refining;
    if (automatic && (showing || writing)) {
      if (writing && !showing) this.deps.diag?.event('suggest.kept-writing');
      this.queueQuestion(opts.prepared ?? null, opts.allowSkip === true);
      return;
    }
    const target = refine || again ? this.target! : { ...this.currentTarget(0, opts.focus), allowSkip: automatic && opts.allowSkip === true };

    if (automatic) {
      // Already answered, or already waiting: no second answer for the same words.
      if (this.isKnownQuestion(target.focus)) {
        this.deps.diag?.event('suggest.skipped', { why: 'duplicate' });
        return;
      }
      // The same client words answered again by the automatic trigger would only flicker the screen.
      if (target.focus === this.lastAsked && !this.state.error) return;
    }

    // Suggest now for a new question: the answer on screen goes to the history, not lost.
    if (!refine && !again && showing && !isSameTurn(this.state.lastClientText, target.focus)) this.archiveCurrent('ready');

    if (!refine && !again) this.lastAsked = opts.auto ? target.focus : '';
    const keep = refine || again ? this.currentId : null;
    // A question still being written for the screen has nothing readable yet: its answer is replaced.
    if (!keep && this.currentId) {
      this.stopRun(this.currentId);
      this.targets.delete(this.currentId);
      this.coverage.delete(this.currentId);
    }
    const id = keep ?? newId();
    if (!keep) {
      this.currentId = id;
      this.currentSince = this.deps.now();
      this.ownerSpoke = false;
      this.repliesSince = 0;
    }
    this.target = target;
    this.targets.set(id, target);
    if (!keep) this.coverage.set(id, this.state.transcript.length);

    const prepared = refine
      ? this.state.prepared
      : opts.prepared !== undefined
        ? opts.prepared
        : (matchPrepared(this.latestClientText, this.prepared) ?? matchPrepared(target.focus, this.prepared));
    const current = this.state.suggestions;
    this.set({
      // Rewritten replies take the place of the old ones only once they arrive.
      suggestions: refine ? current : {},
      suggesting: true,
      error: null,
      errorKind: null,
      aiNotice: null,
      provider: null,
      lastClientText: target.focus,
      prepared,
      skipped: null,
      skippedWhy: null,
      intent: target.labels,
      refining: refine ?? null,
      replyMs: null,
      sources: target.sources,
      codeSources: target.codeSources,
      currentId: id,
    });
    this.deps.diag?.event('suggest.request', { auto: automatic, refine: Boolean(refine) });
    this.generate(id, target, { auto: automatic, refine, current });
  }

  /** Write the replies for one answer into whichever list it is in now. */
  private generate(id: string, target: ReplyTarget, o: { auto: boolean; refine?: RefineKind; current: Suggestions }): void {
    this.runs.get(id)?.abort();
    const abort = new AbortController();
    this.runs.set(id, abort);
    const alive = () => this.runs.get(id) === abort;
    // Automatic replies are timed from when the client stopped talking.
    const lastClient = [...this.state.transcript].reverse().find((l) => !l.own);
    const requestedAt = this.deps.now();
    const startedAt = o.auto && !o.refine && lastClient ? Math.min(lastClient.at, requestedAt) : requestedAt;
    const user = buildSuggestUser(this.state.transcript, target.focus, {
      guidance: target.guidance,
      knowledge: target.knowledge,
      code: target.code,
      hindi: this.state.hindi,
      refine: o.refine ? { kind: o.refine, current: o.current } : undefined,
      meetingMemory: this.earlierNotes(),
      allowSkip: target.allowSkip === true && !o.refine,
    });
    let text = '';
    let timed = false;
    let declined: string | null = null;
    void (async () => {
      try {
        const settings = await this.deps.getSettings();
        if (!alive()) return;
        await this.deps.run(
          'live',
          { system: this.system, user, maxTokens: MAX_TOKENS.suggest, signal: abort.signal },
          settings,
          {
            onDelta: (t) => {
              if (!alive()) return;
              text += t;
              if (target.allowSkip && !o.refine) {
                declined = parseSkip(text);
                if (declined !== null || /^\s*[*_]*S?K?I?P?$/i.test(text)) return;
              }
              const parsed = parseSuggestions(text);
              if (o.refine && Object.keys(parsed).length === 0) return;
              // A rewrite asks for new replies only; the Hindi meaning of the client's words stays.
              if (o.refine && o.current.hindi && !parsed.hindi) parsed.hindi = o.current.hindi;
              const first = !timed && Object.keys(parsed).length > 0;
              if (first) {
                timed = true;
                this.deps.diag?.timing('suggest.firstReply', this.deps.now() - startedAt);
                this.deps.diag?.timing('ai.firstToken', this.deps.now() - requestedAt);
              }
              this.patchCard(id, first ? { suggestions: parsed, replyMs: this.deps.now() - startedAt } : { suggestions: parsed });
            },
            onProvider: (provider) => {
              if (alive()) this.patchCard(id, { provider });
            },
            onStatus: (status) => {
              if (alive()) this.onAiStatus(status);
            },
          },
        );
        if (alive() && declined !== null) {
          this.decline(id, target.focus, declined || 'not meant for you');
          return;
        }
        if (alive()) {
          this.deps.diag?.timing('suggest.total', this.deps.now() - requestedAt);
          // A reply that started like "SK…" but was not a skip is shown in full now.
          if (target.allowSkip && !timed) this.patchCard(id, { suggestions: parseSuggestions(text) });
          this.patchCard(id, { suggesting: false });
        }
      } catch (error) {
        if (!alive()) return;
        this.deps.diag?.event('ai.failed', { reason: error instanceof ProviderError ? (error.status ?? error.kind ?? 'network').toString() : 'network' });
        this.patchCard(id, { suggesting: false, error: errorMessage(error) || null });
      } finally {
        if (this.runs.get(id) === abort) this.runs.delete(id);
        // The next waiting answer starts only now: waiting answers are written one at a time.
        this.pumpPending();
      }
    })();
  }

  /**
   * Waiting answers are written one at a time, oldest first, so a burst of
   * questions never turns into a burst of requests (and rate limits).
   */
  private pumpPending(): void {
    if (this.state.phase !== 'live') return;
    if (this.state.pending.some((c) => this.runs.has(c.id))) return;
    const next = this.state.pending.find((c) => !this.runs.has(c.id) && !hasReplies(c.suggestions) && !c.error);
    const target = next ? this.targets.get(next.id) : undefined;
    if (next && target) this.generate(next.id, target, { auto: true, current: {} });
  }

  /** An answer brought to the screen that has not been written yet is written now. */
  private ensureRunning(card: SuggestionCard): void {
    if (this.runs.has(card.id) || hasReplies(card.suggestions) || card.error) return;
    const target = this.targets.get(card.id);
    if (!target) return;
    this.patchCard(card.id, { suggesting: true });
    this.generate(card.id, target, { auto: true, current: {} });
  }

  /** A calm note while the AI recovers, so a hiccup is not mistaken for a lost meeting. */
  private onAiStatus(status: AiStatus): void {
    const name = PROVIDER_NAMES[status.provider];
    this.deps.diag?.event(`ai.${status.kind}`, {
      provider: status.provider,
      ...('reason' in status ? { reason: status.reason } : {}),
      ...('to' in status ? { to: status.to } : {}),
      ...('attempt' in status ? { attempt: status.attempt } : {}),
    });
    const text =
      status.kind === 'retry'
        ? `${name} is slow. Trying again…`
        : status.kind === 'slow'
          ? `${name} is slow. Trying another way…`
          : status.kind === 'switch'
            ? `${name} did not answer. Switching to ${PROVIDER_NAMES[status.to]}…`
            : `Answered by ${name} after a hiccup.`;
    this.set({ aiNotice: { kind: status.kind === 'recovered' ? 'ok' : 'info', text } });
  }

  // ---- Answers: the one on screen, the questions waiting, the ones before.

  private resetCards(): void {
    this.cancelTrigger();
    for (const abort of this.runs.values()) abort.abort();
    this.runs.clear();
    this.targets.clear();
    this.coverage.clear();
    this.currentId = null;
    this.currentSince = 0;
    this.ownerSpoke = false;
    this.repliesSince = 0;
  }

  private stopRun(id: string): void {
    this.runs.get(id)?.abort();
    this.runs.delete(id);
  }

  /** An answer for this question is on screen, waiting, or was shown a moment ago. */
  private isKnownQuestion(focus: string): boolean {
    const now = this.deps.now();
    const known: string[] = [];
    if (this.currentId && hasReplies(this.state.suggestions)) known.push(this.state.lastClientText);
    known.push(...this.state.pending.map((c) => c.question));
    known.push(...this.state.history.filter((c) => now - c.createdAt < DUPLICATE_WINDOW_MS).map((c) => c.question));
    if (this.state.pinned) known.push(this.state.pinned.question);
    return known.some((question) => isRepeat(focus, question));
  }

  /**
   * A new question while an answer is on screen: answer it in the background
   * and keep it waiting. It covers only what the client said after the
   * answer before it. A waiting question whose answer has not started yet
   * grows into the longer question instead of starting another; one already
   * being written is never thrown away (a slow provider may be seconds from
   * its first words) and the new words get their own waiting card.
   */
  private queueQuestion(prepared: PreparedAnswer | null, allowSkip = false): void {
    const now = this.deps.now();
    const fresh = this.state.pending.filter((c) => now - c.createdAt < PENDING_MAX_AGE_MS);
    const last = fresh.at(-1);
    const supersede = last !== undefined && !hasReplies(last.suggestions) && !this.runs.has(last.id) && !last.error;
    const before = supersede ? fresh.at(-2) : last;
    const since = (before ? this.coverage.get(before.id) : undefined) ?? this.coverage.get(this.currentId ?? '') ?? 0;
    const target = { ...this.currentTarget(since), allowSkip };
    if (!target.focus.trim()) return;
    if (this.isKnownQuestion(target.focus)) {
      this.deps.diag?.event('suggest.skipped', { why: 'duplicate' });
      return;
    }

    let id: string;
    let pending: SuggestionCard[];
    if (supersede && last) {
      id = last.id;
      pending = fresh.map((c) => (c.id === id ? { ...c, question: target.focus, suggestions: {}, suggesting: true, error: null, status: 'pending' as CardStatus } : c));
    } else {
      id = newId();
      let list = fresh;
      if (list.length >= MAX_PENDING) {
        const [dropped, ...rest] = list;
        list = rest;
        // Never lost silently: it stays in the history as missed, and can still be shown and answered.
        if (dropped) {
          this.retire({ ...dropped, suggesting: this.runs.has(dropped.id), status: 'missed' });
          this.deps.diag?.event('card.missed', { why: 'queue-full' });
        }
      }
      pending = [
        ...list,
        {
          id,
          question: target.focus,
          suggestions: {},
          status: 'pending',
          provider: null,
          replyMs: null,
          sources: target.sources,
          codeSources: target.codeSources,
          intent: target.labels,
          prepared,
          suggesting: true,
          error: null,
          createdAt: now,
        },
      ];
    }
    this.lastAsked = target.focus;
    this.targets.set(id, target);
    this.coverage.set(id, this.state.transcript.length);
    this.set({ pending });
    this.deps.diag?.event('card.pending', { waiting: pending.length });
    this.pumpPending();
  }

  /** Put a card in the history (newest first) and forget what it needed. */
  private retire(card: SuggestionCard): void {
    const history = trim([card, ...this.state.history.filter((c) => c.id !== card.id)], MAX_HISTORY);
    for (const old of this.state.history) if (!history.some((c) => c.id === old.id)) this.forget(old.id);
    this.set({ history });
  }

  private forget(id: string): void {
    if (id === this.currentId || this.state.pinned?.id === id || this.state.pending.some((c) => c.id === id)) return;
    this.stopRun(id);
    this.targets.delete(id);
    this.coverage.delete(id);
  }

  /** Send changes about one answer to wherever that answer is now. */
  private patchCard(id: string, patch: Partial<Pick<SuggestionCard, 'suggestions' | 'provider' | 'replyMs' | 'suggesting' | 'error'>>): void {
    if (id === this.currentId) {
      const top: Partial<SessionState> = {};
      if (patch.suggestions !== undefined) {
        top.suggestions = patch.suggestions;
        if (this.repliesSince === 0 && hasReplies(patch.suggestions)) this.repliesSince = this.deps.now();
      }
      if (patch.provider !== undefined) top.provider = patch.provider;
      if (patch.replyMs !== undefined) top.replyMs = patch.replyMs;
      if (patch.suggesting !== undefined) {
        top.suggesting = patch.suggesting;
        if (!patch.suggesting) top.refining = null;
      }
      if (patch.error !== undefined) {
        top.error = patch.error;
        top.errorKind = patch.error ? 'ai' : null;
      }
      this.set(top);
      return;
    }
    const update = (c: SuggestionCard): SuggestionCard => (c.id === id ? { ...c, ...patch, status: patch.suggesting === false && c.status === 'pending' ? 'ready' : c.status } : c);
    if (this.state.pinned?.id === id) this.set({ pinned: update(this.state.pinned) });
    else if (this.state.pending.some((c) => c.id === id)) this.set({ pending: this.state.pending.map(update) });
    else if (this.state.history.some((c) => c.id === id)) this.set({ history: this.state.history.map(update) });
  }

  /** The answer on screen as a card. */
  private currentCard(status: CardStatus): SuggestionCard | null {
    if (!this.currentId) return null;
    return {
      id: this.currentId,
      question: this.state.lastClientText,
      suggestions: this.state.suggestions,
      status,
      provider: this.state.provider,
      replyMs: this.state.replyMs,
      sources: this.state.sources,
      codeSources: this.state.codeSources,
      intent: this.state.intent,
      prepared: this.state.prepared,
      suggesting: this.state.suggesting,
      error: this.state.error,
      createdAt: this.currentSince,
    };
  }

  /** Nothing on screen: the session listens for the next question. */
  private clearScreen(): void {
    this.currentId = null;
    this.target = null;
    this.ownerSpoke = false;
    this.repliesSince = 0;
    this.set({
      suggestions: {},
      suggesting: false,
      provider: null,
      replyMs: null,
      prepared: null,
      sources: [],
      codeSources: [],
      intent: [],
      refining: null,
      error: null,
      errorKind: null,
      currentId: null,
    });
  }

  /** Take the answer off the screen into the history (an answer with nothing to read is dropped). */
  private archiveCurrent(status: CardStatus): void {
    const card = this.currentCard(status);
    if (!card) return;
    // A rewrite or an answer still being written stops here; what has arrived stays.
    if (card.suggesting) this.stopRun(card.id);
    if (hasReplies(card.suggestions)) {
      this.retire({ ...card, suggesting: false });
      this.deps.diag?.event(`card.${status}`);
    } else {
      this.stopRun(card.id);
      this.targets.delete(card.id);
      this.coverage.delete(card.id);
    }
    this.clearScreen();
  }

  /** Put a waiting or earlier answer on screen. */
  private showCard(card: SuggestionCard): void {
    this.currentId = card.id;
    this.currentSince = this.deps.now();
    this.ownerSpoke = false;
    this.repliesSince = hasReplies(card.suggestions) ? this.deps.now() : 0;
    this.target = this.targets.get(card.id) ?? null;
    this.set({
      suggestions: card.suggestions,
      lastClientText: card.question,
      provider: card.provider,
      replyMs: card.replyMs,
      sources: card.sources,
      codeSources: card.codeSources,
      intent: card.intent,
      prepared: card.prepared,
      suggesting: card.suggesting,
      error: card.error,
      errorKind: card.error ? 'ai' : null,
      aiNotice: null,
      refining: null,
      skipped: null,
      skippedWhy: null,
      currentId: card.id,
    });
    this.ensureRunning(card);
  }

  /** The next question that is still worth answering comes to the screen. */
  private promoteNext(): void {
    const now = this.deps.now();
    const waiting = this.state.pending.filter((c) => now - c.createdAt < PENDING_MAX_AGE_MS);
    for (const old of this.state.pending) {
      if (waiting.includes(old)) continue;
      this.retire({ ...old, suggesting: this.runs.has(old.id), status: 'missed' });
      this.deps.diag?.event('card.missed', { why: 'too-old' });
    }
    const [next, ...rest] = waiting;
    this.set({ pending: rest });
    if (next) {
      this.showCard(next);
      this.deps.diag?.event('card.shown', { waiting: rest.length });
    }
    this.pumpPending();
  }

  /** The owner used this answer: it goes to the history and the next waiting question comes up. */
  markUsed(): void {
    if (this.state.phase !== 'live' || !this.currentId) return;
    this.archiveCurrent('used');
    this.promoteNext();
  }

  /** The owner does not want this answer. */
  dismissSuggestion(): void {
    if (this.state.phase !== 'live' || !this.currentId) return;
    this.archiveCurrent('dismissed');
    this.promoteNext();
  }

  /** Keep this answer in its own place until it is unpinned; the screen is free for the next question. */
  pin(): void {
    const card = this.currentCard('pinned');
    if (this.state.phase !== 'live' || !card || !hasReplies(card.suggestions)) return;
    if (this.state.pinned) this.retire({ ...this.state.pinned, status: 'ready' });
    // Its request keeps writing into the pinned card if it has not finished.
    this.set({ pinned: card });
    this.deps.diag?.event('card.pinned');
    this.clearScreen();
    this.promoteNext();
  }

  unpin(): void {
    const pinned = this.state.pinned;
    if (!pinned) return;
    this.set({ pinned: null });
    if (hasReplies(this.state.suggestions) || this.state.suggesting) this.retire({ ...pinned, status: 'ready' });
    else {
      this.setAsideUnread();
      this.showCard({ ...pinned, status: 'displayed' });
    }
  }

  /** Bring a waiting or earlier answer to the screen; the one on screen goes to the history, not lost. */
  showSuggestion(id: string): void {
    if (this.state.phase !== 'live') return;
    const card = this.state.pending.find((c) => c.id === id) ?? this.state.history.find((c) => c.id === id);
    if (!card) return;
    const fromPending = this.state.pending.some((c) => c.id === id);
    this.set({
      pending: fromPending ? this.state.pending.filter((c) => c.id !== id) : this.state.pending,
      history: fromPending ? this.state.history : this.state.history.filter((c) => c.id !== id),
    });
    if (hasReplies(this.state.suggestions)) this.archiveCurrent('ready');
    else this.setAsideUnread();
    this.showCard(card);
    this.deps.diag?.event('card.browsed');
  }

  /**
   * The screen is needed for another card while its answer has nothing to read yet. One still
   * being written goes back to the front of the queue and keeps being written (never dropped
   * silently); one with nothing to come (an error, or no question) is let go.
   */
  private setAsideUnread(): void {
    const id = this.currentId;
    if (!id) return;
    const unfinished = this.currentCard('pending');
    if (unfinished && unfinished.question.trim() && !unfinished.error && (unfinished.suggesting || this.runs.has(id))) {
      let pending = [unfinished, ...this.state.pending];
      if (pending.length > MAX_PENDING) {
        const overflow = pending.at(-1)!;
        pending = pending.slice(0, MAX_PENDING);
        this.retire({ ...overflow, suggesting: this.runs.has(overflow.id), status: 'missed' });
        this.deps.diag?.event('card.missed', { why: 'queue-full' });
      }
      this.set({ pending });
    } else {
      this.stopRun(id);
      this.targets.delete(id);
      this.coverage.delete(id);
    }
    this.currentId = null;
  }

  async quickType(rough: string): Promise<void> {
    const note = rough.trim();
    if (!note || this.state.phase !== 'live') return;
    this.quickAbort?.abort();
    const abort = new AbortController();
    this.quickAbort = abort;
    const current = () => this.quickAbort === abort;
    this.set({ quickType: { rough: note, result: '', busy: true }, error: null });
    let text = '';
    try {
      const settings = await this.deps.getSettings();
      await this.deps.run(
        'live',
        {
          system: this.system,
          user: buildQuickTypeUser(
            this.state.transcript,
            latestClientTurn(this.state.transcript).text || this.latestClientText,
            note,
            this.earlierNotes(),
          ),
          maxTokens: MAX_TOKENS.quickType,
          signal: abort.signal,
        },
        settings,
        {
          onDelta: (t) => {
            if (!current()) return;
            text += t;
            this.set({ quickType: { rough: note, result: text, busy: true } });
          },
          onProvider: () => {},
        },
      );
      if (current()) this.set({ quickType: { rough: note, result: text.trim(), busy: false } });
    } catch (error) {
      if (!current()) return;
      this.set({ quickType: { rough: note, result: text.trim(), busy: false }, error: errorMessage(error) || null, errorKind: 'ai' });
    }
  }

  /**
   * Ask about a screenshot the owner chose to send. The picture goes to the
   * screen-question provider with this call's context, and is not stored.
   */
  async askScreen(image: string, question: string): Promise<void> {
    if (this.state.phase !== 'live' || !image) return;
    this.screenAbort?.abort();
    const abort = new AbortController();
    this.screenAbort = abort;
    const current = () => this.screenAbort === abort;
    const q = question.trim() || 'What should I say about this?';
    this.set({ screen: { question: q, answer: '', say: '', busy: true }, error: null });
    let text = '';
    try {
      const settings = await this.deps.getSettings();
      await this.deps.run(
        'screen',
        { system: this.system, user: buildScreenUser(this.state.transcript, q), images: [image], maxTokens: MAX_TOKENS.screen, signal: abort.signal },
        settings,
        {
          onDelta: (t) => {
            if (!current()) return;
            text += t;
            this.set({ screen: { question: q, ...splitScreenAnswer(text), busy: true } });
          },
          onProvider: () => {},
        },
      );
      if (current()) this.set({ screen: { question: q, ...splitScreenAnswer(text), busy: false } });
    } catch (error) {
      if (!current()) return;
      this.set({ screen: { question: q, ...splitScreenAnswer(text), busy: false }, error: errorMessage(error) || null, errorKind: 'ai' });
    }
  }

  dismissScreen(): void {
    this.screenAbort?.abort();
    this.screenAbort = null;
    this.set({ screen: null });
  }

  /**
   * The owner pressed the microphone button. The reply it will change is
   * kept as it is now, so later replies cannot change what was asked about.
   */
  voiceStart(mode: VoiceMode, target: VoiceTarget): void {
    if (this.state.phase !== 'live') return;
    this.voiceAbort?.abort();
    this.voiceAbort = null;
    const original = mode === 'refine' ? (this.state.suggestions[target] ?? '') : '';
    this.set({
      voice: { mode, target, original, phase: 'recording', heard: '', language: null, instruction: '', answer: '', error: null },
    });
  }

  private patchVoice(patch: Partial<VoiceState>): void {
    if (this.state.voice) this.set({ voice: { ...this.state.voice, ...patch } });
  }

  /** Words heard so far, while the owner is still speaking. */
  voicePartial(heard: string): void {
    if (this.state.voice?.phase === 'recording') this.patchVoice({ heard });
  }

  /** Recording stopped; the words are being worked out. `preparing`: the speech model is still downloading. */
  voiceTranscribing(preparing = false): void {
    if (this.state.voice) this.patchVoice({ phase: 'transcribing', preparing });
  }

  voiceLanguage(language: SpokenLanguage): void {
    if (this.state.voice) this.patchVoice({ language });
  }

  voiceFailed(error: string): void {
    if (this.state.voice) this.patchVoice({ phase: 'error', error, preparing: false });
  }

  /** The final words: ask the AI for the English answer. */
  voiceHeard(heard: string): void {
    const text = heard.replace(/\s+/g, ' ').trim();
    if (!this.state.voice) return;
    if (!text) {
      this.voiceFailed('SARTHI did not catch any words. Press the microphone and speak again.');
      return;
    }
    this.patchVoice({ heard: text, preparing: false });
    this.voiceAsk();
  }

  /** Ask again with the same words (after an error, or for a different wording). */
  voiceRetry(): void {
    if (this.state.voice?.heard && this.state.phase === 'live') this.voiceAsk();
  }

  /** Stop and forget the spoken instruction. The suggested replies stay as they are. */
  voiceCancel(): void {
    this.voiceAbort?.abort();
    this.voiceAbort = null;
    if (this.state.voice) this.set({ voice: null });
  }

  private voiceAsk(): void {
    const voice = this.state.voice;
    if (!voice) return;
    this.voiceAbort?.abort();
    const abort = new AbortController();
    this.voiceAbort = abort;
    const current = () => this.voiceAbort === abort;
    this.patchVoice({ phase: 'thinking', instruction: '', answer: '', error: null });
    const user = buildVoiceUser({
      mode: voice.mode,
      transcript: this.state.transcript,
      clientSaid: this.target?.focus || latestClientTurn(this.state.transcript).text || this.latestClientText,
      original: voice.original,
      heard: voice.heard,
      language: voice.language,
      knowledge: [this.target?.knowledge, this.target?.code].filter(Boolean).join('\n\n'),
    });
    let text = '';
    void (async () => {
      try {
        const settings = await this.deps.getSettings();
        if (!current()) return;
        await this.deps.run(
          'live',
          { system: this.system, user, maxTokens: MAX_TOKENS.voice, signal: abort.signal },
          settings,
          {
            onDelta: (t) => {
              if (!current()) return;
              text += t;
              this.patchVoice(parseVoiceAnswer(text));
            },
            onProvider: () => {},
          },
        );
        if (!current()) return;
        const result = parseVoiceAnswer(text);
        if (result.answer) this.patchVoice({ ...result, phase: 'done' });
        else this.voiceFailed('The answer came back empty. Press Retry.');
      } catch (error) {
        if (!current()) return;
        const message = errorMessage(error);
        if (message) this.voiceFailed(message);
      }
    })();
  }

  /**
   * Notes of the stretches that reach back before the recent conversation
   * sent with a reply, bounded in size. Empty in the first stretch of a meeting.
   */
  private earlierNotes(): string {
    const meeting = this.meeting;
    if (!meeting?.segments?.length) return '';
    // The first line the recent conversation window still shows.
    let chars = 0;
    let windowStart = meeting.transcript.length;
    while (windowStart > 0) {
      const line = meeting.transcript[windowStart - 1]!;
      chars += line.speaker.length + line.text.length + 3;
      if (chars > LIMITS.liveTranscriptChars) break;
      windowStart--;
    }
    return meetingMemory(meeting.segments.filter((seg) => seg.from < windowStart), meeting.startedAt);
  }

  private scheduleSegmentCheck(): void {
    if (this.segmentTimer) clearTimeout(this.segmentTimer);
    this.segmentTimer = setTimeout(() => {
      this.segmentTimer = null;
      if (this.state.phase !== 'live') return;
      this.checkSegments();
      this.scheduleSegmentCheck();
    }, SEGMENT_CHECK_MS);
  }

  private stopSegments(): void {
    if (this.segmentTimer) clearTimeout(this.segmentTimer);
    this.segmentTimer = null;
    this.segmentAbort?.abort();
    this.segmentAbort = null;
  }

  /** Sum up a stretch of the meeting in the background when one is due. Never blocks or ends the meeting. */
  private checkSegments(): void {
    const meeting = this.meeting;
    if (!meeting || this.state.phase !== 'live' || this.segmentAbort) return;
    const now = this.deps.now();
    const retry = retryDue(meeting.segments, now);
    if (retry) {
      this.writeSegment(retry);
      return;
    }
    const busy = this.state.suggesting || this.runs.size > 0;
    const due = dueSegment(meeting.transcript, meeting.segments, now, busy);
    if (!due) return;
    const lines = meeting.transcript.slice(due.from, due.to);
    const segment: MeetingSegment = {
      id: newId(), from: due.from, to: due.to, startedAt: lines[0]!.at, endedAt: lines[lines.length - 1]!.at, notes: null, status: 'pending', attempts: 0,
    };
    this.meeting = { ...meeting, segments: [...(meeting.segments ?? []), segment] };
    this.writeSegment(segment);
  }

  private patchSegment(id: string, patch: Partial<MeetingSegment>): void {
    if (!this.meeting) return;
    this.meeting = { ...this.meeting, segments: (this.meeting.segments ?? []).map((seg) => (seg.id === id ? { ...seg, ...patch } : seg)) };
    this.scheduleSave();
    if (this.state.phase === 'live') this.set({ meeting: this.meeting });
  }

  private writeSegment(segment: MeetingSegment): void {
    const meeting = this.meeting!;
    const abort = new AbortController();
    this.segmentAbort = abort;
    const timer = setTimeout(() => abort.abort(), SEGMENT_TIMEOUT_MS);
    const lines = meeting.transcript.slice(segment.from, segment.to);
    const { system, user } = buildSegmentPrompt(lines, {
      clientName: this.memory?.client.name,
      minuteFrom: Math.max(0, Math.round((segment.startedAt - meeting.startedAt) / 60_000)),
      minuteTo: Math.max(0, Math.round((segment.endedAt - meeting.startedAt) / 60_000)),
    });
    const started = this.deps.now();
    this.deps.diag?.event('segment.start', { lines: lines.length, attempt: segment.attempts + 1 });
    let text = '';
    void (async () => {
      try {
        const settings = await this.deps.getSettings();
        await this.deps.run('summary', { system, user, maxTokens: SEGMENT_MAX_TOKENS, signal: abort.signal }, settings, {
          onDelta: (t) => (text += t),
          onProvider: () => {},
        });
        const notes = cleanSegmentNotes(text);
        if (!notes) throw new Error('empty notes');
        this.patchSegment(segment.id, { notes, status: 'done', retryAt: undefined });
        this.deps.diag?.timing('segment.total', this.deps.now() - started);
      } catch {
        // Ended while writing: the stretch stays pending and is not counted as a failure.
        if (this.state.phase !== 'live' || this.segmentAbort !== abort) return;
        const attempts = segment.attempts + 1;
        this.patchSegment(segment.id, { status: 'failed', attempts, retryAt: this.deps.now() + retryWait(attempts) });
        this.deps.diag?.event('segment.failed', { attempt: attempts });
      } finally {
        clearTimeout(timer);
        if (this.segmentAbort === abort) this.segmentAbort = null;
      }
    })();
  }

  /**
   * Stop the meeting and save the transcript, then write the notes. Resolves
   * when the notes are done (or failed); the transcript is safe before that.
   * Use `endNow` to carry on without waiting for the notes.
   */
  async end(): Promise<Meeting> {
    const meeting = await this.endNow();
    await this.summaryDone;
    return this.meeting ?? meeting;
  }

  /**
   * Stop the meeting and save the transcript. The notes are written in the
   * background, so a slow AI model never keeps the owner from starting the
   * next session: the meeting is already "ended" and safe.
   */
  async endNow(): Promise<Meeting> {
    if (!this.meeting) throw new Error('No meeting is running.');
    if (this.state.phase === 'ended' || this.state.phase === 'ending') return this.meeting;
    this.set({ phase: 'ending', suggesting: false });
    this.resetCards();
    this.quickAbort?.abort();
    this.screenAbort?.abort();
    this.voiceAbort?.abort();

    this.stopSegments();
    this.meeting = { ...this.meeting, endedAt: this.deps.now() };
    this.saveDraft();
    await this.saving;

    const hasLines = this.meeting.transcript.length > 0;
    this.set({ phase: 'ended', meeting: this.meeting, error: null, errorKind: null, summarising: hasLines });
    this.summaryDone = hasLines ? this.writeSummary(this.meeting) : Promise.resolve();
    return this.meeting;
  }

  /** The notes for a saved meeting, written in the background. Failing here never loses the meeting. */
  private async writeSummary(saved: Meeting): Promise<void> {
    this.deps.diag?.event('summary.start');
    const started = this.deps.now();
    try {
      const done = await summarise(this.deps, saved);
      this.meeting = done;
      this.deps.diag?.timing('summary.total', this.deps.now() - started);
      this.set({ meeting: done, summarising: false });
    } catch (e) {
      this.deps.diag?.event('summary.failed');
      this.set({
        summarising: false,
        error: `The meeting is saved, but the summary could not be written. ${errorMessage(e)}`.trim(),
        errorKind: 'ai',
      });
    }
  }
}
