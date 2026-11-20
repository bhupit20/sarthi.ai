import { detectFrameworks, isDataDump, languageOf, redactSecrets, type ExcludeRules, type Framework, type Language } from './files';
import { chunkCode, type CodeChunk } from './search';
import { extractSymbols, type CodeSymbol } from './symbols';

/**
 * Projects: a client's software (FacilityMate inside Adrian's client), with
 * its sources and the code index built from them. Every stored record keeps
 * the client it belongs to, so retrieval can be limited to one client.
 */

export type SourceKind = 'files' | 'zip' | 'folder' | 'github';

export interface ProjectSource {
  id: string;
  kind: SourceKind;
  /** "FacilityMate API (GitHub, main)", "facilitymate.zip", "~/Code/facilitymate". */
  label: string;
  /** A local folder the owner chose. */
  folderPath?: string;
  /** "owner/name" on GitHub. */
  repo?: string;
  branch?: string;
  status: 'new' | 'indexing' | 'ready' | 'error';
  error?: string;
  syncedAt: number | null;
  files: number;
  symbols: number;
  /** Files left out (dependencies, secrets, too large…). */
  skipped: number;
}

export interface Project {
  id: string;
  clientId: string;
  name: string;
  description: string;
  frameworks: Framework[];
  exclude: ExcludeRules;
  sources: ProjectSource[];
  createdAt: number;
}

/** One file as read from a source, before indexing. `hash` changes when the content changes. */
export interface IncomingFile {
  path: string;
  text: string;
  size: number;
  hash: string;
}

export interface StoredFile {
  /** `${projectId}:${sourceId}:${path}` */
  id: string;
  projectId: string;
  clientId: string;
  sourceId: string;
  path: string;
  language: Language;
  hash: string;
  size: number;
  /** With secret values hidden. */
  text: string;
}

export interface StoredChunk extends CodeChunk {
  projectId: string;
  clientId: string;
  sourceId: string;
  fileId: string;
}

export interface StoredSymbol extends CodeSymbol {
  id: string;
  projectId: string;
  clientId: string;
  sourceId: string;
  fileId: string;
}

export interface IndexedFile {
  file: StoredFile;
  chunks: StoredChunk[];
  symbols: StoredSymbol[];
}

export interface IndexPlan {
  /** New or changed files, ready to store. */
  upserts: IndexedFile[];
  /** Paths that are gone from the source. */
  deleted: string[];
  unchanged: number;
  /** Files dropped here: data dumps. */
  dropped: number;
  secretsHidden: number;
}

export const fileId = (projectId: string, sourceId: string, path: string) => `${projectId}:${sourceId}:${path}`;

/** Index one file: hide secrets, cut into numbered chunks, read its symbols. */
export function indexFile(project: Pick<Project, 'id' | 'clientId'>, sourceId: string, incoming: IncomingFile): { indexed: IndexedFile; hidden: number } | null {
  const language = languageOf(incoming.path);
  if (!language || isDataDump(incoming.path, incoming.text)) return null;
  const { text, hidden } = redactSecrets(incoming.text);
  const id = fileId(project.id, sourceId, incoming.path);
  const base = { projectId: project.id, clientId: project.clientId, sourceId, fileId: id };
  const chunks = chunkCode(incoming.path, language, text).map((c, i) => ({ ...c, ...base, id: `${id}#${i}` }));
  const symbols = extractSymbols(incoming.path, language, text).map((s, i) => ({ ...s, ...base, id: `${id}@${i}` }));
  return {
    indexed: {
      file: { id, projectId: project.id, clientId: project.clientId, sourceId, path: incoming.path, language, hash: incoming.hash, size: incoming.size, text },
      chunks,
      symbols,
    },
    hidden,
  };
}

/**
 * Compares what a source has now with what was indexed before: only new
 * and changed files are indexed again, and files that disappeared are
 * removed. `complete` is false when only some files were sent (single
 * uploads): then nothing is treated as deleted.
 */
export function planIndex(
  project: Pick<Project, 'id' | 'clientId'>,
  sourceId: string,
  incoming: IncomingFile[],
  previous: Map<string, string>,
  complete = true,
): IndexPlan {
  const plan: IndexPlan = { upserts: [], deleted: [], unchanged: 0, dropped: 0, secretsHidden: 0 };
  const seen = new Set<string>();
  for (const file of incoming) {
    seen.add(file.path);
    if (previous.get(file.path) === file.hash) {
      plan.unchanged++;
      continue;
    }
    const result = indexFile(project, sourceId, file);
    if (!result) {
      plan.dropped++;
      if (previous.has(file.path)) plan.deleted.push(file.path);
      continue;
    }
    plan.secretsHidden += result.hidden;
    plan.upserts.push(result.indexed);
  }
  if (complete) for (const path of previous.keys()) if (!seen.has(path)) plan.deleted.push(path);
  return plan;
}

/** Frameworks from all files of a project, at the root or one folder down (monorepos: "api/", "app/"). */
export function projectFrameworks(files: Array<{ path: string; text: string }>): Framework[] {
  const found = new Set<Framework>();
  const check = (list: Array<{ path: string; text: string }>) => {
    const byPath = new Map(list.map((f) => [f.path, f.text]));
    for (const framework of detectFrameworks([...byPath.keys()], (p) => byPath.get(p))) found.add(framework);
  };
  check(files);
  const roots = new Set(files.filter((f) => f.path.includes('/')).map((f) => f.path.split('/')[0]!));
  for (const root of roots) {
    check(files.filter((f) => f.path.startsWith(`${root}/`)).map((f) => ({ path: f.path.slice(root.length + 1), text: f.text })));
  }
  return [...found];
}

const FRAMEWORK_NAMES: Record<Framework, string> = { laravel: 'Laravel', flutter: 'Flutter', react: 'React', node: 'Node.js', vue: 'Vue', next: 'Next.js' };

/** A short description for the prompt: "FacilityMate. Built with Laravel and Flutter. 12 routes, 4 app screens." */
export function projectOutline(project: Project, symbols: CodeSymbol[]): string {
  const count = (kind: CodeSymbol['kind'], one: string, many: string) => {
    const n = symbols.filter((s) => s.kind === kind).length;
    return n ? `${n} ${n === 1 ? one : many}` : '';
  };
  const frameworks = project.frameworks.map((f) => FRAMEWORK_NAMES[f]);
  const built = frameworks.length ? ` Built with ${frameworks.length > 1 ? `${frameworks.slice(0, -1).join(', ')} and ${frameworks.at(-1)}` : frameworks[0]}.` : '';
  const parts = [
    count('route', 'route', 'routes'),
    count('controller', 'controller', 'controllers'),
    count('model', 'model', 'models'),
    count('table', 'database table', 'database tables'),
    count('screen', 'app screen', 'app screens'),
  ].filter(Boolean);
  return `${project.name}${project.description ? ` (${project.description})` : ''}.${built}${parts.length ? ` ${parts.join(', ')}.` : ''}`;
}
