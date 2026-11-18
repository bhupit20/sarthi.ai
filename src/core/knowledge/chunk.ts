import type { KnowledgeChunk, KnowledgeDoc } from '../shared/types';
/**
 * Cuts a document's text into passages small enough to send with a reply.
 * Passages follow paragraphs and sentences, so each one reads on its own.
 */

/** Aim for passages about this long (characters). */
export const CHUNK_TARGET_CHARS = 700;
/** Never longer than this, even if a sentence has to be cut. */
export const CHUNK_MAX_CHARS = 1100;

/** Tidy text from PDFs and Word: join hyphenated line breaks, collapse spaces. */
export function normaliseText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/­/g, '')
    .replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2')
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sentencesOf(paragraph: string): string[] {
  const parts = paragraph.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) ?? [paragraph];
  const out: string[] = [];
  for (const raw of parts) {
    let part = raw.trim();
    while (part.length > CHUNK_MAX_CHARS) {
      const cut = part.lastIndexOf(' ', CHUNK_MAX_CHARS);
      const at = cut > CHUNK_MAX_CHARS / 2 ? cut : CHUNK_MAX_CHARS;
      out.push(part.slice(0, at).trim());
      part = part.slice(at).trim();
    }
    if (part) out.push(part);
  }
  return out;
}

export function chunkText(text: string): string[] {
  const paragraphs = normaliseText(text)
    .split(/\n\s*\n/)
    // Inside a paragraph, PDF line breaks are only layout.
    .map((p) => p.replace(/\n/g, ' ').trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const paragraph of paragraphs) {
    if (current && current.length + paragraph.length + 2 > CHUNK_TARGET_CHARS) flush();
    if (paragraph.length <= CHUNK_MAX_CHARS) {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
      continue;
    }
    for (const sentence of sentencesOf(paragraph)) {
      if (current && current.length + sentence.length + 1 > CHUNK_TARGET_CHARS) flush();
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  flush();
  return chunks;
}

/** A new knowledge-base document and its passages, ready for Db.saveDocument. */
export function makeDocument(
  input: { name: string; text: string; kind: KnowledgeDoc['kind']; clientId: string },
  newId: () => string,
  now: number,
): { doc: KnowledgeDoc; chunks: KnowledgeChunk[] } | null {
  const passages = chunkText(input.text);
  if (passages.length === 0) return null;
  const id = newId();
  const doc: KnowledgeDoc = {
    id,
    name: input.name,
    kind: input.kind,
    clientId: input.clientId,
    addedAt: now,
    chars: passages.reduce((n, p) => n + p.length, 0),
    passages: passages.length,
  };
  const chunks = passages.map((text, index) => ({ id: newId(), docId: id, clientId: input.clientId, docName: input.name, index, text }));
  return { doc, chunks };
}
