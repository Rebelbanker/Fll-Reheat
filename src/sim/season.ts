// Season & calendar anchor: Operation Northern Watch is locked to mid-March 1986 in Iceland.
// Pure data and temperature profile (no drawing), tested on its own.

export type SeasonId = 'march';

export interface SeasonPreset {
  id: SeasonId;
  label: string;
  blurb: string;
  /** The altitude, metres above sea level, where snow half covers the ground (north faces and gullies hold it lower). */
  snowlineM: number;
  /** How drab bare ground looks: 0 = the summer photo, 1 = deep winter (greens turn to dry grey-brown). */
  drab: number;
  /** How much geothermal steam shows (1 = early autumn): cold, damp March air thickens plumes. */
  steam: number;
  /** March North Atlantic sea-level temperature (°C). */
  seaLevelTempC: number;
  /** Approximate freezing level altitude (m MSL) in March Iceland air. */
  freezingLevelM: number;
  /** Approximate sea-level ISA temperature deviation (K) in March Iceland air. */
  isaDeltaTK: number;
  /** Mid-March solar declination (degrees) for Iceland's 64°N sun path. */
  declinationDeg: number;
  /** Campaign start day of month in March 1986. */
  startDayOfMonth: number;
  monthLabel: string;
  year: number;
}

export const MARCH_1986_SEASON: SeasonPreset = {
  id: 'march',
  label: 'March 1986',
  blurb: 'Late-winter North Atlantic: low snowline, crisp sub-zero air aloft, drab lowlands.',
  snowlineM: 220,
  drab: 0.55,
  steam: 1.45,
  seaLevelTempC: 1.0,
  freezingLevelM: 155,
  isaDeltaTK: -14,
  declinationDeg: -2.5,
  startDayOfMonth: 14,
  monthLabel: 'MAR',
  year: 1986,
};

export const DEFAULT_SEASON_ID: SeasonId = 'march';

export const SEASON_PRESETS: readonly SeasonPreset[] = [MARCH_1986_SEASON];

/** The preset for an id, or undefined for anything else (legacy season ids fall back to March 1986 at callers). */
export function seasonPreset(id: unknown): SeasonPreset | undefined {
  return id === 'march' ? MARCH_1986_SEASON : undefined;
}

export const isSeasonId = (v: unknown): v is SeasonId => seasonPreset(v) !== undefined;

/** Standard March Iceland air temperature (°C) at altitude MSL (tropospheric lapse up to 11 km, constant above). */
export function marchAirTemperatureC(altitudeM: number, tempOffsetC = 0): number {
  const h = Math.max(0, Math.min(altitudeM, 11_000));
  return MARCH_1986_SEASON.seaLevelTempC + tempOffsetC - 0.0065 * h;
}
