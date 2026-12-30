import rawCatalog from '../../content/reference/expansion-fighters.json';

// Typed accessors for the pre-populated Cold War engine, radar, IRST, fighter, and weapon reference catalog
// used when authoring new aircraft and future theater expansion packs.

export interface EngineReferenceSpec {
  name: string;
  dryThrustKgf?: number;
  reheatThrustKgf?: number;
  dryThrustN?: number;
  reheatThrustN?: number;
  emergencyReheatN?: number;
  emergencyReheatSfcKgfH?: number;
  dryMassKg?: number;
  sfcDryKgfH?: number;
  sfcMinKgfH?: number;
  sfcMinAbKgfH?: number;
  sfcReheatKgfH?: number;
  sfcDrySI?: number;
  sfcReheatSI?: number;
  spoolUpNotes?: string;
  pressureRatio?: number;
  bypassRatio?: number;
  airflowKgS?: number;
  spools?: number;
  compressorStages?: number;
  aircraft: readonly string[];
  notes?: string;
}

export interface RadarReferenceSpec {
  name: string;
  designation?: string;
  faction: 'ussr' | 'nato';
  massKg?: number;
  antennaDiameterCm?: number;
  antennaAreaM2?: number;
  highAltDetectKm?: { fighter3m2?: number; bomber?: number };
  highAltTrackKm?: { fighter3m2?: number; bomber?: number };
  lowAltDetectKm?: { fighter3m2?: number; bomber?: number };
  lowAltTrackKm?: { fighter3m2?: number; bomber?: number };
  notes?: string;
}

export interface IrstReferenceSpec {
  name: string;
  clearSkyFighterKm: number;
  clearSkyBomberKm: number;
  earthBgFighterKm: number;
  earthBgBomberKm: number;
  overcastFighterKm: number;
  overcastBomberKm: number;
  sunlitCloudFighterKm: number;
  sunlitCloudBomberKm: number;
  detector?: string;
  notes?: string;
}

export interface FighterReferenceSpec {
  name: string;
  faction: 'ussr' | 'nato';
  inLiveSim: boolean;
  emptyKg: number;
  internalFuelL?: number;
  internalFuelKgT1?: number;
  internalFuelKgTs1?: number;
  wingAreaM2?: number;
  engineId: string | null;
  engineCount: number;
  radarId: string | null;
  irstId: string | null;
  rwr: string;
  datalink: string;
  maxMach?: number;
  armedMaxMach?: number;
  maxG?: number;
  wingSweepLimits?: Record<string, string>;
  sustainedTurnDegS?: {
    sl_or_1km?: number;
    mid_15kft?: number;
    high_25k_30kft?: number;
    notes?: string;
  };
  typicalWeapons: readonly string[];
  notes?: string;
}

export interface WeaponReferenceSpec {
  name: string;
  class: string;
  massKg?: number;
  warheadKg?: number;
  maxLaunchKmSLHeadOn?: number;
  maxLaunchKmHighHeadOn?: number;
  maxLaunchKmSLTailOn?: number;
  maxLaunchKmHighTailOn?: number;
  aspectDeg?: number;
  maxTargetG?: number;
  notes?: string;
}

export interface AirDefenseC2ReferenceSpec {
  name: string;
  maxSamSites: number;
  maxInterceptors: number;
  maxTracks: number;
  rangeKm: number;
  notes?: string;
}

export interface ExpansionFighterCatalog {
  schemaVersion: number;
  sourceNotes: string;
  fuelDensitiesKgPerL: Readonly<Record<string, number>>;
  engines: Readonly<Record<string, EngineReferenceSpec>>;
  radars: Readonly<Record<string, RadarReferenceSpec>>;
  irsts: Readonly<Record<string, IrstReferenceSpec>>;
  fighters: Readonly<Record<string, FighterReferenceSpec>>;
  weapons: Readonly<Record<string, WeaponReferenceSpec>>;
  airDefenseC2: Readonly<Record<string, AirDefenseC2ReferenceSpec>>;
  propulsionMechanics?: Record<string, unknown>;
  aerodynamics?: Record<string, unknown>;
  flightBenchmarks?: Record<string, unknown>;
}

const catalog = rawCatalog as unknown as ExpansionFighterCatalog;

/** Full pre-populated Cold War reference catalog for future expansion packs. */
export function expansionCatalog(): ExpansionFighterCatalog {
  return catalog;
}

export function expansionFighterById(id: string): FighterReferenceSpec | null {
  return catalog.fighters[id] ?? null;
}

export function expansionEngineById(id: string): EngineReferenceSpec | null {
  return catalog.engines[id] ?? null;
}

export function expansionRadarById(id: string): RadarReferenceSpec | null {
  return catalog.radars[id] ?? null;
}

export function expansionIrstById(id: string): IrstReferenceSpec | null {
  return catalog.irsts[id] ?? null;
}

export function expansionWeaponById(id: string): WeaponReferenceSpec | null {
  return catalog.weapons[id] ?? null;
}
