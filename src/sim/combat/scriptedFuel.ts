import type { AircraftSpec } from '../aircraft';
import { homeTrip, type HomeTrip } from '../ai/fuelPlan';
import { atmosphere, calibratedAirspeed } from '../atmosphere';
import { Rng } from '../battle/rng';
import { computeEngineOutput, newEngine, solveTrimmedBurnAt } from '../engine';
import { clamp } from '../vec';
import { heloBurnKgS, heloLevelPowerW, rotorOf } from './heloFlight';
import { KT_TO_MS } from './targetFlight';

// Fuel for the aircraft that fly a script instead of the full flight model (ADR-133): helicopters, attack jets, bombers, transports, AWACS.
// The Engagement owns one `Tanks` per aircraft and steps it; the burn and the trip home are only looked at again every few seconds.

export interface Tanks {
  fuelKg: number;
  /** Burn now, without leaks (kg/s). */
  burnKgS: number;
  /** What he needs to fly home and land (kg). */
  bingoKg: number;
  /** When burn and bingo are worked out again, s. */
  dueS: number;
  /** Set once he is on his way home. */
  goingHome: boolean;
}

export const TANKS_CHECK_S = 4;
/** With no field of his own on the map he flies back to Kola or Britain: about this far (Kola to eastern Iceland is some 1,700 km). */
export const OFF_MAP_HOME_M = 1_500_000;
/** Where even that is too far he stays until this share is left. */
const NOWHERE_TO_GO_SHARE = 0.25;
/** Landing reserve of a helicopter: about 20 minutes, the usual rule. */
const HELO_RESERVE = 0.13;
const HELO_TRIP_FACTOR = 1.1;
/** Weapons under the wings on the way in: drag area (m²), estimated. */
const LOADED_DRAG_M2 = 0.6;
/** Rockets, missiles and rounds of a gunship on the way in (kg), estimated. */
export const HELO_LOAD_KG = 900;

/** No pressurised cabin: the Su-25 stays below this (m). */
const CEILING_M: Readonly<Record<string, number>> = { 'su-25': 7000 };

export const isHelicopter = (spec: AircraftSpec): boolean => spec.role?.category === 'attack-helo' || spec.role?.category === 'utility-helo';

/** Long-range aircraft that do not use the small fields near the front. */
export const livesFarAway = (spec: AircraftSpec, team: 'blue' | 'red'): boolean => {
  const c = spec.role?.category;
  return c === 'bomber' || c === 'supersonic-bomber' || c === 'ew' || (c === 'awacs' && team === 'red');
};

const rotorCruise = (spec: AircraftSpec) => {
  const r = rotorOf(spec);
  return { speedMs: r.kmh / 3.6, kgPerM: (spec.mass.fuelCapacityKg * 0.95) / (r.rangeKm * 1000) };
};

/** How full: a departure is full, one in the air has used some of it (how much follows from his id and his place, so every flight differs). */
export function newTanks(spec: AircraftSpec, key: string, how: 'departure' | 'arrival' | 'patrol', share?: number): Tanks {
  let seed = 7;
  for (let i = 0; i < key.length; i++) seed = (Math.imul(seed, 31) + key.charCodeAt(i)) | 0;
  const r = new Rng(seed >>> 0).next();
  const s = share ?? (how === 'departure' ? 0.97 : how === 'arrival' ? 0.3 + 0.2 * r : 0.5 + 0.4 * r);
  return { fuelKg: spec.mass.fuelCapacityKg * s, burnKgS: 0, bingoKg: 0, dueS: 0, goingHome: false };
}

/** What he burns now, from his own engines and drag, at this height, speed and throttle (kg/s). */
export function scriptedBurnKgS(
  spec: AircraftSpec, fuelKg: number, s: { altM: number; speedMs: number; power: number; reheat: number; loaded: boolean; /** Helicopters: what the rotor takes now. */ powerW?: number },
): number {
  if (isHelicopter(spec)) {
    const level = heloLevelPowerW(rotorOf(spec), spec.mass.emptyKg + spec.mass.crewKg + fuelKg + (s.loaded ? HELO_LOAD_KG : 0), s.speedMs, s.altM);
    return heloBurnKgS(spec, s.powerW ?? level);
  }
  const alt = Math.max(0, s.altM);
  const mach = s.speedMs / atmosphere(alt).soundSpeed;
  // On the approach he is slower than the solver can hold up without flaps: what the slowest speed it knows burns.
  if (s.power < 0.95 && s.reheat < 0.05) {
    for (let m = mach; m < mach + 0.25; m += 0.03) {
      const level = solveTrimmedBurnAt(spec, alt, m, spec.mass.emptyKg + spec.mass.crewKg + fuelKg, s.loaded ? LOADED_DRAG_M2 : 0);
      if (level && level.reheat === 0) return level.fuelFlowKgS;
    }
  }
  const e = newEngine();
  e.n = 1;
  e.reheat = s.reheat;
  computeEngineOutput(spec, e, atmosphere(alt), mach, 0, 0);
  return e.fuelFlowKgS * spec.propulsion.engineCount;
}

/** The cheapest way home: height, indicated speed and fuel. `distM` null: no field on the map. */
export function scriptedTripHome(spec: AircraftSpec, distM: number | null, altM: number, leakKgS: number): { altM: number; kias: number; fuelKg: number } {
  const cap = spec.mass.fuelCapacityKg;
  const d = distM ?? OFF_MAP_HOME_M;
  let trip: { altM: number; kias: number; fuelKg: number };
  let speedMs: number;
  if (isHelicopter(spec)) {
    const c = rotorCruise(spec);
    speedMs = c.speedMs;
    trip = { altM: 400, kias: c.speedMs / KT_TO_MS, fuelKg: d * c.kgPerM * HELO_TRIP_FACTOR + cap * HELO_RESERVE };
  } else {
    const h: HomeTrip = homeTrip(spec, d, altM, CEILING_M[spec.id]);
    speedMs = h.mach * 310;
    trip = { altM: h.altM, kias: calibratedAirspeed(h.mach, atmosphere(h.altM).pressure) / KT_TO_MS, fuelKg: h.fuelKg };
  }
  trip.fuelKg += leakKgS * (d / speedMs);
  if (distM === null && trip.fuelKg > cap * 0.5) trip.fuelKg = cap * NOWHERE_TO_GO_SHARE;
  return trip;
}

/** The height to hold now on the way home: up by 12 m/s at most, down late and gently (m). */
export function homeHeight(tripAltM: number, distM: number, fieldZ: number, nowZ: number): number {
  const want = Math.min(tripAltM, Math.max(fieldZ + 400, fieldZ + 300 + (distM - 10_000) * 0.07));
  return clamp(want, nowZ - 15 * TANKS_CHECK_S, nowZ + 12 * TANKS_CHECK_S);
}
