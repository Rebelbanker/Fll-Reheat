// The quick-start choices (aircraft, weather, where to start, fuel, graphics) and how they turn into the game's options.
//
// Pure TypeScript: no DOM, no three.js. The mission screen (src/ui/missionScreen.ts) shows these choices; main.ts reads the options this
// module produces, which are the same URL options the game has always had (`weather=`, `clouds=`, `end=` and so on), so a link with
// options in it and a click on the screen do exactly the same thing.
import { airfieldById } from '../data/airfields';
import { DIFFICULTY_PRESETS, type DifficultyId } from '../campaign/theater';
import { DEFAULT_TIME_OF_DAY_ID, timeOfDayPreset } from '../sim/timeOfDay';
import { WEATHER_PRESETS, DEFAULT_WEATHER_ID, type WeatherState } from '../sim';
import {
  DEFAULT_REALISM, applyRealismParams, realismFromParams, sanitizeRealism,
  type RealismSettings,
} from './realism';

/** Player-flyable aircraft available in both Operation Northern Watch Campaign and Quick Start / Free Flight. */
export interface AircraftChoice {
  id: string;
  name: string;
  /** One plain sentence on what it is. */
  blurb: string;
}
export interface AircraftSkinChoice {
  id: string;
  name: string;
  blurb: string;
}

export const AIRCRAFT_SKINS: Record<string, AircraftSkinChoice[]> = {
  'tsr2-gr3a': [
    { id: '617-arctic', name: '617 Sqn "Dambusters" Arctic Camo', blurb: 'White & dark green RAF winter camouflage tailored for Iceland operations.' },
    { id: '16-sqn', name: '16 Sqn RAF Germany Camo', blurb: 'Classic Cold War RAF Dark Green / Dark Sea Grey tactical strike scheme.' },
    { id: '41-sqn', name: '41 Sqn Tactical Grey', blurb: 'Low-visibility North Atlantic maritime & air-defence grey.' },
    { id: '2-sqn', name: 'II(AC) Sqn RAFG 1980s', blurb: '1980s RAF Germany reconnaissance & strike squadron markings.' },
  ],
};

export const AIRCRAFT_CHOICES: AircraftChoice[] = [
  {
    id: 'tsr2',
    name: 'BAC TSR-2 GR.2',
    blurb: 'Upgraded 1986 British supersonic strike-fighter: twin Olympus reheat engines, TFR, Blue Vixen radar, AI WSO backseat, 4 wing pylons, 2 cheek pod stations (TIALD & Sky Shadow), 6 internal bay stations, 2 wingtip AIM-9 rails, no gun.',
  },
  {
    id: 'tsr2-gr3a',
    name: 'BAC TSR-2 GR.3A (2017 SF2 Port)',
    blurb: 'Sundowner TSR2_2017 Strike Fighters 2 port: upgraded 150.7 kN Olympus 22R-320A engines, imported 3D SF2 cockpit, 4 selectable RAF squadron liveries, and ported SF2 weapons.',
  },
  {
    id: 'f-4j',
    name: 'McDonnell Douglas F-4J Phantom II',
    blurb: 'USMC VMFA-232 Red Devils Phantom II (ported SF2 3D model): twin J79-GE-10B afterburning engines, Mach 2.23, 4 recessed Sparrow/Sky Flash wells, 4 AIM-9L rails and 5 strike pylons.',
  },
];

/**
 * Where the flight starts: 'auto' (a runway at the chosen airfield, the end facing the wind), 'air' (already flying, over a start place), or a
 * runway end's number as painted ("10", "28", "05L"), which must be one of the chosen airfield's ends.
 */
export type StartMode = string;
/** The airfield a flight starts from unless the choice says another (Keflavik). */
export const DEFAULT_AIRFIELD = 'BIKF';
export type FuelChoice = 'light' | 'standard' | 'full';
export type GraphicsChoice = 'fast' | 'balanced' | 'best';

export const FT_M = 0.3048;
export const KT_MS = 0.514444;

/** Heights above the ground offered for an airborne start, in feet. */
export const START_ALTITUDES_FT = [1500, 5000, 15000, 30000] as const;

export interface MissionChoice {
  aircraft: string;
  weather: string;
  start: StartMode;
  /** The airfield to start from when `start` is a runway: an id from content/airfields (the ICAO code, "BIKF"). */
  airfield: string;
  /** Where to start when `start` is 'air' (a `START_PLACES` id). */
  place: string;
  /** Height above the ground for an airborne start, feet. */
  altitudeFt: number;
  fuel: FuelChoice;
  graphics: GraphicsChoice;
  /** When the flight starts: a `TIME_OF_DAY_PRESETS` id. The sun moves on from there as the flight goes. */
  timeOfDay: string;
  /** What the aircraft carries: a loadout id from the aircraft's data file (W0). Unknown or not-yet-flyable ids fall back to its first loadout. */
  loadout: string;
  /** Something to shoot at (W3): 'none', or a target id and its height in feet, 'tu-95@10000'. */
  target: string;
  /** Optional Operation Northern Watch campaign sortie id (when launched from the Campaign tab). */
  campaign?: string;
  /** Optional campaign difficulty preset ('cadet' | 'normal' | 'veteran' | 'ace'). */
  difficulty?: DifficultyId;
  /** Optional customizable Strike Fighters 2–style difficulty & realism levers. */
  realism?: RealismSettings;
  /** Optional alternate livery / squadron skin id (e.g. '617-arctic', '16-sqn', '41-sqn'). */
  skin?: string;
}

/** Resolve effective realism settings for a MissionChoice (falling back to Normal SF2 defaults). */
export function realismForChoice(choice: MissionChoice): RealismSettings {
  const base: RealismSettings = { ...DEFAULT_REALISM, enemySkill: choice.difficulty ?? DEFAULT_REALISM.enemySkill };
  return choice.realism ? sanitizeRealism(choice.realism, base) : base;
}

/** The loadout the quick-start screen starts on: the TSR-2's two wingtip Sidewinders (Build 12's look). */
export const DEFAULT_LOADOUT = 'sidewinders';

export function defaultChoice(): MissionChoice {
  return { aircraft: AIRCRAFT_CHOICES[0]!.id, weather: DEFAULT_WEATHER_ID, start: 'auto', airfield: DEFAULT_AIRFIELD, place: 'keflavik', altitudeFt: 1500, fuel: 'standard', graphics: 'balanced', timeOfDay: DEFAULT_TIME_OF_DAY_ID, loadout: DEFAULT_LOADOUT, target: 'none' };
}

/** A loadout as the screen shows it (built by main.ts from the aircraft file and the weapon files). */
export interface LoadoutCard {
  id: string;
  name: string;
  blurb: string;
  /** Weight the stores add, kg. */
  extraKg: number;
  /** The build that makes it flyable, if it is not yet. */
  comingIn?: string;
}

const ROLE_LOADOUT_PREFS: Record<string, readonly string[]> = {
  RECON: ['bvr-skyflash', 'fleet-cap', 'sidewinders', 'clean'],
  CAP: ['bvr-skyflash', 'fleet-cap', 'sidewinders', 'clean'],
  SEAD: ['sead-alarm', 'sead-wild-weasel', 'cas-maverick', 'usmc-cas'],
  'ANTI-SHIP': ['maritime-strike', 'low-level', 'usmc-cas', 'strike-full'],
  'AIRFIELD STRIKE': ['strike-lgb', 'strike-full', 'usmc-cas', 'low-level'],
  CAS: ['cas-maverick', 'cluster-strike', 'usmc-cas', 'low-level'],
};

/**
 * Pick the best flyable loadout id for the chosen aircraft on a campaign mission.
 * Uses the mission's recommended loadout if the aircraft carries it, otherwise falls back
 * to the closest mission-role match (e.g. `fleet-cap` or `sead-wild-weasel` on the F-4J Phantom II).
 */
export function recommendedLoadoutForAircraft(
  missionKind: string,
  preferredLoadoutId: string,
  availableLoadouts: readonly LoadoutCard[],
): string {
  const flyable = availableLoadouts.filter((l) => !l.comingIn);
  if (flyable.length === 0) return availableLoadouts[0]?.id ?? preferredLoadoutId;
  if (flyable.some((l) => l.id === preferredLoadoutId)) return preferredLoadoutId;
  const prefs = ROLE_LOADOUT_PREFS[missionKind] ?? [];
  for (const id of prefs) {
    if (flyable.some((l) => l.id === id)) return id;
  }
  return flyable[0]!.id;
}

/** A practice target as the screen shows it: 'none', or a target at one height (built by main.ts from the target files). */
export interface TargetCard {
  value: string;
  title: string;
  lines: string[];
}

/** Split a target choice ('tu-95@10000') into the target id and its height in feet, or null for none. */
export function parseTargetChoice(v: string): { id: string; heightFt: number } | null {
  const m = /^([a-z0-9][a-z0-9_-]*)@(\d{1,5})$/.exec(v);
  return m ? { id: m[1]!, heightFt: Number(m[2]) } : null;
}

/** The second line of a loadout card: what it weighs, or when it comes. */
export function loadoutLine(c: LoadoutCard): string {
  if (c.comingIn) return `Coming in build ${c.comingIn}`;
  if (c.extraKg <= 0) return 'Adds no weight';
  return `Adds ${Math.round(c.extraKg).toLocaleString('en-US')} kg`;
}

// ---- Where to start in the air ----

export interface StartPlace {
  id: string;
  name: string;
  /** One short line on what is there to look at. */
  note: string;
  /** Position in the world's local plane (metres east and north of the middle of Keflavik's runway). */
  x: number;
  y: number;
  /** Compass heading to start on, degrees. */
  headingDeg: number;
}

/** Positions come from the real latitude and longitude, through the same projection as the world data (tools/world/common.py). */
export const START_PLACES: StartPlace[] = [
  { id: 'keflavik', name: 'Keflavik airfield', note: 'Over the runway, heading east along it', x: 0, y: 0, headingDeg: 100 },
  { id: 'range', name: 'Weapons range', note: 'North of the bombing circle on the lava field, heading south: terrain following and bombing practice', x: 1000, y: -5200, headingDeg: 180 },
  { id: 'reykjanes', name: 'Reykjanes lighthouse', note: 'Lava and sea cliffs at the end of the peninsula', x: -4866, y: -18880, headingDeg: 60 },
  { id: 'bluelagoon', name: 'Blue Lagoon and Grindavik', note: 'Steam, lava fields and a fishing town', x: 7671, y: -11696, headingDeg: 45 },
  { id: 'reykjavik', name: 'Reykjavik', note: 'The capital, with Esja across the bay', x: 32271, y: 18183, headingDeg: 300 },
  { id: 'snaefellsjokull', name: 'Snaefellsjokull', note: 'A glacier-capped volcano on the western peninsula', x: -55683, y: 91862, headingDeg: 90 },
  { id: 'thingvellir', name: 'Thingvellir', note: 'The rift valley and Iceland\'s biggest lake', x: 71541, y: 31028, headingDeg: 80 },
  { id: 'hekla', name: 'Hekla', note: 'The volcano, with the highlands behind', x: 143851, y: 4064, headingDeg: 150 },
  { id: 'vestmannaeyjar', name: 'Westman Islands', note: 'Volcanic islands off the south coast', x: 116362, y: -58326, headingDeg: 0 },
  { id: 'eyjafjallajokull', name: 'Eyjafjallajokull', note: 'The glacier volcano above the south coast', x: 148538, y: -35928, headingDeg: 270 },
  { id: 'jokulsarlon', name: 'Jokulsarlon', note: 'Glacier lagoon at the foot of Vatnajokull', x: 313369, y: 22880, headingDeg: 270 },
  { id: 'akureyri', name: 'Akureyri', note: 'The northern town at the head of Eyjafjordur', x: 206482, y: 196684, headingDeg: 340 },
];

export const placeById = (id: string): StartPlace | undefined => START_PLACES.find((p) => p.id === id);

/** True airspeed to start an airborne flight at, by height above the ground: a believable cruise for the TSR-2 at that height. */
export function startSpeedKt(altitudeFt: number): number {
  if (altitudeFt <= 2000) return 350;
  if (altitudeFt <= 6000) return 380;
  if (altitudeFt <= 16000) return 420;
  return 450;
}

/** How far ahead (metres) the ground is checked, and how far above the highest ground there the start is kept. */
const LOOK_AHEAD_M = 14000;
const CLEARANCE_M = 300;

/**
 * Height above sea level for an airborne start: the asked-for height above the ground here, raised when the ground ahead (along the heading and
 * 15 degrees either side, for 14 km) is high enough that the jet would be in the hillside within the first minute.
 */
export function startAltitudeMslM(groundAt: (x: number, y: number) => number, place: { x: number; y: number; headingDeg: number }, aglFt: number): number {
  const here = Math.max(0, groundAt(place.x, place.y));
  let highest = here;
  for (const off of [-15, 0, 15]) {
    const h = ((place.headingDeg + off) * Math.PI) / 180;
    for (let d = 1000; d <= LOOK_AHEAD_M; d += 1000) highest = Math.max(highest, groundAt(place.x + Math.sin(h) * d, place.y + Math.cos(h) * d));
  }
  return Math.max(here + aglFt * FT_M, highest + CLEARANCE_M);
}

// ---- Fuel ----

/** Fuel to start with: light is under half a load, standard is the weight the performance figures use, full fills the tanks. */
export function fuelKgFor(choice: FuelChoice, mass: { fuelCapacityKg: number; defaultFuelKg: number }): number {
  if (choice === 'light') return Math.round((mass.fuelCapacityKg * 0.45) / 50) * 50;
  if (choice === 'full') return mass.fuelCapacityKg;
  return mass.defaultFuelKg;
}

// ---- Graphics ----

/**
 * The three graphics levels, as the game options they set. `balanced` sets nothing: it is the game's own default. A level only fills in options
 * the web address does not already name, so `?clouds=low` still works on top of any level.
 */
export const GRAPHICS_PRESETS: Record<GraphicsChoice, Record<string, string>> = {
  fast: { clouds: 'low', oceanq: 'low', detail: '0', scenery: 'low', pr: '1', post: '0', airfx: 'low', shadows: 'off' },
  balanced: {},
  best: { clouds: 'high', oceanq: 'high', shadows: 'high', scenery: 'high' },
};

export const GRAPHICS_HINTS: Record<GraphicsChoice, string> = {
  fast: 'Lower-quality clouds and sea, no ground detail, thinner and simpler forests (no swaying, no tree shadows) and a shorter reach for the detailed ground, roads and buildings, no glow, soft highlights, engine heat shimmer or sun shadows (just a soft patch under the aircraft), no vapour cone at Mach 1, and drawn at normal rather than Retina sharpness. Pick this if the frame rate drops.',
  balanced: 'The way the game normally looks, with dense forests to 800 m and sparser ones to 3 km, glow round bright lights, a soft roll-off in the brightest highlights, heat shimmer behind the engines, vapour at the wingtips and at Mach 1, and sun shadows on the aircraft and the runway.',
  best: 'Finest clouds and waves, sharper shadows, and the richest scenery: denser forests of fuller trees out to 4.5 km, and the detailed ground, roads and buildings drawn well out beyond the standard distances. Needs a strong graphics card.',
};

export const FUEL_HINTS: Record<FuelChoice, string> = {
  light: 'About 5,200 kg. A quick take-off and a short flight.',
  standard: '10,150 kg, the weight the TSR-2 performance figures use.',
  full: '11,500 kg, tanks full. Heavy, with a longer take-off.',
};

// ---- Weather text ----

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compassName = (deg: number): string => COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]!;

const WEATHER_BLURBS: Record<string, string> = {
  clear: 'Bright, light north-westerly, a gentle sea.',
  fair: 'Scattered cumulus drifting by, a fresh breeze.',
  showers: 'Westerly showers: rain shafts under heaped cloud, gusty. The usual Iceland day.',
  overcast: 'A grey lid of low cloud and drizzle.',
  rain: 'A front: steady rain, low cloud, a strong wind and a big sea.',
  storm: 'An Atlantic storm. Cloud to the ground, rain, gusts and a very rough sea.',
};

export interface WeatherCard {
  id: string;
  label: string;
  blurb: string;
  /** For example "24 kt from WSW, swell 3.4 m". */
  summary: string;
}

export function weatherCards(): WeatherCard[] {
  return WEATHER_PRESETS.map((w: WeatherState) => ({
    id: w.id,
    label: w.label,
    blurb: WEATHER_BLURBS[w.id] ?? '',
    summary: `${Math.round(w.windMs / KT_MS)} kt from ${compassName(w.windFromDeg)}, swell ${w.swellHsM.toFixed(1)} m`,
  }));
}

// ---- Turning choices into options, and back ----

/** The web-address options the quick-start choices are written as (main.ts removes them when going back to the screen). */
export const CHOICE_PARAMS = ['ac', 'cmp', 'diff', 'realism', 'views', 'rhud', 'rtgt', 'rwp', 'rfm', 'weather', 'end', 'apt', 'at', 'alt', 'fuel', 'gfx', 'tod', 'load', 'target', 'skin'] as const;

/** Names of the web-address options the choices map to; used to pick the choice out of a link and to leave other options alone. */
/** A runway end's number as painted: two digits and, for parallel runways, L, R or C. */
export const isRunwayEndId = (v: unknown): v is string => typeof v === 'string' && /^(0[1-9]|[12]\d|3[0-6])[LRC]?$/.test(v);
const isStart = (v: unknown): v is StartMode => v === 'auto' || v === 'air' || v === 'ip' || isRunwayEndId(v);
const isFuel = (v: unknown): v is FuelChoice => v === 'light' || v === 'standard' || v === 'full';
const isGraphics = (v: unknown): v is GraphicsChoice => v === 'fast' || v === 'balanced' || v === 'best';

/** Make a usable choice out of anything (for example what was saved last time): every field is checked, anything wrong falls back to the default. */
export function sanitizeChoice(raw: unknown, base: MissionChoice = defaultChoice()): MissionChoice {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...base };
  if (typeof r.aircraft === 'string' && AIRCRAFT_CHOICES.some((a) => a.id === r.aircraft)) out.aircraft = r.aircraft;
  if (typeof r.weather === 'string' && WEATHER_PRESETS.some((w) => w.id === r.weather)) out.weather = r.weather;
  if (isStart(r.start)) out.start = r.start;
  if (typeof r.airfield === 'string' && airfieldById(r.airfield)) out.airfield = r.airfield;
  if (typeof r.place === 'string' && placeById(r.place)) out.place = r.place;
  if (typeof r.altitudeFt === 'number' && (START_ALTITUDES_FT as readonly number[]).includes(r.altitudeFt)) out.altitudeFt = r.altitudeFt;
  if (isFuel(r.fuel)) out.fuel = r.fuel;
  if (isGraphics(r.graphics)) out.graphics = r.graphics;
  if (typeof r.timeOfDay === 'string' && timeOfDayPreset(r.timeOfDay)) out.timeOfDay = r.timeOfDay;
  if (typeof r.loadout === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(r.loadout)) out.loadout = r.loadout;
  if (typeof r.target === 'string' && (r.target === 'none' || parseTargetChoice(r.target))) out.target = r.target;
  if (typeof r.campaign === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(r.campaign)) out.campaign = r.campaign;
  if (typeof r.difficulty === 'string' && DIFFICULTY_PRESETS.some((d) => d.id === r.difficulty)) out.difficulty = r.difficulty as DifficultyId;
  if (r.realism && typeof r.realism === 'object') {
    const baseR: RealismSettings = { ...DEFAULT_REALISM, enemySkill: out.difficulty ?? DEFAULT_REALISM.enemySkill };
    out.realism = sanitizeRealism(r.realism, baseR);
  }
  const skins = AIRCRAFT_SKINS[out.aircraft];
  if (skins && typeof r.skin === 'string' && skins.some((s) => s.id === r.skin)) out.skin = r.skin;
  else delete out.skin;
  return out;
}

/** The choice a web address asks for (`?weather=storm&end=28&at=hekla&alt=5000&fuel=full&gfx=fast`), starting from `base` for anything it does not mention. */
export function choiceFromParams(params: URLSearchParams, base: MissionChoice = defaultChoice()): MissionChoice {
  const raw: Record<string, unknown> = {};
  const ac = params.get('ac');
  if (ac) raw.aircraft = ac;
  const cmp = params.get('cmp');
  if (cmp) raw.campaign = cmp;
  const diff = params.get('diff');
  if (diff) raw.difficulty = diff;
  const weather = params.get('weather');
  if (weather) raw.weather = weather;
  const end = params.get('end');
  if (isRunwayEndId(end)) raw.start = end;
  const apt = params.get('apt');
  if (apt && airfieldById(apt)) raw.airfield = apt;
  const at = params.get('at');
  if (at === 'ip') {
    raw.start = 'ip';
  } else if (at && placeById(at)) {
    raw.start = 'air';
    raw.place = at;
  }
  const alt = Number(params.get('alt'));
  if (params.has('alt') && Number.isFinite(alt)) raw.altitudeFt = alt;
  const fuel = params.get('fuel');
  if (fuel) raw.fuel = fuel;
  const gfx = params.get('gfx');
  if (gfx) raw.graphics = gfx;
  const tod = params.get('tod');
  if (tod) raw.timeOfDay = tod;
  const load = params.get('load');
  if (load) raw.loadout = load;
  const target = params.get('target');
  if (target) raw.target = target;
  const skin = params.get('skin');
  if (skin) raw.skin = skin;
  if (params.has('realism') || params.has('views') || params.has('rhud') || params.has('rtgt') || params.has('rwp') || params.has('rfm')) {
    raw.realism = realismFromParams(params, base.realism ?? DEFAULT_REALISM);
  }
  return sanitizeChoice(raw, base);
}

/**
 * The game options for a choice: the web address's own options, plus the choice written as options. A graphics level fills in only the options the
 * address did not name. (`balanced` is the game's default, so it adds nothing.)
 */
export function applyChoice(urlParams: URLSearchParams, choice: MissionChoice): URLSearchParams {
  const out = new URLSearchParams(urlParams);
  if (choice.aircraft !== AIRCRAFT_CHOICES[0]!.id) out.set('ac', choice.aircraft);
  else out.delete('ac');
  if (choice.campaign) out.set('cmp', choice.campaign);
  else out.delete('cmp');
  if (choice.difficulty) out.set('diff', choice.difficulty);
  else out.delete('diff');
  if (choice.realism) {
    applyRealismParams(out, choice.realism);
  } else {
    out.delete('realism');
    out.delete('views');
    out.delete('rhud');
    out.delete('rtgt');
    out.delete('rwp');
    out.delete('rfm');
  }
  if (choice.skin) out.set('skin', choice.skin);
  else out.delete('skin');
  out.set('weather', choice.weather);
  out.delete('end');
  out.delete('apt');
  out.delete('at');
  out.delete('alt');
  if (isRunwayEndId(choice.start)) out.set('end', choice.start);
  if (choice.start !== 'air' && choice.start !== 'ip' && choice.airfield !== DEFAULT_AIRFIELD) out.set('apt', choice.airfield);
  if (choice.start === 'ip') {
    out.set('at', 'ip');
  } else if (choice.start === 'air') {
    out.set('at', choice.place);
    out.set('alt', String(choice.altitudeFt));
  }
  out.set('fuel', choice.fuel);
  out.set('gfx', choice.graphics);
  out.set('tod', choice.timeOfDay);
  out.set('load', choice.loadout);
  if (choice.target === 'none') out.delete('target');
  else out.set('target', choice.target);
  for (const [k, v] of Object.entries(GRAPHICS_PRESETS[choice.graphics])) if (!urlParams.has(k)) out.set(k, v);
  return out;
}

/** The options a bare `?gfx=fast` (with no screen) means: fill in the level's options the address does not already have. */
export function applyGraphicsParam(params: URLSearchParams): URLSearchParams {
  const g = params.get('gfx');
  if (!isGraphics(g)) return params;
  const out = new URLSearchParams(params);
  for (const [k, v] of Object.entries(GRAPHICS_PRESETS[g])) if (!out.has(k)) out.set(k, v);
  return out;
}

/** The screen is shown unless the address says not to: `menu=0`, or a debug camera (`vista=`) or the automatic take-off (`demo=`), which are for tools. */
export function showsMissionScreen(params: URLSearchParams): boolean {
  if (params.get('menu') === '0') return false;
  if (params.has('vista') || params.has('demo')) return false;
  return true;
}

/** Key under which the last choice is kept in the browser. */
export const MISSION_STORAGE_KEY = 'sf2.mission.v1';

/**
 * A one-line description of a choice, for the screen's summary and the HUD: "Westerly showers · runway, into the wind · standard fuel ·
 * Wingtip Sidewinders". `loadoutName` is the chosen loadout's name (the aircraft file knows it, this module does not).
 */
export function describeChoice(c: MissionChoice, loadoutName?: string, targetName?: string): string {
  const w = `${WEATHER_PRESETS.find((p) => p.id === c.weather)?.label ?? c.weather}, ${(timeOfDayPreset(c.timeOfDay)?.label ?? c.timeOfDay).toLowerCase()}`;
  const apt = airfieldById(c.airfield)?.name ?? c.airfield;
  const here = c.airfield === DEFAULT_AIRFIELD ? '' : `${apt}: `;
  const start =
    c.start === 'auto'
      ? `${here}runway, into the wind`
      : c.start === 'ip'
        ? 'in-flight near objective (15 NM)'
        : c.start === 'air'
          ? `${placeById(c.place)?.name ?? c.place}, ${c.altitudeFt.toLocaleString('en-US')} ft`
          : `${here}runway ${c.start}`;
  const t = parseTargetChoice(c.target);
  const target = t ? ` · ${targetName ?? t.id} at ${t.heightFt.toLocaleString('en-US')} ft` : '';
  return `${w} · ${start} · ${c.fuel} fuel${loadoutName ? ` · ${loadoutName}` : ''}${target}`;
}
