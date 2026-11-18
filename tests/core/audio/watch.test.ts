import { describe, expect, it } from 'vitest';
import {
  ASK_END_AFTER_MS, AUTO_END_AFTER_MS, MIC_ONLY_WARNING, micOnlyWarning, quietAction,
} from '../../../src/core/audio/watch';

describe('micOnlyWarning', () => {
  it('warns when only the microphone hears speech while call audio is on', () => {
    expect(micOnlyWarning({ client: 0, me: MIC_ONLY_WARNING }, true)).toBe(true);
  });

  it('waits for a few sentences before warning', () => {
    expect(micOnlyWarning({ client: 0, me: MIC_ONLY_WARNING - 1 }, true)).toBeNull();
  });

  it('clears the warning once the call audio is heard', () => {
    expect(micOnlyWarning({ client: 1, me: 10 }, true)).toBe(false);
  });

  it('leaves it to the permission error when call audio did not start', () => {
    expect(micOnlyWarning({ client: 0, me: 10 }, false)).toBeNull();
  });
});

describe('quietAction', () => {
  it('does nothing during short pauses', () => {
    expect(quietAction(30_000)).toBeNull();
  });

  it('asks after a quiet spell and ends after a long one', () => {
    expect(quietAction(ASK_END_AFTER_MS)).toBe('ask');
    expect(quietAction(AUTO_END_AFTER_MS - 1)).toBe('ask');
    expect(quietAction(AUTO_END_AFTER_MS)).toBe('end');
  });
});
