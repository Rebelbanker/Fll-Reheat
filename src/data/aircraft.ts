import type { AircraftSpec } from '../sim/aircraft';
import { parseAircraft } from './aircraftLoader';

// Every aircraft flight model in content/aircraft/<id>/aircraft.json, checked once at startup,
// plus optional .glb hulls (such as the TSR-2's) sitting beside them.

const files = import.meta.glob('../../content/aircraft/*/aircraft.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const models = import.meta.glob('../../content/aircraft/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

let library: Map<string, AircraftSpec> | null = null;

/** All validated aircraft flight models, keyed by id (matching folder name). */
export function aircraftLibrary(): Map<string, AircraftSpec> {
  if (library) return library;
  const out = new Map<string, AircraftSpec>();
  for (const [path, raw] of Object.entries(files)) {
    const folder = path.split('/').slice(-2, -1)[0]!;
    const spec = parseAircraft(raw);
    if (spec.id !== folder) {
      throw new Error(`The aircraft file in content/aircraft/${folder}/ has id "${spec.id}"; the id must match the folder name.`);
    }
    out.set(spec.id, spec);
  }
  library = out;
  return out;
}

/** Our own aircraft whose file says `"flyable": true`. Read without checking the files, so a broken one is still reported by the game's start and not here. */
export function flyableAircraft(): Array<{ id: string; name: string }> {
  return (Object.values(files) as Array<Partial<AircraftSpec>>).filter((a) => a?.flyable === true).map((a) => ({ id: String(a.id), name: String(a.name) }));
}

/** Look up an aircraft flight model by id, or throw a plain-English error if missing. */
export function aircraftById(id: string): AircraftSpec {
  const spec = aircraftLibrary().get(id);
  if (!spec) throw new Error(`Unknown aircraft "${id}".`);
  return spec;
}

/** URL of an aircraft's bundled .glb 3D model if it has one, or null (renderer builds a procedural mesh). */
export function aircraftModelUrl(spec: AircraftSpec): string | null {
  const fromMod = modModels.get(spec.id);
  if (fromMod) return fromMod;
  if (!spec.visual?.model) return null;
  const hit = Object.entries(models).find(([p]) => p.endsWith(`/aircraft/${spec.id}/${spec.visual!.model}`));
  return hit ? hit[1] : null;
}

const modModels = new Map<string, string>();

/** Add a mod's aircraft (already checked) to the library, with the address of its 3D model if it brought one. One based on an aircraft of ours borrows its model. */
export function addModAircraft(spec: AircraftSpec, modelUrl: string | null, basedOn: AircraftSpec | null = null): void {
  aircraftLibrary().set(spec.id, spec);
  const url = modelUrl ?? (basedOn && basedOn.visual?.model === spec.visual?.model ? aircraftModelUrl(basedOn) : null);
  if (url) modModels.set(spec.id, url);
}

export function removeModAircraft(id: string): void {
  aircraftLibrary().delete(id);
  modModels.delete(id);
}
