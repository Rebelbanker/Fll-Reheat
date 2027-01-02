import standardLoads from '../../content/weapons/standard-loads.json';
import type { WeaponSpec } from '../sim/weapons';
import { registerWeapon, setStandardLoads, unregisterWeapon, type StandardLoads } from '../sim/weaponRegistry';
import { armoury } from './armoury';
import { parseWeapon } from './weaponLoader';

// Every weapon file in content/weapons/, checked once. One folder per weapon, as SF2 does it, so adding a weapon is adding a folder.

const files = import.meta.glob('../../content/weapons/*/weapon.json', { eager: true, import: 'default' }) as Record<string, unknown>;

const ownModels = import.meta.glob('../../content/weapons/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const modModels = new Map<string, string>();

/** The addresses of all weapon models, by weapon id. */
export function weaponModelUrls(): Map<string, string> {
  const out = new Map(modModels);
  for (const w of weaponLibrary().values()) {
    const url = w.looks?.model && ownModels[`../../content/weapons/${w.id}/${w.looks.model}`];
    if (url) out.set(w.id, url);
  }
  return out;
}

let library: Map<string, WeaponSpec> | null = null;

/** All weapons by id. Throws a plain-English DataFileError naming the file if any is wrong. */
export function weaponLibrary(): Map<string, WeaponSpec> {
  if (library) return library;
  armoury();
  const out = new Map<string, WeaponSpec>();
  for (const [path, raw] of Object.entries(files)) {
    const folder = path.split('/').slice(-2, -1)[0]!;
    const w = parseWeapon(raw, `The weapon file content/weapons/${folder}/weapon.json`);
    if (w.id !== folder) throw new Error(`The weapon file in content/weapons/${folder}/ has the id "${w.id}"; the id must match the folder name.`);
    out.set(w.id, w);
    registerWeapon(w);
  }
  checkPools(out);
  for (const id of JSON.stringify(standardLoads).matchAll(/"(?:weapon|heat|radar|bomb|antiRadiation|sensorCheck)":"([^"]+)"/g)) {
    if (!out.has(id[1]!)) throw new Error(`content/weapons/standard-loads.json names the weapon "${id[1]}", which has no file.`);
  }
  setStandardLoads(standardLoads as StandardLoads);
  library = out;
  return out;
}

/** Each stock needs one weapon that says how many there are, and only one. */
function checkPools(all: ReadonlyMap<string, WeaponSpec>): void {
  const owners = new Map<string, string>();
  for (const w of all.values()) {
    if (w.supply?.start === undefined) continue;
    const other = owners.get(w.supply.pool);
    if (other) throw new Error(`The weapons "${other}" and "${w.id}" both give figures for the stock "${w.supply.pool}". Only one may.`);
    owners.set(w.supply.pool, w.id);
  }
  for (const w of all.values()) if (w.supply && !owners.has(w.supply.pool)) throw new Error(`The weapon "${w.id}" shares the stock "${w.supply.pool}", but no weapon gives its figures.`);
}

/** Add a mod's weapon (already checked) to the library. */
export function addModWeapon(w: WeaponSpec, modelUrl: string | null = null): void {
  if (modelUrl) modModels.set(w.id, modelUrl);
  weaponLibrary().set(w.id, w);
  registerWeapon(w);
}

export function removeModWeapon(id: string): void {
  weaponLibrary().delete(id);
  modModels.delete(id);
  unregisterWeapon(id);
}

// Ready before anything asks; a broken file is reported when the game starts and calls weaponLibrary().
try { weaponLibrary(); } catch { /* reported at startup */ }
