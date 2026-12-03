import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Client, Meeting } from '../../../src/core/shared/types';
import { newId, openDb, type Db } from '../../../src/core/storage/db';

const client = (name: string): Client => ({ id: newId(), name, notes: '', importedNotes: '', meetCodes: [], createdAt: 1 });
const meeting = (clientId: string, startedAt: number, endedAt: number | null): Meeting => ({
  id: newId(), clientId, meetCode: 'abc-defg-hij', startedAt, endedAt, transcript: [], summary: null,
});

describe('db', () => {
  let db: Db;
  beforeEach(async () => {
    db = await openDb(`test-${newId()}`);
  });

  it('lists clients sorted by name', async () => {
    await db.saveClient(client('Zed Ltd'));
    await db.saveClient(client('acme'));
    expect((await db.listClients()).map((c) => c.name)).toEqual(['acme', 'Zed Ltd']);
  });

  it('moves a meet code to the client it was linked to last', async () => {
    const a = client('A');
    const b = client('B');
    await db.saveClient(a);
    await db.saveClient(b);
    await db.linkMeetCode(a.id, 'abc-defg-hij');
    await db.linkMeetCode(b.id, 'abc-defg-hij');
    expect((await db.findClientByMeetCode('abc-defg-hij'))?.id).toBe(b.id);
    expect((await db.getClient(a.id))?.meetCodes).toEqual([]);
    expect((await db.getClient(b.id))?.meetCodes).toEqual(['abc-defg-hij']);
  });

  it('lists a client\'s meetings newest first', async () => {
    const a = client('A');
    await db.saveClient(a);
    await db.saveMeeting(meeting(a.id, 100, 200));
    await db.saveMeeting(meeting(a.id, 300, 400));
    expect((await db.listMeetings(a.id)).map((m) => m.startedAt)).toEqual([300, 100]);
  });

  it('deletes a client together with its meetings', async () => {
    const a = client('A');
    const b = client('B');
    await db.saveClient(a);
    await db.saveClient(b);
    await db.saveMeeting(meeting(a.id, 1, 2));
    await db.saveMeeting(meeting(b.id, 1, 2));
    await db.deleteClient(a.id);
    expect(await db.getClient(a.id)).toBeUndefined();
    expect(await db.listMeetings(a.id)).toEqual([]);
    expect(await db.listMeetings(b.id)).toHaveLength(1);
  });

  it('finds only meetings that never finished', async () => {
    const a = client('A');
    await db.saveClient(a);
    await db.saveMeeting(meeting(a.id, 1, 2));
    const open = meeting(a.id, 3, null);
    await db.saveMeeting(open);
    expect((await db.unfinishedMeetings()).map((m) => m.id)).toEqual([open.id]);
  });

  it('exports clients and meetings without any API keys, and deletes everything', async () => {
    const a = client('A');
    await db.saveClient(a);
    await db.saveMeeting(meeting(a.id, 1, 2));
    const out = await db.exportAll();
    expect(out.clients).toHaveLength(1);
    expect(out.meetings).toHaveLength(1);
    expect(JSON.stringify(out)).not.toContain('"keys"');
    await db.deleteAll();
    expect(await db.exportAll()).toEqual({ clients: [], meetings: [], documents: [], passages: [], review: [], projects: [], preparations: [] });
  });

  const doc = (name: string, clientId: string, addedAt = 1) => ({
    id: newId(), name, kind: 'text' as const, clientId, addedAt, chars: 10, passages: 1,
  });
  const chunk = (text: string) => ({ id: newId(), docId: '', clientId: '', docName: '', index: 0, text });

  it('keeps each client\'s documents to that client, and shared ones for all', async () => {
    const a = client('A');
    const b = client('B');
    await db.saveClient(a);
    await db.saveClient(b);
    await db.saveDocument(doc('Pricing.pdf', ''), [chunk('Stores cost $900.')]);
    await db.saveDocument(doc('A brief.docx', a.id, 2), [chunk('A wants a blue theme.')]);
    await db.saveDocument(doc('B brief.docx', b.id, 3), [chunk('B wants red.')]);
    expect((await db.passagesFor(a.id)).map((p) => p.text).sort()).toEqual(['A wants a blue theme.', 'Stores cost $900.']);
    expect((await db.passagesFor(b.id)).map((p) => p.docName).sort()).toEqual(['B brief.docx', 'Pricing.pdf']);
    expect((await db.listDocuments()).map((d) => d.name)).toEqual(['B brief.docx', 'A brief.docx', 'Pricing.pdf']);
  });

  it('moves and deletes documents with their passages', async () => {
    const a = client('A');
    await db.saveClient(a);
    const d = doc('Notes.txt', '');
    await db.saveDocument(d, [chunk('one'), chunk('two')]);
    await db.setDocumentClient(d.id, a.id);
    expect(await db.passagesFor('')).toEqual([]);
    expect(await db.passagesFor(a.id)).toHaveLength(2);
    await db.deleteDocument(d.id);
    expect(await db.passagesFor(a.id)).toEqual([]);
    expect(await db.listDocuments()).toEqual([]);
  });

  it('deleting a client deletes its documents but not the shared ones', async () => {
    const a = client('A');
    await db.saveClient(a);
    await db.saveDocument(doc('Shared.txt', ''), [chunk('shared')]);
    await db.saveDocument(doc('Own.txt', a.id), [chunk('own')]);
    await db.deleteClient(a.id);
    expect((await db.listDocuments()).map((d) => d.name)).toEqual(['Shared.txt']);
    expect((await db.passagesFor('')).map((p) => p.text)).toEqual(['shared']);
  });

  it('upgrades a database from before the knowledge base without losing anything', async () => {
    const name = `old-${newId()}`;
    const old = await openDB(name, 1, {
      upgrade(d) {
        d.createObjectStore('clients', { keyPath: 'id' });
        d.createObjectStore('meetings', { keyPath: 'id' }).createIndex('clientId', 'clientId');
      },
    });
    const a = client('Kept Ltd');
    await old.put('clients', a);
    await old.put('meetings', meeting(a.id, 1, 2));
    old.close();
    const upgraded = await openDb(name);
    expect((await upgraded.listClients()).map((c) => c.name)).toEqual(['Kept Ltd']);
    expect(await upgraded.listMeetings(a.id)).toHaveLength(1);
    expect(await upgraded.listDocuments()).toEqual([]);
  });

  const promise = (clientId: string, meetingId: string, text: string, status: 'proposed' | 'confirmed' = 'proposed', createdAt = 1) => ({
    id: newId(), clientId, meetingId, createdAt, kind: 'commitment' as const, owner: 'me' as const, text, due: '', status,
  });

  it('replaces only the proposals still waiting for review', async () => {
    const a = client('A');
    await db.saveClient(a);
    await db.saveReviewItem(promise(a.id, 'm1', 'Send mockup', 'confirmed', 1));
    await db.saveReviewItem(promise(a.id, 'm1', 'Old guess', 'proposed', 2));
    await db.saveReviewItem(promise(a.id, 'm2', 'Other meeting', 'proposed', 3));
    await db.replaceProposals('m1', [promise(a.id, 'm1', 'New guess', 'proposed', 4)]);
    expect((await db.listReview(a.id)).map((i) => i.kind === 'commitment' && i.text)).toEqual(['Send mockup', 'Other meeting', 'New guess']);
  });

  it('keeps review items per client and deletes them with the client', async () => {
    const a = client('A');
    const b = client('B');
    await db.saveClient(a);
    await db.saveClient(b);
    const mine = promise(a.id, 'm1', 'A thing');
    await db.saveReviewItem(mine);
    await db.saveReviewItem(promise(b.id, 'm2', 'B thing'));
    expect(await db.listReview(a.id)).toHaveLength(1);
    await db.deleteReviewItem(mine.id);
    expect(await db.listReview(a.id)).toEqual([]);
    await db.deleteClient(b.id);
    expect(await db.listReview(b.id)).toEqual([]);
  });
});
