import type { AircraftSpec } from '../aircraft';
import type { TargetData } from './engagement';
import { turnRadius, type Racetrack } from './targetFlight';

// Dynamic AI air traffic generator for Operation Northern Watch (pure sim, deterministic).
// Strictly enforces 1986 Kola-to-Iceland (~1,100 NM) combat radius reality:
//  - NATO Living Airspace: West-arriving C-141B/C-130H/VC10 cargo, RAF BAC Lightning F.6 QRA pair
//    intercepting Tu-95RTs Bears, USAF 57th FIS F-15C CAP, E-3A AWACS, P-3C Orion maritime patrol.
//  - Soviet Phase 1 Offshore (before an East Iceland airfield is captured & operational):
//      ONLY shipborne Yak-38M Forger (279th OKShAP off Kiev) + Ka-27 helos + Kola long-range
//      Tu-95RTs Bear-D, Tu-16K/P Badger EW/strike, and Tu-22M3 Backfire-C. NO Su-27 / MiG-29!
//  - Soviet Airfield-Gated Tactical Air (ONLY while BIEG or BIHN is Soviet-held AND operational):
//      Forward-deployed MiG-29, Su-27S, Su-25, Mi-24V operating out of the East Iceland airhead!
//      Destroying the captured Eastern airfields shuts down Soviet tactical fighter & CAS cover.

export interface AiFlightSpawn {
  team: 'blue' | 'red';
  role: string;
  data: TargetData;
  track: Racetrack;
  s0: number;
  /** True when this blue RAF Lightning F.6 pair is tasked to fly high-cover hit-and-run escort for the player's TSR-2! */
  escortPlayer?: boolean;
  /** Optional A/A missile override (e.g. 'aim-9l' war-mod for Lightning F.6 TSR-2 strike escorts). */
  weaponIdOverride?: string;
}

const KT = 0.514444;

/** Build TargetData directly from any AircraftSpec so every AI aircraft uses its real signatures, speed & damage boxes. */
export function targetDataFromAircraft(spec: AircraftSpec, cruiseKt: number, callsign?: string): TargetData {
  return {
    id: spec.id,
    name: callsign ? `${callsign} (${spec.name})` : spec.name,
    signatures: spec.signatures ?? {
      radar: {
        tables: [{ band: 'x', azDeg: [0, 90, 180], elDeg: [-90, 0, 90], m2: [[20, 40, 20], [12, 35, 14], [20, 40, 20]] }],
        gearDownM2: 3, bayOpenM2: 4, flickerCorrelationDeg: 4,
      },
      infrared: {
        tailpipe: { idle: 0.3, military: 1.4, reheat: 3.5 },
        plume: { idle: 0.1, military: 0.5, reheat: 5.0 },
        skinPerMach2: 0.12,
      },
      visual: { presentedAreaM2: { front: 10, side: 35, top: 65 } },
    },
    power: { power: 0.78, reheat: 0 },
    speedKias: cruiseKt,
    cruiseMs: cruiseKt * KT,
    damage: spec.damage,
    enginesM: spec.visual?.exhaustM,
  };
}

/**
 * Generate the living friendly + hostile AI flights flying across Iceland during a campaign turn.
 * `sovietAirheadPos`: non-null when Soviet forces hold an operational (undestroyed) airfield (`BIEG`/`BIHN`/`BIAR`).
 * `sovietAirheadStage`: controls staged Cold War logistics:
 *   - 'seized': VTA Il-76MD & An-22 supply airlift only (NO MiGs/Su-27s yet!)
 *   - 'supplying': VTA airlift + Su-25 / Mi-24V + ferried MiG-23MLD
 *   - 'fighter-ops' (default when unspecified for backwards compat): full Su-27S / MiG-29 / Su-25 / Mi-24V (+ MiG-31 if BIAR held)
 */
export function buildCampaignAirTraffic(opts: {
  phase: number;
  /** Current campaign turn (1-based). On Turn 3+ (once Soviet airheads contest the sky), RAF Lightning F.6 escorts launch with the TSR-2! */
  turn?: number;
  hostilitiesOpen: boolean;
  objectivePos: { x: number; y: number };
  /** Optional player spawn/departure position (m) for positioning Turn 3+ Lightning F.6 strike escorts in high cover. */
  playerPos?: { x: number; y: number };
  playerAircraftId?: string;
  eastContested: boolean;
  kievAlive: boolean;
  fleetPos: { x: number; y: number } | null;
  sovietAirheadPos: { x: number; y: number } | null;
  sovietAirheadStage?: 'none' | 'seized' | 'supplying' | 'fighter-ops' | 'cratered';
  biarSovietFighterOps?: boolean;
  /** Optional persistent Soviet Air OOB counts by aircraft id (when supplied, 0 = permanently depleted and never spawns!). */
  sovietAir?: Readonly<Record<string, number>>;
  aircraftLookup: (id: string) => AircraftSpec | undefined;
}): AiFlightSpawn[] {
  const flights: AiFlightSpawn[] = [];
  const sovietRemaining = new Map<string, number>();
  if (opts.sovietAir) {
    for (const [k, v] of Object.entries(opts.sovietAir)) sovietRemaining.set(k, Math.max(0, Math.floor(v)));
  }
  const hasSoviet = (acId: string): boolean => {
    if (!opts.sovietAir) return true;
    const left = sovietRemaining.get(acId) ?? 0;
    if (left <= 0) return false;
    sovietRemaining.set(acId, left - 1);
    return true;
  };
  const add = (
    acId: string, team: 'blue' | 'red', role: string, callsign: string,
    cruiseKt: number, px: number, py: number, headingDeg: number, legM: number, altM: number, s0: number,
    extra?: { escortPlayer?: boolean; weaponIdOverride?: string },
  ) => {
    if (team === 'red' && !hasSoviet(acId)) return;
    const spec = opts.aircraftLookup(acId);
    if (!spec) return;
    const tas = cruiseKt * KT * 1.12;
    flights.push({
      team,
      role,
      data: targetDataFromAircraft(spec, cruiseKt, callsign),
      track: {
        px, py, headingRad: (headingDeg * Math.PI) / 180, legM, turnRadiusM: Math.max(2200, turnRadius(tas)), z: altM, right: true,
      },
      s0,
      ...(extra ?? {}),
    });
  };

  // ---- NATO Living Airspace (Always Active!) ----
  // 1. West-arriving transatlantic cargo flights approaching Keflavik from the West
  add('c-141b', 'blue', 'Atlantic Heavy Airlift', 'REACH 41', 260, -65_000, -4000, 88, 65_000, 1800, 5000);
  add('c-130h', 'blue', 'Tactical Resupply', 'HERKY 12', 220, -28_000, 6000, 95, 55_000, 1200, 8000);
  add('vc10-c1', 'blue', 'RAF Strategic Transport', 'ASCOT 07', 270, -95_000, -14_000, 80, 90_000, 3200, 12_000);

  // 2. RAF BAC Lightning F.6 QRA intercepting probing Soviet Tu-95RTs Bears
  add('lightning-f6', 'blue', 'QRA Bear Intercept', 'LIGHTNING 1', 420, 45_000, 28_000, 75, 75_000, 5200, 15_000);
  add('lightning-f6', 'blue', 'QRA Wingman', 'LIGHTNING 2', 420, 44_200, 27_400, 75, 75_000, 5250, 14_200);

  // 2b. Later-turn RAF Lightning F.6 Strike Escort (Turn 3+ / Phase 2+ once Soviet fighters contest Iceland):
  //     High-cover hit-and-run escort pair flying war-mod AIM-9L + twin 30mm ADENs to bounce Soviet interceptors
  //     out of their blind-six so the low-level TSR-2 can press its strike and dash out!
  const deployEscort = opts.hostilitiesOpen && ((opts.turn ?? 0) >= 3 || opts.phase >= 2) && (opts.playerAircraftId ?? 'tsr2') === 'tsr2';
  if (deployEscort) {
    const px0 = opts.playerPos?.x ?? 25_000;
    const py0 = opts.playerPos?.y ?? 10_000;
    const toObjX = opts.objectivePos.x - px0;
    const toObjY = opts.objectivePos.y - py0;
    const hdgDeg = ((Math.atan2(toObjX, toObjY) * 180) / Math.PI + 360) % 360;
    const norm = Math.max(1, Math.hypot(toObjX, toObjY));
    // Position high-cover escort 10 km ahead/flanking the TSR-2's corridor at 6,800 m
    const ex = px0 + (toObjX / norm) * 10_000;
    const ey = py0 + (toObjY / norm) * 10_000;
    add('lightning-f6', 'blue', 'TSR-2 Strike Escort Lead', 'LIGHTNING 3', 440, ex, ey + 2500, hdgDeg, 45_000, 6800, 22_500, {
      escortPlayer: true,
      weaponIdOverride: 'aim-9l',
    });
    add('lightning-f6', 'blue', 'TSR-2 Strike Escort Wing', 'LIGHTNING 4', 440, ex - 1200, ey - 2500, hdgDeg, 45_000, 7100, 22_500, {
      escortPlayer: true,
      weaponIdOverride: 'aim-9l',
    });
  }

  // 3. USAF 57th FIS F-15C Keflavik CAP + USMC VMFA-232 F-4J Phantom II Escort CAP + E-3A AWACS + P-3C Maritime Patrol
  add('f-15c', 'blue', '57th FIS CAP', 'EAGLE 1', 390, 95_000, 80_000, 45, 90_000, 7600, 20_000);
  add('f-4j', 'blue', 'VMFA-232 Phantom CAP', 'DEVIL 1', 385, 165_000, 62_000, 82, 85_000, 5800, 12_000);
  add('f-4j', 'blue', 'VMFA-232 Wingman', 'DEVIL 2', 385, 164_400, 61_500, 82, 85_000, 5860, 11_400);
  add('e-3a', 'blue', 'NATO AWACS', 'MAGIC 01', 290, 60_000, 110_000, 15, 70_000, 9200, 0);
  add('p-3c', 'blue', 'Maritime Patrol', 'TRIDENT 4', 240, 260_000, 55_000, 90, 120_000, 2800, 25_000);

  // ---- Soviet Dynamic Air Operations (Strictly 1986 Range- & Airfield-Gated!) ----
  // 4. Long-range Kola AV-MF maritime recon (Tu-95RTs Bear-D — even during Turn 1 Cold War shadowing!)
  add('tu-95', 'red', 'AV-MF Maritime Recon', 'BEAR-D 01', 210, 115_000, 42_000, 255, 110_000, 5100, 22_000);

  // 5. Shipborne aviation off Kiev (279th OKShAP 2-ship Yak-38M Forger element + Ka-27PL) — ONLY if Kiev is afloat!
  if (opts.fleetPos && opts.kievAlive) {
    add('yak-38', 'red', '279th OKShAP Fleet CAP Lead', 'FORGER 1', 330, opts.fleetPos.x - 10_000, opts.fleetPos.y + 6000, 180, 24_000, 3500, 6000);
    add('yak-38', 'red', '279th OKShAP Fleet CAP Wing', 'FORGER 2', 330, opts.fleetPos.x - 11_500, opts.fleetPos.y + 4500, 180, 24_000, 3650, 5000);
    add('ka-27', 'red', 'Kiev OTH Radar / ASW', 'HELIX 04', 110, opts.fleetPos.x - 16_000, opts.fleetPos.y - 5000, 270, 22_000, 650, 3000);
  }

  // 6. Long-range Kola AV-MF strikes & EW once hostilities open (Tu-22M3 Backfire-C & Tu-16K/P Badger)
  if (opts.hostilitiesOpen && opts.fleetPos) {
    add('tu-22m3', 'red', '57th MRAD Maritime Strike', 'BACKFIRE 1', 380, opts.fleetPos.x - 50_000, opts.fleetPos.y - 25_000, 265, 110_000, 7400, 15_000);
    add('tu-16k', 'red', '987th MRAP Standoff EW', 'BADGER-H 1', 280, opts.fleetPos.x - 32_000, opts.fleetPos.y + 28_000, 250, 80_000, 6800, 10_000);
  }

  // 7. VTA Heavy Airlift (Il-76MD / An-22 / An-12) supplying operational Soviet-held airheads only
  if (opts.hostilitiesOpen && opts.sovietAirheadPos) {
    const ah = opts.sovietAirheadPos;
    add('il-76md', 'red', 'VTA VDV Heavy Airlift', 'CANDID 21', 250, ah.x + 55_000, ah.y - 18_000, 260, 85_000, 2600, 12_000);
    add('an-22', 'red', 'VTA Oversize Airhead Supply', 'COCK 09', 235, ah.x + 70_000, ah.y + 15_000, 265, 90_000, 3100, 10_000);
    add('an-12', 'red', 'Tactical Airlift', 'CUB 04', 215, ah.x + 25_000, ah.y - 30_000, 270, 65_000, 2100, 8000);
  } else if (opts.hostilitiesOpen && !opts.sovietAir && (opts.eastContested || opts.phase >= 2)) {
    add('il-76md', 'red', 'VTA VDV Heavy Airlift', 'CANDID 21', 250, 440_000, 115_000, 260, 85_000, 2600, 12_000);
  }

  // 8. AIRFIELD-GATED & LOGISTICS-STAGED Soviet Tactical Air:
  //    Kola is 1,100 NM away! 'seized' has NO fighters yet; 'supplying' unlocks Su-25/Mi-24V/MiG-23MLD;
  //    'fighter-ops' unlocks full Su-27S & MiG-29 CAP (+ MiG-31 Foxhound if Akureyri BIAR is held!).
  const stage = opts.sovietAirheadStage ?? 'fighter-ops';
  if (opts.hostilitiesOpen && opts.sovietAirheadPos && (stage === 'supplying' || stage === 'fighter-ops')) {
    const ah = opts.sovietAirheadPos;
    add('su-25', 'red', 'Forward Ground Attack', 'FROGFOOT 1', 300, opts.objectivePos.x - 8000, opts.objectivePos.y, 265, 38_000, 1200, 5000);
    add('mi-24v', 'red', 'Airhead Assault Gunship', 'HIND 1', 120, opts.objectivePos.x - 6000, opts.objectivePos.y - 4000, 270, 22_000, 450, 2000);
    if (stage === 'supplying') {
      add('mig-23mld', 'red', 'Forward Ferry CAP', 'FLOGGER 1', 390, ah.x - 18_000, ah.y + 10_000, 250, 62_000, 5000, 8000);
    } else {
      add('mig-29', 'red', 'Forward Airhead CAP', 'FULCRUM 1', 390, ah.x - 15_000, ah.y + 12_000, 250, 60_000, 4600, 8000);
      add('su-27s', 'red', 'Airhead Escort CAP', 'FLANKER 1', 400, ah.x - 35_000, ah.y - 18_000, 240, 75_000, 6200, 14_000);
      if (opts.biarSovietFighterOps) {
        add('mig-31', 'red', 'BIAR High-Alt Interceptor', 'FOXHOUND 1', 440, 185_000, 175_000, 240, 95_000, 8800, 12_000);
      }
    }
  }

  return flights;
}
