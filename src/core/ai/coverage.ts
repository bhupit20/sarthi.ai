import { PROVIDER_IDS, PROVIDER_NAMES, type ProviderId } from '../shared/types';

/**
 * With only one AI provider key there is nothing to fall back to: when that
 * provider rate-limits, times out or goes down, replies stop until it is back
 * (listening and the transcript carry on). Returns a short warning, or null
 * when there is a fallback (or no key at all, which is handled elsewhere).
 */
export function fallbackWarning(hasKey: Partial<Record<ProviderId, boolean>>): string | null {
  const withKey = PROVIDER_IDS.filter((id) => hasKey[id]);
  if (withKey.length !== 1) return null;
  return `Only ${PROVIDER_NAMES[withKey[0]!]} has a key, so there is no backup AI. If it is slow, rate-limited or down, replies pause until it recovers. Add a second provider’s key in Settings → AI providers.`;
}
