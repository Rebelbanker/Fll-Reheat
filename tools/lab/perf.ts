// What each aircraft's data says it can do, worked out from the same thrust and drag functions the flight model flies on.
// Used by `npm run lab` and by tests/aiPerformance.test.ts, which holds the AI types to their published figures.
import { aircraftById } from '../../src/data/aircraft';
import { weaponLibrary } from '../../src/data/weapons';
import { atmosphere, calibratedAirspeed, computeEngineOutput, alphaForLift, dragCoefficient, fighterAiSpecFor, missileLoadEffect, DEG, G0, type AircraftSpec } from '../../src/sim';

export const FT = 0.3048;
export const KT = 0.514444;

export interface PerfLoad { fuelKg: number; storesKg: number; dragAreaM2: number }

function engine(spec: AircraftSpec, altM: number, mach: number, reheat: number): { thrustN: number; fuelKgS: number } {
  const e = { n: 1, reheat, thrustN: 0, fuelFlowKgS: 0 };
  computeEngineOutput(spec, e, atmosphere(altM), mach, 0);
  const count = spec.propulsion.engineCount;
  return { thrustN: e.thrustN * count, fuelKgS: e.fuelFlowKgS * count };
}

const massKg = (spec: AircraftSpec, load: PerfLoad): number => spec.mass.emptyKg + spec.mass.crewKg + load.fuelKg + load.storesKg;

/** Drag in newtons pulling n g at this height and Mach, and whether the wing can make that much lift inside its AoA limit. */
export function drag(spec: AircraftSpec, load: PerfLoad, altM: number, mach: number, n = 1): { dragN: number; canLift: boolean } {
  const air = atmosphere(altM);
  const q = 0.5 * air.density * (mach * air.soundSpeed) ** 2;
  const S = spec.geometry.wingAreaM2;
  const cl = (n * massKg(spec, load) * G0) / (q * S);
  const hi = spec.assist.alphaLimitDeg * DEG;
  const alpha = alphaForLift(spec, mach, 0, cl, -5 * DEG, hi);
  return { dragN: q * (S * dragCoefficient(spec, mach, alpha, cl, 0, 0) + load.dragAreaM2), canLift: alpha < hi - 1e-6 };
}

/** Fastest level flight reached by accelerating from Mach 0.5 (no diving through a drag rise), as a Mach number within the aircraft's limits. */
export function maxLevelMach(spec: AircraftSpec, load: PerfLoad, altM: number, reheat: boolean): number {
  const air = atmosphere(altM);
  // The limits a pilot would respect: the Mach limit and the calibrated-airspeed limit on the airspeed indicator (matching sim.ts).
  const limit = spec.limits.machMax;
  const vmo = spec.limits.vmoKias;
  let best = 0;
  // High up it cannot hold a slow speed level, so it starts the run from a climbing speed there (supersonic above 14 km).
  const from = altM > 14_000 && spec.limits.machMax > 2.3
    ? 1.75
    : altM > 14_000 && spec.limits.machMax > 2.0
      ? 1.25
      : altM > 8_000
        ? (spec.limits.machMax > 1.2 ? 0.9 : 0.7)
        : 0.5;
  for (let m = from; m <= limit + 1e-9; m += 0.005) {
    if (vmo && calibratedAirspeed(m, air.pressure) / KT > vmo + 0.5) break;
    if (engine(spec, altM, m, reheat ? 1 : 0).thrustN < drag(spec, load, altM, m).dragN) break;
    best = m;
  }
  return best;
}

/** Best rate of climb at this height at full reheat, at climbing speeds (up to Mach 0.9, as published figures are), m/s. */
export function climbRate(spec: AircraftSpec, load: PerfLoad, altM: number): number {
  const air = atmosphere(altM);
  let best = 0;
  for (let m = 0.5; m <= 0.901; m += 0.02) {
    const ps = ((engine(spec, altM, m, 1).thrustN - drag(spec, load, altM, m).dragN) * m * air.soundSpeed) / (massKg(spec, load) * G0);
    best = Math.max(best, ps);
  }
  return best;
}

/** Best sustained (no height or speed lost) turn at this height at full reheat. */
export function sustainedTurn(spec: AircraftSpec, load: PerfLoad, altM: number): { degS: number; g: number; mach: number } {
  const air = atmosphere(altM);
  let best = { degS: 0, g: 1, mach: 0 };
  for (let m = 0.3; m <= 1.2; m += 0.02) {
    const t = engine(spec, altM, m, 1).thrustN;
    let n = 1;
    for (let tryN = 1.05; tryN <= spec.assist.nzMax + 1e-9; tryN += 0.05) {
      const d = drag(spec, load, altM, m, tryN);
      if (!d.canLift || d.dragN > t) break;
      n = tryN;
    }
    const degS = (G0 * Math.sqrt(Math.max(0, n * n - 1))) / (m * air.soundSpeed) / DEG;
    if (degS > best.degS) best = { degS, g: n, mach: m };
  }
  return best;
}

/** Fuel flow holding a level speed (kg per minute), using as much reheat as it takes; null if it cannot hold it. */
export function levelBurn(spec: AircraftSpec, load: PerfLoad, altM: number, mach: number): { kgMin: number; reheat: number } | null {
  const need = drag(spec, load, altM, mach).dragN;
  const dry = engine(spec, altM, mach, 0);
  const count = spec.propulsion.engineCount;
  if (need <= dry.thrustN) {
    const sfc = dry.fuelKgS / Math.max(dry.thrustN, 1);
    return { kgMin: Math.max(need * sfc, 0.12 * count) * 60, reheat: 0 };
  }
  const wet = engine(spec, altM, mach, 1);
  if (need > wet.thrustN) return null;
  const r = (need - dry.thrustN) / (wet.thrustN - dry.thrustN);
  return { kgMin: engine(spec, altM, mach, r).fuelKgS * 60 * (need / engine(spec, altM, mach, r).thrustN), reheat: r };
}

export interface PerfSummary {
  /** Full reheat, 500 ft / sea level. */
  lowMaxKt: number;
  lowMaxMach: number;
  lowDryKt: number;
  highMaxMach: number;
  climbMs: number;
  sustainedDegS: number;
  sustainedG: number;
  /** Patrol at its own height and Mach. */
  patrolKgMin: number;
  enduranceMin: number;
  /** 500 ft at its closing speed. */
  lowChaseKgMin: number;
  /** Still-air range on 95 % of internal fuel: cruising high (11,000 m, Mach 0.8) and low (150 m, Mach 0.6). */
  rangeHighKm: number;
  rangeLowKm: number;
}

function rangeKm(spec: AircraftSpec, load: PerfLoad, altM: number, mach: number): number {
  const cruise = levelBurn(spec, { ...load, fuelKg: spec.mass.fuelCapacityKg * 0.55 }, altM, mach);
  if (!cruise) return 0;
  return ((spec.mass.fuelCapacityKg * 0.95) / cruise.kgMin) * 60 * mach * atmosphere(altM).soundSpeed / 1000;
}

export function summarise(spec: AircraftSpec, load: PerfLoad, patrol: { altM: number; mach: number }, lowChaseMach: number): PerfSummary {
  const low = 150;
  const aLow = atmosphere(low).soundSpeed;
  const full: PerfLoad = load;
  const lowM = maxLevelMach(spec, full, low, true);
  const dryM = maxLevelMach(spec, full, low, false);
  const turn = sustainedTurn(spec, full, low);
  const patrolBurn = levelBurn(spec, { ...load, fuelKg: spec.mass.fuelCapacityKg * 0.55 }, patrol.altM, patrol.mach)?.kgMin ?? 0;
  return {
    lowMaxKt: (lowM * aLow) / KT,
    lowMaxMach: lowM,
    lowDryKt: (dryM * aLow) / KT,
    highMaxMach: Math.max(
      maxLevelMach(spec, full, 11_000, true),
      maxLevelMach(spec, full, 13_000, true),
      maxLevelMach(spec, full, 17_500, true),
    ),
    climbMs: climbRate(spec, full, low),
    sustainedDegS: turn.degS,
    sustainedG: turn.g,
    patrolKgMin: patrolBurn,
    // Internal fuel less 10 % kept for landing.
    enduranceMin: patrolBurn > 0 ? (spec.mass.fuelCapacityKg * 0.9) / patrolBurn : 0,
    lowChaseKgMin: levelBurn(spec, full, low, lowChaseMach)?.kgMin ?? 0,
    rangeHighKm: rangeKm(spec, load, 11_000, 0.8),
    rangeLowKm: rangeKm(spec, load, low, 0.6),
  };
}

/** Every AI type at half internal fuel with its full missile load, as a Markdown table. */
export function aircraftTable(types: string[]): string {
  const weapons = weaponLibrary();
  const head = ['Type', 'Top speed 500 ft (kt / Mach)', 'Without reheat (kt)', 'Top Mach high', 'Climb at sea level (m/s)', 'Sustained turn (deg/s, g)', 'Patrol fuel (kg/min)', 'Patrol endurance (min)', 'Range high (km)'];
  const rows = types.map((id) => {
    const spec = aircraftById(id);
    const ai = fighterAiSpecFor(id)!;
    const st = missileLoadEffect([
      { weapon: weapons.get(ai.missileWeaponId), count: ai.missiles },
      { weapon: ai.bvrWeaponId ? weapons.get(ai.bvrWeaponId) : undefined, count: ai.bvrMissiles ?? 0 },
    ]);
    const p = summarise(spec, { fuelKg: spec.mass.fuelCapacityKg * 0.5, storesKg: st.massKg, dragAreaM2: st.dragAreaM2 },
      { altM: ai.patrolAltM ?? 5000, mach: ai.patrolMach ?? 0.72 }, ai.interceptMach?.[0] ?? 0.9);
    return [id, `${p.lowMaxKt.toFixed(0)} / ${p.lowMaxMach.toFixed(2)}`, p.lowDryKt.toFixed(0), p.highMaxMach.toFixed(2), p.climbMs.toFixed(0),
      `${p.sustainedDegS.toFixed(1)}, ${p.sustainedG.toFixed(1)}`, p.patrolKgMin.toFixed(0), p.enduranceMin.toFixed(0), p.rangeHighKm.toFixed(0)];
  });
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}
