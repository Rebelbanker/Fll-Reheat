import type { AircraftSpec, ProvenanceEntry, StoreSpec, Vec3Tuple } from './aircraft';
import { addEmptyPylonRcs, addStoreRcs, createStoresRcsAccumulator, finalizeStoresRcsProfile } from './rcsModel';
import type { SeekerSpec } from './sensors/seeker';
import { ZERO_STORES_RCS, type StoresRcsProfile } from './signatures';
import type { Table } from './tables';
import { lookup } from './tables';
import { allRegisteredLaunchers } from './weaponRegistry';

// Weapons and the stores an aircraft carries: what each weapon is (content/weapons/<id>/weapon.json, checked by
// content/schemas/weapon.schema.json) and what a loadout does to the aircraft that carries it: weight, drag, centre of gravity, inertia and
// radar cross section. The code knows weapon classes, never a weapon by name: what one weapon does differently is in its file (ADR-138).

export type WeaponClass = 'aam-ir' | 'aam-sarh' | 'bomb' | 'bomb-retarded' | 'lgb' | 'cluster' | 'agm-tv' | 'agm-arm' | 'ashm' | 'rocket' | 'pod';
export type StationKind = 'bay' | 'pylon' | 'wingtip' | 'cheek' | 'rocket-pod';
export type WeaponSide = 'nato' | 'soviet';

/** Range (m) and angle within which a fighter pilot fires. Heat-seekers give the three quarters, radar missiles the base range. */
export interface AiShotSpec {
  rearRangeM?: number;
  frontReheatRangeM?: number;
  frontDryRangeM?: number;
  maxOffNoseDeg?: number;
  baseMaxRangeM?: number;
  minRangeM?: number;
  /** Closest shot when the reach cannot be worked out from the motor. */
  blindMinRangeM?: number;
}

/** How the computer's pilots fly an attack with it. */
export interface AiRunSpec {
  minRangeM: number;
  maxRangeM: number;
  releaseRangeM: number;
  approachAglM: number;
  approachSpeedMs: number;
  tfrApproach: boolean;
  maxOffNoseDeg: number;
  /** He stays low until this close (m). */
  popUpRangeM?: number;
  /** Bombs in one stick, and how far off to the side the sight may be (m). */
  stick?: number;
  sightCrossM?: number;
}

/** How a sea-skimming missile flies. Heights above the sea or ground, in metres. */
export interface SeaSkimSpec {
  cruiseM: number;
  floorM: number;
  terminalFloorM: number;
  terminalRangeM: number;
  /** It looks for another ship this far ahead when its own is gone. */
  reacquireM: number;
  /** A ship's close-in guns start on it here. */
  gunDefenceRangeM: number;
}

/** How a missile that homes on radars flies. */
export interface AntiRadiationSpec {
  /** When its radar goes quiet it takes another this near to it. */
  reacquireM: number;
  loftBeyondM: number;
  loftSlope: number;
  loftMaxAltM: number;
  /** Under its parachute it waits this long for the radar to come back. */
  loiterS: number;
  loiterSpeedMs: number;
  loiterSinkMs: number;
}

/** The campaign's stock of it. Weapons with the same pool share one stock; exactly one of them gives the figures. */
export interface WeaponSupplySpec {
  pool: string;
  label?: string;
  /** Place in lists. */
  order?: number;
  start?: number;
  /** For a squadron that gets no deliveries. */
  warStock?: number;
  airlift?: { cap: number; add: number };
  /** So few left counts as running short. */
  lowAt?: number;
}

/** One weapon. From `labels` on, a file may leave things out: content/weapons/class-defaults.json has the usual values for each class. */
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
    drawing: 'sidewinder' | 'bomb' | 'none';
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
  runwayDispenser?: {
    bomblets: number;
    bombletKg: number;
    mines: number;
    /** Six modules empty themselves in this time, whatever the ripple is set to. */
    sixEmptyInS: number;
    /** Bomblets are thrown out to both sides, up to this fast (m/s). */
    sideMs: number;
    /** Their parachutes want a low drop: above the first height some fail, above the second nearly all do. */
    surestBelowM: number;
    failsAboveM: number;
    /** Share that fail even from low down. */
    duds: number;
    /** How the computer's pilots fly the run: from how far out, and how low (m). */
    runFromM: number;
    runAglM: number;
  };
  pod?: { gimbal: { azDeg: number; elMinDeg: number; elMaxDeg: number }; fovDeg: { wide: number; narrow: number }; laserRangeM: number; daylightOnly: boolean; ecmDb?: number };
  labels?: {
    /** At most seven letters, for the cockpit screens. */
    tag?: string;
    /** What a crew calls it. */
    call?: string;
    /** On the head-up display, when that differs. */
    hud?: string;
    /** In lists, when the full name is too long. */
    short?: string;
    /** The code word as it leaves. */
    brevity?: string;
  };
  /** Whose aircraft can carry it. */
  side?: WeaponSide;
  /** Only for the test range. */
  testOnly?: boolean;
  supply?: WeaponSupplySpec;
  /** When the player's crew may fire or designate for it. */
  employment?: {
    minRangeM?: number;
    maxRangeM?: number;
    designateRangeM?: number;
    maxOffNoseDeg?: number;
    /** Least share of infrared light that must get through the air. */
    minIrClearness?: number;
    /** Smoke hides the target beyond this before launch, and beyond the second in flight (m). */
    smokeRangeM?: number;
    smokeHoldRangeM?: number;
  };
  profile?: { seaSkim?: SeaSkimSpec; antiRadiation?: AntiRadiationSpec };
  ai?: {
    shot?: AiShotSpec;
    run?: AiRunSpec;
    /** How well it suits each kind of target (0: never); 'other' for the rest. */
    targets?: Record<string, number>;
    minShipLengthM?: number;
  };
  /** `model`: a .glb beside the weapon file. `shape`: one of the game's own drawings (src/render/weaponModels.ts), used until there is a model file. `motor`: content/fx/missile-motors.json. */
  looks?: { model?: string; shape?: string; motor?: string; rail?: string };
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
  /** Limits beyond weight, as in Strike Fighters 2's station entries. Left out: no limit. */
  lengthLimitM?: number;
  diameterLimitM?: number;
  allowedClasses?: WeaponClass[];
  /** Whose weapons fit. */
  attachment?: WeaponSide[];
  /** Racks (content/launchers/) that fit here. Left out: any. */
  racks?: string[];
  /** Most stores on a rack on this pylon (up to 6). */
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
  rack?: LauncherSpec;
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
  /** Extra X-band frontal radar cross section from external stores and pylons, square metres. */
  rcsM2: number;
  /** Aspect- and band-dependent directional RCS profile for external stores, racks, and wing shadowing. */
  rcsProfile?: StoresRcsProfile;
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
  rcsProfile: ZERO_STORES_RCS,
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
  'rocket-pod': 0,
  wingtip: 1.0,
  cheek: 1.15,
  pylon: 1.35,
};

/** Rough radar cross section of a fitted pylon, X band, square metres (estimated). */
const PYLON_RCS_M2 = 0.3;
/** Tandem/clustered wake shielding multiplier for additional stores (slots 1..5) on a MER/TER rack. */
const MER_EXTRA_STORE_DRAG_SCALE = 0.78;

export class LoadoutError extends Error {}

/** A rack that holds several stores on one pylon (content/launchers/<id>/launcher.json). */
export interface LauncherSpec {
  schemaVersion: 1;
  id: string;
  name: string;
  /** In station names: "TER". */
  label: string;
  kind: 'rack';
  massKg: number;
  dragAreaM2: number;
  /** For each number of stores, where each hangs: [forward, right, down] metres from the pylon's own place. */
  slotsM: Record<string, Vec3Tuple[]>;
  /** Length of the drawn beam for each number of stores. */
  beamLengthM?: Record<string, number>;
  maxStoreKg?: number;
  maxStoreLengthM?: number;
  allowedClasses: WeaponClass[];
  /** A mod's rack: it hangs only on stations whose "racks" name it, so that a mod never changes the loads of other aircraft. */
  onlyWhereNamed?: boolean;
  looks?: { model?: string };
  provenance: ProvenanceEntry[];
}

/** Can this weapon hang on this station at all? */
export function stationAccepts(st: StationSpec, w: WeaponSpec): boolean {
  return w.carriage.stations.includes(st.kind)
    && w.physical.massKg <= st.maxKg
    && w.physical.lengthM <= (st.lengthLimitM ?? Infinity)
    && w.physical.diameterM <= (st.diameterLimitM ?? Infinity)
    && (!st.allowedClasses || st.allowedClasses.includes(w.class))
    && (!st.attachment || !w.side || st.attachment.includes(w.side));
}

/** The rack for `count` of this weapon on this station, or null. */
export function rackFor(station: StationSpec, weapon: WeaponSpec, count: number): LauncherSpec | null {
  if (station.kind !== 'pylon' || count > (station.merMaxCount ?? 1) || !weapon.carriage.stations.includes('pylon')) return null;
  const unitKg = weapon.physical.massKg + Math.round(weapon.carriage.launcherMassKg * 0.5);
  for (const r of allRegisteredLaunchers()) {
    if (!r.slotsM[count] || (station.racks ? !station.racks.includes(r.id) : r.onlyWhereNamed) || !r.allowedClasses.includes(weapon.class)) continue;
    if (weapon.physical.massKg > (r.maxStoreKg ?? Infinity) || weapon.physical.lengthM > (r.maxStoreLengthM ?? Infinity)) continue;
    if (r.massKg + count * unitKg <= (station.merMaxKg ?? station.maxKg)) return r;
  }
  return null;
}

/** Most of this weapon that one station can hold, on the racks there are. */
export function maxRackCountFor(station: StationSpec, weapon: WeaponSpec): number {
  return rackCountUpTo(station, weapon, Infinity);
}

/** Valid MER/TER rack count choices for UI selectors (e.g. [1, 2, 3, 6] for 6-slot Mavericks, [1, 2, 3] for 1000 lb bombs). */
export function allowedRackCountsFor(station: StationSpec, weapon: WeaponSpec): number[] {
  const maxN = maxRackCountFor(station, weapon);
  if (maxN <= 1) return [1];
  const presets = [1, 2, 3, 4, 6].filter((n) => n <= maxN);
  if (!presets.includes(maxN)) presets.push(maxN);
  return presets.filter((n) => n === 1 || rackFor(station, weapon, n));
}

/** The most of this weapon, up to `wanted`, that some rack holds here: a rack for four may have no places for three. */
export function rackCountUpTo(station: StationSpec, weapon: WeaponSpec, wanted: number): number {
  for (let n = Math.min(wanted, station.merMaxCount ?? 1); n > 1; n--) if (rackFor(station, weapon, n)) return n;
  return 1;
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
      if (!stationAccepts(st, w)) throw new LoadoutError(`Loadout "${loadout.id}": a ${w.name} does not fit station "${station}" (its length, diameter, class or attachment).`);
      out.push({ station: st, weapon: w });
    } else {
      const rack = rackFor(st, w, count);
      if (!rack) {
        throw new LoadoutError(`Loadout "${loadout.id}": ${count}× ${w.name} exceeds the rack's capacity (${maxRackCountFor(st, w)}×) on station "${station}".`);
      }
      const offsets = rack.slotsM[count]!;
      for (let i = 0; i < count; i++) {
        const off = offsets[i]!;
        const slotStation: StationSpec = {
          ...st,
          id: `${st.id}#${i + 1}`,
          name: `${st.name} (${rack.label} #${i + 1})`,
          posM: [st.posM[0] + off[0], st.posM[1] + off[1], st.posM[2] + off[2]],
          // Only slot 0 owns the wing pylon + MER/TER rack beam mass/drag so they are counted once and retained when empty
          pylonMassKg: i === 0 ? st.pylonMassKg + rack.massKg : 0,
          pylonDragAreaM2: i === 0 ? st.pylonDragAreaM2 + rack.dragAreaM2 : 0,
        };
        out.push({
          station: slotStation,
          weapon: w,
          rackGroupId: st.id,
          rackIndex: i,
          rackSize: count,
          rack,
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
    rcsProfile: ZERO_STORES_RCS,
    stores,
  };
  const rcsAcc = createStoresRcsAccumulator();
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
      addStoreRcs(rcsAcc, weapon, station, c.rackSize ?? 1, c.rackIndex ?? 0);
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
      addEmptyPylonRcs(rcsAcc, st);
    }
  }

  e.rcsProfile = finalizeStoresRcsProfile(rcsAcc);
  e.rcsM2 = e.rcsProfile.frontalM2;
  if (bayDoors > 0) e.dragAreaM2 += BAY_DOOR_DRAG_M2 * bayDoors;
  return e;
}

/** Offset of the centre of gravity caused by the stores (metres, body axes), given the aircraft's total mass. */
export function cgOffset(e: StoresEffect, totalMassKg: number): { x: number; y: number; z: number } {
  const m = Math.max(totalMassKg, 1);
  return { x: e.momentKgM.x / m, y: e.momentKgM.y / m, z: e.momentKgM.z / m };
}

/** The rack's beam and pylon as drawn with its first store. */
function rackShape(c: CarriedStore): StoreSpec['rack'] {
  const slots = c.rackIndex === 0 ? c.rack?.slotsM[c.rackSize ?? 0] : undefined;
  if (!slots) return undefined;
  const length = Math.abs(slots[0]![0] - slots[slots.length - 1]![0]);
  return { sideM: -slots[0]![1], forwardM: slots[0]![0], rowGapM: length, beamLengthM: c.rack!.beamLengthM?.[slots.length] ?? length + 1.25 };
}

/** Which rack a store hangs on and where: [forward, right, down] from the station, and the middle of the rack's rows. */
function rackSlot(c: CarriedStore): StoreSpec['slot'] {
  const slots = c.rack?.slotsM[c.rackSize ?? 0];
  const at = slots?.[c.rackIndex ?? 0];
  if (!slots || !at) return undefined;
  return { rackId: c.rack!.id, atM: at, midM: (Math.min(...slots.map((s) => s[0])) + Math.max(...slots.map((s) => s[0]))) / 2 };
}

/** The stores that can be drawn, as the renderer wants them. */
export function storesToDraw(stores: CarriedStore[]): StoreSpec[] {
  return stores
    .filter((c) => c.weapon.physical.drawing !== 'none' || c.weapon.looks?.shape || c.weapon.looks?.model)
    .map((c) => ({
      name: `${c.station.name} ${c.weapon.name}`,
      weaponId: c.weapon.id,
      shape: c.weapon.looks?.shape,
      type: c.weapon.physical.drawing === 'bomb' || c.weapon.physical.drawing === 'none' ? 'bomb' : 'sidewinder',
      mountM: c.station.posM,
      station: c.station.id,
      inBay: c.station.kind === 'bay',
      lengthM: c.weapon.physical.lengthM,
      diameterM: c.weapon.physical.diameterM,
      retarded: c.weapon.class === 'bomb-retarded',
      rack: rackShape(c),
      slot: rackSlot(c),
      rail: c.weapon.looks?.rail,
      suppressPylon: Boolean(c.rackSize && c.rackSize > 1 && (c.rackIndex ?? 0) > 0),
    }));
}

/** At most seven letters for the cockpit screens. */
export const weaponTag = (w: WeaponSpec): string => w.labels?.tag ?? w.name.slice(0, 7).toUpperCase();
/** What a crew calls it. */
export const weaponCall = (w: WeaponSpec): string => w.labels?.call ?? w.name;
/** On the head-up display. */
export const hudName = (w: WeaponSpec): string => w.labels?.hud ?? weaponTag(w).toUpperCase();
export const weaponShortName = (w: WeaponSpec): string => w.labels?.short ?? weaponCall(w);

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
