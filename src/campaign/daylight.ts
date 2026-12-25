import { SOVIET_NIGHT_PACE, darkAtSolarHour } from '../sim/nightMarch';
import { zuluToLocalSolarHour } from '../sim/timeOfDay';
import { theaterPackById } from './theaterPacks';
import type { CampaignState } from './types';

// Day and night for the Soviets on the ground, by the sun of the game world (solar time is Zulu on Iceland) (ADR-063).

type Place = Pick<CampaignState, 'packId'>;

/** The war starts at 06:00Z. */
const START_ZULU = 6;

/** The solar hour (0..24) at this time of the war. */
export const solarHourAt = (c: Place, elapsedHours: number): number => zuluToLocalSolarHour(START_ZULU + elapsedHours, theaterPackById(c.packId).solarLonDeg);

export const isDarkAt = (c: Place, elapsedHours: number): boolean => darkAtSolarHour(solarHourAt(c, elapsedHours));

/** How far Soviet vehicles get in these hours, as part of what they manage in daylight. */
export function sovietPace(c: Place, fromHour: number, hours = 3): number {
  const steps = Math.max(1, Math.round(hours * 4));
  let dark = 0;
  for (let i = 0; i < steps; i++) if (isDarkAt(c, fromHour + ((i + 0.5) / steps) * hours)) dark++;
  return 1 - (dark / steps) * (1 - SOVIET_NIGHT_PACE);
}

/** The first hour from this one on with light enough to land by. */
export function firstLight(c: Place, elapsedHours: number): number {
  let h = elapsedHours;
  while (isDarkAt(c, h) && h < elapsedHours + 24) h++;
  return h;
}
