import type { Job, ProviderId, Settings } from './types';

/**
 * Starting model for each provider and job. These are only defaults: the
 * Settings view can load the provider's live model list and the owner can
 * pick or type any model.
 *
 * Checked 2026-11-14. The Claude IDs are current. The OpenAI and Gemini IDs
 * could not be confirmed against official documentation from the build
 * environment, so they are long-lived IDs/aliases; use "Test" in Settings.
 */
export const DEFAULT_MODELS: Record<ProviderId, Record<Job, string>> = {
  claude: { live: 'claude-haiku-5-5', summary: 'claude-opus-5-5', screen: 'claude-haiku-5-5' },
  openai: { live: 'gpt-5-nano', summary: 'gpt-5-mini', screen: 'gpt-5-mini' },
  gemini: { live: 'gemini-flash-latest', summary: 'gemini-flash-latest', screen: 'gemini-flash-latest' },
  // Tested with a real key on 2026-11-17: Lightning answered in about 0.25 s with
  // thinking off; Gemma 4 wrote the best English but waits in NVIDIA's queue for a
  // minute or more (measured 58-107 s on 2026-11-24, often ending in HTTP 504), so
  // notes and meeting preparation use Lightning too.
  // Screen questions need a model that reads images. Both NVIDIA ones are in the
  // public model list (checked 2026-11-18); not yet tried with the owner's key.
  nvidia: { live: 'nvidia/nemotron-3.5-lightning-30b-a3b', summary: 'nvidia/nemotron-3.5-lightning-30b-a3b', screen: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
};

export const DEFAULT_SETTINGS: Settings = {
  replyStyle: 'natural',
  customInstructions: '',
  keys: { claude: '', openai: '', gemini: '', nvidia: '' },
  live: { provider: 'claude', model: DEFAULT_MODELS.claude.live },
  summary: { provider: 'claude', model: DEFAULT_MODELS.claude.summary },
  screen: { provider: 'claude', model: DEFAULT_MODELS.claude.screen },
  fallbackOrder: ['claude', 'gemini', 'openai', 'nvidia'],
  pauseMs: 800,
  myMeetName: '',
  replyTo: 'questions',
  googleClientId: '',
  listenToMic: true,
  detectCalls: true,
  clientInHindi: false,
  readAloud: 'button',
  readAloudSpeed: 'normal',
  replyTiming: 'balanced',
};

/** Size limits (characters) for each part of the prompt. */
export const LIMITS = {
  importedNotesChars: 12000,
  summariesChars: 6000,
  summariesCount: 5,
  /** Enough for roughly the last 10 minutes of a call, so follow-ups keep their context. */
  liveTranscriptChars: 6000,
  profileChars: 4000,
  clientNotesChars: 4000,
  /** Document passages sent with one reply request. */
  knowledgeChars: 2400,
  /** Project code sent with one reply request. */
  codeChars: 3200,
};

/** If a provider has not started answering after this long, try the next one. */
export const FIRST_TOKEN_TIMEOUT_MS = 4000;

/** A client sentence shorter than this waits for more words before it triggers replies. */
export const MIN_UTTERANCE_WORDS = 3;

export const PAUSE_MS_MIN = 600;
export const PAUSE_MS_MAX = 2500;
