// The damage lab: `npx vite-node tools/damage-lab.ts`. What each missile warhead does to an aircraft at different miss distances.
//   --trials N   bursts per cell (default 400)
// Outcomes: "now" breaks up at once; "min" lost within minutes (crippled or burns); "dmg" damaged but flies home; "none" not touched.
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { Rng } from '../src/sim/battle/rng';
import { applyBurst, boxDistance, newDamageState, stepFires, type DamageSpec, type WarheadSpec } from '../src/sim/combat/damage';
import { SAM_CATALOG, NATO_SAM_CATALOG } from '../src/sim/combat/samSite';

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const trials = Number(opt('--trials') ?? 400);
const DT = 0.5;

function unit(rng: Rng) {
  for (;;) {
    const v = { x: rng.next() * 2 - 1, y: rng.next() * 2 - 1, z: rng.next() * 2 - 1 };
    const l = Math.hypot(v.x, v.y, v.z);
    if (l > 0.1 && l <= 1) return { x: v.x / l, y: v.y / l, z: v.z / l };
  }
}

/** A point `d` metres from the airframe (0: on it), spread over all its sides. */
function burstAt(spec: DamageSpec, d: number, rng: Rng) {
  for (let tries = 0; ; tries++) {
    const p = spec.parts[Math.floor(rng.next() * spec.parts.length)]!;
    const on = { x: p.box[0][0] + rng.next() * (p.box[1][0] - p.box[0][0]), y: p.box[0][1] + rng.next() * (p.box[1][1] - p.box[0][1]), z: p.box[0][2] + rng.next() * (p.box[1][2] - p.box[0][2]) };
    if (d === 0) return { at: on, part: p.id };
    const u = unit(rng);
    const at = { x: on.x + u.x * d, y: on.y + u.y * d, z: on.z + u.z * d };
    const near = Math.min(...spec.parts.map((q) => boxDistance(q.box, at)));
    if (near > d * 0.85 || tries > 40) return { at, part: null };
  }
}

export function outcomes(spec: DamageSpec, w: WarheadSpec, d: number, seed = 1) {
  const rng = new Rng(seed);
  let now = 0, later = 0, dmg = 0, none = 0;
  for (let i = 0; i < trials; i++) {
    const st = newDamageState(spec);
    const { at, part } = burstAt(spec, d, rng);
    const u = unit(rng);
    const r = applyBurst(spec, st, w, at, u, 1.0, rng, part, 600);
    if (st.destroyed) { now++; continue; }
    if (r.hits.length === 0) { none++; continue; }
    for (let t = 0; t < 300 && !st.destroyed; t += DT) stepFires(spec, st, DT, rng, true);
    if (st.destroyed || st.crippled) later++;
    else dmg++;
  }
  const pct = (n: number) => Math.round((100 * n) / trials);
  return { now: pct(now), later: pct(later), dmg: pct(dmg), none: pct(none) };
}

const weapons = weaponLibrary();
const warheads: Array<[string, WarheadSpec, number]> = [];
for (const id of ['r-60m', 'r-73', 'r-24r', 'r-27r', 'r-33', 'aim-9l', 'aim-7m', 'skyflash', 'red-top']) {
  const w = weapons.get(id);
  if (w?.warhead) warheads.push([id, w.warhead, w.fuze?.proximityM ?? 10]);
}
for (const [id, s] of Object.entries({ ...SAM_CATALOG, ...NATO_SAM_CATALOG })) {
  if (id.startsWith('ship-') && id !== 'ship-kiev' && id !== 'ship-kashin') continue;
  warheads.push([id, s.warhead!, s.proximityM]);
}

for (const target of ['tsr2', 'mig-29']) {
  const spec = aircraftById(target).damage!;
  console.log(`\n=== ${target}: percent now / within minutes / damaged / untouched, at a miss distance (m) from the skin ===`);
  const dists = [0, 3, 6, 10, 16, 24];
  console.log(['warhead'.padEnd(16), ...dists.map((d) => `${d} m`.padStart(15))].join(''));
  for (const [id, w, prox] of warheads) {
    const cells = dists.map((d) => {
      if (d > prox + 0.5) return '-'.padStart(15);
      const o = outcomes(spec, w, d);
      return `${o.now}/${o.later}/${o.dmg}/${o.none}`.padStart(15);
    });
    console.log([id.padEnd(16), ...cells].join(''));
  }
}
