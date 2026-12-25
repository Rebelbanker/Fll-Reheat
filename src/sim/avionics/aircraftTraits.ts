import type { AircraftGunSpec, AircraftSpec } from '../aircraft';
import { aircraftHasRwr } from '../combat/aiCrewCm';

// Pure data-driven aircraft avionics, crew, and integral gun resolver.
// Reads explicit `spec.avionics` overrides first, falling back cleanly to 1986 airframe defaults.

const DEFAULT_GUNS: Readonly<Record<string, AircraftGunSpec>> = {
  'f-4j': {
    name: '20mm Vulcan',
    caliberMm: 20,
    maxRounds: 1200,
    muzzleMs: 1030,
    stepS: 0.04,
    roundsPerBurst: 4,
    damage: 28,
  },
  'lightning-f6': {
    name: '30mm ADEN',
    caliberMm: 30,
    maxRounds: 240,
    muzzleMs: 790,
    stepS: 0.05,
    roundsPerBurst: 2,
    damage: 68,
  },
  'mig-29': {
    name: '30mm GSh-301',
    caliberMm: 30,
    maxRounds: 150,
    muzzleMs: 860,
    stepS: 0.04,
    roundsPerBurst: 1,
    damage: 68,
  },
};

const DEFAULT_TWO_SEAT_IDS = new Set(['tsr2', 'f-4j', 'tornado-gr1', 'tornado-f3', 'mig-31']);

/** Whether the airframe carries an integrated radar warning receiver (RWR). */
export function resolveAircraftHasRwr(aircraftId: string, spec?: AircraftSpec): boolean {
  if (spec?.avionics?.hasRwr !== undefined) return spec.avionics.hasRwr;
  return aircraftHasRwr(aircraftId);
}

/** Integral/podded player cannon specification for the aircraft, or null when gunless. */
export function resolveAircraftGun(aircraftId: string, spec?: AircraftSpec): AircraftGunSpec | null {
  if (spec?.avionics && 'gun' in spec.avionics) return spec.avionics.gun ?? null;
  return DEFAULT_GUNS[aircraftId] ?? null;
}

/** Flight crew count (1 = single-seat, 2 = pilot + WSO/RIO). */
export function resolveAircraftCrewCount(aircraftId: string, spec?: AircraftSpec): 1 | 2 {
  if (spec?.avionics?.crewCount !== undefined) return spec.avionics.crewCount;
  return DEFAULT_TWO_SEAT_IDS.has(aircraftId) ? 2 : 1;
}
