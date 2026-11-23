import type { AircraftSpec } from '../sim/aircraft';
import { parseAircraft } from './aircraftLoader';

// Every aircraft flight model in content/aircraft/<id>/aircraft.json, checked once at startup,
// plus optional .glb hulls (such as the TSR-2's) sitting beside them.

const files = import.meta.glob('../../content/aircraft/*/aircraft.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const models = import.meta.glob('../../content/aircraft/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const skins = import.meta.glob('../../content/aircraft/*/skins/*/*.{jpg,jpeg,png}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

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

/** Look up an aircraft flight model by id, or throw a plain-English error if missing. */
export function aircraftById(id: string): AircraftSpec {
  const spec = aircraftLibrary().get(id);
  if (!spec) throw new Error(`Unknown aircraft "${id}".`);
  return spec;
}

/** URL of an aircraft's bundled .glb 3D model if it has one, or null (renderer builds a procedural mesh). */
export function aircraftModelUrl(spec: AircraftSpec): string | null {
  if (!spec.visual?.model) return null;
  const hit = Object.entries(models).find(([p]) => p.endsWith(`/aircraft/${spec.id}/${spec.visual!.model}`));
  return hit ? hit[1] : null;
}

/** URL of an aircraft's optional imported 3D cockpit .glb (e.g. `tsr2-gr3a-cockpit.glb`), or null. */
export function aircraftCockpitUrl(spec: AircraftSpec): string | null {
  const hit = Object.entries(models).find(([p]) => p.endsWith(`/aircraft/${spec.id}/${spec.id}-cockpit.glb`));
  return hit ? hit[1] : null;
}

/** Map of texture filename (lowercase, e.g. `fuselage.jpg`) -> bundled URL for an alternate livery skin. */
export function aircraftSkinTextures(aircraftId: string, skinId: string): Record<string, string> {
  const prefix = `/aircraft/${aircraftId}/skins/${skinId}/`;
  const out: Record<string, string> = {};
  for (const [path, url] of Object.entries(skins)) {
    const idx = path.indexOf(prefix);
    if (idx < 0) continue;
    const file = path.slice(idx + prefix.length).toLowerCase();
    out[file] = url;
  }
  return out;
}
