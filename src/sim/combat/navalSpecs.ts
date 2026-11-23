// Strictly authentic 1986 Soviet Red Banner Northern Fleet vessel specifications (pure sim data).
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
  };
  rwrSymbol: string | null;
  searchRadarRangeM: number;
  lockRadarRangeM: number;
}

export const SOVIET_VESSEL_SPECS: Record<string, SovietVesselSpec> = {
  'ship-kiev': {
    id: 'ship-kiev',
    name: 'Kiev-class Heavy Aviation Cruiser',
    project: 'Project 1143 Krechyet',
    role: 'KPUG',
    northernFleetHulls: ['Kiev'],
    displacementT: 41_370,
    lengthM: 273,
    beamM: 53,
    maxSpeedKt: 32,
    airWing: '12x Yak-38M Forger (279th OKShAP), 19x Ka-27PL / Ka-25Ts helicopters',
    surfaceWeapons: '8x P-500 Bazalt (SS-N-12 Sandbox), 2x2 76mm AK-726',
    aaArmament: {
      primarySam: { system: 'M-11 Shtorm', nato: 'SA-N-3 Goblet', radar: '4R60 Grom (Head Lights)', maxRangeM: 34_000, minAltM: 100, channels: 2, missiles: 72 },
      secondarySam: { system: 'M-4 Osa-M', nato: 'SA-N-4 Gecko', radar: '4R33 (Pop Group)', maxRangeM: 12_000, minAltM: 25, channels: 1, missiles: 40 },
      ciwsGuns: '8x AK-630 30mm rotary CIWS (Bass Tilt)',
      manpads: false,
      chaffSystem: 'PK-2',
      seaSkimmerDefProb: 0.34,
    },
    rwrSymbol: 'KV',
    searchRadarRangeM: 165_000,
    lockRadarRangeM: 35_000,
  },
  'ship-kirov': {
    id: 'ship-kirov',
    name: 'Kirov-class Nuclear Battlecruiser',
    project: 'Project 1144 Orlan',
    role: 'KUG',
    northernFleetHulls: ['Kirov'],
    displacementT: 28_000,
    lengthM: 252,
    beamM: 28.5,
    maxSpeedKt: 31,
    airWing: '3x Ka-27PL / Ka-25Ts helicopters',
    surfaceWeapons: '20x P-700 Granit (SS-N-19 Shipwreck), 2x 100mm AK-100',
    aaArmament: {
      primarySam: { system: 'S-300F Fort', nato: 'SA-N-6 Grumble', radar: '3R41 Volna (Top Dome)', maxRangeM: 72_000, minAltM: 25, channels: 6, missiles: 96 },
      secondarySam: { system: 'M-4 Osa-M', nato: 'SA-N-4 Gecko', radar: '4R33 (Pop Group)', maxRangeM: 12_000, minAltM: 25, channels: 1, missiles: 40 },
      ciwsGuns: '8x AK-630 30mm rotary CIWS (Bass Tilt)',
      manpads: false,
      chaffSystem: 'PK-2',
      seaSkimmerDefProb: 0.38,
    },
    rwrSymbol: 'KR',
    searchRadarRangeM: 190_000,
    lockRadarRangeM: 75_000,
  },
  'ship-slava': {
    id: 'ship-slava',
    name: 'Slava-class Guided-Missile Cruiser',
    project: 'Project 1164 Atlant',
    role: 'KUG',
    northernFleetHulls: ['Marshal Ustinov'],
    displacementT: 11_490,
    lengthM: 186,
    beamM: 20.8,
    maxSpeedKt: 32,
    airWing: '1x Ka-27 / Ka-25Ts helicopter',
    surfaceWeapons: '16x P-500 Bazalt (SS-N-12 Sandbox), 1x2 130mm AK-130',
    aaArmament: {
      primarySam: { system: 'S-300F Fort', nato: 'SA-N-6 Grumble', radar: '3R41 Volna (Top Dome)', maxRangeM: 68_000, minAltM: 25, channels: 6, missiles: 64 },
      secondarySam: { system: 'M-4 Osa-M', nato: 'SA-N-4 Gecko', radar: '4R33 (Pop Group)', maxRangeM: 12_000, minAltM: 25, channels: 1, missiles: 40 },
      ciwsGuns: '6x AK-630 30mm rotary CIWS (Bass Tilt)',
      manpads: false,
      chaffSystem: 'PK-2',
      seaSkimmerDefProb: 0.35,
    },
    rwrSymbol: 'SL',
    searchRadarRangeM: 175_000,
    lockRadarRangeM: 70_000,
  },
  'ship-kresta2': {
    id: 'ship-kresta2',
    name: 'Kresta II-class ASW/AAW Cruiser',
    project: 'Project 1134A Berkut-A',
    role: 'KPUG',
    northernFleetHulls: ['Admiral Isakov', 'Admiral Makarov', 'Kronshtadt', 'Marshal Timoshenko', 'Admiral Yumashev'],
    displacementT: 7_535,
    lengthM: 159,
    beamM: 17,
    maxSpeedKt: 33,
    airWing: '1x Ka-25PL helicopter',
    surfaceWeapons: '8x URK-3 Metel (SS-N-14 Silex), 2x2 57mm AK-725',
    aaArmament: {
      primarySam: { system: 'M-11 Shtorm', nato: 'SA-N-3 Goblet', radar: '4R60 Grom (Head Lights)', maxRangeM: 34_000, minAltM: 100, channels: 2, missiles: 48 },
      secondarySam: null,
      ciwsGuns: '4x AK-630 30mm rotary CIWS (Bass Tilt)',
      manpads: false,
      chaffSystem: 'PK-2',
      seaSkimmerDefProb: 0.24,
    },
    rwrSymbol: 'K2',
    searchRadarRangeM: 145_000,
    lockRadarRangeM: 34_000,
  },
  'ship-sverdlov': {
    id: 'ship-sverdlov',
    name: 'Sverdlov-class Gun Cruiser (Fire Support)',
    project: 'Project 68bis',
    role: 'OKP',
    northernFleetHulls: ['Murmansk', 'Aleksandr Nevsky'],
    displacementT: 16_640,
    lengthM: 210,
    beamM: 22,
    maxSpeedKt: 32,
    surfaceWeapons: '12x 152mm/50 B-38 (4 triple turrets — heavy shore bombardment), 12x 100mm SM-5-1',
    aaArmament: {
      primarySam: null,
      secondarySam: null,
      ciwsGuns: '12x 100mm DP + 32x 37mm V-11 optical/radar AAA (no SAMs)',
      manpads: false,
      chaffSystem: null,
      seaSkimmerDefProb: 0.08,
    },
    rwrSymbol: 'GS',
    searchRadarRangeM: 85_000,
    lockRadarRangeM: 0,
  },
  'ship-sovremenny': {
    id: 'ship-sovremenny',
    name: 'Sovremenny-class Guided-Missile Destroyer',
    project: 'Project 956 Sarych',
    role: 'KUG',
    northernFleetHulls: ['Sovremenny', 'Otchayanny', 'Otlichnyy'],
    displacementT: 7_940,
    lengthM: 156,
    beamM: 17.3,
    maxSpeedKt: 32,
    airWing: '1x Ka-27 helicopter',
    surfaceWeapons: '8x P-270 Moskit (SS-N-22 Sunburn), 2x2 130mm AK-130 (rapid shore bombardment)',
    aaArmament: {
      primarySam: { system: 'M-22 Uragan', nato: 'SA-N-7 Gadfly', radar: '6x MR-90 Orekh (Front Dome)', maxRangeM: 28_000, minAltM: 18, channels: 4, missiles: 48 },
      secondarySam: null,
      ciwsGuns: '4x AK-630 30mm rotary CIWS (Bass Tilt)',
      manpads: false,
      chaffSystem: 'PK-2',
      seaSkimmerDefProb: 0.30,
    },
    rwrSymbol: 'SV',
    searchRadarRangeM: 130_000,
    lockRadarRangeM: 30_000,
  },
  'ship-udaloy': {
    id: 'ship-udaloy',
    name: 'Udaloy-class Large ASW Destroyer',
    project: 'Project 1155 Fregat',
    role: 'KPUG',
    northernFleetHulls: ['Udaloy', 'Vice-Admiral Kulakov', 'Marshal Vasilevsky'],
    displacementT: 7_570,
    lengthM: 163,
    beamM: 19.3,
    maxSpeedKt: 30,
    airWing: '2x Ka-27PL ASW helicopters',
    surfaceWeapons: '8x URK-5 Rastrub (SS-N-14 Silex), 2x 100mm AK-100',
    aaArmament: {
      // Historically accurate 1986 quirk: SA-N-9 Kinzhal / Cross Sword radars were delayed until ~1989!
      primarySam: null,
      secondarySam: null,
      ciwsGuns: '4x AK-630 30mm rotary CIWS + 2x 100mm AK-100 (1986: SA-N-9 silos empty)',
      manpads: true,
      chaffSystem: 'PK-2',
      seaSkimmerDefProb: 0.22,
    },
    rwrSymbol: 'UD',
    searchRadarRangeM: 120_000,
    lockRadarRangeM: 0,
  },
  'ship-kashin': {
    id: 'ship-kashin',
    name: 'Kashin-class Radar Picket Destroyer',
    project: 'Project 61 / 61M',
    role: 'KUG',
    northernFleetHulls: ['Soobrazitelny', 'Smyshlenny', 'Ognevoy'],
    displacementT: 4_510,
    lengthM: 144,
    beamM: 15.8,
    maxSpeedKt: 35,
    surfaceWeapons: '4x P-15M Termit (61M), 2x2 76mm AK-726',
    aaArmament: {
      primarySam: { system: 'M-1 Volna', nato: 'SA-N-1 Goa', radar: '4R90 Yatagan (Peel Group)', maxRangeM: 22_000, minAltM: 100, channels: 1, missiles: 32 },
      secondarySam: null,
      ciwsGuns: '4x 76mm AK-726 DP (4x AK-630 on 61M)',
      manpads: false,
      chaffSystem: 'PK-16',
      seaSkimmerDefProb: 0.16,
    },
    rwrSymbol: 'KN',
    searchRadarRangeM: 125_000,
    lockRadarRangeM: 22_000,
  },
  'ship-krivak': {
    id: 'ship-krivak',
    name: 'Krivak I/II-class Escort Frigate',
    project: 'Project 1135 Burevestnik',
    role: 'DESO',
    northernFleetHulls: ['Bditelny', 'Doblestny', 'Dostoyny', 'Zadorny'],
    displacementT: 3_575,
    lengthM: 123,
    beamM: 14.2,
    maxSpeedKt: 32,
    surfaceWeapons: '4x URK-3 Metel (SS-N-14), 2x 100mm AK-100 (or 2x2 76mm)',
    aaArmament: {
      primarySam: { system: 'M-4 Osa-M', nato: 'SA-N-4 Gecko', radar: '4R33 (Pop Group)', maxRangeM: 12_000, minAltM: 25, channels: 1, missiles: 40 },
      secondarySam: null,
      ciwsGuns: '2x 100mm AK-100 DP',
      manpads: false,
      chaffSystem: 'PK-16',
      seaSkimmerDefProb: 0.14,
    },
    rwrSymbol: 'FK',
    searchRadarRangeM: 95_000,
    lockRadarRangeM: 13_000,
  },
  'ship-alligator': {
    id: 'ship-alligator',
    name: 'Alligator-class Heavy Landing Ship (BDK)',
    project: 'Project 1171 Tapir',
    role: 'DESO',
    northernFleetHulls: ['Aleksandr Tortsev', 'Petr Ilyichev'],
    displacementT: 4_700,
    lengthM: 113,
    beamM: 15.6,
    maxSpeedKt: 16.5,
    amphibLift: { vehicles: 20, troops: 350, note: 'Heavy beachable LST carrying T-55AMV/BTR-80 company + artillery' },
    surfaceWeapons: '1x2 57mm ZIF-31B, 1x40 122mm A-215 Grad-M beach rockets',
    aaArmament: {
      primarySam: null,
      secondarySam: null,
      ciwsGuns: '2x 57mm ZIF-31B optical AAA',
      manpads: true,
      chaffSystem: null,
      seaSkimmerDefProb: 0,
    },
    rwrSymbol: null,
    searchRadarRangeM: 0,
    lockRadarRangeM: 0,
  },
  'ship-ropucha': {
    id: 'ship-ropucha',
    name: 'Ropucha-class Tank Landing Ship (BDK)',
    project: 'Project 775',
    role: 'DESO',
    northernFleetHulls: ['Olenegorskiy Gornyak', 'Georgiy Pobedonosets', 'BDK-45', 'BDK-55', 'BDK-182'],
    displacementT: 4_080,
    lengthM: 112.5,
    beamM: 15.0,
    maxSpeedKt: 18,
    amphibLift: { vehicles: 12, troops: 190, note: 'Ro-Ro beachable LST carrying 61st Naval Infantry assault wave' },
    surfaceWeapons: '2x2 57mm AK-725, 2x40 122mm A-215 Grad-M beach rockets',
    aaArmament: {
      primarySam: null,
      secondarySam: null,
      ciwsGuns: '4x 57mm AK-725 (Muff Cob)',
      manpads: true,
      chaffSystem: null,
      seaSkimmerDefProb: 0,
    },
    rwrSymbol: null,
    searchRadarRangeM: 0,
    lockRadarRangeM: 0,
  },
  'ship-roro': {
    id: 'ship-roro',
    name: 'Mobilized MMP Arctic Ro-Ro Transport',
    project: 'Inzhener Machulskiy / SA-15 Class',
    role: 'DESO',
    northernFleetHulls: ['Inzhener Machulskiy', 'Kapitan Smirnov'],
    displacementT: 14_500,
    lengthM: 140,
    beamM: 19.2,
    maxSpeedKt: 17,
    amphibLift: { vehicles: 45, troops: 500, note: '2nd-echelon Motorized Rifle T-72B/SA-11 & fuel for East Iceland piers' },
    surfaceWeapons: 'Unarmed mobilized Ministry of Merchant Fleet vessel',
    aaArmament: {
      primarySam: null,
      secondarySam: null,
      ciwsGuns: 'None (unarmed merchantman)',
      manpads: false,
      chaffSystem: null,
      seaSkimmerDefProb: 0,
    },
    rwrSymbol: null,
    searchRadarRangeM: 0,
    lockRadarRangeM: 0,
  },
  'ship-chilikin': {
    id: 'ship-chilikin',
    name: 'Boris Chilikin-class Fleet Replenishment Oiler',
    project: 'Project 1559V Morskoy Prostor',
    role: 'DESO',
    northernFleetHulls: ['Genrikh Gasanov', 'Dnestr'],
    displacementT: 22_460,
    lengthM: 162,
    beamM: 21.4,
    maxSpeedKt: 17,
    surfaceWeapons: 'Unarmed underway replenishment tanker (13,000 t fuel & munitions lifeline)',
    aaArmament: {
      primarySam: null,
      secondarySam: null,
      ciwsGuns: 'None (fleet auxiliary)',
      manpads: false,
      chaffSystem: null,
      seaSkimmerDefProb: 0,
    },
    rwrSymbol: null,
    searchRadarRangeM: 0,
    lockRadarRangeM: 0,
  },
  'ship-balzam': {
    id: 'ship-balzam',
    name: 'Balzam-class SIGINT Intelligence Ship (AGI)',
    project: 'Project 1826 Rubidium',
    role: 'AGI',
    northernFleetHulls: ['Lira'],
    displacementT: 4_900,
    lengthM: 105,
    beamM: 15.5,
    maxSpeedKt: 20,
    surfaceWeapons: 'Dedicated ELINT/SIGINT collector tracking Keflavik & GIUK NATO traffic',
    aaArmament: {
      primarySam: null,
      secondarySam: null,
      ciwsGuns: '1x AK-630 30mm + SA-N-5 MANPADS',
      manpads: true,
      chaffSystem: null,
      seaSkimmerDefProb: 0.05,
    },
    rwrSymbol: 'AG',
    searchRadarRangeM: 60_000,
    lockRadarRangeM: 0,
  },
};

export const ALL_1986_NORTHERN_FLEET_SHIP_IDS = Object.keys(SOVIET_VESSEL_SPECS);
