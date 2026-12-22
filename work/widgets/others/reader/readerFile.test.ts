import { describe, it, expect } from 'vitest';
import { fileName, fileExtension, isImageFile, formatSize } from './readerFile.ts';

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
