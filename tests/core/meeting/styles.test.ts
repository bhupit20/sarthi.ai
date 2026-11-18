import { describe, expect, it } from 'vitest';
import { buildSystem, type Memory } from '../../../src/core/meeting/prompts';
import {
  addInstruction, INSTRUCTIONS_MAX_CHARS, isReplyStyle, REPLY_STYLES, STYLE_LABELS, styleSection,
} from '../../../src/core/meeting/styles';

const memory = (extra: Partial<Memory> = {}): Memory => ({
  profile: { text: '' },
  client: { id: 'c', name: 'Acme', notes: '', importedNotes: '', meetCodes: [], createdAt: 0 },
  pastMeetings: [],
  ...extra,
});

describe('reply styles', () => {
  it('offers the nine styles, each with a label', () => {
    expect(REPLY_STYLES).toHaveLength(9);
    for (const style of REPLY_STYLES) expect(STYLE_LABELS[style]).toBeTruthy();
  });

  it('puts the chosen style into the system prompt and keeps the reply format', () => {
    const system = buildSystem(memory({ style: 'sales' }));
    expect(system).toContain('## How I want to sound\nSales and negotiation');
    expect(system).toMatch(/SHORT: one sentence/);
    expect(system).toMatch(/SAFE:/);
  });

  it('uses the natural style when none (or an unknown one) is set', () => {
    expect(buildSystem(memory())).toContain('Natural conversation');
    expect(styleSection('loud' as never, '')).toContain('Natural conversation');
  });

  it('adds my own rules, which win over the style', () => {
    const system = buildSystem(memory({ style: 'friendly', instructions: '- Never commit to pricing without approval.' }));
    expect(system).toContain('## My own rules');
    expect(system).toContain('my rule wins');
    expect(system).toContain('- Never commit to pricing without approval.');
  });

  it('leaves out the rules section when there are none, and caps long rules', () => {
    expect(styleSection('natural', '   ')).not.toContain('My own rules');
    expect(styleSection('natural', 'x'.repeat(INSTRUCTIONS_MAX_CHARS + 500)).length).toBeLessThan(INSTRUCTIONS_MAX_CHARS + 600);
  });

  it('checks style values', () => {
    expect(isReplyStyle('technical')).toBe(true);
    expect(isReplyStyle('loud')).toBe(false);
    expect(isReplyStyle(undefined)).toBe(false);
  });
});

describe('addInstruction', () => {
  it('adds a rule on its own line, once', () => {
    const once = addInstruction('', 'Prefer concise and practical answers.');
    expect(once).toBe('- Prefer concise and practical answers.');
    const twice = addInstruction(once, 'Avoid unnecessary technical jargon.');
    expect(twice).toBe('- Prefer concise and practical answers.\n- Avoid unnecessary technical jargon.');
    expect(addInstruction(twice, 'Avoid unnecessary technical jargon.')).toBe(twice);
  });
});
