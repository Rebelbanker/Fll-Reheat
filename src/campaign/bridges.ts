import { BRIDGE_BANK_STOP_M, bridgeLengthM, canSwim, compileRoute, findCrossings, type BridgeSite } from '../sim';
import { ICELAND_BRIDGES } from './bridgeSites';
import { frontDef, theaterPackById } from './theaterPacks';
import { NORTH_ROUTE, SOUTH_ROUTE, type CampaignState, type GroundFormation, type GroundFront, type PersistentUnit } from './types';

// What dropped bridges do to the campaign: who is held at which bank, how long engineers need, and how far a front gets meanwhile. The sortie itself
// moves the vehicles (sim/combat/groundWar.ts); this file does the same between sorties. Bridges are named by their site id, never by a place in
// the list of route points, because those are map data and are not kept in saves.

/** One bridge on one march route, in percent of the way to Reykjavik. */
export interface FrontCrossing {
  site: BridgeSite;
  lengthM: number;
  /** The first and the last of the deck, coming from the east. */
  startPct: number;
  endPct: number;
  /** Where a westbound and an eastbound column stop for it. */
  eastBankPct: number;
  westBankPct: number;
}

const cache = new Map<string, FrontCrossing[]>();

/** The bridges along a front's route, from east to west. The Oslo pack has none: its routes are a dozen points that do not follow roads. */
export function frontCrossings(c: Pick<CampaignState, 'packId'>, frontId: string): ReadonlyArray<FrontCrossing> {
  if (!theaterPackById(c.packId).isIceland) return [];
  const def = frontDef(c, frontId);
  const key = def.mapRoad ?? `${c.packId}/${def.id}`;
  let list = cache.get(key);
  if (!list) {
    const route = compileRoute(def.route);
    const pct = (m: number): number => (m / route.totalM) * 100;
    list = findCrossings(route, ICELAND_BRIDGES).map((x) => ({
      site: x.site,
      lengthM: bridgeLengthM(x.site),
      startPct: pct(x.startM),
      endPct: pct(x.endM),
      eastBankPct: pct(x.startM - BRIDGE_BANK_STOP_M),
      westBankPct: pct(x.endM + BRIDGE_BANK_STOP_M),
    }));
    cache.set(key, list);
  }
  return list;
}

export const campaignBridges = (c: Pick<CampaignState, 'packId'>): ReadonlyArray<BridgeSite> => (theaterPackById(c.packId).isIceland ? ICELAND_BRIDGES : []);

export const isBridgeDown = (c: Pick<CampaignState, 'bridges'>, id: string): boolean => (c.bridges?.[id]?.workLeftH ?? 0) > 0;

/** Hours of work to get heavy traffic over again: a panel or pontoon bridge, longer for a wide river, and never less than a turn's delay. */
export const bridgeRepairHours = (lengthM: number): number => Math.round(3 + lengthM / 40);

const downOn = (c: CampaignState, frontId: string): FrontCrossing[] => frontCrossings(c, frontId).filter((x) => isBridgeDown(c, x.site.id));

/** Distances this short along the route count as "at the bank" (percent; 0.02 is at most 140 m). */
const AT_BANK_PCT = 0.02;
const floor2 = (v: number): number => Math.floor(v * 100) / 100;

const columnsOf = (c: CampaignState, frontId: string, faction: 'soviet' | 'nato'): GroundFormation[] =>
  c.formations.filter((f) => f.faction === faction && f.frontId === frontId && f.kind === 'armour-column');

/** The bridge this unit waits at, if it is still down. */
export function heldCrossing(c: CampaignState, frontId: string, u: PersistentUnit): FrontCrossing | null {
  if (!u.heldAtBridge || u.brokenDown || !isBridgeDown(c, u.heldAtBridge)) return null;
  return frontCrossings(c, frontId).find((x) => x.site.id === u.heldAtBridge) ?? null;
}

/** Take the sortie's dropped and damaged bridges into the campaign. Returns the ones that went down now. */
export function applyBridgeStrikes(
  c: CampaignState,
  dropped: ReadonlyArray<{ id: string; gapAtM: number }>,
  damaged: Readonly<Record<string, number>>,
): BridgeSite[] {
  const sites = campaignBridges(c);
  const now: BridgeSite[] = [];
  for (const [id, damage] of Object.entries(damaged)) {
    if (sites.some((s) => s.id === id) && !isBridgeDown(c, id)) (c.bridges ??= {})[id] = { damage, workLeftH: 0, gapAtM: 0 };
  }
  for (const d of dropped) {
    const site = sites.find((s) => s.id === d.id);
    if (!site || isBridgeDown(c, d.id)) continue;
    (c.bridges ??= {})[d.id] = { damage: 1, workLeftH: bridgeRepairHours(bridgeLengthM(site)), gapAtM: d.gapAtM };
    now.push(site);
  }
  return now;
}

/**
 * Engineers at work for `hours` on every dropped bridge that a column has reached (or left behind it: then both banks are in its hands). A bridge
 * nobody has come to stays down. Returns the bridges that opened.
 */
export function repairBridges(c: CampaignState, hours: number): BridgeSite[] {
  const opened: BridgeSite[] = [];
  for (const site of campaignBridges(c)) {
    if (!isBridgeDown(c, site.id)) continue;
    const reached = c.fronts.some((f) => {
      const x = f.active ? frontCrossings(c, f.id).find((y) => y.site.id === site.id) : undefined;
      if (!x) return false;
      const soviet = columnsOf(c, f.id, 'soviet').some((fm) => fm.units.some((u) => !u.destroyed && (u.heldAtBridge === site.id || f.progressPct >= x.endPct)));
      // Those who blew it to hold the bank do not mend it.
      const nato = columnsOf(c, f.id, 'nato').some((fm) => fm.riverLine?.bridgeId !== site.id && fm.units.some((u) => !u.destroyed)
        && fm.routeProgressPct !== undefined && fm.routeProgressPct <= x.westBankPct + AT_BANK_PCT);
      return soviet || nato;
    });
    if (!reached) continue;
    const b = c.bridges![site.id]!;
    b.workLeftH = Math.max(0, b.workLeftH - hours);
    if (b.workLeftH > 0) continue;
    // The new spans are a military panel bridge, half as hard to knock down again.
    b.damage = 0.5;
    opened.push(site);
    for (const fm of c.formations) for (const u of fm.units) if (u.heldAtBridge === site.id) u.heldAtBridge = undefined;
  }
  return opened;
}

/**
 * The spearhead wants to be at `front.progressPct`. Vehicles that cannot swim stop at the first dropped bridge on their way there, the others go on
 * without them, and the front ends up where its foremost vehicle is. `fromPct` tells how far each unit had come. Returns the bridges at which
 * units are held.
 */
export function holdSpearheadAtBridges(c: CampaignState, front: GroundFront, fromPct: (u: PersistentUnit) => number): FrontCrossing[] {
  const down = downOn(c, front.id);
  if (down.length === 0) return [];
  const target = front.progressPct;
  const held = new Set<FrontCrossing>();
  let foremost = -1;
  for (const fm of columnsOf(c, front.id, 'soviet')) {
    for (const u of fm.units) {
      if (u.destroyed || u.brokenDown) continue;
      const waiting = heldCrossing(c, front.id, u);
      const from = waiting ? waiting.eastBankPct : fromPct(u);
      const stop = canSwim(u.typeId) ? undefined : waiting ?? down.find((x) => from < x.startPct && target > x.eastBankPct - AT_BANK_PCT);
      u.heldAtBridge = stop?.site.id;
      if (stop) held.add(stop);
      foremost = Math.max(foremost, stop ? floor2(stop.eastBankPct) : target);
    }
  }
  if (foremost >= 0) front.progressPct = Math.min(target, foremost);
  return [...held];
}

/** An eastbound NATO column does not split up: it stops as a whole at a dropped bridge between `fromPct` and `toPct`. */
export function natoStopPct(c: CampaignState, frontId: string, fromPct: number, toPct: number): number {
  let stop = toPct;
  for (const x of downOn(c, frontId)) {
    if (fromPct > x.endPct && toPct < x.westBankPct) stop = Math.max(stop, Math.ceil(x.westBankPct * 100) / 100);
  }
  return stop;
}

/** The road behind the spearhead is cut: no trucks get through to it. They do get to a main body that waits on the near bank for what swam ahead. */
export const supplyRoadCut = (c: CampaignState, front: GroundFront): boolean => downOn(c, front.id).some((x) => x.endPct < front.progressPct
  && !columnsOf(c, front.id, 'soviet').some((fm) => fm.units.some((u) => !u.destroyed && u.heldAtBridge === x.site.id)));

/**
 * The bridge to drop next in front of a spearhead: standing, wide enough to be worth it, far enough ahead that the column is not already on it, and
 * near enough to matter within the next turns. The longest of the next few, because it takes engineers the most time.
 */
export function bridgeAhead(c: CampaignState, front: GroundFront): FrontCrossing | null {
  const ahead = frontCrossings(c, front.id)
    .filter((x) => x.startPct > front.progressPct + 0.4 && x.startPct < front.progressPct + 14 && x.lengthM >= 45);
  // Behind a crossing that is already down there is no hurry.
  const firstDown = ahead.findIndex((x) => isBridgeDown(c, x.site.id));
  const pool = (firstDown >= 0 ? ahead.slice(0, firstDown) : ahead).slice(0, 3);
  return pool.reduce<FrontCrossing | null>((best, x) => (!best || x.lengthM > best.lengthM ? x : best), null);
}
