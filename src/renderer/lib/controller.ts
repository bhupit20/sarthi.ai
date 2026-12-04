import { liveWatch } from '../../core/audio/watch';
import { CALL_APP_NAMES, type DetectedCall } from '../../core/audio/calls';
import type { RefineKind } from '../../core/meeting/prompts';
import { MeetingSession, type SessionDeps, type SessionState } from '../../core/meeting/session';
import { speakable, SPEECH_RATES } from '../../core/meeting/speech';
import type { Meeting, ReadAloudMode, ReplyStyle } from '../../core/shared/types';
import { ListeningEngine, type EngineStatus } from '../audio/engine';
import { Transcriber, type TranscriberStatus } from '../audio/transcriber';
import { VOICE_MODEL } from '../audio/models';
import { VoiceRecorder } from '../audio/voice';
import { cleanTranscript } from '../../core/audio/transcript';
import { MAX_VOICE_MS, MIN_VOICE_MS, spokenLanguage, type VoiceMode, type VoiceTarget } from '../../core/meeting/voice';
import { Diagnostics, type DiagReport } from '../../core/diagnostics/diagnostics';
import { fallbackWarning } from '../../core/ai/coverage';
import { sarthi } from './bridge';
import { PublishThrottle, copilotView } from './copilotView';

export interface LiveSnapshot {
  session: SessionState | null;
  engine: EngineStatus;
  clientName: string;
  /** Nobody has spoken for a while: the call may have ended. */
  quiet?: boolean;
  /** The call app's meeting ended during the session (its name, "Zoom"). */
  callEnded?: string;
  /** How replies may be read aloud in this session. */
  readAloud?: ReadAloudMode;
  /** The text the Mac is reading aloud now, or '' / undefined. */
  speaking?: string;
  /** The speech model for spoken instructions (Hindi, Hinglish, English). */
  voiceModel?: TranscriberStatus;
  /** When the current spoken instruction started recording (ms), while recording. */
  voiceSince?: number;
  /** Only one AI provider has a key, so there is no fallback (the warning to show), or undefined. */
  noFallback?: string;
}

export const VOICE_MIC_HELP =
  'SARTHI cannot use your microphone. In System Settings → Privacy & Security → Microphone, turn SARTHI on, then try again.';
/** How often the words are worked out while the owner is still speaking. */
const VOICE_PARTIAL_MS = 1500;

const IDLE_ENGINE = (model: TranscriberStatus): EngineStatus => ({ call: 'off', mic: 'off', model, queued: 0 });

/**
 * One live session at a time: listening (call audio + microphone →
 * transcription) feeding the meeting session (replies, memory, summary).
 * Every change is published to the floating copilot.
 */
export class SessionController {
  readonly transcriber: Transcriber;
  /** A second speech model, only for the owner's spoken instructions, so call transcription never waits for it. */
  readonly voiceTranscriber: Transcriber;
  private recorder: VoiceRecorder;
  /** Increases with every spoken instruction; only the newest may touch the state. */
  private voiceSeq = 0;
  private voiceTimers: Array<ReturnType<typeof setTimeout>> = [];
  private session: MeetingSession | null = null;
  private engine: ListeningEngine | null = null;
  private stopSession: (() => void) | null = null;
  private snapshot: LiveSnapshot;
  private listeners = new Set<(s: LiveSnapshot) => void>();
  /**
   * When voice was last detected on the call audio or the microphone. Voice
   * detection, not transcription, so the silence rules still work while the
   * speech model is slow, restarting or has crashed.
   */
  private lastVoiceAt = 0;
  private quietTimer: ReturnType<typeof setInterval> | null = null;
  /** When the call app's meeting window went away (switching tabs hides it too), or null. */
  private callEndedAt: number | null = null;
  private callEndedApp: DetectedCall['app'] | null = null;
  private wordsPerMinute = SPEECH_RATES.normal;

  /** Counts and timings of this meeting (never words), for the diagnostics report. */
  readonly diag = new Diagnostics();
  private checks = 0;

  constructor(
    private readonly deps: SessionDeps,
    /** Where reports are kept after a meeting and now and then during it. */
    private readonly reports?: { save(meetingId: string, report: DiagReport): Promise<void> },
  ) {
    this.transcriber = new Transcriber((model) => {
      this.engine?.modelStatus(model);
      if (!this.engine) this.set({ engine: { ...this.snapshot.engine, model } });
    }, sarthi().test?.modelHost, undefined, { diag: this.diag });
    this.voiceTranscriber = new Transcriber((voiceModel) => this.set({ voiceModel }), sarthi().test?.modelHost, VOICE_MODEL);
    this.recorder = new VoiceRecorder(sarthi().test?.voiceAudioUrl);
    this.snapshot = { session: null, engine: IDLE_ENGINE(this.transcriber.getStatus()), clientName: '' };
    sarthi().speech?.onState(({ text }) => {
      this.session?.speaking(text || null);
      if ((this.snapshot.speaking ?? '') !== text) this.set({ speaking: text });
    });
  }

  get(): LiveSnapshot {
    return this.snapshot;
  }

  subscribe(fn: (s: LiveSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The copilot gets a slim copy of each change, at most about ten times a second. */
  private readonly copilot = new PublishThrottle<LiveSnapshot>((snapshot) => sarthi().copilot.publish(copilotView(snapshot)));

  private set(patch: Partial<LiveSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) fn(this.snapshot);
    this.copilot.push(this.snapshot);
  }

  /** Send the copilot the current state now, cut down to what it shows (when its window opens). */
  publishToCopilot(): void {
    sarthi().copilot.publish(copilotView(this.snapshot));
  }

  isLive(): boolean {
    const phase = this.snapshot.session?.phase;
    return phase === 'live' || phase === 'ending';
  }

  async start(clientId: string): Promise<void> {
    await this.begin((s) => s.start(clientId, ''), clientId, false);
  }

  async resume(meeting: Meeting): Promise<void> {
    await this.begin((s) => s.resume(meeting), meeting.clientId, true);
  }

  private async begin(run: (s: MeetingSession) => Promise<void>, clientId: string, resumed: boolean): Promise<void> {
    if (this.isLive()) throw new Error('A session is already running.');
    this.diag.reset();
    this.checks = 0;
    this.diag.event('session.start', { resumed });
    const session = new MeetingSession({ ...this.deps, diag: this.diag });
    await run(session);
    const settings = await this.deps.getSettings();
    const client = await this.deps.db.getClient(clientId);
    this.session = session;
    this.stopSession?.();
    let previous = session.getState();
    this.stopSession = session.subscribe((state) => {
      this.maybeReadAloud(previous, state);
      previous = state;
      this.set({ session: state });
    });
    this.wordsPerMinute = SPEECH_RATES[settings.readAloudSpeed] ?? SPEECH_RATES.normal;
    this.set({ session: session.getState(), clientName: client?.name ?? '', readAloud: settings.readAloud });
    void sarthi()
      .keys.status()
      .then((hasKey) => {
        const noFallback = fallbackWarning(hasKey) ?? undefined;
        if (noFallback) this.diag.event('ai.no-fallback');
        if (this.session === session) this.set({ noFallback });
      })
      .catch(() => {});

    // Open the connection to the AI provider while the client is still talking.
    const { keys: _keys, ...publicSettings } = settings;
    const warm = () => sarthi().ai.warm('live', publicSettings);
    warm();
    // A Hinglish client is heard by the multilingual model: English in Roman letters, Hindi in Devanagari (set per client).
    const hinglish = client?.speech === 'hinglish';
    if (hinglish) this.diag.event('stt.hinglish');
    const engine = new ListeningEngine({
      transcriber: hinglish ? this.voiceTranscriber : this.transcriber,
      transcribeOptions: hinglish ? { hinglish: true } : undefined,
      pauseMs: Math.min(settings.pauseMs, 1200),
      listenToMic: settings.listenToMic,
      diag: this.diag,
      testCallAudioUrl: sarthi().test?.callAudioUrl,
      checkCallPermission: async () => (await sarthi().permissions.status()).screen === 'granted',
      onVoice: (source) => {
        this.heardVoice();
        if (source === 'client') warm();
      },
      onSpeech: (source, text, at) => {
        this.heardSpeech();
        session.addSpeech(source, text, at);
      },
      onStatus: (engineStatus) => {
        this.set({ engine: engineStatus });
        session.setListening(engineStatus.call === 'on' || engineStatus.mic === 'on');
      },
    });
    this.engine = engine;
    // The voice-instruction model loads in the background once it is on this Mac, so the first instruction is quick.
    if (this.voiceTranscriber.getStatus().downloaded) void this.voiceTranscriber.load().catch(() => {});
    this.heardSpeech();
    this.stopQuietWatch();
    this.quietTimer = setInterval(() => this.checkQuiet(), 15_000);
    sarthi().copilot.show();
    await engine.start();
  }

  private heardSpeech(): void {
    this.heardVoice();
  }

  /** Someone is talking: the call is not over, whatever the window titles say. */
  private heardVoice(): void {
    this.lastVoiceAt = Date.now();
    if (this.snapshot.quiet || this.snapshot.callEnded) this.set({ quiet: false, callEnded: undefined });
  }

  /**
   * The call app reported a call starting (or still running) or ending. A
   * call that ends during a session is asked about, then ends the session.
   */
  callChanged(call: DetectedCall | null, endedApp?: DetectedCall['app'], now = Date.now()): void {
    if (call) {
      if (this.callEndedAt !== null) {
        this.callEndedAt = null;
        this.callEndedApp = null;
        this.diag.event('call.window-back');
        if (this.snapshot.callEnded) this.set({ callEnded: undefined });
      }
      return;
    }
    if (this.snapshot.session?.phase !== 'live' || !endedApp) return;
    // Only a hint: the window title also goes away when the owner switches tabs. Nothing is shown
    // or ended until the call audio and microphone have been quiet too (see checkQuiet).
    this.callEndedAt = now;
    this.callEndedApp = endedApp;
    this.diag.event('call.window-gone', { app: endedApp });
    this.applyWatch(now);
  }

  /** Ask after a quiet spell; end and save the meeting after a long one. */
  checkQuiet(now = Date.now()): void {
    if (this.snapshot.session?.phase !== 'live') return;
    this.checks++;
    // About once a minute: how much memory this window uses; every five minutes the report is kept, in case of a crash.
    if (this.checks % 4 === 0) {
      const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      if (memory) this.diag.sampleMemory(memory.usedJSHeapSize);
    }
    if (this.checks % 20 === 0) this.keepReport();
    this.applyWatch(now);
  }

  /** End, ask whether the call ended, or show the quiet hint, from detected voice and the call window. */
  private applyWatch(now: number): void {
    if (this.snapshot.session?.phase !== 'live') return;
    const watch = liveWatch({ endedAt: this.callEndedAt, lastVoiceAt: this.lastVoiceAt, now });
    if (watch.end) {
      this.diag.event('session.auto-end', { why: watch.end, quietMin: Math.round((now - this.lastVoiceAt) / 60_000) });
      void this.end(watch.end);
      return;
    }
    const callEnded = watch.askCallEnded && this.callEndedApp ? CALL_APP_NAMES[this.callEndedApp] : undefined;
    if (watch.quiet !== (this.snapshot.quiet === true) || callEnded !== this.snapshot.callEnded) this.set({ quiet: watch.quiet, callEnded });
  }

  /** The owner says the call is still going. */
  keepListening(): void {
    this.callEndedAt = null;
    this.callEndedApp = null;
    if (this.snapshot.callEnded) this.set({ callEnded: undefined });
    this.heardVoice();
  }

  private stopQuietWatch(): void {
    if (this.quietTimer) clearInterval(this.quietTimer);
    this.quietTimer = null;
  }

  /** Transcribe what was just said, then ask for replies. */
  async suggestNow(): Promise<void> {
    if (!this.session) return;
    // A stuck speech engine must not freeze the button: ask with what has been transcribed so far.
    await this.engine?.flush(8000);
    this.session.suggestNow();
  }

  refine(kind: RefineKind): void {
    this.session?.refine(kind);
  }

  askScreen(image: string, question: string): void {
    void this.session?.askScreen(image, question);
  }

  setHindi(on: boolean): void {
    this.session?.setHindi(on);
  }

  dismissScreen(): void {
    this.session?.dismissScreen();
  }

  setStyle(style: ReplyStyle): void {
    this.session?.setStyle(style);
  }

  quickType(text: string): void {
    void this.session?.quickType(text);
  }

  dismissError(): void {
    this.session?.dismissError();
  }

  /** Read a reply aloud with the Mac's voice (only when read-aloud is on). */
  readAloud(text: string): void {
    if (!this.isLive() || this.snapshot.readAloud === 'off') return;
    const words = speakable(text);
    if (words) sarthi().speech.say(words, this.wordsPerMinute);
  }

  stopReading(): void {
    sarthi().speech.stop();
  }

  /** Connect the call audio again (the meeting, its transcript and the microphone are not touched). */
  reconnectCall(): void {
    void this.engine?.reconnectCall();
  }

  /** The owner used the answer on screen; the next waiting question comes up. */
  markUsed(): void {
    this.session?.markUsed();
  }

  dismissSuggestion(): void {
    this.session?.dismissSuggestion();
  }

  pin(): void {
    this.session?.pin();
  }

  unpin(): void {
    this.session?.unpin();
  }

  showSuggestion(id: string): void {
    this.session?.showSuggestion(String(id));
  }

  /** Replies for the remark on the Skipped line. */
  answerSkipped(): void {
    this.session?.answerSkipped();
  }

  /**
   * In 'auto' mode, new replies (not rewrites) are read as soon as the Short
   * one is complete, and so is a finished answer brought to the screen (Show,
   * Next, Previous, or the next waiting one after Used).
   */
  private maybeReadAloud(before: SessionState, after: SessionState): void {
    if (this.snapshot.readAloud !== 'auto') return;
    const finished = before.suggesting && !after.suggesting && !before.refining && !after.error;
    const shown = after.currentId !== null && after.currentId !== before.currentId && !after.suggesting && !after.error;
    if ((finished || shown) && after.suggestions.short) this.readAloud(after.suggestions.short);
  }

  /**
   * Start recording a spoken instruction. The owner's microphone is treated
   * as silent by the call listener meanwhile, so the instruction does not
   * enter the meeting transcript; the call audio is heard as before.
   */
  async voiceStart(mode: VoiceMode, target: VoiceTarget): Promise<void> {
    if (!this.session || this.snapshot.session?.phase !== 'live') return;
    // The copilot sends these over IPC: accept only known values.
    if (mode !== 'refine' && mode !== 'translate') return;
    if (target !== 'short' && target !== 'detailed' && target !== 'safe') target = 'detailed';
    this.voiceReset();
    const seq = this.voiceSeq;
    const session = this.session;
    session.voiceStart(mode, target);
    this.engine?.setMuted('me', true);
    this.set({ voiceSince: Date.now() });
    // Usually already loaded; the first time, it downloads while the owner speaks.
    void this.voiceTranscriber.load().catch(() => {});
    try {
      await this.recorder.start();
    } catch {
      if (seq !== this.voiceSeq) return;
      this.voiceReset();
      session.voiceFailed(VOICE_MIC_HELP);
      return;
    }
    if (seq !== this.voiceSeq) return;
    const partial = setInterval(() => void this.voicePartial(seq), VOICE_PARTIAL_MS);
    this.voiceTimers.push(partial as unknown as ReturnType<typeof setTimeout>);
    this.voiceTimers.push(setTimeout(() => void this.voiceStop(), MAX_VOICE_MS));
  }

  private partialBusy = false;

  /** Show the words heard so far, when the speech model is free and ready. */
  private async voicePartial(seq: number): Promise<void> {
    if (this.partialBusy || !this.recorder.recording || this.recorder.durationMs < 1000) return;
    if (this.voiceTranscriber.getStatus().state !== 'ready') return;
    this.partialBusy = true;
    try {
      const text = cleanTranscript(await this.voiceTranscriber.transcribe(this.recorder.snapshot(), { language: 'english' }));
      if (seq === this.voiceSeq && this.recorder.recording && text) this.session?.voicePartial(text);
    } catch {
      // The final pass after recording decides; a failed preview changes nothing.
    } finally {
      this.partialBusy = false;
    }
  }

  /** Stop recording and turn the instruction into an English answer. */
  async voiceStop(): Promise<void> {
    if (!this.recorder.recording || !this.session) return;
    const seq = this.voiceSeq;
    const session = this.session;
    const ms = this.recorder.durationMs;
    const audio = this.recorder.stop();
    this.clearVoiceTimers();
    this.set({ voiceSince: undefined });
    // A short tail so the end of the instruction is not taken as the owner's speech.
    this.voiceTimers.push(setTimeout(() => seq === this.voiceSeq && this.engine?.setMuted('me', false), 500));
    if (ms < MIN_VOICE_MS) {
      session.voiceFailed('That was too short. Press the microphone, speak, then press it again (or hold it while you speak).');
      return;
    }
    session.voiceTranscribing(this.voiceTranscriber.getStatus().state !== 'ready');
    const forLanguage = audio.slice();
    try {
      const text = cleanTranscript(await this.voiceTranscriber.transcribe(audio, { language: 'english' }));
      if (seq !== this.voiceSeq) return;
      // Hinglish and Devanagari show in the words; Hindi turned into English needs the model's own guess.
      const quick = spokenLanguage(text);
      if (quick !== 'English') session.voiceLanguage(quick);
      session.voiceHeard(text);
      if (text) {
        void this.voiceTranscriber
          .detectLanguage(forLanguage)
          .then((scores) => seq === this.voiceSeq && session.voiceLanguage(spokenLanguage(text, scores)))
          .catch(() => {});
      }
    } catch {
      if (seq === this.voiceSeq) session.voiceFailed('SARTHI could not make out the words. Press the microphone and try again.');
    }
  }

  /** Throw the instruction away (recording, words or answer). The suggested replies stay. */
  voiceCancel(): void {
    this.voiceReset();
    this.session?.voiceCancel();
  }

  voiceRetry(): void {
    this.session?.voiceRetry();
  }

  private clearVoiceTimers(): void {
    this.voiceTimers.forEach((t) => {
      clearTimeout(t);
      clearInterval(t);
    });
    this.voiceTimers = [];
  }

  /** Stop any recording and start counting a new instruction. */
  private voiceReset(): void {
    this.voiceSeq++;
    this.clearVoiceTimers();
    this.recorder.cancel();
    this.engine?.setMuted('me', false);
    if (this.snapshot.voiceSince !== undefined) this.set({ voiceSince: undefined });
  }

  /** Keep the report of this meeting so far (best effort; it never blocks the meeting). */
  private keepReport(): void {
    const id = this.snapshot.session?.meeting?.id;
    if (id && this.reports) void this.reports.save(id, this.diag.report()).catch(() => {});
  }

  /** `reason` says who ended it: the owner, the call app ending, or long silence. */
  async end(reason: 'owner' | 'call-ended' | 'silence' = 'owner'): Promise<void> {
    if (!this.session || !this.isLive()) return;
    this.diag.event('session.end', { reason });
    if (this.snapshot.speaking) this.stopReading();
    this.voiceReset();
    this.stopQuietWatch();
    this.callEndedAt = null;
    this.set({ quiet: false, callEnded: undefined });
    await this.engine?.flush();
    this.engine?.stop();
    this.engine = null;
    // The meeting is saved at once; its notes are written in the background, so a slow AI never blocks the next session.
    await this.session.endNow();
    this.keepReport();
  }

  /** Back to no session, after the summary has been shown. */
  clear(): void {
    this.stopQuietWatch();
    this.stopSession?.();
    this.stopSession = null;
    this.session = null;
    this.set({ session: null, clientName: '', engine: IDLE_ENGINE(this.transcriber.getStatus()) });
  }
}
