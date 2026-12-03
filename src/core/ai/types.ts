import type { ProviderId } from '../shared/types';

export interface ChatRequest {
  /** Stable instructions and memory. Sent in a form the provider can cache. */
  system: string;
  user: string;
  /** Pictures for the user message, as data URLs (image/jpeg or image/png). */
  images?: string[];
  model: string;
  maxTokens: number;
  /** True for live replies: prefer the quickest answer the model can give. */
  fast: boolean;
  signal?: AbortSignal;
}

export interface Provider {
  id: ProviderId;
  stream(req: ChatRequest, apiKey: string, onDelta: (text: string) => void, fetchFn?: typeof fetch): Promise<void>;
}

/** What kind of failure a provider reported (decides whether to retry, switch or give up). */
export type ErrorClass = 'auth' | 'rate' | 'timeout' | 'server' | 'network' | 'empty' | 'other';

export class ProviderError extends Error {
  /** How long the provider asked us to wait before trying again, when it said. */
  public retryAfterMs: number | null = null;

  constructor(
    public readonly provider: ProviderId,
    public readonly status: number | null,
    message: string,
    /** Set when the cause is known without a status (our own timeout, an empty answer). */
    public readonly kind?: ErrorClass,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Sort an error into the kinds the runner handles differently. */
export function classifyError(error: unknown): ErrorClass {
  if (!(error instanceof ProviderError)) return 'network';
  if (error.kind) return error.kind;
  const status = error.status;
  if (status === null) return 'network';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate';
  if (status === 408 || status === 504) return 'timeout';
  if (status >= 500) return 'server';
  return 'other';
}

/** Worth trying again: the problem is on the way, not in the request or the key. */
export const isTransient = (kind: ErrorClass): boolean => kind === 'rate' || kind === 'timeout' || kind === 'server' || kind === 'network' || kind === 'empty';

/** What the runner tells the app while it recovers, so the screen can say so calmly. */
export type AiStatus =
  | { kind: 'retry'; provider: ProviderId; reason: ErrorClass; attempt: number; waitMs: number }
  | { kind: 'switch'; provider: ProviderId; to: ProviderId; reason: ErrorClass }
  | { kind: 'slow'; provider: ProviderId }
  | { kind: 'recovered'; provider: ProviderId };

export class NoApiKeyError extends Error {
  constructor() {
    super('No API key is configured');
    this.name = 'NoApiKeyError';
  }
}

export function isAbort(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'APIUserAbortError';
}

/** Split a data URL into its media type and base64 data. */
export function dataUrlParts(url: string): { mediaType: string; data: string } {
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/s.exec(url);
  if (!match) throw new Error('Not an image data URL');
  return { mediaType: match[1]!, data: match[2]! };
}

/** Never let a key travel inside an error message. */
export function scrub(message: string, apiKey: string): string {
  return apiKey ? message.split(apiKey).join('[key hidden]') : message;
}

/** Build a ProviderError from a failed HTTP response, using the provider's own message. */
export async function httpError(provider: ProviderId, res: Response, apiKey: string): Promise<ProviderError> {
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: { message?: string } | string } | Array<{ error?: { message?: string } }>;
    const error = Array.isArray(body) ? body[0]?.error : body.error;
    const text = typeof error === 'string' ? error : error?.message;
    if (text) message = text;
  } catch {
    // Body was not JSON; the status code is enough.
  }
  const error = new ProviderError(provider, res.status, scrub(message, apiKey));
  error.retryAfterMs = parseRetryAfter(res.headers?.get('retry-after') ?? null);
  return error;
}

/** "Retry-After" is seconds or a date; returns milliseconds, or null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}
