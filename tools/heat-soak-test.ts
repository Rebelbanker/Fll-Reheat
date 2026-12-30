/**
 * Heat-soak test flights: hold a Mach number at one height for a long time and watch the kinetic-heating budget fill (src/sim/thermal.ts).
 * Run:  npx tsx tools/heat-soak-test.ts
 *
 * Each run flies a profile: a list of [Mach, minutes] legs. The throttle is a PI loop on Mach (as in altitude-test.ts's `sustain`), the
 * altitude is held with the elevator, and fuel is topped up every step so the run is never limited by the tank.
 */
import { atmosphere, neutralInput, run, type ControlInput, type Simulation } from '../src/sim';
import { TEST_FUEL_KG, makeSim } from './altitude-test';

interface Leg { mach: number; minutes: number }

function fly(label: string, altM: number, legs: Leg[], deltaT = 0): void {
  const sim = makeSim(altM, legs[0]!.mach, 0.9);
  sim.deltaT = deltaT;
  let target = legs[0]!.mach;
  let integ = 0.9;
  const ctl = (s: Simulation): ControlInput => {
    const i = neutralInput();
    i.gearDown = false;
    const err = target - s.state.data.mach;
    integ = Math.max(0, Math.min(1, integ + err * 0.002));
    i.throttle = Math.max(0, Math.min(1, integ + err * 0.5));
    const herr = altM - s.state.pos.z;
    i.pitch = Math.max(-0.5, Math.min(0.5, herr * 0.004 - s.state.vel.z * 0.03));
    return i;
  };
  const a = atmosphere(altM, deltaT);
  console.log(`\n${label}: ${altM} m, air ${a.temperature.toFixed(1)} K`);
  console.log('  t min  target  got M   lever  thrust kN  heat   min left');
  let t = 0;
  for (const leg of legs) {
    target = leg.mach;
    const end = t + leg.minutes * 60;
    let nextLog = t;
    while (t < end) {
      sim.state.fuelKg = TEST_FUEL_KG;
      run(sim, 10, ctl);
      t += 10;
      if (sim.state.crashed) { console.log('  CRASHED'); return; }
      if (t >= nextLog) {
        const d = sim.state.data;
        const left = sim.state.heatMinutesLeft;
        console.log(`  ${(t / 60).toFixed(1).padStart(5)}  ${target.toFixed(2)}    ${d.mach.toFixed(2)}   ${integ.toFixed(2)}   ${(d.thrustN / 1000).toFixed(0).padStart(6)}   ${sim.state.heatSoak.toFixed(2)}   ${left === null ? '-' : left.toFixed(1)}`);
        nextLog += 60;
      }
    }
  }
}

fly('A. Mach 2.2 for 20 minutes (right at the threshold, so little or no heating)', 15240, [{ mach: 2.2, minutes: 20 }]);
fly('B. Mach 2.35 dash into the limit, then Mach 1.1 to cool', 13000, [{ mach: 2.35, minutes: 10 }, { mach: 1.1, minutes: 10 }]);
fly('C. Mach 2.25 for 20 minutes (about 16 minutes allowed)', 15240, [{ mach: 2.25, minutes: 20 }]);
