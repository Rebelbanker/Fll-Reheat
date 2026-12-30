import type { WeaponSpec } from '../sim/weapons';
import { parseWeapon } from './weaponLoader';

// Every weapon file in content/weapons/, checked once. One folder per weapon, as SF2 does it, so adding a weapon is adding a folder.

const files = import.meta.glob('../../content/weapons/*/weapon.json', { eager: true, import: 'default' }) as Record<string, unknown>;

let library: Map<string, WeaponSpec> | null = null;

/** All weapons by id. Throws a plain-English DataFileError naming the file if any is wrong. */
export function weaponLibrary(): Map<string, WeaponSpec> {
  if (library) return library;
  const out = new Map<string, WeaponSpec>();
  for (const [path, raw] of Object.entries(files)) {
    const folder = path.split('/').slice(-2, -1)[0]!;
    const w = parseWeapon(raw, `The weapon file content/weapons/${folder}/weapon.json`);
    if (w.id !== folder) throw new Error(`The weapon file in content/weapons/${folder}/ has the id "${w.id}"; the id must match the folder name.`);
    out.set(w.id, w);
  }
  library = out;
  return out;
}

/** Add a mod's weapon (already checked) to the library. */
export function addModWeapon(w: WeaponSpec): void {
  weaponLibrary().set(w.id, w);
}

export function removeModWeapon(id: string): void {
  weaponLibrary().delete(id);
}
