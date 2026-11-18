import { describe, expect, it } from 'vitest';
import { latestClientTurn, TURN_GAP_MS, TURN_MAX_LINES } from '../../../src/core/meeting/turns';
import type { TranscriptLine } from '../../../src/core/shared/types';

const client = (text: string, at: number): TranscriptLine => ({ speaker: 'Client', text, at, own: false });
const me = (text: string, at: number): TranscriptLine => ({ speaker: 'Me', text, at, own: true });

describe('latestClientTurn', () => {
  it('joins the client sentences said since my last answer', () => {
    const turn = latestClientTurn([
      client('How much is the store?', 0),
      me('It starts at nine hundred dollars.', 1000),
      client('We need the store redesigned.', 2000),
      client('Can you also do the mobile version?', 4000),
    ]);
    expect(turn.text).toBe('We need the store redesigned. Can you also do the mobile version?');
    expect(turn.newest).toBe('Can you also do the mobile version?');
    expect(turn.previous).toBe('How much is the store?');
  });

  it('does not treat my "okay" or "mm-hmm" as an answer', () => {
    const turn = latestClientTurn([client('What would it cost?', 0), me('Mm-hmm', 500), client('And how long would it take?', 1500)]);
    expect(turn.text).toBe('What would it cost? And how long would it take?');
  });

  it('starts a new turn after a long pause', () => {
    const turn = latestClientTurn([client('What would it cost?', 0), client('Okay, another topic: hosting.', TURN_GAP_MS + 1)]);
    expect(turn.text).toBe('Okay, another topic: hosting.');
    expect(turn.previous).toBe('What would it cost?');
  });

  it('gives the latest client turn even after I answered it (for Suggest now)', () => {
    const turn = latestClientTurn([client('Can you start Monday?', 0), me('Yes, Monday works for me.', 1000)]);
    expect(turn.text).toBe('Can you start Monday?');
  });

  it('keeps at most a few lines', () => {
    const lines = Array.from({ length: 10 }, (_, i) => client(`Sentence ${i}.`, i * 100));
    const turn = latestClientTurn(lines);
    expect(turn.lines).toHaveLength(TURN_MAX_LINES);
    expect(turn.newest).toBe('Sentence 9.');
  });

  it('is empty before the client says anything', () => {
    expect(latestClientTurn([me('Hello', 0)])).toMatchObject({ text: '', newest: '', previous: '', lines: [] });
  });
});
