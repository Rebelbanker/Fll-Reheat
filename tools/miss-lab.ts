// The miss lab: `npx vite-node tools/miss-lab.ts -- --trials 60`. Soviet air-to-air missiles at a TSR-2 that does nothing, turns, or defends.
// The TSR-2 is moved along its path by hand (a clean level turn), so this measures the missiles, not the aeroplane.
import { aircraftById } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, PLAYER, SIM_DT, attitudeFromEuler, flatWorld, startAirborne, targetDataFromAircraft,
} from '../src/sim';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const trials = Number(opt('--trials') ?? 60);
const tsr2 = aircraftById('tsr2');
const mig = aircraftById('mig-29');
const weapons = weaponLibrary();
const ENV = { los: null, air: null, sunDir: { x: 0.4, y: -0.5, z: 0.7 } };
const V = 260;

export type Defence = 'straight' | 'turn 4g' | 'late break 7g' | 'decoys' | 'decoys + break';

export function trial(weaponId: string, aspect: number, rangeM: number, defence: Defence, seed: number): boolean {
  return fly(weaponId, aspect, rangeM, defence, seed).hit;
}

/** The same shot, handing back the engagement so a test can look at what it recorded. */
export function fly(weaponId: string, aspect: number, rangeM: number, defence: Defence, seed: number, damage = false): { hit: boolean; eng: Engagement } {
  const w = weapons.get(weaponId)!;
  const sim = startAirborne(tsr2, flatWorld(), { x: 0, y: 0, altitudeMslM: 2000, headingRad: 0, speedMs: V, fuelKg: 7000, throttle: 0.8 });
  const eng = new Engagement({
    env: ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0,
    playerAircraftId: 'tsr2', playerDamage: damage ? tsr2.damage : undefined, hostileWeapons: weapons, hostilitiesOpen: false, seed,
    playerCountermeasures: fitFor(tsr2.countermeasures, 'TSR-2'),
  });
  // aspect: 0 = from dead astern, 90 = beam, 180 = head-on.
  const a = (aspect * Math.PI) / 180;
  const from = { x: Math.sin(a) * rangeM, y: -Math.cos(a) * rangeM };
  const shooter = eng.addTarget(
    targetDataFromAircraft(mig, 300, 'SHOOTER'),
    { px: from.x, py: from.y, headingRad: Math.atan2(-from.x, -from.y), legM: 90_000, turnRadiusM: 4000, z: 2000, right: true },
    0, 'red',
  );
  eng.wso.autoDefend = false;
  shooter.externalPilot = true;
  shooter.entity.pos = { x: from.x, y: from.y, z: 2000 };
  shooter.entity.q = attitudeFromEuler(Math.atan2(-from.x, -from.y), 0, 0);
  shooter.entity.vel = { x: (-from.x / rangeM) * 300, y: (-from.y / rangeM) * 300, z: 0 };
  shooter.illuminatingId = PLAYER;
  (eng as unknown as { launchAiMissile(s: unknown, t: string, w: unknown): boolean }).launchAiMissile(shooter, PLAYER, w);
  const m = eng.missiles[eng.missiles.length - 1]!;
  const events: typeof eng.events = [];
  const s = sim.state;
  let heading = 0;
  let nextDecoyS = 0;
  for (let i = 0; i < 100 * 120 && !m.done; i++) {
    const t = i * SIM_DT;
    const range = Math.hypot(m.st.pos.x - s.pos.x, m.st.pos.y - s.pos.y, m.st.pos.z - s.pos.z);
    const breaking = (defence === 'late break 7g' || defence === 'decoys + break') && range < 1500;
    const n = breaking ? 7 : defence === 'turn 4g' ? 4 : 1;
    if (n > 1) heading += ((9.81 * Math.sqrt(n * n - 1)) / V) * SIM_DT;
    s.vel = { x: Math.sin(heading) * V, y: Math.cos(heading) * V, z: 0 };
    s.pos = { x: s.pos.x + s.vel.x * SIM_DT, y: s.pos.y + s.vel.y * SIM_DT, z: 2000 };
    s.q = attitudeFromEuler(heading, 0, n > 1 ? Math.acos(1 / n) : 0);
    if ((defence === 'decoys' || defence === 'decoys + break') && range < 5000 && t >= nextDecoyS) {
      eng.dispense(PLAYER, w.class === 'aam-ir' ? 'flare' : 'chaff');
      nextDecoyS = t + 0.5;
    }
    eng.syncPlayer(s, 0);
    eng.step(SIM_DT);
    events.push(...eng.events.splice(0));
  }
  eng.events.push(...events);
  return { hit: m.outcome === 'hit', eng };
}


if (!process.env.VITEST) {
console.log(`percent of shots that burst on the TSR-2, ${trials} shots a cell, astern / quarter / beam / head-on averaged`);
const defences: Defence[] = ['straight', 'turn 4g', 'late break 7g', 'decoys', 'decoys + break'];
console.log(['missile'.padEnd(14), ...defences.map((d) => d.padStart(16))].join(''));
const shots: Array<[string, number]> = [['r-60m', 2200], ['r-73', 3500], ['r-24r', 4000], ['r-24r', 7000], ['r-27r', 5000], ['r-27r', 9000]];
for (const [id, range] of shots) {
  if (!weapons.get(id)) continue;
  const cells = defences.map((d) => {
    let hit = 0, n = 0;
    for (const aspect of [0, 45, 90, 180]) {
      if (aspect === 180 && id === 'r-60m') continue;
      for (let k = 0; k < trials / 4; k++) {
        n++;
        if (trial(id, aspect, aspect === 180 ? range * 1.5 : range, d, 1000 + k * 7919 + aspect)) hit++;
      }
    }
    return `${Math.round((100 * hit) / n)}`.padStart(16);
  });
  console.log([`${id} ${range / 1000} km`.padEnd(14), ...cells].join(''));
}
}
