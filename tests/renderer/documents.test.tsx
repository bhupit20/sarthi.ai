// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KnowledgeDoc } from '../../src/core/shared/types';
import { newId, openDb, type Db } from '../../src/core/storage/db';
import { DocumentsView } from '../../src/renderer/ui/DocumentsView';

const texts: Record<string, string> = {
  'Pricing.pdf': 'A custom Shopify theme costs $2,500, paid 50% upfront.',
  'Scan.pdf': '   ',
};
const extract = async (file: File) => ({ text: texts[file.name] ?? (await file.text()), kind: 'pdf' as KnowledgeDoc['kind'] });

describe('DocumentsView', () => {
  let db: Db;
  let answers: boolean[];
  let asked: string[];
  beforeEach(async () => {
    db = await openDb(`docs-${newId()}`);
    await db.saveClient({ id: 'acme', name: 'Acme Co', notes: '', importedNotes: '', meetCodes: [], createdAt: 1 });
    answers = [];
    asked = [];
  });
  afterEach(cleanup);

  const view = () =>
    render(
      <DocumentsView
        db={db}
        now={() => 1_700_000_000_000}
        extract={extract}
        confirm={(q) => {
          asked.push(q);
          return answers.shift() ?? false;
        }}
      />,
    );
  const add = (...names: string[]) =>
    fireEvent.change(screen.getByTestId('document-input'), { target: { files: names.map((n) => new File(['x'], n)) } });

  it('adds documents, explains unreadable ones, and finds passages for a question', async () => {
    view();
    expect(await screen.findByText('No documents yet')).toBeTruthy();
    add('Pricing.pdf', 'Scan.pdf');
    expect(await screen.findByText('1 document added for all clients.')).toBeTruthy();
    expect(screen.getByText(/Scan.pdf has no text SARTHI can read/)).toBeTruthy();
    // The list reloads just after the note appears.
    expect(await screen.findByText('Pricing.pdf')).toBeTruthy();
    expect(screen.getByText(/PDF · 1 passage · added/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Client question'), { target: { value: 'How much is a custom theme?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('From Pricing.pdf')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Client question'), { target: { value: 'Where should we have lunch?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(/Nothing in your documents fits this question/)).toBeTruthy();
  });

  it('asks before replacing a file with the same name, and before removing', async () => {
    view();
    add('Pricing.pdf');
    await screen.findByText('Pricing.pdf');
    add('Pricing.pdf');
    await waitFor(() => expect(asked[0]).toMatch(/already in your documents for all clients\. Replace it/));
    expect(await db.listDocuments()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Pricing.pdf' }));
    await waitFor(() => expect(asked[1]).toMatch(/will be removed from your documents/));
    expect(await db.listDocuments()).toHaveLength(1);
    answers.push(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Pricing.pdf' }));
    expect(await screen.findByText('No documents yet')).toBeTruthy();
  });

  it('adds for one client and can move a document to all clients', async () => {
    view();
    fireEvent.change(await screen.findByLabelText('New documents are for'), { target: { value: 'acme' } });
    add('Pricing.pdf');
    expect(await screen.findByText('1 document added for Acme Co.')).toBeTruthy();
    expect((await db.passagesFor('acme')).length).toBe(1);
    expect(await db.passagesFor('')).toEqual([]);
    fireEvent.change(screen.getByLabelText('Who Pricing.pdf is for'), { target: { value: '' } });
    await waitFor(async () => expect((await db.passagesFor('')).length).toBe(1));
  });
});
