import { describe, expect, it } from 'vitest';
import { isOwnVoice, isReadAloudMode, isReadAloudSpeed, MAX_SPOKEN_CHARS, speakable, SPEECH_RATES } from '../../../src/core/meeting/speech';

describe('speakable', () => {
  it('drops Markdown marks and bullets and joins lines', () => {
    expect(speakable('**Yes**, we can.\n- Design in _two_ weeks\n- `Build` after')).toBe('Yes, we can. Design in two weeks Build after');
  });

  it('keeps a long reply to the limit', () => {
    expect(speakable('word '.repeat(1000))).toHaveLength(MAX_SPOKEN_CHARS);
  });
});

describe('isOwnVoice', () => {
  const spoken = 'Sure, I can deliver the first version by Friday next week.';

  it('recognises parts of what was read', () => {
    expect(isOwnVoice('I can deliver the first version', spoken)).toBe(true);
    expect(isOwnVoice('by Friday.', spoken)).toBe(true);
  });

  it('keeps new words, even short ones', () => {
    expect(isOwnVoice('What about the price?', spoken)).toBe(false);
    expect(isOwnVoice('Friday works', spoken)).toBe(false);
    expect(isOwnVoice('', spoken)).toBe(false);
  });
});

describe('settings values', () => {
  it('accepts only known modes and speeds', () => {
    expect(isReadAloudMode('auto')).toBe(true);
    expect(isReadAloudMode('loud')).toBe(false);
    expect(isReadAloudSpeed('fast')).toBe(true);
    expect(isReadAloudSpeed(3)).toBe(false);
    expect(SPEECH_RATES.slow).toBeLessThan(SPEECH_RATES.fast);
  });
});
