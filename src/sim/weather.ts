import {
  CLOUD_LAYERS, cloudDensity, cloudThickness, cloudTop, columnSunTransmission, emptyLayer, layerColumn, layerNoise, makeCloudNoise, shadowLooks, shadowReachM,
  type CloudLayer,
} from './clouds';
import { MARCH_1986_SEASON, airTemperatureC } from './season';
import { StormField } from './storms';
import { classifySynoptic, sampleSynoptic, synopticScene, type SynopticModel } from './synoptic';
import { MIN_BASE_WIND_MS, describeLocalWeather, sampleWeatherMap, type WeatherMap, type WeatherMapSample } from './weatherMap';
import { DEG, Vec3, clamp, lerp, smoothstep } from './vec';
import type { MountainWind } from './mountainWind';
import { THERMAL_REACH_M, columnWindAt, jetStreamWind } from './windLayers';

// Weather for the North Atlantic around Iceland: one state that says what the wind is doing, what the sea is doing, where the clouds are
// and whether it is raining. The sea shader, the sky shader and the flight model all read this one state, so the waves, the cloud shadows
// and the wind that pushes the jet always agree. No graphics and no clock in here (the caller says how much time has passed), so it runs
// in tests and could run on a server.
//
// What is modelled: a wind in layers that changes speed and direction with height (windLayers.ts), shelter, rough air and slope winds round
// mountains (mountainWind.ts), gusts that ride along with it, cloud layers that drift at
// the wind of their own height, and rain that falls from the thick parts of the cloud. Lows and fronts
// come from synoptic.ts by way of weatherMap.ts and single storms from storms.ts. What is not: standing mountain waves.

export interface WeatherState {
  /** Short key used in the address (`?weather=showers`) and a plain-English name for the screen. */
  id: string;
  label: string;
  /** Wind 10 m above the sea (m/s) and the compass bearing it blows FROM (degrees). */
  windMs: number;
  windFromDeg: number;
  /** Degrees the wind has turned clockwise by the top of the friction layer (friction turns it back near the ground). */
  veerDeg: number;
  /** The jet-stream wind (at JET_CORE_M): speed (m/s), and the bearing it blows FROM if that is not simply a little farther clockwise. */
  upperWindMs: number;
  upperWindFromDeg?: number;
  /** 0..1: how much stronger the gusts and lulls are than usual for that wind. */
  gustiness: number;
  /** 0..1: general bumpiness of the air. */
  turbulence: number;
  /** Long ocean swell, which does not depend on the local wind: height (m), period (s), bearing it comes FROM (degrees). */
  swellHsM: number;
  swellPeriodS: number;
  swellFromDeg: number;
  /** Cloud layers, low, middle and high. */
  layers: CloudLayer[];
  /** Strongest rain, 0 (dry) to 1 (very heavy), where cloud that gives rain stands overhead. */
  rain: number;
  /** Haze: multiplier on the thickness of the air (1 normal, 3 poor visibility). */
  haze: number;
  /** Storm cells (sim/storms.ts): how much of the area holds one (0..1), and the share of them that are tall thunderheads (0..1). */
  storms: number;
  thunderheads: number;
  /** Where on the cloud picture the layers sit at the start (metres), so the airfield starts in a chosen part of the pattern. */
  originEastM: number;
  originNorthM: number;
}

/** Unified pure-sim point weather query consumed by flight physics, icing, sensors, and renderers. */
export interface WeatherSample {
  wind: Vec3;
  cloudDensity: number;
  rainRate: number;
  turbulence: number;
  temperatureC: number;
  liquidWaterGPerM3: number;
  convectiveIntensity: number;
  /** Hail, 0 (none) to 1 (large hail in the core of a thunderhead). */
  hail: number;
  /** Lightning strikes on an aircraft here, per second, on average. */
  strikesPerS: number;
}

const layer = (l: Partial<CloudLayer>): CloudLayer => ({ ...emptyLayer(), ...l });
const NONE = (baseM: number, thicknessM: number) => layer({ baseM, thicknessM, cover: 0, density: 0.3 });

/** The weather you can pick. Wind forces and bearings are typical of Iceland; `showers` matches the sea state used until now (force 6 from 250). */
export const WEATHER_PRESETS: WeatherState[] = [
  {
    id: 'clear', label: 'Clear and bright', windMs: 4.4, windFromDeg: 320, veerDeg: 20, upperWindMs: 24, gustiness: 0.2, turbulence: 0.35,
    swellHsM: 1.4, swellPeriodS: 11, swellFromDeg: 260,
    layers: [NONE(900, 500), NONE(3200, 500), layer({ baseM: 8200, thicknessM: 800, cover: 0.22, puff: 0, cellM: 42000, density: 0.05, streak: 0.85 })],
    rain: 0, storms: 0, thunderheads: 0, haze: 0.6, originEastM: 0, originNorthM: 0,
  },
  {
    id: 'fair', label: 'Fair, scattered cumulus', windMs: 6.7, windFromDeg: 290, veerDeg: 22, upperWindMs: 28, gustiness: 0.4, turbulence: 0.55,
    swellHsM: 2.0, swellPeriodS: 11, swellFromDeg: 255,
    layers: [
      layer({ baseM: 900, thicknessM: 800, cover: 0.34, puff: 0.95, cellM: 9000, density: 0.55 }),
      NONE(3200, 500),
      layer({ baseM: 8200, thicknessM: 800, cover: 0.3, puff: 0, cellM: 42000, density: 0.05, streak: 0.85 }),
    ],
    rain: 0, storms: 0, thunderheads: 0, haze: 0.8, originEastM: -24000, originNorthM: -13500,
  },
  {
    id: 'showers', label: 'Westerly showers', windMs: 12.5, windFromDeg: 250, veerDeg: 25, upperWindMs: 34, gustiness: 0.7, turbulence: 0.85,
    swellHsM: 3.4, swellPeriodS: 12, swellFromDeg: 215,
    layers: [
      layer({ baseM: 650, thicknessM: 2100, cover: 0.56, puff: 0.8, cellM: 13000, density: 0.8, precip: 1 }),
      layer({ baseM: 3300, thicknessM: 500, cover: 0.2, puff: 0.2, cellM: 22000, density: 0.3 }),
      layer({ baseM: 8300, thicknessM: 800, cover: 0.35, puff: 0, cellM: 42000, density: 0.05, streak: 0.85 }),
    ],
    rain: 0.85, storms: 0.42, thunderheads: 0.03, haze: 1.2, originEastM: 10500, originNorthM: 12000,
  },
  {
    id: 'overcast', label: 'Overcast and drizzle', windMs: 9.3, windFromDeg: 240, veerDeg: 18, upperWindMs: 30, gustiness: 0.35, turbulence: 0.45,
    swellHsM: 3.0, swellPeriodS: 12, swellFromDeg: 205,
    layers: [
      layer({ baseM: 420, thicknessM: 900, cover: 0.97, puff: 0.1, cellM: 28000, density: 0.75, precip: 0.5 }),
      layer({ baseM: 2800, thicknessM: 600, cover: 0.5, puff: 0, cellM: 30000, density: 0.35 }),
      NONE(8300, 800),
    ],
    rain: 0.3, storms: 0, thunderheads: 0, haze: 1.6, originEastM: 1000, originNorthM: 9000,
  },
  {
    id: 'rain', label: 'Frontal rain', windMs: 15.5, windFromDeg: 235, veerDeg: 30, upperWindMs: 38, gustiness: 0.75, turbulence: 0.7,
    swellHsM: 4.6, swellPeriodS: 13, swellFromDeg: 190,
    layers: [
      layer({ baseM: 300, thicknessM: 2600, cover: 1, puff: 0.05, cellM: 30000, density: 1, precip: 1 }),
      layer({ baseM: 3600, thicknessM: 500, cover: 0.9, puff: 0, cellM: 30000, density: 0.4 }),
      NONE(8300, 800),
    ],
    rain: 0.75, storms: 0, thunderheads: 0, haze: 2.2, originEastM: 5000, originNorthM: 2000,
  },
  {
    id: 'storm', label: 'Atlantic storm', windMs: 23, windFromDeg: 245, veerDeg: 30, upperWindMs: 46, gustiness: 1, turbulence: 1.3,
    swellHsM: 6, swellPeriodS: 14, swellFromDeg: 215,
    layers: [
      layer({ baseM: 250, thicknessM: 3000, cover: 1, puff: 0.3, cellM: 20000, density: 1, precip: 1 }),
      layer({ baseM: 4200, thicknessM: 600, cover: 0.8, puff: 0, cellM: 30000, density: 0.4 }),
      NONE(8300, 800),
    ],
    rain: 1, storms: 0.45, thunderheads: 0.08, haze: 3, originEastM: 2000, originNorthM: 7000,
  },
  {
    // Tall single storms with clear air between them: rare around Iceland (its thunder comes mostly from low winter showers), so a campaign does not roll it.
    id: 'thunder', label: 'Thunderstorms', windMs: 7, windFromDeg: 215, veerDeg: 30, upperWindMs: 30, gustiness: 0.6, turbulence: 0.7,
    swellHsM: 2, swellPeriodS: 10, swellFromDeg: 220,
    layers: [
      layer({ baseM: 900, thicknessM: 1300, cover: 0.38, puff: 0.95, cellM: 11000, density: 0.7, precip: 0.15 }),
      layer({ baseM: 4600, thicknessM: 350, cover: 0.12, puff: 0.1, cellM: 34000, density: 0.18 }),
      layer({ baseM: 8800, thicknessM: 800, cover: 0.24, puff: 0, cellM: 42000, density: 0.06, streak: 0.85 }),
    ],
    rain: 0.35, storms: 0.62, thunderheads: 0.75, haze: 1.1, originEastM: 9000, originNorthM: -4000,
  },
];

export const DEFAULT_WEATHER_ID = 'showers';

export function weatherPreset(id: string): WeatherState | null {
  const p = WEATHER_PRESETS.find((w) => w.id === id);
  return p ? cloneWeather(p) : null;
}

/**
 * Return a weather preset adapted to another theater's prevailing wind direction and sea shelter.
 * Rotates wind & swell bearings relative to the 250° North Atlantic baseline and scales `swellHsM`.
 */
export function weatherPresetForTheater(
  id: string,
  opts?: { prevailingWindFromDeg?: number; swellScale?: number },
): WeatherState | null {
  const w = weatherPreset(id);
  if (!w) return null;
  if (opts?.prevailingWindFromDeg !== undefined && Number.isFinite(opts.prevailingWindFromDeg)) {
    const delta = opts.prevailingWindFromDeg - 250;
    w.windFromDeg = (((w.windFromDeg + delta) % 360) + 360) % 360;
    w.swellFromDeg = (((w.swellFromDeg + delta) % 360) + 360) % 360;
  }
  if (opts?.swellScale !== undefined && Number.isFinite(opts.swellScale)) {
    w.swellHsM = Math.max(0, w.swellHsM * opts.swellScale);
  }
  return w;
}

/**
 * The weather of a place and hour in the moving weather systems, as the state the flight starts in: the nearest preset's clouds with the
 * place's own wind, rain and haze, and the swell that the winds of the last day have sent.
 */
export function weatherStateFromSynoptic(model: SynopticModel, hour: number, x: number, y: number): WeatherState {
  const scene = synopticScene(model, hour);
  const s = sampleSynoptic(scene, x, y);
  const w = weatherPreset(classifySynoptic(s))!;
  const wind = Math.hypot(s.windE, s.windN);
  w.label = describeLocalWeather(s);
  w.windMs = Math.max(MIN_BASE_WIND_MS, wind);
  w.windFromDeg = ((Math.atan2(-s.windE, -s.windN) / DEG) % 360 + 360) % 360;
  // The same sum as the weather map's, so the wind over the airfield is the same in both.
  const temp = (e: number, n: number) => sampleSynoptic(scene, x + e * THERMAL_REACH_M, y + n * THERMAL_REACH_M).tempC;
  const jet = jetStreamWind(s.windE, s.windN, (temp(1, 0) - temp(-1, 0)) / (2 * THERMAL_REACH_M), (temp(0, 1) - temp(0, -1)) / (2 * THERMAL_REACH_M));
  w.upperWindMs = Math.hypot(jet.east, jet.north);
  w.upperWindFromDeg = ((Math.atan2(-jet.east, -jet.north) / DEG) % 360 + 360) % 360;
  w.gustiness = clamp(0.15 + wind * 0.028 + s.puff * 0.2, 0.2, 1);
  w.turbulence = clamp(0.25 + wind * 0.04 + s.puff * 0.15, 0.3, 1.3);
  w.rain = s.precip;
  w.haze = clamp(0.6 + s.cover * 0.32 + s.precip * 1.55, 0.58, 2.6);

  // Swell: the strongest sea that the wind raised out over the open ocean half a day ago, about half spent on its way here.
  let energy = 0;
  for (const back of [8, 16]) {
    const then = synopticScene(model, hour - back);
    for (const bearing of [135, 180, 225, 270]) {
      const o = sampleSynoptic(then, x + Math.sin(bearing * DEG) * back * 45_000, y + Math.cos(bearing * DEG) * back * 45_000);
      // Only wind that blows towards here counts.
      const towards = Math.max(0, -(o.windE * Math.sin(bearing * DEG) + o.windN * Math.cos(bearing * DEG)));
      if (towards * towards > energy) {
        energy = towards * towards;
        w.swellFromDeg = bearing;
      }
    }
  }
  w.swellHsM = clamp(0.9 + 0.014 * energy, 0.9, 8);
  w.swellPeriodS = 8 + 2.2 * Math.sqrt(w.swellHsM);
  return w;
}

export function cloneWeather(w: WeatherState): WeatherState {
  return { ...w, layers: w.layers.map((l) => ({ ...l })) };
}

/** The next preset after `id` (wraps round), for the key that steps through the weather. */
export function nextWeatherId(id: string): string {
  const i = WEATHER_PRESETS.findIndex((w) => w.id === id);
  return WEATHER_PRESETS[(i + 1) % WEATHER_PRESETS.length]!.id;
}

/** Halfway between two bearings (degrees), going the short way round. */
function lerpBearing(a: number, b: number, t: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + d * t) % 360) + 360) % 360;
}

/** A state part-way from `a` to `b` (t 0..1). Numbers blend smoothly; the two names switch halfway. */
export function blendWeather(a: WeatherState, b: WeatherState, t: number): WeatherState {
  const n = (x: number, y: number) => lerp(x, y, t);
  const layers = a.layers.map((la, i) => {
    const lb = b.layers[i]!;
    // A layer that is fading in or out keeps the other one's height and shape, so cloud grows and thins in place instead of sliding.
    const grow = la.cover < 0.02;
    const fade = lb.cover < 0.02;
    const shape = grow ? lb : la;
    return {
      baseM: fade || grow ? shape.baseM : n(la.baseM, lb.baseM),
      thicknessM: fade || grow ? shape.thicknessM : n(la.thicknessM, lb.thicknessM),
      cover: n(la.cover, lb.cover),
      puff: fade || grow ? shape.puff : n(la.puff, lb.puff),
      cellM: fade || grow ? shape.cellM : n(la.cellM, lb.cellM),
      density: n(la.density, lb.density),
      streak: fade || grow ? shape.streak : n(la.streak, lb.streak),
      precip: n(la.precip, lb.precip),
      alignRad: la.alignRad,
    };
  });
  return {
    id: t < 0.5 ? a.id : b.id,
    label: t < 0.5 ? a.label : b.label,
    windMs: n(a.windMs, b.windMs),
    windFromDeg: lerpBearing(a.windFromDeg, b.windFromDeg, t),
    veerDeg: n(a.veerDeg, b.veerDeg),
    upperWindMs: n(a.upperWindMs, b.upperWindMs),
    upperWindFromDeg: lerpBearing(upperFromDeg(a), upperFromDeg(b), t),
    gustiness: n(a.gustiness, b.gustiness),
    turbulence: n(a.turbulence, b.turbulence),
    swellHsM: n(a.swellHsM, b.swellHsM),
    swellPeriodS: n(a.swellPeriodS, b.swellPeriodS),
    swellFromDeg: lerpBearing(a.swellFromDeg, b.swellFromDeg, t),
    layers,
    rain: n(a.rain, b.rain),
    storms: n(a.storms, b.storms),
    thunderheads: n(a.thunderheads, b.thunderheads),
    haze: n(a.haze, b.haze),
    originEastM: a.originEastM,
    originNorthM: a.originNorthM,
  };
}

// ---- Wind ----

export interface Wind {
  /** Wind vector (m/s): the way the air is moving, east and north. */
  east: number;
  north: number;
  speed: number;
  /** Compass bearing the wind blows FROM, degrees. */
  fromDeg: number;
}

/** East and north components of wind blowing FROM `fromDeg` (compass bearing) at `speed`. */
export function windVector(speed: number, fromDeg: number): { east: number; north: number } {
  const r = fromDeg * DEG;
  return { east: -speed * Math.sin(r), north: -speed * Math.cos(r) };
}

/** Bearing the wind at the height of the jet stream blows from, degrees. */
const upperFromDeg = (w: WeatherState): number => w.upperWindFromDeg ?? w.windFromDeg + w.veerDeg + 12;

/** The wind that is blowing at a height over the take-off airfield, without gusts: the layers of windLayers.ts. */
export function meanWindAt(w: WeatherState, zMsl: number): Wind {
  const surf = windVector(w.windMs, w.windFromDeg);
  const up = windVector(w.upperWindMs, upperFromDeg(w));
  const v = columnWindAt({ surfE: surf.east, surfN: surf.north, upE: up.east, upN: up.north, veerDeg: w.veerDeg, puff: w.layers[0]?.puff ?? 0.5 }, zMsl);
  return { ...v, speed: Math.hypot(v.east, v.north), fromDeg: ((Math.atan2(-v.east, -v.north) / DEG) % 360 + 360) % 360 };
}

/** A wind turned clockwise (seen from above) by `deg`. */
function turnWind(east: number, north: number, deg: number): { east: number; north: number } {
  if (deg === 0) return { east, north };
  const c = Math.cos(deg * DEG);
  const s = Math.sin(deg * DEG);
  return { east: east * c + north * s, north: north * c - east * s };
}

// Gusts and turbulence: a sum of waves of many sizes (45 m to 3 km) that the mean wind carries along. Fixed numbers, so every run is the same,
// and a smooth function of position and time, so the flight model's integrator never sees a jump.
const GUST_N = 8;
const GUST = Array.from({ length: GUST_N }, (_, i) => {
  const lambda = 45 * Math.pow(1.7, i);
  const k = (2 * Math.PI) / lambda;
  const amp = Math.pow(lambda, 1 / 3);
  const angle = i * 2.399963229728653;
  return { k, amp, dx: Math.cos(angle), dy: Math.sin(angle), boil: 0.04 + 0.11 * ((i * 0.6180339887) % 1), phase: [0, 1, 2].map((a) => ((i * 0.6180339887 + a * 0.3247179572) % 1) * 2 * Math.PI) };
});
const GUST_NORM = 1 / Math.sqrt(GUST.reduce((a, g) => a + (g.amp * g.amp) / 2, 0));

/** Unit-size turbulence at a place and time: three components with an RMS of about 1 each. `adv` is the speed the field is carried along at (m/s). */
export function turbulenceUnit(x: number, y: number, z: number, t: number, advEast: number, advNorth: number): Vec3 {
  const out = [0, 0, 0];
  for (const g of GUST) {
    for (let a = 0; a < 3; a++) {
      // Each axis looks along a slightly different direction, so the three components are not copies of each other.
      const ca = Math.cos(a * 0.9);
      const sa = Math.sin(a * 0.9);
      const dx = g.dx * ca - g.dy * sa;
      const dy = g.dx * sa + g.dy * ca;
      const ph = g.k * (dx * (x - advEast * t) + dy * (y - advNorth * t) + 0.35 * z) - g.boil * t + g.phase[a]!;
      out[a]! += g.amp * Math.sin(ph);
    }
  }
  return { x: out[0]! * GUST_NORM, y: out[1]! * GUST_NORM, z: out[2]! * GUST_NORM };
}

/** What the ground under the aircraft does to the wind (the simulation passes it in; the weather does not know about terrain). */
export interface GroundContext {
  /** Height above the ground, metres. */
  aglM: number;
  /** True over land, false over the sea. */
  land: boolean;
}

// ---- The weather system: current state, clouds that drift, queries ----

export class WeatherSystem {
  state: WeatherState;
  readonly noise: Uint8Array;
  /** Optional 2D synoptic weather map across the theatre (null = spatially uniform preset). */
  weatherMap: WeatherMap | null;
  /** How far each layer's pattern has been carried by the wind so far, metres east and north. */
  readonly drift: Array<[number, number]>;
  /** Gentle synoptic drift of the 2D weather map itself, metres east and north. */
  readonly mapDrift: [number, number] = [0, 0];
  /** The storm cells; they drift with the weather map, so they stay in their front or shower belt. */
  readonly storms: StormField;
  /** What the mountains do to the wind; null over a flat world. */
  mountains: MountainWind | null = null;
  private from: WeatherState;
  private to: WeatherState;
  private blendS = 1;
  private blendLenS = 1;
  seaLevelTempC: number = MARCH_1986_SEASON.seaLevelTempC;

  constructor(
    initial: WeatherState,
    noise = makeCloudNoise(),
    weatherMap: WeatherMap | null = null,
    seaLevelTempC = MARCH_1986_SEASON.seaLevelTempC,
  ) {
    this.state = cloneWeather(initial);
    this.from = cloneWeather(initial);
    this.to = cloneWeather(initial);
    this.noise = noise;
    this.weatherMap = weatherMap;
    this.seaLevelTempC = seaLevelTempC;
    this.drift = Array.from({ length: CLOUD_LAYERS }, () => [initial.originEastM, initial.originNorthM]);
    this.storms = new StormField(weatherMap?.seed ?? 1986, (x, y) => this.stormOdds(x, y));
    if (this.weatherMap) this.prepareSynopticSlabs();
    this.align();
  }

  /** Set the active theater sea-level reference temperature (°C) for lapse-rate air temperature queries. */
  setSeaLevelTempC(tempC: number): void {
    if (Number.isFinite(tempC)) this.seaLevelTempC = tempC;
  }

  /**
   * When a synoptic WeatherMap is active, ensure all 3 altitude slabs have realistic physical heights & scales
   * so flying from a clear takeoff ridge into a frontal rain band builds genuine towering cumulus & overcast decks.
   */
  private prepareSynopticSlabs(): void {
    const l0 = this.state.layers[0];
    const l1 = this.state.layers[1];
    const l2 = this.state.layers[2];
    if (l0) {
      // The base goes with the weather (low in frontal rain, high in fair weather); the tops stay where showers reach.
      l0.baseM = clamp(l0.baseM, 300, 900);
      l0.thicknessM = 2650 - l0.baseM;
      l0.cellM = 14000;
      l0.density = Math.max(l0.density, 0.72);
    }
    if (l1) {
      l1.baseM = 3150;
      l1.thicknessM = 620;
      l1.cellM = 24000;
      l1.density = Math.max(l1.density, 0.36);
    }
    if (l2) {
      l2.baseM = 8200;
      l2.thicknessM = 800;
      l2.cellM = 42000;
      l2.density = 0.055;
      l2.streak = 0.85;
    }
  }

  /** Air temperature at sea level at a place, Celsius: the map's own (warm ahead of a cold front, cold behind it), or the season's. */
  seaLevelTempAt(x: number, y: number): number {
    return this.sampleMapAt(x, y)?.tempC ?? this.seaLevelTempC;
  }

  /** Sample the synoptic weather map at theatre position (x east, y north), or null if using a uniform preset. */
  sampleMapAt(x: number, y: number): WeatherMapSample | null {
    if (!this.weatherMap) return null;
    return sampleWeatherMap(this.weatherMap, x, y, this.mapDrift[0], this.mapDrift[1]);
  }

  /** Returns the effective local CloudLayer at (x, y), modulated by the synoptic WeatherMap when active. */
  effectiveLayerAt(layerIndex: number, x: number, y: number): CloudLayer {
    const base = this.state.layers[layerIndex]!;
    return this.weatherMap ? this.layerOver(base, layerIndex, sampleWeatherMap(this.weatherMap, x, y, this.mapDrift[0], this.mapDrift[1])) : base;
  }

  /** The same, when the map has been read at this place already: reading it is the slow part. */
  private layerOver(base: CloudLayer, layerIndex: number, m: WeatherMapSample): CloudLayer {
    if (layerIndex === 0) {
      return {
        ...base,
        cover: m.cover,
        puff: m.puff,
        density: lerp(0.52, 0.96, clamp(m.cover * 0.55 + m.precip * 0.55, 0, 1)),
        precip: m.precip,
      };
    }
    if (layerIndex === 1) {
      return {
        ...base,
        // Middle cloud goes with thick low cloud, and with the thickening veil ahead of a front.
        cover: Math.max(smoothstep(0.40, 0.92, m.cover) * 0.78, smoothstep(0.7, 0.95, m.highCover) * 0.92),
        puff: lerp(0.10, 0.28, m.puff),
        density: 0.36,
        precip: m.precip * 0.35,
      };
    }
    return {
      ...base,
      cover: m.highCover,
      puff: 0,
      density: 0.055,
      streak: 0.85,
      precip: 0,
    };
  }

  /** Start changing to another weather over `seconds`. Gradual, so the wind and cloud do not jump. */
  setTarget(next: WeatherState, seconds = 8): void {
    this.from = cloneWeather(this.state);
    this.to = cloneWeather(next);
    this.blendLenS = Math.max(seconds, 1e-3);
    this.blendS = 0;
    this.storms.setOdds((x, y) => this.stormOdds(x, y));
  }

  /** How likely a storm cell is at a place in the drifting frame of the weather map. */
  private stormOdds(x: number, y: number): { amount: number; tall: number } {
    const to = this.to;
    if (!this.weatherMap) return { amount: to.storms, tall: to.thunderheads };
    const m = sampleWeatherMap(this.weatherMap, x, y);
    // Showery, heaped air breeds storms; so does the sharp line of a cold front. Drizzle from sheet cloud does not.
    const showery = smoothstep(0.18, 0.5, m.precip) * smoothstep(0.4, 0.7, m.puff);
    const line = smoothstep(0.8, 0.97, m.precip);
    const near = m.anchorShare;
    const amount = clamp(0.55 * showery + 0.6 * line, 0, 0.75);
    return { amount: lerp(amount, to.storms, near), tall: lerp(0.05, to.thunderheads, near) };
  }

  /** Make a change take effect at once (start-up, tests). */
  set(next: WeatherState): void {
    this.state = cloneWeather(next);
    this.from = cloneWeather(next);
    this.to = cloneWeather(next);
    this.blendS = this.blendLenS;
    if (this.weatherMap) this.prepareSynopticSlabs();
    this.align();
  }

  get changing(): boolean {
    return this.blendS < this.blendLenS;
  }

  /** The state we are heading for (equal to `state` when nothing is changing). */
  get target(): WeatherState {
    return this.to;
  }

  /** Move time on by `dtS` seconds: finish any change in progress and let the wind carry the clouds along. */
  advance(dtS: number): void {
    if (this.changing) {
      this.blendS = Math.min(this.blendS + dtS, this.blendLenS);
      const t = this.blendS / this.blendLenS;
      this.state = blendWeather(this.from, this.to, t * t * (3 - 2 * t));
      if (this.weatherMap) this.prepareSynopticSlabs();
    }
    this.state.layers.forEach((l, i) => {
      const w = meanWindAt(this.state, l.baseM + l.thicknessM / 2);
      this.drift[i]![0] += w.east * dtS;
      this.drift[i]![1] += w.north * dtS;
    });
    // Fronts and the storm cells in them move with their weather system; without a map, storms drift with a share of the wind aloft.
    const steer = meanWindAt(this.state, 3000);
    const east = this.weatherMap?.driftEastMs ?? steer.east * 0.32;
    const north = this.weatherMap?.driftNorthMs ?? steer.north * 0.32;
    this.storms.advance(dtS, east, north);
    if (this.weatherMap) {
      this.mapDrift[0] += east * dtS;
      this.mapDrift[1] += north * dtS;
    }
    this.align();
  }

  /** Streaks lie along the wind at the layer's height. */
  private align(): void {
    // Storm towers lean with the wind's increase over the depth of the storm.
    const low = meanWindAt(this.state, 1000);
    const high = meanWindAt(this.state, 7000);
    this.storms.setLean((high.east - low.east) * 0.022, (high.north - low.north) * 0.022);
    for (const l of this.state.layers) {
      const w = meanWindAt(this.state, l.baseM + l.thicknessM / 2);
      l.alignRad = Math.atan2(w.north, w.east);
    }
  }

  meanWind(zMsl: number): Wind {
    return meanWindAt(this.state, zMsl);
  }

  /** How much the weather map strengthens the wind at a place (1 with no map), against the wind at the take-off airfield. */
  private windScale(m: WeatherMapSample | null): number {
    if (!m) return 1;
    // No place gets more than a violent storm (32 m/s), however light the wind at the airfield.
    return Math.min(m.windFactor, 32 / Math.max(this.state.windMs, 1));
  }

  /**
   * The mean wind 10 m above the sea at a place: the weather's own wind, stronger in fronts, turned by the front (southerly ahead of it,
   * north-westerly behind) and pushed about by the cold outflow of storms. Smooth in space and time; no gusts. For the sea, smoke and flags.
   */
  surfaceWindAt(x: number, y: number): Wind {
    const m = this.sampleMapAt(x, y);
    const w = meanWindAt(this.state, 10);
    const k = this.windScale(m);
    const turned = turnWind(w.east * k, w.north * k, m?.veerDeg ?? 0);
    const storm = this.storms.airAt(x, y, 10);
    const east = turned.east + storm.windE;
    const north = turned.north + storm.windN;
    const speed = Math.hypot(east, north);
    const from = speed > 1e-6 ? Math.atan2(-east, -north) / DEG : w.fromDeg;
    return { east, north, speed, fromDeg: ((from % 360) + 360) % 360 };
  }

  /** The same wind with the shelter of the mountains: calm water in the lee of a coast. */
  shelteredSurfaceWindAt(x: number, y: number): Wind {
    const w = this.surfaceWindAt(x, y);
    const m = this.mountains?.at(x, y, 10, w.east, w.north);
    return m ? { east: w.east * m.factor, north: w.north * m.factor, speed: w.speed * m.factor, fromDeg: w.fromDeg } : w;
  }

  /**
   * The steady wind at a height, with the weather map's changes from place to place: calmer in clear high-pressure ridges and stronger in fronts,
   * and aloft the jet stream along the edge of the cold air.
   */
  private flowAt(m: WeatherMapSample | null, z: number): { east: number; north: number } {
    const s = this.state;
    if (!m) return meanWindAt(s, z);
    const k = this.windScale(m);
    const surf = windVector(s.windMs * k, s.windFromDeg + m.veerDeg);
    // Near the airfield the picked weather decides the wind aloft too; elsewhere the map does.
    const up = windVector(s.upperWindMs, upperFromDeg(s));
    const near = m.anchorShare;
    return columnWindAt({
      surfE: surf.east, surfN: surf.north, upE: lerp(m.jetE, up.east, near), upN: lerp(m.jetN, up.north, near),
      veerDeg: s.veerDeg, puff: lerp(m.puff, s.layers[0]?.puff ?? 0.5, near),
    }, z);
  }

  /** The steady wind at a place and height, without gusts, storms or the ground's drag: what carries smoke and trails along. */
  steadyWindAt(x: number, y: number, z: number): { east: number; north: number } {
    return this.flowAt(this.sampleMapAt(x, y), z);
  }

  /**
   * The steady wind that carries smoke: like `windAt` with its mountains, storms and the ground's drag, without the gusts.
   * `aglM` is the height above the ground or the sea.
   */
  smokeWindAt(x: number, y: number, z: number, aglM: number, land: boolean): { x: number; y: number } {
    const flow = this.steadyWindAt(x, y, z);
    const storm = this.storms.airAt(x, y, z);
    const k = (this.mountains?.at(x, y, z, flow.east, flow.north)?.factor ?? 1) * (land ? 1 - 0.35 * Math.exp(-Math.max(aglM, 0) / 160) : 1);
    return { x: flow.east * k + storm.windE, y: flow.north * k + storm.windN };
  }

  /**
   * Wind at a place and time: the mean wind plus gusts. Over land and low down the air is rougher; in heaped cloud it is bumpier still.
   * When a synoptic WeatherMap is active, fronts and storm troughs carry stronger winds and heavier turbulence.
   */
  windAt(x: number, y: number, z: number, t: number, ground?: GroundContext): Vec3 {
    const s = this.state;
    const localMap = this.sampleMapAt(x, y);
    const windMul = this.windScale(localMap);
    const flow = this.flowAt(localMap, z);
    const hill = this.mountains?.at(x, y, z, flow.east, flow.north) ?? null;
    const storm = this.storms.airAt(x, y, z);
    let drag = hill?.factor ?? 1;
    let rough = 1;
    if (ground) {
      // Friction slows the wind close to land and makes it rougher; the sea is smooth.
      const near = Math.exp(-Math.max(ground.aglM, 0) / 160);
      if (ground.land) {
        drag *= 1 - 0.35 * near;
        rough = 1 + 0.5 * near;
      }
    }
    const surface = s.windMs * windMul;
    const localTurb = localMap ? clamp(s.turbulence * (0.75 + 0.35 * Math.min(windMul, 2)), 0.25, 1.35) : s.turbulence;
    const sigma = localTurb * (0.15 + 0.1 * surface) * rough * (1 - 0.5 * smoothstep(2000, 8000, z)) * (0.35 + 0.65 * s.gustiness);
    const inCloud = this.cloudDensityAt(x, y, z);
    const heaped = 1 + 1.4 * inCloud * (0.4 + 0.6 * this.heapedShareAt(z, x, y));
    const sv = this.meanWind(10);
    const u = turbulenceUnit(x, y, z, t, sv.east * windMul, sv.north * windMul);
    const hillGust = hill?.gustMs ?? 0;
    const gain = Math.hypot(sigma * heaped, storm.gustMs, hillGust);
    const gainUp = Math.hypot(sigma * heaped * 0.6, storm.gustMs, hillGust * 0.7);
    // No draught goes through the ground.
    const free = ground ? smoothstep(0, 400, ground.aglM) : smoothstep(0, 400, z);
    return {
      x: flow.east * drag + storm.windE + u.x * gain,
      y: flow.north * drag + storm.windN + u.y * gain,
      // The air on a slope runs along the ground right down to it, slowed like the rest of the wind.
      z: storm.windUp * free + (hill ? hill.up * (0.35 + 0.65 * free) : 0) + u.z * gainUp,
    };
  }

  /** How heaped (bumpy) the cloud around a height is: the puffiness of the layer whose slab contains it, 0 if none. */
  private heapedShareAt(z: number, x = 0, y = 0): number {
    for (let i = 0; i < this.state.layers.length; i++) {
      const l = this.effectiveLayerAt(i, x, y);
      if (z >= l.baseM && z <= l.baseM + l.thicknessM) return l.puff;
    }
    return 0;
  }

  /** A layer's thickness fraction over a point on the ground (0 = clear sky above it, 1 = full slab). */
  columnAt(layerIndex: number, x: number, y: number): number {
    const l = this.effectiveLayerAt(layerIndex, x, y);
    if (l.cover <= 0.001) return 0;
    const d = this.drift[layerIndex]!;
    return layerColumn(l, this.noise, x, y, d[0], d[1]);
  }

  /** The noise value itself (before the cover threshold) over a point, for rain. */
  noiseAt(layerIndex: number, x: number, y: number): number {
    const l = this.effectiveLayerAt(layerIndex, x, y);
    const d = this.drift[layerIndex]!;
    return layerNoise(l, this.noise, x - d[0], y - d[1]);
  }

  /** Cloud density (0..1) at a point in the air: how much cloud the aircraft is flying in. */
  cloudDensityAt(x: number, y: number, z: number): number {
    let best = this.storms.airAt(x, y, z).cloud;
    for (let i = 0; i < this.state.layers.length; i++) {
      const base = this.state.layers[i]!;
      if (z < base.baseM || z > base.baseM + base.thicknessM) continue;
      const l = this.effectiveLayerAt(i, x, y);
      if (l.cover <= 0.001) continue;
      const d = this.drift[i]!;
      const th = cloudThickness(l, layerNoise(l, this.noise, x - d[0], y - d[1]));
      if (th <= 0.001) continue;
      best = Math.max(best, cloudDensity(l, th, (z - l.baseM) / l.thicknessM) * Math.min(1, l.density * 1.4));
    }
    return best;
  }

  /** Rain rate (0..1) at a point, from the cloud layers and the storms together. */
  rainAt(x: number, y: number, z: number): number {
    return Math.max(this.storms.airAt(x, y, z).rain, this.layerRainAt(x, y, z));
  }

  /** Rain rate (0..1) of the cloud layers alone: below or inside rain-bearing cloud, strongest under its thick cores. */
  layerRainAt(x: number, y: number, z: number): number {
    const s = this.state;
    const localMap = this.sampleMapAt(x, y);
    const rainScale = localMap ? clamp(localMap.precip * 1.18, 0, 1) : s.rain;
    if (rainScale <= 0.005) return 0;
    let best = 0;
    for (let i = 0; i < s.layers.length; i++) {
      const base = s.layers[i]!;
      if (z >= base.baseM + base.thicknessM) continue;
      const l = localMap ? this.layerOver(base, i, localMap) : base;
      if (l.precip <= 0.01 || l.cover <= 0.05) continue;
      const d = this.drift[i]!;
      const n = layerNoise(l, this.noise, x - d[0], y - d[1]);
      const th = cloudThickness(l, n);
      if (th <= 0.05) continue;
      const topM = l.baseM + l.thicknessM * cloudTop(l, th);
      const below = 1 - smoothstep(topM - 120, topM, z);
      // Broken cloud rains from the top fraction of its noise (its cores); a solid sheet rains everywhere.
      const thr = rainThreshold(l);
      const core = smoothstep(thr, thr + 0.1, n);
      best = Math.max(best, l.precip * core * below);
    }
    return clamp(best * (localMap ? 1.15 : rainScale), 0, 1);
  }

  /** Share of direct sunlight that reaches a point (0 shaded .. 1 sunlit). `sun` is the direction to the sun in east, north, up. */
  sunTransmission(x: number, y: number, z: number, sun: Vec3): number {
    const up = Math.max(sun.z, 0.05);
    let t = this.storms.sunTransmission(x, y, z, sun);
    for (let i = 0; i < this.state.layers.length; i++) {
      const baseL = this.state.layers[i]!;
      const topAll = baseL.baseM + baseL.thicknessM;
      if (z > topAll) continue;
      const mid = baseL.baseM + baseL.thicknessM * 0.5;
      const k = (mid - z) / up;
      const d = this.drift[i]!;
      // The same looks along a low sunray as wxLayerSunNode (weatherNodes.ts), so the jet dims where the ground's shadows are.
      const reach = shadowReachM(baseL.thicknessM, sun.z);
      const looks = shadowLooks(reach);
      const flat = Math.max(Math.hypot(sun.x, sun.y), 1e-6);
      let lit = 0;
      for (let j = 0; j < looks; j++) {
        const along = k + (((j + 0.5) / looks - 0.5) * reach) / flat;
        const sx = x + sun.x * along;
        const sy = y + sun.y * along;
        const l = this.effectiveLayerAt(i, sx, sy);
        const th = l.cover <= 0.001 ? 0 : cloudThickness(l, layerNoise(l, this.noise, sx - d[0], sy - d[1]));
        lit += th > 0.001 ? columnSunTransmission(l, th, up) : 1;
      }
      t *= lit / looks;
    }
    return t;
  }

  /** How closed the sky is overall, 0 (clear) to 1 (solid overcast), for the colour of the sky and the light. */
  overcast(): number {
    let clear = 1;
    for (const l of this.state.layers) clear *= 1 - clamp(l.cover, 0, 1) * Math.min(1, l.density * 1.6);
    return 1 - clear;
  }

  /** Local sky overcast (0..1) at (x, y) when a synoptic WeatherMap is active; falls back to global overcast(). */
  localOvercastAt(x: number, y: number): number {
    if (!this.weatherMap) return this.overcast();
    let clear = 1;
    for (let i = 0; i < this.state.layers.length; i++) {
      const l = this.effectiveLayerAt(i, x, y);
      clear *= 1 - clamp(l.cover, 0, 1) * Math.min(1, l.density * 1.6);
    }
    return 1 - clear;
  }

  /** Local haze multiplier at (x, y) when a synoptic WeatherMap is active. */
  localHazeAt(x: number, y: number): number {
    const m = this.sampleMapAt(x, y);
    return m ? m.hazeFactor : this.state.haze;
  }

  /** Local rain intensity scalar (0..1) at (x, y). */
  localRainFactorAt(x: number, y: number): number {
    const m = this.sampleMapAt(x, y);
    return m ? m.precip : this.state.rain;
  }

  /** Human-readable local weather description at (x, y). */
  localLabelAt(x: number, y: number): string {
    const m = this.sampleMapAt(x, y);
    return m ? describeLocalWeather(m) : this.state.label;
  }

  /** Unified 3D weather query at (x, y, z) and simulation time `timeS`. */
  sampleAt(x: number, y: number, z: number, timeS: number, ground?: GroundContext): WeatherSample {
    const wind = this.windAt(x, y, z, timeS, ground);
    const storm = this.storms.airAt(x, y, z);
    const cloudDensity = this.cloudDensityAt(x, y, z);
    const rainRate = this.rainAt(x, y, z);
    const temperatureC = airTemperatureC(Math.max(0, z), this.seaLevelTempAt(x, y));
    const localMap = this.sampleMapAt(x, y);
    const baseTurb = localMap ? clamp(this.state.turbulence * (0.75 + 0.35 * Math.min(localMap.windFactor, 2)), 0.25, 1.4) : this.state.turbulence;
    const turbulence = clamp(baseTurb * (0.85 + 0.35 * cloudDensity + 0.3 * rainRate) + storm.gustMs / 5, 0, 2);
    // The rising core of a storm holds several times the water of ordinary cloud.
    const liquidWaterGPerM3 = clamp(cloudDensity * 0.65 + rainRate * 0.55 + storm.cloud * clamp(storm.windUp / 12, 0, 2) * 0.9, 0, 3);
    const convectiveIntensity = Math.max(clamp((rainRate - 0.65) / 0.35, 0, 1) * clamp(turbulence - 0.8, 0, 1), clamp(storm.gustMs / 6, 0, 1));
    return {
      wind,
      cloudDensity,
      rainRate,
      turbulence,
      temperatureC,
      liquidWaterGPerM3,
      convectiveIntensity,
      hail: storm.hail,
      strikesPerS: storm.strikesPerS,
    };
  }
}

/** The cloud noise value above which a layer gives rain (the top share of it for broken cloud; everything for a solid sheet). */
export function rainThreshold(l: CloudLayer): number {
  return 0.78 - 1.0 * smoothstep(0.85, 1.0, l.cover);
}

/** Visibility in metres in the clear air: the distance at which things fade to about a tenth of their contrast (exponential-squared haze). */
export function hazeVisibilityM(fogDensity: number): number {
  return Math.sqrt(Math.log(10)) / fogDensity;
}

/**
 * Fraction of falling precipitation that renders/behaves as snow vs. liquid rain (0 = rain, 1 = snow).
 * Purely temperature-driven so any theater or expansion pack switches cleanly with ambient air temp.
 */
export function precipSnowFraction(temperatureC: number): number {
  return 1 - smoothstep(0.5, 2.5, temperatureC);
}

