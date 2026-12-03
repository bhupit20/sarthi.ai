import { openDB, type IDBPDatabase } from 'idb';
import type { Client, KnowledgeChunk, KnowledgeDoc, Meeting, ReviewItem } from '../shared/types';
import { fileId as fileIdOf, type IndexPlan, type Project, type StoredChunk, type StoredFile, type StoredSymbol } from '../project/indexer';
import type { Preparation } from '../preparation/preparation';

export interface Db {
  listClients(): Promise<Client[]>;
  getClient(id: string): Promise<Client | undefined>;
  saveClient(c: Client): Promise<void>;
  /** Also deletes the client's meetings and the documents that belong only to it. */
  deleteClient(id: string): Promise<void>;
  findClientByMeetCode(code: string): Promise<Client | undefined>;
  /** A meet code belongs to one client: linking removes it from any other. */
  linkMeetCode(clientId: string, code: string): Promise<void>;
  saveMeeting(m: Meeting): Promise<void>;
  /** Newest first. */
  listMeetings(clientId: string): Promise<Meeting[]>;
  unfinishedMeetings(): Promise<Meeting[]>;
  /** Newest first. */
  listDocuments(): Promise<KnowledgeDoc[]>;
  /** Saves the document and its passages together. */
  saveDocument(doc: KnowledgeDoc, chunks: KnowledgeChunk[]): Promise<void>;
  deleteDocument(id: string): Promise<void>;
  /** Moves a document to one client ('' = every client). */
  setDocumentClient(id: string, clientId: string): Promise<void>;
  /** Passages for every client plus those of this client only. */
  passagesFor(clientId: string): Promise<KnowledgeChunk[]>;
  /** A client's commitments and fact proposals, oldest first. */
  listReview(clientId: string): Promise<ReviewItem[]>;
  saveReviewItem(item: ReviewItem): Promise<void>;
  deleteReviewItem(id: string): Promise<void>;
  /**
   * Store a meeting's new proposals. Proposals of that meeting still waiting
   * for review are replaced; anything the owner already confirmed, finished or
   * dismissed is kept.
   */
  replaceProposals(meetingId: string, items: ReviewItem[]): Promise<void>;
  exportAll(): Promise<{ clients: Client[]; meetings: Meeting[]; documents: KnowledgeDoc[]; passages: KnowledgeChunk[]; review: ReviewItem[]; projects: Project[]; preparations: Preparation[] }>;
  /** A client's meeting preparations, newest first. Never another client's. */
  listPreparations(clientId: string): Promise<Preparation[]>;
  getPreparation(id: string): Promise<Preparation | undefined>;
  savePreparation(p: Preparation): Promise<void>;
  deletePreparation(id: string): Promise<void>;
  /** A client's projects. Code is only ever read through one client. */
  listProjects(clientId: string): Promise<Project[]>;
  getProject(id: string): Promise<Project | undefined>;
  saveProject(project: Project): Promise<void>;
  /** The project and everything indexed from it. */
  deleteProject(id: string): Promise<void>;
  /** Removes one source and its indexed files. */
  deleteProjectSource(projectId: string, sourceId: string): Promise<void>;
  /** path → content hash of what is indexed from one source, to index only what changed. */
  sourceHashes(projectId: string, sourceId: string): Promise<Map<string, string>>;
  /** Store new and changed files and remove deleted ones, in one transaction. */
  applyIndex(projectId: string, sourceId: string, plan: Pick<IndexPlan, 'upserts' | 'deleted'>): Promise<void>;
  /** The code index of one client's projects: never another client's. */
  codeFor(clientId: string): Promise<{ chunks: StoredChunk[]; symbols: StoredSymbol[] }>;
  /** The files of one project of one client (for exact search). Empty when the project is another client's. */
  projectFiles(clientId: string, projectId: string): Promise<StoredFile[]>;
  deleteAll(): Promise<void>;
}

export function newId(): string {
  return crypto.randomUUID();
}

export async function openDb(name = 'meet-reply-assistant'): Promise<Db> {
  const idb: IDBPDatabase = await openDB(name, 5, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore('clients', { keyPath: 'id' });
        const meetings = db.createObjectStore('meetings', { keyPath: 'id' });
        meetings.createIndex('clientId', 'clientId');
      }
      // Version 2 only adds the knowledge base; nothing existing is touched.
      if (oldVersion < 2) {
        db.createObjectStore('documents', { keyPath: 'id' }).createIndex('clientId', 'clientId');
        const chunks = db.createObjectStore('chunks', { keyPath: 'id' });
        chunks.createIndex('docId', 'docId');
        chunks.createIndex('clientId', 'clientId');
      }
      // Version 3 only adds commitments and fact proposals.
      if (oldVersion < 3) {
        const review = db.createObjectStore('review', { keyPath: 'id' });
        review.createIndex('clientId', 'clientId');
        review.createIndex('meetingId', 'meetingId');
      }
      // Version 4 only adds projects and their code index.
      if (oldVersion < 4) {
        db.createObjectStore('projects', { keyPath: 'id' }).createIndex('clientId', 'clientId');
        for (const name of ['projectFiles', 'codeChunks', 'codeSymbols']) {
          const store = db.createObjectStore(name, { keyPath: 'id' });
          store.createIndex('clientId', 'clientId');
          store.createIndex('projectId', 'projectId');
          store.createIndex('source', ['projectId', 'sourceId']);
          if (name !== 'projectFiles') store.createIndex('fileId', 'fileId');
        }
      }
      // Version 5 only adds meeting preparations; nothing existing is touched.
      if (oldVersion < 5) {
        const preparations = db.createObjectStore('preparations', { keyPath: 'id' });
        preparations.createIndex('clientId', 'clientId');
        preparations.createIndex('projectId', 'projectId');
      }
    },
  });

  const STORES = ['clients', 'meetings', 'documents', 'chunks', 'review', 'projects', 'projectFiles', 'codeChunks', 'codeSymbols', 'preparations'] as const;
  const CODE_STORES = ['projectFiles', 'codeChunks', 'codeSymbols'] as const;

  const allClients = () => idb.getAll('clients') as Promise<Client[]>;

  return {
    async listClients() {
      const clients = await allClients();
      return clients.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    },
    getClient: (id) => idb.get('clients', id),
    async saveClient(c) {
      await idb.put('clients', c);
    },
    async deleteClient(id) {
      const tx = idb.transaction([...STORES], 'readwrite');
      await tx.objectStore('clients').delete(id);
      // The client's meetings and documents go with it; documents for every client stay.
      for (const store of ['meetings', 'documents', 'chunks', 'review', 'projects', 'preparations', ...CODE_STORES] as const) {
        const keys = await tx.objectStore(store).index('clientId').getAllKeys(id);
        await Promise.all(keys.map((k) => tx.objectStore(store).delete(k)));
      }
      await tx.done;
    },
    async findClientByMeetCode(code) {
      return (await allClients()).find((c) => c.meetCodes.includes(code));
    },
    async linkMeetCode(clientId, code) {
      const tx = idb.transaction('clients', 'readwrite');
      const clients = (await tx.store.getAll()) as Client[];
      for (const c of clients) {
        const has = c.meetCodes.includes(code);
        if (c.id === clientId && !has) {
          await tx.store.put({ ...c, meetCodes: [...c.meetCodes, code] });
        } else if (c.id !== clientId && has) {
          await tx.store.put({ ...c, meetCodes: c.meetCodes.filter((m) => m !== code) });
        }
      }
      await tx.done;
    },
    async saveMeeting(m) {
      await idb.put('meetings', m);
    },
    async listMeetings(clientId) {
      const meetings = (await idb.getAllFromIndex('meetings', 'clientId', clientId)) as Meeting[];
      return meetings.sort((a, b) => b.startedAt - a.startedAt);
    },
    async unfinishedMeetings() {
      const meetings = (await idb.getAll('meetings')) as Meeting[];
      return meetings.filter((m) => m.endedAt === null).sort((a, b) => b.startedAt - a.startedAt);
    },
    async listDocuments() {
      const docs = (await idb.getAll('documents')) as KnowledgeDoc[];
      return docs.sort((a, b) => b.addedAt - a.addedAt);
    },
    async saveDocument(doc, chunks) {
      const tx = idb.transaction(['documents', 'chunks'], 'readwrite');
      await tx.objectStore('documents').put(doc);
      await Promise.all(chunks.map((c) => tx.objectStore('chunks').put({ ...c, docId: doc.id, clientId: doc.clientId, docName: doc.name })));
      await tx.done;
    },
    async deleteDocument(id) {
      const tx = idb.transaction(['documents', 'chunks'], 'readwrite');
      await tx.objectStore('documents').delete(id);
      const keys = await tx.objectStore('chunks').index('docId').getAllKeys(id);
      await Promise.all(keys.map((k) => tx.objectStore('chunks').delete(k)));
      await tx.done;
    },
    async setDocumentClient(id, clientId) {
      const tx = idb.transaction(['documents', 'chunks'], 'readwrite');
      const doc = (await tx.objectStore('documents').get(id)) as KnowledgeDoc | undefined;
      if (doc) {
        await tx.objectStore('documents').put({ ...doc, clientId });
        const chunks = (await tx.objectStore('chunks').index('docId').getAll(id)) as KnowledgeChunk[];
        await Promise.all(chunks.map((c) => tx.objectStore('chunks').put({ ...c, clientId })));
      }
      await tx.done;
    },
    async passagesFor(clientId) {
      const shared = (await idb.getAllFromIndex('chunks', 'clientId', '')) as KnowledgeChunk[];
      const own = clientId ? ((await idb.getAllFromIndex('chunks', 'clientId', clientId)) as KnowledgeChunk[]) : [];
      return [...shared, ...own];
    },
    async listReview(clientId) {
      const items = (await idb.getAllFromIndex('review', 'clientId', clientId)) as ReviewItem[];
      return items.sort((a, b) => a.createdAt - b.createdAt);
    },
    async saveReviewItem(item) {
      await idb.put('review', item);
    },
    async deleteReviewItem(id) {
      await idb.delete('review', id);
    },
    async replaceProposals(meetingId, items) {
      const tx = idb.transaction('review', 'readwrite');
      const old = (await tx.store.index('meetingId').getAll(meetingId)) as ReviewItem[];
      await Promise.all(old.filter((i) => i.status === 'proposed').map((i) => tx.store.delete(i.id)));
      await Promise.all(items.map((i) => tx.store.put(i)));
      await tx.done;
    },
    async exportAll() {
      return {
        review: (await idb.getAll('review')) as ReviewItem[],
        clients: await allClients(),
        meetings: (await idb.getAll('meetings')) as Meeting[],
        documents: (await idb.getAll('documents')) as KnowledgeDoc[],
        passages: (await idb.getAll('chunks')) as KnowledgeChunk[],
        // Project settings only: the code itself stays in its source.
        projects: (await idb.getAll('projects')) as Project[],
        preparations: (await idb.getAll('preparations')) as Preparation[],
      };
    },
    async listPreparations(clientId) {
      if (!clientId) return [];
      const list = (await idb.getAllFromIndex('preparations', 'clientId', clientId)) as Preparation[];
      // Read by client, then checked again: another client's preparation can never pass.
      return list.filter((p) => p.clientId === clientId).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    getPreparation: (id) => idb.get('preparations', id),
    async savePreparation(p) {
      if (!p.clientId) throw new Error('A preparation must belong to a client.');
      await idb.put('preparations', p);
    },
    async deletePreparation(id) {
      await idb.delete('preparations', id);
    },
    async listProjects(clientId) {
      const projects = (await idb.getAllFromIndex('projects', 'clientId', clientId)) as Project[];
      return projects.filter((p) => p.clientId === clientId).sort((a, b) => a.name.localeCompare(b.name));
    },
    getProject: (id) => idb.get('projects', id),
    async saveProject(project) {
      if (!project.clientId) throw new Error('A project must belong to a client.');
      await idb.put('projects', project);
    },
    async deleteProject(id) {
      const tx = idb.transaction(['projects', ...CODE_STORES], 'readwrite');
      await tx.objectStore('projects').delete(id);
      for (const store of CODE_STORES) {
        const keys = await tx.objectStore(store).index('projectId').getAllKeys(id);
        await Promise.all(keys.map((k) => tx.objectStore(store).delete(k)));
      }
      await tx.done;
    },
    async deleteProjectSource(projectId, sourceId) {
      const tx = idb.transaction(['projects', ...CODE_STORES], 'readwrite');
      for (const store of CODE_STORES) {
        const keys = await tx.objectStore(store).index('source').getAllKeys([projectId, sourceId]);
        await Promise.all(keys.map((k) => tx.objectStore(store).delete(k)));
      }
      const project = (await tx.objectStore('projects').get(projectId)) as Project | undefined;
      if (project) await tx.objectStore('projects').put({ ...project, sources: project.sources.filter((s) => s.id !== sourceId) });
      await tx.done;
    },
    async sourceHashes(projectId, sourceId) {
      const files = (await idb.getAllFromIndex('projectFiles', 'source', [projectId, sourceId])) as StoredFile[];
      return new Map(files.map((f) => [f.path, f.hash]));
    },
    async applyIndex(projectId, sourceId, plan) {
      const tx = idb.transaction([...CODE_STORES], 'readwrite');
      const changed = [...plan.deleted.map((path) => fileIdOf(projectId, sourceId, path)), ...plan.upserts.map((u) => u.file.id)];
      // Old chunks and symbols of changed or deleted files go first.
      for (const id of changed) {
        await tx.objectStore('projectFiles').delete(id);
        for (const store of ['codeChunks', 'codeSymbols'] as const) {
          const keys = await tx.objectStore(store).index('fileId').getAllKeys(id);
          await Promise.all(keys.map((k) => tx.objectStore(store).delete(k)));
        }
      }
      for (const u of plan.upserts) {
        await tx.objectStore('projectFiles').put(u.file);
        await Promise.all(u.chunks.map((c) => tx.objectStore('codeChunks').put(c)));
        await Promise.all(u.symbols.map((sym) => tx.objectStore('codeSymbols').put(sym)));
      }
      await tx.done;
    },
    async codeFor(clientId) {
      if (!clientId) return { chunks: [], symbols: [] };
      // Read by client, then checked again: a record of another client can never pass.
      const chunks = ((await idb.getAllFromIndex('codeChunks', 'clientId', clientId)) as StoredChunk[]).filter((c) => c.clientId === clientId);
      const symbols = ((await idb.getAllFromIndex('codeSymbols', 'clientId', clientId)) as StoredSymbol[]).filter((c) => c.clientId === clientId);
      return { chunks, symbols };
    },
    async projectFiles(clientId, projectId) {
      const project = (await idb.get('projects', projectId)) as Project | undefined;
      if (!clientId || !project || project.clientId !== clientId) return [];
      return ((await idb.getAllFromIndex('projectFiles', 'projectId', projectId)) as StoredFile[]).filter((f) => f.clientId === clientId);
    },
    async deleteAll() {
      const tx = idb.transaction([...STORES], 'readwrite');
      await Promise.all(STORES.map((s) => tx.objectStore(s).clear()));
      await tx.done;
    },
  };
}
