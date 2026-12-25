import { isDarkAt } from './daylight';
import type { DisembarkQueueItem, GroundTarget, GroundTargetType, RunwaySpec } from '../sim';
import { aboutCount, batteryReport, fuelReport, isLocated, knownVehicles, natoPosition } from './intel';
import { columnLoads, convoyPosition, isSupplyTruck } from './supply';
import { bridgeStrengthKg, bridgeUid, makeBridgeTargets, routeAdvanceBearing, routeProgressFraction, runwayFrame } from '../sim';
import type { TheaterAtoPlan } from './ato';
import { isClearOfAirfieldRunways } from './atmospherePlan';
import { StandPlan, standSizeFor, type AirfieldStand } from '../world/airfieldLayout';
import { bridgeAhead, bridgeRepairHours, campaignBridges, isBridgeDown } from './bridges';
import { computeSovietCapZones } from './capZones';
import { ensureDryLandPosition, ensureOpenWaterPosition, isFlatTestTerrain } from './placement';
import {
  activeSovietAirhead, ensureCampaignAccounting, frontDistanceToCapitalKm, frontPosition, isKievAlive, liveCount,
} from './state';
import { OSLO_TERRITORIAL_LIMIT_Y_M } from './osloTheater';
import { theaterPackById, type TheaterPackDescriptor } from './theaterPacks';
import { EAST_COAST_X_M, LANDING_SHIP_IDS, NORTH_ROUTE, REYKJAVIK_PORT_FEEDER, SOUTH_ROUTE, routeLengthKm, type CampaignState, type GeneratedMission, type MissionKind, type PersistentUnit, type TargetAssignment } from './types';

/** Emits something an anti-radar missile can home on. */
const hasRadar = (typeId: string): boolean => /^(sa-(6|8|10|11)|ewr|zsu)/.test(typeId);

function ipRelativeToHome(
  pack: TheaterPackDescriptor,
  homeX: number,
  homeY: number,
  tx: number,
  ty: number,
  icelandOffsetX: number,
  osloBackM: number,
): { ipX: number; ipY: number } {
  if (pack.isIceland) {
    return { ipX: tx + icelandOffsetX, ipY: ty };
  }
  const dx = homeX - tx;
  const dy = homeY - ty;
  const d = Math.max(1, Math.hypot(dx, dy));
  const step = Math.min(osloBackM, d * 0.48);
  return {
    ipX: Math.round(tx + (dx / d) * step),
    ipY: Math.round(ty + (dy / d) * step),
  };
}

// Dynamic SF2-style mission generation and 3D campaign world target spawning.

/** Select a distinct, live secondary / opportunity target for a generated mission. */
export function selectSecondaryMissionTarget(
  c: CampaignState,
  primaryFocusId: string,
  primaryX: number,
  primaryY: number,
  primaryKind: MissionKind,
): TargetAssignment | null {
  if (primaryKind === 'EVACUATION') return null;

  // Turn 1 peacetime overflight: secondary photo-ID pass over Carrier Kiev group if live
  if (!c.hostilitiesOpen) {
    const kpug = c.taskForces.find((tf) => tf.id !== primaryFocusId && tf.role === 'carrier' && liveCount(tf.ships) > 0);
    if (!kpug) return null;
    return {
      kind: 'RECON',
      name: `${kpug.name} (Deck Photo ID)`,
      x: kpug.x,
      y: kpug.y,
      focusId: kpug.id,
      detail: `Secondary Weapons-Hold photo pass on Kiev flight deck (${liveCount(kpug.ships)} ships) if fuel allows.`,
    };
  }

  interface Candidate {
    score: number;
    target: TargetAssignment;
  }
  const candidates: Candidate[] = [];
  const scoreProximity = (x: number, y: number): number => {
    const km = Math.hypot(x - primaryX, y - primaryY) / 1000;
    return Math.max(0, 60 - km * 0.25);
  };

  for (const tf of c.taskForces) {
    if (tf.id === primaryFocusId || liveCount(tf.ships) === 0) continue;
    const synergy =
      primaryKind === 'ANTI-SHIP'
        ? (tf.role === 'kug' || tf.role === 'amphibious' ? 35 : 22)
        : primaryKind === 'SEAD'
          ? (tf.role === 'kug' ? 38 : 18)
          : 16;
    const detail = tf.role === 'kug'
      ? `Secondary anti-ship / radar target (${liveCount(tf.ships)} ships · SA-N-6 umbrella)`
      : tf.role === 'supply'
        ? `Secondary supply convoy (${liveCount(tf.ships)} ships)`
      : tf.role === 'amphibious'
        ? `Secondary landing force (${tf.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length} landing craft afloat)`
        : `Secondary carrier strike opportunity (${liveCount(tf.ships)} ships)`;
    candidates.push({
      score: synergy + scoreProximity(tf.x, tf.y),
      target: {
        kind: 'ANTI-SHIP',
        name: tf.name,
        x: tf.x,
        y: tf.y,
        focusId: tf.id,
        detail,
      },
    });
  }

  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.id === primaryFocusId || liveCount(fm.units) === 0) continue;
    if (fm.kind === 'airfield') {
      const af = c.airfields.find((a) => a.id === fm.airfieldId);
      if (!af || af.owner !== 'soviet' || !af.operational) continue;
      const synergy = primaryKind === 'SEAD' ? 36 : primaryKind === 'GROUND-ATTACK' ? 28 : 24;
      candidates.push({
        score: synergy + scoreProximity(fm.x, fm.y),
        target: {
          kind: 'AIRFIELD-STRIKE',
          name: `Crater ${af.name} (${af.id})`,
          x: fm.x,
          y: fm.y,
          focusId: fm.id,
          detail: `Secondary OCA runway/POL strike (${af.airheadStage.toUpperCase()})`,
        },
      });
    } else if (fm.kind === 'sam-battery') {
      const synergy = primaryKind === 'AIRFIELD-STRIKE' ? 42 : primaryKind === 'GROUND-ATTACK' ? 34 : 26;
      const at = natoPosition(c, fm);
      candidates.push({
        score: synergy + scoreProximity(at.x, at.y),
        target: {
          kind: 'SEAD',
          name: fm.name,
          x: at.x,
          y: at.y,
          focusId: fm.id,
          detail: `Secondary SAM suppression. ${batteryReport(c, fm)}`,
        },
      });
    } else if (fm.kind === 'armour-column') {
      const synergy = primaryKind === 'SEAD' || primaryKind === 'AIRFIELD-STRIKE' ? 35 : 28;
      candidates.push({
        score: synergy + scoreProximity(fm.x, fm.y),
        target: {
          kind: 'GROUND-ATTACK',
          name: fm.name,
          x: fm.x,
          y: fm.y,
          focusId: fm.id,
          detail: `Secondary interdiction column (${knownVehicles(c, fm)})`,
        },
      });
    } else if (fm.kind === 'logistics') {
      const synergy = primaryKind === 'GROUND-ATTACK' ? 32 : 24;
      candidates.push({
        score: synergy + scoreProximity(fm.x, fm.y),
        target: {
          kind: 'GROUND-ATTACK',
          name: fm.name,
          x: fm.x,
          y: fm.y,
          focusId: fm.id,
          detail: `Secondary Route 1 supply shuttle interdiction (${knownVehicles(c, fm)})`,
        },
      });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]!.target;
}

/** Generate the Strike Fighters 2–style dynamic tasking board for the current campaign state. */
export function generateMissions(c: CampaignState): GeneratedMission[] {
  const out: GeneratedMission[] = [];
  const pack = theaterPackById(c.packId);
  const home = pack.homeBase;
  const homeAf = c.airfields.find((a) => a.id === home);
  const homeX = homeAf?.x ?? (pack.isIceland ? -886 : 27_000);
  const homeY = homeAf?.y ?? (pack.isIceland ? 1 : 33_210);
  const ipOffsetM = 52_000;

  // 0. DEFEAT EPILOGUE — PLAYABLE EVACUATION!
  if (c.status === 'defeat') {
    out.push({
      id: `t${c.turn}-evac-${pack.isIceland ? 'greenland' : 'bergen'}`,
      turn: c.turn,
      kind: 'EVACUATION',
      title: pack.evacTitle,
      summary: pack.evacSummary,
      briefing: pack.evacBriefing,
      aircraft: 'tsr2',
      recommendedLoadout: 'clean',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: pack.evacTargetX,
      targetY: pack.evacTargetY,
      targetName: pack.evacTargetName,
      ipX: Math.round(pack.evacTargetX * 0.5),
      ipY: Math.round(pack.evacTargetY * 0.5),
      transitAltFt: 15_000,
      focusId: pack.isIceland ? 'evac-greenland' : 'evac-bergen',
      oneWay: true,
      primaryTarget: {
        kind: 'EVACUATION',
        name: pack.evacTargetName,
        x: pack.evacTargetX,
        y: pack.evacTargetY,
        focusId: pack.isIceland ? 'evac-greenland' : 'evac-bergen',
        detail: `One-way ferry departure westbound out of ${pack.shortTitle.split(' ')[0]} airspace.`,
      },
      secondaryTarget: null,
    });
    return out;
  }

  const deso = c.taskForces.find((t) => t.id === 'tf-deso');
  const kug = c.taskForces.find((t) => t.id === 'tf-kug');
  const kpug = c.taskForces.find((t) => t.id === 'tf-kpug');

  // 1. TURN 1 — PEACETIME SHADOWING OVERFLIGHT
  if (!c.hostilitiesOpen && deso) {
    const nmStandoff = pack.isIceland
      ? Math.round((deso.x - EAST_COAST_X_M) / 1852)
      : Math.max(10, Math.round((OSLO_TERRITORIAL_LIMIT_Y_M - deso.y) / 1852));
    const dirLbl = pack.isIceland ? 'East' : 'South';
    const ip = ipRelativeToHome(pack, homeX, homeY, deso.x, deso.y, -ipOffsetM, 42_000);
    out.push({
      id: `t${c.turn}-recon-shadow`,
      turn: c.turn,
      kind: 'RECON',
      title: `Cold War Shadowing Overflight — ${pack.isIceland ? 'Northern' : 'Baltic'} Fleet (${nmStandoff} NM ${dirLbl})`,
      summary: pack.isIceland
        ? 'Long-range Weapons Hold overflight ~200 NM off Iceland to determine if the Soviet fleet is on exercise or preparing an invasion.'
        : `Weapons Hold reconnaissance over Skagerrak (${nmStandoff} NM S of Færder) to confirm Baltic amphibious deck loads.`,
      briefing: pack.isIceland
        ? `PEACETIME ROE — WEAPONS HOLD. Soviet Northern Fleet warships (Kiev, Kirov, Marshal Ustinov, Murmansk) and 37th Landing Ship Division LSTs are steaming west ${nmStandoff} NM off East Iceland (~435 NM from Keflavík, no air-to-air tankers). NATO cannot yet confirm if this is exercise SPRINGEX-86 or an invasion. Soviet vessels hold fire — overfly the flagship visually to inspect their decks for loaded invasion armour, then RTB Keflavík (BIKF).`
        : `PEACETIME ROE — WEAPONS HOLD. Soviet Baltic Fleet warships and 76th Landing Brigade LSTs are steaming north across Skagerrak ${nmStandoff} NM south of Oslofjord narrows. Fly south from Gardermoen (ENGM) under Weapons Hold, visually inspect their decks for embarked armour/infantry, and RTB Gardermoen.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'bvr-skyflash',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: deso.x,
      targetY: deso.y,
      targetName: deso.name,
      ipX: ip.ipX,
      ipY: ip.ipY,
      transitAltFt: 30_000,
      focusId: deso.id,
      primaryTarget: {
        kind: 'RECON',
        name: deso.name,
        x: deso.x,
        y: deso.y,
        focusId: deso.id,
        detail: `Visual overflight of Soviet flagship & landing ship decks (${nmStandoff} NM ${dirLbl.toLowerCase()}).`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, deso.id, deso.x, deso.y, 'RECON'),
    });
    return out;
  }

  // The war is over: only the epilogue patrol is left.
  const over = c.status !== 'active';

  // 2. ONCE SCENARIO TURNS HOT: ANTI-SHIP STRIKES IMMEDIATELY AT TOP PRIORITY!
  const refBeachAf = c.airfields.find((a) => a.id === pack.beachheadBase);
  const supplyTf = c.taskForces.find((t) => t.role === 'supply' && !t.landed);
  for (const tf of [deso, kug, kpug, supplyTf]) {
    if (over || !tf || liveCount(tf.ships) === 0) continue;
    const nmOffshore = Math.max(4, Math.round(Math.hypot(tf.x - (refBeachAf?.x ?? 356_404), tf.y - (refBeachAf?.y ?? 55_334)) / 1852));
    const lstLeft = tf.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
    const kievStillAfloat = tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed);
    const statusTag = tf.role === 'supply'
      ? (tf.anchored ? 'UNLOADING' : 'INBOUND')
      : tf.anchored
      ? `ANCHORED · ${pack.isIceland ? 'INSIDE 12 NM' : 'OSLOFJORD'}`
      : tf.role === 'carrier'
        ? (pack.isIceland ? (kievStillAfloat ? 'OFFSHORE CARRIER BOX' : 'ESCORT GROUP · KIEV SUNK') : 'SKAGERRAK SCREEN')
        : 'INSIDE 12 NM';
    const summary = tf.role === 'supply'
      ? `Sink the supply ships before they unload fuel and ammunition for the Soviet columns. Two frigates are the only escort.`
      : tf.goneHome
      ? `Sink the gunfire ships off the beach (${liveCount(tf.ships)} left). The landing ships have unloaded and gone home.`
      : tf.role === 'amphibious'
      ? `Sink landing ships & craft (${lstLeft} Alligator/Ropucha/Aist/Ondatra left), Ro-Ro & oiler before more troops reach the beach!`
      : tf.role === 'kug'
        ? `Break the anchored SAM air-cover screen (${liveCount(tf.ships)} ships live) guarding the landing zone!`
        : pack.isIceland
          ? (kievStillAfloat
            ? `Strike Soviet carrier Kiev & escorts (${liveCount(tf.ships)} ships) to rid the theater of the Yak-38M jets & Ka-27 helicopters aboard for good!`
            : `Mop up surviving KPUG escorts (${liveCount(tf.ships)} ships left — carrier Kiev already SUNK & carrier air eliminated).`)
          : `Break the Baltic ASW/EW screen (${liveCount(tf.ships)} ships) in outer Skagerrak!`;
    const tfIp = ipRelativeToHome(pack, homeX, homeY, tf.x, tf.y, -ipOffsetM, 42_000);
    out.push({
      id: `t${c.turn}-ashm-${tf.id}`,
      turn: c.turn,
      kind: 'ANTI-SHIP',
      title: `Anti-Ship Strike — ${tf.role === 'carrier' && pack.isIceland && !kievStillAfloat ? 'Northern Fleet KPUG Escorts' : tf.name} (${statusTag})`,
      summary,
      briefing: `SCENARIO HOT — WEAPONS FREE. ${tf.name} is ${tf.anchored ? 'anchored ~' + nmOffshore + ' NM off shore projecting heavy air cover' : 'operating ~' + nmOffshore + ' NM seaward'} (${liveCount(tf.ships)} vessels live). ${tf.role === 'supply'
        ? 'The cargo ships cannot shoot back; the Krivak frigates can, with short-range SA-N-4. Stay low, launch Sea Eagles at the cargo ships from outside 10 NM, and turn away.'
        : 'Drop below 200 ft TFR to under-fly SA-N-3 (100 m floor), switch on Sky Shadow ECM (Z), and ripple Sea Eagle salvos (2+ missiles) to punch through AK-630 CIWS and PK-2 chaff.'}`,
      aircraft: 'tsr2',
      recommendedLoadout: 'maritime-strike',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: tf.x,
      targetY: tf.y,
      targetName: tf.name,
      ipX: tfIp.ipX,
      ipY: tfIp.ipY,
      transitAltFt: 15_000,
      focusId: tf.id,
      primaryTarget: {
        kind: 'ANTI-SHIP',
        name: tf.name,
        x: tf.x,
        y: tf.y,
        focusId: tf.id,
        detail: summary,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, tf.id, tf.x, tf.y, 'ANTI-SHIP'),
    });
  }

  // 2b. PRIORITIZED NATO LIBERATION SIEGE SUPPORT — BREAK SOVIET GARRISON HOLD ON CONTESTED AIRFIELDS!
  for (const af of c.airfields) {
    if (over || af.owner !== 'contested' || af.siegeAttackerFaction !== 'nato') continue;
    const fm = c.formations.find(
      (f) => f.faction === 'soviet' && (f.id === `airhead-${af.id.toLowerCase()}` || (f.airfieldId === af.id && f.kind === 'sam-battery')),
    );
    const at = fm ? natoPosition(c, fm) : af;
    const tx = at.x;
    const ty = at.y;
    const focusId = fm?.id ?? af.id;
    const hrsLeft = Math.max(1, Math.round(af.siegeHoursLeft ?? 3));
    const libIp = ipRelativeToHome(pack, homeX, homeY, tx, ty, -32_000, 32_000);
    out.push({
      id: `t${c.turn}-lib-${af.id.toLowerCase()}`,
      turn: c.turn,
      kind: 'GROUND-ATTACK',
      title: `Liberation Close Air Support — Storm ${af.name} (${af.id})`,
      summary: `NATO Marines are assaulting ${af.id} (~${hrsLeft}h siege). Knock out Soviet perimeter bunkers, ZSU-23-4s & SAMs to reopen the diversion runway immediately!`,
      briefing: `COUNTER-OFFENSIVE PRIORITY. NATO columns have reached ${af.name} (${af.id}) and locked Soviet airhead defenders in a perimeter battle (~${hrsLeft}h siege). Support the assault with Mavericks, Paveway IIs, or BL755s to silence remaining Soviet airhead defenses & ZSU-23-4/SAM positions — once cleared, ${af.id} reopens immediately as a friendly NATO diversion strip!`,
      aircraft: 'tsr2',
      recommendedLoadout: 'cas-maverick',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: tx,
      targetY: ty,
      targetName: `${af.name} (${af.id}) Soviet Garrison`,
      ipX: libIp.ipX,
      ipY: libIp.ipY,
      transitAltFt: 5000,
      focusId,
      primaryTarget: {
        kind: 'GROUND-ATTACK',
        name: `${af.name} (${af.id}) Perimeter Garrison`,
        x: tx,
        y: ty,
        focusId,
        detail: `Liberation siege support (~${hrsLeft}h remaining) — clear remaining Soviet defenders.`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, focusId, tx, ty, 'GROUND-ATTACK'),
    });
  }

  // 3. GROUND ATTACK / HIGH-TEMPO INTERDICTION ON SOVIET SPEARHEADS!
  for (const fm of c.formations) {
    if (over || fm.faction !== 'soviet' || fm.kind !== 'armour-column' || liveCount(fm.units) === 0) continue;
    const front = c.fronts.find((f) => f.id === fm.frontId)!;
    const pos = frontPosition(front);
    const distRvk = frontDistanceToCapitalKm(front, pack.id);
    const natoNote = front.natoStrength <= 0 ? 'NO NATO ground forces in their path!' : `NATO blocking elements at ${front.natoStrength}%.`;
    const casIp = ipRelativeToHome(pack, homeX, homeY, fm.x, fm.y, -32_000, 32_000);
    out.push({
      id: `t${c.turn}-cas-${fm.id}`,
      turn: c.turn,
      kind: 'GROUND-ATTACK',
      title: `High-Tempo Interdiction — ${fm.name} (${pos.sectorName})`,
      summary: `Stop advancing Soviet troops & armour (${knownVehicles(c, fm)}, ${distRvk} km from ${pack.capitalName}) — ${natoNote}`,
      briefing: `${fm.name} is pushing through ${pos.sectorName} (${Math.round(front.progressPct)}% toward capturing ${pack.capitalName}, ${distRvk} km away). ${natoNote} Fly low-level TFR interdiction, use GMTI radar and TIALD with your WSO to pick off mobile SA-8/SA-13/ZSU-23-4 escorts with AGM-65D Mavericks or Paveway II, then shred tanks, BM-21 Grads, and Naval Infantry with BL755 clusters.`,
      aircraft: 'tsr2',
      recommendedLoadout: c.timeOfDay === 'dusk' ? 'strike-lgb' : 'cas-maverick',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: casIp.ipX,
      ipY: casIp.ipY,
      transitAltFt: 5000,
      focusId: fm.id,
      primaryTarget: {
        kind: 'GROUND-ATTACK',
        name: fm.name,
        x: fm.x,
        y: fm.y,
        focusId: fm.id,
        detail: `${knownVehicles(c, fm)} at ${pos.sectorName} (${distRvk} km to ${pack.capitalName}).`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, fm.id, fm.x, fm.y, 'GROUND-ATTACK'),
    });
  }

  // 3a. SUPPLY TRUCKS: a column without them stops when its own stores run out.
  for (const fm of c.formations) {
    const trucks = fm.units.filter((u) => !u.destroyed && isSupplyTruck(u)).length;
    if (over || fm.faction !== 'soviet' || fm.kind !== 'logistics' || trucks === 0) continue;
    const trIp = ipRelativeToHome(pack, homeX, homeY, fm.x, fm.y, -32_000, 32_000);
    const detail = `Locals report ${aboutCount(trucks)} trucks on the road. The column they feed is ${fuelReport(columnLoads(c, fm.frontId))}.`;
    out.push({
      id: `t${c.turn}-log-${fm.id}`,
      turn: c.turn,
      kind: 'GROUND-ATTACK',
      title: `Supply Truck Strike — ${fm.frontId === 'north' ? 'North' : 'South'} Road`,
      summary: `Burn the trucks and the ${fm.frontId === 'north' ? 'northern' : 'southern'} column stops when its fuel runs out. ${detail}`,
      briefing: `${fm.name}: ${detail} Soft targets with one BTR for company, well behind the front. BL755s and the gun are enough.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'cas-maverick',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: trIp.ipX,
      ipY: trIp.ipY,
      transitAltFt: 5000,
      focusId: fm.id,
      primaryTarget: { kind: 'GROUND-ATTACK', name: fm.name, x: fm.x, y: fm.y, focusId: fm.id, detail },
      secondaryTarget: selectSecondaryMissionTarget(c, fm.id, fm.x, fm.y, 'GROUND-ATTACK'),
    });
  }

  // 3b. BRIDGE STRIKE: drop the river crossing in front of a spearhead.
  for (const front of c.fronts) {
    if (over || !front.active || !c.formations.some((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === front.id && liveCount(f.units) > 0)) continue;
    const next = bridgeAhead(c, front);
    if (!next) continue;
    const { site } = next;
    const x = Math.round((site.x1 + site.x2) / 2);
    const y = Math.round((site.y1 + site.y2) / 2);
    const km = Math.round(((next.startPct - front.progressPct) / 100) * routeLengthKm(front.route));
    const uid = bridgeUid(site.id);
    const name = `${site.river} Bridge`;
    const bombs = bridgeStrengthKg(next.lengthM) <= 243 ? 'one Paveway II or delay-fuzed 1000 lb bomb' : 'two Paveway IIs or delay-fuzed 1000 lb bombs';
    const detail = `${Math.round(next.lengthM)} m road bridge ${km} km ahead of the spearhead. Needs ${bombs} on the deck.`;
    const brIp = ipRelativeToHome(pack, homeX, homeY, x, y, -32_000, 32_000);
    out.push({
      id: `t${c.turn}-${uid}`,
      turn: c.turn,
      kind: 'GROUND-ATTACK',
      title: `Bridge Strike — ${name} (Route 1, ${front.id === 'north' ? 'north' : 'south'})`,
      summary: `Drop the ${Math.round(next.lengthM)} m bridge ${km} km ahead of the Soviet spearhead. Tanks, guns and trucks stop at the bank; only amphibious vehicles go on.`,
      briefing: `The Soviet column has to cross the ${site.river} ${km} km ahead of it. Put ${bombs} on the deck: near misses, cluster bombs, Mavericks and guns will not drop it. Tanks, howitzers, Grads and trucks will queue at the bank for the ${bridgeRepairHours(next.lengthM)} hours or so that engineers need once they get there, a good target for the next sortie. PT-76s, BTRs and other swimmers will cross beside the ruin and go on alone.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'strike-lgb',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: x,
      targetY: y,
      targetName: name,
      ipX: brIp.ipX,
      ipY: brIp.ipY,
      transitAltFt: 5000,
      focusId: uid,
      dmpiUid: uid,
      dmpiName: name,
      primaryTarget: { kind: 'GROUND-ATTACK', name, x, y, focusId: uid, dmpiUid: uid, dmpiName: name, detail },
      secondaryTarget: selectSecondaryMissionTarget(c, uid, x, y, 'GROUND-ATTACK'),
    });
  }

  // 4. OCA AIRFIELD STRIKE — CRATER CAPTURED SOVIET AIRHEADS
  for (const fm of c.formations) {
    if (over || fm.faction !== 'soviet' || fm.kind !== 'airfield' || !fm.airfieldId) continue;
    const af = c.airfields.find((a) => a.id === fm.airfieldId);
    if (!af || af.owner !== 'soviet' || !af.operational) continue;
    const stageDesc = af.airheadStage === 'fighter-ops'
      ? `ACTIVE FIGHTER BASE (${pack.airheadAir.fighterText} airborne!)`
      : af.airheadStage === 'supplying'
        ? `STAGING AIRHEAD (VTA airlift + ${pack.airheadAir.supplyingText} active!)`
        : 'NEWLY SEIZED (VTA Il-76MD / An-22 airlift incoming — crater now before the fighters ferry in!)';
    const ocaIp = ipRelativeToHome(pack, homeX, homeY, fm.x, fm.y, -36_000, 36_000);
    out.push({
      id: `t${c.turn}-oca-${af.id.toLowerCase()}`,
      turn: c.turn,
      kind: 'AIRFIELD-STRIKE',
      title: `Airfield Strike (OCA) — Crater ${af.name} (${af.id})`,
      summary: `${stageDesc} Destroy runway & jet fuel farm to halt Soviet airlift & ground forward fighters for 9-15 hours.`,
      briefing: `Soviet fighters can only sustain dense local CAP by ferrying/airlifting into ${af.id}. Status: ${stageDesc} Penetrate low on TFR, destroy the Main Runway (delay fuze, Paveway II or MC 1000 lb) and Jet Fuel Depot to shut down ${af.id} until Soviet engineers can repair it (~9-15h).`,
      aircraft: 'tsr2',
      recommendedLoadout: 'strike-lgb',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: ocaIp.ipX,
      ipY: ocaIp.ipY,
      transitAltFt: 15_000,
      focusId: fm.id,
      primaryTarget: {
        kind: 'AIRFIELD-STRIKE',
        name: `${af.name} (${af.id}) Runway & POL`,
        x: fm.x,
        y: fm.y,
        focusId: fm.id,
        detail: `${stageDesc} — crater strip & fuel farm.`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, fm.id, fm.x, fm.y, 'AIRFIELD-STRIKE'),
    });
  }

  // 5. SEAD IRON HAND — SUPPRESS SOVIET LAND SAM BATTERIES
  for (const fm of c.formations) {
    if (over || fm.faction !== 'soviet' || fm.kind !== 'sam-battery' || !fm.units.some((u) => !u.destroyed && hasRadar(u.typeId))) continue;
    const at = natoPosition(c, fm);
    const seadIp = ipRelativeToHome(pack, homeX, homeY, at.x, at.y, -38_000, 38_000);
    out.push({
      id: `t${c.turn}-sead-${fm.id}`,
      turn: c.turn,
      kind: 'SEAD',
      title: `SEAD Iron Hand — ${fm.name}`,
      summary: `Suppress Soviet air-defence radars. ${batteryReport(c, fm)}`,
      briefing: `${fm.name} is protecting Soviet airheads and advancing columns. Stay masked behind ridges on 200 ft TFR, engage Sky Shadow ECM (Z), let your WSO lock emitting fire-control radars with BAe ALARM (Tab → 1), and blind the battery.${at.located ? '' : ' Nobody has pinned it down yet: locals only know the area, so expect to find it when its radar comes on.'}`,
      aircraft: 'tsr2',
      recommendedLoadout: 'sead-alarm',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: at.x,
      targetY: at.y,
      targetName: fm.name,
      ipX: seadIp.ipX,
      ipY: seadIp.ipY,
      transitAltFt: 15_000,
      focusId: fm.id,
      primaryTarget: {
        kind: 'SEAD',
        name: fm.name,
        x: at.x,
        y: at.y,
        focusId: fm.id,
        detail: `Destroy emitting fire-control radars & launchers. ${batteryReport(c, fm)}`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, fm.id, at.x, at.y, 'SEAD'),
    });
  }

  // Victory / fallback patrol
  if (out.length === 0) {
    const patrolX = pack.isIceland ? EAST_COAST_X_M + 40_000 : 0;
    const patrolY = pack.isIceland ? 120_000 : -88_000;
    const patrolName = pack.isIceland ? 'East Iceland Sea Approaches' : 'Skagerrak & Oslofjord Sea Lanes';
    out.push({
      id: `t${c.turn}-patrol-${c.status}`,
      turn: c.turn,
      kind: 'RECON',
      title: c.status === 'victory'
        ? (pack.isIceland ? 'Victory Patrol — GIUK Gap Maritime Sweep' : 'Victory Patrol — Skagerrak & Oslofjord Sweep')
        : `${c.status === 'stalemate' ? 'Ceasefire Patrol' : 'Maritime Patrol'} — ${patrolName}`,
      summary: c.status === 'victory'
        ? `${pack.capitalName} is safe and Soviet invasion forces have withdrawn. Fly a victory sweep or start a new campaign.`
        : c.status === 'stalemate'
          ? 'The ceasefire holds. Fly a last patrol or start a new campaign.'
          : `Patrol the ${patrolName}.`,
      briefing: c.statusReason ?? `Patrol the ${patrolName} and verify Soviet withdrawal.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'bvr-skyflash',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: patrolX,
      targetY: patrolY,
      targetName: patrolName,
      ipX: pack.isIceland ? EAST_COAST_X_M - 15_000 : 0,
      ipY: pack.isIceland ? 120_000 : -45_000,
      transitAltFt: 20_000,
      focusId: 'epilogue',
      primaryTarget: {
        kind: 'RECON',
        name: patrolName,
        x: patrolX,
        y: patrolY,
        focusId: 'epilogue',
        detail: `${pack.isIceland ? 'GIUK' : 'Skagerrak'} maritime patrol & withdrawal verification.`,
      },
      secondaryTarget: null,
    });
  }

  return out.map((m) => markApproximate(c, m));
}

/** Flag a mission whose target has only been reported, so that steering leads to the area and not to the battery. */
function markApproximate(c: CampaignState, m: GeneratedMission): GeneratedMission {
  const fm = c.formations.find((f) => f.id === m.focusId);
  return fm && !isLocated(c, fm) ? { ...m, approximate: true } : m;
}

export interface FragTargetCandidate {
  focusId: string;
  label: string;
  category: 'task-force' | 'airfield' | 'sam-battery' | 'armour-column' | 'logistics' | 'cap-zone';
  defaultKind: MissionKind;
  allowedKinds: MissionKind[];
  x: number;
  y: number;
  detail: string;
}

export interface DmpiCandidate {
  uid: string;
  name: string;
  kind: string;
  x: number;
  y: number;
  priority: number;
}

/** List every live hostile entity on the campaign map that the player can frag a custom sortie against. */
export function listFraggableTargets(c: CampaignState): FragTargetCandidate[] {
  if (c.status === 'defeat') return [];
  const out: FragTargetCandidate[] = [];

  for (const tf of c.taskForces) {
    const alive = liveCount(tf.ships);
    if (alive === 0) continue;
    const allowedKinds: MissionKind[] = c.hostilitiesOpen
      ? ['ANTI-SHIP', 'SEAD', 'RECON']
      : ['RECON'];
    out.push({
      focusId: tf.id,
      label: tf.name,
      category: 'task-force',
      defaultKind: allowedKinds[0]!,
      allowedKinds,
      x: tf.x,
      y: tf.y,
      detail: `${alive} warship${alive === 1 ? '' : 's'} afloat · ${tf.anchored ? 'Anchored' : `${tf.speedKt ?? 18} kt`}`,
    });
  }

  for (const af of c.airfields) {
    const isSovietOp = af.owner === 'soviet' && af.operational;
    const isNatoLib = af.owner === 'contested' && af.siegeAttackerFaction === 'nato';
    if (!isSovietOp && !isNatoLib) continue;
    const fm = c.formations.find((f) => f.faction === 'soviet' && f.kind === 'airfield' && f.airfieldId === af.id);
    const focusId = fm?.id ?? af.id;
    const allowedKinds: MissionKind[] = !c.hostilitiesOpen
      ? ['RECON']
      : isNatoLib
        ? ['GROUND-ATTACK', 'AIRFIELD-STRIKE', 'SEAD', 'RECON']
        : ['AIRFIELD-STRIKE', 'SEAD', 'RECON'];
    out.push({
      focusId,
      label: `${af.name} (${af.id})`,
      category: 'airfield',
      defaultKind: allowedKinds[0]!,
      allowedKinds,
      x: fm?.x ?? af.x,
      y: fm?.y ?? af.y,
      detail: isNatoLib
        ? `NATO Liberation Siege (~${Math.max(1, Math.round(af.siegeHoursLeft ?? 3))}h remaining)`
        : `Soviet Airhead · ${af.airheadStage.toUpperCase()}`,
    });
  }

  for (const fm of c.formations) {
    const alive = liveCount(fm.units);
    if (fm.faction !== 'soviet' || alive === 0) continue;
    if (fm.kind === 'sam-battery') {
      const allowedKinds: MissionKind[] = c.hostilitiesOpen ? ['SEAD', 'GROUND-ATTACK', 'RECON'] : ['RECON'];
      const at = natoPosition(c, fm);
      out.push({
        focusId: fm.id,
        label: fm.name,
        category: 'sam-battery',
        defaultKind: allowedKinds[0]!,
        allowedKinds,
        x: at.x,
        y: at.y,
        detail: batteryReport(c, fm),
      });
    } else if (fm.kind === 'armour-column' || fm.kind === 'logistics') {
      const allowedKinds: MissionKind[] = c.hostilitiesOpen ? ['GROUND-ATTACK', 'RECON'] : ['RECON'];
      out.push({
        focusId: fm.id,
        label: fm.name,
        category: fm.kind,
        defaultKind: allowedKinds[0]!,
        allowedKinds,
        x: fm.x,
        y: fm.y,
        detail: fm.kind === 'logistics'
          ? `Route 1 supply convoy (${knownVehicles(c, fm)})`
          : `Advancing mechanised column (${knownVehicles(c, fm)})`,
      });
    }
  }

  if (c.hostilitiesOpen) {
    for (const cap of computeSovietCapZones(c)) {
      out.push({
        focusId: cap.id,
        label: `${cap.label} (${cap.aircraftLabel})`,
        category: 'cap-zone',
        defaultKind: 'FIGHTER-SWEEP',
        allowedKinds: ['FIGHTER-SWEEP'],
        x: cap.x,
        y: cap.y,
        detail: `${Math.round(cap.radiusM / 1852)} NM Soviet CAP belt`,
      });
    }
  }

  return out;
}

const FRAG_LOADOUT_BY_KIND: Record<MissionKind, string> = {
  'ANTI-SHIP': 'maritime-strike',
  SEAD: 'sead-alarm',
  'AIRFIELD-STRIKE': 'strike-lgb',
  'GROUND-ATTACK': 'cas-maverick',
  'FIGHTER-SWEEP': 'bvr-skyflash',
  RECON: 'bvr-skyflash',
  EVACUATION: 'clean',
};

/** Generate a Falcon 4.0–style custom-fragged campaign sortie against any clicked hostile target. */
export function fragCustomCampaignMission(
  c: CampaignState,
  focusId: string,
  kindOverride?: MissionKind,
): GeneratedMission | null {
  const cand = listFraggableTargets(c).find((t) => t.focusId === focusId);
  if (!cand) return null;
  const kind: MissionKind = kindOverride && cand.allowedKinds.includes(kindOverride)
    ? kindOverride
    : cand.defaultKind;

  const pack = theaterPackById(c.packId);
  const homeAf = c.airfields.find((a) => a.id === pack.homeBase);
  const homeX = homeAf?.x ?? (pack.isIceland ? -886 : 27_000);
  const homeY = homeAf?.y ?? (pack.isIceland ? 1 : 33_210);
  const dx = cand.x - homeX;
  const dy = cand.y - homeY;
  const distM = Math.max(1, Math.hypot(dx, dy));
  const ipBackM = Math.min(kind === 'FIGHTER-SWEEP' ? 56_000 : 34_000, distM * 0.45);
  const ipX = Math.round(cand.x - (dx / distM) * ipBackM);
  const ipY = Math.round(cand.y - (dy / distM) * ipBackM);

  const kindLabel = kind === 'ANTI-SHIP' ? 'Anti-Ship Strike'
    : kind === 'SEAD' ? 'SEAD Suppression'
      : kind === 'AIRFIELD-STRIKE' ? 'Airfield Strike (OCA)'
        : kind === 'GROUND-ATTACK' ? 'Ground Interdiction'
          : kind === 'FIGHTER-SWEEP' ? 'Fighter Sweep'
            : 'Armed Recon Overflight';
  const transitAltFt = kind === 'FIGHTER-SWEEP' || kind === 'RECON'
    ? 25_000
    : kind === 'GROUND-ATTACK'
      ? 5_000
      : 15_000;
  const roeNote = c.hostilitiesOpen
    ? 'Custom-fragged SACLANT package authorized. Weapons free on target.'
    : 'Peacetime Weapons Hold over international waters — photograph target and hold fire unless fired upon.';

  return markApproximate(c, {
    id: `t${c.turn}-frag-${cand.focusId}`,
    turn: c.turn,
    kind,
    title: `${kindLabel} — ${cand.label}`,
    summary: `Custom-fragged ${kindLabel.toLowerCase()} against ${cand.label} (${cand.detail}).`,
    briefing: `${roeNote} Target: ${cand.label} (${cand.detail}). Adjust your ingress axis, package flights, DMPI aimpoint, and lead/wingman ordnance before launch.`,
    aircraft: 'tsr2',
    recommendedLoadout: FRAG_LOADOUT_BY_KIND[kind],
    homeAirfield: pack.homeBase,
    weather: c.weather,
    timeOfDay: c.timeOfDay,
    targetX: cand.x,
    targetY: cand.y,
    targetName: cand.label,
    ipX,
    ipY,
    transitAltFt,
    focusId: cand.focusId,
    primaryTarget: {
      kind,
      name: cand.label,
      x: cand.x,
      y: cand.y,
      focusId: cand.focusId,
      detail: cand.detail,
    },
    secondaryTarget: selectSecondaryMissionTarget(c, cand.focusId, cand.x, cand.y, kind),
  });
}

function shipDmpiPriority(u: PersistentUnit): number {
  if (u.typeId === 'ship-kirov' || u.typeId === 'ship-kiev') return 100;
  if (u.typeId === 'ship-slava' || u.typeId === 'ship-sverdlov') return 92;
  if (u.typeId === 'ship-alligator' || u.typeId === 'ship-ropucha') return 84;
  if (u.typeId === 'ship-udaloy' || u.typeId === 'ship-sovremenny' || u.typeId === 'ship-krivak') return 74;
  return 60;
}

function formationUnitPriority(fmKind: string, u: PersistentUnit): number {
  if (fmKind === 'airfield') {
    if (u.uid.endsWith('-rwy') || u.typeId.includes('runway')) return 100;
    if (u.uid.endsWith('-pol') || u.typeId.includes('fuel')) return 92;
    if (u.typeId.includes('radar') || u.typeId.includes('sa-')) return 84;
    return 65;
  }
  if (fmKind === 'sam-battery') {
    if (u.typeId.includes('radar') || u.typeId.includes('30n6') || u.typeId.includes('p-37') || u.typeId.includes('snow')) return 98;
    if (u.typeId.includes('sa-')) return 86;
    return 60;
  }
  if (u.typeId.includes('t-80') || u.typeId.includes('t-72')) return 92;
  if (u.typeId.includes('sa-') || u.typeId.includes('zsu')) return 85;
  return 70;
}

/** List selectable high-value aimpoints (DMPIs) near or belonging to a campaign mission objective. */
export function listDmpiCandidatesAt(
  c: CampaignState,
  mission: Pick<GeneratedMission, 'kind' | 'focusId' | 'targetX' | 'targetY'>,
): DmpiCandidate[] {
  if (mission.kind === 'EVACUATION' || mission.kind === 'FIGHTER-SWEEP') return [];
  const out: DmpiCandidate[] = [];
  const seen = new Set<string>();

  for (const tf of c.taskForces) {
    const isFocus = tf.id === mission.focusId;
    if (!isFocus && Math.hypot(tf.x - mission.targetX, tf.y - mission.targetY) > 28_000) continue;
    for (const s of tf.ships) {
      if (s.destroyed || seen.has(s.uid)) continue;
      seen.add(s.uid);
      const sx = s.worldX ?? (tf.x + s.dx);
      const sy = s.worldY ?? (tf.y + s.dy);
      out.push({
        uid: s.uid,
        name: s.hullName ? `${s.hullName} (${s.typeId.replace(/^ship-/, '').toUpperCase()})` : s.typeId.toUpperCase(),
        kind: 'ship',
        x: Math.round(sx),
        y: Math.round(sy),
        priority: shipDmpiPriority(s) + (isFocus ? 25 : 0),
      });
    }
  }

  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || !isLocated(c, fm)) continue;
    const isFocus = fm.id === mission.focusId || fm.airfieldId === mission.focusId;
    if (!isFocus && Math.hypot(fm.x - mission.targetX, fm.y - mission.targetY) > 28_000) continue;
    for (const u of fm.units) {
      if (u.destroyed || seen.has(u.uid)) continue;
      seen.add(u.uid);
      const label = u.hullName ?? (u.uid.endsWith('-rwy') ? 'Main Runway' : u.uid.endsWith('-pol') ? 'Jet Fuel Farm' : u.typeId.toUpperCase());
      out.push({
        uid: u.uid,
        name: label,
        kind: fm.kind,
        x: Math.round(fm.x + u.dx),
        y: Math.round(fm.y + u.dy),
        priority: formationUnitPriority(fm.kind, u) + (isFocus ? 25 : 0),
      });
    }
  }

  if (c.hostilitiesOpen) {
    for (const site of campaignBridges(c)) {
      const x = Math.round((site.x1 + site.x2) / 2);
      const y = Math.round((site.y1 + site.y2) / 2);
      const isFocus = bridgeUid(site.id) === mission.focusId;
      if (isBridgeDown(c, site.id) || (!isFocus && Math.hypot(x - mission.targetX, y - mission.targetY) > 28_000)) continue;
      out.push({ uid: bridgeUid(site.id), name: `${site.river} bridge`, kind: 'bridge', x, y, priority: isFocus ? 125 : 62 });
    }
  }

  out.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  return out.slice(0, 20);
}

/** Bind (or clear) a pilot-designated DMPI aimpoint on a GeneratedMission without mutating the input. */
export function applyDmpiToMission(mission: GeneratedMission, dmpi: DmpiCandidate | null): GeneratedMission {
  const baseName = (mission.primaryTarget?.name ?? mission.targetName).replace(/\s+\[DMPI:[^\]]+\]$/, '');
  if (!dmpi) {
    return {
      ...mission,
      dmpiUid: undefined,
      dmpiName: undefined,
      targetX: mission.primaryTarget?.x ?? mission.targetX,
      targetY: mission.primaryTarget?.y ?? mission.targetY,
      targetName: baseName,
      primaryTarget: mission.primaryTarget
        ? { ...mission.primaryTarget, dmpiUid: undefined, dmpiName: undefined }
        : undefined,
    };
  }
  return {
    ...mission,
    dmpiUid: dmpi.uid,
    dmpiName: dmpi.name,
    targetX: dmpi.x,
    targetY: dmpi.y,
    targetName: `${baseName} [DMPI: ${dmpi.name}]`,
    primaryTarget: mission.primaryTarget
      ? {
          ...mission.primaryTarget,
          name: baseName,
          x: dmpi.x,
          y: dmpi.y,
          dmpiUid: dmpi.uid,
          dmpiName: dmpi.name,
        }
      : {
          kind: mission.kind,
          name: baseName,
          x: dmpi.x,
          y: dmpi.y,
          focusId: mission.focusId,
          dmpiUid: dmpi.uid,
          dmpiName: dmpi.name,
          detail: `Designated DMPI aimpoint: ${dmpi.name}`,
        },
  };
}

/** Instantiate all live campaign ships (honoring anchored state!) and ground units into the 3D world for a sortie. */
export function spawnCampaignWorldTargets(
  c: CampaignState,
  groundAt: (x: number, y: number) => number,
  types: ReadonlyArray<GroundTargetType>,
): GroundTarget[] {
  const byId = new Map(types.map((t) => [t.id, t]));
  const out: GroundTarget[] = [];

  let shuttleLaneIdx = 0;
  for (const tf of c.taskForces) {
    for (const s of tf.ships) {
      if (s.destroyed) continue;
      const baseType = byId.get(s.typeId);
      if (!baseType) continue;
      const statusSuffix = s.withdrawing || s.burning
        ? ' [BURNING · WITHDRAWING]'
        : tf.anchored
          ? ' [ANCHORED]'
          : '';
      const type = s.hullName
        ? { ...baseType, name: `${s.hullName} — ${baseType.name}${statusSuffix}` }
        : statusSuffix
          ? { ...baseType, name: `${baseType.name}${statusSuffix}` }
          : baseType;
      const rawX = s.worldX ?? (tf.x + s.dx);
      const rawY = s.worldY ?? (tf.y + s.dy);
      const safePos = ensureOpenWaterPosition(rawX, rawY, groundAt);

      const isShuttleCraft = tf.id === 'tf-deso'
        && tf.anchored
        && c.hostilitiesOpen
        && (s.typeId === 'ship-aist' || s.typeId === 'ship-ondatra')
        && !s.burning
        && !s.withdrawing;

      if (isShuttleCraft) {
        const lane = shuttleLaneIdx++;
        const beachPt = ensureOpenWaterPosition(357_200 + lane * 240, 50_200 + (lane % 2) * 320, groundAt, {
          maxElevationM: 0.1,
          maxRadiusM: 9_000,
        });
        const fracs = [0.22, 0.50, 0.72, 0.86];
        const f = fracs[lane % fracs.length]!;
        const craftRawX = safePos.x + (beachPt.x - safePos.x) * f;
        const craftRawY = safePos.y + (beachPt.y - safePos.y) * f;
        const craftPos = ensureOpenWaterPosition(craftRawX, craftRawY, groundAt);
        const toBeach = lane % 2 === 0;
        const dx = (toBeach ? beachPt.x : safePos.x) - craftPos.x;
        const dy = (toBeach ? beachPt.y : safePos.y) - craftPos.y;
        const hdg = Math.hypot(dx, dy) > 1 ? Math.atan2(dx, dy) : (s.headingDeg * Math.PI) / 180;
        out.push({
          uid: s.uid,
          type,
          pos: { x: craftPos.x, y: craftPos.y, z: 0 },
          headingRad: hdg,
          destroyed: false,
          damage: s.damage ?? 0,
          anchored: false,
          burning: false,
          withdrawing: false,
          amphibShuttle: {
            shipX: safePos.x,
            shipY: safePos.y,
            beachX: beachPt.x,
            beachY: beachPt.y,
            speedMs: s.typeId === 'ship-aist' ? 22 : 7.5,
            leg: toBeach ? 'to-beach' : 'to-ship',
            waitRemainingS: 0,
          },
        });
        continue;
      }

      out.push({
        uid: s.uid,
        type,
        pos: { x: safePos.x, y: safePos.y, z: 0 },
        headingRad: (s.headingDeg * Math.PI) / 180,
        destroyed: false,
        damage: s.damage ?? 0,
        anchored: s.withdrawing ? false : tf.anchored,
        burning: Boolean(s.burning),
        withdrawing: Boolean(s.withdrawing),
      });
    }
  }

  // The NATO relief convoy, steaming for Reykjavík.
  for (const v of c.natoConvoys ?? []) {
    const p = convoyPosition(c, v);
    if (!p) continue;
    const h = (p.headingDeg * Math.PI) / 180;
    for (const s of v.ships) {
      const baseType = byId.get(s.typeId);
      if (s.destroyed || !baseType) continue;
      const pos = ensureOpenWaterPosition(p.x + s.dx * Math.cos(h) + s.dy * Math.sin(h), p.y - s.dx * Math.sin(h) + s.dy * Math.cos(h), groundAt);
      out.push({
        uid: s.uid,
        type: { ...baseType, name: `${s.hullName} — ${baseType.name}` },
        pos: { x: pos.x, y: pos.y, z: 0 },
        headingRad: h,
        destroyed: false,
        damage: s.damage ?? 0,
        anchored: false,
      });
    }
  }

  const down = new Map<string, { gapAtM: number }>();
  const worn = new Map<string, number>();
  for (const [id, b] of Object.entries(c.bridges ?? {})) {
    if (isBridgeDown(c, id)) down.set(id, b);
    else worn.set(id, b.damage);
  }
  out.push(...makeBridgeTargets(campaignBridges(c), groundAt, down, worn));

  const pack = theaterPackById(c.packId);
  const flatTest = isFlatTestTerrain(groundAt);
  for (const fm of c.formations) {
    const isSovietMobile = fm.faction === 'soviet' && (fm.kind === 'armour-column' || fm.kind === 'logistics');
    const isSupplyShuttle = fm.faction === 'soviet' && fm.kind === 'logistics';
    const isNatoBlocking = fm.faction === 'nato' && fm.kind === 'armour-column';
    const isRoadMobile = isSovietMobile || isNatoBlocking;
    const frontObj = c.fronts.find((fr) => fr.id === fm.frontId);
    const route = frontObj?.route && frontObj.route.length >= 2
      ? frontObj.route
      : (fm.frontId === 'north' ? NORTH_ROUTE : SOUTH_ROUTE);
    const totalRouteM = Math.max(1000, routeLengthKm(route) * 1000);
    const direction: 1 | -1 = isNatoBlocking ? -1 : 1;
    const natoAtPort = pack.isIceland && isNatoBlocking && (fm.routeProgressPct ?? 98.5) >= 97.5 && REYKJAVIK_PORT_FEEDER.length >= 2;
    let liveRoadIdx = 0;

    for (const u of fm.units) {
      if (u.destroyed) continue;
      const baseType = byId.get(u.typeId);
      if (!baseType) continue;
      const type = u.hullName ? { ...baseType, name: u.hullName } : baseType;

      let rawX = fm.x + u.dx;
      let rawY = fm.y + u.dy;
      let hdg = (u.headingDeg * Math.PI) / 180;
      let feederPts: Array<{ x: number; y: number }> | undefined;
      let feederIdx: number | undefined;

      if (natoAtPort) {
        // Space disembarking NATO vehicles sequentially along the dry Sundahofn -> Route 1 port road
        const feederLen = REYKJAVIK_PORT_FEEDER.length;
        const frac = Math.max(0.05, 0.85 - liveRoadIdx * 0.08);
        let leftM = frac * routeLengthKm(REYKJAVIK_PORT_FEEDER) * 1000;
        let i0 = 0;
        let segM = 0;
        for (; i0 < feederLen - 1; i0++) {
          const p = REYKJAVIK_PORT_FEEDER[i0]!;
          const q = REYKJAVIK_PORT_FEEDER[i0 + 1]!;
          segM = Math.hypot(q.x - p.x, q.y - p.y);
          if (leftM <= segM || i0 === feederLen - 2) break;
          leftM -= segM;
        }
        const t = segM > 1e-3 ? Math.min(1, leftM / segM) : 0;
        const a = REYKJAVIK_PORT_FEEDER[i0]!;
        const b = REYKJAVIK_PORT_FEEDER[i0 + 1]!;
        rawX = a.x + (b.x - a.x) * t;
        rawY = a.y + (b.y - a.y) * t;
        hdg = Math.atan2(b.x - a.x, b.y - a.y);
        feederPts = REYKJAVIK_PORT_FEEDER.map((p) => ({ x: p.x, y: p.y }));
        feederIdx = i0 + 1;
      } else if (isRoadMobile) {
        const dir = routeAdvanceBearing(rawX, rawY, route, direction === -1);
        hdg = dir.headingRad;
        if (u.brokenDown) { rawX += Math.cos(hdg) * 5.5; rawY -= Math.sin(hdg) * 5.5; }
        else if (u.heldAtBridge) { const side = liveRoadIdx % 2 === 0 ? 2.2 : -2.2; rawX += Math.cos(hdg) * side; rawY -= Math.sin(hdg) * side; }
      }

      const safe = baseType.kind === 'runway'
        ? { x: rawX, y: rawY, z: Math.max(0, groundAt(rawX, rawY)) }
        : isRoadMobile
          ? (flatTest || groundAt(rawX, rawY) >= 0.5
              ? { x: rawX, y: rawY, z: Math.max(0, groundAt(rawX, rawY)) }
              : ensureDryLandPosition(rawX, rawY, groundAt, { minElevationM: 0.5, maxSpreadM: 28 }))
          : ensureDryLandPosition(rawX, rawY, groundAt, {
              minElevationM: 0.6,
              maxSpreadM: baseType.kind === 'radar' || baseType.kind === 'sam' ? 18 : 26,
            });

      const distM = isRoadMobile ? routeProgressFraction(safe.x, safe.y, route) * totalRouteM : 0;
      if (isRoadMobile) liveRoadIdx++;

      out.push({
        uid: u.uid,
        type,
        pos: { x: safe.x, y: safe.y, z: safe.z },
        headingRad: hdg,
        destroyed: false,
        damage: u.damage ?? 0,
        ...(isRoadMobile
          ? {
              mobile: true,
              frontId: fm.frontId,
              formationId: fm.id,
              moving: false,
              offroad: false,
              // Out of fuel: it can fight where it stands, but not drive on.
              ...(fm.faction === 'soviet' && fm.kind === 'armour-column' && columnLoads(c, fm.frontId) <= 0 ? { haltedRemainingS: 1e6 } : {}),
              ...(u.brokenDown ? { haltedRemainingS: 1e6, brokenDown: true } : {}),
              roadTrack: {
                routeId: fm.frontId,
                direction,
                distM,
                // By the roadside when broken down; two abreast in the queue at a dropped bridge.
                laneOffsetM: u.brokenDown ? 5.5 : u.heldAtBridge && liveRoadIdx % 2 === 0 ? -2.2 : 2.2,
                mode: natoAtPort ? ('disembarking' as const) : ('road-march' as const),
                ...(feederPts ? { feederPts, feederIdx } : {}),
              },
            }
          : {}),
        ...(isSupplyShuttle
          ? {
              supplyShuttle: {
                convoyId: fm.id,
                minPct: 2,
                maxPct: Math.max(6, (frontObj?.progressPct ?? 15) - 2),
                direction: 1 as const,
                waitRemainingS: 0,
              },
            }
          : {}),
      });
    }
  }

  return out;
}

/**
 * Build real-time beach disembarkation queue from surviving non-burning 37th LSD ships at Hornafjörður disembarkation queue from surviving non-burning 37th LSD ships at Hornafjörður
 * so Aist LCACs and Ondatra LCMs physically land manifested units during gameplay.
 */
export function buildSortieDisembarkQueues(
  c: CampaignState,
  types: ReadonlyArray<GroundTargetType>,
): { sovietBeach: DisembarkQueueItem[] } {
  if (!c.hostilitiesOpen || isDarkAt(c, c.elapsedHours)) return { sovietBeach: [] };
  const deso = c.taskForces.find((tf) => tf.id === 'tf-deso' && tf.anchored);
  if (!deso) return { sovietBeach: [] };
  const landingCraftLeft = deso.ships.filter(
    (s) => !s.destroyed && !s.burning && !s.withdrawing && LANDING_SHIP_IDS.has(s.typeId),
  ).length;
  if (landingCraftLeft === 0) return { sovietBeach: [] };

  const byId = new Map(types.map((t) => [t.id, t]));
  const alreadyAshore = new Set<string>();
  for (const fm of c.formations) {
    for (const u of fm.units) alreadyAshore.add(u.uid);
  }
  const candidates: Array<{ wave: number; item: DisembarkQueueItem }> = [];
  for (const s of deso.ships) {
    if (s.destroyed || s.burning || s.withdrawing || !s.embarkedUnits) continue;
    for (const eu of s.embarkedUnits) {
      if (alreadyAshore.has(eu.uid)) continue;
      const type = byId.get(eu.typeId);
      if (!type) continue;
      candidates.push({
        wave: eu.wave,
        item: {
          uid: eu.uid,
          type,
          frontId: 'south',
          formationId: 'amp-south-armour',
          hullName: eu.label,
        },
      });
    }
  }
  candidates.sort((a, b) => a.wave - b.wave);
  return {
    sovietBeach: candidates.slice(0, 3).map((x) => x.item),
  };
}

export const PARKED_AIRCRAFT_GROUND_TYPE: Record<string, string> = {
  'mig-23mld': 'qra-mig23',
  'mig-29': 'qra-mig29',
  'su-27s': 'qra-su27',
  'mig-31': 'qra-mig31',
  'su-25': 'parked-su25',
  'mi-24v': 'parked-mi24v',
  'il-76md': 'parked-il76md',
  'an-22': 'parked-an22',
  'an-12': 'parked-an12',
  'mi-8': 'parked-mi8',
};

/**
 * Spawn grounded non-QRA Soviet aircraft from the 3-hour Theater ATO as destructible GroundTargets
 * along each operational Soviet airhead's dispersal apron/revetment line (opposite side from QraDirector).
 */
export function spawnCampaignRampAircraft(
  ato: TheaterAtoPlan,
  airfieldGeoms: ReadonlyArray<{ id: string; runways: readonly RunwaySpec[]; stands?: readonly AirfieldStand[] }>,
  types: ReadonlyArray<GroundTargetType>,
  groundAt: (x: number, y: number) => number,
): GroundTarget[] {
  if (ato.sovietRampAircraft.length === 0) return [];
  const byType = new Map(types.map((t) => [t.id, t]));
  const byAf = new Map<string, typeof ato.sovietRampAircraft>();
  for (const r of ato.sovietRampAircraft) {
    const arr = byAf.get(r.airfieldId) ?? [];
    arr.push(r);
    byAf.set(r.airfieldId, arr);
  }
  const out: GroundTarget[] = [];
  for (const [afId, list] of byAf) {
    const geom = airfieldGeoms.find((a) => a.id === afId);
    const primary = geom?.runways[0];
    if (!geom || !primary) continue;
    const rw = runwayFrame(primary);
    const lx = -rw.uy;
    const ly = rw.ux;
    // Place on the opposite side of the runway from QraDirector (+115 m) so shelters & ramp jets never overlap
    const acrossBase = -158;
    const headingRad = Math.atan2(lx, ly);
    const flatTest = isFlatTestTerrain(groundAt);
    const stands = new StandPlan(geom.stands ?? []);
    list.forEach((entry, idx) => {
      const gtId = PARKED_AIRCRAFT_GROUND_TYPE[entry.aircraftId];
      const baseType = gtId ? byType.get(gtId) : undefined;
      if (!baseType) return;
      const along = rw.length * 0.22 + idx * 62;
      const c1X = rw.x0 + rw.ux * along + lx * -158;
      const c1Y = rw.y0 + rw.uy * along + ly * -158;
      const c2X = rw.x0 + rw.ux * along + lx * 165;
      const c2Y = rw.y0 + rw.uy * along + ly * 165;
      const isOk = (px: number, py: number) =>
        isClearOfAirfieldRunways(geom.runways, px, py, 95) && (flatTest || groundAt(px, py) >= 0.6);
      let safe: { x: number; y: number; z: number };
      let hdg = headingRad;
      const stand = stands.take(entry.aircraftId, standSizeFor(entry.aircraftId));
      if (stand) {
        safe = { x: stand.x, y: stand.y, z: Math.max(0, groundAt(stand.x, stand.y)) };
        hdg = (stand.hdg * Math.PI) / 180;
      } else if (isOk(c1X, c1Y)) {
        safe = { x: c1X, y: c1Y, z: Math.max(0, groundAt(c1X, c1Y)) };
      } else if (isOk(c2X, c2Y)) {
        safe = { x: c2X, y: c2Y, z: Math.max(0, groundAt(c2X, c2Y)) };
        hdg = Math.atan2(-lx, -ly);
      } else {
        safe = ensureDryLandPosition(c1X, c1Y, groundAt, { minElevationM: 0.6, maxSpreadM: 12 });
      }
      out.push({
        uid: entry.uid,
        type: { ...baseType, name: `${entry.aircraftLabel} (${entry.status})` },
        pos: { x: safe.x, y: safe.y, z: safe.z },
        headingRad: hdg,
        damage: 0,
        destroyed: false,
        qraAircraftId: entry.aircraftId,
        qraAirfieldId: entry.airfieldId,
      });
    });
  }
  return out;
}
