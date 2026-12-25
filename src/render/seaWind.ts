// The wind over the water, for the sea: the weather's surface wind at a place, and the sea state that goes with it. No graphics code here.

import type { WeatherSystem } from '../sim/weather';
import { windVector } from '../sim/weather';
import type { SeaState } from './oceanSpectrum';
import type { SurfaceWind } from './seaField';

/** The mean wind 10 m above the water at a place (metres east and north), without gusts: the weather's own local wind if it gives one, else its wind scaled by the weather map. */
export function surfaceWindOf(system: WeatherSystem): (eastM: number, northM: number) => SurfaceWind {
  const own = (system as { surfaceWindAt?: (x: number, y: number) => SurfaceWind }).surfaceWindAt;
  if (own) return (x, y) => own.call(system, x, y);
  return (x, y) => {
    const s = system.state;
    const here = system.sampleMapAt(x, y);
    // The same scaling as the wind the aircraft feels (WeatherSystem.windAt).
    const base = Math.min(1.55, Math.max(0.75, 0.78 + system.overcast() * 0.24 + s.rain * 0.52));
    const k = here ? Math.min(1.45, Math.max(0.65, here.windFactor / base)) : 1;
    return windVector(s.windMs * k, s.windFromDeg);
  };
}

/** The same, calmed where mountains shelter the water: for the map of the sea, not for the sea state at the camera, which stays that of the open water. */
export function shelteredWindOf(system: WeatherSystem): (eastM: number, northM: number) => SurfaceWind {
  return (x, y) => system.shelteredSurfaceWindAt(x, y);
}

/** Seconds the sea takes to answer most of a change of wind (as the aircraft flies into it; the real sea is slower but the aircraft is fast). */
const SETTLE_S = 5;

/** Follows the wind at the camera, a little behind it, and gives the sea state for it. The swell is the weather's: it does not turn with the local wind. */
export class SeaWind {
  private east = 0;
  private north = 0;
  private started = false;

  update(system: WeatherSystem, wind: SurfaceWind, dtS: number): SeaState {
    const k = this.started ? 1 - Math.exp(-Math.max(dtS, 0) / SETTLE_S) : 1;
    this.started = true;
    this.east += (wind.east - this.east) * k;
    this.north += (wind.north - this.north) * k;
    const s = system.state;
    const speed = Math.hypot(this.east, this.north);
    const from = speed > 0.1 ? ((Math.atan2(-this.east, -this.north) * 180) / Math.PI + 360) % 360 : s.windFromDeg;
    return { windMs: speed, windFromDeg: from, swellHsM: s.swellHsM, swellPeriodS: s.swellPeriodS, swellFromDeg: s.swellFromDeg };
  }
}
