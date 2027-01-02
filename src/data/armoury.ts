import Ajv from 'ajv';
import { fillSamCatalog, type SamSystemSpec } from '../sim/combat/samCatalog';
import { GROUND_AAA_PROFILES, NAVAL_GUN_PROFILES, type ShipGunProfile } from '../sim/combat/navalGuns';
import { GROUND_COMBAT_PROFILES, type GroundCombatProfile } from '../sim/combat/groundWar';
import { SOVIET_VESSEL_SPECS, type SovietVesselSpec } from '../sim/combat/navalSpecs';
import { registerGunType, registeredGunType, registerLauncher, unregisterGunType, unregisterLauncher, type GunType } from '../sim/weaponRegistry';
import type { LauncherSpec } from '../sim/weapons';
import armamentRaw from '../../content/ground/armament.json';
import vesselsRaw from '../../content/ground/vessels.json';
import weaponSchema from '../../content/schemas/weapon.schema.json';
import gunSchema from '../../content/schemas/gun-type.schema.json';
import launcherSchema from '../../content/schemas/launcher.schema.json';
import samSchema from '../../content/schemas/sam.schema.json';
import armamentSchema from '../../content/schemas/armament.schema.json';
import { DataFileError, plainEnglish, unlabelledFields, type ErrorLike } from './dataErrors';

// Guns, racks, surface-to-air missiles and the arms of ships and vehicles: read from content/guns/, content/launchers/, content/sams/ and content/ground/, checked once,
// and handed to the simulation. Air-launched weapons are in weapons.ts.

const gunFiles = import.meta.glob('../../content/guns/*/gun.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const launcherFiles = import.meta.glob('../../content/launchers/*/launcher.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const samFiles = import.meta.glob('../../content/sams/*/sam.json', { eager: true, import: 'default' }) as Record<string, unknown>;

const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
ajv.addSchema(weaponSchema);
const validGun = ajv.compile(gunSchema);
const validLauncher = ajv.compile(launcherSchema);
const validSam = ajv.compile(samSchema);
const validArmament = ajv.compile(armamentSchema);

function check(valid: typeof validGun, raw: unknown, file: string): void {
  if (!valid(raw)) throw new DataFileError(file, [...new Set((valid.errors as ErrorLike[]).map(plainEnglish))]);
}

const folderOf = (path: string): string => path.split('/').slice(-2, -1)[0]!;

/** Top-level fields of a gun that need no label. */
export const GUN_SKIP = ['provenance', 'schemaVersion', 'id', 'name'] as const;

export function parseGunType(raw: unknown, file = 'This gun file'): GunType {
  check(validGun, raw, file);
  const g = raw as GunType;
  const problems: string[] = [];
  if (!g.aircraft && !g.antiAir && !g.ground) problems.push('A gun needs at least one of "aircraft", "antiAir" and "ground".');
  if (g.antiAir && g.antiAir.flakRadiusM > 0 && !g.shell) problems.push('A gun with a "flakRadiusM" needs a "shell" to burst.');
  const missing = unlabelledFields(g, GUN_SKIP);
  if (missing.length > 0) problems.push(`These fields have no "cited" or "estimated" label in "provenance": ${missing.join(', ')}.`);
  if (problems.length > 0) throw new DataFileError(file, problems);
  return g;
}

export function parseLauncher(raw: unknown, file = 'This launcher file'): LauncherSpec {
  check(validLauncher, raw, file);
  const l = raw as LauncherSpec;
  const wrong = Object.entries(l.slotsM).filter(([n, slots]) => slots.length !== Number(n)).map(([n, slots]) => `"slotsM" for ${n} stores has ${slots.length} places.`);
  if (wrong.length > 0) throw new DataFileError(file, wrong);
  return l;
}

interface SamFile extends Omit<SamSystemSpec, 'id' | 'closeIn'> {
  schemaVersion: 1;
  launcher: string;
  system: string;
  side: 'soviet' | 'nato';
  closeIn?: { sam: string; belowAglM: number };
  closeInOnly?: boolean;
  provenance: unknown[];
}

function readSams(): void {
  const all = new Map<string, SamFile>();
  for (const [path, raw] of Object.entries(samFiles)) {
    const folder = folderOf(path);
    const file = `The missile file content/sams/${folder}/sam.json`;
    check(validSam, raw, file);
    const s = raw as SamFile;
    if (s.launcher !== folder) throw new DataFileError(file, [`Its "launcher" is "${s.launcher}"; it must match the folder name.`]);
    all.set(folder, s);
  }
  const specOf = (f: SamFile): SamSystemSpec => {
    const { schemaVersion: _v, launcher, system, side: _s, closeIn, closeInOnly: _c, provenance: _p, ...rest } = f;
    const second = closeIn ? all.get(closeIn.sam) : undefined;
    if (closeIn && !second) throw new DataFileError(`The missile file content/sams/${launcher}/sam.json`, [`Its "closeIn" system "${closeIn.sam}" is not in content/sams/.`]);
    return { id: system, ...rest, ...(closeIn && second ? { closeIn: { belowAglM: closeIn.belowAglM, spec: specOf(second) } } : {}) };
  };
  const side = (which: SamFile['side']): Record<string, SamSystemSpec> =>
    Object.fromEntries([...all].filter(([, f]) => f.side === which && !f.closeInOnly).map(([id, f]) => [id, specOf(f)]));
  fillSamCatalog(side('soviet'), side('nato'));
}

function readGroundArms(): void {
  const file = 'The file content/ground/armament.json';
  check(validArmament, armamentRaw, file);
  const units = (armamentRaw as { units: Record<string, { directFire?: GroundCombatProfile; antiAir?: { shipClass: string; summary: string; batteries: Array<{ gun: string; mounts: number }> } }> }).units;
  for (const [id, u] of Object.entries(units)) {
    if (u.directFire) GROUND_COMBAT_PROFILES[id] = u.directFire;
    if (!u.antiAir) continue;
    const profile: ShipGunProfile = {
      ...u.antiAir,
      batteries: u.antiAir.batteries.map(({ gun, mounts }) => {
        const g = registeredGunType(gun);
        if (!g?.antiAir) throw new DataFileError(file, [`"${id}" has the gun "${gun}", which is not in content/guns/ or has no "antiAir" figures.`]);
        return { weapon: g.name, caliberMm: g.caliberMm, ...g.antiAir, ...(g.shell ? { shell: g.shell } : {}), mounts };
      }),
    };
    (id.startsWith('ship-') ? NAVAL_GUN_PROFILES : GROUND_AAA_PROFILES)[id] = profile;
  }
  for (const v of vesselsRaw.vessels as unknown as SovietVesselSpec[]) SOVIET_VESSEL_SPECS[v.id] = v;
}

let read = false;

/** Reads the files the first time. Throws a plain-English DataFileError naming the file if any is wrong. */
export function armoury(): void {
  if (read) return;
  for (const [path, raw] of Object.entries(gunFiles)) {
    const folder = folderOf(path);
    const file = `The gun file content/guns/${folder}/gun.json`;
    const g = parseGunType(raw, file);
    if (g.id !== folder) throw new DataFileError(file, [`Its id is "${g.id}"; it must match the folder name.`]);
    registerGunType(g);
  }
  for (const [path, raw] of Object.entries(launcherFiles)) {
    const folder = folderOf(path);
    const file = `The launcher file content/launchers/${folder}/launcher.json`;
    const l = parseLauncher(raw, file);
    if (l.id !== folder) throw new DataFileError(file, [`Its id is "${l.id}"; it must match the folder name.`]);
    registerLauncher(l);
  }
  readSams();
  readGroundArms();
  read = true;
}

export const addModGun = (g: GunType): void => { armoury(); registerGunType(g); };
export const removeModGun = (id: string): void => unregisterGunType(id);
export const addModLauncher = (l: LauncherSpec): void => { armoury(); registerLauncher(l); };
export const removeModLauncher = (id: string): void => unregisterLauncher(id);

// Ready before anything asks; a broken file is reported when the game starts and calls armoury() through weaponLibrary().
try { armoury(); } catch { /* reported at startup */ }
