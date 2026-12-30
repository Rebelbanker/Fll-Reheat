// The SAM lab: `npx vite-node tools/sam-lab.ts`. Each Soviet SAM against a TSR-2 flying straight in at 280 m/s.
//   --trials N   engagements per cell (default 40)
//   --kill       also roll damage: percent of missiles fired that destroy or cripple
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { attitudeFromEuler, Rng, SAM_CATALOG, SamDefenseDirector, type GroundTarget } from '../src/sim';

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const trials = Number(opt('--trials') ?? 40);
const only = opt('--only');
const spec = aircraftById('tsr2');
const ENV = { los: null, air: null, sunDir: { x: 0.4, y: -0.5, z: 0.7 } };
const unit = (typeId: string, uid: string, x: number): GroundTarget =>
  ({ uid, type: groundContent().types.find((t) => t.id === typeId)!, pos: { x, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false });

export function samTrial(typeId: string, altM: number, offsetM: number, seed: number) {
  const s = SAM_CATALOG[typeId]!;
  const sam = new SamDefenseDirector();
  sam.enabled = true;
  sam.enableDefects = false;
  const ground = [unit(typeId, 'tel', 0)];
  if (s.requiresRadarType) ground.push(unit(s.requiresRadarType, 'rdr', 100));
  const rng = new Rng(seed);
  const target = {
    id: 'me', pos: { x: offsetM, y: Math.min(s.maxRangeM * 1.15, 60_000), z: altM }, vel: { x: 0, y: -280, z: 0 },
    q: attitudeFromEuler(Math.PI, 0, 0), signatures: spec.signatures ?? null, engine: { power: 0.9, reheat: 0 }, mach: 0.85,
    gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0, seed: 11,
  };
  let fired = 0, hits = 0, firstLockS = -1;
  const miss: Record<string, number> = {};
  const rels: number[] = [];
  let time = 0;
  for (let i = 0; i < 12_000; i++) {
    const dt = 0.04;
    time += dt;
    target.pos.y += target.vel.y * dt;
    for (const e of sam.step(dt, time, target, ground, [], ENV, () => 0, rng, undefined, spec.damage!)) {
      if (e.kind === 'samLaunch') fired++;
      else if (e.kind === 'samHit') { hits++; if (e.rel) rels.push(Math.hypot(e.rel.x, e.rel.y, e.rel.z)); }
      else miss[e.reason] = (miss[e.reason] ?? 0) + 1;
    }
    if (target.pos.y < -s.maxRangeM && sam.missiles.length === 0) break;
  }
  return { fired, hits, miss, rels, firstLockS };
}

console.log('percent of missiles fired that reach the fuze, by height (m) (missiles fired per pass in brackets)');
const alts = [60, 200, 600, 3000, 9000];
console.log(['site'.padEnd(18), ...alts.map((a) => `${a}`.padStart(12)), '  median miss m   main miss reasons'].join(''));
for (const id of Object.keys(SAM_CATALOG)) {
  if (only && !id.includes(only)) continue;
  const reasons: Record<string, number> = {};
  const all: number[] = [];
  const cells = alts.map((alt) => {
    let f = 0, h = 0;
    for (let t = 0; t < trials; t++) {
      const r = samTrial(id, alt, ((t % 5) - 2) * 800, 100 + t);
      f += r.fired; h += r.hits; all.push(...r.rels);
      for (const [k, v] of Object.entries(r.miss)) reasons[k] = (reasons[k] ?? 0) + v;
    }
    return (f ? `${Math.round((100 * h) / f)} (${(f / trials).toFixed(1)})` : '-').padStart(12);
  });
  all.sort((a, b) => a - b);
  const top = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}:${v}`).join(', ');
  console.log([id.padEnd(18), ...cells, `  ${all.length ? all[all.length >> 1]!.toFixed(1) : '-'}`.padEnd(16), top].join(''));
}
