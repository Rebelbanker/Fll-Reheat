import type { DifficultyId } from './theater';

// Core types, interfaces, and theater constants for Operation Northern Watch (March 1986).

export const CAMPAIGN_STORAGE_KEY = 'sf2.campaign.v4';
export const EAST_COAST_X_M = 435_200;
export const TERRITORIAL_12NM_M = 12 * 1852; // 22,224 m Icelandic territorial waters limit
export const ENVELOPE_200NM_X_M = EAST_COAST_X_M + 200 * 1852; // 805,600 m

export type MissionKind = 'RECON' | 'ANTI-SHIP' | 'AIRFIELD-STRIKE' | 'SEAD' | 'GROUND-ATTACK' | 'EVACUATION' | 'FIGHTER-SWEEP';
export type FactionOwner = 'nato' | 'contested' | 'soviet';
export type AirheadStage = 'none' | 'seized' | 'supplying' | 'fighter-ops' | 'cratered';

export type SovietAirTypeId =
  | 'yak-38'
  | 'ka-27'
  | 'tu-95'
  | 'tu-22m3'
  | 'tu-16k'
  | 'a-50'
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

export interface EmbarkedCargoUnit {
  uid: string;
  typeId: string;
  label?: string;
  wave: 1 | 2 | 3;
}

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
  /** Manifested ground/airlift units currently embarked aboard this landing ship or Ro-Ro transport. */
  embarkedUnits?: EmbarkedCargoUnit[];
  /** Number of manifested units already offloaded ashore from this vessel. */
  offloadedUnitsCount?: number;
}

export interface NavalTaskForce {
  id: string;
  name: string;
  role: 'amphibious' | 'kug' | 'carrier';
  x: number;
  y: number;
  destX: number;
  destY: number;
  /** Steaming speed in knots when underway (m/s = speedKt * 1852 / 3600). */
  speedKt?: number;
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
  /** Optional campaign clock hour at which a wiped logistics convoy reconstitutes (+6h delay). */
  reconstituteAtHour?: number | null;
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
  /** Hours remaining before Soviet attackers clear NATO defenders and secure this contested airfield. */
  siegeHoursLeft?: number | null;
  /** Attacking Soviet front axis during a contested airfield siege. */
  siegeAttackerFront?: 'north' | 'south' | null;
}

export interface PilotRecord {
  id: string;
  callsign: string;
  rank: string;
  name: string;
  isPlayer?: boolean;
  status: 'active' | 'mia';
  sorties: number;
  airKills: number;
  navalKills: number;
  groundKills: number;
  medals: string[];
}

export interface TargetAssignment {
  /** Target category / tactical role (e.g. 'ANTI-SHIP', 'SEAD', 'AIRFIELD-STRIKE', 'GROUND-ATTACK', 'CAP-SWEEP', 'RECON'). */
  kind: string;
  /** Display name of the target or target group. */
  name: string;
  /** World coordinates in ENU metres. */
  x: number;
  y: number;
  /** Optional campaign focus ID (taskForce.id, formation.id, airfield.id, or capZone.id). */
  focusId?: string;
  /** Concise tactical rationale / engagement condition. */
  detail: string;
}

export interface MaintenanceAirframe {
  id: string;
  callsign: string;
  readyAtHour: number;
  reason: string;
}

export interface SquadronState {
  name: string;
  homeBase: string;
  airframesAvailable: number;
  airframesMax: number;
  airframesLost: number;
  nextReplacementHour: number;
  sortieTempo: 'routine' | 'surge';
  roster?: PilotRecord[];
  maintenanceQueue?: MaintenanceAirframe[];
  /** Campaign hour at which the next replacement crew arrives, while the squadron is short of crews. */
  nextCrewHour?: number | null;
  /** Player crew fatigue percentage (0 = fresh, 100 = exhausted). */
  fatiguePct?: number;
  /** Consecutive 3h surge sorties flown without Crew Rest / Sleep. */
  consecutiveSorties?: number;
}

/** NATO aircraft in or supplying Iceland that the campaign counts. What is lost is not replaced. */
export type NatoAirId = 'lightning-f6' | 'e-3a' | 'c-141b' | 'c-130h' | 'vc10-c1';
export const NATO_TRANSPORT_IDS: readonly NatoAirId[] = ['c-141b', 'c-130h', 'vc10-c1'];

export interface NatoAirEntry {
  name: string;
  initial: number;
  available: number;
  lost: number;
}

export type NatoAirInventory = Record<NatoAirId, NatoAirEntry>;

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
  /** Primary target assignment for the mission. */
  primaryTarget?: TargetAssignment;
  /** Optional secondary/opportunity target assignment for the flight. */
  secondaryTarget?: TargetAssignment | null;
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
  /** Friendly aircraft types lost during the sortie, one entry each (e.g. ['lightning-f6']). The wingman is not among them. */
  destroyedBlueAirIds?: string[];
  /** Munitions expended during the sortie by weapon ID (e.g. { 'sea-eagle': 4, 'aim-9l': 1 }) for Keflavík Ordnance Depot tracking. */
  expendedWeapons?: Record<string, number>;
  /** Player airframe battle damage percentage (0..100) on recovery. */
  playerDamagePct?: number;
  /** Number of kills scored by the player's AI wingman during the sortie. */
  wingmanKills?: number;
  /** False when no wingman flew, so no crew logs the sortie. */
  wingmanFlew?: boolean;
  /** How many of the wingman's kills were aircraft. */
  wingmanAirKills?: number;
  /** How many of the wingman's kills were ground or naval targets (exact event count). */
  wingmanGroundKills?: number;
  /** True if the 3D AI wingman aircraft was shot down or lost during the sortie. */
  wingmanLost?: boolean;
  /** Campaign focusId of the mission's secondary target for BDA credit. */
  secondaryTargetFocusId?: string | null;
  /** Subset of destroyedUids killed by non-player/non-wingman AI (NATO ground combat, Allied CAS, SEAD package, or Soviet ground/CAS) — persists without crediting player score/outcome. */
  aiDestroyedUids?: string[];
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


export interface StoryEventOutcome {
  id: string;
  title: string;
  theaterEvent?: string;
  strategicImpact?: string;
  narrativeDispatch?: string;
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
  storyEventsTriggered?: StoryEventOutcome[];
}

export interface CampaignState {
  version: 4;
  seed: number;
  difficulty: DifficultyId;
  turn: number;
  day: number;
  /** Continuous campaign clock in hours since 14 MAR 1986 06:00Z. */
  elapsedHours: number;
  phase: 1 | 2 | 3 | 4;
  /** False on Turn 1 peacetime 200 NM shadowing; flips true once the fleet crosses 12 NM & Soviets seize Egilsstaðir (BIEG)! */
  hostilitiesOpen: boolean;
  /** True once the Soviet Northern Fleet ignores the 12 NM territorial waters limit and enters Icelandic waters. */
  territorialWatersBreached: boolean;
  /** The campaign clock only ever yields dawn, morning, afternoon or dusk; midday can be chosen in the combat quick start. */
  timeOfDay: 'dawn' | 'morning' | 'midday' | 'afternoon' | 'dusk';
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
  /** NATO aircraft counts: the Lightnings, the AWACS and the transports. */
  natoAir?: NatoAirInventory;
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
  storyFlags?: Record<string, boolean | number | string>;
  triggeredEventIds?: string[];
}

export interface CampaignClockInfo {
  day: number;
  dateLabel: string;
  zuluTime: string;
  timeOfDay: CampaignState['timeOfDay'];
  full: string;
}



export const LANDING_SHIP_IDS = new Set(['ship-alligator', 'ship-ropucha', 'ship-aist', 'ship-ondatra']);

export { NORTH_ROUTE, SOUTH_ROUTE, routeLengthKm } from './routes';


/** Progressive Soviet CAP ring descriptor (single source of truth for map overlays, briefing threats & AI CAP spawning). */
export interface SovietCapZone {
  id: string;
  label: string;
  aircraftLabel: string;
  x: number;
  y: number;
  radiusM: number;
  tier: 'carrier' | 'ferry' | 'forward' | 'barrier';
}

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
