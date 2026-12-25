import type { GroundTarget, GroundTargetType } from '../sim';

// Operation Northern Watch (March 1986) — Campaign difficulty presets & opening theater sorties (pure TypeScript).
// Plugs directly into the home screen Campaign tab now, and serves as the foundation for Phase C/D dynamic turns.

export type DifficultyId = 'cadet' | 'normal' | 'veteran' | 'ace';

export type CampaignTempoId = 'easy' | 'standard' | 'hard' | 'onslaught';

export interface CampaignTempoPreset {
  id: CampaignTempoId;
  label: string;
  blurb: string;
  /** Baseline campaign hour when NATO Marine port sealift arrives (Standard = 48h). */
  natoReliefBaseHour: number;
  /** Multiplier on Soviet Route 1 advance speed (Easy 0.72 .. Onslaught 1.32). */
  sovietAdvanceScale: number;
  /** Multiplier on Soviet amphibious offload & airhead staging intervals (>1 slower, <1 faster). */
  sovietClockScale: number;
  /** Multiplier on the starting weapon stock and each delivery, in theaters with `timedDeliveries`. */
  depotScale: number;
  /** Ready TSR-2s at the start (of 16), in theaters with `timedDeliveries`. Iceland always starts with all of them. */
  startingAirframes: number;
  /** Multiplier on Soviet forward-staged airhead fighter/CAS counts. */
  sovietAirheadCountScale: number;
}

export const CAMPAIGN_TEMPO_PRESETS: readonly CampaignTempoPreset[] = [
  {
    id: 'easy',
    label: 'Easy (Light Probe)',
    blurb: 'Early NATO sealift relief (33h), slower Soviet Route 1 advance, offload waves and supply convoys.',
    natoReliefBaseHour: 33,
    sovietAdvanceScale: 0.72,
    sovietClockScale: 1.35,
    depotScale: 1.35,
    startingAirframes: 16,
    sovietAirheadCountScale: 0.75,
  },
  {
    id: 'standard',
    label: 'Standard (1986 Historical)',
    blurb: 'Baseline Operation Northern Watch clock: 48h NATO Marine sealift ETA and historical VDV/DESO wave timing.',
    natoReliefBaseHour: 48,
    sovietAdvanceScale: 1.0,
    sovietClockScale: 1.0,
    depotScale: 1.0,
    startingAirframes: 14,
    sovietAirheadCountScale: 1.0,
  },
  {
    id: 'hard',
    label: 'Hard (Heavy Surge)',
    blurb: 'Delayed NATO relief (54h), faster Soviet Route 1 spearheads, airfield staging and supply convoys.',
    natoReliefBaseHour: 54,
    sovietAdvanceScale: 1.16,
    sovietClockScale: 0.82,
    depotScale: 0.85,
    startingAirframes: 12,
    sovietAirheadCountScale: 1.2,
  },
  {
    id: 'onslaught',
    label: 'Full Onslaught (Red Storm)',
    blurb: 'Maximum Soviet operational tempo: rapid offload waves, dense staged fighter airheads and 60h relief.',
    natoReliefBaseHour: 60,
    sovietAdvanceScale: 1.32,
    sovietClockScale: 0.68,
    depotScale: 0.70,
    startingAirframes: 10,
    sovietAirheadCountScale: 1.4,
  },
];

export const campaignTempoById = (id?: string): CampaignTempoPreset =>
  CAMPAIGN_TEMPO_PRESETS.find((t) => t.id === id) ?? CAMPAIGN_TEMPO_PRESETS[1]!;

export interface DifficultyPreset {
  id: DifficultyId;
  label: string;
  blurb: string;
  enemyPilotSkill: number;
  samReactionScale: number;
  lethalityScale: number;
  alliedSkill: number;
}

export const DIFFICULTY_PRESETS: readonly DifficultyPreset[] = [
  {
    id: 'cadet',
    label: 'Cadet',
    blurb: 'Less skilled enemy pilots and gunners, single SAM shots with slower reloads, and more help from your crew and wingman. Damage and SAM reaction times are the same at every level.',
    enemyPilotSkill: 0.65,
    samReactionScale: 1.5,
    lethalityScale: 0.65,
    alliedSkill: 1.15,
  },
  {
    id: 'normal',
    label: 'Normal',
    blurb: 'Balanced 1986 Cold War engagement: authentic radar horizons, low-altitude clutter protection and responsive WSO cues.',
    enemyPilotSkill: 1.0,
    samReactionScale: 1.0,
    lethalityScale: 1.0,
    alliedSkill: 1.0,
  },
  {
    id: 'veteran',
    label: 'Veteran',
    blurb: 'Aggressive Soviet interceptors and ambush SAM sites; low-level TFR, Sky Shadow ECM and night/storm cover pay off.',
    enemyPilotSkill: 1.25,
    samReactionScale: 0.8,
    lethalityScale: 1.2,
    alliedSkill: 0.95,
  },
  {
    id: 'ace',
    label: 'Realistic / Ace',
    blurb: 'Peak Soviet Northern Fleet & PVO skill, quick SAM reloads, full radar ECCM, and your warnings come no faster than the enemy\'s.',
    enemyPilotSkill: 1.45,
    samReactionScale: 0.65,
    lethalityScale: 1.35,
    alliedSkill: 0.9,
  },
];

export interface CampaignSortie {
  id: string;
  day: number;
  phase: string;
  title: string;
  role: string;
  briefing: string;
  aircraft: string;
  loadout: string;
  weather: string;
  timeOfDay: string;
  start: 'auto' | 'air';
  airfield: string;
  place: string;
  altitudeFt: number;
  fuel: 'light' | 'standard' | 'full';
  /** Practice/mission air target ('none' or '<id>@<ft>'). */
  target: string;
  /** Optional hostile ground/sea site layout spawned for this sortie. */
  site?: {
    name: string;
    /** Centre in world metres (east, north of Keflavik). */
    x: number;
    y: number;
    units: Array<{ typeId: string; dx: number; dy: number; headingDeg: number }>;
  };
}

export const CAMPAIGN_SORTIES: readonly CampaignSortie[] = [
  {
    id: 'qra-bear',
    day: 1,
    phase: 'Phase 1 · Opening Blow',
    title: 'Dawn QRA Scramble — Bear Intercept',
    role: 'Air Defence · BAC Lightning F.6',
    briefing: 'Iceland IADS radar H-1 tracks a Soviet Tu-95RTs Bear-D probing the southern approach to Keflavik at 15,000 ft. Scramble in a BAC Lightning F.6 on full reheat, climb fast, and intercept before it maps NATO airbase defences.',
    aircraft: 'lightning-f6',
    loadout: 'qra',
    weather: 'fair',
    timeOfDay: 'dawn',
    start: 'auto',
    airfield: 'BIKF',
    place: 'keflavik',
    altitudeFt: 5000,
    fuel: 'standard',
    target: 'tu-95@15000',
  },
  {
    id: 'sead-iron-hand',
    day: 1,
    phase: 'Phase 1 · Opening Blow',
    title: 'Iron Hand — Forward Soviet SAM Battery',
    role: 'SEAD · BAC TSR-2 GR.4 (ALARM + Sky Shadow)',
    briefing: 'A Soviet air-mobile SA-11 Gadfly & SA-6 Gainful battery with a P-37 Bar Lock EWR has set up south of Keflavik. Fly low on TFR, switch on Sky Shadow ECM (Z), let your AI WSO lock the radars (Tab / E), and silence them with BAe ALARM.',
    aircraft: 'tsr2',
    loadout: 'sead-alarm',
    weather: 'showers',
    timeOfDay: 'morning',
    start: 'air',
    airfield: 'BIKF',
    place: 'keflavik',
    altitudeFt: 1500,
    fuel: 'standard',
    target: 'none',
    site: {
      name: 'Soviet Forward SAM Battery',
      x: 1500,
      y: -11500,
      units: [
        { typeId: 'sa-11-radar', dx: 0, dy: 0, headingDeg: 0 },
        { typeId: 'sa-11-telar', dx: -90, dy: 60, headingDeg: 350 },
        { typeId: 'sa-11-telar', dx: 95, dy: 55, headingDeg: 10 },
        { typeId: 'sa-6-radar', dx: -160, dy: -80, headingDeg: 340 },
        { typeId: 'sa-6-tel', dx: -210, dy: -30, headingDeg: 355 },
        { typeId: 'ewr-bar-lock', dx: 180, dy: -120, headingDeg: 15 },
        { typeId: 'zsu-23-4', dx: 55, dy: 140, headingDeg: 0 },
        { typeId: 'ural-4320', dx: 40, dy: -150, headingDeg: 90 },
        { typeId: 'kamaz-fuel', dx: 75, dy: -155, headingDeg: 90 },
      ],
    },
  },
  {
    id: 'night-paveway',
    day: 1,
    phase: 'Phase 1 · Opening Blow',
    title: 'Dusk TIALD Strike — Munitions & C2 Bunkers',
    role: 'Precision Strike · BAC TSR-2 GR.4 (Paveway II)',
    briefing: 'Under fading twilight and overcast skies that blind Soviet optical AAA, penetrate at 200 ft on TFR to destroy a fortified Soviet munitions dump and C2 bunker. Designate with E and let your AI WSO lase Paveway II with TIALD.',
    aircraft: 'tsr2',
    loadout: 'strike-lgb',
    weather: 'overcast',
    timeOfDay: 'dusk',
    start: 'air',
    airfield: 'BIKF',
    place: 'keflavik',
    altitudeFt: 5000,
    fuel: 'standard',
    target: 'none',
    site: {
      name: 'Soviet Forward Logistics & C2 Depot',
      x: 1200,
      y: -10200,
      units: [
        { typeId: 'ammo-dump', dx: 0, dy: 0, headingDeg: 0 },
        { typeId: 'fuel-tank', dx: 65, dy: -20, headingDeg: 0 },
        { typeId: 'fuel-tank', dx: 95, dy: -20, headingDeg: 0 },
        { typeId: 'bunker', dx: -65, dy: 25, headingDeg: 0 },
        { typeId: 'sa-8-telar', dx: -130, dy: 80, headingDeg: 340 },
        { typeId: 'zsu-23-4', dx: 120, dy: 70, headingDeg: 20 },
        { typeId: 'ural-4320', dx: -25, dy: -55, headingDeg: 90 },
      ],
    },
  },
  {
    id: 'vdv-interdiction',
    day: 2,
    phase: 'Phase 2 · Amphibious Invasion',
    title: 'Storm Interdiction — Soviet VDV Armour Column',
    role: 'CAS / Interdiction · BAC TSR-2 GR.4 (Maverick + BL755)',
    briefing: 'Soviet VDV airborne armour (BMD-1, BMD-2, BTR-ZD) is pushing along the coastal road under heavy rain. Use GMTI radar and TIALD to pick off the anti-aircraft escort with AGM-65D Mavericks, then blanket the column with BL755 cluster bombs.',
    aircraft: 'tsr2',
    loadout: 'cas-maverick',
    weather: 'rain',
    timeOfDay: 'afternoon',
    start: 'air',
    airfield: 'BIKF',
    place: 'keflavik',
    altitudeFt: 1500,
    fuel: 'standard',
    target: 'none',
    site: {
      name: 'Soviet VDV Mechanised Column',
      x: 2400,
      y: -9600,
      units: [
        { typeId: 'bmd-1', dx: 0, dy: 120, headingDeg: 0 },
        { typeId: 'bmd-1', dx: 25, dy: 65, headingDeg: 0 },
        { typeId: 'bmd-2', dx: -18, dy: 10, headingDeg: 5 },
        { typeId: 'bmd-1', dx: 15, dy: -45, headingDeg: 0 },
        { typeId: 'bmd-1', dx: -10, dy: -100, headingDeg: 0 },
        { typeId: 'mt-lb', dx: 20, dy: -165, headingDeg: 0 },
        { typeId: 'btr-zd', dx: -55, dy: 40, headingDeg: 350 },
        { typeId: 'btr-zd', dx: 60, dy: -20, headingDeg: 10 },
        { typeId: 'kamaz-fuel', dx: 0, dy: -230, headingDeg: 0 },
      ],
    },
  },
  {
    id: 'maritime-200nm',
    day: 2,
    phase: 'Phase 2 · Amphibious Invasion',
    title: 'Anti-Ship Strike — Sea Eagle Maritime Raid',
    role: 'Maritime Strike · BAC TSR-2 GR.4 (Sea Eagle)',
    briefing: 'P-3C Orion patrol aircraft report a Soviet amphibious vanguard closing inside the 200 NM east-coast strike envelope. Switch Blue Vixen to SEA mode (PageUp or Tab), let your AI WSO set the Sea Eagle target gates, and launch from standoff range.',
    aircraft: 'tsr2',
    loadout: 'maritime-strike',
    weather: 'overcast',
    timeOfDay: 'afternoon',
    start: 'air',
    airfield: 'BIKF',
    place: 'reykjanes',
    altitudeFt: 5000,
    fuel: 'full',
    target: 'tu-95@10000',
    site: {
      name: 'Soviet Amphibious Surface Group (Stand-in Radar & Hull Targets)',
      x: 24000,
      y: -18880,
      units: [
        { typeId: 'sa-10-radar', dx: 0, dy: 0, headingDeg: 270 },
        { typeId: 'sa-10-tel', dx: 0, dy: 18, headingDeg: 270 },
        { typeId: 'hangar', dx: 0, dy: -10, headingDeg: 270 },
        { typeId: 'sa-11-radar', dx: 1200, dy: 800, headingDeg: 270 },
        { typeId: 'fuel-tank', dx: 1200, dy: 785, headingDeg: 270 },
      ],
    },
  },
];

export const sortieById = (id: string): CampaignSortie | undefined => CAMPAIGN_SORTIES.find((s) => s.id === id);
export const difficultyById = (id: string): DifficultyPreset => DIFFICULTY_PRESETS.find((d) => d.id === id) ?? DIFFICULTY_PRESETS[1]!;

/** Instantiate a campaign sortie's hostile ground/sea targets on the terrain/ocean surface. */
export function buildSortieTargets(
  sortie: CampaignSortie,
  groundAt: (x: number, y: number) => number,
  types: ReadonlyArray<GroundTargetType>,
): GroundTarget[] {
  if (!sortie.site) return [];
  const byId = new Map(types.map((t) => [t.id, t]));
  const out: GroundTarget[] = [];
  sortie.site.units.forEach((u, i) => {
    const type = byId.get(u.typeId);
    if (!type) return;
    const x = sortie.site!.x + u.dx;
    const y = sortie.site!.y + u.dy;
    const z = Math.max(0, groundAt(x, y));
    out.push({
      uid: `cmp-${sortie.id}-${i + 1}`,
      type,
      pos: { x, y, z },
      headingRad: (u.headingDeg * Math.PI) / 180,
      destroyed: false,
      damage: 0,
    });
  });
  return out;
}
