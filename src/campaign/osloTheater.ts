import type { Airfield } from '../data/airfieldLoader';

// The ground of Oslo 1986: origin, runways, roads and coast. Who fights there is in content/campaigns/oslo-1986/.
// Coordinates use the ENFB local tangent plane: origin 59.8958 deg N, 10.6172 deg E (tools/world/common.py).

export const OSLO_ORIGIN_LAT = 59.8958;
export const OSLO_ORIGIN_LON = 10.6172;
export const OSLO_SOLAR_LON_DEG = 10.62;
export const OSLO_TERRITORIAL_LIMIT_Y_M = -120_000; // 12 NM outside Oslofjord entrance

function mkRunwayEnds(
  cx: number,
  cy: number,
  headingDeg: number,
  lengthM: number,
  elevM: number,
  idA: string,
  idB: string,
) {
  const rad = (headingDeg * Math.PI) / 180;
  const dx = Math.sin(rad) * (lengthM / 2);
  const dy = Math.cos(rad) * (lengthM / 2);
  return {
    id: `${idA}/${idB}`,
    widthM: 45,
    surface: 'asphalt' as const,
    lit: true,
    ends: [
      { id: idA, xM: Math.round(cx - dx), yM: Math.round(cy - dy), elevationM: elevM },
      { id: idB, xM: Math.round(cx + dx), yM: Math.round(cy + dy), elevationM: elevM },
    ] as [
      { id: string; xM: number; yM: number; elevationM: number },
      { id: string; xM: number; yM: number; elevationM: number },
    ],
  };
}

/**
 * Built-in baseline Norwegian & Skagerrak campaign airfields in the ENFB tangent plane.
 * Replaced/augmented automatically at runtime when packs/oslo-1986/world/airfields.js loads.
 */
export const OSLO_BUILTIN_AIRFIELDS: readonly Airfield[] = [
  {
    id: 'ENGM',
    name: 'Oslo Gardermoen (Main NATO Base)',
    iata: 'OSL',
    x: 27_000,
    y: 33_210,
    elevationM: 208,
    longestM: 3600,
    radiusM: 1850,
    airport: true,
    runways: [
      mkRunwayEnds(26_400, 33_210, 14, 3600, 208, '01L', '19R'),
      mkRunwayEnds(27_600, 33_210, 14, 2950, 208, '01R', '19L'),
    ],
  },
  {
    id: 'ENFB',
    name: 'Oslo Fornebu (Capital)',
    x: 0,
    y: 0,
    elevationM: 17,
    longestM: 2370,
    radiusM: 1200,
    airport: true,
    runways: [
      mkRunwayEnds(0, 0, 58, 2370, 17, '06', '24'),
      mkRunwayEnds(-120, -40, 12, 1750, 17, '01', '19'),
    ],
  },
  {
    id: 'ENRY',
    name: 'Moss Rygge Air Station (East Oslofjord)',
    x: 9_400,
    y: -57_590,
    elevationM: 53,
    longestM: 2440,
    radiusM: 1250,
    airport: true,
    runways: [mkRunwayEnds(9_400, -57_590, 123, 2440, 53, '12', '30')],
  },
  {
    id: 'ENTO',
    name: 'Sandefjord Torp (West Oslofjord)',
    x: -20_040,
    y: -79_000,
    elevationM: 87,
    longestM: 2989,
    radiusM: 1500,
    airport: true,
    runways: [mkRunwayEnds(-20_040, -79_000, 178, 2989, 87, '18', '36')],
  },
  {
    id: 'ENKJ',
    name: 'Kjeller Air Base (Lillestrøm)',
    x: 23_410,
    y: 8_190,
    elevationM: 108,
    longestM: 1600,
    radiusM: 820,
    airport: true,
    runways: [mkRunwayEnds(23_410, 8_190, 121, 1600, 108, '12', '30')],
  },
  {
    id: 'ENNO',
    name: 'Notodden (Telemark West Reserve)',
    x: -78_500,
    y: -36_790,
    elevationM: 19,
    longestM: 1393,
    radiusM: 710,
    airport: true,
    runways: [mkRunwayEnds(-78_500, -36_790, 122, 1393, 19, '12', '30')],
  },
  {
    id: 'ENSN',
    name: 'Skien Geiteryggen (South Telemark)',
    x: -58_700,
    y: -79_190,
    elevationM: 141,
    longestM: 1402,
    radiusM: 715,
    airport: true,
    runways: [mkRunwayEnds(-58_700, -79_190, 11, 1402, 141, '01', '19')],
  },
];

export const OSLO_EAST_E6_ROUTE: Array<{ name: string; x: number; y: number }> = [
  { name: 'Moss / Rygge Airhead (ENRY)', x: 9_400, y: -57_590 },
  { name: 'Moss E6 Narrows', x: 9_800, y: -49_500 },
  { name: 'Vestby E6', x: 8_900, y: -32_800 },
  { name: 'Ås / Korsegården E6', x: 8_500, y: -23_900 },
  { name: 'Vinterbro E6 Junction', x: 9_600, y: -16_200 },
  { name: 'Lørenskog / E6 Approach', x: 18_500, y: 2_800 },
  { name: 'Kjeller Air Base (ENKJ)', x: 23_410, y: 8_190 },
  { name: 'Alnabru / Grorud E6', x: 14_200, y: 3_600 },
  { name: 'Oslo Ring 3 / Lysaker', x: 3_200, y: 1_500 },
  { name: 'Oslo Fornebu (ENFB)', x: 0, y: 0 },
];

export const OSLO_WEST_E18_ROUTE: Array<{ name: string; x: number; y: number }> = [
  { name: 'Sandefjord / Torp Beachhead (ENTO)', x: -20_040, y: -79_000 },
  { name: 'Tønsberg E18', x: -16_800, y: -68_200 },
  { name: 'Horten / Kopstad E18', x: -16_200, y: -50_800 },
  { name: 'Holmestrand Ridge E18', x: -18_500, y: -44_600 },
  { name: 'Sande / Drammensfjorden', x: -22_000, y: -33_500 },
  { name: 'Drammen Bridge (E18)', x: -23_200, y: -17_400 },
  { name: 'Lier / Tranby Pass E18', x: -17_600, y: -10_400 },
  { name: 'Asker E18', x: -10_400, y: -7_100 },
  { name: 'Sandvika / Bærum E18', x: -5_200, y: -300 },
  { name: 'Oslo Fornebu (ENFB)', x: 0, y: 0 },
];

/** Fallback simplified Skagerrak & Oslofjord coastline polygon `[lat, lon]` when map_vectors.js is not yet loaded. */
export const OSLOFJORD_COAST_POLYLINE: ReadonlyArray<readonly [number, number]> = [
  [58.75, 8.85], [58.88, 9.52], [59.01, 9.75], [59.00, 10.05], [59.11, 10.22],
  [59.07, 10.45], [59.26, 10.42], [59.42, 10.48], [59.65, 10.41], [59.74, 10.22],
  [59.69, 10.52], [59.89, 10.62], [59.87, 10.76], [59.67, 10.63], [59.44, 10.65],
  [59.26, 10.78], [59.12, 11.12], [59.09, 11.35], [58.88, 11.18], [58.75, 11.24],
];

export const OSLO_MAP_BOUNDS = {
  west: 8.32,
  east: 12.91,
  south: 58.74,
  north: 61.05,
};
