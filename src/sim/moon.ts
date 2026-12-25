/**
 * Where the moon stands and how much of it is lit, for a date and a place. Mean orbit plus the six largest terms of the moon's motion (after Meeus,
 * "Astronomical Algorithms", chapter 47): good to about a third of a degree, less than the moon's own width.
 */
export interface MoonPosition {
  /** Unit direction to the moon: east, north, up. */
  east: number;
  north: number;
  up: number;
  elevationDeg: number;
  /** Share of the disc that is lit: 0 new, 1 full. */
  lit: number;
}

const DEG = Math.PI / 180;

/** The Julian day of an hour (UTC, any number) on a day of a month. */
export function julianDay(year: number, month: number, day: number, hourUtc: number): number {
  return Date.UTC(year, month - 1, day) / 86400000 + 2440587.5 + hourUtc / 24;
}

export function moonPosition(jd: number, latDeg: number, lonDeg: number): MoonPosition {
  const t = jd - 2451545;
  const L = (218.316 + 13.176396 * t) * DEG; // mean longitude
  const M = (134.963 + 13.064993 * t) * DEG; // the moon's mean anomaly
  const F = (93.272 + 13.22935 * t) * DEG; // distance from the node
  const D = (297.85 + 12.190749 * t) * DEG; // elongation from the sun
  const Ms = (357.529 + 0.98560028 * t) * DEG; // the sun's mean anomaly
  const lon = L + (6.289 * Math.sin(M) + 1.274 * Math.sin(2 * D - M) + 0.658 * Math.sin(2 * D) + 0.214 * Math.sin(2 * M) - 0.186 * Math.sin(Ms) - 0.114 * Math.sin(2 * F)) * DEG;
  const lat = (5.128 * Math.sin(F) + 0.281 * Math.sin(M + F) + 0.278 * Math.sin(M - F) + 0.173 * Math.sin(2 * D - F)) * DEG;
  const sunLon = (280.459 + 0.98564736 * t + 1.915 * Math.sin(Ms) + 0.02 * Math.sin(2 * Ms)) * DEG;
  const eps = 23.44 * DEG;
  const x = Math.cos(lat) * Math.cos(lon);
  const y = Math.cos(lat) * Math.sin(lon) * Math.cos(eps) - Math.sin(lat) * Math.sin(eps);
  const z = Math.cos(lat) * Math.sin(lon) * Math.sin(eps) + Math.sin(lat) * Math.cos(eps);
  const ra = Math.atan2(y, x);
  const sidereal = (280.46062 + 360.98564737 * t + lonDeg) * DEG;
  const h = sidereal - ra;
  const cd = Math.sqrt(Math.max(0, 1 - z * z));
  const sl = Math.sin(latDeg * DEG);
  const cl = Math.cos(latDeg * DEG);
  let up = sl * z + cl * cd * Math.cos(h);
  const east = -cd * Math.sin(h);
  const north = cl * z - sl * cd * Math.cos(h);
  // The moon is near enough that it stands up to a degree lower for someone on the ground than from the planet's centre.
  up -= 0.0166;
  const n = Math.hypot(east, north, up);
  const elong = Math.acos(Math.max(-1, Math.min(1, Math.cos(lat) * Math.cos(lon - sunLon))));
  return { east: east / n, north: north / n, up: up / n, elevationDeg: Math.asin(up / n) / DEG, lit: (1 - Math.cos(elong)) / 2 };
}

/** Moonlight on the ground relative to a full moon high in the sky: a half moon gives about a tenth, not half, and a low moon is dimmed by the air. */
export function moonStrength(m: Pick<MoonPosition, 'lit' | 'elevationDeg'>): number {
  if (m.elevationDeg <= -0.5) return 0;
  const phaseDeg = Math.acos(Math.max(-1, Math.min(1, 2 * m.lit - 1))) / DEG;
  const magnitude = 0.026 * phaseDeg + 4e-9 * phaseDeg ** 4;
  const air = Math.exp(-0.12 / Math.max(0.06, Math.sin(Math.max(0, m.elevationDeg) * DEG)));
  const rise = Math.min(1, Math.max(0, (m.elevationDeg + 0.5) / 4));
  return Math.pow(10, -0.4 * magnitude) * air * rise;
}
