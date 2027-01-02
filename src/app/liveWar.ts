import {
  DUG_IN_S, STEP_MIN, aboutCount, advanceWar, columnLoads, isBridgeDown, frontPosition, isNatoInContactWithFront, ensureCampaignAccounting, spawnCampaignWorldTargets, takeOverLiveFronts, warOf,
  type CampaignState, type PersistentUnit, type WarNews,
} from '../campaign/engine';
import type { GroundTarget, GroundTargetType, RouteSet } from '../sim';
import { liveRoadProgress } from './debriefCollector';

// The war during the player's flight (ADR-066). The campaign is copied at take-off and its clock runs on with the flight, five minutes at a
// time. Before each step the copy hears what the flight has changed; after it, what the war has changed far from the player is put into the
// flight's world. Nothing is ever put or destroyed where the player could see it happen without a cause.

/** Losses by dice inside this distance are left to the flight itself. */
const LEAVE_ALONE_M = 60_000;
/** New units only appear further away than this. */
const APPEAR_BEYOND_M = 40_000;
/** Longer than any flight: a vehicle without fuel. */
const OUT_OF_FUEL_S = 1e6;

export interface LiveWarScene {
  ground: ReadonlyArray<GroundTarget>;
  player: { x: number; y: number };
  routes: RouteSet;
}

export interface LiveWarChange {
  news: WarNews[];
  add: GroundTarget[];
}

interface Sinkable { uid: string; destroyed: boolean }

export class LiveWar {
  /** The war as it stands now. What the flight itself destroyed is only booked at landing (`landSortie`). */
  campaign: CampaignState;
  /** The other crews' strikes are flown in this flight (skyTimetable.ts). */
  strikesFlown = false;
  private readonly startHour: number;
  private told: number;

  constructor(
    takeoff: CampaignState,
    private readonly types: ReadonlyArray<GroundTargetType>,
    private readonly groundAt: (x: number, y: number) => number,
  ) {
    this.campaign = ensureCampaignAccounting(structuredClone(takeoff));
    this.startHour = takeoff.elapsedHours;
    this.told = takeoff.elapsedHours;
  }

  /** The home runway has been hit and is shut for so many hours. */
  shutHome(hours: number): WarNews {
    warOf(this.campaign).homeShutUntil = this.campaign.elapsedHours + hours;
    return { hour: this.campaign.elapsedHours, text: `The home runway has been hit. It is shut for about ${hours} hours. Land somewhere else.`, big: true };
  }

  homeShut(): boolean {
    return (this.campaign.war?.homeShutUntil ?? 0) > this.campaign.elapsedHours;
  }

  /** Is a step due at this time of the flight? */
  due(simS: number): boolean {
    const now = Math.floor((this.startHour * 60 + simS / 60 + 1e-6) / STEP_MIN) * STEP_MIN;
    return now > Math.round(this.campaign.elapsedHours * 60);
  }

  /** Take the war on to this time of the flight. */
  advance(simS: number, scene: LiveWarScene): LiveWarChange {
    const hour = Math.floor(this.startHour * 60 + simS / 60 + 1e-6) / 60;
    const near = new Set(scene.ground.filter((g) => !g.destroyed && Math.hypot(g.pos.x - scene.player.x, g.pos.y - scene.player.y) < LEAVE_ALONE_M).map((g) => g.uid));
    const known = new Set(units(this.campaign).filter((u) => !u.destroyed).map((u) => u.uid));
    let next = this.step(hour, scene, false);
    if (units(next).some((u) => u.destroyed && known.has(u.uid) && near.has(u.uid))) next = this.step(hour, scene, true);
    this.campaign = next;
    const news = warOf(next).news.filter((n) => n.hour > this.told + 1e-6);
    this.told = next.elapsedHours;
    return { news, add: this.mirror(scene) };
  }

  private step(hour: number, scene: LiveWarScene, noDice: boolean): CampaignState {
    const c = structuredClone(this.campaign);
    const road = liveRoadProgress(scene.ground, scene.routes);
    takeOverLiveFronts(c, road);
    // The dice must not count on what lies wrecked, but the books are only made up at landing.
    const wrecks = new Set(scene.ground.filter((g) => g.destroyed).map((g) => g.uid));
    const flagged = units(c).filter((u) => !u.destroyed && wrecks.has(u.uid));
    for (const u of flagged) u.destroyed = true;
    const groups = [...c.taskForces];
    const stage = c.airfields.filter((a) => c.formations.some((f) => f.airfieldId === a.id && f.units.some((u) => u.typeId === 'runway' && wrecks.has(u.uid))))
      .map((a) => ({ a, at: a.stageNextHour }));
    for (const s of stage) s.a.stageNextHour = null;
    advanceWar(c, hour, { events: [], impacts: [] }, { flying: true, noDice, strikesFlown: this.strikesFlown, fromPct: (u: PersistentUnit) => road.liveUnitProgressPct?.[u.uid] });
    for (const s of stage) s.a.stageNextHour ??= s.at;
    for (const tf of groups) if (!c.taskForces.includes(tf) && tf.ships.some((s) => flagged.includes(s))) c.taskForces.push(tf);
    for (const u of flagged) u.destroyed = false;
    return c;
  }

  /** Bring the flight's world up to date, away from the player. Returns what has to be added to it. */
  private mirror(scene: LiveWarScene): GroundTarget[] {
    const c = this.campaign;
    const state = new Map(units(c).map((u) => [u.uid, u]));
    const present = new Set<string>();
    const orders = new Map(c.formations.filter((f) => f.faction === 'nato' && f.kind === 'armour-column').map((f) => [f.id, f.riverLine]));
    for (const g of scene.ground) {
      present.add(g.uid);
      if (g.destroyed) continue;
      // Blown by NATO engineers. Nobody's kill, like one that was down at take-off.
      if (g.bridge) { if (isBridgeDown(c, g.bridge.site.id)) { g.destroyed = true; g.damage = 1; } continue; }
      if (state.get(g.uid)?.destroyed) {
        if (Math.hypot(g.pos.x - scene.player.x, g.pos.y - scene.player.y) < APPEAR_BEYOND_M) continue;
        g.destroyed = true;
        g.burning = true;
        g.killedBy = g.type.faction === 'nato' ? 'soviet' : 'allied';
      } else if (g.type.faction === 'soviet' && g.mobile && g.frontId && !g.supplyShuttle && !g.brokenDown) {
        const dry = columnLoads(c, g.frontId) <= 0;
        if (dry && (g.haltedRemainingS ?? 0) <= 0) g.haltedRemainingS = OUT_OF_FUEL_S;
        else if (!dry && (g.haltedRemainingS ?? 0) > OUT_OF_FUEL_S / 2) {
          g.haltedRemainingS = 0;
          if (g.roadTrack?.mode === 'evade-air') g.roadTrack.evadeTimerS = 0;
        }
      } else if (g.roadTrack && g.formationId && orders.has(g.formationId)) {
        const line = orders.get(g.formationId);
        g.roadTrack.direction = line && !line.reached ? 1 : -1;
        g.breakingAway = line !== undefined && !line.reached;
        if (line?.reached) g.haltedRemainingS = DUG_IN_S;
        else if ((g.haltedRemainingS ?? 0) > DUG_IN_S / 2) g.haltedRemainingS = 0;
      }
    }
    return spawnCampaignWorldTargets(c, this.groundAt, this.types)
      .filter((g) => !g.bridge && !present.has(g.uid) && Math.hypot(g.pos.x - scene.player.x, g.pos.y - scene.player.y) > APPEAR_BEYOND_M);
  }
}

/** Troops further away than this don't ask, nor do those the mission goes to anyway. */
const HELP_WITHIN_M = 90_000;
const HELP_NOT_AT_TARGET_M = 20_000;

/** NATO troops in a fight near the player: where the vehicles in front of them are. */
export function callForHelp(
  c: CampaignState, ground: ReadonlyArray<GroundTarget>, player: { x: number; y: number }, target: { x: number; y: number },
): { x: number; y: number; sector: string; vehicles: string } | null {
  const away = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
  for (const f of c.fronts) {
    if (!f.active || f.natoStrength <= 0 || !isNatoInContactWithFront(c, f).inContact) continue;
    const here = frontPosition(f);
    const foes = ground.filter((g) => !g.destroyed && g.type.faction === 'soviet' && g.frontId === f.id && !g.supplyShuttle && away(g.pos, here) < 25_000);
    if (foes.length === 0) continue;
    const lead = foes.reduce((a, b) => (away(a.pos, here) <= away(b.pos, here) ? a : b)).pos;
    if (away(lead, player) > HELP_WITHIN_M || away(lead, target) < HELP_NOT_AT_TARGET_M) continue;
    return { x: lead.x, y: lead.y, sector: here.sectorName, vehicles: `${aboutCount(foes.length)} vehicles` };
  }
  return null;
}

const units = (c: CampaignState): Sinkable[] => [
  ...c.taskForces.flatMap((t) => t.ships), ...c.formations.flatMap((f) => f.units), ...(c.natoConvoys ?? []).flatMap((v) => v.ships),
];
