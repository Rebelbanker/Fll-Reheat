// Helicopters on paper and in the air against the published figures. npx vite-node tools/lab/helo.ts
import { aircraftById } from '../../src/data/aircraft';
import { heloLevelPowerW, heloPowerAvailableW, newHeloState, rotorOf, stepHelo } from '../../src/sim/combat/heloFlight';
const KG: Record<string, number> = { 'mi-24v': 11000, 'ka-27': 11000, 'mi-8': 11100, 'hh-3e': 9000 };
const PUB: Record<string, string> = { 'mi-24v': '335 km/h, 12.5 m/s, hover 1500/2200, ceiling 4500', 'ka-27': '270, ceiling 5000', 'mi-8': '250, 4.5 m/s, hover 800, ceiling 4500', 'hh-3e': '265 km/h' };
for (const id of Object.keys(KG)) {
  const r = rotorOf(aircraftById(id)); const m = KG[id]!;
  let vmax = 0; for (let v = 30; v < 110; v++) if (heloLevelPowerW(r, m, v, 0) <= heloPowerAvailableW(r, 0)) vmax = v;
  const climbAt = (z: number) => { let b = -99; for (let v = 20; v < 70; v += 2) b = Math.max(b, (heloPowerAvailableW(r, z) - heloLevelPowerW(r, m, v, z)) / (m * 9.81)); return b; };
  const top = (f: (z: number) => boolean) => { let z = 0; while (z < 8000 && f(z)) z += 50; return z; };
  const econ = [...Array(70)].map((_, i) => i + 20).reduce((a, v) => (heloLevelPowerW(r, m, v, 300) + 0.33 * r.powerW) / v < (heloLevelPowerW(r, m, a, 300) + 0.33 * r.powerW) / a ? v : a, 20);
  console.log(id.padEnd(7), `max ${(vmax * 3.6).toFixed(0)} km/h, climb ${climbAt(0).toFixed(1)} m/s, hover ${top((z) => heloLevelPowerW(r, m, 0, z) < heloPowerAvailableW(r, z))} m (near ground ${top((z) => heloLevelPowerW(r, m, 0, z, 0, 2) < heloPowerAvailableW(r, z))}), ceiling ${top((z) => climbAt(z) > 0.5)} m, best range at ${(econ * 3.6).toFixed(0)} km/h`, '| published', PUB[id]);
}
// In the air: from standstill to 75 m/s, a half turn, and a stop.
const r = rotorOf(aircraftById('mi-24v'));
let p = { pos: { x: 0, y: 0, z: 100 }, vel: { x: 0, y: 0, z: 0 } }; const h = newHeloState(p.vel, 0);
const dt = 1 / 60; let t = 0;
const run = (s: number, cmd: Parameters<typeof stepHelo>[4], stop?: () => boolean) => { const t0 = t; while (t - t0 < s && !stop?.()) { p = stepHelo(h, r, 11000, p, cmd, () => 0, dt); t += dt; } return t - t0; };
const V = () => Math.hypot(p.vel.x, p.vel.y);
console.log('0 to 70 m/s in', run(90, { goal: { x: 0, y: 1e6, z: 100 }, speedMs: 75, clearM: 25 }, () => V() > 70).toFixed(0), 's, height', p.pos.z.toFixed(0));
console.log('half turn in', run(60, { goal: { x: 0, y: -1e6, z: 100 }, speedMs: 75, clearM: 25, hard: true }, () => p.vel.y < -0.97 * V()).toFixed(0), 's, speed', V().toFixed(0), 'height', p.pos.z.toFixed(0));
const g = { x: p.pos.x, y: p.pos.y - 3000, z: 20 };
console.log('stop 3 km on in', run(200, { goal: g, speedMs: 75, clearM: 5, stop: true }, () => V() < 0.5 && Math.hypot(p.pos.x - g.x, p.pos.y - g.y) < 8).toFixed(0), 's, off by', Math.hypot(p.pos.x - g.x, p.pos.y - g.y).toFixed(1), 'm, height', p.pos.z.toFixed(0), 'power', h.power.toFixed(2));
const n = 200000; const t0 = performance.now(); for (let i = 0; i < n; i++) p = stepHelo(h, r, 11000, p, { goal: { x: 0, y: 1e6, z: 100 }, speedMs: 75, clearM: 25 }, () => 0, 1e-4); console.log(((performance.now() - t0) / n * 1000).toFixed(2), 'microseconds a step');
