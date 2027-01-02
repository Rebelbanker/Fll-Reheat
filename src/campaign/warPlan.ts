import type { FlightFile, GoalFile, UnitGroupFile } from './campaignFile';
import { CAMPAIGN_START_ZULU } from './calendar';
import { Rng } from '../sim';
import type { WarPlan } from './warDefaults';
import { frontPosition, liveCount, newCampaignForPack, spawnCapturedAirfieldFacilities, alignColumnAlongRoute } from './state';
import { theaterPackById, type TheaterPackDescriptor } from './theaterPacks';
import type { CampaignState, GeneratedMission, GroundFormation, MissionKind, PersistentUnit, SortieReport, TurnDebrief } from './types';

// A war that is not a landing (ADR-144): what a campaign's war.json puts on the map, when it comes, what wins and what is flown. A campaign
// without that file never gets here, and its war goes as it always did.

const planOf = (c: Pick<CampaignState, 'packId'>): WarPlan => theaterPackById(c.packId).war;

/** Hour at which the shooting starts. */
export const hotHour = (c: Pick<CampaignState, 'packId'>): number => planOf(c).startsAtHour;

// ---- What is on the map ----

/** The first day of a campaign with a plan: airfields, lines and the units that are there from the start. */
export function setUpWar(c: CampaignState): void {
  const pack = theaterPackById(c.packId);
  const { war } = pack;
  for (const [id, a] of Object.entries(war.airfields)) {
    const af = c.airfields.find((x) => x.id === id);
    if (!af || a.side !== 'enemy') continue;
    spawnCapturedAirfieldFacilities(c, af, pack.fronts.find((f) => f.base === id)?.id ?? pack.fronts[0]?.id ?? '', a.stage ?? 'fighter-ops');
    af.fightersDueHour = null;
  }
  for (const f of war.fronts ?? []) {
    const front = c.fronts.find((x) => x.id === f.id);
    if (front) front.progressPct = f.startPct ?? 0;
  }
  if (!war.relief) c.natoReliefArrived = war.alliesFromHour === 0;
  landUnits(c);
}

function formationOf(c: CampaignState, g: UnitGroupFile): GroundFormation {
  const front = c.fronts.find((f) => f.id === g.front);
  const field = c.airfields.find((a) => a.id === g.airfield);
  const own = g.side === 'own';
  const place = g.oneOf ? g.oneOf[Math.floor(new Rng((c.seed * 31 + planOf(c).units.indexOf(g) * 7919) >>> 0 || 1).next() * g.oneOf.length)] : g.at;
  const at = place ? { x: place[0], y: place[1] } : field ? { x: field.x + 1_200, y: field.y - 1_600 } : front ? frontPosition(front) : { x: 0, y: 0 };
  const units = g.units.map((u, i): PersistentUnit => {
    const { type, name, at: place, headingDeg = 270 } = typeof u === 'string' ? { type: u } as Exclude<UnitGroupFile['units'][number], string> : u;
    // In rows of four, 60 m apart, unless the file says where each stands.
    const [dx, dy] = place ?? [(i % 4) * 60 - 90, Math.floor(i / 4) * 60];
    return { uid: `${g.id}-${i + 1}`, typeId: type, ...(name ? { hullName: name } : {}), dx, dy, headingDeg, destroyed: false };
  });
  const fm: GroundFormation = {
    id: g.id, name: g.name, faction: own ? 'nato' : 'soviet', kind: g.kind === 'column' ? 'armour-column' : g.kind === 'sam' ? 'sam-battery' : 'site',
    frontId: g.front ?? '', ...(field ? { airfieldId: field.id } : {}), x: at.x, y: at.y, units,
  };
  if (g.kind === 'column' && front) {
    front.active = true;
    if (own) front.natoStrength = Math.min(100, front.natoStrength + (g.strength ?? 30));
    fm.routeProgressPct = own ? Math.min(99.5, front.progressPct + (front.progressPct > 98 ? 0.3 : 1)) : front.progressPct;
    alignColumnAlongRoute(fm, front.route, fm.routeProgressPct, own ? -1 : 1, 46);
  }
  return fm;
}

/** What the enemy flies now, if the plan says so. */
export const enemyAirNow = (c: CampaignState): WarPlan['enemyAir'][number] | undefined => planOf(c).enemyAir.filter((e) => e.fromHour <= c.elapsedHours).at(-1);

/** Put the groups on the map whose hour has come. */
export function landUnits(c: CampaignState, events?: string[]): void {
  const { units } = planOf(c);
  const air = enemyAirNow(c);
  if (air && air.fromHour !== c.enemyAirHour) {
    c.enemyAirHour = air.fromHour;
    for (const [id, entry] of Object.entries(c.sovietAir)) if (entry) entry.available = air.aircraft[id] ?? 0;
  }
  const gone = units.filter((g) => g.untilHour !== undefined && g.untilHour <= c.elapsedHours).map((g) => g.id);
  if (gone.length > 0) c.formations = c.formations.filter((f) => !gone.includes(f.id));
  for (const g of units) {
    if (gone.includes(g.id) || (g.fromHour ?? 0) > c.elapsedHours || c.arrived?.includes(g.id)) continue;
    (c.arrived ??= []).push(g.id);
    const fm = formationOf(c, g);
    // More of a column that is already on that road drives with it.
    const lead = g.kind === 'column' ? c.formations.find((f) => f.kind === 'armour-column' && f.faction === fm.faction && f.frontId === fm.frontId && liveCount(f.units) > 0) : undefined;
    const front = c.fronts.find((f) => f.id === fm.frontId);
    if (lead && front) {
      lead.units.push(...fm.units);
      alignColumnAlongRoute(lead, front.route, lead.routeProgressPct ?? front.progressPct, fm.faction === 'nato' ? -1 : 1, 46);
    } else c.formations.push(fm);
    events?.push(g.news ?? `${g.name} ${g.side === 'own' ? 'has arrived' : 'has been sighted'}.`);
  }
}

/** What the clock brings in a war with a plan, between `from` and now. */
export function stepPlan(c: CampaignState, from: number, events: string[]): void {
  const { war } = theaterPackById(c.packId);
  if (war.kind === 'exercise') {
    const day = (h: number): number => Math.floor((h + CAMPAIGN_START_ZULU - war.resetsAtZulu) / 24);
    if (day(c.elapsedHours) > day(from)) putBack(c, events);
  }
  if (!war.relief && !c.natoReliefArrived && war.alliesFromHour !== null && c.elapsedHours >= war.alliesFromHour) {
    c.natoReliefArrived = true;
    events.push('Allied fighters and strike aircraft have arrived and fly with you from now on.');
  }
  landUnits(c, events);
}

/** The evening of an exercise: everybody who was hit is back, the targets stand again and the lines are where they were. */
function putBack(c: CampaignState, events: string[]): void {
  const fresh = newCampaignForPack(c.packId ?? 'iceland-1986', { difficulty: c.difficulty, seed: c.seed, tempo: c.campaignTempo });
  noteGoals(c);
  const keep = ['airfields', 'taskForces', 'formations', 'sovietAir', 'natoAir', 'supply', 'intel', 'ordnanceDepot', 'arrived', 'enemyAirHour'] as const;
  for (const k of keep) Object.assign(c, { [k]: fresh[k] });
  for (const f of c.fronts) Object.assign(f, { ...fresh.fronts.find((x) => x.id === f.id), delayPct: undefined });
  c.scars = [];
  c.bridges = undefined;
  const sq = c.squadron;
  sq.airframesAvailable = sq.airframesMax;
  sq.maintenanceQueue = [];
  for (const p of sq.roster ?? []) p.status = 'active';
  if (c.hostilitiesOpen) for (const tf of c.taskForces) tf.spotted = true;
  events.push('End of the day\'s flying. Everybody who was hit is back, and the targets are set up again for tomorrow.');
}

/** No talk of a relief force in a war where none is on its way. */
export const withoutRelief = (c: Pick<CampaignState, 'packId'>, text: string): string => (planOf(c).relief ? text
  : text.replace(/ \(-\d+h Relief ETA\)| and accelerate NATO Relief \(-\d+h ETA\)| \(Relief ETA -\d+h\)|(;|,| &| and cuts)?( NATO)? Relief ETA (by |[-+])\d+h/g, ''));

// ---- What wins and what loses ----

const KINDS: Readonly<Record<string, GroundFormation['kind']>> = { columns: 'armour-column', sams: 'sam-battery', sites: 'site' };

/** How much of something the enemy had and still has, with what has yet to arrive. */
function strengthOf(c: CampaignState, what: string): { left: number; of: number } {
  const count = (units: readonly PersistentUnit[]): { left: number; of: number } => ({ left: liveCount(units), of: units.length });
  if (what === 'ships') return count(c.taskForces.flatMap((t) => t.ships));
  const fields = c.airfields.filter((a) => (what === 'airfields' ? planOf(c).airfields[a.id]?.side === 'enemy' || a.owner === 'soviet' : a.id === what));
  if (fields.length > 0) return { left: fields.filter((a) => a.owner === 'soviet' && a.operational).length, of: fields.length };
  const tf = c.taskForces.find((t) => t.id === what);
  if (tf) return count(tf.ships);
  const kind = KINDS[what];
  const here = count(c.formations.filter((f) => (kind ? f.kind === kind && f.faction === 'soviet' : f.id === what)).flatMap((f) => f.units));
  const coming = planOf(c).units
    .filter((g) => !c.arrived?.includes(g.id) && g.side === 'enemy' && (kind ? KINDS[`${g.kind}s`] === kind : g.id === what))
    .reduce((n, g) => n + g.units.length, 0);
  return { left: here.left + coming, of: here.of + coming };
}

/** Is it true now? `note` says how far it is. */
function look(c: CampaignState, g: GoalFile): { done: boolean; note: string } {
  const tests: boolean[] = [];
  let note = '';
  const upTo = (have: number, want: number): void => { tests.push(have >= want); if (want > 1) note = ` (${Math.min(have, want)} of ${want})`; };
  if (g.destroy !== undefined) {
    const s = strengthOf(c, g.destroy);
    const want = Math.ceil(s.of * (g.share ?? 1) - 1e-6);
    if (s.of === 0) tests.push(false);
    else upTo(s.of - s.left, want);
  }
  const owner = (id: string): string | undefined => c.airfields.find((a) => a.id === id)?.owner;
  if (g.ownField !== undefined) tests.push(owner(g.ownField) === 'nato');
  if (g.enemyField !== undefined) tests.push(owner(g.enemyField) === 'soviet');
  if (g.front) {
    const pct = c.fronts.find((f) => f.id === g.front!.id)?.progressPct ?? 0;
    tests.push(pct >= (g.front.atLeast ?? 0) && pct <= (g.front.atMost ?? 100));
  }
  if (g.airKills !== undefined) upTo(c.score.airKills, g.airKills);
  if (g.sorties !== undefined) upTo(c.score.sortiesFlown, g.sorties);
  if (g.flights !== undefined) upTo(c.flightsFlown?.length ?? 0, g.flights === 'all' ? planOf(c).flights.filter((f) => !f.when).length : g.flights);
  if (g.survived !== undefined) upTo(c.tally?.survived ?? 0, g.survived);
  if (g.successes !== undefined) upTo(c.tally?.successes ?? 0, g.successes);
  if (g.airframesBelow !== undefined) tests.push(c.squadron.airframesAvailable + (c.squadron.maintenanceQueue?.length ?? 0) < g.airframesBelow);
  if (g.hour !== undefined) tests.push(c.elapsedHours >= g.hour);
  if (g.flag !== undefined) tests.push(Boolean(c.storyFlags?.[g.flag]));
  return { done: tests.length > 0 && tests.every(Boolean), note };
}

/** In an exercise the targets stand again the next morning, so what has been done once counts. */
function noteGoals(c: CampaignState): void {
  const { war } = theaterPackById(c.packId);
  if (war.kind !== 'exercise') return;
  war.goals?.win.forEach((g, i) => { if (!c.goalsMet?.includes(i) && look(c, g).done) (c.goalsMet ??= []).push(i); });
}

export function goalList(c: CampaignState): Array<{ done: boolean; text: string }> {
  return (planOf(c).goals?.win ?? []).map((g, i) => {
    const now = look(c, g);
    const done = now.done || Boolean(c.goalsMet?.includes(i));
    return { done, text: done ? g.text : `${g.text}${now.note}` };
  });
}

/** The end of a war with goals of its own. */
export function decideByGoals(c: CampaignState, pack: TheaterPackDescriptor): void {
  const { war } = pack;
  const { goals } = war;
  if (!goals) return;
  noteGoals(c);
  const end = (status: CampaignState['status'], reason: string): void => { c.status = status; c.statusReason = reason; };
  const lose: GoalFile[] = goals.lose ?? pack.fronts.filter((f) => !f.holds).map((f) => ({ text: `The enemy has reached the end of the ${f.title}`, front: { id: f.id, atLeast: 100 } }));
  const lost = lose.find((g) => look(c, g).done);
  if (lost) return end('defeat', goals.lost ?? `DEFEAT. ${lost.text}.`);
  const list = goalList(c);
  if (list.length > 0 && list.every((g) => g.done)) return end('victory', goals.won ?? `VICTORY. ${list.map((g) => `${g.text}: done`).join('. ')}.`);
  if (war.endsAtHour === null || c.elapsedHours < war.endsAtHour) return;
  const done = list.filter((g) => g.done).length;
  end(war.atTheEnd === 'ceasefire' ? 'stalemate' : war.atTheEnd, goals.ended ?? `${war.kind === 'exercise' ? 'END OF THE EXERCISE' : 'THE FIGHTING HAS STOPPED'}. ${done} of ${list.length} goals were reached.`);
}

// ---- Flights with a briefing of their own ----

const LOADOUT: Readonly<Record<FlightFile['kind'], string>> = {
  RECON: 'bvr-skyflash', 'ANTI-SHIP': 'maritime-strike', 'AIRFIELD-STRIKE': 'strike-lgb', SEAD: 'sead-alarm', 'GROUND-ATTACK': 'cas-maverick', 'FIGHTER-SWEEP': 'bvr-skyflash',
};
export const flightMissionId = (id: string): string => `plan-${id}`;

function placeOf(c: CampaignState, target: FlightFile['target']): { x: number; y: number; name: string; focusId: string } | null {
  if (typeof target !== 'string') return { x: target[0], y: target[1], name: 'Target area', focusId: 'area' };
  const field = c.airfields.find((a) => a.id === target);
  const at = c.taskForces.find((t) => t.id === target) ?? c.formations.find((f) => f.id === (field?.owner === 'soviet' ? `airhead-${target.toLowerCase()}` : target)) ?? field;
  return at ? { x: at.x, y: at.y, name: field?.name ?? at.name, focusId: at.id } : null;
}

/** The flights that can be flown now, in the order of the file. */
export function plannedFlights(c: CampaignState): GeneratedMission[] {
  const pack = theaterPackById(c.packId);
  const flown = c.flightsFlown ?? [];
  const home = c.airfields.find((a) => a.id === pack.homeBase)!;
  const out: GeneratedMission[] = [];
  for (const f of pack.war.flights) {
    const extra = f.when === 'shot-down';
    // There for the afternoon after, and not twice in a row.
    if (extra && (c.shotDownHour == null || c.elapsedHours > c.shotDownHour + 5)) continue;
    if ((!extra && flown.includes(f.id)) || c.elapsedHours < (f.fromHour ?? 0) || c.elapsedHours > (f.untilHour ?? Infinity) || f.after?.some((id) => !flown.includes(id))) continue;
    const at = placeOf(c, f.target);
    if (!at) continue;
    const dist = Math.max(1, Math.hypot(home.x - at.x, home.y - at.y));
    const back = Math.min(42_000, dist * 0.48) / dist;
    const name = f.targetName ?? at.name;
    out.push({
      id: flightMissionId(f.id), turn: c.turn, kind: f.kind as MissionKind, title: f.title, summary: f.summary, briefing: f.briefing, aircraft: 'tsr2',
      recommendedLoadout: f.loadout ?? LOADOUT[f.kind], homeAirfield: pack.homeBase, weather: c.weather, timeOfDay: c.timeOfDay,
      targetX: at.x, targetY: at.y, targetName: name,
      ipX: Math.round(f.ip?.[0] ?? at.x + (home.x - at.x) * back), ipY: Math.round(f.ip?.[1] ?? at.y + (home.y - at.y) * back),
      transitAltFt: f.transitAltFt ?? 15_000, focusId: at.focusId,
      ...(f.via ? { via: f.via } : {}), ...(f.home ? { home: f.home } : {}), ...(f.with ? { with: f.with } : {}), ...(f.onTimeS !== undefined ? { onTimeS: f.onTimeS } : {}),
      primaryTarget: { kind: f.kind, name, x: at.x, y: at.y, focusId: at.focusId, detail: f.summary }, secondaryTarget: null,
    });
  }
  return out;
}

const flightOf = (c: CampaignState, missionId: string): FlightFile | undefined => planOf(c).flights.find((x) => flightMissionId(x.id) === missionId);

/** How a planned flight went, once it has been judged. */
export function tallyFlight(c: CampaignState, report: SortieReport, outcome: TurnDebrief['outcome']): void {
  const f = flightOf(c, report.missionId);
  if (!f) return;
  const dead = Boolean(report.exercise?.deaths.length);
  const extra = Boolean(f.when);
  c.shotDownHour = dead && !extra ? c.elapsedHours : null;
  if (extra) return;
  c.tally ??= { survived: 0, successes: 0 };
  if (!dead && !report.playerCrashed) c.tally.survived++;
  if (outcome === 'SUCCESS') c.tally.successes++;
}

/** Hour of the next flight, if the campaign goes from flight to flight and there is nothing to fly now. */
export function nextFlightHour(c: CampaignState): number | null {
  const { war } = theaterPackById(c.packId);
  if (!war.jumpToFlights || c.status !== 'active' || plannedFlights(c).length > 0) return null;
  const hours = war.flights.filter((f) => !f.when && !c.flightsFlown?.includes(f.id)).map((f) => f.fromHour ?? 0).filter((h) => h > c.elapsedHours);
  return hours.length > 0 ? Math.min(...hours) : war.endsAtHour;
}

/** The player has flown one of them. */
export function noteFlight(c: CampaignState, missionId: string): void {
  const f = flightOf(c, missionId);
  if (f && !f.when && !c.flightsFlown?.includes(f.id)) (c.flightsFlown ??= []).push(f.id);
}
