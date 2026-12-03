import type { WebContents } from 'electron';
import { listModels, PROVIDERS, type Provider } from '../core/ai/providers';
import { providerOrder, runJob } from '../core/ai/run';
import type { Job, ProviderId } from '../core/shared/types';
import { CHANNELS, type AiEvent, type AiRequest, type PublicSettings } from '../shared/api';
import { toWire, type WireError } from '../shared/wire';
import type { KeyStore } from './secrets';

/**
 * Runs AI requests for the windows. Keys are added here, in the main process,
 * and answers stream back as events. Each request can be cancelled by id.
 */
/** Where each provider answers, so a connection can be opened ahead of a request. */
export const PROVIDER_ORIGINS: Record<ProviderId, string> = {
  claude: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  gemini: 'https://generativelanguage.googleapis.com',
  nvidia: 'https://integrate.api.nvidia.com',
};

export interface NetworkOptions {
  /** Chromium's fetch keeps connections open between replies; Node's closes them after 4 s idle. */
  fetchFn?: typeof fetch;
  /** Opens a connection to an origin without sending a request. */
  preconnect?(origin: string): void;
}

/** A 64×64 picture (a red square on white) for checking that a model reads images. */
export const TEST_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAWElEQVR42u3ZQQ0AMAgEQaTgXw2OWhUl0MxlDcz74ixfAAAAAAAAAAAAAAC0ASrzaQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8wAeGgAAAAAAAAAAAIBvABcmUR5ZxPAzrQAAAABJRU5ErkJggg==';

const MAX_IMAGES = 2;
const MAX_IMAGE_CHARS = 8 * 1024 * 1024;

/** Only well-formed, reasonably sized JPEG/PNG data URLs reach a provider. */
export function safeImages(images: unknown): string[] | undefined {
  if (!Array.isArray(images)) return undefined;
  const ok = images
    .filter((i): i is string => typeof i === 'string' && i.length <= MAX_IMAGE_CHARS && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(i))
    .slice(0, MAX_IMAGES);
  return ok.length ? ok : undefined;
}

export class AiService {
  private running = new Map<string, AbortController>();

  constructor(
    private readonly keys: KeyStore,
    private readonly providers: Record<ProviderId, Provider> = PROVIDERS,
    private readonly network: NetworkOptions = {},
  ) {}

  /**
   * The client is speaking: open the connection to the provider that will
   * answer, so the reply request does not wait for a handshake.
   */
  warm(job: Job, settings: PublicSettings): void {
    const first = providerOrder(job, { ...settings, keys: this.keys.all() })[0];
    if (first) this.network.preconnect?.(PROVIDER_ORIGINS[first]);
  }

  start(sender: WebContents, id: string, job: Job, request: AiRequest, settings: PublicSettings): void {
    const abort = new AbortController();
    this.running.set(id, abort);
    const send = (event: Omit<AiEvent, 'id'>) => {
      if (!sender.isDestroyed()) sender.send(CHANNELS.aiEvent, { id, ...event } satisfies AiEvent);
    };
    runJob(
      job,
      { system: String(request.system), user: String(request.user), maxTokens: Number(request.maxTokens), images: safeImages(request.images), signal: abort.signal },
      { ...settings, keys: this.keys.all() },
      { onDelta: (text) => send({ type: 'delta', text }), onProvider: (provider) => send({ type: 'provider', provider }), onStatus: (status) => send({ type: 'status', status }) },
      { providers: this.providers, fetchFn: this.network.fetchFn },
    ).then(
      () => send({ type: 'done' }),
      (error) => send({ type: 'error', error: toWire(error) }),
    ).finally(() => this.running.delete(id));
  }

  cancel(id: string): void {
    this.running.get(id)?.abort();
    this.running.delete(id);
  }

  /** Resolves to null when the key works. */
  async test(provider: ProviderId, model: string, withImage = false): Promise<WireError | null> {
    const key = this.keys.get(provider);
    if (!key) return toWire(new Error('Enter a key first.'));
    try {
      let answer = '';
      await this.providers[provider].stream(
        withImage
          ? { system: 'Answer with one word.', user: 'What colour is the square in this picture?', images: [TEST_IMAGE], model, maxTokens: 64, fast: true }
          : { system: 'Reply with the single word OK.', user: 'OK?', model, maxTokens: 64, fast: true },
        key,
        (t) => (answer += t),
        this.network.fetchFn,
      );
      if (withImage && !answer.trim()) return toWire(new Error('The model answered with nothing. It may not read pictures; try another model.'));
      return null;
    } catch (error) {
      return toWire(error);
    }
  }

  async models(provider: ProviderId): Promise<{ models?: string[]; error?: WireError }> {
    const key = this.keys.get(provider);
    if (!key) return { error: toWire(new Error(`Add the ${provider} API key first.`)) };
    try {
      return { models: await listModels(provider, key) };
    } catch (error) {
      return { error: toWire(error) };
    }
  }
}

/** Used only by automated tests: answers instantly without any network. */
export function fakeProviders(): Record<ProviderId, Provider> {
  const fake: Provider = {
    id: 'claude',
    async stream(req, _key, onDelta) {
      const user = req.user;
      const text = req.images?.length
        ? 'The screen shows a red square on a white page.\nSAY: I can see the red square on my screen now.'
        : req.system.includes('follow-up email')
          ? "Subject: Next steps after today's call\n\nHi,\n\nThanks for the call today. We agreed on the first version by Friday.\n\nBest,\n[Your name]"
          : user.includes('as heard by speech recognition')
            ? user.includes('INSTRUCTION:')
              ? 'INSTRUCTION: Make it more technical and say we will first check the existing Visit module.\nANSWER: We should first review the existing Visit module and evaluate whether it can support the required workflow before introducing any new functionality.'
              : 'ANSWER: We will first check the existing Visit module.'
          : user.includes('My answer:')
        ? 'We can deliver it by Friday, with two free revisions.'
        : req.system.includes('prepare for a client meeting')
          ? 'PURPOSE:\nTo agree the first version plan and the Holiday Porter scheduling.\nOBJECTIVES:\n- Explain the first version\n- Confirm the first version timeline\nEXPECTED OUTCOMES:\n- A decision on the first version timeline\nAGENDA:\n- [High] Confirm the first version timeline | Explain: what the first version includes | Confirm: delivery by Friday\n- [Normal] Holiday Porter scheduling | Explain: how location wise scheduling works | Confirm: working hours\nSTRATEGY:\n- Start with the first version timeline, the decision everything else needs\nEXPECTED QUESTIONS:\n- Q: Can you have the first version ready by Friday? | A: Yes, the first version can be ready by Friday.\nQUESTIONS TO ASK:\n- Who approves the visit reports?\nRISKS AND DEPENDENCIES:\n- Working hours are not confirmed yet\nCONFIRMED FACTS:\n- Budget: $5,000\nASSUMPTIONS:\n- Weekly reporting is wanted\nRECOMMENDATIONS:\n- Ask for a named approver\nAVOID COMMITTING:\n- Do not promise a launch date'
          : req.system.includes('Open questions')
          ? 'Summary\nWe talked about the first version of the store.\nRequirements\n- None\nDecided\n- First version by Friday\nBudget and timeline\n- Friday for the first version\nI promised\n- None\nClient promised\n- None\nOpen questions\n- None\n\n=== REVIEW ===\nME | Send the first version | Friday\nFACT | budget | $5,000\n\n=== PHRASES ===\n- I can have it ready by Friday.'
          : 'SHORT: Sure, I can have it ready by Friday.\nDETAILED: Sure. I can have the first version ready by Friday, and then we can review it together.\nSAFE: Let me check my schedule and confirm by tomorrow.' +
            (user.includes('"HINDI:"') ? '\nHINDI: क्लाइंट पूछ रहे हैं कि आप देश के लिए क्या कर सकते हैं।' : '');
      for (const part of text.match(/[\s\S]{1,16}/g) ?? []) {
        if (req.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        onDelta(part);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  };
  return { claude: fake, openai: { ...fake, id: 'openai' }, gemini: { ...fake, id: 'gemini' }, nvidia: { ...fake, id: 'nvidia' } };
}
