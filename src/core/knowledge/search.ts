/**
 * Finds the passages of the owner's documents that fit what the client
 * asked. Plain keyword ranking (BM25), on this Mac: no embeddings service,
 * nothing uploaded, instant.
 */

export interface Passage {
  id: string;
  docId: string;
  docName: string;
  text: string;
}

export interface Hit {
  passage: Passage;
  score: number;
}

const STOPWORDS = new Set(
  `a about above after again against all am an and any are as at be because been before being below between both but by
  can could did do does doing down during each few for from further had has have having he her here hers him his how i
  if in into is it its itself just me more most my no nor not now of off on once only or other our ours out over own
  same she should so some such than that the their them then there these they this those through to too under until up
  very was we were what when where which while who whom why will with would you your yours yourself also okay ok yeah
  yes hi hello please thanks thank let lets know like get got go going want wanted need needs tell say said one
  really well sure think much many us via per etc`.split(/\s+/),
);

/** Lower case words without punctuation, with simple English endings removed. */
export function terms(text: string): string[] {
  const words = text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (const word of words) {
    if (STOPWORDS.has(word) || (word.length < 2 && !/\d/.test(word))) continue;
    out.push(stem(word));
  }
  return out;
}

function stem(word: string): string {
  if (/\d/.test(word) || word.length <= 3) return word;
  let w = word;
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (/(ss|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  else if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  // "price", "priced" and "prices" all become "pric".
  if (w.endsWith('e') && w.length > 3) w = w.slice(0, -1);
  return w;
}

const K1 = 1.4;
const B = 0.75;

export class KnowledgeIndex {
  private readonly docs: { passage: Passage; counts: Map<string, number>; length: number }[];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;

  constructor(passages: Passage[]) {
    this.docs = passages.map((passage) => {
      // The document name counts too: "Pricing.pdf" is about pricing.
      const words = terms(`${passage.docName.replace(/\.[a-z0-9]+$/i, '')} ${passage.text}`);
      const counts = new Map<string, number>();
      for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
      for (const w of counts.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1);
      return { passage, counts, length: words.length };
    });
    this.avgLength = this.docs.reduce((n, d) => n + d.length, 0) / Math.max(1, this.docs.length);
  }

  get size(): number {
    return this.docs.length;
  }

  /**
   * The best passages for a question. Weak matches are left out: one shared
   * common word is not enough, and anything far below the best is dropped.
   */
  search(query: string, limit = 3): Hit[] {
    const wanted = [...new Set(terms(query))];
    if (wanted.length === 0 || this.docs.length === 0) return [];
    const n = this.docs.length;
    const scored: Hit[] = [];
    for (const doc of this.docs) {
      let score = 0;
      let matched = 0;
      for (const term of wanted) {
        const tf = doc.counts.get(term);
        if (!tf) continue;
        matched++;
        const df = this.df.get(term)!;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / this.avgLength));
      }
      // One matching word only counts when the question itself is one word.
      if (matched === 0 || (matched === 1 && wanted.length > 2)) continue;
      scored.push({ passage: doc.passage, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0]?.score ?? 0;
    return scored.filter((h) => h.score >= best * 0.45).slice(0, limit);
  }
}

/** Passage text for the prompt, numbered, with the document each came from. Cut to fit `maxChars`. */
export function formatPassages(hits: Hit[], maxChars: number): string {
  const out: string[] = [];
  let used = 0;
  hits.forEach((hit, i) => {
    const head = `[${i + 1}] From "${hit.passage.docName}":\n`;
    const room = maxChars - used - head.length;
    if (room < 120) return;
    const body = hit.passage.text.length > room ? `${hit.passage.text.slice(0, room - 1).trimEnd()}…` : hit.passage.text;
    out.push(head + body);
    used += head.length + body.length + 2;
  });
  return out.join('\n\n');
}
