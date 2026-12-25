import './sam-tweak';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { attitudeFromEuler, Rng, SAM_CATALOG, SamDefenseDirector, type GroundTarget } from '../src/sim';
import { ejectDecoy, stepDecoy, type Decoy } from '../src/sim/countermeasures';
import { applyBurst, newDamageState, stepFires } from '../src/sim/combat/damage';
const id = process.env.SITE!, trials = Number(process.env.N ?? 60);
const spec = aircraftById('tsr2');
const fit = fitFor(spec.countermeasures, 'TSR-2')!;
const ENV = { los: null, air: null, sunDir: { x: 0.4, y: -0.5, z: 0.7 } };
const NIGHT = { ...ENV, sunDir: { x: 0.4, y: 0.5, z: -0.6 } };
const V = 250;
const unit = (t: string, uid: string, x: number): GroundTarget => ({ uid, type: groundContent().types.find((q) => q.id === t)!, pos: { x, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false });
type D = { name: string; ecm?: number; decoy?: boolean; breakG?: number; night?: boolean };
const DEF: D[] = [
  { name: 'straight' }, { name: 'jammer', ecm: 9 }, { name: 'decoys', decoy: true }, { name: 'break5g', breakG: 5 },
  { name: 'jam+decoys', ecm: 9, decoy: true }, { name: 'all', ecm: 9, decoy: true, breakG: 5 }, { name: 'all-night', ecm: 9, decoy: true, breakG: 5, night: true },
];
function run(alt: number, off: number, seed: number, d: D) {
  const s = SAM_CATALOG[id]!;
  const sam = new SamDefenseDirector(); sam.enabled = true;
  const ground = [unit(id, 'tel', 0)];
  if (s.requiresRadarType) ground.push(unit(s.requiresRadarType, 'rdr', 100));
  const rng = new Rng(seed), drng = new Rng(seed + 9999);
  const tgt: any = { id: 'me', pos: { x: off, y: Math.min(s.maxRangeM * 1.15, 60000), z: alt }, vel: { x: 0, y: -V, z: 0 }, q: attitudeFromEuler(0, 0, Math.PI), signatures: spec.signatures ?? null, engine: { power: 0.9, reheat: 0 }, mach: 0.8, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: d.ecm ?? 0, seed: 11 + seed };
  let h = Math.PI, time = 0, fired = 0, hits = 0, next = 0, n = 0; const decoys: Decoy[] = [];
  const st = newDamageState(spec.damage!); let lost = false, kills = 0; const dt = 0.02;
  const env = d.night ? NIGHT : ENV;
  for (let i = 0; i < 30000; i++) {
    time += dt;
    let near = Infinity;
    for (const m of sam.missiles) near = Math.min(near, Math.hypot(m.st.pos.x - tgt.pos.x, m.st.pos.y - tgt.pos.y, m.st.pos.z - tgt.pos.z));
    let bank = 0;
    if (d.breakG && near < 4000) { h += (9.81 * Math.sqrt(d.breakG ** 2 - 1) / V) * dt; bank = Math.acos(1 / d.breakG); }
    else { // come back to the attack heading
      const e = Math.atan2(Math.sin(Math.PI - h), Math.cos(Math.PI - h)); h += Math.max(-0.1, Math.min(0.1, e)) * dt * (Math.abs(e) > 0.01 ? 1 : 0);
    }
    tgt.vel = { x: Math.sin(h) * V, y: Math.cos(h) * V, z: 0 };
    tgt.pos = { x: tgt.pos.x + tgt.vel.x * dt, y: tgt.pos.y + tgt.vel.y * dt, z: alt };
    tgt.q = attitudeFromEuler(h, 0, bank);
    if (d.decoy && near < (s.guidanceMode === "ir" ? 5000 : 7500) && time >= next && n < 30) {
      const kind = s.guidanceMode === 'ir' ? 'flare' : 'chaff';
      const c = Math.cos(h), sn = Math.sin(h);
      for (const dis of fit.dispensers.filter((q) => q.kind === kind)) decoys.push(ejectDecoy(`${kind}:${n}${dis.id}`, 'me', dis, tgt.pos, tgt.vel, (v) => ({ x: v.x * sn + v.y * c, y: v.x * c - v.y * sn, z: -v.z })));
      n++; next = time + (s.guidanceMode === "ir" ? 1.2 : 1.4);
    }
    for (const q of decoys) stepDecoy(q, dt, { x: 0, y: 0, z: 0 });
    for (let k = decoys.length - 1; k >= 0; k--) if (decoys[k]!.done) decoys.splice(k, 1);
    for (const e of sam.step(dt, time, tgt, ground, decoys, env as any, () => 0, rng, undefined, spec.damage!)) {
      if (e.kind === 'samLaunch') fired++;
      else if (e.kind === 'samHit') {
        hits++;
        if (e.rel && e.warhead) { const st = newDamageState(spec.damage!);
          const w = e.rel, sn = Math.sin(h), c = Math.cos(h);
          const at = { x: w.x * sn + w.y * c, y: w.x * c - w.y * sn, z: -w.z };
          const mv = (e as any).vel, sp = Math.hypot(mv.x, mv.y, mv.z);
          const u = { x: (mv.x * sn + mv.y * c) / sp, y: (mv.x * c - mv.y * sn) / sp, z: -mv.z / sp };
          applyBurst(spec.damage!, st, e.warhead, at, u, 1, drng, null, 600);
          for (let t = 0; t < 300 && !st.destroyed; t += 0.5) stepFires(spec.damage!, st, 0.5, drng, true);
          if (st.destroyed || st.crippled) { lost = true; kills++; }
        }
      }
    }
    if ((tgt.pos.y < -s.maxRangeM || time > 420) && sam.missiles.length === 0) break;
  }
  return { fired, hits, lost, kills };
}
for (const alt of (process.env.ALTS ?? '60,150,600,3000').split(',').map(Number)) {
  const cells = DEF.map((d) => {
    let f = 0, h = 0, l = 0, kk = 0, shotAt = 0; const N = trials;
    const rg = SAM_CATALOG[id]!.maxRangeM;
    for (let t = 0; t < N; t++) { const r = run(alt, (((t * 0.618) % 1) - 0.5) * rg * 0.6, 500 + t * 7919, d); f += r.fired; h += r.hits; kk += r.kills; l += r.lost ? 1 : 0; shotAt += r.fired ? 1 : 0; }
    return `${d.name}: hit ${f ? Math.round(100 * h / f) : '-'}% kill/msl ${f ? Math.round(100 * kk / f) : '-'}% lost/pass ${Math.round(100 * l / N)}% (${(f / N).toFixed(1)}, n=${f})`;
  });
  console.log(id, alt + 'm', '\n   ' + cells.join('\n   '));
}
