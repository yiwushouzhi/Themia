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
