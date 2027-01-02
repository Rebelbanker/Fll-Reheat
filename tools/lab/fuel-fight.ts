// Fighters that meet low on fuel: who gets home? npx vite-node tools/lab/fuel-fight.ts <blue> <red> <seeds from> <to> [fuel share] [km to home]
import { aircraftById } from '../../src/data/aircraft';
import { airfieldById } from '../../src/data/airfields';
import { Engagement, Rng, SIM_DT, flatWorld, loadoutEffect, startAirborne } from '../../src/sim';
import { LAB_ENV, targetData, weapons } from './common';

const [, , blue = 'lightning-f6', red = 'mig-29', from = '1', to = '3', share = '0.4', homeKm = '80'] = process.argv;
const base = airfieldById('BIKF')!.runways[0]!;
const midE = (base.ends[0].xM + base.ends[1].xM) / 2;
const midN = (base.ends[0].yM + base.ends[1].yM) / 2;
const at = (n: number) => ({ ...base, ends: base.ends.map((e) => ({ ...e, xM: e.xM - midE, yM: e.yM - midN + n, elevationM: 0 })) as unknown as typeof base.ends });
const H = Number(homeKm) * 1000;
const tally: Record<string, Record<string, number>> = { blue: {}, red: {} };
const left: number[] = [];
for (let seed = Number(from); seed < Number(to); seed++) {
  const rng = new Rng(seed * 7919 + 17);
  const tsr2 = aircraftById('tsr2');
  const { effect } = loadoutEffect(tsr2, 'clean', weapons);
  const sim = startAirborne(tsr2, flatWorld(), { x: 0, y: -3_000_000, altitudeMslM: 3000, headingRad: 0, speedMs: 200, fuelKg: 9000, stores: effect, throttle: 0.6 });
  const eng = new Engagement({
    env: LAB_ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: effect.rcsM2, stores: effect.stores,
    groundAt: () => 0, playerDamage: tsr2.damage, playerEngineCount: 2, playerAircraftId: 'tsr2', hostileWeapons: weapons, hostilitiesOpen: true, seed,
    runways: [
      { airfieldId: 'BLUE', name: 'Blue', faction: 'nato', operational: true, runway: at(-H) },
      { airfieldId: 'RED', name: 'Red', faction: 'soviet', operational: true, runway: at(H) },
    ],
  } as ConstructorParameters<typeof Engagement>[0]);
  eng.radar.setMode('OFF');
  for (const [side, type, dir] of [['blue', blue, 1], ['red', red, -1]] as const) {
    const x = (rng.next() - 0.5) * 6000;
    const heading = (dir > 0 ? 0 : Math.PI) + (rng.next() - 0.5) * 0.3;
    for (let i = 0; i < 2; i++) {
      const pos = { x: x + i * 900, y: -dir * (9000 + rng.next() * 4000), z: 4500 + rng.next() * 1000 };
      const t = eng.addTarget(targetData(type, `${side} ${i + 1}`, 420), { px: pos.x, py: pos.y, headingRad: heading, legM: 200_000, turnRadiusM: 6000, z: pos.z, right: true }, 100_000, side);
      const ai = t.fighterAi!;
      Object.assign(ai, { pos: { ...pos }, homePos: { ...pos }, headingRad: heading, speedMs: 240, vel: { x: Math.sin(heading) * 240, y: Math.cos(heading) * 240, z: 0 } });
      ai.fuelKg = ai.airframe.spec.mass.fuelCapacityKg * Number(share) * (0.9 + rng.next() * 0.2);
      t.entity.pos = { ...pos };
      t.entity.vel = { ...ai.vel };
    }
  }
  const how = new Map<string, string>();
  for (let k = 0; k < 1000 / SIM_DT && how.size < 4; k++) {
    eng.step(SIM_DT);
    if (k % 50) continue;
    if (process.env.TRACE && k % 2000 === 0) console.log(seed, Math.round(k * SIM_DT), eng.targets.map((t) => { const a = t.fighterAi!; const d = Math.hypot(a.pos.x, a.pos.y - (t.team === 'blue' ? -H : H)); return `${t.id.slice(0, 6)}${t.id.slice(-1)} ${how.get(t.id) ?? a.mode} ${a.shortOfFuel ? 'B' : '-'} f${Math.round(a.fuelKg)} need${Math.round((t.homeFuel as { fuelKg?: number })?.fuelKg ?? 0)} d${Math.round(d / 1000)} z${Math.round(a.pos.z)} v${Math.round(a.speedMs)} r${a.airframe.reheat.toFixed(1)} ${t.landing?.phase ?? ''}`; }).join(' | '));
    for (const t of eng.targets) {
      if (how.has(t.id)) continue;
      const ai = t.fighterAi!;
      if (t.landed) { how.set(t.id, 'landed'); left.push(ai.fuelKg / ai.airframe.spec.mass.fuelCapacityKg); }
      else if (ai.fuelKg < 1) how.set(t.id, 'dry');
      else if (t.down || t.fall) how.set(t.id, ai.mode === 'rtb' || ai.shortOfFuel ? 'lost going home' : 'lost fighting');
    }
  }
  for (const t of eng.targets) { const h = how.get(t.id) ?? 'still out'; tally[t.team]![h] = (tally[t.team]![h] ?? 0) + 1; }
}
console.log(`${process.env.TAG ?? ''} ${blue} v ${red} ${share}`, JSON.stringify(tally), 'fuel left at landing', left.length ? `${Math.round((100 * left.reduce((a, b) => a + b, 0)) / left.length)} %, least ${Math.round(100 * Math.min(...left))} %` : '-');
