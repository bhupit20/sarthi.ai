import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { planIndex, projectFrameworks, projectOutline, type IncomingFile, type Project } from '../../../src/core/project/indexer';
import { CodeIndex } from '../../../src/core/project/search';
import { newId, openDb, type Db } from '../../../src/core/storage/db';

const file = (path: string, text: string): IncomingFile => ({ path, text, size: text.length, hash: `h${text.length}:${text.slice(0, 20)}` });

const project = (id: string, clientId: string, name: string): Project => ({
  id, clientId, name, description: '', frameworks: [], exclude: { dirs: [], patterns: [] }, createdAt: 1,
  sources: [{ id: 's1', kind: 'folder', label: name, status: 'ready', syncedAt: 1, files: 0, symbols: 0, skipped: 0 }],
});

describe('planIndex', () => {
  const p = { id: 'p1', clientId: 'c1' };

  it('indexes new files, skips unchanged, re-indexes changed and drops deleted ones', () => {
    const first = planIndex(p, 's1', [file('app/A.php', '<?php class A {}'), file('app/B.php', '<?php class B {}')], new Map());
    expect(first.upserts.map((u) => u.file.path)).toEqual(['app/A.php', 'app/B.php']);
    const previous = new Map(first.upserts.map((u) => [u.file.path, u.file.hash]));
    const second = planIndex(p, 's1', [file('app/A.php', '<?php class A {}'), file('app/C.php', '<?php class C {}')], previous);
    expect(second.unchanged).toBe(1);
    expect(second.upserts.map((u) => u.file.path)).toEqual(['app/C.php']);
    expect(second.deleted).toEqual(['app/B.php']);
    // Uploading single files never deletes the others.
    expect(planIndex(p, 's1', [file('app/D.php', '<?php')], previous, false).deleted).toEqual([]);
  });

  it('hides secrets before storing and leaves out data dumps', () => {
    const plan = planIndex(p, 's1', [file('config/mail.php', "'password' => 'hunter2hunter2',"), file('db/dump.sql', 'INSERT INTO users VALUES (1);\n'.repeat(30))], new Map());
    expect(plan.upserts[0]!.file.text).toContain("'password' => '[hidden]'");
    expect(plan.upserts[0]!.chunks[0]!.text).not.toContain('hunter2');
    expect(plan.secretsHidden).toBe(1);
    expect(plan.dropped).toBe(1);
  });

  it('finds frameworks in a monorepo and describes the project', () => {
    const files = [
      { path: 'api/artisan', text: '' },
      { path: 'api/composer.json', text: '{"require":{"laravel/framework":"^11"}}' },
      { path: 'app/pubspec.yaml', text: 'dependencies:\n  flutter:\n    sdk: flutter' },
    ];
    expect(projectFrameworks(files).sort()).toEqual(['flutter', 'laravel']);
    const outline = projectOutline({ ...project('p', 'c', 'FacilityMate'), frameworks: ['laravel', 'flutter'] }, [
      { kind: 'route', name: 'GET /api/visits', path: 'routes/api.php', line: 1 },
      { kind: 'screen', name: 'VisitScreen', path: 'lib/x.dart', line: 1 },
    ]);
    expect(outline).toBe('FacilityMate. Built with Laravel and Flutter. 1 route, 1 app screen.');
  });
});

describe('project store and client isolation', () => {
  let db: Db;
  beforeEach(async () => {
    db = await openDb(`projects-${newId()}`);
    for (const [id, name] of [['adrian', 'Adrian'], ['newco', 'New Co']]) {
      await db.saveClient({ id: id!, name: name!, notes: '', importedNotes: '', meetCodes: [], createdAt: 1 });
    }
    const fm = project('fm', 'adrian', 'FacilityMate');
    await db.saveProject(fm);
    await db.applyIndex('fm', 's1', planIndex(fm, 's1', [file('app/Http/Controllers/VisitController.php', '<?php\nclass VisitController {\n public function end() { return diffInMinutes(); }\n}')], new Map()));
    const other = project('np', 'newco', 'NewApp');
    await db.saveProject(other);
    await db.applyIndex('np', 's1', planIndex(other, 's1', [file('src/Invoice.php', '<?php\nclass Invoice {}')], new Map()));
  });

  it('gives each client only its own code', async () => {
    const adrian = await db.codeFor('adrian');
    expect(adrian.chunks.map((c) => c.path)).toEqual(['app/Http/Controllers/VisitController.php']);
    expect(adrian.symbols.every((s) => s.clientId === 'adrian')).toBe(true);
    const newco = await db.codeFor('newco');
    expect(newco.chunks.map((c) => c.path)).toEqual(['src/Invoice.php']);
    // A new client's search cannot find FacilityMate code at all.
    expect(new CodeIndex(newco.chunks, newco.symbols).search('visit controller duration end')).toEqual([]);
    expect(await db.codeFor('')).toEqual({ chunks: [], symbols: [] });
    expect(await db.projectFiles('newco', 'fm')).toEqual([]);
    expect((await db.projectFiles('adrian', 'fm')).map((f) => f.path)).toEqual(['app/Http/Controllers/VisitController.php']);
    expect((await db.listProjects('newco')).map((p) => p.name)).toEqual(['NewApp']);
    await expect(db.saveProject({ ...project('x', '', 'Orphan') })).rejects.toThrow('must belong to a client');
  });

  it('updates incrementally and removes everything with the project or client', async () => {
    const fm = (await db.getProject('fm'))!;
    const previous = await db.sourceHashes('fm', 's1');
    expect([...previous.keys()]).toEqual(['app/Http/Controllers/VisitController.php']);
    await db.applyIndex('fm', 's1', planIndex(fm, 's1', [file('app/Models/Visit.php', '<?php\nclass Visit {}')], previous));
    expect((await db.codeFor('adrian')).chunks.map((c) => c.path)).toEqual(['app/Models/Visit.php']);
    await db.deleteProjectSource('fm', 's1');
    expect((await db.codeFor('adrian')).chunks).toEqual([]);
    expect((await db.getProject('fm'))!.sources).toEqual([]);
    await db.deleteClient('newco');
    expect(await db.getProject('np')).toBeUndefined();
    expect((await db.codeFor('newco')).chunks).toEqual([]);
  });
});
