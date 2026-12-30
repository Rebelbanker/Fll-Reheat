// A physical estimate of the sky's colour for the sun's height (Build C5a). Pure maths, no drawing, so it is tested on its own.
//
// Hillaire's (2020) atmosphere (Rayleigh air, Mie haze, ozone; 6,360 km planet, 100 km of air) integrated numerically along a few rays: single
// scattering for the colour of the zenith and of the horizon, plus an isotropic term standing in for the later bounces, and the sun's
// transmittance for the colour of direct sunlight. It runs on the CPU a few hundred steps at a time, only when the sun has moved a little, and
// replaces the hand-picked clear-sky colours of `sky.ts`: the palette (zenith, horizon, sun tint) then follows the sun's height by physics
// (a deep blue zenith and a pale horizon at noon, an orange sun and a rosy horizon near the ground, a dark red-violet sky after sunset)
// rather than by a table of colours. Weather (cloud, rain) still blends this palette towards grey in `sky.ts`.
//
// All colours are linear RGB, for a sun whose illuminance is 1. The game keeps its hand-tuned clear-sky colours as the anchor at the default
// afternoon sun (`ANCHOR_SUN_ELEVATION_DEG`, 24 degrees) and uses the model for how they change with the sun's height: `skyPaletteRatio` is the
// physical palette at the given sun divided, colour by colour, by the physical palette at the anchor, so the default look does not move.

export type Rgb = readonly [number, number, number];

const R_PLANET = 6360000;
const R_TOP = 6460000;
const RAYLEIGH_H = 8000;
const MIE_H = 1200;
/** Rayleigh scattering per metre at sea level (red, green, blue). */
const BETA_R: Rgb = [5.802e-6, 13.558e-6, 33.1e-6];
const BETA_M_SCAT = 3.996e-6;
const BETA_M_EXT = 4.44e-6;
const BETA_OZONE: Rgb = [0.65e-6, 1.881e-6, 0.085e-6];
const MIE_G = 0.8;
/** The weight of the isotropic "later bounces" term, a fraction of the sunlit scattering at each point. Estimated. */
const MULTI_SCATTER = 0.8;
/** The sun height of the game's default afternoon (14:30 at 64 N in early September), where the old hand-picked colours were tuned. */
export const ANCHOR_SUN_ELEVATION_DEG = 24.2;
const SKY_STEPS = 40;
const SUN_STEPS = 10;

type V3 = [number, number, number];
const dot3 = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The distance along a ray from `p` in the unit direction `d` to a sphere of radius `r` about the origin: [near, far], or null if it misses. */
function sphereHit(p: V3, d: V3, r: number): [number, number] | null {
  const b = dot3(p, d);
  const c = dot3(p, p) - r * r;
  const disc = b * b - c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  return [-b - s, -b + s];
}

function densities(h: number, aerosol: number): V3 {
  const hh = Math.max(h, 0);
  // Ozone: a tent 10 to 40 km up, peaking at 25 km.
  const oz = hh < 10000 || hh > 40000 ? 0 : hh < 25000 ? (hh - 10000) / 15000 : (40000 - hh) / 15000;
  return [Math.exp(-hh / RAYLEIGH_H), Math.exp(-hh / MIE_H) * aerosol, oz];
}

/** The transmittance (per colour) of the sun's light from the point `p` to the top of the air; zero when the planet is in the way. */
function sunTransmittance(p: V3, sun: V3, aerosol: number): V3 {
  const planet = sphereHit(p, sun, R_PLANET);
  if (planet && planet[1] > 0 && planet[0] > 0) return [0, 0, 0];
  const top = sphereHit(p, sun, R_TOP);
  if (!top) return [1, 1, 1];
  const len = top[1];
  let tr = 0;
  let tm = 0;
  let to = 0;
  let t0 = 0;
  for (let i = 0; i < SUN_STEPS; i++) {
    const t1 = (len * (i + 1) * (i + 1)) / (SUN_STEPS * SUN_STEPS);
    const tm1 = (t0 + t1) / 2;
    const q: V3 = [p[0] + sun[0] * tm1, p[1] + sun[1] * tm1, p[2] + sun[2] * tm1];
    const dn = densities(Math.hypot(q[0], q[1], q[2]) - R_PLANET, aerosol);
    const ds = t1 - t0;
    tr += dn[0] * ds;
    tm += dn[1] * ds;
    to += dn[2] * ds;
    t0 = t1;
  }
  return [0, 1, 2].map((c) => Math.exp(-(BETA_R[c]! * tr + BETA_M_EXT * tm + BETA_OZONE[c]! * to))) as V3;
}

const rayleighPhase = (c: number): number => (3 / (16 * Math.PI)) * (1 + c * c);
const miePhase = (c: number): number => {
  const g2 = MIE_G * MIE_G;
  return ((3 / (8 * Math.PI)) * ((1 - g2) * (1 + c * c))) / ((2 + g2) * Math.pow(1 + g2 - 2 * MIE_G * c, 1.5));
};

/** The radiance (linear, sun illuminance 1) along a ray from altitude `camAltM`, at `elevDeg` above the horizon and `azDeg` away from the sun's bearing. */
export function skyRadiance(sunElevDeg: number, elevDeg: number, azDeg: number, camAltM: number, aerosol: number): Rgb {
  const es = (sunElevDeg * Math.PI) / 180;
  const sun: V3 = [Math.cos(es), Math.sin(es), 0];
  const e = (elevDeg * Math.PI) / 180;
  const az = (azDeg * Math.PI) / 180;
  const dir: V3 = [Math.cos(e) * Math.cos(az), Math.sin(e), Math.cos(e) * Math.sin(az)];
  const cosT = dot3(dir, sun);
  const origin: V3 = [0, R_PLANET + Math.max(camAltM, 0), 0];
  const top = sphereHit(origin, dir, R_TOP);
  if (!top) return [0, 0, 0];
  const len = top[1];
  const phaseR = rayleighPhase(cosT);
  const phaseM = miePhase(cosT);
  let tauR = 0;
  let tauM = 0;
  let tauO = 0;
  const out: V3 = [0, 0, 0];
  let t0 = 0;
  for (let i = 0; i < SKY_STEPS; i++) {
    const t1 = (len * (i + 1) * (i + 1)) / (SKY_STEPS * SKY_STEPS);
    const tm = (t0 + t1) / 2;
    const ds = t1 - t0;
    const q: V3 = [origin[0] + dir[0] * tm, origin[1] + dir[1] * tm, origin[2] + dir[2] * tm];
    const dn = densities(Math.hypot(q[0], q[1], q[2]) - R_PLANET, aerosol);
    tauR += dn[0] * ds;
    tauM += dn[1] * ds;
    tauO += dn[2] * ds;
    const sunT = sunTransmittance(q, sun, aerosol);
    for (let c = 0; c < 3; c++) {
      const view = Math.exp(-(BETA_R[c]! * tauR + BETA_M_EXT * tauM + BETA_OZONE[c]! * tauO));
      const scatterR = BETA_R[c]! * dn[0];
      const scatterM = BETA_M_SCAT * dn[1];
      const single = scatterR * phaseR + scatterM * phaseM;
      const bounce = ((scatterR + scatterM) * MULTI_SCATTER) / (4 * Math.PI);
      out[c] = out[c]! + view * sunT[c]! * (single + bounce) * ds;
    }
    t0 = t1;
  }
  return [out[0], out[1], out[2]];
}

/** The colour of direct sunlight at the camera, scaled so its brightest channel is 1 (the sun's strength is set elsewhere, from `beam`). */
export function sunTintAt(sunElevDeg: number, camAltM: number, aerosol: number): Rgb {
  const es = (Math.max(sunElevDeg, -4) * Math.PI) / 180;
  const sun: V3 = [Math.cos(es), Math.sin(es), 0];
  const t = sunTransmittance([0, R_PLANET + Math.max(camAltM, 0), 0], sun, aerosol);
  const m = Math.max(t[0], t[1], t[2], 1e-6);
  return [t[0] / m, t[1] / m, t[2] / m];
}

export interface SkyPalette {
  /** Straight up. */
  zenith: Rgb;
  /** Low in the sky, away from the sun (a mean of the side and the anti-solar horizon). */
  horizon: Rgb;
  /** Direct sunlight's colour, brightest channel 1, redder as the sun lowers. */
  sunTint: Rgb;
}

/** Zenith and horizon colour and sun colour for a sun `sunElevDeg` above the horizon, sea level, normal haze (`aerosol` 1). */
export function skyPalette(sunElevDeg: number, camAltM = 0, aerosol = 1): SkyPalette {
  const zenith = skyRadiance(sunElevDeg, 90, 0, camAltM, aerosol);
  const side = skyRadiance(sunElevDeg, 6, 90, camAltM, aerosol);
  const anti = skyRadiance(sunElevDeg, 6, 160, camAltM, aerosol);
  const horizon: Rgb = [(side[0] + anti[0]) / 2, (side[1] + anti[1]) / 2, (side[2] + anti[2]) / 2];
  return { zenith, horizon, sunTint: sunTintAt(sunElevDeg, camAltM, aerosol) };
}

export interface SkyPaletteRatio {
  /** Multipliers for the clear zenith colour, per channel (1 at the anchor sun height). */
  zenith: Rgb;
  /** Multipliers for the clear horizon colour. */
  horizon: Rgb;
  /** Multipliers for the sky's mean (ambient) colour. */
  ambient: Rgb;
  /** The sun's colour (brightest channel 1). */
  sunTint: Rgb;
  /** The sun's colour divided by its colour at the anchor, per channel and at most 1 (for scaling a light colour tuned at the anchor). */
  sunTintRatio: Rgb;
}

let anchor: SkyPalette | null = null;

// A single palette stands for the whole sky, but a low sun reddens only the half near it (the far side keeps its blue), so the colour change is
// softened with an exponent below 1: the zenith the most (it stays blue at dusk), the horizon the least.
const ratio = (a: Rgb, b: Rgb, max: number, k: number): Rgb =>
  [0, 1, 2].map((c) => Math.min(Math.pow(a[c]! / Math.max(b[c]!, 1e-9), k), max)) as unknown as Rgb;

/**
 * How the clear sky's colours change with the sun's height, relative to the default afternoon: each channel of the zenith and horizon
 * multiplied by `ratio` (capped at 4, so a very dark anchor channel cannot blow up), and the sun's colour as it is.
 */
export function skyPaletteRatio(sunElevDeg: number, aerosol = 1): SkyPaletteRatio {
  anchor ??= skyPalette(ANCHOR_SUN_ELEVATION_DEG, 0, 1);
  const p = skyPalette(sunElevDeg, 0, aerosol);
  const amb = (z: Rgb, h: Rgb): Rgb => [0.42 * z[0] + 0.58 * h[0], 0.42 * z[1] + 0.58 * h[1], 0.42 * z[2] + 0.58 * h[2]];
  return {
    zenith: ratio(p.zenith, anchor.zenith, 4, 0.45),
    horizon: ratio(p.horizon, anchor.horizon, 4, 0.7),
    ambient: ratio(amb(p.zenith, p.horizon), amb(anchor.zenith, anchor.horizon), 4, 0.6),
    sunTint: p.sunTint,
    sunTintRatio: [0, 1, 2].map((c) => Math.min(p.sunTint[c]! / Math.max(anchor!.sunTint[c]!, 1e-9), 1)) as unknown as Rgb,
  };
}

/** `skyPaletteRatio` again only once the sun has moved a quarter of a degree (or the haze a little): a smooth, cheap stream for the game's frames. */
export function makeSkyPaletteCache(): (sunElevDeg: number, aerosol?: number) => SkyPaletteRatio {
  let lastEl = Number.NaN;
  let lastAer = Number.NaN;
  let cached: SkyPaletteRatio | null = null;
  return (sunElevDeg: number, aerosol = 1): SkyPaletteRatio => {
    if (cached && Math.abs(sunElevDeg - lastEl) < 0.25 && Math.abs(aerosol - lastAer) < 0.05) return cached;
    lastEl = sunElevDeg;
    lastAer = aerosol;
    cached = skyPaletteRatio(sunElevDeg, aerosol);
    return cached;
  };
}

/** Dimensions of the non-linear Hillaire (2020) CPU-integrated Sky-View LUT (Build C5b). */
export const SKY_LUT_W = 128;
export const SKY_LUT_H = 64;
const LUT_SKY_STEPS = 12;
const LUT_SUN_STEPS = 4;
/** Converts unit-sun Hillaire spectral radiance to engine linear HDR units matching CLEAR_ZENITH / CLEAR_HORIZON at 24.2° sun. */
const SKY_LUT_EXPOSURE = 6.8;

/** Non-linear latitude UV packing concentrating texels near the horizon (el = 0) for crisp twilight/Earth-shadow bands. */
export function encodeSkyLutV(elevRad: number): number {
  const halfPi = Math.PI * 0.5;
  const clamped = Math.max(-halfPi, Math.min(halfPi, elevRad));
  const s = Math.sqrt(Math.abs(clamped) / halfPi);
  return 0.5 + 0.5 * (clamped < 0 ? -s : s);
}

/** Inverse of `encodeSkyLutV`: converts normalized texture V ∈ [0, 1] to view elevation in radians. */
export function decodeSkyLutV(v: number): number {
  const s = (Math.max(0, Math.min(1, v)) - 0.5) * 2;
  return (s < 0 ? -s * s : s * s) * (Math.PI * 0.5);
}

function sunTransmittanceFast(p0: number, p1: number, p2: number, sun0: number, sun1: number, sun2: number, aerosol: number, out: [number, number, number]): void {
  const b = p0 * sun0 + p1 * sun1 + p2 * sun2;
  const pp = p0 * p0 + p1 * p1 + p2 * p2;
  const discP = b * b - (pp - R_PLANET * R_PLANET);
  if (discP >= 0) {
    const s = Math.sqrt(discP);
    if (-b - s > 0 && -b + s > 0) {
      out[0] = 0; out[1] = 0; out[2] = 0;
      return;
    }
  }
  const discT = b * b - (pp - R_TOP * R_TOP);
  if (discT < 0) {
    out[0] = 1; out[1] = 1; out[2] = 1;
    return;
  }
  const len = -b + Math.sqrt(discT);
  let tr = 0;
  let tm = 0;
  let to = 0;
  let t0 = 0;
  for (let i = 0; i < LUT_SUN_STEPS; i++) {
    const t1 = (len * (i + 1) * (i + 1)) / (LUT_SUN_STEPS * LUT_SUN_STEPS);
    const tm1 = 0.5 * (t0 + t1);
    const q0 = p0 + sun0 * tm1;
    const q1 = p1 + sun1 * tm1;
    const q2 = p2 + sun2 * tm1;
    const hh = Math.max(Math.hypot(q0, q1, q2) - R_PLANET, 0);
    const oz = hh < 10000 || hh > 40000 ? 0 : hh < 25000 ? (hh - 10000) / 15000 : (40000 - hh) / 15000;
    const ds = t1 - t0;
    tr += Math.exp(-hh / RAYLEIGH_H) * ds;
    tm += Math.exp(-hh / MIE_H) * aerosol * ds;
    to += oz * ds;
    t0 = t1;
  }
  out[0] = Math.exp(-(BETA_R[0] * tr + BETA_M_EXT * tm + BETA_OZONE[0] * to));
  out[1] = Math.exp(-(BETA_R[1] * tr + BETA_M_EXT * tm + BETA_OZONE[1] * to));
  out[2] = Math.exp(-(BETA_R[2] * tr + BETA_M_EXT * tm + BETA_OZONE[2] * to));
}

// ---- Light scattered more than once -------------------------------------------------------------------------------------------------------------
// After its first scattering the light spreads out and fills the whole air almost evenly. Towards the horizon the direct light has lost its blue, so without
// this part the low sky goes yellow-green; with it the low sky is the pale blue-white of photographs. Hillaire 2020, section 5.5: the light of the second
// scattering is summed over all directions, and the later ones follow as a geometric series. It depends only on the height, the sun's height over that
// place and how light the ground is, so it is worked out once per ground brightness and then read from a small table.
const MS_H = 12;
const MS_SUN = 24;
const MS_TOP_M = 60000;
const MS_SUN_MIN = -0.25;
const MS_DIRS: V3[] = [];
for (let i = 0; i < 48; i++) {
  const y = 1 - (2 * i + 1) / 48;
  const r = Math.sqrt(1 - y * y);
  MS_DIRS.push([r * Math.cos(i * 2.39996), y, r * Math.sin(i * 2.39996)]);
}
const msHeight = (i: number): number => MS_TOP_M * (i / (MS_H - 1)) ** 2;
const msSunCos = (j: number): number => { const t = (j / (MS_SUN - 1)) * 2 - 1; return MS_SUN_MIN + (1 - MS_SUN_MIN) * ((t + 1) / 2) ** 1.6; };
const msTables = new Map<string, Float32Array>();

/** The table for a ground that throws back the share `albedo` of the light (0 dark sea and lava, 0.8 fresh snow), rounded to steps of 0.05. */
export function multiScatterTable(albedo: number, aerosol = 1): Float32Array {
  const alb = Math.round(Math.max(0, Math.min(0.9, albedo)) * 20) / 20;
  const key = `${alb}:${aerosol.toFixed(2)}`;
  let t = msTables.get(key);
  if (t) return t;
  t = new Float32Array(MS_H * MS_SUN * 3);
  const sunT: [number, number, number] = [1, 1, 1];
  const steps = 10;
  for (let i = 0; i < MS_H; i++) for (let j = 0; j < MS_SUN; j++) {
    const o1 = R_PLANET + msHeight(i) + 1;
    const sy = msSunCos(j);
    const sx = Math.sqrt(Math.max(0, 1 - sy * sy));
    const L = [0, 0, 0];
    const F = [0, 0, 0];
    for (const d of MS_DIRS) {
      const b = o1 * d[1];
      let len = -b + Math.sqrt(Math.max(b * b - (o1 * o1 - R_TOP * R_TOP), 0));
      const discPl = b * b - (o1 * o1 - R_PLANET * R_PLANET);
      const ground = discPl >= 0 && -b - Math.sqrt(discPl) > 0;
      if (ground) len = -b - Math.sqrt(discPl);
      const tau = [0, 0, 0];
      let t0 = 0;
      for (let k = 0; k < steps; k++) {
        const t1 = (len * (k + 1) * (k + 1)) / (steps * steps);
        const tm = (t0 + t1) / 2;
        const ds = t1 - t0;
        const q: V3 = [d[0] * tm, o1 + d[1] * tm, d[2] * tm];
        const dn = densities(Math.hypot(q[0], q[1], q[2]) - R_PLANET, aerosol);
        sunTransmittanceFast(q[0], q[1], q[2], sx, sy, 0, aerosol, sunT);
        for (let c = 0; c < 3; c++) {
          const ext = BETA_R[c]! * dn[0] + BETA_M_EXT * dn[1] + BETA_OZONE[c]! * dn[2];
          const sc = BETA_R[c]! * dn[0] + BETA_M_SCAT * dn[1];
          // The light lost inside a step is averaged over the step, so long steps near the horizon do not lose energy.
          const step = Math.exp(-tau[c]!) * (ext > 0 ? (1 - Math.exp(-ext * ds)) / ext : ds);
          L[c] = L[c]! + (sunT[c]! * sc * step) / (4 * Math.PI);
          F[c] = F[c]! + sc * step;
          tau[c] = tau[c]! + ext * ds;
        }
        t0 = t1;
      }
      if (ground && alb > 0) {
        const g: V3 = [d[0] * len, o1 + d[1] * len, d[2] * len];
        const r = Math.hypot(g[0], g[1], g[2]);
        const cosSun = (g[0] * sx + g[1] * sy) / r;
        if (cosSun > 0) {
          sunTransmittanceFast((g[0] / r) * (R_PLANET + 2), (g[1] / r) * (R_PLANET + 2), (g[2] / r) * (R_PLANET + 2), sx, sy, 0, aerosol, sunT);
          for (let c = 0; c < 3; c++) L[c] = L[c]! + (Math.exp(-tau[c]!) * sunT[c]! * cosSun * alb) / Math.PI;
        }
        for (let c = 0; c < 3; c++) F[c] = F[c]! + Math.exp(-tau[c]!) * alb;
      }
    }
    for (let c = 0; c < 3; c++) t[(i * MS_SUN + j) * 3 + c] = L[c]! / MS_DIRS.length / (1 - Math.min(0.95, F[c]! / MS_DIRS.length));
  }
  msTables.set(key, t);
  return t;
}

/** Reads the table at a height above the sea and a cosine of the angle between the sun and straight up. */
function multiScatterAt(t: Float32Array, h: number, cosSun: number, out: [number, number, number]): void {
  const x = Math.sqrt(Math.min(Math.max(h, 0), MS_TOP_M) / MS_TOP_M) * (MS_H - 1);
  const y = Math.pow(Math.min(1, Math.max(0, (cosSun - MS_SUN_MIN) / (1 - MS_SUN_MIN))), 1 / 1.6) * (MS_SUN - 1);
  const i = Math.min(MS_H - 2, Math.floor(x));
  const j = Math.min(MS_SUN - 2, Math.floor(y));
  const u = x - i;
  const v = y - j;
  for (let c = 0; c < 3; c++) {
    const a = t[(i * MS_SUN + j) * 3 + c]! * (1 - v) + t[(i * MS_SUN + j + 1) * 3 + c]! * v;
    const b = t[((i + 1) * MS_SUN + j) * 3 + c]! * (1 - v) + t[((i + 1) * MS_SUN + j + 1) * 3 + c]! * v;
    out[c] = a * (1 - u) + b * u;
  }
}

/** The mean light over a step that dims it by `tau`, relative to the light at the step's far end. */
const stepMean = (tau: number): number => (tau < 1e-4 ? 1 : (Math.exp(tau) - 1) / tau);

/**
 * Populates a `SKY_LUT_W × SKY_LUT_H` RGBA32F array with Hillaire (2020) clear-sky radiance for sun elevation `sunElevDeg`
 * and observer altitude `camAltM`. Horizontally parameterized by azimuth away from sun `[0, π]`, vertically non-linear at horizon.
 */
export function fillSkyViewLut(out: Float32Array, sunElevDeg: number, camAltM: number, aerosol = 1, groundAlbedo?: number): void {
  // Without a ground brightness: the old single-scattering sky.
  const ms = groundAlbedo === undefined ? null : multiScatterTable(groundAlbedo, aerosol);
  const bounceOf: [number, number, number] = [0, 0, 0];
  const es = (sunElevDeg * Math.PI) / 180;
  const sun0 = Math.cos(es);
  const sun1 = Math.sin(es);
  const sun2 = 0;
  const alt = Math.max(camAltM, 0);
  const o1 = R_PLANET + alt;
  const sunT: [number, number, number] = [1, 1, 1];

  for (let j = 0; j < SKY_LUT_H; j++) {
    const e = decodeSkyLutV((j + 0.5) / SKY_LUT_H);
    const ce = Math.cos(e);
    const se = Math.sin(e);
    const b = o1 * se;
    const cTop = o1 * o1 - R_TOP * R_TOP;
    const discTop = Math.max(b * b - cTop, 0);
    let maxDist = -b + Math.sqrt(discTop);
    let hitPlanet = false;
    const cPl = o1 * o1 - R_PLANET * R_PLANET;
    const discPl = b * b - cPl;
    if (discPl >= 0) {
      const tNearPl = -b - Math.sqrt(discPl);
      if (tNearPl > 0) {
        maxDist = Math.min(maxDist, tNearPl);
        hitPlanet = true;
      }
    }

    for (let i = 0; i < SKY_LUT_W; i++) {
      const az = ((i + 0.5) / SKY_LUT_W) * Math.PI;
      const d0 = ce * Math.cos(az);
      const d1 = se;
      const d2 = ce * Math.sin(az);
      const cosT = d0 * sun0 + d1 * sun1;
      const phaseR = rayleighPhase(cosT);
      const phaseM = miePhase(cosT);

      let tauR = 0;
      let tauM = 0;
      let tauO = 0;
      let r0 = 0;
      let r1 = 0;
      let r2 = 0;
      let t0 = 0;
      for (let s = 0; s < LUT_SKY_STEPS; s++) {
        const t1 = (maxDist * (s + 1) * (s + 1)) / (LUT_SKY_STEPS * LUT_SKY_STEPS);
        const tm = 0.5 * (t0 + t1);
        const ds = t1 - t0;
        const q0 = d0 * tm;
        const q1 = o1 + d1 * tm;
        const q2 = d2 * tm;
        const hh = Math.max(Math.hypot(q0, q1, q2) - R_PLANET, 0);
        const dr = Math.exp(-hh / RAYLEIGH_H);
        const dm = Math.exp(-hh / MIE_H) * aerosol;
        const dOz = hh < 10000 || hh > 40000 ? 0 : hh < 25000 ? (hh - 10000) / 15000 : (40000 - hh) / 15000;
        tauR += dr * ds;
        tauM += dm * ds;
        tauO += dOz * ds;
        sunTransmittanceFast(q0, q1, q2, sun0, sun1, sun2, aerosol, sunT);

        let viewR = Math.exp(-(BETA_R[0] * tauR + BETA_M_EXT * tauM + BETA_OZONE[0] * tauO));
        let viewG = Math.exp(-(BETA_R[1] * tauR + BETA_M_EXT * tauM + BETA_OZONE[1] * tauO));
        let viewB = Math.exp(-(BETA_R[2] * tauR + BETA_M_EXT * tauM + BETA_OZONE[2] * tauO));

        if (ms) {
          // The steps grow to tens of kilometres near the horizon, where blue light is lost within a few: average the loss over the step
          // instead of taking its far end, which starved the low sky of blue.
          viewR *= stepMean((BETA_R[0] * dr + BETA_M_EXT * dm + BETA_OZONE[0] * dOz) * ds);
          viewG *= stepMean((BETA_R[1] * dr + BETA_M_EXT * dm + BETA_OZONE[1] * dOz) * ds);
          viewB *= stepMean((BETA_R[2] * dr + BETA_M_EXT * dm + BETA_OZONE[2] * dOz) * ds);
        }

        const scR0 = BETA_R[0] * dr;
        const scR1 = BETA_R[1] * dr;
        const scR2 = BETA_R[2] * dr;
        const scM = BETA_M_SCAT * dm;
        if (ms) multiScatterAt(ms, hh, (q0 * sun0 + q1 * sun1) / Math.max(1, Math.hypot(q0, q1, q2)), bounceOf);
        else for (let c = 0; c < 3; c++) bounceOf[c] = (MULTI_SCATTER / (4 * Math.PI)) * sunT[c]!;

        r0 += viewR * (sunT[0] * (scR0 * phaseR + scM * phaseM) + (scR0 + scM) * bounceOf[0]) * ds;
        r1 += viewG * (sunT[1] * (scR1 * phaseR + scM * phaseM) + (scR1 + scM) * bounceOf[1]) * ds;
        r2 += viewB * (sunT[2] * (scR2 * phaseR + scM * phaseM) + (scR2 + scM) * bounceOf[2]) * ds;
        t0 = t1;
      }

      if (hitPlanet) {
        // Diffuse North Atlantic ground/ocean ambient contribution at the planet terminus keeps below-horizon lookup smooth.
        const sunVis = Math.max(0, Math.min(1, (sunElevDeg + 4) / 12));
        const viewR = Math.exp(-(BETA_R[0] * tauR + BETA_M_EXT * tauM + BETA_OZONE[0] * tauO));
        const viewG = Math.exp(-(BETA_R[1] * tauR + BETA_M_EXT * tauM + BETA_OZONE[1] * tauO));
        const viewB = Math.exp(-(BETA_R[2] * tauR + BETA_M_EXT * tauM + BETA_OZONE[2] * tauO));
        const seaBounce = 0.035 * sunVis;
        r0 += viewR * seaBounce * 0.45;
        r1 += viewG * seaBounce * 0.65;
        r2 += viewB * seaBounce * 0.85;
      }

      const idx = (j * SKY_LUT_W + i) * 4;
      out[idx] = r0 * SKY_LUT_EXPOSURE;
      out[idx + 1] = r1 * SKY_LUT_EXPOSURE;
      out[idx + 2] = r2 * SKY_LUT_EXPOSURE;
      out[idx + 3] = 1;
    }
  }
}
