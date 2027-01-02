import type { ProvenanceEntry } from './aircraft';
import type { WarheadSpec } from './combat/damage';
import type { NavalGunMountSpec } from './combat/navalGuns';
import type { LauncherSpec, WeaponSpec } from './weapons';

// Every weapon and gun in the game by id, for the simulation to look up. Filled by src/data/armoury.ts and src/data/weapons.ts from content/,
// and by mods. The simulation never names a weapon: it asks for the one an aircraft, unit or setting names in its own file.

/** A kind of gun (content/guns/<id>/gun.json): one file each, as in Strike Fighters 2, whoever carries it. */
export interface GunType {
  schemaVersion: 1;
  id: string;
  name: string;
  caliberMm: number;
  /** Fitted in an aircraft: one trigger step fires `roundsPerBurst` rounds every `stepS` seconds. */
  aircraft?: { muzzleMs: number; stepS: number; roundsPerBurst: number; damage: number; dispersionRad: number; muzzleSideM: number };
  /** On a ship or a vehicle, firing at aircraft. */
  antiAir?: Omit<NavalGunMountSpec, 'weapon' | 'caliberMm' | 'mounts' | 'shell'>;
  /** What one burst does to a vehicle it strikes, as a share of its strength. */
  ground?: { armour: number; soft: number };
  /** What a proximity-fuzed shell bursts with. */
  shell?: WarheadSpec;
  provenance: ProvenanceEntry[];
}

const weapons = new Map<string, WeaponSpec>();
const guns = new Map<string, GunType>();
const launchers = new Map<string, LauncherSpec>();

/** Which weapons the game reaches for when nobody says (content/weapons/standard-loads.json). Every entry is a weapon id. */
export interface StandardLoads {
  sides: Record<'nato' | 'soviet', { heat: string; radar: string; bomb: string }>;
  /** What a wingman carries when nobody says. */
  wingman: Record<'fighter' | 'attack', Array<{ weapon: string; count: number }>>;
  /** What the computer's radar hunters fire. */
  antiRadiation: string;
  /** What the squadron's other crews need for each standing order. */
  squadronOrders: Record<string, { weapon: string; count: number }>;
  sensorCheck: string;
}
let loads: StandardLoads | null = null;
export const setStandardLoads = (l: StandardLoads): void => void (loads = l);
export function standardLoads(): StandardLoads {
  if (!loads) throw new Error('content/weapons/standard-loads.json has not been read.');
  return loads;
}

export const registerWeapon = (w: WeaponSpec): void => void weapons.set(w.id, w);
export const unregisterWeapon = (id: string): void => void weapons.delete(id);
export const registeredWeapon = (id: string | null | undefined): WeaponSpec | undefined => (id ? weapons.get(id) : undefined);
export const allRegisteredWeapons = (): Iterable<WeaponSpec> => weapons.values();

export const registerGunType = (g: GunType): void => void guns.set(g.id, g);
export const unregisterGunType = (id: string): void => void guns.delete(id);
export const registeredGunType = (id: string | null | undefined): GunType | undefined => (id ? guns.get(id) : undefined);

/** Kept lightest first: a rack is used when no lighter one will do. */
export function registerLauncher(l: LauncherSpec): void {
  launchers.set(l.id, l);
  const sorted = [...launchers.values()].sort((a, b) => a.massKg - b.massKg);
  launchers.clear();
  for (const x of sorted) launchers.set(x.id, x);
}
export const unregisterLauncher = (id: string): void => void launchers.delete(id);
export const allRegisteredLaunchers = (): Iterable<LauncherSpec> => launchers.values();

export interface SupplyPool {
  id: string;
  label: string;
  order: number;
  start: number;
  warStock: number;
  airlift: { cap: number; add: number };
  lowAt?: number;
  /** The weapon whose file gives the figures. */
  weapon: WeaponSpec;
}

/** Every weapon stock a squadron keeps, in list order. */
export function supplyPools(): SupplyPool[] {
  const out: SupplyPool[] = [];
  for (const w of weapons.values()) {
    const s = w.supply;
    if (!s || s.start === undefined) continue;
    out.push({ id: s.pool, label: s.label ?? w.name, order: s.order ?? 99, start: s.start, warStock: s.warStock ?? s.start, airlift: s.airlift ?? { cap: s.start, add: 0 }, ...(s.lowAt !== undefined ? { lowAt: s.lowAt } : {}), weapon: w });
  }
  return out.sort((a, b) => a.order - b.order);
}
