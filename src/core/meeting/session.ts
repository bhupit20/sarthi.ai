import { NoApiKeyError, ProviderError, isAbort } from '../ai/providers';
import type { runJob } from '../ai/run';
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
import { analyseIntent, intentGuidance, intentLabels } from './intent';
import { matchPrepared, type PreparedAnswer } from './prepared';
import {
  buildFollowUpPrompt, buildQuickTypeUser, buildScreenUser, splitEmail, buildSuggestUser, buildSummaryPrompt, buildSystem, parseSuggestions, splitScreenAnswer, splitSummary,
  type Memory, type RefineKind,
} from './prompts';
import { latestClientTurn } from './turns';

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
}

export interface SessionDeps {
  db: Db;
  getSettings(): Promise<Settings>;
  getProfile(): Promise<Profile>;
  getPrepared?(): Promise<PreparedAnswer[]>;
  run: typeof runJob;
  now(): number;
}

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

/** Write (or rewrite) the summary of a saved meeting. Throws if the AI call fails. */
export async function summarise(deps: SessionDeps, meeting: Meeting): Promise<Meeting> {
  const memory = await loadMemory(deps, meeting);
  const settings = await deps.getSettings();
  const { system, user } = buildSummaryPrompt(memory, meeting.transcript);
  let text = '';
  await deps.run('summary', { system, user, maxTokens: MAX_TOKENS.summary }, settings, {
    onDelta: (t) => (text += t),
    onProvider: () => {},
  });
  const { summary, practice, review } = splitSummary(text);
  const done: Meeting = { ...meeting, endedAt: meeting.endedAt ?? deps.now(), summary: summary || null, practice };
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
  intent: [],
  refining: null,
  style: 'natural',
  replyMs: null,
  sources: [],
  codeSources: [],
  screen: null,
  hindi: false,
  voice: null,
};

/** What the replies on screen answer, kept so they can be rewritten. */
interface ReplyTarget {
  focus: string;
  guidance: string;
  labels: string[];
  /** Matching passages from the owner's documents, ready for the prompt. */
  knowledge: string;
  sources: string[];
  /** Matching code from this client's projects, ready for the prompt. */
  code: string;
  codeSources: string[];
}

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
    const lastClient = [...meeting.transcript].reverse().find((l) => !l.own);
    this.latestClientText = lastClient?.text ?? '';
    this.target = null;
    this.lastAsked = '';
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
    if (this.target && (short || detailed || safe || this.state.suggesting)) this.suggest();
  }

  /** Show (or stop showing) the client's words in Hindi; the replies on screen are asked for again to add it. */
  setHindi(on: boolean): void {
    if (this.state.phase !== 'live' || on === this.state.hindi) return;
    this.set({ hindi: on });
    const { short, detailed, safe, hindi } = this.state.suggestions;
    if (on && !hindi && this.target && (short || detailed || safe || this.state.suggesting)) this.suggest();
  }

  setListening(listening: boolean): void {
    if (listening !== this.state.listening) this.set({ listening });
  }

  dismissError(): void {
    if (this.state.error) this.set({ error: null });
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
    this.saveDraft();
    this.set({ transcript: this.meeting.transcript, lineCount: this.meeting.transcript.length, meeting: this.meeting });
    if (line.own) return;
    this.latestClientText = line.text;
    if (this.state.phase !== 'live') return;
    // A prepared answer shows at once; it also means the remark needs a reply.
    const prepared = matchPrepared(line.text, this.prepared);
    // Judge the newest sentence on its own: small talk after a question keeps the replies on screen.
    const turn = latestClientTurn(this.meeting.transcript);
    const before = turn.lines.length > 1 ? turn.lines[turn.lines.length - 2]!.text : turn.previous;
    const intent = analyseIntent(line.text, before);
    if (prepared || this.replyToEverything || intent.needsReply) this.suggest({ prepared, auto: true });
    else this.set({ skipped: line.text });
  }

  /** Writes happen one after another so an older save can never land last. */
  private saveDraft(): void {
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

  /** What the client said since the owner last answered, and what it needs. */
  private currentTarget(): ReplyTarget {
    const turn = latestClientTurn(this.state.transcript);
    const focus = turn.text || this.latestClientText;
    const intent = analyseIntent(focus, turn.previous);
    // A follow-up ("And for mobile?") is searched together with what it follows.
    const query = intent.followUp && turn.previous ? `${turn.previous} ${focus}` : focus;
    const hits = this.knowledge.search(query);
    const codeHits = this.code.search(query, 4);
    return {
      focus,
      guidance: intentGuidance(intent, turn.previous),
      labels: intentLabels(intent),
      knowledge: formatPassages(hits, LIMITS.knowledgeChars),
      sources: [...new Set(hits.map((h) => h.passage.docName))],
      code: formatEvidence(codeHits, LIMITS.codeChars),
      codeSources: evidenceSources(codeHits),
    };
  }

  private suggest(opts: { prepared?: PreparedAnswer | null; auto?: boolean; refine?: RefineKind } = {}): void {
    const refine = opts.refine && this.target ? opts.refine : undefined;
    const target = refine ? this.target! : this.currentTarget();
    // The same client words answered again by the automatic trigger would only flicker the screen.
    if (opts.auto && !refine && target.focus === this.lastAsked && !this.state.error) return;
    if (!refine) this.lastAsked = opts.auto ? target.focus : '';
    this.target = target;

    const prepared = refine
      ? this.state.prepared
      : opts.prepared !== undefined
        ? opts.prepared
        : (matchPrepared(this.latestClientText, this.prepared) ?? matchPrepared(target.focus, this.prepared));
    const current = this.state.suggestions;

    this.suggestAbort?.abort();
    const abort = new AbortController();
    this.suggestAbort = abort;
    const seq = ++this.suggestSeq;
    const newest = () => seq === this.suggestSeq;
    // Automatic replies are timed from when the client stopped talking.
    const lastClient = [...this.state.transcript].reverse().find((l) => !l.own);
    const startedAt = opts.auto && !refine && lastClient ? Math.min(lastClient.at, this.deps.now()) : this.deps.now();
    let timed = false;
    this.set({
      // Rewritten replies take the place of the old ones only once they arrive.
      suggestions: refine ? current : {},
      suggesting: true,
      error: null,
      provider: null,
      lastClientText: target.focus,
      prepared,
      skipped: null,
      intent: target.labels,
      refining: refine ?? null,
      replyMs: null,
      sources: target.sources,
      codeSources: target.codeSources,
    });

    const transcript = this.state.transcript;
    const user = buildSuggestUser(transcript, target.focus, {
      guidance: target.guidance,
      knowledge: target.knowledge,
      code: target.code,
      hindi: this.state.hindi,
      refine: refine ? { kind: refine, current } : undefined,
    });
    let text = '';
    void (async () => {
      try {
        const settings = await this.deps.getSettings();
        if (!newest()) return;
        await this.deps.run(
          'live',
          { system: this.system, user, maxTokens: MAX_TOKENS.suggest, signal: abort.signal },
          settings,
          {
            onDelta: (t) => {
              if (!newest()) return;
              text += t;
              const parsed = parseSuggestions(text);
              if (refine && Object.keys(parsed).length === 0) return;
              // A rewrite asks for new replies only; the Hindi meaning of the client's words stays.
              if (refine && current.hindi && !parsed.hindi) parsed.hindi = current.hindi;
              const first = !timed && Object.keys(parsed).length > 0;
              if (first) timed = true;
              this.set(first ? { suggestions: parsed, replyMs: this.deps.now() - startedAt } : { suggestions: parsed });
            },
            onProvider: (provider) => {
              if (newest()) this.set({ provider });
            },
          },
        );
        if (newest()) this.set({ suggesting: false, refining: null });
      } catch (error) {
        if (!newest()) return;
        this.set({ suggesting: false, refining: null, error: errorMessage(error) || null });
      }
    })();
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
      this.set({ quickType: { rough: note, result: text.trim(), busy: false }, error: errorMessage(error) || null });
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
      this.set({ screen: { question: q, ...splitScreenAnswer(text), busy: false }, error: errorMessage(error) || null });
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

  /** Save the transcript, then write the summary. Always resolves once the transcript is safe. */
  async end(): Promise<Meeting> {
    if (!this.meeting) throw new Error('No meeting is running.');
    if (this.state.phase === 'ended') return this.meeting;
    this.set({ phase: 'ending', suggesting: false });
    this.suggestSeq++;
    this.suggestAbort?.abort();
    this.quickAbort?.abort();
    this.screenAbort?.abort();
    this.voiceAbort?.abort();

    this.meeting = { ...this.meeting, endedAt: this.deps.now() };
    this.saveDraft();
    await this.saving;

    let error: string | null = null;
    if (this.meeting.transcript.length > 0) {
      try {
        this.meeting = await summarise(this.deps, this.meeting);
      } catch (e) {
        error = `The meeting is saved, but the summary could not be written. ${errorMessage(e)}`.trim();
      }
    }
    this.set({ phase: 'ended', meeting: this.meeting, error });
    return this.meeting;
  }
}
