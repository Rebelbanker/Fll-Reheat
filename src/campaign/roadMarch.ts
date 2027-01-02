import { Rng, isAirDefence } from '../sim';
import { frontDef, theaterPackById } from './theaterPacks';
import type { ColumnOrder } from './columnOrders';
import type { CampaignState, GroundFormation, GroundFront, PersistentUnit } from './types';

// How a Soviet column gets along the ring road of 1986 (ADR-064), after the drive on Kyiv in 2022: one road, groups strung out over kilometres,
// vehicles that break down and are left behind, and trucks that take longer the farther the column has gone. Dropped bridges are in bridges.ts,
// the dark in daylight.ts, and what a wreck on the road does during a flight in sim/combat/groundWar.ts.


/**
 * The road in March 1986 from east to west: up to which percent of the way, and how fast it drives against an ordinary gravel road. Paving had
 * begun around Reykjavík, Selfoss and Akureyri; the road to Akureyri was finished in 1994, to Höfn in 2001 and to Egilsstaðir in 2009. Where the
 * paving ended in 1986 is an estimate.
 */
const PAVED = 1.25;
const GRAVEL = 1;
const MOUNTAIN = 0.75;
const ROAD: Record<'north' | 'south', ReadonlyArray<readonly [toPct: number, pace: number]>> = {
  // Möðrudalur highlands, Mývatn, Víkurskarð, Akureyri, Öxnadalsheiði, Blönduós, Holtavörðuheiði, Borgarfjörður, Hvalfjörður.
  north: [[4, GRAVEL], [24, MOUNTAIN], [33, GRAVEL], [38, MOUNTAIN], [43, PAVED], [50, MOUNTAIN], [72, GRAVEL], [79, MOUNTAIN], [88, GRAVEL], [100, PAVED]],
  // The sands and Mýrdalur, then from the Markarfljót to Selfoss, Hellisheiði, Reykjavík.
  south: [[72, GRAVEL], [87, PAVED], [93, GRAVEL], [100, PAVED]],
};

export function roadPace(c: Pick<CampaignState, 'packId'>, frontId: string, pct: number): number {
  const road = theaterPackById(c.packId).isIceland ? frontDef(c, frontId).mapRoad : null;
  if (!road) return 1;
  return (ROAD[road].find(([to]) => pct < to) ?? ROAD[road][ROAD[road].length - 1]!)[1];
}

export const roadWords = (pace: number): string | null => (pace > 1 ? 'Paved road (+25%)' : pace < 1 ? 'Mountain gravel (-25%)' : null);

/** Beyond this far from the beach a truck no longer makes the round trip between one turn and the next. */
const TRUCK_REACH_KM = 250;
export const truckReach = (kmFromBeach: number): number => Math.min(1, TRUCK_REACH_KM / Math.max(1, kmFromBeach));

// ---- The order of march ----

const SCOUTS = new Set(['pt-76', 'bmd-1', 'bmd-2', 'btr-60pb', 'btr-80', 'bmp-2']);
const TRAIN = new Set(['kamaz-fuel', 'ural-4320']);
const GROUP = 4;
const IN_GROUP_M = 55;
const AFTER_SCOUTS_M = 2_400;
const BETWEEN_GROUPS_M = 700;
const BEFORE_TRAIN_M = 1_500;

/** Share the anti-aircraft vehicles out over the groups, second in each, so that none drives without cover while there are enough of them. */
function spreadAirDefence(body: PersistentUnit[]): PersistentUnit[] {
  const guns = body.filter((u) => isAirDefence(u.typeId));
  const rest = body.filter((u) => !isAirDefence(u.typeId));
  const out: PersistentUnit[] = [];
  for (let groups = Math.ceil(body.length / GROUP); groups > 0; groups--) {
    const cover = guns.splice(0, Math.ceil(guns.length / groups));
    const others = rest.splice(0, GROUP - cover.length);
    out.push(...others.slice(0, 1), ...cover, ...others.slice(1));
  }
  return [...out, ...guns, ...rest];
}

/** How much room the vehicles of a group, and the groups, leave against the usual (ADR-136). */
const ROOM: Record<ColumnOrder, { inGroup: number; between: number }> = {
  'push-on': { inGroup: 1, between: 1 },
  'open-out': { inGroup: 2, between: 1.5 },
  'close-up': { inGroup: 1, between: 0.4 },
};

/** Metres behind the head of the column for every vehicle on the march: two scouts, the main body in groups of four, the trucks last. */
export function marchOffsets(units: ReadonlyArray<PersistentUnit>, order: ColumnOrder = 'push-on'): Map<string, number> {
  const room = ROOM[order];
  const live = units.filter((u) => !u.destroyed && !u.brokenDown);
  const scouts = live.filter((u) => SCOUTS.has(u.typeId)).slice(0, 2);
  const train = live.filter((u) => TRAIN.has(u.typeId));
  const body = spreadAirDefence(live.filter((u) => !scouts.includes(u) && !train.includes(u)));
  const out = new Map<string, number>();
  let at = 0;
  const place = (list: PersistentUnit[], gapBefore: number): void => {
    if (list.length === 0) return;
    if (out.size > 0) at += gapBefore * room.between;
    list.forEach((u, i) => {
      if (i > 0) at += i % GROUP === 0 ? BETWEEN_GROUPS_M * room.between : IN_GROUP_M * room.inGroup;
      out.set(u.uid, at);
    });
  };
  place(scouts, 0);
  place(body, AFTER_SCOUTS_M);
  place(train, BEFORE_TRAIN_M);
  return out;
}

// ---- Breakdowns ----

const TRACKED = new Set(['t-55a', 'pt-76', 'spg-2s1', 'spg-2s3', 'zsu-23-4', 'mt-lb', 'bmd-1', 'bmd-2', 'btr-zd', 'sa-13-telar', 't-72b', 't-80bv', 'bmp-2']);
/** Chance to break down over 100 km of road. */
const BREAKS_PER_100_KM = { tracked: 0.09, wheeled: 0.045 };
const REPAIR_H = 9;
/** Of those, how many never move again, for want of spares and a recovery vehicle. */
const ABANDONED = 0.3;
const CATCH_UP_KMH = 15;

/** Vehicles that fail on this turn's march stay behind by the road; the ones that are fixed catch up. */
export function breakDowns(c: CampaignState, front: GroundFront, kmDriven: number, totalKm: number, events: string[]): void {
  if (!theaterPackById(c.packId).isIceland) return;
  // Dice of its own, so that the rest of the turn rolls as before.
  const rng = new Rng((c.seed * 31 + c.turn * 977 + frontDef(c, front.id).dice) >>> 0 || 1);
  const columns: GroundFormation[] = c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === front.id);
  const units = columns.flatMap((f) => f.units).filter((u) => !u.destroyed);
  let left = 0;
  for (const u of units) {
    if (!u.brokenDown) continue;
    const gapKm = ((front.progressPct - u.brokenDown.atPct) / 100) * totalKm;
    if (c.elapsedHours < u.brokenDown.fixedHour + gapKm / CATCH_UP_KMH) continue;
    u.brokenDown = undefined;
    if (rng.next() < ABANDONED) { u.destroyed = true; left++; }
  }
  // At most a third of a column is out at any time.
  let room = Math.floor(units.length / 3) - units.filter((u) => u.brokenDown).length;
  let failed = 0;
  for (const u of units) {
    if (u.destroyed || u.brokenDown || u.heldAtBridge || u.typeId === 'naval-infantry') continue;
    const chance = (kmDriven / 100) * (TRACKED.has(u.typeId) ? BREAKS_PER_100_KM.tracked : BREAKS_PER_100_KM.wheeled);
    if (rng.next() >= chance || room <= 0) continue;
    u.brokenDown = { atPct: Math.max(0, front.progressPct - ((rng.next() * kmDriven) / totalKm) * 100), fixedHour: c.elapsedHours + REPAIR_H };
    room--;
    failed++;
  }
  const road = frontDef(c, front.id).short.toLowerCase();
  if (failed > 0) events.push(`Locals on the ${road} road report ${failed === 1 ? 'a Soviet vehicle' : 'Soviet vehicles'} broken down by the roadside.`);
  if (left > 0) events.push(`Locals on the ${road} road have found ${left === 1 ? 'a Soviet vehicle' : 'Soviet vehicles'} abandoned by the crew.`);
}
