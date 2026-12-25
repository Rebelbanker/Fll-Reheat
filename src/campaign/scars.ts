import { routeAdvanceBearing } from '../sim';
import { NORTH_ROUTE, SOUTH_ROUTE } from './routes';
import type { BattleScar, CampaignState } from './types';

// What the fighting leaves on the ground (ADR-078): bomb craters, burnt-out vehicles and buildings, ships sunk in shallow water, crash sites.
// They are kept with the campaign, so the next flight finds them where they fell. They are only looked at: no pilot, sensor or weapon takes
// notice of them.

/** The most that is kept of each, oldest dropped first: with both full a saved campaign grows by about 20 KB. */
export const MAX_CRATERS = 140;
export const MAX_WRECKS = 160;
/** Damage on an airfield's paving stays at least this long, even where the field was never shut. */
const CLEAR_PAVING_H = 3;
/** How far off the middle of the road a wreck ends up once it has been pushed aside (m). */
const ROADSIDE_M = 8;

export const isCrater = (s: BattleScar): boolean => s.t === 'crater';

/** What the flight left behind, now part of the campaign. `since` is the hour of take-off: what the war clock put down since for the same units is replaced. */
export function recordScars(c: CampaignState, scars: ReadonlyArray<Omit<BattleScar, 'h'>>, since: number): void {
  const field = new Map(c.formations.flatMap((f) => (f.kind === 'airfield' && f.airfieldId ? f.units.map((u) => [u.uid, f.airfieldId!] as const) : [])));
  const flown = new Set(scars.flatMap((s) => (s.u ? [s.u] : [])));
  const h = Math.round(c.elapsedHours * 100) / 100;
  const old = (c.scars ?? []).filter((s) => !(s.u && flown.has(s.u) && s.h >= since));
  const add = scars.map((s): BattleScar => {
    const f = s.f ?? (s.u ? field.get(s.u) : undefined);
    return { ...s, ...(f ? { f } : {}), h };
  });
  c.scars = capped([...old, ...add]);
}

function capped(all: BattleScar[]): BattleScar[] {
  let craters = all.filter(isCrater).length - MAX_CRATERS;
  let wrecks = all.length - all.filter(isCrater).length - MAX_WRECKS;
  if (craters <= 0 && wrecks <= 0) return all;
  return all.filter((s) => (isCrater(s) ? craters-- <= 0 : wrecks-- <= 0));
}

/** Where every vehicle and launcher on the ground stands, before a step of the war. */
export function standing(c: CampaignState): Map<string, { x: number; y: number; cold: boolean }> {
  const out = new Map<string, { x: number; y: number; cold: boolean }>();
  for (const f of c.formations) {
    if (f.kind === 'airfield') continue;
    for (const u of f.units) if (!u.destroyed) out.set(u.uid, { x: f.x + u.dx, y: f.y + u.dy, cold: Boolean(u.brokenDown) });
  }
  return out;
}

/** Leave a wreck for everything the war destroyed in this step, and clear away what the engineers have mended. */
export function stepScars(c: CampaignState, before: ReadonlyMap<string, { x: number; y: number; cold: boolean }>): void {
  const add: BattleScar[] = [];
  for (const f of c.formations) {
    if (f.kind === 'airfield') continue;
    const onRoad = f.kind !== 'sam-battery';
    for (const u of f.units) {
      const at = u.destroyed ? before.get(u.uid) : undefined;
      if (!at || leavesNothing(u.typeId)) continue;
      const route = c.fronts.find((x) => x.id === f.frontId)?.route;
      const road = route && route.length >= 2 ? route : f.frontId === 'north' ? NORTH_ROUTE : SOUTH_ROUTE;
      const a = onRoad ? routeAdvanceBearing(at.x, at.y, road, f.faction === 'nato').headingRad : (u.headingDeg * Math.PI) / 180;
      const p = onRoad ? roadside(at.x, at.y, a, u.uid) : at;
      add.push({
        t: u.typeId, x: Math.round(p.x), y: Math.round(p.y), a: compass(a), h: Math.round(c.elapsedHours * 100) / 100, u: u.uid,
        ...(at.cold ? { cold: true } : {}),
      });
    }
  }
  if (add.length > 0) c.scars = capped([...(c.scars ?? []), ...add]);
  if (c.scars?.some((s) => s.f)) {
    const down = new Set(c.formations.flatMap((f) => (f.kind === 'airfield' ? f.units.filter((u) => u.destroyed).map((u) => u.uid) : [])));
    c.scars = c.scars.filter((s) => !s.f || c.elapsedHours - s.h < CLEAR_PAVING_H || isShut(c, s.f) || (s.u !== undefined && down.has(s.u)));
  }
}

function isShut(c: CampaignState, fieldId: string): boolean {
  if ((c.war?.homeShutUntil ?? 0) > c.elapsedHours && fieldId === c.squadron.homeBase) return true;
  return c.airfields.some((a) => a.id === fieldId && a.owner === 'soviet' && a.airheadStage === 'cratered');
}

/** Troops leave no wreck, and a runway or bridge is drawn as damaged by itself. */
export const leavesNothing = (typeId: string): boolean => typeId === 'naval-infantry' || typeId === 'runway';

export const compass = (rad: number): number => ((Math.round((rad * 180) / Math.PI) % 360) + 360) % 360;

/** Beside the road, on a side of its own choosing, turned a little by whatever pushed it there. */
export function roadside(x: number, y: number, headingRad: number, uid: string): { x: number; y: number } {
  let n = 0;
  for (let i = 0; i < uid.length; i++) n = (n * 31 + uid.charCodeAt(i)) >>> 0;
  const off = (n % 2 === 0 ? 1 : -1) * (ROADSIDE_M + (n % 5));
  return { x: x + Math.cos(headingRad) * off, y: y - Math.sin(headingRad) * off };
}
