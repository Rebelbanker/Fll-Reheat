// The engine at height and speed: intake pressure recovery, inlet temperature limit, and the 45-minute kinetic-heating budget.
// Anchors: Concorde's Olympus 593 intake (7.3 to 1 total pressure ratio at Mach 2, about 10,000 lbf per engine at 51,000 ft),
// the TSR-2's 45 minutes at Mach 2.2, and Alex's direction that dry supercruise is possible at about Mach 1.2 to 1.3 and not at Mach 2
// (see the provenance notes in content/aircraft/tsr2/aircraft.json).
import { describe, expect, it } from 'vitest';
import { atmosphere, computeEngineOutput, intakeState, newEngine, stepEngine, type EngineState } from '../src/sim';
import { lookup } from '../src/sim/tables';
import { heatFillRate, heatMinutesLeft, stepHeatSoak, totalTempK } from '../src/sim/thermal';
import { loadSpec } from './helpers';

const spec = loadSpec();
const LBF = 4.44822;

/** Fully spooled engine, throttle at the stop, with or without reheat. Returns the output for both engines in newtons. */
function thrustN(altM: number, mach: number, reheat: boolean, deltaT = 0, heat = 0): number {
  const e: EngineState = newEngine();
  const air = atmosphere(altM, deltaT);
  for (let i = 0; i < 600; i++) stepEngine(spec, e, reheat ? 1 : 0.8, true, 0.1);
  computeEngineOutput(spec, e, air, mach, 0, heat);
  return e.thrustN * spec.propulsion.engineCount;
}
const perEngine = (n: number) => n / spec.propulsion.engineCount;

describe('intake', () => {
  it('gives about 7.3 to 1 total pressure ratio at Mach 2 (Concorde anchor)', () => {
    const air = atmosphere(15240);
    const ik = intakeState(spec, air, 2.0);
    const ratio = ik.deltaT2 / air.delta;
    expect(ratio).toBeGreaterThan(7.1);
    expect(ratio).toBeLessThan(7.6);
    expect(ik.recovery).toBeCloseTo(0.933, 2);
  });

  it('total temperature depends only on Mach in the stratosphere, and is 390 K at Mach 2 on a standard day', () => {
    expect(intakeState(spec, atmosphere(12000), 2.0).totalTempK).toBeCloseTo(390, 0);
    expect(intakeState(spec, atmosphere(17000), 2.0).totalTempK).toBeCloseTo(390, 0);
  });

  it('loses no pressure subsonically', () => {
    expect(intakeState(spec, atmosphere(5000), 0.8).recovery).toBe(1);
  });
});

describe('thrust against height and speed', () => {
  it('still matches the published sea-level static ratings', () => {
    expect(perEngine(thrustN(0, 0, false)) / LBF).toBeGreaterThan(19610 * 0.97);
    expect(perEngine(thrustN(0, 0, false)) / LBF).toBeLessThan(19610 * 1.03);
    expect(perEngine(thrustN(0, 0, true)) / LBF).toBeGreaterThan(30610 * 0.97);
    expect(perEngine(thrustN(0, 0, true)) / LBF).toBeLessThan(30610 * 1.03);
  });

  it('falls with height at a given Mach, all the way through the stratosphere', () => {
    for (const reheat of [false, true]) {
      let prev = Infinity;
      for (const h of [0, 3000, 6000, 9000, 11000, 13000, 15240, 17680]) {
        const t = thrustN(h, 0.9, reheat);
        expect(t).toBeLessThan(prev);
        prev = t;
      }
    }
  });

  it('keeps Concorde-class dry thrust at Mach 2 in the stratosphere (about 0.4 of static x total pressure ratio)', () => {
    const air = atmosphere(15240);
    const ideal = spec.propulsion.dryThrustSeaLevelN * spec.propulsion.engineCount * intakeState(spec, air, 2.0).deltaT2;
    const frac = thrustN(15240, 2.0, false) / ideal;
    expect(frac).toBeGreaterThan(0.36);
    expect(frac).toBeLessThan(0.44);
  });

  it('gives much more thrust at Mach 2 than the old static-pressure model did (intake compression)', () => {
    // Old model: dry static x delta^0.78 x 1.3 (ramDry at Mach 2); at 15,240 m that is 174 kN x 0.18 x 1.3 = about 41 kN.
    expect(thrustN(15240, 2.0, false)).toBeGreaterThan(50e3);
  });

  it('reheat adds thrust at every Mach and height', () => {
    for (const h of [0, 6000, 11000, 15240]) {
      for (const m of [0.5, 1.2, 1.8, 2.2]) expect(thrustN(h, m, true)).toBeGreaterThan(thrustN(h, m, false) * 1.2);
    }
  });
});

describe('inlet-temperature limit', () => {
  it('holds full thrust up to Mach 2.2 in the standard stratosphere and gives up by Mach 2.45', () => {
    const full = thrustN(13000, 2.2, true) / (thrustN(13000, 2.0, true));
    expect(full).toBeGreaterThan(1.0); // not limited yet: the thrust is still rising with ram pressure
    expect(thrustN(13000, 2.45, true)).toBeLessThan(thrustN(13000, 2.2, true) * 0.5);
  });

  it('bites at a lower Mach on a hot day and later on a cold day', () => {
    const std = thrustN(13000, 2.35, true, 0) / thrustN(13000, 2.0, true, 0);
    const hot = thrustN(13000, 2.35, true, 20) / thrustN(13000, 2.0, true, 20);
    const cold = thrustN(13000, 2.35, true, -20) / thrustN(13000, 2.0, true, -20);
    expect(hot).toBeLessThan(std);
    expect(cold).toBeGreaterThan(std);
  });

  it('limits Mach at low level too: at sea level the inlet is too hot above about Mach 1.7', () => {
    expect(thrustN(0, 2.0, true)).toBeLessThan(thrustN(0, 1.5, true) * 0.5);
  });
});

describe('fuel flow', () => {
  it('rises per unit of thrust with Mach (the Concorde cruise TSFC is about 1.4 times the sea-level value)', () => {
    const e = newEngine();
    for (let i = 0; i < 600; i++) stepEngine(spec, e, 0.8, true, 0.1);
    computeEngineOutput(spec, e, atmosphere(13000), 0.8, 0);
    const slow = e.fuelFlowKgS / e.thrustN;
    computeEngineOutput(spec, e, atmosphere(13000), 2.0, 0);
    const fast = e.fuelFlowKgS / e.thrustN;
    expect(fast / slow).toBeGreaterThan(1.3);
    expect(fast / slow).toBeLessThan(1.5);
  });
});

describe('kinetic heating budget', () => {
  const hs = spec.propulsion.heatSoak;
  const tt = (m: number) => totalTempK(216.65, m);

  it('uses up the budget in 45 minutes at Mach 2.2 on a standard day', () => {
    let h = 0;
    let t = 0;
    while (h < 1 && t < 4 * 3600) { h = stepHeatSoak(h, hs, tt(2.2), 1); t++; }
    expect(t / 60).toBeGreaterThan(44);
    expect(t / 60).toBeLessThan(46);
  });

  it('lasts much longer at Mach 2.0 and runs out sooner on the Mach 2.35 dash', () => {
    const minutes = (m: number) => 1 / heatFillRate(hs, tt(m)) / 60;
    expect(minutes(2.0)).toBeGreaterThan(100);
    expect(minutes(2.35)).toBeLessThan(28);
    expect(minutes(2.35)).toBeGreaterThan(22);
  });

  it('does not heat at Mach 1.5, and cools there', () => {
    expect(heatFillRate(hs, tt(1.5))).toBe(0);
    expect(heatMinutesLeft(0.4, hs, tt(1.5))).toBeNull();
    let h = 1;
    for (let i = 0; i < 1200; i++) h = stepHeatSoak(h, hs, tt(1.5), 1);
    expect(h).toBeLessThan(0.4);
    expect(h).toBeGreaterThan(0.3);
  });

  it('reports the minutes left, and zero at the limit', () => {
    expect(heatMinutesLeft(0, hs, tt(2.2))).toBeCloseTo(45, 0);
    expect(heatMinutesLeft(0.5, hs, tt(2.2))).toBeCloseTo(22.5, 0);
    expect(heatMinutesLeft(1.1, hs, tt(2.2))).toBe(0);
  });

  it('takes thrust away above about Mach 1.8 once the budget is used up, and not before', () => {
    expect(thrustN(15240, 2.0, true, 0, 0.5)).toBeCloseTo(thrustN(15240, 2.0, true, 0, 0), -1);
    expect(thrustN(15240, 2.0, true, 0, 1.0)).toBeLessThan(thrustN(15240, 2.0, true, 0, 0) * 0.4);
    // below the new window the engine is unaffected
    expect(thrustN(15240, 1.5, true, 0, 1.0)).toBeCloseTo(thrustN(15240, 1.5, true, 0, 0), -1);
  });
});

describe('drag and high-fineness supersonic performance (Concorde-adjacent ~13:1 slenderness)', () => {
  const MASS = 32000;
  const S = spec.geometry.wingAreaM2;
  /** Drag in newtons in level flight at this height and Mach. */
  function levelDragN(altM: number, mach: number, massKg = MASS): number {
    const a = atmosphere(altM);
    const q = 0.5 * a.density * (mach * a.soundSpeed) ** 2;
    const cl = (massKg * 9.80665) / (q * S);
    return (lookup(spec.aero.cd0, mach) + lookup(spec.aero.inducedK, mach) * cl * cl) * q * S;
  }
  function levelLD(altM: number, mach: number, massKg = MASS): number {
    const a = atmosphere(altM);
    const q = 0.5 * a.density * (mach * a.soundSpeed) ** 2;
    const cl = (massKg * 9.80665) / (q * S);
    const cd = lookup(spec.aero.cd0, mach) + lookup(spec.aero.inducedK, mach) * cl * cl;
    return cl / cd;
  }
  const ratio = (altM: number, mach: number, reheat: boolean, massKg = MASS) => thrustN(altM, mach, reheat) / levelDragN(altM, mach, massKg);

  it('delivers high-fineness transonic and Mach 2 supersonic L/D (~5.5-6.2 at 50,000 ft, just behind Concorde)', () => {
    expect(levelLD(11000, 1.05)).toBeGreaterThan(6.2);
    const ldM2 = levelLD(15240, 2.0);
    expect(ldM2).toBeGreaterThan(5.2);
    expect(ldM2).toBeLessThan(6.8);
  });

  it('supercruises cleanly on dry Olympus power across the transonic & supersonic corridor (Mach 1.2 to 2.0 at altitude)', () => {
    for (const h of [9000, 11000, 13000]) expect(ratio(h, 1.2, false)).toBeGreaterThanOrEqual(1);
    expect(ratio(15240, 2.0, false)).toBeGreaterThanOrEqual(1);
  });

  it('still requires altitude and speed management at 15,240 m transonically (cannot hold Mach 1.2 dry at 50,000 ft)', () => {
    expect(ratio(15240, 1.2, false)).toBeLessThan(0.8);
    expect(ratio(15240, 2.0, false, 36000)).toBeLessThan(ratio(15240, 2.0, false, 28000));
  });

  it('holds Mach 2.2 on reheat at 11,000 to 15,240 m with room to spare', () => {
    for (const h of [11000, 13000, 15240]) expect(ratio(h, 2.2, true)).toBeGreaterThan(1.5);
  });

  it('has plenty of reheat thrust at sea level at Mach 1.5: the structure (800 knots indicated, Mach 1.21 there), not drag, stops the jet', () => {
    expect(ratio(30, 1.5, true)).toBeGreaterThan(1.1);
  });

  it('accelerates briskly on reheat at 15,240 m through Mach 1.3 to 1.6', () => {
    for (const m of [1.4, 1.5, 1.6]) expect(ratio(15240, m, true)).toBeGreaterThan(1.2);
    expect(ratio(15240, 1.3, true)).toBeGreaterThan(1.1);
  });

  it('has a gentle high-fineness wave-drag peak around Mach 1.35 and falls smoothly to Mach 2.4', () => {
    const cd = (m: number) => lookup(spec.aero.cd0, m);
    expect(cd(1.35)).toBeLessThan(0.025);
    expect(cd(2.0)).toBeLessThan(0.021);
    for (const m of [1.5, 1.7, 2.0, 2.2, 2.4]) expect(cd(m)).toBeLessThan(cd(m - 0.15));
  });
});
