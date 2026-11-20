import { skipReason } from '../../core/project/files';
import { planIndex, projectFrameworks, type IncomingFile, type Project, type ProjectSource } from '../../core/project/indexer';
import type { Db } from '../../core/storage/db';
import type { SarthiApi } from '../../shared/api';

/**
 * Brings one project source up to date: reads it (main process), then
 * indexes only new and changed files, batch by batch, and removes files
 * that are gone. Runs in the background; nothing is read during a call.
 */

export interface SyncProgress {
  /** Files received so far. */
  read: number;
  /** Files indexed again (new or changed). */
  indexed: number;
}

export interface SyncResult {
  project: Project;
  error?: string;
}

/** Files whose content tells the framework (composer.json, pubspec.yaml, package.json, artisan). */
const FRAMEWORK_FILE = /(^|\/)(composer\.json|pubspec\.yaml|package\.json|artisan)$/;

let jobs = 0;

function withSource(project: Project, sourceId: string, patch: Partial<ProjectSource>): Project {
  return { ...project, sources: project.sources.map((s) => (s.id === sourceId ? { ...s, ...patch } : s)) };
}

/** Save the source's result, with frameworks found and the number of symbols indexed. */
async function finish(db: Db, project: Project, sourceId: string, files: Map<string, string>, patch: Partial<ProjectSource>): Promise<Project> {
  const frameworks = projectFrameworks([...files].map(([path, text]) => ({ path, text })));
  const { symbols } = await db.codeFor(project.clientId);
  const count = symbols.filter((s) => s.projectId === project.id && s.sourceId === sourceId).length;
  const latest = (await db.getProject(project.id)) ?? project;
  const updated = withSource({ ...latest, frameworks: [...new Set([...latest.frameworks, ...frameworks])] }, sourceId, { ...patch, symbols: count });
  await db.saveProject(updated);
  return updated;
}

export async function syncSource(
  db: Db,
  api: SarthiApi['projects'],
  project: Project,
  sourceId: string,
  onProgress: (p: SyncProgress) => void = () => {},
): Promise<SyncResult> {
  const source = project.sources.find((s) => s.id === sourceId);
  if (!source) return { project, error: 'This source no longer exists.' };
  const spec =
    source.kind === 'github' && source.repo && source.branch
      ? ({ kind: 'github', repo: source.repo, branch: source.branch } as const)
      : (source.kind === 'folder' || source.kind === 'zip') && source.folderPath
        ? ({ kind: source.kind, path: source.folderPath } as const)
        : null;
  if (!spec) return { project, error: 'Uploaded files are updated by uploading them again.' };

  let current = withSource(project, sourceId, { status: 'indexing', error: undefined });
  await db.saveProject(current);
  const previous = await db.sourceHashes(project.id, sourceId);
  const seen = new Set<string>();
  const texts = new Map<string, string>();
  const progress: SyncProgress = { read: 0, indexed: 0 };
  const jobId = `sync-${Date.now()}-${++jobs}`;
  // Batches are indexed one after another, in the order they arrive.
  let chain: Promise<void> = Promise.resolve();
  const off = api.onBatch(({ jobId: id, files }) => {
    if (id !== jobId) return;
    chain = chain.then(async () => {
      for (const f of files) {
        seen.add(f.path);
        // Paths matter for detection too (app/Http/Controllers/ means Laravel); only small manifests keep their text.
        texts.set(f.path, FRAMEWORK_FILE.test(f.path) ? f.text : '');
      }
      const plan = planIndex(current, sourceId, files, previous, false);
      await db.applyIndex(project.id, sourceId, plan);
      progress.read += files.length;
      progress.indexed += plan.upserts.length;
      onProgress({ ...progress });
    });
  });
  try {
    const result = await api.read(jobId, spec, current.exclude);
    await chain;
    if (result.error || !result.summary) {
      current = await finish(db, current, sourceId, texts, { status: 'error', error: result.error ?? 'The source could not be read.' });
      return { project: current, error: current.sources.find((s) => s.id === sourceId)?.error };
    }
    // Files that are gone from the source are removed from the index.
    const deleted = [...previous.keys()].filter((p) => !seen.has(p));
    if (deleted.length) await db.applyIndex(project.id, sourceId, { upserts: [], deleted });
    const skipped = Object.values(result.summary.skipped).reduce((n, x) => n + (x ?? 0), 0);
    current = await finish(db, current, sourceId, texts, { status: 'ready', syncedAt: Date.now(), files: seen.size, skipped });
    return { project: current };
  } finally {
    off();
  }
}

/** SHA-1 of a file's bytes, so the same file is not indexed twice. */
async function hashBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Index files the owner uploaded one by one. Files already there with the
 * same content are not indexed again; nothing else is removed.
 */
export async function addFiles(db: Db, project: Project, sourceId: string, files: File[], onProgress: (p: SyncProgress) => void = () => {}): Promise<SyncResult> {
  const incoming: IncomingFile[] = [];
  let skipped = 0;
  for (const file of files) {
    const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (skipReason(path, file.size, project.exclude)) {
      skipped++;
      continue;
    }
    const bytes = await file.arrayBuffer();
    if (new Uint8Array(bytes).subarray(0, 8192).includes(0)) {
      skipped++;
      continue;
    }
    incoming.push({ path, text: new TextDecoder().decode(bytes), size: file.size, hash: await hashBytes(bytes) });
  }
  const previous = await db.sourceHashes(project.id, sourceId);
  const plan = planIndex(project, sourceId, incoming, previous, false);
  await db.applyIndex(project.id, sourceId, plan);
  onProgress({ read: incoming.length, indexed: plan.upserts.length });
  const all = await db.sourceHashes(project.id, sourceId);
  const source = project.sources.find((s) => s.id === sourceId);
  const updated = await finish(db, project, sourceId, new Map(incoming.map((f) => [f.path, f.text])), {
    status: 'ready',
    syncedAt: Date.now(),
    files: all.size,
    skipped: (source?.skipped ?? 0) + skipped,
  });
  return { project: updated };
}
