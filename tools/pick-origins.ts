// Finds where in the cloud pattern to start each weather so the airfield begins in a good spot (sun on the runway, cloud around it, a shower in
// view for the showery weathers). Run: npx tsx tools/pick-origins.ts   -> prints suggested originEastM / originNorthM for each preset.
import { WEATHER_PRESETS, WeatherSystem, cloneWeather, makeCloudNoise } from '../src/sim';

const noise = makeCloudNoise();

const SUN = { x: -0.55, y: -0.72, z: 0.42 };
const norm = Math.hypot(SUN.x, SUN.y, SUN.z);
const sun = { x: SUN.x / norm, y: SUN.y / norm, z: SUN.z / norm };

for (const id of ['fair', 'showers']) {
  const base = WEATHER_PRESETS.find((p) => p.id === id)!;
  let best: { e: number; n: number; score: number; detail: string } | null = null;
  for (let e = -24000; e <= 24000; e += 1500) {
    for (let n = -24000; n <= 24000; n += 1500) {
      const w = cloneWeather(base);
      w.originEastM = e;
      w.originNorthM = n;
      const sys = new WeatherSystem(w, noise);
      // Sun on the airfield now, and along the first minutes of the climb-out (to the west).
      const here = sys.sunTransmission(0, 0, 30, sun);
      const climb = sys.sunTransmission(-6000, -1500, 900, sun);
      // Cloud in the sky around: share of ground points within 12 km with low cloud overhead, and how many beyond 3 km.
      let cloudy = 0;
      let total = 0;
      let rainy = 0;
      for (let dx = -12000; dx <= 12000; dx += 1500) {
        for (let dy = -12000; dy <= 12000; dy += 1500) {
          const r = Math.hypot(dx, dy);
          if (r > 12000) continue;
          total++;
          if (sys.columnAt(0, dx, dy) > 0.25) cloudy++;
          if (r > 3000 && sys.rainAt(dx, dy, 150) > 0.3) rainy++;
        }
      }
      const share = cloudy / total;
      const overhead = sys.columnAt(0, 0, 0) + sys.columnAt(0, -3000, 0) * 0.5;
      let score = 0;
      score -= here < 0.9 ? 10 : 0;
      score -= climb < 0.5 ? 2 : 0;
      score -= Math.abs(share - base.layers[0]!.cover) * 6;
      score -= overhead * 3;
      if (id === 'showers') score += Math.min(rainy, 4) * 0.8 - (sys.rainAt(0, 0, 100) > 0.05 ? 6 : 0);
      if (!best || score > best.score) best = { e, n, score, detail: `sun here ${here.toFixed(2)} climb ${climb.toFixed(2)} cloudy ${share.toFixed(2)} rainyPts ${rainy}` };
    }
  }
  console.log(id, best);
}
