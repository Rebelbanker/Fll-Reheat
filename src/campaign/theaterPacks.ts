import type { Airfield } from '../data/airfieldLoader';
import { builtInCampaigns } from '../data/campaigns';
import { climateForDate, registerClimatePreset } from '../sim/season';
import { dateLabel, parseCampaignDate, type CampaignDate } from './calendar';
import type { CampaignFile, CampaignForces, FrontFile, MapBeacon, Place, SquadronFile } from './campaignFile';
import { warPlanOf, type WarPlan } from './warDefaults';
import type { StoryEventDefinition } from './storyEvents';
import { THEATER_MAPS, type TheaterMap } from './theaterMaps';
import type { TheaterPackId } from './types';
import { DEFAULT_WORDS, WORDS_WITHOUT_A_LANDING, fill, fillWords, type CampaignWords, type ChapterId } from './words';

export type { AirheadAir, GroundSams } from './campaignFile';
export type { TheaterMapBounds } from './theaterMaps';

// Every campaign the game knows: the ones in content/campaigns/, and those of the player's mods. Each is a map (theaterMaps.ts) with a campaign
// file laid over it. Nothing else in the game may ask for a campaign by name: what differs between campaigns is a field here, in the file's
// `forces` or in its `words`.

export const DEFAULT_CAMPAIGN_ID: TheaterPackId = 'iceland-1986';
const SAVE_KEY = 'sf2.campaign.v5';

const xy = (p: Place): { x: number; y: number } => ({ x: p[0], y: p[1] });

export interface TheaterPackDescriptor extends Omit<TheaterMap, 'id' | 'routes'> {
  id: TheaterPackId;
  /** True when it came with a mod. */
  fromMod: boolean;
  mapId: TheaterMap['id'];
  /** True on the map of Iceland. Only for what belongs to the ground: bridges, glaciers, road surfaces, how the map is drawn. */
  isIceland: boolean;
  operation: string;
  title: string;
  shortTitle: string;
  subtitle: string;
  blurb: string;
  /** The first day of the war. */
  start: CampaignDate;
  homeBase: string;
  capitalBase: string;
  capitalName: string;
  capitalX: number;
  capitalY: number;
  /** Where the paratroops land ('BIEG' in Iceland, 'ENRY' in Oslo). */
  airheadBase: string;
  /** Where the landing ships unload ('BIHN' in Iceland, 'ENTO' in Oslo). */
  beachheadBase: string;
  /** The airfield on the northern road that is liable to siege ('BIAR' in Iceland, 'ENKJ' in Oslo). */
  siegeBase: string;
  /** Reserve airfield in the west ('BIIS' in Iceland, 'ENNO' in Oslo). */
  westernBase: string;
  squadronName: string;
  /** Which of the campaign's squadrons this is, if it has more than the one. */
  squadronId?: string;
  /** How many TSR-2s it has, where the campaign says so. */
  airframes?: number;
  fronts: readonly FrontDef[];
  /** How the war goes: war.json, or a landing. */
  war: WarPlan;
  evacId: string;
  evacThen: CampaignFile['evacuation']['then'];
  evacTitle: string;
  evacSummary: string;
  evacBriefing: string;
  evacTargetName: string;
  evacTargetX: number;
  evacTargetY: number;
  awacsOrbitBase: string;
  bullseye: MapBeacon;
  gciSites: readonly MapBeacon[];
  supplySeaPoint: { x: number; y: number };
  reliefSeaRoute?: ReadonlyArray<{ x: number; y: number }>;
  timedDeliveries: { everyHours: number } | null;
  airheadAir: CampaignForces['airheadAir'];
  sams: CampaignForces['sams'];
  /** An aircraft carrier sails with the fleet. */
  hasCarrier: boolean;
  forces: CampaignForces;
  words: CampaignWords;
  story: readonly StoryEventDefinition[];
  follows: CampaignFile['follows'] | null;
}

/** A road that is fought over, from where the enemy starts on it to what lies at its end. */
export interface FrontDef {
  id: string;
  title: string;
  route: TheaterMap['routes']['north'];
  /** The map's own road that it follows, for what belongs to the ground: bridges and road surfaces. null: a way of the campaign's own. */
  mapRoad: 'north' | 'south' | null;
  /** "North", as in "North column", and "Northern", as in "Northern Front". */
  short: string;
  long: string;
  axis: string;
  road: string;
  place: string;
  /** Airfield where the enemy's side of it starts, or ''. */
  base: string;
  /** Airfields along it that the enemy besieges on the way, and those that NATO can take back. */
  besieges: readonly string[];
  frees: readonly string[];
  /** The enemy comes ashore here: naval guns help him, and what his ships land comes this way. */
  bySea: boolean;
  /** Keeps the dice of two fronts apart. */
  dice: number;
  reliefName: string;
  secondName: string;
  /** The enemy stands here and does not drive forward. */
  holds: boolean;
}

const NO_FRONT: FrontDef = {
  id: '', title: '', route: [], mapRoad: null, short: '', long: '', axis: '', road: '', place: '', base: '', besieges: [], frees: [], bySea: false, dice: 0, reliefName: '', secondName: '', holds: false,
};

/** What a front is called and where it runs. A unit of no front gets an empty one. */
export const frontDef = (c: { packId?: string | null }, id: string): FrontDef => {
  const { fronts } = theaterPackById(c.packId);
  return fronts.find((f) => f.id === id) ?? fronts[fronts.length - 1] ?? NO_FRONT;
};

/** The front that the paratroops, and the one that the landing ships, feed. */
export const airFront = (pack: Pick<TheaterPackDescriptor, 'fronts'>): string => (pack.fronts.find((f) => !f.bySea) ?? NO_FRONT).id;
export const seaFront = (pack: Pick<TheaterPackDescriptor, 'fronts'>): string => (pack.fronts.find((f) => f.bySea) ?? NO_FRONT).id;

/** The two roads of a landing: paratroops on the first, landing ships on the second. */
function landingFronts(f: CampaignFile, routes: TheaterMap['routes'], w: CampaignWords): FrontDef[] {
  return [
    {
      id: 'north', title: f.fronts.north, route: routes.north, mapRoad: 'north', short: 'North', long: 'Northern', axis: w.northAxis, road: w.northRoad, place: w.northPlace,
      base: f.bases.airhead, besieges: [f.bases.siege], frees: [f.bases.siege, f.bases.airhead], bySea: false, dice: 1,
      reliefName: 'Royal Marines 45 Commando Relief Group (Route 1 North)', secondName: 'NATO 2nd Brigade Port Echelon (Route 1 North)', holds: false,
    },
    {
      id: 'south', title: f.fronts.south, route: routes.south, mapRoad: 'south', short: 'South', long: 'Southern', axis: w.southAxis, road: w.southRoad, place: w.southPlace,
      base: f.bases.beachhead, besieges: [], frees: [f.bases.beachhead], bySea: true, dice: 2,
      reliefName: '2nd Marine / RM Relief Column (Route 1 South)', secondName: 'NATO 2nd Brigade Port Echelon (Route 1 South)', holds: false,
    },
  ];
}

/** The fronts of war.json. */
const ownFronts = (list: readonly FrontFile[], routes: TheaterMap['routes']): FrontDef[] => list.map((f, i) => {
  const long = f.long ?? f.short;
  const route = typeof f.road === 'string' ? routes[f.road] : f.road.map(([x, y, name]) => ({ x, y, name }));
  return {
    id: f.id, title: f.name, route, mapRoad: typeof f.road === 'string' ? f.road : null, short: f.short, long, axis: `${long} Axis`, road: f.name, place: `${f.base ?? f.name} / ${f.short}`,
    base: f.base ?? '', besieges: f.enemyTakes ?? [], frees: f.ownTakes ?? [], bySea: false, dice: i + 1,
    reliefName: `NATO Relief Column (${f.name})`, secondName: `NATO Second Column (${f.name})`, holds: f.enemy === 'holds',
  };
});

/** "Hornafjörður / Höfn (SE Coast)" is Hornafjörður. */
export const placeName = (airfield: string): string => airfield.split(/ \(| \/ /)[0]!;

/** The campaign's own words over the plain ones, with every name that never changes filled in. */
function wordsOf(f: CampaignFile): CampaignWords {
  // Nobody lands in a war that is not a landing.
  const own = f.war?.landing === false ? WORDS_WITHOUT_A_LANDING : {};
  const w: CampaignWords = { ...DEFAULT_WORDS, ...own, ...f.words, chapters: { ...DEFAULT_WORDS.chapters, ...own.chapters } };
  for (const [id, chapter] of Object.entries(f.words.chapters ?? {})) w.chapters[id as ChapterId] = { ...w.chapters[id as ChapterId], ...chapter };
  const names: Record<string, string> = {
    homeId: f.bases.home, capital: f.capitalName, capitalId: f.bases.capital, airheadId: f.bases.airhead, beachheadId: f.bases.beachhead,
    airhead: placeName(f.forces.airfields[f.bases.airhead]?.name ?? ''), beachhead: placeName(f.forces.airfields[f.bases.beachhead]?.name ?? ''),
    operation: f.name, shortName: f.shortName, squadron: f.squadron,
  };
  // In this order, because a later name may be made of an earlier one.
  for (const [name, word] of [['home', 'homeName'], ['country', 'country'], ['area', 'area'], ['coverArea', 'coverArea'], ['fleet', 'fleet'], ['bomberHome', 'bomberHome'], ['patrolSea', 'patrolSea'], ['evacuateTo', 'evacuateTo']] as const) {
    names[name] = fill(w[word], names);
  }
  return fillWords(w, names);
}

/** Lay a campaign file over its map. The file has been checked by src/data/campaignLoader.ts. */
export function packFromFile(f: CampaignFile, fromMod = false): TheaterPackDescriptor {
  const { id: mapId, routes, ...map } = THEATER_MAPS[f.map]!;
  const start = parseCampaignDate(f.date)!;
  let climateId = f.climate;
  if (!climateId) {
    const climate = climateForDate(map.climateId, start);
    registerClimatePreset(climate);
    climateId = climate.id;
  }
  const capital = f.forces.airfields[f.bases.capital]!;
  const words = wordsOf(f);
  const war = warPlanOf(f.war);
  return {
    ...map,
    id: f.id,
    fromMod,
    mapId,
    isIceland: mapId === 'iceland',
    climateId,
    operation: f.name,
    title: `${f.name} — ${f.shortName}`,
    shortTitle: f.shortName,
    subtitle: `${f.subtitle} · ${dateLabel(start)}`,
    blurb: f.blurb,
    start,
    homeBase: f.bases.home,
    capitalBase: f.bases.capital,
    capitalName: f.capitalName,
    capitalX: capital.x,
    capitalY: capital.y,
    airheadBase: f.bases.airhead,
    beachheadBase: f.bases.beachhead,
    siegeBase: f.bases.siege,
    westernBase: f.bases.reserve,
    squadronName: f.squadron,
    fronts: f.war?.fronts ? ownFronts(f.war.fronts, routes) : war.landing ? landingFronts(f, routes, words) : [],
    war,
    evacId: f.evacuation.id,
    evacThen: f.evacuation.then,
    evacTitle: f.evacuation.title,
    evacSummary: f.evacuation.summary,
    evacBriefing: f.evacuation.briefing,
    evacTargetName: f.evacuation.targetName,
    evacTargetX: f.evacuation.target[0],
    evacTargetY: f.evacuation.target[1],
    awacsOrbitBase: f.awacsBase,
    bullseye: f.bullseye,
    gciSites: f.radarSites,
    supplySeaPoint: xy(f.supplyFrom),
    ...(f.reliefSeaRoute ? { reliefSeaRoute: f.reliefSeaRoute.map(xy) } : {}),
    timedDeliveries: f.deliveriesEveryHours === null ? null : { everyHours: f.deliveriesEveryHours },
    airheadAir: f.forces.airheadAir,
    sams: f.forces.sams,
    hasCarrier: Object.values(f.forces.fleet).some((tf) => tf.ships.some((s) => s.type === 'ship-kiev')),
    forces: f.forces,
    words,
    story: f.story,
    follows: f.follows ?? null,
  };
}

/** The same campaign in one of its squadrons: another name, another home and, if the file says so, its own number of aircraft. */
function inSquadron(f: CampaignFile, s: SquadronFile | undefined, id: TheaterPackId, fromMod: boolean): TheaterPackDescriptor {
  if (!s) return packFromFile(f, fromMod);
  const words = s.base === f.bases.home ? f.words : { ...f.words, homeName: placeName(f.forces.airfields[s.base]!.name) };
  const pack = packFromFile({ ...f, squadron: s.name, bases: { ...f.bases, home: s.base }, words }, fromMod);
  return { ...pack, id, squadronId: s.id, ...(s.airframes ? { airframes: s.airframes } : {}) };
}

/** Every campaign by its id, and the same one in each of its squadrons as "id@squadron". The plain id is the first squadron. */
const packs = new Map<TheaterPackId, TheaterPackDescriptor>();
const variants = new Map<TheaterPackId, TheaterPackDescriptor>();
function addPack(f: CampaignFile, fromMod: boolean): TheaterPackDescriptor {
  const { squadrons } = warPlanOf(f.war), pack = inSquadron(f, squadrons[0], f.id, fromMod);
  packs.set(f.id, pack);
  for (const s of squadrons) variants.set(`${f.id}@${s.id}`, inSquadron(f, s, `${f.id}@${s.id}`, fromMod));
  return pack;
}
for (const f of builtInCampaigns()) addPack(f, false);

/** The campaign without its squadron. */
export const campaignIdOf = (id?: string | null): TheaterPackId => (id ?? DEFAULT_CAMPAIGN_ID).split('@')[0]!;

/** Every campaign, in the order of the start screen: the game's own, then those of mods. */
export const theaterPacks = (): readonly TheaterPackDescriptor[] => [...packs.values()];

export const isTheaterPackId = (v: unknown): v is TheaterPackId => typeof v === 'string' && (packs.has(v) || variants.has(v));

/** A campaign by its name; the default one when there is no such campaign, for instance because its mod has gone. */
export function theaterPackById(id?: string | null): TheaterPackDescriptor {
  const known = id ?? DEFAULT_CAMPAIGN_ID;
  return packs.get(known) ?? variants.get(known) ?? packs.get(campaignIdOf(known)) ?? packs.get(DEFAULT_CAMPAIGN_ID)!;
}

/** Put a mod's campaign in the game, or take it out again. The game's own campaigns stay. */
export function addModCampaign(f: CampaignFile): TheaterPackDescriptor {
  return addPack(f, true);
}
export function removeModCampaign(id: TheaterPackId): void {
  if (!packs.get(id)?.fromMod) return;
  packs.delete(id);
  for (const v of [...variants.keys()]) if (campaignIdOf(v) === id) variants.delete(v);
}

/** How far off the map's sea side a ship is, in nautical miles: at least one. */
export const nmOffshore = (pack: TheaterPackDescriptor, x: number, y: number): number =>
  Math.max(1, Math.round((pack.seaSide === 'east' ? x - pack.coastLineRefM : pack.coastLineRefM - y) / 1852));

/** Where a campaign's progress is kept. By its own name also when its mod is switched off, so that it never lands on another campaign's. */
export const packStorageKey = (id?: string | null): string => (campaignIdOf(id) === DEFAULT_CAMPAIGN_ID ? SAVE_KEY : `${SAVE_KEY}.${campaignIdOf(id)}`);

/** The campaign that carries on from this one, if there is one. */
export const sequelOf = (id?: string | null): TheaterPackDescriptor | null => theaterPacks().find((p) => p.follows?.campaign === campaignIdOf(id)) ?? null;

/** Merge loaded pack airfields with built-in historical airfields (preserving closed 1986 runways like ENFB Fornebu). */
export function mergePackAirfields(
  loaded?: readonly Airfield[] | null,
  builtin?: readonly Airfield[] | null,
): readonly Airfield[] | null {
  if (!loaded?.length) return builtin ?? null;
  if (!builtin?.length) return loaded;
  const loadedIds = new Set(loaded.map((a) => a.id));
  const missingHistorical = builtin.filter((b) => !loadedIds.has(b.id));
  return missingHistorical.length > 0 ? [...loaded, ...missingHistorical] : loaded;
}
