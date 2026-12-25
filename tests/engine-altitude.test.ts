// The engine at height and speed: intake pressure recovery, inlet temperature limit, and the temperature limit above Mach 2.2.
// Anchors: Concorde's Olympus 593 intake (7.3 to 1 total pressure ratio at Mach 2, about 10,000 lbf per engine at 51,000 ft),
// Alex's decisions of 2026-12-04 (warn above Mach 2.2, 5 minutes at Mach 2.35, then power backs off until things cool; the real
// aircraft's design figure was 45 minutes at Mach 2.2), and his direction that dry supercruise is possible at about Mach 1.2 to 1.3
// (see the provenance notes in content/aircraft/tsr2/aircraft.json).
import { describe, expect, it } from 'vitest';
import { atmosphere, computeEngineOutput, newEngine, stepEngine, type EngineState } from '../src/sim';
import { lookup } from '../src/sim/tables';
import { loadSpec } from './helpers';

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
