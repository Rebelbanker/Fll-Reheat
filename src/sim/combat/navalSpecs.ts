// Strictly authentic 1986 Soviet Red Banner Northern Fleet vessel specifications. The figures are in content/ground/vessels.json.
// Used by SamDefenseDirector, RwrSystem, Engagement (AK-630/PK-2 defense), and the Operation Northern Watch campaign.
// Note: Ivan Rogov-class LPDs (Proj. 1174) are intentionally excluded — in May 1986 both commissioned hulls
// (Ivan Rogov & Aleksandr Nikolayev) belonged to the Pacific Fleet; Mitrofan Moskalenko joined the Northern Fleet in 1990.

export type NavalDetachmentRole = 'KUG' | 'KPUG' | 'OKP' | 'DESO' | 'AGI';

export interface NavalSamArmament {
  system: string;
  nato: string;
  radar: string;
  maxRangeM: number;
  minAltM: number;
  channels: number;
  missiles: number;
}

export interface SovietVesselSpec {
  id: string;
  name: string;
  project: string;
  role: NavalDetachmentRole;
  /** Authentic 1986 Northern Fleet hull names. */
  northernFleetHulls: string[];
  displacementT: number;
  lengthM: number;
  beamM: number;
  maxSpeedKt: number;
  airWing?: string;
  amphibLift?: { vehicles: number; troops: number; note: string };
  surfaceWeapons: string;
  aaArmament: {
    primarySam: NavalSamArmament | null;
    secondarySam: NavalSamArmament | null;
    ciwsGuns: string;
    manpads: boolean;
    chaffSystem: 'PK-2' | 'PK-16' | null;
    /** Probability (0..1) that ship AK-630 CIWS + PK-2/PK-16 chaff defeats a single unjammed sea-skimming ASM. */
    seaSkimmerDefProb: number;
    /** Sea-skimmers its close-in guns take on at a time. Left out: one. */
    closeInChannels?: number;
  };
  rwrSymbol: string | null;
  searchRadarRangeM: number;
  lockRadarRangeM: number;
}

/** Every Soviet ship class by id. Empty until the data layer has read content/ground/vessels.json (src/data/armoury.ts). */
export const SOVIET_VESSEL_SPECS: Record<string, SovietVesselSpec> = {};

