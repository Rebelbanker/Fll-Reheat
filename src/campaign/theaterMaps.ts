import type { Airfield } from '../data/airfieldLoader';
import { OSLOFJORD_COAST_POLYLINE, OSLO_BUILTIN_AIRFIELDS, OSLO_EAST_E6_ROUTE, OSLO_MAP_BOUNDS, OSLO_ORIGIN_LAT, OSLO_ORIGIN_LON, OSLO_SOLAR_LON_DEG, OSLO_TERRITORIAL_LIMIT_Y_M, OSLO_WEST_E18_ROUTE } from './osloTheater';
import { NORTH_ROUTE, SOUTH_BEACH_FEEDER, SOUTH_ROUTE } from './routes';
import { EAST_COAST_X_M } from './types';

// The maps a campaign can be fought on: the ground, its roads and its seasons, and which side the sea is on. A map knows nothing of any war.
// Who fights there, when and with what is in content/campaigns/<id>/. A new map still needs scenery and roads made for it (tools/world/), and an entry here.

export interface TheaterMapBounds {
  west: number;
  east: number;
  south: number;
  north: number;
}

type RoutePoint = { name: string; x: number; y: number };

export interface TheaterMap {
  id: 'iceland' | 'oslo' | 'nevada';
  worldBaseUrl: string;
  /** The climate the scenery was tuned with, for the middle of March; other dates are worked out from it (climateForDate in sim/season.ts). */
  climateId: string;
  treeThemeId: 'subarctic' | 'temperate' | 'arid' | 'great-basin';
  weatherRegion: 'iceland' | 'oslo' | 'nevada';
  /** Desert ground: tan stone, scrub and dry lakes instead of lava, moss and lawns. */
  desert?: boolean;
  /** How thick the haze of clear air is against the North Atlantic's (dry desert air: about half). Omitted: 1. */
  airHaze?: number;
  /** Colour of gravel runways and ramps against Iceland's dark basalt gravel, as red, green and blue multipliers. Omitted: 1, 1, 1. */
  gravelTint?: readonly [number, number, number];
  /** Compass direction and height of the sun in the satellite photos, degrees. Omitted: that of the northern maps. */
  photoSun?: readonly [number, number];
  /** An airfield id of this map's own, which may not have been loaded yet. Only what the built-in list does not know. */
  airfieldIds?: RegExp;
  /** What the theatre map shows, metres from the origin. */
  chart?: { xMin: number; xMax: number; yMin: number; yMax: number };
  hasGeothermalSteam: boolean;
  originLat: number;
  originLon: number;
  /** Degrees east for the sun's time of day. Iceland keeps 0, as it always has: its clock is Zulu. */
  solarLonDeg: number;
  mapBounds: TheaterMapBounds;
  defaultCoastPolylines?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  builtinAirfields?: readonly Airfield[];
  /** The two roads to the capital, from the invaders' end. */
  routes: { north: RoutePoint[]; south: RoutePoint[] };
  /** Where the landing craft run ashore and the track from there to the southern road. Without one they take the shore nearest to where that road starts. */
  landingBeach?: { x: number; y: number; track: ReadonlyArray<{ x: number; y: number }> };
  /** Where the fleet comes from, and the line across that side (an x for a fleet from the east, a y for one from the south). */
  seaSide: 'east' | 'south';
  coastLineRefM: number;
  /** The way home for a crippled ship. */
  fleetHomeHeadingDeg: number;
  /** The patrol flown once the war is over, and the way in to it. */
  patrol: { x: number; y: number; ipX: number; ipY: number };
  /** For the free-flight part of the start screen. */
  freeFlightArea: string;
  startHint: string;
  airStartHint: string;
}

const ICELAND: TheaterMap = {
  id: 'iceland',
  worldBaseUrl: './world/',
  climateId: 'march',
  treeThemeId: 'subarctic',
  weatherRegion: 'iceland',
  hasGeothermalSteam: true,
  originLat: 63.985,
  originLon: -22.6056,
  solarLonDeg: 0,
  mapBounds: { west: -24.75, east: -12.6, south: 63.1, north: 66.8 },
  routes: { north: NORTH_ROUTE, south: SOUTH_ROUTE },
  landingBeach: { x: 357_200, y: 50_200, track: SOUTH_BEACH_FEEDER },
  seaSide: 'east',
  coastLineRefM: EAST_COAST_X_M,
  fleetHomeHeadingDeg: 48,
  patrol: { x: EAST_COAST_X_M + 40_000, y: 120_000, ipX: EAST_COAST_X_M - 15_000, ipY: 120_000 },
  freeFlightArea: 'Iceland',
  startHint: 'Every airport, airstrip and gravel strip in Iceland has a runway you can start from. Highway in the Sky (H) leads you in to any of them.',
  airStartHint: 'Already flying, anywhere in Iceland',
};

const OSLO: TheaterMap = {
  id: 'oslo',
  worldBaseUrl: './packs/oslo-1986/world/',
  climateId: 'march-oslo',
  airfieldIds: /^(EN|ES)[A-Z0-9]{2}$|^(no|se)-[a-z0-9-]+$/i,
  chart: { xMin: -150_000, xMax: 150_000, yMin: -210_000, yMax: 145_000 },
  treeThemeId: 'temperate',
  weatherRegion: 'oslo',
  hasGeothermalSteam: false,
  originLat: OSLO_ORIGIN_LAT,
  originLon: OSLO_ORIGIN_LON,
  solarLonDeg: OSLO_SOLAR_LON_DEG,
  mapBounds: OSLO_MAP_BOUNDS,
  defaultCoastPolylines: [OSLOFJORD_COAST_POLYLINE],
  builtinAirfields: OSLO_BUILTIN_AIRFIELDS,
  routes: { north: OSLO_EAST_E6_ROUTE, south: OSLO_WEST_E18_ROUTE },
  seaSide: 'south',
  coastLineRefM: OSLO_TERRITORIAL_LIMIT_Y_M,
  fleetHomeHeadingDeg: 195,
  patrol: { x: 0, y: -88_000, ipX: 0, ipY: -45_000 },
  freeFlightArea: 'Oslo & Eastern Norway',
  startHint: 'Start from any baked Oslo & Eastern Norway runway or launch airborne right over your chosen airfield.',
  airStartHint: 'Already flying over the selected airfield',
};

/**
 * The Nellis ranges of Nevada, from Death Valley to Utah, as they were in 1986 (tools/world/nevada_*.py). Origin: Nellis Air Force Base.
 * It is cut out of a continent, so it has land all round and no sea: what the other maps say of a sea side is here the west, where the red side starts.
 */
const NEVADA: TheaterMap = {
  id: 'nevada',
  worldBaseUrl: './packs/nevada-1986/world/',
  climateId: 'winter-nevada',
  treeThemeId: 'great-basin',
  weatherRegion: 'nevada',
  desert: true,
  airHaze: 0.5,
  gravelTint: [2.7, 2.4, 2.0],
  photoSun: [125, 69],
  airfieldIds: /^(K[A-Z0-9]{2,3}|[A-Z0-9]{3,4}|US-\d+)$/,
  chart: { xMin: -230_400, xMax: 102_400, yMin: -38_400, yMax: 256_000 },
  hasGeothermalSteam: false,
  originLat: 36.2361,
  originLon: -115.0343,
  solarLonDeg: -115,
  mapBounds: { west: -117.7, east: -113.83, south: 35.85, north: 38.56 },
  // US 6, State Route 375 and US 93 from the east of the red side's country to Las Vegas; and US 95 past Beatty and Indian Springs.
  routes: {
    north: [
      { name: 'Tonopah', x: -192_693, y: 205_431 }, { name: 'Warm Springs', x: -117_111, y: 217_723 }, { name: 'Queen City Summit', x: -79_981, y: 170_719 },
      { name: 'Rachel', x: -62_605, y: 156_553 }, { name: 'Coyote Summit', x: -54_919, y: 149_430 }, { name: 'Crystal Springs', x: -17_617, y: 143_798 },
      { name: 'Alamo', x: -11_534, y: 125_286 }, { name: 'Apex', x: 11_152, y: 17_085 }, { name: 'Nellis', x: 0, y: 0 },
    ],
    south: [
      { name: 'Tonopah', x: -192_693, y: 205_431 }, { name: 'Goldfield', x: -194_121, y: 165_633 }, { name: "Scotty's Junction", x: -179_067, y: 119_835 },
      { name: 'Beatty', x: -153_724, y: 76_002 }, { name: 'Lathrop Wells', x: -122_125, y: 46_127 }, { name: 'Mercury', x: -81_932, y: 40_769 },
      { name: 'Indian Springs', x: -56_956, y: 37_206 }, { name: 'Las Vegas', x: -9_257, y: -6_775 },
    ],
  },
  seaSide: 'south',
  coastLineRefM: -38_400,
  fleetHomeHeadingDeg: 180,
  patrol: { x: -60_000, y: 150_000, ipX: -20_000, ipY: 145_000 },
  freeFlightArea: 'the Nellis ranges, Nevada',
  startHint: 'Start from Nellis, Indian Springs, Tonopah Test Range or any other runway on the map, or already flying over it.',
  airStartHint: 'Already flying over the selected airfield',
};

export const THEATER_MAPS: Readonly<Record<string, TheaterMap>> = { iceland: ICELAND, oslo: OSLO, nevada: NEVADA };
