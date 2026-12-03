import { describe, expect, it } from 'vitest';
import { containment, hasReplies, isRepeat, isSameTurn, readsAloud } from '../../../src/core/meeting/cards';
import { isReplyTiming, replyWaitMs, TIMING_MS, turnShape } from '../../../src/core/meeting/turnGate';

describe('turnShape', () => {
  it('treats a clear question as finished', () => {
    expect(turnShape('Can we reuse the existing visit module for the holiday porter?')).toBe('complete');
    expect(turnShape('What do you think, Allen?')).toBe('complete');
  });

  it('treats a sentence that stops on a joining word as unfinished', () => {
    expect(turnShape('So what we would like to do is reuse the visit module and')).toBe('unfinished');
    expect(turnShape('Can we reuse the module because')).toBe('unfinished');
    expect(turnShape('We were thinking about the, ')).toBe('unfinished');
    expect(turnShape('And then the report would…')).toBe('unfinished');
  });

  it('does not trust a full stop on a short cut-off fragment', () => {
    expect(turnShape('So the thing is.')).toBe('unfinished');
    expect(turnShape('The visit module is where we.')).toBe('unfinished');
  });

  it('accepts a full statement', () => {
    expect(turnShape('We need the holiday porter to use the same visit screen.')).toBe('complete');
  });

  it('only looks at the last sentence of a longer turn', () => {
    expect(turnShape('We have a few changes. Can we do them this week?')).toBe('complete');
    expect(turnShape('Can we reuse it? And also the reporting part so')).toBe('unfinished');
  });

  it('is unfinished when there is nothing', () => {
    expect(turnShape('   ')).toBe('unfinished');
  });
});

describe('replyWaitMs', () => {
  it('waits less for a finished question, and more the more patient the setting', () => {
    for (const timing of ['quick', 'balanced', 'patient'] as const) {
      expect(replyWaitMs('complete', timing)).toBeLessThan(replyWaitMs('unfinished', timing));
    }
    expect(replyWaitMs('complete', 'quick')).toBeLessThan(replyWaitMs('complete', 'patient'));
    // Balanced adds under a second to a clear question: about 1.5 s of silence in all.
    expect(TIMING_MS.balanced.complete + 800).toBeLessThanOrEqual(1500);
    expect(TIMING_MS.balanced.unfinished + 800).toBeLessThanOrEqual(2500);
    expect(isReplyTiming('patient')).toBe(true);
    expect(isReplyTiming('slow')).toBe(false);
  });
});

describe('answer cards', () => {
  it('finds repeated and grown questions', () => {
    expect(containment('the visit module', 'can we reuse the visit module for porter')).toBe(1);
    expect(isRepeat('reuse the visit module', 'can we reuse the visit module please')).toBe(true);
    expect(isRepeat('what about the invoice reports', 'can we reuse the visit module')).toBe(false);
    expect(isSameTurn('can we reuse the visit module', 'can we reuse the visit module for holiday porter and the reports')).toBe(true);
    expect(isSameTurn('can we reuse the visit module', 'how much does the mobile app cost')).toBe(false);
  });

  it('knows when replies exist and when the owner is reading one out', () => {
    expect(hasReplies({})).toBe(false);
    expect(hasReplies({ safe: 'Let me check.' })).toBe(true);
    const replies = { short: 'Yes, we can reuse the visit module.', detailed: 'Yes. The visit module already records start and end times, so we can reuse it.' };
    expect(readsAloud('yes we can reuse the visit module', replies)).toBe(true);
    expect(readsAloud('okay one moment', replies)).toBe(false);
    expect(readsAloud('Let me think about the weekend plan', replies)).toBe(false);
  });
});
