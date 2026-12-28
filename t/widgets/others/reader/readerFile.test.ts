import { describe, it, expect } from 'vitest';
import { fileName, fileExtension, isImageFile, formatSize, decodeText } from './readerFile.ts';

/** A runtime built without the GBK tables cannot decode ANSI files at all, so
 *  the fallback assertion is skipped there instead of failing. */
const gbkSupported = (() => {
  try {
    new TextDecoder('gb18030');
    return true;
  } catch {
    return false;
  }
})();

describe('reader: which files render as images', () => {
  it('accepts the formats the backend can encode', () => {
    for (const p of ['/tmp/a.png', 'C:\\pics\\b.JPG', '/x/c.webp', '/x/d.svg', '/x/e.avif']) {
      expect(isImageFile(p)).toBe(true);
    }
  });

  it('treats text, dotfiles and extensionless names as text', () => {
    for (const p of ['/tmp/notes.txt', '/tmp/readme', '/tmp/.hidden', '/tmp/a.']) {
      expect(isImageFile(p)).toBe(false);
    }
  });

  it('is case-insensitive on the extension', () => {
    expect(isImageFile('/x/PHOTO.PnG')).toBe(true);
  });
});

describe('reader: path parsing', () => {
  it('splits both separator styles', () => {
    expect(fileName('/a/b/c.md')).toBe('c.md');
    expect(fileName('C:\\a\\b\\c.md')).toBe('c.md');
    expect(fileName('bare.md')).toBe('bare.md');
    expect(fileName('')).toBe('');
  });

  it('a leading dot is a dotfile, not an extension', () => {
    expect(fileExtension('.bashrc')).toBe('');
    expect(fileExtension('/home/u/.env')).toBe('');
    expect(fileExtension('/a/b/c.MD')).toBe('md');
  });
});

describe('reader: size formatting for the too-large message', () => {
  it('switches units at the boundaries', () => {
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(2048)).toBe('2 KB');
    expect(formatSize(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});

describe('reader: text decoding (the mojibake fix)', () => {
  it('decodes UTF-8, with and without a BOM', () => {
    const plain = new TextEncoder().encode('连接成功');
    expect(decodeText(plain)).toBe('连接成功');
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...plain]);
    expect(decodeText(withBom)).toBe('连接成功');
  });

  it('decodes UTF-16LE when the BOM says so', () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0xde, 0x8f, 0xa5, 0x63]))).toBe('连接');
  });

  it('leaves ASCII alone', () => {
    expect(decodeText(new Uint8Array([0x68, 0x69]))).toBe('hi');
  });

  it.skipIf(!gbkSupported)('falls back to GBK for ANSI files', () => {
    // "连接" as GBK/ANSI, the encoding Chinese Windows writes by default.
    expect(decodeText(new Uint8Array([0xc1, 0xac, 0xbd, 0xd3]))).toBe('连接');
  });
});
