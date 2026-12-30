// Many short, random fights over rough ground, to catch the AI pilot flying into things. Half are fighters against Lightnings, half chase
// a TSR-2 that follows the ground. A crash counts against the pilot only if his aircraft had not been hit.
//   vite-node tools/lab/stress.ts -- --from 0 --to 250 [--flat]
import { aircraftById } from '../../src/data/aircraft';
import { groundContent } from '../../src/data/ground';
import {
  Engagement, Rng, SIM_DT, flatWorld, loadoutEffect, startAirborne, trimThrottle, type GroundTarget, type Vec3,
} from '../../src/sim';
import { KT, LAB_ENV, targetData, weapons } from './common';

const args = process.argv.slice(2);
const opt = (name: string, d: number) => { const i = args.indexOf(name); return i >= 0 ? Number(args[i + 1]) : d; };
const from = opt('--from', 0);
const to = opt('--to', 20);
const DURATION_S = opt('--seconds', 120);

/** Ridges and valleys: up to about 1,400 m, slopes up to about 30 degrees. */
const rough = (x: number, y: number): number => Math.max(0,
  600 * Math.sin(x / 2300) * Math.cos(y / 1900) + 500 * Math.sin((x + y) / 4100) + 300 * Math.sin(x / 900) * Math.sin(y / 1100));

const REDS = ['yak-38', 'mig-23mld', 'mig-29', 'su-27s', 'mig-31'];

export interface StressCrash { fight: number; t: number; type: string; why: string; hit: boolean; mode: string; altM: number; aglM: number }

const radar = (id: string, x: number, y: number, z: number): GroundTarget => ({
  uid: `stress-${id}`, type: groundContent().types.find((t) => t.id === id)!, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false,
});

function run(n: number): { crashes: StressCrash[]; fighters: number; lowestAglM: number; shots: number } {
  const rng = new Rng(n * 104_729 + 3);
  const ground = args.includes('--flat') ? () => 0 : rough;
  const chase = n % 2 === 1;
  const red = REDS[Math.floor(n / 2) % REDS.length]!;
  const tsr2 = aircraftById('tsr2');
  const { effect } = loadoutEffect(tsr2, 'clean', weapons);
  const ox = (rng.next() - 0.5) * 60_000;
  const oy = (rng.next() - 0.5) * 60_000;
  // Heights above the ground, weighted toward low down, where there is something to hit.
  const agl = () => 300 + 6000 * rng.next() ** 3;
  const playerAgl = 90 + 200 * rng.next();
  const playerMs = (450 + 200 * rng.next()) * KT;
  const playerPos: Vec3 = chase ? { x: ox, y: oy, z: ground(ox, oy) + playerAgl } : { x: ox, y: oy - 3_000_000, z: 3000 };
  const world = flatWorld();
  const start = { x: playerPos.x, y: playerPos.y, altitudeMslM: playerPos.z, headingRad: 0, speedMs: playerMs, fuelKg: 9000, stores: effect };
  const sim = startAirborne(tsr2, world, { ...start, throttle: trimThrottle(tsr2, world, start) });
  const eng = new Engagement({
    env: LAB_ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: effect.rcsM2, stores: effect.stores,
    groundAt: ground, playerDamage: tsr2.damage, playerEngineCount: tsr2.propulsion.engineCount, playerAircraftId: 'tsr2',
    hostileWeapons: weapons, hostilitiesOpen: true, seed: n + 1,
  });
  eng.radar.setMode('OFF');
  eng.strike.addGround([
    radar('ewr-bar-lock', ox + 8000, oy + 40_000, ground(ox + 8000, oy + 40_000)),
    radar('nato-radome', ox - 8000, oy - 60_000, ground(ox - 8000, oy - 60_000)),
  ]);

  const add = (type: string, team: 'blue' | 'red', x: number, y: number, headingRad: number, height: number, speed: number, call: string) => {
    // Start clear of the ground for the first 3 km ahead, so no one begins a fight already inside a hillside.
    let top = 0;
    for (let d = 0; d <= 3000; d += 100) top = Math.max(top, ground(x + Math.sin(headingRad) * d, y + Math.cos(headingRad) * d));
    const z = top + height;
    const t = eng.addTarget(targetData(type, call, speed / KT), { px: x, py: y, headingRad, legM: 200_000, turnRadiusM: 6000, z, right: true },
      100_000, team, type === 'lightning-f6' ? { weaponIdOverride: 'aim-9l' } : undefined);
    const ai = t.fighterAi!;
    ai.pos = { x, y, z };
    ai.homePos = { x, y, z: Math.max(z, 2200) };
    ai.headingRad = headingRad;
    ai.speedMs = speed;
    ai.vel = { x: Math.sin(headingRad) * speed, y: Math.cos(headingRad) * speed, z: 0 };
    t.entity.pos = { ...ai.pos };
    t.entity.vel = { ...ai.vel };
  };
  const speed = () => (380 + 120 * rng.next()) * KT;
  const away = chase ? 4000 + 10_000 * rng.next() : 8000 + 30_000 * rng.next();
  const side = (rng.next() - 0.5) * 12_000;
  const redY = chase ? oy + (rng.next() < 0.6 ? -away : away) : oy + away / 2;
  const redHeading = chase ? (redY < oy ? 0 : Math.PI) + (rng.next() - 0.5) : Math.PI + (rng.next() - 0.5) * 2;
  const redAgl = agl();
  for (let i = 0; i < 2; i++) add(red, 'red', ox + side + i * 900, redY - i * 300, redHeading, redAgl, speed(), `RED ${i + 1}`);
  if (!chase) {
    const blueAgl = agl();
    const blueHeading = (rng.next() - 0.5) * 2;
    for (let i = 0; i < 2; i++) add('lightning-f6', 'blue', ox - side + i * 900, oy - away / 2 - i * 300, blueHeading, blueAgl, speed(), `BLUE ${i + 1}`);
  }

  const hit = new Set<string>();
  const crashes: StressCrash[] = [];
  let eventAt = 0;
  let lowestAglM = Infinity;
  let shots = 0;
  const modes = new Map<string, { mode: string; altM: number; aglM: number; why: string }>();
  const steps = Math.round(DURATION_S / SIM_DT);
  for (let i = 0; i < steps; i++) {
    if (chase && !sim.state.crashed) {
      // The TSR-2 is moved by hand: north at a steady speed, keeping its height over the highest ground in the next four seconds.
      let h = 0;
      for (let s = 0; s <= 4; s++) h = Math.max(h, ground(playerPos.x, playerPos.y + playerMs * s));
      const want = h + playerAgl;
      const vz = Math.max(-60, Math.min(90, (want - playerPos.z) * 0.8));
      playerPos.y += playerMs * SIM_DT;
      playerPos.z = Math.max(playerPos.z + vz * SIM_DT, ground(playerPos.x, playerPos.y) + 30);
      sim.state.pos = { ...playerPos };
      sim.state.vel = { x: 0, y: playerMs, z: vz };
      eng.syncPlayer(sim.state, effect.rcsM2);
    }
    eng.step(SIM_DT);
    for (; eventAt < eng.events.length; eventAt++) {
      const ev = eng.events[eventAt]!;
      if (ev.kind === 'hit') hit.add(ev.targetId);
      else if (ev.kind === 'burst') { if (ev.targetId && ev.hits.length) hit.add(ev.targetId); }
      else if (ev.kind === 'enemyMissileLaunch') shots++;
      else if (ev.kind === 'kill' && ev.cause === 'it flew into the ground or the sea') {
        const t = eng.targets.find((o) => o.id === ev.targetId)!;
        const m = modes.get(t.id)!;
        crashes.push({ fight: n, t: Math.round(ev.time), type: t.data.id, why: String(t.fighterAi!.crashed), hit: hit.has(t.id), mode: m?.mode, altM: Math.round(m?.altM), aglM: Math.round(m?.aglM) });
      }
    }
    if (i % 10) continue;
    for (const t of eng.targets) {
      if (!t.fighterAi || t.down || t.fall || t.fighterAi.crashed) continue;
      const p = t.entity.pos;
      const a = p.z - Math.max(0, ground(p.x, p.y));
      if (!hit.has(t.id)) lowestAglM = Math.min(lowestAglM, a);
      modes.set(t.id, { mode: t.fighterAi.mode, altM: p.z, aglM: a, why: '' });
    }
  }
  return { crashes, fighters: eng.targets.length, lowestAglM, shots };
}

let fighters = 0;
let shots = 0;
let lowest = Infinity;
const all: StressCrash[] = [];
for (let n = from; n < to; n++) {
  const r = run(n);
  fighters += r.fighters;
  shots += r.shots;
  lowest = Math.min(lowest, r.lowestAglM);
  all.push(...r.crashes);
}
console.log(JSON.stringify({ from, to, fights: to - from, fighters, shots, lowestAglM: Math.round(lowest), crashesUnhit: all.filter((c) => !c.hit), crashesHit: all.filter((c) => c.hit).length }));
