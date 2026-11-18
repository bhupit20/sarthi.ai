import type { KnowledgeDoc } from '../../core/shared/types';
import { sarthi } from './bridge';

export const TEXT_EXTENSIONS = ['.txt', '.md', '.markdown', '.csv', '.json'];
export const WORD_EXTENSIONS = ['.docx', '.doc', '.rtf', '.odt', '.wordml', '.webarchive', '.html', '.htm'];
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const extension = (name: string) => (name.match(/\.[^.]+$/)?.[0] ?? '').toLowerCase();

/** Plain text from a PDF, read on this Mac with Mozilla's PDF.js. */
async function pdfText(data: ArrayBuffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', document.baseURI).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(data) });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) {
        if (!('str' in item)) continue;
        text += item.str;
        if (item.hasEOL) text += '\n';
        else if (item.str && !item.str.endsWith(' ')) text += ' ';
      }
      pages.push(text.trim());
      page.cleanup();
    }
    return pages.filter(Boolean).join('\n\n');
  } finally {
    await task.destroy();
  }
}

/** Reads a file the owner picked. Throws with a plain-English message. */
export async function extractText(file: File): Promise<{ text: string; kind: KnowledgeDoc['kind'] }> {
  const ext = extension(file.name);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 25 MB.`);
  if (ext === '.pdf') {
    const text = await pdfText(await file.arrayBuffer()).catch(() => {
      throw new Error(`${file.name} could not be read. It may be damaged or protected by a password.`);
    });
    return { text, kind: 'pdf' };
  }
  if (WORD_EXTENSIONS.includes(ext)) {
    const result = await sarthi().docs.extractText(file.name, await file.arrayBuffer());
    if (result.error || result.text === undefined) throw new Error(`${file.name}: ${result.error ?? 'could not be read.'}`);
    return { text: result.text, kind: 'word' };
  }
  if (TEXT_EXTENSIONS.includes(ext)) return { text: await file.text(), kind: 'text' };
  throw new Error(`${file.name}: SARTHI reads PDF, Word, RTF and text files.`);
}
