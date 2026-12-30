// Puts a long, thin mountain between each radar and its target, then takes it away. npx vite-node tools/ridge-lab.ts
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import { AwacsController, Engagement, SIM_DT, attitudeFromEuler, flatWorld, startAirborne, targetDataFromAircraft } from '../src/sim';
const g = (id: string, x: number, y: number, h = 0) => { const type = groundContent().types.find((t) => t.id === id); if (!type) throw new Error(id); return { uid: `${id}@${x},${y}`, type, pos: { x, y, z: 0 }, headingRad: h, damage: 0, destroyed: false } as any; };
const RIDGE = 2500;
function world(wall: boolean) {
  const heightAt = (x: number, y: number) => (wall && Math.abs(y - 9000) < 700 ? RIDGE * (1 - Math.abs(y - 9000) / 700) : 0);
  return { heightAt, postM: 64 };
}
const air = (id: string, x: number, y: number, z: number, h: number) => ({ px: x, py: y, headingRad: h, legM: 200_000, turnRadiusM: 6000, z, right: true });
type Run = { eng: any; s: any; t: any[]; aw: any };
function run(wall: boolean, secs: number, set: (e: any) => void, pz = 900, each?: (r: Run) => void): Run {
  const t = world(wall), spec = aircraftById('tsr2');
  const sim = startAirborne(spec, flatWorld(), { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 250, fuelKg: 6000, throttle: 0.8 }), s = sim.state as any;
  const eng: any = new Engagement({ env: { los: t, air: null, sunDir: { x: 0, y: -0.6, z: 0.6 } }, player: s, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 1, stores: [], groundAt: t.heightAt, playerDamage: spec.damage, playerCountermeasures: fitFor(spec.countermeasures, 'TSR-2'), playerEngineCount: 2, playerAircraftId: 'tsr2', playerAircraftSpec: spec, hostileWeapons: weaponLibrary(), hostilitiesOpen: true, seed: 5 } as any);
  eng.samDefense.enabled = true; eng.samDefense.holdFire = false;
  set(eng);
  const r: Run = { eng, s, t: eng.targets, aw: null };
  for (let i = 0; i * SIM_DT < secs; i++) {
    const sway = 60 * i * SIM_DT; // flies slowly nearer, 60 m/s of it, always south of the mountain
    s.pos = { x: 0, y: 3000 + Math.min(sway, 4500), z: pz }; s.vel = { x: 0, y: 220, z: 0 }; s.q = attitudeFromEuler(0, 0, 0); s.data.nz = 1; s.data.mach = 0.65; s.data.weightOnWheels = false; s.time = i * SIM_DT; s.crashed = false;
    eng.playerDamage && (eng.playerDamage.destroyed = false);
    eng.syncPlayer(s, 2); eng.step(SIM_DT); each?.(r);
  }
  return r;
}
const spawn = (e: any, id: string, team: string, x: number, y: number, z: number, h: number) => { const a = aircraftById(id); return e.addTarget(targetDataFromAircraft(a, 420), air(id, x, y, z, h), 100_000, team); };
const row = (name: string, f: (wall: boolean) => unknown) => console.log(`${name.padEnd(58)} mountain: ${String(f(true)).padEnd(26)} no mountain: ${f(false)}`);
const launches = (r: Run, k: string) => r.eng.events.filter((e: any) => e.kind === k).length;
const has = (set: any) => (set ? 'sees' : 'blind');

for (const id of ['ewr-bar-lock', 'ewr-spoon-rest', 'sa-10-radar', 'sa-11-radar', 'sa-6-radar', 'ship-kirov', 'ship-kiev']) row(`Soviet search: ${id}`, (w) => { let any = false; run(w, 25, (e) => e.strike.addGround([g(id, 0, 24000)]), 900, (r) => { any ||= r.eng.navalRadar.playerStatus.tracked; }); return has(any); });
const sams: Array<[string, string[], number]> = [['sa-10-tel', ['sa-10-radar'], 24000], ['sa-11-telar', ['sa-11-radar'], 17000], ['sa-6-tel', ['sa-6-radar'], 14000], ['sa-8-telar', [], 11500], ['sa-13-telar', [], 9800], ['ship-kirov', [], 24000], ['ship-slava', [], 24000], ['ship-udaloy', [], 24000]];
for (const [id, extra, y] of sams) { if (!groundContent().types.some((t) => t.id === id)) { console.log('no type', id, groundContent().types.map((t) => t.id).join(' ')); continue; } row(`Soviet missiles: ${id}`, (w) => { let lock = false; const r = run(w, 60, (e) => e.strike.addGround([g(id, 0, y), ...extra.map((q) => g(q, 300, y + 200))]), 900, (q) => { lock ||= [...q.eng.samDefense.sites.values()].some((z: any) => z.locking); }); return `${lock ? 'locks' : 'no lock'}, ${launches(r, 'samLaunch')} fired`; }); }
const S = Math.PI;
const seenBy = (q: Run, i: number, id: string) => { const c = q.eng.contactsOf(q.t[i].id).get(id); return Boolean(c?.radar?.held || q.t[i].fighterAi?.radarLocked); };
for (const id of ['mig-23mld', 'mig-29', 'su-27s', 'mig-31']) row(`Soviet fighter radar: ${id}`, (w) => { let e2 = false; run(w, 22, (e) => spawn(e, id, 'red', 0, 32000, 1400, S), 900, (q) => { e2 ||= seenBy(q, 0, 'me'); }); return has(e2); });
row('Soviet A-50', (w) => { let any = false; run(w, 40, (e) => spawn(e, 'a-50', 'red', 0, 90000, 3000, Math.PI / 2), 900, (q) => { any ||= q.eng.iads.tracksForBranch('pvo', q.s.time).length > 0; }); return has(any); });
for (const id of ['nato-radome', 'ihawk-radar']) row(`NATO search: ${id}`, (w) => { let any = false; run(w, 40, (e) => { e.strike.addGround([g(id, 0, 1500)]); spawn(e, 'su-24m', 'red', 0, 30000, 900, S); }, 900, (q) => { if (q.t[0].entity.pos.y > 12000) any ||= q.eng.natoIads.tracks(q.s.time).length > 0; }); return has(any); });
for (const id of ['ihawk-launcher', 'rapier-launcher']) row(`NATO missiles: ${id}`, (w) => { const near = id[0] === 'r'; let n = 0; run(w, 40, (e) => { e.strike.addGround([g(id, 0, 7600), g('ihawk-radar', 200, 7500)]); spawn(e, 'su-24m', 'red', 0, near ? 17000 : 24000, 900, S); }, 900, (q) => { if (q.t[0].entity.pos.y > 9900) n = launches(q, 'natoSamLaunch'); }); return `${n} fired`; });
row('NATO E-3A', (w) => { let any = false; run(w, 40, (e) => { spawn(e, 'e-3a', 'blue', 0, -80000, 3000, Math.PI / 2); spawn(e, 'su-24m', 'red', 0, 21000, 500, S); }, 900, (q) => { if (q.t[1].entity.pos.y > 10500) any ||= q.eng.natoIads.tracks(q.s.time).length > 0; }); return has(any); });
for (const id of ['lightning-f6', 'f-15c']) row(`NATO fighter radar: ${id}`, (w) => { let e2 = false; run(w, 20, (e) => { spawn(e, id, 'blue', 0, -6000, 900, 0); spawn(e, 'tu-95', 'red', 0, 26000, 900, S); }, 900, (q) => { e2 ||= seenBy(q, 0, q.t[1].id); }); return has(e2); });
for (const m of ['RWS', 'TWS']) row(`Your radar, ${m}, Bear`, (w) => { let any = false; run(w, 6, (e) => { e.radar.mode = m; spawn(e, 'tu-95', 'red', 0, 28000, 900, S); }, 900, (q) => { any ||= q.eng.radar.contacts.length > 0; }); return has(any); });
for (const [m, id] of [['SEA', 'ship-kirov'], ['GMTI', 'sa-8-telar']] as const) row(`Your radar, ${m} ${id}`, (w) => { let any = false; run(w, 6, (e) => { e.radar.mode = m; e.strike.addGround([g(id, 0, 18000)]); }, 900, (q) => { any ||= q.eng.radar.contacts.length > 0; }); return has(any); });
row('Your warning receiver: Kirov', (w) => { let any = false; run(w, 6, (e) => e.strike.addGround([g('ship-kirov', 0, 24000)]), 900, (q) => { any ||= q.eng.rwr.threats.length > 0; }); return any ? 'hears' : 'silent'; });
row('Your warning receiver: MiG-31', (w) => { let any = false; run(w, 22, (e) => spawn(e, 'mig-31', 'red', 0, 32000, 1400, S), 900, (q) => { any ||= q.eng.rwr.threats.length > 0; }); return any ? 'hears' : 'silent'; });
const arm = (e: any, id: string) => { e.stores = [{ station: { id: 'p', kind: 'pylon', posM: [0, 3, 1] }, weapon: weaponLibrary().get(id)! }]; e.selectedAgMissile = id; };
row('Navigator picks a target for ALARM', (w) => run(w, 4, (e) => { e.strike.addGround([g('sa-8-telar', 0, 24000)]); arm(e, 'alarm'); }).eng.strike.designatedUid ? 'knows of it' : 'nothing');
for (const m of ['OFF', 'SEA']) row(`Navigator picks a ship for Sea Eagle, radar ${m}`, (w) => run(w, 4, (e) => { e.radar.mode = m; e.strike.addGround([g('ship-kirov', 0, 60000)]); arm(e, 'sea-eagle'); }, 300).eng.strike.designatedUid ? 'knows of it' : 'nothing');
// The wingman's radar missile: he fires over open ground, then the mountain is put in between.
import { WingmanDirector } from '../src/sim/combat/wingman';
import { updateAgMissileTarget } from '../src/sim/combat/combatGuidance';
for (const wall of [true, false]) {
  const t = world(wall), id = 'x';
  const eng = { b: { env: { los: t } }, target: () => ({ id, down: false, fall: null, entity: { pos: { x: 0, y: 24000, z: 900 } } }), missiles: [{ done: false, shooterId: 'wingman', weapon: { class: 'aam-sarh' }, seeker: { targetId: id } }] };
  const w: any = { illuminatingId: id, state: { evading: false, pos: { x: 0, y: 0, z: 900 }, q: attitudeFromEuler(0, 0, 0) } };
  const { WINGMAN } = await import('../src/sim/combat/engagementTypes'); eng.missiles[0]!.shooterId = WINGMAN;
  (WingmanDirector.prototype as any).updateIllumination.call(w, eng);
  console.log(`Wingman holds his radar on the target, mountain ${wall}:`, w.illuminatingId ? 'yes' : 'no');
}
for (const wall of [true, false]) {
  const r = run(wall, 1, (e) => e.strike.addGround([g('ship-kirov', 0, 24000), g('ship-kiev', 0, 5000)]));
  const m: any = { weapon: weaponLibrary().get('sea-eagle'), groundTargetUid: 'gone', st: { pos: { x: 0, y: 6000, z: 10 }, vel: { x: 0, y: 280, z: 0 } }, guide: {}, seeker: { state: {} } };
  console.log(`Sea Eagle whose ship is gone finds another, mountain ${wall}:`, r.eng.updateAgTarget(m)?.type.id ?? 'none');
}
row('SA-8 crew notice an ALARM coming', (w) => { const r = run(w, 1, (e) => e.strike.addGround([g('sa-8-telar', 0, 24000)])); const d = r.eng.samDefense, uid = r.eng.strike.ground[0].uid; for (let i = 0; i < 300; i++) d.stepArmBlink([{ pos: { x: 0, y: 3000, z: 500 }, vel: { x: 0, y: 500, z: 0 } }], 5, 0.01, r.eng.strike.ground, r.eng.b.rng, r.eng.b.env.los); return (d.sites.get(uid)?.armDetectS ?? 0) > 1 ? 'yes' : 'no'; });
row('Wingman told to find a target picks a far ship', (w) => { const r = run(w, 1, (e) => e.strike.addGround([g('ship-kirov', 0, 60000)])); const p = WingmanDirector.prototype as any; const me = Object.assign(Object.create(p), { state: { pos: { x: 0, y: 0, z: 900 }, headingRad: 0, weapons: [{ weaponId: 'sea-eagle', weaponClass: 'ashm', count: 2 }] }, kit: { weapons: weaponLibrary() } }); r.eng.wso.shipFoundAtS.clear(); return p.pickBestGroundTarget.call(me, r.eng, me.state.pos, 80000, false, true)?.target.type.id ?? 'none'; });
