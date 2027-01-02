import { hotHour, nextFlightHour, noteFlight, tallyFlight, withoutRelief } from './warPlan';
import { registeredWeapon } from '../sim/weaponRegistry';
import { bridgeUid, Rng } from '../sim';
import { evaluateStoryEvents } from './storyEvents';
import {
  alignColumnAlongRoute, computeFrontAdvanceRate, computeNatoAirSuperiorityPct, createInitialPilotRoster, deductSovietAircraft,
  ensureCampaignAccounting, formatCampaignClockForState, frontDistanceToCapitalKm, frontPosition, isNatoInContactWithFront, liveCount,
  spawnCapturedAirfieldFacilities, squadronCanFlyWingman,
} from './state';
import { loseCargo, reportConvoyLosses } from './supply';
import { applyBridgeStrikes, frontCrossings, isBridgeDown } from './bridges';
import { aboutCount, recordSightings } from './intel';
import { recordScars } from './scars';
import { debriefFacts, judgeSortie, type ReliefShift, type SortieFacts } from './sortieResult';
import { applyEnding, victoryChecklist } from './endings';
import { seaFront, frontDef, placeName, theaterPackById } from './theaterPacks';
import { fill } from './words';
import { campaignTempoById } from './theater';
import { WATCH_H, advanceWar, settle, warOf } from './warClock';
import { fine, holdAtBridges, marchFronts, toMinute, type WarNotes } from './warMarch';
import {
  hullOf, LANDING_SHIP_IDS, RELIEF_TSR2_ID,
  type CampaignState, type NatoAirEntry, type OrdnanceDepot, type PersistentUnit, type SortieReport, type TurnDebrief,
} from './types';

// Brings a flight home: what it destroyed and lost, the squadron's books and the debrief. Time passes in warClock.ts.

/** Hours after landing before the same jet and crew can go again, and how soon another ready jet can take a crew that skips its rest. */
export const TURNAROUND_H = 2;
export const QUICK_TURN_H = 0.75;
/** What the quick turn costs the crew. */
export const QUICK_TURN_FATIGUE_PCT = 10;
const FATIGUE_PER_EXTRA_H = 13;
const DAMAGE_REPAIR_H = 8;

/** A flight that comes home while the war clock runs: `live` is the war as it went on during the flight. No time passes here. */
export function landSortie(takeoff: CampaignState, live: CampaignState, report: SortieReport): CampaignState {
  return resolveSortie(takeoff, live, report, null);
}

/** Fly a sortie without a cockpit and take the war on to the next one: three hours later, or to the outbreak after the first flight. */
export function resolveCampaignTurn(prev: CampaignState, report: SortieReport): CampaignState {
  return resolveSortie(prev, prev, report, prev.hostilitiesOpen ? toMinute(prev.elapsedHours + WATCH_H) : hotHour(prev));
}

/** A campaign that goes from flight to flight: the clock runs on to the next briefing. */
export function toNextFlight(c: CampaignState, out: WarNotes): void {
  const hour = nextFlightHour(c);
  if (hour !== null && hour > c.elapsedHours) advanceWar(c, hour, out, { resting: true });
}

/** The crew sleeps, and the war goes on. */
export function advanceCampaignRest(prev: CampaignState, hours: number): CampaignState {
  const c: CampaignState = ensureCampaignAccounting(structuredClone(prev));
  if (c.status !== 'active') return c;
  const out: WarNotes = { events: [], impacts: [] };
  const from = c.fronts.map((f) => f.progressPct);
  advanceWar(c, toMinute(c.elapsedHours + hours), out, { resting: true });
  toNextFlight(c, out);
  if (c.hostilitiesOpen) reportFronts(c, from, out);
  logEvents(c, out.events);
  return c;
}

/** How a war with goals of its own stands after a flight. */
function plannedDispatch(c: CampaignState, outcome: TurnDebrief['outcome']): string {
  if (c.status !== 'active') return c.statusReason ?? 'It is over.';
  const flight = outcome === 'SUCCESS' ? 'The flight did what it was sent to do.' : outcome === 'PARTIAL' ? 'The flight did part of what it was sent to do.' : 'The flight did not do what it was sent to do.';
  const open = victoryChecklist(c).filter((g) => !g.done).map((g) => g.text);
  return open.length > 0 ? `${flight} Still to do: ${open.join('; ')}.` : flight;
}

const logEvents = (c: CampaignState, events: ReadonlyArray<string>): void => {
  const clock = formatCampaignClockForState(c);
  c.history = [...events.slice(0, 3).map((ev) => `${clock.dateLabel} ${clock.zuluTime}: ${ev}`), ...c.history].slice(0, 32);
};

/** One line per front on how far it got since `fromPct`. */
function reportFronts(c: CampaignState, fromPct: ReadonlyArray<number>, out: WarNotes): void {
  const pack = theaterPackById(c.packId);
  c.fronts.forEach((front, i) => {
    if (!front.active) return;
    const name = frontDef(c, front.id).long;
    const rate = computeFrontAdvanceRate(c, front);
    const moved = Math.round(front.progressPct - fromPct[i]!);
    const pct = Math.round(front.progressPct);
    const { sectorName } = frontPosition(front);
    const contact = isNatoInContactWithFront(c, front);
    if (rate.spearheadUnits === 0) {
      out.events.push(`${name} Front: ${front.natoStrength > 0 ? 'Soviet spearhead DESTROYED — NATO Marines advancing east along Route 1!' : 'Soviet spearhead SHATTERED from the air — advance completely halted!'}`);
      return;
    }
    const held = frontCrossings(c, front.id).find((x) => isBridgeDown(c, x.site.id) && Math.abs(front.progressPct - x.eastBankPct) < 0.03);
    const did = moved < 0 ? `was pushed back ${-moved}%`
      : moved > 0 ? `advanced +${moved}%`
        : rate.factors.some((f) => f.endsWith('siege')) ? 'PINNED IN SIEGE'
          : held ? `STOPPED at the ${held.site.river} bridge`
            : rate.factors.includes('out-of-fuel') ? 'STOPPED, out of fuel,'
              : contact.inContact && front.natoStrength > 0 ? 'HELD by NATO Marines' : 'barely moved';
    const facing = contact.inContact && front.natoStrength > 0 ? ' — NATO & Soviet forces engaged in battle!' : front.natoStrength <= 0 ? ' — NO NATO ground opposition!' : '';
    out.events.push(`${name} Front: Soviet spearhead (${aboutCount(rate.spearheadUnits)} vehicles) ${did} near ${sectorName} (${pct}% to ${pack.capitalName}, ${frontDistanceToCapitalKm(front, pack.id)} km from city${facing}).`);
  });
}

function resolveSortie(prev: CampaignState, live: CampaignState, report: SortieReport, untilHour: number | null): CampaignState {
  const c: CampaignState = ensureCampaignAccounting(structuredClone(live));
  const pack = theaterPackById(c.packId);
  const { words } = pack;
  const homeward = pack.seaSide === 'east' ? 'NE' : 'for home';
  const tp = campaignTempoById(c.campaignTempo);
  const rng = new Rng(c.seed + c.turn * 97);
  const killedSet = new Set(report.destroyedUids);
  const aiKilledSet = new Set(report.aiDestroyedUids ?? []);
  const events: string[] = [];
  const strategicImpacts: string[] = [];
  const prevClock = formatCampaignClockForState(c);
  const prevAirSup = c.natoAirSuperiorityPct;
  const war = warOf(c);
  const flownH = Math.max(0, report.sortieDurationS ?? 0) / 3600;
  const landedHour = live === prev ? toMinute(prev.elapsedHours + flownH) : c.elapsedHours;
  const reliefShifts: ReliefShift[] = [];
  const adjustReliefEta = (deltaHours: number, why: string) => {
    const was = c.natoReliefEtaHour;
    c.natoReliefEtaHour = Math.max(30, Math.min(60, was + deltaHours));
    if (Math.abs(c.natoReliefEtaHour - was) >= 1) reliefShifts.push({ hours: Math.round(c.natoReliefEtaHour - was), why });
  };

  // Special case: Final Evacuation sortie after defeat!
  if (report.kind === 'EVACUATION' || (prev.status === 'defeat' && pack.evacId)) {
    c.score.sortiesFlown++;
    c.evacuationFlown = Boolean(report.evacuationCompleted && !report.playerCrashed);
    const debrief: TurnDebrief = {
      turnCompleted: c.turn,
      day: c.day,
      clockLabel: prevClock.full,
      missionTitle: words.evacMissionTitle,
      outcome: c.evacuationFlown ? 'SUCCESS' : 'FAILED',
      playerSummary: report.playerCrashed
        ? words.evacLost
        : c.evacuationFlown
          ? words.evacDone
          : words.evacShort,
      narrativeDispatch: c.evacuationFlown
        ? words.evacDoneStory
        : words.evacShortStory,
      luckEvent: null,
      destroyedCount: 0,
      theaterEvents: [
        c.evacuationFlown
          ? words.evacDoneEvent
          : `${words.homeName} evacuation concluded.`,
      ],
    };
    c.lastDebrief = debrief;
    return c;
  }

  // The war is over: a patrol goes in the logbook and changes nothing else.
  if (prev.status !== 'active') {
    c.score.sortiesFlown++;
    c.lastDebrief = {
      turnCompleted: c.turn,
      day: c.day,
      clockLabel: prevClock.full,
      missionTitle: report.missionId,
      outcome: report.playerCrashed ? 'FAILED' : 'SUCCESS',
      playerSummary: report.playerCrashed ? 'Your aircraft was lost on patrol after the fighting had stopped.' : 'Patrol complete. The sky is quiet.',
      narrativeDispatch: c.statusReason ?? 'The war is over.',
      luckEvent: null,
      destroyedCount: 0,
      theaterEvents: [],
    };
    return c;
  }

  // 1. Apply permanent player kills & crippled burning warship withdrawals across ships, airheads, ground units & enemy aircraft
  let shipsKilled = 0;
  let alliedShipKills = 0;
  let shipsCrippled = 0;
  let samsKilled = 0;
  let vehiclesKilled = 0;
  let alliedGroundKills = 0;
  let airfieldsDisabledNow = 0;
  const crippledUids = new Set<string>();
  const airfieldsDisabled: string[] = [];
  const frontKillsThisTurn: Record<string, number> = {};
  const damagedMap = new Map((report.damagedUnits ?? []).map((d) => [d.uid, d]));
  const CAPITAL_SHIP_IDS = new Set(['ship-kiev', 'ship-kirov', 'ship-slava', 'ship-kresta2', 'ship-sverdlov', 'ship-sovremenny', 'ship-udaloy']);

  // 1a. Persist any manifested cargo vehicles physically disembarked onto the beach during live gameplay
  if (report.disembarkedCargoUids && report.disembarkedCargoUids.length > 0) {
    const deso = c.taskForces.find((tf) => tf.id === 'tf-deso');
    const frontId = seaFront(pack);
    const south = c.fronts.find((f) => f.id === frontId);
    if (deso && south) {
      let col = c.formations.find((f) => f.id === 'amp-south-armour');
      const disembarkedNow: PersistentUnit[] = [];
      for (const uid of report.disembarkedCargoUids) {
        if (col?.units.some((u) => u.uid === uid)) continue;
        for (const s of deso.ships) {
          const idx = s.embarkedUnits?.findIndex((eu) => eu.uid === uid) ?? -1;
          if (idx < 0 || !s.embarkedUnits) continue;
          const [eu] = s.embarkedUnits.splice(idx, 1);
          s.offloadedUnitsCount = (s.offloadedUnitsCount ?? 0) + 1;
          if (eu) {
            disembarkedNow.push({
              uid: eu.uid,
              typeId: eu.typeId,
              hullName: eu.label,
              dx: 0,
              dy: 0,
              headingDeg: 270,
              destroyed: false,
            });
          }
          break;
        }
      }
      if (disembarkedNow.length > 0) {
        deso.landed = true;
        deso.offloadWaves = Math.max(1, deso.offloadWaves);
        south.active = true;
        if (!col) {
          south.progressPct = Math.max(south.progressPct, 2);
          const bihn = c.airfields.find((a) => a.id === pack.beachheadBase);
          if (bihn && bihn.owner !== 'soviet') spawnCapturedAirfieldFacilities(c, bihn, frontId, 'seized');
          const beachPos = frontPosition(south);
          col = {
            id: 'amp-south-armour',
            name: `${words.marines} Naval Infantry & Motorized Rifle Spearhead`,
            faction: 'soviet',
            kind: 'armour-column',
            frontId,
            x: beachPos.x,
            y: beachPos.y,
            routeProgressPct: south.progressPct,
            units: disembarkedNow,
          };
          c.formations.push(col);
        } else {
          col.units.push(...disembarkedNow);
        }
        alignColumnAlongRoute(col, south.route, south.progressPct, 1, 46);
        events.push(`LIVE BEACH DISEMBARKATION: ${disembarkedNow.length}× Soviet unit${disembarkedNow.length > 1 ? 's' : ''} rolled ashore from landing craft onto ${words.beachRoad}.`);
      }
    }
  }

  // Bridges dropped during the sortie.
  const bridgesNow = applyBridgeStrikes(c, report.bridgesDropped ?? [], report.bridgeDamage ?? {});
  const aiBridges = new Set((report.bridgesDropped ?? []).filter((b) => b.byAi).map((b) => b.id));
  const bridgesKilled = bridgesNow.filter((b) => !aiBridges.has(b.id)).length;
  for (const b of bridgesNow) {
    const hours = Math.ceil(c.bridges![b.id]!.workLeftH);
    events.push(`BRIDGE DOWN: the ${b.river} bridge is in the river. Tanks, guns and trucks cannot cross; PT-76s, BTRs and BMPs can swim.`);
    strategicImpacts.push(`${b.river} bridge dropped → engineers need about ${hours}h once the column gets there. Until then only amphibious vehicles go on.`);
  }

  for (const tf of c.taskForces) {
    let tfHit = false;
    for (const s of tf.ships) {
      if (!s.destroyed && killedSet.has(s.uid)) {
        tfHit = true;
        s.destroyed = true;
        s.burning = false;
        s.withdrawing = false;
        if (aiKilledSet.has(s.uid)) alliedShipKills++;
        else shipsKilled++;
        if (s.embarkedUnits && s.embarkedUnits.length > 0) {
          const lostCargo = s.embarkedUnits;
          // The hold cannot be counted from the air, so NATO only has a rough idea of what was in it.
          events.push(`EMBARKED CARGO LOST: ${s.hullName ?? s.typeId} went down with ${aboutCount(lostCargo.length)} vehicles and troop units aboard!`);
          strategicImpacts.push(`${s.hullName ?? s.typeId} sunk still loaded → ${aboutCount(lostCargo.length)} Soviet units lost at sea.`);
          s.embarkedUnits = [];
        }
        const stores = loseCargo(s);
        if (stores) strategicImpacts.push(stores);
        if (s.uid === 'deso-chilikin') {
          events.push(`Fleet oiler ${hullOf(s)} SUNK! The landing craft now need 9 hours between waves.`);
          strategicImpacts.push('Fleet Oiler sunk → Soviet offload cycle slowed 6h→9h.');
        }
        if (s.typeId === 'ship-sverdlov') {
          events.push(`Gun cruiser ${hullOf(s)} SUNK! Beachhead loses heavy 152mm naval gunfire support.`);
          strategicImpacts.push(`Gun Cruiser ${hullOf(s)} sunk → ${placeName(pack.forces.airfields[pack.beachheadBase]?.name ?? words.coverArea)} shore bombardment permanently silenced & Southern advance -18%.`);
        }
        if (s.typeId === 'ship-kiev') {
          const yaksLost = c.sovietAir['yak-38'].available;
          const helosLost = c.sovietAir['ka-27'].available;
          c.sovietAir['yak-38'].lost += yaksLost;
          c.sovietAir['yak-38'].available = 0;
          c.sovietAir['yak-38'].base = 'TAKR Kiev (SUNK)';
          c.sovietAir['ka-27'].lost += helosLost;
          c.sovietAir['ka-27'].available = 0;
          c.sovietAir['ka-27'].base = 'TAKR Kiev (SUNK)';
          adjustReliefEta(-4, 'the Kiev is sunk');
          events.push(`CARRIER KIEV SUNK! All her Yak-38M Forgers & Ka-27PL Helixes lost with the hull — Soviet carrier air support permanently eliminated!`);
          strategicImpacts.push(`Carrier Kiev sunk → all her Yak-38M jets & Ka-27 helicopters are out of the campaign; NATO Relief ETA -4h!`);
        }
        if (s.uid === 'deso-roro') {
          events.push(`MMP Arctic Ro-Ro ${hullOf(s)} SUNK! 2nd-echelon tanks and SAMs lost at sea.`);
          strategicImpacts.push('Arctic Ro-Ro sunk → the 2nd-echelon tanks and SAMs aboard her will never land.');
        }
        if (s.typeId === 'ship-kirov') {
          adjustReliefEta(-3, `the ${hullOf(s)} is sunk`);
          events.push(`Battlecruiser ${hullOf(s)} SUNK! Massive gap torn in the anchored S-300F naval air-cover umbrella!`);
          strategicImpacts.push(`Battlecruiser ${hullOf(s)} sunk → Anchored S-300F air cover shattered, NATO Air Superiority surged & Relief ETA -3h!`);
        }
        if (s.typeId === 'ship-slava') {
          adjustReliefEta(-2, `the ${hullOf(s)} is sunk`);
          events.push(`Missile cruiser ${hullOf(s)} SUNK! Anchored SA-N-6 Grumble naval SAM screen crippled!`);
          strategicImpacts.push(`Cruiser ${hullOf(s)} sunk → Naval SAM screen weakened & NATO Relief ETA -2h.`);
        }
        if (s.typeId === 'ship-balzam') {
          events.push(`Balzam SIGINT vessel ${hullOf(s)} SUNK! Soviet interception of ${words.homeName} scramble nets permanently ended!`);
          strategicImpacts.push(`SIGINT ship ${hullOf(s)} sunk → Soviet scramble-leak intelligence advantage eliminated.`);
        }
        if (LANDING_SHIP_IDS.has(s.typeId)) {
          const left = tf.ships.filter((x) => !x.destroyed && LANDING_SHIP_IDS.has(x.typeId)).length;
          strategicImpacts.push(`${s.hullName ?? s.typeId} sunk → ${left === 0 ? 'ALL Soviet landing craft eliminated — amphibious offloads permanently halted!' : `only ${left} landing craft left for future beach waves.`}`);
        }
      } else if (!s.destroyed && damagedMap.has(s.uid)) {
        const dm = damagedMap.get(s.uid)!;
        const prevDmg = s.damage ?? 0;
        const nextDmg = Math.min(0.96, Math.max(prevDmg, dm.damage));
        const newlyHit = nextDmg > prevDmg + 0.05;
        s.damage = nextDmg;
        if (newlyHit) tfHit = true;
        if ((dm.burning || nextDmg >= 0.22) && CAPITAL_SHIP_IDS.has(s.typeId)) {
          const newlyWithdrawing = !s.withdrawing;
          s.burning = true;
          s.withdrawing = true;
          s.headingDeg = pack.fleetHomeHeadingDeg;
          if (s.worldX === undefined) s.worldX = tf.x + s.dx;
          if (s.worldY === undefined) s.worldY = tf.y + s.dy;
          if (s.withdrawTurnsLeft === undefined) s.withdrawTurnsLeft = 4;
          if (newlyWithdrawing || newlyHit) {
            shipsCrippled++;
            crippledUids.add(s.uid);
            const hull = s.hullName ?? s.typeId;
            const pct = Math.round(nextDmg * 100);
            if (s.typeId === 'ship-kiev') {
              c.sovietAir['yak-38'].base = 'TAKR Kiev (BURNING · WITHDRAWING)';
              c.sovietAir['ka-27'].base = 'TAKR Kiev (BURNING · WITHDRAWING)';
              if (newlyWithdrawing) adjustReliefEta(-2, 'the Kiev is burning and leaving');
              events.push(`${prevClock.zuluTime} — CARRIER KIEV HIT & ON FIRE (${pct}% damage)! Flight deck knocked out — burning hull ${words.withdrawing} (about ${s.withdrawTurnsLeft * 3}h to clear the theater)!`);
              strategicImpacts.push(`Carrier Kiev burning & withdrawing ${homeward} → Yak-38M Forger sorties halted; NATO Relief ETA -2h (can be finished on follow-up strike!).`);
            } else if (s.typeId === 'ship-kirov' || s.typeId === 'ship-slava') {
              if (newlyWithdrawing) adjustReliefEta(-1, `the ${s.hullName ?? 'cruiser'} is burning and leaving`);
              events.push(`${prevClock.zuluTime} — ${hull} HIT & ON FIRE (${pct}% damage)! Main S-300F/air-search radars knocked offline — burning cruiser ${words.withdrawing} (about ${s.withdrawTurnsLeft * 3}h to clear the theater)!`);
              strategicImpacts.push(`${hull} burning & withdrawing ${homeward} → Naval SAM umbrella degraded & NATO Air Superiority boosted.`);
            } else {
              events.push(`${prevClock.zuluTime} — ${hull} HIT & ON FIRE (${pct}% damage)! Breaking off combat and ${words.withdrawing} (about ${s.withdrawTurnsLeft * 3}h to clear the theater).`);
              strategicImpacts.push(fill(words.shipLeaves, { hull }));
            }
          }
        }
      }
    }
    if (report.reconConfirmed) tf.spotted = true;
    if (report.secondaryTargetFocusId && report.secondaryTargetFocusId === tf.id && tfHit) {
      strategicImpacts.push(`Secondary Target struck: ${tf.name} took battle losses during the sortie.`);
    }
  }

  for (const fm of c.formations) {
    const prevFmLive = liveCount(fm.units);
    let fmStruck = false;
    let natoLostNow = 0;
    for (const u of fm.units) {
      if (!u.destroyed && killedSet.has(u.uid)) {
        u.destroyed = true;
        fmStruck = true;
        const isAiKill = aiKilledSet.has(u.uid);
        if (fm.faction === 'soviet') {
          if (isAiKill) {
            alliedGroundKills++;
          } else {
            if (u.typeId.startsWith('sa-') || u.typeId.startsWith('ewr-') || u.typeId === 'zsu-23-4') samsKilled++;
            else vehiclesKilled++;
          }
          if (fm.kind === 'armour-column') {
            frontKillsThisTurn[fm.frontId] = (frontKillsThisTurn[fm.frontId] ?? 0) + 1;
            if (u.typeId === 'kamaz-fuel') {
              strategicImpacts.push(`${fm.name} fuel convoy destroyed → Soviet column speed cut -25% due to fuel shortage!`);
            }
          }
        } else {
          natoLostNow++;
        }
      } else if (!u.destroyed && damagedMap.has(u.uid)) {
        const dm = damagedMap.get(u.uid)!;
        const prevDmg = u.damage ?? 0;
        const nextDmg = Math.min(0.95, Math.max(prevDmg, dm.damage));
        if (nextDmg > prevDmg + 0.05) fmStruck = true;
        u.damage = nextDmg;
      }
    }
    if (report.secondaryTargetFocusId && report.secondaryTargetFocusId === fm.id && fmStruck) {
      strategicImpacts.push(`Secondary Target struck: ${fm.name} degraded during the sortie.`);
    }
    const nowFmLive = liveCount(fm.units);
    if (fm.faction === 'nato' && fm.kind === 'armour-column' && natoLostNow > 0) {
      const f = c.fronts.find((fr) => fr.id === fm.frontId);
      if (f && f.natoStrength > 0) {
        f.natoStrength = Math.max(0, Math.round(f.natoStrength * (nowFmLive / Math.max(1, prevFmLive))));
      }
      events.push(`GROUND COMBAT ATTRITION: ${fm.name} lost ${natoLostNow}× vehicle${natoLostNow > 1 ? 's' : ''} holding Route 1 (${nowFmLive} combat-capable).`);
    }
    if (fm.faction === 'soviet' && fm.kind === 'logistics' && prevFmLive > 0 && nowFmLive === 0) {
      const stepH = !c.hostilitiesOpen ? 12 : 3;
      fm.reconstituteAtHour = c.elapsedHours + stepH + 6;
      events.push(`LOGISTICS INTERDICTED: ${fm.name} wiped out on Route 1! The column lives on what it carries until new trucks arrive.`);
      strategicImpacts.push(`${fm.name} destroyed → nothing reaches that column for 6h, and longer if no trucks are left.`);
    }
    if (fm.faction === 'soviet' && fm.kind === 'sam-battery' && prevFmLive > 0 && nowFmLive === 0) {
      adjustReliefEta(-2, 'a missile battery is gone');
      events.push(`SAM BATTERY DESTROYED: ${fm.name} completely silenced — NATO air corridor opened!`);
      strategicImpacts.push(`${fm.name} wiped out → NATO Air Superiority boosted & Relief ETA -2h.`);
    }
    if (fm.kind === 'airfield' && fm.airfieldId) {
      const af = c.airfields.find((a) => a.id === fm.airfieldId);
      if (af && af.owner === 'soviet' && af.operational) {
        const runwayDead = fm.units.some((u) => u.typeId === 'runway' && u.destroyed);
        const infraDead = fm.units.filter((u) => u.typeId !== 'zsu-23-4' && u.typeId !== 'btr-zd' && u.destroyed).length;
        if (runwayDead || infraDead >= 2) {
          const prevStage = af.airheadStage;
          af.operational = false;
          af.airheadStage = 'cratered';
          af.stageNextHour = null;
          const vtaAlive = c.sovietAir['il-76md'].available + c.sovietAir['an-22'].available + c.sovietAir['an-12'].available;
          // A runway is shut for as long as it takes to clear a strip through the holes. Knocking out the rest of the field takes longer to put right.
          const runway = fm.units.find((u) => u.typeId === 'runway' && u.destroyed);
          const strip = runway ? report.runwayRepairH?.[runway.uid] ?? 9 : 0;
          const others = fm.units.filter((u) => u.typeId !== 'runway' && u.typeId !== 'zsu-23-4' && u.typeId !== 'btr-zd' && u.destroyed).length;
          const baseRepairHours = Math.max(strip, others >= 2 ? 15 : 0) + (vtaAlive <= 4 ? 3 : 0);
          const repairHours = Math.max(4, Math.round(baseRepairHours * tp.sovietClockScale));
          af.repairCompleteHour = c.elapsedHours + repairHours;
          if (prevStage === 'fighter-ops' && !fm.units.some((u) => u.typeId === 'fuel-tank' && u.destroyed)) af.stageBeforeCut = prevStage;
          else delete af.stageBeforeCut;
          airfieldsDisabledNow++;
          airfieldsDisabled.push(af.id);
          c.score.airfieldsDisabled++;
          const reliefH = Math.min(3, Math.max(1, Math.round(repairHours / 5)));
          adjustReliefEta(-reliefH, `${af.name.replace(/\s*\([^)]*\)/g, '')} is out of use`);
          // The jets on the ramp are stuck there until the strip is clear, but only the ones that were really hit are lost.
          events.push(`AIRFIELD CRATERED: ${af.name} (${af.id}) knocked offline! VTA supply halted & staged fighters grounded (repair est. ~${repairHours}h).`);
          strategicImpacts.push(`${af.id} cratered → VTA airlift halted, forward fighters grounded for ~${repairHours}h, NATO Relief ETA -${reliefH}h!`);
        }
      }
    }
  }

  // A NATO convoy ship hit during the sortie.
  for (const v of c.natoConvoys ?? []) {
    const sunk = v.ships.filter((s) => !s.destroyed && killedSet.has(s.uid));
    for (const s of sunk) s.destroyed = true;
    if (sunk.length > 0) events.push(`CONVOY LOSS: ${sunk.map((s) => s.hullName).join(' and ')} sunk in the ${v.name}.`);
    reportConvoyLosses(c, v, sunk, strategicImpacts);
  }

  // Account for exact Soviet aircraft shot down in air-to-air combat during the sortie
  const airKillTypes = report.destroyedAirIds ?? [];
  let vtaDowned = 0;
  let bombersDowned = 0;
  let a50Downed = 0;
  for (const acId of airKillTypes) {
    if (deductSovietAircraft(c, acId, 1) > 0) {
      if (acId === 'il-76md' || acId === 'an-22' || acId === 'an-12') vtaDowned++;
      if (acId === 'tu-22m3' || acId === 'tu-16k' || acId === 'tu-95') bombersDowned++;
      if (acId === 'a-50') a50Downed++;
    }
  }
  if (vtaDowned > 0) {
    // Shooting down VTA airlifters delays active Soviet airhead staging!
    for (const af of c.airfields) {
      if (af.owner === 'soviet' && af.operational && af.stageNextHour !== null) {
        af.stageNextHour += vtaDowned * 3;
      }
    }
    strategicImpacts.push(`${vtaDowned}× Soviet VTA airlifter${vtaDowned > 1 ? 's' : ''} shot down → Soviet airhead staging delayed +${vtaDowned * 3}h!`);
  }
  if (bombersDowned > 0) {
    adjustReliefEta(-Math.min(4, bombersDowned * 2), 'Soviet long-range aircraft were shot down');
    strategicImpacts.push(`${bombersDowned}× ${words.bomberHome} long-range bomber/recon downed → NATO ${words.homeName} airbridge safer (Relief ETA -${Math.min(4, bombersDowned * 2)}h).`);
  }
  if (a50Downed > 0) {
    events.push(`Major PVO loss: ${a50Downed}× Soviet A-50 Mainstay AEW radar aircraft downed over ${words.openWater}!`);
    strategicImpacts.push(`${a50Downed}× 144th ODRLO A-50 Mainstay AEW destroyed → Soviet long-range look-down AEW coverage degraded (+${a50Downed * 4}% Air Superiority).`);
  }

  const totalDestroyed = shipsKilled + samsKilled + vehiclesKilled + bridgesKilled;
  c.score.sortiesFlown++;
  if (c.sovietsKnowTsr2 === false) c.sovietsKnowTsr2 = true;
  if (report.kind === 'RECON' && report.reconConfirmed) c.score.reconMissions++;
  c.squadron.fatiguePct = Math.min(100, (c.squadron.fatiguePct ?? 0) + (prev.hostilitiesOpen ? 25 : 22) + FATIGUE_PER_EXTRA_H * Math.max(0, flownH - 1));
  c.squadron.consecutiveSorties = (c.squadron.consecutiveSorties ?? 0) + 1;
  c.score.shipsSunk += shipsKilled;
  c.score.samsDestroyed += samsKilled;
  c.score.vehiclesDestroyed += vehiclesKilled;
  c.score.airKills += Math.max(report.airKills ?? 0, airKillTypes.length);

  // Squadron airframe losses (crash OR landing at a Soviet-captured strip!) and battle-damage maintenance queue
  const airframeLost = report.playerCrashed || Boolean(report.capturedAtAirfield);
  if (airframeLost) {
    c.squadron.airframesLost++;
    c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - 1);
    adjustReliefEta(+2, 'the squadron lost an aircraft');
    events.push(
      report.capturedAtAirfield
        ? `AIRFRAME CAPTURED at Soviet-held ${report.capturedAtAirfield}! Squadron down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes.`
        : `AIRFRAME LOST on sortie! RAF No. 617 Sqn Det. down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} flyable jets.`,
    );
    strategicImpacts.push(`Airframe lost → ${words.homeName} sortie rate degraded & NATO Relief ETA +2h.`);
  } else if ((report.playerDamagePct ?? 0) >= 35) {
    const dmgPct = Math.round(report.playerDamagePct!);
    const maintQ = c.squadron.maintenanceQueue ?? (c.squadron.maintenanceQueue = []);
    const readyAtHour = landedHour + DAMAGE_REPAIR_H;
    const tag = `${pack.forces.strikePackage.roles.strike.callsignPrefix}-${((c.turn - 1) % 6) + 1}`;
    maintQ.push({
      id: `maint-t${c.turn}`,
      callsign: tag,
      readyAtHour,
      reason: `${dmgPct}% battle damage — HAS structural repair`,
    });
    c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - 1);
    events.push(`BATTLE DAMAGE MAINTENANCE: ${tag} recovered with ${dmgPct}% damage and entered HAS repair (ready in ~6h; ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} jets flyable).`);
    strategicImpacts.push(`Recovered jet (${dmgPct}% damage) entered 6h HAS repair — squadron readiness ${c.squadron.airframesAvailable}/${c.squadron.airframesMax}.`);
  } else if (report.landedAtAirfield && report.landedAtAirfield !== pack.homeBase) {
    events.push(`SAFE DIVERSION: Aircraft recovered intact at friendly NATO airfield ${report.landedAtAirfield} and ferried back to ${pack.homeBase}.`);
  }

  // Deduct expended sortie ordnance from the home base's ordnance depot (unless flown in Unlimited Sandbox Mode)
  if (c.ordnanceDepot && report.expendedWeapons && !report.sandboxUnlimited) {
    const dep = c.ordnanceDepot;
    for (const [wid, count] of Object.entries(report.expendedWeapons)) {
      if (count <= 0) continue;
      const pool = registeredWeapon(wid)?.supply?.pool;
      if (pool) dep[pool] = Math.max(0, (dep[pool] ?? 0) - Math.round(count));
    }
  }

  // Friendly aircraft shot down or crashed are gone for the rest of the campaign.
  const blueLost = report.destroyedBlueAirIds ?? [];
  const nato = c.natoAir!;
  const lostByType = new Map<string, number>();
  for (const id of blueLost) lostByType.set(id, (lostByType.get(id) ?? 0) + 1);
  for (const [id, n] of lostByType) {
    const entry = (nato as Partial<Record<string, NatoAirEntry>>)[id];
    if (entry) {
      const gone = Math.min(n, entry.available);
      entry.available -= gone;
      entry.lost += gone;
      events.push(`NATO LOSS: ${n}× ${entry.name} lost over ${words.country} (${entry.available} of ${entry.initial} left).`);
      if (id === 'lightning-f6' && entry.available === 0) strategicImpacts.push('No Lightnings left → no fighter escort and no Bear intercept.');
      if (id === 'e-3a' && entry.available === 0) strategicImpacts.push('The AWACS is lost → ground radar only from now on.');
    } else if (id === 'tsr2') {
      c.squadron.airframesLost += n;
      c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - n);
      events.push(`SQUADRON LOSS: ${n}× package TSR-2 lost (${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes left).`);
    } else {
      const ALLIED_LABELS: Record<string, string> = {
        [RELIEF_TSR2_ID]: 'RAF relief squadron TSR-2',
        'f-15c': 'USAF F-15C Eagle',
        'p-3c': 'USN P-3C Orion',
        'hh-3e': 'USAF HH-3E Jolly Green',
      };
      events.push(`NATO LOSS: ${n}× ${ALLIED_LABELS[id] ?? id.toUpperCase()} lost over ${words.country}.`);
    }
  }

  if (shipsKilled > 0) events.push(`Anti-ship strike sank ${shipsKilled} Soviet vessel${shipsKilled > 1 ? 's' : ''}.`);
  if (samsKilled > 0) events.push(`SEAD strike destroyed ${samsKilled} Soviet SAM / radar unit${samsKilled > 1 ? 's' : ''}.`);
  if (vehiclesKilled > 0 && airfieldsDisabledNow === 0) events.push(`Interdiction destroyed ${vehiclesKilled} Soviet ground / troop target${vehiclesKilled > 1 ? 's' : ''}.`);
  if (alliedGroundKills > 0 || alliedShipKills > 0) {
    const parts: string[] = [];
    if (alliedGroundKills > 0) parts.push(`${alliedGroundKills} Soviet ground unit${alliedGroundKills > 1 ? 's' : ''}`);
    if (alliedShipKills > 0) parts.push(`${alliedShipKills} Soviet vessel${alliedShipKills > 1 ? 's' : ''}`);
    events.push(`ALLIED GROUND / CAS BDA: NATO blocking forces & CAS destroyed ${parts.join(' and ')}.`);
  }
  if (Math.max(report.airKills ?? 0, airKillTypes.length) > 0) {
    const count = Math.max(report.airKills ?? 0, airKillTypes.length);
    const typesNote = airKillTypes.length > 0 ? ` (${airKillTypes.map((id) => id.toUpperCase()).join(', ')})` : '';
    events.push(`Air-to-air combat permanently removed ${count} hostile Soviet aircraft${typesNote} from the theater OOB.`);
  }

  // Update persistent RAF Squadron Pilot Roster (sorties, kill tallies & decorations!)
  // The wingman's aeroplane comes out of the squadron too (his crew is dealt with below).
  if (report.wingmanLost) {
    c.squadron.airframesLost++;
    c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - 1);
    events.push(`WINGMAN LOST: squadron down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes.`);
    strategicImpacts.push('Wingman shot down → one airframe and one crew fewer.');
  }

  const roster = c.squadron.roster ?? (c.squadron.roster = createInitialPilotRoster(pack));
  const lead = roster.find((p) => p.isPlayer) ?? roster[0];
  const wing = roster.find((p) => !p.isPlayer && p.status === 'active');
  if (lead) {
    lead.sorties += 1;
    lead.airKills += report.airKills ?? 0;
    lead.navalKills += shipsKilled;
    lead.groundKills += samsKilled + vehiclesKilled;
    const totalKills = lead.airKills + lead.navalKills + lead.groundKills;
    if (totalKills >= 3 && !lead.medals.includes('DFC')) {
      lead.medals.push('DFC');
      strategicImpacts.push(`DECORATION: ${lead.rank} ${lead.name} awarded the Distinguished Flying Cross (DFC)!`);
    }
    if (totalKills >= 8 && !lead.medals.includes('Bar to DFC')) {
      lead.medals.push('Bar to DFC');
      strategicImpacts.push(`DECORATION: ${lead.rank} ${lead.name} awarded a Bar to the DFC!`);
    }
    if ((lead.navalKills >= 3 || totalKills >= 14) && !lead.medals.includes('DSO')) {
      lead.medals.push('DSO');
      strategicImpacts.push(`DECORATION: ${lead.rank} ${lead.name} awarded the Distinguished Service Order (DSO)!`);
    }
  }
  if (wing && report.wingmanFlew !== false) {
    wing.sorties += 1;
    const wingAir = Math.max(0, Math.round(report.wingmanAirKills ?? 0));
    const wingSurface = report.wingmanGroundKills !== undefined
      ? Math.max(0, Math.round(report.wingmanGroundKills))
      : Math.max(0, Math.round(report.wingmanKills ?? 0) - wingAir);
    const wingKills = wingAir + wingSurface;
    if (wingKills > 0) {
      wing.airKills += wingAir;
      if (report.kind === 'ANTI-SHIP') wing.navalKills += wingSurface;
      else wing.groundKills += wingSurface;
      const wTotal = wing.airKills + wing.navalKills + wing.groundKills;
      if (wTotal >= 3 && !wing.medals.includes('DFC')) {
        wing.medals.push('DFC');
        strategicImpacts.push(`DECORATION: ${wing.rank} ${wing.name} (${wing.callsign}) awarded the Distinguished Flying Cross (DFC)!`);
      }
    }
    // Only a wingman who actually flew and was brought down is missing; there is no dice roll.
    if (report.wingmanLost) {
      wing.status = 'mia';
      events.push(`SQUADRON CASUALTY: ${wing.rank} ${wing.name} (${wing.callsign}) listed missing.`);
      if (!squadronCanFlyWingman(c)) events.push('No second aircraft or crew is available: you fly without a wingman until replacements arrive.');
    }
  }

  // The flight is home. What it left on the road is where it was seen last, and from here the war clock takes over.
  const completedTurn = prev.turn;
  const out: WarNotes = { events, impacts: strategicImpacts };
  c.lastLuckNote = null;
  war.landedHour = landedHour;
  noteFlight(c, report.missionId);
  war.readyHour = toMinute(landedHour + TURNAROUND_H);
  if (report.kind === 'RECON' && report.reconConfirmed && !airframeLost) war.reconDone = true;
  for (const f of c.fronts) {
    const kills = frontKillsThisTurn[f.id] ?? 0;
    if (kills > 0) (war.shock ??= {})[f.id] = { kills, untilHour: landedHour + WATCH_H };
  }
  const startPct = prev.fronts.map((f) => f.progressPct);
  const fromPct = (u: PersistentUnit): number | undefined => report.liveUnitProgressPct?.[u.uid];
  takeOverLiveFronts(c, report);
  if (untilHour !== null) advanceWar(c, untilHour, out, { marchFromHour: landedHour, fromPct });
  else if (c.hostilitiesOpen) marchFronts(c, 0, 0, out, fromPct);
  if (c.hostilitiesOpen) reportFronts(c, startPct, out);
  const luckEvent = c.lastLuckNote;
  const nextClock = formatCampaignClockForState(c);

  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  if (c.natoAirSuperiorityPct - prevAirSup >= 6) {
    strategicImpacts.push(`NATO Air Superiority rose ${prevAirSup}% → ${c.natoAirSuperiorityPct}%${c.natoAirSuperiorityPct >= 55 && c.natoReliefArrived ? ' (Allied NATO counter-strikes now active!)' : ''}.`);
  }

  let ending = applyEnding(c, pack);
  const counterOffensiveWon = ending === 'victory' && c.natoReliefArrived && c.airfields.every((a) => a.owner === 'nato');

  recordSightings(c, report);
  if (report.scars) recordScars(c, report.scars, prev.elapsedHours);
  // A flown sortie is judged on its briefed target. A report that names no target falls back on what was hit.
  const facts: SortieFacts = { crippledUids, airfieldsDisabled, bridgesDropped: bridgesNow.filter((b) => !aiBridges.has(b.id)).map((b) => b.id) };
  const judged = judgeSortie(prev, report, facts);
  const bridgeMissionDone = facts.bridgesDropped.some((id) => report.missionId.endsWith(bridgeUid(id)));
  const outcome: TurnDebrief['outcome'] = judged
    ? judged.outcome
    : airframeLost
      ? 'FAILED'
      : (report.kind === 'RECON' && report.reconConfirmed) || airfieldsDisabledNow > 0 || bridgeMissionDone || totalDestroyed + shipsCrippled >= 2
        ? 'SUCCESS'
        : totalDestroyed >= 1 || shipsCrippled >= 1 || report.reconConfirmed
          ? 'PARTIAL'
          : 'FAILED';

  if (pack.war.flights.length > 0) {
    tallyFlight(c, report, outcome);
    applyEnding(c, pack);
  }
  // A lost aircraft does not undo the mission, but the run of good sorties ends with it.
  c.consecutiveFailures = outcome === 'FAILED' || airframeLost ? (c.consecutiveFailures ?? 0) + 1 : 0;

  const prevFrontPcts = new Map(c.fronts.map((f) => [f.id, f.progressPct]));
  const storyRes = evaluateStoryEvents(c, report, outcome, rng);
  reliefShifts.push(...storyRes.reliefShifts);
  if (storyRes.triggered.length > 0) {
    events.push(...storyRes.theaterEvents);
    strategicImpacts.push(...storyRes.strategicImpacts);
    for (const f of c.fronts) {
      const before = prevFrontPcts.get(f.id) ?? f.progressPct;
      if (f.progressPct !== before) holdAtBridges(c, f, before, out);
    }
  }
  settle(c);
  ending = applyEnding(c, pack);

  const maxFront = Math.max(0, ...c.fronts.map((f) => f.progressPct));
  const defaultNarrativeDispatch = ending === 'victory'
    ? counterOffensiveWon
      ? `${words.liberated} — COUNTER-OFFENSIVE VICTORY. NATO columns cleared ${pack.airheadBase} and ${pack.beachheadBase} while TSR-2s sank the Soviet landing fleet. Moscow has ordered a general withdrawal.`
      : `${pack.capitalName.toUpperCase()} SAVED — THE LINE HELD. With Soviet landing craft sunk and every mechanized column broken from the air, Moscow called off the invasion.`
    : ending === 'stalemate'
      ? `CEASEFIRE IN ${words.country.toUpperCase()}. The guns stop at ${nextClock.zuluTime}. ${pack.capitalName} is free, and the squadron stands down.`
    : ending === 'defeat'
      ? `${pack.capitalName.toUpperCase()} HAS FALLEN — EVACUATE FROM ${pack.homeBase}. Soviet tanks have entered ${pack.capitalName}. Launch immediately from ${pack.homeBase} and turn westbound.`
      : !c.hostilitiesOpen
        ? 'The fleet has not turned back. Now it is a matter of hours.'
        : !prev.hostilitiesOpen
          ? `SCENARIO HOT — ${pack.airheadBase} TAKEN! Soviet VDV have seized ${pack.airheadBase} while Soviet warships push past territorial waters. TSR-2 Anti-Ship strikes are authorized immediately!`
          : maxFront >= 75
            ? `${pack.capitalName.toUpperCase()} IN MORTAL DANGER. Soviet armour is closing on the final approaches guarding ${pack.capitalName}. Every TSR-2 sortie now decides the capital.`
            : outcome === 'FAILED'
              ? `THE ADVANCE CONTINUES UNOPPOSED. With no NATO army on the ground, our last sortie coming up short let Soviet forces push closer to ${pack.capitalName}.`
              : airfieldsDisabledNow > 0
                ? 'SOVIET AIRHEAD CRATERED. VTA supply airlifts are halted and forward-staged MiGs/Su-27s are grounded for hours while Soviet engineers scramble to patch the runway.'
                : `HIGH-TEMPO DEFENSE HOLDING. Every sunken landing craft and shattered armoured vehicle buys ${pack.capitalName} precious hours.`;
  const narrativeDispatch = ending === 'active' && storyRes.narrativeOverride
    ? storyRes.narrativeOverride
    : pack.war.goals ? plannedDispatch(c, outcome) : defaultNarrativeDispatch;

  const debrief: TurnDebrief = {
    turnCompleted: completedTurn,
    day: prev.day,
    clockLabel: prevClock.full,
    missionTitle: report.missionId,
    outcome,
    playerSummary: report.capturedAtAirfield
        ? `Aircraft landed at Soviet-captured ${report.capturedAtAirfield} and was lost. Reserve airframe assigned.`
        : report.playerCrashed
          ? 'Your aircraft was lost on sortie. Reserve airframe assigned.'
          : report.kind === 'RECON' && report.reconConfirmed
            ? `200 NM shadowing overflight complete${report.landedAtAirfield ? ` (recovered at ${report.landedAtAirfield})` : ''}! Loaded LST decks confirmed — and the fleet did NOT turn around at 12 NM!`
            : `Sortie complete${report.landedAtAirfield ? ` (recovered at ${report.landedAtAirfield})` : ''}: ${shipsKilled} ships sunk${shipsCrippled > 0 ? `, ${shipsCrippled} capital ship${shipsCrippled > 1 ? 's' : ''} burning & withdrawing` : ''}, ${samsKilled} SAM/radars, ${vehiclesKilled} ground/airfield targets destroyed${bridgesKilled > 0 ? `, ${bridgesKilled} bridge${bridgesKilled > 1 ? 's' : ''} dropped` : ''}.`,
    narrativeDispatch,
    luckEvent,
    destroyedCount: totalDestroyed,
    theaterEvents: events,
    strategicImpacts: strategicImpacts.map((s) => withoutRelief(c, s)),
    ...(storyRes.triggered.length > 0 ? { storyEventsTriggered: storyRes.triggered } : {}),
    ...(judged ? { result: judged.result, ...debriefFacts(prev, c, report, facts, wing, judged.result, reliefShifts) } : {}),
  };
  c.lastDebrief = debrief;
  logEvents(c, events.length > 0 ? events : [debrief.playerSummary]);
  toNextFlight(c, { events: [], impacts: [] });
  return c;
}

/** The front is where the flight left it, if that is further on: the vehicles were driven one by one while the player was up. */
export function takeOverLiveFronts(c: CampaignState, report: Pick<SortieReport, 'liveFrontProgressPct' | 'liveNatoFrontProgressPct'>): void {
  for (const front of c.fronts) {
    const soviet = report.liveFrontProgressPct?.[front.id];
    if (front.active && soviet !== undefined && Number.isFinite(soviet) && soviet > front.progressPct && soviet - front.progressPct <= 15) front.progressPct = fine(soviet);
    const nato = report.liveNatoFrontProgressPct?.[front.id];
    const lead = c.formations.find((f) => f.id === `nato-relief-${front.id}` && liveCount(f.units) > 0);
    if (lead && nato !== undefined && Number.isFinite(nato) && nato >= front.progressPct && nato <= 99.5) lead.routeProgressPct = fine(nato);
  }
}
