import type { Rng } from '../sim';
import { airheadTypes } from './airheadAircraft';
import { buildTheaterAto } from './ato';
import { fighterProgramme } from './fighterTasking';
import { orderSpec, orderTarget, orderWeapon, workingOrder, type OrderTarget, type SquadronOrder } from './squadronOrders';
import { kievJetsUp } from './sovietReaction';
import { deductSovietAircraft } from './state';
import { loseCargo } from './supply';
import { difficultyById } from './theater';
import { theaterPackById } from './theaterPacks';
import type { CampaignState, PersistentUnit, SovietAirTypeId, PilotRecord } from './types';

// A strike by the squadron's other crews (ADR-126): a pair of TSR-2s against what the player has ordered (squadronOrders.ts), with two
// Lightnings in front of them when there are any to spare. They go whether or not Soviet fighters are up, and what is in the way decides who
// comes back: patrols near the target, pairs on alert, missile batteries around it. In the player's flight the same strike is flown for real
// where that is possible (app/skyTimetable.ts); otherwise the dice here settle it.

/** What the player takes along: his own jet and the wingman's. */
const PLAYERS_JETS = 2;
/** The Lightnings that stay on alert for the Bears, and those that go with the player. */
const ALERT_LIGHTNINGS = 2;
const PLAYERS_LIGHTNINGS = 2;

export interface StrikeForce { crews: PilotRecord[]; escort: number }

/** Who can go now: up to two crews, and two Lightnings or none. */
export function strikeForce(c: CampaignState, playerUp: boolean): StrikeForce {
  const home = theaterPackById(c.packId).homeBase;
  const open = c.airfields.some((a) => a.id === home && a.owner === 'nato' && a.operational);
  const active = c.squadron.roster?.filter((p) => !p.isPlayer && p.status === 'active') ?? [];
  // The player's wingman is the first of them.
  const crews = playerUp ? active.slice(1) : active;
  const jets = c.squadron.airframesAvailable - (playerUp ? PLAYERS_JETS : 1);
  const spare = (c.natoAir?.['lightning-f6']?.available ?? 0) - ALERT_LIGHTNINGS - (playerUp ? PLAYERS_LIGHTNINGS : 0);
  const n = open ? Math.max(0, Math.min(2, crews.length, jets)) : 0;
  return { crews: n > 0 ? crews.slice(-n) : [], escort: n > 0 && spare >= 2 ? 2 : 0 };
}

/** A patrol this close to the target meets the strike; a pair on alert can come from this far. */
const PATROL_MEETS_M = 90_000;
const ALERT_COMES_M = 165_000;
/** Chance for each jet to be shot down by one pair on patrol, and by one that has to take off first: they come in low. */
const LOSS_PER_PATROL = 0.025;
const LOSS_PER_ALERT = 0.006;
const MOST_FIGHTER_LOSS = 0.08;
/** With Lightnings in front, fewer get through to the bombers. */
const ESCORTED = 0.4;
const BATTERY_COVERS_M = 25_000;
const LOSS_PER_BATTERY = 0.015;
const MOST_BATTERY_LOSS = 0.04;
/** Fighters about: some of them drop their bombs early and run. */
const CHASED_HIT = 0.75;

export interface StrikeRisk {
  /** Chance for each jet to be lost to fighters, and to missiles and guns. */
  fighters: number;
  missiles: number;
  /** Pairs on patrol where they have to go. */
  patrols: number;
  /** What flies them. */
  foe: SovietAirTypeId;
}

export function strikeRisk(c: CampaignState, order: SquadronOrder, target: OrderTarget, escort: number): StrikeRisk {
  const near = (p: { x: number; y: number }, m: number): boolean => Math.hypot(p.x - target.x, p.y - target.y) <= m;
  const { patrols, alert } = fighterProgramme(c);
  const carrier = c.taskForces.find((t) => t.role === 'carrier');
  const kiev = carrier && near(carrier, PATROL_MEETS_M) ? Math.floor(kievJetsUp(c) / 2) : 0;
  const there = patrols.filter((p) => near(p, PATROL_MEETS_M));
  const up = there.length + kiev;
  const waiting = alert.filter((a) => a.laterS === 0 && near(c.airfields.find((f) => f.id === a.airfieldId)!, ALERT_COMES_M)).length;
  // The site they attack is in the order's own risk.
  const batteries = c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'sam-battery' && f.name !== target.name
    && near(f, BATTERY_COVERS_M) && f.units.some((u) => !u.destroyed && u.typeId.startsWith('sa-'))).length;
  return {
    fighters: Math.min(MOST_FIGHTER_LOSS, up * LOSS_PER_PATROL + waiting * LOSS_PER_ALERT) * (escort > 0 ? ESCORTED : 1),
    missiles: orderSpec(order).defence + Math.min(MOST_BATTERY_LOSS, batteries * LOSS_PER_BATTERY),
    patrols: up,
    foe: there[0]?.aircraftId ?? 'yak-38',
  };
}

/** The other crews fly their strike. `doing` is what the player does meanwhile. */
export function flySquadronSortie(c: CampaignState, rng: Rng, events: string[], strategicImpacts: string[], doing: 'rested' | 'flew'): void {
  const order = workingOrder(c);
  if (order === 'rest') return;
  const { crews, escort } = strikeForce(c, doing === 'flew');
  const target = orderTarget(c, order);
  if (crews.length === 0 || !target) return;
  const diff = difficultyById(c.difficulty);
  const spec = orderSpec(order);
  const risk = strikeRisk(c, order, target, escort);
  const names = crews.map((p) => p.callsign).join(' and ');
  const who = `SQUADRON STRIKE (${names}${escort > 0 ? ', Lightning escort' : ''})`;
  const hitChance = Math.min(0.55, (0.24 + c.natoAirSuperiorityPct * 0.002) * diff.alliedSkill) * spec.hit * (risk.patrols > 0 && escort === 0 ? CHASED_HIT : 1);

  const killed: string[] = [];
  const lost: string[] = [];
  for (const crew of crews) {
    crew.sorties += 1;
    if (rng.chance(hitChance)) {
      const now = orderTarget(c, order);
      const what = order === 'parked' ? strafeRamp(c) : now ? destroyUnit(c, order, now.units) : null;
      if (what) {
        killed.push(what);
        if (order === 'ships') crew.navalKills++;
        else crew.groundKills++;
        const { key, count } = orderWeapon(order);
        if (c.ordnanceDepot) c.ordnanceDepot[key] = Math.max(0, (c.ordnanceDepot[key] ?? 0) - count);
      }
    }
    const byFighters = risk.fighters * diff.lethalityScale;
    const roll = rng.next();
    if (c.squadron.airframesAvailable > 2 && roll < byFighters + risk.missiles * diff.lethalityScale) {
      crew.status = 'mia';
      c.squadron.airframesLost++;
      c.squadron.airframesAvailable--;
      lost.push(`${crew.rank} ${crew.name} (${crew.callsign}) was shot down by ${roll < byFighters ? 'fighters' : order === 'ships' ? 'the ships' : 'ground fire'}`);
    }
  }
  if (killed.length > 0) {
    events.push(`${who}: Struck ${target.name} while you ${doing}. Destroyed: ${killed.join(', ')}.`);
    strategicImpacts.push(`The squadron's other crews hit ${target.name} (${killed.join(', ')}).`);
  } else events.push(`${who}: Went for ${target.name} while you ${doing}, but hit nothing${risk.patrols > 0 ? '; Soviet fighters were about' : ''}.`);
  for (const l of lost) events.push(`SQUADRON LOSS: ${l} near ${target.name}. ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes left.`);
  if (escort > 0 && risk.patrols > 0) escortFight(c, rng, risk.foe, events);
}

/** The Lightnings meet the patrol. Mostly both sides turn away. */
function escortFight(c: CampaignState, rng: Rng, foe: SovietAirTypeId, events: string[]): void {
  const { alliedSkill, lethalityScale } = difficultyById(c.difficulty);
  if (rng.chance(0.07 * alliedSkill) && deductSovietAircraft(c, foe, 1) > 0) {
    c.score.airKills++;
    events.push(`LIGHTNING ESCORT: shot down a ${c.sovietAir[foe]!.label} covering the target.`);
  }
  const own = c.natoAir!['lightning-f6'];
  if (own.available > 0 && rng.chance(0.06 * lethalityScale)) {
    own.available--;
    own.lost++;
    events.push(`LIGHTNING ESCORT: one Lightning did not come back (${own.available} of ${own.initial} left).`);
  }
}

function destroyUnit(c: CampaignState, order: SquadronOrder, units: PersistentUnit[]): string | null {
  const u = units[0];
  if (!u) return null;
  u.destroyed = true;
  if (order === 'ships') { loseCargo(u); c.score.shipsSunk++; return u.hullName ?? 'a ship'; }
  if (order === 'sams') c.score.samsDestroyed++;
  else c.score.vehiclesDestroyed++;
  return order === 'sams' ? 'a vehicle of the site' : order === 'supply' ? 'a truck' : 'a vehicle';
}

/** Aircraft on the ground are counted by type only. The fighters are what the crews look for. */
function strafeRamp(c: CampaignState): string | null {
  const types = airheadTypes(c);
  const rank = (id: string): number => types.indexOf(id);
  const hit = buildTheaterAto(c).sovietRampAircraft.filter((p) => rank(p.aircraftId) >= 0).sort((a, b) => rank(a.aircraftId) - rank(b.aircraftId))
    .find((p) => deductSovietAircraft(c, p.aircraftId, 1) > 0);
  return hit ? `a ${hit.aircraftLabel} on the ground` : null;
}
