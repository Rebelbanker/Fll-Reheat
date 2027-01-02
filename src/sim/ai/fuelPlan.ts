import type { AircraftSpec } from '../aircraft';
import { atmosphere } from '../atmosphere';
import { computeEngineOutput, estimateOptimalCruiseBurn, newEngine, solveTrimmedBurnAt } from '../engine';
import type { Vec3 } from '../vec';
import type { AiRunwayRef } from './runwayOps';

export interface BingoJokerEstimate {
  bingoKg: number;
  jokerKg: number;
  home: AiRunwayRef | null;
  diversion: AiRunwayRef | null;
  targetField: AiRunwayRef | null;
  mustDivert: boolean;
  homeReqKg: number;
  targetReqKg: number;
}

function runwayMid(r: AiRunwayRef): { x: number; y: number } {
  const [e0, e1] = r.runway.ends;
  return { x: 0.5 * (e0.xM + e1.xM), y: 0.5 * (e0.yM + e1.yM) };
}

/** Estimate economical dry cruise fuel burn per metre (kg/m) from the live flight model's aero & engine solver. */
export function dryCruiseKgPerM(spec: AircraftSpec, totalMassKg: number, storesDragM2: number): number {
  const burn = estimateOptimalCruiseBurn(spec, totalMassKg, storesDragM2, 'high');
  return Math.max(0.0005, burn.kgPerM * 1.08); // includes ~8% climb/descent/maneuver allowance
}

/** One way to cruise: this height and Mach, and what it burns. */
interface CruiseRow { altM: number; mach: number; kgPerM: number }

/** Heights looked at for the trip home (m). */
const HOME_ALTS_M = [2200, 3500, 5000, 6500, 8000, 9500, 11_000];
const HOME_LOW_M = 2200;
/** He flies a little faster than the very best speed: this much more fuel buys most of the time back (the usual long-range cruise). */
const LONG_RANGE_CRUISE = 1.03;
/** What a real trip burns over the solver's steady cruise: turns, speed changes and the way down (fitted with tools/lab/fuel-home.ts). */
const TRIP_FACTOR = 1.15;
/** Fuel for a climb over and above the cruise, less what the way down gives back: kg per kg of aircraft per metre (fitted the same way). */
const CLIMB_KG = 1.3e-6;
/** No faster than this: near the speed of sound dry power is only just enough, and the throttles wander into reheat. */
const TOP_HOME_MACH = 0.86;

const cruiseTables = new WeakMap<AircraftSpec, CruiseRow[]>();

/** Best dry cruise at each height for this type, light and with a few missiles left. Worked out once per type. */
function cruiseTable(spec: AircraftSpec): CruiseRow[] {
  let rows = cruiseTables.get(spec);
  if (rows) return rows;
  rows = [];
  const massKg = homeMassKg(spec);
  for (const altM of HOME_ALTS_M) {
    const pts: CruiseRow[] = [];
    for (let mach = 0.25; mach <= Math.min(TOP_HOME_MACH, spec.limits.machMax * 0.92); mach += 0.02) {
      const p = solveTrimmedBurnAt(spec, altM, mach, massKg, 0.05);
      // With dry power to spare: where there is none he cannot hold the height, or wanders into reheat.
      if (p && p.reheat === 0 && solveTrimmedBurnAt(spec, altM, mach + 0.04, massKg * 1.25, 0.15)?.reheat === 0) pts.push({ altM, mach, kgPerM: p.kgPerM });
    }
    if (!pts.length) continue;
    const best = Math.min(...pts.map((p) => p.kgPerM));
    rows.push(pts.filter((p) => p.kgPerM <= best * LONG_RANGE_CRUISE).pop()!);
  }
  cruiseTables.set(spec, rows);
  return rows;
}

const homeMassKg = (spec: AircraftSpec): number => spec.mass.emptyKg + spec.mass.crewKg + spec.mass.fuelCapacityKg * 0.25;

/** The trip home that burns least. */
export interface HomeTrip {
  altM: number;
  mach: number;
  /** Fuel to fly it and land, with enough for one go-around (kg). */
  fuelKg: number;
}

/**
 * The cheapest way home from here: how high, how fast, and the fuel it takes to fly it and land. Higher is cheaper per kilometre, but
 * the climb has to pay for itself and there must be room to come down again, so short trips stay low. The circuit and landing take
 * about 7 % of a Lightning's tanks; the rest of the reserve is for a wait behind others landing or one go-around.
 */
export function homeTrip(spec: AircraftSpec, distM: number, altM: number, ceilingM = Infinity): HomeTrip {
  const reserveKg = Math.max(350, spec.mass.fuelCapacityKg * 0.13);
  const topM = Math.min(ceilingM, Math.max(HOME_LOW_M, HOME_LOW_M + (distM - 35_000) * 0.08));
  let best: HomeTrip | null = null;
  for (const r of cruiseTable(spec)) {
    if (best && r.altM > topM) break;
    const fuelKg = distM * r.kgPerM * TRIP_FACTOR + Math.max(0, r.altM - altM) * homeMassKg(spec) * CLIMB_KG + reserveKg;
    if (!best || fuelKg < best.fuelKg) best = { altM: r.altM, mach: r.mach, fuelKg };
  }
  if (best) return { ...best, altM: Math.min(best.altM, topM) };
  // Nothing in the table holds level flight: use the planner's estimate.
  const b = estimateOptimalCruiseBurn(spec, homeMassKg(spec), 0);
  return { altM: Math.min(topM, b.altM), mach: b.mach, fuelKg: distM * b.kgPerM * 1.3 + reserveKg };
}

/**
 * Where to point on the way home. Climbing: a spot a little ahead on the line to the field, at the trip's height, so that he is soon up
 * where it is cheap. Coming down: the field itself, for a long shallow descent.
 */
export function homeAim(pos: Vec3, home: { x: number; y: number }, altM: number): Vec3 {
  const d = Math.hypot(home.x - pos.x, home.y - pos.y);
  const k = altM > pos.z && d > HOME_AIM_M ? HOME_AIM_M / d : 1;
  return { x: pos.x + (home.x - pos.x) * k, y: pos.y + (home.y - pos.y) * k, z: altM };
}
const HOME_AIM_M = 15_000;

/** Fuel for this many seconds of full reheat (or full dry power without one) at a fighting height and speed (kg). */
export function fullPowerFuelKg(spec: AircraftSpec, seconds: number): number {
  let kgS = fullPowerKgS.get(spec);
  if (kgS === undefined) {
    const e = newEngine();
    e.n = 1;
    e.reheat = spec.propulsion.reheatThrustSeaLevelN > spec.propulsion.dryThrustSeaLevelN ? 1 : 0;
    computeEngineOutput(spec, e, atmosphere(3000), 0.8, 0, 0);
    kgS = e.fuelFlowKgS * spec.propulsion.engineCount;
    fullPowerKgS.set(spec, kgS);
  }
  return kgS * seconds;
}
const fullPowerKgS = new WeakMap<AircraftSpec, number>();

/**
 * Compute distance-based Joker & Bingo fuel thresholds against all operational friendly runways,
 * automatically recommending the nearest reachable diversion airfield when home plate is out of range (Stage 4).
 */
export function computeBingoJokerKg(
  spec: AircraftSpec,
  pos: Vec3,
  fuelKg: number,
  maxFuelKg: number,
  storesDragM2: number,
  runways: ReadonlyArray<AiRunwayRef>,
  preferredAirfieldId = 'BIKF',
): BingoJokerEstimate {
  const cap = Math.max(spec.mass.fuelCapacityKg, maxFuelKg);
  const reserveKg = Math.max(450, cap * 0.065);
  const friendly = runways.filter((r) => r.operational && r.faction === 'nato');
  if (friendly.length === 0) {
    const fallbackBingo = cap * 0.18;
    return {
      bingoKg: fallbackBingo,
      jokerKg: Math.min(cap * 0.85, fallbackBingo * 1.25),
      home: null,
      diversion: null,
      targetField: null,
      mustDivert: false,
      homeReqKg: fallbackBingo,
      targetReqKg: fallbackBingo,
    };
  }

  const home = friendly.find((r) => r.airfieldId === preferredAirfieldId) ?? friendly[0]!;
  const homeMid = runwayMid(home);
  const homeDistM = Math.hypot(homeMid.x - pos.x, homeMid.y - pos.y);
  const baseMassKg = spec.mass.emptyKg + spec.mass.crewKg + reserveKg;
  const kgPerM0 = dryCruiseKgPerM(spec, baseMassKg + cap * 0.15, storesDragM2);
  const midReturnFuelKg = Math.min(cap * 0.5, 0.5 * homeDistM * kgPerM0);
  const kgPerM = dryCruiseKgPerM(spec, baseMassKg + midReturnFuelKg, storesDragM2);
  const reqFor = (r: AiRunwayRef): number => {
    const m = runwayMid(r);
    return Math.hypot(m.x - pos.x, m.y - pos.y) * kgPerM + reserveKg;
  };

  let nearest: { r: AiRunwayRef; req: number } | null = null;
  for (const r of friendly) {
    const req = reqFor(r);
    if (!nearest || req < nearest.req) nearest = { r, req };
  }

  const homeReqKg = reqFor(home);
  const altDiv = nearest && nearest.r.airfieldId !== home.airfieldId && nearest.req < homeReqKg ? nearest : null;

  // Divert whenever fuel drops below what is needed to make home plate safely and a closer operational field exists.
  const mustDivert = Boolean(altDiv && fuelKg < homeReqKg * 1.02);
  const targetField = mustDivert && altDiv ? altDiv.r : home;
  const targetReqKg = mustDivert && altDiv ? altDiv.req : homeReqKg;
  const bingoKg = homeReqKg;
  const jokerKg = Math.min(cap * 0.88, Math.max(reserveKg * 1.4, bingoKg * 1.25));

  return {
    bingoKg,
    jokerKg,
    home,
    diversion: altDiv ? altDiv.r : null,
    targetField,
    mustDivert,
    homeReqKg,
    targetReqKg,
  };
}
