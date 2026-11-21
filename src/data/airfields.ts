import type { RunwaySpec } from '../sim';
import { parseAirfield, sortAirfields, type Airfield } from './airfieldLoader';

// Every airfield in content/airfields/*.json (about a hundred: Keflavik, Reykjavik, Akureyri and the rest of Iceland's airports, airstrips and gravel strips).

const files = import.meta.glob('../../content/airfields/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;

let library: Airfield[] | null = null;

export function airfields(): Airfield[] {
  if (library) return library;
  const out: Airfield[] = [];
  for (const [path, raw] of Object.entries(files)) {
    const file = path.split('/').pop()!;
    out.push(parseAirfield(raw, `content/airfields/${file}`));
  }
  const ids = new Set<string>();
  for (const a of out) {
    if (ids.has(a.id)) throw new Error(`Two airfield files have the id ${a.id}.`);
    ids.add(a.id);
  }
  library = sortAirfields(out);
  return library;
}

export function airfieldById(id: string): Airfield | undefined {
  return airfields().find((a) => a.id === id);
}

/** All the runways of all the airfields, for levelling the ground under every one of them. */
export function allRunways(): RunwaySpec[] {
  return airfields().flatMap((a) => a.runways);
}
