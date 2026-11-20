/**
 * Thrust against drag, worked out from the data without flying: for each height and Mach, level flight at a given mass, lift = weight.
 * Run:  npx tsx tools/drag-scan.ts [mass_kg]
 * Edit the CANDIDATES below (or the file's aero tables) to try a drag change. Prints thrust over drag (T/D) with dry and with reheat,
 * the fastest Mach the jet can hold level on dry power at each height, and the sea-level reheat top speed.
 */
import { atmosphere } from '../src/sim';
import { lookup } from '../src/sim/tables';
import { engineThrustN, spec } from './altitude-test';

type Table = Array<[number, number]>;
const mass = Number(process.argv[2] ?? 32000);
const S = spec.geometry.wingAreaM2;
const G = 9.80665;

interface Candidate { name: string; cd0: Table; inducedK: Table }
const CANDIDATES: Candidate[] = [
  { name: 'current', cd0: spec.aero.cd0 as Table, inducedK: spec.aero.inducedK as Table },
];
if (process.env.CAND) CANDIDATES.push(...(JSON.parse(process.env.CAND) as Candidate[]));

function drag(c: Candidate, altM: number, mach: number): { d: number; cl: number; cd: number } {
  const a = atmosphere(altM);
  const v = mach * a.soundSpeed;
  const q = 0.5 * a.density * v * v;
  const cl = (mass * G) / (q * S);
  const cd = lookup(c.cd0, mach) + lookup(c.inducedK, mach) * cl * cl;
  return { d: cd * q * S, cl, cd };
}
const thrust = (altM: number, mach: number, reheat: boolean) => 2 * engineThrustN(altM, mach, reheat);

for (const c of CANDIDATES) {
  console.log(`\n=== ${c.name}  (mass ${mass} kg)`);
  const machs = [0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2.0, 2.2, 2.35];
  console.log('  T/D dry (first line) and with reheat (second line)');
  console.log('        ' + machs.map((m) => ('M' + m).padStart(6)).join(''));
  for (const h of [0, 3000, 6000, 9000, 11000, 12000, 13000, 15240]) {
    const alt = Math.max(h, 30);
    const dry = machs.map((m) => thrust(alt, m, false) / drag(c, alt, m).d);
    const wet = machs.map((m) => thrust(alt, m, true) / drag(c, alt, m).d);
    console.log(`${String(h).padStart(6)}d ` + dry.map((x) => x.toFixed(2).padStart(6)).join(''));
    console.log(`${String(h).padStart(6)}r ` + wet.map((x) => x.toFixed(2).padStart(6)).join(''));
  }
  // fastest Mach with T >= D: scan finely, report the highest Mach of the first contiguous run starting at the lowest speed that works
  const maxMach = (h: number, reheat: boolean) => {
    const alt = Math.max(h, 30);
    let best = 0;
    for (let m = 0.7; m <= 2.6; m += 0.01) if (thrust(alt, m, reheat) >= drag(c, alt, m).d) best = m;
    return best;
  };
  console.log('  highest Mach with thrust >= drag, level:');
  for (const h of [0, 3000, 6000, 9000, 11000, 12000, 13000, 15240]) {
    console.log(`  ${String(h).padStart(6)} m   dry M${maxMach(h, false).toFixed(2)}   reheat M${maxMach(h, true).toFixed(2)}`);
  }
}
