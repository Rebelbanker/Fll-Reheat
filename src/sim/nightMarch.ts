import { sunPosition } from './timeOfDay';

// Soviet columns and trucks move by day (ADR-063). Their drivers had only short-range infrared sights in 1986, so in the dark they crawl
// along with lights on. NATO's relief force has image intensifiers and drives on.

/** Part of the daytime pace a Soviet column keeps up in the dark. */
export const SOVIET_NIGHT_PACE = 0.3;
/** The sun this far below the horizon (civil twilight) still gives enough light to drive by. */
const DARK_BELOW_SIN = Math.sin((-6 * Math.PI) / 180);

/** Too dark to drive without lights at this solar hour. */
export const darkAtSolarHour = (hour: number): boolean => sunPosition(hour).up < DARK_BELOW_SIN;
