/**
 * What the floating copilot window is sent. The copilot shows the answer
 * cards and the last lines of the conversation, never the whole meeting, so
 * it gets only those: copying the full transcript to another window on
 * every streamed word grew with the length of the meeting.
 */
import type { SessionState } from '../../core/meeting/session';

/** Lines of the conversation the copilot receives (it shows the last 40). */
export const COPILOT_LINES = 40;
/** The copilot is updated at most this often while words stream in. */
export const COPILOT_PUBLISH_MS = 100;

/** The live snapshot with the session cut down to what the copilot shows. */
export function copilotView<T extends { session: SessionState | null }>(snapshot: T): T {
  const session = snapshot.session;
  if (!session) return snapshot;
  return {
    ...snapshot,
    session: {
      ...session,
      transcript: session.transcript.length > COPILOT_LINES ? session.transcript.slice(-COPILOT_LINES) : session.transcript,
      // lineCount keeps the real total; the saved meeting is never needed in the copilot.
      meeting: null,
    },
  };
}

/**
 * Sends at most one update per `everyMs`: the first at once, then the
 * newest one at the end of the window. A change of the session's phase
 * (live, ending, ended) is sent at once.
 */
export class PublishThrottle<T extends { session: { phase: string } | null }> {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiting: T | null = null;
  private lastPhase: string | undefined;

  constructor(
    private readonly send: (value: T) => void,
    private readonly everyMs = COPILOT_PUBLISH_MS,
  ) {}

  push(value: T): void {
    const phase = value.session?.phase;
    const phaseChanged = phase !== this.lastPhase;
    if (this.timer && !phaseChanged) {
      this.waiting = value;
      return;
    }
    this.emit(value);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), this.everyMs);
  }

  private tick(): void {
    this.timer = null;
    if (!this.waiting) return;
    this.emit(this.waiting);
    this.timer = setTimeout(() => this.tick(), this.everyMs);
  }

  private emit(value: T): void {
    this.waiting = null;
    this.lastPhase = value.session?.phase;
    this.send(value);
  }
}
