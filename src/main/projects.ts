import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { gitignorePatterns, looksBinary, MAX_FILES, skipReason, type ExcludeRules, type SkipReason } from '../core/project/files';
import type { IncomingFile } from '../core/project/indexer';

/**
 * Reads project files for indexing: a folder the owner chose, a ZIP, or a
 * GitHub repository (read-only). Only reads; never runs anything from the
 * project, never writes into it. Files are handed over in batches.
 */

export interface ReadSummary {
  files: number;
  skipped: Partial<Record<SkipReason | 'binary' | 'limit', number>>;
}

export type Batch = (files: IncomingFile[]) => void;

const BATCH = 100;
/** The biggest ZIP or repository download accepted. */
export const MAX_ARCHIVE_BYTES = 400 * 1024 * 1024;

const hashOf = (bytes: Buffer) => createHash('sha1').update(bytes).digest('hex');

/** Reads every useful file under `root`, never following links out of it. */
export async function readFolder(root: string, rules: ExcludeRules, onBatch: Batch, signal?: AbortSignal): Promise<ReadSummary> {
  const base = resolve(root);
  const summary: ReadSummary = { files: 0, skipped: {} };
  const skip = (reason: keyof ReadSummary['skipped']) => (summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1);
  let ignore: string[] = [];
  try {
    ignore = gitignorePatterns(await readFile(join(base, '.gitignore'), 'utf8'));
  } catch {
    // No .gitignore.
  }
  const all: ExcludeRules = { dirs: rules.dirs, patterns: [...rules.patterns, ...ignore] };
  let batch: IncomingFile[] = [];
  const flush = () => {
    if (batch.length) onBatch(batch);
    batch = [];
  };

  const walk = async (dir: string): Promise<void> => {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = relative(base, full).split(sep).join('/');
      if (entry.isSymbolicLink()) continue; // links can point anywhere on the Mac
      if (entry.isDirectory()) {
        // Prune whole folders early: "vendor/x.php" would be skipped, so vendor/ is never opened.
        const probe = skipReason(`${rel}/probe.php`, 0, all);
        if (probe === 'excluded folder' || probe === 'ignored') continue;
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (summary.files >= MAX_FILES) {
        skip('limit');
        continue;
      }
      let size = 0;
      try {
        size = (await lstat(full)).size;
      } catch {
        continue;
      }
      const reason = skipReason(rel, size, all);
      if (reason) {
        skip(reason);
        continue;
      }
      const bytes = await readFile(full).catch(() => null);
      if (!bytes) continue;
      if (looksBinary(bytes)) {
        skip('binary');
        continue;
      }
      batch.push({ path: rel, text: bytes.toString('utf8'), size, hash: hashOf(bytes) });
      summary.files++;
      if (batch.length >= BATCH) flush();
    }
  };
  await walk(base);
  flush();
  return summary;
}

const run = (cmd: string, args: string[], timeout = 300_000) =>
  new Promise<void>((done, fail) =>
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (error) => (error ? fail(new Error('The archive could not be opened.')) : done())),
  );

/** An archive usually holds one top folder ("facilitymate-main/"): read from inside it. */
async function archiveRoot(dir: string): Promise<string> {
  const entries = (await readdir(dir, { withFileTypes: true })).filter((e) => e.name !== '__MACOSX' && !e.name.startsWith('.'));
  return entries.length === 1 && entries[0]!.isDirectory() ? join(dir, entries[0]!.name) : dir;
}

/**
 * Unpacks a ZIP with the Mac's own bsdtar (which refuses "../" and absolute
 * paths) into a private temporary folder, reads it, then deletes it.
 */
export async function readZip(zipPath: string, rules: ExcludeRules, onBatch: Batch, signal?: AbortSignal): Promise<ReadSummary> {
  const size = (await lstat(zipPath)).size;
  if (size > MAX_ARCHIVE_BYTES) throw new Error('This ZIP is larger than 400 MB. Leave out dependencies (vendor, node_modules) and builds, or choose the folder instead.');
  const dir = await mkdtemp(join(tmpdir(), 'sarthi-zip-'));
  try {
    await run('/usr/bin/tar', ['-xf', zipPath, '-C', dir]);
    return await readFolder(await archiveRoot(dir), rules, onBatch, signal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface GitHubOptions {
  token: string;
  fetchFn: typeof fetch;
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'SARTHI.AI',
  };
}

async function github<T>(path: string, { token, fetchFn }: GitHubOptions): Promise<T> {
  const res = await fetchFn(`https://api.github.com${path}`, { headers: githubHeaders(token) });
  if (res.status === 401) throw new Error('GitHub did not accept the token. Create a new read-only token and paste it again.');
  if (res.status === 403 || res.status === 404) throw new Error('GitHub says this token cannot see that repository. Give the token read access to it.');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}. Try again in a moment.`);
  return (await res.json()) as T;
}

/** Who the token belongs to, to show it works. */
export async function githubUser(options: GitHubOptions): Promise<string> {
  return (await github<{ login: string }>('/user', options)).login;
}

/** Repositories the token can read, most recently updated first. */
export async function githubRepos(options: GitHubOptions): Promise<Array<{ fullName: string; private: boolean; defaultBranch: string }>> {
  const out: Array<{ fullName: string; private: boolean; defaultBranch: string }> = [];
  for (let page = 1; page <= 5; page++) {
    const repos = await github<Array<{ full_name: string; private: boolean; default_branch: string }>>(`/user/repos?per_page=100&sort=updated&page=${page}`, options);
    out.push(...repos.map((r) => ({ fullName: r.full_name, private: r.private, defaultBranch: r.default_branch })));
    if (repos.length < 100) break;
  }
  return out;
}

export async function githubBranches(repo: string, options: GitHubOptions): Promise<string[]> {
  if (!REPO.test(repo)) throw new Error('That is not a repository name like owner/name.');
  return (await github<Array<{ name: string }>>(`/repos/${repo}/branches?per_page=100`, options)).map((b) => b.name);
}

/**
 * Downloads one branch as a single archive (read-only; nothing is pushed or
 * changed on GitHub), unpacks it privately, reads it, deletes it.
 */
export async function readGitHub(repo: string, branch: string, rules: ExcludeRules, onBatch: Batch, options: GitHubOptions, signal?: AbortSignal): Promise<ReadSummary> {
  if (!REPO.test(repo)) throw new Error('That is not a repository name like owner/name.');
  const res = await options.fetchFn(`https://api.github.com/repos/${repo}/tarball/${encodeURIComponent(branch)}`, { headers: githubHeaders(options.token), signal });
  if (res.status === 401) throw new Error('GitHub did not accept the token. Create a new read-only token and paste it again.');
  if (res.status === 403 || res.status === 404) throw new Error('GitHub says this token cannot see that repository or branch.');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}. Try again in a moment.`);
  const length = Number(res.headers.get('content-length') ?? 0);
  if (length > MAX_ARCHIVE_BYTES) throw new Error('This repository is larger than 400 MB to download. Use a local folder instead.');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error('This repository is larger than 400 MB to download. Use a local folder instead.');
  const dir = await mkdtemp(join(tmpdir(), 'sarthi-gh-'));
  try {
    const archive = join(dir, 'repo.tar.gz');
    await writeFile(archive, bytes);
    const out = join(dir, 'x');
    await run('/bin/mkdir', ['-p', out]);
    await run('/usr/bin/tar', ['-xzf', archive, '-C', out]);
    return await readFolder(await archiveRoot(out), rules, onBatch, signal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The folders the owner chose in the macOS dialog. Only these can ever be
 * read: a window cannot ask for any other path.
 */
export class ApprovedFolders {
  private folders: string[] = [];

  constructor(private readonly file: string) {
    try {
      if (existsSync(file)) this.folders = (JSON.parse(readFileSync(file, 'utf8')) as unknown[]).filter((f): f is string => typeof f === 'string');
    } catch {
      this.folders = [];
    }
  }

  add(folder: string): void {
    const path = resolve(folder);
    if (this.folders.includes(path)) return;
    this.folders.push(path);
    writeFileSync(this.file, JSON.stringify(this.folders), { mode: 0o600 });
  }

  allows(folder: string): boolean {
    return this.folders.includes(resolve(folder));
  }
}
