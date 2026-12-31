// The engine at height and speed: intake pressure recovery, inlet temperature limit, and the temperature limit above Mach 2.2.
// Anchors: Concorde's Olympus 593 intake (7.3 to 1 total pressure ratio at Mach 2, about 10,000 lbf per engine at 51,000 ft),
// Alex's decisions of 2026-12-04 (warn above Mach 2.2, 5 minutes at Mach 2.35, then power backs off until things cool; the real
// aircraft's design figure was 45 minutes at Mach 2.2), and his direction that dry supercruise is possible at about Mach 1.2 to 1.3
// (see the provenance notes in content/aircraft/tsr2/aircraft.json).
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { evaluateMissionFuel, estimateFuelBurnRates } from '../src/campaign/fuelPlan';
import { atmosphere, computeEngineOutput, dryCruiseKgPerM, estimateOptimalCruiseBurn, idleSpoolFloor, intakeState, N_IDLE, newEngine, stepEngine, type EngineState } from '../src/sim';
import { lookup } from '../src/sim/tables';
import { loadSpec } from './helpers';
import { engineFor, throttleFor } from '../src/ui/engineAudio';
import { createEngineRun, runEngine } from '../src/vendor/aeronautic/engine-sound/exhaust';
import { Flight } from '../src/vendor/aeronautic/core/index';

const spec = loadSpec();

/** Fully spooled engine, throttle at the stop, with or without reheat. Returns the output for both engines in newtons. */
function thrustN(altM: number, mach: number, reheat: boolean, deltaT = 0, heat = 0): number {
  const e: EngineState = newEngine();
  const air = atmosphere(altM, deltaT);
  for (let i = 0; i < 600; i++) stepEngine(spec, e, reheat ? 1 : 0.8, true, 0.1);
  computeEngineOutput(spec, e, air, mach, 0, heat);
  return e.thrustN * spec.propulsion.engineCount;
}

describe('drag and dry supercruise (about Mach 1.2 to 1.3; Alex, 2026-11-19 and 2026-12-04)', () => {
  const MASS = 32000;
  const S = spec.geometry.wingAreaM2;
  /** Drag in newtons in level flight at this height and Mach. */
  function levelDragN(altM: number, mach: number, massKg = MASS): number {
    const a = atmosphere(altM);
    const q = 0.5 * a.density * (mach * a.soundSpeed) ** 2;
    const cl = (massKg * 9.80665) / (q * S);
    return (lookup(spec.aero.cd0, mach) + lookup(spec.aero.inducedK, mach) * cl * cl) * q * S;
  }
  const ratio = (altM: number, mach: number, reheat: boolean, massKg = MASS) => thrustN(altM, mach, reheat) / levelDragN(altM, mach, massKg);

  it('supercruises on dry power at Mach 1.2 to 1.3 from 6,000 to 11,000 m', () => {
    for (const h of [6000, 9000, 11000]) expect(ratio(h, 1.2, false)).toBeGreaterThanOrEqual(1);
    expect(ratio(9000, 1.25, false)).toBeGreaterThanOrEqual(1);
    expect(ratio(11000, 1.25, false, 28000)).toBeGreaterThan(1);
  });

  it('holds Mach 2.2 on reheat at 11,000 to 15,240 m with room to spare', () => {
    for (const h of [11000, 13000, 15240]) expect(ratio(h, 2.2, true)).toBeGreaterThan(1.5);
  });
});

describe('Brayton-cycle TSFC and fuel-planner consistency', () => {
  const LB_PER_LBF_HR = 9.80665 * 3600;
  const sfcAt = (altM: number, mach: number, n: number, reheat: number) => {
    const e = newEngine();
    e.n = n;
    e.reheat = reheat;
    computeEngineOutput(spec, e, atmosphere(altM), mach, 0, 0);
    return { sfcLb: (e.fuelFlowKgS / Math.max(1, e.thrustN)) * LB_PER_LBF_HR, thrustN: e.thrustN, ff: e.fuelFlowKgS };
  };

  it('matches Olympus 22R / 593 TSFC anchors and Brayton-cycle thermodynamics', () => {
    const slDry = sfcAt(0, 0, 1, 0);
    const slWet = sfcAt(0, 0, 1, 1);
    const concordeDry = sfcAt(15545, 2.02, 1, 0);
    expect(slDry.sfcLb).toBeCloseTo(0.84, 2);
    expect(slWet.sfcLb).toBeCloseTo(2.14, 2);
    expect(concordeDry.sfcLb).toBeGreaterThan(1.16);
    expect(concordeDry.sfcLb).toBeLessThan(1.23);

    // Cold stratospheric air lowers TSFC vs sea level at equal Mach and full dry spool
    expect(sfcAt(11000, 0.85, 1, 0).sfcLb).toBeLessThan(sfcAt(0, 0.85, 1, 0).sfcLb);
    // Part-throttle hook raises TSFC at low dry power
    expect(sfcAt(0, 0.85, 0.55, 0).sfcLb).toBeGreaterThan(sfcAt(0, 0.85, 1, 0).sfcLb);
    // Additive partial reheat adds realistic incremental AB fuel flow
    const partWet = sfcAt(11000, 2.0, 1, 0.25);
    const fullDry = sfcAt(11000, 2.0, 1, 0);
    const incAbSfc = ((partWet.ff - fullDry.ff) / Math.max(1, partWet.thrustN - fullDry.thrustN)) * LB_PER_LBF_HR;
    expect(incAbSfc).toBeGreaterThan(2.2);

    // Compressor-case maxDeltaT2 caps SL M1.35 overspeed thrust while leaving 11 km M2.2 untouched
    expect(intakeState(spec, atmosphere(11000), 2.2).deltaT2).toBeLessThan(spec.propulsion.maxDeltaT2!);
    const slOver = sfcAt(0, 1.35, 1, 1).thrustN;
    const uncappedSpec = { ...spec, propulsion: { ...spec.propulsion, maxDeltaT2: undefined } };
    const eUncap = newEngine();
    eUncap.n = 1;
    eUncap.reheat = 1;
    computeEngineOutput(uncappedSpec, eUncap, atmosphere(0), 1.35, 0, 0);
    expect(slOver).toBeLessThan(eUncap.thrustN);
  });

  it('aligns campaign and AI fuel planners with live trimmed 6-DOF cruise burn', () => {
    const weapons = weaponLibrary();
    const rates = estimateFuelBurnRates(spec, 'clean', weapons);
    const midMass = spec.mass.emptyKg + spec.mass.crewKg + (spec.mass.fuelCapacityKg + 2200) * 0.52;
    const opt = estimateOptimalCruiseBurn(spec, midMass, 0, 'high');
    expect(rates.cruiseKgPerNm).toBeCloseTo(opt.kgPerM * 1852, 2);

    const aiRatio = (dryCruiseKgPerM(spec, midMass, 0) * 1852) / rates.cruiseKgPerNm;
    expect(aiRatio).toBeGreaterThan(1.0);
    expect(aiRatio).toBeLessThan(1.15);

    const tsr2Strike = evaluateMissionFuel(spec, 'strike-bay', weapons, {
      kind: 'STRIKE', homeX: 0, homeY: 0, ipX: 300 * 1852, ipY: 0, targetX: 330 * 1852, targetY: 0, transitAltFt: 30000,
    });
    expect(tsr2Strike.combatRadiusNm).toBeGreaterThanOrEqual(520);
    expect(tsr2Strike.combatRadiusNm).toBeLessThanOrEqual(700);

    const f15c = aircraftById('f-15c');
    const f15Plan = evaluateMissionFuel(f15c, 'cap', weapons, {
      kind: 'RECON', homeX: 0, homeY: 0, ipX: 850 * 1852, ipY: 0, targetX: 880 * 1852, targetY: 0, transitAltFt: 30000,
    });
    expect(f15Plan.verdict).toBe('insufficient');
  });

  it('models cruise minimum-SFC bucket and altitude/high-Mach idle spool floors', () => {
    const f15c = aircraftById('f-15c');
    const slAir = atmosphere(0);
    const eMil = newEngine();
    eMil.n = 1;
    computeEngineOutput(f15c, eMil, slAir, 0, 0, 0);
    const eCruise = newEngine();
    // spool = 0.78 -> fraction ~= 0.70 near optimal 0.72 bucket
    eCruise.n = N_IDLE + (1 - N_IDLE) * 0.78;
    computeEngineOutput(f15c, eCruise, slAir, 0, 0, 0);
    expect(eMil.fuelFlowKgS / eMil.thrustN).toBeCloseTo(f15c.propulsion.sfcDry, 6);
    expect(eCruise.fuelFlowKgS / eCruise.thrustN).toBeLessThan(eMil.fuelFlowKgS / eMil.thrustN * 0.96);

    const mig23 = aircraftById('mig-23mld');
    expect(idleSpoolFloor(mig23, 0, 0.5)).toBeGreaterThan(N_IDLE);
    expect(idleSpoolFloor(mig23, 10_000, 0.85)).toBeGreaterThan(idleSpoolFloor(mig23, 0, 0.5) + 0.15);
    expect(idleSpoolFloor(mig23, 10_000, 1.7)).toBeGreaterThanOrEqual(0.7);
    const eIdle = newEngine();
    for (let i = 0; i < 200; i++) stepEngine(mig23, eIdle, 0, true, 0.1, 10_000, 1.7);
    expect(eIdle.n).toBeCloseTo(idleSpoolFloor(mig23, 10_000, 1.7), 2);
  });
});

it('the engine that is heard gives the thrust that is flown', () => {
  const run = runEngine(engineFor(spec), throttleFor(1, 1), new Flight().values, createEngineRun());
  const thrust = run.massFlowKilogramsPerSecond * run.jetMetersPerSecond;
  expect(thrust / spec.propulsion.reheatThrustSeaLevelN).toBeCloseTo(1, 1);
  expect([throttleFor(0, 0) < 0, throttleFor(1, 0), Math.round(throttleFor(0.3, 0) * 100)]).toEqual([true, 1, 1]);
});
