import { CALL_ENDED_AUTO_END_MS, quietAction } from '../../core/audio/watch';
import { CALL_APP_NAMES, type DetectedCall } from '../../core/audio/calls';
import type { RefineKind } from '../../core/meeting/prompts';
import { MeetingSession, type SessionDeps, type SessionState } from '../../core/meeting/session';
import { speakable, SPEECH_RATES } from '../../core/meeting/speech';
import type { Meeting, ReadAloudMode, ReplyStyle } from '../../core/shared/types';
import { ListeningEngine, type EngineStatus } from '../audio/engine';
import { Transcriber, type TranscriberStatus } from '../audio/transcriber';
import { sarthi } from './bridge';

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
}

const IDLE_ENGINE = (model: TranscriberStatus): EngineStatus => ({ call: 'off', mic: 'off', model, queued: 0 });

/**
 * One live session at a time: listening (call audio + microphone →
 * transcription) feeding the meeting session (replies, memory, summary).
 * Every change is published to the floating copilot.
 */
export class SessionController {
  readonly transcriber: Transcriber;
  private session: MeetingSession | null = null;
  private engine: ListeningEngine | null = null;
  private stopSession: (() => void) | null = null;
  private snapshot: LiveSnapshot;
  private listeners = new Set<(s: LiveSnapshot) => void>();
  private lastSpeechAt = 0;
  private quietTimer: ReturnType<typeof setInterval> | null = null;
  private callEndedAt: number | null = null;
  private wordsPerMinute = SPEECH_RATES.normal;

  constructor(private readonly deps: SessionDeps) {
    this.transcriber = new Transcriber((model) => {
      this.engine?.modelStatus(model);
      if (!this.engine) this.set({ engine: { ...this.snapshot.engine, model } });
    }, sarthi().test?.modelHost);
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

  private set(patch: Partial<LiveSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) fn(this.snapshot);
    sarthi().copilot.publish(this.snapshot);
  }

  isLive(): boolean {
    const phase = this.snapshot.session?.phase;
    return phase === 'live' || phase === 'ending';
  }

  async start(clientId: string): Promise<void> {
    await this.begin((s) => s.start(clientId, ''), clientId);
  }

  async resume(meeting: Meeting): Promise<void> {
    await this.begin((s) => s.resume(meeting), meeting.clientId);
  }

  private async begin(run: (s: MeetingSession) => Promise<void>, clientId: string): Promise<void> {
    if (this.isLive()) throw new Error('A session is already running.');
    const session = new MeetingSession(this.deps);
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

    // Open the connection to the AI provider while the client is still talking.
    const { keys: _keys, ...publicSettings } = settings;
    const warm = () => sarthi().ai.warm('live', publicSettings);
    warm();
    const engine = new ListeningEngine({
      transcriber: this.transcriber,
      pauseMs: Math.min(settings.pauseMs, 1200),
      listenToMic: settings.listenToMic,
      testCallAudioUrl: sarthi().test?.callAudioUrl,
      checkCallPermission: async () => (await sarthi().permissions.status()).screen === 'granted',
      onVoice: (source) => {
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
    this.heardSpeech();
    this.stopQuietWatch();
    this.quietTimer = setInterval(() => this.checkQuiet(), 15_000);
    sarthi().copilot.show();
    await engine.start();
  }

  private heardSpeech(): void {
    this.lastSpeechAt = Date.now();
    if (this.snapshot.quiet) this.set({ quiet: false });
  }

  /**
   * The call app reported a call starting (or still running) or ending. A
   * call that ends during a session is asked about, then ends the session.
   */
  callChanged(call: DetectedCall | null, endedApp?: DetectedCall['app'], now = Date.now()): void {
    if (call) {
      if (this.callEndedAt !== null) {
        this.callEndedAt = null;
        this.set({ callEnded: undefined });
      }
      return;
    }
    if (this.snapshot.session?.phase !== 'live' || !endedApp) return;
    this.callEndedAt = now;
    this.set({ callEnded: CALL_APP_NAMES[endedApp] });
  }

  /** Ask after a quiet spell; end and save the meeting after a long one. */
  checkQuiet(now = Date.now()): void {
    if (this.snapshot.session?.phase !== 'live') return;
    if (this.callEndedAt !== null && now - this.callEndedAt >= CALL_ENDED_AUTO_END_MS) {
      void this.end();
      return;
    }
    const action = quietAction(now - this.lastSpeechAt);
    if (action === 'end') void this.end();
    else if (action === 'ask' && !this.snapshot.quiet) this.set({ quiet: true });
  }

  /** The owner says the call is still going. */
  keepListening(): void {
    this.callEndedAt = null;
    if (this.snapshot.callEnded) this.set({ callEnded: undefined });
    this.heardSpeech();
  }

  private stopQuietWatch(): void {
    if (this.quietTimer) clearInterval(this.quietTimer);
    this.quietTimer = null;
  }

  /** Transcribe what was just said, then ask for replies. */
  async suggestNow(): Promise<void> {
    if (!this.session) return;
    await this.engine?.flush();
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

  /** In 'auto' mode, new replies (not rewrites) are read as soon as the Short one is complete. */
  private maybeReadAloud(before: SessionState, after: SessionState): void {
    if (this.snapshot.readAloud !== 'auto') return;
    const finished = before.suggesting && !after.suggesting && !before.refining && !after.error;
    if (finished && after.suggestions.short) this.readAloud(after.suggestions.short);
  }

  async end(): Promise<void> {
    if (!this.session || !this.isLive()) return;
    if (this.snapshot.speaking) this.stopReading();
    this.stopQuietWatch();
    this.callEndedAt = null;
    this.set({ quiet: false, callEnded: undefined });
    await this.engine?.flush();
    this.engine?.stop();
    this.engine = null;
    await this.session.end();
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
