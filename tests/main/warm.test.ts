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

import { safeImages } from '../../src/main/ai';

describe('safeImages', () => {
  it('keeps at most two well-formed JPEG or PNG data URLs', () => {
    const ok = 'data:image/jpeg;base64,QUJD';
    expect(safeImages([ok, 'data:image/png;base64,QQ==', ok])).toEqual([ok, 'data:image/png;base64,QQ==']);
    expect(safeImages(['https://example.com/a.jpg', 'data:text/html;base64,PGI+', 'data:image/jpeg;base64,<script>', 42])).toBeUndefined();
    expect(safeImages(undefined)).toBeUndefined();
    expect(safeImages([`data:image/jpeg;base64,${'A'.repeat(9 * 1024 * 1024)}`])).toBeUndefined();
  });
});
