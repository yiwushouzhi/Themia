// Pure helpers for the Reader widget. Kept out of Reader.tsx so the unit runner
// can import them: that module pulls in the Tauri IPC bridge and lucide JSX,
// neither of which resolves outside the app bundle.

export const IMAGE_EXTENSIONS = [
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico', 'avif', 'tif', 'tiff',
];

/** Last path segment, for both separator styles (Windows paths reach us with
 *  backslashes). */
export function fileName(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut === -1 ? path : path.slice(cut + 1);
}

/** Lowercased extension without the dot; '' when the name has none. A leading
 *  dot is a dotfile, not an extension (".bashrc" → ""). */
export function fileExtension(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function isImageFile(path: string): boolean {
  return IMAGE_EXTENSIONS.includes(fileExtension(path));
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Decode file bytes the way a text editor does: honour a BOM, prefer UTF-8,
 *  then fall back to GB18030 for the ANSI/GBK files Chinese Windows writes.
 *  Reading through `readTextFile` assumed UTF-8 unconditionally, which turned
 *  every such file into mojibake. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    // `fatal` is what makes the guess testable: without it every invalid
    // sequence would silently become U+FFFD and we could never tell it apart
    // from a genuine UTF-8 file.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // ignore: not valid UTF-8, so this is an ANSI code page file — try GBK next
  }
  try {
    return new TextDecoder('gb18030').decode(bytes);
  } catch {
    // ignore: runtime without a GBK table; show the lossy UTF-8 view instead
    return new TextDecoder('utf-8').decode(bytes);
  }
}
