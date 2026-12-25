import type { Airfield } from '../data/airfieldLoader';
import type { StoryEventDefinition } from './storyEvents';
import type {
  AirfieldStatus, GroundFormation, NatoAirInventory, NavalTaskForce, PilotRecord,
  PersistentUnit, SovietAirInventory, SovietAirTypeId, SovietAirWingEntry,
  EmbarkedCargoUnit,
} from './types';

// Pure-TypeScript Operation Skagerrak Shield (Oslo 1986) theater data, OOB, airfields, routes, and branching story events.
// Coordinates use the ENFB local tangent plane: origin 59.8958 deg N, 10.6172 deg E (tools/world/common.py).

export const OSLO_ORIGIN_LAT = 59.8958;
export const OSLO_ORIGIN_LON = 10.6172;
export const OSLO_SOLAR_LON_DEG = 10.62;
export const OSLO_START_DAY_OF_MONTH = 20; // 20 MAR 1986 — 4 days after Iceland victory
export const OSLO_CAPITAL_X_M = 0; // ENFB Fornebu
export const OSLO_CAPITAL_Y_M = 0;
export const OSLO_SKAGERRAK_SOUTH_Y_M = -98_000; // Outer Oslofjord mouth (~Færder line)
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

export function createOsloAirfields(): AirfieldStatus[] {
  return [
    { id: 'ENGM', name: 'Oslo Gardermoen (Main NATO Base)', x: 27_000, y: 33_210, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
    { id: 'ENFB', name: 'Oslo Fornebu (Capital)', x: 0, y: 0, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
    { id: 'ENKJ', name: 'Kjeller (Skedsmo / E6 Guard)', x: 23_410, y: 8_190, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
    { id: 'ENNO', name: 'Notodden (West Telemark)', x: -78_500, y: -36_790, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
    { id: 'ENSN', name: 'Skien Geiteryggen (South Reserve)', x: -58_700, y: -79_190, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
    { id: 'ENRY', name: 'Moss Rygge (East Oslofjord)', x: 9_400, y: -57_590, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
    { id: 'ENTO', name: 'Sandefjord Torp (West Oslofjord)', x: -20_040, y: -79_000, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
  ];
}

export function createOsloNatoSamFormations(): GroundFormation[] {
  return [
    {
      id: 'nato-sam-engm',
      name: 'Gardermoen (ENGM) I-HAWK & RBS-70 Belt',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'north',
      airfieldId: 'ENGM',
      x: 25_200,
      y: 31_400,
      units: [
        { uid: 'nato-engm-hawk-rdr', typeId: 'ihawk-radar', hullName: 'ENGM AN/MPQ-50 I-HAWK Radar', dx: 0, dy: 0, headingDeg: 185, destroyed: false },
        { uid: 'nato-engm-hawk-1', typeId: 'ihawk-launcher', hullName: 'ENGM MIM-23B I-HAWK Alpha', dx: 110, dy: 95, headingDeg: 180, destroyed: false },
        { uid: 'nato-engm-hawk-2', typeId: 'ihawk-launcher', hullName: 'ENGM MIM-23B I-HAWK Bravo', dx: -115, dy: -90, headingDeg: 180, destroyed: false },
        { uid: 'nato-engm-rapier-1', typeId: 'rapier-launcher', hullName: 'ENGM RAF Regt Rapier FS.B2', dx: -160, dy: 120, headingDeg: 180, destroyed: false },
        { uid: 'nato-engm-vads-1', typeId: 'm163-vads', hullName: 'ENGM M163 VADS Perimeter', dx: 95, dy: -70, headingDeg: 180, destroyed: false },
        { uid: 'nato-engm-radome', typeId: 'nato-radome', hullName: 'Romerike CRC Radar Dome', dx: -240, dy: 45, headingDeg: 0, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-enfb',
      name: 'Oslo Fornebu (ENFB) I-HAWK & Rapier Belt',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'south',
      airfieldId: 'ENFB',
      x: -2_600,
      y: 1_900,
      units: [
        { uid: 'nato-enfb-hawk-rdr', typeId: 'ihawk-radar', hullName: 'ENFB AN/MPQ-50 I-HAWK Radar', dx: 0, dy: 0, headingDeg: 170, destroyed: false },
        { uid: 'nato-enfb-hawk-1', typeId: 'ihawk-launcher', hullName: 'ENFB MIM-23B I-HAWK', dx: 105, dy: 80, headingDeg: 175, destroyed: false },
        { uid: 'nato-enfb-rapier-1', typeId: 'rapier-launcher', hullName: 'ENFB Rapier Battery', dx: -120, dy: 85, headingDeg: 170, destroyed: false },
        { uid: 'nato-enfb-vads-1', typeId: 'm163-vads', hullName: 'ENFB M163 VADS', dx: -110, dy: -75, headingDeg: 170, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-enno',
      name: 'Notodden (ENNO) Western I-HAWK & Rapier Site',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'south',
      airfieldId: 'ENNO',
      x: -76_000,
      y: -35_200,
      units: [
        { uid: 'nato-enno-hawk-rdr', typeId: 'ihawk-radar', hullName: 'ENNO AN/MPQ-50 I-HAWK Radar', dx: 0, dy: 0, headingDeg: 115, destroyed: false },
        { uid: 'nato-enno-hawk-1', typeId: 'ihawk-launcher', hullName: 'ENNO MIM-23B I-HAWK', dx: 95, dy: 60, headingDeg: 115, destroyed: false },
        { uid: 'nato-enno-rapier-1', typeId: 'rapier-launcher', hullName: 'ENNO Rapier Point-Defence', dx: -110, dy: -50, headingDeg: 115, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-enkj',
      name: 'Kjeller (ENKJ) Rapier & VADS Detachment',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'north',
      airfieldId: 'ENKJ',
      x: 22_800,
      y: 9_100,
      units: [
        { uid: 'nato-enkj-rapier-1', typeId: 'rapier-launcher', hullName: 'ENKJ Rapier Guard', dx: 0, dy: 0, headingDeg: 170, destroyed: false },
        { uid: 'nato-enkj-vads-1', typeId: 'm163-vads', hullName: 'ENKJ M163 VADS', dx: -85, dy: 65, headingDeg: 170, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-magero',
      name: 'Mågerø / Tjøme NATO CRC IADS Dome',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'south',
      airfieldId: 'ENTO',
      x: -11_200,
      y: -80_500,
      units: [
        { uid: 'nato-magero-radome', typeId: 'nato-radome', hullName: 'Mågerø Coastal IADS Dome', dx: 0, dy: 0, headingDeg: 0, destroyed: false },
      ],
    },
  ];
}

export function createOsloSovietAirInventory(): SovietAirInventory {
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
    'yak-38': mk('yak-38', 'Yak-38M Forger-A', 'kiev', 'None in Baltic Fleet (Skagerrak)', 0),
    'ka-27': mk('ka-27', 'Ka-27PL/RLD Helix', 'kiev', 'Baltic KUG Escorts', 8),
    'tu-95': mk('tu-95', 'Tu-95RTs Bear-D', 'kola', 'Bykhov / Baltic MRAD', 2),
    'tu-22m3': mk('tu-22m3', 'Tu-22M3 Backfire-C', 'kola', 'Tartu / 132nd TBAP (Estonia)', 10),
    'tu-16k': mk('tu-16k', 'Tu-16K/P Badger-H', 'kola', 'Kaliningrad / Baltic Fleet AV-MF', 4),
    'a-50': mk('a-50', 'A-50 Mainstay AEW', 'kola', 'Šiauliai / Baltic PVO', 2),
    'il-76md': mk('il-76md', 'Il-76MD Candid', 'vta', 'Pskov / 334th VTAP', 8),
    'an-22': mk('an-22', 'An-22 Antei', 'vta', 'Migalovo / 8th VTAP', 3),
    'an-12': mk('an-12', 'An-12BP Cub', 'vta', 'Baltic Tactical VTA', 6),
    'su-25': mk('su-25', 'Su-25 Frogfoot', 'airhead', 'Forward Oslofjord Airhead', 0),
    'mi-24v': mk('mi-24v', 'Mi-24V Hind-E', 'airhead', 'Forward Oslofjord Airhead', 0),
    'mig-23mld': mk('mig-23mld', 'MiG-23MLD Flogger-K', 'airhead', 'Forward Oslofjord Airhead', 0),
    'mig-29': mk('mig-29', 'MiG-29 Fulcrum-A', 'airhead', 'Forward Oslofjord Airhead', 0),
    'su-27s': mk('su-27s', 'Su-27S Flanker-B', 'airhead', 'Forward Oslofjord Airhead', 0),
    'mig-31': mk('mig-31', 'MiG-31 Foxhound', 'airhead', 'Kjeller (ENKJ) Airhead', 0),
  };
}

export function createOsloNatoAirInventory(): NatoAirInventory {
  const entry = (name: string, n: number) => ({ name, initial: n, available: n, lost: 0 });
  return {
    'lightning-f6': entry('RAF Lightning F.6 / RNoAF QRA', 10),
    'e-3a': entry('E-3A Sentry (Bodø / Sola Orbit)', 1),
    'c-141b': entry('C-141B StarLifter', 4),
    'c-130h': entry('C-130H Hercules', 4),
    'vc10-c1': entry('VC10 C.1', 3),
  };
}

/** What each landing ship of the Baltic force carries. */
export function createOsloShipManifests(): Record<string, EmbarkedCargoUnit[]> {
  return {
    'deso-tortsev': [
      { uid: 'amp-inf-1', typeId: 'naval-infantry', label: '61st Naval Inf. Platoon', wave: 1 },
      { uid: 'amp-pt76-1', typeId: 'pt-76', label: 'PT-76B Amphibious Tank', wave: 1 },
      { uid: 'amp-btr-1', typeId: 'btr-80', label: 'BTR-80 APC', wave: 1 },
      { uid: 'amp-fuel-1', typeId: 'kamaz-fuel', label: 'KamAZ-4310 POL Bowzer', wave: 1 },
      { uid: 'amp-w2-1', typeId: 'naval-infantry', label: '2nd Echelon Naval Inf.', wave: 2 },
    ],
    'deso-ilyichev': [
      { uid: 'amp-pt76-2', typeId: 'pt-76', label: 'PT-76B Amphibious Tank', wave: 1 },
      { uid: 'amp-mtlb-1', typeId: 'mt-lb', label: 'MT-LB Command Tractor', wave: 1 },
      { uid: 'amp-bm21-1', typeId: 'bm-21', label: 'BM-21 Grad MRL', wave: 1 },
      { uid: 'amp-zsu-1', typeId: 'zsu-23-4', label: 'ZSU-23-4 Shilka SPAAG', wave: 1 },
      { uid: 'amp-w2-2', typeId: 'bmp-2', label: 'BMP-2 IFV', wave: 2 },
    ],
    'deso-gornyak': [
      { uid: 'amp-t80-1', typeId: 't-80bv', label: 'T-80BV MBT', wave: 1 },
      { uid: 'amp-btr-2', typeId: 'btr-80', label: 'BTR-80 APC', wave: 1 },
      { uid: 'amp-sa8-1', typeId: 'sa-8-telar', label: 'SA-8B Gecko TELAR', wave: 1 },
      { uid: 'amp-w3-1', typeId: 'bmp-2', label: 'BMP-2 IFV', wave: 3 },
    ],
    'deso-pobedonosets': [
      { uid: 'amp-spg-1', typeId: 'spg-2s3', label: '2S3 Akatsiya 152mm SPG', wave: 1 },
      { uid: 'amp-bmp-1', typeId: 'bmp-2', label: 'BMP-2 IFV', wave: 1 },
      { uid: 'amp-w2-3', typeId: 'pt-76', label: 'PT-76B Recon Tank', wave: 2 },
    ],
    'deso-bdk45': [
      { uid: 'amp-t80-2', typeId: 't-80bv', label: 'T-80BV MBT', wave: 1 },
      { uid: 'amp-sa13-1', typeId: 'sa-13-telar', label: 'SA-13 Gopher IR-SAM', wave: 1 },
      { uid: 'amp-w3-2', typeId: 'naval-infantry', label: '3rd Echelon Naval Inf.', wave: 3 },
    ],
    'deso-aist-1': [
      { uid: 'amp-inf-2', typeId: 'naval-infantry', label: 'Air-Cushion Assault Squad', wave: 1 },
      { uid: 'amp-pt76-3', typeId: 'pt-76', label: 'PT-76B Assault Tank', wave: 1 },
    ],
    'deso-aist-2': [
      { uid: 'amp-bmd-1', typeId: 'bmd-2', label: 'BMD-2 Airborne IFV', wave: 1 },
    ],
    'deso-ondatra-1': [
      { uid: 'amp-w2-4', typeId: 'ural-4320', label: 'Ural-4320 Munitions Truck', wave: 2 },
    ],
    'deso-ondatra-2': [
      { uid: 'amp-w3-3', typeId: 'kamaz-fuel', label: 'KamAZ-4310 Reserve Fuel', wave: 3 },
    ],
    'deso-roro': [
      { uid: 'amp-t72-1', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 2 },
      { uid: 'amp-t72-2', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 2 },
      { uid: 'amp-t72-3', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 3 },
      { uid: 'amp-t72-4', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 3 },
    ],
  };
}

export function createOsloTaskForces(
  withCargo: (s: PersistentUnit) => PersistentUnit,
): NavalTaskForce[] {
  return [
    {
      id: 'tf-deso',
      name: 'Baltic 76th Landing Brigade (DESO)',
      role: 'amphibious',
      x: 4_000,
      y: -158_000, // Outer Skagerrak approaching Oslofjord mouth
      destX: -6_500,
      destY: -94_000, // Outer Oslofjord off Sandefjord / Torp
      speedKt: 16,
      spotted: false,
      anchored: false,
      landed: false,
      offloadWaves: 0,
      nextOffloadHour: null,
      ships: [
        withCargo({ uid: 'deso-tortsev', typeId: 'ship-alligator', hullName: 'BDK Voronezhskiy Komsomolets', dx: 0, dy: 0, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-ilyichev', typeId: 'ship-alligator', hullName: 'BDK Doneckiy Shakhter', dx: 700, dy: -520, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-gornyak', typeId: 'ship-ropucha', hullName: 'BDK-105', dx: -700, dy: -520, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-pobedonosets', typeId: 'ship-ropucha', hullName: 'BDK-43', dx: 1200, dy: -1150, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-bdk45', typeId: 'ship-ropucha', hullName: 'BDK-58', dx: -1200, dy: -1150, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-aist-1', typeId: 'ship-aist', hullName: 'MDK-94 (Baltic Aist LCAC)', dx: 480, dy: 520, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-aist-2', typeId: 'ship-aist', hullName: 'MDK-109 (Baltic Aist LCAC)', dx: -480, dy: 520, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-ondatra-1', typeId: 'ship-ondatra', hullName: 'D-705 (Ondatra LCM)', dx: 960, dy: 280, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-ondatra-2', typeId: 'ship-ondatra', hullName: 'D-708 (Ondatra LCM)', dx: -960, dy: 280, headingDeg: 0, destroyed: false }),
        withCargo({ uid: 'deso-roro', typeId: 'ship-roro', hullName: 'Geroi Shipki (Baltic Ro-Ro)', dx: 0, dy: -2100, headingDeg: 0, destroyed: false }),
        { uid: 'deso-chilikin', typeId: 'ship-chilikin', hullName: 'Olekma (Baltic Fleet Oiler)', dx: -850, dy: -2600, headingDeg: 0, destroyed: false },
        { uid: 'okp-murmansk', typeId: 'ship-sverdlov', hullName: 'Oktyabrskaya Revolyutsiya (Sverdlov)', dx: 0, dy: 1200, headingDeg: 0, destroyed: false },
        { uid: 'deso-krivak-1', typeId: 'ship-krivak', hullName: 'Silny', dx: 1100, dy: 900, headingDeg: 0, destroyed: false },
        { uid: 'deso-krivak-2', typeId: 'ship-krivak', hullName: 'Storozhevoy', dx: -1100, dy: 900, headingDeg: 0, destroyed: false },
      ],
    },
    {
      id: 'tf-kug',
      name: 'Baltic Missile Strike Group (KUG)',
      role: 'kug',
      x: -14_000,
      y: -150_000,
      destX: 2_500,
      destY: -102_000, // Anchored off Færder mouth guarding the fjord approaches
      speedKt: 18,
      spotted: false,
      anchored: false,
      landed: false,
      offloadWaves: 0,
      nextOffloadHour: null,
      ships: [
        { uid: 'kug-kirov', typeId: 'ship-kirov', hullName: 'Kalinin (Baltic Kirov)', dx: 0, dy: 0, headingDeg: 0, destroyed: false },
        { uid: 'kug-ustinov', typeId: 'ship-slava', hullName: 'Chervona Ukraina', dx: 1150, dy: -850, headingDeg: 0, destroyed: false },
        { uid: 'kug-sovremenny', typeId: 'ship-sovremenny', hullName: 'Okrylenny', dx: -1250, dy: 700, headingDeg: 0, destroyed: false },
        { uid: 'kug-otchayanny', typeId: 'ship-sovremenny', hullName: 'Otlichny', dx: 1250, dy: 700, headingDeg: 0, destroyed: false },
        { uid: 'kug-kashin', typeId: 'ship-kashin', hullName: 'Slavny (Radar Picket)', dx: 0, dy: 2400, headingDeg: 0, destroyed: false },
      ],
    },
    {
      id: 'tf-kpug',
      name: 'Skagerrak ASW & EW Screen Group',
      role: 'carrier',
      x: 20_000,
      y: -165_000,
      destX: 9_000,
      destY: -112_000, // Outer Hvaler / Skagerrak offshore screen
      speedKt: 18,
      spotted: false,
      anchored: false,
      landed: false,
      offloadWaves: 0,
      nextOffloadHour: null,
      ships: [
        { uid: 'kpug-isakov', typeId: 'ship-kresta2', hullName: 'Kronstadt', dx: -1100, dy: 650, headingDeg: 0, destroyed: false },
        { uid: 'kpug-makarov', typeId: 'ship-kresta2', hullName: 'Vasiliy Chapaev', dx: 1100, dy: 650, headingDeg: 0, destroyed: false },
        { uid: 'kpug-udaloy', typeId: 'ship-udaloy', hullName: 'Admiral Tributs', dx: -1300, dy: -800, headingDeg: 0, destroyed: false },
        { uid: 'kpug-kulakov', typeId: 'ship-udaloy', hullName: 'Admiral Spiridonov', dx: 1300, dy: -800, headingDeg: 0, destroyed: false },
        { uid: 'kpug-lira', typeId: 'ship-balzam', hullName: 'Pribaltika (Balzam SIGINT AGI)', dx: 0, dy: -2000, headingDeg: 0, destroyed: false },
      ],
    },
  ];
}

/**
 * Carry over surviving active RAF No. 617 Sqn Detachment aircrew & medals from a victorious Iceland defense
 * onto the Gardermoen Oslo sequel deployment.
 */
export function buildCarryoverPilotRoster(prev?: { squadron?: { roster?: PilotRecord[] } } | null): PilotRecord[] {
  const defaultRoster: PilotRecord[] = [
    { id: 'p-1', callsign: 'VULCAN 1', rank: 'Sqn Ldr', name: 'A. Vance (YOU)', isPlayer: true, status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-2', callsign: 'VULCAN 2', rank: 'Flt Lt', name: 'G. Alistair (Wingman)', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-3', callsign: 'VULCAN 3', rank: 'Flt Lt', name: 'R. Callaghan', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-4', callsign: 'VULCAN 4', rank: 'Fg Off', name: 'M. Hargreaves', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-5', callsign: 'VULCAN 5', rank: 'Sqn Ldr', name: 'D. MacLeod', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-6', callsign: 'VULCAN 6', rank: 'Flt Lt', name: 'C. Pemberton', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
  ];
  const prevRoster = prev?.squadron?.roster;
  if (!prevRoster || prevRoster.length === 0) return defaultRoster;

  const survivors = prevRoster
    .filter((p) => p.status === 'active')
    .slice(0, 8)
    .map((p) => ({
      ...p,
      medals: p.medals.includes('Iceland Star (1986)') ? [...p.medals] : [...p.medals, 'Iceland Star (1986)'],
    }));

  if (!survivors.some((p) => p.isPlayer)) {
    survivors.unshift({ ...defaultRoster[0]!, medals: ['Iceland Star (1986)'] });
  }
  const takenIds = new Set(survivors.map((p) => p.id));
  for (const fallback of defaultRoster) {
    if (survivors.length >= 6) break;
    if (!takenIds.has(fallback.id)) {
      survivors.push({ ...fallback });
      takenIds.add(fallback.id);
    }
  }
  return survivors;
}

export const OSLO_STORY_EVENTS: readonly StoryEventDefinition[] = [
  {
    id: 'oslo-skagerrak-minelaying',
    title: 'RNoN Submarine Kobben Strikes Skagerrak Convoy',
    once: true,
    priority: 86,
    condition: {
      packIds: ['oslo-1986'],
      minTurn: 3,
      hostilitiesOpen: true,
      maxMaxFrontPct: 60,
      forbiddenFlags: ['kobbenMinelaying'],
      chance: 0.6,
    },
    effect: {
      category: 'intel',
      setFlags: { kobbenMinelaying: true },
      reliefEtaDeltaHours: -3,
      theaterEvent: 'FLASH DISPATCH [KOBBEN / SKAGERRAK]: Royal Norwegian Navy Type-207 submarines laid acoustic mines across the Færder narrows (-3h NATO Brigade ETA).',
      strategicImpact: 'Skagerrak submarine ambush accelerated NORTHAG Brigade arrival (-3h ETA).',
    },
  },
  {
    id: 'oslo-ukmf-bergen-airlift',
    title: 'UKMF & Bergen F-16 Detachment Ferries East',
    once: true,
    priority: 82,
    condition: {
      packIds: ['oslo-1986'],
      minTurn: 4,
      hostilitiesOpen: true,
      maxSquadronAirframes: 12,
      forbiddenFlags: ['bergenBridgeOpen'],
      chance: 0.65,
    },
    effect: {
      category: 'reinforcement',
      setFlags: { bergenBridgeOpen: true },
      airframesDelta: 1,
      natoAirDelta: { 'lightning-f6': 2 },
      theaterEvent: 'FLASH DISPATCH [BERGEN AIR BRIDGE]: Sola & Flesland tankers ferried +1 reserve TSR-2 and +2× interceptor escorts across Hardangervidda to Gardermoen (ENGM).',
      strategicImpact: 'Gardermoen air wing reinforced → +1× BAC TSR-2 & +2× Lightning F.6.',
    },
  },
  {
    id: 'oslo-northsea-ordnance-shuttle',
    title: 'RAF Lossiemouth Urgent Ordnance Airlift',
    once: true,
    priority: 80,
    condition: {
      packIds: ['oslo-1986'],
      minTurn: 4,
      hostilitiesOpen: true,
      minLowDepotWeapon: true,
      forbiddenFlags: ['lossiemouthAirlift'],
      chance: 0.72,
    },
    effect: {
      category: 'reinforcement',
      setFlags: { lossiemouthAirlift: true },
      depotDelta: { seaEagle: 4, alarm: 6, paveway: 6, aim9l: 8 },
      theaterEvent: 'FLASH DISPATCH [RAF LOSSIEMOUTH]: Low-level C-130K Hercules flight dodged Skagerrak radar to land Sea Eagles (+4), ALARMs (+6), Paveway IIs (+6) & AIM-9Ls (+8) at ENGM.',
      strategicImpact: 'Gardermoen ordnance stocks topped up → +4 Sea Eagle, +6 ALARM, +6 Paveway II, +8 AIM-9L.',
    },
  },
  {
    id: 'oslo-drammen-bridge-blown',
    title: 'Norwegian Engineers Blow Glomma & Drammen Bridges',
    once: true,
    priority: 78,
    condition: {
      packIds: ['oslo-1986'],
      minTurn: 5,
      hostilitiesOpen: true,
      minMaxFrontPct: 45,
      maxMaxFrontPct: 85,
      forbiddenFlags: ['drammenBridgesBlown'],
      chance: 0.65,
    },
    effect: {
      category: 'intel',
      setFlags: { drammenBridgesBlown: true },
      frontPushDeltaPct: -4,
      theaterEvent: 'FLASH DISPATCH [HV-02 ENGINEERS]: Norwegian Home Guard dropped key E6 & Drammenselva highway spans ahead of Soviet armour (-4% advance)!',
      strategicImpact: 'Highway bridges demolished → Soviet E6/E18 spearheads pushed back -4% awaiting PMP pontoons.',
    },
  },
  {
    id: 'oslo-tartu-backfire-raid',
    title: 'Tartu Backfire EW Surge Across Skagerrak',
    once: true,
    priority: 75,
    condition: {
      packIds: ['oslo-1986'],
      minTurn: 5,
      hostilitiesOpen: true,
      tempos: ['hard', 'onslaught'],
      forbiddenFlags: ['tartuEcmBarrage'],
      chance: 0.45,
    },
    effect: {
      category: 'crisis',
      setFlags: { tartuEcmBarrage: true },
      reliefEtaDeltaHours: 3,
      airheadRepairDeltaHours: -3,
      theaterEvent: 'FLASH DISPATCH [BALTIC ECM]: Baltic Tu-22M3 / Tu-16P barrage jammed Skagerrak IADS datalinks (+3h NATO Relief ETA, -3h ENRY/ENTO repair time).',
      strategicImpact: 'Heavy Baltic EW jamming accelerated Soviet airhead repairs (-3h).',
    },
  },
  {
    id: 'oslo-fjord-fortress-batteries',
    title: 'Oscarsborg & Coastal Torpedo Batteries Opened Fire',
    once: true,
    priority: 89,
    condition: {
      packIds: ['oslo-1986'],
      minTurn: 4,
      hostilitiesOpen: true,
      natoReliefArrived: true,
      forbiddenFlags: ['oscarsborgBatteryReady'],
      chance: 0.78,
    },
    effect: {
      category: 'reinforcement',
      setFlags: { oscarsborgBatteryReady: true },
      natoStrengthDelta: 10,
      frontPushDeltaPct: -4,
      theaterEvent: 'FLASH DISPATCH [OSCARSBORG / DRØBAK]: Coastal fortress gun/torpedo batteries & NATO MLRS locked down Oslofjord narrows (+10% NATO ground strength, -4% push)!',
      strategicImpact: 'Drøbak coastal defenses & NATO artillery slowed Soviet fjord logistics (-4% push).',
    },
  },
];
