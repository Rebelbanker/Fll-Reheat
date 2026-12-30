import type { AircraftAvionicsSpec, AircraftSpec, VisualSpec } from '../sim/aircraft';
import type { LoadoutSpec, StationSpec } from '../sim/weapons';
import { aircraftById, aircraftLibrary } from './aircraft';

// Makes any aircraft flyable. Our own two jets say everything about themselves (pylons, weapon loads, eye point, cockpit). A mod, or an
// aircraft that so far only the computer flew, often does not, so whatever is missing is filled in here from its size. What the file does
// say is never changed.

const round = (v: number): number => Math.round(v * 100) / 100;

function defaultVisual(spec: AircraftSpec): VisualSpec {
  const g = spec.geometry;
  const twin = spec.propulsion.engineCount > 1;
  const y = spec.propulsion.lateralOffsetM;
  const tail = -round(g.lengthM * 0.47);
  return {
    model: 'none',
    yawDeg: 0,
    noseToCgM: round(g.lengthM * 0.48),
    topAboveCgM: round(g.heightM * 0.62),
    exhaustM: twin ? [[tail, -y, 0.2], [tail, y, 0.2]] : [[tail, 0, 0.1]],
    exhaustRadiusM: 0.42,
  };
}

/** Two rails near each tip and two pylons under each wing, at places that suit the span. */
function defaultStations(spec: AircraftSpec): StationSpec[] {
  const half = spec.geometry.spanM / 2;
  const x = -round(spec.geometry.lengthM * 0.04);
  const down = round(Math.max(0.5, spec.geometry.heightM * 0.14));
  const heavy = round(Math.max(300, spec.mass.emptyKg * 0.09));
  const pair = (id: string, name: string, kind: StationSpec['kind'], frac: number, maxKg: number, pylonMassKg: number): StationSpec[] =>
    ([[-1, 'l', 'Left'], [1, 'r', 'Right']] as const).map(([side, tag, word]) => ({
      id: `${id}-${tag}`, name: `${word} ${name}`, kind, posM: [x, round(side * half * frac), down],
      maxKg, pylonMassKg, pylonDragAreaM2: pylonMassKg > 0 ? 0.026 : 0.008,
    }));
  return [
    ...pair('inner', 'inner wing pylon', 'pylon', 0.38, heavy, 50),
    ...pair('outer', 'outer wing pylon', 'pylon', 0.6, round(heavy * 0.7), 40),
    ...pair('rail', 'missile rail', 'wingtip', 0.8, 130, 0),
  ];
}

const isSoviet = (spec: AircraftSpec): boolean => (spec.countermeasures?.dispensers ?? []).some((d) => d.cartridge.startsWith('app-50'));

/** Weapon loads for the stations above. Soviet aircraft get Soviet missiles. */
function defaultLoadouts(spec: AircraftSpec, stations: StationSpec[]): LoadoutSpec[] {
  const soviet = isSoviet(spec);
  const heat = soviet ? 'r-60m' : 'aim-9l';
  const radar = soviet ? 'r-27r' : 'aim-7m';
  const maxKg = (id: string): number => stations.find((s) => s.id === id)?.maxKg ?? 0;
  const both = (id: string, weapon: string): LoadoutSpec['stores'] => [`${id}-l`, `${id}-r`].map((station) => ({ station, weapon }));
  const out: LoadoutSpec[] = [];
  if (maxKg('inner-l') >= 260) {
    out.push({ id: 'air-combat', name: 'Air combat', blurb: 'Two radar-guided and four heat-seeking missiles.', stores: [...both('inner', radar), ...both('outer', heat), ...both('rail', heat)] });
  }
  out.push({ id: 'heat-seekers', name: 'Heat-seekers', blurb: 'Two heat-seeking missiles.', stores: both('rail', heat) });
  if (maxKg('inner-l') >= 470) {
    out.push({ id: 'bombs', name: 'Bombs', blurb: 'Two 1,000 lb bombs and two heat-seeking missiles.', stores: [...both('inner', 'mc-1000'), ...both('rail', heat)] });
  }
  out.push({ id: 'clean', name: 'Clean', blurb: 'Nothing carried.', stores: [] });
  return out;
}

const STANDARD_AVIONICS: AircraftAvionicsSpec = { hasRwr: true, crewCount: 1, radarProfileId: 'f-4j', cockpitId: 'standard' };

/** Aircraft that already have everything of their own, their cockpit included. */
const COMPLETE = new Set(['tsr2', 'f-4j', 'lightning-f6']);

/** The aircraft with everything a pilot needs. Returns the same object when nothing is missing. */
export function makeFlyable(spec: AircraftSpec): AircraftSpec {
  if (COMPLETE.has(spec.id)) return spec;
  const visual = spec.visual ?? defaultVisual(spec);
  const stations = spec.stations ?? defaultStations(spec);
  const half = round(spec.geometry.spanM / 2);
  const tipFwd = -round(spec.geometry.lengthM * 0.14);
  return {
    ...spec,
    visual: {
      ...visual,
      cockpitEyeM: visual.cockpitEyeM ?? [round(spec.geometry.lengthM * 0.28), 0, -0.75],
      wingtipM: visual.wingtipM ?? [[tipFwd, -half, 0], [tipFwd, half, 0]],
    },
    stations,
    loadouts: spec.loadouts ?? (spec.stations ? [{ id: 'clean', name: 'Clean', blurb: 'Nothing carried.', stores: [] }] : defaultLoadouts(spec, stations)),
    avionics: { ...STANDARD_AVIONICS, ...spec.avionics },
  };
}

const cache = new Map<string, AircraftSpec>();

/** An aircraft for the player to fly. */
export function flyableById(id: string): AircraftSpec {
  const raw = aircraftById(id);
  let made = cache.get(id);
  if (!made) cache.set(id, (made = makeFlyable(raw)));
  return made;
}

/** Forget a filled-in aircraft whose file has changed or gone (mods). */
export const forgetFlyable = (id: string): void => void cache.delete(id);

/** Every aircraft, ready to be flown. */
export const flyableLibrary = (): Map<string, AircraftSpec> => new Map([...aircraftLibrary().keys()].map((id) => [id, flyableById(id)]));
