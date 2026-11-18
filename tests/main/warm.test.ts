import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/shared/defaults';
import type { ProviderId } from '../../src/core/shared/types';
import { AiService } from '../../src/main/ai';
import type { KeyStore } from '../../src/main/secrets';

const { keys: _keys, ...publicSettings } = DEFAULT_SETTINGS;
const store = (keys: Partial<Record<ProviderId, string>>) =>
  ({ all: () => ({ claude: '', openai: '', gemini: '', nvidia: '', ...keys }) }) as unknown as KeyStore;

describe('AiService.warm', () => {
  it('opens a connection to the provider that will answer first', () => {
    const opened: string[] = [];
    const ai = new AiService(store({ nvidia: 'k' }), undefined, { preconnect: (url) => opened.push(url) });
    ai.warm('live', { ...publicSettings, live: { provider: 'claude', model: '' } });
    expect(opened).toEqual(['https://integrate.api.nvidia.com']);
  });

  it('does nothing without a key', () => {
    const opened: string[] = [];
    new AiService(store({}), undefined, { preconnect: (url) => opened.push(url) }).warm('live', publicSettings);
    expect(opened).toEqual([]);
  });
});
