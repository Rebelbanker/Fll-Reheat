// Can the AI fighters land? Flies every type home from eight directions and prints how long it took, or what went wrong.
//   npx vite-node tools/lab/landings.ts
import { aircraftById } from '../../src/data/aircraft';
import { airfieldById } from '../../src/data/airfields';
import { AI_DT, AtcTrafficBoard, createAiLandingState, flatRunwayWorld, runwayFrame, startAirborne, stepAiLanding } from '../../src/sim';

const field = airfieldById('BIKF')!;
const rw = field.runways[0]!;
const frame = runwayFrame(rw);
const ref = { airfieldId: field.id, name: field.name, faction: 'nato' as const, operational: true, runway: rw };
let bad = 0;
for (const id of ['lightning-f6', 'f-15c', 'mig-29', 'su-27s', 'mig-23mld', 'mig-31', 'tsr2']) {
  const spec = aircraftById(id);
  const out: string[] = [];
  for (let k = 0; k < 8; k++) {
    const from = (k * Math.PI) / 4;
    const world = flatRunwayWorld(rw, frame.z0);
    const sim = startAirborne(spec, world, {
      x: frame.x0 + 21_000 * Math.sin(from), y: frame.y0 + 21_000 * Math.cos(from), altitudeMslM: 2500, headingRad: from + Math.PI, speedMs: 210, fuelKg: spec.mass.fuelCapacityKg * 0.2,
    });
    const atc = new AtcTrafficBoard();
    const st = createAiLandingState(ref);
    let t = 0;
    while (t < 900 && st.phase !== 'parked' && !sim.state.crashed) {
      sim.step(stepAiLanding(sim, st, atc, id, t, (x, y) => world.groundHeight(x, y), AI_DT), AI_DT);
      t += AI_DT;
    }
    if (st.phase !== 'parked') bad++;
    out.push(sim.state.crashed ? `CRASH ${Math.round(t)}` : st.phase === 'parked' ? `${Math.round(t)} s` : `STUCK ${st.phase}`);
  }
  console.log(id.padEnd(14), out.join('  '));
}
console.log(bad === 0 ? 'all landed' : `${bad} did not land`);
