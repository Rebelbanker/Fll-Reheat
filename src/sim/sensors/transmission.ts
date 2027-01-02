import { CLOUD_SIGMA, cloudDensity } from '../clouds';
import { stormCellAir, type StormCell } from '../storms';
import type { WeatherSystem } from '../weather';
import { clamp, type Vec3 } from '../vec';

// How much of a signal gets through the cloud, rain and haze between two points, for each kind of sensor. Plan: claude/WEAPONS-PLAN.md section 4.
//
// The cloud and rain come from the same functions (and the same noise picture) the sky shader draws from, so if you see a target go into a
// cloud, a heat-seeker loses it too. Only the slices of the line that pass through a cloud layer's heights are sampled; the rest is clear air.

/** Infrared (3-5 micrometres), visible light / TV, the 1.06 micrometre laser, and radar bands. */
export type Band = 'ir' | 'visible' | 'laser' | 'radar-x' | 'radar-s' | 'radar-vhf';

/** What the transmission check needs to know about the air. WeatherSystem provides it (weatherField); tests can make their own. */
export interface AtmosphereField {
  /** Altitude bands (metres) where cloud can be, so the rest of the line is skipped. */
  cloudBands(): Array<{ baseM: number; topM: number }>;
  /** Cloud extinction for visible light at a point, per metre (0 in clear air). Density-1 cloud is CLOUD_SIGMA (about 100 m kills light). */
  cloudExtinctionAt(x: number, y: number, z: number): number;
  /** Rain at a point, millimetres per hour. */
  rainMmH(x: number, y: number, z: number): number;
  /** Highest point rain can fall from (metres), so the rain check can stop there. */
  rainTopM(): number;
  /** Haze in the clear air: the density of the picture's exponential-squared fog (1/metres). */
  hazeDensity(): number;
  /** Storm cells that may stand on the line from a to b (sim/storms.ts); their cloud and rain come on top of the layers'. */
  stormsBetween?(a: Vec3, b: Vec3): readonly StormCell[];
}

/** Rain rate (mm/h) for the sim's rain of 1 (the heaviest it gives). Estimated: "very heavy rain". */
export const RAIN_MM_H_AT_1 = 25;
/** The clear-day haze of the picture (the fog density the game has always had); weather scales it. Shared with src/render/weatherRig.ts. */
export const BASE_HAZE_FOG = 0.000048;
/** Liquid water in a density-1 cloud, grams per cubic metre (a thick cumulus; estimated). */
export const LWC_G_M3_AT_1 = 1.0;
/** Storm cloud holds more water than ordinary cloud, but much of it is ice, which hardly weakens radar (estimated). */
const STORM_LWC = 0.8;

interface BandCoefficients {
  /** Multiplier on the visible-light cloud extinction (optical and infrared bands). */
  cloud: number;
  /** Radar: cloud attenuation, dB per km per g/m3 of liquid water (ITU-R P.840 at 0 C). */
  cloudDbPerKmPerG: number;
  /** Rain: optical bands use sigma = a R^b per km; radar bands gamma = k R^alpha dB per km (ITU-R P.838). */
  rainA: number;
  rainB: number;
  rainRadarK: number;
  rainRadarAlpha: number;
  /** Multiplier on the haze density (exponential-squared, like the picture). */
  haze: number;
  /** Water vapour absorption in the infrared, per km at sea level. */
  vapourPerKm: number;
}

// Optical numbers are estimated (cloud droplets are much bigger than these wavelengths, so cloud blocks them all about equally; haze affects
// infrared least). Radar numbers: cloud from the ITU-R P.840 water model at 0 C (0.093 at 10 GHz, 0.008 at 3 GHz, computed), rain from
// ITU-R P.838-1 (10 GHz horizontal: k = 0.0101, alpha = 1.276; 3 GHz interpolated between the 2 and 4 GHz rows: k = 0.000358, alpha = 1.055).
const BANDS: Record<Band, BandCoefficients> = {
  visible: { cloud: 1, cloudDbPerKmPerG: 0, rainA: 0.25, rainB: 0.63, rainRadarK: 0, rainRadarAlpha: 1, haze: 1, vapourPerKm: 0 },
  laser: { cloud: 1, cloudDbPerKmPerG: 0, rainA: 0.25, rainB: 0.63, rainRadarK: 0, rainRadarAlpha: 1, haze: 0.7, vapourPerKm: 0.02 },
  ir: { cloud: 0.8, cloudDbPerKmPerG: 0, rainA: 0.2, rainB: 0.63, rainRadarK: 0, rainRadarAlpha: 1, haze: 0.3, vapourPerKm: 0.05 },
  'radar-x': { cloud: 0, cloudDbPerKmPerG: 0.093, rainA: 0, rainB: 1, rainRadarK: 0.0101, rainRadarAlpha: 1.276, haze: 0, vapourPerKm: 0 },
  'radar-s': { cloud: 0, cloudDbPerKmPerG: 0.008, rainA: 0, rainB: 1, rainRadarK: 0.000358, rainRadarAlpha: 1.055, haze: 0, vapourPerKm: 0 },
  'radar-vhf': { cloud: 0, cloudDbPerKmPerG: 0, rainA: 0, rainB: 1, rainRadarK: 0, rainRadarAlpha: 1, haze: 0, vapourPerKm: 0 },
};

export const isRadarBand = (b: Band): boolean => b.startsWith('radar');

export interface TransmissionResult {
  /** Share of the signal's power that gets through, one way (0..1). Square it for a radar's two-way trip. */
  t: number;
  /** Metres of the line inside cloud (extinction above a trace). */
  cloudPathM: number;
  /** Optical depth from cloud alone (0 for radar). */
  cloudDepth: number;
  /** Losses in decibels, by cause. */
  cloudDb: number;
  rainDb: number;
  hazeDb: number;
  /** Water vapour absorption (infrared and laser only). */
  vapourDb: number;
  /** Samples taken (for the cost budget). */
  samples: number;
}

const toDb = (t: number) => (t > 0 ? -10 * Math.log10(t) : 300);

/** Optical depth from which nothing at all comes through. */
const OPAQUE = 16;

/** One-way transmission from A to B (x east, y north, z up, metres) in a band. */
export function transmission(air: AtmosphereField | null, a: Vec3, b: Vec3, band: Band): TransmissionResult {
  const res: TransmissionResult = { t: 1, cloudPathM: 0, cloudDepth: 0, cloudDb: 0, rainDb: 0, hazeDb: 0, vapourDb: 0, samples: 0 };
  const L = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  if (!air || L < 1) return res;
  const c = BANDS[band];
  const radar = isRadarBand(band);
  const at = (f: number): Vec3 => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f });
  // Part of the line (as fractions 0..1) between two heights.
  const span = (lo: number, hi: number): [number, number] | null => {
    const dz = b.z - a.z;
    if (Math.abs(dz) < 1e-6) return a.z >= lo && a.z <= hi ? [0, 1] : null;
    let f0 = (lo - a.z) / dz;
    let f1 = (hi - a.z) / dz;
    if (f0 > f1) [f0, f1] = [f1, f0];
    f0 = Math.max(f0, 0);
    f1 = Math.min(f1, 1);
    return f1 > f0 ? [f0, f1] : null;
  };

  // ---- Cloud ----
  let tau = 0; // optical depth (optical bands)
  let lwcKm = 0; // grams per cubic metre times km (radar)
  for (const band2 of air.cloudBands()) {
    const s = span(band2.baseM, band2.topM);
    if (!s) continue;
    const segM = (s[1] - s[0]) * L;
    const n = Math.max(2, Math.min(96, Math.ceil(segM / 40)));
    const ds = segM / n;
    for (let i = 0; i < n; i++) {
      const p = at(s[0] + ((i + 0.5) / n) * (s[1] - s[0]));
      const ext = air.cloudExtinctionAt(p.x, p.y, p.z);
      res.samples++;
      if (ext <= 1e-6) continue;
      res.cloudPathM += ds;
      tau += ext * ds * c.cloud;
      lwcKm += (ext / CLOUD_SIGMA) * LWC_G_M3_AT_1 * (ds / 1000);
    }
  }

  // ---- Storm cells: their tower, anvil and rain, looked at only where the line passes them ----
  let stormRain = 0; // decibels (radar) or optical depth
  for (const cell of air.stormsBetween?.(a, b) ?? []) {
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const l2 = Math.max(ex * ex + ey * ey, 1);
    const reachM = Math.max(cell.radiusM * 1.2, cell.anvilM * 1.5) + (cell.topM - cell.baseM) * Math.hypot(cell.leanE, cell.leanN);
    const f = ((cell.eastM - a.x) * ex + (cell.northM - a.y) * ey) / l2;
    if (Math.hypot(a.x + ex * f - cell.eastM, a.y + ey * f - cell.northM) > reachM) continue;
    const half = reachM / Math.sqrt(l2);
    const f0 = clamp(f - half, 0, 1);
    const f1 = clamp(f + half, 0, 1);
    if (f1 <= f0) continue;
    const segM = (f1 - f0) * L;
    const n = Math.max(4, Math.min(40, Math.ceil(segM / 400)));
    const ds = segM / n;
    for (let i = 0; i < n; i++) {
      const p = at(f0 + ((i + 0.5) / n) * (f1 - f0));
      const s = stormCellAir(cell, p.x, p.y, p.z);
      res.samples++;
      if (!s) continue;
      if (s.cloud > 0.01) {
        res.cloudPathM += ds;
        tau += CLOUD_SIGMA * s.cloud * ds * c.cloud;
        lwcKm += s.cloud * LWC_G_M3_AT_1 * STORM_LWC * (ds / 1000);
      }
      const r = s.rain * (cell.kind === 'thunderhead' ? 60 : RAIN_MM_H_AT_1 * 0.6);
      if (r > 0.01) stormRain += (radar ? c.rainRadarK * Math.pow(r, c.rainRadarAlpha) : c.rainA * Math.pow(r, c.rainB)) * (ds / 1000);
    }
  }
  if (radar) res.cloudDb = c.cloudDbPerKmPerG * lwcKm;
  else {
    res.cloudDepth = tau;
    res.cloudDb = toDb(Math.exp(-tau));
  }

  // ---- Rain (below the highest cloud that can rain) ----
  // No rain to work out for eyes and infrared when the cloud alone already hides everything.
  const rs = !radar && tau > OPAQUE ? null : span(-1000, air.rainTopM());
  if (rs) {
    const segM = (rs[1] - rs[0]) * L;
    const n = Math.max(1, Math.min(60, Math.ceil(segM / 250)));
    const dsKm = segM / n / 1000;
    let db = 0;
    let opt = 0;
    for (let i = 0; i < n; i++) {
      const p = at(rs[0] + ((i + 0.5) / n) * (rs[1] - rs[0]));
      const r = air.rainMmH(p.x, p.y, p.z);
      res.samples++;
      if (r <= 0.01) continue;
      if (radar) db += c.rainRadarK * Math.pow(r, c.rainRadarAlpha) * dsKm;
      else opt += c.rainA * Math.pow(r, c.rainB) * dsKm;
    }
    res.rainDb = radar ? db : toDb(Math.exp(-opt));
  }

  if (stormRain > 0) res.rainDb += radar ? stormRain : toDb(Math.exp(-stormRain));

  // ---- Haze and water vapour (clear air) ----
  if (!radar) {
    const rho = air.hazeDensity() * c.haze;
    const hazeT = Math.exp(-(rho * L) * (rho * L));
    const midZ = (a.z + b.z) / 2;
    const vapourT = Math.exp(-c.vapourPerKm * (L / 1000) * Math.exp(-Math.max(midZ, 0) / 2500));
    res.hazeDb = toDb(hazeT);
    res.vapourDb = toDb(vapourT);
  }
  res.t = 10 ** (-(res.cloudDb + res.rainDb + res.hazeDb + res.vapourDb) / 10);
  return res;
}

/** The weather system as a field the transmission check can read. */
export function weatherField(ws: WeatherSystem): AtmosphereField {
  return {
    cloudBands: () =>
      ws.state.layers.filter((l) => l.cover > 0.001 && l.density > 0.001).map((l) => ({ baseM: l.baseM, topM: l.baseM + l.thicknessM })),
    stormsBetween: (a, b) => ws.storms.near((a.x + b.x) / 2, (a.y + b.y) / 2, Math.hypot(b.x - a.x, b.y - a.y) / 2 + 30_000),
    cloudExtinctionAt: (x, y, z) => {
      let ext = 0;
      ws.state.layers.forEach((l, i) => {
        if (l.cover <= 0.001 || z < l.baseM || z > l.baseM + l.thicknessM) return;
        const th = ws.columnAt(i, x, y);
        if (th <= 0.001) return;
        ext += CLOUD_SIGMA * l.density * cloudDensity(l, th, (z - l.baseM) / l.thicknessM);
      });
      return ext;
    },
    rainMmH: (x, y, z) => ws.layerRainAt(x, y, z) * RAIN_MM_H_AT_1,
    rainTopM: () => ws.state.layers.reduce((m, l) => (l.precip > 0.01 && l.cover > 0.05 ? Math.max(m, l.baseM + l.thicknessM) : m), 0),
    hazeDensity: () => BASE_HAZE_FOG * ws.state.haze,
  };
}
