import {
  CLOUD_LAYERS, cloudDensity, cloudThickness, cloudTop, columnSunTransmission, emptyLayer, layerColumn, layerNoise, makeCloudNoise, type CloudLayer,
} from './clouds';
import { marchAirTemperatureC } from './season';
import { describeLocalWeather, sampleWeatherMap, type WeatherMap, type WeatherMapSample } from './weatherMap';
import { DEG, Vec3, clamp, lerp, smoothstep } from './vec';

// Weather for the North Atlantic around Iceland: one state that says what the wind is doing, what the sea is doing, where the clouds are
// and whether it is raining. The sea shader, the sky shader and the flight model all read this one state, so the waves, the cloud shadows
// and the wind that pushes the jet always agree. No graphics and no clock in here (the caller says how much time has passed), so it runs
// in tests and could run on a server.
//
// What is modelled: a wind that blows faster and turns clockwise with height, gusts that ride along with it, cloud layers that drift at
// the wind of their own height, and rain that falls from the thick parts of the cloud. What is not: fronts that move in over time,
// mountain waves and rotors, thunderstorms, icing, snow, changing temperature.

export interface WeatherState {
  /** Short key used in the address (`?weather=showers`) and a plain-English name for the screen. */
  id: string;
  label: string;
  /** Wind 10 m above the sea (m/s) and the compass bearing it blows FROM (degrees). */
  windMs: number;
  windFromDeg: number;
  /** Degrees the wind has turned clockwise by 1,500 m up (friction turns it back near the ground), and its speed at about 9,000 m (m/s). */
  veerDeg: number;
  upperWindMs: number;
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
}

const layer = (l: Partial<CloudLayer>): CloudLayer => ({ ...emptyLayer(), ...l });
const NONE = (baseM: number, thicknessM: number) => layer({ baseM, thicknessM, cover: 0, density: 0.3 });

/** The weather you can pick. Wind forces and bearings are typical of Iceland; `showers` matches the sea state used until now (force 6 from 250). */
export const WEATHER_PRESETS: WeatherState[] = [
  {
    id: 'clear', label: 'Clear and bright', windMs: 4.4, windFromDeg: 320, veerDeg: 20, upperWindMs: 24, gustiness: 0.2, turbulence: 0.35,
    swellHsM: 1.4, swellPeriodS: 11, swellFromDeg: 260,
    layers: [NONE(900, 500), NONE(3200, 500), layer({ baseM: 8200, thicknessM: 800, cover: 0.22, puff: 0, cellM: 42000, density: 0.05, streak: 0.85 })],
    rain: 0, haze: 0.6, originEastM: 0, originNorthM: 0,
  },
  {
    id: 'fair', label: 'Fair, scattered cumulus', windMs: 6.7, windFromDeg: 290, veerDeg: 22, upperWindMs: 28, gustiness: 0.4, turbulence: 0.55,
    swellHsM: 2.0, swellPeriodS: 11, swellFromDeg: 255,
    layers: [
      layer({ baseM: 900, thicknessM: 800, cover: 0.34, puff: 0.95, cellM: 9000, density: 0.55 }),
      NONE(3200, 500),
      layer({ baseM: 8200, thicknessM: 800, cover: 0.3, puff: 0, cellM: 42000, density: 0.05, streak: 0.85 }),
    ],
    rain: 0, haze: 0.8, originEastM: -24000, originNorthM: -13500,
  },
  {
    id: 'showers', label: 'Westerly showers', windMs: 12.5, windFromDeg: 250, veerDeg: 25, upperWindMs: 34, gustiness: 0.7, turbulence: 0.85,
    swellHsM: 3.4, swellPeriodS: 12, swellFromDeg: 215,
    layers: [
      layer({ baseM: 650, thicknessM: 1700, cover: 0.62, puff: 0.8, cellM: 13000, density: 0.8, precip: 1 }),
      layer({ baseM: 3300, thicknessM: 500, cover: 0.2, puff: 0.2, cellM: 22000, density: 0.3 }),
      layer({ baseM: 8300, thicknessM: 800, cover: 0.35, puff: 0, cellM: 42000, density: 0.05, streak: 0.85 }),
    ],
    rain: 0.85, haze: 1.2, originEastM: 10500, originNorthM: 12000,
  },
  {
    id: 'overcast', label: 'Overcast and drizzle', windMs: 9.3, windFromDeg: 240, veerDeg: 18, upperWindMs: 30, gustiness: 0.35, turbulence: 0.45,
    swellHsM: 3.0, swellPeriodS: 12, swellFromDeg: 205,
    layers: [
      layer({ baseM: 420, thicknessM: 900, cover: 0.97, puff: 0.1, cellM: 28000, density: 0.75, precip: 0.5 }),
      layer({ baseM: 2800, thicknessM: 600, cover: 0.5, puff: 0, cellM: 30000, density: 0.35 }),
      NONE(8300, 800),
    ],
    rain: 0.3, haze: 1.6, originEastM: 1000, originNorthM: 9000,
  },
  {
    id: 'rain', label: 'Frontal rain', windMs: 15.5, windFromDeg: 235, veerDeg: 30, upperWindMs: 38, gustiness: 0.75, turbulence: 0.7,
    swellHsM: 4.6, swellPeriodS: 13, swellFromDeg: 190,
    layers: [
      layer({ baseM: 300, thicknessM: 2600, cover: 1, puff: 0.05, cellM: 30000, density: 1, precip: 1 }),
      layer({ baseM: 3600, thicknessM: 500, cover: 0.9, puff: 0, cellM: 30000, density: 0.4 }),
      NONE(8300, 800),
    ],
    rain: 0.75, haze: 2.2, originEastM: 5000, originNorthM: 2000,
  },
  {
    id: 'storm', label: 'Atlantic storm', windMs: 23, windFromDeg: 245, veerDeg: 30, upperWindMs: 46, gustiness: 1, turbulence: 1.3,
    swellHsM: 6, swellPeriodS: 14, swellFromDeg: 215,
    layers: [
      layer({ baseM: 250, thicknessM: 3000, cover: 1, puff: 0.3, cellM: 20000, density: 1, precip: 1 }),
      layer({ baseM: 4200, thicknessM: 600, cover: 0.8, puff: 0, cellM: 30000, density: 0.4 }),
      NONE(8300, 800),
    ],
    rain: 1, haze: 3, originEastM: 2000, originNorthM: 7000,
  },
];

export const DEFAULT_WEATHER_ID = 'showers';

export function weatherPreset(id: string): WeatherState | null {
  const p = WEATHER_PRESETS.find((w) => w.id === id);
  return p ? cloneWeather(p) : null;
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
    gustiness: n(a.gustiness, b.gustiness),
    turbulence: n(a.turbulence, b.turbulence),
    swellHsM: n(a.swellHsM, b.swellHsM),
    swellPeriodS: n(a.swellPeriodS, b.swellPeriodS),
    swellFromDeg: lerpBearing(a.swellFromDeg, b.swellFromDeg, t),
    layers,
    rain: n(a.rain, b.rain),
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

/** Wind speed profile: the surface layer follows a power law, then a smooth climb to the jet-stream wind, then back down above the tropopause. */
export function windSpeedAt(w: WeatherState, zMsl: number): number {
  const z = Math.max(zMsl, 10);
  const surface = w.windMs * Math.pow(Math.min(z, 900) / 10, 0.11);
  const atTop = w.windMs * Math.pow(90, 0.11);
  const aloft = lerp(atTop, Math.max(w.upperWindMs, atTop), smoothstep(900, 9000, z));
  return z <= 900 ? surface : aloft * (1 - 0.45 * smoothstep(11000, 16000, z));
}

/** The wind that is blowing at a height, without gusts. */
export function meanWindAt(w: WeatherState, zMsl: number): Wind {
  const z = Math.max(zMsl, 10);
  const from = w.windFromDeg + w.veerDeg * smoothstep(10, 1500, z) + 12 * smoothstep(1500, 9000, z);
  const speed = windSpeedAt(w, z);
  const v = windVector(speed, from);
  return { ...v, speed, fromDeg: ((from % 360) + 360) % 360 };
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
  private from: WeatherState;
  private to: WeatherState;
  private blendS = 1;
  private blendLenS = 1;

  constructor(initial: WeatherState, noise = makeCloudNoise(), weatherMap: WeatherMap | null = null) {
    this.state = cloneWeather(initial);
    this.from = cloneWeather(initial);
    this.to = cloneWeather(initial);
    this.noise = noise;
    this.weatherMap = weatherMap;
    this.drift = Array.from({ length: CLOUD_LAYERS }, () => [initial.originEastM, initial.originNorthM]);
    if (this.weatherMap) this.prepareSynopticSlabs();
    this.align();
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
      l0.baseM = 580;
      l0.thicknessM = 1780;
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

  /** Sample the synoptic weather map at theatre position (x east, y north), or null if using a uniform preset. */
  sampleMapAt(x: number, y: number): WeatherMapSample | null {
    if (!this.weatherMap) return null;
    return sampleWeatherMap(this.weatherMap, x, y, this.mapDrift[0], this.mapDrift[1]);
  }

  /** Returns the effective local CloudLayer at (x, y), modulated by the synoptic WeatherMap when active. */
  effectiveLayerAt(layerIndex: number, x: number, y: number): CloudLayer {
    const base = this.state.layers[layerIndex]!;
    if (!this.weatherMap) return base;
    const m = sampleWeatherMap(this.weatherMap, x, y, this.mapDrift[0], this.mapDrift[1]);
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
        cover: smoothstep(0.40, 0.92, m.cover) * 0.78,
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
    if (this.weatherMap) {
      // Synoptic fronts drift gently with ~32% of the mid-level steering flow.
      const steer = meanWindAt(this.state, 3000);
      this.mapDrift[0] += steer.east * 0.32 * dtS;
      this.mapDrift[1] += steer.north * 0.32 * dtS;
    }
    this.align();
  }

  /** Streaks lie along the wind at the layer's height. */
  private align(): void {
    for (const l of this.state.layers) {
      const w = meanWindAt(this.state, l.baseM + l.thicknessM / 2);
      l.alignRad = Math.atan2(w.north, w.east);
    }
  }

  meanWind(zMsl: number): Wind {
    return meanWindAt(this.state, zMsl);
  }

  /**
   * Wind at a place and time: the mean wind plus gusts. Over land and low down the air is rougher; in heaped cloud it is bumpier still.
   * When a synoptic WeatherMap is active, fronts and storm troughs carry stronger winds and heavier turbulence.
   */
  windAt(x: number, y: number, z: number, t: number, ground?: GroundContext): Vec3 {
    const s = this.state;
    const mean = meanWindAt(s, z);
    const localMap = this.sampleMapAt(x, y);
    // Modulate wind gently around the preset baseline so takeoff wind matches the chosen preset,
    // calming down in clear high-pressure ridges and strengthening inside heavier frontal troughs.
    const baseFactor = clamp(0.78 + this.overcast() * 0.24 + s.rain * 0.52, 0.75, 1.55);
    const windMul = localMap ? clamp(localMap.windFactor / baseFactor, 0.65, 1.45) : 1;
    let drag = 1;
    let rough = 1;
    if (ground) {
      // Friction slows the wind close to land and makes it rougher; the sea is smooth.
      const near = Math.exp(-Math.max(ground.aglM, 0) / 160);
      if (ground.land) {
        drag = 1 - 0.35 * near;
        rough = 1 + 0.5 * near;
      }
    }
    const surface = windSpeedAt(s, 10) * windMul;
    const localTurb = localMap ? clamp(s.turbulence * (0.75 + 0.35 * windMul), 0.25, 1.35) : s.turbulence;
    const sigma = localTurb * (0.15 + 0.1 * surface) * rough * (1 - 0.5 * smoothstep(2000, 8000, z)) * (0.35 + 0.65 * s.gustiness);
    const inCloud = this.cloudDensityAt(x, y, z);
    const heaped = 1 + 1.4 * inCloud * (0.4 + 0.6 * this.heapedShareAt(z, x, y));
    const sv = this.meanWind(10);
    const u = turbulenceUnit(x, y, z, t, sv.east * windMul, sv.north * windMul);
    const gain = sigma * heaped;
    return { x: mean.east * windMul * drag + u.x * gain, y: mean.north * windMul * drag + u.y * gain, z: u.z * gain * 0.6 };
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
    let best = 0;
    for (let i = 0; i < this.state.layers.length; i++) {
      const l = this.effectiveLayerAt(i, x, y);
      if (l.cover <= 0.001 || z < l.baseM || z > l.baseM + l.thicknessM) continue;
      const d = this.drift[i]!;
      const th = cloudThickness(l, layerNoise(l, this.noise, x - d[0], y - d[1]));
      if (th <= 0.001) continue;
      best = Math.max(best, cloudDensity(l, th, (z - l.baseM) / l.thicknessM) * Math.min(1, l.density * 1.4));
    }
    return best;
  }

  /** Rain rate (0..1) at a point: below or inside rain-bearing cloud, strongest under its thick cores. */
  rainAt(x: number, y: number, z: number): number {
    const s = this.state;
    const localMap = this.sampleMapAt(x, y);
    const rainScale = localMap ? clamp(localMap.precip * 1.18, 0, 1) : s.rain;
    if (rainScale <= 0.005) return 0;
    let best = 0;
    for (let i = 0; i < s.layers.length; i++) {
      const l = this.effectiveLayerAt(i, x, y);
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
    let t = 1;
    for (let i = 0; i < this.state.layers.length; i++) {
      const baseL = this.state.layers[i]!;
      const topAll = baseL.baseM + baseL.thicknessM;
      if (z > topAll) continue;
      const mid = baseL.baseM + baseL.thicknessM * 0.5;
      const k = (mid - z) / up;
      const sx = x + sun.x * k;
      const sy = y + sun.y * k;
      const l = this.effectiveLayerAt(i, sx, sy);
      if (l.cover <= 0.001) continue;
      const d = this.drift[i]!;
      const th = cloudThickness(l, layerNoise(l, this.noise, sx - d[0], sy - d[1]));
      if (th > 0.001) t *= columnSunTransmission(l, th, up);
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
    const cloudDensity = this.cloudDensityAt(x, y, z);
    const rainRate = this.rainAt(x, y, z);
    const temperatureC = marchAirTemperatureC(Math.max(0, z));
    const localMap = this.sampleMapAt(x, y);
    const baseTurb = localMap ? clamp(this.state.turbulence * (0.75 + 0.35 * localMap.windFactor), 0.25, 1.4) : this.state.turbulence;
    const turbulence = clamp(baseTurb * (0.85 + 0.35 * cloudDensity + 0.3 * rainRate), 0, 2);
    const liquidWaterGPerM3 = clamp(cloudDensity * 0.65 + rainRate * 0.55, 0, 1.5);
    const convectiveIntensity = clamp((rainRate - 0.65) / 0.35, 0, 1) * clamp(turbulence - 0.8, 0, 1);
    return {
      wind,
      cloudDensity,
      rainRate,
      turbulence,
      temperatureC,
      liquidWaterGPerM3,
      convectiveIntensity,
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

