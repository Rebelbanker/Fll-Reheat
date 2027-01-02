import type { SquadronOrder } from './squadronOrders';
import type { DifficultyId, CampaignTempoId } from './theater';
import type { FlightFile, RoutePoint } from './campaignFile';

// Core types, interfaces, and theater constants for Operation Northern Watch (March 1986) and expansion packs.

/** The id of a campaign: its folder in content/campaigns/, or in a mod. */
export type TheaterPackId = string;

export const EAST_COAST_X_M = 435_200;
export const TERRITORIAL_12NM_M = 12 * 1852; // 22,224 m Icelandic territorial waters limit
export const ENVELOPE_200NM_X_M = EAST_COAST_X_M + 200 * 1852; // 805,600 m

export type MissionKind = 'RECON' | 'ANTI-SHIP' | 'AIRFIELD-STRIKE' | 'SEAD' | 'GROUND-ATTACK' | 'EVACUATION' | 'FIGHTER-SWEEP';
export type FactionOwner = 'nato' | 'contested' | 'soviet';
export type AirheadStage = 'none' | 'seized' | 'supplying' | 'fighter-ops' | 'cratered';

/** Types that every campaign counts, even if none is there. */
export type CoreSovietAirId =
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
/** Any other aircraft of the game that a campaign puts on the enemy's side, such as the F-5Es of Red Flag. */
export type GuestAirId = string & {};
export type SovietAirTypeId = CoreSovietAirId | GuestAirId;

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

export type SovietAirInventory = Record<CoreSovietAirId, SovietAirWingEntry> & { [guest: GuestAirId]: SovietAirWingEntry | undefined };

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
  /** Id of the dropped bridge this vehicle waits at, because it cannot swim. */
  heldAtBridge?: string;
  /** It stands this far beside the road, in metres, to the right of its way if positive (columnOrders.ts). */
  offRoadM?: number;
  /** It stands by the road with a mechanical fault, this far along, until crews have mended it (campaign hour). */
  brokenDown?: { atPct: number; fixedHour: number };
  /** Number of manifested units already offloaded ashore from this vessel. */
  offloadedUnitsCount?: number;
  /** Fuel and ammunition aboard, in loads (see supply.ts), and trucks to carry them inland. */
  supplyLoads?: number;
  supplyTrucks?: number;
  /** A missile battery is aboard this supply ship. */
  carriesBattery?: boolean;
}

/** A ship's name without what stands after it in brackets: "Lira (Balzam SIGINT AGI)" is Lira. */
export const hullOf = (s: Pick<PersistentUnit, 'hullName' | 'typeId'>): string => (s.hullName ?? s.typeId).split(' (')[0]!;

export interface NavalTaskForce {
  id: string;
  name: string;
  role: 'amphibious' | 'kug' | 'carrier' | 'supply';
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
  /** When the last wave went ashore. */
  lastOffloadHour?: number;
  /** Campaign hour at which the unloaded landing ships leave. */
  leaveHour?: number;
  /** True once the unloaded landing ships have left. */
  goneHome?: boolean;
  ships: PersistentUnit[];
}

/** Soviet stores, counted in loads: what one column uses in a turn on the move. */
export interface CampaignSupply {
  /** At the beachhead and the airhead. */
  ashoreLoads: number;
  /** Trucks ashore that are not on the road yet. */
  truckPool: number;
  /** With each column. */
  atFront: Record<string, number>;
  /** Supply ships loading at home; at sea they are the task force `tf-supply`. */
  inPort: PersistentUnit[];
  sailHour: number;
}

/** A Soviet missile battery on its way to a site (see samSites.ts). */
export interface ComingBattery {
  id: string;
  /** Still to be flown in, or on the ground. */
  by: 'air' | 'sea';
  frontId: string;
  /** Airfield or port it comes through. */
  from: string;
  /** Hour of the next step: landed, or set up once it has a site. */
  dueHour: number;
  site?: { x: number; y: number; name: string; airfieldId?: string; routePct?: number };
}

/** Ships bringing the NATO relief. Where they are follows from the hour they are due. */
export interface NatoConvoy {
  id: string;
  name: string;
  /** In port, or past the hour it was due with nothing left to land. */
  landed: boolean;
  /** Has passed the waters where a Soviet submarine might have found it. */
  pastSubmarines?: boolean;
  ships: PersistentUnit[];
}

export interface CampaignBridge {
  /** 0 untouched, 1 dropped. */
  damage: number;
  /** Hours of engineers' work until heavy traffic can cross again; 0 while it stands. The clock runs only once a column has reached it. */
  workLeftH: number;
  /** Where the hole is, metres from the site's end 1. */
  gapAtM: number;
}

export interface GroundFront {
  id: string;
  name: string;
  /** 0 = East/SE landing zone (Reyðarfjörður / Hornafjörður), 100 = Reykjavík City (BIRK — CITY CAPTURED!). */
  progressPct: number;
  route: Array<{ name: string; x: number; y: number }>;
  /** NATO ground blocking strength (0 = NONE at campaign start — pure TSR-2 air defense!). */
  natoStrength: number;
  active: boolean;
  /** Road the column still loses to a blown stretch or a storm, percent of the whole: it stands until it has made this good. */
  delayPct?: number;
}

export interface GroundFormation {
  id: string;
  name: string;
  faction: 'soviet' | 'nato';
  kind: 'sam-battery' | 'armour-column' | 'airfield' | 'logistics' | 'site';
  frontId: string;
  airfieldId?: string;
  x: number;
  y: number;
  /** Persistent progress (0..100) along `frontId` Route 1 (tracks NATO eastward march & Wave 2 echelons). */
  routeProgressPct?: number;
  /** NATO: the river this column falls back to, or holds once it is over it (columnOrders.ts). */
  riverLine?: { bridgeId: string; pct: number; reached: boolean; /** When the first Soviet vehicles can be over it. */ crossingHour?: number };
  /** Optional campaign clock hour at which a wiped logistics convoy reconstitutes (+6h delay). */
  reconstituteAtHour?: number | null;
  /** For a missile battery beside the road: how far along the front's route it stands, in percent. */
  siteRoutePct?: number;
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
  /** Staged Soviet logistics progression: seized (VTA airlift) -> supplying (first tactical aircraft) -> fighter-ops (fighters ferried in) -> cratered. Which aircraft come is the theater pack's `airheadAir`. */
  airheadStage: AirheadStage;
  /** Campaign clock hour when an operational Soviet airhead advances to its next staging tier. */
  stageNextHour: number | null;
  /** Earliest campaign hour at which fighters can be based here: ground crews, fuel and weapons have to be flown in first. */
  fightersDueHour?: number | null;
  /** Campaign clock hour when Soviet engineers finish patching a cratered runway back to supplying. */
  repairCompleteHour: number | null;
  /** What a cut runway goes back to once it is mended, unless its fuel burned too (ADR-080). */
  stageBeforeCut?: AirheadStage;
  /** Hours remaining before attackers clear defenders and resolve this contested airfield siege. */
  siegeHoursLeft?: number | null;
  /** Attacking Soviet front axis during a contested airfield siege. */
  siegeAttackerFront?: string | null;
  /** Faction pressing a contested siege ('soviet' advancing west vs 'nato' liberating east). */
  siegeAttackerFaction?: 'soviet' | 'nato' | null;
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
  /** Optional pilot-designated specific unit aimpoint UID (Falcon 4.0 DMPI). */
  dmpiUid?: string;
  /** Display label of the designated DMPI aimpoint. */
  dmpiName?: string;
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
  /** What the player has told the other crews to attack; missing: the columns. */
  orders?: SquadronOrder;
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
  /** Optional pilot-designated specific target unit UID (DMPI aimpoint). */
  dmpiUid?: string;
  /** Display label of the designated DMPI aimpoint. */
  dmpiName?: string;
  /** True on the final one-way Evacuation sortie westbound to Greenland. */
  oneWay?: boolean;
  /** Primary target assignment for the mission. */
  primaryTarget?: TargetAssignment;
  /** Optional secondary/opportunity target assignment for the flight. */
  secondaryTarget?: TargetAssignment | null;
  /** The target has only been reported: targetX/Y is near it, and the flight has to find it. */
  approximate?: boolean;
  /** A flight of war.json can say how to go and who comes along (FlightFile). */
  via?: RoutePoint[];
  home?: RoutePoint[];
  with?: FlightFile['with'];
  onTimeS?: number;
}

/** A Soviet unit that somebody in the air found during a sortie. */
export interface UnitSighting {
  uid: string;
  source: 'seen' | 'radar' | 'warning-receiver' | 'fired';
  /** Who saw it, or who it shot at, in words that follow "by" or "at". */
  by?: string;
}

/** What NATO has on record about one Soviet unit. */
export interface IntelFix {
  /** Campaign hour it was last seen. */
  hour: number;
  source: UnitSighting['source'];
  by?: string;
}

/** How a lost TSR-2 of the relief squadron (DAGGER) is reported: it is not one of the player's squadron. */
export const RELIEF_TSR2_ID = 'tsr2-relief';

export interface SortieReport {
  missionId: string;
  kind: MissionKind;
  /** The briefed target, which the result is judged on. Without it any two kills are a success. */
  focusId?: string;
  dmpiUid?: string;
  /** Soviet units that the flight found (see campaign/intel.ts). */
  sightings?: UnitSighting[];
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
  /** Friendly aircraft types lost during the sortie, one entry each (e.g. ['lightning-f6']; RELIEF_TSR2_ID for the relief squadron's TSR-2s). The wingman is not among them. */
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
  /** Battle damage (0..100) the wingman brought home. */
  wingmanDamagePct?: number;
  /** Campaign focusId of the mission's secondary target for BDA credit. */
  secondaryTargetFocusId?: string | null;
  /** Subset of destroyedUids killed by non-player/non-wingman AI (NATO ground combat, Allied CAS, SEAD package, or Soviet ground/CAS) — persists without crediting player score/outcome. */
  aiDestroyedUids?: string[];
  /** Civilian ships the player sank, by name. */
  civilShipsSunk?: string[];
  /** Elapsed simulation duration of the sortie in seconds (used to avoid double-advancing columns between turns). */
  sortieDurationS?: number;
  /** In an exercise: who shot the player down, how often he was, and where he flew that is forbidden. */
  exercise?: { deaths: Array<{ by: string; back: boolean }>; trespassed: string[] };
  /** Seconds after the time over target at which the player's first bomb burst; negative is early. */
  firstBombLateS?: number;
  /** Live Soviet spearhead Route 1 progress observed at sortie end. */
  liveFrontProgressPct?: Partial<Record<string, number>>;
  /** Live NATO relief column Route 1 progress observed at sortie end. */
  liveNatoFrontProgressPct?: Partial<Record<string, number>>;
  /** Bridges dropped during the sortie, with the place of the hole. */
  bridgesDropped?: Array<{ id: string; gapAtM: number; byAi?: boolean }>;
  /** Hours the engineers need for each runway that was cut, by the unit's uid. */
  runwayRepairH?: Record<string, number>;
  /** Damage (0..1) of the bridges that were hit and still stand. */
  bridgeDamage?: Record<string, number>;
  /** Craters and wrecks that the flight leaves behind. */
  scars?: Array<Omit<BattleScar, 'h'>>;
  /** How far along Route 1 each surviving Soviet column vehicle had come at sortie end (percent), by uid. */
  liveUnitProgressPct?: Record<string, number>;
  /** Manifested embarked cargo UIDs physically landed onto Hornafjörður beach during live gameplay. */
  disembarkedCargoUids?: string[];
  /** True when the pilot toggled Unlimited Sandbox Mode in Briefing (skips Keflavik ordnance deduction). */
  sandboxUnlimited?: boolean;
}

export interface OrdnanceDepot {
  seaEagle: number;
  alarm: number;
  paveway: number;
  maverick: number;
  bl755: number;
  /** Modules of the JP233 runway dispenser, six to a jet. Saves from before it lack them. */
  jp233?: number;
  mc1000: number;
  skyflash: number;
  aim9l: number;
  redTop: number;
  /** Stocks that other weapons' files name ("supply.pool"), such as a mod's. */
  [pool: string]: number | undefined;
}


export interface StoryEventOutcome {
  id: string;
  title: string;
  category?: 'intel' | 'weather' | 'reinforcement' | 'crisis' | 'liberation';
  theaterEvent?: string;
  strategicImpact?: string;
  narrativeDispatch?: string;
}

/** How a sortie did against the target it was briefed for. */
export interface SortieResult {
  target: string;
  /** What had to be done, in words. */
  task: string;
  /** What was done to the target, in words; empty if nothing. */
  done: string;
  /** Hits that had nothing to do with the target. */
  bonus: string[];
  /** Civilian ships sunk, by name: with any of these the mission is no success. */
  civilians?: string[];
  aircraftLost: boolean;
  /** An exercise: who shot the player down on paper, and the forbidden area he flew through. */
  paperDeath?: string;
  trespass?: string;
}

/** One before-and-after line of the debrief. */
export interface DebriefChange {
  label: string;
  before: string;
  after: string;
  tone: 'good' | 'bad' | 'same';
}

export interface DebriefWingman {
  callsign: string;
  name: string;
  /** Missions flown with the player, this one included. */
  sorties: number;
  status: 'home' | 'damaged' | 'missing';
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
  /** The rest is there after a flown campaign sortie only, and holds nothing that NATO could not know. */
  result?: SortieResult;
  changes?: DebriefChange[];
  /** What it means for the next hours. */
  meaning?: string;
  /** Missile batteries found on this sortie. */
  located?: Array<{ id: string; text: string }>;
  /** What else came in by radar and from people on the ground. */
  meanwhile?: string[];
  wingman?: DebriefWingman;
}

/** Something NATO has heard about the war, by the campaign hour at which it did. */
export interface WarNews {
  hour: number;
  text: string;
  /** Worth stopping the clock for in the ops room. */
  big?: boolean;
  /** The player himself is asked for something: said even under radio silence. */
  asksUs?: boolean;
  x?: number;
  y?: number;
}

/** Something the fighting left on the ground (campaign/scars.ts). Kept short: hundreds of them go into every saved game. */
export interface BattleScar {
  /** 'crater', 'crash' (an aircraft that came down on land), or the ground target type whose wreck it is. */
  t: string;
  x: number;
  y: number;
  /** Compass heading of a wreck in degrees; radius of a crater in metres. */
  a: number;
  /** Campaign hour it was made. */
  h: number;
  /** The unit it was. */
  u?: string;
  /** On this airfield's ramps and runways: cleared away when the field is mended. */
  f?: string;
  /** A crater through a runway: broken concrete round it. */
  p?: true;
  /** Left behind, not hit: it never burned. */
  cold?: true;
}

/** What the war clock keeps from one step to the next (campaign/warClock.ts). */
export interface WarClock {
  news: WarNews[];
  /** When the player's last flight came home, and when the jet and crew can go again. */
  landedHour?: number;
  readyHour?: number;
  /** The home runway has been hit from the air: nothing takes off or lands there before this hour. */
  homeShutUntil?: number;
  /** The opening reconnaissance flight brought back its pictures. */
  reconDone?: boolean;
  secondBrigade?: boolean;
  /** Since when no Soviet column, landing or open airfield is left. */
  brokenSince?: number;
  /** Vehicles a column has just lost to the air; they slow it down until the hour given. */
  shock?: Partial<Record<string, { kills: number; untilHour: number }>>;
  /** Until when a column drives faster because it knows where the bombers are. */
  rush?: Partial<Record<string, number>>;
  /** Where each front was when the trucks last made their round. */
  frontAt?: Partial<Record<string, number>>;
}

export interface CampaignState {
  version: 4;
  war?: WarClock;
  /** Optional expansion pack id (omitted/undefined defaults cleanly to 'iceland-1986'). */
  packId?: TheaterPackId;
  seed: number;
  difficulty: DifficultyId;
  /** Strategic invasion intensity preset ('easy' | 'standard' | 'hard' | 'onslaught'). */
  campaignTempo?: CampaignTempoId;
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
  /** Nearest weather preset for the home airfield now; see campaignWeather.ts, which works it out from the seed and the clock. */
  weather: string;
  /** True when the player picked the weather (combat quick start), so the moving weather does not decide it. */
  weatherPicked?: boolean;
  /** Campaign hours at which the story sends a polar low over the home airfield. */
  polarLowHours?: number[];
  status: 'active' | 'victory' | 'stalemate' | 'defeat';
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
  /** Keflavík NAS Ordnance Supply Depot (deducted per sortie, restocked only where the theater pack has `timedDeliveries`). */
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
  /** Road bridges that have been hit, by site id: down while engineers still have `workLeftH` hours to do. The others stand untouched. */
  bridges?: Record<string, CampaignBridge>;
  /** Craters, wrecks and crash sites, oldest first. */
  scars?: BattleScar[];
  /** Soviet stores and trucks; old saves are filled in on load. */
  supply?: CampaignSupply;
  batteriesComing?: ComingBattery[];
  /** Batteries flown in so far; missing until the first is ordered. */
  batteriesFlown?: number;
  /** Batteries put aboard supply ships so far. */
  batteriesShipped?: number;
  /** Convoys bringing the NATO relief; empty where the pack brings it without ships. */
  natoConvoys?: NatoConvoy[];
  /** Soviet units NATO has found, by uid; everything counts as known where this is missing. */
  intel?: Record<string, IntelFix>;
  /** Whether the Soviets know there are TSR-2s in Iceland; missing where they do not react to it (old saves, Oslo). */
  sovietsKnowTsr2?: boolean;
  storyFlags?: Record<string, boolean | number | string>;
  triggeredEventIds?: string[];
  /** A war with a plan (war.json): unit groups that have arrived, flights flown, and goals an exercise has met, by number. */
  arrived?: string[];
  flightsFlown?: string[];
  /** Flights that brought the player home alive, and flights that did their task. */
  tally?: { survived: number; successes: number };
  /** Landing hour of the last flight, if the player was shot down on it in an exercise. */
  shotDownHour?: number | null;
  /** The entry of war.enemyAir that holds now, by its hour. */
  enemyAirHour?: number;
  goalsMet?: number[];
}

export interface CampaignClockInfo {
  day: number;
  dateLabel: string;
  zuluTime: string;
  timeOfDay: CampaignState['timeOfDay'];
  full: string;
}



export const LANDING_SHIP_IDS = new Set(['ship-alligator', 'ship-ropucha', 'ship-aist', 'ship-ondatra']);

export { NORTH_ROUTE, SOUTH_ROUTE, SOUTH_BEACH_FEEDER, REYKJAVIK_PORT_FEEDER, routeLengthKm } from './routes';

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
