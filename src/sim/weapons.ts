import type { AircraftSpec, ProvenanceEntry, StoreSpec, Vec3Tuple } from './aircraft';
import type { SeekerSpec } from './sensors/seeker';
import type { Table } from './tables';
import { lookup } from './tables';

// Weapons and the stores an aircraft carries: what each weapon is (content/weapons/<id>/weapon.json, checked by
// content/schemas/weapon.schema.json) and what a loadout does to the aircraft that carries it: weight, drag, centre of gravity, inertia and
// radar cross section. Plan: claude/WEAPONS-PLAN.md sections 5 and 7. Flying weapons (motors, guidance, fuzes, warheads) come in later builds;
// their numbers are already in the files so the data has one home.

export type WeaponClass = 'aam-ir' | 'aam-sarh' | 'bomb' | 'bomb-retarded' | 'lgb' | 'cluster' | 'agm-tv' | 'agm-arm' | 'ashm' | 'pod';
export type StationKind = 'bay' | 'pylon' | 'wingtip' | 'cheek';

export interface WeaponSpec {
  schemaVersion: 1;
  id: string;
  name: string;
  class: WeaponClass;
  /** Year it entered service (for later period filters). */
  inServiceYear: number;
  physical: {
    massKg: number;
    lengthM: number;
    diameterM: number;
    spanM: number;
    /** Drag of the store hanging in the airflow (drag coefficient times frontal area, interference included), square metres. */
    carriageDragAreaM2: number;
    /** Average radar cross section of the store on the aircraft, X band, square metres. */
    rcsM2: number;
    /** Which 3D model draws it ('none' until a model exists). */
    drawing: 'aim-9l' | 'bomb' | 'none';
  };
  carriage: {
    stations: StationKind[];
    /** Rail or rack that comes with it on the station. */
    launcherMassKg: number;
    launcherDragAreaM2: number;
  };
  seeker?: SeekerSpec;
  motor?: { propellantKg: number; boostThrustN: number; boostTimeS: number; sustainThrustN: number; sustainTimeS: number };
  aero?: { refAreaM2: number; cdMach: Table; maxG: number; cnAlphaPerRad?: number; cnMax?: number; retardedCdMach?: Table; retardDeployS?: number; retardedRefAreaM2?: number };
  guidance?: { law: 'pn' | 'bang-bang'; navGain: number; maxFlightS: number; minSpeedMs?: number };
  warhead?: { type: 'blast-frag' | 'continuous-rod' | 'expanding-rod' | 'blast'; totalMassKg: number; explosiveKgTnt: number; fragments: { count: number; massG: number; speedMs: number }; sprayHalfAngleDeg?: number };
  fuze?: { type: 'proximity-ir' | 'proximity-rf' | 'impact' | 'impact-delay'; armingS: number; proximityM?: number; delayS?: number };
  pod?: { gimbal: { azDeg: number; elMinDeg: number; elMaxDeg: number }; fovDeg: { wide: number; narrow: number }; laserRangeM: number; daylightOnly: boolean; ecmDb?: number };
  /** The original numbers when a weapon was converted from a Strike Fighters 2 mod (kept so the conversion can be redone). */
  sf2?: Record<string, number | string>;
  provenance: ProvenanceEntry[];
}

/** A place on the airframe a store can hang. */
export interface StationSpec {
  id: string;
  name: string;
  kind: StationKind;
  /** Middle of the store: [forward, right, down] metres from the centre of gravity. */
  posM: Vec3Tuple;
  /** Heaviest single store, kg. */
  maxKg: number;
  /** A pylon that is fitted only when something hangs on it: its own weight and drag. 0 for bays and built-in rails. */
  pylonMassKg: number;
  pylonDragAreaM2: number;
}

/** A named set of stores, as chosen on the quick-start screen. */
export interface LoadoutSpec {
  id: string;
  name: string;
  blurb: string;
  /** station id -> weapon id. */
  stores: Array<{ station: string; weapon: string }>;
  /** Not yet flyable: the build that brings it (shown greyed on the screen until then). */
  comingIn?: string;
}

/** One store actually on the aircraft. */
export interface CarriedStore {
  station: StationSpec;
  weapon: WeaponSpec;
}

/** What the stores do to the aircraft, in the flight model's terms. */
export interface StoresEffect {
  /** Extra mass (stores, rails, fitted pylons), kg. */
  massKg: number;
  /** Where the extra mass sits relative to the clean centre of gravity: mass-weighted, [forward, right, down] metres. */
  momentKgM: { x: number; y: number; z: number };
  /** Point-mass inertia of the extra mass about the clean centre of gravity, kg m2 (body axes; ixz = sum of m x z). */
  inertia: { ixx: number; iyy: number; izz: number; ixz: number };
  /** Extra drag area in the airflow (bay stores add none while the doors are shut), square metres at low Mach. */
  dragAreaM2: number;
  /** Extra X-band radar cross section from external stores and pylons, square metres. */
  rcsM2: number;
  /** The stores, for drawing and for the HUD. */
  stores: CarriedStore[];
}

export const NO_STORES: StoresEffect = { massKg: 0, momentKgM: { x: 0, y: 0, z: 0 }, inertia: { ixx: 0, iyy: 0, izz: 0, ixz: 0 }, dragAreaM2: 0, rcsM2: 0, stores: [] };

/** Store drag rises through the transonic: a generic factor on the carriage drag area (estimated). */
export const STORE_DRAG_MACH: Table = [
  [0, 1],
  [0.8, 1],
  [0.95, 1.6],
  [1.1, 2.0],
  [1.5, 1.7],
  [2.5, 1.4],
];

export const storeDragFactor = (mach: number): number => lookup(STORE_DRAG_MACH, mach);

/** Rough radar cross section of a fitted pylon, X band, square metres (estimated). */
const PYLON_RCS_M2 = 0.3;

export class LoadoutError extends Error {}

/** Turn a loadout into the stores it puts on which stations, checking every store fits where it is put. */
export function resolveLoadout(loadout: LoadoutSpec, stations: StationSpec[], weapons: ReadonlyMap<string, WeaponSpec>): CarriedStore[] {
  const out: CarriedStore[] = [];
  const used = new Set<string>();
  for (const { station, weapon } of loadout.stores) {
    const st = stations.find((s) => s.id === station);
    if (!st) throw new LoadoutError(`Loadout "${loadout.id}" uses a station "${station}" the aircraft does not have.`);
    if (used.has(station)) throw new LoadoutError(`Loadout "${loadout.id}" puts two stores on station "${station}".`);
    used.add(station);
    const w = weapons.get(weapon);
    if (!w) throw new LoadoutError(`Loadout "${loadout.id}" uses a weapon "${weapon}" that has no data file.`);
    if (!w.carriage.stations.includes(st.kind)) throw new LoadoutError(`Loadout "${loadout.id}": a ${w.name} cannot go on a ${st.kind} station ("${station}").`);
    if (w.physical.massKg > st.maxKg) throw new LoadoutError(`Loadout "${loadout.id}": a ${w.name} (${w.physical.massKg} kg) is too heavy for station "${station}" (${st.maxKg} kg).`);
    out.push({ station: st, weapon: w });
  }
  return out;
}

/** Drag area of the open bomb-bay doors and the cavity behind them at full travel (m2, estimated). */
export const BAY_DOOR_DRAG_M2 = 0.9;

/**
 * Add up what the stores do to the aircraft. `bayDoors` (0 shut, 1 open) is how far the bomb-bay doors are open: shut, the bay stores add no
 * drag at all; open, the doors, the cavity and the bombs standing in the airstream all do.
 */
export function storesEffect(stores: CarriedStore[], bayDoors = 0): StoresEffect {
  const e: StoresEffect = { massKg: 0, momentKgM: { x: 0, y: 0, z: 0 }, inertia: { ixx: 0, iyy: 0, izz: 0, ixz: 0 }, dragAreaM2: 0, rcsM2: 0, stores };
  for (const { station, weapon } of stores) {
    const m = weapon.physical.massKg + weapon.carriage.launcherMassKg + station.pylonMassKg;
    const [x, y, z] = station.posM;
    e.massKg += m;
    e.momentKgM.x += m * x;
    e.momentKgM.y += m * y;
    e.momentKgM.z += m * z;
    e.inertia.ixx += m * (y * y + z * z);
    e.inertia.iyy += m * (x * x + z * z);
    e.inertia.izz += m * (x * x + y * y);
    e.inertia.ixz += m * x * z;
    if (station.kind !== 'bay') {
      e.dragAreaM2 += weapon.physical.carriageDragAreaM2 + weapon.carriage.launcherDragAreaM2 + station.pylonDragAreaM2;
      e.rcsM2 += weapon.physical.rcsM2 + (station.pylonMassKg > 0 ? PYLON_RCS_M2 : 0);
    } else if (bayDoors > 0) {
      e.dragAreaM2 += (weapon.physical.carriageDragAreaM2 + weapon.carriage.launcherDragAreaM2) * bayDoors;
    }
  }
  if (bayDoors > 0) e.dragAreaM2 += BAY_DOOR_DRAG_M2 * bayDoors;
  return e;
}

/** Offset of the centre of gravity caused by the stores (metres, body axes), given the aircraft's total mass. */
export function cgOffset(e: StoresEffect, totalMassKg: number): { x: number; y: number; z: number } {
  const m = Math.max(totalMassKg, 1);
  return { x: e.momentKgM.x / m, y: e.momentKgM.y / m, z: e.momentKgM.z / m };
}

const GLB_WEAPON_IDS = new Set(['mc-1000', 'agm-65d', 'sea-eagle', 'sky-shadow', 'tiald']);

/** The stores that have a 3D model (procedural Sidewinder/bomb or ported SF2 .glb weapon/pod), as the renderer wants them. */
export function storesToDraw(stores: CarriedStore[]): StoreSpec[] {
  return stores
    .filter((c) => c.weapon.physical.drawing === 'aim-9l' || c.weapon.physical.drawing === 'bomb' || GLB_WEAPON_IDS.has(c.weapon.id))
    .map((c) => ({
      name: `${c.station.name} ${c.weapon.name}`,
      weaponId: c.weapon.id,
      type: c.weapon.physical.drawing === 'aim-9l' ? 'aim-9l' : 'bomb',
      mountM: c.station.posM,
      inBay: c.station.kind === 'bay',
      lengthM: c.weapon.physical.lengthM,
      diameterM: c.weapon.physical.diameterM,
      retarded: c.weapon.class === 'bomb-retarded',
    }));
}

/** The loadout with this id, or the aircraft's first (default) one when the id is unknown or the loadout is not flyable yet. */
export function pickLoadout(spec: AircraftSpec, id: string | null | undefined): LoadoutSpec | null {
  const all = spec.loadouts ?? [];
  const asked = all.find((l) => l.id === id && !l.comingIn);
  return asked ?? all.find((l) => !l.comingIn) ?? null;
}

/** What a loadout id puts on the aircraft and what that does to it. */
export function loadoutEffect(spec: AircraftSpec, id: string | null | undefined, weapons: ReadonlyMap<string, WeaponSpec>): { loadout: LoadoutSpec | null; effect: StoresEffect } {
  const loadout = pickLoadout(spec, id);
  if (!loadout) return { loadout: null, effect: NO_STORES };
  return { loadout, effect: storesEffect(resolveLoadout(loadout, spec.stations ?? [], weapons)) };
}
