import type { GroundTarget, GroundTargetType, RunwaySpec } from '../sim';
import { routeAdvanceBearing, runwayFrame } from '../sim';
import type { TheaterAtoPlan } from './ato';
import { isClearOfAirfieldRunways } from './atmospherePlan';
import { computeSovietCapZones } from './capZones';
import { ensureDryLandPosition, ensureOpenWaterPosition, isFlatTestTerrain } from './placement';
import {
  activeSovietAirhead, ensureCampaignAccounting, frontDistanceToReykjavikKm, frontPosition, isKievAlive, liveCount,
} from './state';
import { EAST_COAST_X_M, LANDING_SHIP_IDS, NORTH_ROUTE, SOUTH_ROUTE, type CampaignState, type GeneratedMission, type MissionKind, type TargetAssignment } from './types';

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
      candidates.push({
        score: synergy + scoreProximity(fm.x, fm.y),
        target: {
          kind: 'SEAD',
          name: fm.name,
          x: fm.x,
          y: fm.y,
          focusId: fm.id,
          detail: `Secondary SAM suppression (${liveCount(fm.units)} radars/TELARs live)`,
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
          detail: `Secondary interdiction column (${liveCount(fm.units)} vehicles/troops)`,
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
          detail: `Secondary Route 1 supply shuttle interdiction (${liveCount(fm.units)} vehicles)`,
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
  const home = 'BIKF';
  const ipOffsetM = 52_000; // ~28 NM west of target

  // 0. DEFEAT EPILOGUE — PLAYABLE EVACUATION WEST TO GREENLAND!
  if (c.status === 'defeat') {
    out.push({
      id: `t${c.turn}-evac-greenland`,
      turn: c.turn,
      kind: 'EVACUATION',
      title: 'Operation Last Watch — Evacuate Keflavík West to Greenland',
      summary: 'Reykjavík has fallen. Take off from Keflavík (BIKF) and turn West out to sea toward Greenland — mission completes automatically once feet-wet westbound.',
      briefing: 'FINAL EVACUATION ORDER — OPERATION LAST WATCH. Soviet armour has captured Reykjavík and is pushing onto the Reykjanes Peninsula. Take off from Keflavík (BIKF) runway in clean/ferry trim, climb out, and turn WEST (heading 270°) out over the Denmark Strait toward Kulusuk / East Greenland. You only need to fly the takeoff and turn out to sea — once airborne and ~10 NM feet-wet westbound, the sortie concludes automatically.',
      aircraft: 'tsr2',
      recommendedLoadout: 'clean',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: -24_000,
      targetY: 4_000,
      targetName: 'Denmark Strait — Course West to Greenland',
      ipX: -12_000,
      ipY: 2_000,
      transitAltFt: 15_000,
      focusId: 'evac-greenland',
      oneWay: true,
      primaryTarget: {
        kind: 'EVACUATION',
        name: 'Denmark Strait — Course West to Greenland',
        x: -24_000,
        y: 4_000,
        focusId: 'evac-greenland',
        detail: 'One-way ferry departure westbound out of Icelandic airspace.',
      },
      secondaryTarget: null,
    });
    return out;
  }

  const deso = c.taskForces.find((t) => t.id === 'tf-deso');
  const kug = c.taskForces.find((t) => t.id === 'tf-kug');
  const kpug = c.taskForces.find((t) => t.id === 'tf-kpug');

  // 1. TURN 1 — 200 NM OFFSHORE PEACETIME SHADOWING OVERFLIGHT (Before Egilsstaðir falls!)
  if (!c.hostilitiesOpen && deso) {
    const nmEast = Math.round((deso.x - EAST_COAST_X_M) / 1852);
    out.push({
      id: `t${c.turn}-recon-shadow`,
      turn: c.turn,
      kind: 'RECON',
      title: `Cold War Shadowing Overflight — Northern Fleet (${nmEast} NM East)`,
      summary: 'Long-range Weapons Hold overflight ~200 NM off Iceland to determine if the Soviet fleet is on exercise or preparing an invasion.',
      briefing: `PEACETIME ROE — WEAPONS HOLD. Soviet Northern Fleet warships (Kiev, Kirov, Marshal Ustinov, Murmansk) and 37th Landing Ship Division LSTs are steaming west ${nmEast} NM off East Iceland (~435 NM from Keflavík, no air-to-air tankers). NATO cannot yet confirm if this is exercise SUMMEREX-86 or an invasion. Soviet vessels hold fire — overfly the flagship visually to inspect their decks for loaded invasion armour, then RTB Keflavík (BIKF).`,
      aircraft: 'tsr2',
      recommendedLoadout: 'bvr-skyflash',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: deso.x,
      targetY: deso.y,
      targetName: deso.name,
      ipX: deso.x - ipOffsetM,
      ipY: deso.y,
      transitAltFt: 30_000,
      focusId: deso.id,
      primaryTarget: {
        kind: 'RECON',
        name: deso.name,
        x: deso.x,
        y: deso.y,
        focusId: deso.id,
        detail: `Visual overflight of Murmansk & 37th LSD landing ship decks (${nmEast} NM east).`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, deso.id, deso.x, deso.y, 'RECON'),
    });
    return out;
  }

  // 2. ONCE EGILSSTAÐIR FALLS & SCENARIO TURNS HOT: ANTI-SHIP STRIKES IMMEDIATELY AT TOP PRIORITY!
  for (const tf of [deso, kug, kpug]) {
    if (!tf || liveCount(tf.ships) === 0) continue;
    const nmOffshore = Math.max(4, Math.round(Math.hypot(tf.x - 356_404, tf.y - 55_334) / 1852));
    const lstLeft = tf.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
    const kievStillAfloat = tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed);
    const statusTag = tf.anchored ? 'ANCHORED · INSIDE 12 NM' : tf.role === 'carrier' ? (kievStillAfloat ? 'OFFSHORE CARRIER BOX' : 'ESCORT GROUP · KIEV SUNK') : 'INSIDE 12 NM';
    const summary = tf.role === 'amphibious'
      ? `Sink landing ships & craft (${lstLeft} Alligator/Ropucha/Aist/Ondatra left), Ro-Ro & oiler before more troops reach the beach!`
      : tf.role === 'kug'
        ? `Break the anchored SAM air-cover screen (${liveCount(tf.ships)} ships live) guarding the landing zone!`
        : kievStillAfloat
          ? `Strike Soviet carrier Kiev & escorts (${liveCount(tf.ships)} ships) to permanently eliminate ${c.sovietAir?.['yak-38']?.available ?? 12} Yak-38Ms & ${c.sovietAir?.['ka-27']?.available ?? 14} Ka-27s!`
          : `Mop up surviving KPUG escorts (${liveCount(tf.ships)} ships left — carrier Kiev already SUNK & carrier air eliminated).`;
    out.push({
      id: `t${c.turn}-ashm-${tf.id}`,
      turn: c.turn,
      kind: 'ANTI-SHIP',
      title: `Anti-Ship Strike — ${tf.role === 'carrier' && !kievStillAfloat ? 'Northern Fleet KPUG Escorts' : tf.name} (${statusTag})`,
      summary,
      briefing: `SCENARIO HOT — WEAPONS FREE. ${tf.name} is ${tf.anchored ? 'anchored inside Icelandic territorial waters (~' + nmOffshore + ' NM off shore) projecting heavy air cover' : kievStillAfloat ? 'operating ~' + nmOffshore + ' NM seaward launching Yak-38M Forger air support' : 'operating ~' + nmOffshore + ' NM seaward without carrier Kiev (already SUNK)'} (${liveCount(tf.ships)} vessels live). Drop below 200 ft TFR to under-fly SA-N-3 (100 m floor), switch on Sky Shadow ECM (Z), and ripple Sea Eagle salvos (2+ missiles) to punch through AK-630 CIWS and PK-2 chaff.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'maritime-strike',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: tf.x,
      targetY: tf.y,
      targetName: tf.name,
      ipX: tf.x - ipOffsetM,
      ipY: tf.y,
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

  // 3. GROUND ATTACK / HIGH-TEMPO INTERDICTION ON SOVIET SPEARHEADS PUSHING TOWARD REYKJAVÍK!
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind !== 'armour-column' || liveCount(fm.units) === 0) continue;
    const front = c.fronts.find((f) => f.id === fm.frontId)!;
    const pos = frontPosition(front);
    const distRvk = frontDistanceToReykjavikKm(front);
    const natoNote = front.natoStrength <= 0 ? 'NO NATO ground forces in their path!' : `NATO blocking elements at ${front.natoStrength}%.`;
    out.push({
      id: `t${c.turn}-cas-${fm.id}`,
      turn: c.turn,
      kind: 'GROUND-ATTACK',
      title: `High-Tempo Interdiction — ${fm.name} (${pos.sectorName})`,
      summary: `Stop advancing Soviet troops & armour (${liveCount(fm.units)} units, ${distRvk} km from Reykjavík) — ${natoNote}`,
      briefing: `${fm.name} is pushing west through ${pos.sectorName} (${front.progressPct}% toward capturing Reykjavík, ${distRvk} km away). ${natoNote} Fly low-level TFR interdiction, use GMTI radar and TIALD with your WSO to pick off mobile SA-8/SA-13/ZSU-23-4 escorts with AGM-65D Mavericks or Paveway II, then shred tanks, BM-21 Grads, and Naval Infantry with BL755 clusters.`,
      aircraft: 'tsr2',
      recommendedLoadout: c.timeOfDay === 'dusk' ? 'strike-lgb' : 'cas-maverick',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: fm.x - 32_000,
      ipY: fm.y,
      transitAltFt: 5000,
      focusId: fm.id,
      primaryTarget: {
        kind: 'GROUND-ATTACK',
        name: fm.name,
        x: fm.x,
        y: fm.y,
        focusId: fm.id,
        detail: `${liveCount(fm.units)} units at ${pos.sectorName} (${distRvk} km to Reykjavík).`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, fm.id, fm.x, fm.y, 'GROUND-ATTACK'),
    });
  }

  // 4. OCA AIRFIELD STRIKE — CRATER CAPTURED SOVIET AIRHEADS (BIEG / BIHN / BIAR) TO HALT VTA AIRLIFT & GROUND MIGS!
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind !== 'airfield' || !fm.airfieldId) continue;
    const af = c.airfields.find((a) => a.id === fm.airfieldId);
    if (!af || af.owner !== 'soviet' || !af.operational) continue;
    const stageDesc = af.airheadStage === 'fighter-ops'
      ? 'ACTIVE FIGHTER BASE (Su-27S / MiG-29 / Su-25 airborne!)'
      : af.airheadStage === 'supplying'
        ? 'STAGING AIRHEAD (VTA airlift + Su-25 / MiG-23MLD active!)'
        : 'NEWLY SEIZED (VTA Il-76MD / An-22 airlift incoming — crater now before MiGs ferry in!)';
    out.push({
      id: `t${c.turn}-oca-${af.id.toLowerCase()}`,
      turn: c.turn,
      kind: 'AIRFIELD-STRIKE',
      title: `Airfield Strike (OCA) — Crater ${af.name} (${af.id})`,
      summary: `${stageDesc} Destroy runway & jet fuel farm to halt Soviet airlift & ground forward fighters for 9-15 hours.`,
      briefing: `Kola airbases are 1,100 NM away — Soviet fighters can ONLY operate over Iceland by ferrying/airlifting into ${af.id}. Status: ${stageDesc} Penetrate low on TFR, destroy the Main Runway (delay fuze, Paveway II or MC 1000 lb) and Jet Fuel Depot to shut down ${af.id} until Soviet engineers can repair it (~9-15h).`,
      aircraft: 'tsr2',
      recommendedLoadout: 'strike-lgb',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: fm.x - 36_000,
      ipY: fm.y,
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
    if (fm.faction !== 'soviet' || fm.kind !== 'sam-battery' || liveCount(fm.units) === 0) continue;
    out.push({
      id: `t${c.turn}-sead-${fm.id}`,
      turn: c.turn,
      kind: 'SEAD',
      title: `SEAD Iron Hand — ${fm.name}`,
      summary: `Suppress Soviet SA-11 / SA-6 / SA-8 air-defence radars (${liveCount(fm.units)} units live) shielding East Iceland.`,
      briefing: `${fm.name} is protecting Soviet airheads and advancing columns. Stay masked behind volcanic ridges on 200 ft TFR, engage Sky Shadow ECM (Z), let your WSO lock emitting fire-control radars with BAe ALARM (Tab → 1), and blind the battery.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'sead-alarm',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: fm.x - 38_000,
      ipY: fm.y,
      transitAltFt: 15_000,
      focusId: fm.id,
      primaryTarget: {
        kind: 'SEAD',
        name: fm.name,
        x: fm.x,
        y: fm.y,
        focusId: fm.id,
        detail: `Destroy emitting fire-control radars & TELARs (${liveCount(fm.units)} units live).`,
      },
      secondaryTarget: selectSecondaryMissionTarget(c, fm.id, fm.x, fm.y, 'SEAD'),
    });
  }

  // Victory / fallback patrol
  if (out.length === 0) {
    out.push({
      id: `t${c.turn}-patrol-${c.status}`,
      turn: c.turn,
      kind: 'RECON',
      title: c.status === 'victory'
        ? 'Victory Patrol — GIUK Gap Maritime Sweep'
        : 'Maritime Patrol — East Iceland Sea Lanes',
      summary: c.status === 'victory'
        ? 'Reykjavík is safe and the Soviet Northern Fleet has withdrawn. Fly a victory sweep or start a new campaign.'
        : 'Patrol the East Iceland sea approaches.',
      briefing: c.statusReason ?? 'Patrol the East Iceland sea lanes and verify Soviet withdrawal.',
      aircraft: 'tsr2',
      recommendedLoadout: 'bvr-skyflash',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: EAST_COAST_X_M + 40_000,
      targetY: 120_000,
      targetName: 'East Iceland Sea Approaches',
      ipX: EAST_COAST_X_M - 15_000,
      ipY: 120_000,
      transitAltFt: 20_000,
      focusId: 'epilogue',
      primaryTarget: {
        kind: 'RECON',
        name: 'East Iceland Sea Approaches',
        x: EAST_COAST_X_M + 40_000,
        y: 120_000,
        focusId: 'epilogue',
        detail: 'GIUK maritime patrol & withdrawal verification.',
      },
      secondaryTarget: null,
    });
  }

  return out;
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

  for (const fm of c.formations) {
    const isSovietMobile = fm.faction === 'soviet' && (fm.kind === 'armour-column' || fm.kind === 'logistics');
    const isSupplyShuttle = fm.faction === 'soviet' && fm.kind === 'logistics';
    const isNatoBlocking = fm.faction === 'nato' && fm.kind === 'armour-column';
    const frontObj = c.fronts.find((fr) => fr.id === fm.frontId);
    const colDir = isSovietMobile || isNatoBlocking
      ? routeAdvanceBearing(fm.x, fm.y, fm.frontId === 'north' ? NORTH_ROUTE : SOUTH_ROUTE)
      : null;
    for (const u of fm.units) {
      if (u.destroyed) continue;
      const baseType = byId.get(u.typeId);
      if (!baseType) continue;
      const type = u.hullName ? { ...baseType, name: u.hullName } : baseType;
      const rawX = fm.x + u.dx;
      const rawY = fm.y + u.dy;
      const safe = baseType.kind === 'runway'
        ? { x: rawX, y: rawY, z: Math.max(0, groundAt(rawX, rawY)) }
        : ensureDryLandPosition(rawX, rawY, groundAt, {
            minElevationM: 0.6,
            maxSpreadM: baseType.kind === 'radar' || baseType.kind === 'sam' ? 18 : 26,
          });
      const hdg = isNatoBlocking && colDir
        ? (colDir.headingRad + Math.PI) % (Math.PI * 2)
        : colDir
          ? colDir.headingRad
          : (u.headingDeg * Math.PI) / 180;
      out.push({
        uid: u.uid,
        type,
        pos: { x: safe.x, y: safe.y, z: safe.z },
        headingRad: hdg,
        destroyed: false,
        damage: u.damage ?? 0,
        ...(isSovietMobile ? { mobile: true, frontId: fm.frontId } : {}),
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
  airfieldGeoms: ReadonlyArray<{ id: string; runways: readonly RunwaySpec[] }>,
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
      if (isOk(c1X, c1Y)) {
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
