import { selectSovietQraTypeForAirhead } from './ato';
import { guestTypes, stationAircraft } from './airheadAircraft';
import { clearOfHawks } from './capZones';
import { isDarkAt } from './daylight';
import { frontPosition, liveCount } from './state';
import { columnLoads } from './supply';
import { enemyAirNow } from './warPlan';
import { frontDef, theaterPackById } from './theaterPacks';
import type { AirfieldStatus, CampaignState, SovietAirTypeId } from './types';

// What the Soviet fighters on the captured airfields do (ADR-126). Ground command gives them jobs, and the jobs come out of the war: while a
// landing, the airlift, an air strike or a column needs cover, a pair stands between it and NATO's home base, as the MiG-23s did over
// Afghanistan. Everybody else waits on the ground. One pair at each field is ready to go, a second follows some minutes later, and they take
// off when radar or the gunners on the ground report somebody (sim/combat/qraDirector.ts). How many can be kept up depends on the jets that
// are fit to fly and on the fuel, which comes in by air; with fewer the least important job goes first. Kiev's jets keep to the ship
// (sovietReaction.ts), and what a pilot does in a fight is his own business (sim/ai).

/** In the order of what is covered first. */
export type FighterJobKind = 'landing' | 'airlift' | 'strike' | 'column' | 'guard';

export interface FighterJob {
  /** One of a kind, and the same for as long as the job lasts. */
  id: string;
  kind: FighterJobKind;
  /** What is covered, and where it is. */
  what: string;
  x: number;
  y: number;
}

export interface FighterPatrol {
  id: string;
  job: FighterJobKind;
  what: string;
  aircraftId: SovietAirTypeId;
  airfieldId: string;
  /** Where the pair waits. */
  x: number;
  y: number;
}

export interface AlertPair {
  airfieldId: string;
  aircraftId: SovietAirTypeId;
  /** Seconds it needs more than the pair that sits ready in its jets. */
  laterS: number;
}

export interface FighterProgramme { patrols: FighterPatrol[]; alert: AlertPair[] }

/** Who is sent on patrol first. The interceptors are worth more on alert. */
const PATROL_TYPES: readonly SovietAirTypeId[] = ['mig-29', 'su-27s', 'mig-23mld', 'mig-31'];
const FIT_TO_FLY = 0.75;
/** To keep one pair on station others have to be on their way, refuelling or rearming. */
const JETS_PER_PAIR_UP = 3;
const MOST_PAIRS_UP = 3;
/** A landing is covered from this long before the boats go in until this long after. */
const LANDING_BEFORE_H = 2;
const LANDING_AFTER_H = 1;
/** How far in front of what it covers a pair waits, towards NATO's home base. */
const IN_FRONT_M = 25_000;
const SECOND_PAIR_S = 180;

const flyingFrom = (a: AirfieldStatus): boolean => a.owner === 'soviet' && a.operational && (a.airheadStage === 'supplying' || a.airheadStage === 'fighter-ops');

/** What needs fighters over it now, most important first. */
export function fighterJobs(c: CampaignState): FighterJob[] {
  if (!c.hostilitiesOpen) return [];
  const jobs: FighterJob[] = [];
  const over = enemyAirNow(c)?.over;
  if (over) {
    const first = (c.seed + Math.floor(c.elapsedHours / 24)) % over.length;
    return over.map((_, i) => over[(i + first) % over.length]!).map(([x, y], i) => ({ id: `over-${i}`, kind: 'guard', what: 'the range', x, y }));
  }
  const dark = isDarkAt(c, c.elapsedHours);

  for (const tf of c.taskForces) {
    if (!tf.ships.some((s) => !s.destroyed && !s.withdrawing)) continue;
    const dueH = tf.nextOffloadHour === null ? Infinity : tf.nextOffloadHour - c.elapsedHours;
    const boats = tf.role === 'amphibious' && dueH <= LANDING_BEFORE_H && dueH >= -LANDING_AFTER_H;
    const justLanded = tf.role === 'amphibious' && tf.lastOffloadHour !== undefined && c.elapsedHours - tf.lastOffloadHour <= LANDING_AFTER_H;
    const unloading = tf.role === 'supply' && tf.anchored && !tf.landed && !dark;
    if (boats || justLanded || unloading) jobs.push({ id: tf.id, kind: 'landing', what: unloading ? 'the supply ships at the beach' : 'the landing', x: tf.x, y: tf.y });
  }

  const open = c.airfields.filter(flyingFrom);
  // The transports unload where the fighters are, once there is such a field.
  const unloadAt = open.find((a) => a.airheadStage === 'fighter-ops') ?? open[0];
  if (unloadAt && transportsLeft(c).now > 0) jobs.push({ id: 'airlift', kind: 'airlift', what: `the airlift into ${unloadAt.name}`, x: unloadAt.x, y: unloadAt.y });

  const columns = c.fronts.filter((f) => f.active && f.progressPct < 100
    && c.formations.some((u) => u.faction === 'soviet' && u.kind === 'armour-column' && u.frontId === f.id && liveCount(u.units) > 0))
    .sort((a, b) => b.progressPct - a.progressPct);
  // The attack jets work for the leading column, by day. In the dark the columns hardly move.
  if (!dark && columns[0] && open.length > 0 && (c.sovietAir['su-25']?.available ?? 0) > 0) {
    jobs.push({ id: 'strike', kind: 'strike', what: 'the attack jets at the front', ...frontPosition(columns[0]) });
  }
  if (!dark) for (const f of columns) {
    if (columnLoads(c, f.id) > 0) jobs.push({ id: `column-${f.id}`, kind: 'column', what: `the column on the ${frontDef(c, f.id).long.toLowerCase()} road`, ...frontPosition(f) });
  }
  // In a war without a landing they also guard what is there to be bombed.
  if (!theaterPackById(c.packId).war.landing) {
    for (const a of open) jobs.push({ id: `guard-${a.id}`, kind: 'guard', what: a.name, x: a.x, y: a.y });
    for (const f of c.formations) if (f.faction === 'soviet' && f.kind === 'site' && liveCount(f.units) > 0) jobs.push({ id: `guard-${f.id}`, kind: 'guard', what: f.name, x: f.x, y: f.y });
  }
  return jobs;
}

function transportsLeft(c: CampaignState): { now: number; share: number } {
  const all = (['il-76md', 'an-22', 'an-12'] as const).map((id) => c.sovietAir[id]);
  const now = all.reduce((n, e) => n + (e?.available ?? 0), 0);
  const had = all.reduce((n, e) => n + (e?.committed ?? 0), 0);
  // Away from a landing the fields are the enemy's own, with fuel of their own.
  return { now, share: had > 0 ? now / had : theaterPackById(c.packId).war.landing ? 0 : 1 };
}

/** How many pairs can be kept in the air with these fighters and the fuel that is flown in. */
export function pairsUp(c: CampaignState, fighters: number): number {
  const fuel = 0.5 + 0.5 * transportsLeft(c).share;
  return Math.min(MOST_PAIRS_UP, Math.floor((fighters * FIT_TO_FLY * fuel) / JETS_PER_PAIR_UP));
}

/** Who is up, and who sits ready. Nothing here is drawn by lot: the same war gives the same programme. */
export function fighterProgramme(c: CampaignState): FighterProgramme {
  const out: FighterProgramme = { patrols: [], alert: [] };
  if (!c.sovietAir) return out;
  const pack = theaterPackById(c.packId);
  const fields = c.airfields.filter(flyingFrom);
  const here = stationAircraft(c);
  // A plan that says what the enemy flies also says who goes first.
  const planned = Object.keys(enemyAirNow(c)?.aircraft ?? {}) as SovietAirTypeId[];
  const types = [...new Set([...planned, ...PATROL_TYPES, ...guestTypes(c)])];
  const total = fields.reduce((n, a) => n + types.reduce((m, id) => m + (here.get(a.id)?.[id] ?? 0), 0), 0);
  const ready = (laterS: number): void => {
    for (const a of fields) {
      const jets = (here.get(a.id) ?? {}) as Record<string, number>;
      const aircraftId = selectSovietQraTypeForAirhead(a, jets, pack.siegeBase);
      if (!aircraftId) continue;
      jets[aircraftId] = jets[aircraftId]! - 2;
      out.alert.push({ airfieldId: a.id, aircraftId, laterS });
    }
  };
  ready(0);

  const clear = clearOfHawks(c);
  const home = c.airfields.find((a) => a.id === pack.homeBase) ?? { x: 0, y: 0 };
  let left = pairsUp(c, total);
  for (const job of fighterJobs(c)) {
    if (left === 0) break;
    const near = [...fields].sort((a, b) => Math.hypot(a.x - job.x, a.y - job.y) - Math.hypot(b.x - job.x, b.y - job.y));
    const pick = near.flatMap((a) => types.map((id) => ({ a, id }))).find(({ a, id }) => (here.get(a.id)?.[id] ?? 0) >= 2);
    if (!pick) break;
    const jets = here.get(pick.a.id)!;
    jets[pick.id] = jets[pick.id]! - 2;
    const toHome = Math.max(1, Math.hypot(home.x - job.x, home.y - job.y));
    const k = job.id.startsWith('over-') ? 0 : Math.min(IN_FRONT_M, toHome * 0.35) / toHome;
    const at = clear(job.x + (home.x - job.x) * k, job.y + (home.y - job.y) * k);
    out.patrols.push({ id: job.id, job: job.kind, what: job.what, aircraftId: pick.id, airfieldId: pick.a.id, x: Math.round(at.x), y: Math.round(at.y) });
    left--;
  }
  ready(SECOND_PAIR_S);
  return out;
}

/** The pairs that sit ready on the captured airfields. */
export const sovietAlertPairs = (c: CampaignState): AlertPair[] => (c.hostilitiesOpen ? fighterProgramme(c).alert : []);
