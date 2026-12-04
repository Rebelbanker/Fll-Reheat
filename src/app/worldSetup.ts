import { airfieldById } from '../data/airfields';
import type { Airfield } from '../data/airfieldLoader';
import type { TargetSpec } from '../data/targetLoader';
import { CHOICE_PARAMS, DEFAULT_AIRFIELD, placeById, type LoadoutCard, type MissionChoice, type TargetCard } from '../mission/mission';
import { resolveLoadout, storesEffect, tasFromKias, type AircraftSpec, type WeaponSpec } from '../sim';
import type { GeneratedMission } from '../campaign/engine';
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
export function worldInfoFor(w: LoadedWorld | null): WorldInfo {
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
      if (!w) return id === DEFAULT_AIRFIELD;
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

/** Resolve airborne start coordinates (15 NM campaign IP ingress OR free-flight air start place), or null for runway start. */
export function resolveAirStartPlace(
  mission: Pick<MissionChoice, 'start' | 'place'>,
  activeMission: Pick<GeneratedMission, 'title' | 'ipX' | 'ipY' | 'targetX' | 'targetY'> | null,
  homeAirfield: Pick<Airfield, 'x' | 'y'>,
  hasLoadedWorld: boolean,
): ResolvedAirPlace | null {
  if (mission.start === 'ip' && activeMission) {
    const standoffM = 15 * 1852;
    let dx = activeMission.ipX - activeMission.targetX;
    let dy = activeMission.ipY - activeMission.targetY;
    let len = Math.hypot(dx, dy);
    if (len < 1000) {
      dx = homeAirfield.x - activeMission.targetX;
      dy = homeAirfield.y - activeMission.targetY;
      len = Math.hypot(dx, dy);
    }
    const ux = len > 1 ? dx / len : -1;
    const uy = len > 1 ? dy / len : 0;
    const spawnX = activeMission.targetX + ux * standoffM;
    const spawnY = activeMission.targetY + uy * standoffM;
    const headingDeg = ((Math.atan2(activeMission.targetX - spawnX, activeMission.targetY - spawnY) * 180) / Math.PI + 360) % 360;
    return {
      id: 'ip',
      name: `${activeMission.title} (15 NM IP)`,
      note: 'In-flight near the campaign objective.',
      x: spawnX,
      y: spawnY,
      headingDeg,
    };
  }
  if (mission.start === 'air') {
    const place = placeById(mission.place) ?? null;
    if (place && (hasLoadedWorld || place.id === 'keflavik' || place.id === 'range')) return place;
  }
  return null;
}
