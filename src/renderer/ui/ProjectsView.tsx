import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Framework } from '../../core/project/files';
import { type Project, type ProjectSource, type SourceKind } from '../../core/project/indexer';
import { CodeIndex, findExact, type CodeHit } from '../../core/project/search';
import type { CodeSymbol } from '../../core/project/symbols';
import { newId, type Db } from '../../core/storage/db';
import type { Client } from '../../core/shared/types';
import type { SarthiApi } from '../../shared/api';
import { addFiles, syncSource, type SyncProgress } from '../lib/projectSync';
import { formatDate, formatTime } from './format';
import { Icon, type IconName } from './icons';
import { Banner, EmptyState, PageHead, useConfirm } from './ui';

const FRAMEWORK_LABEL: Record<Framework, string> = { laravel: 'Laravel', flutter: 'Flutter', react: 'React', node: 'Node.js', vue: 'Vue', next: 'Next.js' };
const SOURCE_ICON: Record<SourceKind, IconName> = { folder: 'folder', zip: 'archive', github: 'branch', files: 'fileText' };
const SOURCE_KIND: Record<SourceKind, string> = { folder: 'Folder on this Mac', zip: 'ZIP', github: 'GitHub', files: 'Uploaded files' };

type Api = Pick<SarthiApi, 'projects' | 'github'>;

const newSource = (kind: SourceKind, label: string, extra: Partial<ProjectSource> = {}): ProjectSource => ({
  id: newId(),
  kind,
  label,
  status: 'new',
  syncedAt: null,
  files: 0,
  symbols: 0,
  skipped: 0,
  ...extra,
});

function sourceStatus(s: ProjectSource, progress?: SyncProgress): string {
  if (s.status === 'indexing') return progress ? `Reading… ${progress.read} files, ${progress.indexed} new or changed` : 'Reading…';
  if (s.status === 'error') return s.error ?? 'Could not be read.';
  if (!s.syncedAt) return 'Not read yet';
  return `${s.files} files · ${s.symbols} code items · updated ${formatDate(s.syncedAt)} ${formatTime(s.syncedAt)}${s.skipped ? ` · ${s.skipped} left out` : ''}`;
}

/** Pattern 1 (List / Index) for all projects; Pattern 2 (Detail / Record) for one. */
export function ProjectsView({ db, api }: { db: Db; api: Api }) {
  const confirm = useConfirm();
  const [clients, setClients] = useState<Client[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = await db.listClients();
    setClients(list);
    setProjects((await Promise.all(list.map((c) => db.listProjects(c.id)))).flat());
  }, [db]);
  useEffect(() => void load(), [load]);

  const clientName = useMemo(() => new Map(clients.map((c) => [c.id, c.name])), [clients]);
  const open = projects.find((p) => p.id === openId);

  if (open) {
    return (
      <ProjectDetail
        key={open.id}
        db={db}
        api={api}
        project={open}
        clientName={clientName.get(open.clientId) ?? 'a deleted client'}
        onChange={(p) => setProjects((all) => all.map((x) => (x.id === p.id ? p : x)))}
        onBack={() => setOpenId(null)}
        onDelete={async () => {
          if (!(await confirm(`Delete ${open.name}? Its code index is removed from SARTHI. Your files and GitHub are not touched.`, 'Delete project'))) return;
          await db.deleteProject(open.id);
          setOpenId(null);
          await load();
        }}
      />
    );
  }

  return (
    <div className="column projects">
      <PageHead
        title="Projects"
        description="Your clients’ software. SARTHI reads the code before your calls, so technical answers use how it really works. Read-only: secrets, dependencies and builds are left out, and nothing is changed."
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)} disabled={creating || clients.length === 0}>
            <Icon name="plus" size={16} />
            New project
          </button>
        }
      />
      {clients.length === 0 && <Banner kind="info">Add a client first (Clients page); every project belongs to one client.</Banner>}
      {error && (
        <Banner kind="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}
      {creating && (
        <NewProject
          clients={clients}
          onCancel={() => setCreating(false)}
          onCreate={async (name, clientId, description) => {
            const project: Project = {
              id: newId(),
              clientId,
              name,
              description,
              frameworks: [],
              exclude: { dirs: [], patterns: [] },
              sources: [],
              createdAt: Date.now(),
            };
            try {
              await db.saveProject(project);
              setCreating(false);
              await load();
              setOpenId(project.id);
            } catch (e) {
              setError(e instanceof Error ? e.message : 'The project could not be saved.');
            }
          }}
        />
      )}
      <div className="frame">
        {projects.length === 0 ? (
          <EmptyState icon="code" title="No projects yet">
            Create a project for a client, then add its code: a folder on this Mac, a ZIP, files, or a GitHub repository.
          </EmptyState>
        ) : (
          <ul className="frame-list" aria-label="Projects">
            {projects.map((p) => {
              const files = p.sources.reduce((n, s) => n + s.files, 0);
              const busy = p.sources.some((s) => s.status === 'indexing');
              const failed = p.sources.some((s) => s.status === 'error');
              return (
                <li key={p.id}>
                  <button className="list-row" onClick={() => setOpenId(p.id)}>
                    <Icon name="code" size={18} />
                    <span className="list-row-main">
                      <span className="list-row-title">{p.name}</span>
                      <span className="list-row-meta">
                        {clientName.get(p.clientId) ?? 'A deleted client'}
                        {p.frameworks.length ? ` · ${p.frameworks.map((f) => FRAMEWORK_LABEL[f]).join(', ')}` : ''} · {files} files
                        {busy ? ' · reading…' : failed ? ' · a source could not be read' : ''}
                      </span>
                    </span>
                    <Icon name="chevronRight" size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="frame-foot">
          <span>
            {projects.length} project{projects.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    </div>
  );
}

function NewProject({ clients, onCreate, onCancel }: { clients: Client[]; onCreate(name: string, clientId: string, description: string): void; onCancel(): void }) {
  const [name, setName] = useState('');
  const [clientId, setClientId] = useState(clients[0]?.id ?? '');
  const [description, setDescription] = useState('');
  const [tried, setTried] = useState(false);
  return (
    <form
      className="card stack"
      aria-label="New project"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (name.trim() && clientId) onCreate(name.trim(), clientId, description.trim());
      }}
    >
      <div className="field">
        <label className="field-label" htmlFor="project-name">
          Project name
        </label>
        <input id="project-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="FacilityMate" aria-invalid={tried && !name.trim()} autoFocus />
        {tried && !name.trim() && <span className="field-error">Give the project a name.</span>}
      </div>
      <div className="field">
        <label className="field-label" htmlFor="project-client">
          Client
        </label>
        <select id="project-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <span className="field-help">Its code is only ever used in this client’s calls.</span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="project-description">
          What it is (optional)
        </label>
        <input id="project-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Facility management: web admin and field app" />
      </div>
      <div className="row">
        <button className="btn btn-primary" type="submit">
          Create project
        </button>
        <button className="btn" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface DetailProps {
  db: Db;
  api: Api;
  project: Project;
  clientName: string;
  onChange(project: Project): void;
  onBack(): void;
  onDelete(): void;
}

function ProjectDetail({ db, api, project, clientName, onChange, onBack, onDelete }: DetailProps) {
  const confirm = useConfirm();
  const [progress, setProgress] = useState<Record<string, SyncProgress>>({});
  const [error, setError] = useState<string | null>(null);
  const [showGitHub, setShowGitHub] = useState(false);
  const [exclude, setExclude] = useState(project.exclude.patterns.join('\n'));
  const fileInput = useRef<HTMLInputElement>(null);

  const save = async (next: Project) => {
    await db.saveProject(next);
    onChange(next);
  };

  const sync = async (p: Project, sourceId: string) => {
    onChange({ ...p, sources: p.sources.map((s) => (s.id === sourceId ? { ...s, status: 'indexing' } : s)) });
    const result = await syncSource(db, api.projects, p, sourceId, (pr) => setProgress((all) => ({ ...all, [sourceId]: pr })));
    setProgress((all) => {
      const { [sourceId]: _done, ...rest } = all;
      return rest;
    });
    onChange(result.project);
    if (result.error) setError(result.error);
  };

  const addSource = async (source: ProjectSource) => {
    const next = { ...project, sources: [...project.sources, source] };
    await save(next);
    await sync(next, source.id);
  };

  const chooseFolder = async () => {
    const picked = await api.projects.pickFolder();
    if (picked) await addSource(newSource('folder', picked.path.replace(/^\/Users\/[^/]+/, '~'), { folderPath: picked.path }));
  };
  const chooseZip = async () => {
    const picked = await api.projects.pickZip();
    if (picked) await addSource(newSource('zip', picked.name, { folderPath: picked.path }));
  };
  const upload = async (files: File[]) => {
    if (!files.length) return;
    let p = project;
    let source = p.sources.find((s) => s.kind === 'files');
    if (!source) {
      source = newSource('files', 'Uploaded files');
      p = { ...p, sources: [...p.sources, source] };
      await save(p);
    }
    const result = await addFiles(db, p, source.id, files);
    onChange(result.project);
  };
  const removeSource = async (s: ProjectSource) => {
    if (!(await confirm(`Remove “${s.label}” from ${project.name}? Its files leave SARTHI’s index; the folder, ZIP or repository itself is not touched.`, 'Remove source'))) return;
    await db.deleteProjectSource(project.id, s.id);
    const latest = await db.getProject(project.id);
    if (latest) onChange(latest);
  };

  return (
    <div className="column projects">
      <button className="btn-link back-link" onClick={onBack}>
        <Icon name="chevronLeft" size={16} />
        All projects
      </button>
      <PageHead
        title={project.name}
        description={`${clientName}${project.frameworks.length ? ` · ${project.frameworks.map((f) => FRAMEWORK_LABEL[f]).join(', ')}` : ''}${project.description ? ` · ${project.description}` : ''}`}
        actions={
          <button className="btn" onClick={onDelete}>
            <Icon name="trash" size={16} />
            Delete project
          </button>
        }
      />
      {error && (
        <Banner kind="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}

      <section className="card stack" aria-labelledby="sources-title">
        <h2 className="section-label" id="sources-title">
          Code
        </h2>
        {project.sources.length === 0 ? (
          <p className="muted">No code yet. Add the project’s folder, a ZIP, files or a GitHub repository. Reading happens now, before your calls.</p>
        ) : (
          <ul className="frame-list" aria-label="Sources">
            {project.sources.map((s) => (
              <li key={s.id}>
                <div className="list-row list-row-static">
                  <Icon name={SOURCE_ICON[s.kind]} size={18} />
                  <span className="list-row-main">
                    <span className="list-row-title">{s.label}</span>
                    <span className={s.status === 'error' ? 'list-row-meta field-error' : 'list-row-meta'} role={s.status === 'indexing' ? 'status' : undefined}>
                      {SOURCE_KIND[s.kind]}
                      {s.branch ? ` · ${s.branch}` : ''} · {sourceStatus(s, progress[s.id])}
                    </span>
                  </span>
                  {s.kind !== 'files' && (
                    <button className="btn" disabled={s.status === 'indexing'} onClick={() => void sync(project, s.id)}>
                      <Icon name="refresh" size={16} />
                      {s.status === 'indexing' ? 'Reading…' : 'Update'}
                    </button>
                  )}
                  <button className="btn btn-icon" aria-label={`Remove ${s.label}`} data-tip="Remove" disabled={s.status === 'indexing'} onClick={() => void removeSource(s)}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="row wrap">
          <button className="btn" onClick={() => void chooseFolder()}>
            <Icon name="folder" size={16} />
            Choose folder
          </button>
          <button className="btn" onClick={() => void chooseZip()}>
            <Icon name="archive" size={16} />
            Add ZIP
          </button>
          <button className="btn" onClick={() => fileInput.current?.click()}>
            <Icon name="fileText" size={16} />
            Add files
          </button>
          <button className="btn" aria-expanded={showGitHub} onClick={() => setShowGitHub((v) => !v)}>
            <Icon name="branch" size={16} />
            From GitHub
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-testid="project-file-input"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              void upload(files);
            }}
          />
        </div>
        {showGitHub && (
          <GitHubPicker
            api={api.github}
            onAdd={(repo, branch) => {
              setShowGitHub(false);
              void addSource(newSource('github', repo, { repo, branch }));
            }}
          />
        )}
      </section>

      <CodeSearch db={db} project={project} />

      <section className="card stack" aria-labelledby="exclude-title">
        <h2 className="section-label" id="exclude-title">
          Leave out
        </h2>
        <p className="field-help">
          Always left out: .env and other secrets, keys and certificates, vendor/, node_modules/, builds, caches, .git, lock files, data dumps, and
          anything in .gitignore. Add more below, one per line (a folder like <code>tests/</code> or a pattern like <code>*.spec.ts</code>). Press Update
          on a source afterwards.
        </p>
        <textarea
          aria-label="More files and folders to leave out"
          rows={3}
          value={exclude}
          onChange={(e) => setExclude(e.target.value)}
          onBlur={() =>
            void save({
              ...project,
              exclude: { dirs: [], patterns: exclude.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 200) },
            })
          }
        />
      </section>
    </div>
  );
}

function GitHubPicker({ api, onAdd }: { api: SarthiApi['github']; onAdd(repo: string, branch: string): void }) {
  const [status, setStatus] = useState<{ connected: boolean; login?: string; error?: string } | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [repos, setRepos] = useState<Array<{ fullName: string; private: boolean; defaultBranch: string }>>([]);
  const [repo, setRepo] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadRepos = useCallback(async () => {
    const result = await api.repos();
    if (result.error) setError(result.error);
    setRepos(result.repos ?? []);
  }, [api]);

  useEffect(() => {
    void api.status().then((s) => {
      setStatus(s);
      if (s.connected && !s.error) void loadRepos();
    });
  }, [api, loadRepos]);

  useEffect(() => {
    if (!repo) return;
    setBranches([]);
    void api.branches(repo).then((r) => {
      if (r.error) setError(r.error);
      setBranches(r.branches ?? []);
      setBranch(repos.find((x) => x.fullName === repo)?.defaultBranch ?? r.branches?.[0] ?? '');
    });
  }, [api, repo, repos]);

  if (!status) return <p className="muted">Checking GitHub…</p>;

  if (!status.connected || status.error) {
    return (
      <form
        className="stack github"
        aria-label="Connect GitHub"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const result = await api.setToken(token);
          setBusy(false);
          if (result.error) setError(result.error);
          else {
            setToken('');
            setStatus({ connected: true, login: result.login });
            void loadRepos();
          }
        }}
      >
        <p className="field-help">
          SARTHI reads repositories with a read-only token; it never pushes or changes anything. On github.com: Settings → Developer settings →
          Fine-grained tokens → Generate. Choose only the repositories SARTHI should read, and give <strong>Contents: Read-only</strong>. Paste it
          here: it is checked with GitHub and kept encrypted on this Mac.
        </p>
        {status.error && <p className="field-error">{status.error}</p>}
        <div className="field">
          <label className="field-label" htmlFor="github-token">
            GitHub token
          </label>
          <input id="github-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" />
        </div>
        {error && <p className="field-error">{error}</p>}
        <div className="row">
          <button className="btn btn-primary" type="submit" disabled={busy || !token.trim()}>
            {busy ? 'Checking…' : 'Connect'}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="stack github">
      <p className="field-help">
        Connected as {status.login}.{' '}
        <button
          className="btn-link"
          onClick={async () => {
            await api.setToken('');
            setStatus({ connected: false });
            setRepos([]);
          }}
        >
          Disconnect
        </button>
      </p>
      {error && <p className="field-error">{error}</p>}
      <div className="row wrap">
        <div className="field grow">
          <label className="field-label" htmlFor="github-repo">
            Repository
          </label>
          <select id="github-repo" value={repo} onChange={(e) => setRepo(e.target.value)}>
            <option value="">Choose a repository</option>
            {repos.map((r) => (
              <option key={r.fullName} value={r.fullName}>
                {r.fullName}
                {r.private ? ' (private)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="github-branch">
            Branch
          </label>
          <select id="github-branch" value={branch} onChange={(e) => setBranch(e.target.value)} disabled={!branches.length}>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="row">
        <button className="btn btn-primary" disabled={!repo || !branch} onClick={() => onAdd(repo, branch)}>
          Add repository
        </button>
      </div>
    </div>
  );
}

/** Try the code index: what SARTHI would find for a question, with file and line. */
function CodeSearch({ db, project }: { db: Db; project: Project }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ symbols: CodeSymbol[]; hits: CodeHit[]; exact: Array<{ path: string; line: number; text: string }> } | null>(null);

  const search = async () => {
    const q = query.trim();
    if (!q) return;
    const { chunks, symbols } = await db.codeFor(project.clientId);
    const mine = (x: { projectId: string }) => x.projectId === project.id;
    const index = new CodeIndex(chunks.filter(mine), symbols.filter(mine));
    const exact = /^[\w$.:\\/-]+$/.test(q) ? findExact(await db.projectFiles(project.clientId, project.id), q, 10) : [];
    setResults({ symbols: index.findSymbols(q, 8), hits: index.search(q, 4), exact });
  };

  return (
    <section className="card stack" aria-labelledby="code-search-title">
      <h2 className="section-label" id="code-search-title">
        Search the code
      </h2>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <div className="search grow">
          <Icon name="search" size={16} />
          <input
            type="search"
            aria-label="What to look for"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="A question, a name (VisitController) or exact text"
          />
        </div>
        <button className="btn" type="submit">
          Search
        </button>
      </form>
      {results && (
        <div className="code-results">
          {results.symbols.length + results.hits.length + results.exact.length === 0 && <p className="muted">Nothing found in this project’s code.</p>}
          {results.symbols.length > 0 && (
            <ul className="code-list" aria-label="Matching code items">
              {results.symbols.map((s) => (
                <li key={`${s.path}:${s.line}:${s.name}`}>
                  <span className="code-kind">{s.kind}</span> <strong>{s.name}</strong>
                  {s.detail ? ` · ${s.detail}` : ''} <code>{`${s.path}:${s.line}`}</code>
                </li>
              ))}
            </ul>
          )}
          {results.exact.length > 0 && (
            <ul className="code-list" aria-label="Exact matches">
              {results.exact.map((m) => (
                <li key={`${m.path}:${m.line}`}>
                  <code>{`${m.path}:${m.line}`}</code> {m.text}
                </li>
              ))}
            </ul>
          )}
          {results.hits.map((h) => (
            <details key={h.chunk.id} className="code-hit">
              <summary>
                <code>{`${h.chunk.path}:${h.chunk.startLine}-${h.chunk.endLine}`}</code>
              </summary>
              <pre>{h.chunk.text}</pre>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
