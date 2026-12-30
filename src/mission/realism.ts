import { CAMPAIGN_TEMPO_PRESETS, DIFFICULTY_PRESETS, type CampaignTempoId, type DifficultyId } from '../campaign/theater';

// Customizable Strike Fighters 2–style Difficulty & Realism settings.
//
// Pure TypeScript (no DOM, no three.js): defines the 6 independent gameplay/realism levers,
// 4 one-click presets (Arcade, Normal / SF2, Veteran, Full Realism), URL serialization, and
// safe sanitization for localStorage / query params.

export type ViewRealism = 'all' | 'cockpit-only';
export type HudRealism = 'arcade' | 'normal' | 'instruments-only';
export type TargetingRealism = 'any' | 'radar-only';
export type WaypointRealism = 'full' | 'map-only' | 'off';
export type FlightModelRealism = 'assisted' | 'realistic';

export type RealismPresetId = 'arcade' | 'normal' | 'veteran' | 'realistic';

export interface RealismSettings {
  /** Enemy AI skill, SAM reload pace, and how much warning your wingman and crew give ('cadet' | 'normal' | 'veteran' | 'ace'). */
  enemySkill: DifficultyId;
  /** External & weapon cameras allowed, or locked strictly to F1 cockpit view. */
  views: ViewRealism;
  /** On-screen 2D HUD overlays & target boxes ('arcade' = all aids, 'normal' = SF2 default, 'instruments-only' = pure cockpit gauges/HUD). */
  hud: HudRealism;
  /** Target selection ('any' = SF2 T/E free cycling, 'radar-only' = Blue Vixen radar / RWR / WSO contacts only). */
  targeting: TargetingRealism;
  /** Navigation & objective markers ('full' = 3D floating IP/Objective/RTB diamonds, 'map-only' = Theater Map, 'off' = paper chart + sensors only). */
  waypoints: WaypointRealism;
  /** Flight control model ('assisted' = AFCS stability assist & speed limiter, 'realistic' = raw unassisted airframe). */
  flightModel: FlightModelRealism;
}

export interface RealismPreset {
  id: RealismPresetId;
  label: string;
  blurb: string;
  settings: RealismSettings;
}

export const REALISM_PRESETS: readonly RealismPreset[] = [
  {
    id: 'arcade',
    label: 'Arcade (SF2 Easy)',
    blurb: 'Floating 3D waypoints & objectives, target boxes & arrows, free T/E targeting, external views, forgiving enemies and flight assist.',
    settings: {
      enemySkill: 'cadet',
      views: 'all',
      hud: 'arcade',
      targeting: 'any',
      waypoints: 'full',
      flightModel: 'assisted',
    },
  },
  {
    id: 'normal',
    label: 'Normal (SF2 Standard)',
    blurb: 'Classic Strike Fighters 2 balance: normal Soviet air defences, external cameras, standard HUD/target box, map waypoints and flight assist.',
    settings: {
      enemySkill: 'normal',
      views: 'all',
      hud: 'normal',
      targeting: 'any',
      waypoints: 'map-only',
      flightModel: 'assisted',
    },
  },
  {
    id: 'veteran',
    label: 'Veteran',
    blurb: 'Aggressive Soviet SAMs & fighters, radar/WSO targeting only (no magic T/E cycling), no floating markers, all cameras and flight assist.',
    settings: {
      enemySkill: 'veteran',
      views: 'all',
      hud: 'normal',
      targeting: 'radar-only',
      waypoints: 'map-only',
      flightModel: 'assisted',
    },
  },
  {
    id: 'realistic',
    label: 'Full Realism',
    blurb: 'Cockpit view only, instruments only (no 2D overlays, target boxes or HITS), radar/WSO targeting, paper-chart map, Ace enemies and raw flight model.',
    settings: {
      enemySkill: 'ace',
      views: 'cockpit-only',
      hud: 'instruments-only',
      targeting: 'radar-only',
      waypoints: 'off',
      flightModel: 'realistic',
    },
  },
];

export interface RealismOption<T extends string> {
  value: T;
  label: string;
  hint: string;
}

export const ENEMY_SKILL_OPTIONS: readonly RealismOption<DifficultyId>[] = DIFFICULTY_PRESETS.map((d) => ({
  value: d.id,
  label: d.label,
  hint: d.blurb,
}));

export const CAMPAIGN_TEMPO_OPTIONS: readonly RealismOption<CampaignTempoId>[] = CAMPAIGN_TEMPO_PRESETS.map((t) => ({
  value: t.id,
  label: t.label,
  hint: t.blurb,
}));

export const VIEW_OPTIONS: readonly RealismOption<ViewRealism>[] = [
  { value: 'all', label: 'All Views', hint: 'Cockpit (F1–F3), chase (F5), orbit (F6), tower (F11) and weapon cam (F9).' },
  { value: 'cockpit-only', label: 'Cockpit Only', hint: 'Starts in F1 cockpit and locks out external, tower and weapon cameras.' },
];

export const HUD_OPTIONS: readonly RealismOption<HudRealism>[] = [
  { value: 'arcade', label: 'Arcade Aids', hint: 'Full target boxes & labels for nearby hostiles, off-screen arrows and weapon cues even in cockpit.' },
  { value: 'normal', label: 'SF2 Standard', hint: 'Clean cockpit HUD, designated target box, and external flight/weapon readouts.' },
  { value: 'instruments-only', label: 'Instruments Only', hint: 'No 2D screen overlays, target boxes, missile markers or HITS tunnel — fly purely on cockpit gauges, glass HUD, radar & RWR.' },
];

export const TARGETING_OPTIONS: readonly RealismOption<TargetingRealism>[] = [
  { value: 'any', label: 'Free (SF2 T / E)', hint: 'T and E cycle any air or ground target directly without needing a radar lock first.' },
  { value: 'radar-only', label: 'Radar / WSO Only', hint: 'T and E only select contacts tracked by Blue Vixen radar, RWR or your WSO.' },
];

export const WAYPOINT_OPTIONS: readonly RealismOption<WaypointRealism>[] = [
  { value: 'full', label: '3D Sky Markers', hint: 'Shows live 3D-projected IP, Objective and RTB diamonds with NM distance and edge arrows.' },
  { value: 'map-only', label: 'Theater Map Only', hint: 'No floating sky markers; check Alt+M Theater Map, TACAN and briefing waypoints.' },
  { value: 'off', label: 'Paper Chart (Fog of War)', hint: 'No sky markers; Theater Map shows briefed route and sensor contacts only (hides unspotted enemies).' },
];

export const FLIGHT_MODEL_OPTIONS: readonly RealismOption<FlightModelRealism>[] = [
  { value: 'assisted', label: 'Stability Assist', hint: 'AFCS pitch/roll stability assist and overspeed throttle limiter enabled (U toggles).' },
  { value: 'realistic', label: 'Raw Airframe', hint: 'Stability assist locked OFF — direct surface control, no angle-of-attack or speed limiter.' },
];

export const DEFAULT_REALISM: RealismSettings = { ...REALISM_PRESETS[1]!.settings };

const isEnemySkill = (v: unknown): v is DifficultyId => typeof v === 'string' && DIFFICULTY_PRESETS.some((d) => d.id === v);
const isView = (v: unknown): v is ViewRealism => v === 'all' || v === 'cockpit-only';
const isHud = (v: unknown): v is HudRealism => v === 'arcade' || v === 'normal' || v === 'instruments-only';
const isTargeting = (v: unknown): v is TargetingRealism => v === 'any' || v === 'radar-only';
const isWaypoint = (v: unknown): v is WaypointRealism => v === 'full' || v === 'map-only' || v === 'off';
const isFlightModel = (v: unknown): v is FlightModelRealism => v === 'assisted' || v === 'realistic';

export function defaultRealism(): RealismSettings {
  return { ...DEFAULT_REALISM };
}

export function realismPresetById(id: string): RealismPreset | undefined {
  return REALISM_PRESETS.find((p) => p.id === id);
}

/** Match the active preset id, or 'custom' if any individual lever differs from all 4 presets. */
export function matchRealismPreset(r: RealismSettings): RealismPresetId | 'custom' {
  for (const p of REALISM_PRESETS) {
    const s = p.settings;
    if (
      s.enemySkill === r.enemySkill &&
      s.views === r.views &&
      s.hud === r.hud &&
      s.targeting === r.targeting &&
      s.waypoints === r.waypoints &&
      s.flightModel === r.flightModel
    ) {
      return p.id;
    }
  }
  return 'custom';
}

export function sanitizeRealism(raw: unknown, fallback: RealismSettings = DEFAULT_REALISM): RealismSettings {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const o = raw as Record<string, unknown>;
  return {
    enemySkill: isEnemySkill(o.enemySkill) ? o.enemySkill : fallback.enemySkill,
    views: isView(o.views) ? o.views : fallback.views,
    hud: isHud(o.hud) ? o.hud : fallback.hud,
    targeting: isTargeting(o.targeting) ? o.targeting : fallback.targeting,
    waypoints: isWaypoint(o.waypoints) ? o.waypoints : fallback.waypoints,
    flightModel: isFlightModel(o.flightModel) ? o.flightModel : fallback.flightModel,
  };
}

/**
 * Read realism settings from URL query params:
 *   ?realism=arcade|normal|veteran|realistic  (optional preset base)
 *   ?diff=cadet|normal|veteran|ace            (enemy skill override)
 *   ?views=all|cockpit-only
 *   ?rhud=arcade|normal|instruments-only
 *   ?rtgt=any|radar-only
 *   ?rwp=full|map-only|off
 *   ?rfm=assisted|realistic
 */
export function realismFromParams(params: URLSearchParams, fallback: RealismSettings = DEFAULT_REALISM): RealismSettings {
  const presetParam = params.get('realism');
  const base = (presetParam ? realismPresetById(presetParam)?.settings : undefined) ?? fallback;
  const raw: Record<string, unknown> = { ...base };
  const diff = params.get('diff');
  if (isEnemySkill(diff)) raw.enemySkill = diff;
  const views = params.get('views');
  if (isView(views)) raw.views = views;
  const rhud = params.get('rhud');
  if (isHud(rhud)) raw.hud = rhud;
  const rtgt = params.get('rtgt');
  if (isTargeting(rtgt)) raw.targeting = rtgt;
  const rwp = params.get('rwp');
  if (isWaypoint(rwp)) raw.waypoints = rwp;
  const rfm = params.get('rfm');
  if (isFlightModel(rfm)) raw.flightModel = rfm;
  return sanitizeRealism(raw, base);
}

/** Write realism settings into URLSearchParams (compact when matching a preset, explicit per-lever when custom). */
export function applyRealismParams(out: URLSearchParams, r: RealismSettings): void {
  out.delete('realism');
  out.delete('views');
  out.delete('rhud');
  out.delete('rtgt');
  out.delete('rwp');
  out.delete('rfm');
  const preset = matchRealismPreset(r);
  if (preset !== 'custom') {
    if (preset !== 'normal') out.set('realism', preset);
    out.set('diff', r.enemySkill);
    return;
  }
  out.set('diff', r.enemySkill);
  if (r.views !== DEFAULT_REALISM.views) out.set('views', r.views);
  if (r.hud !== DEFAULT_REALISM.hud) out.set('rhud', r.hud);
  if (r.targeting !== DEFAULT_REALISM.targeting) out.set('rtgt', r.targeting);
  if (r.waypoints !== DEFAULT_REALISM.waypoints) out.set('rwp', r.waypoints);
  if (r.flightModel !== DEFAULT_REALISM.flightModel) out.set('rfm', r.flightModel);
}

/** Short human-readable summary for the briefing room and footer. */
export function describeRealism(r: RealismSettings): string {
  const preset = matchRealismPreset(r);
  if (preset !== 'custom') {
    return REALISM_PRESETS.find((p) => p.id === preset)!.label;
  }
  const bits: string[] = [`Enemy: ${r.enemySkill}`];
  if (r.views === 'cockpit-only') bits.push('Cockpit Only');
  if (r.hud === 'instruments-only') bits.push('Instruments Only');
  else if (r.hud === 'arcade') bits.push('Arcade Aids');
  if (r.targeting === 'radar-only') bits.push('Radar Targeting');
  if (r.waypoints === 'full') bits.push('3D Waypoints');
  else if (r.waypoints === 'off') bits.push('Fog-of-War Map');
  if (r.flightModel === 'realistic') bits.push('Raw Flight Model');
  return `Custom (${bits.join(', ')})`;
}
