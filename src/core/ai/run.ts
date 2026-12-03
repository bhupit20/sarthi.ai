import { DEFAULT_MODELS, FIRST_TOKEN_TIMEOUT_MS } from '../shared/defaults';
import type { Job, ProviderId, Settings } from '../shared/types';
import {
  NoApiKeyError,
  PROVIDERS,
  ProviderError,
  classifyError,
  isTransient,
  type AiStatus,
  type ChatRequest,
  type ErrorClass,
  type Provider,
} from './providers';

/** The chosen provider first, then the fallback order; only providers that have a key. */
export function providerOrder(job: Job, s: Settings): ProviderId[] {
  const order = [s[job].provider, ...s.fallbackOrder];
  return order.filter((id, i) => order.indexOf(id) === i && s.keys[id].trim() !== '');
}

export function modelFor(provider: ProviderId, job: Job, s: Settings): string {
  return s[job].provider === provider && s[job].model.trim() ? s[job].model.trim() : DEFAULT_MODELS[provider][job];
}

export interface RunCallbacks {
  onDelta(text: string): void;
  /** Called each time a provider is about to be tried. */
  onProvider(provider: ProviderId): void;
  /** Called while SARTHI recovers from a failure: a retry, a switch, or when it worked again. */
  onStatus?(status: AiStatus): void;
}

export interface RunDeps {
  providers?: Record<ProviderId, Provider>;
  /** How long a provider may stay silent before the next one is tried (when there is a next one). */
  firstTokenTimeoutMs?: number;
  /** How long the last one may stay silent before it counts as failed. */
  finalTimeoutMs?: number;
  /** A provider that stops sending for this long, after it started, is treated as stalled. */
  idleTimeoutMs?: number;
  /** Retries of the last option after a temporary failure (live replies 1, notes 2). */
  maxRetries?: number;
  /** Waits between retries; replaced in tests. */
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
  /** The fetch used for provider requests (the main process passes Chromium's, which keeps connections open). */
  fetchFn?: typeof fetch;
}

export type JobRequest = Pick<ChatRequest, 'system' | 'user' | 'images' | 'maxTokens' | 'signal'>;

interface Attempt {
  provider: ProviderId;
  model: string;
}

/** How long the last option may stay silent, and how long a retry waits, per job. */
const LIMITS_BY_JOB: Record<Job, { first: number; final: number; retries: number; backoff: number; maxWait: number }> = {
  live: { first: FIRST_TOKEN_TIMEOUT_MS, final: 10_000, retries: 1, backoff: 400, maxWait: 4000 },
  screen: { first: 8000, final: 30_000, retries: 1, backoff: 500, maxWait: 6000 },
  summary: { first: 20_000, final: 120_000, retries: 2, backoff: 1500, maxWait: 15_000 },
};

/** A stream that goes quiet for this long, after text started, is cut off. */
const IDLE_TIMEOUT_MS = 25_000;

/**
 * The providers to try, in order. For notes and preparation each provider's
 * quick live model comes right after its own slower one, so a slow big model
 * does not leave the owner waiting when the same provider's fast one is ready.
 */
export function buildAttempts(job: Job, s: Settings): Attempt[] {
  const out: Attempt[] = [];
  for (const provider of providerOrder(job, s)) {
    const model = modelFor(provider, job, s);
    out.push({ provider, model });
    const quick = DEFAULT_MODELS[provider].live;
    if (job === 'summary' && quick !== model) out.push({ provider, model: quick });
  }
  return out;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/**
 * Run a request on the chosen provider. If it fails, stays silent too long,
 * or returns nothing, switch to the next option (another provider, or the
 * same provider's quick model for notes). The last option is retried a
 * limited number of times after a temporary failure, waiting as long as the
 * provider asked. Once any text has reached the caller there is no fallback:
 * the text is already on screen.
 */
export async function runJob(job: Job, req: JobRequest, s: Settings, cb: RunCallbacks, deps: RunDeps = {}): Promise<void> {
  const providers = deps.providers ?? PROVIDERS;
  const attempts = buildAttempts(job, s);
  if (attempts.length === 0) throw new NoApiKeyError();
  const limits = LIMITS_BY_JOB[job];
  const maxRetries = deps.maxRetries ?? limits.retries;
  const sleep = deps.sleep ?? defaultSleep;

  let lastError: unknown;
  let failed = false;
  let lastProvider: ProviderId | null = null;

  for (const [index, attempt] of attempts.entries()) {
    const isLast = index === attempts.length - 1;
    const next = attempts[index + 1];
    let retries = 0;

    for (;;) {
      if (req.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const controller = new AbortController();
      const cancel = () => controller.abort();
      req.signal?.addEventListener('abort', cancel);
      let answered = false;
      let timedOut = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, deps.idleTimeoutMs ?? IDLE_TIMEOUT_MS);
      };
      const firstTimer = setTimeout(
        () => {
          timedOut = true;
          controller.abort();
        },
        isLast ? (deps.finalTimeoutMs ?? limits.final) : (deps.firstTokenTimeoutMs ?? limits.first),
      );

      if (retries === 0 && lastProvider !== attempt.provider) cb.onProvider(attempt.provider);
      lastProvider = attempt.provider;
      try {
        await providers[attempt.provider].stream(
          { ...req, model: attempt.model, fast: job !== 'summary', signal: controller.signal },
          s.keys[attempt.provider].trim(),
          (text) => {
            if (!answered) {
              answered = true;
              clearTimeout(firstTimer);
            }
            armIdle();
            cb.onDelta(text);
          },
          deps.fetchFn,
        );
        if (answered) {
          if (failed) cb.onStatus?.({ kind: 'recovered', provider: attempt.provider });
          return;
        }
        lastError = new ProviderError(attempt.provider, null, 'The provider returned an empty answer.', 'empty');
      } catch (error) {
        if (req.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        const wrapped = timedOut
          ? new ProviderError(attempt.provider, null, 'The provider did not answer in time.', 'timeout')
          : error instanceof ProviderError
            ? error
            : new ProviderError(attempt.provider, null, 'Network error', 'network');
        // Text is already on screen: there is nothing to switch to.
        if (answered) throw wrapped;
        lastError = wrapped;
      } finally {
        clearTimeout(firstTimer);
        clearTimeout(idleTimer);
        req.signal?.removeEventListener('abort', cancel);
      }

      failed = true;
      const reason: ErrorClass = classifyError(lastError);
      if (!isLast && next) {
        if (reason === 'timeout') cb.onStatus?.({ kind: 'slow', provider: attempt.provider });
        cb.onStatus?.({ kind: 'switch', provider: attempt.provider, to: next.provider, reason });
        break;
      }

      // The last option: try again after a temporary failure, a limited number of times.
      if (!isTransient(reason) || retries >= maxRetries) break;
      const asked = lastError instanceof ProviderError ? lastError.retryAfterMs : null;
      if (asked !== null && asked > limits.maxWait) break;
      const wait = asked ?? limits.backoff * 2 ** retries;
      retries++;
      cb.onStatus?.({ kind: 'retry', provider: attempt.provider, reason, attempt: retries, waitMs: wait });
      await sleep(wait, req.signal);
    }
  }
  throw lastError;
}
