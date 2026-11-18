import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

/** Formats the Mac's own converter (textutil) reads. */
export const WORD_EXTENSIONS = ['.docx', '.doc', '.rtf', '.odt', '.wordml', '.webarchive', '.html', '.htm'];
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

/**
 * Turns a Word (or similar) document into plain text with macOS textutil.
 * The file is written to a private temporary folder and removed afterwards;
 * nothing leaves the Mac.
 */
export async function extractWordText(name: string, data: Uint8Array): Promise<string> {
  const ext = extname(name).toLowerCase();
  if (!WORD_EXTENSIONS.includes(ext)) throw new Error('SARTHI cannot read this kind of file.');
  if (data.byteLength > MAX_DOCUMENT_BYTES) throw new Error('This file is larger than 25 MB.');
  if (process.platform !== 'darwin') throw new Error('Word files can only be read on a Mac.');
  const dir = await mkdtemp(join(tmpdir(), 'sarthi-doc-'));
  try {
    // A fixed name: the owner's file name never reaches the command line.
    const file = join(dir, `document${ext}`);
    await writeFile(file, data);
    return await new Promise<string>((resolve, reject) => {
      execFile(
        '/usr/bin/textutil',
        ['-convert', 'txt', '-encoding', 'UTF-8', '-stdout', file],
        { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 },
        (error, stdout) => (error ? reject(new Error('SARTHI could not read this file. Is it a working Word document?')) : resolve(stdout)),
      );
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
