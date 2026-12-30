import type { RunwaySpec } from '../sim';
import { airfieldLayout } from './airfieldLayouts';
import { parseAirfield, sortAirfields, type Airfield } from './airfieldLoader';

// Every airfield in content/airfields/*.json (about a hundred: Keflavik, Reykjavik, Akureyri and the rest of Iceland's airports, airstrips and gravel strips).

const files = import.meta.glob('../../content/airfields/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;

/** The airfield with the stands of its layout. */
function withStands(a: Airfield): Airfield {
  const stands = airfieldLayout(a.id)?.stands;
  return stands?.length ? { ...a, stands } : a;
}

let defaultCache: Airfield[] | null = null;
let library: Airfield[] | null = null;

function buildDefaultAirfields(): Airfield[] {
  if (defaultCache) return defaultCache;
  const out: Airfield[] = [];
  for (const [path, raw] of Object.entries(files)) {
    const file = path.split('/').pop()!;
    out.push(withStands(parseAirfield(raw, `content/airfields/${file}`)));
  }
  const ids = new Set<string>();
  for (const a of out) {
    if (ids.has(a.id)) throw new Error(`Two airfield files have the id ${a.id}.`);
    ids.add(a.id);
  }
  defaultCache = sortAirfields(out);
  return defaultCache;
}

/** Built-in Iceland 1986 airfield list (from content/airfields/*.json). */
export function defaultAirfields(): Airfield[] {
  return buildDefaultAirfields();
}

/** Swap the active runtime airfield catalog for a theater pack (or reset to Iceland defaults when omitted/null). */
export function setActiveAirfields(next?: readonly Airfield[] | null): Airfield[] {
  if (!next || next.length === 0) {
    library = buildDefaultAirfields();
    return library;
  }
  const byId = new Map<string, Airfield>();
  for (const a of next) byId.set(a.id, withStands(a));
  library = sortAirfields(Array.from(byId.values()));
  return library;
}

export function airfields(): Airfield[] {
  if (!library) library = buildDefaultAirfields();
  return library;
}

export function airfieldById(id: string): Airfield | undefined {
  return airfields().find((a) => a.id === id);
}

/** All the runways of all the airfields, for levelling the ground under every one of them. */
export function allRunways(): RunwaySpec[] {
  return airfields().flatMap((a) => a.runways);
}
