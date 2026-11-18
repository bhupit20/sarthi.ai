import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makeDocument } from '../../core/knowledge/chunk';
import { KnowledgeIndex, type Hit } from '../../core/knowledge/search';
import type { Client, KnowledgeDoc } from '../../core/shared/types';
import { newId, type Db } from '../../core/storage/db';
import { formatDate } from './format';
import { Icon } from './icons';
import { Banner, EmptyState, PageHead, useConfirm, type Confirm } from './ui';

const PAGE_SIZE = 20;
const KIND_LABEL: Record<KnowledgeDoc['kind'], string> = { pdf: 'PDF', word: 'Word', text: 'Text' };
/** File types the picker offers (the same list the readers accept). */
export const DOCUMENT_TYPES = '.pdf,.docx,.doc,.rtf,.odt,.wordml,.webarchive,.html,.htm,.txt,.md,.markdown,.csv,.json';

export interface DocumentsViewProps {
  db: Db;
  now(): number;
  /** Reads a picked file. Injected so tests need no PDF engine. */
  extract(file: File): Promise<{ text: string; kind: KnowledgeDoc['kind'] }>;
  confirm?: Confirm;
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function DocumentsView({ db, now, extract, confirm: confirmProp }: DocumentsViewProps) {
  const fallbackConfirm = useConfirm();
  const confirm = confirmProp ?? fallbackConfirm;
  const fileInput = useRef<HTMLInputElement>(null);
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [target, setTarget] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [reading, setReading] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);

  const reload = useCallback(async () => {
    const [d, c] = await Promise.all([db.listDocuments(), db.listClients()]);
    setDocs(d);
    setClients(c);
  }, [db]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const clientName = useMemo(() => new Map(clients.map((c) => [c.id, c.name])), [clients]);
  const scopeLabel = (clientId: string) => (clientId ? (clientName.get(clientId) ?? 'a deleted client') : 'all clients');

  const addFiles = async (files: File[]) => {
    setErrors([]);
    setNote(null);
    setHits(null);
    const problems: string[] = [];
    let added = 0;
    for (const file of files) {
      setReading(file.name);
      try {
        const { text, kind } = await extract(file);
        const made = makeDocument({ name: file.name, text, kind, clientId: target }, newId, now());
        if (!made) {
          problems.push(`${file.name} has no text SARTHI can read. If it is a scan, save it as a text PDF first.`);
          continue;
        }
        const same = docs.find((d) => d.name === file.name && d.clientId === target);
        if (same) {
          const replace = await confirm(`${file.name} is already in your documents for ${scopeLabel(target)}. Replace it with the new file?`, 'Replace');
          if (!replace) continue;
          await db.deleteDocument(same.id);
        }
        await db.saveDocument(made.doc, made.chunks);
        added++;
      } catch (error) {
        problems.push(error instanceof Error ? error.message : `${file.name} could not be read.`);
      }
    }
    setReading(null);
    setErrors(problems);
    if (added) setNote(`${added} document${added === 1 ? '' : 's'} added for ${scopeLabel(target)}.`);
    await reload();
  };

  const remove = async (doc: KnowledgeDoc) => {
    if (!(await confirm(`${doc.name} will be removed from your documents. The file on your Mac is not touched.`, 'Remove document'))) return;
    await db.deleteDocument(doc.id);
    setHits(null);
    await reload();
  };

  const move = async (doc: KnowledgeDoc, clientId: string) => {
    await db.setDocumentClient(doc.id, clientId);
    setHits(null);
    await reload();
  };

  const check = async () => {
    if (!question.trim()) return;
    const index = new KnowledgeIndex(await db.passagesFor(target));
    setHits(index.search(question));
  };

  const q = plain(query);
  const matches = q ? docs.filter((d) => plain(`${d.name} ${scopeLabel(d.clientId)}`).includes(q)) : docs;
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const shown = matches.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);
  const from = matches.length ? current * PAGE_SIZE + 1 : 0;
  const to = current * PAGE_SIZE + shown.length;
  const pick = () => fileInput.current?.click();

  return (
    <div className="column">
      <PageHead
        title="Documents"
        description="Price lists, proposals and project briefs. When a client asks about something in them, replies use what they say and do not guess."
      />

      <div className="card row">
        <div className="field grow">
          <label className="field-label" htmlFor="doc-target">
            New documents are for
          </label>
          <select id="doc-target" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">All clients</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} only
              </option>
            ))}
          </select>
          <span className="field-help">
            PDF, Word, RTF or text, up to 25 MB each. Files are read on this Mac; only the passages that fit a question are sent with that reply.
          </span>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept={DOCUMENT_TYPES}
          multiple
          hidden
          data-testid="document-input"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (files.length) void addFiles(files);
          }}
        />
        <button className="btn btn-primary align-end" disabled={reading !== null} onClick={pick}>
          <Icon name="plus" size={16} />
          {reading ? 'Reading…' : 'Add documents'}
        </button>
      </div>

      {reading && <Banner kind="info">Reading {reading}…</Banner>}
      {note && (
        <Banner kind="success" onDismiss={() => setNote(null)}>
          {note}
        </Banner>
      )}
      {errors.length > 0 && (
        <Banner kind="error" onDismiss={() => setErrors([])}>
          {errors.map((e) => (
            <p key={e}>{e}</p>
          ))}
        </Banner>
      )}

      <div className="field">
        <label className="field-label" htmlFor="doc-search">
          Search documents
        </label>
        <div className="search">
          <Icon name="search" size={16} />
          <input
            id="doc-search"
            type="search"
            value={query}
            placeholder="File name or client"
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </div>
      </div>

      <div className="frame">
        {shown.length === 0 ? (
          docs.length ? (
            <EmptyState
              icon="search"
              title="No documents match"
              action={
                <button className="btn" onClick={() => setQuery('')}>
                  Clear search
                </button>
              }
            >
              Nothing matches “{query}”.
            </EmptyState>
          ) : (
            <EmptyState
              icon="fileText"
              title="No documents yet"
              action={
                <button className="btn btn-primary" onClick={pick}>
                  Add your first document
                </button>
              }
            >
              Add your price list or a proposal, and replies will use your real prices and terms.
            </EmptyState>
          )
        ) : (
          <ul className="frame-list" aria-label="Documents">
            {shown.map((d) => (
              <li key={d.id}>
                <div className="list-row list-row-static">
                  <Icon name="fileText" size={18} />
                  <span className="list-row-main">
                    <span className="list-row-title">{d.name}</span>
                    <span className="list-row-meta">
                      {KIND_LABEL[d.kind]} · {d.passages} passage{d.passages === 1 ? '' : 's'} · added {formatDate(d.addedAt)}
                    </span>
                  </span>
                  <select className="doc-scope" aria-label={`Who ${d.name} is for`} value={d.clientId} onChange={(e) => void move(d, e.target.value)}>
                    <option value="">All clients</option>
                    {d.clientId && !clientName.has(d.clientId) && <option value={d.clientId}>A deleted client</option>}
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} only
                      </option>
                    ))}
                  </select>
                  <button className="btn btn-icon" aria-label={`Remove ${d.name}`} data-tip="Remove" onClick={() => void remove(d)}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="frame-foot">
          <span>{pages > 1 ? `${from}–${to} of ${matches.length}` : `${matches.length} document${matches.length === 1 ? '' : 's'}`}</span>
          {pages > 1 && (
            <span className="row">
              <button className="btn" disabled={current === 0} onClick={() => setPage(current - 1)}>
                Previous
              </button>
              <button className="btn" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
                Next
              </button>
            </span>
          )}
        </div>
      </div>

      {docs.length > 0 && (
        <section className="card stack" aria-labelledby="doc-check">
          <div>
            <h2 className="card-title" id="doc-check">
              Check what SARTHI finds
            </h2>
            <p className="muted">Type a question a client might ask to see the passages a reply would use, for {scopeLabel(target)}.</p>
          </div>
          <div className="row">
            <div className="field grow">
              <label className="field-label" htmlFor="doc-question">
                Client question
              </label>
              <input
                id="doc-question"
                type="text"
                value={question}
                placeholder="How much does a custom theme cost?"
                onChange={(e) => {
                  setQuestion(e.target.value);
                  setHits(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void check();
                }}
              />
            </div>
            <button className="btn align-end" onClick={() => void check()} disabled={!question.trim()}>
              <Icon name="search" size={16} />
              Check
            </button>
          </div>
          <div role="status">
            {hits !== null &&
              (hits.length === 0 ? (
                <p className="muted">Nothing in your documents fits this question. Replies will not use them, and will leave a blank [___] for any fact.</p>
              ) : (
                <ol className="doc-hits">
                  {hits.map((h) => (
                    <li key={h.passage.id}>
                      <span className="section-meta">From {h.passage.docName}</span>
                      <p>{h.passage.text}</p>
                    </li>
                  ))}
                </ol>
              ))}
          </div>
        </section>
      )}
    </div>
  );
}
