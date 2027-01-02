import type { OrdnanceDepot } from '../campaign/types';
import {
  atmosphere,
  cgOffset,
  computeEngineOutput,
  dragCoefficient,
  maxRackCountFor,
  newEngine,
  rcsAt,
  resolveLoadout,
  storeDragFactor,
  storesEffect,
  ZERO_STORES_RCS,
  type AircraftSpec,
  type CarriedStore,
  type LoadoutSpec,
  type StationSpec,
  type StoresEffect,
  type WeaponSpec,
} from '../sim';

// Pure TypeScript per-station Loadout Maker physics & compatibility model (zero DOM / Three.js).
// Powers the interactive Ordnance Hangar inside the Mission Briefing Room using the exact same
// aerodynamic, mass/CG, propulsion, and store-drag equations the 6-DOF flight model flies on.

export interface StationAssignment {
  station: string;
  weapon: string;
  /** Optional F-111 BRU-3/A MER / TER multi-rack store count (default 1, up to station merMaxCount). */
  count?: number;
}

export interface DepotShortfall {
  weaponId: string;
  weaponName: string;
  needed: number;
  available: number;
}

export interface LoadoutPerformanceSummary {
  effect: StoresEffect;
  internalCount: number;
  externalCount: number;
  internalMassKg: number;
  externalMassKg: number;
  /** Always 0 while bay doors are shut! */
  internalDragM2: number;
  externalDragM2: number;
  grossWeightKg: number;
  baseFuelKg: number;
  bayAuxFuelKg: number;
  totalFuelKg: number;
  /** Lateral CG offset in metres (+right, -left). */
  cgLateralM: number;
  /** True when lateral asymmetry exceeds comfortable low-speed trim authority (|cg.y| > 0.08 m or |moment.y| > 2,200 kg·m). */
  asymmetricWarning: boolean;
  /** Clean airframe nose-on X-band RCS (m2). */
  cleanFrontalRcsM2: number;
  /** Loaded nose-on X-band RCS (m2) including external weapons/racks. */
  loadedFrontalRcsM2: number;
  /** Loaded ventral/quartering-below X-band RCS (m2) seen by SAM radars. */
  loadedVentralRcsM2: number;
  /** Loaded broadside (az ~90 deg) X-band RCS (m2). */
  loadedBeamRcsM2: number;
  /** Fourth-root detection range multiplier relative to clean nose-on RCS. */
  radarRangeFactor: number;
  /** Highest Mach sustainable on dry military power at 11,000 m, or null if subsonic only. */
  drySupercruiseMach: number | null;
  /** Highest Mach sustainable in full reheat at 11,000 m (capped by airframe machMax). */
  maxDashMach: number;
  /** Any weapons whose count exceeds current Keflavik Ordnance Depot stock. */
  depotShortfalls: DepotShortfall[];
}

const SOVIET_WEAPON_PREFIX = /^r-/;
const TEST_ONLY_WEAPONS = new Set(['aim-9-rear-test']);
const TSR2_BAY_AUX_FUEL_KG = 2200;

/** Look up remaining Keflavik Ordnance Depot stock for a weapon ID (null = reusable pod or unlimited). */
export function depotCountForWeapon(depot: OrdnanceDepot | undefined, weaponId: string): number | null {
  if (!depot) return null;
  switch (weaponId) {
    case 'sea-eagle': return depot.seaEagle;
    case 'alarm': return depot.alarm;
    case 'paveway-ii-1000': return depot.paveway;
    case 'agm-65d': return depot.maverick;
    case 'bl755': return depot.bl755;
    case 'jp233': return depot.jp233 ?? 0;
    case 'mc-1000':
    case 'mc-1000-ret': return depot.mc1000;
    case 'skyflash': return depot.skyflash;
    case 'aim-9l': return depot.aim9l;
    case 'red-top': return depot.redTop;
    default: return null; // reusable pods (TIALD, Sky Shadow, Pave Spike) are not expended
  }
}

/** Return all weapons compatible with `station` (filtering out test-only and opposite-faction missiles). */
export function compatibleWeaponsForStation(
  station: StationSpec,
  weapons: ReadonlyMap<string, WeaponSpec>,
  faction: 'nato' | 'soviet' = 'nato',
): WeaponSpec[] {
  const out: WeaponSpec[] = [];
  for (const w of weapons.values()) {
    if (TEST_ONLY_WEAPONS.has(w.id)) continue;
    const isSovietWpn = SOVIET_WEAPON_PREFIX.test(w.id);
    if (faction === 'nato' && isSovietWpn) continue;
    if (faction === 'soviet' && !isSovietWpn && w.class !== 'bomb' && w.class !== 'bomb-retarded') continue;
    if (!w.carriage.stations.includes(station.kind)) continue;
    if (w.physical.massKg > station.maxKg) continue;
    out.push(w);
  }
  const classOrder: Record<string, number> = {
    ashm: 1,
    'agm-arm': 2,
    lgb: 3,
    'agm-tv': 4,
    cluster: 5,
    'bomb-retarded': 6,
    bomb: 7,
    'aam-sarh': 8,
    'aam-ir': 9,
    pod: 10,
  };
  return out.sort((a, b) => (classOrder[a.class] ?? 99) - (classOrder[b.class] ?? 99) || a.name.localeCompare(b.name));
}

/**
 * Find the left/right symmetric partner station for `stationId` using geometry (`posM[1] ≈ -y`, same `kind`,
 * same longitudinal `x`). Works automatically on TSR-2, F-4J, Lightning F.6, and any future SF2 expansion aircraft!
 */
export function findMirrorStation(spec: AircraftSpec, stationId: string): StationSpec | null {
  const stations = spec.stations ?? [];
  const src = stations.find((s) => s.id === stationId);
  if (!src) return null;
  if (Math.abs(src.posM[1]) < 0.05) return null; // centerline station has no mirror

  let best: StationSpec | null = null;
  let bestErr = Infinity;
  for (const cand of stations) {
    if (cand.id === src.id || cand.kind !== src.kind) continue;
    // Opposite Y sign and matching X/Y magnitude
    if (cand.posM[1] * src.posM[1] >= 0) continue;
    const err = Math.abs(cand.posM[0] - src.posM[0]) + Math.abs(cand.posM[1] + src.posM[1]) * 1.5;
    if (err < 0.5 && err < bestErr) {
      bestErr = err;
      best = cand;
    }
  }
  return best;
}

/** Build a validated synthetic LoadoutSpec from a custom station assignment array. */
export function makeCustomLoadoutSpec(
  assignments: ReadonlyArray<StationAssignment>,
  id = 'custom',
  name = 'Custom Loadout',
): LoadoutSpec {
  return {
    id,
    name,
    blurb: 'Pilot-customized per-station ordnance rack.',
    stores: assignments.map((a) =>
      (a.count && a.count > 1)
        ? { station: a.station, weapon: a.weapon, count: a.count }
        : { station: a.station, weapon: a.weapon }),
  };
}

/**
 * Solve highest sustainable level-flight Mach at 11,000 m for dry military power (`reheat = 0`)
 * or full reheat (`reheat = 1`) using the aircraft's real engine and drag equations.
 */
function solveMaxMachAtCruiseAlt(
  spec: AircraftSpec,
  massKg: number,
  dragAreaM2: number,
  reheat: 0 | 1,
): number {
  const altM = 11_000;
  const air = atmosphere(altM);
  const weightN = massKg * 9.80665;
  const sWing = Math.max(10, spec.geometry.wingAreaM2);
  const eng = newEngine();
  eng.n = 1.0;
  eng.reheat = reheat;

  const maxSearchMach = Math.min(spec.limits.machMax, reheat ? spec.propulsion.machLimiter : 1.55);
  let bestMach = 0;

  for (let m = 0.65; m <= maxSearchMach + 1e-6; m += 0.02) {
    const mach = Math.min(m, maxSearchMach);
    const tas = mach * air.soundSpeed;
    const qbar = 0.5 * air.density * tas * tas;
    const cl = Math.min(1.1, weightN / Math.max(1, qbar * sWing));
    const cdAirframe = dragCoefficient(spec, mach, 0.04, cl, 0, 0, 0);
    const totalDragN = qbar * (cdAirframe * sWing + dragAreaM2 * storeDragFactor(mach));
    computeEngineOutput(spec, eng, air, mach, 0, 0);
    const totalThrustN = eng.thrustN * spec.propulsion.engineCount;
    if (totalThrustN >= totalDragN) {
      bestMach = mach;
    } else if (bestMach > 0 && mach > 0.95) {
      break;
    }
  }
  return Math.round(bestMach * 100) / 100;
}

/**
 * Evaluate complete real-time aerodynamics, weight, CG, internal vs. external drag, dry-supercruise,
 * max dash Mach, internal aux fuel tank, and Keflavik Ordnance Depot stock for any custom store list.
 */
export function evaluateLoadoutPerformance(
  spec: AircraftSpec,
  assignments: ReadonlyArray<StationAssignment>,
  weapons: ReadonlyMap<string, WeaponSpec>,
  depot?: OrdnanceDepot,
  extraCommittedStores?: ReadonlyArray<StationAssignment>,
): LoadoutPerformanceSummary {
  const stations = spec.stations ?? [];
  const sanitize = (list: ReadonlyArray<StationAssignment>): StationAssignment[] => {
    const out: StationAssignment[] = [];
    for (const a of list) {
      const st = stations.find((s) => s.id === a.station);
      const w = weapons.get(a.weapon);
      if (!st || !w || !w.carriage.stations.includes(st.kind) || w.physical.massKg > st.maxKg) continue;
      const rawCount = Math.max(1, Math.floor(a.count ?? 1));
      const maxCount = maxRackCountFor(st, w);
      const count = Math.min(rawCount, maxCount);
      out.push(count > 1 ? { station: a.station, weapon: a.weapon, count } : { station: a.station, weapon: a.weapon });
    }
    return out;
  };
  const validAssignments = sanitize(assignments);

  const carried: CarriedStore[] = resolveLoadout(makeCustomLoadoutSpec(validAssignments), stations, weapons);
  const effect = storesEffect(carried, 0);

  let internalCount = 0;
  let externalCount = 0;
  let internalMassKg = 0;
  let externalMassKg = 0;

  for (const c of carried) {
    const launcherKg = (c.rackSize && c.rackSize > 1) ? c.weapon.carriage.launcherMassKg * 0.5 : c.weapon.carriage.launcherMassKg;
    const m = c.weapon.physical.massKg + launcherKg + c.station.pylonMassKg;
    if (c.station.kind === 'bay') {
      internalCount++;
      internalMassKg += m;
    } else {
      externalCount++;
      externalMassKg += m;
    }
  }
  // Exact external drag from storesEffect (bay doors = 0 → internal bay contributes 0.00 m²,
  // and MER/TER cluster wake shielding + single-pylon rack beam drag match 6-DOF physics 1:1).
  const externalDragM2 = effect.dragAreaM2;

  const baseFuelKg = spec.mass.fuelCapacityKg;
  const hasBay = stations.some((s) => s.kind === 'bay');
  const auxCap = spec.role?.bayAuxFuelKg ?? 0;
  const bayAuxFuelKg = auxCap > 0 && hasBay && internalCount === 0 ? auxCap : 0;
  const totalFuelKg = baseFuelKg + bayAuxFuelKg;
  const grossWeightKg = Math.round(spec.mass.emptyKg + spec.mass.crewKg + totalFuelKg + effect.massKg);
  const cg = cgOffset(effect, grossWeightKg);

  // Use representative 65% mid-mission fuel weight for realistic supercruise/dash estimates
  const perfMassKg = spec.mass.emptyKg + spec.mass.crewKg + totalFuelKg * 0.65 + effect.massKg;
  const dryMax = solveMaxMachAtCruiseAlt(spec, perfMassKg, effect.dragAreaM2, 0);
  const wetMax = solveMaxMachAtCruiseAlt(spec, perfMassKg, effect.dragAreaM2, 1);

  // Check Keflavik Ordnance Depot stock shortfalls (counting both Lead #1 and Wingman #2 when committed!)
  const depotShortfalls: DepotShortfall[] = [];
  if (depot) {
    const neededByBucket = new Map<string, { weaponId: string; weaponName: string; needed: number; available: number }>();
    const extraCarried: CarriedStore[] = extraCommittedStores && extraCommittedStores.length > 0
      ? resolveLoadout(makeCustomLoadoutSpec(sanitize(extraCommittedStores)), stations, weapons)
      : [];
    for (const c of [...carried, ...extraCarried]) {
      const avail = depotCountForWeapon(depot, c.weapon.id);
      if (avail === null) continue;
      // mc-1000 and mc-1000-ret share the same 1000 lb bomb depot bucket
      const key = c.weapon.id === 'mc-1000-ret' ? 'mc-1000' : c.weapon.id;
      const prev = neededByBucket.get(key);
      if (prev) prev.needed++;
      else neededByBucket.set(key, { weaponId: c.weapon.id, weaponName: c.weapon.name, needed: 1, available: avail });
    }
    for (const entry of neededByBucket.values()) {
      if (entry.needed > entry.available) depotShortfalls.push(entry);
    }
  }

  // Radar Cross Section (X-band aspect + external stores & racks; clean bay adds 0)
  const radSig = spec.signatures?.radar;
  const storesProf = effect.rcsProfile ?? ZERO_STORES_RCS;
  const dirNose = { x: 1, y: 0, z: 0 };
  const dirVentral = { x: 0.707, y: 0.383, z: 0.591 }; // ~36 deg below horizon, ~28 deg off nose (typical SAM engagement geometry)
  const dirBeam = { x: 0, y: 1, z: 0 };
  const cleanFrontalRcsM2 = radSig ? rcsAt(radSig, 'x', dirNose, { gearDown: 0, bayOpen: 0, storesM2: 0, storesProfile: ZERO_STORES_RCS }) : 5.0;
  const loadedFrontalRcsM2 = radSig ? rcsAt(radSig, 'x', dirNose, { gearDown: 0, bayOpen: 0, storesM2: effect.rcsM2, storesProfile: storesProf }) : cleanFrontalRcsM2 + effect.rcsM2;
  const loadedVentralRcsM2 = radSig ? rcsAt(radSig, 'x', dirVentral, { gearDown: 0, bayOpen: 0, storesM2: effect.rcsM2, storesProfile: storesProf }) : cleanFrontalRcsM2 + effect.rcsM2;
  const loadedBeamRcsM2 = radSig ? rcsAt(radSig, 'x', dirBeam, { gearDown: 0, bayOpen: 0, storesM2: effect.rcsM2, storesProfile: storesProf }) : cleanFrontalRcsM2 + effect.rcsM2;
  const radarRangeFactor = cleanFrontalRcsM2 > 0 ? Math.pow(loadedFrontalRcsM2 / cleanFrontalRcsM2, 0.25) : 1;

  return {
    effect,
    internalCount,
    externalCount,
    internalMassKg: Math.round(internalMassKg),
    externalMassKg: Math.round(externalMassKg),
    internalDragM2: 0,
    externalDragM2,
    grossWeightKg,
    baseFuelKg,
    bayAuxFuelKg,
    totalFuelKg,
    cgLateralM: cg.y,
    asymmetricWarning: Math.abs(cg.y) > 0.08 || Math.abs(effect.momentKgM.y) > 2200,
    cleanFrontalRcsM2,
    loadedFrontalRcsM2,
    loadedVentralRcsM2,
    loadedBeamRcsM2,
    radarRangeFactor,
    drySupercruiseMach: dryMax >= 1.02 ? dryMax : null,
    maxDashMach: Math.max(wetMax, dryMax),
    depotShortfalls,
  };
}
