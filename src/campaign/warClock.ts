import { hotHour, stepPlan } from './warPlan';
import { supplyPools } from '../sim/weaponRegistry';
import { Rng } from '../sim';
import { buildTheaterAto, resolveOffscreenAtoTurn } from './ato';
import { repairBridges } from './bridges';
import { sovietOrder, takeStandingCover } from './columnOrders';
import { refreshCampaignWeather } from './campaignWeather';
import { firstLight, sovietPace } from './daylight';
import { applyEnding } from './endings';
import { breakDowns } from './roadMarch';
import { standing, stepScars } from './scars';
import { orderAirlift, stepBatteries } from './samSites';
import { flySquadronSortie } from './squadronStrike';
import { closeUpFleet, sendEmptyShipsHome } from './sovietReaction';
import {
  alignColumnAlongRoute, computeNatoAirSuperiorityPct, deductSovietAircraft, ensureSovietSupplyConvoys, fighterStageHour, isNatoInContactWithFront,
  formatCampaignClockForState, liveCount, offloadAmphibiousWave, placeUnitsHeldAtBridges, spawnCapturedAirfieldFacilities,
  spawnNatoReliefFormations, spawnVdvAirhead, stageAirheadAircraft, depotLine,
} from './state';
import { evaluateStoryEvents } from './storyEvents';
import { aboutCount } from './intel';
import { columnLoads, convoyEtaHour, convoyTransports, feedColumn, resolveSubmarineAttack, runSupplyShips, supplyOrder } from './supply';
import { campaignTempoById, difficultyById } from './theater';
import { frontDef, theaterPackById, type TheaterPackDescriptor } from './theaterPacks';
import { RATE_HOURS, fightFronts, fine, marchFronts, stepSieges, type WarNotes } from './warMarch';
import { newsSince, warDigest } from './warNews';
import { hullOf, NATO_TRANSPORT_IDS, routeLengthKm, type CampaignState, type OrdnanceDepot, type PersistentUnit, type WarClock } from './types';

// The war clock (ADR-066). Everything that is not the player's own flight happens here, in steps of five minutes: in the ops room, while the
// crew sleeps and during a flight. Movement, repairs and arrivals follow the clock. What used to be decided once per three-hour turn (dice,
// losses, stores) still falls once in every three hours, a "watch", each at a time of its own within it, so that the war keeps its balance.

export const STEP_MIN = 5;
export const WATCH_H = RATE_HOURS;
/** In a landing the fleet crosses the 12-mile line 12 hours after the war's clock starts, and the watches count from there. */
export const HOT_HOUR = 12;
const KT_M_PER_H = 1852;
/** Fatigue a crew sleeps off in an hour. */
const REST_PCT_PER_H = 10.5;
/** What a column gains in a watch when it knows where the bombers are. */
const RUSH_PCT = 3;

export interface StepOptions {
  /** The player is in the air: the vehicles on the road are driven in the flight, the crew gets no rest, and the story waits. */
  flying?: boolean;
  /** The columns stand still until this hour: that part of their march happened in the flight. */
  marchFromHour?: number;
  /** The crew is asleep, so it rests even while the jet is being turned round. */
  resting?: boolean;
  /** No dice this time (they would have hit something the player can see). */
  noDice?: boolean;
  /** The other crews' strikes are flown in the player's flight, so there are no dice for them. */
  strikesFlown?: boolean;
  /** Places of vehicles in the player's flight, in percent of the road. */
  fromPct?: (u: PersistentUnit) => number | undefined;
}

export const warOf = (c: CampaignState): WarClock => (c.war ??= { news: [] });

/** The number of the watch, which seeds the dice and paces the story: 1 before the shooting, then one more every three hours. */
export const watchNumber = (hour: number, hot = HOT_HOUR): number => (hour < hot ? 1 : 2 + Math.floor((hour - hot) / WATCH_H + 1e-6));

/** Loads of stores that a captured airfield takes to become a fighter base. */
const FIGHTER_BASE_LOADS = 2;

/** The fraction of the airlift still flying, by number of transports. */
export function airliftShare(c: CampaignState): number {
  const inv = c.natoAir;
  if (!inv) return 1;
  const left = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].available, 0);
  const initial = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].initial, 0);
  return initial > 0 ? left / initial : 0;
}

/** Aircrews the squadron keeps besides the player's own. */
const CREWS_WANTED = 5;
const CREW_REPLACEMENT_HOURS = 24;
const REPLACEMENT_NAMES = ['P. Whitworth', 'J. Okafor', 'S. Brennan', 'T. Ashcroft', 'L. Fraser', 'N. Hollis', 'E. Marwood', 'K. Doyle', 'W. Sethi', 'B. Lockyer'];

/** While the squadron is short of crews, a new one arrives from the UK every day that Keflavík is open. */
function replaceCrews(c: CampaignState, out: WarNotes): void {
  const roster = c.squadron.roster;
  if (!roster) return;
  const active = roster.filter((p) => !p.isPlayer && p.status === 'active').length;
  if (active >= CREWS_WANTED) {
    c.squadron.nextCrewHour = null;
    return;
  }
  if (c.squadron.nextCrewHour === undefined || c.squadron.nextCrewHour === null) {
    c.squadron.nextCrewHour = c.elapsedHours + CREW_REPLACEMENT_HOURS;
    return;
  }
  const open = c.airfields.some((a) => a.id === theaterPackById(c.packId).homeBase && a.owner === 'nato' && a.operational);
  if (!open || c.elapsedHours < c.squadron.nextCrewHour) return;
  const n = roster.length + 1;
  // The roster starts with six, so the first replacement is number seven.
  const name = REPLACEMENT_NAMES[Math.max(0, n - 7) % REPLACEMENT_NAMES.length]!;
  roster.push({ id: `p-${n}`, callsign: `${theaterPackById(c.packId).forces.strikePackage.roles.strike.callsignPrefix} ${n}`, rank: 'Fg Off', name, status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] });
  out.events.push(`REPLACEMENT CREW: Fg Off ${name} and navigator have joined the detachment from the UK.`);
  c.squadron.nextCrewHour = active + 1 < CREWS_WANTED ? c.elapsedHours + CREW_REPLACEMENT_HOURS : null;
}

type Dice = 'clash' | 'air' | 'luck' | 'ships' | 'story' | 'stores';
const DICE_ORDER: readonly Dice[] = ['clash', 'air', 'luck', 'ships', 'story', 'stores'];

/** When in its watch this kind of dice falls. The trucks keep a timetable. */
function diceHour(c: CampaignState, kind: Dice, watch: number): number {
  const start = hotHour(c) + (watch - 2) * WATCH_H;
  if (kind === 'stores') return start + WATCH_H - 0.01;
  return start + 0.05 + new Rng((c.seed * 131 + watch * 7919 + DICE_ORDER.indexOf(kind) * 104729) >>> 0 || 1).next() * (WATCH_H - 0.1);
}

/** Take the war on to `toHour`, in place. Stops early if the war ends. */
export function advanceWar(c: CampaignState, toHour: number, out: WarNotes, opts: StepOptions = {}): void {
  const war = warOf(c);
  const end = Math.round(toHour * 60);
  while (c.status === 'active' && Math.round(c.elapsedHours * 60) < end) {
    const m = Math.round(c.elapsedHours * 60);
    const next = Math.min(end, (Math.floor(m / STEP_MIN) + 1) * STEP_MIN);
    const before = warDigest(c);
    const stood = standing(c);
    step(c, m / 60, next / 60, out, opts);
    stepScars(c, stood);
    war.news = [...war.news, ...newsSince(before, c)].slice(-NEWS_KEPT);
  }
  settle(c);
}
const NEWS_KEPT = 60;

function step(c: CampaignState, from: number, to: number, out: WarNotes, opts: StepOptions): void {
  const war = warOf(c);
  const hours = to - from;
  const pack = theaterPackById(c.packId);
  c.elapsedHours = to;
  const clock = formatCampaignClockForState(c);
  c.turn = Math.max(c.turn, watchNumber(to, hotHour(c)));
  c.day = clock.day;
  c.timeOfDay = clock.timeOfDay;
  c.phase = c.turn <= 2 ? 1 : c.turn <= 5 ? 2 : c.turn <= 9 ? 3 : 4;
  if (Math.floor(from) !== Math.floor(to)) {
    refreshCampaignWeather(c);
    replaceCrews(c, out);
  }
  if (!opts.flying && (opts.resting || from >= (war.readyHour ?? 0))) {
    c.squadron.fatiguePct = Math.max(0, (c.squadron.fatiguePct ?? 0) - REST_PCT_PER_H * hours);
    if (c.squadron.fatiguePct <= 10) c.squadron.consecutiveSorties = 0;
  }
  if (!c.hostilitiesOpen) {
    if (to >= hotHour(c)) openHostilities(c, out);
    else approach(c, from, hours);
    if (pack.war.given) { stepPlan(c, from, out.events); applyEnding(c, pack); }
    return;
  }

  const known = new Set(c.formations.flatMap((f) => f.units.map((u) => u.uid)));
  airfieldsAndReliefs(c, clock.zuluTime, out);
  moveShips(c, hours, out);
  turnJetsRound(c, out);
  stepSieges(c, hours, out);
  for (const b of repairBridges(c, hours)) {
    out.events.push(`BRIDGE OPEN AGAIN: engineers have put a panel bridge over the ${b.river}. Heavy traffic is crossing.`);
  }
  const march = opts.flying || from < (opts.marchFromHour ?? 0) - 1e-6 ? 0 : hours / RATE_HOURS;
  for (const f of c.fronts) {
    if (march > 0 && f.active && to <= (war.rush?.[f.id] ?? 0) && columnLoads(c, f.id) > 0) f.progressPct = fine(Math.min(97, f.progressPct + RUSH_PCT * march));
  }
  // What has just landed starts from the beach.
  marchFronts(c, hours, march, out, (u) => opts.fromPct?.(u) ?? (known.has(u.uid) ? undefined : 0));

  if (!opts.noDice) {
    for (const kind of DICE_ORDER) {
      const at = diceHour(c, kind, watchNumber(from, hotHour(c)));
      if (c.status === 'active' && at > from && at <= to) roll(c, kind, out, opts);
    }
  }
  if (pack.war.given) stepPlan(c, from, out.events);
  applyEnding(c, pack);
}

/** Before the shooting: the fleet comes in from 200 miles out, so that it is off the coast when the clock says so. */
function approach(c: CampaignState, from: number, hours: number): void {
  const { fleet } = theaterPackById(c.packId).forces;
  const share = hours / (hotHour(c) - from);
  for (const tf of c.taskForces) {
    const to = fleet[tf.id]?.atWar;
    if (!to) continue;
    tf.x = Math.round(tf.x + (to[0] - tf.x) * share);
    tf.y = Math.round(tf.y + (to[1] - tf.y) * share);
  }
}
/** The fleet crosses the 12-mile line and paratroops take the first airfield. */
export function openHostilities(c: CampaignState, out: WarNotes): void {
  const pack = theaterPackById(c.packId);
  c.hostilitiesOpen = true;
  c.territorialWatersBreached = true;
  c.squadron.sortieTempo = 'surge';
  for (const tf of c.taskForces) {
    tf.spotted = true;
    const at = pack.forces.fleet[tf.id]?.atWar;
    if (!at) continue;
    [tf.x, tf.y] = at;
    // The missile ships anchor to cover the landing; the third group stays out at sea.
    tf.anchored = pack.war.landing && tf.id !== 'tf-kpug';
  }
  closeUpFleet(c);
  out.events.push(pack.words.hot);
  if (pack.war.landing) startLanding(c, pack);
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
}

/** The first boats get their hour, and paratroops come down at the airhead. */
function startLanding(c: CampaignState, pack: TheaterPackDescriptor): void {
  const tp = campaignTempoById(c.campaignTempo);
  const deso = c.taskForces.find((t) => t.id === 'tf-deso')!;
  const baseDesoDelay = c.war?.reconDone ? 6 : 3;
  deso.nextOffloadHour = firstLight(c, c.elapsedHours + Math.max(2, Math.round(baseDesoDelay * tp.sovietClockScale)));

  spawnVdvAirhead(c, 'seized');
  c.lastLuckNote = c.war?.reconDone ? pack.words.luckPictures : pack.words.luckNoPictures;
}

function airfieldsAndReliefs(c: CampaignState, zulu: string, out: WarNotes): void {
  const pack = theaterPackById(c.packId);
  for (const af of c.airfields) {
    if (af.owner !== 'soviet') continue;
    if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null && c.elapsedHours >= af.repairCompleteHour) {
      const frontId: string = (pack.fronts.find((f) => f.base === af.id) ?? pack.fronts[0])?.id ?? '';
      // The fighters that were caught there fly again at once. Without fuel it starts over with the transports.
      const again = af.stageBeforeCut === 'fighter-ops';
      delete af.stageBeforeCut;
      spawnCapturedAirfieldFacilities(c, af, frontId, again ? 'fighter-ops' : 'supplying');
      orderAirlift(c, af);
      if (again) out.events.push(`RUNWAY REPAIRED (${zulu}): Soviet engineers have cleared a strip at ${af.name} (${af.id}). The ${pack.airheadAir.fighterText} fighters that sat there are flying again.`);
      else out.events.push(`RUNWAY REPAIRED (${zulu}): Soviet BAO engineers patched ${af.name} (${af.id})! VTA airlift & ${pack.airheadAir.supplyingText} ops resumed — re-strike to crater again!`);
    } else if (af.operational && af.stageNextHour !== null && c.elapsedHours >= af.stageNextHour) {
      if (af.airheadStage === 'seized') {
        af.airheadStage = 'supplying';
        af.stageNextHour = fighterStageHour(c, af);
        stageAirheadAircraft(c, af.id, 'supplying');
        orderAirlift(c, af);
        out.events.push(`SOVIET AIRHEAD STAGING (${af.id}): An-22 & Il-76MD airlift delivered fuel & ground crews — ${pack.airheadAir.supplyingText} now flying from ${af.id}!`);
      } else if (af.airheadStage === 'supplying' && (c.supply?.ashoreLoads ?? FIGHTER_BASE_LOADS) < FIGHTER_BASE_LOADS) {
        af.stageNextHour = c.elapsedHours + 3;
        out.events.push(`${af.id} IS SHORT OF FUEL: the ${pack.airheadAir.fighterText} fighters cannot move in until ships and trucks bring more.`);
      } else if (af.airheadStage === 'supplying') {
        if (c.supply) c.supply.ashoreLoads -= FIGHTER_BASE_LOADS;
        af.airheadStage = 'fighter-ops';
        af.stageNextHour = null;
        stageAirheadAircraft(c, af.id, 'fighter-ops');
        out.events.push(`SOVIET FIGHTER BASE ACTIVE (${af.id}): One-way ferry flights completed — ${pack.airheadAir.fighterText}${af.id === pack.siegeBase && pack.airheadAir.siege.length > 0 ? ' (+ MiG-31)' : ''} now contesting skies from ${af.id}!`);
      }
    }
  }

  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  if (!pack.war.relief) return;
  // Its own dice, so the rest of the war falls the same with or without a submarine.
  for (const v of c.natoConvoys ?? []) resolveSubmarineAttack(c, v, new Rng(c.seed * 31 + (v.id === 'nato-convoy-2' ? 2 : 1)), out.events, out.impacts);
  const firstBrigade = (share: number): void => {
    c.natoReliefArrived = true;
    out.events.push(`Allied F-15C Eagles have flown in to ${pack.homeBase} to reinforce the air patrol.`);
    const reliefStrength = Math.round((c.natoAirSuperiorityPct >= 65 ? 38 : c.natoAirSuperiorityPct >= 48 ? 28 : 20) * share);
    for (const f of c.fronts) f.natoStrength = reliefStrength;
    spawnNatoReliefFormations(c, false);
    const axisName = pack.words.reliefPort;
    const missing = share < 1 ? ` ${Math.round((1 - share) * 100)}% of the brigade was lost at sea.` : '';
    out.events.push(`T+${Math.floor(c.elapsedHours)}h MILESTONE — NATO RELIEF BRIGADE ARRIVAL: the relief reached ${axisName} and its columns are rolling forward (NATO Ground Strength: ${reliefStrength}% — boosted by ${c.natoAirSuperiorityPct}% air superiority)!${missing}`);
    out.impacts.push(`NATO Marine Relief arrived at T+${Math.floor(c.elapsedHours)}h (${reliefStrength}% strength), advancing from ${pack.capitalName}!`);
  };
  const secondBrigade = (share: number): void => {
    c.war!.secondBrigade = true;
    const addStr = Math.round((c.natoAirSuperiorityPct >= 60 ? 30 : 20) * share);
    for (const f of c.fronts) f.natoStrength = Math.min(70, f.natoStrength + addStr);
    // With help on the way they go forward again.
    for (const fm of c.formations) fm.riverLine = undefined;
    spawnNatoReliefFormations(c, true);
    out.events.push(`T+${Math.floor(c.elapsedHours)}h MILESTONE — NATO 2ND BRIGADE REINFORCEMENTS: Follow-on mechanized echelon rolled out of ${pack.capitalName} (+${addStr}% ground strength)!`);
  };
  if (c.status === 'active' && (c.natoConvoys?.length ?? 0) > 0) {
    for (const v of c.natoConvoys!) {
      if (v.landed || c.elapsedHours < convoyEtaHour(c, v)) continue;
      v.landed = true;
      const share = convoyTransports(v).length / v.ships.filter((s) => s.typeId === 'ship-nato-transport').length;
      if (share === 0 || (v.id === 'nato-convoy-1' && c.natoReliefArrived)) continue;
      if (v.id === 'nato-convoy-2' && c.natoReliefArrived) secondBrigade(share);
      else firstBrigade(share);
    }
  } else if (c.status === 'active') {
    // No sea road in this theater: the relief comes on the clock.
    if (!c.natoReliefArrived && c.elapsedHours >= c.natoReliefEtaHour) firstBrigade(1);
    else if (c.natoReliefArrived && !c.war!.secondBrigade && c.elapsedHours >= c.natoReliefEtaHour + 24) secondBrigade(1);
  }
}

function moveShips(c: CampaignState, hours: number, out: WarNotes): void {
  const pack = theaterPackById(c.packId);
  const homeRad = (pack.fleetHomeHeadingDeg * Math.PI) / 180;
  for (const tf of c.taskForces) {
    // What is on fire limps home at 10 knots.
    const limpM = 10 * KT_M_PER_H * hours;
    for (const s of tf.ships) {
      if (s.destroyed || !s.withdrawing) continue;
      s.worldX = Math.round((s.worldX ?? tf.x + s.dx) + limpM * Math.sin(homeRad));
      s.worldY = Math.round((s.worldY ?? tf.y + s.dy) + limpM * Math.cos(homeRad));
      s.headingDeg = pack.fleetHomeHeadingDeg;
      s.burning = true;
    }

    if (liveCount(tf.ships) === 0) continue;
    if (tf.role === 'amphibious') sendEmptyShipsHome(c, tf, out.events);
    // Steam underway task force realistic distance along vector to its destination
    const dx = tf.destX - tf.x;
    const dy = tf.destY - tf.y;
    const remDist = Math.hypot(dx, dy);
    if (remDist > 50) {
      const steamDist = (tf.speedKt ?? (tf.role === 'amphibious' ? 16 : 18)) * KT_M_PER_H * hours;
      const moveFrac = Math.min(1, steamDist / remDist);
      tf.x = Math.round(tf.x + dx * moveFrac);
      tf.y = Math.round(tf.y + dy * moveFrac);
    }
    if (tf.role !== 'carrier' && Math.hypot(tf.destX - tf.x, tf.destY - tf.y) <= 12_000) tf.anchored = true;

    if (tf.role === 'amphibious' && tf.nextOffloadHour !== null && c.elapsedHours >= tf.nextOffloadHour) {
      const res = offloadAmphibiousWave(c, tf);
      if (res.landingCraftLeft > 0) {
        out.events.push(
          tf.offloadWaves === 1
            ? `AMPHIBIOUS LANDING AT ${pack.beachheadBase}: ${res.landingCraftLeft} landing ships and craft put the ${pack.words.marines} Naval Infantry Brigade (${res.unitsAdded} troop & vehicle units) ashore! Zero NATO ground forces oppose their push toward ${pack.capitalName}!`
            : `FOLLOW-ON LANDING WAVE #${tf.offloadWaves}: Surviving landing craft (${res.landingCraftLeft} afloat) offloaded +${res.unitsAdded} fresh Naval Infantry & armour units at ${pack.beachheadBase}!`,
        );
      } else {
        out.events.push('Soviet amphibious offload HALTED — all landing ships & craft were sunk offshore!');
      }
    }
  }

  runSupplyShips(c, out.events, false);
  stepBatteries(c, out.events);
}

/** Battle-damaged jets come back, and deliveries of weapons and aircraft arrive where the theater pack has them. */
function turnJetsRound(c: CampaignState, out: WarNotes): void {
  const pack = theaterPackById(c.packId);
  const tp = campaignTempoById(c.campaignTempo);
  if (c.squadron.maintenanceQueue && c.squadron.maintenanceQueue.length > 0) {
    const stillInMaint = [];
    for (const mq of c.squadron.maintenanceQueue) {
      if (c.elapsedHours >= mq.readyAtHour) {
        c.squadron.airframesAvailable = Math.min(c.squadron.airframesMax, c.squadron.airframesAvailable + 1);
        out.events.push(`MAINTENANCE COMPLETE: ${mq.callsign} repaired and returned to ${theaterPackById(c.packId).words.homeName} flight line (${c.squadron.airframesAvailable}/${c.squadron.airframesMax} ready).`);
      } else {
        stillInMaint.push(mq);
      }
    }
    c.squadron.maintenanceQueue = stillInMaint;
  }
  const maintCap = Math.max(1, c.squadron.airframesMax - (c.squadron.maintenanceQueue?.length ?? 0));
  if (pack.timedDeliveries && c.elapsedHours >= c.squadron.nextReplacementHour) {
    c.squadron.nextReplacementHour = c.elapsedHours + pack.timedDeliveries.everyHours;
    const bikfOpen = c.airfields.some((a) => a.id === pack.homeBase && a.owner === 'nato' && a.operational);
    if (bikfOpen) {
      if (c.ordnanceDepot) {
        const d = c.ordnanceDepot;
        const before = { ...d };
        const sc = tp.depotScale;
        const addD = (cur: number, capBase: number, addBase: number) =>
          Math.min(Math.round(capBase * Math.max(1, sc)), cur + Math.max(1, Math.round(addBase * sc)));
        for (const p of supplyPools()) d[p.id] = addD(d[p.id] ?? 0, p.airlift.cap, p.airlift.add);
        // With transports lost, less gets through.
        const share = airliftShare(c);
        if (share < 1) {
          for (const k of Object.keys(d) as Array<keyof OrdnanceDepot>) d[k] = Math.round((before[k] ?? 0) + ((d[k] ?? 0) - (before[k] ?? 0)) * share);
        }
        out.events.push(
          share > 0
            ? `${pack.words.airlift} AIRLIFT (C-141B / VC10)${share < 1 ? `, at ${Math.round(share * 100)}% strength` : ''}: ${pack.homeBase} Ordnance Depot restocked (${depotLine(d, ', ')}).`
            : `NO AIRLIFT SUPPLY: every transport has been lost. Nothing reached ${pack.homeBase}.`,
        );
      }
      if (c.squadron.airframesAvailable < maintCap) {
        c.squadron.airframesAvailable++;
        out.events.push(`UK FERRY REPLACEMENT: +1 BAC TSR-2 arrived at ${pack.homeBase} (${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes ready).`);
      }
    }
  }
}

function roll(c: CampaignState, kind: Dice, out: WarNotes, opts: StepOptions): void {
  const rng = new Rng((c.seed + c.turn * 97 + DICE_ORDER.indexOf(kind) * 7907) >>> 0);
  const flew = opts.flying === true || (warOf(c).landedHour !== undefined && c.elapsedHours - warOf(c).landedHour! < WATCH_H);
  if (kind === 'clash') fightFronts(c, rng, out);
  else if (kind === 'air') airWar(c, rng, flew, opts.strikesFlown ?? false, out);
  else if (kind === 'luck') friction(c, rng, out);
  else if (kind === 'ships') burnShips(c, out);
  else if (kind === 'stores') moveStores(c, out);
  else if (!flew) {
    // A flight is judged when it lands; a quiet watch has a story of its own.
    const res = evaluateStoryEvents(c, IDLE_REPORT, 'PARTIAL', rng);
    out.events.push(...res.theaterEvents);
    out.impacts.push(...res.strategicImpacts);
    if (res.triggered.length > 0) (out.stories ??= []).push(res);
  }
}
const IDLE_REPORT = {
  missionId: 'rest', kind: 'RECON' as const, destroyedUids: [], reconConfirmed: false, playerCrashed: false, landedAtAirfield: null, airKills: 0,
};

/** The other crews, the alert fighters and the Bears. */
function airWar(c: CampaignState, rng: Rng, flew: boolean, strikesFlown: boolean, out: WarNotes): void {
  if (!flew) { resolveOffscreenAtoTurn(c, buildTheaterAto(c), rng, out.events, out.impacts); return; }
  const diff = difficultyById(c.difficulty);
  // The other crews go in while the player flies too, unless they are in his sky already.
  if (!strikesFlown && c.sovietsKnowTsr2 !== undefined) flySquadronSortie(c, rng, out.events, out.impacts, 'flew');
  const lightnings = c.natoAir!['lightning-f6'].available > 0;
  if (c.sovietAir['tu-95'].available === 0 || !(c.natoReliefArrived || lightnings) || !rng.chance(0.45 * diff.alliedSkill)) return;
  if (deductSovietAircraft(c, 'tu-95', 1) === 0) return;
  const who = !c.natoReliefArrived ? 'RAF BAC Lightning F.6 QRA' : lightnings ? 'RAF BAC Lightning F.6 QRA & USAF 57th FIS F-15Cs' : 'USAF 57th FIS F-15Cs';
  const left = c.sovietAir['tu-95'].available;
  out.events.push(`${who} intercepted and downed 1× Soviet Tu-95RTs Bear-D (${left > 0 ? `${aboutCount(left)} thought to be left` : 'none left'}).`);
}

/** Strikes by the allies, the spy ship, a submarine: what neither side planned on. */
function friction(c: CampaignState, rng: Rng, out: WarNotes): void {
  const diff = difficultyById(c.difficulty);
  const { words } = theaterPackById(c.packId);
  const listener = c.taskForces.flatMap((tf) => tf.ships).find((s) => s.typeId === 'ship-balzam' && !s.destroyed);
  // Allied strike jets only come once the relief has.
  if (c.natoReliefArrived && c.natoAirSuperiorityPct >= 55 && c.status === 'active') {
    // Because the player broke the Soviet air/SAM umbrella, allied strike jets can safely hit exposed targets.
    const exposedCol = c.formations.find((fm) => fm.faction === 'soviet' && fm.kind === 'armour-column' && liveCount(fm.units) > 0);
    if (exposedCol && rng.chance(0.45 * diff.alliedSkill)) {
      const victim = exposedCol.units.find((u) => !u.destroyed);
      if (victim) {
        victim.destroyed = true;
        out.events.push(`ALLIED NATO SUPPORT (${c.natoAirSuperiorityPct}% Air Sup.): With Soviet SAM/carrier cover degraded, RAF Buccaneers struck ${exposedCol.name}, destroying 1× ${victim.typeId.toUpperCase()}!`);
      }
    }
  }
  const roll = rng.next();
  if (listener && roll < 0.20 * diff.lethalityScale) {
    const activeF = c.fronts.find((f) => f.active && columnLoads(c, f.id) > 0);
    if (activeF) {
      (c.war!.rush ??= {})[activeF.id] = c.elapsedHours + WATCH_H;
      c.lastLuckNote = `BAD LUCK / SIGINT LEAK: Balzam AGI ${hullOf(listener)} intercepted NATO ${words.homeName} scramble nets, letting Soviet columns push ahead through low cloud (+3% advance).`;
      out.events.push(c.lastLuckNote);
    }
  } else if (roll < 0.38) {
    const escortTarget = c.taskForces
      .flatMap((tf) => tf.ships)
      .find((s) => !s.destroyed && (s.typeId === 'ship-krivak' || s.typeId === 'ship-kashin' || s.typeId === 'ship-ondatra'));
    if (escortTarget && rng.chance((c.natoAirSuperiorityPct >= 55 ? 0.6 : 0.4) * diff.alliedSkill)) {
      escortTarget.destroyed = true;
      c.lastLuckNote = `FORTUNE OF WAR: Royal Navy submarine HMS Trafalgar penetrated the outer screen and torpedoed ${escortTarget.hullName ?? escortTarget.typeId}!`;
      out.events.push(c.lastLuckNote);
    }
  } else if (roll > 0.80) {
    c.lastLuckNote = `BAD LUCK: Heavy ${words.squalls} slowed ${words.homeName} turnaround crews while Soviet engineers cleared roadblocks ahead of their spearhead.`;
    out.events.push(c.lastLuckNote);
  }
}

/** Ships on fire get worse, until they sink or are out of reach. */
function burnShips(c: CampaignState, out: WarNotes): void {
  const { zuluTime } = formatCampaignClockForState(c);
  const { words } = theaterPackById(c.packId);
  for (const s of c.taskForces.flatMap((tf) => tf.ships)) {
    if (s.destroyed || !s.withdrawing) continue;
    s.damage = Math.min(1, (s.damage ?? 0.3) + 0.07);
    s.withdrawTurnsLeft = Math.max(0, (s.withdrawTurnsLeft ?? 1) - 1);
    const hull = s.hullName ?? s.typeId;
    if (s.damage >= 1) {
      s.destroyed = true;
      s.burning = false;
      s.withdrawing = false;
      if (s.typeId === 'ship-kiev') {
        for (const id of ['yak-38', 'ka-27'] as const) {
          const wing = c.sovietAir[id];
          wing.lost += wing.available;
          wing.available = 0;
          wing.base = 'TAKR Kiev (SUNK AT SEA)';
        }
      }
      out.events.push(`${zuluTime} — BURNING ${hull.toUpperCase()} CAPSIZED & SANK while ${words.withdrawing}!`);
      out.impacts.push(`${hull} succumbed to onboard fires while retreating — total hull loss!`);
    } else if (s.withdrawTurnsLeft <= 0) {
      s.destroyed = true;
      s.withdrawing = false;
      out.events.push(`${zuluTime} — Burning ${hull} ${words.clearedTheater} — permanently out of the battle!`);
    }
  }
}

/** The trucks have made their round: ships unload, columns fill up and use up, and what broke down on the way is left behind. */
function moveStores(c: CampaignState, out: WarNotes): void {
  const war = warOf(c);
  const pack = theaterPackById(c.packId);
  runSupplyShips(c, out.events, true);
  const pace = sovietPace(c, c.elapsedHours - WATCH_H, WATCH_H);
  for (const front of supplyOrder(c)) {
    if (!front.active) continue;
    const from = war.frontAt?.[front.id] ?? front.progressPct;
    (war.frontAt ??= {})[front.id] = front.progressPct;
    if (!c.formations.some((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === front.id && liveCount(f.units) > 0)) continue;
    const roadKm = routeLengthKm(front.route);
    const totalKm = Math.max(120, roadKm);
    breakDowns(c, front, (Math.max(0, front.progressPct - from) / 100) * totalKm, totalKm, out.events);
    const before = columnLoads(c, front.id);
    feedColumn(c, front, front.progressPct > from, pace, pack.isIceland ? (front.progressPct / 100) * roadKm : 0);
    if (before > 0 && columnLoads(c, front.id) <= 0) {
      out.events.push(`${frontDef(c, front.id).long.toUpperCase()} COLUMN OUT OF FUEL: locals say it has stopped by the road and no trucks are reaching it.`);
    }
  }
  ensureSovietSupplyConvoys(c);
  if (c.natoReliefArrived) spawnNatoReliefFormations(c, false);
}

/** Put every vehicle where its column is now. */
export function settle(c: CampaignState): void {
  for (const front of c.fronts) {
    if (!front.active) continue;
    for (const fm of c.formations) {
      if (fm.frontId !== front.id || fm.kind !== 'armour-column') continue;
      if (fm.faction === 'soviet') {
        alignColumnAlongRoute(fm, front.route, front.progressPct, 1, 46, sovietOrder(c, front, isNatoInContactWithFront(c, front).inContact));
        takeStandingCover(c, front, fm);
      }
      else alignColumnAlongRoute(fm, front.route, fm.routeProgressPct ?? Math.min(99.5, front.progressPct + 0.5), -1, 46);
    }
  }
  placeUnitsHeldAtBridges(c);
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
}
