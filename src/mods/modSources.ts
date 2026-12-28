import { readZip } from './zip';
import { cleanPath, type ModFile, type ModFolder } from './modFiles';

// Where mods are read from. The game is often opened straight from disk, where a page may not look at folders by itself, so there are three
// ways in, and all of them can be used together:
//
//   1. The player's mods folder, chosen once with "Choose mods folder". Chrome and Edge remember it; they may ask for one click to open it
//      again. New mods dropped into it are seen the next time it is read.
//   2. Mods added by picking or dropping a zip or a folder. These are copied into the browser's own store. Works in every browser.
//   3. mods/index.json, when the game is served from a small web server that lists its mods folder (see vite.config.ts).

const MAX_FILES = 20_000;
const MAX_DEPTH = 8;
const OFF_KEY = 'sf2.mods.off';
const DB = 'sf2-mods';

interface DirHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<DirHandle | FileHandle>;
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>;
}
interface FileHandle { kind: 'file'; name: string; getFile(): Promise<File> }

type Picker = Window & { showDirectoryPicker?: (o?: { id?: string; mode?: 'read' }) => Promise<DirHandle> };

export type FolderState =
  | { state: 'unsupported' }
  | { state: 'none' }
  /** Known, but the browser wants a click before it opens it again. */
  | { state: 'locked'; name: string }
  | { state: 'open'; name: string };

export interface ModScan {
  mods: ModFolder[];
  folder: FolderState;
  /** Names of the mods kept in the browser's store. */
  stored: Set<string>;
  problems: string[];
}

// ---- The browser's store ----

function store<T>(mode: IDBTransactionMode, run: (s: { handles: IDBObjectStore; files: IDBObjectStore }) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('handles');
      open.result.createObjectStore('files');
    };
    open.onerror = () => reject(open.error ?? new Error('The browser would not open its store.'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['handles', 'files'], mode);
      const req = run({ handles: tx.objectStore('handles'), files: tx.objectStore('files') });
      tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error ?? new Error('The browser would not save it.')); };
    };
  });
}

interface StoredFile { mod: string; path: string; data: Blob }

/** The folder chosen since the page opened, in case the browser will not remember it. */
let chosen: DirHandle | null = null;

const rememberedFolder = (): Promise<DirHandle | undefined> => store<DirHandle | undefined>('readonly', (s) => s.handles.get('mods') as IDBRequest<DirHandle | undefined>);

const inBrowser = (): boolean => typeof indexedDB !== 'undefined';

// ---- On and off ----

export function modsTurnedOff(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OFF_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function setModOn(folder: string, on: boolean): void {
  const off = modsTurnedOff();
  if (on) off.delete(folder);
  else off.add(folder);
  try {
    localStorage.setItem(OFF_KEY, JSON.stringify([...off]));
  } catch { /* private window: the choice lasts until the page closes */ }
}

// ---- Reading ----

const fromBlob = (path: string, data: Blob): ModFile => ({ path, size: data.size, read: async () => new Uint8Array(await data.arrayBuffer()) });

async function walk(dir: DirHandle, at: string, out: ModFile[], depth: number): Promise<void> {
  if (depth > MAX_DEPTH) return;
  for await (const e of dir.values()) {
    const path = cleanPath(at + e.name);
    if (!path) continue;
    if (e.kind === 'directory') {
      await walk(e, `${path}/`, out, depth + 1);
      continue;
    }
    if (out.length >= MAX_FILES) return;
    // Sizes are only looked up for the kinds of file the game reads: an SF2 pack holds thousands of others.
    const wanted = /\.(json|ini|txt|md|glb|zip)$/i.test(e.name);
    const file = wanted ? await e.getFile() : null;
    out.push({ path, size: file?.size ?? 0, read: async () => new Uint8Array(await (file ?? await e.getFile()).arrayBuffer()) });
  }
}

/** A list of files as one mod or several: the folder picked may be the mods folder, or a single mod. */
export function splitMods(rootName: string, files: ModFile[]): ModFolder[] {
  const top = (p: string): string => p.split('/')[0]!.toLowerCase();
  if (files.some((f) => /^mod\.json$/i.test(f.path) || (f.path.includes('/') && ['aircraft', 'weapons', 'objects'].includes(top(f.path))) || /^[^/]+\.ini$/i.test(f.path))) {
    // Keep the folder's own name in the paths when it is one SF2 aircraft, because its .INI must match its folder.
    const single = files.some((f) => f.path.toLowerCase() === `${rootName.toLowerCase()}.ini`);
    return [{ name: rootName, files: single ? files.map((f) => ({ ...f, path: `${rootName}/${f.path}` })) : files }];
  }
  const byName = new Map<string, ModFile[]>();
  for (const f of files) {
    const cut = f.path.indexOf('/');
    if (cut < 0) continue;
    const name = f.path.slice(0, cut);
    const list = byName.get(name) ?? [];
    list.push({ ...f, path: f.path.slice(cut + 1) });
    byName.set(name, list);
  }
  return [...byName].flatMap(([name, list]) => splitOne(name, list));
}

/** One mod's folder, with its own name put back when it is a bare SF2 aircraft. */
function splitOne(name: string, files: ModFile[]): ModFolder[] {
  const bare = files.some((f) => f.path.toLowerCase() === `${name.toLowerCase()}.ini`);
  return [{ name, files: bare ? files.map((f) => ({ ...f, path: `${name}/${f.path}` })) : files }];
}

async function unzipAll(files: ModFile[], problems: string[]): Promise<ModFolder[]> {
  const out: ModFolder[] = [];
  for (const z of files.filter((f) => /^[^/]+\.zip$/i.test(f.path))) {
    try {
      out.push(...unpack(z.path, await z.read()));
    } catch (e) {
      problems.push(`${z.path} could not be opened: ${(e as Error).message}`);
    }
  }
  return out;
}

function unpack(zipName: string, bytes: Uint8Array): ModFolder[] {
  const found = splitMods(zipName.replace(/\.zip$/i, ''), readZip(bytes));
  if (found.length === 0) throw new Error('there are no folders in it.');
  return found;
}

async function readServer(): Promise<ModFolder[]> {
  if (!/^(https?|fullreheat):$/.test(location.protocol)) return []; // fullreheat: is the desktop app (desktop/main.cjs)
  const list = await fetch('mods/index.json', { cache: 'no-store' }).then((r) => (r.ok && /json/.test(r.headers.get('content-type') ?? '') ? r.json() : null), () => null) as { files?: Array<{ path: string; size: number }> } | null;
  const files = (list?.files ?? []).flatMap((f) => {
    const path = cleanPath(String(f.path));
    return path ? [{ path, size: Number(f.size) || 0, read: async () => {
      const r = await fetch(`mods/${path.split('/').map(encodeURIComponent).join('/')}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`${path} could not be read.`);
      return new Uint8Array(await r.arrayBuffer());
    } }] : [];
  });
  return splitMods('mods', files);
}

/** Read every mod the game can reach now. Never throws: what fails is reported in `problems`. */
export async function scanMods(): Promise<ModScan> {
  const problems: string[] = [];
  const mods: ModFolder[] = [];
  const stored = new Set<string>();
  const add = (list: ModFolder[]): void => {
    for (const m of list) {
      if (mods.some((x) => x.name.toLowerCase() === m.name.toLowerCase())) continue;
      mods.push(m);
    }
  };
  let folder: FolderState = { state: typeof (window as Picker).showDirectoryPicker === 'function' ? 'none' : 'unsupported' };

  if (inBrowser()) {
    try {
      const dir = chosen ?? await rememberedFolder();
      if (dir) {
        const ok = (await dir.queryPermission?.({ mode: 'read' })) ?? 'granted';
        folder = { state: ok === 'granted' ? 'open' : 'locked', name: dir.name };
        if (ok === 'granted') {
          const files: ModFile[] = [];
          await walk(dir, '', files, 0);
          add(splitMods(dir.name, files));
          add(await unzipAll(files, problems));
        }
      }
    } catch (e) {
      problems.push(`The mods folder could not be read: ${(e as Error).message}`);
    }
    try {
      const all = (await store<StoredFile[]>('readonly', (s) => s.files.getAll() as IDBRequest<StoredFile[]>)) ?? [];
      const byMod = new Map<string, ModFile[]>();
      for (const f of all) byMod.set(f.mod, [...(byMod.get(f.mod) ?? []), fromBlob(f.path, f.data)]);
      for (const [name, files] of byMod) { stored.add(name); add([{ name, files }]); }
    } catch (e) {
      problems.push(`The mods kept in the browser could not be read: ${(e as Error).message}`);
    }
  }
  add(await readServer().catch(() => []));
  return { mods, folder, stored, problems };
}

// ---- Things the player does ----

/** Ask for the mods folder (needs a click). False if the player closed the window without choosing. */
export async function chooseModsFolder(): Promise<boolean> {
  try {
    const dir = await (window as Picker).showDirectoryPicker!({ id: 'sf2-mods', mode: 'read' });
    chosen = dir;
    await store('readwrite', (s) => s.handles.put(dir, 'mods')).catch(() => undefined);
    return true;
  } catch (e) {
    if ((e as DOMException).name === 'AbortError') return false;
    throw e;
  }
}

/** Ask the browser to open the remembered folder again (needs a click). */
export async function unlockModsFolder(): Promise<void> {
  const dir = chosen ?? await rememberedFolder();
  await dir?.requestPermission?.({ mode: 'read' });
}

export async function forgetModsFolder(): Promise<void> {
  chosen = null;
  await store('readwrite', (s) => s.handles.delete('mods'));
}

/** Copy mods out of picked or dropped files (a zip, or a whole folder) into the browser's store. Returns their names. */
export async function addMods(files: ReadonlyArray<{ path: string; file: File }>): Promise<string[]> {
  const found: ModFolder[] = [];
  const loose: ModFile[] = [];
  for (const { path, file } of files) {
    if (/\.zip$/i.test(path) && !path.includes('/')) found.push(...unpack(path, new Uint8Array(await file.arrayBuffer())));
    else {
      const clean = cleanPath(path);
      if (clean) loose.push(fromBlob(clean, file));
    }
  }
  if (loose.length > 0) {
    const root = loose[0]!.path.split('/')[0]!;
    const inOne = loose.every((f) => f.path.startsWith(`${root}/`));
    found.push(...splitMods(inOne ? root : 'my-mod', inOne ? loose.map((f) => ({ ...f, path: f.path.slice(root.length + 1) })) : loose));
  }
  if (found.length === 0) throw new Error('No mod was found there. Choose a mod\'s folder or its .zip file.');
  for (const m of found) {
    const all = await Promise.all(m.files.slice(0, MAX_FILES).map(async (f): Promise<StoredFile> => ({ mod: m.name, path: f.path, data: new Blob([(await f.read()) as BlobPart]) })));
    await removeStoredMod(m.name);
    await store('readwrite', (s) => { for (const f of all) s.files.put(f, `${f.mod}/${f.path}`); });
  }
  return found.map((m) => m.name);
}

export async function removeStoredMod(name: string): Promise<void> {
  await store('readwrite', (s) => { s.files.delete(IDBKeyRange.bound(`${name}/`, `${name}/\uffff`)); });
}
