import type { Rng } from '../sim';
import { AIRHEAD_TYPES, stationAircraft } from './airheadAircraft';
import { difficultyById } from './theater';
import {
  formatCampaignClock, formatCampaignClockForState, isKievAlive, liveCount,
} from './state';
import { kievJetsUp } from './sovietReaction';
import { theaterPackById } from './theaterPacks';
import type { AirfieldStatus, CampaignState, GeneratedMission, SovietAirTypeId } from './types';

// Pure-TypeScript 3-Hour Theater Air Tasking Order (ATO) & Ramp Aircraft Inventory Planner (zero DOM / Three.js).
//
// Enforces 1-to-1 aircraft conservation across the entire theater for each 3-hour cycle:
//   airborneATO + qraAlert + parkedOnRamp == persistentAvailableOOB, for the types stationed in Iceland (airheadAircraft.ts)
//
// Every one that is not in the air or on alert is parked on its airfield as a target, also where the runway is cut.

export interface AtoFlightEntry {
  id: string;
  side: 'nato' | 'soviet';
  role: string;
  callsign: string;
  aircraftId: string;
  aircraftLabel: string;
  count: number;
  baseId: string;
  windowLabel: string;
  status: 'scheduled' | 'airborne' | 'qra-alert';
  targetSummary: string;
}

export interface ParkedRampAircraftEntry {
  uid: string;
  airfieldId: string;
  airfieldName: string;
  aircraftId: string;
  aircraftLabel: string;
  status: 'rearming' | 'unloading' | 'turnaround';
}

export interface TheaterAtoPlan {
  turn: number;
  clockWindowLabel: string;
  natoFlights: AtoFlightEntry[];
  sovietFlights: AtoFlightEntry[];
  sovietRampAircraft: ParkedRampAircraftEntry[];
  /** Maximum airborne counts per Soviet type after reserving the alert pairs. */
  airborneSovietBudgets: Record<string, number>;
}

const AIRCRAFT_DISPLAY: Record<string, string> = {
  tsr2: 'BAC TSR-2 GR.4',
  'lightning-f6': 'BAC Lightning F.6',
  'f-15c': 'F-15C Eagle',
  'e-3a': 'E-3A Sentry AWACS',
  'c-141b': 'C-141B StarLifter',
  'c-130h': 'C-130H Hercules',
  'vc10-c1': 'VC10 C.1',
  'yak-38': 'Yak-38M Forger-A',
  'ka-27': 'Ka-27PL Helix',
  'tu-95': 'Tu-95RTs Bear-D',
  'tu-22m3': 'Tu-22M3 Backfire-C',
  'tu-16k': 'Tu-16K Badger-H',
  'a-50': 'A-50 Mainstay AEW',
  'il-76md': 'Il-76MD Candid',
  'an-22': 'An-22 Antei',
  'an-12': 'An-12BP Cub',
  'su-25': 'Su-25 Frogfoot',
  'mi-24v': 'Mi-24V Hind-E',
  'mig-23mld': 'MiG-23MLD Flogger-K',
  'mig-29': 'MiG-29 Fulcrum-A',
  'su-27s': 'Su-27S Flanker-B',
  'mig-31': 'MiG-31 Foxhound',
};

export function aircraftLabelOf(id: string): string {
  return AIRCRAFT_DISPLAY[id] ?? id.toUpperCase();
}

function windowStr(startHourOffset: number, minStart: number, minEnd: number): string {
  const c0 = formatCampaignClock(startHourOffset);
  const baseH = parseInt(c0.zuluTime.slice(0, 2), 10) || 0;
  const fmt = (m: number) => {
    const totMin = baseH * 60 + m;
    const hh = Math.floor(totMin / 60) % 24;
    const mm = totMin % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}Z`;
  };
  return `${fmt(minStart)}–${fmt(minEnd)}`;
}

/** Pick the primary QRA interceptor type for a Soviet operational airhead. */
export function selectSovietQraTypeForAirhead(
  af: AirfieldStatus,
  avail: Readonly<Record<string, number>>,
  siegeBaseId = 'BIAR',
): SovietAirTypeId | null {
  if (af.owner !== 'soviet' || !af.operational) return null;
  if (af.airheadStage !== 'fighter-ops' && af.airheadStage !== 'supplying') return null;
  if (af.id === siegeBaseId && af.airheadStage === 'fighter-ops' && (avail['mig-31'] ?? 0) >= 2) return 'mig-31';
  if (af.airheadStage === 'fighter-ops' && (avail['mig-29'] ?? 0) >= 2) return 'mig-29';
  if (af.airheadStage === 'fighter-ops' && (avail['mig-31'] ?? 0) >= 2) return 'mig-31';
  if (af.airheadStage === 'fighter-ops' && (avail['su-27s'] ?? 0) >= 2) return 'su-27s';
  if ((avail['mig-23mld'] ?? 0) >= 2) return 'mig-23mld';
  return null;
}

/** The alert pair of each open airfield, from the fighters stationed there. */
export function sovietAlertPairs(c: CampaignState): Array<{ airfieldId: string; aircraftId: SovietAirTypeId }> {
  const siegeBase = theaterPackById(c.packId).siegeBase;
  const stationed = stationAircraft(c);
  return c.airfields.flatMap((af) => {
    const aircraftId = selectSovietQraTypeForAirhead(af, stationed.get(af.id) ?? {}, siegeBase);
    return aircraftId ? [{ airfieldId: af.id, aircraftId }] : [];
  });
}

/** Transports that stand on a captured airfield, by the stage it is in. */
const UNLOADING: Partial<Record<AirfieldStatus['airheadStage'], readonly SovietAirTypeId[]>> = {
  seized: ['il-76md', 'an-12', 'an-22'],
  supplying: ['an-22', 'il-76md'],
  'fighter-ops': ['il-76md', 'an-12'],
  cratered: ['il-76md'],
};

/**
 * Build the complete 3-hour Theater ATO schedule for both NATO and Soviet air forces,
 * partitioning every live Soviet airframe between Airborne Sorties, QRA Alert, and Grounded Ramp Aircraft.
 */
export function buildTheaterAto(
  c: CampaignState,
  activeMission?: Pick<GeneratedMission, 'kind' | 'title' | 'targetName'> | null,
): TheaterAtoPlan {
  const pack = theaterPackById(c.packId);
  const home = pack.homeBase;
  const stepHours = c.hostilitiesOpen ? 3 : 12;
  const cStart = formatCampaignClockForState(c);
  const cEnd = formatCampaignClockForState({ elapsedHours: c.elapsedHours + stepHours, packId: c.packId });
  const clockWindowLabel = `${cStart.zuluTime} – ${cEnd.zuluTime}`;
  const natoFlights: AtoFlightEntry[] = [];
  const sovietFlights: AtoFlightEntry[] = [];
  const sovietRampAircraft: ParkedRampAircraftEntry[] = [];

  // ---- 1. NATO 3-HOUR ATO ----
  const bikfOpen = c.airfields.some((a) => a.id === home && a.owner === 'nato' && a.operational);
  const natoAvail = c.natoAir;
  const lightnings = natoAvail?.['lightning-f6']?.available ?? 10;
  const e3a = natoAvail?.['e-3a']?.available ?? 1;
  const c141 = natoAvail?.['c-141b']?.available ?? 4;
  const c130 = natoAvail?.['c-130h']?.available ?? 4;
  const vc10 = natoAvail?.['vc10-c1']?.available ?? 3;

  if (bikfOpen && c.squadron.airframesAvailable > 0) {
    const playerCount = c.squadron.airframesAvailable >= 2 ? 2 : 1;
    natoFlights.push({
      id: `ato-t${c.turn}-nato-player`,
      side: 'nato',
      role: activeMission ? activeMission.kind : 'STRIKE',
      callsign: 'VULCAN 1-2',
      aircraftId: 'tsr2',
      aircraftLabel: aircraftLabelOf('tsr2'),
      count: playerCount,
      baseId: home,
      windowLabel: windowStr(c.elapsedHours, 0, 110),
      status: 'scheduled',
      targetSummary: activeMission ? activeMission.targetName : 'Primary theater tasking',
    });

    if (c.hostilitiesOpen && activeMission && activeMission.kind !== 'RECON' && activeMission.kind !== 'EVACUATION' && activeMission.kind !== 'SEAD' && activeMission.kind !== 'FIGHTER-SWEEP' && c.squadron.airframesAvailable >= 4) {
      natoFlights.push({
        id: `ato-t${c.turn}-nato-sead`,
        side: 'nato',
        role: 'SEAD',
        callsign: 'BANSHEE 1-2',
        aircraftId: 'tsr2',
        aircraftLabel: aircraftLabelOf('tsr2'),
        count: 2,
        baseId: home,
        windowLabel: windowStr(c.elapsedHours, 5, 105),
        status: 'scheduled',
        targetSummary: 'BAe ALARM SAM suppression ahead of package TOT',
      });
    }
  }

  let remLightnings = lightnings;
  if (c.hostilitiesOpen && remLightnings >= 2 && activeMission?.kind !== 'EVACUATION') {
    remLightnings -= 2;
    natoFlights.push({
      id: `ato-t${c.turn}-nato-escort`,
      side: 'nato',
      role: 'ESCORT',
      callsign: 'SWORD 1-2',
      aircraftId: 'lightning-f6',
      aircraftLabel: aircraftLabelOf('lightning-f6'),
      count: 2,
      baseId: home,
      windowLabel: windowStr(c.elapsedHours, 10, 100),
      status: 'scheduled',
      targetSummary: 'High-cover package escort (AIM-9L)',
    });
  }
  if (bikfOpen && remLightnings >= 2) {
    remLightnings -= 2;
    natoFlights.push({
      id: `ato-t${c.turn}-nato-qra`,
      side: 'nato',
      role: 'QRA',
      callsign: 'LIGHTNING QRA',
      aircraftId: 'lightning-f6',
      aircraftLabel: aircraftLabelOf('lightning-f6'),
      count: 2,
      baseId: home,
      windowLabel: windowStr(c.elapsedHours, 0, 180),
      status: 'qra-alert',
      targetSummary: '5-minute runway alert scramble vs. Bear / Backfire raiders',
    });
  }
  if (c.natoReliefArrived) {
    natoFlights.push({
      id: `ato-t${c.turn}-nato-f15-cap`,
      side: 'nato',
      role: 'CAP',
      callsign: 'EAGLE 1-2',
      aircraftId: 'f-15c',
      aircraftLabel: aircraftLabelOf('f-15c'),
      count: 2,
      baseId: home,
      windowLabel: windowStr(c.elapsedHours, 0, 180),
      status: 'airborne',
      targetSummary: pack.isIceland ? '57th FIS Western GIUK Barrier CAP' : '331 Sqn / F-15C Gardermoen Barrier CAP',
    });
  } else if (remLightnings >= 2) {
    remLightnings -= 2;
    natoFlights.push({
      id: `ato-t${c.turn}-nato-cap`,
      side: 'nato',
      role: 'CAP',
      callsign: 'LIGHTNING 5-6',
      aircraftId: 'lightning-f6',
      aircraftLabel: aircraftLabelOf('lightning-f6'),
      count: 2,
      baseId: home,
      windowLabel: windowStr(c.elapsedHours, 0, 150),
      status: 'airborne',
      targetSummary: `${pack.isIceland ? 'Western' : 'Northern'} approach defensive CAP`,
    });
  }
  if (e3a > 0) {
    natoFlights.push({
      id: `ato-t${c.turn}-nato-awacs`,
      side: 'nato',
      role: 'AEW',
      callsign: 'MAGIC 01',
      aircraftId: 'e-3a',
      aircraftLabel: aircraftLabelOf('e-3a'),
      count: 1,
      baseId: pack.awacsOrbitBase,
      windowLabel: windowStr(c.elapsedHours, 0, 180),
      status: 'airborne',
      targetSummary: pack.isIceland ? 'Greenland-staged GIUK radar surveillance & fighter control' : 'Bodø/Sola-staged Skagerrak radar surveillance & fighter control',
    });
  }
  if (bikfOpen && c141 > 0) {
    natoFlights.push({
      id: `ato-t${c.turn}-nato-c141`,
      side: 'nato',
      role: 'AIRLIFT',
      callsign: 'REACH 41',
      aircraftId: 'c-141b',
      aircraftLabel: aircraftLabelOf('c-141b'),
      count: 1,
      baseId: 'CONUS/UK',
      windowLabel: windowStr(c.elapsedHours, 20, 140),
      status: 'airborne',
      targetSummary: pack.timedDeliveries ? `Strategic munitions & relief airlift into ${home}` : `Mail, medical stores & evacuees in and out of ${home}`,
    });
  }
  if (bikfOpen && c130 > 0) {
    natoFlights.push({
      id: `ato-t${c.turn}-nato-c130`,
      side: 'nato',
      role: 'AIRLIFT',
      callsign: 'HERKY 12',
      aircraftId: 'c-130h',
      aircraftLabel: aircraftLabelOf('c-130h'),
      count: 1,
      baseId: home,
      windowLabel: windowStr(c.elapsedHours, 30, 150),
      status: 'airborne',
      targetSummary: `Intra-${pack.shortTitle.split(' ')[0]} tactical logistics shuttle`,
    });
  }
  if (bikfOpen && vc10 > 0) {
    natoFlights.push({
      id: `ato-t${c.turn}-nato-vc10`,
      side: 'nato',
      role: 'AIRLIFT',
      callsign: 'ASCOT 07',
      aircraftId: 'vc10-c1',
      aircraftLabel: aircraftLabelOf('vc10-c1'),
      count: 1,
      baseId: 'RAF BRIZE',
      windowLabel: windowStr(c.elapsedHours, 40, 160),
      status: 'airborne',
      targetSummary: 'RAF aircrew from the UK',
    });
  }

  // ---- 2. SOVIET 3-HOUR ATO & EXACT 1-TO-1 RAMP INVENTORY ----
  const sovPool: Record<string, number> = {};
  for (const [id, entry] of Object.entries(c.sovietAir)) {
    sovPool[id] = Math.max(0, Math.floor(entry.available));
  }
  const airborneSovietBudgets: Record<string, number> = {};
  const takeAirborne = (id: string, wanted: number): number => {
    const have = sovPool[id] ?? 0;
    const n = Math.min(wanted, have);
    if (n <= 0) return 0;
    sovPool[id] = have - n;
    airborneSovietBudgets[id] = (airborneSovietBudgets[id] ?? 0) + n;
    return n;
  };

  // (a) Kola AV-MF Long-Range Maritime Recon / Strike / EW / AEW
  const bearN = takeAirborne('tu-95', 1);
  if (bearN > 0) {
    sovietFlights.push({
      id: `ato-t${c.turn}-red-bear`,
      side: 'soviet',
      role: 'RECON',
      callsign: 'BEAR-D 01',
      aircraftId: 'tu-95',
      aircraftLabel: aircraftLabelOf('tu-95'),
      count: bearN,
      baseId: 'KOLA',
      windowLabel: windowStr(c.elapsedHours, 0, 165),
      status: 'airborne',
      targetSummary: 'GIUK naval targeting & maritime patrol',
    });
  }
  if (c.hostilitiesOpen) {
    const backfireN = takeAirborne('tu-22m3', 1);
    if (backfireN > 0) {
      sovietFlights.push({
        id: `ato-t${c.turn}-red-backfire`,
        side: 'soviet',
        role: 'MARITIME STRIKE',
        callsign: 'BACKFIRE 1',
        aircraftId: 'tu-22m3',
        aircraftLabel: aircraftLabelOf('tu-22m3'),
        count: backfireN,
        baseId: 'KOLA',
        windowLabel: windowStr(c.elapsedHours, 25, 130),
        status: 'airborne',
        targetSummary: 'Standoff Kh-22 probe against Western approaches',
      });
    }
    const badgerN = takeAirborne('tu-16k', 1);
    if (badgerN > 0) {
      sovietFlights.push({
        id: `ato-t${c.turn}-red-badger`,
        side: 'soviet',
        role: 'STANDOFF EW',
        callsign: 'BADGER-H 1',
        aircraftId: 'tu-16k',
        aircraftLabel: aircraftLabelOf('tu-16k'),
        count: badgerN,
        baseId: 'KOLA',
        windowLabel: windowStr(c.elapsedHours, 15, 145),
        status: 'airborne',
        targetSummary: 'Barrage radar jamming screen over East Iceland',
      });
    }
    const biarOps = c.airfields.some((a) => a.id === 'BIAR' && a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops');
    if (c.phase >= 2 || biarOps) {
      const a50N = takeAirborne('a-50', 1);
      if (a50N > 0) {
        sovietFlights.push({
          id: `ato-t${c.turn}-red-a50`,
          side: 'soviet',
          role: 'AEW',
          callsign: 'MAINSTAY 1',
          aircraftId: 'a-50',
          aircraftLabel: aircraftLabelOf('a-50'),
          count: a50N,
          baseId: 'KOLA',
          windowLabel: windowStr(c.elapsedHours, 0, 180),
          status: 'airborne',
          targetSummary: 'High-altitude look-down AEW & fighter vectoring',
        });
      }
    }
  }

  // (b) Carrier Kiev (279th OKShAP)
  if (isKievAlive(c)) {
    const yakN = takeAirborne('yak-38', kievJetsUp(c));
    if (yakN > 0) {
      sovietFlights.push({
        id: `ato-t${c.turn}-red-yak`,
        side: 'soviet',
        role: 'FLEET CAP',
        callsign: yakN > 2 ? 'FORGER 1-4' : 'FORGER 1-2',
        aircraftId: 'yak-38',
        aircraftLabel: aircraftLabelOf('yak-38'),
        count: yakN,
        baseId: 'TAKR KIEV',
        windowLabel: windowStr(c.elapsedHours, 0, 120),
        status: 'airborne',
        targetSummary: 'Close-in carrier & landing-force umbrella',
      });
    }
    const kaN = takeAirborne('ka-27', 1);
    if (kaN > 0) {
      sovietFlights.push({
        id: `ato-t${c.turn}-red-helix`,
        side: 'soviet',
        role: 'ASW / OTH',
        callsign: 'HELIX 04',
        aircraftId: 'ka-27',
        aircraftLabel: aircraftLabelOf('ka-27'),
        count: kaN,
        baseId: 'TAKR KIEV',
        windowLabel: windowStr(c.elapsedHours, 0, 150),
        status: 'airborne',
        targetSummary: 'Fleet perimeter ASW & horizon targeting relay',
      });
    }
  }

  // (c) The captured airfields: every aircraft stationed there is on alert, in the air, or parked as a target.
  const opAirheads = c.airfields.filter((a) => a.owner === 'soviet' && a.operational);
  const stationed = stationAircraft(c);
  /** Takes up to `wanted` off the open fields, the first one first; a shut runway keeps what stands there. */
  const takeStationed = (id: SovietAirTypeId, wanted: number): number => {
    let n = 0;
    for (const af of opAirheads) {
      const here = stationed.get(af.id);
      const k = Math.min(wanted - n, here?.[id] ?? 0);
      if (k > 0) { here![id] = here![id]! - k; n += k; }
    }
    if (n > 0) airborneSovietBudgets[id] = (airborneSovietBudgets[id] ?? 0) + n;
    return n;
  };
  if (c.hostilitiesOpen && opAirheads.length > 0) {
    // 1. The alert pairs come first.
    for (const { airfieldId, aircraftId: qraType } of sovietAlertPairs(c)) {
      const here = stationed.get(airfieldId)!;
      here[qraType] = here[qraType]! - 2;
      sovietFlights.push({
        id: `ato-t${c.turn}-red-qra-${airfieldId.toLowerCase()}`,
        side: 'soviet',
        role: 'QRA',
        callsign: qraType === 'mig-31' ? 'FOXTROT QRA' : qraType === 'su-27s' ? 'FLANKER QRA' : 'FULCRUM QRA',
        aircraftId: qraType,
        aircraftLabel: aircraftLabelOf(qraType),
        count: 2,
        baseId: airfieldId,
        windowLabel: windowStr(c.elapsedHours, 0, 180),
        status: 'qra-alert',
        targetSummary: `Parked on ${airfieldId} alert apron (scrambles on IADS radar track)`,
      });
    }

    // 2. Allocate airborne VTA & tactical sorties (strictly ~35-45% sortie rate)
    const anyStage = opAirheads.some((a) => a.airheadStage === 'supplying' || a.airheadStage === 'fighter-ops');
    const anyFighterOps = opAirheads.some((a) => a.airheadStage === 'fighter-ops');
    const siegeFighterOps = opAirheads.some((a) => a.id === pack.siegeBase && a.airheadStage === 'fighter-ops');

    const vtaIl = takeAirborne('il-76md', 1);
    if (vtaIl > 0) {
      sovietFlights.push({
        id: `ato-t${c.turn}-red-il76`,
        side: 'soviet',
        role: 'VTA AIRLIFT',
        callsign: 'CANDID 21',
        aircraftId: 'il-76md',
        aircraftLabel: aircraftLabelOf('il-76md'),
        count: 1,
        baseId: opAirheads[0]!.id,
        windowLabel: windowStr(c.elapsedHours, 10, 140),
        status: 'airborne',
        targetSummary: `Munitions & crew airlift into ${opAirheads[0]!.id}`,
      });
    }
    const vtaAn22 = takeAirborne('an-22', 1);
    if (vtaAn22 > 0) {
      sovietFlights.push({
        id: `ato-t${c.turn}-red-an22`,
        side: 'soviet',
        role: 'VTA AIRLIFT',
        callsign: 'ANTEI 09',
        aircraftId: 'an-22',
        aircraftLabel: aircraftLabelOf('an-22'),
        count: 1,
        baseId: opAirheads[0]!.id,
        windowLabel: windowStr(c.elapsedHours, 20, 150),
        status: 'airborne',
        targetSummary: `Heavy airhead equipment resupply into ${opAirheads[0]!.id}`,
      });
    }
    const vtaAn12 = takeAirborne('an-12', 1);
    if (vtaAn12 > 0) {
      sovietFlights.push({
        id: `ato-t${c.turn}-red-an12`,
        side: 'soviet',
        role: 'VTA AIRLIFT',
        callsign: 'CUB 04',
        aircraftId: 'an-12',
        aircraftLabel: aircraftLabelOf('an-12'),
        count: 1,
        baseId: opAirheads[0]!.id,
        windowLabel: windowStr(c.elapsedHours, 15, 130),
        status: 'airborne',
        targetSummary: 'Tactical forward shuttle',
      });
    }

    if (anyStage) {
      const su25N = takeStationed('su-25', 1);
      if (su25N > 0) {
        sovietFlights.push({
          id: `ato-t${c.turn}-red-su25`,
          side: 'soviet',
          role: 'CAS',
          callsign: 'FROGFOOT 1',
          aircraftId: 'su-25',
          aircraftLabel: aircraftLabelOf('su-25'),
          count: 1,
          baseId: opAirheads[0]!.id,
          windowLabel: windowStr(c.elapsedHours, 15, 120),
          status: 'airborne',
          targetSummary: 'Close air support over leading Route 1 column',
        });
      }
      const mi24N = takeStationed('mi-24v', 1);
      if (mi24N > 0) {
        sovietFlights.push({
          id: `ato-t${c.turn}-red-mi24`,
          side: 'soviet',
          role: 'GUNSHIP',
          callsign: 'HIND 1',
          aircraftId: 'mi-24v',
          aircraftLabel: aircraftLabelOf('mi-24v'),
          count: 1,
          baseId: opAirheads[0]!.id,
          windowLabel: windowStr(c.elapsedHours, 10, 115),
          status: 'airborne',
          targetSummary: 'Forward road-march security & CAS',
        });
      }
    }

    if (anyStage && !anyFighterOps) {
      const mig23N = takeStationed('mig-23mld', 2);
      if (mig23N > 0) {
        sovietFlights.push({
          id: `ato-t${c.turn}-red-mig23`,
          side: 'soviet',
          role: 'FERRY CAP',
          callsign: 'FLOGGER 1-2',
          aircraftId: 'mig-23mld',
          aircraftLabel: aircraftLabelOf('mig-23mld'),
          count: mig23N,
          baseId: opAirheads[0]!.id,
          windowLabel: windowStr(c.elapsedHours, 0, 140),
          status: 'airborne',
          targetSummary: 'Forward airhead CAP umbrella',
        });
      }
    } else if (anyFighterOps) {
      const mig29N = takeStationed('mig-29', 2);
      if (mig29N > 0) {
        sovietFlights.push({
          id: `ato-t${c.turn}-red-mig29`,
          side: 'soviet',
          role: 'FORWARD CAP',
          callsign: 'FULCRUM 1-2',
          aircraftId: 'mig-29',
          aircraftLabel: aircraftLabelOf('mig-29'),
          count: mig29N,
          baseId: opAirheads[0]!.id,
          windowLabel: windowStr(c.elapsedHours, 0, 150),
          status: 'airborne',
          targetSummary: 'Forward Iceland air-superiority CAP',
        });
      }
      const su27N = takeStationed('su-27s', 2);
      if (su27N > 0) {
        sovietFlights.push({
          id: `ato-t${c.turn}-red-su27`,
          side: 'soviet',
          role: 'ESCORT CAP',
          callsign: 'FLANKER 1-2',
          aircraftId: 'su-27s',
          aircraftLabel: aircraftLabelOf('su-27s'),
          count: su27N,
          baseId: opAirheads[0]!.id,
          windowLabel: windowStr(c.elapsedHours, 0, 160),
          status: 'airborne',
          targetSummary: 'Deep fighter sweep & airhead cover',
        });
      }
      const mig31N = takeStationed('mig-31', 2);
      if (mig31N > 0) {
        sovietFlights.push({
          id: `ato-t${c.turn}-red-mig31`,
          side: 'soviet',
          role: siegeFighterOps ? 'BARRIER CAP' : 'FORWARD CAP',
          callsign: 'FOXHOUND 1-2',
          aircraftId: 'mig-31',
          aircraftLabel: aircraftLabelOf('mig-31'),
          count: mig31N,
          baseId: siegeFighterOps ? pack.siegeBase : opAirheads.find((a) => a.airheadStage === 'fighter-ops')!.id,
          windowLabel: windowStr(c.elapsedHours, 0, 175),
          status: 'airborne',
          targetSummary: siegeFighterOps ? 'High-altitude Northern barrier patrol' : 'High-altitude CAP over the airhead',
        });
      }
    }
  }
  // 3. Everything else stands on the ground, also where the runway is cut: all that is stationed there, and the transports that are unloading.
  if (c.hostilitiesOpen) {
    for (const af of c.airfields) {
      if (af.owner !== 'soviet') continue;
      let n = 0;
      const park = (id: SovietAirTypeId, count: number, status: ParkedRampAircraftEntry['status']): void => {
        for (let i = 0; i < count; i++) {
          sovietRampAircraft.push({
            uid: `ramp-${af.id.toLowerCase()}-${id}-${++n}`, airfieldId: af.id, airfieldName: af.name, aircraftId: id, aircraftLabel: aircraftLabelOf(id), status,
          });
        }
      };
      for (const id of UNLOADING[af.airheadStage] ?? []) {
        if ((sovPool[id] ?? 0) <= 0) continue;
        sovPool[id] = sovPool[id]! - 1;
        park(id, 1, 'unloading');
      }
      for (const id of AIRHEAD_TYPES) park(id, stationed.get(af.id)?.[id] ?? 0, id === 'mi-24v' || id === 'su-25' ? 'rearming' : 'turnaround');
    }
  }

  return {
    turn: c.turn,
    clockWindowLabel,
    natoFlights,
    sovietFlights,
    sovietRampAircraft,
    airborneSovietBudgets,
  };
}

/** One crew of the squadron other than the player's goes for a Soviet column. */
export function flySquadronSortie(c: CampaignState, rng: Rng, events: string[], strategicImpacts: string[], doing: 'rested' | 'flew'): void {
  const diff = difficultyById(c.difficulty);
  const pack = theaterPackById(c.packId);
  const spareCrew = c.squadron.roster?.find((p) => !p.isPlayer && p.status === 'active');
  const bikfOpen = c.airfields.some((a) => a.id === pack.homeBase && a.owner === 'nato' && a.operational);
  if (bikfOpen && spareCrew && c.squadron.airframesAvailable >= 2) {
    spareCrew.sorties += 1;
    // Target exposed forward column or Soviet airfield support vehicle
    const col = c.formations.find((f) => f.faction === 'soviet' && f.kind === 'armour-column' && liveCount(f.units) > 0);
    const hitChance = Math.min(0.75, (0.32 + c.natoAirSuperiorityPct * 0.003) * diff.alliedSkill);
    if (col && rng.chance(hitChance)) {
      const victims = col.units.filter((u) => !u.destroyed);
      const kills = Math.min(victims.length, rng.chance(0.4) ? 2 : 1);
      for (let i = 0; i < kills; i++) victims[i]!.destroyed = true;
      spareCrew.groundKills += kills;
      c.score.vehiclesDestroyed += kills;
      if (c.ordnanceDepot) c.ordnanceDepot.bl755 = Math.max(0, c.ordnanceDepot.bl755 - 4);
      events.push(`ATO SORTIE (${spareCrew.callsign} · ${spareCrew.rank} ${spareCrew.name}): Struck ${col.name} while you ${doing}, knocking out ${kills}× vehicle${kills > 1 ? 's' : ''}.`);
      strategicImpacts.push(`Off-screen squadron sortie (${spareCrew.callsign}) degraded ${col.name} (-${kills} units).`);
    } else {
      events.push(`ATO SORTIE (${spareCrew.callsign} · ${spareCrew.rank} ${spareCrew.name}): Flew armed recce over East Iceland; weather/SAM screen prevented clean release.`);
    }
  }
}

/**
 * Simulate off-screen NATO ATO sorties (VULCAN 3-6 squadron wingmen + QRA/CAP) during a 3h rest/stand-down cycle.
 * Keeps the campaign world visibly active while the player sleeps!
 */
export function resolveOffscreenAtoTurn(
  c: CampaignState,
  ato: TheaterAtoPlan,
  rng: Rng,
  events: string[],
  strategicImpacts: string[],
): void {
  if (!c.hostilitiesOpen || c.status !== 'active') return;
  const diff = difficultyById(c.difficulty);

  // 1. Other RAF 617 Sqn crews fly an ATO interdiction slot while the player rests
  flySquadronSortie(c, rng, events, strategicImpacts, 'rested');

  // 2. Live ATO QRA / CAP intercept vs. airborne Soviet probes
  const qraOrCap = ato.natoFlights.find((f) => f.role === 'QRA' || f.role === 'CAP');
  const redProbe = ato.sovietFlights.find((f) => f.status === 'airborne' && (f.aircraftId === 'tu-95' || f.aircraftId === 'mig-23mld' || f.aircraftId === 'yak-38'));
  if (qraOrCap && redProbe && (c.sovietAir[redProbe.aircraftId as SovietAirTypeId]?.available ?? 0) > 0) {
    if (rng.chance(0.32 * diff.alliedSkill)) {
      const entry = c.sovietAir[redProbe.aircraftId as SovietAirTypeId];
      if (entry && entry.available > 0) {
        entry.available -= 1;
        entry.lost += 1;
        c.score.airKills += 1;
        events.push(`ATO INTERCEPT (${qraOrCap.callsign}): Vector from MAGIC 01 intercepted and splashed 1× ${redProbe.aircraftLabel} (${entry.available} remaining).`);
      }
    }
  }
}
