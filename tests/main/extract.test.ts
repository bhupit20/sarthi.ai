import { describe, expect, it } from 'vitest';
import { extractWordText } from '../../src/main/extract';

const onMac = process.platform === 'darwin';

describe('extractWordText', () => {
  it.runIf(onMac)('reads an RTF document with the Mac converter', async () => {
    const rtf = '{\\rtf1\\ansi{\\fonttbl\\f0 Helvetica;}\\f0 A custom theme costs \\b $2,500\\b0 .\\par Support is 30 days.}';
    const text = await extractWordText('Pricing.rtf', new TextEncoder().encode(rtf));
    expect(text).toContain('A custom theme costs $2,500.');
    expect(text).toContain('Support is 30 days.');
  });

  it('refuses other file types and huge files', async () => {
    await expect(extractWordText('tool.sh', new Uint8Array(1))).rejects.toThrow(/cannot read this kind of file/);
    await expect(extractWordText('Big.docx', new Uint8Array(26 * 1024 * 1024))).rejects.toThrow(/larger than 25 MB/);
  });
});
