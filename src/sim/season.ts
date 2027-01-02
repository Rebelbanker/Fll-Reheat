// Pluggable theater climate & season presets + temperature lapse profiles.
// Pure data and temperature math (no drawing), tested on its own.
// Operation Northern Watch selects `march` (mid-March 1986 Iceland); future SF2 expansion
// packs register their own presets via `registerClimatePreset()` with zero core engine changes.

export type SeasonId = 'march' | (string & {});

export interface SeasonPreset {
  id: string;
  label: string;
  blurb: string;
  /** The altitude, metres above sea level, where snow half covers the ground (north faces and gullies hold it lower). */
  snowlineM: number;
  /** How drab bare ground looks: 0 = the summer photo, 1 = deep winter (greens turn to dry grey-brown). */
  drab: number;
  /** How much geothermal steam shows (1 = early autumn): cold, damp March air thickens plumes. */
  steam: number;
  /** Reference sea-level air temperature (°C). */
  seaLevelTempC: number;
  /** Approximate freezing level altitude (m MSL). */
  freezingLevelM: number;
  /** Approximate sea-level ISA temperature deviation (K): negative = colder than +15°C ISA, positive = hotter. */
  isaDeltaTK: number;
  /** Solar declination (degrees) for sun path. */
  declinationDeg: number;
  /** Campaign start day of month. */
  startDayOfMonth: number;
  monthLabel: string;
  year: number;
  /** Active green grass/wildflower shell carpet multiplier (0 = dormant/snow-buried, 1 = lush summer). */
  grassCoverScale: number;
  /** 0..1 inland lake glaze/freeze cover fraction. */
  lakeFreeze: number;
  /** 0..1 snow accumulation factor on building roofs. */
  roofSnow: number;
  /** 0..1 plowed snow/slush berm intensity along roads & runway shoulders. */
  roadSnowShoulder: number;
  /** 0..1 glacier summer meltwater channel intensity (low in winter/early spring, high in summer). */
  glacierMeltwater: number;
  /** 0..1 strength of wind-glazed specular ice crust & sunlit snow sparkle. */
  winterCrust: number;
  /** Linear/hex-compatible RGB hemisphere ground bounce light (0..1) reflected onto aircraft & cockpit undersides. */
  groundBounceColor: readonly [number, number, number];
}

export type ClimatePreset = SeasonPreset;

export const MARCH_1986_SEASON: SeasonPreset = {
  id: 'march',
  label: 'March 1986',
  blurb: 'Late-winter North Atlantic: wind-scoured coastal snow, snowbound uplands, crisp sub-zero air aloft.',
  snowlineM: 68,
  drab: 0.82,
  steam: 1.45,
  seaLevelTempC: 0.5,
  freezingLevelM: 80,
  isaDeltaTK: -14.5,
  declinationDeg: -2.5,
  startDayOfMonth: 14,
  monthLabel: 'MAR',
  year: 1986,
  grassCoverScale: 0,
  lakeFreeze: 0.68,
  roofSnow: 0.78,
  roadSnowShoulder: 0.72,
  glacierMeltwater: 0.08,
  winterCrust: 0.85,
  groundBounceColor: [0.56, 0.66, 0.78],
};

export const MARCH_1986_OSLO_CLIMATE: ClimatePreset = {
  id: 'march-oslo',
  label: 'March 1986 (Oslofjord)',
  blurb: 'Late-winter Eastern Norway: snow-blanketed pine ridges above 145 m, icy fjord approaches, crisp sub-zero air aloft.',
  snowlineM: 145,
  drab: 0.74,
  steam: 0,
  seaLevelTempC: 1.5,
  freezingLevelM: 220,
  isaDeltaTK: -13.5,
  declinationDeg: -0.2,
  startDayOfMonth: 20,
  monthLabel: 'MAR',
  year: 1986,
  grassCoverScale: 0.04,
  lakeFreeze: 0.85,
  roofSnow: 0.65,
  roadSnowShoulder: 0.60,
  glacierMeltwater: 0.05,
  winterCrust: 0.72,
  groundBounceColor: [0.54, 0.62, 0.72],
};

/** The Nellis ranges in February: cold clear mornings, mild days, snow only on the high ridges. Nellis lies at 570 m, so "sea level" here is warmer than it ever is there. */
export const WINTER_1986_NEVADA_CLIMATE: ClimatePreset = {
  id: 'winter-nevada',
  label: 'February 1986 (Nevada)',
  blurb: 'High desert winter: dry air, long views, mild days on the valley floors and snow on the ridges above 2,200 m.',
  snowlineM: 2300,
  drab: 0.08,
  steam: 0,
  seaLevelTempC: 14,
  freezingLevelM: 2300,
  isaDeltaTK: -1,
  declinationDeg: -11.5,
  startDayOfMonth: 17,
  monthLabel: 'FEB',
  year: 1986,
  grassCoverScale: 0,
  lakeFreeze: 0,
  roofSnow: 0,
  roadSnowShoulder: 0,
  glacierMeltwater: 0,
  winterCrust: 0.3,
  groundBounceColor: [0.52, 0.45, 0.36],
};

export const DEFAULT_SEASON_ID: SeasonId = 'march';

export const SEASON_PRESETS: readonly SeasonPreset[] = [MARCH_1986_SEASON];

const CLIMATE_REGISTRY = new Map<string, ClimatePreset>([
  [MARCH_1986_SEASON.id, MARCH_1986_SEASON],
  [MARCH_1986_OSLO_CLIMATE.id, MARCH_1986_OSLO_CLIMATE],
  [WINTER_1986_NEVADA_CLIMATE.id, WINTER_1986_NEVADA_CLIMATE],
]);

/** Register or override a theater climate preset for a Strike Fighters 2 expansion pack. */
export function registerClimatePreset(preset: ClimatePreset): void {
  CLIMATE_REGISTRY.set(preset.id, preset);
}

/** Look up a registered climate preset by id. */
export function climatePreset(id: unknown): ClimatePreset | undefined {
  return typeof id === 'string' ? CLIMATE_REGISTRY.get(id) : undefined;
}

/** Roughly how each of the two countries looks at the height of summer: estimates, for dates far from the March that the scenery was tuned for. */
const HIGH_SUMMER = {
  march: { snowlineM: 1050, drab: 0.05, steam: 0.85, seaLevelTempC: 10.5, freezingLevelM: 1900, isaDeltaTK: -4.5, grassCoverScale: 1, lakeFreeze: 0, roofSnow: 0, roadSnowShoulder: 0, glacierMeltwater: 1, winterCrust: 0.1, groundBounceColor: [0.34, 0.40, 0.32] },
  'march-oslo': { snowlineM: 2200, drab: 0, steam: 0, seaLevelTempC: 17, freezingLevelM: 2900, isaDeltaTK: 2, grassCoverScale: 1, lakeFreeze: 0, roofSnow: 0, roadSnowShoulder: 0, glacierMeltwater: 1, winterCrust: 0, groundBounceColor: [0.32, 0.40, 0.28] },
  'winter-nevada': { snowlineM: 6000, drab: 0, steam: 0, seaLevelTempC: 37, freezingLevelM: 4900, isaDeltaTK: 22, grassCoverScale: 0, lakeFreeze: 0, roofSnow: 0, roadSnowShoulder: 0, glacierMeltwater: 0, winterCrust: 0, groundBounceColor: [0.56, 0.47, 0.36] },
} as const;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The climate of a map on any date. It runs between the map's own March and high summer, and is coldest in the middle of February and warmest in the
 * middle of August, as it is by the sea. Winter goes no deeper than March does, because that is the coldest the scenery has been tuned for.
 */
export function climateForDate(mapClimateId: string, date: { year: number; month: number; day: number }): ClimatePreset {
  const march = CLIMATE_REGISTRY.get(mapClimateId) ?? MARCH_1986_SEASON;
  const summer = HIGH_SUMMER[mapClimateId as keyof typeof HIGH_SUMMER] ?? HIGH_SUMMER.march;
  const day = (date.month - 1) * 30.44 + date.day;
  const warmth = (d: number) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (d - 46)) / 365.25);
  const inMarch = warmth(75);
  const t = Math.max(0, Math.min(1, (warmth(day) - inMarch) / (1 - inMarch)));
  const mix = (a: number, b: number) => a + (b - a) * t;
  const bounce = [0, 1, 2].map((i) => mix(march.groundBounceColor[i]!, summer.groundBounceColor[i]!)) as [number, number, number];
  const at = (k: Exclude<keyof typeof HIGH_SUMMER.march, 'groundBounceColor'>) => mix(march[k], summer[k]);
  return {
    id: `${mapClimateId}@${date.year}-${date.month}-${date.day}`,
    label: `${MONTH_NAMES[date.month - 1]} ${date.year}`,
    blurb: march.blurb,
    snowlineM: at('snowlineM'), drab: at('drab'), steam: at('steam'), seaLevelTempC: at('seaLevelTempC'), freezingLevelM: at('freezingLevelM'), isaDeltaTK: at('isaDeltaTK'),
    grassCoverScale: at('grassCoverScale'), lakeFreeze: at('lakeFreeze'), roofSnow: at('roofSnow'), roadSnowShoulder: at('roadSnowShoulder'),
    glacierMeltwater: at('glacierMeltwater'), winterCrust: at('winterCrust'), groundBounceColor: bounce,
    declinationDeg: 23.44 * Math.sin((2 * Math.PI * (day - 81)) / 365.25),
    startDayOfMonth: date.day,
    monthLabel: MONTH_NAMES[date.month - 1]!.slice(0, 3).toUpperCase(),
    year: date.year,
  };
}

/** List every currently registered theater climate preset. */
export function allClimatePresets(): readonly ClimatePreset[] {
  return Array.from(CLIMATE_REGISTRY.values());
}

/** The built-in Iceland 1986 preset for `'march'`, or undefined for anything else (callers fall back cleanly). */
export function seasonPreset(id: unknown): SeasonPreset | undefined {
  return id === 'march' ? MARCH_1986_SEASON : undefined;
}

export const isSeasonId = (v: unknown): v is SeasonId => seasonPreset(v) !== undefined;

/** Standard tropospheric temperature profile (°C) at altitude MSL for any sea-level temperature (lapse 6.5°C/km up to 11 km). */
export function airTemperatureC(altitudeM: number, seaLevelTempC: number, tempOffsetC = 0): number {
  const h = Math.max(0, Math.min(altitudeM, 11_000));
  return seaLevelTempC + tempOffsetC - 0.0065 * h;
}

/** March Iceland air temperature (°C) at altitude MSL (delegates to `airTemperatureC`). */
export function marchAirTemperatureC(altitudeM: number, tempOffsetC = 0): number {
  return airTemperatureC(altitudeM, MARCH_1986_SEASON.seaLevelTempC, tempOffsetC);
}
