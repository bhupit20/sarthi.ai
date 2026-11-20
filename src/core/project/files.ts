/**
 * Which files of a project SARTHI reads, and how their text is made safe
 * before it is stored or shown to an AI provider. Pure, so every source
 * (folder, ZIP, GitHub) follows the same rules. Nothing here runs project
 * code.
 */

export type Language =
  | 'php'
  | 'blade'
  | 'dart'
  | 'javascript'
  | 'typescript'
  | 'vue'
  | 'python'
  | 'java'
  | 'kotlin'
  | 'swift'
  | 'go'
  | 'ruby'
  | 'csharp'
  | 'sql'
  | 'json'
  | 'yaml'
  | 'markdown'
  | 'html'
  | 'text';

export type Framework = 'laravel' | 'flutter' | 'react' | 'node' | 'vue' | 'next';

/** Directories never read: dependencies, builds, caches, version control, IDE files. */
export const DEFAULT_EXCLUDED_DIRS = [
  '.git',
  '.svn',
  '.hg',
  'node_modules',
  'vendor',
  'bower_components',
  'build',
  'dist',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.dart_tool',
  '.pub-cache',
  '.gradle',
  'Pods',
  '.idea',
  '.vscode',
  '__pycache__',
  '.venv',
  'venv',
  'storage/framework',
  'storage/logs',
  'storage/app',
  'bootstrap/cache',
  'public/build',
  'public/storage',
  'public/vendor',
  'ios/Flutter/ephemeral',
  'android/app/build',
];

/** Files never read, whatever the folder: secrets, keys, certificates, local databases, lock files. */
const SECRET_FILE = new RegExp(
  [
    String.raw`(^|/)\.env(\..*)?$`,
    String.raw`\.(pem|key|p8|p12|pfx|crt|cer|der|jks|keystore|ppk|gpg|asc)$`,
    String.raw`(^|/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$`,
    String.raw`(^|/)(credentials|secrets?|service[-_]account)[^/]*\.(json|ya?ml|txt)$`,
    String.raw`(^|/)google-services\.json$`,
    String.raw`(^|/)GoogleService-Info\.plist$`,
    String.raw`(^|/)auth\.json$`,
    String.raw`(^|/)\.npmrc$`,
    String.raw`(^|/)\.pypirc$`,
    String.raw`(^|/)key\.properties$`,
    String.raw`\.(sqlite3?|db|dump|bak|sql\.gz|sql\.zip)$`,
    String.raw`(^|/)(composer\.lock|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|pubspec\.lock|Podfile\.lock|Gemfile\.lock)$`,
    String.raw`\.min\.(js|css)$`,
    String.raw`\.(map|log)$`,
  ].join('|'),
  'i',
);

const LANGUAGES: Array<[RegExp, Language]> = [
  [/\.blade\.php$/i, 'blade'],
  [/\.php$/i, 'php'],
  [/\.dart$/i, 'dart'],
  [/\.(ts|tsx|mts|cts)$/i, 'typescript'],
  [/\.(js|jsx|mjs|cjs)$/i, 'javascript'],
  [/\.vue$/i, 'vue'],
  [/\.py$/i, 'python'],
  [/\.java$/i, 'java'],
  [/\.kts?$/i, 'kotlin'],
  [/\.swift$/i, 'swift'],
  [/\.go$/i, 'go'],
  [/\.rb$/i, 'ruby'],
  [/\.cs$/i, 'csharp'],
  [/\.sql$/i, 'sql'],
  [/\.json$/i, 'json'],
  [/\.ya?ml$/i, 'yaml'],
  [/\.(md|mdx)$/i, 'markdown'],
  [/\.html?$/i, 'html'],
  [/\.(txt|rst)$/i, 'text'],
];

/** The largest file read; larger ones are generated or data, not code. */
export const MAX_FILE_BYTES = 400_000;
/** At most this many files per source, so one huge folder cannot fill the Mac. */
export const MAX_FILES = 20_000;

export function languageOf(path: string): Language | null {
  for (const [pattern, language] of LANGUAGES) if (pattern.test(path)) return language;
  return null;
}

/** Owner-chosen exclusions: "tests/", "*.spec.ts", "docs/old". */
export interface ExcludeRules {
  dirs: string[];
  patterns: string[];
}

/** A simple .gitignore-style matcher: "dir/", "*.ext", "/path/from/root", "name". */
export function matchesPattern(path: string, pattern: string): boolean {
  const raw = pattern.trim();
  if (!raw || raw.startsWith('#') || raw.startsWith('!')) return false;
  const dirOnly = raw.endsWith('/');
  const p = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!p) return false;
  const escaped = p
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '.*');
  const anchored = raw.startsWith('/') || p.includes('/');
  const body = anchored ? `^${escaped}` : `(^|/)${escaped}`;
  return new RegExp(dirOnly ? `${body}/` : `${body}($|/)`).test(path);
}

/** Reads a .gitignore file into patterns (comments and negations are skipped). */
export function gitignorePatterns(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
}

export type SkipReason = 'excluded folder' | 'secret' | 'ignored' | 'not code or docs' | 'too large';

/**
 * Whether a project file is read, and why not. `path` is relative to the
 * project root, with "/" separators.
 */
export function skipReason(path: string, size: number, rules: ExcludeRules = { dirs: [], patterns: [] }): SkipReason | null {
  const clean = path.replace(/\\/g, '/').replace(/^\.\//, '');
  const folders = clean.split('/').slice(0, -1);
  for (const dir of [...DEFAULT_EXCLUDED_DIRS, ...rules.dirs]) {
    const d = dir.replace(/^\/+|\/+$/g, '');
    if (!d) continue;
    const excluded = d.includes('/') ? clean.startsWith(`${d}/`) || clean.includes(`/${d}/`) : folders.includes(d);
    if (excluded) return 'excluded folder';
  }
  if (SECRET_FILE.test(clean)) return 'secret';
  if (rules.patterns.some((p) => matchesPattern(clean, p))) return 'ignored';
  if (!languageOf(clean)) return 'not code or docs';
  if (size > MAX_FILE_BYTES) return 'too large';
  return null;
}

/** True when the bytes look like a binary file (a NUL byte in the first 8 KB). */
export function looksBinary(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 8192);
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return true;
  return false;
}

/** A .sql file full of INSERTs is a data dump (possibly customer data), not a schema. */
export function isDataDump(path: string, text: string): boolean {
  if (!/\.sql$/i.test(path)) return false;
  return (text.match(/^\s*INSERT\s+INTO/gim)?.length ?? 0) > 20;
}

const SECRET_VALUES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private key hidden]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[key hidden]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{10,}\b/g, '[key hidden]'],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, '[key hidden]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[token hidden]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[token hidden]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, '[token hidden]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[key hidden]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[token hidden]'],
];

/** password = "…", 'api_key' => '…', SECRET: "…" — the quoted value is hidden, the name kept. */
const NAMED_SECRET =
  /(\b[\w.-]*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|token|client[_-]?secret)[\w.-]*['"]?\s*(?:=>|=|:)\s*)(['"])([^'"\n]{6,})\2/gi;

/**
 * Hides secret values that sometimes sit in code (keys, tokens, passwords),
 * so they are never stored by SARTHI or sent to an AI provider. Values that
 * read config or the environment (env('DB_PASSWORD')) are not secrets and stay.
 */
export function redactSecrets(text: string): { text: string; hidden: number } {
  let hidden = 0;
  let out = text;
  for (const [pattern, replacement] of SECRET_VALUES) {
    out = out.replace(pattern, () => {
      hidden++;
      return replacement;
    });
  }
  out = out.replace(NAMED_SECRET, (match, name: string, quote: string, value: string) => {
    if (/^\s*$|^\[[a-z ]+ hidden\]$|^(env|config|process\.env)\b/i.test(value) || /^[A-Z][A-Z0-9_]+$/.test(value)) return match;
    hidden++;
    return `${name}${quote}[hidden]${quote}`;
  });
  return { text: out, hidden };
}

/** Frameworks recognised from the files a project has. */
export function detectFrameworks(paths: string[], read: (path: string) => string | undefined = () => undefined): Framework[] {
  const set = new Set(paths);
  const found = new Set<Framework>();
  const composer = read('composer.json') ?? '';
  if (set.has('artisan') || /laravel\/framework/.test(composer) || paths.some((p) => p.startsWith('app/Http/Controllers/'))) found.add('laravel');
  if (set.has('pubspec.yaml') && /flutter/.test(read('pubspec.yaml') ?? 'flutter')) found.add('flutter');
  const pkg = read('package.json') ?? '';
  if (/"next"\s*:/.test(pkg)) found.add('next');
  if (/"react"\s*:/.test(pkg)) found.add('react');
  if (/"vue"\s*:/.test(pkg)) found.add('vue');
  if (set.has('package.json') && found.size === [...found].filter((f) => f === 'laravel' || f === 'flutter').length && /"(express|fastify|koa|@nestjs\/core|hono)"\s*:/.test(pkg)) {
    found.add('node');
  }
  return [...found];
}
