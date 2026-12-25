import type { RunwaySpec, RunwaySurface } from '../sim';
import type { AirfieldStand } from '../world/airfieldLayout';

// Airfields as the game uses them: one file per airfield in content/airfields/<icao>.json, made by tools/world/build_airfields.py from open map
// data (OpenStreetMap through Overture Maps, and OurAirports). Checked when the app starts, so a bad file says which one and what is wrong.

export interface Airfield {
  /** ICAO code where there is one (BIKF), otherwise an id made from the name. */
  id: string;
  name: string;
  iata?: string;
  /** The middle of the runways, map metres east and north of Keflavik, and the mean runway elevation (metres). */
  x: number;
  y: number;
  elevationM: number;
  /** Longest runway, metres. */
  longestM: number;
  /** How far the farthest runway end is from (x, y), metres. */
  radiusM: number;
  runways: RunwaySpec[];
  /** True when at least one runway is hard-surfaced and lit: somewhere an airliner could land. */
  airport: boolean;
  /** Where aircraft park, from the airfield's layout. Absent where there is none. */
  stands?: readonly AirfieldStand[];
}

const SURFACES: RunwaySurface[] = ['asphalt', 'gravel', 'grass'];

function fail(label: string, what: string): never {
  throw new Error(`The airfield file ${label} is wrong: ${what}.`);
}

const num = (v: unknown, label: string, what: string): number => (typeof v === 'number' && Number.isFinite(v) ? v : fail(label, `${what} must be a number`));

export function parseAirfield(raw: unknown, label: string): Airfield {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') fail(label, 'it is not an object');
  if (typeof r.id !== 'string' || !/^[A-Za-z0-9-]+$/.test(r.id)) fail(label, 'id must be letters, digits and dashes');
  if (typeof r.name !== 'string' || !r.name) fail(label, 'name is missing');
  if (!Array.isArray(r.runways) || r.runways.length === 0) fail(label, 'it has no runways');
  const runways: RunwaySpec[] = [];
  for (const rr of r.runways as Array<Record<string, unknown>>) {
    const id = typeof rr.id === 'string' ? rr.id : fail(label, 'a runway has no id');
    const ends = rr.ends as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(ends) || ends.length !== 2) fail(label, `runway ${id} must have two ends`);
    const mk = (e: Record<string, unknown>) => ({
      id: typeof e.id === 'string' ? e.id : fail(label, `a runway ${id} end has no id`),
      xM: num(e.xM, label, `runway ${id} xM`),
      yM: num(e.yM, label, `runway ${id} yM`),
      elevationM: num(e.elevationM, label, `runway ${id} elevationM`),
    });
    const surface = rr.surface === undefined ? undefined : (SURFACES as unknown[]).includes(rr.surface) ? (rr.surface as RunwaySurface) : fail(label, `runway ${id} surface "${String(rr.surface)}" is not asphalt, gravel or grass`);
    const spec: RunwaySpec = { id, widthM: num(rr.widthM, label, `runway ${id} widthM`), ends: [mk(ends[0]!), mk(ends[1]!)] };
    if (surface) spec.surface = surface;
    if (typeof rr.lit === 'boolean') spec.lit = rr.lit;
    if (Math.hypot(spec.ends[1].xM - spec.ends[0].xM, spec.ends[1].yM - spec.ends[0].yM) < 100) fail(label, `runway ${id} is shorter than 100 m`);
    runways.push(spec);
  }
  const mid = (f: (e: RunwaySpec['ends'][number]) => number): number => runways.reduce((s, rw) => s + (f(rw.ends[0]) + f(rw.ends[1])) / 2, 0) / runways.length;
  const longest = Math.max(...runways.map((rw) => Math.hypot(rw.ends[1].xM - rw.ends[0].xM, rw.ends[1].yM - rw.ends[0].yM)));
  const x = mid((e) => e.xM);
  const y = mid((e) => e.yM);
  const radiusM = Math.max(...runways.flatMap((rw) => rw.ends.map((e) => Math.hypot(e.xM - x, e.yM - y))));
  return {
    id: r.id,
    name: r.name,
    ...(typeof r.iata === 'string' && r.iata ? { iata: r.iata } : {}),
    x,
    y,
    elevationM: mid((e) => e.elevationM),
    longestM: Math.round(longest),
    radiusM,
    runways,
    airport: runways.some((rw) => (rw.surface ?? 'asphalt') === 'asphalt' && rw.lit === true),
  };
}

/** Every airfield, biggest first (longest runway), then by name. */
export function sortAirfields(list: Airfield[]): Airfield[] {
  return [...list].sort((a, b) => b.longestM - a.longestM || a.name.localeCompare(b.name));
}
