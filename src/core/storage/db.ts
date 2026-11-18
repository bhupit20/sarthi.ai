import { openDB, type IDBPDatabase } from 'idb';
import type { Client, KnowledgeChunk, KnowledgeDoc, Meeting, ReviewItem } from '../shared/types';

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
  exportAll(): Promise<{ clients: Client[]; meetings: Meeting[]; documents: KnowledgeDoc[]; passages: KnowledgeChunk[]; review: ReviewItem[] }>;
  deleteAll(): Promise<void>;
}

export function newId(): string {
  return crypto.randomUUID();
}

export async function openDb(name = 'meet-reply-assistant'): Promise<Db> {
  const idb: IDBPDatabase = await openDB(name, 3, {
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
    },
  });

  const STORES = ['clients', 'meetings', 'documents', 'chunks', 'review'] as const;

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
      for (const store of ['meetings', 'documents', 'chunks', 'review'] as const) {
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
      };
    },
    async deleteAll() {
      const tx = idb.transaction([...STORES], 'readwrite');
      await Promise.all(STORES.map((s) => tx.objectStore(s).clear()));
      await tx.done;
    },
  };
}
