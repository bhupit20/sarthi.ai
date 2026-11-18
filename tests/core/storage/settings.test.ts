import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../src/core/shared/defaults';
import { memoryStore } from '../../../src/core/storage/kv';
import { loadProfile, loadSettings, saveProfile, saveSettings } from '../../../src/core/storage/settings';

describe('settings', () => {
  it('returns the defaults when nothing is stored', async () => {
    expect(await loadSettings(memoryStore())).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps a saved value and fills the rest from defaults', async () => {
    const kv = memoryStore();
    await saveSettings(kv, { ...DEFAULT_SETTINGS, pauseMs: 800 });
    const s = await loadSettings(kv);
    expect(s.pauseMs).toBe(800);
    expect(s.fallbackOrder).toEqual(['claude', 'gemini', 'openai', 'nvidia']);
  });

  it('fills fields missing from an older stored object', async () => {
    const kv = memoryStore();
    const { myMeetName: _drop, ...old } = DEFAULT_SETTINGS;
    await kv.set('settings', { ...old, keys: { claude: 'k' } });
    const s = await loadSettings(kv);
    expect(s.myMeetName).toBe('');
    expect(s.keys).toEqual({ claude: 'k', openai: '', gemini: '', nvidia: '' });
  });

  it('adds a newly supported provider to an older fallback order and drops unknown ones', async () => {
    const kv = memoryStore();
    await kv.set('settings', { ...DEFAULT_SETTINGS, fallbackOrder: ['openai', 'claude', 'retired', 'gemini'] });
    expect((await loadSettings(kv)).fallbackOrder).toEqual(['openai', 'claude', 'gemini', 'nvidia']);
  });

  it('gives settings saved before reply styles existed the natural style and no rules, keeping everything else', async () => {
    const kv = memoryStore();
    const { replyStyle: _s, customInstructions: _c, ...old } = DEFAULT_SETTINGS;
    await kv.set('settings', { ...old, pauseMs: 900, keys: { nvidia: 'k' } });
    const s = await loadSettings(kv);
    expect(s).toMatchObject({ replyStyle: 'natural', customInstructions: '', pauseMs: 900 });
    expect(s.keys.nvidia).toBe('k');
  });

  it('keeps a saved style and rules, and ignores an unknown style', async () => {
    const kv = memoryStore();
    await saveSettings(kv, { ...DEFAULT_SETTINGS, replyStyle: 'technical', customInstructions: '- Be brief.' });
    expect(await loadSettings(kv)).toMatchObject({ replyStyle: 'technical', customInstructions: '- Be brief.' });
    await kv.set('settings', { ...DEFAULT_SETTINGS, replyStyle: 'shouty', customInstructions: 42 });
    expect(await loadSettings(kv)).toMatchObject({ replyStyle: 'natural', customInstructions: '' });
  });

  it('listens to the microphone by default', async () => {
    expect((await loadSettings(memoryStore())).listenToMic).toBe(true);
  });

  it('stores the profile text', async () => {
    const kv = memoryStore();
    expect(await loadProfile(kv)).toEqual({ text: '' });
    await saveProfile(kv, { text: 'I build websites.' });
    expect(await loadProfile(kv)).toEqual({ text: 'I build websites.' });
  });

  it('gives settings saved before screen questions the live provider\'s picture model', async () => {
    const kv = memoryStore();
    const { screen: _drop, ...old } = DEFAULT_SETTINGS;
    await kv.set('settings', { ...old, live: { provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' } });
    expect((await loadSettings(kv)).screen).toEqual({ provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' });
    await saveSettings(kv, { ...DEFAULT_SETTINGS, screen: { provider: 'gemini', model: 'my-model' } });
    expect((await loadSettings(kv)).screen).toEqual({ provider: 'gemini', model: 'my-model' });
  });
});
