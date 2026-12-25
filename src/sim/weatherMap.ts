import type { GeoOrigin } from './geo';
import { findSynopticHour, makeSynopticModel, sampleSynoptic, steeringAt, synopticScene, type SynopticModel, type SynopticSample } from './synoptic';
import { DEG, clamp, lerp, smoothstep } from './vec';
import { THERMAL_REACH_M, jetStreamWind } from './windLayers';

// The weather of one flight as a picture: the big moving weather of synoptic.ts at one hour, drawn onto a 1,400 km x 900 km grid that the
// simulation and the graphics card both read. During the flight the whole picture is carried along at the speed of the weather system over
// the home airfield; the next mission draws a new picture for its own hour, so the weather carries on where it was.
//
// Two ways to use it. A campaign draws its own hour as it is. A single flight whose weather the player picked looks for an hour with that
// weather at the take-off airfield, and holds the picked weather exactly within about 40 km of it (the anchor).
//
// Texture layout (RGBA Uint8Array, WX_MAP_W x WX_MAP_H, bilinearly sampled on both CPU and GPU):
//   R = local low/mid cloud cover (0 clear .. 1 solid overcast)
//   G = local precipitation / storm intensity (0 dry .. 1 heavy frontal rain/storm)
//   B = local cloud regime / puffiness (0 layered frontal stratus .. 1 towering convective cumulus)
//   A = local high-altitude cirrus veil (0 clear .. 1 dense pre-frontal cirrus canopy)

/** About 5.5 km a texel, so the back edge of a cold front is a sharp line and not a slow fade. */
export const WX_MAP_W = 256;
export const WX_MAP_H = 192;
export const WX_MAP_MIN_E = -300_000;
export const WX_MAP_MAX_E = 1_100_000;
export const WX_MAP_MIN_N = -300_000;
export const WX_MAP_MAX_N = 600_000;
export const WX_MAP_SPAN_E = WX_MAP_MAX_E - WX_MAP_MIN_E;
export const WX_MAP_SPAN_N = WX_MAP_MAX_N - WX_MAP_MIN_N;

/** Keflavik, the origin of the Iceland map. */
const DEFAULT_ORIGIN: GeoOrigin = { lat: 63.985, lon: -22.6056 };

export interface WeatherMapOptions {
  /** Deterministic seed (e.g. campaign seed, or free-flight seed). Not used when `model` is given. */
  seed: number;
  /** Weather picked for take-off, held exactly around the airfield ('clear', 'fair', 'showers', ...). Null: take the hour as it is. */
  anchorPreset: string | null;
  /** Takeoff / anchor position in theatre metres (east, north of the home airfield). Defaults to (0, 0). */
  anchorEastM?: number;
  anchorNorthM?: number;
  /** Bearing and speed (m/s) of the picked weather's wind, held around the airfield like the rest of it. */
  windFromDeg?: number;
  windMs?: number;
  /** The weather systems to draw, and the hour on their clock. Without an hour, one that suits `anchorPreset` is looked for. */
  model?: SynopticModel;
  hour?: number;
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
  /** Local wind speed against the wind at the take-off airfield (1 = the same). */
  windFactor: number;
  /** Derived local haze multiplier (~0.65 in clear air .. ~2.6 in frontal rain). */
  hazeFactor: number;
  /** How far the wind here is turned clockwise from the wind at the take-off airfield, degrees (-180..180). */
  veerDeg: number;
  /** Air temperature at sea level, Celsius. */
  tempC: number;
  /** The jet-stream wind over the place (at JET_CORE_M), m/s east and north. */
  jetE: number;
  jetN: number;
  /** 1 where the weather is the chosen take-off weather, 0 where the map alone decides. */
  anchorShare: number;
}

export interface WeatherMap {
  readonly width: number;
  readonly height: number;
  readonly minEastM: number;
  readonly minNorthM: number;
  readonly spanEastM: number;
  readonly spanNorthM: number;
  readonly seed: number;
  readonly anchorPreset: string | null;
  /** The weather systems this picture was drawn from, and the hour on their clock. */
  readonly model: SynopticModel;
  readonly hour: number;
  /** How the picture moves during the flight, m/s east and north. */
  readonly driftEastMs: number;
  readonly driftNorthMs: number;
  /** The surface wind at the take-off airfield, that `windFactor` and `veerDeg` are measured against. */
  readonly baseWindMs: number;
  readonly baseWindFromDeg: number;
  /** RGBA bytes (width * height * 4), row 0 = south (minNorthM), col 0 = west (minEastM). */
  readonly data: Uint8Array;
  /** For the simulation only, four signed bytes a texel: wind east and north (m/s times 3), temperature (Celsius times 6), anchor share times 127. */
  readonly air: Int8Array;
  /** For the simulation only, two signed bytes a texel: the jet-stream wind, east and north (m/s times 1.6). */
  readonly jet: Int8Array;
}

/** The lightest wind a weather may have, m/s: a dead calm would leave the local wind nothing to be measured against. */
export const MIN_BASE_WIND_MS = 2.5;

interface AnchorTarget {
  cover: number;
  precip: number;
  puff: number;
  highCover: number;
}

const ANCHOR_TARGETS: Record<string, AnchorTarget> = {
  clear:    { cover: 0.04, precip: 0.00, puff: 0.85, highCover: 0.20 },
  fair:     { cover: 0.34, precip: 0.00, puff: 0.92, highCover: 0.30 },
  showers:  { cover: 0.56, precip: 0.55, puff: 0.78, highCover: 0.38 },
  overcast: { cover: 0.94, precip: 0.30, puff: 0.14, highCover: 0.45 },
  rain:     { cover: 0.98, precip: 0.80, puff: 0.08, highCover: 0.60 },
  storm:    { cover: 1.00, precip: 1.00, puff: 0.30, highCover: 0.75 },
  thunder:  { cover: 0.38, precip: 0.15, puff: 0.95, highCover: 0.42 },
};

/** Draws the weather systems of one hour onto the grid. */
export function generateWeatherMap(opts: WeatherMapOptions): WeatherMap {
  const seed = (opts.seed | 0) || 1986;
  const anchorE = opts.anchorEastM ?? 0;
  const anchorN = opts.anchorNorthM ?? 0;
  const model = opts.model ?? makeSynopticModel({ seed, origin: DEFAULT_ORIGIN });
  const target = opts.anchorPreset === null ? null : ANCHOR_TARGETS[opts.anchorPreset] ?? ANCHOR_TARGETS.showers!;
  const hour = opts.hour ?? (opts.anchorPreset === null ? 0 : findSynopticHour(model, opts.anchorPreset, anchorE, anchorN, opts.windFromDeg));
  const scene = synopticScene(model, hour);

  const home = sampleSynoptic(scene, anchorE, anchorN);
  const homeFrom = Math.atan2(-home.windE, -home.windN) / DEG;
  const baseWindFromDeg = ((((target ? opts.windFromDeg ?? homeFrom : homeFrom) % 360) + 360) % 360);
  const baseWindMs = Math.max(MIN_BASE_WIND_MS, target ? opts.windMs ?? Math.hypot(home.windE, home.windN) : Math.hypot(home.windE, home.windN));
  const pickedE = -Math.sin(baseWindFromDeg * DEG) * baseWindMs;
  const pickedN = -Math.cos(baseWindFromDeg * DEG) * baseWindMs;

  const data = new Uint8Array(WX_MAP_W * WX_MAP_H * 4);
  const air = new Int8Array(WX_MAP_W * WX_MAP_H * 4);
  const toByte = (v: number) => Math.round(clamp(v, 0, 1) * 255);
  const toSigned = (v: number) => Math.round(clamp(v, -127, 127));

  for (let row = 0; row < WX_MAP_H; row++) {
    const northM = WX_MAP_MIN_N + ((row + 0.5) / WX_MAP_H) * WX_MAP_SPAN_N;
    for (let col = 0; col < WX_MAP_W; col++) {
      const eastM = WX_MAP_MIN_E + ((col + 0.5) / WX_MAP_W) * WX_MAP_SPAN_E;
      const s: SynopticSample = sampleSynoptic(scene, eastM, northM);
      const anchorW = target ? 1 - smoothstep(42_000, 128_000, Math.hypot(eastM - anchorE, northM - anchorN)) : 0;
      if (target && anchorW > 0.001) {
        s.cover = lerp(s.cover, target.cover, anchorW);
        s.precip = lerp(s.precip, target.precip, anchorW);
        s.puff = lerp(s.puff, target.puff, anchorW);
        s.highCover = lerp(s.highCover, target.highCover, anchorW);
        s.windE = lerp(s.windE, pickedE, anchorW);
        s.windN = lerp(s.windN, pickedN, anchorW);
      }
      const i = (row * WX_MAP_W + col) * 4;
      data[i] = toByte(s.cover);
      data[i + 1] = toByte(s.precip);
      data[i + 2] = toByte(s.puff);
      data[i + 3] = toByte(s.highCover);
      air[i] = toSigned(s.windE * 3);
      air[i + 1] = toSigned(s.windN * 3);
      air[i + 2] = toSigned(s.tempC * 6);
      air[i + 3] = toSigned(anchorW * 127);
    }
  }

  // The jet stream follows the change from warm to cold air across the map.
  const jet = new Int8Array(WX_MAP_W * WX_MAP_H * 2);
  const cellE = WX_MAP_SPAN_E / WX_MAP_W;
  const cellN = WX_MAP_SPAN_N / WX_MAP_H;
  const stepC = Math.round(THERMAL_REACH_M / cellE);
  const stepR = Math.round(THERMAL_REACH_M / cellN);
  const tempAt = (row: number, col: number) => air[(row * WX_MAP_W + col) * 4 + 2]! / 6;
  for (let row = 0; row < WX_MAP_H; row++) {
    const r0 = Math.max(row - stepR, 0);
    const r1 = Math.min(row + stepR, WX_MAP_H - 1);
    for (let col = 0; col < WX_MAP_W; col++) {
      const c0 = Math.max(col - stepC, 0);
      const c1 = Math.min(col + stepC, WX_MAP_W - 1);
      const i = row * WX_MAP_W + col;
      const w = jetStreamWind(
        air[i * 4]! / 3, air[i * 4 + 1]! / 3,
        (tempAt(row, c1) - tempAt(row, c0)) / ((c1 - c0) * cellE), (tempAt(r1, col) - tempAt(r0, col)) / ((r1 - r0) * cellN),
      );
      jet[i * 2] = toSigned(w.east * 1.6);
      jet[i * 2 + 1] = toSigned(w.north * 1.6);
    }
  }

  const drift = steeringAt(scene, anchorE, anchorN);
  return {
    width: WX_MAP_W,
    height: WX_MAP_H,
    minEastM: WX_MAP_MIN_E,
    minNorthM: WX_MAP_MIN_N,
    spanEastM: WX_MAP_SPAN_E,
    spanNorthM: WX_MAP_SPAN_N,
    seed: model.seed,
    anchorPreset: opts.anchorPreset,
    model,
    hour,
    driftEastMs: drift.east,
    driftNorthMs: drift.north,
    baseWindMs,
    baseWindFromDeg,
    data,
    air,
    jet,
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

  const a = map.air;
  const bilerpAir = (ch: number) => {
    const p = a[i00 + ch]! * (1 - fx) + a[i10 + ch]! * fx;
    const q = a[i01 + ch]! * (1 - fx) + a[i11 + ch]! * fx;
    return p * (1 - fy) + q * fy;
  };

  const j = map.jet;
  const bilerpJet = (ch: number) => {
    const p = j[i00 / 2 + ch]! * (1 - fx) + j[i10 / 2 + ch]! * fx;
    const q = j[i01 / 2 + ch]! * (1 - fx) + j[i11 / 2 + ch]! * fx;
    return p * (1 - fy) + q * fy;
  };

  const cover = bilerp(0);
  const precip = bilerp(1);
  const puff = bilerp(2);
  const highCover = bilerp(3);
  const windE = bilerpAir(0) / 3;
  const windN = bilerpAir(1) / 3;
  const windFactor = Math.hypot(windE, windN) / map.baseWindMs;
  const veerDeg = ((((Math.atan2(-windE, -windN) / DEG - map.baseWindFromDeg) % 360) + 540) % 360) - 180;
  // Keep dry skies crisp; only thicken atmospheric haze appreciably inside precipitation & low overcast fronts.
  const hazeFactor = clamp(0.60 + cover * 0.32 + precip * 1.55, 0.58, 2.45);
  return { cover, precip, puff, highCover, windFactor, hazeFactor, veerDeg, tempC: bilerpAir(2) / 6, jetE: bilerpJet(0) / 1.6, jetN: bilerpJet(1) / 1.6, anchorShare: bilerpAir(3) / 127 };
}

/** Plain-English local meteorological condition for a place. With a temperature it says snow where it is cold enough. */
export function describeLocalWeather(s: Pick<WeatherMapSample, 'cover' | 'precip' | 'puff'> & { tempC?: number }): string {
  const snow = s.tempC !== undefined && s.tempC < 1.2;
  if (s.precip >= 0.72) return s.puff > 0.6 ? (snow ? 'Heavy snow showers' : 'Heavy showers') : snow ? 'Heavy snow' : 'Storm front';
  if (s.precip >= 0.42) return s.puff > 0.5 ? (snow ? 'Snow showers' : 'Heavy showers') : snow ? 'Frontal snow' : 'Frontal rain';
  if (s.precip >= 0.16) return s.puff > 0.48 ? (snow ? 'Passing snow showers' : 'Passing showers') : snow ? 'Overcast, light snow' : 'Overcast and drizzle';
  if (s.cover >= 0.82) return 'Overcast deck';
  if (s.cover >= 0.52) return 'Broken cumulus';
  if (s.cover >= 0.22) return 'Fair, scattered cumulus';
  return 'Clear sky';
}
