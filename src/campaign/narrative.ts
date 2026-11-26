import { SOVIET_VESSEL_SPECS } from '../sim';
import {
  activeSovietAirhead, frontPosition, isKievAlive,
  type CampaignState, type GeneratedMission,
} from './engine';

// Dynamic Cold War narrative & tactical briefing builder for Operation Northern Watch (May 1986).
// Pure TypeScript (zero DOM/Three.js) — reacts to Soviet posture, recon results, pilot success/failure,
// wartime luck/friction, airfield-gated fighters, Ring Road frontlines, Victory, or Evacuation of Iceland.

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
  zuluClock: string;
  roeBadge: string;
  roeTone: 'amber' | 'red' | 'critical' | 'green';
  chapterTitle: string;
  situationHeadline: string;
  narrativeParagraphs: string[];
  lastTurnBanner: string | null;
  luckBanner: string | null;
  waypoints: BriefingWaypoint[];
  threatIntel: ThreatIntelItem[];
  tacticalGuidance: string[];
  friendlySupport: string[];
}

const ZULU_BY_TOD: Record<CampaignState['timeOfDay'], string> = {
  dawn: '06:00Z',
  morning: '12:00Z',
  afternoon: '18:00Z',
  dusk: '00:00Z',
};

function bearingAndNm(x0: number, y0: number, x1: number, y1: number): { brg: number; nm: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const brg = Math.round(((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360);
  const nm = Math.round(Math.hypot(dx, dy) / 1852);
  return { brg, nm };
}

/** Build the complete narrative & tactical briefing dossier for the current turn and selected campaign sortie. */
export function buildBriefingDossier(c: CampaignState, m: GeneratedMission, aircraftName = 'BAC TSR-2 GR.2'): BriefingDossier {
  const maxFront = Math.max(...c.fronts.map((f) => f.progressPct));
  const airhead = activeSovietAirhead(c);
  const kievAlive = isKievAlive(c);
  const shipsAlive = c.taskForces.reduce((a, tf) => a + tf.ships.filter((s) => !s.destroyed).length, 0);
  const lstLeft = c.taskForces.find((t) => t.id === 'tf-deso')?.ships
    .filter((s) => !s.destroyed && (s.typeId === 'ship-alligator' || s.typeId === 'ship-ropucha')).length ?? 0;
  const oilerAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed));
  const murmanskAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-sverdlov' && !s.destroyed));
  const liraAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-balzam' && !s.destroyed));

  // ---- 1. ROE Badge, Chapter Title & Dynamic Cold War Narrative ----
  let roeBadge = 'WAR WARNING — WEAPONS FREE';
  let roeTone: BriefingDossier['roeTone'] = 'red';
  let chapterTitle = 'Chapter III · Battle for the Eastern Airfields & Sea Lanes';
  let situationHeadline = 'Heavy fighting across East Iceland and the Norwegian Sea approaches.';
  const narrativeParagraphs: string[] = [];

  if (c.status === 'victory') {
    roeBadge = 'OPERATION COMPLETE — VICTORY';
    roeTone = 'green';
    chapterTitle = 'Epilogue · The GIUK Line Held';
    situationHeadline = 'Soviet invasion defeated — the Northern Fleet is withdrawing northeast into the Norwegian Sea.';
    narrativeParagraphs.push(
      `After ${c.day} days and ${c.score.sortiesFlown} Keflavík combat sorties, the Soviet gamble for Iceland has collapsed. With their 37th Landing Ship Division shattered (${c.score.shipsSunk} vessels sunk), East Iceland airheads neutralized (${c.score.airfieldsDisabled} cratered), and ground spearheads broken in the volcanic highlands, Moscow has ordered the surviving Northern Fleet surface groups back toward Severomorsk.`,
      'Keflavík (BIKF) remains firmly in NATO hands. SOSUS hydrophones across the GIUK Gap are online, transatlantic MAC C-141B and RAF VC10 flights are landing unopposed, and the sea bridge reinforcing Europe is secure. You may still fly a victory patrol sortie or reset the theater for a new campaign.',
    );
  } else if (c.status === 'defeat') {
    roeBadge = 'OPERATION LOST — ICELAND EVACUATED';
    roeTone = 'critical';
    chapterTitle = 'Epilogue · Evacuation of Iceland';
    situationHeadline = 'Keflavík has fallen. Remaining NATO aircrews have evacuated toward Scotland and Greenland.';
    narrativeParagraphs.push(
      `Despite ${c.score.sortiesFlown} desperate sorties from Keflavík, a combination of relentless Soviet pressure, missed strikes, and hard North Atlantic luck allowed Red Army spearheads to break through the Ring Road defenses and reach the Reykjanes Peninsula.`,
      'Under low Arctic cloud, the final RAF VC10 and USAF C-141B Starlifters lifted off from BIKF as ground crews scuttled the hangars and fuel farms. With Iceland lost, NATO’s GIUK barrier has been breached and Soviet naval aviation now commands the North Atlantic approaches. Start a New Campaign to refight May 1986.',
    );
  } else if (!c.hostilitiesOpen) {
    roeBadge = 'PEACETIME SHADOWING — WEAPONS HOLD';
    roeTone = 'amber';
    chapterTitle = 'Chapter I · Uncertain Intentions (Exercise or Invasion?)';
    situationHeadline = 'Soviet Northern Fleet armada detected ~195 NM east of Iceland — intentions unconfirmed.';
    narrativeParagraphs.push(
      'At 04:30Z, SOSUS arrays and GIUK maritime patrol plots picked up a massive Soviet Red Banner Northern Fleet deployment pushing southwest out of the Norwegian Sea: the aviation cruiser Kiev, nuclear battlecruiser Kirov, missile cruiser Marshal Ustinov, gun cruiser Murmansk, and landing ships of the 37th Landing Ship Division.',
      `Whitehall and SACLANT are divided. Moscow announced a spring naval exercise (SUMMEREX-86), and Soviet warships are sailing in strict peacetime posture — radars sweeping, weapons silent — hoping NATO hesitates until it is too late. Your ${aircraftName} has been scrambled from Keflavík for a routine Cold War photo and maritime radar overflight to inspect their decks and confirm whether they turn north or press on toward Iceland.`,
      'ROE IS WEAPONS HOLD. Soviet vessels will NOT fire on your overflight pass. Fly close enough to verify the task force on radar (within 24 NM) or visually overhead, then RTB to Keflavík and debrief Intelligence.',
    );
  } else if (c.turn === 2) {
    roeBadge = 'WAR WARNING — WEAPONS FREE';
    roeTone = 'red';
    chapterTitle = 'Chapter II · They Did Not Turn Around';
    situationHeadline = 'Surprise Soviet invasion underway! 76th Guards VDV have seized Egilsstaðir (BIEG) in East Iceland.';
    narrativeParagraphs.push(
      'The worst-case estimate in Whitehall just came true. At 12:00Z the Northern Fleet did not turn north — every KUG and KPUG warship broke EMCON and went WEAPONS FREE, while low-flying Il-76MD transports dropped the 76th Guards Air Assault Division straight onto Egilsstaðir airfield (BIEG) in East Iceland.',
      'Because Kola Peninsula airbases are 1,100 NM away, Soviet tactical fighters (MiG-29, Su-27S, Su-25) cannot reach Iceland unless they hold an operational airfield ashore. Right now BIEG is operational and Soviet airlifters are pouring fuel and SA-11 batteries into the airhead — while the 37th Landing Ship Division steams closer to the East Coast beaches.',
      `Your ${aircraftName} detachment at Keflavík is now WEAPONS FREE. Top priority: crater Egilsstaðir (BIEG) to shut down Soviet tactical fighter cover, or strike the approaching Alligator/Ropucha LSTs before the 61st Naval Infantry Brigade lands!`,
    );
  } else if (maxFront >= 75) {
    roeBadge = 'CRITICAL — EVACUATION WATCH';
    roeTone = 'critical';
    chapterTitle = 'Chapter V · Last Stand & Evacuation Contingency';
    situationHeadline = `Soviet armour has pushed ${maxFront}% of the way to Keflavík — Evacuation of Iceland orders drafted!`;
    narrativeParagraphs.push(
      'The situation on Iceland is critical. Soviet mechanised columns have battered NATO’s forward garrisons back along the Ring Road toward Reykjavík and the Reykjanes Peninsula. SACLANT has placed MAC C-141B and RAF VC10 wings on Operation LAST WATCH evacuation standby at Keflavík.',
      c.consecutiveFailures > 0
        ? `Our last ${c.consecutiveFailures} sortie${c.consecutiveFailures > 1 ? 's' : ''} failed to blunt the Soviet offensive, and hard luck in the North Atlantic weather has compounded the crisis. Every remaining TSR-2 GR.2 airframe is being armed for maximum effort.`
        : 'Your previous strikes have inflicted painful losses, yet Soviet weight of numbers is still pressing hard toward Keflavík. Shatter the lead armoured columns now or Iceland will have to be evacuated.',
    );
  } else if (c.phase >= 3 || maxFront >= 35) {
    roeBadge = 'WAR WARNING — WEAPONS FREE';
    roeTone = 'red';
    chapterTitle = 'Chapter IV · The Battle Along the Ring Road';
    situationHeadline = `Ground war raging across Iceland (frontline ${maxFront}% toward Keflavík; ${shipsAlive} Soviet vessels afloat).`;
    narrativeParagraphs.push(
      `The invasion has evolved into a grinding mechanized battle across Iceland's volcanic highlands and coastal roads. ${airhead ? `Soviet MiG-29, Su-27S, and Su-25 sorties flying out of ${airhead.id} are giving Red Army columns dangerous close air support — cratering ${airhead.id} remains decisive.` : 'With East Iceland airheads cratered, Kola tactical fighters cannot reach the battlefield — leaving Soviet armour exposed to low-level TSR-2 strikes!'}`,
      c.consecutiveFailures > 0
        ? 'After an unsuccessful previous sortie, Soviet forces seized the initiative and pushed west. RAF Keflavík Wing needs decisive hits on SAM radars, armour, or surviving landing ships to turn the tide.'
        : 'RAF BAC Lightnings and USAF F-15Cs continue contesting the skies while transatlantic C-141B and VC10 flights keep Keflavík supplied. Keep bleeding the Soviet spearheads before they can threaten Akureyri (BIAR) or Reykjavík.',
    );
  } else {
    roeBadge = 'WAR WARNING — WEAPONS FREE';
    roeTone = 'red';
    chapterTitle = 'Chapter III · Battle for the Eastern Airfields & Sea Lanes';
    situationHeadline = `Northern Fleet closing on East Iceland (${lstLeft} LSTs left) while VDV forces consolidate around Egilsstaðir.`;
    narrativeParagraphs.push(
      `The opening 48 hours will decide Iceland’s fate. ${airhead ? `Soviet engineers are running ${airhead.id} as a forward fighter airhead — destroying its runway and POL tanks immediately grounds Soviet MiG-29/Su-27 cover over Iceland.` : 'Cratering Egilsstaðir has stripped Soviet ground troops of forward tactical fighter cover, forcing them to rely solely on shipborne Yak-38Ms off Kiev and ground SAM batteries.'}`,
      lstLeft > 0
        ? `Offshore, ${lstLeft} Alligator and Ropucha tank landing ships of the 37th Division are still steaming west toward Hornafjörður (BIHN)${murmanskAlive ? ' under the 152mm guns of cruiser Murmansk' : ''}${oilerAlive ? '' : ' — though sinking oiler Genrikh Gasanov has slowed their advance by 35%'}. Sinking the remaining LSTs before beaching will break the invasion’s back.`
        : 'With the amphibious landing ships destroyed at sea, the Soviet troops already ashore on East Iceland are isolated — finish off their SAM batteries and armoured columns to win the campaign.',
    );
  }

  // Last-turn outcome & wartime luck banners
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
  const biArOwner = c.airfields.find((a) => a.id === 'BIAR')?.owner ?? 'nato';

  const waypoints: BriefingWaypoint[] = [
    {
      leg: 'WP 0',
      label: 'Keflavík (BIKF) — Departure',
      bearingDeg: leg1.brg,
      distNm: 0,
      altFt: 'Runway / Air',
      notes: `TACAN KEF 51X · Weather: ${c.weather.toUpperCase()} (${ZULU_BY_TOD[c.timeOfDay]})`,
    },
    {
      leg: 'WP 1 (IP)',
      label: 'Initial Point — Press Shift+N to Skip Transit',
      bearingDeg: leg1.brg,
      distNm: leg1.nm,
      altFt: `${m.transitAltFt.toLocaleString('en-US')} ft → 200 ft TFR`,
      notes: 'Hi-Lo-Hi internal fuel cruise; drop to 200 ft TFR / radar horizon at IP.',
    },
    {
      leg: 'WP 2 (TGT)',
      label: `${m.kind}: ${m.targetName}`,
      bearingDeg: leg2.brg,
      distNm: leg2.nm,
      altFt: m.kind === 'RECON' ? '1,500–10,000 ft' : '200 ft TFR / Pop-up',
      notes: `Total range from BIKF: ${totalLeg.nm} NM brg ${String(totalLeg.brg).padStart(3, '0')}°.`,
    },
    {
      leg: 'WP 3 (RTB)',
      label: biArOwner === 'nato' ? 'RTB Keflavík (BIKF) / Divert Akureyri (BIAR)' : 'RTB Keflavík (BIKF)',
      bearingDeg: (totalLeg.brg + 180) % 360,
      distNm: totalLeg.nm,
      altFt: '25,000 ft → Final',
      notes: 'Press Shift+N after mission complete to skip RTB to 12 NM final, then Esc to Debrief.',
    },
  ];

  // ---- 3. Live Threat & Order of Battle Intelligence ----
  const threatIntel: ThreatIntelItem[] = [];
  if (!c.hostilitiesOpen) {
    threatIntel.push({
      name: '1986 Soviet Northern Fleet (PEACETIME / HOLD FIRE)',
      detail: 'Kirov, Marshal Ustinov, Kiev, Kresta II, Sovremenny, Murmansk, Udaloy, Kashin, Krivak & 37th LSD LSTs. Radars sweeping in SEARCH mode only — ships are NOT firing during this overflight.',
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
        const detail = sam
          ? `${sam.system} (${sam.nato}): ${Math.round(sam.maxRangeM / 1000)} km range, ${sam.minAltM} m min alt, ${sam.channels} ch · ${vs.aaArmament.ciwsGuns}`
          : `NO radar SAM (${vs.aaArmament.ciwsGuns}) · ${vs.surfaceWeapons}`;
        threatIntel.push({
          name: `${s.hullName ?? vs.name} (${vs.project})`,
          detail,
          severity: sam && sam.minAltM <= 30 ? 'high' : sam ? 'med' : 'low',
        });
      }
    }
    const focusFm = c.formations.find((fm) => fm.id === m.focusId);
    if (focusFm) {
      threatIntel.push({
        name: focusFm.name,
        detail: `${focusFm.units.filter((u) => !u.destroyed).length} live units in target sector. Watch for mobile SA-11/SA-6/SA-8 & ZSU-23-4 Shilka.`,
        severity: focusFm.kind === 'sam-battery' ? 'high' : 'med',
      });
    }
    // Always summarize air threat (airfield-gated!)
    if (airhead) {
      threatIntel.push({
        name: `AIR THREAT HIGH — Soviet ${airhead.id} Forward Airhead OPERATIONAL`,
        detail: 'MiG-29 Fulcrum, Su-27S Flanker, Su-25 Frogfoot & Mi-24V Hind actively flying over East Iceland! Destroy runway/POL to ground them.',
        severity: 'high',
      });
    } else {
      threatIntel.push({
        name: kievAlive ? 'AIR THREAT LOW — Kiev Yak-38M Forgers & Kola Bombers Only' : 'AIR THREAT MINIMAL — Kola Long-Range Bombers Only',
        detail: 'No operational Soviet airfield on Iceland; Kola MiG-29/Su-27 fighters (1,100 NM away) are out of combat radius.',
        severity: 'low',
      });
    }
    if (liraAlive) {
      threatIntel.push({
        name: 'SIGINT Threat — Balzam AGI Lira Afloat',
        detail: 'Shadowing GIUK NATO traffic and increasing Soviet ambush luck until sunk.',
        severity: 'med',
      });
    }
  }

  // ---- 4. Mission-Specific Tactical Guidance ----
  const tacticalGuidance: string[] = [];
  if (m.kind === 'RECON') {
    tacticalGuidance.push(
      'Press Shift+N once airborne to autopilot-skip the long cruise across Iceland directly to the IP (28 NM west of the fleet) with realistic fuel burn.',
      'Ensure Blue Vixen radar is in SEA mode (PageUp) and close within 24 NM (or fly visually overhead within 12 NM) until OVERFLIGHT IMAGERY CONFIRMED flashes.',
      'Hold fire — observe the 3D silhouettes of Kiev, Kirov, Marshal Ustinov, Murmansk, and the loaded Alligator/Ropucha LSTs, then press Shift+N to RTB Keflavík and Esc to Debrief.',
    );
  } else if (m.kind === 'AIRFIELD-STRIKE') {
    tacticalGuidance.push(
      'Use Shift+N to skip transit to the IP, then descend to 200 ft TFR (K) using Icelandic ridges to mask from the VDV SA-11 / SA-8 battery guarding the strip.',
      'Press E to cycle ground targets onto the Main Runway and Jet Fuel Depot; press Tab for AI WSO auto-lasing with TIALD, press F8 (delay fuze) for hardened runway concrete, and drop Paveway II LGBs or MC 1000 lb.',
      'Destroying the runway (or 2+ airhead fuel/FARP/ammo sites) immediately shuts down Soviet MiG-29 / Su-27S / Su-25 air cover across Iceland!',
    );
  } else if (m.kind === 'ANTI-SHIP') {
    tacticalGuidance.push(
      'Drop to 200 ft (60 m) TFR at the IP: Kiev, Kresta II (SA-N-3), and Kashin (SA-N-1) all have a 100 m minimum altitude floor — sea-skimming under-flies them cleanly!',
      'Watch Kirov & Marshal Ustinov (S-300F Fort, 25 m floor) and Sovremenny (SA-N-7, 18 m floor): turn on Sky Shadow ECM (Z), stay below radar horizon until pop-up, and fire Sea Eagles in 2+ missile salvos to overwhelm AK-630 CIWS and PK-2 chaff.',
      'Priority targets: Alligator & Ropucha LSTs (stops beach landing), MMP Ro-Ro Inzhener Machulskiy (stops T-72B wave), fleet oiler Genrikh Gasanov (-35% Soviet fleet speed), and gun cruiser Murmansk (152mm guns, NO SAMs!).',
    );
  } else if (m.kind === 'SEAD') {
    tacticalGuidance.push(
      'Engage Sky Shadow ECM (Z) and stay low behind terrain ridges on 200 ft TFR (K) until inside BAe ALARM range.',
      'Press Tab → 1 (WSO Acquire Highest Threat) to lock the active SA-11 / SA-6 / SA-10 fire-control radar, select BAe ALARM (\\), and launch from standoff range.',
      'Destroying an SA-6 Straight Flush or SA-10 Flap Lid radar immediately blinds all surrounding TEL launchers!',
    );
  } else {
    tacticalGuidance.push(
      'Use Shift+N to jump to the IP, switch Blue Vixen to GMTI (PageUp), and let your AI WSO cue TIALD (Tab) onto mobile SA-8/SA-13 and ZSU-23-4 escorts first.',
      'Use AGM-65D Mavericks or Paveway II LGBs to snipe tanks and air-defence vehicles, then ripple BL755 cluster bombs along the Ring Road column.',
      'Every vehicle destroyed directly slows or reverses the Soviet ground advance toward Keflavík.',
    );
  }

  // ---- 5. Friendly Living Airspace Support ----
  const friendlySupport = [
    'RAF BAC Lightning F.6 QRA (LIGHTNING 1 & 2) — intercepting probing Tu-95RTs Bear-D flights off East Iceland',
    'USAF 57th FIS F-15C (EAGLE 1) & NATO E-3A AWACS (MAGIC 01) — Keflavík air defense & radar picture',
    'USN P-3C Orion (TRIDENT 4) — GIUK Gap maritime patrol & SOSUS coordination',
    'MAC C-141B (REACH 41), C-130H (HERKY 12) & RAF VC10 (ASCOT 07) — transatlantic airlift arriving from the West',
  ];

  // Add active frontlines summary to narrative if active
  const activeFronts = c.fronts.filter((f) => f.active);
  if (c.status === 'active' && activeFronts.length > 0) {
    const frontLines = activeFronts.map((f) => {
      const p = frontPosition(f);
      return `${f.id === 'north' ? 'North' : 'South'} Front at ${p.sectorName} (${f.progressPct}% to BIKF, NATO garrisons ${f.natoStrength}%)`;
    });
    narrativeParagraphs.push(`Current Frontline Plot: ${frontLines.join(' · ')}.`);
  }

  return {
    classification: 'NATO SECRET // OPERATION NORTHERN WATCH · MAY 1986',
    zuluClock: ZULU_BY_TOD[c.timeOfDay],
    roeBadge,
    roeTone,
    chapterTitle,
    situationHeadline,
    narrativeParagraphs,
    lastTurnBanner,
    luckBanner,
    waypoints,
    threatIntel,
    tacticalGuidance,
    friendlySupport,
  };
}
