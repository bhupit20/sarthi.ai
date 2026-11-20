import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PROVIDER_IDS, type ProviderId } from '../core/shared/types';

/** The parts of Electron's safeStorage used here (backed by the macOS Keychain). */
export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * API keys, encrypted with a Keychain-held key and kept in the app's own
 * folder. Only the main process reads them; screens only learn which
 * providers have a key.
 */
export class KeyStore<K extends string = ProviderId> {
  private encrypted: Partial<Record<K, string>> = {};

  constructor(
    private readonly path: string,
    private readonly cipher: Cipher,
    /** The names that may be stored (the AI providers, or 'github'). */
    private readonly ids: readonly K[] = PROVIDER_IDS as unknown as readonly K[],
  ) {
    try {
      if (existsSync(path)) this.encrypted = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      this.encrypted = {};
    }
  }

  set(provider: K, key: string): void {
    if (!this.ids.includes(provider)) throw new Error('Unknown key name.');
    const value = key.trim();
    if (!value) {
      delete this.encrypted[provider];
    } else {
      if (!this.cipher.isEncryptionAvailable()) {
        throw new Error('The macOS Keychain is not available, so the key cannot be stored safely.');
      }
      this.encrypted[provider] = this.cipher.encryptString(value).toString('base64');
    }
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.encrypted), { mode: 0o600 });
  }

  get(provider: K): string {
    const value = this.encrypted[provider];
    if (!value) return '';
    try {
      return this.cipher.decryptString(Buffer.from(value, 'base64'));
    } catch {
      return '';
    }
  }

  all(): Record<K, string> {
    return Object.fromEntries(this.ids.map((id) => [id, this.get(id)])) as Record<K, string>;
  }

  status(): Record<K, boolean> {
    return Object.fromEntries(this.ids.map((id) => [id, Boolean(this.encrypted[id])])) as Record<K, boolean>;
  }
}
