// Every fixed-wing aircraft's flight model against published figures. npx vite-node tools/lab/all-aircraft.ts [ids]
// Published: top speed low (km/h), top speed high (km/h or Mach), climb at sea level (m/s), service ceiling (m), ferry or longest range on internal fuel (km).
import { aircraftLibrary } from '../../src/data/aircraft';
import { atmosphere, calibratedAirspeed, solveTrimmedBurnAt } from '../../src/sim';
import { climbRate, drag, maxLevelMach, sustainedTurn, KT } from './perf';
import { stallSpeedMs } from '../../src/sim/ai/hands';
import { isHelicopter } from '../../src/sim/combat/scriptedFuel';

const want = process.argv.slice(2);
const pad = (x: unknown, n = 9) => String(x).padStart(n);
console.log(['type      ', 'low km/h', 'high km/h', 'Mach', 'climb', 'ceiling', 'range km', 'stall km/h', 'turn 0', 'turn 15k'].map((x) => pad(x, 10)).join(''));
for (const [id, spec] of [...aircraftLibrary()].sort()) {
  if (want.length && !want.includes(id)) continue;
  if (isHelicopter(spec)) continue;
  const cap = spec.mass.fuelCapacityKg;
  const load = { fuelKg: cap * 0.5, storesKg: 0, dragAreaM2: 0 };
  const wet = spec.propulsion.reheatThrustSeaLevelN > spec.propulsion.dryThrustSeaLevelN;
  const low = maxLevelMach(spec, load, 150, wet) * atmosphere(150).soundSpeed * 3.6;
  let hi = { v: 0, m: 0, z: 0 };
  for (let z = 3000; z <= 18_000; z += 1000) {
    const m = maxLevelMach(spec, load, z, wet);
    const v = m * atmosphere(z).soundSpeed * 3.6;
    if (v > hi.v) hi = { v, m, z };
  }
  let ceil = 0;
  for (let z = 3000; z < 22_000; z += 250) {
    // At its best climbing speed up there, subsonic or not.
    let best = 0;
    for (let m = 0.3; m <= spec.limits.machMax; m += 0.05) {
      const ps = ((thrust(spec, z, m, wet) - drag(spec, load, z, m).dragN) * m * atmosphere(z).soundSpeed) / ((spec.mass.emptyKg + spec.mass.crewKg + load.fuelKg) * 9.81);
      if (drag(spec, load, z, m).canLift) best = Math.max(best, ps);
    }
    if (best >= 0.5) ceil = z;
  }
  let kgM = Infinity;
  let at = '';
  for (let z = 3000; z <= 12_000; z += 1000) for (let m = 0.3; m < 0.92; m += 0.02) {
    const p = solveTrimmedBurnAt(spec, z, m, spec.mass.emptyKg + spec.mass.crewKg + cap * 0.5, 0);
    if (p && p.reheat === 0 && p.kgPerM < kgM) { kgM = p.kgPerM; at = `${z / 1000}k M${m.toFixed(2)}`; }
  }
  const str = (z: number) => sustainedTurn(spec, load, z).degS.toFixed(1);
  console.log([id, low.toFixed(0), `${hi.v.toFixed(0)}@${hi.z / 1000}k`, hi.m.toFixed(2), climb(spec, load).toFixed(0), ceil, ((cap * 0.95) / kgM / 1000).toFixed(0), (stallSpeedMs(spec, spec.mass.emptyKg + spec.mass.crewKg + cap * 0.5, 0) * 3.6).toFixed(0), str(150), str(4572)].map((x) => pad(x, 10)).join(''), ` ${at}`);
}
import { computeEngineOutput, newEngine, type AircraftSpec } from '../../src/sim';
function thrust(spec: AircraftSpec, z: number, m: number, wet: boolean): number {
  const e = newEngine();
  e.n = 1;
  e.reheat = wet ? 1 : 0;
  computeEngineOutput(spec, e, atmosphere(z), m, 0, 0);
  return e.thrustN * spec.propulsion.engineCount;
}
function climb(spec: AircraftSpec, load: { fuelKg: number; storesKg: number; dragAreaM2: number }): number {
  let best = 0;
  for (let m = 0.2; m <= 0.92; m += 0.02) {
    const d = drag(spec, load, 150, m);
    if (d.canLift) best = Math.max(best, ((thrust(spec, 150, m, spec.propulsion.reheatThrustSeaLevelN > spec.propulsion.dryThrustSeaLevelN) - d.dragN) * m * atmosphere(150).soundSpeed) / ((spec.mass.emptyKg + spec.mass.crewKg + load.fuelKg) * 9.81));
  }
  return best;
}
