// The engine at height and speed: intake pressure recovery, inlet temperature limit, and the temperature limit above Mach 2.2.
// Anchors: Concorde's Olympus 593 intake (7.3 to 1 total pressure ratio at Mach 2, about 10,000 lbf per engine at 51,000 ft),
// Alex's decisions of 2026-12-04 (warn above Mach 2.2, 5 minutes at Mach 2.35, then power backs off until things cool; the real
// aircraft's design figure was 45 minutes at Mach 2.2), and his direction that dry supercruise is possible at about Mach 1.2 to 1.3
// (see the provenance notes in content/aircraft/tsr2/aircraft.json).
import { describe, expect, it } from 'vitest';
import { atmosphere, computeEngineOutput, flatRunwayWorld, intakeState, neutralInput, newEngine, startAirborne, stepEngine, type EngineState } from '../src/sim';
import { lookup } from '../src/sim/tables';
import { heatFillRate, heatLimitActive, heatMinutesLeft, heatWarningText, limiterHeat, stepHeatSoak, totalTempK } from '../src/sim/thermal';
import { loadSpec, runway } from './helpers';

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

describe('temperature limit (TSR-2)', () => {
  const hs = spec.propulsion.heatSoak;
  const tt = (m: number) => totalTempK(216.65, m);
  const minutes = (m: number) => 1 / heatFillRate(hs, tt(m)) / 60;

  it('does not count at or below Mach 2.2, and starts as soon as the jet passes it (standard day, stratosphere)', () => {
    expect(heatFillRate(hs, tt(2.2))).toBe(0);
    expect(heatFillRate(hs, tt(2.21))).toBeGreaterThan(0);
    expect(heatWarningText(hs, 0.0001, heatMinutesLeft(0.0001, hs, tt(2.21)), false)).toMatch(/^HEAT /);
    expect(heatWarningText(hs, 0, heatMinutesLeft(0, hs, tt(2.2)), false)).toBeNull();
  });

  it('allows about 5 minutes at Mach 2.35, longer between 2.2 and 2.35', () => {
    expect(minutes(2.35)).toBeGreaterThan(4.8);
    expect(minutes(2.35)).toBeLessThan(5.2);
    expect(minutes(2.3)).toBeGreaterThan(7);
    expect(minutes(2.25)).toBeGreaterThan(14);
  });

  it('cools below Mach 2.2', () => {
    expect(heatMinutesLeft(0.4, hs, tt(1.5))).toBeNull();
    let h = 1;
    for (let i = 0; i < 300; i++) h = stepHeatSoak(h, hs, tt(1.5), 1);
    expect(h).toBeCloseTo(Math.exp(-1), 2);
  });

  it('trips only when the time is used up, and stays tripped until half has cooled away', () => {
    expect(heatLimitActive(hs, 0.99, false)).toBe(false);
    expect(heatLimitActive(hs, 1, false)).toBe(true);
    expect(heatLimitActive(hs, 0.7, true)).toBe(true);
    expect(heatLimitActive(hs, 0.5, true)).toBe(false);
    expect(limiterHeat(hs, 0.99, false)).toBe(0);
    expect(limiterHeat(hs, 0.7, true)).toBe(1);
  });

  it('words the warning: countdown in minutes and seconds, then HEAT LIMIT', () => {
    expect(heatWarningText(hs, 0.01, 4.95, false)).toBe('HEAT 4:57');
    expect(heatWarningText(hs, 0.9, 0.5, false)).toBe('HEAT 0:30');
    expect(heatWarningText(hs, 0.1, 15.2, false)).toBe('HEAT 16 MIN');
    expect(heatWarningText(hs, 0, 400, false)).toBe('HEAT 60+ MIN');
    expect(heatWarningText(hs, 1, 0, true)).toBe('HEAT LIMIT');
    expect(heatWarningText(hs, 0.7, null, true)).toBe('HEAT LIMIT');
    expect(heatWarningText(hs, 0.7, null, false)).toBeNull();
  });

  it('backs the engines off at Mach 2.2 when tripped, and leaves lower speeds alone', () => {
    expect(thrustN(13000, 2.2, true, 0, 1)).toBeLessThan(thrustN(13000, 2.2, true) * 0.3);
    expect(thrustN(13000, 2.0, true, 0, 1)).toBeCloseTo(thrustN(13000, 2.0, true), -1);
    // flat out at sea level (900 knots indicated) is nowhere near
    expect(thrustN(60, 1.36, true, 0, 1)).toBeCloseTo(thrustN(60, 1.36, true), -1);
  });

  it('leaves the other aircraft on the old rules: warning from half, power fading in gradually', () => {
    const other = { soakStartK: 330, refTempK: 426, budgetMinutes: 45, heatExponent: 2, coolTimeConstantS: 1200, limiterDropK: 100 };
    expect(heatWarningText(other, 0.4, 20, false)).toBeNull();
    expect(heatWarningText(other, 0.6, 20, false)).toBe('HEAT 20 MIN');
    expect(heatLimitActive(other, 0.95, true)).toBe(false);
    expect(limiterHeat(other, 0.95, false)).toBe(0.95);
  });

  it('in flight: 5 minutes of countdown at Mach 2.35, then power backs off to just under Mach 2.2 until it has cooled', () => {
    const alt = 13000;
    const sim = startAirborne(spec, flatRunwayWorld(runway, 0), { x: 0, y: -400000, altitudeMslM: alt, headingRad: 0, speedMs: 2.3 * atmosphere(alt).soundSpeed, throttle: 1 });
    let warnedAt = -1;
    let trippedAt = -1;
    let releasedAt = -1;
    let machWhileLimited = 9;
    for (let step = 0; step < 14 * 60 * 100 && releasedAt < 0; step++) {
      const s = sim.state;
      s.fuelKg = 8000;
      sim.step({ ...neutralInput(), gearDown: false, flapSetting: 0, throttle: 1, pitch: Math.max(-0.5, Math.min(0.5, (alt - s.pos.z) * 0.004 - s.vel.z * 0.03)) });
      const t = step / 100;
      if (warnedAt < 0 && heatWarningText(hs, s.heatSoak, s.heatMinutesLeft, s.heatLimited)) warnedAt = t;
      if (trippedAt < 0 && s.heatLimited) trippedAt = t;
      if (trippedAt >= 0 && s.heatLimited) machWhileLimited = s.data.mach;
      if (trippedAt >= 0 && !s.heatLimited) releasedAt = t;
      expect(s.crashed).toBeFalsy();
    }
    expect(warnedAt).toBeGreaterThanOrEqual(0);
    expect((trippedAt - warnedAt) / 60).toBeGreaterThan(4.6);
    expect((trippedAt - warnedAt) / 60).toBeLessThan(6);
    expect(machWhileLimited).toBeGreaterThan(2.05);
    expect(machWhileLimited).toBeLessThan(2.2);
    expect((releasedAt - trippedAt) / 60).toBeGreaterThan(3);
    expect((releasedAt - trippedAt) / 60).toBeLessThan(5);
  });
});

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
  function levelLD(altM: number, mach: number, massKg = MASS): number {
    const a = atmosphere(altM);
    const q = 0.5 * a.density * (mach * a.soundSpeed) ** 2;
    const cl = (massKg * 9.80665) / (q * S);
    const cd = lookup(spec.aero.cd0, mach) + lookup(spec.aero.inducedK, mach) * cl * cl;
    return cl / cd;
  }
  const ratio = (altM: number, mach: number, reheat: boolean, massKg = MASS) => thrustN(altM, mach, reheat) / levelDragN(altM, mach, massKg);

  it('keeps its subsonic and transonic efficiency, and pays realistic wave drag above Mach 1', () => {
    expect(levelLD(11000, 0.92)).toBeGreaterThan(8);
    expect(levelLD(11000, 1.05)).toBeGreaterThan(6);
    const ldM2 = levelLD(15240, 2.0);
    expect(ldM2).toBeGreaterThan(3.5);
    expect(ldM2).toBeLessThan(5);
  });

  it('supercruises on dry power at Mach 1.2 to 1.3 from 6,000 to 11,000 m', () => {
    for (const h of [6000, 9000, 11000]) expect(ratio(h, 1.2, false)).toBeGreaterThanOrEqual(1);
    expect(ratio(9000, 1.25, false)).toBeGreaterThanOrEqual(1);
    expect(ratio(11000, 1.25, false, 28000)).toBeGreaterThan(1);
  });

  it('cannot go much past that without reheat, at any height, even nearly out of fuel', () => {
    for (const h of [60, 3000, 6000, 9000, 11000, 13000]) expect(ratio(h, 1.4, false, 28000)).toBeLessThan(1);
    // No second pocket further up the speed range: no dry Mach 2 cruise.
    for (let h = 3000; h <= 17000; h += 500) {
      for (let m = 1.5; m <= 2.351; m += 0.05) expect(ratio(h, m, false, 26000), `M${m.toFixed(2)} at ${h} m`).toBeLessThan(0.97);
    }
  });

  it('feels its weight: less margin heavy, and no dry supercruise at 13,000 m with full tanks', () => {
    expect(ratio(11000, 1.2, false, 36000)).toBeLessThan(ratio(11000, 1.2, false, 28000));
    expect(ratio(13000, 1.2, false, 36000)).toBeLessThan(1);
    expect(ratio(15240, 1.2, false)).toBeLessThan(0.8);
  });

  it('holds Mach 2.2 on reheat at 11,000 to 15,240 m with room to spare', () => {
    for (const h of [11000, 13000, 15240]) expect(ratio(h, 2.2, true)).toBeGreaterThan(1.5);
  });

  it('still reaches the Mach 2.3 mark on reheat in the standard stratosphere', () => {
    for (const h of [11000, 13000, 15240]) expect(ratio(h, 2.3, true)).toBeGreaterThan(1);
  });

  it('has reheat thrust to spare at sea level at Mach 1.35 (900 knots indicated is the limit there, not drag)', () => {
    expect(ratio(30, 1.35, true)).toBeGreaterThan(1.2);
    expect(ratio(30, 1.5, true)).toBeGreaterThan(1.1);
  });

  it('gets through Mach 1.3 to 1.6 on reheat at 15,240 m', () => {
    for (const m of [1.3, 1.4, 1.5, 1.6]) expect(ratio(15240, m, true)).toBeGreaterThan(1.1);
  });

  it('has one wave-drag peak near Mach 1.5 and no hump after it', () => {
    const cd = (m: number) => lookup(spec.aero.cd0, m);
    expect(cd(1.35)).toBeGreaterThan(cd(1.2));
    expect(cd(1.5)).toBeGreaterThanOrEqual(cd(1.35));
    expect(cd(1.5)).toBeLessThan(0.04);
    for (const m of [1.7, 1.85, 2.0, 2.2, 2.4]) expect(cd(m)).toBeLessThan(cd(m - 0.15));
  });
});
