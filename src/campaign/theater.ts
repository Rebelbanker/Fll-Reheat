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
    blurb: 'Aggressive Soviet interceptors and ambush SAM sites; low-level TFR, the jammer and night/storm cover pay off.',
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

export const difficultyById = (id: string): DifficultyPreset => DIFFICULTY_PRESETS.find((d) => d.id === id) ?? DIFFICULTY_PRESETS[1]!;
