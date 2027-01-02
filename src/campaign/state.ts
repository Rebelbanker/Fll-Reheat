import { setUpWar } from './warPlan';
import { openHostilities, watchNumber } from './warClock';
import { supplyPools, type SupplyPool } from '../sim/weaponRegistry';
import { marchOffsets, roadPace, roadWords } from './roadMarch';
import { firstLight, sovietPace } from './daylight';
import { routeAdvanceBearing } from '../sim';
import { zuluToLocalSolarHour } from '../sim/timeOfDay';
import { batteryUnits } from './samSites';
import { campaignTempoById, difficultyById, type CampaignTempoId, type DifficultyId } from './theater';
import { CAMPAIGN_START_ZULU, dateAfter, dateLabel as labelOf, type CampaignDate } from './calendar';
import { airfieldsOf, createInitialPilotRoster, DEFAULT_START, natoAirOf, natoSamsOf, rosterAfter, sovietAirOf, taskForcesOf } from './startForces';
import { ensureWesternNatoSamDefenses } from './capZones';
import { heldCrossing, supplyRoadCut } from './bridges';
import { fallingBack, sovietOrder, type ColumnOrder } from './columnOrders';
import { garrisonsAirfield } from './endings';
import { columnLoads, convoyEtaHour, createNatoConvoys, createSupply, drawTrucks, isSupplyTruck, landStores, liveTrucks, loadLandingStores, reliefHour, supplyOrder, supplyReport, TRUCKS_PER_CONVOY } from './supply';
import { seaFront, airFront, frontDef, DEFAULT_CAMPAIGN_ID, theaterPackById } from './theaterPacks';
import { refreshCampaignWeather } from './campaignWeather';
import {
  LANDING_SHIP_IDS, routeLengthKm,
  type AirfieldStatus, type AirheadStage, type CampaignClockInfo, type CampaignState,
  type GroundFormation, type GroundFront, type NavalTaskForce, type OrdnanceDepot, type PersistentUnit,
  type SovietAirTypeId,
  type TheaterPackId,
} from './types';

// Campaign OOB initialization, accounting, clock/weather helpers, airhead staging, and amphibious offloads.


/** Flat map of NATO aircraft still on strength, by type id (passed to aiTraffic.ts). */
export function natoAirLiveCounts(c: CampaignState): Record<string, number> {
  const inv = c.natoAir ?? natoAirOf(theaterPackById(c.packId));
  return Object.fromEntries(Object.entries(inv).map(([id, e]) => [id, e.available]));
}

/** A wingman flies only if there is a second jet for him and a crew to put in it. */
export function squadronCanFlyWingman(c: CampaignState): boolean {
  return c.squadron.airframesAvailable >= 2 && (c.squadron.roster?.some((p) => !p.isPlayer && p.status === 'active') ?? true);
}

const stocks = (of: (p: SupplyPool) => number): OrdnanceDepot => Object.fromEntries(supplyPools().map((p) => [p.id, of(p)])) as OrdnanceDepot;

/** What each weapon's file says ("supply"). */
export const createInitialOrdnanceDepot = (): OrdnanceDepot => stocks((p) => p.start);

/** Everything a squadron without deliveries will have for the whole war: they were filled up before it began. */
export const createWarStock = (): OrdnanceDepot => stocks((p) => p.warStock);

/** What a squadron of this campaign begins with. Without deliveries it was filled up before the war began. */
function openingStock(c: { packId?: CampaignState['packId']; campaignTempo?: CampaignTempoId }): OrdnanceDepot {
  if (!theaterPackById(c.packId).timedDeliveries) return createWarStock();
  const scale = campaignTempoById(c.campaignTempo ?? 'standard').depotScale;
  return scale === 1 ? createInitialOrdnanceDepot() : stocks((p) => Math.max(4, Math.round(p.start * scale)));
}

/** What is left of the weapons that decide the war: those whose file says when they run short. */
export const depotLine = (d: OrdnanceDepot, between: string): string =>
  supplyPools().filter((p) => p.lowAt !== undefined).map((p) => `${d[p.id] ?? 0} ${p.label}`).join(between);

/** For a single sortie: nothing runs short. */
export const createFullDepot = (): OrdnanceDepot => stocks(() => 99);

/** Convert continuous `elapsedHours` (from 06:00Z on the campaign's first day) into date, Zulu clock, day, and local solar lighting.
 * Pass `lonDeg` (degrees east, e.g. +56 for Hormuz or -58 for Falklands) to derive lighting from local solar time rather than raw Zulu. */
export function formatCampaignClock(
  elapsedHours: number,
  lonDeg = 0,
  start: CampaignDate = DEFAULT_START,
): CampaignClockInfo {
  const minutes = Math.max(0, Math.round(elapsedHours * 60));
  const hTotal = Math.floor(minutes / 60);
  const absHours = CAMPAIGN_START_ZULU + hTotal;
  const dayOffset = Math.floor(absHours / 24);
  const hourOfDay = absHours % 24;
  const day = dayOffset + 1;
  const dateLabel = labelOf(dateAfter(start, hTotal));
  const zuluTime = `${String(hourOfDay).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}Z`;
  const solarHour = lonDeg === 0 ? hourOfDay : zuluToLocalSolarHour(hourOfDay, lonDeg);
  // Classify daylight phase by local solar hour (at lonDeg = 0 preserves exact Iceland 1986 Zulu lighting)
  const timeOfDay: CampaignState['timeOfDay'] =
    solarHour >= 6 && solarHour < 8 ? 'dawn'
      : solarHour >= 8 && solarHour < 13 ? 'morning'
        : solarHour >= 13 && solarHour < 17 ? 'afternoon'
          : 'dusk';
  return {
    day,
    dateLabel,
    zuluTime,
    timeOfDay,
    full: `${dateLabel} · ${zuluTime} (T+${hTotal}h)`,
  };
}

/** Format campaign clock using the active theater pack's start day and local solar longitude. */
export function formatCampaignClockForState(c: Pick<CampaignState, 'elapsedHours' | 'packId'>): CampaignClockInfo {
  const pack = theaterPackById(c.packId);
  return formatCampaignClock(c.elapsedHours, pack.solarLonDeg, pack.start);
}

function withWeather(c: CampaignState): CampaignState {
  refreshCampaignWeather(c);
  return c;
}

/** Interpolate (x, y) along a ground front's route by cumulative road arc-length for progressPct in 0..100. */
/** Load the ships and set up both sides' supply on a new campaign. */
function withSupply(c: CampaignState): CampaignState {
  const { war } = theaterPackById(c.packId);
  if (war.enemySupply) c.supply = createSupply(c);
  c.natoConvoys = war.relief ? createNatoConvoys(c) : [];
  loadLandingStores(c);
  c.intel = {};
  return withWeather(c);
}

export function frontPosition(f: Omit<GroundFront, 'route'> & { route: ReadonlyArray<{ name: string; x: number; y: number }> }): { x: number; y: number; sectorName: string } {
  const route = f.route;
  if (route.length === 0) return { x: 0, y: 0, sectorName: '' };
  if (route.length === 1) return { x: route[0]!.x, y: route[0]!.y, sectorName: route[0]!.name };
  const pct = Math.max(0, Math.min(100, f.progressPct));
  let total = 0;
  const segLens: number[] = [];
  for (let i = 1; i < route.length; i++) {
    const d = Math.hypot(route[i]!.x - route[i - 1]!.x, route[i]!.y - route[i - 1]!.y);
    segLens.push(d);
    total += d;
  }
  if (total <= 1e-3) {
    const p = route[0]!;
    return { x: p.x, y: p.y, sectorName: p.name };
  }
  const targetDist = (pct / 100) * total;
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const len = segLens[i]!;
    if (acc + len >= targetDist || i === segLens.length - 1) {
      const a = route[i]!;
      const b = route[i + 1]!;
      const t = len > 1e-3 ? Math.max(0, Math.min(1, (targetDist - acc) / len)) : 0;
      return {
        x: Math.round(a.x + (b.x - a.x) * t),
        y: Math.round(a.y + (b.y - a.y) * t),
        sectorName: t < 0.5 ? a.name : b.name,
      };
    }
    acc += len;
  }
  const last = route[route.length - 1]!;
  return { x: last.x, y: last.y, sectorName: last.name };
}

/** Progress percentage (0..100) along a route corresponding to the point closest to `(x, y)`. */
export function routeProgressPctNear(route: ReadonlyArray<{ x: number; y: number }>, x: number, y: number): number {
  if (route.length < 2) return 0;
  let total = 0;
  const cum: number[] = [0];
  for (let i = 1; i < route.length; i++) {
    total += Math.hypot(route[i]!.x - route[i - 1]!.x, route[i]!.y - route[i - 1]!.y);
    cum.push(total);
  }
  if (total <= 1e-3) return 0;
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < route.length; i++) {
    const d = Math.hypot(route[i]!.x - x, route[i]!.y - y);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  return Math.round((cum[bestIdx]! / total) * 100);
}

/** Distance in km from a front's spearhead to the active theater pack's capital city. */
export function frontDistanceToCapitalKm(f: GroundFront, packId?: TheaterPackId): number {
  const pack = theaterPackById(packId);
  const p = frontPosition(f);
  return Math.round(Math.hypot(p.x - pack.capitalX, p.y - pack.capitalY) / 1000);
}

/** True if Soviet aviation cruiser Kiev is still combat-effective (afloat and NOT burning/withdrawing). */
export function isKievAlive(c: CampaignState): boolean {
  return c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed && !s.withdrawing && !s.burning));
}

/** Any operational Soviet-held airfield (supports VTA Il-76MD/An-22 supply flights when seized, plus tactical air at supplying/fighter-ops). */
export function activeSovietAirhead(c: CampaignState): AirfieldStatus | null {
  return c.airfields.find((a) => a.owner === 'soviet' && a.operational) ?? null;
}

/** Soviet airhead actively launching staged tactical fighters/CAS (only after supplying/fighter-ops clock milestones!). */
export function activeSovietFighterAirhead(c: CampaignState): AirfieldStatus | null {
  return (
    c.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops')
    ?? c.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'supplying')
    ?? null
  );
}

/** All currently NATO-controlled airfields safe for emergency diversion & recovery. */
export function friendlyNatoAirfields(c: CampaignState): AirfieldStatus[] {
  return c.airfields.filter((a) => a.owner === 'nato');
}

/** Human-readable readiness band for player crew fatigue percentage. */
export function fatigueLabel(pct: number): 'FRESH' | 'ALERT' | 'TIRED' | 'EXHAUSTED' {
  if (pct >= 85) return 'EXHAUSTED';
  if (pct >= 60) return 'TIRED';
  if (pct >= 35) return 'ALERT';
  return 'FRESH';
}

/**
 * Shallow copy for writing to storage, without the front route points. They are map data, about three
 * quarters of a save's size, and `ensureCampaignAccounting` puts them back on load.
 */
export function withoutRoutePoints(c: CampaignState): CampaignState {
  return { ...c, fronts: c.fronts.map((f) => ({ ...f, route: [] })) };
}

/** Ensure any loaded/legacy CampaignState has valid persistent Soviet air accounting and NATO readiness fields. */
export function ensureCampaignAccounting(c: CampaignState): CampaignState {
  const pack = theaterPackById(c.packId);
  if (!c.sovietAir) {
    c.sovietAir = sovietAirOf(pack);
    if (!isKievAlive(c) && pack.hasCarrier) {
      c.sovietAir['yak-38'].lost += c.sovietAir['yak-38'].available;
      c.sovietAir['yak-38'].available = 0;
      c.sovietAir['yak-38'].base = 'TAKR Kiev (SUNK)';
      c.sovietAir['ka-27'].lost += c.sovietAir['ka-27'].available;
      c.sovietAir['ka-27'].available = 0;
      c.sovietAir['ka-27'].base = 'TAKR Kiev (SUNK)';
    }
    for (const af of c.airfields) {
      if (af.owner === 'soviet' && af.operational) {
        if (af.airheadStage === 'supplying') stageAirheadAircraft(c, af.id, 'supplying');
        else if (af.airheadStage === 'fighter-ops') {
          stageAirheadAircraft(c, af.id, 'supplying');
          stageAirheadAircraft(c, af.id, 'fighter-ops');
        }
      }
    }
  }
  // Campaigns without the Mainstay lose it from older saves too.
  const packA50 = sovietAirOf(pack)['a-50'];
  if (!c.sovietAir['a-50'] || packA50.committed === 0) c.sovietAir['a-50'] = packA50;
  if (!c.natoAir) {
    c.natoAir = natoAirOf(pack);
  }
  if (!c.ordnanceDepot) {
    c.ordnanceDepot = createInitialOrdnanceDepot();
  }
  if (!c.squadron.roster || c.squadron.roster.length === 0) {
    c.squadron.roster = createInitialPilotRoster(theaterPackById(c.packId));
  }
  if (!Array.isArray(c.squadron.maintenanceQueue)) {
    c.squadron.maintenanceQueue = [];
  }
  if (typeof c.squadron.fatiguePct !== 'number' || !Number.isFinite(c.squadron.fatiguePct)) {
    c.squadron.fatiguePct = 0;
  }
  if (typeof c.squadron.consecutiveSorties !== 'number' || !Number.isFinite(c.squadron.consecutiveSorties)) {
    c.squadron.consecutiveSorties = 0;
  }
  if (typeof c.natoReliefEtaHour !== 'number' || !Number.isFinite(c.natoReliefEtaHour)) {
    c.natoReliefEtaHour = 48;
  }
  if (!c.campaignTempo) {
    c.campaignTempo = 'standard';
  }
  // A weapon that came after the save was made, such as a mod's, starts with the stock it would have had.
  if (supplyPools().some((p) => c.ordnanceDepot![p.id] === undefined)) c.ordnanceDepot = { ...openingStock(c), ...c.ordnanceDepot };

  // The fronts always follow the map's own roads: saves leave the points out (see withoutRoutePoints), and older saves carry an earlier,
  // coarser version of them.
  for (const f of c.fronts) f.route = frontDef(c, f.id).route;

  // Migrate legacy water/cliff Iceland airfield & SAM/formation coordinates cleanly
  if (pack.isIceland) {
    const biis = c.airfields.find((a) => a.id === 'BIIS');
    if (biis && biis.x === -24_000 && biis.y === 230_000) {
      biis.x = -23_999;
      biis.y = 231_235;
    }
  }
  for (const af of c.airfields) {
    if (af.siegeHoursLeft === undefined) af.siegeHoursLeft = null;
    if (af.siegeAttackerFront === undefined) af.siegeAttackerFront = null;
    if (af.siegeAttackerFaction === undefined) af.siegeAttackerFaction = af.owner === 'contested' ? 'soviet' : null;
  }
  if (pack.isIceland) {
    const migCoords: Record<string, { oldX: number; oldY: number; x: number; y: number }> = {
      'nato-sam-bikf': { oldX: 5_800, oldY: 2_600, x: 4_500, y: -5_500 },
      'nato-sam-birk': { oldX: 38_400, oldY: 18_200, x: 38_900, y: 20_700 },
      'nato-sam-biar': { oldX: 213_200, oldY: 191_800, x: 209_964, y: 189_814 },
      'nato-sam-bihn': { oldX: 368_000, oldY: 42_000, x: 368_500, y: 50_500 },
      'amp-east-sa6': { oldX: 362_000, oldY: 58_000, x: 358_404, y: 52_334 },
    };
    for (const fm of c.formations) {
      const m = migCoords[fm.id];
      if (m && fm.x === m.oldX && fm.y === m.oldY) {
        fm.x = m.x;
        fm.y = m.y;
      }
    }
  }

  // Backfill ship speeds & per-ship embarked manifests on legacy saves
  const manifests = new Map(taskForcesOf(pack).flatMap((tf) => tf.ships.map((s) => [s.uid, s.embarkedUnits ?? []])));
  for (const tf of c.taskForces) {
    if (tf.speedKt === undefined) {
      tf.speedKt = tf.role === 'amphibious' ? 16 : 18;
    }
    if (tf.id === 'tf-deso') {
      for (const s of tf.ships) {
        if (!s.destroyed && s.embarkedUnits === undefined) {
          const base = manifests.get(s.uid) ?? [];
          s.embarkedUnits = base
            .filter((u) => u.wave > tf.offloadWaves)
            .map((u) => ({ ...u }));
          s.offloadedUnitsCount = base.filter((u) => u.wave <= tf.offloadWaves).length;
        }
      }
    }
  }

  // Saves from before supplies were counted.
  if (!c.supply && pack.war.enemySupply) {
    c.supply = createSupply(c);
    if (c.fronts.some((f) => f.id === seaFront(pack) && f.active)) { c.supply.ashoreLoads = 14; c.supply.truckPool = 8; }
    loadLandingStores(c);
    if (!pack.timedDeliveries) {
      const full = createWarStock();
      for (const k of Object.keys(full) as Array<keyof OrdnanceDepot>) c.ordnanceDepot[k] = Math.max(c.ordnanceDepot[k] ?? 0, full[k] ?? 0);
    }
  }
  if (!c.natoConvoys) {
    c.natoConvoys = createNatoConvoys(c);
    for (const v of c.natoConvoys) v.landed = c.natoReliefArrived && c.elapsedHours >= convoyEtaHour(c, v);
  }

  ensureWesternNatoSamDefenses(c);
  if (c.natoReliefArrived && !c.formations.some((f) => f.id.startsWith('nato-relief-'))) {
    spawnNatoReliefFormations(c);
  }
  for (const fm of c.formations) {
    if (fm.kind !== 'armour-column') continue;
    const front = c.fronts.find((fr) => fr.id === fm.frontId);
    if (!front) continue;
    if (fm.routeProgressPct === undefined) {
      fm.routeProgressPct = fm.faction === 'nato'
        ? (fm.x !== 0 || fm.y !== 0 ? routeProgressPctNear(front.route, fm.x, fm.y) : Math.min(99.5, Math.max(98.5, front.progressPct + 0.6)))
        : front.progressPct;
    }
  }
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  return c;
}

/**
 * Align a ground column's units strictly along a Route 1 polyline at `anchorPct`, spacing live units
 * `spacingM` apart trailing behind the lead in `direction` (+1 = west toward Reykjavík, -1 = east from Reykjavík).
 */
export function alignColumnAlongRoute(
  fm: GroundFormation,
  route: ReadonlyArray<{ name: string; x: number; y: number }>,
  anchorPct: number,
  direction: 1 | -1,
  spacingM = 46,
  order: ColumnOrder = 'push-on',
): void {
  const clampedPct = Math.max(0, Math.min(100, anchorPct));
  fm.routeProgressPct = clampedPct;
  const anchor = frontPosition({ id: fm.frontId, name: '', progressPct: clampedPct, route, natoStrength: 0, active: true });
  fm.x = anchor.x;
  fm.y = anchor.y;
  const totalM = Math.max(1000, routeLengthKm(route) * 1000);
  let liveIdx = 0;
  // A Soviet column is strung out in groups. Near its start it is still forming up.
  const march = direction === 1 ? marchOffsets(fm.units, order) : null;
  const longestM = march ? Math.max(1, ...march.values()) : 1;
  const squeeze = Math.min(1, ((clampedPct / 100) * totalM) / longestM);
  for (const u of fm.units) {
    if (u.destroyed) continue;
    const behindM = march ? (march.get(u.uid) ?? 0) * squeeze : liveIdx * spacingM;
    const unitPct = u.brokenDown?.atPct ?? Math.max(0, Math.min(100, clampedPct - direction * (behindM / totalM) * 100));
    const p = frontPosition({ id: fm.frontId, name: '', progressPct: unitPct, route, natoStrength: 0, active: true });
    u.dx = Math.round(p.x - anchor.x);
    u.dy = Math.round(p.y - anchor.y);
    const dir = routeAdvanceBearing(p.x, p.y, route, direction === -1);
    u.headingDeg = Math.round(((dir.headingRad * 180) / Math.PI + 360) % 360);
    liveIdx++;
  }
}

const QUEUE_SPACING_M = 24;
/** The most a column covers in three hours of daylight on a gravel road: 18 km/h. */
const DAY_MARCH_KM = 54;

/** Put the vehicles that wait at a dropped bridge at its bank instead of with the column that `alignColumnAlongRoute` strung out behind the front. */
export function placeUnitsHeldAtBridges(c: CampaignState): void {
  for (const front of c.fronts) {
    const queued = new Map<string, number>();
    for (const fm of c.formations) {
      if (fm.faction !== 'soviet' || fm.kind !== 'armour-column' || fm.frontId !== front.id) continue;
      for (const u of fm.units) {
        const x = u.destroyed ? null : heldCrossing(c, front.id, u);
        if (!x) continue;
        const n = queued.get(x.site.id) ?? 0;
        queued.set(x.site.id, n + 1);
        const totalM = Math.max(1000, routeLengthKm(front.route) * 1000);
        // Nose to tail and two abreast.
        const p = frontPosition({ ...front, progressPct: x.eastBankPct - ((Math.floor(n / 2) * QUEUE_SPACING_M) / totalM) * 100 });
        u.dx = Math.round(p.x - fm.x);
        u.dy = Math.round(p.y - fm.y);
        u.headingDeg = Math.round(((routeAdvanceBearing(p.x, p.y, front.route).headingRad * 180) / Math.PI + 360) % 360);
      }
    }
  }
}

/**
 * Check whether live NATO ground columns have physically closed to contact distance (<= 18 km)
 * with the Soviet spearhead along a Route 1 axis.
 */
export function isNatoInContactWithFront(
  c: CampaignState,
  front: GroundFront,
): { inContact: boolean; gapKm: number; natoPct: number | null; hasExplicitColumn: boolean } {
  const liveNatoCols = c.formations.filter(
    (f) => f.faction === 'nato' && f.kind === 'armour-column' && f.frontId === front.id && liveCount(f.units) > 0,
  );
  if (liveNatoCols.length === 0) {
    return {
      inContact: c.natoReliefArrived && front.natoStrength > 0,
      gapKm: 0,
      natoPct: null,
      hasExplicitColumn: false,
    };
  }
  let eastmostPct = 100;
  let foremost = liveNatoCols[0]!;
  for (const fm of liveNatoCols) {
    const p = fm.routeProgressPct ?? routeProgressPctNear(front.route, fm.x, fm.y);
    if (p < eastmostPct) { eastmostPct = p; foremost = fm; }
  }
  const totalKm = Math.max(120, routeLengthKm(front.route));
  const gapKm = (Math.abs(eastmostPct - front.progressPct) / 100) * totalKm;
  return {
    // A column that has broken away is out of the fight until it has its next position.
    inContact: gapKm <= 18 && !fallingBack(foremost),
    gapKm,
    natoPct: eastmostPct,
    hasExplicitColumn: true,
  };
}

/** What came ashore of a brigade's vehicles, with their place in the list: each transport carries two of every column's. */
function landedCargo(c: CampaignState, convoy: 1 | 2, specs: Array<[string, string]>): Array<[string, string, number]> {
  const all = specs.map(([typeId, name], i): [string, string, number] => [typeId, name, i]);
  const ships = c.natoConvoys?.find((v) => v.id === `nato-convoy-${convoy}`)?.ships.filter((s) => s.typeId === 'ship-nato-transport');
  return ships ? all.filter(([, , i]) => !ships[Math.floor(i / 2)]?.destroyed) : all;
}

/**
 * Spawn or align persistent Royal Marine / USMC relief columns departing Reykjavík Port east along Route 1
 * once NATO relief arrives (T+48h+). Strictly gated by `c.natoReliefArrived` (ADR-011).
 */
export function spawnNatoReliefFormations(c: CampaignState, reinforceWave = false): void {
  if (!c.natoReliefArrived) return;
  for (const front of c.fronts) {
    if (!front.active) continue;
    const def = frontDef(c, front.id);
    const id = `nato-relief-${front.id}`;
    const existing = c.formations.find((f) => f.id === id);

    const extras = landedCargo(c, 2, [
      ['lav-25', 'NATO 2nd Brigade LAV-25'],
      ['scorpion', 'NATO 2nd Brigade Scorpion'],
      ['m109', 'NATO 2nd Brigade M109 Howitzer'],
      ['m35-truck', 'NATO 2nd Brigade Ammo Truck'],
    ]);

    if (!existing) {
      const startPct = Math.min(99.5, Math.max(98.5, front.progressPct + 0.6));
      const specs: Array<[string, string]> = !def.bySea
        ? [
            ['scorpion', 'RM CVR(T) Scorpion #1'],
            ['scorpion', 'RM CVR(T) Scorpion #2'],
            ['lav-25', 'USMC LAV-25 Recon #1'],
            ['lav-25', 'USMC LAV-25 Recon #2'],
            ['m113', 'USMC M901 TOW ATGM Carrier'],
            ['m109', 'NATO M109A2 155mm SP Howitzer'],
            ['m163-vads', 'NATO M163 VADS 20mm SPAAG'],
            ['m35-truck', 'Marine Resupply Truck'],
          ]
        : [
            ['lav-25', 'USMC LAV-25 Assault #1'],
            ['lav-25', 'USMC LAV-25 Assault #2'],
            ['scorpion', 'RM CVR(T) Scorpion #1'],
            ['scorpion', 'RM CVR(T) Scorpion #2'],
            ['m113', 'USMC M901 TOW ATGM Carrier'],
            ['m109', 'NATO M109A2 155mm SP Howitzer'],
            ['m163-vads', 'NATO M163 VADS 20mm SPAAG'],
            ['m35-truck', 'Marine Resupply Truck'],
          ];
      const units = landedCargo(c, 1, specs).map(([typeId, hullName, i]) => ({ uid: `${id}-${i + 1}`, typeId, hullName, dx: 0, dy: 0, headingDeg: 90, destroyed: false }));
      // Vehicles of the second convoy that is already in, or the only ones to come if the first was lost.
      if (c.natoConvoys?.some((v) => v.id === 'nato-convoy-2' && v.landed)) {
        units.push(...extras.map(([typeId, hullName, k]) => ({ uid: `${id}-w2-${k + 1}`, typeId, hullName, dx: 0, dy: 0, headingDeg: 90, destroyed: false })));
      }
      if (units.length === 0) continue;
      const fm: GroundFormation = {
        id,
        name: def.reliefName,
        faction: 'nato',
        kind: 'armour-column',
        frontId: front.id,
        x: 0,
        y: 0,
        routeProgressPct: startPct,
        units,
      };
      alignColumnAlongRoute(fm, front.route, startPct, -1, 46);
      c.formations.push(fm);
    } else {
      const curPct = Math.max(
        front.progressPct + 0.3,
        Math.min(99.5, existing.routeProgressPct ?? routeProgressPctNear(front.route, existing.x, existing.y)),
      );
      if (reinforceWave && extras.length > 0) {
        if (curPct >= 93) {
          for (const [typeId, hullName, k] of extras) {
            const uid = `${id}-w2-${k + 1}`;
            if (!existing.units.some((u) => u.uid === uid)) {
              existing.units.push({ uid, typeId, hullName, dx: 0, dy: 0, headingDeg: 90, destroyed: false });
            }
          }
        } else {
          const w2Id = `nato-relief-w2-${front.id}`;
          const existingW2 = c.formations.find((f) => f.id === w2Id);
          if (!existingW2) {
            const w2Start = Math.min(99.5, Math.max(98.5, front.progressPct + 0.8));
            const w2Fm: GroundFormation = {
              id: w2Id,
              name: def.secondName,
              faction: 'nato',
              kind: 'armour-column',
              frontId: front.id,
              x: 0,
              y: 0,
              routeProgressPct: w2Start,
              units: extras.map(([typeId, hullName, k]) => ({
                uid: `${id}-w2-${k + 1}`,
                typeId,
                hullName,
                dx: 0,
                dy: 0,
                headingDeg: 90,
                destroyed: false,
              })),
            };
            alignColumnAlongRoute(w2Fm, front.route, w2Start, -1, 46);
            c.formations.push(w2Fm);
          }
        }
      }
      alignColumnAlongRoute(existing, front.route, curPct, -1, 46);
    }

    const w2 = c.formations.find((f) => f.id === `nato-relief-w2-${front.id}`);
    if (w2 && liveCount(w2.units) > 0) {
      const w2Pct = Math.max(front.progressPct + 0.4, Math.min(99.5, w2.routeProgressPct ?? 98.5));
      alignColumnAlongRoute(w2, front.route, w2Pct, -1, 46);
    }
  }
}

/**
 * Keep a truck convoy on the road between the beachhead and each advancing column. Trucks come out of those that ships have landed:
 * a convoy short of trucks gets one more each turn, a convoy wiped out is replaced after 6 hours, and with none left there is no convoy.
 */
export function ensureSovietSupplyConvoys(c: CampaignState): void {
  const pack = theaterPackById(c.packId);
  if (!pack.war.enemySupply) return; // nothing to bring, and nothing to burn
  const escort = pack.forces.truckEscort;
  for (const front of supplyOrder(c)) {
    if (!front.active || front.progressPct < 8) continue;
    const id = `sov-supply-${front.id}`;
    const liveSpearhead = c.formations
      .filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === front.id)
      .reduce((acc, f) => acc + liveCount(f.units), 0);
    const existing = c.formations.find((f) => f.id === id);

    if (liveSpearhead <= 0) {
      // Nobody left to supply: the trucks turn back and leave the road. They go to the other column as it needs them.
      if (existing && c.supply && pack.isIceland) c.supply.truckPool += liveTrucks(c, front.id);
      if (existing) c.formations.splice(c.formations.indexOf(existing), 1);
      continue;
    }

    const supPct = Math.max(3, Math.round(front.progressPct * 0.45));
    const anchor = frontPosition({ ...front, progressPct: supPct });
    const buildUnits = (tag: string, trucks: number): PersistentUnit[] => {
      if (trucks === 0) return [];
      const specs: Array<[string, string]> = [
        ['ural-4320', `Supply Truck (${front.id.toUpperCase()} Log-1)`],
        ['kamaz-fuel', `KamAZ Fuel Tanker (${front.id.toUpperCase()} POL-1)`],
        ['ural-4320', `Ammunition Truck (${front.id.toUpperCase()} Log-2)`],
        ['kamaz-fuel', `KamAZ Fuel Tanker (${front.id.toUpperCase()} POL-2)`],
        [escort, `Convoy Escort ${escort.toUpperCase()} (${front.id.toUpperCase()})`],
      ];
      return specs.filter((_, i) => i >= TRUCKS_PER_CONVOY || i < trucks).map(([typeId, hullName], idx) => {
        const p = frontPosition({ ...front, progressPct: Math.max(1.5, supPct - idx * 0.14) });
        const dir = routeAdvanceBearing(p.x, p.y, front.route);
        return {
          uid: `${id}${tag}-${idx + 1}`,
          typeId,
          hullName,
          dx: Math.round(p.x - anchor.x),
          dy: Math.round(p.y - anchor.y),
          headingDeg: Math.round(((dir.headingRad * 180) / Math.PI + 360) % 360),
          destroyed: false,
        };
      });
    };

    if (!existing) {
      const trucks = drawTrucks(c, TRUCKS_PER_CONVOY);
      if (trucks === 0) continue;
      const def = frontDef(c, front.id);
      c.formations.push({
        id,
        name: `Soviet ${def.road} ${def.long} Logistics Shuttle (${def.base} → Front)`,
        faction: 'soviet',
        kind: 'logistics',
        frontId: front.id,
        x: anchor.x,
        y: anchor.y,
        reconstituteAtHour: null,
        units: buildUnits('', trucks),
      });
    } else if (liveCount(existing.units) > 0) {
      existing.x = anchor.x;
      existing.y = anchor.y;
      existing.reconstituteAtHour = null;
      const lost = existing.units.findIndex((u) => u.destroyed && isSupplyTruck(u));
      if (lost >= 0 && liveTrucks(c, front.id) < TRUCKS_PER_CONVOY && drawTrucks(c, 1) === 1) {
        const old = existing.units[lost]!;
        existing.units[lost] = { ...old, uid: `${id}-r${c.turn}`, destroyed: false, damage: 0 };
      }
      let liveIdx = 0;
      for (const u of existing.units) {
        if (u.destroyed) continue;
        const p = frontPosition({ ...front, progressPct: Math.max(1.5, supPct - liveIdx * 0.14) });
        u.dx = Math.round(p.x - anchor.x);
        u.dy = Math.round(p.y - anchor.y);
        const dir = routeAdvanceBearing(p.x, p.y, front.route);
        u.headingDeg = Math.round(((dir.headingRad * 180) / Math.PI + 360) % 360);
        liveIdx++;
      }
    } else {
      if (existing.reconstituteAtHour == null) {
        existing.reconstituteAtHour = c.elapsedHours + 6;
      } else if (c.elapsedHours >= existing.reconstituteAtHour) {
        const trucks = drawTrucks(c, TRUCKS_PER_CONVOY);
        if (trucks === 0) continue;
        existing.x = anchor.x;
        existing.y = anchor.y;
        existing.reconstituteAtHour = null;
        existing.units = buildUnits(`-t${c.turn}`, trucks);
      }
    }
  }
}

/** Flat map of live Soviet airframe counts by aircraft type id (passed to aiTraffic.ts). */
export function sovietAirLiveCounts(c: CampaignState): Record<string, number> {
  ensureCampaignAccounting(c);
  const out: Record<string, number> = {};
  for (const [id, entry] of Object.entries(c.sovietAir)) {
    out[id] = entry?.available ?? 0;
  }
  return out;
}

/** Compute live NATO Air Superiority (0..100%) from surviving Soviet air/SAM threats across sea & land. */
export function computeNatoAirSuperiorityPct(c: CampaignState): number {
  const pack = theaterPackById(c.packId);
  let threat = 0;
  // Carrier Kiev embarked air threat
  if (isKievAlive(c) && (c.sovietAir?.['yak-38']?.available ?? 1) > 0) threat += 18;
  // Anchored KUG naval SAM umbrella (Kirov S-300F, Marshal Ustinov SA-N-6, Sovremenny/Kashin escorts)
  const kug = c.taskForces.find((tf) => tf.id === 'tf-kug');
  if (kug) {
    for (const s of kug.ships) {
      if (s.destroyed || s.burning || s.withdrawing) continue;
      if (s.typeId === 'ship-kirov') threat += 14;
      else if (s.typeId === 'ship-slava') threat += 10;
      else threat += 2;
    }
  }
  // Land SAM batteries (scaled per surviving radar/TELAR)
  for (const fm of c.formations) {
    if (fm.faction === 'soviet' && fm.kind === 'sam-battery') {
      const liveSams = liveCount(fm.units);
      threat += Math.min(7, liveSams * 1.2);
    }
  }
  // Operational Soviet airheads staging tactical fighters
  for (const af of c.airfields) {
    if (af.owner !== 'soviet' || !af.operational) continue;
    if (af.airheadStage === 'fighter-ops') threat += pack.isIceland && af.id === pack.siegeBase ? 20 : 16;
    else if (af.airheadStage === 'supplying') threat += 8;
    else if (af.airheadStage === 'seized') threat += 3;
  }
  // Surviving Kola Backfires & A-50 Mainstay AEW radar planes
  const backfires = c.sovietAir?.['tu-22m3']?.available ?? 4;
  threat += Math.min(5, Math.ceil(backfires * 0.6));
  const a50KilledBonus = (c.sovietAir?.['a-50']?.lost ?? 0) * 4;
  // Friendly Keflavík squadron readiness factor
  const sqRatio = c.squadron ? c.squadron.airframesAvailable / Math.max(1, c.squadron.airframesMax) : 1;
  const sqPenalty = Math.round((1 - sqRatio) * 14);
  return Math.max(10, Math.min(98, Math.round(96 - threat - sqPenalty + a50KilledBonus)));
}

/** Add forward-ferried Soviet tactical aircraft to the persistent inventory when an airhead stages up. */
export function stageAirheadAircraft(c: CampaignState, airfieldId: string, tier: 'supplying' | 'fighter-ops'): void {
  if (!c.sovietAir) return;
  const pack = theaterPackById(c.packId);
  const vtaLive = c.sovietAir['il-76md'].available + c.sovietAir['an-22'].available + c.sovietAir['an-12'].available;
  const vtaScale = vtaLive >= 8 ? 1 : vtaLive >= 4 ? 0.75 : 0.5;
  const tempoScale = campaignTempoById(c.campaignTempo).sovietAirheadCountScale;
  const { supplying, fighterOps, siege, limits } = pack.airheadAir;
  const add = (id: SovietAirTypeId, n: number) => {
    const e = c.sovietAir[id];
    if (!e) return;
    const qty = Math.min(Math.max(1, Math.round(n * vtaScale * tempoScale)), (limits[id] ?? Infinity) - e.committed);
    if (qty <= 0) return;
    e.committed += qty;
    e.available += qty;
    e.base = `${airfieldId} Soviet Airhead`;
  };
  for (const [id, n] of tier === 'supplying' ? supplying : fighterOps) add(id, n);
  if (tier === 'fighter-ops' && airfieldId === pack.siegeBase) for (const [id, n] of siege) add(id, n);
}

/** Campaign hour at which an airfield that starts its supply stage now can take fighters. */
export function fighterStageHour(c: CampaignState, af: AirfieldStatus): number {
  return Math.max(c.elapsedHours + Math.max(3, Math.round(6 * campaignTempoById(c.campaignTempo).sovietClockScale)), af.fightersDueHour ?? 0);
}

/** Permanently deduct shot-down or ground-destroyed Soviet aircraft from the campaign OOB. */
export function deductSovietAircraft(c: CampaignState, id: string, count = 1): number {
  if (!c.sovietAir) return 0;
  const entry = c.sovietAir[id as SovietAirTypeId];
  if (!entry || entry.available <= 0) return 0;
  const actual = Math.min(entry.available, count);
  entry.available -= actual;
  entry.lost += actual;
  return actual;
}

/** Summarize upcoming clock-driven theater milestones for the Command Screen and Briefing Room. */
export function upcomingMilestones(c: CampaignState): string[] {
  ensureCampaignAccounting(c);
  const pack = theaterPackById(c.packId);
  const out: string[] = [];
  if (!c.hostilitiesOpen) {
    out.push(pack.words.peacetimeMilestone);
    return out;
  }
  for (const af of c.airfields) {
    if (af.owner === 'contested' && af.siegeHoursLeft !== undefined && af.siegeHoursLeft !== null) {
      if (af.siegeAttackerFaction === 'nato') {
        out.push(`NATO LIBERATION SIEGE AT ${af.id} — Marines assaulting Soviet garrison (~${Math.max(1, af.siegeHoursLeft)}h).`);
      } else {
        out.push(`${af.id} UNDER SIEGE — NATO garrison delaying Soviet advance (~${Math.max(1, af.siegeHoursLeft)}h).`);
      }
      continue;
    }
    if (af.owner !== 'soviet') continue;
    if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null) {
      const rem = Math.max(1, af.repairCompleteHour - c.elapsedHours);
      out.push(`${af.id} runway cratered — Soviet engineer repair est. in ~${rem}h.`);
    } else if (af.airheadStage === 'seized' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} VTA supply staging — ${pack.airheadAir.supplyingText} arrival est. in ~${rem}h (crater strip to block!).`);
    } else if (af.airheadStage === 'supplying' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} fighter ferry staging — ${pack.airheadAir.fighterText} full CAP est. in ~${rem}h!`);
    }
  }
  const deso = c.taskForces.find((t) => t.id === 'tf-deso');
  if (deso && deso.nextOffloadHour !== null) {
    const lstLeft = deso.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
    if (lstLeft > 0) {
      const rem = Math.max(1, deso.nextOffloadHour - c.elapsedHours);
      out.push(`${pack.words.landingUnit} (${lstLeft} landing vessels) — next beach offload wave in ~${rem}h.`);
    }
  }
  const relief = reliefHour(c);
  if (!pack.war.relief) {
    const allies = pack.war.alliesFromHour;
    if (!c.natoReliefArrived && allies !== null) out.push(`Allied fighters join in ~${Math.max(1, Math.round(allies - c.elapsedHours))}h.`);
  } else if (relief === null) {
    out.push('NATO Ground Forces: NONE — every relief transport has been sunk. Only air power is left.');
  } else if (!c.natoReliefArrived && c.status === 'active') {
    const rem = Math.max(3, Math.round(relief - c.elapsedHours));
    const delta = relief - 48;
    const deltaNote = delta < 0 ? ` (${Math.abs(delta)}h AHEAD of schedule thanks to your strikes!)` : delta > 0 ? ` (+${delta}h DELAYED by enemy air/SAM threat)` : '';
    out.push(`NATO Ground Forces: NONE (Air Power Only) — Relief ETA ~${rem}h (T+${relief}h)${deltaNote}.`);
  }
  out.push(...supplyReport(c).map((l) => `${l.text}.`));
  if (pack.timedDeliveries && c.squadron.airframesAvailable < c.squadron.airframesMax) {
    const rem = Math.max(1, c.squadron.nextReplacementHour - c.elapsedHours);
    out.push(`RAF UK Ferry Replacement (+1 TSR-2) ETA ~${rem}h.`);
  }
  return out;
}

/**
 * Day 1, turn 1 of any campaign, out of its file. The state of the last campaign, given to one that carries on from it, brings its crews along.
 */
export function newCampaignForPack(
  packId: TheaterPackId,
  opts?: {
    difficulty?: DifficultyId;
    seed?: number;
    tempo?: CampaignTempoId;
    prevCampaign?: CampaignState | null;
  },
): CampaignState {
  const pack = theaterPackById(packId);
  const clk = formatCampaignClock(0, pack.solarLonDeg, pack.start);
  const tp = campaignTempoById(opts?.tempo ?? 'standard');
  const c = withSupply({
    version: 4,
    // The first campaign of the game goes without a name in its saves, as it did when it was the only one.
    ...(pack.id === DEFAULT_CAMPAIGN_ID ? {} : { packId: pack.id }),
    seed: opts?.seed ?? 1986,
    difficulty: opts?.difficulty ?? 'normal',
    campaignTempo: tp.id,
    turn: 1,
    day: clk.day,
    elapsedHours: 0,
    phase: 1,
    hostilitiesOpen: false,
    ...(pack.forces.sovietsReactToTsr2 ? { sovietsKnowTsr2: false } : {}),
    territorialWatersBreached: false,
    timeOfDay: clk.timeOfDay,
    weather: 'fair',
    status: 'active',
    evacuationFlown: false,
    consecutiveFailures: 0,
    lastLuckNote: null,
    natoReliefArrived: false,
    natoReliefEtaHour: tp.natoReliefBaseHour,
    natoAirSuperiorityPct: pack.forces.airSuperiorityPct,
    sovietAir: sovietAirOf(pack),
    natoAir: natoAirOf(pack),
    ordnanceDepot: openingStock({ packId: pack.id, campaignTempo: tp.id }),
    squadron: {
      name: pack.squadronName,
      homeBase: pack.homeBase,
      airframesAvailable: pack.airframes ?? (pack.timedDeliveries ? tp.startingAirframes : 16),
      airframesMax: pack.airframes ?? 16,
      airframesLost: 0,
      nextReplacementHour: 12,
      sortieTempo: 'routine',
      roster: rosterAfter(pack, opts?.prevCampaign),
      maintenanceQueue: [],
      fatiguePct: 0,
      consecutiveSorties: 0,
    },
    airfields: airfieldsOf(pack),
    taskForces: taskForcesOf(pack),
    fronts: pack.fronts.map((f) => ({ id: f.id, name: f.title, progressPct: 0, route: f.route, natoStrength: 0, active: false })),
    formations: natoSamsOf(pack),
    score: { sortiesFlown: 0, shipsSunk: 0, samsDestroyed: 0, airfieldsDisabled: 0, vehiclesDestroyed: 0, reconMissions: 0, airKills: 0 },
    history: [`${clk.dateLabel} ${clk.zuluTime} — ${pack.words.opening}`],
    lastDebrief: null,
  });
  if (pack.war.given) {
    // A campaign that goes from flight to flight starts at the first briefing.
    const first = pack.war.jumpToFlights ? Math.min(...pack.war.flights.filter((f) => !f.when).map((f) => f.fromHour ?? 0)) : 0;
    if (first > 0 && Number.isFinite(first)) {
      c.elapsedHours = first;
      const at = formatCampaignClockForState(c);
      Object.assign(c, { day: at.day, timeOfDay: at.timeOfDay, history: [`${at.dateLabel} ${at.zuluTime} — ${pack.words.opening}`] });
    }
    setUpWar(c);
    if (pack.war.startsAtHour <= 0) {
      c.turn = watchNumber(c.elapsedHours, 0);
      openHostilities(c, { events: [], impacts: [] });
    }
  }
  return c;
}

/** Day 1, turn 1 of the campaign that the game starts with. */
export const newCampaign = (difficulty: DifficultyId = 'normal', seed = 1986, tempo: CampaignTempoId = 'standard'): CampaignState =>
  newCampaignForPack(DEFAULT_CAMPAIGN_ID, { difficulty, seed, tempo });

export { createInitialPilotRoster } from './startForces';

export function liveCount(units: ReadonlyArray<PersistentUnit>): number {
  return units.filter((u) => !u.destroyed).length;
}

export interface FrontAdvanceRate {
  spearheadUnits: number;
  pushPct: number;
  /** The same, not rounded to whole percents: a five-minute step is a small part of it. */
  pushExactPct: number;
  marchKmPerTurn: number;
  /** NATO eastbound counter-offensive advance rate (% of Route 1 per 3h turn) once relief dominates contact. */
  counterPushPct: number;
  counterPushExactPct: number;
  /** NATO eastbound counter-offensive km per 3h turn. */
  counterMarchKmPerTurn: number;
  hasFuelTruck: boolean;
  artilleryCount: number;
  hasForwardCas: boolean;
  hasCarrierCas: boolean;
  factors: string[];
  modifiers: string[];
}

/**
 * Compute how fast a Soviet ground front advances (or gets pushed back east by NATO relief) per 3-hour surge turn
 * using live spearhead units, real road length, air cover, fuel logistics, naval gunfire support, airfield sieges,
 * CampaignTempo multipliers, and NATO blocking strength.
 * Shared single source of truth between turnResolver.ts and forecast.ts.
 */
export function computeFrontAdvanceRate(
  c: CampaignState,
  front: GroundFront,
  frontKillsThisTurn = 0,
  /** Part of the daytime pace the light allows; by default that of the coming three hours. */
  pace = sovietPace(c, c.elapsedHours),
): FrontAdvanceRate {
  const diff = difficultyById(c.difficulty);
  const tp = campaignTempoById(c.campaignTempo);
  const fighterAirhead = activeSovietFighterAirhead(c);
  const operationalAirhead = activeSovietAirhead(c);
  const kievAlive = isKievAlive(c);
  const murmanskAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-sverdlov' && !s.destroyed && !s.burning && !s.withdrawing));
  const hasForwardCas = Boolean(fighterAirhead) && ((c.sovietAir?.['su-25']?.available ?? 0) + (c.sovietAir?.['mi-24v']?.available ?? 0) > 0);
  const hasCarrierCas = kievAlive && (c.sovietAir?.['yak-38']?.available ?? 0) > 0;

  const columns = c.formations.filter((f) => f.faction === 'soviet' && f.frontId === front.id && f.kind === 'armour-column');
  const allUnits = columns.reduce((acc, f) => acc + f.units.filter((u) => !u.destroyed && !u.brokenDown).length, 0);
  const brokenDown = columns.reduce((acc, f) => acc + f.units.filter((u) => !u.destroyed && u.brokenDown).length, 0);
  // What waits at a dropped bridge neither fights nor drives on. If that is everything, the whole spearhead stands there.
  const waitingAt = columns.flatMap((f) => f.units.filter((u) => !u.destroyed && !u.brokenDown).map((u) => heldCrossing(c, front.id, u)).filter((x) => x !== null));
  const bridgeStopsAll = waitingAt.length > 0 && waitingAt.length === allUnits;
  const spearheadUnits = bridgeStopsAll ? allUnits : allUnits - waitingAt.length;
  const natoCols = c.formations.filter((f) => f.faction === 'nato' && f.frontId === front.id && f.kind === 'armour-column');
  const natoLiveUnits = natoCols.reduce((acc, f) => acc + liveCount(f.units), 0);
  const natoTrucks = natoCols.flatMap((f) => f.units.filter((u) => u.typeId === 'm35-truck'));
  const natoTrucksLost = natoTrucks.length > 0 && natoTrucks.every((u) => u.destroyed);
  const totalKm = Math.max(120, routeLengthKm(front.route));
  const natoBesieged = c.airfields.find(
    (af) => af.owner === 'contested' && af.siegeAttackerFront === front.id && af.siegeAttackerFaction === 'nato' && (af.siegeHoursLeft ?? 0) > 0,
  );

  if (!front.active || spearheadUnits === 0) {
    const canAdvanceEast = front.active && c.natoReliefArrived && front.natoStrength > 0 && natoLiveUnits > 0 && !natoBesieged && !natoTrucksLost && front.progressPct > 0;
    const counterKm = canAdvanceEast ? 42 : 0;
    const counterPct = canAdvanceEast ? Math.max(1, Math.round((42 / totalKm) * 100)) : 0;
    const mods: string[] = [];
    if (natoBesieged) mods.push(`NATO assaulting ${natoBesieged.id} (${natoBesieged.siegeHoursLeft}h siege)`);
    else if (canAdvanceEast) mods.push(`NATO Counter-Offensive (+${counterKm} km E)`);
    else if (spearheadUnits === 0 && front.active) mods.push(natoTrucksLost ? 'NATO column has lost its trucks' : 'Spearhead shattered');
    return {
      spearheadUnits,
      pushPct: 0,
      pushExactPct: 0,
      marchKmPerTurn: 0,
      counterPushPct: counterPct,
      counterPushExactPct: canAdvanceEast ? (42 / totalKm) * 100 : 0,
      counterMarchKmPerTurn: counterKm,
      hasFuelTruck: false,
      artilleryCount: 0,
      hasForwardCas,
      hasCarrierCas,
      factors: natoBesieged ? ['nato-liberation-siege'] : [],
      modifiers: mods,
    };
  }

  const atFront = (u: PersistentUnit): boolean => !u.destroyed && !u.brokenDown && (bridgeStopsAll || !heldCrossing(c, front.id, u));
  const besieged = c.airfields.find(
    (af) => af.owner === 'contested' && af.siegeAttackerFront === front.id && (af.siegeAttackerFaction ?? 'soviet') === 'soviet' && (af.siegeHoursLeft ?? 0) > 0,
  );
  const hasFuelTruck = columns.some((f) => f.units.some((u) => atFront(u) && u.typeId === 'kamaz-fuel'));
  const artilleryCount = columns.reduce((acc, f) => acc + f.units.filter((u) => atFront(u) && (u.typeId === 'bm-21' || u.typeId === 'spg-2s3' || u.typeId === 'spg-2s1')).length, 0);
  const supplyConvoy = c.formations.find((f) => f.faction === 'soviet' && f.kind === 'logistics' && f.frontId === front.id);
  const supplyInterdicted = Boolean(
    supplyConvoy
    && front.progressPct >= 8
    && (supplyRoadCut(c, front) || !supplyConvoy.units.some((u) => !u.destroyed && isSupplyTruck(u))),
  );
  const loads = columnLoads(c, front.id);
  if (besieged) {
    return {
      spearheadUnits,
      pushPct: 0,
      pushExactPct: 0,
      marchKmPerTurn: 0,
      counterPushPct: 0,
      counterPushExactPct: 0,
      counterMarchKmPerTurn: 0,
      hasFuelTruck,
      artilleryCount,
      hasForwardCas,
      hasCarrierCas,
      factors: ['airfield-siege'],
      modifiers: [`Pinned fighting at ${besieged.id} (${besieged.siegeHoursLeft}h siege)`],
    };
  }

  if (bridgeStopsAll) {
    const x = waitingAt[0]!;
    return {
      spearheadUnits,
      pushPct: 0,
      pushExactPct: 0,
      marchKmPerTurn: 0,
      counterPushPct: 0,
      counterPushExactPct: 0,
      counterMarchKmPerTurn: 0,
      hasFuelTruck,
      artilleryCount,
      hasForwardCas,
      hasCarrierCas,
      factors: ['bridge-down'],
      modifiers: [`Held at the ${x.site.river} bridge (${Math.ceil(c.bridges![x.site.id]!.workLeftH)}h of engineer work)`],
    };
  }

  const airMod = hasForwardCas ? 1.22 : hasCarrierCas ? 1.05 : operationalAirhead ? 0.88 : 0.74;
  const fuelMod = hasFuelTruck ? 1.0 : 0.75;
  // A column down to its last stores drives slowly; an empty one stands still (below).
  const supplyMod = loads < 1 ? 0.6 : 1.0;
  const navalMod = frontDef(c, front.id).bySea
    ? (murmanskAlive ? 1.08 : 0.90)
    : 1.0;
  const shockMod = frontKillsThisTurn >= 2 ? 0.72 : frontKillsThisTurn === 1 ? 0.88 : 1.0;
  const contact = isNatoInContactWithFront(c, front);
  const effectiveNatoBlock = contact.inContact ? front.natoStrength : 0;
  const sovCombatScore = spearheadUnits * 2.2 * diff.lethalityScale * tp.sovietAdvanceScale * airMod * fuelMod * supplyMod * navalMod * shockMod;
  const road = roadPace(c, front.id, front.progressPct);
  // The column does not wait for what has broken down.
  const marchScore = sovCombatScore * ((spearheadUnits + brokenDown) / spearheadUnits);
  const rawKm = Math.min(DAY_MARCH_KM, marchScore - effectiveNatoBlock * 0.35) * pace * road;

  let counterPushPct = 0;
  let counterMarchKmPerTurn = 0;
  let pushPct = Math.max(
    effectiveNatoBlock >= 35 && rawKm <= 2 ? 0 : 1,
    Math.round((Math.max(0, rawKm) / totalKm) * 100),
  );
  let pushExactPct = Math.max(effectiveNatoBlock >= 35 && rawKm <= 2 ? 0 : 1, (Math.max(0, rawKm) / totalKm) * 100);
  let counterPushExactPct = 0;
  let marchKmPerTurn = Math.max(0, Math.round(rawKm));
  const { holds } = frontDef(c, front.id);
  if (loads <= 0 || holds) { pushPct = 0; pushExactPct = 0; marchKmPerTurn = 0; }

  // Without its own trucks the NATO column holds, but cannot follow up.
  if (contact.inContact && c.natoReliefArrived && front.natoStrength >= 20 && natoLiveUnits > 0 && !natoBesieged && !natoTrucksLost) {
    const airSupFactor = c.natoAirSuperiorityPct >= 55 ? 1.20 : 0.95;
    const natoScore = natoLiveUnits * 2.2 * diff.alliedSkill * airSupFactor + front.natoStrength * 0.35;
    if (natoScore >= sovCombatScore * 1.35 && (spearheadUnits <= 5 || natoLiveUnits > spearheadUnits)) {
      const rawCounterKm = Math.min(34, (natoScore - sovCombatScore) * 1.15);
      counterMarchKmPerTurn = Math.max(6, Math.round(rawCounterKm));
      counterPushPct = Math.max(2, Math.min(8, Math.round((rawCounterKm / totalKm) * 100)));
      counterPushExactPct = Math.max(2, Math.min(8, (rawCounterKm / totalKm) * 100));
      pushPct = 0;
      pushExactPct = 0;
      marchKmPerTurn = 0;
    }
  }

  const factors: string[] = [];
  if (!hasFuelTruck) factors.push('fuel-starved');
  if (loads <= 0) factors.push('out-of-fuel');
  if (supplyInterdicted) factors.push('supply-interdicted');
  if (!hasForwardCas && !hasCarrierCas) factors.push('no air cover');
  if (frontKillsThisTurn >= 2) factors.push('interdiction-disrupted');
  if (counterPushPct > 0) factors.push('nato-counter-offensive');

  const modifiers: string[] = [];
  if (waitingAt.length > 0) modifiers.push(`${waitingAt.length} units held at the ${waitingAt[0]!.site.river} bridge`);
  if (counterPushPct > 0) modifiers.push(`NATO Counter-Offensive (+${counterMarchKmPerTurn} km E)`);
  if (hasForwardCas) modifiers.push('Forward CAS (+22%)');
  else if (hasCarrierCas) modifiers.push('Kiev Yak-38 CAS (+5%)');
  else modifiers.push(operationalAirhead ? 'No CAS (-12%)' : 'Airheads cratered (-26%)');
  const roadNote = roadWords(road);
  if (roadNote) modifiers.push(roadNote);
  if (brokenDown > 0) modifiers.push(`${brokenDown} broken down by the road`);
  if (pace < 0.99) modifiers.push(`Dark: crawling with lights on (-${Math.round((1 - pace) * 100)}%)`);
  if (!hasFuelTruck) modifiers.push('Fuel-starved (-25%)');
  if (front.delayPct) modifiers.push('Held up on the road');
  if (holds) modifiers.push('Dug in: not advancing');
  if (loads <= 0) modifiers.push('Out of fuel: stopped');
  else if (loads < 1) modifiers.push('Short of fuel (-40%)');
  if (supplyInterdicted) modifiers.push('No trucks getting through');
  if (natoTrucksLost) modifiers.push('NATO column has lost its trucks');
  const order = sovietOrder(c, front, contact.inContact && front.natoStrength > 0);
  if (loads > 0 && order !== 'push-on') modifiers.push(order === 'close-up' ? 'Closed up to attack' : 'Opened out against air attack');
  if (frontDef(c, front.id).bySea) {
    if (murmanskAlive) modifiers.push('Murmansk NGS (+8%)');
    else modifiers.push('No NGS (-10%)');
  }
  if (contact.inContact && front.natoStrength > 0) modifiers.push(`NATO Marines ${front.natoStrength}%`);
  else if (c.natoReliefArrived && contact.natoPct !== null && front.natoStrength > 0) {
    const line = c.formations.find((f) => f.id === `nato-relief-${front.id}`)?.riverLine;
    const doing = !line ? 'marching east' : line.reached ? 'holding a river' : 'falling back to the next river';
    modifiers.push(`NATO Marines ${doing} (~${Math.round(contact.gapKm)} km W)`);
  }

  return {
    spearheadUnits,
    pushPct,
    pushExactPct,
    marchKmPerTurn,
    counterPushPct,
    counterPushExactPct,
    counterMarchKmPerTurn,
    hasFuelTruck,
    artilleryCount,
    hasForwardCas,
    hasCarrierCas,
    factors,
    modifiers,
  };
}

/** Spawn or repair destructible Soviet forward airhead infrastructure on a captured Icelandic airfield. */
export function spawnCapturedAirfieldFacilities(
  c: CampaignState,
  af: AirfieldStatus,
  frontId: string,
  stage: AirheadStage = 'seized',
): void {
  const fmId = `airhead-${af.id.toLowerCase()}`;
  const tp = campaignTempoById(c.campaignTempo);
  af.owner = 'soviet';
  af.operational = true;
  af.airheadStage = stage;
  af.repairCompleteHour = null;
  af.siegeHoursLeft = null;
  af.siegeAttackerFront = null;
  af.siegeAttackerFaction = null;
  const pack = theaterPackById(c.packId);
  const { fightersAfterH } = pack.airheadAir;
  if (fightersAfterH > 0) af.fightersDueHour ??= c.elapsedHours + Math.round(fightersAfterH * tp.sovietClockScale);
  af.stageNextHour = stage === 'seized'
    ? c.elapsedHours + Math.max(2, Math.round(3 * tp.sovietClockScale))
    : stage === 'supplying' ? fighterStageHour(c, af) : null;

  const existing = c.formations.find((f) => f.id === fmId);
  const aaa = af.id === pack.airheadBase ? pack.forces.paratroops.airfieldGun : 'zsu-23-4';
  const freshUnits: PersistentUnit[] = [
    { uid: `${fmId}-rwy`, typeId: 'runway', hullName: `${af.id} Main Runway`, dx: 0, dy: 0, headingDeg: 35, destroyed: false },
    { uid: `${fmId}-pol`, typeId: 'fuel-tank', hullName: `${af.id} Jet Fuel Depot`, dx: 240, dy: 140, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-farp`, typeId: 'farp-pad', hullName: `${af.id} Fighter Revetment & Arming Pad`, dx: -180, dy: 120, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-ammo`, typeId: 'ammo-dump', hullName: `${af.id} Airhead Munitions Revetment`, dx: 310, dy: -160, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-zsu`, typeId: aaa, hullName: `${af.id} Runway AAA`, dx: -140, dy: -190, headingDeg: 270, destroyed: false },
  ];
  if (existing) {
    // Repaired airfield: patch runway & restore fuel/FARP infrastructure
    for (const u of existing.units) {
      if (u.typeId === 'runway' || u.typeId === 'fuel-tank' || u.typeId === 'farp-pad') u.destroyed = false;
    }
    return;
  }
  c.formations.push({
    id: fmId,
    name: `Soviet Forward Airhead — ${af.name} (${af.id})`,
    faction: 'soviet',
    kind: 'airfield',
    frontId,
    airfieldId: af.id,
    x: af.x,
    y: af.y,
    units: freshUnits,
  });
}

/** Spawn Soviet 76th Guards VDV airhead & vanguard on airhead base (BIEG / ENRY) — triggers scenario HOT! */
export function spawnVdvAirhead(c: CampaignState, stage: AirheadStage = 'seized'): void {
  const pack = theaterPackById(c.packId);
  if (c.formations.some((f) => f.id === 'vdv-bieg-sam')) return;
  const ah = c.airfields.find((a) => a.id === pack.airheadBase)!;
  const frontId = airFront(pack);
  spawnCapturedAirfieldFacilities(c, ah, frontId, stage);
  const north = c.fronts.find((f) => f.id === frontId)!;
  north.active = true;
  north.progressPct = Math.max(north.progressPct, 4);
  const startPos = frontPosition(north);
  const vdvCol: GroundFormation = {
    id: 'vdv-bieg-armour',
    name: '76th Guards VDV Air-Assault Spearhead',
    faction: 'soviet',
    kind: 'armour-column',
    frontId,
    x: startPos.x,
    y: startPos.y,
    routeProgressPct: north.progressPct,
    units: pack.forces.paratroops.column.map((typeId, i) => ({ uid: `vdv-arm-${i + 1}`, typeId, dx: 0, dy: 0, headingDeg: i === 4 || i === 5 ? 270 : 275, destroyed: false })),
  };
  alignColumnAlongRoute(vdvCol, north.route, north.progressPct, 1, 46);
  c.formations.push(
    {
      id: 'vdv-bieg-sam',
      name: `Airhead Air Defence (${ah.id})`,
      faction: 'soviet',
      kind: 'sam-battery',
      frontId,
      airfieldId: ah.id,
      x: ah.x - 1_500,
      y: ah.y - 3_000,
      units: batteryUnits('vdv-aaa', pack.sams.dropped), // radar missiles follow by air: samSites.ts
    },
    vdvCol,
  );
}

/**
 * Liberate a Soviet-held/contested airfield when an eastbound NATO Marine relief column clears its perimeter.
 * Reopens the friendly diversion runway, destroys remaining Soviet airhead facilities, restores a light Rapier/VADS
 * garrison, and deducts/evacuates staged Soviet forward tactical aircraft.
 */
export function liberateSovietAirfield(
  c: CampaignState,
  af: AirfieldStatus,
  frontId: string,
): { jetsEvacuated: number } {
  af.owner = 'nato';
  af.operational = true;
  af.airheadStage = 'none';
  af.stageNextHour = null;
  af.repairCompleteHour = null;
  af.siegeHoursLeft = null;
  af.siegeAttackerFront = null;
  af.siegeAttackerFaction = null;
  af.fightersDueHour = null;

  // The field's SAM battery goes with it.
  const airheadBase = theaterPackById(c.packId).airheadBase;
  for (const fm of c.formations) {
    if (garrisonsAirfield(fm, af.id, airheadBase)) for (const u of fm.units) u.destroyed = true;
  }

  let jetsEvacuated = 0;
  const pack = theaterPackById(c.packId);
  if (af.id === pack.beachheadBase && c.supply) { c.supply.ashoreLoads = 0; c.supply.truckPool = 0; }
  if (c.sovietAir) {
    const { supplying, fighterOps, siege } = pack.airheadAir;
    const types = [...supplying, ...fighterOps, ...(af.id === pack.siegeBase ? siege : [])].map(([id]) => id);
    const stillHasRedAirhead = c.airfields.some((a) => a.id !== af.id && a.owner === 'soviet');
    for (const tid of types) {
      const e = c.sovietAir[tid];
      if (!e || e.available <= 0) continue;
      const loss = stillHasRedAirhead ? Math.min(e.available, 2) : e.available;
      e.available -= loss;
      e.lost += loss;
      jetsEvacuated += loss;
      if (!stillHasRedAirhead) e.base = 'Liberated by NATO';
    }
  }

  const samId = `nato-sam-${af.id.toLowerCase()}`;
  const natoSam = c.formations.find((f) => f.id === samId);
  if (natoSam) {
    for (const u of natoSam.units) u.destroyed = false;
  } else {
    c.formations.push({
      id: samId,
      name: `NATO ${af.id} Airfield Defence Garrison (Rapier / VADS)`,
      faction: 'nato',
      kind: 'sam-battery',
      frontId,
      airfieldId: af.id,
      x: af.x + 1_200,
      y: af.y - 1_200,
      units: [
        { uid: `${samId}-rapier`, typeId: 'rapier-launcher', hullName: `${af.id} Rapier FS.B2`, dx: 0, dy: 0, headingDeg: 90, destroyed: false },
        { uid: `${samId}-vads`, typeId: 'm163-vads', hullName: `${af.id} M163 VADS`, dx: 80, dy: 60, headingDeg: 90, destroyed: false },
      ],
    });
  }
  c.storyFlags = { ...(c.storyFlags ?? {}), airfieldLiberated: true };
  return { jetsEvacuated };
}

/** Offload one wave of manifested 61st Naval Infantry troops & vehicles from surviving landing/Ro-Ro vessels at BIHN. */
export function offloadAmphibiousWave(
  c: CampaignState,
  tf: NavalTaskForce,
): { landingCraftLeft: number; roroSurvived: boolean; murmanskSurvived: boolean; unitsAdded: number; offloadedLabels: string[] } {
  const landingCraftLeft = tf.ships.filter(
    (s) => !s.destroyed && !s.withdrawing && !s.burning && LANDING_SHIP_IDS.has(s.typeId),
  ).length;
  const roroSurvived = tf.ships.some(
    (s) => !s.destroyed && !s.withdrawing && !s.burning && s.typeId === 'ship-roro',
  );
  const murmanskSurvived = tf.ships.some((s) => !s.destroyed && s.typeId === 'ship-sverdlov');
  const oilerAlive = c.taskForces.some((t) => t.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed));

  if (landingCraftLeft === 0) {
    tf.nextOffloadHour = null;
    return { landingCraftLeft: 0, roroSurvived, murmanskSurvived, unitsAdded: 0, offloadedLabels: [] };
  }

  const targetWave = tf.offloadWaves + 1;
  const offloadedUnits: PersistentUnit[] = [];
  const offloadedLabels: string[] = [];

  // Physically transfer manifested cargo off surviving non-burning vessels
  for (const s of tf.ships) {
    if (s.destroyed || s.burning || s.withdrawing) continue;
    if (!s.embarkedUnits || s.embarkedUnits.length === 0) continue;
    // Ro-Ro needs surviving amphibious landing craft to shuttle heavy armour ashore unless port already taken in Wave 1+
    if (s.typeId === 'ship-roro' && landingCraftLeft === 0) continue;
    const due = s.embarkedUnits.filter((u) => u.wave <= targetWave);
    if (due.length === 0) continue;
    s.embarkedUnits = s.embarkedUnits.filter((u) => u.wave > targetWave);
    s.offloadedUnitsCount = (s.offloadedUnitsCount ?? 0) + due.length;
    for (const u of due) {
      const idx = offloadedUnits.length;
      offloadedUnits.push({
        uid: u.uid,
        typeId: u.typeId,
        hullName: u.label,
        dx: (idx % 2 === 0 ? 1 : -1) * 28 + Math.floor(idx / 2) * 42,
        dy: (idx % 2 === 0 ? 1 : -1) * 18,
        headingDeg: 265,
        destroyed: false,
      });
      if (u.label) offloadedLabels.push(u.label);
    }
  }

  tf.landed = true;
  tf.offloadWaves = targetWave;
  tf.lastOffloadHour = c.elapsedHours;
  const anyRemainingCargo = tf.ships.some(
    (s) => !s.destroyed && !s.burning && !s.withdrawing && (s.embarkedUnits?.length ?? 0) > 0,
  );
  const waveGap = Math.max(3, Math.round((oilerAlive ? 6 : 9) * campaignTempoById(c.campaignTempo).sovietClockScale));
  tf.nextOffloadHour = anyRemainingCargo && targetWave < 3 ? firstLight(c, c.elapsedHours + waveGap) : null;
  landStores(c, tf, tf.nextOffloadHour === null);

  const frontId = seaFront(theaterPackById(c.packId));
  const south = c.fronts.find((f) => f.id === frontId)!;
  south.active = true;

  // The first SA-8s of the follow-on division set up at the beach; everything else joins the column.
  const isBeachSam = (u: PersistentUnit): boolean => targetWave === 2 && u.uid.startsWith('amp-mrd-sa8');
  const beachSams = offloadedUnits.filter(isBeachSam).map((u, i) => ({ ...u, dx: i * 95 - 85, dy: i % 2 === 0 ? 65 : -65 }));
  if (targetWave === 2) beachSams.push(...batteryUnits('amp-sam2', theaterPackById(c.packId).sams.beachSecond));
  const columnUnits = offloadedUnits.filter((u) => !isBeachSam(u));

  if (targetWave === 1) {
    const pack = theaterPackById(c.packId);
    south.progressPct = Math.max(south.progressPct, 2);
    const bihn = c.airfields.find((a) => a.id === pack.beachheadBase)!;
    spawnCapturedAirfieldFacilities(c, bihn, frontId, 'seized');
    const beachPos = frontPosition(south);
    const ampCol: GroundFormation = {
      id: 'amp-south-armour',
      name: roroSurvived
        ? `${pack.words.marines} Naval Infantry & Motorized Rifle Spearhead`
        : `${pack.words.marines} Naval Infantry Beachhead Column`,
      faction: 'soviet',
      kind: 'armour-column',
      frontId,
      x: beachPos.x,
      y: beachPos.y,
      routeProgressPct: south.progressPct,
      units: columnUnits,
    };
    alignColumnAlongRoute(ampCol, south.route, south.progressPct, 1, 46);

    c.formations.push(
      ampCol,
      {
        id: 'amp-east-sa6',
        name: 'Soviet Beachhead Air Defence',
        faction: 'soviet',
        kind: 'sam-battery',
        frontId,
        airfieldId: bihn.id,
        x: bihn.x + 2_000,
        y: bihn.y - 3_000,
        units: batteryUnits('amp-sam', pack.sams.beach),
      },
    );
    return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: offloadedUnits.length, offloadedLabels };
  }

  const col = c.formations.find((f) => f.id === 'amp-south-armour');
  if (col) {
    for (const u of columnUnits) col.units.push(u);
    alignColumnAlongRoute(col, south.route, south.progressPct, 1, 46);
  }
  c.formations.find((f) => f.id === 'amp-east-sa6')?.units.push(...beachSams);
  return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: offloadedUnits.length, offloadedLabels };
}
