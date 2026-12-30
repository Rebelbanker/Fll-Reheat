// International Standard Atmosphere, geopotential altitude up to 32 km.
// Reference values are from the ICAO standard atmosphere (used by every flight sim).

const T0 = 288.15; // K at sea level
const P0 = 101325; // Pa at sea level
const R = 287.05287; // J/(kg K), dry air
const GAMMA = 1.4;
const G = 9.80665;

export const SEA_LEVEL_DENSITY = P0 / (R * T0); // 1.225 kg/m3
export const SEA_LEVEL_SOUND_SPEED = Math.sqrt(GAMMA * R * T0); // 340.29 m/s

export interface AirState {
  /** Static temperature in kelvin (includes any temperature offset). */
  temperature: number;
  /** Static pressure in pascals. */
  pressure: number;
  /** Density in kg/m3. */
  density: number;
  /** Speed of sound in m/s. */
  soundSpeed: number;
  /** Pressure ratio p / p0. */
  delta: number;
  /** Density ratio rho / rho0. */
  sigma: number;
}

/** Layers: base altitude (m), base temperature (K), lapse rate (K/m), base pressure (Pa). Built once below. */
const layers = (() => {
  const defs: Array<{ h: number; lapse: number }> = [
    { h: 0, lapse: -0.0065 },
    { h: 11000, lapse: 0 },
    { h: 20000, lapse: 0.001 },
    { h: 32000, lapse: 0 },
  ];
  const out: Array<{ h: number; t: number; lapse: number; p: number }> = [];
  let t = T0;
  let p = P0;
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i]!;
    out.push({ h: d.h, t, lapse: d.lapse, p });
    const next = defs[i + 1];
    if (next) {
      const dh = next.h - d.h;
      if (d.lapse === 0) {
        p = p * Math.exp((-G * dh) / (R * t));
      } else {
        const tNext = t + d.lapse * dh;
        p = p * Math.pow(tNext / t, -G / (R * d.lapse));
        t = tNext;
      }
    }
  }
  return out;
})();

/**
 * Atmosphere at a geopotential altitude in metres above sea level.
 * `deltaT` shifts the temperature (a hot or cold day); pressure follows the standard profile.
 */
export function atmosphere(altitude: number, deltaT = 0): AirState {
  const h = Math.max(-500, Math.min(altitude, 32000));
  let layer = layers[0]!;
  for (const l of layers) {
    if (h >= l.h) layer = l;
  }
  const dh = h - layer.h;
  const tStd = layer.t + layer.lapse * dh;
  const pressure =
    layer.lapse === 0
      ? layer.p * Math.exp((-G * dh) / (R * layer.t))
      : layer.p * Math.pow(tStd / layer.t, -G / (R * layer.lapse));
  const temperature = tStd + deltaT;
  const density = pressure / (R * temperature);
  return {
    temperature,
    pressure,
    density,
    soundSpeed: Math.sqrt(GAMMA * R * temperature),
    delta: pressure / P0,
    sigma: density / SEA_LEVEL_DENSITY,
  };
}

/** Pitot (impact) pressure for a true airspeed, subsonic or supersonic (Rayleigh pitot formula). */
export function impactPressure(mach: number, staticPressure: number): number {
  if (mach < 1) {
    return staticPressure * (Math.pow(1 + 0.2 * mach * mach, 3.5) - 1);
  }
  return staticPressure * ((166.92158 * Math.pow(mach, 7)) / Math.pow(7 * mach * mach - 1, 2.5) - 1);
}

/** Calibrated airspeed (what the airspeed indicator reads) in m/s, from Mach and static pressure. */
export function calibratedAirspeed(mach: number, staticPressure: number): number {
  const qc = impactPressure(mach, staticPressure);
  // Invert the sea-level relationship qc = f(Vc) by bisection; robust through the transonic range.
  let lo = 0;
  let hi = 1200;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    const m = mid / SEA_LEVEL_SOUND_SPEED;
    if (impactPressure(m, P0) < qc) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}
