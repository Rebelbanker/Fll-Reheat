import { theaterPackById } from './theaterPacks';
import { SOVIET_VESSEL_SPECS } from '../sim';
import { campaignWeatherWords } from './campaignWeather';
import { clockText, timeOfDayPreset } from '../sim/timeOfDay';
import {
  LANDING_SHIP_IDS, activeSovietAirhead, activeSovietFighterAirhead, formatCampaignClock,
  friendlyNatoAirfields, frontDistanceToReykjavikKm, frontPosition, isKievAlive, upcomingMilestones,
  createInitialNatoAirInventory, NATO_TRANSPORT_IDS,
  type CampaignState, type GeneratedMission,
} from './engine';
import { batteryReport, knownVehicles } from './intel';
import { isQuickCombatMissionId } from './quickCombat';

// Dynamic Cold War narrative & SF2 tactical briefing builder for Operation Northern Watch (March 1986).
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
  const inv = c.natoAir ?? createInitialNatoAirInventory();
  const lightnings = inv['lightning-f6'];
  const transports = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].available, 0);
  const transportsInitial = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].initial, 0);
  return [
    lightnings.available > 0
      ? `RAF Lightning F.6 (${lightnings.available} of ${lightnings.initial} left) — escort, ${c.natoReliefArrived ? 'Keflavík alert' : 'standing patrol'} & Bear intercepts; losses are not replaced`
      : 'No Lightnings left — no fighter escort and no RAF air defence',
    ...(c.natoReliefArrived ? ['USAF 57th FIS F-15C Eagles — air patrol, arrived with NATO relief'] : []),
    inv['e-3a'].available > 0 ? 'E-3A Sentry MAGIC 01 — on station from Greenland' : 'E-3A lost — Rockville ground radar (LOKI) only',
    transports > 0
      ? `MAC C-141B, C-130H & RAF VC10 (${transports} of ${transportsInitial} left) ${theaterPackById(c.packId).timedDeliveries ? '— ordnance & UK airframe replacement airlift' : '— mail, medical stores & evacuees; the squadrons already have all their weapons'} (NO air-to-air tankers)`
      : 'No transports left — nothing more is coming in by air',
  ];
}

/** Build the complete SF2-style narrative & tactical briefing dossier for the current turn and selected campaign sortie. */
export function buildBriefingDossier(c: CampaignState, m: GeneratedMission, aircraftName = 'BAC TSR-2 GR.4'): BriefingDossier {
  const quick = isQuickCombatMissionId(m.id);
  // The combat quick start flies at the time of day the player chose, not at the borrowed campaign clock.
  const quickHour = quick ? timeOfDayPreset(c.timeOfDay)?.hour : undefined;
  const campaignClk = formatCampaignClock(c.elapsedHours);
  const clk = quickHour === undefined ? campaignClk : { ...campaignClk, zuluTime: `${clockText(quickHour)}Z` };
  const maxFront = Math.max(...c.fronts.map((f) => f.progressPct));
  const vtaAirhead = activeSovietAirhead(c);
  const fighterAirhead = activeSovietFighterAirhead(c);
  const kievAlive = isKievAlive(c);
  const shipsAlive = c.taskForces.reduce((a, tf) => a + tf.ships.filter((s) => !s.destroyed).length, 0);
  const lstLeft = c.taskForces.find((t) => t.id === 'tf-deso')?.ships
    .filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length ?? 0;
  const oilerAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed));
  const murmanskAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-sverdlov' && !s.destroyed));
  const liraAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-balzam' && !s.destroyed));
  const natoFields = friendlyNatoAirfields(c);
  const natoGround = Math.max(...c.fronts.map((f) => f.natoStrength));

  // ---- 1. ROE Badge, Chapter Title & Dynamic Cold War Narrative ----
  let roeBadge = 'WAR WARNING — WEAPONS FREE';
  let roeTone: BriefingDossier['roeTone'] = 'red';
  let chapterTitle = 'Chapter III · High-Tempo Defense of Reykjavík';
  let situationHeadline = 'Heavy air-sea-ground fighting across Iceland as Soviet forces push toward Reykjavík.';
  const narrativeParagraphs: string[] = [];


  if (quick) {
    roeBadge = 'COMBAT QUICK START — WEAPONS FREE';
    chapterTitle = 'Single Sortie · Nothing Is Saved';
    situationHeadline = 'The Soviet fleet is off the south-east coast and Soviet forces hold East Iceland. NATO holds the West.';
    narrativeParagraphs.push(
      `${shipsAlive} Soviet warships and landing craft are off the south-east coast, with carrier Kiev flying Yak-38M Forgers. Soviet troops hold Egilsstaðir and Höfn with SAM cover, and MiG-31 and Su-27S fighters fly from Egilsstaðir.`,
      'NATO holds Keflavík, Reykjavík, Ísafjörður and Akureyri, with I-HAWK and Rapier batteries around them. Fly the sortie you picked; the next one starts from this same picture.',
    );
  } else if (c.status === 'victory') {
    roeBadge = 'OPERATION COMPLETE — VICTORY';
    roeTone = 'green';
    chapterTitle = 'Epilogue · Reykjavík Saved & The GIUK Line Held';
    situationHeadline = 'Soviet invasion shattered — the Northern Fleet is withdrawing northeast into the Norwegian Sea.';
    narrativeParagraphs.push(
      `After ${c.day} days (${Math.round(c.elapsedHours)}h) and ${c.score.sortiesFlown} high-tempo Keflavík combat sorties, the Soviet gamble for Iceland has collapsed. With their landing craft sunk (${c.score.shipsSunk} vessels destroyed), East Iceland airheads hammered (${c.score.airfieldsDisabled} cratered), and mechanized columns broken before reaching Reykjavík, Moscow has ordered the surviving Northern Fleet back toward Severomorsk.`,
      'Reykjavík (BIRK) and Keflavík (BIKF) remain firmly in NATO hands. SOSUS hydrophones across the GIUK Gap are online and the Atlantic bridge to Europe is secure. You may fly a victory sweep or reset the theater for a new campaign.',
    );
  } else if (c.status === 'stalemate') {
    roeBadge = 'CEASEFIRE — OPERATION SUSPENDED';
    roeTone = 'amber';
    chapterTitle = 'Epilogue · The Guns Stop';
    situationHeadline = c.statusReason ?? 'Both sides have stopped where they stand.';
    narrativeParagraphs.push(
      `After ${c.day} days and ${c.score.sortiesFlown} sorties the fighting has stopped without a winner. Your squadron kept the Soviets out of the capital, but did not throw them off the island.`,
      'To win outright, sink the landing ships before they unload, break the columns on the ring road and keep the captured airfields cratered. You may fly a last patrol or start a new campaign.',
    );
  } else if (c.status === 'defeat') {
    roeBadge = 'OPERATION LAST WATCH — EVACUATE TO GREENLAND';
    roeTone = 'critical';
    chapterTitle = 'Final Mission · Evacuation of Iceland';
    situationHeadline = 'Reykjavík has been captured. Take off from Keflavík and head West out to sea toward Greenland.';
    narrativeParagraphs.push(
      `Despite ${c.score.sortiesFlown} desperate high-tempo sorties from Keflavík, Soviet troops and armour broke through the Ring Road and entered Reykjavík (BIRK). With the capital fallen and Soviet vanguard units turning down the Reykjanes road toward Keflavík, SACLANT has executed Operation Last Watch.`,
      `Your ${aircraftName} is fuelled for a one-way ferry escape across the Denmark Strait to Kulusuk / East Greenland. Launch from the Keflavík runway, climb out, and turn WEST out to sea — once airborne and ~10 NM feet-wet westbound, the sortie concludes automatically.`,
    );
  } else if (!c.hostilitiesOpen) {
    roeBadge = 'PEACETIME SHADOWING — WEAPONS HOLD';
    roeTone = 'amber';
    chapterTitle = 'Chapter I · 200 NM Offshore — Exercise or Invasion?';
    situationHeadline = 'Soviet Northern Fleet armada detected ~200 NM east of Iceland — intentions unconfirmed.';
    narrativeParagraphs.push(
      'At 04:30Z, SOSUS arrays and GIUK maritime patrol plots detected a major Soviet Red Banner Northern Fleet task group steaming southwest out of the Norwegian Sea ~200 NM off Iceland’s east shore: heavy aviation cruiser Kiev, nuclear battlecruiser Kirov, missile cruiser Marshal Ustinov, gun cruiser Murmansk, and landing ships of the 37th Landing Ship Division.',
      `Moscow announced a spring naval exercise (SPRINGEX-86), and Soviet warships are holding fire in strict peacetime posture. NATO has NO standing ground army on Iceland and NO air-to-air tankers on station — your ${aircraftName} has been tasked from Keflavík for a long-range (~435 NM one-way) photo overflight to inspect the landing ships’ decks and verify whether this is an exercise or an invasion.`,
      'ROE IS WEAPONS HOLD. Soviet vessels will NOT fire during this overflight. Fly visually overhead to photograph the flagship and loaded tank decks, then RTB Keflavík (or divert to a NATO-held eastern airfield if short on fuel).',
    );
  } else if (c.turn === 2) {
    roeBadge = 'SCENARIO HOT — ANTI-SHIP AUTHORIZED';
    roeTone = 'red';
    chapterTitle = 'Chapter II · 12 NM Breached & Egilsstaðir Taken!';
    situationHeadline = 'Soviet fleet ignored the 12 NM limit & VDV seized Egilsstaðir (BIEG) — TSR-2 Anti-Ship strikes unlocked!';
    narrativeParagraphs.push(
      'The Soviet Northern Fleet DID NOT turn around at the 12 NM territorial waters boundary. Under low Atlantic cloud, Kirov, Marshal Ustinov, Sovremenny, and Krivak escorts pushed inside 12 NM and ANCHORED off East/SE Iceland to erect a dense naval SAM air-cover umbrella, while carrier Kiev took station seaward launching Yak-38M Forger air support — and 76th Guards VDV paratroopers seized Egilsstaðir (BIEG)!',
      'With Egilsstaðir in Soviet hands, the scenario is HOT and NATO has switched Keflavík to HIGH-TEMPO operations. NATO has ZERO ground forces on Iceland: your TSR-2s are immediately authorized for Sea Eagle Anti-Ship strikes against the invasion fleet, plus OCA strikes on BIEG before VTA Il-76MD/An-22 airlifts finish staging MiGs onto the island!',
    );
  } else if (maxFront >= 75) {
    roeBadge = 'CRITICAL — REYKJAVÍK IN DANGER';
    roeTone = 'critical';
    chapterTitle = 'Chapter V · Last Stand Before Reykjavík';
    situationHeadline = `Soviet forces at ${maxFront}% — closing on Selfoss, Borgarnes & Hellisheiði Pass outside Reykjavík!`;
    narrativeParagraphs.push(
      'The fate of Reykjavík hangs by a thread. Soviet mechanized columns and Naval Infantry are pushing through the final passes guarding the capital. If they enter Reykjavík (100%), Operation Last Watch evacuation West to Greenland will be triggered immediately.',
      natoGround <= 0
        ? 'NATO still has ZERO ground forces blocking the Ring Road — every TSR-2 sortie stands directly between Soviet tanks and downtown Reykjavík!'
        : `Emergency air-landed NATO Marine blocking teams (${natoGround}% strength) are fighting desperately on the outskirts of Reykjavík and urgently need close air interdiction.`,
    );
  } else if (c.phase >= 3 || maxFront >= 35) {
    roeBadge = 'HIGH-TEMPO SURGE — WEAPONS FREE';
    roeTone = 'red';
    chapterTitle = 'Chapter IV · Battle Along the Ring Road to Reykjavík';
    situationHeadline = `Invasion raging across Iceland (${maxFront}% to Reykjavík; ${shipsAlive} Soviet vessels afloat; NATO ground forces: ${natoGround <= 0 ? 'NONE' : `${natoGround}%`}).`;
    narrativeParagraphs.push(
      `Soviet troops and armour offloaded from landing craft and Egilsstaðir are driving relentlessly toward Reykjavík. ${fighterAirhead ? `Soviet ${fighterAirhead.id} (${fighterAirhead.airheadStage.toUpperCase()}) is actively launching forward-staged fighters — cratering ${fighterAirhead.id} will ground them for 9–15 hours.` : vtaAirhead ? `Soviet VTA transports are still staging fuel into ${vtaAirhead.id} — hit the runway before fighters ferry in!` : 'With Soviet airheads cratered, Kola tactical fighters (1,100 NM away) cannot reach Iceland — leaving only carrier Kiev Yak-38Ms and ground SAMs.'}`,
      natoGround <= 0
        ? 'NATO has NO ground forces on the island yet — high-tempo TSR-2 air strikes are the only force stopping the march on Reykjavík.'
        : `Emergency air-landed NATO Marines (${natoGround}%) are holding blocking positions while your TSR-2s hammer Soviet armour and landing ships.`,
    );
  } else {
    roeBadge = 'HIGH-TEMPO SURGE — WEAPONS FREE';
    roeTone = 'red';
    chapterTitle = 'Chapter III · Battle for the Beaches & Airheads';
    situationHeadline = `Anchored Soviet fleet inside 12 NM (${lstLeft} landing craft left) while Soviet columns form up for Reykjavík.`;
    narrativeParagraphs.push(
      `Inside the 12 NM line, anchored Soviet cruisers project a heavy SAM umbrella while ${kievAlive ? 'carrier Kiev launches Yak-38M Forger air support seaward' : 'with Kiev sunk, the fleet has lost all shipborne air support'}. ${lstLeft > 0 ? `${lstLeft} Alligator, Ropucha, Aist hovercraft & Ondatra landing craft are still afloat${murmanskAlive ? ' backed by cruiser Murmansk' : ''}${oilerAlive ? '' : ' (slowed to 9h offload cycle after oiler Genrikh Gasanov was sunk)'} — sink them to choke off fresh waves of troops and tanks!` : 'All Soviet landing craft have been sunk — finish off the ground columns already ashore to win the campaign!'}`,
      `Remember: if damaged or low on fuel (no tankers!), you can safely divert and land at any NATO-held airfield (${natoFields.map((a) => a.id).join(', ')}).`,
    );
  }

  const lastTurnBanner = c.lastDebrief
    ? `LAST SORTIE (Day ${c.lastDebrief.day} T${c.lastDebrief.turnCompleted} · ${c.lastDebrief.outcome}): ${c.lastDebrief.playerSummary}`
    : null;
  const luckBanner = c.lastLuckNote;

  // ---- 2. Flight Plan & Waypoints ----
  const bikfX = 0;
  const bikfY = 0;
  const leg1 = bearingAndNm(bikfX, bikfY, m.ipX, m.ipY);
  const leg2 = bearingAndNm(m.ipX, m.ipY, m.targetX, m.targetY);
  const totalLeg = bearingAndNm(bikfX, bikfY, m.targetX, m.targetY);
  const divertList = natoFields.filter((a) => a.id !== 'BIKF').map((a) => a.id).join(' / ');

  const waypoints: BriefingWaypoint[] = m.kind === 'EVACUATION'
    ? [
        {
          leg: 'WP 0',
          label: 'Keflavík (BIKF) — Emergency Runway Takeoff',
          bearingDeg: 278,
          distNm: 0,
          altFt: 'Runway',
          notes: `Weather: ${campaignWeatherWords(c).toUpperCase()} (${clk.zuluTime}) · Clean/ferry trim recommended.`,
        },
        {
          leg: 'WP 1 (COAST)',
          label: 'Feet-Wet Westbound — Denmark Strait (~10 NM West)',
          bearingDeg: 279,
          distNm: 13,
          altFt: '3,000–15,000 ft',
          notes: 'Turn West (heading 225°–315°) out to sea — mission completes automatically once feet-wet westbound!',
        },
        {
          leg: 'WP 2 (DEST)',
          label: 'Kulusuk / East Greenland (Ferry Destination)',
          bearingDeg: 280,
          distNm: 420,
          altFt: '30,000 ft Cruise',
          notes: 'One-way evacuation across the Denmark Strait (no tankers).',
        },
      ]
    : m.kind === 'FIGHTER-SWEEP'
    ? [
        {
          leg: 'WP 0',
          label: 'Keflavík (BIKF) — Departure',
          bearingDeg: leg1.brg,
          distNm: 0,
          altFt: 'Runway / Air',
          notes: `TACAN KEF 51X · ${clk.zuluTime} · WX: ${campaignWeatherWords(c).toUpperCase()}`,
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
          notes: `Patrol centre ${totalLeg.nm} NM from BIKF, brg ${String(totalLeg.brg).padStart(3, '0')}°. The steerpoint follows the nearest bandit.`,
        },
        {
          leg: 'WP 3 (RTB)',
          label: divertList ? `RTB BIKF · NATO Diverts: ${divertList}` : 'RTB Keflavík (BIKF)',
          bearingDeg: (totalLeg.brg + 180) % 360,
          distNm: totalLeg.nm,
          altFt: '25,000 ft → Final',
          notes: 'Land at any NATO-held airfield to end the sortie.',
        },
      ]
    : [
        {
          leg: 'WP 0',
          label: 'Keflavík (BIKF) — Departure',
          bearingDeg: leg1.brg,
          distNm: 0,
          altFt: 'Runway / Air',
          notes: `TACAN KEF 51X · ${clk.dateLabel} ${clk.zuluTime} · WX: ${campaignWeatherWords(c).toUpperCase()}`,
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
          notes: `Total range from BIKF: ${totalLeg.nm} NM brg ${String(totalLeg.brg).padStart(3, '0')}°.`,
        },
        {
          leg: 'WP 3 (RTB)',
          label: divertList ? `RTB BIKF · NATO Diverts: ${divertList}` : 'RTB Keflavík (BIKF)',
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
      name: 'Reykjavík Captured — Soviet Forces Advancing on Reykjanes',
      detail: 'Avoid flying east toward Reykjavík; climb out westbound over the Denmark Strait immediately after takeoff.',
      severity: 'high',
    });
  } else if (!c.hostilitiesOpen) {
    threatIntel.push({
      name: '1986 Soviet Northern Fleet (PEACETIME / HOLD FIRE)',
      detail: 'Kirov, Marshal Ustinov, Kiev, Kresta II, Sovremenny, Murmansk, Udaloy, Kashin, Krivak & 37th LSD landing ships/craft. Radars sweeping in SEARCH mode only — ships are NOT firing yet.',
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
        detail: `Il-76MD & An-22 heavy transports are ferrying fuel & crews into ${vtaAirhead.id}. Crater the strip NOW before Kola fighters stage in!`,
        severity: 'med',
      });
    } else {
      threatIntel.push({
        name: kievAlive ? 'CARRIER AIR SUPPORT ONLY — Kiev Yak-38M Forgers' : 'AIR THREAT MINIMAL — Kola Long-Range Bombers Only',
        detail: 'No operational Soviet airheads on Iceland; Kola tactical fighters (1,100 NM away) are out of combat radius.',
        severity: kievAlive ? 'med' : 'low',
      });
    }
    if (liraAlive) {
      threatIntel.push({
        name: 'SIGINT Threat — Balzam AGI Lira Afloat',
        detail: 'Monitoring Keflavík scramble nets until sunk.',
        severity: 'med',
      });
    }
  }

  // ---- 4. Mission-Specific Tactical Guidance ----
  const tacticalGuidance: string[] = [];
  if (m.kind === 'EVACUATION') {
    tacticalGuidance.push(
      'Start on Keflavík (BIKF) runway, retract gear promptly, climb through low cloud, and bank onto a WEST heading (225°–315°).',
      'Stay westbound out over the Denmark Strait — once ~10 NM west of Keflavík over open sea, the evacuation completes automatically in-flight.',
    );
  } else if (m.kind === 'RECON') {
    tacticalGuidance.push(
      'Press Shift+N once airborne to skip most of the way: you come out low, about 40 NM from the ships, with the fuel really burned.',
      'Hold fire — fly visually over the Soviet flagship and Alligator/Ropucha LST decks (within 2.2 NM) to confirm invasion cargo until OVERFLIGHT COMPLETE flashes.',
      'RTB Keflavík (BIKF) or divert safely to any NATO-held airfield (BIEG / BIAR / BIRK) if running low on fuel.',
    );
  } else if (m.kind === 'ANTI-SHIP') {
    tacticalGuidance.push(
      'Drop to 200 ft (60 m) TFR at the IP: Kiev, Kresta II (SA-N-3), and Kashin (SA-N-1) have a 100 m min-alt floor — sea-skimming under-flies them!',
      'Anchored Kirov & Marshal Ustinov (S-300F Fort, 25 m floor) and Sovremenny (SA-N-7, 18 m floor) shield the landing craft: switch on the jammer (Z) and fire 2+ Sea Eagle salvos to overwhelm AK-630 CIWS.',
      'Sinking Alligator/Ropucha/Aist/Ondatra landing craft stops follow-on troops & tanks; sinking Kiev eliminates Yak-38M carrier air support!',
    );
  } else if (m.kind === 'AIRFIELD-STRIKE') {
    tacticalGuidance.push(
      'Fly low on 200 ft TFR using Icelandic ridges to mask from the airhead SA-8 battery.',
      'Press E to designate the Main Runway & Jet Fuel Depot; bombs are set to burst under the concrete by themselves. Paveway II is the safer way, JP233 the longer-lasting one.',
      'For JP233, line up on the runway 8 km out, stay below 300 ft and fly straight: it releases by itself. Shutting the runway halts the airlift and grounds the fighters until engineers clear a strip. Burn the fuel depot as well and they need new fuel before they fly again.',
    );
  } else if (m.kind === 'FIGHTER-SWEEP') {
    tacticalGuidance.push(
      'Load air-to-air missiles. Press T to pick a bandit, Backspace to choose the weapon, Enter to fire.',
      'The Egilsstaðir SAM belt and the fleet are both dangerous: do not follow a fighter down into them, and watch the RWR.',
      'RTB Keflavík or any NATO-held airfield once the patrol is down or your missiles are gone.',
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
      'NATO has no standing army on Iceland — every vehicle & platoon destroyed directly stalls the advance on Reykjavík!',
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
      const km = frontDistanceToReykjavikKm(f);
      return `${f.id === 'north' ? 'North' : 'South'} Axis at ${p.sectorName} (${Math.round(f.progressPct)}%, ${km} km from Reykjavík · NATO Ground: ${f.natoStrength <= 0 ? 'NONE' : `${f.natoStrength}%`})`;
    });
    narrativeParagraphs.push(`Current Frontline Plot: ${frontLines.join(' · ')}.`);
  }

  return {
    classification: quick ? 'NATO SECRET // ICELAND · MAR 1986 · SINGLE SORTIE' : 'NATO SECRET // OPERATION NORTHERN WATCH · MAR 1986',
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
