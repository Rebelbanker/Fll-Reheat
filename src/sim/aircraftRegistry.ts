import type { AircraftSpec } from './aircraft';

// Pure-simulation runtime registry of loaded AircraftSpecs (zero Vite, filesystem, DOM, or Three.js imports).
// Hydrated at startup by src/data/aircraft.ts and updated dynamically by addModAircraft / removeModAircraft.

const specs = new Map<string, AircraftSpec>();

export function registerAircraftSpec(spec: AircraftSpec): void {
  specs.set(spec.id, spec);
}

export function unregisterAircraftSpec(id: string): void {
  specs.delete(id);
}

export function registeredAircraftSpec(id: string | undefined | null): AircraftSpec | undefined {
  return id ? specs.get(id) : undefined;
}

export function allRegisteredAircraftSpecs(): ReadonlyMap<string, AircraftSpec> {
  return specs;
}
