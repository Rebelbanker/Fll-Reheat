// The files of one mod, wherever they came from (a folder on disk, a zip, the browser's store, a test). Paths use "/" and have no leading
// slash. Mods come from strangers, so this and everything that reads it only ever treats a mod as data: numbers, text, pictures and shapes.

export interface ModFile {
  path: string;
  size: number;
  read(): Promise<Uint8Array>;
}

/** One mod's folder. */
export interface ModFolder {
  /** The folder's name, which is what the player sees until the mod says its own name. */
  name: string;
  files: ModFile[];
}

/** Largest file of each sort the game will read from a mod. */
export const MAX_TEXT_BYTES = 4 * 1024 * 1024;
export const MAX_MODEL_BYTES = 200 * 1024 * 1024;

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Clean a path from outside: "/" only, no drive, no "..", no hidden or system files. Null when the file should be left out. */
export function cleanPath(raw: string): string | null {
  const parts = raw.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0 || parts.some((p) => p === '..' || p.startsWith('.') || p === '__MACOSX' || p.includes(':'))) return null;
  return parts.join('/');
}

/** Find a file by path, whatever the capitals (SF2 was made for Windows, where they do not matter). */
export function findFile(files: readonly ModFile[], path: string): ModFile | undefined {
  const want = path.toLowerCase();
  return files.find((f) => f.path.toLowerCase() === want);
}

/** A text file: UTF-8, or the UTF-16 and Windows encodings SF2 files are found in. */
export async function readText(file: ModFile): Promise<string> {
  if (file.size > MAX_TEXT_BYTES) throw new Error(`${baseName(file.path)} is too big to be a text file.`);
  const b = await file.read();
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}
