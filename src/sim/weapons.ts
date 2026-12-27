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
  guidance?: {
    law: 'pn' | 'bang-bang';
    navGain: number;
    maxFlightS: number;
    minSpeedMs?: number;
    reliability?: number;
    maxTargetG?: number;
    tauS?: number;
    apn?: boolean;
    loft?: { minRangeM: number; apexAngleDeg: number; diveRangeM: number };
  };
  warhead?: { type: 'blast-frag' | 'continuous-rod' | 'expanding-rod' | 'blast'; totalMassKg: number; explosiveKgTnt: number; fragments: { count: number; massG: number; speedMs: number }; sprayHalfAngleDeg?: number; submunitions?: number };
  fuze?: { type: 'proximity-ir' | 'proximity-rf' | 'impact' | 'impact-delay'; armingS: number; proximityM?: number; delayS?: number };
  /** A dispenser for runways, let go module by module in one low pass: what one module holds. */
  runwayDispenser?: { bomblets: number; bombletKg: number; mines: number };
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
  /** Optional F-111-style BRU-3/A Multiple Ejection Rack (MER) max store count on this pylon (up to 6). */
  merMaxCount?: number;
  /** Optional total structural weight rating (kg) when carrying a multi-store MER/TER rack. */
  merMaxKg?: number;
}

/** One station assignment inside a LoadoutSpec (optional `count` > 1 mounts an F-111-style TER/MER rack). */
export interface LoadoutStoreEntry {
  station: string;
  weapon: string;
  count?: number;
}

/** A named set of stores, as chosen on the quick-start screen or briefing hangar. */
export interface LoadoutSpec {
  id: string;
  name: string;
  blurb: string;
  /** station id -> weapon id (plus optional MER/TER count). */
  stores: LoadoutStoreEntry[];
  /** Not yet flyable: the build that brings it (shown greyed on the screen until then). */
  comingIn?: string;
}

/** One store actually on the aircraft (a 6-store MER expands into 6 individually fireable CarriedStore entries). */
export interface CarriedStore {
  station: StationSpec;
  weapon: WeaponSpec;
  /** Parent pylon ID when mounted on a multi-store MER/TER rack. */
  rackGroupId?: string;
  /** 0-based slot index within the MER/TER rack (slot 0 carries the rack beam & pylon). */
  rackIndex?: number;
  /** Total initial slots on this MER/TER rack (2, 3, 4, or 6). */
  rackSize?: number;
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
  /** Drag-area-weighted position sum [0, sum(dA * y), sum(dA * z)] (m3) for asymmetric drag yaw & belly pitch moments. */
  dragMomentM3?: { x: number; y: number; z: number };
  /** Extra X-band radar cross section from external stores and pylons, square metres. */
  rcsM2: number;
  /** The stores, for drawing and for the HUD. */
  stores: CarriedStore[];
}

export const NO_STORES: StoresEffect = {
  massKg: 0,
  momentKgM: { x: 0, y: 0, z: 0 },
  inertia: { ixx: 0, iyy: 0, izz: 0, ixz: 0 },
  dragAreaM2: 0,
  dragMomentM3: { x: 0, y: 0, z: 0 },
  rcsM2: 0,
  stores: [],
};

/**
 * External store drag rises sharply through the transonic & supersonic regimes because external underwing
 * ordnance breaks the fuselage/wing area-rule cross-section distribution (Hoerner / DATCOM wave-drag rise).
 * Internal bomb-bay weapons carry ZERO drag penalty while the doors are shut.
 */
export const STORE_DRAG_MACH: Table = [
  [0, 1.0],
  [0.78, 1.0],
  [0.92, 1.65],
  [1.08, 2.75],
  [1.35, 2.45],
  [1.80, 2.15],
  [2.50, 1.90],
];

export const storeDragFactor = (mach: number): number => lookup(STORE_DRAG_MACH, mach);

/**
 * Station aerodynamic installation / mutual wing-store interference multiplier:
 *  - bay: 0 while doors are shut (internal carriage has zero aerodynamic drag penalty)
 *  - wingtip: 1.00 (clean wingtip rail acts as a mild endplate)
 *  - cheek: 1.15 (semi-conformal fuselage pod boundary-layer interference)
 *  - pylon: 1.35 (swept-wing + pylon + sway-brace + store mutual interference drag)
 */
export const STATION_DRAG_INTERFERENCE: Record<StationKind, number> = {
  bay: 0,
  wingtip: 1.0,
  cheek: 1.15,
  pylon: 1.35,
};

/** Rough radar cross section of a fitted pylon, X band, square metres (estimated). */
const PYLON_RCS_M2 = 0.3;
/** F-111 BRU-3/A Multiple Ejection Rack (MER) beam mass (kg) and low-Mach parasitic drag area (m2). */
export const MER_BEAM_MASS_KG = 100;
export const MER_BEAM_DRAG_M2 = 0.055;
/** Tandem/clustered wake shielding multiplier for additional stores (slots 1..5) on a MER/TER rack. */
const MER_EXTRA_STORE_DRAG_SCALE = 0.78;

export class LoadoutError extends Error {}

/**
 * Maximum physically legal store count on `station` for `weapon` using an F-111-style BRU-3/A MER / TER.
 * Returns 1 for non-MER stations, pods, wingtips, bays, and oversized 4 m anti-ship missiles (Sea Eagle).
 */
export function maxRackCountFor(station: StationSpec, weapon: WeaponSpec): number {
  if (station.kind !== 'pylon') return 1;
  const cap = station.merMaxCount ?? 1;
  if (cap <= 1) return 1;
  if (!weapon.carriage.stations.includes('pylon')) return 1;
  // Never multi-rack targeting/ECM pods, wingtip/AAM rails, or giant 4+ metre Sea Eagle anti-ship missiles
  if (weapon.class === 'pod' || weapon.class === 'ashm' || weapon.class === 'aam-ir' || weapon.class === 'aam-sarh') return 1;
  const maxTotalKg = station.merMaxKg ?? station.maxKg;
  const unitKg = weapon.physical.massKg + (weapon.carriage.launcherMassKg > 0 ? Math.round(weapon.carriage.launcherMassKg * 0.5) : 0);
  const byMass = Math.floor(Math.max(0, maxTotalKg - MER_BEAM_MASS_KG) / Math.max(1, unitKg));
  // Compact stores (<= 300 kg, e.g. AGM-65D Maverick, BL755, ALARM) fit up to 6 on a BRU-3/A MER;
  // heavy 1000 lb bombs / LGBs fit up to 3 on a TER (or 4 on heavy inner pylons)
  const bySize = weapon.physical.massKg <= 300 && weapon.physical.lengthM <= 3.1 ? 6 : 3;
  return Math.max(1, Math.min(cap, bySize, byMass));
}

/** Valid MER/TER rack count choices for UI selectors (e.g. [1, 2, 3, 6] for 6-slot Mavericks, [1, 2, 3] for 1000 lb bombs). */
export function allowedRackCountsFor(station: StationSpec, weapon: WeaponSpec): number[] {
  const maxN = maxRackCountFor(station, weapon);
  if (maxN <= 1) return [1];
  const presets = [1, 2, 3, 4, 6].filter((n) => n <= maxN);
  if (!presets.includes(maxN)) presets.push(maxN);
  return presets;
}

/** Physical [forward, right, down] local metre offsets around a pylon center for an F-111 BRU-3/A MER / TER.
 *  Cantilevered forward beneath the wing leading edge so heavy 4×/6× racks keep ground CG well ahead of the main gear
 *  and leave the trailing-edge blown flaps unobstructed (just like an F-111 BRU-3/A installation). */
function merSlotOffsets(count: number): Vec3Tuple[] {
  if (count === 2) {
    return [
      [0.35, -0.34, 0.12],
      [0.35, 0.34, 0.12],
    ];
  }
  if (count === 3) {
    // Classic TER inverted-Y cluster (left shoulder, bottom center, right shoulder), shifted forward onto the main spar
    return [
      [0.35, -0.38, 0.10],
      [0.35, 0, 0.46],
      [0.35, 0.38, 0.10],
    ];
  }
  if (count === 4) {
    return [
      [1.97, -0.36, 0.12],
      [1.97, 0.36, 0.12],
      [-0.47, -0.36, 0.12],
      [-0.47, 0.36, 0.12],
    ];
  }
  // 5 or 6: forward-cantilevered F-111 BRU-3/A tandem 2×3 Multiple Ejection Rack (+0.85 m forward bias, 2.60 m row spacing)
  const six: Vec3Tuple[] = [
    [2.15, -0.38, 0.10],
    [2.15, 0, 0.46],
    [2.15, 0.38, 0.10],
    [-0.45, -0.38, 0.10],
    [-0.45, 0, 0.46],
    [-0.45, 0.38, 0.10],
  ];
  return six.slice(0, count);
}

/** Turn a loadout into the stores it puts on which stations, expanding F-111 MER/TER multi-rack entries cleanly. */
export function resolveLoadout(loadout: LoadoutSpec, stations: StationSpec[], weapons: ReadonlyMap<string, WeaponSpec>): CarriedStore[] {
  const out: CarriedStore[] = [];
  const used = new Set<string>();
  for (const { station, weapon, count: rawCount } of loadout.stores) {
    const st = stations.find((s) => s.id === station);
    if (!st) throw new LoadoutError(`Loadout "${loadout.id}" uses a station "${station}" the aircraft does not have.`);
    if (used.has(station)) throw new LoadoutError(`Loadout "${loadout.id}" puts two stores on station "${station}".`);
    used.add(station);
    const w = weapons.get(weapon);
    if (!w) throw new LoadoutError(`Loadout "${loadout.id}" uses a weapon "${weapon}" that has no data file.`);
    if (!w.carriage.stations.includes(st.kind)) throw new LoadoutError(`Loadout "${loadout.id}": a ${w.name} cannot go on a ${st.kind} station ("${station}").`);
    const count = rawCount ?? 1;
    if (count <= 1) {
      if (w.physical.massKg > st.maxKg) throw new LoadoutError(`Loadout "${loadout.id}": a ${w.name} (${w.physical.massKg} kg) is too heavy for station "${station}" (${st.maxKg} kg).`);
      out.push({ station: st, weapon: w });
    } else {
      const maxN = maxRackCountFor(st, w);
      if (count > maxN) {
        throw new LoadoutError(`Loadout "${loadout.id}": ${count}× ${w.name} exceeds MER/TER capacity (${maxN}×) on station "${station}".`);
      }
      const offsets = merSlotOffsets(count);
      const isMer = count >= 4;
      const beamMass = isMer ? MER_BEAM_MASS_KG : Math.round(MER_BEAM_MASS_KG * 0.65);
      const beamDrag = isMer ? MER_BEAM_DRAG_M2 : MER_BEAM_DRAG_M2 * 0.68;
      for (let i = 0; i < count; i++) {
        const off = offsets[i]!;
        const slotStation: StationSpec = {
          ...st,
          id: `${st.id}#${i + 1}`,
          name: `${st.name} (${isMer ? 'MER' : 'TER'} #${i + 1})`,
          posM: [st.posM[0] + off[0], st.posM[1] + off[1], st.posM[2] + off[2]],
          // Only slot 0 owns the wing pylon + MER/TER rack beam mass/drag so they are counted once and retained when empty
          pylonMassKg: i === 0 ? st.pylonMassKg + beamMass : 0,
          pylonDragAreaM2: i === 0 ? st.pylonDragAreaM2 + beamDrag : 0,
        };
        out.push({
          station: slotStation,
          weapon: w,
          rackGroupId: st.id,
          rackIndex: i,
          rackSize: count,
        });
      }
    }
  }
  return out;
}

/** Drag area of the open bomb-bay doors and the cavity behind them at full travel (m2, estimated). */
export const BAY_DOOR_DRAG_M2 = 0.9;

/**
 * Add up what the stores do to the aircraft.
 * - `bayDoors` (0 shut, 1 open): when shut, internal bay stores add **zero** drag and **zero** RCS; when open,
 *   the open bay cavity and exposed stores add temporary release-window drag.
 * - External stations (`pylon`, `cheek`, `wingtip`) apply realistic aerodynamic installation/interference drag
 *   (`STATION_DRAG_INTERFERENCE`).
 * - Optional `fittedStations`: external pylons/cheek mounts installed for the sortie still contribute their
 *   empty pylon mass, residual pylon drag, and RCS even after their ordnance has been fired or dropped.
 */
export function storesEffect(
  stores: CarriedStore[],
  bayDoors = 0,
  fittedStations?: ReadonlyArray<StationSpec>,
): StoresEffect {
  const e: StoresEffect = {
    massKg: 0,
    momentKgM: { x: 0, y: 0, z: 0 },
    inertia: { ixx: 0, iyy: 0, izz: 0, ixz: 0 },
    dragAreaM2: 0,
    dragMomentM3: { x: 0, y: 0, z: 0 },
    rcsM2: 0,
    stores,
  };
  const occupiedIds = new Set<string>();
  const addMassAt = (m: number, posM: Vec3Tuple): void => {
    if (m <= 0) return;
    const [x, y, z] = posM;
    e.massKg += m;
    e.momentKgM.x += m * x;
    e.momentKgM.y += m * y;
    e.momentKgM.z += m * z;
    e.inertia.ixx += m * (y * y + z * z);
    e.inertia.iyy += m * (x * x + z * z);
    e.inertia.izz += m * (x * x + y * y);
    e.inertia.ixz += m * x * z;
  };
  const addDragAt = (dArea: number, posM: Vec3Tuple): void => {
    if (dArea <= 0) return;
    e.dragAreaM2 += dArea;
    e.dragMomentM3!.y += dArea * posM[1];
    e.dragMomentM3!.z += dArea * posM[2];
  };

  for (const c of stores) {
    const { station, weapon } = c;
    occupiedIds.add(station.id);
    const launcherKg = (c.rackSize && c.rackSize > 1) ? weapon.carriage.launcherMassKg * 0.5 : weapon.carriage.launcherMassKg;
    const m = weapon.physical.massKg + launcherKg + station.pylonMassKg;
    addMassAt(m, station.posM);
    if (station.kind !== 'bay') {
      const kInt = STATION_DRAG_INTERFERENCE[station.kind];
      // Tandem/clustered MER stores after slot 0 experience partial wake shielding (0.78×) instead of raw isolated drag
      const clusterScale = (c.rackIndex ?? 0) > 0 ? MER_EXTRA_STORE_DRAG_SCALE : 1.0;
      const storeDrag = (weapon.physical.carriageDragAreaM2 + weapon.carriage.launcherDragAreaM2 * 0.5) * clusterScale;
      const rawSingleDrag = (c.rackSize && c.rackSize > 1) ? storeDrag : (weapon.physical.carriageDragAreaM2 + weapon.carriage.launcherDragAreaM2);
      addDragAt((rawSingleDrag + station.pylonDragAreaM2) * kInt, station.posM);
      e.rcsM2 += weapon.physical.rcsM2 * clusterScale + (station.pylonMassKg > 0 ? PYLON_RCS_M2 : 0);
    } else if (bayDoors > 0) {
      e.dragAreaM2 += (weapon.physical.carriageDragAreaM2 + weapon.carriage.launcherDragAreaM2) * bayDoors;
    }
  }

  // Residual empty-pylon drag, mass & RCS for external pylons/cheek mounts whose weapons have already been expended
  if (fittedStations) {
    for (const st of fittedStations) {
      if (st.kind === 'bay' || occupiedIds.has(st.id)) continue;
      addMassAt(st.pylonMassKg, st.posM);
      if (st.pylonDragAreaM2 > 0) {
        addDragAt(st.pylonDragAreaM2 * STATION_DRAG_INTERFERENCE[st.kind], st.posM);
      }
      if (st.pylonMassKg > 0) e.rcsM2 += PYLON_RCS_M2;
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
      merBeam: Boolean(c.rackSize && c.rackSize > 1 && (c.rackIndex ?? 0) === 0),
      merRackSize: c.rackSize && c.rackSize > 1 && (c.rackIndex ?? 0) === 0 ? c.rackSize : undefined,
      suppressPylon: Boolean(c.rackSize && c.rackSize > 1 && (c.rackIndex ?? 0) > 0),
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
