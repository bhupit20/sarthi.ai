import { describe, expect, it } from 'vitest';
import { CHUNK_MAX_CHARS, chunkText, normaliseText } from '../../../src/core/knowledge/chunk';
import { KnowledgeIndex, formatPassages, terms, type Passage } from '../../../src/core/knowledge/search';

describe('chunkText', () => {
  it('keeps short paragraphs together and splits at paragraph breaks', () => {
    const a = 'Our standard Shopify store costs $900 and takes two weeks.';
    const b = 'Support is included for 30 days after launch.';
    expect(chunkText(`${a}\n\n${b}`)).toEqual([`${a}\n\n${b}`]);
    const long = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} has some words in it.`).join('\n\n');
    const chunks = chunkText(long);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('\n\n')).toBe(long);
  });

  it('cuts one very long paragraph at sentences and never exceeds the limit', () => {
    const sentence = 'This sentence talks about delivery timelines and payment terms in detail. ';
    const chunks = chunkText(sentence.repeat(60));
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
    expect(chunks.every((c) => c.endsWith('.'))).toBe(true);
  });

  it('tidies PDF text', () => {
    expect(normaliseText('Deliv-\nery  takes\r\n\n\n\ntwo   weeks')).toBe('Delivery takes\n\ntwo weeks');
    expect(chunkText('line one\nline two')).toEqual(['line one line two']);
    expect(chunkText('   \n\n ')).toEqual([]);
  });
});

const passage = (docName: string, text: string): Passage => ({ id: `${docName}:${text.slice(0, 10)}`, docId: docName, docName, text });

describe('KnowledgeIndex', () => {
  const index = new KnowledgeIndex([
    passage('Pricing.pdf', 'A standard Shopify store costs $900. A custom theme costs $2,500. Payment is 50% upfront.'),
    passage('Process.docx', 'We deliver the first version in two weeks, then two rounds of revisions.'),
    passage('Process.docx', 'Hosting is on Shopify; the client owns the store account.'),
    passage('About.txt', 'I have built Shopify stores for eight years for clients in the US.'),
  ]);

  it('finds the passage that answers the question', () => {
    const [top] = index.search('How much does a custom theme cost?');
    expect(top!.passage.docName).toBe('Pricing.pdf');
    expect(index.search('When will you deliver the first version?')[0]!.passage.text).toContain('two weeks');
  });

  it('matches word forms (prices, delivering)', () => {
    expect(index.search('what are your prices')[0]!.passage.docName).toBe('Pricing.pdf');
    expect(index.search('delivering revisions')[0]!.passage.docName).toBe('Process.docx');
  });

  it('finds nothing for small talk or unrelated questions', () => {
    expect(index.search('How are you doing today?')).toEqual([]);
    expect(index.search('Do you know a good pizza place in Austin?')).toEqual([]);
    expect(new KnowledgeIndex([]).search('price')).toEqual([]);
  });

  it('drops terms that are only stop words', () => {
    expect(terms('What is the price of the stores?')).toEqual(['pric', 'stor']);
    expect(terms('store prices priced pricing')).toEqual(['stor', 'pric', 'pric', 'pric']);
  });

  it('formats numbered passages with their source and fits the limit', () => {
    const hits = index.search('custom theme cost payment');
    const text = formatPassages(hits, 2000);
    expect(text).toMatch(/^\[1\] From "Pricing.pdf":\nA standard Shopify store/);
    expect(formatPassages(hits, 150).length).toBeLessThanOrEqual(150);
  });
});

describe('makeDocument', () => {
  it('builds a document with numbered passages, or nothing for an empty file', async () => {
    const { makeDocument } = await import('../../../src/core/knowledge/chunk');
    let n = 0;
    const made = makeDocument({ name: 'Pricing.pdf', text: 'Stores cost $900.\n\nThemes cost $2,500.', kind: 'pdf', clientId: '' }, () => `id${++n}`, 5);
    expect(made!.doc).toMatchObject({ id: 'id1', name: 'Pricing.pdf', kind: 'pdf', clientId: '', addedAt: 5, passages: 1 });
    expect(made!.chunks).toEqual([{ id: 'id2', docId: 'id1', clientId: '', docName: 'Pricing.pdf', index: 0, text: 'Stores cost $900.\n\nThemes cost $2,500.' }]);
    expect(makeDocument({ name: 'Scan.pdf', text: '  \n ', kind: 'pdf', clientId: '' }, () => 'x', 1)).toBeNull();
  });
});
