import { clamp, lerp, smoothstep } from './vec';

// Synoptic Iceland & North Atlantic 2D weather map (pure simulation, zero DOM/Three.js).
//
// Generates a plausible meteorological pressure & frontal field across the entire 1,400 km x 900 km theatre
// (Keflavik -> East Iceland -> 200 NM offshore Norwegian Sea / GIUK Gap).
// The map anchors the takeoff airfield to the selected/rolled starting preset (e.g. Clear or Fair at Keflavik),
// while placing realistic approaching frontal rain bands, convective shower belts, pre-frontal cirrus canopies,
// and clear high-pressure ridges elsewhere across the theatre — so you can take off in sunshine and fly straight
// into an active North Atlantic weather front (or break out of a storm into clear skies).
//
// Texture layout (RGBA Uint8Array, WX_MAP_W x WX_MAP_H, bilinearly sampled on both CPU and GPU):
//   R = local low/mid cloud cover (0 clear .. 1 solid overcast)
//   G = local precipitation / storm intensity (0 dry .. 1 heavy frontal rain/storm)
//   B = local cloud regime / puffiness (0 layered frontal stratus .. 1 towering convective cumulus)
//   A = local high-altitude cirrus veil (0 clear .. 1 dense pre-frontal cirrus canopy)

export const WX_MAP_W = 128;
export const WX_MAP_H = 96;
export const WX_MAP_MIN_E = -300_000;
export const WX_MAP_MAX_E = 1_100_000;
export const WX_MAP_MIN_N = -300_000;
export const WX_MAP_MAX_N = 600_000;
export const WX_MAP_SPAN_E = WX_MAP_MAX_E - WX_MAP_MIN_E;
export const WX_MAP_SPAN_N = WX_MAP_MAX_N - WX_MAP_MIN_N;

export interface WeatherMapOptions {
  /** Deterministic seed (e.g. campaign seed + turn, or free-flight seed). */
  seed: number;
  /** Starting preset id anchored at takeoff ('clear' | 'fair' | 'showers' | 'overcast' | 'rain' | 'storm'). */
  anchorPreset: string;
  /** Takeoff / anchor position in theatre metres (east, north of Keflavik). Defaults to (0, 0). */
  anchorEastM?: number;
  anchorNorthM?: number;
}

export interface WeatherMapSample {
  /** Local low/mid cloud cover (0..1). */
  cover: number;
  /** Local frontal rain / storm intensity (0..1). */
  precip: number;
  /** Local convective puffiness (0 stratus .. 1 cumulus). */
  puff: number;
  /** Local high-altitude cirrus cover (0..1). */
  highCover: number;
  /** Derived local wind-speed multiplier (~0.75 in calm ridge .. ~1.55 in storm front). */
  windFactor: number;
  /** Derived local haze multiplier (~0.65 in clear air .. ~2.6 in frontal rain). */
  hazeFactor: number;
}

export interface WeatherMap {
  readonly width: number;
  readonly height: number;
  readonly minEastM: number;
  readonly minNorthM: number;
  readonly spanEastM: number;
  readonly spanNorthM: number;
  readonly seed: number;
  readonly anchorPreset: string;
  /** RGBA bytes (width * height * 4), row 0 = south (minNorthM), col 0 = west (minEastM). */
  readonly data: Uint8Array;
}

interface AnchorTarget {
  cover: number;
  precip: number;
  puff: number;
  highCover: number;
}

const ANCHOR_TARGETS: Record<string, AnchorTarget> = {
  clear:    { cover: 0.04, precip: 0.00, puff: 0.85, highCover: 0.20 },
  fair:     { cover: 0.34, precip: 0.00, puff: 0.92, highCover: 0.30 },
  showers:  { cover: 0.62, precip: 0.55, puff: 0.78, highCover: 0.38 },
  overcast: { cover: 0.94, precip: 0.30, puff: 0.14, highCover: 0.45 },
  rain:     { cover: 0.98, precip: 0.80, puff: 0.08, highCover: 0.60 },
  storm:    { cover: 1.00, precip: 1.00, puff: 0.30, highCover: 0.75 },
};

const hash2 = (x: number, y: number, seed: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const rngFrom = (seed: number) => {
  let s = (seed | 0) ^ 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

function vnoise(x: number, y: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = lerp(hash2(x0, y0, seed), hash2(x0 + 1, y0, seed), sx);
  const b = lerp(hash2(x0, y0 + 1, seed), hash2(x0 + 1, y0 + 1, seed), sx);
  return lerp(a, b, sy);
}

function fbm2(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(x * freq, y * freq, seed + o * 47);
    norm += amp;
    amp *= 0.52;
    freq *= 2.03;
  }
  return sum / norm;
}

/**
 * Generates a realistic synoptic North Atlantic weather map across Iceland and the GIUK Gap.
 * Anchors `(anchorEastM, anchorNorthM)` cleanly to `anchorPreset` while placing plausible frontal bands,
 * storm troughs, convective shower belts, and clear high-pressure ridges across the surrounding theatre.
 */
export function generateWeatherMap(opts: WeatherMapOptions): WeatherMap {
  const seed = (opts.seed | 0) || 1986;
  const rng = rngFrom(seed);
  const anchorE = opts.anchorEastM ?? 0;
  const anchorN = opts.anchorNorthM ?? 0;
  const target = ANCHOR_TARGETS[opts.anchorPreset] ?? ANCHOR_TARGETS.showers!;
  const isClearish = opts.anchorPreset === 'clear' || opts.anchorPreset === 'fair';
  const isStormy = opts.anchorPreset === 'overcast' || opts.anchorPreset === 'rain' || opts.anchorPreset === 'storm';

  // Primary synoptic cold/occluded front orientation (classic North Atlantic SW-NE or WSW-ENE frontal band).
  const frontAngle = (20 + rng() * 55) * (Math.PI / 180); // normal points roughly ENE..SSE
  const fnx = Math.cos(frontAngle);
  const fny = Math.sin(frontAngle);
  const ftx = -fny;
  const fty = fnx;

  // Place the primary frontal trough relative to takeoff so the pilot can always encounter changing weather along a flight!
  // Clear/Fair takeoff: front lies 135..235 km downrange (mostly east/northeast across Iceland & Norwegian Sea).
  // Overcast/Rain/Storm takeoff: front sits right over takeoff, with a post-frontal clearing ridge 180..290 km out.
  // Showers takeoff: front lies 140..240 km east/north, with a clear ridge behind it.
  const frontOffsetM = isStormy
    ? (rng() - 0.5) * 90_000
    : (145_000 + rng() * 95_000);
  const frontHalfWidthM = 85_000 + rng() * 55_000;
  const frontCurvature = (rng() - 0.5) * 0.0000014; // gentle synoptic frontal wave bend

  // Secondary convective shower cell cluster (post-frontal instability over sea or highlands).
  const showerDistM = 175_000 + rng() * 240_000;
  const showerAng = isClearish ? (-0.35 + rng() * 1.1) : (rng() * Math.PI * 2);
  const showerE = anchorE + Math.cos(showerAng) * showerDistM;
  const showerN = anchorN + Math.sin(showerAng) * showerDistM;
  const showerRadM = 120_000 + rng() * 75_000;

  // High-pressure clear ridge center.
  const ridgeDistM = isClearish ? (rng() * 35_000) : (230_000 + rng() * 190_000);
  const ridgeAng = isClearish ? rng() * Math.PI * 2 : (frontAngle + Math.PI * (0.7 + rng() * 0.6));
  const ridgeE = anchorE + Math.cos(ridgeAng) * ridgeDistM;
  const ridgeN = anchorN + Math.sin(ridgeAng) * ridgeDistM;
  const ridgeRadM = 140_000 + rng() * 80_000;

  // Distant offshore Atlantic storm system (over the 200 NM east maritime strike corridor).
  const offE = 460_000 + rng() * 320_000;
  const offN = -60_000 + rng() * 360_000;
  const offRadM = 170_000 + rng() * 110_000;
  const offStrength = 0.55 + rng() * 0.45;

  const data = new Uint8Array(WX_MAP_W * WX_MAP_H * 4);
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(clamp(v, 0, 1) * 255)));

  for (let row = 0; row < WX_MAP_H; row++) {
    const northM = WX_MAP_MIN_N + ((row + 0.5) / WX_MAP_H) * WX_MAP_SPAN_N;
    for (let col = 0; col < WX_MAP_W; col++) {
      const eastM = WX_MAP_MIN_E + ((col + 0.5) / WX_MAP_W) * WX_MAP_SPAN_E;

      // Multi-scale turbulent domain warp gives scalloped, realistic synoptic cloud boundaries.
      const wx = eastM / 220_000;
      const wy = northM / 220_000;
      const warpE = (fbm2(wx + 3.1, wy + 1.7, seed + 11, 3) - 0.5) * 95_000;
      const warpN = (fbm2(wx + 8.4, wy - 4.2, seed + 29, 3) - 0.5) * 95_000;
      const pe = eastM + warpE;
      const pn = northM + warpN;

      // 1. Broad synoptic moisture background (smooth North Atlantic variability).
      const bg = fbm2(pe / 340_000 + 1.2, pn / 340_000 - 2.3, seed + 73, 4);
      const fine = fbm2(eastM / 95_000, northM / 95_000, seed + 137, 3);

      // 2. Curved primary frontal band (distance along normal from the frontal axis).
      const relE = pe - anchorE;
      const relN = pn - anchorN;
      const along = relE * ftx + relN * fty;
      const across = relE * fnx + relN * fny - frontOffsetM - along * along * frontCurvature;
      const frontBand = Math.exp(-Math.pow(across / frontHalfWidthM, 2));
      // Pre-frontal high cirrus shield extends 110 km AHEAD of the main rain band (classic warm-front herald!).
      const preCirrus = Math.exp(-Math.pow((across + frontHalfWidthM * 0.85) / (frontHalfWidthM * 1.15), 2)) * 0.78;
      // Sharp active rain line sits along the cold-front core.
      const frontRain = Math.exp(-Math.pow((across - frontHalfWidthM * 0.1) / (frontHalfWidthM * 0.52), 2)) * (0.65 + 0.35 * fine);

      // 3. Post-frontal convective shower belt.
      const dShower = Math.hypot(pe - showerE, pn - showerN) / showerRadM;
      const showerZone = Math.exp(-dShower * dShower);

      // 4. Offshore maritime low over the Norwegian Sea / GIUK Gap.
      const dOff = Math.hypot(pe - offE, pn - offN) / offRadM;
      const offZone = Math.exp(-dOff * dOff) * offStrength;

      // 5. High-pressure clear ridge suppresses low cloud & rain.
      const dRidge = Math.hypot(pe - ridgeE, pn - ridgeN) / ridgeRadM;
      const ridgeZone = Math.exp(-dRidge * dRidge);

      // Combine synoptic elements into local meteorological state.
      let cover = 0.24 + (bg - 0.45) * 0.65 + frontBand * 0.78 + showerZone * 0.48 + offZone * 0.72 - ridgeZone * 0.68;
      cover = clamp(cover + (fine - 0.5) * 0.16, 0, 1);

      let precip = frontRain * 0.88 + offZone * (0.45 + 0.4 * fine) + showerZone * smoothstep(0.45, 0.85, fine) * 0.62 - ridgeZone * 0.75;
      precip = clamp(precip * smoothstep(0.45, 0.78, cover), 0, 1);

      // Layered stratus inside frontal cores; puffy convective cumulus in fair/showery air behind the front.
      const frontalness = clamp(frontBand * 0.85 + offZone * 0.7, 0, 1);
      let puff = lerp(0.88, 0.14, frontalness) + showerZone * 0.25 + (fine - 0.5) * 0.16;
      puff = clamp(puff, 0.05, 0.98);

      let highCover = clamp(0.14 + bg * 0.32 + preCirrus + frontBand * 0.45 + offZone * 0.4 - ridgeZone * 0.25, 0, 1);

      // 6. Smooth takeoff anchor guarantee: ensures the departure airfield matches the chosen/rolled starting preset
      //    while blending seamlessly into the surrounding synoptic weather map beyond ~70-125 km.
      const distAnchor = Math.hypot(eastM - anchorE, northM - anchorN);
      const anchorW = 1 - smoothstep(42_000, 128_000, distAnchor);
      if (anchorW > 0.001) {
        cover = lerp(cover, target.cover, anchorW);
        precip = lerp(precip, target.precip, anchorW);
        puff = lerp(puff, target.puff, anchorW);
        highCover = lerp(highCover, target.highCover, anchorW);
      }

      const idx = (row * WX_MAP_W + col) * 4;
      data[idx] = toByte(cover);
      data[idx + 1] = toByte(precip);
      data[idx + 2] = toByte(puff);
      data[idx + 3] = toByte(highCover);
    }
  }

  return {
    width: WX_MAP_W,
    height: WX_MAP_H,
    minEastM: WX_MAP_MIN_E,
    minNorthM: WX_MAP_MIN_N,
    spanEastM: WX_MAP_SPAN_E,
    spanNorthM: WX_MAP_SPAN_N,
    seed,
    anchorPreset: opts.anchorPreset,
    data,
  };
}

/** Bilinearly samples the synoptic weather map at theatre position (eastM, northM), accounting for gentle synoptic drift. */
export function sampleWeatherMap(
  map: WeatherMap,
  eastM: number,
  northM: number,
  driftEastM = 0,
  driftNorthM = 0,
): WeatherMapSample {
  const u = clamp((eastM - driftEastM - map.minEastM) / map.spanEastM, 0, 1);
  const v = clamp((northM - driftNorthM - map.minNorthM) / map.spanNorthM, 0, 1);
  const x = u * map.width - 0.5;
  const y = v * map.height - 0.5;
  const x0 = clamp(Math.floor(x), 0, map.width - 1);
  const y0 = clamp(Math.floor(y), 0, map.height - 1);
  const x1 = Math.min(x0 + 1, map.width - 1);
  const y1 = Math.min(y0 + 1, map.height - 1);
  const fx = clamp(x - Math.floor(x), 0, 1);
  const fy = clamp(y - Math.floor(y), 0, 1);

  const d = map.data;
  const w = map.width;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;

  const bilerp = (ch: number) => {
    const a = d[i00 + ch]! * (1 - fx) + d[i10 + ch]! * fx;
    const b = d[i01 + ch]! * (1 - fx) + d[i11 + ch]! * fx;
    return (a * (1 - fy) + b * fy) / 255;
  };

  const cover = bilerp(0);
  const precip = bilerp(1);
  const puff = bilerp(2);
  const highCover = bilerp(3);
  const windFactor = clamp(0.78 + cover * 0.24 + precip * 0.52, 0.72, 1.65);
  // Keep dry skies crisp; only thicken atmospheric haze appreciably inside precipitation & low overcast fronts.
  const hazeFactor = clamp(0.60 + cover * 0.32 + precip * 1.55, 0.58, 2.45);
  return { cover, precip, puff, highCover, windFactor, hazeFactor };
}

/** Plain-English local meteorological condition for the current aircraft position on the weather map. */
export function describeLocalWeather(s: WeatherMapSample): string {
  if (s.precip >= 0.72) return 'Storm front';
  if (s.precip >= 0.42) return s.puff > 0.5 ? 'Heavy showers' : 'Frontal rain';
  if (s.precip >= 0.16) return s.puff > 0.48 ? 'Passing showers' : 'Overcast and drizzle';
  if (s.cover >= 0.82) return 'Overcast deck';
  if (s.cover >= 0.52) return 'Broken cumulus';
  if (s.cover >= 0.22) return 'Fair, scattered cumulus';
  return 'Clear sky';
}
