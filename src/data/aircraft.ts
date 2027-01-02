import type { AircraftSpec } from '../sim/aircraft';
import { registerCasProfile, unregisterCasProfile } from '../sim/combat/aiCas';
import { registerAircraftSpec, unregisterAircraftSpec } from '../sim/aircraftRegistry';
import { registerFighterStyle, unregisterFighterStyle } from '../sim/ai/doctrine';
import { playerRadarProfileFromSpec, registerPlayerRadarProfile, unregisterPlayerRadarProfile } from '../sim/avionics/radar';
import { fighterAiSpecFromAircraft, registerFighterAiSpec, unregisterFighterAiSpec } from '../sim/combat/fighterAi';
import { registerQraGroundType, unregisterQraGroundType } from '../sim/combat/qraDirector';
import { composeAircraftFolder, parseAircraft } from './aircraftLoader';
import { weaponLibrary } from './weapons';

// Every modular aircraft folder in content/aircraft/<id>/ (aircraft.json + optional avionics.json,
// loadouts.json, ai.json, cockpit.json), checked once at startup, plus optional .glb hulls beside them.

const jsonFiles = import.meta.glob('../../content/aircraft/*/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const models = import.meta.glob('../../content/aircraft/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

const PREFIX = '../../content/aircraft/';

function normalizeRelPath(folder: string, relPath: string): string {
  const parts = `${folder}/${relPath}`.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return `${PREFIX}${stack.join('/')}`;
}

export function syncAircraftRuntime(spec: AircraftSpec): void {
  registerAircraftSpec(spec);
  const aiSpec = fighterAiSpecFromAircraft(spec);
  if (aiSpec) registerFighterAiSpec(aiSpec);
  if (spec.ai?.style) registerFighterStyle(spec.id, spec.ai.style);
  if (spec.ai?.qraGroundTypeId) registerQraGroundType(spec.id, spec.ai.qraGroundTypeId);
  if (spec.ai?.cas) registerCasProfile(spec.id, spec.ai.cas);
  if (spec.avionics?.radar) registerPlayerRadarProfile(playerRadarProfileFromSpec(spec.id, spec.avionics.radar));
}

export function unsyncAircraftRuntime(id: string): void {
  unregisterAircraftSpec(id);
  unregisterFighterAiSpec(id);
  unregisterFighterStyle(id);
  unregisterQraGroundType(id);
  unregisterCasProfile(id);
  unregisterPlayerRadarProfile(id);
}

let library: Map<string, AircraftSpec> | null = null;

/** All validated aircraft flight models, keyed by id (matching folder name). */
export function aircraftLibrary(): Map<string, AircraftSpec> {
  if (library) return library;
  weaponLibrary();
  const out = new Map<string, AircraftSpec>();
  for (const [path, raw] of Object.entries(jsonFiles)) {
    if (!path.endsWith('/aircraft.json')) continue;
    const folder = path.split('/').slice(-2, -1)[0]!;
    const composed = composeAircraftFolder(raw, (rel) => jsonFiles[normalizeRelPath(folder, rel)]);
    const spec = parseAircraft(composed);
    if (spec.id !== folder) {
      throw new Error(`The aircraft file in content/aircraft/${folder}/ has id "${spec.id}"; the id must match the folder name.`);
    }
    syncAircraftRuntime(spec);
    out.set(spec.id, spec);
  }
  library = out;
  return out;
}

// Pre-populate runtime registries when content files are valid; defer errors to explicit startup aircraftLibrary() call.
try { aircraftLibrary(); } catch { /* reported at startup */ }

/** Our own aircraft whose file says `"flyable": true`. Read without checking the files, so a broken one is still reported by the game's start and not here. */
export function flyableAircraft(): Array<{ id: string; name: string; blurb: string; notInCampaign?: boolean }> {
  return Object.entries(jsonFiles)
    .filter(([p]) => p.endsWith('/aircraft.json'))
    .map(([, raw]) => raw as Partial<AircraftSpec>)
    .filter((a) => a?.flyable === true)
    .map((a) => ({
      id: String(a.id),
      name: String(a.name),
      blurb: a.role?.blurb ?? '',
      ...(a.role?.notInCampaign ? { notInCampaign: true } : {}),
    }));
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
  syncAircraftRuntime(spec);
  const url = modelUrl ?? (basedOn && basedOn.visual?.model === spec.visual?.model ? aircraftModelUrl(basedOn) : null);
  if (url) modModels.set(spec.id, url);
}

export function removeModAircraft(id: string): void {
  aircraftLibrary().delete(id);
  unsyncAircraftRuntime(id);
  modModels.delete(id);
}
