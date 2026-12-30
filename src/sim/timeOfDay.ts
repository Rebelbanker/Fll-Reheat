import { MARCH_1986_SEASON } from './season';

// Time of day: where the sun is, and how much light, sky colour and warmth that means. Pure maths (no drawing), so it is tested on its own.
// The place is Iceland (the first theatre) in mid-March 1986, giving a low Arctic sun (~11.3 h daylight).

const DEG = Math.PI / 180;

/** Latitude of the theatre (Keflavik is 64°N). */
export const LATITUDE_DEG = 64;
/** Where the sun stands north or south of the equator in mid-March 1986. */
export const DECLINATION_DEG = MARCH_1986_SEASON.declinationDeg;

export interface SunPosition {
  /** Compass bearing of the sun, degrees clockwise from north. */
  azimuthDeg: number;
  /** Height above the horizon, degrees (negative: below it). */
  elevationDeg: number;
  /** The direction to the sun as a unit vector: east, north, up. */
  east: number;
  north: number;
  up: number;
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(Math.max(x, lo), hi);
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** The sun's place at a local solar time in hours (12 = the sun due south and highest). */
export function sunPosition(hour: number, latDeg = LATITUDE_DEG, decDeg = DECLINATION_DEG): SunPosition {
  const h = (hour - 12) * 15 * DEG; // the hour angle: positive in the afternoon
  const lat = latDeg * DEG;
  const dec = decDeg * DEG;
  const sinEl = clamp(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(h), -1, 1);
  const el = Math.asin(sinEl);
  const cosEl = Math.cos(el);
  let az = 180;
  if (cosEl > 1e-6) {
    const cosAz = clamp((Math.sin(dec) - sinEl * Math.sin(lat)) / (cosEl * Math.cos(lat)), -1, 1);
    az = Math.acos(cosAz) / DEG; // 0..180, the eastern (morning) side
    if (Math.sin(h) > 0) az = 360 - az; // afternoon: the western side
  }
  const a = az * DEG;
  return { azimuthDeg: az, elevationDeg: el / DEG, east: cosEl * Math.sin(a), north: cosEl * Math.cos(a), up: sinEl };
}

/** The time on the 24-hour wheel, whatever number is given (25.5 is 1.5, -1 is 23). */
export const wrapHour = (h: number): number => ((h % 24) + 24) % 24;

/** Local solar hour offset from UTC/Zulu for a theater longitude in degrees east (+E / -W). */
export const solarOffsetHoursForLon = (lonDeg: number): number => lonDeg / 15;

/** Convert a UTC/Zulu hour (0..24) into local solar hour (0..24) for a theater longitude in degrees east. */
export const zuluToLocalSolarHour = (zuluHour: number, lonDeg: number): number => wrapHour(zuluHour + solarOffsetHoursForLon(lonDeg));

/** The solar time `seconds` after the start of the flight. `rate` makes the sun move faster than real time (a time-lapse; 1 is real time). */
export const hourAfter = (startHour: number, seconds: number, rate = 1): number => wrapHour(startHour + (seconds * rate) / 3600);

/** "14:30" for 14.5. */
export function clockText(hour: number): string {
  const total = Math.round(wrapHour(hour) * 60) % (24 * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export interface TimeOfDayPreset {
  id: string;
  label: string;
  /** Solar time at the start, hours. */
  hour: number;
  blurb: string;
}

/** The choices on the quick-start screen for mid-March 1986 Iceland daylight. */
export const TIME_OF_DAY_PRESETS: readonly TimeOfDayPreset[] = [
  { id: 'dawn', label: 'Dawn', hour: 6.6, blurb: 'March sunrise in the east, long shadows, pale orange horizon.' },
  { id: 'morning', label: 'Morning', hour: 9.0, blurb: 'Clean, low Arctic light from the south-east.' },
  { id: 'midday', label: 'Midday', hour: 12.5, blurb: 'March sun at its highest, due south, about 23° up.' },
  { id: 'afternoon', label: 'Afternoon', hour: 14.5, blurb: 'Low March sun in the south-west, about 18° up.' },
  { id: 'dusk', label: 'Dusk', hour: 17.3, blurb: 'Sun on the western horizon, red late-winter twilight.' },
];

export const DEFAULT_TIME_OF_DAY_ID = 'afternoon';

export function timeOfDayPreset(id: string): TimeOfDayPreset | null {
  return TIME_OF_DAY_PRESETS.find((p) => p.id === id) ?? null;
}

/** A start time from a web-address value: a preset name, hours as a number (`14.5`), or a clock time (`14:30`). Null if it is none of those. */
export function parseHour(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const preset = timeOfDayPreset(raw.trim().toLowerCase());
  if (preset) return preset.hour;
  const clock = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (clock) {
    const h = Number(clock[1]);
    const m = Number(clock[2]);
    if (h > 24 || m > 59) return null;
    return wrapHour(h + m / 60);
  }
  if (!/^-?\d+(\.\d+)?$/.test(raw.trim())) return null;
  return wrapHour(Number(raw));
}

/** What the sun's height means for the light. Every value is 0..1. */
export interface SkyLight {
  /** Direct sunlight: 0 with the sun below the horizon, full once it is ~6° up. */
  beam: number;
  /** How bright the sky is: it keeps some brightness for a while after sunset. */
  day: number;
  /** The red-orange glow round the horizon at sunrise and sunset. */
  twilight: number;
  /** How dark the night is (the stars show, the ground goes blue-black). */
  night: number;
  /** How red the sunlight is: 0 high in the sky, 1 on the horizon. */
  warmth: number;
}

export function skyLight(elevationDeg: number): SkyLight {
  const beam = smoothstep(-1.2, 6, elevationDeg);
  return {
    beam,
    day: smoothstep(-9, 5, elevationDeg),
    twilight: Math.exp(-(((elevationDeg - 1) / 7) ** 2)),
    night: 1 - smoothstep(-14, -3, elevationDeg),
    warmth: (1 - smoothstep(2, 26, elevationDeg)) * beam,
  };
}
