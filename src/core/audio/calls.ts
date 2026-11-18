/**
 * Notices a video call in progress from window titles and process names on
 * this Mac. Pure, so it can be tested; the main process gathers the inputs.
 * Nothing here leaves the Mac.
 */

export type CallApp = 'meet' | 'zoom' | 'teams' | 'webex';

export const CALL_APP_NAMES: Record<CallApp, string> = {
  meet: 'Google Meet',
  zoom: 'Zoom',
  teams: 'Microsoft Teams',
  webex: 'Webex',
};

export interface DetectedCall {
  app: CallApp;
  /** A Google Meet code ("abc-defg-hij") when the title shows one. */
  meetCode?: string;
}

const MEET_CODE = /\b([a-z]{3}-[a-z]{4}-[a-z]{3})\b/;

/** Window titles first (they say which app and which meeting), then process names. */
export function detectCall(titles: string[], processes: string[] = []): DetectedCall | null {
  for (const raw of titles) {
    const title = raw.trim();
    if (!title) continue;
    // Chrome, Safari, Arc, Edge: "Meet - abc-defg-hij" or "Meet – Weekly sync", or the URL.
    if (/(^|\s)Meet\s*[-–—:]\s*\S/.test(title) || /meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(title)) {
      const code = MEET_CODE.exec(title.toLowerCase())?.[1];
      return code ? { app: 'meet', meetCode: code } : { app: 'meet' };
    }
    if (/^Zoom (Meeting|Webinar)\b/i.test(title)) return { app: 'zoom' };
    if (/\|\s*Microsoft Teams/i.test(title) && /\b(meeting|call)\b/i.test(title)) return { app: 'teams' };
    if (/\bWebex\b/i.test(title) && /\bmeeting\b/i.test(title)) return { app: 'webex' };
  }
  // Zoom runs this helper only while you are in a meeting.
  if (processes.some((p) => /(^|\/)CptHost$/.test(p.trim()))) return { app: 'zoom' };
  return null;
}

/** Looks in a row without a call before the call counts as over (one missed look is not enough). */
export const CALL_END_MISSES = 2;

/**
 * Turns a series of looks into start and end events: a call starts on the
 * first look that finds one and ends only after several looks in a row find
 * none, so switching tabs for a moment does not end it.
 */
export class CallTracker {
  private current: DetectedCall | null = null;
  private misses = 0;

  constructor(private readonly onChange: (call: DetectedCall | null) => void) {}

  get active(): DetectedCall | null {
    return this.current;
  }

  look(found: DetectedCall | null): void {
    if (found) {
      this.misses = 0;
      const changed = !this.current || this.current.app !== found.app || (found.meetCode !== undefined && found.meetCode !== this.current.meetCode);
      if (changed) {
        this.current = { ...found, meetCode: found.meetCode ?? (this.current?.app === found.app ? this.current.meetCode : undefined) };
        this.onChange(this.current);
      }
      return;
    }
    if (!this.current) return;
    this.misses++;
    if (this.misses >= CALL_END_MISSES) {
      this.current = null;
      this.misses = 0;
      this.onChange(null);
    }
  }
}
