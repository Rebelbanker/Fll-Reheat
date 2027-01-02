import { bridgeRepairHours, frontCrossings, heldCrossing, isBridgeDown, type FrontCrossing } from './bridges';
import { theaterPackById } from './theaterPacks';
import type { CampaignState, GroundFormation, GroundFront } from './types';

// What the commander of a column decides (ADR-136), from how such columns really behaved.
//
// Soviet: on open ground a column under air attack marches on with more room between its vehicles; only where it can hide does it halt
// (Soviet writing quoted in DTIC ADA066227). Iceland has no woods. A column that has to stand queues nose to tail, and leaves the road once
// it has been bombed there, as the one north of Kyiv did in March 2022. Before a fight it closes up. It never turns back for its losses.
//
// NATO: a delaying force breaks away before it is pinned down, goes to the next position and blows the bridges as the last of it passes
// (FM 71-123 ch. 5, FM 90-13 ch. 6).
//
// Oslo is left as it was: its roads have no rivers on them, and its balance is being worked on apart from this.

export type ColumnOrder = 'push-on' | 'open-out' | 'close-up';

/** Hours for which a column that has lost vehicles to the air goes on expecting more; an estimate. */
const WARY_H = 12;
const SHOCK_H = 3;

function bombedLately(c: CampaignState, frontId: GroundFront['id']): boolean {
  const s = c.war?.shock?.[frontId];
  return s !== undefined && s.kills > 0 && c.elapsedHours < s.untilHour - SHOCK_H + WARY_H;
}

export function sovietOrder(c: CampaignState, front: GroundFront, inContact: boolean): ColumnOrder {
  if (!theaterPackById(c.packId).isIceland) return 'push-on';
  if (inContact) return 'close-up';
  return bombedLately(c, front.id) ? 'open-out' : 'push-on';
}

/** Vehicles that stand, for want of fuel or at a dropped bridge, and have been bombed there are off the road: how many metres, and to which side. */
export function takeStandingCover(c: CampaignState, front: GroundFront, fm: GroundFormation): void {
  const wary = theaterPackById(c.packId).isIceland && bombedLately(c, front.id);
  const dry = c.supply !== undefined && (c.supply.atFront[front.id] ?? 0) <= 0;
  fm.units.forEach((u, i) => {
    // A dry tank still moves a few metres on what is in the lines, but it does so before the next raid, not during it.
    u.offRoadM = wary && !u.destroyed && !u.brokenDown && (dry || heldCrossing(c, front.id, u)) ? (i % 2 === 0 ? 1 : -1) * (25 + ((i * 29) % 48)) : undefined;
  });
}

// ---- NATO ----

/** NATO vehicles that hold a river stay where they are for a whole flight. */
export const DUG_IN_S = 1e6;

/** A river this wide is worth a stand: the same as is worth a bomb (`bridgeAhead`). */
const RIVER_M = 45;
/** Behind this there is no road left to fall back on, only the city. */
const CITY_PCT = 97;

/** The next river behind a NATO column whose bridge still stands. Null if the column has no river left, or its way there is cut. */
export function nextRiverBehind(c: CampaignState, fm: GroundFormation): FrontCrossing | null {
  const at = fm.routeProgressPct ?? 100;
  for (const x of frontCrossings(c, fm.frontId)) {
    if (x.endPct <= at) continue;
    if (isBridgeDown(c, x.site.id)) return null;
    if (x.lengthM >= RIVER_M) return x.westBankPct < CITY_PCT ? x : null;
  }
  return null;
}

/** Break away and make for the far bank of the next river. */
export function fallBack(fm: GroundFormation, x: FrontCrossing): void {
  fm.riverLine = { bridgeId: x.site.id, pct: Math.ceil(x.westBankPct * 100) / 100, reached: false };
}

/** The last vehicle is over: blow the bridge and hold the bank. */
export function holdRiver(c: CampaignState, fm: GroundFormation): FrontCrossing | null {
  const line = fm.riverLine!;
  line.reached = true;
  const x = frontCrossings(c, fm.frontId).find((y) => y.site.id === line.bridgeId);
  if (!x || isBridgeDown(c, line.bridgeId)) return null;
  (c.bridges ??= {})[line.bridgeId] = { damage: 1, workLeftH: bridgeRepairHours(x.lengthM), gapAtM: Math.round(x.lengthM / 2) };
  return x;
}

/** It holds a river that no Soviet vehicle has crossed yet. */
export const shielded = (c: CampaignState, front: GroundFront, fm: GroundFormation): boolean =>
  fm.riverLine?.reached === true && isBridgeDown(c, fm.riverLine.bridgeId) && front.progressPct < fm.riverLine.pct;

/** What swimmers need to find a way down to the water, get ready and cross in strength against a held bank; an estimate. */
const ASSAULT_CROSSING_H = 3;

/** How far the spearhead gets on its way to `toPct` while it prepares to cross a river that NATO holds. Null if nothing stops it. */
export function waitAtBank(c: CampaignState, front: GroundFront, fm: GroundFormation, toPct: number): number | null {
  if (!shielded(c, front, fm)) return null;
  const line = fm.riverLine!;
  const bankPct = frontCrossings(c, fm.frontId).find((x) => x.site.id === line.bridgeId)?.eastBankPct;
  if (bankPct === undefined || toPct < bankPct) return null;
  line.crossingHour ??= c.elapsedHours + ASSAULT_CROSSING_H;
  return c.elapsedHours < line.crossingHour ? Math.max(front.progressPct, bankPct) : null;
}

export const fallingBack = (fm: GroundFormation): boolean => fm.riverLine !== undefined && !fm.riverLine.reached;
