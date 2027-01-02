// What an AI fighter really burns going home and landing, against its plan (ADR-123). IDS=lightning-f6,mig-29 npx vite-node tools/lab/fuel-home.ts
// "before" is how it flew until 2027-01-01: patrol speed and at most patrol height.
import { aircraftById } from '../../src/data/aircraft';
import { airfieldById } from '../../src/data/airfields';
import { AtcTrafficBoard, atmosphere, createAiLandingState, flatRunwayWorld, runwayFrame, stepAiLanding } from '../../src/sim';
import { createAiAirframe, flyAiAirframe, flyAiAirframeWithController, type AirframeView } from '../../src/sim/ai/airframe';
import { homeAim, homeTrip } from '../../src/sim/ai/fuelPlan';
import { stallSpeedMs } from '../../src/sim/ai/hands';

const field = airfieldById('BIKF')!;
const runway = field.runways[0]!;
const f = runwayFrame(runway);
const ref = { airfieldId: field.id, name: field.name, faction: 'nato' as const, operational: true, runway };
const mid = { x: f.x0 + (f.ux * f.length) / 2, y: f.y0 + (f.uy * f.length) / 2 };
const world = flatRunwayWorld(runway, f.z0);
const ground = (x: number, y: number) => world.groundHeight(x, y);

for (const id of (process.env.IDS ?? 'lightning-f6,su-27s,mig-29,mig-21bis,mig-23mld,mig-31,f-15c').split(',')) {
  const spec = aircraftById(id);
  const fighter = spec.ai!.fighter!;
  for (const km of [40, 100, 250]) {
    for (const z0 of [1500, 7500]) {
      const line = [id.padEnd(13), `${km} km from ${z0} m`.padEnd(18)];
      for (const how of ['before', 'now']) {
        const v = 260;
        const hdg = 1 + Math.PI - 2 * Math.PI;
        const s: AirframeView = {
          pos: { x: mid.x + Math.sin(1) * km * 1000, y: mid.y + Math.cos(1) * km * 1000, z: z0 },
          vel: { x: Math.sin(hdg) * v, y: Math.cos(hdg) * v, z: 0 }, q: { w: 1, x: 0, y: 0, z: 0 },
          headingRad: hdg, pitchRad: 0, bankRad: 0, speedMs: v, fuelKg: spec.mass.fuelCapacityKg * 0.6, lastG: 1,
        };
        const af = createAiAirframe(spec, s, ground);
        const start = s.fuelKg;
        const plan = homeTrip(spec, km * 1000, z0);
        const atc = new AtcTrafficBoard();
        let landing: ReturnType<typeof createAiLandingState> | null = null;
        let t = 0;
        let wet = 0;
        for (; t < 3000 && !af.crashed && landing?.phase !== 'parked'; t += 0.02) {
          const d = Math.hypot(s.pos.x - mid.x, s.pos.y - mid.y);
          if (af.reheat > 0.05) wet += 0.02;
          if (landing || d <= 22_000) {
            const l = (landing ??= createAiLandingState(ref));
            flyAiAirframeWithController(af, s, (sim, dt) => stepAiLanding(sim, l, atc, 'a', t, ground, dt, null), null, ground, 0.02);
            continue;
          }
          const sound = atmosphere(Math.max(0, s.pos.z)).soundSpeed;
          const trip = homeTrip(spec, d, s.pos.z);
          const z = how === 'now' ? trip.altM : Math.max(2200, Math.min(fighter.patrolAltM ?? 5000, 2200 + (d - 35_000) * 0.08));
          const speedMs = how === 'now' ? Math.max(trip.mach * sound, 1.5 * stallSpeedMs(spec, af.sim.state.data.massKg, s.pos.z)) : (fighter.patrolMach ?? 0.72) * sound;
          flyAiAirframe(af, s, { aim: how === 'now' ? homeAim(s.pos, mid, z) : { ...mid, z }, maxG: 2.4, speedMs, power: 2, hard: false, floorM: 100 }, null, ground, 0.02);
        }
        line.push(`${how} ${Math.round(start - s.fuelKg)} kg ${Math.round(t / 60)} min${wet > 1 ? ` reheat ${Math.round(wet)} s` : ''} ${af.crashed ?? landing?.phase}`.padEnd(38));
        if (how === 'now') line.push(`plan ${Math.round(plan.fuelKg)} (${Math.round(plan.altM)} m, M${plan.mach.toFixed(2)})`);
      }
      console.log(line.join(' '));
    }
  }
}
