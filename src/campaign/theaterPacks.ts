import type { Airfield } from '../data/airfieldLoader';
import {
  OSLO_BUILTIN_AIRFIELDS,
  OSLO_CAPITAL_X_M,
  OSLO_CAPITAL_Y_M,
  OSLO_MAP_BOUNDS,
  OSLO_ORIGIN_LAT,
  OSLO_ORIGIN_LON,
  OSLO_SOLAR_LON_DEG,
  OSLO_START_DAY_OF_MONTH,
  OSLO_TERRITORIAL_LIMIT_Y_M,
  OSLOFJORD_COAST_POLYLINE,
} from './osloTheater';
import { EAST_COAST_X_M, type SovietAirTypeId, type TheaterPackId } from './types';

// Theater Pack Catalog for Strike Fighters 2 Modern.
// Plugs future licensed expansion packs cleanly onto the shared sim/rendering/campaign core.

export const OSLO_UNLOCK_STORAGE_KEY = 'sf2.unlock.oslo-1986.v1';

export interface TheaterMapBounds {
  west: number;
  east: number;
  south: number;
  north: number;
}

export interface TheaterMapBeacon {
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
  /** Added at the siege base (`siegeBase`) once it can support fighters. */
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

export interface TheaterPackDescriptor {
  id: TheaterPackId;
  title: string;
  shortTitle: string;
  subtitle: string;
  blurb: string;
  worldBaseUrl: string;
  storageKey: string;
  climateId: string;
  treeThemeId: 'subarctic' | 'temperate' | 'arid';
  weatherRegion: 'iceland' | 'oslo';
  hasGeothermalSteam: boolean;
  /** True for Operation Northern Watch (200 NM Iceland east-coast standoff); false for Skagerrak south approach. */
  isIceland: boolean;
  originLat: number;
  originLon: number;
  solarLonDeg: number;
  startDayOfMonth: number;
  homeBase: string;
  capitalBase: string;
  capitalName: string;
  capitalX: number;
  capitalY: number;
  /** Northern/Eastern VDV air-assault entry base ('BIEG' in Iceland, 'ENRY' in Oslo). */
  airheadBase: string;
  /** Southern/Western amphibious landing base ('BIHN' in Iceland, 'ENTO' in Oslo). */
  beachheadBase: string;
  /** Intermediate airfield along north/east corridor liable to siege ('BIAR' in Iceland, 'ENKJ' in Oslo). */
  siegeBase: string;
  /** Western reserve airfield ('BIIS' in Iceland, 'ENNO' in Oslo). */
  westernBase: string;
  squadronName: string;
  frontNorthTitle: string;
  frontSouthTitle: string;
  evacTitle: string;
  evacSummary: string;
  evacBriefing: string;
  evacTargetName: string;
  evacTargetX: number;
  evacTargetY: number;
  awacsOrbitBase: string;
  mapBounds: TheaterMapBounds;
  defaultCoastPolylines?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  bullseye: TheaterMapBeacon;
  gciSites: readonly TheaterMapBeacon[];
  builtinAirfields?: readonly Airfield[];
  /** Where the Soviet supply ships come onto the plot, on their way from home to the beachhead. */
  supplySeaPoint: { x: number; y: number };
  /** Sea road of the NATO relief convoys, ending at the port. Without one the relief arrives on the clock alone. */
  reliefSeaRoute?: ReadonlyArray<{ x: number; y: number }>;
  /** Weapons and spare aircraft flown in to the player's base every so many hours. Null: the squadrons start the war fully stocked and nothing more comes. */
  timedDeliveries: { everyHours: number } | null;
  airheadAir: AirheadAir;
  sams: GroundSams;
  /** Baseline fleet boundary reference (xM for Iceland east coast, yM for Oslofjord entrance). */
  coastLineRefM: number;
}

export const ICELAND_PACK: TheaterPackDescriptor = {
  id: 'iceland-1986',
  title: 'Operation Northern Watch — Iceland 1986',
  shortTitle: 'Iceland 1986',
  subtitle: 'RAF No. 617 Sqn Detachment · NAS Keflavík (BIKF) · 14 MAR 1986',
  blurb: 'Hold the GIUK Gap against the Soviet Northern Fleet and VDV airheads across Iceland.',
  worldBaseUrl: './world/',
  storageKey: 'sf2.campaign.v5',
  climateId: 'march',
  treeThemeId: 'subarctic',
  weatherRegion: 'iceland',
  hasGeothermalSteam: true,
  isIceland: true,
  originLat: 63.985,
  originLon: -22.6056,
  solarLonDeg: 0,
  startDayOfMonth: 14,
  homeBase: 'BIKF',
  capitalBase: 'BIRK',
  capitalName: 'Reykjavík',
  capitalX: 32_536,
  capitalY: 16_257,
  airheadBase: 'BIEG',
  beachheadBase: 'BIHN',
  siegeBase: 'BIAR',
  westernBase: 'BIIS',
  squadronName: 'RAF No. 617 Sqn Detachment (NAS Keflavík)',
  frontNorthTitle: 'Northern Ring Road Axis (Egilsstaðir → Akureyri → Reykjavík)',
  frontSouthTitle: 'Southern Coast Axis (Hornafjörður → Vík → Selfoss → Reykjavík)',
  evacTitle: 'Operation Last Watch — Evacuate Keflavík West to Greenland',
  evacSummary: 'Reykjavík has fallen. Take off from Keflavík (BIKF) and turn West out to sea toward Greenland — mission completes automatically once feet-wet westbound.',
  evacBriefing: 'FINAL EVACUATION ORDER — OPERATION LAST WATCH. Soviet armour has captured Reykjavík and is pushing onto the Reykjanes Peninsula. Take off from Keflavík (BIKF) runway in clean/ferry trim, climb out, and turn WEST (heading 270°) out over the Denmark Strait toward Kulusuk / East Greenland. You only need to fly the takeoff and turn out to sea — once airborne and ~10 NM feet-wet westbound, the sortie concludes automatically.',
  evacTargetName: 'Denmark Strait — Course West to Greenland',
  evacTargetX: -24_000,
  evacTargetY: 4_000,
  awacsOrbitBase: 'KULUSUK',
  mapBounds: { west: -24.75, east: -12.6, south: 63.1, north: 66.8 },
  bullseye: { label: 'SÓL (BULL)', lat: 64.95, lon: -19.0 },
  gciSites: [
    { label: 'H-1', lat: 64.02, lon: -22.64 },
    { label: 'H-2', lat: 66.15, lon: -15.3 },
    { label: 'H-3', lat: 64.26, lon: -14.96 },
    { label: 'H-4', lat: 66.43, lon: -22.38 },
  ],
  supplySeaPoint: { x: 630_000, y: 90_000 },
  // Up from the south-west, round Reykjanes and Garðskagi, across Faxaflói.
  reliefSeaRoute: [{ x: 400_000, y: -450_000 }, { x: 100_000, y: -145_000 }, { x: -60_000, y: -14_000 }, { x: -30_000, y: 26_000 }, { x: 22_000, y: 28_000 }],
  timedDeliveries: null,
  // Kilpyavr to Egilsstaðir is about 2,010 km across Norway and 2,160 km round the North Cape, one way and without refuelling (no Soviet
  // fighter had a probe in 1986). MiG-29 (2,100 km with tanks), Su-25 and MiG-23 cannot do it with any reserve; MiG-31 (3,000 km) and Su-27
  // (3,530 km) can. The Kola had its first six Su-27s in December 1985. The Mi-24s come as cargo in the An-22s.
  airheadAir: {
    supplying: [['mi-24v', 4]],
    fighterOps: [['mig-31', 6], ['su-27s', 4]],
    siege: [],
    limits: { 'mi-24v': 8, 'mig-31': 12, 'su-27s': 4 },
    fightersAfterH: 24,
    supplyingText: 'Mi-24V',
    fighterText: 'MiG-31 / Su-27S',
  },
  // A paratroop division has no radar missiles, and the naval infantry brigade only its Shilkas and SA-13s. The SA-8s are from the anti-aircraft
  // regiment of the 131st Motor Rifle Division, which had five batteries of four: two launchers land with the ro-ro and one drives with the column,
  // the rest follow as whole batteries.
  sams: {
    dropped: ['btr-zd', 'btr-zd'],
    airlifted: ['sa-8-telar', 'sa-8-telar', 'sa-8-telar', 'ewr-spoon-rest'],
    beach: ['zsu-23-4', 'zsu-23-4', 'sa-13-telar', 'sa-13-telar'],
    beachSecond: [],
    followOn: ['sa-8-telar', 'sa-8-telar', 'sa-8-telar', 'sa-8-telar'],
    shipped: 2,
  },
  coastLineRefM: EAST_COAST_X_M,
};

export const OSLO_PACK: TheaterPackDescriptor = {
  id: 'oslo-1986',
  title: 'Operation Skagerrak Shield — Oslo 1986',
  shortTitle: 'Oslo 1986',
  subtitle: 'RAF No. 617 Sqn Forward Deployment · Gardermoen (ENGM) · 20 MAR 1986',
  blurb: 'Sequel to Iceland Victory: stop the Soviet Baltic Fleet & VDV push up Oslofjord toward Oslo.',
  worldBaseUrl: './packs/oslo-1986/world/',
  storageKey: 'sf2.campaign.v5.oslo-1986',
  climateId: 'march-oslo',
  treeThemeId: 'temperate',
  weatherRegion: 'oslo',
  hasGeothermalSteam: false,
  isIceland: false,
  originLat: OSLO_ORIGIN_LAT,
  originLon: OSLO_ORIGIN_LON,
  solarLonDeg: OSLO_SOLAR_LON_DEG,
  startDayOfMonth: OSLO_START_DAY_OF_MONTH,
  homeBase: 'ENGM',
  capitalBase: 'ENFB',
  capitalName: 'Oslo',
  capitalX: OSLO_CAPITAL_X_M,
  capitalY: OSLO_CAPITAL_Y_M,
  airheadBase: 'ENRY',
  beachheadBase: 'ENTO',
  siegeBase: 'ENKJ',
  westernBase: 'ENNO',
  squadronName: 'RAF No. 617 Sqn Forward Detachment (Oslo Gardermoen)',
  frontNorthTitle: 'Eastern E6 Axis (Moss Rygge ENRY → Kjeller ENKJ → Oslo)',
  frontSouthTitle: 'Western E18 Axis (Sandefjord ENTO → Drammen → Oslo)',
  evacTitle: 'Operation Westward Fold — Evacuate Gardermoen NW to Flesland / UK',
  evacSummary: 'Oslo Fornebu has fallen. Take off from Gardermoen (ENGM) and turn West-Northwest over the mountains — mission completes once clear westbound.',
  evacBriefing: 'FINAL EVACUATION ORDER — OPERATION WESTWARD FOLD. Soviet armour has broken into Oslo Fornebu. Launch from Gardermoen (ENGM) in clean ferry trim and steer WEST-NORTHWEST over Hallingdal toward Bergen Flesland / RAF Lossiemouth. Once ~15 NM clear west of the valley approaches, the sortie concludes automatically.',
  evacTargetName: 'Hallingdal / Hardangervidda — Course West to Bergen',
  evacTargetX: -48_000,
  evacTargetY: 36_000,
  awacsOrbitBase: 'BODØ / SOLA',
  mapBounds: OSLO_MAP_BOUNDS,
  defaultCoastPolylines: [OSLOFJORD_COAST_POLYLINE],
  bullseye: { label: 'DRAMMEN', lat: 59.74, lon: 10.20 },
  gciSites: [
    { label: 'MÅGERØ', lat: 59.15, lon: 10.44 },
    { label: 'GARDER', lat: 60.20, lon: 11.10 },
    { label: 'KONGS', lat: 60.19, lon: 12.00 },
    { label: 'NOTOD', lat: 59.56, lon: 9.21 },
  ],
  builtinAirfields: OSLO_BUILTIN_AIRFIELDS,
  supplySeaPoint: { x: 30_000, y: -330_000 },
  timedDeliveries: { everyHours: 12 },
  // Within reach of the Baltic coast and East Germany.
  airheadAir: {
    supplying: [['su-25', 4], ['mi-24v', 4], ['mig-23mld', 4]],
    fighterOps: [['mig-29', 6], ['su-27s', 4]],
    siege: [['mig-31', 4]],
    limits: {},
    fightersAfterH: 0,
    supplyingText: 'Su-25 / Mi-24V / MiG-23MLD',
    fighterText: 'MiG-29 / Su-27S',
  },
  sams: {
    dropped: ['btr-zd', 'btr-zd'],
    airlifted: ['sa-11-radar', 'sa-11-telar', 'sa-11-telar', 'sa-8-telar', 'ewr-bar-lock'],
    beach: ['zsu-23-4', 'sa-13-telar'],
    beachSecond: ['sa-6-radar', 'sa-6-tel', 'sa-6-tel'],
    followOn: ['sa-6-radar', 'sa-6-tel', 'sa-6-tel', 'sa-6-tel'],
    shipped: 2,
  },
  coastLineRefM: OSLO_TERRITORIAL_LIMIT_Y_M,
};

export const THEATER_PACKS: readonly TheaterPackDescriptor[] = [ICELAND_PACK, OSLO_PACK];

export function theaterPackById(id?: string | null): TheaterPackDescriptor {
  return id === 'oslo-1986' ? OSLO_PACK : ICELAND_PACK;
}

export function packStorageKey(id?: string | null): string {
  return theaterPackById(id).storageKey;
}

export function isOsloUnlocked(storage?: Pick<Storage, 'getItem'> | null): boolean {
  const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!s) return false;
  try {
    return s.getItem(OSLO_UNLOCK_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOsloUnlocked(storage?: Pick<Storage, 'setItem'> | null): void {
  const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!s) return;
  try {
    s.setItem(OSLO_UNLOCK_STORAGE_KEY, '1');
  } catch {
    // Ignore storage quota / private-browsing blocks
  }
}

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
