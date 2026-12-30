// The wind, checked over the real map of Iceland: `npx vite-node tools/wind-lab.ts [windFromDeg] [windMs]`.
// Prints the wind with height for some campaign hours, the shelter in the northern fjords, what a call costs and the biggest jump
// between neighbouring points, and writes a picture of the shelter map to dist/wind-shelter.ppm.
import { mkdirSync, writeFileSync } from 'node:fs';
import { MountainWind, WeatherSystem, generateWeatherMap, makeSynopticModel, meanWindAt, weatherStateFromSynoptic, frictionDepthM } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { WorldGrid, type WorldIndex } from '../src/world/grid';
import { decodeHeights } from '../src/world/heights';

const from = Number(process.argv[2] ?? 200);
const speed = Number(process.argv[3] ?? 15);
const src = new FileBlobSource('world');
const index = JSON.parse(new TextDecoder().decode((await src.fetchBlob('index.js'))!)) as WorldIndex;
const grid = new WorldGrid(index);
const cols = grid.nx * index.coarseCells + 1;
const rows = grid.ny * index.coarseCells + 1;
const data = await decodeHeights((await src.fetchBlob('coarse.js'))!, rows, cols, index);
let t0 = performance.now();
const hills = new MountainWind({ data, cols, rows, stepM: index.coarseM, westM: grid.x0, northM: grid.y1 });
console.log(`shelter maps built in ${(performance.now() - t0).toFixed(1)} ms`);
const ground = (x: number, y: number) => Math.max(0, data[Math.round((grid.y1 - y) / index.coarseM) * cols + Math.round((x - grid.x0) / index.coarseM)] ?? 0);
const kt = (v: number) => (v * 1.943844).toFixed(0).padStart(3);
const brg = (e: number, n: number) => (((Math.atan2(-e, -n) * 180) / Math.PI + 360) % 360).toFixed(0).padStart(3, '0');

console.log('\nWind with height over Keflavik (deg/kt) at 33 ft, 1000, 2000, 3000, 5000, 10000, 18000, 30000, 40000, 50000 ft');
const model = makeSynopticModel({ seed: 1986, origin: { lat: 63.985, lon: -22.6056 } });
const peaks: number[] = [];
for (let h = 0; h < 2400; h += 6) {
  const s = weatherStateFromSynoptic(model, h, 0, 0);
  peaks.push(s.upperWindMs * 1.943844);
  if (h % 240 === 0) {
    console.log(`${String(h).padStart(5)} h ${s.id.padEnd(9)} layer ${frictionDepthM(s.windMs, s.layers[0]!.puff).toFixed(0).padStart(4)} m  ` + [10, 305, 610, 914, 1524, 3048, 5486, 9144, 12192, 15240].map((z) => { const w = meanWindAt(s, z); return `${w.fromDeg.toFixed(0).padStart(3, '0')}/${kt(w.speed)}`; }).join('  '));
  }
}
peaks.sort((a, b) => a - b);
console.log(`jet stream over Keflavik, kt: lightest ${peaks[0]!.toFixed(0)}, middle ${peaks[peaks.length >> 1]!.toFixed(0)}, 9 in 10 below ${peaks[Math.floor(peaks.length * 0.9)]!.toFixed(0)}, strongest ${peaks.at(-1)!.toFixed(0)}`);

// Home column and map agree at the airfield.
const hs = weatherStateFromSynoptic(model, 480, 0, 0);
const sys = new WeatherSystem(hs, undefined, generateWeatherMap({ seed: 1986, model, anchorPreset: null, hour: 480 }));
console.log('state against map at 9,000 m:', hs.upperWindMs.toFixed(1), (({ east, north }) => Math.hypot(east, north).toFixed(1))(sys.steadyWindAt(0, 0, 9200)));
let across = '';
for (let e = -200_000; e <= 1_000_000; e += 100_000) { const w = sys.steadyWindAt(e, 100_000, 9200); across += ` ${brg(w.east, w.north)}/${kt(Math.hypot(w.east, w.north))}`; }
console.log('jet stream across the map, every 100 km:', across);

const ue = -Math.sin((from * Math.PI) / 180) * speed;
const un = -Math.cos((from * Math.PI) / 180) * speed;
const x0 = -60_000, y1 = 290_000, step = 1000, w = 500, h = 340;
const px = Buffer.alloc(w * h * 3);
let most = 0, up = -9, down = 9, gust = 0, inLee = 0, land = 0;
for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
  const x = x0 + c * step, y = y1 - r * step, g = ground(x, y);
  const m = hills.at(x, y, g + 60, ue, un);
  const i = (r * w + c) * 3;
  const f = m?.factor ?? 1;
  if (g > 1) { land++; if (f < 0.7) inLee++; }
  if (m) { most = Math.min(most || 1, f); up = Math.max(up, m.up); down = Math.min(down, m.up); gust = Math.max(gust, m.gustMs); }
  const base = g > 0.5 ? 0.45 + Math.min(g, 1600) / 3200 : 0.25;
  const s = Math.max(0, 1 - f) / 0.72;
  px[i] = 255 * base * (1 - s) + 20 * s ; if (f > 1) px[i] = Math.min(255, 255 * base + (f - 1) * 400); px[i + 1] = 255 * base * (1 - s) + 90 * s; px[i + 2] = 255 * base * (1 - s) + 255 * s;
}
mkdirSync('dist', { recursive: true });
writeFileSync('dist/wind-shelter.ppm', Buffer.concat([Buffer.from(`P6 ${w} ${h} 255\n`), px]));
console.log(`\nWind ${from}/${kt(speed)} kt, 200 ft above ground: ${((100 * inLee) / land).toFixed(0)}% of the land has lost 30% or more; least ${most.toFixed(2)}, updraught ${up.toFixed(1)}, sink ${down.toFixed(1)} m/s, gusts ${gust.toFixed(1)} m/s`);

// The biggest change over 10 m of flight, along low lines all over the country.
let jump = 0, jumpUp = 0, worst = "";
for (let k = 0; k < 40; k++) {
  let last = null as null | { factor: number; up: number };
  for (let d = 0; d < 400_000; d += 10) {
    const m = hills.at(d, k * 7000, 1700, ue, un) ?? { factor: 1, up: 0 };
    if (last) { if (Math.abs(m.factor - last.factor) > jump) { jump = Math.abs(m.factor - last.factor); worst = `${d},${k * 7000}`; } jumpUp = Math.max(jumpUp, Math.abs(m.up - last.up)); }
    last = m;
  }
}
console.log(`biggest change in 10 m: ${(jump * speed).toFixed(2)} m/s along, ${jumpUp.toFixed(2)} m/s up, worst near ${worst}`);

const time = (name: string, fn: (x: number, y: number) => unknown) => {
  for (let pass = 0; pass < 2; pass++) {
    t0 = performance.now();
    for (let i = 0; i < 200_000; i++) fn((i * 137) % 450_000, (i * 71) % 260_000);
    if (pass) console.log(`${name}: ${((performance.now() - t0) / 200).toFixed(2)} microseconds a call`);
  }
};
console.log('');
const g = { aglM: 60, land: true };
time('windAt without mountains', (x, y) => sys.windAt(x, y, 500, 10, g));
time('surface wind without mountains', (x, y) => sys.surfaceWindAt(x, y));
sys.mountains = hills;
time('windAt with mountains   ', (x, y) => sys.windAt(x, y, 500, 10, g));
time('surface wind with mountains   ', (x, y) => sys.shelteredSurfaceWindAt(x, y));
