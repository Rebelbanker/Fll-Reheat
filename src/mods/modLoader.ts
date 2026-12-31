import type { AircraftSpec, ProvenanceEntry } from '../sim/aircraft';
import type { WeaponSpec } from '../sim/weapons';
import { LoadoutError, resolveLoadout } from '../sim/weapons';
import { AircraftDataError, composeAircraftFolder, parseAircraft } from '../data/aircraftLoader';
import { DataFileError, unlabelledFields } from '../data/dataErrors';
import { parseWeapon } from '../data/weaponLoader';
import { fitFor } from '../data/countermeasures';
import { makeFlyable } from '../data/flyable';
import { MAX_MODEL_BYTES, baseName, findFile, folderOf, readText, type ModFile, type ModFolder } from './modFiles';
import { Ini } from './sf2/ini';
import { convertSf2Aircraft } from './sf2/aircraft';

// Reads mods. Each mod is one folder:
//
//   mods/<name>/mod.json                       name, author, version, description (optional)
//   mods/<name>/aircraft/<id>/aircraft.json    an aircraft in our own format, or only what differs from one of ours ("basedOn")
//   mods/<name>/aircraft/<id>/<model>.glb      its 3D model
//   mods/<name>/weapons/<id>/weapon.json       a weapon, the same way
//   .../<Name>/<Name>.INI and <Name>_DATA.INI  a Strike Fighters 2 aircraft, wherever it is in the mod
//
// A broken aircraft or weapon is left out and explained in plain English; the rest of the mod, and the game, carry on. Nothing in a mod is
// ever run as a program.

export const MOD_FORMAT = 1;

export interface ModAircraft {
  spec: AircraftSpec;
  /** The 3D model file, if the mod brought one the game can read. */
  model: ModFile | null;
  fromSf2: boolean;
  /** The aircraft of ours, or of an earlier mod, that it started from. */
  basedOn: string | null;
}

export interface LoadedMod {
  /** The folder's name; also what the on/off switch is remembered by. */
  folder: string;
  title: string;
  author: string | null;
  version: string | null;
  description: string | null;
  readme: string | null;
  aircraft: ModAircraft[];
  weapons: WeaponSpec[];
  /** Why something was left out. */
  problems: string[];
  /** Worth knowing, but nothing is broken. */
  notes: string[];
}

export interface GameLibrary {
  aircraft: ReadonlyMap<string, AircraftSpec>;
  weapons: ReadonlyMap<string, WeaponSpec>;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** `over` laid on top of `under`: groups are merged, everything else (lists too) is replaced. */
function merge(under: unknown, over: unknown): unknown {
  if (!isObject(under) || !isObject(over)) return structuredClone(over);
  const out: Json = structuredClone(under);
  for (const [k, v] of Object.entries(over)) {
    if (UNSAFE.has(k)) continue;
    out[k] = k in out ? merge(out[k], v) : structuredClone(v);
  }
  return out;
}

async function readJson(file: ModFile): Promise<Json> {
  let v: unknown;
  try {
    v = JSON.parse((await readText(file)).replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`${file.path} is not written correctly: ${(e as Error).message}`);
  }
  if (!isObject(v)) throw new Error(`${file.path} should hold one group of fields, { ... }.`);
  return v;
}

/** A mod need not say where its numbers come from; our own files must. */
function labelRest(raw: Json, skip: readonly string[]): void {
  const given = Array.isArray(raw.provenance) ? (raw.provenance as ProvenanceEntry[]) : [];
  raw.provenance = given;
  const fields = unlabelledFields(raw, skip);
  if (fields.length > 0) raw.provenance = [...given, { fields, status: 'estimated', note: 'From a mod.' }];
}

function based<T>(raw: Json, library: ReadonlyMap<string, T>, what: string): Json {
  const from = raw.basedOn;
  if (from === undefined) return raw;
  const base = typeof from === 'string' ? library.get(from) : undefined;
  if (!base) throw new Error(`"basedOn" is "${String(from)}", but there is no ${what} called that.`);
  const { basedOn: _, ...rest } = raw;
  return merge(base, rest) as Json;
}

const words = (e: unknown): string[] => (e instanceof AircraftDataError || e instanceof DataFileError ? e.problems : [(e as Error).message]);

export const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '') || 'mod';

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null);

/** The aircraft must be able to take each of its loads, or the game would stop when the player picks one. */
function checkCarries(spec: AircraftSpec, weapons: ReadonlyMap<string, WeaponSpec>): void {
  const ready = makeFlyable(spec);
  for (const l of ready.loadouts ?? []) {
    try {
      resolveLoadout(l, ready.stations ?? [], weapons);
    } catch (e) {
      if (e instanceof LoadoutError) throw new Error(e.message);
      throw e;
    }
  }
  fitFor(spec.countermeasures, 'It');
}

export async function loadMod(folder: ModFolder, game: GameLibrary): Promise<LoadedMod> {
  const mod: LoadedMod = { folder: folder.name, title: folder.name, author: null, version: null, description: null, readme: null, aircraft: [], weapons: [], problems: [], notes: [] };
  const files = folder.files;

  const about = findFile(files, 'mod.json');
  if (about) {
    try {
      const m = await readJson(about);
      if (typeof m.format === 'number' && m.format > MOD_FORMAT) mod.notes.push('It was made for a newer version of the game, so parts of it may not work.');
      mod.title = text(m.name, 100) ?? mod.title;
      mod.author = text(m.author, 200);
      mod.version = text(typeof m.version === 'number' ? String(m.version) : m.version, 40);
      mod.description = text(m.description, 600);
    } catch (e) {
      mod.problems.push(...words(e));
    }
  }
  const readme = files.filter((f) => /read[ _-]?me.*\.(txt|md)$/i.test(baseName(f.path))).sort((a, b) => a.path.length - b.path.length)[0];
  if (readme) mod.readme = await readText(readme).then((t) => t.slice(0, 20_000), () => null);

  const weapons = new Map(game.weapons);
  const taken = new Set(game.aircraft.keys());
  const inOrder = [...files].sort((a, b) => (a.path < b.path ? -1 : 1));

  for (const f of inOrder) {
    if (!/(^|\/)weapons\/[^/]+\/weapon\.json$/i.test(f.path)) continue;
    const id = baseName(folderOf(f.path));
    try {
      const raw = { schemaVersion: 1, ...based(await readJson(f), weapons, 'weapon'), id: slug(id) };
      if (weapons.has(raw.id)) throw new Error(`There is already a weapon called "${raw.id}". Give the folder another name.`);
      labelRest(raw as Json, ['provenance', 'schemaVersion', 'id', 'name', 'class', 'sf2']);
      const w = parseWeapon(raw);
      weapons.set(w.id, w);
      mod.weapons.push(w);
    } catch (e) {
      mod.problems.push(...words(e).map((p) => `Weapon ${id}: ${p}`));
    }
  }

  for (const f of inOrder) {
    if (!/(^|\/)aircraft\/[^/]+\/aircraft\.json$/i.test(f.path)) continue;
    const dir = folderOf(f.path);
    const name = baseName(dir);
    try {
      const given = await readJson(f);
      const siblingCache = new Map<string, Json>();
      const modPaths = ['avionics.json', 'loadouts.json', 'ai.json', 'cockpit.json'];
      if (isObject(given.modules)) {
        for (const rel of Object.values(given.modules)) {
          if (typeof rel === 'string' && rel.length > 0) modPaths.push(rel);
        }
      }
      for (const rel of modPaths) {
        const parts = `${dir}/${rel}`.split('/');
        const stack: string[] = [];
        for (const p of parts) {
          if (!p || p === '.') continue;
          if (p === '..') stack.pop();
          else stack.push(p);
        }
        const resolved = stack.join('/');
        const mf = findFile(files, resolved);
        if (mf) siblingCache.set(rel, await readJson(mf));
      }
      const composed = composeAircraftFolder(given, (rel) => siblingCache.get(rel)) as Json;
      const raw = { schemaVersion: 1, ...based(composed, game.aircraft, 'aircraft'), id: slug(name) } as Json;
      if (taken.has(raw.id as string)) throw new Error(`There is already an aircraft called "${String(raw.id)}". Give the folder another name.`);
      labelRest(raw, ['provenance', 'schemaVersion', 'id', 'name', 'flyable', 'modules']);
      const spec = parseAircraft(raw);
      checkCarries(spec, weapons);
      const own = spec.visual && /\.glb$/i.test(spec.visual.model) ? findFile(files, `${dir}/${spec.visual.model}`) ?? null : null;
      const model = await usableModel(own, mod, spec.name);
      if (spec.visual && /\.glb$/i.test(spec.visual.model) && !own && !given.basedOn) mod.notes.push(`${spec.name}: its 3D model "${spec.visual.model}" is not in the mod, so a stand-in shape is shown.`);
      taken.add(spec.id);
      mod.aircraft.push({ spec, model, fromSf2: false, basedOn: typeof given.basedOn === 'string' ? given.basedOn : null });
    } catch (e) {
      mod.problems.push(...words(e).map((p) => `Aircraft ${name}: ${p}`));
    }
  }

  await loadSf2Aircraft(mod, files, inOrder, taken, weapons, game);

  if (mod.aircraft.length + mod.weapons.length + mod.problems.length === 0) {
    mod.problems.push(files.some((f) => /\.cat$/i.test(f.path))
      ? 'Its files are packed in a .CAT archive, which the game cannot open.'
      : 'No aircraft or weapons were found in it.');
  }
  return mod;
}

/** Find SF2 aircraft: a folder with an .INI of the same name that points to a data file. */
async function loadSf2Aircraft(mod: LoadedMod, files: ModFile[], inOrder: readonly ModFile[], taken: Set<string>, weapons: ReadonlyMap<string, WeaponSpec>, game: GameLibrary): Promise<void> {
  const base = [...game.aircraft.values()].find((a) => a.role?.category === 'fighter') ?? game.aircraft.values().next().value;
  if (!base) return;
  for (const f of inOrder) {
    const dir = folderOf(f.path);
    const name = baseName(dir);
    if (name === '' || baseName(f.path).toLowerCase() !== `${name.toLowerCase()}.ini`) continue;
    try {
      const main = new Ini(await readText(f));
      const ad = main.section('AircraftData');
      const dataName = ad?.text('AircraftDataFile');
      if (!ad || !dataName) continue;
      const dataFile = findFile(files, `${dir}/${dataName}`);
      if (!dataFile) throw new Error(`its data file "${dataName}" is not in the mod. It may need the original game's files.`);
      const loadoutName = ad.text('LoadoutFile') ?? `${name}_LOADOUT.INI`;
      const loadoutFile = findFile(files, `${dir}/${loadoutName}`);
      let id = slug(name);
      if (taken.has(id)) id = `sf2-${id}`;
      if (taken.has(id)) throw new Error('there is already an aircraft with this name.');
      const { spec: made, notes } = convertSf2Aircraft({
        id, main, data: new Ini(await readText(dataFile)), loadout: loadoutFile ? new Ini(await readText(loadoutFile)) : undefined,
      }, base, weapons);
      const spec = parseAircraft(made);
      checkCarries(spec, weapons);
      const lod = main.all().filter((s) => /^lod\d+$/i.test(s.name)).map((s) => s.text('Filename')).find(Boolean);
      const wanted = [lod?.replace(/\.lod$/i, '.glb'), `${name}.glb`].flatMap((n) => (n ? [`${dir}/${n}`] : []));
      const found = wanted.map((p) => findFile(files, p)).find(Boolean) ?? null;
      const model = await usableModel(found, mod, spec.name);
      if (!model) mod.notes.push(`${spec.name}: SF2 .LOD models cannot be read yet, so a stand-in shape is shown. A ${name}.glb beside its .INI would be used instead.`);
      mod.notes.push(...notes.map((n) => `${spec.name}: ${n}`));
      taken.add(id);
      mod.aircraft.push({ spec, model, fromSf2: true, basedOn: null });
    } catch (e) {
      mod.problems.push(...words(e).map((p) => `Aircraft ${name}: ${p}`));
    }
  }
}

/** Checks a .glb before three.js sees it: it must be whole, and must not ask the internet for anything. */
async function usableModel(file: ModFile | null, mod: LoadedMod, who: string): Promise<ModFile | null> {
  if (!file) return null;
  const drop = (why: string): null => { mod.notes.push(`${who}: its 3D model was left out because ${why}. A stand-in shape is shown.`); return null; };
  if (file.size > MAX_MODEL_BYTES) return drop('it is too big');
  try {
    const b = await file.read();
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 20 || v.getUint32(0, true) !== 0x46546c67 || v.getUint32(4, true) !== 2 || v.getUint32(16, true) !== 0x4e4f534a) return drop('it is not a .glb file');
    const json = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + v.getUint32(12, true)))) as { buffers?: Array<{ uri?: string }>; images?: Array<{ uri?: string }>; extensionsRequired?: string[]; meshes?: unknown[] };
    if ([...(json.buffers ?? []), ...(json.images ?? [])].some((x) => x.uri !== undefined && !/^data:/i.test(x.uri))) return drop('it points to files outside itself');
    if (!json.meshes?.length) return drop('there is nothing in it to draw');
    const packed = (json.extensionsRequired ?? []).find((x) => /draco|meshopt|basisu/i.test(x));
    if (packed) return drop(`it is packed with ${packed}, which the game cannot unpack`);
    return file;
  } catch {
    return drop('it is damaged');
  }
}

/** Read several mods in order. A mod's aircraft or weapon cannot take the name of one that came before it. */
export async function loadMods(folders: readonly ModFolder[], game: GameLibrary): Promise<LoadedMod[]> {
  const aircraft = new Map(game.aircraft);
  const weapons = new Map(game.weapons);
  const out: LoadedMod[] = [];
  for (const f of [...folders].sort((a, b) => a.name.localeCompare(b.name))) {
    let mod: LoadedMod;
    try {
      mod = await loadMod(f, { aircraft, weapons });
    } catch (e) {
      mod = { folder: f.name, title: f.name, author: null, version: null, description: null, readme: null, aircraft: [], weapons: [], problems: [`It could not be read: ${(e as Error).message}`], notes: [] };
    }
    for (const a of mod.aircraft) aircraft.set(a.spec.id, a.spec);
    for (const w of mod.weapons) weapons.set(w.id, w);
    out.push(mod);
  }
  return out;
}
