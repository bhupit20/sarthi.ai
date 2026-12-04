/**
 * Keeping a long meeting alive at the operating-system level: macOS must not
 * suspend SARTHI while a session is live (App Nap, idle sleep), and a crashed
 * window is reloaded instead of leaving a blank panel. Kept free of Electron
 * imports so it can be tested; index.ts wires the real APIs in.
 */

export interface PowerBlocker {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
  isStarted(id: number): boolean;
}

/** Holds a power-save block exactly while a meeting is live. */
export class MeetingAwake {
  private id: number | null = null;

  constructor(private readonly blocker: PowerBlocker) {}

  /** Called with each published live snapshot (or anything else: unknown shapes count as not live). */
  update(snapshot: unknown): void {
    const phase = (snapshot as { session?: { phase?: string } | null } | null)?.session?.phase;
    // 'ending' still writes the summary; keep the Mac awake until it is saved.
    this.set(phase === 'live' || phase === 'ending');
  }

  set(live: boolean): void {
    if (live && this.id === null) this.id = this.blocker.start('prevent-app-suspension');
    else if (!live && this.id !== null) {
      if (this.blocker.isStarted(this.id)) this.blocker.stop(this.id);
      this.id = null;
    }
  }

  get active(): boolean {
    return this.id !== null;
  }
}

/** Reloads after a renderer crash, at most `max` times in `windowMs`, so a crash loop cannot spin forever. */
export class CrashReloader {
  private crashes: number[] = [];

  constructor(
    private readonly max = 3,
    private readonly windowMs = 5 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether to reload after this crash. A clean exit is not a crash. */
  shouldReload(reason: string): boolean {
    if (reason === 'clean-exit') return false;
    const t = this.now();
    this.crashes = this.crashes.filter((at) => t - at < this.windowMs);
    this.crashes.push(t);
    return this.crashes.length <= this.max;
  }
}
