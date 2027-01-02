// node sim.mjs config.json outdir : runs Fire Pro's solver on a software graphics chip and writes each frame as dense half floats (smoke, heat, flame)
import { create, globals } from 'webgpu'; import fs from 'node:fs';
Object.assign(globalThis, globals);
const { FluidSimulation, DEFAULT_FLAME_SETTINGS } = await import('./lib/engine.mjs');
const c = JSON.parse(fs.readFileSync(process.argv[2])); const out = process.argv[3]; fs.mkdirSync(out, { recursive: true });
const gpu = create(['enable-dawn-features=allow_unsafe_apis']); const ad = await gpu.requestAdapter();
const dev = await ad.requestDevice({ requiredFeatures: ['shader-f16', 'float32-filterable'].filter((f) => ad.features.has(f)), requiredLimits: { maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize, maxBufferSize: ad.limits.maxBufferSize, maxStorageBuffersPerShaderStage: ad.limits.maxStorageBuffersPerShaderStage, maxStorageTexturesPerShaderStage: ad.limits.maxStorageTexturesPerShaderStage, maxTextureDimension3D: 2048 } });
let bad = 0; dev.addEventListener?.('uncapturederror', (e) => { if (bad++ < 5) console.log('GPU', String(e.error.message).slice(0, 600)); });
const f = await FluidSimulation.create(dev, { voxelSize: c.voxel, velocityDivisor: c.velDiv ?? 2, brickSize: 16, smokeDivisor: c.smokeDiv ?? 1, scalarMacCormack: true });
f.cutoff = .03; f.voxelBudget = c.maxVoxels ?? 6e6; f.ground = true;
const lo = c.box.lo, n = c.box.hi.map((h, a) => Math.round((h - lo[a]) / c.voxel));
const half = (h) => { const e = (h >> 10) & 31, m = h & 1023; return e === 0 ? m * 2 ** -24 : e === 31 ? 0 : (1 + m / 1024) * 2 ** (e - 15); };
const LUT = new Float32Array(65536); for (let i = 0; i < 32768; i++) LUT[i] = half(i);
async function grab(tex) {
  const row = Math.ceil(tex.width * 8 / 256) * 256; const b = dev.createBuffer({ size: row * tex.height * tex.depthOrArrayLayers, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const e = dev.createCommandEncoder(); e.copyTextureToBuffer({ texture: tex }, { buffer: b, bytesPerRow: row, rowsPerImage: tex.height }, [tex.width, tex.height, tex.depthOrArrayLayers]); dev.queue.submit([e.finish()]);
  await b.mapAsync(GPUMapMode.READ); const a = new Uint16Array(b.getMappedRange().slice(0)); b.destroy(); return { a, row: row / 2, h: tex.height };
}
async function dump(i) {
  const cnt = f.tiles.capacity * 64, b = dev.createBuffer({ size: cnt * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); const e = dev.createCommandEncoder(); e.copyBufferToBuffer(f.tiles.pages, 0, b, 0, cnt * 4); dev.queue.submit([e.finish()]);
  await b.mapAsync(GPUMapMode.READ); const pages = new Int32Array(b.getMappedRange().slice(0)); b.destroy();
  const F = await grab(f.field); const o = new Float32Array(n[0] * n[1] * n[2] * 3); const base = lo.map((l) => Math.round(l / c.voxel)); let outside = 0, pk = [0, 0, 0];
  for (let id = 0; id < cnt; id++) { const tile = f.directory.coordinates[id >> 6], p = pages[id]; if (!tile || p < 0) continue; const l = id & 63; const br = [l & 3, (l >> 2) & 3, l >> 4].map((v, a) => (tile[a] * 4 + v) * 16 - base[a]); const t = [(p & 255) * 17, ((p >> 8) & 255) * 17, (p >> 16) * 17];
    for (let z = 0; z < 16; z++) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const X = br[0] + x, Y = br[1] + y, Z = br[2] + z; const s = ((t[2] + z) * F.h + t[1] + y) * F.row + (t[0] + x) * 4; if (X < 0 || Y < 0 || Z < 0 || X >= n[0] || Y >= n[1] || Z >= n[2]) { if (LUT[F.a[s]] > .05) outside++; continue; } const d = ((Z * n[1] + Y) * n[0] + X) * 3; for (let k = 0; k < 3; k++) { const v = LUT[F.a[s + k]]; o[d + k] = v; if (v > pk[k]) pk[k] = v; } } }
  fs.writeFileSync(`${out}/${String(i).padStart(3, '0')}.f32`, o); return { outside, pk: pk.map((v) => +v.toFixed(2)) };
}
const g = (s) => ({ outwardSpeed: 0, velocity: [0, 0, 0], velocityResponse: 0, fuelRate: 0, ...s });
const ramps = DEFAULT_FLAME_SETTINGS.ramps; const t0 = Date.now(); let frame = 0; const every = c.every, warm = c.warm; const rnd = (i, k) => { const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return s - Math.floor(s); };
for (let s = 0; frame < c.frames; s++) {
  const t = s / 60;
  const sources = c.sources.map((q, i) => { const w = q.flicker ? 1 - q.flicker * (.5 + .5 * Math.sin(t * (2 + 3 * rnd(i, 1)) + 6.28 * rnd(i, 2)) * Math.sin(t * 1.3 * (1 + rnd(i, 3)) + i)) : 1; return g({ ...q, id: `s${i}`, heatRate: q.heatRate * w, smokeRate: q.smokeRate * w, size: q.size.map((v) => v * (.75 + .25 * w)) }); });
  const forces = c.forces.map((q) => ({ vector: [0, 0, 0], center: [0, 0, 0], strength: 0, scale: 1, lift: 0, inward: 0, ...q }));
  f.step({ simulation: c.simulation, combustion: { ...c.flame, ramps }, fuel: { enabled: false, ignitionHeat: .5, burnRate: 4 }, sources, forces, colliders: c.colliders }, 1 / 60);
  await dev.queue.onSubmittedWorkDone(); await new Promise((r) => setImmediate(r));
  if (s % 30 === 0) console.log(`step ${s} ${((Date.now() - t0) / 1000).toFixed(0)}s bricks ${f.activeBrickCount} limited ${f.poolLimited}`);
  if (s >= warm && (s - warm) % every === 0) { const r = await dump(frame); if (frame % 8 === 0) console.log('frame', frame, JSON.stringify(r)); frame++; }
}
fs.writeFileSync(`${out}/info.json`, JSON.stringify({ n, voxel: c.voxel, lo, frames: frame, dt: every / 60 })); process.exit(0);
