import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { CallTracker, detectCall, type DetectedCall } from '../core/audio/calls';

export const CALL_POLL_MS = 8000;

export interface CallWatcherOptions {
  /** Window titles of other apps (needs Screen Recording; empty without it). */
  windowTitles(): Promise<string[]>;
  onChange(call: DetectedCall | null): void;
  /** Automated tests: read the titles from this file instead. */
  testTitlesFile?: string;
  pollMs?: number;
}

/** Names of running processes, from `ps` (no permission needed). */
function processNames(): Promise<string[]> {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-axo', 'comm='], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) =>
      resolve(error ? [] : stdout.split('\n')),
    );
  });
}

/**
 * Looks for a call every few seconds while switched on. It only reads
 * window titles and process names on this Mac, and only reports whether a
 * call is running.
 */
export class CallWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly tracker: CallTracker;
  private looking = false;

  constructor(private readonly options: CallWatcherOptions) {
    this.tracker = new CallTracker(options.onChange);
  }

  get active(): DetectedCall | null {
    return this.tracker.active;
  }

  setEnabled(enabled: boolean): void {
    if (enabled && !this.timer) {
      void this.look();
      this.timer = setInterval(() => void this.look(), this.options.pollMs ?? CALL_POLL_MS);
    } else if (!enabled && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      if (this.tracker.active) {
        // Switched off: forget the call without waiting.
        this.tracker.look(null);
        this.tracker.look(null);
      }
    }
  }

  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      if (this.options.testTitlesFile) {
        const text = await readFile(this.options.testTitlesFile, 'utf8').catch(() => '');
        this.tracker.look(detectCall(text.split('\n')));
        return;
      }
      const [titles, processes] = await Promise.all([this.options.windowTitles().catch(() => []), processNames()]);
      this.tracker.look(detectCall(titles, processes));
    } finally {
      this.looking = false;
    }
  }
}
