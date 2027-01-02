// How the TSR-2 fares against a Soviet ship group with different ways of flying: height, speed, passing distance, or a stand-off Sea Eagle shot.
// ALT=60 V=250 PASS=0 (km abeam) | SHOT=40 (km, fire 4 and turn away) DEF=none|passive|full LOW=60 (come in high at ALT, or low then pop) GROUP=kug N=16 npx vite-node tools/tactics-lab.ts
import './sam-tweak';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import { Engagement, NavalGunSystem, moveShip, SIM_DT, attitudeFromEuler, flatWorld, resolveLoadout, startAirborne, trimThrottle, type GroundTarget } from '../src/sim';
const GROUPS: Record<string, Array<[string, number, number]>> = {
  kug: [['kirov', 0, 0], ['slava', 1200, -950], ['sovremenny', -1400, 800], ['sovremenny', -1400, -800], ['kashin', -3600, 0]],
  kpug: [['kiev', 0, 0], ['kresta2', -1400, 900], ['kresta2', -1400, -900], ['udaloy', 1350, 1050], ['udaloy', 1350, -1050], ['balzam', -2600, -1600]],
  landing: [['alligator', 0, 0], ['alligator', 700, 620], ['ropucha', 700, -620], ['ropucha', 1550, 420], ['ropucha', 1550, -420], ['ropucha', 2350, 980], ['ropucha', 2350, -1250], ['roro', 2350, 0], ['chilikin', 2900, -750], ['sverdlov', -1350, 0], ['krivak', -1100, 1050], ['krivak', -1100, -1050]],
};
const tsr2 = aircraftById('tsr2'), weapons = weaponLibrary(), world = flatWorld();
const E = process.env;
const env: any = { los: { heightAt: () => 0, postM: 2000 }, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
interface P { g: string; alt: number; v: number; pass: number; shot: number; def: string; from: number }
function trial(p: P, seed: number) {
  const x0 = -p.from * 1000, off = p.pass * 1000;
  const sim = startAirborne(tsr2, world, { x: x0, y: off, altitudeMslM: Math.min(p.alt, 9000), headingRad: Math.PI / 2, speedMs: 250, fuelKg: 6000, throttle: 0.8 });
  const stores = resolveLoadout(tsr2.loadouts!.find((l) => l.id === 'maritime-strike')!, tsr2.stations!, weapons);
  const eng = new Engagement({ env, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: p.shot ? 2 : 0, stores, groundAt: () => 0, playerDamage: tsr2.damage, playerCountermeasures: fitFor(tsr2.countermeasures, 'TSR-2'), playerEngineCount: 2, playerAircraftId: 'tsr2', playerAircraftSpec: tsr2, hostileWeapons: weapons, hostilitiesOpen: true, seed } as any);
  eng.samDefense.enabled = true; eng.samDefense.holdFire = false; eng.strike.masterArm = true; eng.trigger = 'ground'; eng.selectedAgMissile = 'sea-eagle';
  if (p.def !== 'none') eng.rwr.ecmOn = true;
  const ships: GroundTarget[] = (GROUPS[p.g] ?? [[p.g, 0, 0]]).map(([t, x, y], i) => ({ uid: `${t}-${i}`, type: groundContent().types.find((q) => q.id === `ship-${t}`)!, pos: { x, y, z: 0 }, headingRad: Math.PI * 1.5, damage: 0, destroyed: false } as GroundTarget));
  eng.strike.addGround(ships); eng.strike.designatedUid = ships[0]!.uid;
  const guns = new NavalGunSystem(), s = sim.state as any, a = p.alt > 11000 ? 295 : 340 - 0.0041 * p.alt;
  let h = Math.PI / 2, fired = 0, nextShot = 0, nextCm = 0, sams = 0, hits = 0, cause = '', turning = false, t1 = -1, r1 = -1, tDead = -1, rDead = -1, tEnter = -1;
  const pos = { x: x0, y: off };
  for (let i = 0; i * SIM_DT < 900; i++) {
    const t = i * SIM_DT, R = Math.hypot(pos.x, pos.y);
    if (tEnter < 0 && R < 72000) tEnter = t;
    if (p.shot && fired < 4 && R <= p.shot * 1000 && t >= nextShot) { const r: any = eng.fireAgMissile(); if (r.ok) { fired++; nextShot = t + 1; } else nextShot = t + 0.5; }
    if (p.shot && fired >= 4) turning = true;
    let bank = 0, nz = 1;
    const threat = eng.samDefense.missiles.some((m) => !m.done && m.targetId === 'me' && Math.hypot(m.st.pos.x - pos.x, m.st.pos.y - pos.y, m.st.pos.z - p.alt) < 4000);
    const g = p.alt > 8000 ? 2.5 : p.alt > 5000 ? 4 : 5; // what the jet can hold in the thinner air, estimated
    if (p.def === 'full' && threat) { h += 9.81 * Math.sqrt(g * g - 1) / p.v * SIM_DT; bank = Math.acos(1 / g); nz = g; }
    else {
      const goal = turning ? Math.PI * 1.5 : Math.PI / 2 + (pos.x < 0 ? Math.atan2(pos.y - off, -pos.x) : 0);
      const e = Math.atan2(Math.sin(goal - h), Math.cos(goal - h)), max = 9.81 * Math.sqrt(Math.min(4, g) ** 2 - 1) / p.v;
      if (turning && Math.abs(e) > 0.05) { h += Math.sign(e) * max * SIM_DT; nz = Math.min(4, g); bank = Math.acos(1 / nz) * Math.sign(e); } else h += Math.max(-0.1, Math.min(0.1, e)) * SIM_DT;
    }
    if (p.def !== 'none' && p.def !== 'auto' && t >= nextCm && eng.samDefense.missiles.some((m) => !m.done && Math.hypot(m.st.pos.x - pos.x, m.st.pos.y - pos.y, m.st.pos.z - p.alt) < 7500)) { eng.dispense('me', 'chaff'); eng.dispense('me', 'chaff'); nextCm = t + 1.4; }
    pos.x += Math.sin(h) * p.v * SIM_DT; pos.y += Math.cos(h) * p.v * SIM_DT;
    s.pos = { x: pos.x, y: pos.y, z: p.alt }; s.vel = { x: Math.sin(h) * p.v, y: Math.cos(h) * p.v, z: 0 }; s.q = attitudeFromEuler(h, 0, bank); s.data.nz = nz; s.data.mach = p.v / a; s.time = t; s.crashed = false;
    eng.syncPlayer(s, 2); eng.step(SIM_DT); for (const q of ships) moveShip(q, SIM_DT, () => 0);
    for (const e of eng.events as any[]) if (!e._c) { e._c = 1; if (e.kind === 'samLaunch') { sams++; if (t1 < 0) { t1 = t; r1 = R; } } if (e.kind === 'samHit') hits++; if (E.LOG && /^sam/.test(e.kind)) { const m = e.kind === 'samLaunch' ? null : 0; console.log(`   ${t.toFixed(0)}s jet ${(R/1000).toFixed(0)}km ${e.kind} ${e.systemName} ${e.missileId} ${e.reason ?? ''} msl at ${(Math.hypot(e.pos.x,e.pos.y)/1000).toFixed(0)}km/${e.pos.z.toFixed(0)}m`); } }
    const dead = () => eng.playerDamage!.destroyed || eng.playerDamage!.crippled;
    if (!cause && dead()) cause = 'sam';
    const ord = eng.missiles.filter((m) => !m.done && m.weapon.class === 'ashm').map((m) => ({ id: `msl:${m.id}`, pos: m.st.pos, vel: m.st.vel, visualCiwsOnly: true }));
    const cued: any[] = eng.iads.cuedTargetsForNavalGuns(t);
    for (const st of eng.samDefense.sites.values()) if (st.locking && st.lockedTargetId) cued.push({ targetId: st.lockedTargetId, pos: ships.find((q) => q.uid === st.uid)?.pos ?? pos, branch: 'vmf' });
    const out = guns.step(SIM_DT, eng.strike.ground, { id: 'me', pos: s.pos, vel: s.vel, nz, alive: !cause, q: s.q, team: 'blue', damageSpec: tsr2.damage, ecmDb: eng.rwr.activeEcmDb(eng.stores) } as any, ord as any, true, null, () => 0, [], { air: null, cuedTargets: cued, alertSources: eng.samDefense.missiles.map((m) => m.st.pos), natoCuedTargets: [], sunDir: env.sunDir } as any);
    for (const hit of out.playerHits) eng.applyExternalProjectileHit(hit, 'me');
    if (!cause && dead()) cause = 'gun';
    if (cause && tDead < 0) { tDead = t; rDead = R; if (!p.shot) break; }
    if (p.shot ? (cause || R > 90000) && ord.length === 0 && t > 20 && (fired >= 4 || cause) : pos.x > 80000 || Math.abs(pos.y) > 110000) break;
  }
  return { cause, sams, hits, r1, t1, tDead, rDead, tEnter, sunk: ships.filter((q) => q.destroyed).length, lead: ships[0]!.destroyed, fired };
}
const N = Number(E.N ?? 16);
for (const line of (E.CASES ?? 'kug,6000,240,0,0,full').split(';')) {
  const [g, alt, v, pass, shot, def] = line.split(',') as string[];
  const p: P = { g: g!, alt: +alt!, v: +v!, pass: +pass!, shot: +shot!, def: def!, from: 95 };
  const r = Array.from({ length: N }, (_, k) => trial(p, 900 + k * 7919));
  const L = r.filter((q) => q.cause), F = r.filter((q) => q.t1 >= 0), mean = (x: number[]) => x.length ? x.reduce((q, w) => q + w, 0) / x.length : NaN;
  console.log(`${line} | lost ${L.length}/${N} (gun ${L.filter((q) => q.cause === 'gun').length}) | SAMs ${mean(r.map((q) => q.sams)).toFixed(1)} hits ${mean(r.map((q) => q.hits)).toFixed(1)} | first shot at ${(mean(F.map((q) => q.r1)) / 1000).toFixed(0)} km | lost ${mean(L.map((q) => q.tDead - q.t1)).toFixed(0)} s after it, at ${(mean(L.map((q) => q.rDead)) / 1000).toFixed(0)} km${p.shot ? ` | eagles ${mean(r.map((q) => q.fired))} sunk ${mean(r.map((q) => q.sunk)).toFixed(1)} lead ${r.filter((q) => q.lead).length}/${N}` : ''}`);
}
