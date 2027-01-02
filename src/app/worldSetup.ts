import { arrivalMinM, chooseSkipArrival, type ReachCircle } from '../mission/skipArrival';
import { airfieldById } from '../data/airfields';
import type { Airfield } from '../data/airfieldLoader';
import type { TargetSpec } from '../data/targetLoader';
import { CHOICE_PARAMS, DEFAULT_AIRFIELD, placeById, type LoadoutCard, type MissionChoice, type TargetCard } from '../mission/mission';
import { resolveLoadout, storesEffect, tasFromKias, type AircraftSpec, type WeaponSpec } from '../sim';
import { theaterPackById, type GeneratedMission } from '../campaign/engine';
import type { WorldInfo } from '../ui/missionScreen';
import type { LoadedWorld } from '../world/loadWorld';

// Mission startup & world metadata helpers extracted from src/main.ts.

const KT_MS = 0.514444;

export interface ResolvedAirPlace {
  id: string;
  name: string;
  note: string;
  x: number;
  y: number;
  headingDeg: number;
}

/** Which start places the loaded world has scenery for. Without a world folder only the built-in Keflavik terrain is there. */
export function worldInfoFor(w: LoadedWorld | null, defaultAirfieldId = DEFAULT_AIRFIELD): WorldInfo {
  return {
    placeAvailable: (id) => {
      const p = placeById(id);
      if (!p) return false;
      if (!w) return id === 'keflavik' || id === 'range';
      const tx = w.grid.tileX(p.x);
      const ty = w.grid.tileY(p.y);
      return w.grid.inGrid(tx, ty) && w.grid.hasLand(tx, ty);
    },
    airfieldAvailable: (id) => {
      const a = airfieldById(id);
      if (!a) return false;
      if (!w) return id === defaultAirfieldId;
      const tx = w.grid.tileX(a.x);
      const ty = w.grid.tileY(a.y);
      return w.grid.inGrid(tx, ty) && w.grid.hasLand(tx, ty);
    },
    groundAt: w ? (x: number, y: number) => w.heights.heightAt(x, y) : undefined,
  };
}

/** The URL without quick-start choice parameters, so returning to the screen restores the last saved choice. */
export function addressWithoutChoices(loc: Pick<Location, 'search' | 'pathname'> = location): string {
  const q = new URLSearchParams(loc.search);
  for (const k of CHOICE_PARAMS) q.delete(k);
  const text = q.toString();
  return loc.pathname + (text ? '?' + text : '');
}

/** Build practice target cards for the quick-start screen from loaded target definitions. */
export function buildTargetCards(targets: ReadonlyMap<string, TargetSpec>): TargetCard[] {
  const cards: TargetCard[] = [{ value: 'none', title: 'None', lines: ['Free flight, nothing to shoot at'] }];
  for (const t of targets.values()) {
    for (const ft of t.heightsFt ?? []) {
      const tas = t.speedKias ? tasFromKias(t.speedKias, ft * 0.3048) / KT_MS : t.cruiseMs / KT_MS;
      cards.push({
        value: `${t.id}@${ft}`,
        title: `${t.name}, ${ft.toLocaleString('en-US')} ft`,
        lines: t.kind === 'fighter'
          ? ['Active dogfight AI · 2x R-60M + 23mm gunpod', `${t.speedKias ?? Math.round(tas)} kt IAS · subsonic high wing loading`]
          : [`${t.speedKias ?? Math.round(tas)} knots indicated`, `${Math.round(tas)} knots true at that height`],
      });
    }
  }
  return cards;
}

/** Build loadout selector cards for any aircraft id. */
export function buildLoadoutCards(
  aircraft: ReadonlyMap<string, AircraftSpec>,
  weapons: ReadonlyMap<string, WeaponSpec>,
  acId: string,
): LoadoutCard[] {
  const s = aircraft.get(acId);
  return (s?.loadouts ?? []).map((l) => ({
    id: l.id,
    name: l.name,
    blurb: l.blurb,
    comingIn: l.comingIn,
    extraKg: storesEffect(resolveLoadout(l, s?.stations ?? [], weapons)).massKg,
  }));
}

/** What an in-flight start near the objective has to keep clear of. */
export interface InFlightStartScene {
  /** The TSR-2, which starts low and further out. */
  low: boolean;
  missiles: ReadonlyArray<ReachCircle>;
  groundAt: (x: number, y: number) => number;
}

/** Any start this far from the target or nearer will do: it need not lie between home and the target. */
const START_SEARCH_M = 400_000;

/**
 * Resolve airborne start coordinates, or null for a runway start. Near the campaign objective that is where Shift+N would come out
 * (mission/skipArrival.ts); in free flight it is the chosen place.
 */
export function resolveAirStartPlace(
  mission: Pick<MissionChoice, 'start' | 'place' | 'pack'>,
  activeMission: Pick<GeneratedMission, 'title' | 'ipX' | 'ipY' | 'targetX' | 'targetY'> | null,
  homeAirfield: Pick<Airfield, 'x' | 'y'> & { id?: string; name?: string },
  hasLoadedWorld: boolean,
  scene: InFlightStartScene,
): ResolvedAirPlace | null {
  if (mission.start === 'ip' && activeMission) {
    const target = { x: activeMission.targetX, y: activeMission.targetY };
    const ip = { x: activeMission.ipX, y: activeMission.ipY };
    const minM = arrivalMinM(scene.low, ip, target);
    const homeBearing = Math.atan2(homeAirfield.x - target.x, homeAirfield.y - target.y);
    const from = { x: target.x + Math.sin(homeBearing) * START_SEARCH_M, y: target.y + Math.cos(homeBearing) * START_SEARCH_M };
    const at = chooseSkipArrival({ from, target, ip, minM, missiles: scene.missiles, fighters: [], groundAt: scene.groundAt })
      ?? { x: target.x + Math.sin(homeBearing) * minM, y: target.y + Math.cos(homeBearing) * minM, headingRad: homeBearing + Math.PI, targetM: minM };
    return {
      id: 'ip',
      name: `${activeMission.title} (${Math.round(at.targetM / 1852)} NM out)`,
      note: 'In-flight near the campaign objective, out of missile range.',
      x: at.x,
      y: at.y,
      headingDeg: ((at.headingRad * 180) / Math.PI + 360) % 360,
    };
  }
  if (mission.start === 'air') {
    if (mission.pack && !theaterPackById(mission.pack).isIceland) {
      return {
        id: homeAirfield.id ?? 'airfield',
        name: homeAirfield.name ?? 'Selected Airfield',
        note: 'In-flight over selected airfield.',
        x: homeAirfield.x,
        y: homeAirfield.y,
        headingDeg: 180,
      };
    }
    const place = placeById(mission.place) ?? null;
    if (place && (hasLoadedWorld || place.id === 'keflavik' || place.id === 'range')) return place;
  }
  return null;
}
