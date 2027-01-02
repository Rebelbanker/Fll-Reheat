import type { ScenarioPackageDoctrine } from './packages';
import type { StoryEventDefinition } from './storyEvents';
import type { NatoAirId, SovietAirTypeId, SovietAirWingEntry } from './types';
import type { CampaignWords } from './words';

// What a campaign's folder holds (content/campaigns/<id>/, or mods/<mod>/campaigns/<id>/), once its files have been put together and checked by
// src/data/campaignLoader.ts. Types only. The ground itself (terrain, roads, runways, bridges) is the map's: see theaterMaps.ts.
// Places are metres east (x) and north (y) of the map's origin.

export type Place = readonly [x: number, y: number];

export interface MapBeacon {
  label: string;
  lat: number;
  lon: number;
}

/** The Soviet aircraft that move into captured airfields. */
export interface AirheadAir {
  /** With the first airlift. */
  supplying: ReadonlyArray<readonly [SovietAirTypeId, number]>;
  /** Once the field can support fighters. */
  fighterOps: ReadonlyArray<readonly [SovietAirTypeId, number]>;
  /** Added at the siege base once it can support fighters. */
  siege: ReadonlyArray<readonly [SovietAirTypeId, number]>;
  /** The most of a type that ever comes, over all airfields and the whole war. */
  limits: Partial<Record<SovietAirTypeId, number>>;
  /** Hours from the capture of a field to its first fighters, on the standard clock. 0: only the stages' own clocks count. */
  fightersAfterH: number;
  supplyingText: string;
  fighterText: string;
}

/** The Soviet air defence units on the ground, by the way they arrive (see samSites.ts for when and where). */
export interface GroundSams {
  /** Dropped with the paratroops. */
  dropped: readonly string[];
  /** Flown in to the airhead's battery. */
  airlifted: readonly string[];
  /** At the beach with the first wave, and with the second. */
  beach: readonly string[];
  beachSecond: readonly string[];
  /** Every later battery, by air or in a supply ship. */
  followOn: readonly string[];
  /** Batteries that come in supply ships, over the whole war. */
  shipped: number;
}

export interface CargoUnitFile { uid: string; type: string; label?: string; wave: 1 | 2 | 3 }

export interface ShipFile {
  uid: string;
  type: string;
  name: string;
  /** Place in the formation, metres east and north of its centre. */
  at: Place;
  /** What it puts ashore. Only landing ships have this. */
  cargo?: CargoUnitFile[];
}

export interface TaskForceFile {
  name: string;
  role: 'amphibious' | 'kug' | 'carrier';
  speedKt: number;
  /** Where it is on the first day, where it is when the shooting starts, and where it ends up. */
  start: Place;
  atWar: Place;
  station: Place;
  /** Where it moves instead once the Soviets know they have TSR-2s to fear. `picket` is how far out its radar ship goes. */
  whenWary?: { at: Place; station: Place; picket?: Place };
  ships: ShipFile[];
}

export interface NatoSamFile {
  id: string;
  name: string;
  front: string;
  airfield: string;
  x: number;
  y: number;
  units: Array<{ uid: string; type: string; name: string; at: Place; headingDeg: number }>;
}

/** The three groups of an invasion fleet: landing ships, missile ships, carrier or escorts. */
export const FLEET_IDS = ['tf-deso', 'tf-kug', 'tf-kpug'] as const;
export type FleetId = (typeof FLEET_IDS)[number];

export interface CampaignForces {
  airfields: Record<string, { name: string; x: number; y: number }>;
  /** NATO's share of the air on the first day, in percent. */
  airSuperiorityPct: number;
  natoAir: Record<NatoAirId, { name: string; count: number }>;
  natoSams: NatoSamFile[];
  sovietAir: Record<SovietAirTypeId, { label: string; group: SovietAirWingEntry['group']; base: string; count: number }>;
  /** True: the first TSR-2s over the fleet are a surprise, and the Soviets change their plans after it. */
  sovietsReactToTsr2: boolean;
  /** In this order. The war of a landing is written around the three of FLEET_IDS; any other war has the groups it likes. */
  fleet: Record<string, TaskForceFile>;
  supplyShips: string[];
  /** Vehicles of the paratroops' column, and the gun they set up at the airfield. */
  paratroops: { column: string[]; airfieldGun: string };
  truckEscort: string;
  airheadAir: AirheadAir;
  sams: GroundSams;
  /** Who flies with the player. */
  strikePackage: ScenarioPackageDoctrine;
}

// ---- war.json: how the war goes (ADR-144) ----
// Without this file a campaign is a landing, as in Iceland: a fleet arrives after twelve hours, paratroops take an airfield, landing ships put an
// army ashore, NATO troops come to the rescue, and a ceasefire ends it after six days. With it, every one of those parts can be left out or
// replaced. The code calls the two sides "nato" (the player's) and "soviet" (the other one) whatever `sides` says they are called.

/** What a side is called in everything the player reads. `name` stands for "NATO" and "Soviet", `people` for "the Soviets". */
export interface SideName { name: string; people?: string }

/** A road that is fought over, or any other line along which two forces move towards each other. */
export interface FrontFile {
  id: string;
  /** "The Coast Road". */
  name: string;
  /** "Coast", as in "Coast column". */
  short: string;
  /** "Coastal", as in "Coastal Front". Left out, the same as `short`. */
  long?: string;
  /** One of the map's own roads, or places from the enemy's end to the player's: [x, y, name]. */
  road: 'north' | 'south' | ReadonlyArray<readonly [x: number, y: number, name: string]>;
  /** Percent of the road that is the enemy's when the shooting starts. */
  startPct?: number;
  /** The enemy drives forward (the default), or stands and defends what he has. */
  enemy?: 'attacks' | 'holds';
  /** Airfield at the enemy's end. */
  base?: string;
  /** Airfields along it that the enemy takes on his way, and those that the player's side takes on its own. */
  enemyTakes?: string[];
  ownTakes?: string[];
}

/** Anything that stands or drives on the ground. */
export interface UnitGroupFile {
  id: string;
  name: string;
  side: 'enemy' | 'own';
  /** column: drives along its front. sam: a missile battery. site: stands where it is and is there to be bombed. */
  kind: 'column' | 'sam' | 'site';
  /** For a column: its front. */
  front?: string;
  /** Where it stands; a battery or a site at an airfield may name that instead. A column starts at the line its front starts at. */
  at?: Place;
  airfield?: string;
  /** Hour of the war at which it arrives. Left out, it is there from the start. */
  fromHour?: number;
  /** Hour at which it goes again. */
  untilHour?: number;
  /** Instead of `at`: one of these, another one in every new campaign. */
  oneOf?: Place[];
  /** Own columns: what they add to the strength of the front, in percent. */
  strength?: number;
  units: Array<string | { type: string; name?: string; at?: Place; headingDeg?: number }>;
  /** News when it arrives. */
  news?: string;
}

/** Something that wins or loses the war. Everything that is named in one goal has to be true. */
export interface GoalFile {
  /** As the player reads it: "Destroy the convoy". */
  text: string;
  /** A unit group, a group of ships or an airfield by id; or all enemy "ships", "columns", "sams", "sites" or "airfields". */
  destroy?: string;
  /** How much of it: 0.5 is half. Left out, all of it. */
  share?: number;
  /** An airfield in the player's hands, or in the enemy's. */
  ownField?: string;
  enemyField?: string;
  /** How far the enemy is along a front, in percent. */
  front?: { id: string; atLeast?: number; atMost?: number };
  airKills?: number;
  sorties?: number;
  /** Flights of `flights` that have been flown; "all" of them. */
  flights?: number | 'all';
  /** Flights from which the player came home without being shot down, and flights that did what they were sent to do. */
  survived?: number;
  successes?: number;
  /** Fewer aircraft left than this. */
  airframesBelow?: number;
  /** From this hour of the war. */
  hour?: number;
  /** A flag that a story event has set. */
  flag?: string;
}

/** What `destroy` can name besides an id. */
export const TARGET_GROUPS: readonly string[] = ['ships', 'airfields', 'columns', 'sams', 'sites'];

/** A flight with a briefing of its own. */
export interface FlightFile {
  id: string;
  kind: 'RECON' | 'ANTI-SHIP' | 'AIRFIELD-STRIKE' | 'SEAD' | 'GROUND-ATTACK' | 'FIGHTER-SWEEP';
  title: string;
  summary: string;
  briefing: string;
  /** A unit group, a group of ships or an airfield by id, or a place. */
  target: string | Place;
  targetName?: string;
  /** Start of the attack run. Left out, it is worked out. */
  ip?: Place;
  loadout?: string;
  transitAltFt?: number;
  /** Hours of the war between which it can be flown. */
  fromHour?: number;
  untilHour?: number;
  /** Flights that have to be flown first. */
  after?: string[];
  /** Places to fly over on the way in, and on the way home. */
  via?: RoutePoint[];
  home?: RoutePoint[];
  /** Who comes along; the player can still change it, except `pair`: two more bombers, who attack the same target from another side just after him. Left out, the game decides. An empty list: nobody. */
  with?: Array<'wingman' | 'sead' | 'escort' | 'pair'>;
  /** The first bomb has to burst within this many seconds of the time over target. */
  onTimeS?: number;
  /** An extra flight, which counts for no goal: it is there for a few hours after a flight on which the player was shot down. */
  when?: 'shot-down';
}

/** [metres east, metres north, name, height in feet]. */
export type RoutePoint = [number, number, string, number];

/** Exercise: what range control and the crew do about somebody who was shot down. */
export interface RangeFile {
  /** What the crew is called on the radio, and who watches them. */
  callsign: string;
  control: string;
  /** Where the dead come back alive. */
  backAt: { at: Place; name: string };
  /** Nobody flies here. */
  keepOut?: Array<{ at: Place; radiusKm: number; name: string }>;
}

export interface SquadronFile {
  id: string;
  name: string;
  /** Airfield it flies from. */
  base: string;
  /** Line under its name. */
  note?: string;
  airframes?: number;
}

export interface WarFile {
  /** exercise: nobody is really lost. Whatever was hit is there again the next morning; the score stays. */
  kind?: 'war' | 'exercise';
  sides?: { enemy: SideName; own: SideName };
  /** Hour at which the shooting starts: 12 when left out, 0 for a war that is already going on. */
  startsAtHour?: number;
  /** Hour at which it ends, whatever happens: 144 when left out, null for never. */
  endsAtHour?: number | null;
  atTheEnd?: 'ceasefire' | 'victory' | 'defeat';
  /** The paratroops, the landing and everything that comes with them. */
  landing?: boolean;
  /** The NATO brigades that come to the rescue. */
  relief?: boolean;
  /** Without relief: the hour from which allied fighters and strike aircraft fly along. null: never. */
  alliesFromHour?: number | null;
  /** False: the enemy's columns never run short of fuel. */
  enemySupply?: boolean;
  /** Left out: the two roads of a landing. An empty list: no war on the ground. */
  fronts?: FrontFile[];
  /** Who holds an airfield on the first day, and what the enemy does there. Airfields that are not named are the player's side's. */
  airfields?: Record<string, { side: 'enemy' | 'own'; stage?: 'seized' | 'supplying' | 'fighter-ops' }>;
  units?: UnitGroupFile[];
  /** Left out: the goals of a landing. `win` needs all of its goals, `lose` any one. */
  goals?: { win: GoalFile[]; lose?: GoalFile[]; won?: string; lost?: string; ended?: string };
  flights?: FlightFile[];
  /** True: nothing but these flights, as long as there is one to fly. */
  onlyFlights?: boolean;
  /** The player picks one, if there is more than one. */
  squadrons?: SquadronFile[];
  /** How many aircraft the enemy flies from an hour on, by type. Each entry replaces the one before. `over`: where its pairs wait,
   *  in another order in every new campaign; left out, in front of what they guard. */
  enemyAir?: Array<{ fromHour: number; aircraft: Record<string, number>; over?: Place[] }>;
  /** True: the clock goes on to the next flight of `flights` by itself. */
  jumpToFlights?: boolean;
  /** Exercise: hits on aircraft are only counted, and range control says who is dead. Left out, weapons kill as in a war. */
  range?: RangeFile;
  /** Exercise: the hour (Zulu) at which everything is put back. */
  resetsAtZulu?: number;
}

export interface CampaignFile {
  id: string;
  /** "Operation Northern Watch", and the short name beside it: "Iceland 1986". */
  name: string;
  shortName: string;
  /** Squadron and base; the game puts the first day after it. */
  subtitle: string;
  blurb: string;
  /** The first day, "1986-03-14". The war clock, the moon, the season and the stars go by it. */
  date: string;
  /** A map the game has: see theaterMaps.ts. */
  map: string;
  /** A climate by name. Left out, the map's own climate for the date. */
  climate?: string;
  /** Its place in the list on the start screen. */
  order?: number;
  capitalName: string;
  squadron: string;
  /** Only a landing needs the last four; they are '' where there are none. */
  bases: { home: string; capital: string; airhead: string; beachhead: string; siege: string; reserve: string };
  fronts: { north: string; south: string };
  evacuation: { id: string; title: string; summary: string; briefing: string; targetName: string; target: Place; then: { bearingDeg: number; distanceNm: number } };
  awacsBase: string;
  bullseye: MapBeacon;
  radarSites: MapBeacon[];
  /** Where the Soviet supply ships come onto the plot, on their way from home to the beachhead. */
  supplyFrom: Place;
  /** Sea road of the NATO relief convoys, ending at the port. Without one the relief arrives on the clock alone. */
  reliefSeaRoute?: Place[];
  /** Weapons and spare aircraft flown in every so many hours. Null: the squadron starts the war fully stocked and nothing more comes. */
  deliveriesEveryHours: number | null;
  /** The campaign this one carries on from: its crews come along, and get this medal. */
  follows?: { campaign: string; medal: string };
  /** Where the history comes from. Shown to nobody, read by whoever works on the file. */
  sources?: string[];
  forces: CampaignForces;
  words: Partial<CampaignWords>;
  story: StoryEventDefinition[];
  war?: WarFile;
}
