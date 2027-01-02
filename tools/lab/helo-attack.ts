// A Hind's attack on vehicles among hills, and a landing, second by second. npx vite-node tools/lab/helo-attack.ts   ID=su-25
import '../../src/data/aircraft';
import { groundContent } from '../../src/data/ground';
import { Rng } from '../../src/sim/battle/rng';
import { createAiCasState, stepAiCas } from '../../src/sim/combat/aiCas';
import { newHeloState } from '../../src/sim/combat/heloFlight';
import { eulerFromQuat } from '../../src/sim/attitude';
const id = process.env.ID ?? 'mi-24v';
const flat = Boolean(process.env.FLAT);
// A 150 m ridge 2.9 km short of the target with a gap, rolling ground behind it.
const groundAt = (x: number, y: number) => flat ? 0 : 150 * Math.exp(-(((y + 3050) / 260) ** 2)) * (1 - 0.8 * Math.exp(-(((x - 900) / 250) ** 2))) + 15 * (1 + Math.sin(x / 400) * Math.cos(y / 350));
const type = groundContent().types.find((g) => g.id === 'lav-25')!;
const ground = Array.from({ length: 6 }, (_, i) => ({ uid: `t${i}`, type, pos: { x: i * 60, y: 0, z: groundAt(i * 60, 0) }, headingRad: 0, damage: 0, destroyed: false }));
const st = createAiCasState(id === 'mi-24v' ? 'gunship' : 'fixed-wing', id, 1);
const p = { pos: { x: 0, y: -11_000, z: 400 }, vel: { x: 0, y: id === 'mi-24v' ? 60 : 165, z: 0 } };
const helo = newHeloState(p.vel);
const rng = new Rng(3); const dt = 1 / 60; let gmax = 0; let shots = 0; let minAgl = 1e9; let prev = { ...p.vel }; let rollWas = 0; let rollMax = 0; let seen = 0; let hiddenN = 0; let inN = 0;
for (let i = 0; i < 60 * Number(process.env.S ?? 420); i++) {
  const r = stepAiCas(st, p, { team: 'red', anchorPos: { x: 0, y: 0 }, ground: ground as never, dt, groundAt, rng, hostilitiesOpen: true, helo: id === 'mi-24v' ? { state: helo, massKg: 11000, engines: 1 } : undefined });
  if (!r.active) { p.pos = { x: p.pos.x + p.vel.x * dt, y: p.pos.y + p.vel.y * dt, z: p.pos.z }; continue; }
  const g = Math.hypot((r.vel.x - prev.x) / dt, (r.vel.y - prev.y) / dt, (r.vel.z - prev.z) / dt + 9.81) / 9.81; if (i > 60) gmax = Math.max(gmax, g); prev = { ...r.vel };
  p.pos = r.pos; p.vel = r.vel; shots += r.fireShells?.length ?? 0;
  const agl = p.pos.z - groundAt(p.pos.x, p.pos.y); minAgl = Math.min(minAgl, agl);
  const e = eulerFromQuat(r.q); rollMax = Math.max(rollMax, Math.abs(Math.atan2(Math.sin(e.roll - rollWas), Math.cos(e.roll - rollWas))) / dt); rollWas = e.roll;
  const d = Math.hypot(p.pos.x - 150, p.pos.y);
  // Can the target see him?
  let vis = true; for (let k = 1; k < 20 && vis; k++) { const f = k / 20; if (groundAt(150 + (p.pos.x - 150) * f, p.pos.y * f) > 3 + groundAt(150, 0) + (p.pos.z - 3 - groundAt(150, 0)) * f) vis = false; }
  if (d < 6000) { inN++; if (vis) seen++; else hiddenN++; }
  if (i % (60 * Number(process.env.EVERY ?? 4)) === 0) console.log((i / 60).toFixed(0).padStart(4), st.phase.padEnd(11), 'dist', d.toFixed(0).padStart(5), 'agl', agl.toFixed(0).padStart(4), 'speed', (Math.hypot(p.vel.x, p.vel.y) * 3.6).toFixed(0), 'vz', p.vel.z.toFixed(1), 'pitch', (e.pitch * 57.3).toFixed(0), 'roll', (e.roll * 57.3).toFixed(0), 'g', g.toFixed(2), 'power', r.power.toFixed(2), vis ? 'seen' : 'hidden', 'shots', shots, 'passes left', st.passesLeft);
}
console.log('most g', gmax.toFixed(1), '| lowest', minAgl.toFixed(0), 'm | shots', shots, '| fastest roll', (rollMax * 57.3).toFixed(0), 'deg/s | hidden', ((hiddenN / inN) * 100).toFixed(0), '% of the time within 6 km');
