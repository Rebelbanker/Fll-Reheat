import { dateLabel } from './calendar';
import { natoAirOf } from './startForces';
import { frontDef, placeName, theaterPackById } from './theaterPacks';
import { fill, type ChapterId } from './words';
import { SOVIET_VESSEL_SPECS } from '../sim';
import { campaignWeatherWords } from './campaignWeather';
import { clockText, timeOfDayPreset } from '../sim/timeOfDay';
import {
  LANDING_SHIP_IDS, activeSovietAirhead, activeSovietFighterAirhead, formatCampaignClockForState,
  friendlyNatoAirfields, frontDistanceToCapitalKm, frontPosition, isKievAlive, upcomingMilestones,
  hullOf, NATO_TRANSPORT_IDS,
  type CampaignState, type GeneratedMission,
} from './engine';
import { batteryReport, knownVehicles } from './intel';
import { isQuickCombatMissionId } from './quickCombat';

// Dynamic Cold War narrative & SF2 tactical briefing builder. What it says is in the campaign's words.
// Pure TypeScript (zero DOM/Three.js).

export interface BriefingWaypoint {
  leg: string;
  label: string;
  bearingDeg: number | null;
  distNm: number | null;
  altFt: string;
  notes: string;
}

export interface ThreatIntelItem {
  name: string;
  detail: string;
  severity: 'high' | 'med' | 'low';
}

export interface BriefingDossier {
  classification: string;
  dateLabel: string;
  zuluClock: string;
  roeBadge: string;
  roeTone: 'amber' | 'red' | 'critical' | 'green';
  chapterTitle: string;
  situationHeadline: string;
  narrativeParagraphs: string[];
  lastTurnBanner: string | null;
  luckBanner: string | null;
  milestones: string[];
  waypoints: BriefingWaypoint[];
  threatIntel: ThreatIntelItem[];
  tacticalGuidance: string[];
  friendlySupport: string[];
}

function bearingAndNm(x0: number, y0: number, x1: number, y1: number): { brg: number; nm: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const brg = Math.round(((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360);
  const nm = Math.round(Math.hypot(dx, dy) / 1852);
  return { brg, nm };
}

/** What NATO still has in the air, with the counts that losses take from. */
function natoAirSupportLines(c: CampaignState): string[] {
  const { words } = theaterPackById(c.packId);
  const inv = c.natoAir ?? natoAirOf(theaterPackById(c.packId));
  const lightnings = inv['lightning-f6'];
  const transports = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].available, 0);
  const transportsInitial = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].initial, 0);
  return [
    lightnings.available > 0
      ? `RAF Lightning F.6 (${lightnings.available} of ${lightnings.initial} left) — escort, ${c.natoReliefArrived ? `${words.homeName} alert` : 'standing patrol'} & Bear intercepts; losses are not replaced`
      : 'No Lightnings left — no fighter escort and no RAF air defence',
    ...(c.natoReliefArrived ? [words.eagles] : []),
    inv['e-3a'].available > 0 ? words.awacsOn : words.awacsOff,
    transports > 0
      ? `MAC C-141B, C-130H & RAF VC10 (${transports} of ${transportsInitial} left) ${theaterPackById(c.packId).timedDeliveries ? '— ordnance & UK airframe replacement airlift' : '— mail, medical stores & evacuees; the squadrons already have all their weapons'} (NO air-to-air tankers)`
      : 'No transports left — nothing more is coming in by air',
  ];
}

/** The chapter of the story that the war is in. */
function chapterNow(c: CampaignState, maxFront: number): { id: ChapterId; tone: BriefingDossier['roeTone'] } {
  if (c.status === 'victory') return { id: 'victory', tone: 'green' };
  if (c.status === 'stalemate') return { id: 'ceasefire', tone: 'amber' };
  if (c.status === 'defeat') return { id: 'defeat', tone: 'critical' };
  if (!c.hostilitiesOpen) return { id: 'peacetime', tone: 'amber' };
  if (c.turn === 2) return { id: 'hot', tone: 'red' };
  if (maxFront >= 75) return { id: 'lastStand', tone: 'critical' };
  return { id: c.phase >= 3 || maxFront >= 35 ? 'march' : 'beaches', tone: 'red' };
}

/** Build the complete SF2-style narrative & tactical briefing dossier for the current turn and selected campaign sortie. */
export function buildBriefingDossier(c: CampaignState, m: GeneratedMission, aircraftName = 'BAC TSR-2 GR.4'): BriefingDossier {
  const quick = isQuickCombatMissionId(m.id);
  // The combat quick start flies at the time of day the player chose, not at the borrowed campaign clock.
  const quickHour = quick ? timeOfDayPreset(c.timeOfDay)?.hour : undefined;
  const pack = theaterPackById(c.packId);
  const { words } = pack;
  const campaignClk = formatCampaignClockForState(c);
  const clk = quickHour === undefined ? campaignClk : { ...campaignClk, zuluTime: `${clockText(quickHour)}Z` };
  const maxFront = Math.max(0, ...c.fronts.map((f) => f.progressPct));
  const vtaAirhead = activeSovietAirhead(c);
  const fighterAirhead = activeSovietFighterAirhead(c);
  const kievAlive = isKievAlive(c);
  const shipsAlive = c.taskForces.reduce((a, tf) => a + tf.ships.filter((s) => !s.destroyed).length, 0);
  const lstLeft = c.taskForces.find((t) => t.id === 'tf-deso')?.ships
    .filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length ?? 0;
  const ships = c.taskForces.flatMap((tf) => tf.ships);
  const oiler = ships.find((s) => s.typeId === 'ship-chilikin');
  const gunShip = ships.find((s) => s.typeId === 'ship-sverdlov');
  const listener = ships.find((s) => s.typeId === 'ship-balzam' && !s.destroyed);
  const natoFields = friendlyNatoAirfields(c);
  const natoGround = Math.max(0, ...c.fronts.map((f) => f.natoStrength));

  // ---- 1. ROE Badge, Chapter Title & Dynamic Cold War Narrative ----
  let roeBadge: string;
  let roeTone: BriefingDossier['roeTone'] = 'red';
  let chapterTitle: string;
  let situationHeadline: string;
  const narrativeParagraphs: string[] = [];

  if (quick) {
    roeBadge = 'COMBAT QUICK START — WEAPONS FREE';
    chapterTitle = 'Single Sortie · Nothing Is Saved';
    situationHeadline = 'The Soviet fleet is off the south-east coast and Soviet forces hold East Iceland. NATO holds the West.';
    narrativeParagraphs.push(
      `${shipsAlive} Soviet warships and landing craft are off the south-east coast, with carrier Kiev flying Yak-38M Forgers. Soviet troops hold Egilsstaðir and Höfn with SAM cover, and MiG-31 and Su-27S fighters fly from Egilsstaðir.`,
      'NATO holds Keflavík, Reykjavík, Ísafjörður and Akureyri, with I-HAWK and Rapier batteries around them. Fly the sortie you picked; the next one starts from this same picture.',
    );
  } else {
    const { id, tone } = chapterNow(c, maxFront);
    const chapter = words.chapters[id];
    const landingCraft = lstLeft > 0
      ? `${lstLeft} Alligator, Ropucha, Aist hovercraft & Ondatra landing craft are still afloat${gunShip && !gunShip.destroyed ? ` backed by cruiser ${hullOf(gunShip)}` : ''}${!oiler || !oiler.destroyed ? '' : ` (slowed to 9h offload cycle after oiler ${hullOf(oiler)} was sunk)`} — sink them to choke off fresh waves of troops and tanks!`
      : 'All Soviet landing craft have been sunk — finish off the ground columns already ashore to win the campaign!';
    const airheads = fighterAirhead
      ? `Soviet ${fighterAirhead.id} (${fighterAirhead.airheadStage.toUpperCase()}) is actively launching forward-staged fighters — cratering ${fighterAirhead.id} will ground them for 9–15 hours.`
      : vtaAirhead
        ? `Soviet VTA transports are still staging fuel into ${vtaAirhead.id} — hit the runway before fighters ferry in!`
        : words.noAirheads;
    const ground = natoGround <= 0 ? 'NONE' : `${natoGround}%`;
    const groundWords = id === 'lastStand' ? [words.lastStandNone, words.lastStandSome] : [words.groundNone, words.groundSome];
    const live = {
      aircraft: aircraftName, landingShips: lstLeft, ships: shipsAlive, front: maxFront, natoGround: ground, fields: natoFields.map((a) => a.id).join(', '),
      days: c.day, hours: Math.round(c.elapsedHours), sorties: c.score.sortiesFlown, shipsSunk: c.score.shipsSunk, fieldsClosed: c.score.airfieldsDisabled,
      reason: c.statusReason ?? 'Both sides have stopped where they stand.',
      carrierNote: !pack.hasCarrier ? '' : kievAlive ? ' while carrier Kiev launches Yak-38M Forger air support seaward' : ' while with Kiev sunk, the fleet has lost all shipborne air support',
      landingNote: landingCraft,
      airheadNote: airheads,
      groundNote: fill(natoGround <= 0 ? groundWords[0]! : groundWords[1]!, { natoGround: ground }),
    };
    roeBadge = chapter.badge;
    roeTone = tone;
    chapterTitle = chapter.title;
    situationHeadline = fill(chapter.headline, live);
    narrativeParagraphs.push(...chapter.text.map((line) => fill(line, live)));
  }

  const lastTurnBanner = c.lastDebrief
    ? `LAST SORTIE (Day ${c.lastDebrief.day} T${c.lastDebrief.turnCompleted} · ${c.lastDebrief.outcome}): ${c.lastDebrief.playerSummary}`
    : null;
  const luckBanner = c.lastLuckNote;

  // ---- 2. Flight Plan & Waypoints ----
  const { x: homeX, y: homeY } = pack.forces.airfields[pack.homeBase]!;
  const homeLabel = `${words.homeName} (${pack.homeBase})`;
  const navaid = words.navaid ? `${words.navaid} · ` : '';
  const leg1 = bearingAndNm(homeX, homeY, m.ipX, m.ipY);
  const leg2 = bearingAndNm(m.ipX, m.ipY, m.targetX, m.targetY);
  const totalLeg = bearingAndNm(homeX, homeY, m.targetX, m.targetY);
  const divertList = natoFields.filter((a) => a.id !== pack.homeBase).map((a) => a.id).join(' / ');

  const waypoints: BriefingWaypoint[] = m.kind === 'EVACUATION'
    ? [
        {
          leg: 'WP 0',
          label: `${homeLabel} — Emergency Runway Takeoff`,
          bearingDeg: totalLeg.brg,
          distNm: 0,
          altFt: 'Runway',
          notes: `Weather: ${campaignWeatherWords(c).toUpperCase()} (${clk.zuluTime}) · Clean/ferry trim recommended.`,
        },
        {
          leg: 'WP 1 (COAST)',
          label: words.evacRoute[0]!,
          bearingDeg: totalLeg.brg,
          distNm: totalLeg.nm,
          altFt: '3,000–15,000 ft',
          notes: words.evacRouteNotes[0]!,
        },
        {
          leg: 'WP 2 (DEST)',
          label: words.evacRoute[1]!,
          bearingDeg: pack.evacThen.bearingDeg,
          distNm: pack.evacThen.distanceNm,
          altFt: '30,000 ft Cruise',
          notes: words.evacRouteNotes[1]!,
        },
      ]
    : m.kind === 'FIGHTER-SWEEP'
    ? [
        {
          leg: 'WP 0',
          label: `${homeLabel} — Departure`,
          bearingDeg: leg1.brg,
          distNm: 0,
          altFt: 'Runway / Air',
          notes: `${navaid}${clk.zuluTime} · WX: ${campaignWeatherWords(c).toUpperCase()}`,
        },
        {
          leg: 'WP 1 (IP)',
          label: 'Initial Point — Shift+N skips ahead, out of missile range',
          bearingDeg: leg1.brg,
          distNm: leg1.nm,
          altFt: `${m.transitAltFt.toLocaleString('en-US')} ft`,
          notes: 'Stay high. Radar in an air-to-air mode before you reach the patrol area.',
        },
        {
          leg: 'WP 2 (CAP)',
          label: m.targetName,
          bearingDeg: leg2.brg,
          distNm: leg2.nm,
          altFt: '15,000–30,000 ft',
          notes: `Patrol centre ${totalLeg.nm} NM from ${pack.homeBase}, brg ${String(totalLeg.brg).padStart(3, '0')}°. The steerpoint follows the nearest bandit.`,
        },
        {
          leg: 'WP 3 (RTB)',
          label: divertList ? `RTB ${pack.homeBase} · NATO Diverts: ${divertList}` : `RTB ${homeLabel}`,
          bearingDeg: (totalLeg.brg + 180) % 360,
          distNm: totalLeg.nm,
          altFt: '25,000 ft → Final',
          notes: 'Land at any NATO-held airfield to end the sortie.',
        },
      ]
    : [
        {
          leg: 'WP 0',
          label: `${homeLabel} — Departure`,
          bearingDeg: leg1.brg,
          distNm: 0,
          altFt: 'Runway / Air',
          notes: `${navaid}${clk.dateLabel} ${clk.zuluTime} · WX: ${campaignWeatherWords(c).toUpperCase()}`,
        },
        {
          leg: 'WP 1 (IP)',
          label: 'Initial Point — Shift+N skips ahead, out of missile range',
          bearingDeg: leg1.brg,
          distNm: leg1.nm,
          altFt: `${m.transitAltFt.toLocaleString('en-US')} ft → 200 ft TFR`,
          notes: 'Strict internal fuel only (no air-to-air tankers). Drop to 200 ft TFR at IP.',
        },
        {
          leg: 'WP 2 (TGT)',
          label: `${m.kind}: ${m.targetName}`,
          bearingDeg: leg2.brg,
          distNm: leg2.nm,
          altFt: m.kind === 'RECON' ? '1,500–8,000 ft' : '200 ft TFR / Pop-up',
          notes: `Total range from ${pack.homeBase}: ${totalLeg.nm} NM brg ${String(totalLeg.brg).padStart(3, '0')}°.`,
        },
        {
          leg: 'WP 3 (RTB)',
          label: divertList ? `RTB ${pack.homeBase} · NATO Diverts: ${divertList}` : `RTB ${homeLabel}`,
          bearingDeg: (totalLeg.brg + 180) % 360,
          distNm: totalLeg.nm,
          altFt: '25,000 ft → Final',
          notes: 'If damaged or low fuel, land safely at any NATO-held airfield to recover & end sortie.',
        },
      ];

  // ---- 3. Live Threat & Order of Battle Intelligence ----
  const threatIntel: ThreatIntelItem[] = [];
  if (m.kind === 'EVACUATION') {
    threatIntel.push({
      name: words.evacThreat[0]!,
      detail: words.evacThreat[1]!,
      severity: 'high',
    });
  } else if (!c.hostilitiesOpen) {
    threatIntel.push({
      name: words.peacetimeThreat[0]!,
      detail: words.peacetimeThreat[1]!,
      severity: 'low',
    });
  } else {
    const focusTf = c.taskForces.find((tf) => tf.id === m.focusId);
    if (focusTf) {
      const seenTypes = new Set<string>();
      for (const s of focusTf.ships) {
        if (s.destroyed || seenTypes.has(s.typeId)) continue;
        seenTypes.add(s.typeId);
        const vs = SOVIET_VESSEL_SPECS[s.typeId];
        if (!vs) continue;
        const sam = vs.aaArmament.primarySam;
        const anchorNote = focusTf.anchored ? ' [ANCHORED AIR COVER]' : '';
        const detail = sam
          ? `${sam.system} (${sam.nato}): ${Math.round(sam.maxRangeM / 1000)} km range, ${sam.minAltM} m min alt, ${sam.channels} ch · ${vs.aaArmament.ciwsGuns}`
          : `NO radar SAM (${vs.aaArmament.ciwsGuns}) · ${vs.surfaceWeapons}`;
        threatIntel.push({
          name: `${s.hullName ?? vs.name}${anchorNote}`,
          detail,
          severity: sam && sam.minAltM <= 30 ? 'high' : sam ? 'med' : 'low',
        });
      }
    }
    const focusFm = c.formations.find((fm) => fm.id === m.focusId);
    if (focusFm) {
      threatIntel.push({
        name: focusFm.name,
        detail: `${focusFm.kind === 'sam-battery' ? batteryReport(c, focusFm) : `${knownVehicles(c, focusFm)} in sector.`} Watch for mobile SAMs & ZSU-23-4 Shilka.`,
        severity: focusFm.kind === 'sam-battery' ? 'high' : 'med',
      });
    }
    if (fighterAirhead) {
      threatIntel.push({
        name: `SOVIET AIRHEAD ACTIVE — ${fighterAirhead.id} (${fighterAirhead.airheadStage.toUpperCase()})`,
        detail: fighterAirhead.airheadStage === 'fighter-ops'
          ? `One-way ferry flights complete: ${theaterPackById(c.packId).airheadAir.fighterText} fighters are flying from here! Cut the runway to ground them for a few hours, or about 10 hours with JP233.`
          : `VTA airlift staging complete: ${theaterPackById(c.packId).airheadAir.supplyingText} operating from here!`,
        severity: 'high',
      });
    } else if (vtaAirhead) {
      threatIntel.push({
        name: `VTA AIRLIFT STAGING — ${vtaAirhead.id} (NO MIGS YET)`,
        detail: `Il-76MD & An-22 heavy transports are ferrying fuel & crews into ${vtaAirhead.id}. Crater the strip NOW before ${words.bomberHome} fighters stage in!`,
        severity: 'med',
      });
    } else {
      threatIntel.push({
        name: kievAlive ? 'CARRIER AIR SUPPORT ONLY — Kiev Yak-38M Forgers' : `AIR THREAT MINIMAL — ${words.bomberHome} Long-Range Bombers Only`,
        detail: words.noAirheadsThreat,
        severity: kievAlive ? 'med' : 'low',
      });
    }
    if (listener) {
      threatIntel.push({
        name: `SIGINT Threat — Balzam AGI ${hullOf(listener)} Afloat`,
        detail: `Monitoring ${words.homeName} scramble nets until sunk.`,
        severity: 'med',
      });
    }
  }

  // ---- 4. Mission-Specific Tactical Guidance ----
  const tacticalGuidance: string[] = [];
  if (m.kind === 'EVACUATION') {
    tacticalGuidance.push(...words.evacTips);
  } else if (m.kind === 'RECON') {
    tacticalGuidance.push(
      'Press Shift+N once airborne to skip most of the way: you come out low, about 40 NM from the ships, with the fuel really burned.',
      'Hold fire — fly visually over the Soviet flagship and Alligator/Ropucha LST decks (within 2.2 NM) to confirm invasion cargo until OVERFLIGHT COMPLETE flashes.',
      `RTB ${homeLabel} or divert safely to any NATO-held airfield (${pack.war.landing ? [pack.airheadBase, pack.siegeBase, pack.capitalBase].join(' / ') : natoFields.map((a) => a.id).join(' / ')}) if running low on fuel.`,
    );
  } else if (m.kind === 'ANTI-SHIP') {
    tacticalGuidance.push(...words.antiShipTips);
  } else if (m.kind === 'AIRFIELD-STRIKE') {
    tacticalGuidance.push(
      `Fly low on 200 ft TFR using ${words.ridges} to mask from the airhead SA-8 battery.`,
      'Press E to designate the Main Runway & Jet Fuel Depot; bombs are set to burst under the concrete by themselves. Paveway II is the safer way, JP233 the longer-lasting one.',
      'For JP233, line up on the runway 8 km out, stay below 300 ft and fly straight: it releases by itself. Shutting the runway halts the airlift and grounds the fighters until engineers clear a strip. Burn the fuel depot as well and they need new fuel before they fly again.',
    );
  } else if (m.kind === 'FIGHTER-SWEEP') {
    tacticalGuidance.push(
      'Load air-to-air missiles. Press T to pick a bandit, Backspace to choose the weapon, Enter to fire.',
      `The ${placeName(pack.forces.airfields[pack.airheadBase]?.name ?? 'ground')} SAM belt and the fleet are both dangerous: do not follow a fighter down into them, and watch the RWR.`,
      `RTB ${words.homeName} or any NATO-held airfield once the patrol is down or your missiles are gone.`,
    );
  } else if (m.kind === 'SEAD') {
    tacticalGuidance.push(
      'Switch on the jammer (Z) and stay low behind ridges on 200 ft TFR until inside BAe ALARM range.',
      'Press Tab → 1 (WSO Acquire Highest Threat) to lock active SAM radars and launch BAe ALARM from standoff.',
    );
  } else {
    tacticalGuidance.push(
      'Switch Blue Vixen to GMTI (PageUp) and let your WSO cue TIALD (Tab) onto mobile SA-8/SA-13 and ZSU-23-4 escorts first.',
      'Snipe PT-76B/T-55A tanks & BM-21 Grads with AGM-65D Mavericks or Paveway II, then blanket Naval Infantry & trucks with BL755 clusters.',
      words.standingArmy,
    );
  }

  if (m.secondaryTarget && m.kind !== 'EVACUATION') {
    tacticalGuidance.push(
      `Secondary / Opportunity Target (${m.secondaryTarget.kind}): ${m.secondaryTarget.name} — ${m.secondaryTarget.detail} (press W in flight to cycle 2ND TGT).`,
    );
  }

  const maintCount = c.squadron.maintenanceQueue?.length ?? 0;
  const maintNote = maintCount > 0
    ? ` (+${maintCount} in HAS battle-damage repair)`
    : '';
  const friendlySupport = [
    quick
      ? `${c.squadron.name} — one sortie, any weapons you like (no depot limit, no losses carried forward)`
      : `${c.squadron.name} — ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes ready${maintNote} (${c.squadron.sortieTempo === 'surge' ? 'HIGH TEMPO' : 'ROUTINE'})`,
    `Friendly NATO Airfields (Safe Divert): ${natoFields.map((a) => a.id).join(', ') || 'NONE'}`,
    ...natoAirSupportLines(c),
  ];

  const activeFronts = c.fronts.filter((f) => f.active);
  if (!quick && c.status === 'active' && activeFronts.length > 0) {
    const frontLines = activeFronts.map((f) => {
      const p = frontPosition(f);
      const km = frontDistanceToCapitalKm(f, pack.id);
      return `${frontDef(c, f.id).short} Axis at ${p.sectorName} (${Math.round(f.progressPct)}%, ${km} km from ${pack.capitalName} · NATO Ground: ${f.natoStrength <= 0 ? 'NONE' : `${f.natoStrength}%`})`;
    });
    narrativeParagraphs.push(`Current Frontline Plot: ${frontLines.join(' · ')}.`);
  }

  return {
    classification: quick ? 'NATO SECRET // ICELAND · MAR 1986 · SINGLE SORTIE' : `NATO SECRET // ${pack.operation.toUpperCase()} · ${dateLabel(pack.start).split(' ').slice(1).join(' ')}`,
    dateLabel: clk.dateLabel,
    zuluClock: clk.zuluTime,
    roeBadge,
    roeTone,
    chapterTitle,
    situationHeadline,
    narrativeParagraphs,
    lastTurnBanner,
    luckBanner,
    milestones: quick ? [] : upcomingMilestones(c),
    waypoints,
    threatIntel,
    tacticalGuidance,
    friendlySupport,
  };
}
