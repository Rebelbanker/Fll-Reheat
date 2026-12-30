import type { AirfieldLayout } from '../world/airfieldLayout';

// The taxiways, ramps, hangars and stands of the airfields (content/airfield-layouts/*.json), by airfield id. Small strips have none.

const files = import.meta.glob('../../content/airfield-layouts/*.json', { eager: true, import: 'default' }) as Record<string, AirfieldLayout>;

let byId: Map<string, AirfieldLayout> | null = null;

export function airfieldLayouts(): ReadonlyMap<string, AirfieldLayout> {
  if (byId) return byId;
  byId = new Map();
  for (const [path, l] of Object.entries(files)) {
    if (l.schemaVersion !== 1 || !l.id) throw new Error(`The airfield layout ${path} is wrong: schemaVersion must be 1 and it needs an id.`);
    byId.set(l.id, l);
  }
  return byId;
}

export function airfieldLayout(id: string): AirfieldLayout | undefined {
  return airfieldLayouts().get(id);
}
