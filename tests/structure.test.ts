// The 800 knot indicated airspeed structural limit: where it falls in Mach at each height, what the warning does, and what happens to a
// pilot who flies through it. Alex's direction (2026-11-19): the low-level speed limit was structural, not drag; 800 KIAS applies at all
// heights; it could be exceeded in an emergency. The breakup rate is an estimate (see the provenance note in aircraft.json).
import { describe, expect, it } from 'vitest';
import {
  Simulation, atmosphere, calibratedAirspeed, flatRunwayWorld, neutralInput, overspeedExcess, overspeedWarning, overstressRate, run,
  secondsToBreakup, stepOverstress, throttleCeiling, type ControlInput,
} from '../src/sim';
import { cautionLights } from '../src/cockpit/avionics';
import { KT, loadSpec, runway } from './helpers';

const spec = loadSpec();
const VMO = spec.limits.vmoKias;
const O = spec.limits.overstress;

/** Mach at which the indicated airspeed is `kias` at this height, standard day. */
function machAt(altM: number, kias: number): number {
  const p = atmosphere(altM).pressure;
  let lo = 0.3;
  let hi = 4;
  for (let i = 0; i < 50; i++) {
    const m = 0.5 * (lo + hi);
    if (calibratedAirspeed(m, p) / KT < kias) lo = m;
    else hi = m;
  }
  return 0.5 * (lo + hi);
}

function airborne(alt: number, mach: number, throttle: number): Simulation {
  const a = atmosphere(alt);
  return new Simulation(spec, flatRunwayWorld(runway, 0), { pos: { x: 0, y: -60000, z: alt }, heading: 0, speed: mach * a.soundSpeed, throttle, gearDown: false, flapSetting: 0 });
}

/** Altitude-hold stick with the throttle from a function of the aircraft. Assist is off by default ("realistic"): nothing holds the throttle back. */
const flyLevel = (alt: number, throttleOf: (s: Simulation) => number, assist = false) => (s: Simulation): ControlInput => ({
  ...neutralInput(), throttle: throttleOf(s), gearDown: false, assist,
  pitch: Math.max(-0.5, Math.min(0.5, (alt - s.state.pos.z) * 0.004 - s.state.vel.z * 0.03)),
});

describe('the limit is 900 knots indicated at every height (F-105 / F-111 class low-level envelope)', () => {
  it('is 900 KIAS in the data', () => {
    expect(VMO).toBe(900);
  });

  it('is Mach 1.36 at sea level, Mach 1.89 at 6,000 m and past Mach 2.35 at 11,000 m', () => {
    expect(machAt(0, VMO)).toBeCloseTo(1.36, 1);
    expect(machAt(6000, VMO)).toBeCloseTo(1.89, 1);
    expect(machAt(11000, VMO)).toBeGreaterThan(2.45);
  });

  it('leaves Mach 2.2 flyable from about 8,500 m (28,000 ft) and leaves high altitude heat-limited', () => {
    expect(machAt(7000, VMO)).toBeLessThan(2.1);
    expect(machAt(8800, VMO)).toBeGreaterThan(2.2);
    expect(machAt(11000, VMO)).toBeGreaterThan(2.35); // up there the dash Mach is the limit, not the structure
  });
});

describe('overstress', () => {
  const casMs = (kias: number) => kias * KT;

  it('does not build at or below the limit', () => {
    expect(overspeedExcess(casMs(900), VMO)).toBeCloseTo(0, 6);
    expect(overstressRate(casMs(900), VMO, O)).toBe(0);
    expect(overstressRate(casMs(850), VMO, O)).toBe(0);
  });

  it('breaks the airframe in failTimeS seconds at excessFrac over the limit, and grows with the square of the excess', () => {
    const atMargin = casMs(VMO * (1 + O.excessFrac));
    expect(1 / overstressRate(atMargin, VMO, O)).toBeCloseTo(O.failTimeS, 3);
    const half = casMs(VMO * (1 + O.excessFrac / 2));
    expect(overstressRate(half, VMO, O) / overstressRate(atMargin, VMO, O)).toBeCloseTo(0.25, 3);
    const double = casMs(VMO * (1 + 2 * O.excessFrac));
    expect(overstressRate(double, VMO, O) / overstressRate(atMargin, VMO, O)).toBeCloseTo(4, 3);
  });

  it('allows an emergency dash: 20 seconds at 950 knots uses well under a quarter of the airframe, holding 1,008 knots breaks it in 45 s', () => {
    let o = 0;
    for (let i = 0; i < 20 * 50; i++) o = stepOverstress(o, casMs(950), VMO, O, 0.02);
    expect(o).toBeGreaterThan(0.05);
    expect(o).toBeLessThan(0.25);
    expect(secondsToBreakup(0, casMs(1008), VMO, O)).toBeCloseTo(45, 1);
    expect(secondsToBreakup(0, casMs(890), VMO, O)).toBeNull();
  });

  it('never heals: slowing down stops it growing and leaves what was used', () => {
    expect(stepOverstress(0.4, casMs(500), VMO, O, 10)).toBe(0.4);
  });
});

describe('warning', () => {
  it('lights the OVERSPEED lamp past 900 knots indicated, and not at 890', () => {
    const sim = airborne(300, 1.0, 0.8);
    const s = sim.state;
    s.data.cas = 890 * KT;
    s.data.mach = 1.34;
    expect(overspeedWarning(s, spec)).toBe(false);
    expect(cautionLights(s, spec).find((l) => l.id === 'overspeed')!.on).toBe(false);
    s.data.cas = 901 * KT;
    expect(overspeedWarning(s, spec)).toBe(true);
    expect(cautionLights(s, spec).find((l) => l.id === 'overspeed')!.on).toBe(true);
  });

  it('still warns past the dash Mach by a margin high up, where the indicated speed is low', () => {
    const sim = airborne(14000, 2.0, 1);
    const s = sim.state;
    s.data.cas = 600 * KT;
    s.data.mach = spec.propulsion.machLimiter + 0.01;
    expect(overspeedWarning(s, spec)).toBe(false);
    s.data.mach = spec.propulsion.machLimiter + 0.04;
    expect(overspeedWarning(s, spec)).toBe(true);
  });
});

describe('flying through the limit (assist off, the realistic mode)', () => {
  // 300 m, not lower: the runway plane in the test world stands 33 to 51 m above the flat ground the flight crosses.
  it('breaks the airframe up when a pilot holds full reheat at sea level, with a clear warning first', () => {
    const sim = airborne(300, 0.95, 1);
    const ctl = flyLevel(300, () => 1);
    let warnedAt = -1;
    let over = 0;
    for (let t = 0; t < 150 && !sim.state.crashed; t++) {
      run(sim, 1, ctl);
      if (warnedAt < 0 && overspeedWarning(sim.state, spec)) warnedAt = sim.state.time;
      over = sim.state.overstress;
    }
    expect(warnedAt).toBeGreaterThan(5);
    expect(sim.state.crashed).toMatch(/airframe broke up/);
    expect(sim.state.crashed).toMatch(/limit 900/);
    expect(sim.state.time - warnedAt).toBeGreaterThan(18);
    expect(over).toBeGreaterThanOrEqual(1);
  });

  it('is fine for as long as you like if the pilot holds 850-890 kt on the deck with the throttle', () => {
    const sim = airborne(300, 0.95, 1);
    const ctl = flyLevel(300, (s) => (s.state.data.cas / KT > 885 ? 0.65 : 1));
    run(sim, 300, ctl);
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.overstress).toBeLessThan(0.05);
    expect(sim.state.data.cas / KT).toBeGreaterThan(800);
    expect(sim.state.data.cas / KT).toBeLessThan(930);
  });

  it('lets a pilot in an emergency run to about 985 knots for a short while and come back, with the damage kept', () => {
    const sim = airborne(300, 0.95, 1);
    let backDown = false;
    const ctl = flyLevel(300, (s) => (s.state.data.cas / KT > 985 || backDown ? ((backDown = true), 0.3) : 1));
    run(sim, 120, ctl);
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.overstress).toBeGreaterThan(0.08);
    expect(sim.state.overstress).toBeLessThan(0.9);
  });

  it('does not touch a pilot at Mach 2.2 at 11,000 m, the heat-limited dash', () => {
    const sim = airborne(11000, 2.2, 1);
    run(sim, 300, flyLevel(11000, () => 1));
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.overstress).toBeLessThan(0.1);
  });

  it('never holds the throttle back with assist off', () => {
    const sim = airborne(300, 0.95, 1);
    const ctl = flyLevel(300, () => 1);
    for (let t = 0; t < 45 && !sim.state.crashed; t++) {
      run(sim, 1, ctl);
      expect(sim.state.throttleLimit).toBe(1);
    }
    expect(sim.state.data.cas / KT).toBeGreaterThan(VMO);
  });
});

describe('the assist throttle limiter', () => {
  const A = spec.assist;

  it('is a plain ceiling: full throttle well below the limit, nothing at the limit, a straight line over the band between', () => {
    const v = (kias: number, rate = 0) => throttleCeiling(kias * KT, rate * KT, VMO, A.overspeedBandKt, A.overspeedLeadS);
    expect(v(500)).toBe(1);
    expect(v(VMO - A.overspeedBandKt)).toBeCloseTo(1, 6);
    expect(v(VMO - A.overspeedBandKt / 2)).toBeCloseTo(0.5, 6);
    expect(v(VMO)).toBe(0);
    expect(v(VMO + 50)).toBe(0);
  });

  it('looks ahead: it eases off sooner when the speed is climbing quickly, and not at all when it is falling', () => {
    const v = (kias: number, rate: number) => throttleCeiling(kias * KT, rate * KT, VMO, A.overspeedBandKt, A.overspeedLeadS);
    expect(v(870, 10)).toBeLessThan(v(870, 0));
    expect(v(870, -10)).toBe(1);
    // leadS at 10 kt/s from 870 puts predicted KIAS inside the band below VMO.
    const predicted = 870 + 10 * A.overspeedLeadS;
    expect(v(870, 10)).toBeCloseTo((VMO - predicted) / A.overspeedBandKt, 6);
  });

  it('is off when the band is zero', () => {
    expect(throttleCeiling(980 * KT, 20 * KT, VMO, 0, 3)).toBe(1);
  });

  it('keeps full reheat at sea level under 900 knots (Mach ~1.34-1.35), with no damage and no warning, for as long as you like', () => {
    const sim = airborne(300, 0.95, 1);
    const ctl = flyLevel(300, () => 1, true);
    let peak = 0;
    let warned = false;
    for (let t = 0; t < 240 && !sim.state.crashed; t++) {
      run(sim, 1, ctl);
      peak = Math.max(peak, sim.state.data.cas / KT);
      if (overspeedWarning(sim.state, spec)) warned = true;
    }
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.overstress).toBe(0);
    expect(warned).toBe(false);
    expect(peak).toBeLessThan(VMO);
    // It settles inside the band below the limit (~888-892 KIAS), and the lever it is holding is reported.
    expect(sim.state.data.cas / KT).toBeGreaterThan(VMO - A.overspeedBandKt - 5);
    expect(sim.state.throttleLimit).toBeLessThan(1);
    expect(sim.state.throttleLimit).toBeGreaterThan(0.3);
  });

  it('does not get in the way of Mach 2.2 at 11,000 m, where 800 knots indicated is Mach 2.32', () => {
    const sim = airborne(11000, 1.8, 1);
    run(sim, 300, flyLevel(11000, () => 1, true));
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.data.mach).toBeGreaterThan(2.2);
    expect(sim.state.overstress).toBe(0);
  });

  it('leaves the pilot\'s own lever alone when it is already below the ceiling', () => {
    const sim = airborne(300, 0.9, 0.5);
    const ctl = flyLevel(300, () => 0.5, true);
    run(sim, 30, ctl);
    expect(sim.state.throttleLimit).toBe(1);
    expect(sim.state.lastInput.throttle).toBe(0.5);
  });
});
