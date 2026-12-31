import type { AircraftGunSpec, AircraftSpec } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';

// Pure data-driven aircraft avionics, crew, and integral gun resolver.
// Reads explicit `spec.avionics` (from modular `avionics.json`) or the runtime aircraft registry.

/** Whether the airframe carries an integrated radar warning receiver (RWR). */
export function resolveAircraftHasRwr(aircraftId: string, spec?: AircraftSpec): boolean {
  const s = spec ?? registeredAircraftSpec(aircraftId);
  return s?.avionics?.hasRwr ?? true;
}

/** Integral/podded player cannon specification for the aircraft, or null when gunless. */
export function resolveAircraftGun(aircraftId: string, spec?: AircraftSpec): AircraftGunSpec | null {
  const s = spec ?? registeredAircraftSpec(aircraftId);
  return s?.avionics?.gun ?? null;
}

/** Flight crew count (1 = single-seat, 2 = pilot + WSO/RIO). */
export function resolveAircraftCrewCount(aircraftId: string, spec?: AircraftSpec): 1 | 2 {
  const s = spec ?? registeredAircraftSpec(aircraftId);
  return s?.avionics?.crewCount ?? 1;
}
