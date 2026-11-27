import type { GroundTarget, GroundTargetType } from '../sim';
import { Rng, routeAdvanceBearing } from '../sim';
import { difficultyById, type DifficultyId } from './theater';

// Operation Northern Watch (May 1986) — Strike Fighters 2–style Dynamic Iceland Invasion Campaign Engine (pure TypeScript).
//
// Campaign Arc:
//   1. Day 1 · 200 NM Offshore (Weapons Hold): Soviet Northern Fleet steams ~200 NM east of Iceland with
//      questionable intentions (SUMMEREX-86 exercise or invasion?). Initial TSR-2 overflight recon
//      (~435 NM from Keflavík — beyond unrefueled F-4J Phantom II internal fuel!).
//   2. 12 NM Territorial Waters Breach + Egilsstaðir (BIEG) Taken → SCENARIO TURNS "HOT":
//      The fleet ignores warnings, does NOT turn around at 12 NM, enters Icelandic waters, and Soviet VDV
//      seize Egilsstaðir (BIEG). What-if 1986 TSR-2s scramble at high-tempo surge cadence (3h turns) and
//      immediately begin Anti-Ship strikes, OCA, SEAD & Ground Attack.
//   3. Anchored Naval Air Cover & Carrier Air Support:
//      Anchored KUG/escort warships inside the 12 NM zone form a stationary SAM umbrella over the landing beaches,
//      while Soviet carrier Kiev operates seaward providing Yak-38M Forger air support & Ka-27 radar coverage.
//   4. Zero Initial NATO Ground Forces + Advance Toward Reykjavík (BIRK):
//      Landing craft (Alligator, Ropucha, Aist hovercraft, Ondatra LCMs, Ro-Ro) offload Naval Infantry troops
//      and vehicles pushing west along Route 1 toward capturing Reykjavík (BIRK). At the start NATO has ZERO
//      ground forces — high-tempo TSR-2 sorties are the sole force halting the advance.
//   5. Campaign Game Clock & Plausible Timed Milestones:
//      Continuous Zulu clock (14 MAY 1986 06:00Z+) drives plausible runway repairs (~9-15h), staged Soviet
//      airhead fighter deployment (seized -> supplying -> fighter-ops), 6h amphibious offload waves,
//      12h UK airframe replacements, and late T+48h emergency NATO Marine airlift relief.
//   6. Victory or Fall of Reykjavík (Final Evacuation West to Greenland):
//      Ends in NATO Victory when landing ships & ground spearheads are shattered, or Defeat if Reykjavík
//      falls — triggering the final playable Evacuation sortie (take off from Keflavík and turn West out to sea).

export const CAMPAIGN_STORAGE_KEY = 'sf2.campaign.v4';
export const EAST_COAST_X_M = 435_200;
export const TERRITORIAL_12NM_M = 12 * 1852; // 22,224 m Icelandic territorial waters limit
export const ENVELOPE_200NM_X_M = EAST_COAST_X_M + 200 * 1852; // 805,600 m

export type MissionKind = 'RECON' | 'ANTI-SHIP' | 'AIRFIELD-STRIKE' | 'SEAD' | 'GROUND-ATTACK' | 'EVACUATION';
export type FactionOwner = 'nato' | 'contested' | 'soviet';
export type AirheadStage = 'none' | 'seized' | 'supplying' | 'fighter-ops' | 'cratered';

export type SovietAirTypeId =
  | 'yak-38'
  | 'ka-27'
  | 'tu-95'
  | 'tu-22m3'
  | 'tu-16k'
  | 'il-76md'
  | 'an-22'
  | 'an-12'
  | 'su-25'
  | 'mi-24v'
  | 'mig-23mld'
  | 'mig-29'
  | 'su-27s'
  | 'mig-31';

export interface SovietAirWingEntry {
  id: SovietAirTypeId;
  label: string;
  group: 'kiev' | 'kola' | 'vta' | 'airhead';
  /** Current base or ship (e.g., "TAKR Kiev (279th OKShAP)", "Olenya / Kola", "BIEG / BIHN Airhead"). */
  base: string;
  /** Peak airframes committed to the Iceland operation so far. */
  committed: number;
  /** Currently serviceable airframes remaining. */
  available: number;
  /** Airframes permanently destroyed (shot down, lost with Kiev, or caught on cratered ramps). */
  lost: number;
}

export type SovietAirInventory = Record<SovietAirTypeId, SovietAirWingEntry>;

export interface PersistentUnit {
  uid: string;
  typeId: string;
  /** Real 1986 hull or unit name (e.g. "Kirov", "Marshal Ustinov", "Murmansk"). */
  hullName?: string;
  dx: number;
  dy: number;
  headingDeg: number;
  destroyed: boolean;
  /** Accumulated hull damage (0..1) persisted across turns so follow-up sorties can finish crippled ships. */
  damage?: number;
  /** True when a hit warship is on fire (billowing smoke & flames in 3D, radars offline). */
  burning?: boolean;
  /** True when a hit capital ship has broken off combat and is steaming NE away from Iceland toward Kola. */
  withdrawing?: boolean;
  /** Campaign turns remaining until this burning withdrawing hull clears the Iceland theater toward Murmansk. */
  withdrawTurnsLeft?: number;
  /** Detached world map coordinates (m) while steaming away from its parent task force. */
  worldX?: number;
  worldY?: number;
}

export interface NavalTaskForce {
  id: string;
  name: string;
  role: 'amphibious' | 'kug' | 'carrier';
  x: number;
  y: number;
  destX: number;
  destY: number;
  spotted: boolean;
  /** True once the task force has anchored inside Icelandic waters (provides stationary air cover / beachhead offload; suppresses moving wake). */
  anchored: boolean;
  /** True once initial amphibious landing wave has come ashore. */
  landed: boolean;
  /** Number of amphibious offload waves delivered so far. */
  offloadWaves: number;
  /** Campaign clock hour when the next amphibious offload wave arrives (null if not offloading or all LSTs sunk). */
  nextOffloadHour: number | null;
  ships: PersistentUnit[];
}

export interface GroundFront {
  id: 'north' | 'south';
  name: string;
  /** 0 = East/SE landing zone (Reyðarfjörður / Hornafjörður), 100 = Reykjavík City (BIRK — CITY CAPTURED!). */
  progressPct: number;
  route: Array<{ name: string; x: number; y: number }>;
  /** NATO ground blocking strength (0 = NONE at campaign start — pure TSR-2 air defense!). */
  natoStrength: number;
  active: boolean;
}

export interface GroundFormation {
  id: string;
  name: string;
  faction: 'soviet' | 'nato';
  kind: 'sam-battery' | 'armour-column' | 'airfield' | 'logistics';
  frontId: 'north' | 'south';
  airfieldId?: string;
  x: number;
  y: number;
  units: PersistentUnit[];
}

export interface AirfieldStatus {
  id: string;
  name: string;
  x: number;
  y: number;
  owner: FactionOwner;
  /** True when the runway & fuel facilities can support Soviet VTA supply or fighter operations. */
  operational: boolean;
  /** Staged Soviet logistics progression: seized (VTA airlift) -> supplying (Su-25/Mi-24V/MiG-23MLD) -> fighter-ops (Su-27S/MiG-29/MiG-31) -> cratered. */
  airheadStage: AirheadStage;
  /** Campaign clock hour when an operational Soviet airhead advances to its next staging tier. */
  stageNextHour: number | null;
  /** Campaign clock hour when Soviet engineers finish patching a cratered runway back to supplying. */
  repairCompleteHour: number | null;
}

export interface SquadronState {
  name: string;
  homeBase: string;
  airframesAvailable: number;
  airframesMax: number;
  airframesLost: number;
  nextReplacementHour: number;
  sortieTempo: 'routine' | 'surge';
}

export interface GeneratedMission {
  id: string;
  turn: number;
  kind: MissionKind;
  title: string;
  summary: string;
  briefing: string;
  aircraft: 'tsr2';
  recommendedLoadout: string;
  homeAirfield: string;
  weather: string;
  timeOfDay: string;
  targetX: number;
  targetY: number;
  targetName: string;
  ipX: number;
  ipY: number;
  transitAltFt: number;
  focusId: string;
  /** True on the final one-way Evacuation sortie westbound to Greenland. */
  oneWay?: boolean;
}

export interface SortieReport {
  missionId: string;
  kind: MissionKind;
  destroyedUids: string[];
  /** Surviving ships/units that took significant damage during the sortie (e.g. capital ships hit & set on fire). */
  damagedUnits?: Array<{ uid: string; damage: number; burning?: boolean }>;
  reconConfirmed: boolean;
  playerCrashed: boolean;
  /** ICAO id of the NATO airfield where the player recovered, or null if ended in-flight/crashed. */
  landedAtAirfield: string | null;
  /** Non-null if the player accidentally landed at a Soviet-captured airfield (airframe captured!). */
  capturedAtAirfield?: string | null;
  /** True when the player completed the final Greenland Evacuation sortie (takeoff + westbound feet-wet). */
  evacuationCompleted?: boolean;
  airKills: number;
  /** Exact Soviet aircraft type IDs shot down during the sortie (player, wingman, OR RAF Lightning escorts!) for permanent OOB accounting. */
  destroyedAirIds?: string[];
  /** Friendly NATO escort aircraft lost during the sortie (e.g. ['lightning-f6']). */
  destroyedBlueAirIds?: string[];
  /** Munitions expended during the sortie by weapon ID (e.g. { 'sea-eagle': 4, 'aim-9l': 1 }) for Keflavík Ordnance Depot tracking. */
  expendedWeapons?: Record<string, number>;
}

export interface OrdnanceDepot {
  seaEagle: number;
  alarm: number;
  paveway: number;
  maverick: number;
  bl755: number;
  mc1000: number;
  skyflash: number;
  aim9l: number;
  redTop: number;
}

export function createInitialOrdnanceDepot(): OrdnanceDepot {
  return {
    seaEagle: 24,
    alarm: 24,
    paveway: 24,
    maverick: 28,
    bl755: 48,
    mc1000: 64,
    skyflash: 24,
    aim9l: 36,
    redTop: 18,
  };
}

export interface TurnDebrief {
  turnCompleted: number;
  day: number;
  clockLabel: string;
  missionTitle: string;
  outcome: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  playerSummary: string;
  narrativeDispatch: string;
  luckEvent: string | null;
  destroyedCount: number;
  theaterEvents: string[];
  /** Explicit strategic consequences of the player's kills/actions on Soviet forces & NATO's ability to fight back. */
  strategicImpacts?: string[];
}

export interface CampaignState {
  version: 4;
  seed: number;
  difficulty: DifficultyId;
  turn: number;
  day: number;
  /** Continuous campaign clock in hours since 14 MAY 1986 06:00Z. */
  elapsedHours: number;
  phase: 1 | 2 | 3 | 4;
  /** False on Turn 1 peacetime 200 NM shadowing; flips true once the fleet crosses 12 NM & Soviets seize Egilsstaðir (BIEG)! */
  hostilitiesOpen: boolean;
  /** True once the Soviet Northern Fleet ignores the 12 NM territorial waters limit and enters Icelandic waters. */
  territorialWatersBreached: boolean;
  timeOfDay: 'dawn' | 'morning' | 'afternoon' | 'dusk';
  weather: string;
  status: 'active' | 'victory' | 'defeat';
  statusReason?: string;
  /** True once the player has flown the final Greenland Evacuation departure after Reykjavík's fall. */
  evacuationFlown?: boolean;
  consecutiveFailures: number;
  lastLuckNote: string | null;
  /** Late-campaign NATO emergency Marine airlift arrival flag (starts at 0 ground forces!). */
  natoReliefArrived: boolean;
  /** Campaign clock hour when NATO emergency Marine airlift arrives (baseline T+48h; shortened by smashing Soviet air/SAM threats, delayed by losses!). */
  natoReliefEtaHour: number;
  /** Live NATO Air Superiority index (0..100%) driven by surviving Soviet SAM ships, Kiev, land SAMs & operational Soviet fighter airheads. */
  natoAirSuperiorityPct: number;
  /** Persistent Soviet Air Force & Naval Aviation Order of Battle (tracks exact committed, live & lost airframes). */
  sovietAir: SovietAirInventory;
  /** Keflavík NAS Ordnance Supply Depot (deducted per sortie, restocked every 12h by transatlantic MAC/RAF airlift). */
  ordnanceDepot?: OrdnanceDepot;
  squadron: SquadronState;
  airfields: AirfieldStatus[];
  taskForces: NavalTaskForce[];
  fronts: GroundFront[];
  formations: GroundFormation[];
  score: {
    sortiesFlown: number;
    shipsSunk: number;
    samsDestroyed: number;
    airfieldsDisabled: number;
    vehiclesDestroyed: number;
    reconMissions: number;
    airKills: number;
  };
  history: string[];
  lastDebrief: TurnDebrief | null;
}

export interface CampaignClockInfo {
  day: number;
  dateLabel: string;
  zuluTime: string;
  timeOfDay: CampaignState['timeOfDay'];
  full: string;
}

/** Convert continuous `elapsedHours` (from 14 MAY 1986 06:00Z) into date, Zulu clock, day, and Icelandic May lighting. */
export function formatCampaignClock(elapsedHours: number): CampaignClockInfo {
  const hTotal = Math.max(0, Math.round(elapsedHours));
  const startHour = 6; // 06:00Z on 14 May 1986
  const absHours = startHour + hTotal;
  const dayOffset = Math.floor(absHours / 24);
  const hourOfDay = absHours % 24;
  const day = dayOffset + 1;
  const calDay = 14 + dayOffset;
  const dateLabel = `${calDay} MAY 1986`;
  const zuluTime = `${String(hourOfDay).padStart(2, '0')}:00Z`;
  // Authentic May high-latitude Icelandic light (very long days, brief twilight midnight)
  const timeOfDay: CampaignState['timeOfDay'] =
    hourOfDay >= 4 && hourOfDay < 8 ? 'dawn'
      : hourOfDay >= 8 && hourOfDay < 14 ? 'morning'
        : hourOfDay >= 14 && hourOfDay < 20 ? 'afternoon'
          : 'dusk';
  return {
    day,
    dateLabel,
    zuluTime,
    timeOfDay,
    full: `${dateLabel} · ${zuluTime} (T+${hTotal}h)`,
  };
}

const ICELAND_WEATHER_WEIGHTS: ReadonlyArray<{ id: string; weight: number }> = [
  { id: 'clear', weight: 12 },
  { id: 'fair', weight: 24 },
  { id: 'showers', weight: 24 },
  { id: 'overcast', weight: 18 },
  { id: 'rain', weight: 14 },
  { id: 'storm', weight: 8 },
];

/** Roll realistic random May North Atlantic / Icelandic weather from the campaign RNG. */
export function rollIcelandWeather(rng: Rng): string {
  const total = ICELAND_WEATHER_WEIGHTS.reduce((s, w) => s + w.weight, 0);
  let r = rng.next() * total;
  for (const w of ICELAND_WEATHER_WEIGHTS) {
    r -= w.weight;
    if (r <= 0) return w.id;
  }
  return 'showers';
}

export const LANDING_SHIP_IDS = new Set(['ship-alligator', 'ship-ropucha', 'ship-aist', 'ship-ondatra']);

// Both Soviet invasion corridors converge on capturing REYKJAVÍK (BIRK, 100% = DEFEAT)!
export const NORTH_ROUTE: Array<{ name: string; x: number; y: number }> = [
  { name: 'Egilsstaðir Airhead (BIEG)', x: 381_899, y: 169_465 },
  { name: 'Mývatn Highlands', x: 285_000, y: 192_000 },
  { name: 'Akureyri (BIAR)', x: 208_464, y: 193_814 },
  { name: 'Blönduós Pass', x: 110_000, y: 185_000 },
  { name: 'Borgarnes Approach', x: 52_000, y: 68_000 },
  { name: 'Mosfellsbær Outskirts', x: 40_000, y: 20_000 },
  { name: 'Reykjavík City (BIRK)', x: 32_536, y: 16_257 },
];

export const SOUTH_ROUTE: Array<{ name: string; x: number; y: number }> = [
  { name: 'Hornafjörður / Höfn Beachhead (BIHN)', x: 356_404, y: 55_334 },
  { name: 'Jökulsárlón Coastal Narrows', x: 313_369, y: 22_880 },
  { name: 'Skeiðarársandur Flats', x: 278_000, y: 3_000 },
  { name: 'Kirkjubæjarklaustur', x: 255_000, y: 6_000 },
  { name: 'Vík í Mýrdal / Mýrdalssandur', x: 208_000, y: -42_000 },
  { name: 'Hella / Rangá Crossing', x: 108_008, y: -16_746 },
  { name: 'Selfoss / Ölfusá Bridge', x: 78_448, y: -5_771 },
  { name: 'Hellisheiði Mountain Pass', x: 58_798, y: 4_114 },
  { name: 'Reykjavík City (BIRK)', x: 32_536, y: 16_257 },
];

/** Interpolate (x, y) along a ground front's route for progressPct in 0..100. */
export function frontPosition(f: GroundFront): { x: number; y: number; sectorName: string } {
  const n = f.route.length - 1;
  const scaled = (Math.max(0, Math.min(100, f.progressPct)) / 100) * n;
  const i = Math.min(n - 1, Math.floor(scaled));
  const t = scaled - i;
  const a = f.route[i]!;
  const b = f.route[i + 1]!;
  return {
    x: Math.round(a.x + (b.x - a.x) * t),
    y: Math.round(a.y + (b.y - a.y) * t),
    sectorName: t < 0.5 ? a.name : b.name,
  };
}

/** Distance in km from a front's spearhead to Reykjavík City (BIRK). */
export function frontDistanceToReykjavikKm(f: GroundFront): number {
  const p = frontPosition(f);
  return Math.round(Math.hypot(p.x - 32_536, p.y - 16_257) / 1000);
}

/** True if Soviet aviation cruiser Kiev is still combat-effective (afloat and NOT burning/withdrawing). */
export function isKievAlive(c: CampaignState): boolean {
  return c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed && !s.withdrawing && !s.burning));
}

/** Any operational Soviet-held airfield (supports VTA Il-76MD/An-22 supply flights when seized, plus tactical air at supplying/fighter-ops). */
export function activeSovietAirhead(c: CampaignState): AirfieldStatus | null {
  return c.airfields.find((a) => a.owner === 'soviet' && a.operational) ?? null;
}

/** Soviet airhead actively launching staged tactical fighters/CAS (only after supplying/fighter-ops clock milestones!). */
export function activeSovietFighterAirhead(c: CampaignState): AirfieldStatus | null {
  return (
    c.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops')
    ?? c.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'supplying')
    ?? null
  );
}

/** All currently NATO-controlled airfields safe for emergency diversion & recovery. */
export function friendlyNatoAirfields(c: CampaignState): AirfieldStatus[] {
  return c.airfields.filter((a) => a.owner === 'nato');
}

/** Construct initial Day 1 1986 Soviet Air & Naval Aviation inventory (carrier, Kola, VTA, plus 0 forward-staged until airheads stage). */
export function createInitialSovietAirInventory(): SovietAirInventory {
  const mk = (
    id: SovietAirTypeId,
    label: string,
    group: SovietAirWingEntry['group'],
    base: string,
    initial: number,
  ): SovietAirWingEntry => ({
    id, label, group, base, committed: initial, available: initial, lost: 0,
  });
  return {
    'yak-38': mk('yak-38', 'Yak-38M Forger-A', 'kiev', 'TAKR Kiev (279th OKShAP)', 12),
    'ka-27': mk('ka-27', 'Ka-27PL/RLD Helix', 'kiev', 'TAKR Kiev (830th OKPLVP)', 14),
    'tu-95': mk('tu-95', 'Tu-95RTs Bear-D', 'kola', 'Fedotovo / Kola AV-MF', 4),
    'tu-22m3': mk('tu-22m3', 'Tu-22M3 Backfire-C', 'kola', 'Olenya / 57th MRAD', 8),
    'tu-16k': mk('tu-16k', 'Tu-16K/P Badger-H', 'kola', 'Severomorsk-1 / 987th MRAP', 4),
    'il-76md': mk('il-76md', 'Il-76MD Candid', 'vta', 'Pskov / 334th VTAP', 6),
    'an-22': mk('an-22', 'An-22 Antei', 'vta', 'Migalovo / 8th VTAP', 3),
    'an-12': mk('an-12', 'An-12BP Cub', 'vta', 'Kola Tactical VTA', 6),
    'su-25': mk('su-25', 'Su-25 Frogfoot', 'airhead', 'Forward Iceland Airhead', 0),
    'mi-24v': mk('mi-24v', 'Mi-24V Hind-E', 'airhead', 'Forward Iceland Airhead', 0),
    'mig-23mld': mk('mig-23mld', 'MiG-23MLD Flogger-K', 'airhead', 'Forward Iceland Airhead', 0),
    'mig-29': mk('mig-29', 'MiG-29 Fulcrum-A', 'airhead', 'Forward Iceland Airhead', 0),
    'su-27s': mk('su-27s', 'Su-27S Flanker-B', 'airhead', 'Forward Iceland Airhead', 0),
    'mig-31': mk('mig-31', 'MiG-31 Foxhound', 'airhead', 'Akureyri (BIAR) Airhead', 0),
  };
}

/** Ensure any loaded/legacy CampaignState has valid persistent Soviet air accounting and NATO readiness fields. */
export function ensureCampaignAccounting(c: CampaignState): CampaignState {
  if (!c.sovietAir) {
    c.sovietAir = createInitialSovietAirInventory();
    if (!isKievAlive(c)) {
      c.sovietAir['yak-38'].lost += c.sovietAir['yak-38'].available;
      c.sovietAir['yak-38'].available = 0;
      c.sovietAir['yak-38'].base = 'TAKR Kiev (SUNK)';
      c.sovietAir['ka-27'].lost += c.sovietAir['ka-27'].available;
      c.sovietAir['ka-27'].available = 0;
      c.sovietAir['ka-27'].base = 'TAKR Kiev (SUNK)';
    }
    for (const af of c.airfields) {
      if (af.owner === 'soviet' && af.operational) {
        if (af.airheadStage === 'supplying') stageAirheadAircraft(c, af.id, 'supplying');
        else if (af.airheadStage === 'fighter-ops') {
          stageAirheadAircraft(c, af.id, 'supplying');
          stageAirheadAircraft(c, af.id, 'fighter-ops');
        }
      }
    }
  }
  if (!c.ordnanceDepot) {
    c.ordnanceDepot = createInitialOrdnanceDepot();
  }
  if (typeof c.natoReliefEtaHour !== 'number' || !Number.isFinite(c.natoReliefEtaHour)) {
    c.natoReliefEtaHour = 48;
  }
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  return c;
}

/** Flat map of live Soviet airframe counts by aircraft type id (passed to aiTraffic.ts). */
export function sovietAirLiveCounts(c: CampaignState): Record<string, number> {
  ensureCampaignAccounting(c);
  const out: Record<string, number> = {};
  for (const [id, entry] of Object.entries(c.sovietAir)) {
    out[id] = entry.available;
  }
  return out;
}

/** Compute live NATO Air Superiority (0..100%) from surviving Soviet air/SAM threats across sea & land. */
export function computeNatoAirSuperiorityPct(c: CampaignState): number {
  let threat = 0;
  // Carrier Kiev embarked air threat
  if (isKievAlive(c) && (c.sovietAir?.['yak-38']?.available ?? 1) > 0) threat += 18;
  // Anchored KUG naval SAM umbrella (Kirov S-300F, Marshal Ustinov SA-N-6, Sovremenny/Kashin escorts)
  const kug = c.taskForces.find((tf) => tf.id === 'tf-kug');
  if (kug) {
    for (const s of kug.ships) {
      if (s.destroyed || s.burning || s.withdrawing) continue;
      if (s.typeId === 'ship-kirov') threat += 14;
      else if (s.typeId === 'ship-slava') threat += 10;
      else threat += 2;
    }
  }
  // Land SAM batteries (scaled per surviving radar/TELAR)
  for (const fm of c.formations) {
    if (fm.faction === 'soviet' && fm.kind === 'sam-battery') {
      const liveSams = liveCount(fm.units);
      threat += Math.min(7, liveSams * 1.2);
    }
  }
  // Operational Soviet airheads staging tactical fighters
  for (const af of c.airfields) {
    if (af.owner !== 'soviet' || !af.operational) continue;
    if (af.airheadStage === 'fighter-ops') threat += af.id === 'BIAR' ? 20 : 16;
    else if (af.airheadStage === 'supplying') threat += 8;
    else if (af.airheadStage === 'seized') threat += 3;
  }
  // Surviving Kola Backfires
  const backfires = c.sovietAir?.['tu-22m3']?.available ?? 4;
  threat += Math.min(5, Math.ceil(backfires * 0.6));
  // Friendly Keflavík squadron readiness factor
  const sqRatio = c.squadron ? c.squadron.airframesAvailable / Math.max(1, c.squadron.airframesMax) : 1;
  const sqPenalty = Math.round((1 - sqRatio) * 14);
  return Math.max(10, Math.min(98, Math.round(96 - threat - sqPenalty)));
}

/** Add forward-ferried Soviet tactical aircraft to the persistent inventory when an airhead stages up. */
function stageAirheadAircraft(c: CampaignState, airfieldId: string, tier: 'supplying' | 'fighter-ops'): void {
  if (!c.sovietAir) return;
  const vtaLive = c.sovietAir['il-76md'].available + c.sovietAir['an-22'].available + c.sovietAir['an-12'].available;
  const vtaScale = vtaLive >= 8 ? 1 : vtaLive >= 4 ? 0.75 : 0.5;
  const add = (id: SovietAirTypeId, n: number) => {
    const qty = Math.max(1, Math.round(n * vtaScale));
    const e = c.sovietAir[id];
    e.committed += qty;
    e.available += qty;
    e.base = `${airfieldId} Soviet Airhead`;
  };
  if (tier === 'supplying') {
    add('su-25', 4);
    add('mi-24v', 4);
    add('mig-23mld', 4);
  } else {
    add('mig-29', 6);
    add('su-27s', 4);
    if (airfieldId === 'BIAR') add('mig-31', 4);
  }
}

/** Permanently deduct shot-down or ground-destroyed Soviet aircraft from the campaign OOB. */
function deductSovietAircraft(c: CampaignState, id: string, count = 1): number {
  if (!c.sovietAir) return 0;
  const entry = c.sovietAir[id as SovietAirTypeId];
  if (!entry || entry.available <= 0) return 0;
  const actual = Math.min(entry.available, count);
  entry.available -= actual;
  entry.lost += actual;
  return actual;
}

/** Summarize upcoming clock-driven theater milestones for the Command Screen and Briefing Room. */
export function upcomingMilestones(c: CampaignState): string[] {
  ensureCampaignAccounting(c);
  const out: string[] = [];
  if (!c.hostilitiesOpen) {
    out.push('Soviet Northern Fleet steaming west at 200 NM — approaching 12 NM territorial waters limit in ~12h.');
    return out;
  }
  for (const af of c.airfields) {
    if (af.owner !== 'soviet') continue;
    if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null) {
      const rem = Math.max(1, af.repairCompleteHour - c.elapsedHours);
      out.push(`${af.id} runway cratered — Soviet engineer repair est. in ~${rem}h.`);
    } else if (af.airheadStage === 'seized' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} VTA supply staging — Su-25 / MiG-23MLD arrival est. in ~${rem}h (crater strip to block!).`);
    } else if (af.airheadStage === 'supplying' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} fighter ferry staging — Su-27S / MiG-29 full CAP est. in ~${rem}h!`);
    }
  }
  const deso = c.taskForces.find((t) => t.id === 'tf-deso');
  if (deso && deso.nextOffloadHour !== null) {
    const lstLeft = deso.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
    if (lstLeft > 0) {
      const rem = Math.max(1, deso.nextOffloadHour - c.elapsedHours);
      out.push(`Soviet 37th LSD (${lstLeft} landing vessels) — next beach offload wave in ~${rem}h.`);
    }
  }
  if (!c.natoReliefArrived && c.status === 'active') {
    const rem = Math.max(3, Math.round(c.natoReliefEtaHour - c.elapsedHours));
    const delta = c.natoReliefEtaHour - 48;
    const deltaNote = delta < 0 ? ` (${Math.abs(delta)}h AHEAD of schedule thanks to your strikes!)` : delta > 0 ? ` (+${delta}h DELAYED by enemy air/SAM threat)` : '';
    out.push(`NATO Ground Forces: NONE (Air Power Only) — Marine airlift ETA ~${rem}h (T+${c.natoReliefEtaHour}h)${deltaNote}.`);
  }
  if (c.squadron.airframesAvailable < c.squadron.airframesMax) {
    const rem = Math.max(1, c.squadron.nextReplacementHour - c.elapsedHours);
    out.push(`RAF UK Ferry Replacement (+1 TSR-2) ETA ~${rem}h.`);
  }
  return out;
}

/** Create a fresh Day 1 Turn 1 Operation Northern Watch campaign (200 NM offshore peacetime shadowing). */
export function newCampaign(difficulty: DifficultyId = 'normal', seed = 1986): CampaignState {
  const startRng = new Rng(((seed ^ 0x517cc1b7) >>> 0) || 1);
  const clk = formatCampaignClock(0);
  return {
    version: 4,
    seed,
    difficulty,
    turn: 1,
    day: clk.day,
    elapsedHours: 0,
    phase: 1,
    hostilitiesOpen: false,
    territorialWatersBreached: false,
    timeOfDay: clk.timeOfDay,
    weather: rollIcelandWeather(startRng),
    status: 'active',
    evacuationFlown: false,
    consecutiveFailures: 0,
    lastLuckNote: null,
    natoReliefArrived: false,
    natoReliefEtaHour: 48,
    natoAirSuperiorityPct: 42,
    sovietAir: createInitialSovietAirInventory(),
    ordnanceDepot: createInitialOrdnanceDepot(),
    squadron: {
      name: 'RAF No. 617 Sqn Detachment (NAS Keflavík)',
      homeBase: 'BIKF',
      airframesAvailable: 14,
      airframesMax: 16,
      airframesLost: 0,
      nextReplacementHour: 12,
      sortieTempo: 'routine',
    },
    airfields: [
      { id: 'BIKF', name: 'Keflavík (Main NATO Base)', x: -886, y: 1, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null },
      { id: 'BIRK', name: 'Reykjavík (Capital)', x: 32_536, y: 16_257, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null },
      { id: 'BIAR', name: 'Akureyri (North Iceland)', x: 208_464, y: 193_814, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null },
      { id: 'BIIS', name: 'Ísafjörður (Westfjords)', x: -24_000, y: 230_000, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null },
      { id: 'BIEG', name: 'Egilsstaðir (East Iceland)', x: 381_899, y: 169_465, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null },
      { id: 'BIHN', name: 'Hornafjörður / Höfn (SE Coast)', x: 356_404, y: 55_334, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null },
    ],
    taskForces: [
      {
        id: 'tf-deso',
        name: '37th Landing Ship Div. (DESO) & OKP Fire Support',
        role: 'amphibious',
        x: 788_000, // ~190 NM east of Iceland's East Coast (~434 NM from Keflavík!)
        y: 154_000,
        destX: 366_000, // 6-9 NM off Hornafjörður / Höfn landing beach (0.0 m sea)
        destY: 42_000,
        spotted: false,
        anchored: false,
        landed: false,
        offloadWaves: 0,
        nextOffloadHour: null,
        ships: [
          { uid: 'deso-tortsev', typeId: 'ship-alligator', hullName: 'Aleksandr Tortsev', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'deso-ilyichev', typeId: 'ship-alligator', hullName: 'Petr Ilyichev', dx: 700, dy: 620, headingDeg: 270, destroyed: false },
          { uid: 'deso-gornyak', typeId: 'ship-ropucha', hullName: 'Olenegorskiy Gornyak', dx: 700, dy: -620, headingDeg: 270, destroyed: false },
          { uid: 'deso-pobedonosets', typeId: 'ship-ropucha', hullName: 'Georgiy Pobedonosets', dx: 1550, dy: 420, headingDeg: 270, destroyed: false },
          { uid: 'deso-bdk45', typeId: 'ship-ropucha', hullName: 'BDK-45', dx: 1550, dy: -420, headingDeg: 270, destroyed: false },
          { uid: 'deso-aist-1', typeId: 'ship-aist', hullName: 'MDK-88 (Aist LCAC)', dx: -520, dy: 480, headingDeg: 270, destroyed: false },
          { uid: 'deso-aist-2', typeId: 'ship-aist', hullName: 'MDK-113 (Aist LCAC)', dx: -520, dy: -480, headingDeg: 270, destroyed: false },
          { uid: 'deso-ondatra-1', typeId: 'ship-ondatra', hullName: 'D-464 (Ondatra LCM)', dx: 350, dy: 960, headingDeg: 270, destroyed: false },
          { uid: 'deso-ondatra-2', typeId: 'ship-ondatra', hullName: 'D-465 (Ondatra LCM)', dx: 350, dy: -960, headingDeg: 270, destroyed: false },
          { uid: 'deso-roro', typeId: 'ship-roro', hullName: 'Inzhener Machulskiy (MMP Ro-Ro)', dx: 2350, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'deso-chilikin', typeId: 'ship-chilikin', hullName: 'Genrikh Gasanov (Fleet Oiler)', dx: 2900, dy: -750, headingDeg: 270, destroyed: false },
          { uid: 'okp-murmansk', typeId: 'ship-sverdlov', hullName: 'Murmansk (OKP Gun Cruiser)', dx: -1350, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'deso-krivak-1', typeId: 'ship-krivak', hullName: 'Bditelny', dx: -1100, dy: 1050, headingDeg: 270, destroyed: false },
          { uid: 'deso-krivak-2', typeId: 'ship-krivak', hullName: 'Doblestny', dx: -1100, dy: -1050, headingDeg: 270, destroyed: false },
        ],
      },
      {
        id: 'tf-kug',
        name: '43rd Missile Ship Div. (KUG Air-Cover Screen)',
        role: 'kug',
        x: 774_000, // ~183 NM east
        y: 112_000,
        destX: 374_000, // Anchored ~10 NM off Höfn inside 12 NM territorial waters providing SAM air cover!
        destY: 32_000,
        spotted: false,
        anchored: false,
        landed: false,
        offloadWaves: 0,
        nextOffloadHour: null,
        ships: [
          { uid: 'kug-kirov', typeId: 'ship-kirov', hullName: 'Kirov', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'kug-ustinov', typeId: 'ship-slava', hullName: 'Marshal Ustinov', dx: 1200, dy: -950, headingDeg: 270, destroyed: false },
          { uid: 'kug-sovremenny', typeId: 'ship-sovremenny', hullName: 'Sovremenny', dx: -1400, dy: 800, headingDeg: 270, destroyed: false },
          { uid: 'kug-otchayanny', typeId: 'ship-sovremenny', hullName: 'Otchayanny', dx: -1400, dy: -800, headingDeg: 270, destroyed: false },
          { uid: 'kug-kashin', typeId: 'ship-kashin', hullName: 'Soobrazitelny (Radar Picket)', dx: -3600, dy: 0, headingDeg: 270, destroyed: false },
        ],
      },
      {
        id: 'tf-kpug',
        name: 'Northern Fleet Carrier Group (KPUG — Kiev)',
        role: 'carrier',
        x: 804_000, // ~199 NM east
        y: 66_000,
        destX: 404_000, // Offshore carrier operating box (~26 NM seaward, launching Yak-38M air support)
        destY: 16_000,
        spotted: false,
        anchored: false,
        landed: false,
        offloadWaves: 0,
        nextOffloadHour: null,
        ships: [
          { uid: 'kpug-kiev', typeId: 'ship-kiev', hullName: 'Kiev', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'kpug-isakov', typeId: 'ship-kresta2', hullName: 'Admiral Isakov', dx: -1400, dy: 900, headingDeg: 270, destroyed: false },
          { uid: 'kpug-makarov', typeId: 'ship-kresta2', hullName: 'Admiral Makarov', dx: -1400, dy: -900, headingDeg: 270, destroyed: false },
          { uid: 'kpug-udaloy', typeId: 'ship-udaloy', hullName: 'Udaloy', dx: 1350, dy: 1050, headingDeg: 270, destroyed: false },
          { uid: 'kpug-kulakov', typeId: 'ship-udaloy', hullName: 'Vice-Admiral Kulakov', dx: 1350, dy: -1050, headingDeg: 270, destroyed: false },
          { uid: 'kpug-lira', typeId: 'ship-balzam', hullName: 'Lira (Balzam SIGINT AGI)', dx: -2600, dy: -1600, headingDeg: 270, destroyed: false },
        ],
      },
    ],
    fronts: [
      { id: 'north', name: 'Northern Ring Road Axis (Egilsstaðir → Akureyri → Reykjavík)', progressPct: 0, route: NORTH_ROUTE, natoStrength: 0, active: false },
      { id: 'south', name: 'Southern Coast Axis (Hornafjörður → Vík → Selfoss → Reykjavík)', progressPct: 0, route: SOUTH_ROUTE, natoStrength: 0, active: false },
    ],
    formations: [],
    score: { sortiesFlown: 0, shipsSunk: 0, samsDestroyed: 0, airfieldsDisabled: 0, vehiclesDestroyed: 0, reconMissions: 0, airKills: 0 },
    history: [
      `${clk.dateLabel} ${clk.zuluTime} — SOSUS & maritime patrol plot a major Soviet Northern Fleet deployment ~200 NM east of Iceland. Intentions unconfirmed (SUMMEREX-86 exercise or invasion?). NATO has ZERO ground forces on Iceland; TSR-2 tasked for long-range Weapons Hold shadowing overflight.`,
    ],
    lastDebrief: null,
  };
}

function liveCount(units: ReadonlyArray<PersistentUnit>): number {
  return units.filter((u) => !u.destroyed).length;
}

/** Spawn or repair destructible Soviet forward airhead infrastructure on a captured Icelandic airfield. */
function spawnCapturedAirfieldFacilities(
  c: CampaignState,
  af: AirfieldStatus,
  frontId: 'north' | 'south',
  stage: AirheadStage = 'seized',
): void {
  const fmId = `airhead-${af.id.toLowerCase()}`;
  af.owner = 'soviet';
  af.operational = true;
  af.airheadStage = stage;
  af.repairCompleteHour = null;
  af.stageNextHour = stage === 'seized' ? c.elapsedHours + 3 : stage === 'supplying' ? c.elapsedHours + 6 : null;

  const existing = c.formations.find((f) => f.id === fmId);
  const freshUnits: PersistentUnit[] = [
    { uid: `${fmId}-rwy`, typeId: 'runway', hullName: `${af.id} Main Runway`, dx: 0, dy: 0, headingDeg: 35, destroyed: false },
    { uid: `${fmId}-pol`, typeId: 'fuel-tank', hullName: `${af.id} Jet Fuel Depot`, dx: 240, dy: 140, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-farp`, typeId: 'farp-pad', hullName: `${af.id} Fighter Revetment & Arming Pad`, dx: -180, dy: 120, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-ammo`, typeId: 'ammo-dump', hullName: `${af.id} Airhead Munitions Revetment`, dx: 310, dy: -160, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-zsu`, typeId: 'zsu-23-4', hullName: `${af.id} Runway AAA`, dx: -140, dy: -190, headingDeg: 270, destroyed: false },
  ];
  if (existing) {
    // Repaired airfield: patch runway & restore fuel/FARP infrastructure
    for (const u of existing.units) {
      if (u.typeId === 'runway' || u.typeId === 'fuel-tank' || u.typeId === 'farp-pad') u.destroyed = false;
    }
    return;
  }
  c.formations.push({
    id: fmId,
    name: `Soviet Forward Airhead — ${af.name} (${af.id})`,
    faction: 'soviet',
    kind: 'airfield',
    frontId,
    airfieldId: af.id,
    x: af.x,
    y: af.y,
    units: freshUnits,
  });
}

/** Spawn Soviet 76th Guards VDV airhead & vanguard on Egilsstaðir (BIEG) — triggers the scenario turning HOT! */
function spawnVdvAirhead(c: CampaignState, stage: AirheadStage = 'seized'): void {
  if (c.formations.some((f) => f.id === 'vdv-bieg-sam')) return;
  const bieg = c.airfields.find((a) => a.id === 'BIEG')!;
  spawnCapturedAirfieldFacilities(c, bieg, 'north', stage);
  c.formations.push(
    {
      id: 'vdv-bieg-sam',
      name: 'VDV Air-Mobile SA-11 / SA-8 Battery (Egilsstaðir)',
      faction: 'soviet',
      kind: 'sam-battery',
      frontId: 'north',
      x: bieg.x + 2800,
      y: bieg.y - 1800,
      units: [
        { uid: 'vdv-sam-1', typeId: 'sa-11-radar', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-2', typeId: 'sa-11-telar', dx: -110, dy: 80, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-3', typeId: 'sa-11-telar', dx: -110, dy: -80, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-4', typeId: 'sa-8-telar', dx: 95, dy: 120, headingDeg: 260, destroyed: false },
        { uid: 'vdv-sam-5', typeId: 'ewr-bar-lock', dx: 210, dy: -90, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-6', typeId: 'zsu-23-4', dx: -40, dy: 160, headingDeg: 270, destroyed: false },
      ],
    },
    {
      id: 'vdv-bieg-armour',
      name: '76th Guards VDV Air-Assault Spearhead',
      faction: 'soviet',
      kind: 'armour-column',
      frontId: 'north',
      x: bieg.x - 4500,
      y: bieg.y + 1500,
      units: [
        { uid: 'vdv-arm-1', typeId: 'bmd-2', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-2', typeId: 'bmd-2', dx: 65, dy: 25, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-3', typeId: 'bmd-2', dx: 130, dy: -20, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-4', typeId: 'mt-lb', dx: 195, dy: 10, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-5', typeId: 'sa-13-telar', dx: 90, dy: -65, headingDeg: 270, destroyed: false },
        { uid: 'vdv-arm-6', typeId: 'zsu-23-4', dx: 150, dy: 70, headingDeg: 270, destroyed: false },
        { uid: 'vdv-arm-7', typeId: 'naval-infantry', dx: 245, dy: 30, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-8', typeId: 'kamaz-fuel', dx: 315, dy: -15, headingDeg: 275, destroyed: false },
      ],
    },
  );
  const north = c.fronts.find((f) => f.id === 'north')!;
  north.active = true;
  north.progressPct = Math.max(north.progressPct, 4);
}

/** Offload one wave of 61st Naval Infantry troops & vehicles at Hornafjörður / Höfn (BIHN), scaled by surviving landing craft! */
function offloadAmphibiousWave(
  c: CampaignState,
  tf: NavalTaskForce,
): { landingCraftLeft: number; roroSurvived: boolean; murmanskSurvived: boolean; unitsAdded: number } {
  const landingCraftLeft = tf.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
  const roroSurvived = tf.ships.some((s) => !s.destroyed && s.typeId === 'ship-roro');
  const murmanskSurvived = tf.ships.some((s) => !s.destroyed && s.typeId === 'ship-sverdlov');
  const oilerAlive = c.taskForces.some((t) => t.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed));

  if (landingCraftLeft === 0) {
    tf.nextOffloadHour = null;
    return { landingCraftLeft: 0, roroSurvived, murmanskSurvived, unitsAdded: 0 };
  }

  tf.landed = true;
  tf.offloadWaves++;
  tf.nextOffloadHour = tf.offloadWaves < 3 ? c.elapsedHours + (oilerAlive ? 6 : 9) : null;

  const south = c.fronts.find((f) => f.id === 'south')!;
  south.active = true;

  if (tf.offloadWaves === 1) {
    south.progressPct = Math.max(south.progressPct, 5);
    const bihn = c.airfields.find((a) => a.id === 'BIHN')!;
    spawnCapturedAirfieldFacilities(c, bihn, 'south', 'seized');

    const heavyUnits: PersistentUnit[] = [
      { uid: 'amp-inf-1', typeId: 'naval-infantry', dx: -45, dy: 25, headingDeg: 265, destroyed: false },
      { uid: 'amp-pt76-1', typeId: 'pt-76', dx: 0, dy: 0, headingDeg: 265, destroyed: false },
      { uid: 'amp-pt76-2', typeId: 'pt-76', dx: 55, dy: -28, headingDeg: 265, destroyed: false },
    ];
    const vehicleCount = Math.min(6, Math.ceil(landingCraftLeft * 0.6) + (roroSurvived ? 2 : 0));
    for (let i = 0; i < vehicleCount; i++) {
      const typeId = i % 3 === 0 ? (roroSurvived ? 't-72b' : 't-80bv') : i % 3 === 1 ? 'btr-80' : 'mt-lb';
      heavyUnits.push({
        uid: `amp-veh-${i + 1}`,
        typeId,
        dx: 110 + i * 55,
        dy: (i % 2 === 0 ? 1 : -1) * 28,
        headingDeg: 265,
        destroyed: false,
      });
    }
    heavyUnits.push(
      { uid: 'amp-bm21-1', typeId: 'bm-21', dx: 110 + vehicleCount * 55 + 30, dy: -35, headingDeg: 265, destroyed: false },
      { uid: 'amp-spg-1', typeId: 'spg-2s3', dx: 110 + vehicleCount * 55 + 85, dy: 20, headingDeg: 265, destroyed: false },
      { uid: 'amp-zsu-1', typeId: 'zsu-23-4', dx: 130, dy: -75, headingDeg: 265, destroyed: false },
      { uid: 'amp-sa8-1', typeId: 'sa-8-telar', dx: 210, dy: 75, headingDeg: 265, destroyed: false },
      { uid: 'amp-fuel-1', typeId: 'kamaz-fuel', dx: 110 + vehicleCount * 55 + 145, dy: -15, headingDeg: 265, destroyed: false },
    );

    c.formations.push(
      {
        id: 'amp-south-armour',
        name: roroSurvived ? '61st Naval Infantry & Motorized Rifle Spearhead' : '61st Naval Infantry Beachhead Column',
        faction: 'soviet',
        kind: 'armour-column',
        frontId: 'south',
        x: 350_000,
        y: 52_000,
        units: heavyUnits,
      },
      {
        id: 'amp-east-sa6',
        name: 'Soviet Beachhead SA-6 Gainful / SA-11 SAM Umbrella',
        faction: 'soviet',
        kind: 'sam-battery',
        frontId: 'south',
        x: 362_000,
        y: 58_000,
        units: [
          { uid: 'amp-sam-1', typeId: 'sa-6-radar', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'amp-sam-2', typeId: 'sa-6-tel', dx: -85, dy: 65, headingDeg: 270, destroyed: false },
          { uid: 'amp-sam-3', typeId: 'sa-6-tel', dx: -85, dy: -65, headingDeg: 270, destroyed: false },
          { uid: 'amp-sam-4', typeId: 'sa-11-radar', dx: 190, dy: 110, headingDeg: 270, destroyed: false },
          { uid: 'amp-sam-5', typeId: 'sa-11-telar', dx: 240, dy: 60, headingDeg: 270, destroyed: false },
          { uid: 'amp-sam-6', typeId: 'zsu-23-4', dx: 55, dy: -110, headingDeg: 270, destroyed: false },
        ],
      },
    );
    return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: heavyUnits.length };
  }

  // Follow-on offload waves (Wave 2 & 3): reinforce the Southern column from surviving landing craft!
  const col = c.formations.find((f) => f.id === 'amp-south-armour');
  const waveTag = `w${tf.offloadWaves}`;
  const addCount = Math.min(4, Math.max(1, Math.ceil(landingCraftLeft / 2)));
  const extras: PersistentUnit[] = [];
  for (let i = 0; i < addCount; i++) {
    const typeId = i === 0 ? 'naval-infantry' : i % 2 === 1 ? (roroSurvived ? 't-72b' : 'pt-76') : 'bmp-2';
    extras.push({
      uid: `amp-${waveTag}-${i + 1}`,
      typeId,
      dx: -90 - i * 52,
      dy: (i % 2 === 0 ? 1 : -1) * 32,
      headingDeg: 265,
      destroyed: false,
    });
  }
  if (col) {
    col.units.push(...extras);
  }
  return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: extras.length };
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
      const sx = s.worldX ?? (tf.x + s.dx);
      const sy = s.worldY ?? (tf.y + s.dy);
      out.push({
        uid: s.uid,
        type,
        pos: { x: sx, y: sy, z: 0 },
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
    const isMobileColumn = fm.kind === 'armour-column';
    const colDir = isMobileColumn
      ? routeAdvanceBearing(fm.x, fm.y, fm.frontId === 'north' ? NORTH_ROUTE : SOUTH_ROUTE)
      : null;
    for (const u of fm.units) {
      if (u.destroyed) continue;
      const baseType = byId.get(u.typeId);
      if (!baseType) continue;
      const type = u.hullName ? { ...baseType, name: u.hullName } : baseType;
      const x = fm.x + u.dx;
      const y = fm.y + u.dy;
      const z = Math.max(0, groundAt(x, y));
      out.push({
        uid: u.uid,
        type,
        pos: { x, y, z },
        headingRad: colDir ? colDir.headingRad : (u.headingDeg * Math.PI) / 180,
        destroyed: false,
        damage: 0,
        ...(isMobileColumn ? { mobile: true, frontId: fm.frontId } : {}),
      });
    }
  }

  return out;
}

/**
 * Resolve one completed campaign sortie and advance the continuous campaign clock & state-driven milestones.
 */
export function resolveCampaignTurn(prev: CampaignState, report: SortieReport): CampaignState {
  const c: CampaignState = ensureCampaignAccounting(JSON.parse(JSON.stringify(prev)));
  const diff = difficultyById(c.difficulty);
  const rng = new Rng(c.seed + c.turn * 97);
  const killedSet = new Set(report.destroyedUids);
  const events: string[] = [];
  const strategicImpacts: string[] = [];
  const prevClock = formatCampaignClock(c.elapsedHours);
  const prevAirSup = c.natoAirSuperiorityPct;
  const adjustReliefEta = (deltaHours: number) => {
    c.natoReliefEtaHour = Math.max(30, Math.min(60, c.natoReliefEtaHour + deltaHours));
  };

  // Special case: Final Greenland Evacuation sortie after defeat!
  if (report.kind === 'EVACUATION' || c.status === 'defeat') {
    c.score.sortiesFlown++;
    c.evacuationFlown = Boolean(report.evacuationCompleted && !report.playerCrashed);
    const debrief: TurnDebrief = {
      turnCompleted: c.turn,
      day: c.day,
      clockLabel: prevClock.full,
      missionTitle: 'Operation Last Watch — Evacuation West to Greenland',
      outcome: c.evacuationFlown ? 'SUCCESS' : 'FAILED',
      playerSummary: report.playerCrashed
        ? 'Your aircraft was lost during the final Keflavík evacuation departure.'
        : c.evacuationFlown
          ? 'Cleared Keflavík runway and turned West out to sea — course set for Greenland. Aircrew escaped safely as Iceland fell.'
          : 'Evacuation sortie ended before clearing Icelandic airspace westbound.',
      narrativeDispatch: c.evacuationFlown
        ? 'FEET WET WESTBOUND — GOODBYE ICELAND. Behind you, low cloud swallows Reykjanes and burning Reykjavík. Your airframe climbs out across the Denmark Strait toward Greenland to fight another day.'
        : 'EVACUATION OF ICELAND. With Reykjavík in Soviet hands, NATO operations on Iceland have ceased.',
      luckEvent: null,
      destroyedCount: 0,
      theaterEvents: [
        c.evacuationFlown
          ? 'Last RAF No. 617 Sqn detachment jet cleared BIKF westbound over the Denmark Strait toward Greenland.'
          : 'Keflavík evacuation concluded.',
      ],
    };
    c.lastDebrief = debrief;
    return c;
  }

  // 1. Apply permanent player kills & crippled burning warship withdrawals across ships, airheads, ground units & enemy aircraft
  let shipsKilled = 0;
  let shipsCrippled = 0;
  let samsKilled = 0;
  let vehiclesKilled = 0;
  let airfieldsDisabledNow = 0;
  const frontKillsThisTurn: Record<'north' | 'south', number> = { north: 0, south: 0 };
  const damagedMap = new Map((report.damagedUnits ?? []).map((d) => [d.uid, d]));
  const CAPITAL_SHIP_IDS = new Set(['ship-kiev', 'ship-kirov', 'ship-slava', 'ship-kresta2', 'ship-sverdlov', 'ship-sovremenny', 'ship-udaloy']);

  for (const tf of c.taskForces) {
    for (const s of tf.ships) {
      if (!s.destroyed && killedSet.has(s.uid)) {
        s.destroyed = true;
        s.burning = false;
        s.withdrawing = false;
        shipsKilled++;
        if (s.typeId === 'ship-chilikin') {
          events.push('Fleet oiler Genrikh Gasanov SUNK! Soviet naval/amphibious logistics slowed (-35% tempo, 9h offload cycle).');
          strategicImpacts.push('Fleet Oiler sunk → Soviet offload cycle slowed 6h→9h & Southern Front supply -15%.');
        }
        if (s.typeId === 'ship-sverdlov') {
          events.push('Gun cruiser Murmansk SUNK! Beachhead loses heavy 152mm naval gunfire support.');
          strategicImpacts.push('Gun Cruiser Murmansk sunk → Hornafjörður shore bombardment permanently silenced & Southern advance -18%.');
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
          adjustReliefEta(-4);
          events.push(`CARRIER KIEV SUNK! ${yaksLost}× Yak-38M Forgers & ${helosLost}× Ka-27PL Helixes lost with the hull — Soviet carrier air support permanently eliminated!`);
          strategicImpacts.push(`Carrier Kiev sunk → ${yaksLost}× Yak-38M & ${helosLost}× Ka-27 permanently removed from campaign; NATO Relief ETA -4h!`);
        }
        if (s.typeId === 'ship-roro') {
          events.push('MMP Arctic Ro-Ro Inzhener Machulskiy SUNK! Heavy 2nd-echelon T-72B reinforcements lost at sea.');
          strategicImpacts.push('Arctic Ro-Ro sunk → Heavy T-72B 2nd-echelon tanks permanently lost at sea.');
        }
        if (s.typeId === 'ship-kirov') {
          adjustReliefEta(-3);
          events.push('Battlecruiser Kirov SUNK! Massive gap torn in the anchored S-300F naval air-cover umbrella!');
          strategicImpacts.push('Battlecruiser Kirov sunk → Anchored S-300F air cover shattered, NATO Air Superiority surged & Relief ETA -3h!');
        }
        if (s.typeId === 'ship-slava') {
          adjustReliefEta(-2);
          events.push('Missile cruiser Marshal Ustinov SUNK! Anchored SA-N-6 Grumble naval SAM screen crippled!');
          strategicImpacts.push('Cruiser Marshal Ustinov sunk → Naval SAM screen weakened & NATO Relief ETA -2h.');
        }
        if (s.typeId === 'ship-balzam') {
          events.push('Balzam SIGINT vessel Lira SUNK! Soviet interception of Keflavík scramble nets permanently ended!');
          strategicImpacts.push('SIGINT ship Lira sunk → Soviet scramble-leak intelligence advantage eliminated.');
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
        if ((dm.burning || nextDmg >= 0.22) && CAPITAL_SHIP_IDS.has(s.typeId)) {
          const newlyWithdrawing = !s.withdrawing;
          s.burning = true;
          s.withdrawing = true;
          s.headingDeg = 48; // NE course toward Kola / Murmansk
          if (s.worldX === undefined) s.worldX = tf.x + s.dx;
          if (s.worldY === undefined) s.worldY = tf.y + s.dy;
          if (s.withdrawTurnsLeft === undefined) s.withdrawTurnsLeft = 4;
          if (newlyWithdrawing || newlyHit) {
            shipsCrippled++;
            const hull = s.hullName ?? s.typeId;
            const pct = Math.round(nextDmg * 100);
            if (s.typeId === 'ship-kiev') {
              c.sovietAir['yak-38'].base = 'TAKR Kiev (BURNING · WITHDRAWING)';
              c.sovietAir['ka-27'].base = 'TAKR Kiev (BURNING · WITHDRAWING)';
              if (newlyWithdrawing) adjustReliefEta(-2);
              events.push(`${prevClock.zuluTime} — CARRIER KIEV HIT & ON FIRE (${pct}% damage)! Flight deck knocked out — burning hull withdrawing NE toward Kola (${s.withdrawTurnsLeft} turns to clear theater)!`);
              strategicImpacts.push(`Carrier Kiev burning & withdrawing NE → Yak-38M Forger sorties halted; NATO Relief ETA -2h (can be finished on follow-up strike!).`);
            } else if (s.typeId === 'ship-kirov' || s.typeId === 'ship-slava') {
              if (newlyWithdrawing) adjustReliefEta(-1);
              events.push(`${prevClock.zuluTime} — ${hull} HIT & ON FIRE (${pct}% damage)! Main S-300F/air-search radars knocked offline — burning cruiser withdrawing NE toward Kola (${s.withdrawTurnsLeft} turns to clear theater)!`);
              strategicImpacts.push(`${hull} burning & withdrawing NE → Naval SAM umbrella degraded & NATO Air Superiority boosted.`);
            } else {
              events.push(`${prevClock.zuluTime} — ${hull} HIT & ON FIRE (${pct}% damage)! Breaking off combat and withdrawing NE toward Kola (${s.withdrawTurnsLeft} turns to clear theater).`);
              strategicImpacts.push(`${hull} crippled & burning NE → Removed from active Icelandic waters.`);
            }
          }
        }
      }
    }
    if (report.reconConfirmed) tf.spotted = true;
  }

  for (const fm of c.formations) {
    const prevFmLive = liveCount(fm.units);
    for (const u of fm.units) {
      if (!u.destroyed && killedSet.has(u.uid)) {
        u.destroyed = true;
        if (u.typeId.startsWith('sa-') || u.typeId.startsWith('ewr-') || u.typeId === 'zsu-23-4') samsKilled++;
        else vehiclesKilled++;
        if (fm.kind === 'armour-column') {
          frontKillsThisTurn[fm.frontId]++;
          if (u.typeId === 'kamaz-fuel') {
            strategicImpacts.push(`${fm.name} fuel convoy destroyed → Soviet column speed cut -25% due to fuel shortage!`);
          }
        }
      }
    }
    const nowFmLive = liveCount(fm.units);
    if (fm.kind === 'sam-battery' && prevFmLive > 0 && nowFmLive === 0) {
      adjustReliefEta(-2);
      events.push(`SAM BATTERY DESTROYED: ${fm.name} completely silenced — NATO air corridor opened!`);
      strategicImpacts.push(`${fm.name} wiped out → NATO Air Superiority boosted & Relief ETA -2h.`);
    }
    if (fm.kind === 'airfield' && fm.airfieldId) {
      const af = c.airfields.find((a) => a.id === fm.airfieldId);
      if (af && af.owner === 'soviet' && af.operational) {
        const runwayDead = fm.units.some((u) => u.typeId === 'runway' && u.destroyed);
        const infraDead = fm.units.filter((u) => u.typeId !== 'zsu-23-4' && u.destroyed).length;
        if (runwayDead || infraDead >= 2) {
          const prevStage = af.airheadStage;
          af.operational = false;
          af.airheadStage = 'cratered';
          af.stageNextHour = null;
          const vtaAlive = c.sovietAir['il-76md'].available + c.sovietAir['an-22'].available + c.sovietAir['an-12'].available;
          const repairHours = (infraDead >= 2 ? 15 : 9) + (vtaAlive <= 4 ? 3 : 0);
          af.repairCompleteHour = c.elapsedHours + repairHours;
          airfieldsDisabledNow++;
          c.score.airfieldsDisabled++;
          adjustReliefEta(-3);
          // Destroy parked Soviet aircraft caught on the ramp during the OCA strike!
          const rampDestroyed: string[] = [];
          if (prevStage === 'fighter-ops') {
            if (deductSovietAircraft(c, 'su-27s', 1)) rampDestroyed.push('1× Su-27S');
            if (deductSovietAircraft(c, 'mig-29', 2)) rampDestroyed.push('2× MiG-29');
            if (af.id === 'BIAR' && deductSovietAircraft(c, 'mig-31', 1)) rampDestroyed.push('1× MiG-31');
          } else if (prevStage === 'supplying') {
            if (deductSovietAircraft(c, 'su-25', 1)) rampDestroyed.push('1× Su-25');
            if (deductSovietAircraft(c, 'mig-23mld', 1)) rampDestroyed.push('1× MiG-23MLD');
            if (deductSovietAircraft(c, 'mi-24v', 1)) rampDestroyed.push('1× Mi-24V');
          }
          const rampNote = rampDestroyed.length > 0 ? ` Destroyed on ramp: ${rampDestroyed.join(', ')}.` : '';
          events.push(`AIRFIELD CRATERED: ${af.name} (${af.id}) knocked offline!${rampNote} VTA supply halted & staged fighters grounded (repair est. ~${repairHours}h).`);
          strategicImpacts.push(`${af.id} cratered → VTA airlift halted, forward fighters grounded for ~${repairHours}h${rampNote} NATO Relief ETA -3h!`);
        }
      }
    }
  }

  // Account for exact Soviet aircraft shot down in air-to-air combat during the sortie
  const airKillTypes = report.destroyedAirIds ?? [];
  let vtaDowned = 0;
  let bombersDowned = 0;
  for (const acId of airKillTypes) {
    if (deductSovietAircraft(c, acId, 1) > 0) {
      if (acId === 'il-76md' || acId === 'an-22' || acId === 'an-12') vtaDowned++;
      if (acId === 'tu-22m3' || acId === 'tu-16k' || acId === 'tu-95') bombersDowned++;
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
    adjustReliefEta(-Math.min(4, bombersDowned * 2));
    strategicImpacts.push(`${bombersDowned}× Kola long-range bomber/recon downed → NATO Keflavík airbridge safer (Relief ETA -${Math.min(4, bombersDowned * 2)}h).`);
  }

  const totalDestroyed = shipsKilled + samsKilled + vehiclesKilled;
  c.score.sortiesFlown++;
  c.score.shipsSunk += shipsKilled;
  c.score.samsDestroyed += samsKilled;
  c.score.vehiclesDestroyed += vehiclesKilled;
  c.score.airKills += Math.max(report.airKills ?? 0, airKillTypes.length);
  if (report.kind === 'RECON' && report.reconConfirmed) c.score.reconMissions++;

  // Squadron airframe losses (crash OR landing at a Soviet-captured strip!)
  const airframeLost = report.playerCrashed || Boolean(report.capturedAtAirfield);
  if (airframeLost) {
    c.squadron.airframesLost++;
    c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - 1);
    adjustReliefEta(+2);
    events.push(
      report.capturedAtAirfield
        ? `AIRFRAME CAPTURED at Soviet-held ${report.capturedAtAirfield}! Squadron down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes.`
        : `AIRFRAME LOST on sortie! RAF No. 617 Sqn Det. down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} flyable jets.`,
    );
    strategicImpacts.push('Airframe lost → Keflavík sortie rate degraded & NATO Relief ETA +2h.');
  } else if (report.landedAtAirfield && report.landedAtAirfield !== 'BIKF') {
    events.push(`SAFE DIVERSION: Aircraft recovered intact at friendly NATO airfield ${report.landedAtAirfield} and ferried back to Keflavík.`);
  }

  // Deduct expended sortie ordnance from Keflavík NAS Ordnance Supply Depot
  if (c.ordnanceDepot && report.expendedWeapons) {
    const dep = c.ordnanceDepot;
    const dec = (k: keyof OrdnanceDepot, n: number) => {
      dep[k] = Math.max(0, dep[k] - Math.max(0, Math.round(n)));
    };
    for (const [wid, count] of Object.entries(report.expendedWeapons)) {
      if (count <= 0) continue;
      if (wid === 'sea-eagle') dec('seaEagle', count);
      else if (wid === 'alarm') dec('alarm', count);
      else if (wid === 'paveway-ii-1000') dec('paveway', count);
      else if (wid === 'agm-65d') dec('maverick', count);
      else if (wid === 'bl755') dec('bl755', count);
      else if (wid === 'mc-1000' || wid === 'mc-1000-ret') dec('mc1000', count);
      else if (wid === 'skyflash') dec('skyflash', count);
      else if (wid === 'aim-9l') dec('aim9l', count);
      else if (wid === 'red-top') dec('redTop', count);
    }
  }

  // Record any friendly NATO escort losses (e.g. RAF Lightning F.6 bounced by MiG-29/MiG-31)
  const blueLost = report.destroyedBlueAirIds ?? [];
  if (blueLost.length > 0) {
    events.push(`NATO ESCORT LOSS: ${blueLost.length}× RAF escort aircraft lost over Iceland during the engagement.`);
  }

  if (shipsKilled > 0) events.push(`Anti-ship strike sank ${shipsKilled} Soviet vessel${shipsKilled > 1 ? 's' : ''}.`);
  if (samsKilled > 0) events.push(`SEAD strike destroyed ${samsKilled} Soviet SAM / radar unit${samsKilled > 1 ? 's' : ''}.`);
  if (vehiclesKilled > 0 && airfieldsDisabledNow === 0) events.push(`Interdiction destroyed ${vehiclesKilled} Soviet ground / troop target${vehiclesKilled > 1 ? 's' : ''}.`);
  if (Math.max(report.airKills ?? 0, airKillTypes.length) > 0) {
    const count = Math.max(report.airKills ?? 0, airKillTypes.length);
    const typesNote = airKillTypes.length > 0 ? ` (${airKillTypes.map((id) => id.toUpperCase()).join(', ')})` : '';
    events.push(`Air-to-air combat permanently removed ${count} hostile Soviet aircraft${typesNote} from the theater OOB.`);
  }

  // 2. ADVANCE CAMPAIGN GAME CLOCK (+12h Turn 1->2 fleet steam; +3h high-tempo surge turns thereafter!)
  const stepHours = !c.hostilitiesOpen ? 12 : 3;
  const completedTurn = c.turn;
  const completedDay = c.day;
  c.elapsedHours += stepHours;
  const nextClock = formatCampaignClock(c.elapsedHours);
  c.turn++;
  c.day = nextClock.day;
  c.timeOfDay = nextClock.timeOfDay;
  c.weather = rollIcelandWeather(rng);

  // 3. TURN 1 → TURN 2 FLASHPOINT: FLEET IGNORES 12 NM LINE & SOVIETS SEIZE EGILSSTAÐIR → SCENARIO TURNS HOT!
  let luckEvent: string | null = null;
  if (!c.hostilitiesOpen) {
    c.hostilitiesOpen = true;
    c.territorialWatersBreached = true;
    c.squadron.sortieTempo = 'surge';

    // Move Soviet fleet from 200 NM offshore across the 12 NM territorial waters line off East/SE Iceland!
    const deso = c.taskForces.find((t) => t.id === 'tf-deso')!;
    const kug = c.taskForces.find((t) => t.id === 'tf-kug')!;
    const kpug = c.taskForces.find((t) => t.id === 'tf-kpug')!;
    for (const tf of c.taskForces) tf.spotted = true;

    // Anchored air-cover cruisers inside 12 NM; landing ships closing on Hornafjörður beachhead; carrier Kiev in offshore air-support box
    kug.x = 382_000; kug.y = 36_000; kug.anchored = true;
    deso.x = 376_000; deso.y = 48_000; deso.anchored = true;
    deso.nextOffloadHour = c.elapsedHours + (report.reconConfirmed && !airframeLost ? 6 : 3);
    kpug.x = 412_000; kpug.y = 18_000; kpug.anchored = false;

    // Soviet 76th Guards VDV seize Egilsstaðir (BIEG) — THIS TURNS THE SCENARIO HOT!
    spawnVdvAirhead(c, 'seized');

    if (report.reconConfirmed && !airframeLost) {
      luckEvent = 'Early Turn 1 overflight imagery warned SACLANT of loaded LST decks — high-tempo TSR-2 Sea Eagle scramble ready immediately, delaying the first beach offload wave by 3 hours!';
    } else {
      luckEvent = 'Without confirmed Turn 1 deck imagery, NATO was caught on the back foot as the Northern Fleet crossed 12 NM and seized Egilsstaðir (BIEG) — Soviet beach landing craft are already forming up for offload!';
    }
    events.unshift(
      'SCENARIO HOT — 12 NM BREACHED & EGILSSTAÐIR TAKEN! The Soviet Northern Fleet did NOT turn around at 12 NM and entered Icelandic waters while VDV troops seized Egilsstaðir (BIEG)! NATO scrambles What-if 1986 TSR-2s on 3-hour high-tempo surge — ANTI-SHIP STRIKES AUTHORIZED! Anchored Soviet warships are projecting naval air cover and carrier Kiev is launching Yak-38M air support. NATO has ZERO ground forces on Iceland!',
    );
  } else {
    // 3b. CLOCK-DRIVEN TIMED MILESTONES (Runway Repair, Airhead Fighter Staging, Offload Waves, UK Replacements, Late Relief)

    // (a) Plausible Soviet Airfield Repair & Staged Fighter Deployment Clock
    for (const af of c.airfields) {
      if (af.owner !== 'soviet') continue;
      if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null && c.elapsedHours >= af.repairCompleteHour) {
        const frontId: 'north' | 'south' = af.id === 'BIHN' ? 'south' : 'north';
        spawnCapturedAirfieldFacilities(c, af, frontId, 'supplying');
        events.push(`RUNWAY REPAIRED (${nextClock.zuluTime}): Soviet BAO engineers patched ${af.name} (${af.id})! VTA airlift & Su-25/MiG-23MLD ops resumed — re-strike to crater again!`);
      } else if (af.operational && af.stageNextHour !== null && c.elapsedHours >= af.stageNextHour) {
        if (af.airheadStage === 'seized') {
          af.airheadStage = 'supplying';
          af.stageNextHour = c.elapsedHours + 6;
          stageAirheadAircraft(c, af.id, 'supplying');
          events.push(`SOVIET AIRHEAD STAGING (${af.id}): An-22 & Il-76MD airlift delivered fuel & ground crews — Su-25 Frogfoot, Mi-24V Hind & ferried MiG-23MLDs are now flying from ${af.id}!`);
        } else if (af.airheadStage === 'supplying') {
          af.airheadStage = 'fighter-ops';
          af.stageNextHour = null;
          stageAirheadAircraft(c, af.id, 'fighter-ops');
          events.push(`SOVIET FIGHTER BASE ACTIVE (${af.id}): One-way Kola ferry flights completed — Su-27S Flankers & MiG-29 Fulcrums${af.id === 'BIAR' ? ' (+ MiG-31 Foxhounds)' : ''} now contesting Icelandic skies from ${af.id}!`);
        }
      }
    }

    // (b) Soviet Naval Positioning, Burning Withdrawing Hulls (Zulu-time retreat NE toward Kola) & Offload Waves
    for (const tf of c.taskForces) {
      // Advance any crippled, burning ships withdrawing NE across the Norwegian Sea over subsequent turns Zulu time
      for (const s of tf.ships) {
        if (s.destroyed || !s.withdrawing) continue;
        // Skip advancing on the very turn she was first hit (she just turned NE at the end of this sortie)
        if (damagedMap.has(s.uid) && (s.withdrawTurnsLeft ?? 0) === 4) continue;
        s.worldX = (s.worldX ?? (tf.x + s.dx)) + 26_000;
        s.worldY = (s.worldY ?? (tf.y + s.dy)) + 23_000;
        s.headingDeg = 48;
        s.burning = true;
        s.damage = Math.min(1, (s.damage ?? 0.3) + 0.07);
        const hull = s.hullName ?? s.typeId;
        if (s.damage >= 1) {
          s.destroyed = true;
          s.burning = false;
          s.withdrawing = false;
          if (s.typeId === 'ship-kiev') {
            const yaksLost = c.sovietAir['yak-38'].available;
            const helosLost = c.sovietAir['ka-27'].available;
            c.sovietAir['yak-38'].lost += yaksLost;
            c.sovietAir['yak-38'].available = 0;
            c.sovietAir['yak-38'].base = 'TAKR Kiev (SUNK AT SEA)';
            c.sovietAir['ka-27'].lost += helosLost;
            c.sovietAir['ka-27'].available = 0;
            c.sovietAir['ka-27'].base = 'TAKR Kiev (SUNK AT SEA)';
          }
          events.push(`${nextClock.zuluTime} — BURNING ${hull.toUpperCase()} CAPSIZED & SANK while withdrawing NE toward Kola!`);
          strategicImpacts.push(`${hull} succumbed to onboard fires while retreating — total hull loss!`);
        } else {
          s.withdrawTurnsLeft = Math.max(0, (s.withdrawTurnsLeft ?? 1) - 1);
          if (s.withdrawTurnsLeft <= 0) {
            s.destroyed = true;
            s.withdrawing = false;
            events.push(`${nextClock.zuluTime} — Burning ${hull} cleared the Iceland theater NE toward Murmansk — permanently out of the battle!`);
          } else {
            events.push(`${nextClock.zuluTime} — Satellite/P-3C track: ${hull} still burning (${Math.round(s.damage * 100)}% dmg) and limping NE toward Kola (${s.withdrawTurnsLeft} turns to clear AO).`);
          }
        }
      }

      if (liveCount(tf.ships) === 0) continue;
      if (tf.x > tf.destX) {
        tf.x = Math.max(tf.destX, tf.x - 12_000);
        tf.y += Math.round((tf.destY - tf.y) * 0.4);
      }
      if (tf.role !== 'carrier' && tf.x <= tf.destX + 12_000) tf.anchored = true;

      if (tf.role === 'amphibious' && tf.nextOffloadHour !== null && c.elapsedHours >= tf.nextOffloadHour) {
        const res = offloadAmphibiousWave(c, tf);
        if (res.landingCraftLeft > 0) {
          events.push(
            tf.offloadWaves === 1
              ? `AMPHIBIOUS LANDING AT HORNAFJÖRÐUR (BIHN): ${res.landingCraftLeft} Alligator/Ropucha/Aist/Ondatra craft put the 61st Naval Infantry Brigade (${res.unitsAdded} troop & vehicle units) ashore! Zero NATO ground forces oppose their push toward Reykjavík!`
              : `FOLLOW-ON LANDING WAVE #${tf.offloadWaves}: Surviving landing craft (${res.landingCraftLeft} afloat) offloaded +${res.unitsAdded} fresh Naval Infantry & armour units at Hornafjörður!`,
          );
        } else {
          events.push('Soviet amphibious offload HALTED — all 37th Division landing ships & craft were sunk offshore!');
        }
      }
    }

    // (c) Transatlantic Ordnance Resupply & UK Airframe Replacement Clock (every 12h while BIKF is open)
    if (c.elapsedHours >= c.squadron.nextReplacementHour) {
      c.squadron.nextReplacementHour = c.elapsedHours + 12;
      const bikfOpen = c.airfields.some((a) => a.id === 'BIKF' && a.owner === 'nato' && a.operational);
      if (bikfOpen) {
        if (c.ordnanceDepot) {
          const d = c.ordnanceDepot;
          d.seaEagle = Math.min(32, d.seaEagle + 6);
          d.alarm = Math.min(32, d.alarm + 8);
          d.paveway = Math.min(32, d.paveway + 8);
          d.maverick = Math.min(36, d.maverick + 10);
          d.bl755 = Math.min(64, d.bl755 + 16);
          d.mc1000 = Math.min(80, d.mc1000 + 20);
          d.skyflash = Math.min(32, d.skyflash + 8);
          d.aim9l = Math.min(48, d.aim9l + 12);
          d.redTop = Math.min(24, d.redTop + 6);
          events.push(`TRANSATLANTIC AIRLIFT (C-141B / VC10): Keflavík Ordnance Depot restocked (${d.seaEagle} Sea Eagle, ${d.alarm} ALARM, ${d.paveway} Paveway II, ${d.aim9l} AIM-9L).`);
        }
        if (c.squadron.airframesAvailable < c.squadron.airframesMax) {
          c.squadron.airframesAvailable++;
          events.push(`UK FERRY REPLACEMENT: +1 BAC TSR-2 arrived at Keflavík from RAF Coningsby (${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes ready).`);
        }
      }
    }

    // (d) Dynamic NATO Emergency Ground Relief Milestone (starts strictly at 0 ground forces; ETA responds to player strikes!)
    c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
    if (!c.natoReliefArrived && c.elapsedHours >= c.natoReliefEtaHour && c.status === 'active') {
      c.natoReliefArrived = true;
      const reliefStrength = c.natoAirSuperiorityPct >= 65 ? 38 : c.natoAirSuperiorityPct >= 48 ? 28 : 20;
      for (const f of c.fronts) f.natoStrength = reliefStrength;
      events.push(`T+${c.elapsedHours}h MILESTONE — EMERGENCY NATO AIRLIFT: UK Royal Marine & USMC anti-tank companies landed at Keflavík via C-141B/VC10 (NATO Ground Strength: ${reliefStrength}% — boosted by ${c.natoAirSuperiorityPct}% NATO air superiority)!`);
      strategicImpacts.push(`NATO Marine Relief arrived at T+${c.elapsedHours}h with ${reliefStrength}% blocking strength!`);
    } else if (c.natoReliefArrived && c.elapsedHours >= c.natoReliefEtaHour + 24 && c.elapsedHours < c.natoReliefEtaHour + 27) {
      const addStr = c.natoAirSuperiorityPct >= 60 ? 30 : 20;
      for (const f of c.fronts) f.natoStrength = Math.min(70, f.natoStrength + addStr);
      events.push(`T+${c.elapsedHours}h MILESTONE — NATO BRIGADE AIRLIFT: Second wave of NATO mechanized reinforcements deployed outside Reykjavík (+${addStr}% ground strength)!`);
    }

    // (e) Allied NATO Counter-Strikes (unlocked by player smashing Soviet SAM/air threats!) & Wartime Friction
    const liraAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-balzam' && !s.destroyed));
    if (c.natoAirSuperiorityPct >= 55 && c.status === 'active') {
      // Because the player broke the Soviet air/SAM umbrella, allied VMFA-232 F-4Js & RAF strike jets can safely hit exposed targets!
      const exposedCol = c.formations.find((fm) => fm.faction === 'soviet' && fm.kind === 'armour-column' && liveCount(fm.units) > 0);
      if (exposedCol && rng.chance(0.45 * diff.alliedSkill)) {
        const victim = exposedCol.units.find((u) => !u.destroyed);
        if (victim) {
          victim.destroyed = true;
          events.push(`ALLIED NATO SUPPORT (${c.natoAirSuperiorityPct}% Air Sup.): With Soviet SAM/carrier cover degraded, USMC F-4J Phantoms & RAF Buccaneers struck ${exposedCol.name}, destroying 1× ${victim.typeId.toUpperCase()}!`);
        }
      }
    }
    const roll = rng.next();
    if (liraAlive && roll < 0.20 * diff.lethalityScale) {
      const activeF = c.fronts.find((f) => f.active);
      if (activeF) activeF.progressPct = Math.min(97, activeF.progressPct + 3);
      luckEvent = 'BAD LUCK / SIGINT LEAK: Balzam AGI Lira intercepted NATO Keflavík scramble nets, letting Soviet columns push ahead through low cloud (+3% advance).';
      events.push(luckEvent);
    } else if (roll < 0.38) {
      const escortTarget = c.taskForces
        .flatMap((tf) => tf.ships)
        .find((s) => !s.destroyed && (s.typeId === 'ship-krivak' || s.typeId === 'ship-kashin' || s.typeId === 'ship-ondatra'));
      if (escortTarget && rng.chance((c.natoAirSuperiorityPct >= 55 ? 0.6 : 0.4) * diff.alliedSkill)) {
        escortTarget.destroyed = true;
        luckEvent = `FORTUNE OF WAR: Royal Navy submarine HMS Trafalgar penetrated the outer screen and torpedoed ${escortTarget.hullName ?? escortTarget.typeId}!`;
        events.push(luckEvent);
      }
    } else if (roll > 0.80) {
      luckEvent = 'BAD LUCK: Heavy North Atlantic squalls slowed Keflavík turnaround crews while Soviet engineers cleared roadblocks ahead of their spearhead.';
      events.push(luckEvent);
    }
  }
  c.lastLuckNote = luckEvent;

  // 4. ADVANCE SOVIET GROUND FRONTS TOWARD CAPTURING REYKJAVÍK (BIRK)!
  //    Driven strictly by live SPEARHEAD (armour-column) units + realistic logistics/air/naval fire modifiers!
  const fighterAirhead = activeSovietFighterAirhead(c);
  const operationalAirhead = activeSovietAirhead(c);
  const kievAlive = isKievAlive(c);
  const murmanskAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-sverdlov' && !s.destroyed && !s.burning && !s.withdrawing));
  const oilerAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed && !s.burning && !s.withdrawing));
  const hasForwardCas = Boolean(fighterAirhead) && (c.sovietAir['su-25'].available + c.sovietAir['mi-24v'].available > 0);
  const hasCarrierCas = kievAlive && c.sovietAir['yak-38'].available > 0;

  for (const front of c.fronts) {
    if (!front.active) continue;
    const columns = c.formations.filter((f) => f.faction === 'soviet' && f.frontId === front.id && f.kind === 'armour-column');
    const spearheadUnits = columns.reduce((acc, f) => acc + liveCount(f.units), 0);
    if (spearheadUnits > 0) {
      const hasFuelTruck = columns.some((f) => f.units.some((u) => !u.destroyed && u.typeId === 'kamaz-fuel'));
      const artilleryCount = columns.reduce((acc, f) => acc + f.units.filter((u) => !u.destroyed && (u.typeId === 'bm-21' || u.typeId === 'spg-2s3')).length, 0);
      // Realistic modifiers from player's strikes across air, sea, and logistics!
      const airMod = hasForwardCas ? 1.22 : hasCarrierCas ? 1.05 : operationalAirhead ? 0.88 : 0.74;
      const fuelMod = hasFuelTruck ? 1.0 : 0.75;
      const navalMod = front.id === 'south'
        ? (murmanskAlive ? 1.08 : 0.90) * (oilerAlive ? 1.0 : 0.85)
        : 1.0;
      const shockMod = frontKillsThisTurn[front.id] >= 2 ? 0.72 : frontKillsThisTurn[front.id] === 1 ? 0.88 : 1.0;
      const rawPush = (spearheadUnits * 0.48 * diff.lethalityScale * airMod * fuelMod * navalMod * shockMod) - front.natoStrength * 0.08;
      const push = Math.max(front.natoStrength >= 35 && rawPush <= 0.5 ? 0 : 1, Math.round(rawPush));
      front.progressPct = Math.min(100, front.progressPct + push);
      if (front.natoStrength > 0) {
        const artyFactor = artilleryCount > 0 ? 0.28 : 0.14;
        front.natoStrength = Math.max(0, front.natoStrength - Math.round(spearheadUnits * artyFactor));
      }
      const pos = frontPosition(front);
      for (const fm of columns) {
        fm.x = pos.x;
        fm.y = pos.y;
      }
      // Dynamic Airfield Capture along Northern Route: Akureyri (BIAR) falls around 38% progress!
      if (front.id === 'north' && front.progressPct >= 38) {
        const biar = c.airfields.find((a) => a.id === 'BIAR');
        if (biar && biar.owner === 'nato') {
          spawnCapturedAirfieldFacilities(c, biar, 'north', 'seized');
          events.push('AKUREYRI (BIAR) CAPTURED! Soviet Northern column overran BIAR — Akureyri is NO LONGER a friendly diversion airfield and Soviet VTA airlift is staging there!');
        }
      }
      const distRvk = frontDistanceToReykjavikKm(front);
      const factors: string[] = [];
      if (!hasFuelTruck) factors.push('fuel-starved');
      if (!hasForwardCas && !hasCarrierCas) factors.push('no air cover');
      if (frontKillsThisTurn[front.id] >= 2) factors.push('interdiction-disrupted');
      const factorNote = factors.length > 0 ? ` [${factors.join(', ')}]` : '';
      events.push(
        `${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet spearhead (${spearheadUnits} units${factorNote}) ${push === 0 ? 'HELD by NATO Marines' : `advanced +${push}%`} near ${pos.sectorName} (${front.progressPct}% to Reykjavík, ${distRvk} km from city${front.natoStrength <= 0 ? ' — NO NATO ground opposition!' : ''}).`,
      );
    } else if (front.natoStrength > 0) {
      front.progressPct = Math.max(0, front.progressPct - 6);
      events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet spearhead DESTROYED — NATO Marines counter-advancing along highway!`);
    } else {
      events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet spearhead SHATTERED from the air — advance completely halted!`);
    }
  }

  // 5. Parallel AI Airspace Report (strictly accounted against persistent Soviet Air OOB!)
  const bearAvail = c.sovietAir['tu-95'].available;
  const bearKills = c.hostilitiesOpen && bearAvail > 0 && rng.chance(0.45 * diff.alliedSkill) ? deductSovietAircraft(c, 'tu-95', 1) : 0;
  if (bearKills > 0) {
    events.push(`RAF BAC Lightning F.6 QRA & USAF 57th FIS F-15Cs intercepted and downed 1× Soviet Tu-95RTs Bear-D (${c.sovietAir['tu-95'].available} remaining in Kola AV-MF detachment).`);
  }
  if (fighterAirhead) {
    events.push(`WARNING: Soviet ${fighterAirhead.id} airhead (${fighterAirhead.airheadStage.toUpperCase()}) is launching forward-staged tactical aircraft over Iceland!`);
  } else if (c.hostilitiesOpen) {
    const vtaAf = activeSovietAirhead(c);
    if (vtaAf) {
      events.push(`Soviet VTA Il-76MD & An-22 transports are flying supplies into ${vtaAf.id} — crater it before Kola fighters finish ferrying in!`);
    } else if (kievAlive) {
      events.push('All Soviet Icelandic airheads are cratered — only Kiev shipborne Yak-38Ms and Kola long-range bombers can reach Iceland!');
    } else {
      events.push('SOVIET ICELAND AIR POWER BROKEN: Carrier Kiev is SUNK and all Soviet airheads are offline — only distant Kola long-range bombers remain!');
    }
  }

  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  if (c.natoAirSuperiorityPct - prevAirSup >= 6) {
    strategicImpacts.push(`NATO Air Superiority rose ${prevAirSup}% → ${c.natoAirSuperiorityPct}%${c.natoAirSuperiorityPct >= 55 ? ' (Allied NATO counter-strikes now active!)' : ''}.`);
  }

  // 6. Phase & Victory / Reykjavík Captured Check
  c.phase = c.turn <= 2 ? 1 : c.turn <= 5 ? 2 : c.turn <= 9 ? 3 : 4;

  const sovietShipsLeft = c.taskForces.reduce((a, tf) => a + liveCount(tf.ships), 0);
  const sovietCombatGroundLeft = c.formations
    .filter((f) => f.faction === 'soviet' && f.kind !== 'airfield')
    .reduce((a, f) => a + liveCount(f.units), 0);
  const landingCraftLeft = c.taskForces.find((t) => t.id === 'tf-deso')?.ships
    .filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length ?? 0;

  if (c.fronts.some((f) => f.progressPct >= 100)) {
    c.status = 'defeat';
    const birk = c.airfields.find((a) => a.id === 'BIRK');
    if (birk) { birk.owner = 'soviet'; birk.operational = false; }
    c.statusReason = 'Soviet troops and armour captured Reykjavík (BIRK). Operation Last Watch ordered — take off from Keflavík and head West to Greenland!';
  } else if ((c.turn >= 4 && landingCraftLeft === 0 && sovietCombatGroundLeft === 0) || (sovietShipsLeft === 0 && sovietCombatGroundLeft === 0)) {
    c.status = 'victory';
    c.statusReason = 'NATO VICTORY! High-tempo TSR-2 sorties shattered the Soviet landing craft and ground columns before they could reach Reykjavík. Surviving Northern Fleet warships have withdrawn northeast.';
  }

  const outcome: TurnDebrief['outcome'] = airframeLost
    ? 'FAILED'
    : (report.kind === 'RECON' && report.reconConfirmed) || airfieldsDisabledNow > 0 || totalDestroyed + shipsCrippled >= 2
      ? 'SUCCESS'
      : totalDestroyed >= 1 || shipsCrippled >= 1 || report.reconConfirmed
        ? 'PARTIAL'
        : 'FAILED';

  c.consecutiveFailures = outcome === 'FAILED' ? (c.consecutiveFailures ?? 0) + 1 : 0;

  const maxFront = Math.max(...c.fronts.map((f) => f.progressPct));
  const narrativeDispatch = c.status === 'victory'
    ? 'REYKJAVÍK SAVED — THE GIUK LINE HELD. With Soviet landing craft sunk and every mechanized column broken from the air, Moscow called off the invasion and recalled the Northern Fleet.'
    : c.status === 'defeat'
      ? 'REYKJAVÍK HAS FALLEN — EVACUATE WEST TO GREENLAND. Soviet tanks have entered Reykjavík. Operation Last Watch is in effect: launch from Keflavík runway and head West out to sea toward Greenland.'
      : completedTurn === 1
        ? 'SCENARIO HOT — THEY DID NOT TURN AROUND AT 12 NM! Soviet VDV have seized Egilsstaðir (BIEG) and Northern Fleet cruisers are anchoring inside Icelandic waters. What-if 1986 TSR-2 Anti-Ship strikes are authorized immediately!'
        : maxFront >= 75
          ? 'REYKJAVÍK IN MORTAL DANGER. Soviet armour is closing on Selfoss, Borgarnes, and the mountain passes guarding Reykjavík. Every 3-hour TSR-2 surge sortie now decides the capital.'
          : outcome === 'FAILED'
            ? 'THE ADVANCE CONTINUES UNOPPOSED. With no NATO army on the ground, our last sortie coming up short let Soviet forces push closer to Reykjavík.'
            : airfieldsDisabledNow > 0
              ? 'SOVIET AIRHEAD CRATERED. VTA supply airlifts are halted and forward-staged MiGs/Su-27s are grounded for hours while Soviet engineers scramble to patch the runway.'
              : 'HIGH-TEMPO DEFENSE HOLDING. Every sunken landing craft and shattered armoured vehicle buys Reykjavík precious hours.';

  const debrief: TurnDebrief = {
    turnCompleted: completedTurn,
    day: completedDay,
    clockLabel: prevClock.full,
    missionTitle: report.missionId,
    outcome,
    playerSummary: report.capturedAtAirfield
      ? `Aircraft landed at Soviet-captured ${report.capturedAtAirfield} and was lost. Reserve airframe assigned.`
      : report.playerCrashed
        ? 'Your aircraft was lost on sortie. Reserve airframe assigned for next turn.'
        : report.kind === 'RECON' && report.reconConfirmed
          ? `200 NM shadowing overflight complete${report.landedAtAirfield ? ` (recovered at ${report.landedAtAirfield})` : ''}! Loaded LST decks confirmed — and the fleet did NOT turn around at 12 NM!`
          : `Sortie complete${report.landedAtAirfield ? ` (recovered at ${report.landedAtAirfield})` : ''}: ${shipsKilled} ships sunk${shipsCrippled > 0 ? `, ${shipsCrippled} capital ship${shipsCrippled > 1 ? 's' : ''} burning & withdrawing` : ''}, ${samsKilled} SAM/radars, ${vehiclesKilled} ground/airfield targets destroyed.`,
    narrativeDispatch,
    luckEvent,
    destroyedCount: totalDestroyed,
    theaterEvents: events,
    strategicImpacts,
  };
  c.lastDebrief = debrief;
  c.history = [`${nextClock.dateLabel} ${nextClock.zuluTime}: ${events[0] ?? debrief.playerSummary}`, ...c.history].slice(0, 16);
  return c;
}

// ---- Developer Option: Jump Instantly to Any Stage of the Campaign ----

export type DevCampaignStageId =
  | 'stage-1-200nm'
  | 'stage-2-hot-bieg'
  | 'stage-3-beachhead'
  | 'stage-4-akureyri'
  | 'stage-5-last-stand'
  | 'stage-6-evac'
  | 'stage-7-victory';

export interface DevCampaignStagePreset {
  id: DevCampaignStageId;
  label: string;
  blurb: string;
}

export const DEV_CAMPAIGN_STAGES: readonly DevCampaignStagePreset[] = [
  { id: 'stage-1-200nm', label: 'Stage 1 · 200 NM Shadowing (Turn 1)', blurb: 'Peacetime Weapons Hold fleet 200 NM east — test F-4J fuel warning & TSR-2 recon.' },
  { id: 'stage-2-hot-bieg', label: 'Stage 2 · 12 NM Breach & BIEG Taken (HOT!)', blurb: 'Anchored SAM ships + Kiev carrier air support, BIEG seized (VTA airlift), Anti-Ship unlocked.' },
  { id: 'stage-3-beachhead', label: 'Stage 3 · Höfn Landing & Fighter Airhead', blurb: 'Landing craft offloading troops/armour at Hornafjörður, BIEG at fighter-ops (Su-27/MiG-29/Su-25), 0 NATO ground forces.' },
  { id: 'stage-4-akureyri', label: 'Stage 4 · Akureyri Fallen & Ring Road Crisis', blurb: 'BIEG/BIHN/BIAR Soviet-held (divert limited to BIKF/BIRK/BIIS), columns closing on Selfoss & Borgarnes.' },
  { id: 'stage-5-last-stand', label: 'Stage 5 · Last Stand at Hellisheiði Pass', blurb: 'Soviet spearhead at 90% (~22 km from Reykjavík) — one decisive sortie saves or loses the city.' },
  { id: 'stage-6-evac', label: 'Stage 6 · Reykjavík Fallen (Evac to Greenland)', blurb: 'Final playable failure mission: Keflavík runway takeoff, turn West out to sea toward Greenland.' },
  { id: 'stage-7-victory', label: 'Stage 7 · NATO Victory Epilogue', blurb: 'Invasion shattered and Northern Fleet withdrawing — preview victory state.' },
];

/** Construct a ready-to-fly CampaignState at any developer stage preset. */
export function createCampaignAtStage(
  stageId: DevCampaignStageId,
  difficulty: DifficultyId = 'normal',
  seed = 1986,
): CampaignState {
  let c = newCampaign(difficulty, seed);
  if (stageId === 'stage-1-200nm') return c;

  // Stage 2: Resolve Turn 1 -> 12 NM breached + Egilsstaðir seized -> HOT!
  c = resolveCampaignTurn(c, {
    missionId: 't1-recon-shadow',
    kind: 'RECON',
    destroyedUids: [],
    reconConfirmed: true,
    playerCrashed: false,
    landedAtAirfield: 'BIKF',
    airKills: 0,
  });
  if (stageId === 'stage-2-hot-bieg') return c;

  // Stage 3: Hornafjörður beachhead offloaded + BIEG staged to fighter-ops (Su-27/MiG-29/Su-25 airborne)
  c.turn = 4;
  c.elapsedHours = 21;
  const clk3 = formatCampaignClock(c.elapsedHours);
  c.day = clk3.day;
  c.timeOfDay = clk3.timeOfDay;
  c.phase = 2;
  const bieg = c.airfields.find((a) => a.id === 'BIEG')!;
  bieg.airheadStage = 'fighter-ops';
  bieg.stageNextHour = null;
  stageAirheadAircraft(c, 'BIEG', 'supplying');
  stageAirheadAircraft(c, 'BIEG', 'fighter-ops');
  const deso = c.taskForces.find((t) => t.id === 'tf-deso')!;
  deso.x = deso.destX; deso.y = deso.destY; deso.anchored = true;
  offloadAmphibiousWave(c, deso);
  const north = c.fronts.find((f) => f.id === 'north')!;
  north.progressPct = 22;
  const nPos3 = frontPosition(north);
  const vdvCol = c.formations.find((f) => f.id === 'vdv-bieg-armour');
  if (vdvCol) { vdvCol.x = nPos3.x; vdvCol.y = nPos3.y; }
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  c.history.unshift(`${clk3.dateLabel} ${clk3.zuluTime} — [DEV STAGE 3] 61st Naval Infantry landed at Hornafjörður (BIHN); BIEG now at FIGHTER-OPS (Su-27S/MiG-29/Su-25). Zero NATO ground forces.`);
  if (stageId === 'stage-3-beachhead') return c;

  // Stage 4: Akureyri (BIAR) captured, columns at Selfoss / Borgarnes
  c.turn = 8;
  c.elapsedHours = 33;
  const clk4 = formatCampaignClock(c.elapsedHours);
  c.day = clk4.day;
  c.timeOfDay = clk4.timeOfDay;
  c.phase = 3;
  const biar = c.airfields.find((a) => a.id === 'BIAR')!;
  spawnCapturedAirfieldFacilities(c, biar, 'north', 'supplying');
  stageAirheadAircraft(c, 'BIAR', 'supplying');
  const bihn = c.airfields.find((a) => a.id === 'BIHN')!;
  bihn.airheadStage = 'fighter-ops'; bihn.stageNextHour = null;
  stageAirheadAircraft(c, 'BIHN', 'fighter-ops');
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  north.progressPct = 68;
  const south = c.fronts.find((f) => f.id === 'south')!;
  south.progressPct = 74;
  for (const fr of [north, south]) {
    const p = frontPosition(fr);
    for (const fm of c.formations) if (fm.frontId === fr.id && fm.kind === 'armour-column') { fm.x = p.x; fm.y = p.y; }
  }
  c.history.unshift(`${clk4.dateLabel} ${clk4.zuluTime} — [DEV STAGE 4] Akureyri (BIAR) fell to Soviets! Friendly diverts now restricted to BIKF, BIRK & BIIS.`);
  if (stageId === 'stage-4-akureyri') return c;

  // Stage 5: Last Stand at Hellisheiði Pass (90% to Reykjavík!)
  c.turn = 11;
  c.elapsedHours = 42;
  const clk5 = formatCampaignClock(c.elapsedHours);
  c.day = clk5.day;
  c.timeOfDay = clk5.timeOfDay;
  c.phase = 4;
  north.progressPct = 84;
  south.progressPct = 90;
  for (const fr of [north, south]) {
    const p = frontPosition(fr);
    for (const fm of c.formations) if (fm.frontId === fr.id && fm.kind === 'armour-column') { fm.x = p.x; fm.y = p.y; }
  }
  c.history.unshift(`${clk5.dateLabel} ${clk5.zuluTime} — [DEV STAGE 5] CRITICAL: Soviet spearhead at Hellisheiði Pass (~22 km from Reykjavík)!`);
  if (stageId === 'stage-5-last-stand') return c;

  // Stage 6: Reykjavík Captured -> Evacuation West to Greenland!
  if (stageId === 'stage-6-evac') {
    south.progressPct = 100;
    const birk = c.airfields.find((a) => a.id === 'BIRK')!;
    birk.owner = 'soviet'; birk.operational = false;
    c.status = 'defeat';
    c.statusReason = 'Soviet troops and armour captured Reykjavík (BIRK). Operation Last Watch ordered — take off from Keflavík and head West to Greenland!';
    c.history.unshift(`${clk5.dateLabel} ${clk5.zuluTime} — [DEV STAGE 6] REYKJAVÍK CAPTURED! Fly final Operation Last Watch evacuation West to Greenland.`);
    return c;
  }

  // Stage 7: NATO Victory Epilogue
  for (const tf of c.taskForces) {
    for (const s of tf.ships) if (LANDING_SHIP_IDS.has(s.typeId)) s.destroyed = true;
  }
  for (const fm of c.formations) {
    if (fm.kind !== 'airfield') for (const u of fm.units) u.destroyed = true;
  }
  c.score.shipsSunk = 9;
  c.score.vehiclesDestroyed = 24;
  c.score.airfieldsDisabled = 2;
  c.status = 'victory';
  c.statusReason = 'NATO VICTORY! High-tempo TSR-2 sorties shattered the Soviet landing craft and ground columns before they could reach Reykjavík. Surviving Northern Fleet warships have withdrawn northeast.';
  c.history.unshift(`${clk5.dateLabel} ${clk5.zuluTime} — [DEV STAGE 7] NATO VICTORY! Reykjavík saved and Northern Fleet withdrawing.`);
  return c;
}

export function loadSavedCampaign(): CampaignState | null {
  try {
    const raw = localStorage.getItem(CAMPAIGN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CampaignState;
    return parsed && parsed.version === 4 ? ensureCampaignAccounting(parsed) : null;
  } catch {
    return null;
  }
}

export function saveCampaign(c: CampaignState): void {
  try {
    localStorage.setItem(CAMPAIGN_STORAGE_KEY, JSON.stringify(c));
  } catch {
    /* ignore storage errors in private windows */
  }
}

export function clearSavedCampaign(): void {
  try {
    localStorage.removeItem(CAMPAIGN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
