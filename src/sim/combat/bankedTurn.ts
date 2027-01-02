import type { AircraftSpec } from '../aircraft';
import { stallSpeedMs } from '../ai/hands';
import { DEG, G0, clamp } from '../vec';

// Turns of the aircraft that fly a script (ADR-134): he rolls in first, and turns no harder than the real one could at that speed and height.

/** A careful pilot's share of the g limit and of the lift limit. */
const SHARE = 0.85;
const cache = new WeakMap<AircraftSpec, { stallMs: number; nMax: number; rollRadS: number; gain: number }>();

function limitsOf(spec: AircraftSpec) {
  let l = cache.get(spec);
  if (!l) {
    const m = spec.mass;
    const agile = spec.assist.nzMax > 4;
    l = {
      stallMs: stallSpeedMs(spec, m.emptyKg + m.crewKg + m.fuelCapacityKg * 0.6, 0),
      nMax: Math.max(1.3, Math.min(spec.assist.nzMax, spec.assist.nzMaxHeavy ?? 99) * SHARE),
      rollRadS: (agile ? 90 : 18) * DEG,
      gain: agile ? 1.3 : 0.4,
    };
    cache.set(spec, l);
  }
  return l;
}

/** Most g he can pull at this speed and height. */
export function scriptedMaxG(spec: AircraftSpec, speedMs: number, altM: number): number {
  const l = limitsOf(spec);
  const lift = SHARE * (speedMs / l.stallMs) ** 2 * Math.exp(-Math.max(0, altM) / 9500);
  return Math.max(1.1, Math.min(l.nMax, lift));
}

/** One step of a turn towards `wantHdg`, at most `askDegS`. Keeps his bank in `st.rollRad` and returns the new heading. */
export function bankedTurn(
  st: { rollRad?: number }, spec: AircraftSpec, speedMs: number, altM: number, curHdg: number, wantHdg: number, askDegS: number, dt: number,
): number {
  const l = limitsOf(spec);
  const V = Math.max(40, speedMs);
  const n = scriptedMaxG(spec, V, altM);
  const diff = Math.atan2(Math.sin(wantHdg - curHdg), Math.cos(wantHdg - curHdg));
  const most = Math.min(askDegS * DEG, (G0 * Math.sqrt(n * n - 1)) / V);
  const wantRoll = Math.atan((V * clamp(diff * l.gain, -most, most)) / G0);
  const was = st.rollRad ?? 0;
  st.rollRad = was + clamp(wantRoll - was, -l.rollRadS * dt, l.rollRadS * dt);
  return curHdg + ((G0 * Math.tan(st.rollRad)) / V) * dt;
}
