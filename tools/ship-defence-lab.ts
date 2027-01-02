// Soviet ships against the TSR-2 and against Sea Eagle, one ship or a whole campaign group, with every SAM and gun running.
// MODE=eagle|jet GROUP=<ship id>|kug|kpug|landing N=20 SALVO=1,2,4 RANGE=40 ALT=60 DEF=0|1 npx vite-node tools/ship-defence-lab.ts
import './sam-tweak';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import { Engagement, NavalGunSystem, moveShip, SIM_DT, attitudeFromEuler, flatWorld, resolveLoadout, startAirborne, trimThrottle, type GroundTarget } from '../src/sim';
const E = process.env;
const GROUPS: Record<string, Array<[string, number, number]>> = { // type, dx, dy as in src/campaign/state.ts
  kug: [['kirov', 0, 0], ['slava', 1200, -950], ['sovremenny', -1400, 800], ['sovremenny', -1400, -800], ['kashin', -3600, 0]],
  kpug: [['kiev', 0, 0], ['kresta2', -1400, 900], ['kresta2', -1400, -900], ['udaloy', 1350, 1050], ['udaloy', 1350, -1050], ['balzam', -2600, -1600]],
  landing: [['alligator', 0, 0], ['alligator', 700, 620], ['ropucha', 700, -620], ['ropucha', 1550, 420], ['ropucha', 1550, -420], ['ropucha', 2350, 980], ['ropucha', 2350, -1250], ['roro', 2350, 0], ['chilikin', 2900, -750], ['sverdlov', -1350, 0], ['krivak', -1100, 1050], ['krivak', -1100, -1050]],
};
const g = E.GROUP ?? 'kug', N = Number(E.N ?? 20), alt = Number(E.ALT ?? 60), V = 250, def = E.DEF !== '0';
const tsr2 = aircraftById('tsr2'), weapons = weaponLibrary(), world = flatWorld();
const env: any = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
function trial(seed: number, salvo: number, rangeM: number, off: number) {
  const opts = { x: -rangeM, y: off, altitudeMslM: alt, headingRad: Math.PI / 2, speedMs: V, fuelKg: 6000 };
  const sim = startAirborne(tsr2, world, { ...opts, throttle: trimThrottle(tsr2, world, opts) });
  const stores = resolveLoadout(tsr2.loadouts!.find((l) => l.id === 'maritime-strike')!, tsr2.stations!, weapons);
  const eng = new Engagement({ env, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 2, stores, groundAt: () => 0, playerDamage: tsr2.damage, playerCountermeasures: fitFor(tsr2.countermeasures, 'TSR-2'), playerEngineCount: 2, playerAircraftId: 'tsr2', playerAircraftSpec: tsr2, hostileWeapons: weapons, hostilitiesOpen: true, seed } as any);
  eng.samDefense.enabled = true; eng.samDefense.holdFire = false; eng.strike.masterArm = true; eng.trigger = 'ground'; eng.selectedAgMissile = 'sea-eagle';
  if (def) eng.rwr.ecmOn = true;
  const ships: GroundTarget[] = (GROUPS[g] ?? [[g, 0, 0]]).map(([t, x, y], i) => ({ uid: `${t}-${i}`, type: groundContent().types.find((q) => q.id === `ship-${t}`)!, pos: { x, y, z: 0 }, headingRad: Math.PI * 1.5, damage: 0, destroyed: false } as GroundTarget));
  eng.strike.addGround(ships); eng.strike.designatedUid = ships[0]!.uid;
  const guns = new NavalGunSystem();
  const s = sim.state as any; let h = Math.PI / 2, fired = 0, nextShot = 1, nextCm = 0, cm = 0, sams = 0, samHits = 0, shots = 0, cause = '', turning = false;
  const pos = { x: -rangeM, y: off };
  for (let i = 0; i * SIM_DT < 420; i++) {
    const t = i * SIM_DT;
    if (salvo && fired < salvo && t >= nextShot) { if (eng.fireAgMissile().ok) { fired++; nextShot = t + 1; } else nextShot = t + 0.5; }
    if (salvo && fired >= salvo) turning = true;
    let bank = 0, nz = 1;
    const threat = eng.samDefense.missiles.some((m) => !m.done && m.targetId === 'me' && Math.hypot(m.st.pos.x - pos.x, m.st.pos.y - pos.y) < 4000);
    if (turning && Math.abs(h - Math.PI * 1.5) > 0.02) { h += 9.81 * Math.sqrt(15) / V * SIM_DT; bank = Math.acos(1 / 4); nz = 4; }
    else if (def && threat) { h += 9.81 * Math.sqrt(24) / V * SIM_DT; bank = Math.acos(1 / 5); nz = 5; }
    else { // fly at the lead ship, then on out the far side
      const goal = turning ? Math.PI * 1.5 : (pos.x < 0 ? Math.atan2(-pos.x, -pos.y) : Math.PI / 2);
      const e = Math.atan2(Math.sin(goal - h), Math.cos(goal - h)); h += Math.max(-0.1, Math.min(0.1, e)) * SIM_DT;
    }
    if (def && t >= nextCm && eng.samDefense.missiles.some((m) => !m.done && Math.hypot(m.st.pos.x - pos.x, m.st.pos.y - pos.y) < 7500)) { if (eng.dispense('me', 'chaff')) cm++; eng.dispense('me', 'chaff'); nextCm = t + 1.4; }
    pos.x += Math.sin(h) * V * SIM_DT; pos.y += Math.cos(h) * V * SIM_DT;
    s.pos = { x: pos.x, y: pos.y, z: alt }; s.vel = { x: Math.sin(h) * V, y: Math.cos(h) * V, z: 0 }; s.q = attitudeFromEuler(h, 0, bank); s.data.nz = nz; s.data.mach = V / 340; s.time = t; s.crashed = false;
    eng.syncPlayer(s, 2); eng.step(SIM_DT); for (const q of ships) moveShip(q, SIM_DT, () => 0);
    for (const e of eng.events as any[]) if (!e._c) { e._c = 1; if (e.kind === 'samLaunch') sams++; if (e.kind === 'samHit') samHits++; }
    const dead = () => eng.playerDamage!.destroyed || eng.playerDamage!.crippled;
    if (!cause && dead()) cause = samHits ? 'sam' : 'gun';
    const ord = eng.missiles.filter((m) => !m.done && m.weapon.class === 'ashm').map((m) => ({ id: `msl:${m.id}`, pos: m.st.pos, vel: m.st.vel, visualCiwsOnly: true }));
    const cued: any[] = eng.iads.cuedTargetsForNavalGuns(t);
    for (const st of eng.samDefense.sites.values()) if (st.locking && st.lockedTargetId) cued.push({ targetId: st.lockedTargetId, pos: ships.find((q) => q.uid === st.uid)?.pos ?? pos, branch: 'vmf' });
    const out = guns.step(SIM_DT, eng.strike.ground, { id: 'me', pos: s.pos, vel: s.vel, nz, alive: !cause, q: s.q, team: 'blue', damageSpec: tsr2.damage, ecmDb: eng.rwr.activeEcmDb(eng.stores) }, ord, true, null, () => 0, [], { air: null, cuedTargets: cued, alertSources: eng.samDefense.missiles.map((m) => m.st.pos), natoCuedTargets: [], sunDir: env.sunDir });
    shots += out.newShots;
    for (const hit of out.playerHits) eng.applyExternalProjectileHit(hit, 'me');
    if (!cause && dead()) cause = 'gun';
    if (cause && !salvo) break;
    if (salvo ? (fired >= salvo && ord.length === 0 && t > 20) : pos.x > 30000 || Math.abs(pos.y) > 60000) break;
  }
  const ev = eng.events as any[];
  return { fired, sams, samHits, cause, shots, cm,
    stopped: ev.filter((e) => e.kind === 'miss' && /intercepted/.test(e.reason)).length,
    hit: ev.filter((e) => e.kind === 'bombBurst' && e.hits?.length).length,
    leadSunk: ships[0]!.destroyed, leadHurt: ships[0]!.damage > 0.05, sunk: ships.filter((q) => q.destroyed).length };
}
const rng = Number(E.RANGE ?? 40) * 1000;
for (const salvo of (E.MODE === 'jet' ? '0' : E.SALVO ?? '1,2,4').split(',').map(Number)) {
  const r = Array.from({ length: N }, (_, k) => trial(900 + k * 7919, salvo, rng, (((k * 0.618) % 1) - 0.5) * 8000));
  const S = (f: (q: (typeof r)[0]) => number | boolean) => r.reduce((a, q) => a + Number(f(q)), 0), p = (x: number) => Math.round(100 * x / N) + '%';
  if (salvo) console.log(`${g} salvo ${salvo} from ${rng / 1000} km: fired ${S((q) => q.fired)}, stopped ${S((q) => q.stopped)}, struck ${S((q) => q.hit)} (${Math.round(100 * S((q) => q.hit) / Math.max(1, S((q) => q.fired)))}%), lead hit ${p(S((q) => q.leadHurt))} sunk ${p(S((q) => q.leadSunk))}, ships sunk ${(S((q) => q.sunk) / N).toFixed(1)}, jet lost ${p(S((q) => q.cause !== ''))}, SAMs ${(S((q) => q.sams) / N).toFixed(1)}`);
  else console.log(`${g} jet ${alt} m def=${def}: lost ${p(S((q) => q.cause !== ''))} (SAM ${p(S((q) => q.cause === 'sam'))}, guns ${p(S((q) => q.cause === 'gun'))}), SAMs fired ${(S((q) => q.sams) / N).toFixed(1)}, SAM hits ${S((q) => q.samHits)}, gun shots ${Math.round(S((q) => q.shots) / N)}, chaff ${(S((q) => q.cm) / N).toFixed(1)}`);
}
