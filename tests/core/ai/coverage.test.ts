import { describe, expect, it } from 'vitest';
import { fallbackWarning } from '../../../src/core/ai/coverage';

describe('fallbackWarning', () => {
  it('warns when only one provider has a key', () => {
    expect(fallbackWarning({ nvidia: true, claude: false, openai: false, gemini: false })).toContain('Only NVIDIA');
  });
  it('is quiet with two or more keys', () => {
    expect(fallbackWarning({ nvidia: true, gemini: true })).toBeNull();
  });
  it('is quiet with no keys (the setup checklist covers that)', () => {
    expect(fallbackWarning({})).toBeNull();
  });
});
