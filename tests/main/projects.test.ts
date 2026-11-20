import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IncomingFile } from '../../src/core/project/indexer';
import { ApprovedFolders, githubBranches, githubRepos, githubUser, readFolder, readGitHub, readZip } from '../../src/main/projects';

const NO_RULES = { dirs: [], patterns: [] };

/** A small Laravel project on disk, with things that must be left out. */
function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'sarthi-proj-'));
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  put('app/Http/Controllers/VisitController.php', '<?php class VisitController {}');
  put('routes/api.php', "<?php Route::get('/visits', [VisitController::class, 'index']);");
  put('vendor/laravel/framework/Big.php', '<?php // dependency');
  put('node_modules/x/index.js', 'module.exports = 1');
  put('.env', 'DB_PASSWORD=secret');
  put('storage/logs/laravel.log', 'log');
  put('public/logo.png', Buffer.from([137, 80, 78, 71, 0, 0]));
  put('notes.txt', Buffer.from([65, 0, 66]));
  put('docs/old/legacy.md', '# old');
  put('.gitignore', 'docs/old/\n');
  symlinkSync('/etc', join(root, 'etc-link'));
  return root;
}

async function collect(read: (onBatch: (f: IncomingFile[]) => void) => Promise<unknown>) {
  const files: IncomingFile[] = [];
  const summary = await read((batch) => files.push(...batch));
  return { files, summary };
}

describe('readFolder', () => {
  it('reads code and docs only, skipping dependencies, secrets, binaries, links and ignored files', async () => {
    const root = makeProject();
    const { files, summary } = await collect((b) => readFolder(root, NO_RULES, b));
    expect(files.map((f) => f.path).sort()).toEqual(['app/Http/Controllers/VisitController.php', 'routes/api.php']);
    expect(files[0]!.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(summary).toMatchObject({ files: 2, skipped: { secret: 1, binary: 1, 'not code or docs': 2 } });
  });

  it('follows the owner exclusions', async () => {
    const root = makeProject();
    const { files } = await collect((b) => readFolder(root, { dirs: ['routes'], patterns: [] }, b));
    expect(files.map((f) => f.path)).toEqual(['app/Http/Controllers/VisitController.php']);
  });
});

describe('readZip', () => {
  it('reads a ZIP with one top folder and deletes what it unpacked', async () => {
    const root = makeProject();
    const parent = mkdtempSync(join(tmpdir(), 'sarthi-zipsrc-'));
    const zip = join(parent, 'facilitymate.zip');
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', root, zip]);
    const { files } = await collect((b) => readZip(zip, NO_RULES, b));
    expect(files.map((f) => f.path).sort()).toEqual(['app/Http/Controllers/VisitController.php', 'routes/api.php']);
  });
});

describe('GitHub', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('checks the token, lists repositories and branches, read-only', async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
      expect(init?.method ?? 'GET').toBe('GET');
      if (url.endsWith('/user')) return json({ login: 'allen' });
      if (url.includes('/user/repos')) return json([{ full_name: 'acme/facilitymate', private: true, default_branch: 'main' }]);
      if (url.includes('/branches')) return json([{ name: 'main' }, { name: 'develop' }]);
      return json({}, 404);
    }) as unknown as typeof fetch;
    const options = { token: 'tok', fetchFn };
    expect(await githubUser(options)).toBe('allen');
    expect(await githubRepos(options)).toEqual([{ fullName: 'acme/facilitymate', private: true, defaultBranch: 'main' }]);
    expect(await githubBranches('acme/facilitymate', options)).toEqual(['main', 'develop']);
    await expect(githubBranches('../../etc', options)).rejects.toThrow('owner/name');
  });

  it('explains a rejected token', async () => {
    const fetchFn = (async () => json({ message: 'Bad credentials' }, 401)) as unknown as typeof fetch;
    await expect(githubUser({ token: 'bad', fetchFn })).rejects.toThrow('did not accept the token');
  });

  it('downloads one branch archive and reads it', async () => {
    const root = makeProject();
    const parent = mkdtempSync(join(tmpdir(), 'sarthi-tar-'));
    const tar = join(parent, 'repo.tar.gz');
    execFileSync('/usr/bin/tar', ['-czf', tar, '-C', join(root, '..'), root.split('/').pop()!]);
    const fetchFn = vi.fn(async (url: string) => {
      expect(url).toBe('https://api.github.com/repos/acme/facilitymate/tarball/feature%2Fvisits');
      return new Response(readFileSync(tar));
    }) as unknown as typeof fetch;
    const { files } = await collect((b) => readGitHub('acme/facilitymate', 'feature/visits', NO_RULES, b, { token: 'tok', fetchFn }));
    expect(files.map((f) => f.path).sort()).toEqual(['app/Http/Controllers/VisitController.php', 'routes/api.php']);
  });
});

describe('ApprovedFolders', () => {
  it('only allows folders the owner chose, and remembers them', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sarthi-approved-')), 'approved.json');
    const approved = new ApprovedFolders(file);
    approved.add('/Users/a/Code/facilitymate/');
    expect(approved.allows('/Users/a/Code/facilitymate')).toBe(true);
    expect(approved.allows('/Users/a/Code')).toBe(false);
    expect(approved.allows('/Users/a/Code/facilitymate/../other')).toBe(false);
    expect(new ApprovedFolders(file).allows('/Users/a/Code/facilitymate')).toBe(true);
  });
});
