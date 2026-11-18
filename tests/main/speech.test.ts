import { describe, expect, it, vi } from 'vitest';
import { Speaker, type Voice } from '../../src/main/speech';

function fakeVoices() {
  const started: Array<{ text: string; rate: number; stopped: boolean; end(): void }> = [];
  const start = (text: string, rate: number): Voice => {
    let onEnd = () => {};
    const voice = { text, rate, stopped: false, end: () => onEnd() };
    started.push(voice);
    return {
      stop: () => {
        voice.stopped = true;
        onEnd();
      },
      onEnd: (fn) => (onEnd = fn),
    };
  };
  return { start, started };
}

describe('Speaker', () => {
  it('reports the text while reading and clears it at the end', () => {
    const { start, started } = fakeVoices();
    const states: string[] = [];
    const speaker = new Speaker(start, (s) => states.push(s.text));
    speaker.say('  Hello there  ', 185);
    expect(started[0]).toMatchObject({ text: 'Hello there', rate: 185 });
    started[0]!.end();
    expect(states).toEqual(['Hello there', '']);
  });

  it('stops the reply being read when a new one starts', () => {
    const { start, started } = fakeVoices();
    const states: string[] = [];
    const speaker = new Speaker(start, (s) => states.push(s.text));
    speaker.say('First', 185);
    speaker.say('Second', 185);
    expect(started[0]!.stopped).toBe(true);
    expect(states).toEqual(['First', '', 'Second']);
  });

  it('keeps the rate in a sensible range and ignores empty text', () => {
    const { start, started } = fakeVoices();
    const onChange = vi.fn();
    const speaker = new Speaker(start, onChange);
    speaker.say('   ', 185);
    expect(started).toHaveLength(0);
    speaker.say('Fast', 5000);
    speaker.say('Slow', Number.NaN);
    expect(started.map((v) => v.rate)).toEqual([300, 185]);
    speaker.stop();
    speaker.stop();
    expect(onChange).toHaveBeenLastCalledWith({ text: '' });
  });
});
