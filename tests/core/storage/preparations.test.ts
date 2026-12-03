import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import type { Preparation } from '../../../src/core/preparation/preparation';
import type { Client, Meeting } from '../../../src/core/shared/types';
import { newId, openDb } from '../../../src/core/storage/db';

const client = (name: string): Client => ({ id: newId(), name, notes: '', importedNotes: '', meetCodes: [], createdAt: 1 });
const meeting = (clientId: string): Meeting => ({ id: newId(), clientId, meetCode: '', startedAt: 1, endedAt: 2, transcript: [], summary: null });
const prep = (clientId: string, title: string, updatedAt = 1): Preparation => ({
  id: newId(),
  clientId,
  projectId: '',
  title,
  scheduledAt: null,
  briefing: 'A briefing',
  briefingLanguage: '',
  doc: null,
  meetingId: '',
  outcome: null,
  createdAt: 1,
  updatedAt,
});

describe('preparations store (version 5)', () => {
  it('keeps preparations per client and requires a client', async () => {
    const db = await openDb(`test-${newId()}`);
    const a = client('A');
    const b = client('B');
    await db.saveClient(a);
    await db.saveClient(b);
    await db.savePreparation(prep(a.id, 'A prep', 2));
    await db.savePreparation(prep(a.id, 'A older', 1));
    await db.savePreparation(prep(b.id, 'B prep', 3));
    expect((await db.listPreparations(a.id)).map((p) => p.title)).toEqual(['A prep', 'A older']);
    expect((await db.listPreparations(b.id)).map((p) => p.title)).toEqual(['B prep']);
    expect(await db.listPreparations('')).toEqual([]);
    await expect(db.savePreparation({ ...prep('', 'No client') })).rejects.toThrow(/must belong to a client/);
    const one = (await db.listPreparations(a.id))[0]!;
    await db.deletePreparation(one.id);
    expect(await db.listPreparations(a.id)).toHaveLength(1);
  });

  it('deletes a client’s preparations with the client, and clears all on deleteAll', async () => {
    const db = await openDb(`test-${newId()}`);
    const a = client('A');
    const b = client('B');
    await db.saveClient(a);
    await db.saveClient(b);
    await db.savePreparation(prep(a.id, 'A prep'));
    await db.savePreparation(prep(b.id, 'B prep'));
    await db.deleteClient(a.id);
    expect(await db.listPreparations(a.id)).toEqual([]);
    expect(await db.listPreparations(b.id)).toHaveLength(1);
    await db.deleteAll();
    expect(await db.exportAll()).toEqual({ clients: [], meetings: [], documents: [], passages: [], review: [], projects: [], preparations: [] });
  });

  it('upgrades a version 4 database and keeps every existing record', async () => {
    const name = `old4-${newId()}`;
    const old = await openDB(name, 4, {
      upgrade(d) {
        d.createObjectStore('clients', { keyPath: 'id' });
        d.createObjectStore('meetings', { keyPath: 'id' }).createIndex('clientId', 'clientId');
        d.createObjectStore('documents', { keyPath: 'id' });
        d.createObjectStore('chunks', { keyPath: 'id' }).createIndex('clientId', 'clientId');
        d.createObjectStore('review', { keyPath: 'id' }).createIndex('clientId', 'clientId');
        const projects = d.createObjectStore('projects', { keyPath: 'id' });
        projects.createIndex('clientId', 'clientId');
        for (const s of ['projectFiles', 'codeChunks', 'codeSymbols'] as const) {
          const store = d.createObjectStore(s, { keyPath: 'id' });
          store.createIndex('projectId', 'projectId');
          store.createIndex('clientId', 'clientId');
          store.createIndex('source', ['projectId', 'sourceId']);
          if (s !== 'projectFiles') store.createIndex('fileId', 'fileId');
        }
      },
    });
    const kept = client('Kept Ltd');
    await old.put('clients', kept);
    await old.put('meetings', meeting(kept.id));
    old.close();
    const upgraded = await openDb(name);
    expect((await upgraded.listClients()).map((c) => c.name)).toEqual(['Kept Ltd']);
    expect(await upgraded.listMeetings(kept.id)).toHaveLength(1);
    expect(await upgraded.listPreparations(kept.id)).toEqual([]);
    await upgraded.savePreparation(prep(kept.id, 'First preparation'));
    expect((await upgraded.listPreparations(kept.id)).map((p) => p.title)).toEqual(['First preparation']);
    // The old records are still intact after writing to the new store.
    expect((await upgraded.listClients()).map((c) => c.name)).toEqual(['Kept Ltd']);
    expect(await upgraded.listMeetings(kept.id)).toHaveLength(1);
  });
});
