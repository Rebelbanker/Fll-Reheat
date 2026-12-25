import { clamp, lerp, smoothstep, type Vec3 } from './vec';

// Storm cells: single showers and thunderstorms as things with a place, a size and a life, which the player can see from far off and must fly
// around (pure simulation, no DOM or Three.js). The cloud layers are broad patterns; a storm cell stands up through them.
//
// Two kinds, after real weather around Iceland:
//  - WINTER cells: the usual storm of the cold season. Cold air over a warmer sea; tops 4 to 6.5 km, snow and soft hail, now and then a flash.
//  - THUNDERHEADS: tall summer-style storms with tops near the tropopause, a wide anvil, large hail and frequent lightning. Rare in Iceland in
//    March, common in the 'Thunderstorms' weather.
//
// Cells live on a drifting grid of slots. Each slot runs through one life after another; its random numbers come from the slot, the life's number
// and the seed, so the same moment always gives the same storms, whatever order they are asked for. The cloud shader draws exactly these cells.

export const STORM_SLOT_M = 34_000;
export const STORM_LIFE_S = 3000;
/** Height of the anvil's underside, as a share of the storm's height above its base. */
export const ANVIL_FROM = 0.8;

export type StormKind = 'winter' | 'thunderhead';

export interface StormCell {
  readonly id: string;
  readonly kind: StormKind;
  /** Where the middle of its base is now, metres east and north. */
  eastM: number;
  northM: number;
  /** How far it is through its life, 0 to 1. */
  age: number;
  /** How strong it is now, 0 (just forming or gone) to 1. */
  strength: number;
  baseM: number;
  /** Top of the cloud now (it climbs as the storm grows). */
  topM: number;
  /** Radius of the tower at its base, metres. */
  radiusM: number;
  /** Radius of the anvil now (0 while there is none). */
  anvilM: number;
  /** How far the tower leans downwind per metre of height, east and north. */
  leanE: number;
  leanN: number;
}

/** What a storm does to the air at a point. */
export interface StormAir {
  /** Vertical and outflow wind the storm adds (m/s, east, north, up). */
  windE: number;
  windN: number;
  windUp: number;
  /** Size of the storm's own turbulence (m/s, RMS). */
  gustMs: number;
  /** Cloud 0..1, rain or snow 0..1, hail 0..1. */
  cloud: number;
  rain: number;
  hail: number;
  /** Lightning strikes on an aircraft here, per second, on average. */
  strikesPerS: number;
}

/** How likely storms are at a place: `amount` 0..1 share of slots that hold one, `tall` 0..1 share of those that are thunderheads. */
export type StormOdds = (eastM: number, northM: number) => { amount: number; tall: number };

export const CALM_STORM_AIR: StormAir = { windE: 0, windN: 0, windUp: 0, gustMs: 0, cloud: 0, rain: 0, hail: 0, strikesPerS: 0 };

function hash(i: number, j: number, life: number, salt: number, seed: number): number {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(life, 2147483629) + Math.imul(salt, 1274126177) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** What stays the same through one life of a slot. */
interface Seedling {
  kind: StormKind;
  /** Middle, metres in the drifting frame. */
  x: number;
  y: number;
  radiusM: number;
  heightM: number;
  peak: number;
}

export class StormField {
  /** How far the storms have been carried so far, metres east and north. */
  readonly drift: [number, number] = [0, 0];
  clockS = 0;
  /** What each slot holds in its present life (`cell` null: no storm this time). */
  private readonly slots = new Map<string, { life: number; cell: Seedling | null }>();
  /** The wind that tilts the towers, as metres downwind per metre of height. */
  private lean: [number, number] = [0, 0];

  constructor(readonly seed: number, private odds: StormOdds) {}

  /** Change how likely storms are (another weather was chosen). Storms already standing are rolled again. */
  setOdds(odds: StormOdds): void {
    this.odds = odds;
    this.slots.clear();
  }

  setLean(east: number, north: number): void {
    const s = Math.hypot(east, north);
    const k = s > 0.6 ? 0.6 / s : 1;
    this.lean = [east * k, north * k];
  }

  advance(dtS: number, driftEastMs: number, driftNorthMs: number): void {
    this.clockS += dtS;
    this.drift[0] += driftEastMs * dtS;
    this.drift[1] += driftNorthMs * dtS;
    if (this.slots.size > 4000) this.slots.clear();
  }

  private seedling(i: number, j: number, life: number): Seedling | null {
    const key = `${i},${j}`;
    const old = this.slots.get(key);
    if (old && old.life === life) return old.cell;
    const x = (i + 0.5 + (hash(i, j, life, 1, this.seed) - 0.5) * 0.7) * STORM_SLOT_M;
    const y = (j + 0.5 + (hash(i, j, life, 2, this.seed) - 0.5) * 0.7) * STORM_SLOT_M;
    const odds = this.odds(x, y);
    let s: Seedling | null = null;
    if (hash(i, j, life, 3, this.seed) < odds.amount) {
      const tall = hash(i, j, life, 4, this.seed) < odds.tall;
      const size = hash(i, j, life, 5, this.seed);
      const height = hash(i, j, life, 6, this.seed);
      s = {
        x, y,
        kind: tall ? 'thunderhead' : 'winter',
        radiusM: tall ? lerp(5200, 8600, size) : lerp(2600, 5200, size),
        heightM: tall ? lerp(8200, 10_200, height) : lerp(3700, 5900, height),
        peak: lerp(0.7, 1, hash(i, j, life, 7, this.seed)),
      };
    }
    this.slots.set(key, { life, cell: s });
    return s;
  }

  private cellAt(i: number, j: number): StormCell | null {
    const t = this.clockS / STORM_LIFE_S + hash(i, j, 0, 9, this.seed);
    const life = Math.floor(t);
    const s = this.seedling(i, j, life);
    if (!s) return null;
    const age = t - life;
    // Grows for a quarter of its life, stands for half of it, then rains itself out.
    const strength = s.peak * smoothstep(0, 0.25, age) * (1 - smoothstep(0.72, 1, age));
    if (strength < 0.02) return null;
    const baseM = s.kind === 'thunderhead' ? 900 : 550;
    const rise = smoothstep(0.02, 0.3, age);
    return {
      id: `${i},${j},${life}`,
      kind: s.kind,
      eastM: s.x + this.drift[0],
      northM: s.y + this.drift[1],
      age,
      strength,
      baseM,
      topM: baseM + s.heightM * lerp(0.35, 1, rise),
      radiusM: s.radiusM * lerp(0.6, 1, smoothstep(0, 0.3, age)),
      anvilM: s.radiusM * (s.kind === 'thunderhead' ? 2.6 : 1.7) * smoothstep(0.2, 0.55, age),
      leanE: this.lean[0],
      leanN: this.lean[1],
    };
  }

  /** The storms whose middle is within `reachM` of a place, nearest first. */
  near(eastM: number, northM: number, reachM: number): StormCell[] {
    const x = eastM - this.drift[0];
    const y = northM - this.drift[1];
    const out: Array<{ c: StormCell; d: number }> = [];
    const i0 = Math.floor((x - reachM) / STORM_SLOT_M);
    const i1 = Math.floor((x + reachM) / STORM_SLOT_M);
    const j0 = Math.floor((y - reachM) / STORM_SLOT_M);
    const j1 = Math.floor((y + reachM) / STORM_SLOT_M);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const c = this.cellAt(i, j);
        if (!c) continue;
        const d = Math.hypot(c.eastM - eastM, c.northM - northM);
        if (d <= reachM) out.push({ c, d });
      }
    }
    return out.sort((a, b) => a.d - b.d).map((o) => o.c);
  }

  /** Share of direct sunlight that gets past the storms to a point; `sun` points at the sun (east, north, up). The same rule is in stormNodes.ts. */
  sunTransmission(x: number, y: number, z: number, sun: Vec3): number {
    const up = Math.max(sun.z, 0.05);
    let vis = 1;
    for (const c of this.near(x, y, 80_000).slice(0, 5)) {
      if (z >= c.topM) continue;
      const ox = x - c.eastM - c.leanE * (z - c.baseM);
      const oy = y - c.northM - c.leanN * (z - c.baseM);
      const dx = sun.x / up - c.leanE;
      const dy = sun.y / up - c.leanN;
      const s = clamp(-(ox * dx + oy * dy) / Math.max(dx * dx + dy * dy, 1e-4), Math.max(c.baseM - z, 0), c.topM - z);
      const tower = 1 - smoothstep(0.62, 1.12, Math.hypot(ox + dx * s, oy + dy * s) / c.radiusM);
      const sA = Math.max(lerp(c.baseM, c.topM, 0.88) - z, 0);
      const l = Math.max(Math.hypot(c.leanE, c.leanN), 1e-3);
      const a = Math.max(c.anvilM, 1);
      const qa = Math.hypot(ox + dx * sA - (c.leanE / l) * a * 0.45, oy + dy * sA - (c.leanN / l) * a * 0.45) / a;
      const anvil = (1 - smoothstep(0.55, 1, qa)) * 0.5 * smoothstep(1500, 5000, a);
      vis *= 1 - Math.max(tower * 0.94, anvil) * smoothstep(0.02, 0.3, c.strength);
    }
    return vis;
  }

  /** What the storms do to the air at a point. */
  airAt(x: number, y: number, z: number): StormAir {
    let out = CALM_STORM_AIR;
    for (const c of this.near(x, y, 26_000)) {
      const a = stormCellAir(c, x, y, z);
      if (!a) continue;
      out = out === CALM_STORM_AIR ? a : {
        windE: out.windE + a.windE,
        windN: out.windN + a.windN,
        windUp: Math.abs(a.windUp) > Math.abs(out.windUp) ? a.windUp : out.windUp,
        gustMs: Math.max(out.gustMs, a.gustMs),
        cloud: Math.max(out.cloud, a.cloud),
        rain: Math.max(out.rain, a.rain),
        hail: Math.max(out.hail, a.hail),
        strikesPerS: out.strikesPerS + a.strikesPerS,
      };
    }
    return out;
  }
}

/** Distance from a storm's axis at a height, in tower radii, and the height as a share of the storm (0 base, 1 top). */
export function stormCoords(c: StormCell, x: number, y: number, z: number): { q: number; h: number; dx: number; dy: number } {
  const up = clamp(z - c.baseM, 0, c.topM - c.baseM);
  const dx = x - c.eastM - c.leanE * up;
  const dy = y - c.northM - c.leanN * up;
  return { q: Math.hypot(dx, dy) / c.radiusM, h: (z - c.baseM) / (c.topM - c.baseM), dx, dy };
}

/** The tower's outline: its radius at height share `h`, in base radii. The same numbers are in render/tsl/stormNodes.ts. */
export function towerRadius(h: number): number {
  return lerp(1, 0.68, smoothstep(0, 0.55, h)) * (1 - 0.35 * smoothstep(0.86, 1, h));
}

/** Cloud of one storm (0..1) at a point, without its fine lumps: tower and anvil. */
export function stormCloudAt(c: StormCell, x: number, y: number, z: number): number {
  if (z < c.baseM - 50 || z > c.topM) return 0;
  const { q, h, dx, dy } = stormCoords(c, x, y, z);
  const r = towerRadius(clamp(h, 0, 1));
  const tower = (1 - smoothstep(r * 0.8, r * 1.05, q)) * smoothstep(-0.02, 0.03, h) * (1 - smoothstep(0.93, 1, h));
  let anvil = 0;
  if (c.anvilM > 0 && h > ANVIL_FROM - 0.02) {
    const s = Math.hypot(c.leanE, c.leanN);
    const ox = s > 1e-3 ? (c.leanE / s) * c.anvilM * 0.45 : 0;
    const oy = s > 1e-3 ? (c.leanN / s) * c.anvilM * 0.45 : 0;
    const a = Math.hypot(dx - ox, dy - oy) / c.anvilM;
    anvil = 0.55 * (1 - smoothstep(0.6, 1, a)) * smoothstep(ANVIL_FROM - 0.02, ANVIL_FROM + 0.06, h) * (1 - smoothstep(0.92, 1, h));
  }
  return clamp(Math.max(tower, anvil) * smoothstep(0.02, 0.3, c.strength), 0, 1);
}

/** What one storm does to the air at a point, or null when it is out of its reach. */
export function stormCellAir(c: StormCell, x: number, y: number, z: number): StormAir | null {
  const flat = Math.hypot(x - c.eastM, y - c.northM);
  if (flat > c.radiusM * 3 + c.anvilM + (c.topM - c.baseM) * 0.6) return null;
  const tall = c.kind === 'thunderhead';
  const { q, h, dx, dy } = stormCoords(c, x, y, z);
  const s = c.strength;
  const cloud = stormCloudAt(c, x, y, z);

  // Up in the middle while it grows and stands; down in the rain, strongest low down and as it dies.
  const upPeak = tall ? 24 : 10;
  const dying = smoothstep(0.55, 0.9, c.age);
  const column = Math.max(0, Math.sin(Math.PI * clamp(h * 0.92 + 0.06, 0, 1)));
  const up = upPeak * s * (1 - 0.8 * dying) * Math.exp(-((q / 0.5) ** 2)) * column;
  const lee = clamp((dx * c.leanE + dy * c.leanN) / (c.radiusM * Math.max(Math.hypot(c.leanE, c.leanN), 1e-3)), -1, 1);
  const down = (tall ? 13 : 7) * s * Math.exp(-(((q - 0.7) / 0.3) ** 2)) * (0.75 + 0.25 * lee) * smoothstep(-0.12, 0.05, h) * (1 - smoothstep(0.35, 0.7, h));

  // Cold air from the rain spreads along the ground: a gust front round the storm.
  const ring = Math.exp(-(((flat / c.radiusM - 1.15) / 0.55) ** 2));
  const outflow = (tall ? 14 : 7) * s * ring * (1 - smoothstep(500, 1600, z));
  const ux = flat > 1 ? (x - c.eastM) / flat : 0;
  const uy = flat > 1 ? (y - c.northM) / flat : 0;

  // Rough air fills the cloud, reaches well outside it, and sits over the top.
  const inside = Math.max(cloud, 1 - smoothstep(0.7, 1.15, q)) * smoothstep(-0.25, 0.05, h) * (1 - smoothstep(1.0, 1.15, h));
  const outside = 0.3 * (1 - smoothstep(1, 2.6, q)) * smoothstep(-0.3, 0, h) * (1 - smoothstep(1.02, 1.25, h));
  const gustMs = (tall ? 7.5 : 3.6) * s * Math.max(inside, outside);

  const shaft = (1 - smoothstep(0.55, 0.95, q)) * smoothstep(0.12, 0.4, c.age);
  const rain = clamp(s * 1.1 * shaft * (1 - smoothstep(0.45, 0.8, h)), 0, 1);
  // Hail sits in and under the core; from tall storms some is thrown out on the lee side, into clear air.
  const core = (1 - smoothstep(0.35, 0.75, q)) * (1 - smoothstep(0.55, 0.85, h));
  const thrown = tall ? 0.3 * (1 - smoothstep(1, 1.6, q)) * Math.max(0, lee) * smoothstep(0.1, 0.3, h) * (1 - smoothstep(0.7, 0.9, h)) : 0;
  const hail = clamp((tall ? 1 : 0.4) * smoothstep(0.35, 0.8, s) * Math.max(core * smoothstep(0.15, 0.4, c.age), thrown), 0, 1);

  // An aircraft in or close to the cloud is struck now and then: about once in 40 s inside a thunderhead, once in 6 minutes inside a winter storm.
  const strikesPerS = (tall ? 1 / 40 : 1 / 360) * s * Math.max(inside, outside * 0.5);
  if (cloud <= 0 && gustMs < 0.02 && outflow < 0.02 && rain <= 0 && hail <= 0) return null;
  return { windE: ux * outflow, windN: uy * outflow, windUp: up - down, gustMs, cloud, rain, hail, strikesPerS };
}

/** Seconds between flashes from one storm, on average. */
export function flashGapS(c: StormCell): number {
  return (c.kind === 'thunderhead' ? 7 : 110) / Math.max(c.strength, 0.15);
}

/**
 * A weather radar's picture: the storms' echo on a grid, `nAz` columns from left to right across +-`halfRad` of the nose and `nR` rows from near
 * to far. Heavy rain weakens the beam, so what stands behind a strong storm shows weaker than it is, as on a real set.
 */
export function stormScope(
  field: StormField, x: number, y: number, z: number, headingRad: number, halfRad: number, rangeM: number, nAz: number, nR: number, out: Float32Array = new Float32Array(nAz * nR),
): Float32Array {
  out.fill(0);
  // The beam is a few degrees thick and is held level: storms whose tops are well below the aircraft are not seen.
  const cells = field.near(x, y, rangeM + 12_000).filter((c) => c.topM > z - 0.05 * Math.hypot(c.eastM - x, c.northM - y) - 500);
  if (cells.length === 0) return out;
  const dr = rangeM / nR;
  for (let i = 0; i < nAz; i++) {
    const a = headingRad + ((i + 0.5) / nAz * 2 - 1) * halfRad;
    const e = Math.sin(a);
    const n = Math.cos(a);
    let left = 1;
    for (let j = 0; j < nR; j++) {
      const r = (j + 0.5) * dr;
      let echo = 0;
      for (const c of cells) echo = Math.max(echo, stormEcho(c, x + e * r, y + n * r));
      out[j * nAz + i] = echo * left;
      left *= Math.exp(-echo * echo * (dr / 1000) * 0.09);
    }
  }
  return out;
}

/** Radar echo of the storms at a point on the ground, 0 (nothing) to 1 (the core of a thunderhead). Snow and small hail echo less than large hail and heavy rain. */
export function stormEcho(c: StormCell, x: number, y: number): number {
  const q = Math.hypot(x - c.eastM - c.leanE * 1500, y - c.northM - c.leanN * 1500) / c.radiusM;
  return clamp((c.kind === 'thunderhead' ? 1 : 0.62) * c.strength * (1 - smoothstep(0.25, 1.15, q)), 0, 1);
}
