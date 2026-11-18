import { spawn } from 'node:child_process';
import { MAX_SPOKEN_CHARS } from '../core/meeting/speech';

export interface SpeechState {
  /** The text being read, or '' when the voice is quiet. */
  text: string;
}

/** A running voice that can be stopped and reports when it ends. */
export interface Voice {
  stop(): void;
  onEnd(fn: () => void): void;
}

/** The Mac's `say` command. The text goes in on stdin, so it is never read as an option. */
export function macVoice(text: string, wordsPerMinute: number): Voice {
  const child = spawn('/usr/bin/say', ['-r', String(wordsPerMinute)], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin.on('error', () => {});
  child.stdin.end(text);
  return {
    stop: () => child.kill(),
    onEnd: (fn) => {
      child.on('close', fn);
      child.on('error', fn);
    },
  };
}

/** Automated tests: a silent voice that "speaks" for a fixed time. */
export function silentVoice(ms: number): (text: string) => Voice {
  return () => {
    let done: (() => void) | null = null;
    const timer = setTimeout(() => done?.(), ms);
    return {
      stop: () => {
        clearTimeout(timer);
        done?.();
      },
      onEnd: (fn) => (done = fn),
    };
  };
}

/** One voice at a time: a new reply stops the one being read. */
export class Speaker {
  private current: Voice | null = null;

  constructor(
    private readonly start: (text: string, wordsPerMinute: number) => Voice,
    private readonly onChange: (state: SpeechState) => void,
  ) {}

  say(text: string, wordsPerMinute: number): void {
    const clean = String(text ?? '').slice(0, MAX_SPOKEN_CHARS).trim();
    const rate = Math.min(300, Math.max(100, Math.round(Number(wordsPerMinute) || 185)));
    this.stop();
    if (!clean) return;
    const voice = this.start(clean, rate);
    this.current = voice;
    voice.onEnd(() => {
      if (this.current !== voice) return;
      this.current = null;
      this.onChange({ text: '' });
    });
    this.onChange({ text: clean });
  }

  stop(): void {
    const voice = this.current;
    if (!voice) return;
    this.current = null;
    voice.stop();
    this.onChange({ text: '' });
  }
}
