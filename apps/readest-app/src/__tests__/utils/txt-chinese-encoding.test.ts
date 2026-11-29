// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { TxtToEpubConverter } from '@/utils/txt';

type TxtConverterTestAPI = {
  detectEncoding(buffer: ArrayBuffer): string | undefined;
  detectEncodingFromFile(file: File): Promise<string | undefined>;
};

const hexToBytes = (hex: string): Uint8Array => {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const encodeUtf16 = (text: string, littleEndian: boolean, withBom = true): Uint8Array => {
  const offset = withBom ? 2 : 0;
  const bytes = new Uint8Array(offset + text.length * 2);
  if (withBom) {
    bytes[0] = littleEndian ? 0xff : 0xfe;
    bytes[1] = littleEndian ? 0xfe : 0xff;
  }
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < text.length; i++) {
    view.setUint16(offset + i * 2, text.charCodeAt(i), littleEndian);
  }
  return bytes;
};

const readEpubEntries = async (file: File): Promise<Map<string, string>> => {
  const { ZipReader, BlobReader, TextWriter } = await import('@zip.js/zip.js');
  const reader = new ZipReader(new BlobReader(file));
  try {
    const entries = await reader.getEntries();
    const result = new Map<string, string>();
    for (const entry of entries) {
      if ('getData' in entry && typeof entry.getData === 'function') {
        result.set(entry.filename, await entry.getData(new TextWriter()));
      }
    }
    return result;
  } finally {
    await reader.close();
  }
};

// Authentic GB18030 / GBK encoded Simplified Chinese novel excerpt with
// 楔子, 第一卷, 卷首语, 第一章 山边小村-上, 正文 第二章, 第３章, 尾声, 番外
const GBK_NOVEL_BYTES = hexToBytes(
  'cae9c3fba3bab7b2c8cbd0decfc9b4ab0ad7f7d5dfa3bacdfcd3ef0a0ad0a8d7d320c9d9c4eac0ebbcd20ad5e2cac7d2bbb8f6c6d5cda8b5c4c9bdb4e5a3acc3fbbdd0cee5c0efb9b5a1a3c9d9c4ead5bed4dab4e5bfdaa3accdfbd7c5d4b6b7bdb5c4c8bac9bda3acd0c4d6d0c2facac7b6d4ceb4d6aacac0bde7b5c4e3bfe3bda1a30a0ab5dad2bbbeed20c6dfd0fec3c5b7e7d4c60abeedcad7d3efa3babdadbafec2b7d4b6a3acb2bdb2bdbeaad0c4a1a30a0ab5dad2bbd5c220c9bdb1dfd0a1b4e52dc9cf0ab6fee3b6d7d3d5f6b4f3d7c5cbabd1dba3acd6b1d6b1cdfbd7c5c3a9b2ddbacdc0c3c4e0bafdb3c9b5c4badaceddb6a5a3acbbebc8bbb2bbbef5c4b8c7d7d2d1beadbab0c1cbcbfbbac3bcb8c9f9a1a30a0ad5fdcec420b5dab6fed5c220c0ebbcd2d4b6d0d00ac7e5b7e7b7f7b9fdc9bdc6c2a3acc9d9c4eab5c4c9edd3b0bda5d0d0bda5d4b6a1a30a0ab5daa3b3d5c220b3f5c8ebbdadbafe0ac9bdc2b7c6e9e1aba3acb5abcbfbc3bbd3d0bbd8cdb7a1a30a0aceb2c9f920d0c2b3cc0ad2bbc7d0b2c5b8d5b8d5bfaacabca1a30a0ab7accde220d2bbb6cecdf9cac20ab6e0c4ead2d4baf3a3accbfbd2c0c8bbbcc7b5c3c4c7b8f6c7e5b3bfa1a30a',
);

// Authentic Big5 encoded Traditional Chinese novel excerpt
const BIG5_NOVEL_BYTES = hexToBytes(
  'b7a4a46c20a4d6a67ec2f7ae610ab36fac4fa440add3b4b6b371aabaa473a7f8a141a657a573a4ada8bdb7bea143a4d6a67eafb8a662a7f8a466a141b1e6b5dbbbb7a4e8aabab873a473a141a4dfa4a4baa1ac4fb9efa5bcaabea540acc9aababca5bca9a143a175a8aba761a141a4a3ad6ea65ec059a149a176a6d1a448bba1b944a1430a0ab2c4a440b3b920aaeca44aa6bfb4f20ab24dadb7a9d8b94ca473a959a141a4d6a67eaabaa8adbc76baa5a6e6baa5bbb7a143b36fa540acc9abdca46aa141a7daadcca5b2b6b7ab69b4b1ab65a6e6a1430a',
);

// Authentic Shift-JIS encoded Japanese novel excerpt
const SJIS_NOVEL_BYTES = hexToBytes(
  '91e688ea8fcd2082cd82b682dc82e80a82b182ea82cd93fa967b8cea82cc8365835883678fac90e082c582b781428f7482cc959782aa908182a282c481418df782cc89d482d182e782aa959182a2978e82bf82dc82b582bd81420a',
);

describe('Chinese TXT encoding detection & EPUB conversion', () => {
  it('detects GB18030/GBK Chinese TXT and converts chapters without mojibake', async () => {
    const converter = new TxtToEpubConverter();
    const api = converter as unknown as TxtConverterTestAPI;

    expect(api.detectEncoding(toArrayBuffer(GBK_NOVEL_BYTES))).toBe('gb18030');

    const txtFile = new File([toArrayBuffer(GBK_NOVEL_BYTES)], '《凡人修仙传》作者：忘语.txt', {
      type: 'text/plain',
    });
    const result = await converter.convert({ file: txtFile });

    expect(result.bookTitle).toBe('凡人修仙传');
    expect(result.language).toBe('zh');
    expect(result.chapterCount).toBeGreaterThanOrEqual(8);

    const entries = await readEpubEntries(result.file);
    const toc = entries.get('toc.ncx') ?? '';
    expect(toc).toContain('楔子 少年离家');
    expect(toc).toContain('第一卷 七玄门风云');
    expect(toc).toContain('第一章 山边小村-上');
    expect(toc).toContain('正文 第二章 离家远行');
    expect(toc).toContain('第３章 初入江湖');
    expect(toc).toContain('尾声 新程');
    expect(toc).toContain('番外 一段往事');
    expect(toc).not.toContain('\uFFFD');

    const allXhtml = Array.from(entries.entries())
      .filter(([name]) => name.endsWith('.xhtml'))
      .map(([, content]) => content)
      .join('\n');
    expect(allXhtml).toContain('二愣子睁大着双眼');
    expect(allXhtml).not.toContain('\uFFFD');
  });

  it('detects GB18030 even when preceded by a long ASCII banner header', () => {
    const converter = new TxtToEpubConverter();
    const api = converter as unknown as TxtConverterTestAPI;
    const asciiHeader = new TextEncoder().encode(
      `${'='.repeat(60)}\r\nDownloaded from https://example.com/books/12345\r\n${'='.repeat(60)}\r\n`.repeat(
        10,
      ),
    );
    const combined = new Uint8Array(asciiHeader.length + GBK_NOVEL_BYTES.length);
    combined.set(asciiHeader, 0);
    combined.set(GBK_NOVEL_BYTES, asciiHeader.length);

    expect(api.detectEncoding(toArrayBuffer(combined))).toBe('gb18030');
  });

  it('detects Big5 Traditional Chinese TXT without garbling', async () => {
    const converter = new TxtToEpubConverter();
    const api = converter as unknown as TxtConverterTestAPI;

    expect(api.detectEncoding(toArrayBuffer(BIG5_NOVEL_BYTES))).toBe('big5');

    const txtFile = new File([toArrayBuffer(BIG5_NOVEL_BYTES)], '《少年遊》.txt', {
      type: 'text/plain',
    });
    const result = await converter.convert({ file: txtFile });
    const entries = await readEpubEntries(result.file);
    const toc = entries.get('toc.ncx') ?? '';

    expect(toc).toContain('楔子 少年離家');
    expect(toc).toContain('第一章 初入江湖');
    expect(toc).not.toContain('\uFFFD');
  });

  it('detects UTF-16LE and UTF-16BE BOM even with ASCII-heavy start', async () => {
    const converter = new TxtToEpubConverter();
    const api = converter as unknown as TxtConverterTestAPI;
    const novel = `${'Title: Test Novel\r\n'.repeat(12)}\r\n第一章 初见\r\n这是一个阳光明媚的清晨，少年推开木门，迎面吹来一阵清凉的山风，远处青山如黛，村口小溪潺潺流淌，心中充满对江湖的向往。\r\n\r\n第二章 重逢\r\n多年以后，故人重逢于长安城外，酒楼灯火通明，两人举杯共饮，往事历历在目。\r\n`;

    const leBytes = encodeUtf16(novel, true, true);
    const beBytes = encodeUtf16(novel, false, true);

    expect(api.detectEncoding(toArrayBuffer(leBytes))).toBe('utf-16le');
    expect(api.detectEncoding(toArrayBuffer(beBytes))).toBe('utf-16be');

    const result = await converter.convert({
      file: new File([toArrayBuffer(leBytes)], 'utf16-novel.txt', { type: 'text/plain' }),
    });
    const entries = await readEpubEntries(result.file);
    const toc = entries.get('toc.ncx') ?? '';
    expect(toc).toContain('第一章 初见');
    expect(toc).toContain('第二章 重逢');
  });

  it('detects UTF-8 (with and without BOM) and splits Chinese web-novel chapters', async () => {
    const converter = new TxtToEpubConverter();
    const api = converter as unknown as TxtConverterTestAPI;
    const text = [
      '序章 风起',
      '风暴将至，大地沉寂。',
      '第一章 踏上征途',
      '他背起行囊走向远方。',
      '第二章 决战-终篇',
      '天地变色，剑光如虹。',
      '大结局 归途',
      '一切尘埃落定。',
    ].join('\n');

    const utf8Bytes = new TextEncoder().encode(text);
    const bomBytes = new Uint8Array(3 + utf8Bytes.length);
    bomBytes.set([0xef, 0xbb, 0xbf], 0);
    bomBytes.set(utf8Bytes, 3);

    expect(api.detectEncoding(toArrayBuffer(utf8Bytes))).toBe('utf-8');
    expect(api.detectEncoding(toArrayBuffer(bomBytes))).toBe('utf-8');

    const result = await converter.convert({
      file: new File([toArrayBuffer(bomBytes)], '《长风行》.txt', { type: 'text/plain' }),
    });
    const entries = await readEpubEntries(result.file);
    const toc = entries.get('toc.ncx') ?? '';
    expect(toc).toContain('序章 风起');
    expect(toc).toContain('第一章 踏上征途');
    expect(toc).toContain('第二章 决战-终篇');
    expect(toc).toContain('大结局 归途');
  });

  it('still detects Japanese Shift-JIS accurately', () => {
    const converter = new TxtToEpubConverter();
    const api = converter as unknown as TxtConverterTestAPI;
    expect(api.detectEncoding(toArrayBuffer(SJIS_NOVEL_BYTES))).toBe('shift-jis');
  });
});
