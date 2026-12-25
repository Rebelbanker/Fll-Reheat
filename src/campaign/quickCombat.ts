import { computeSovietCapZones } from './capZones';
import { generateMissions } from './missions';
import { createCampaignAtStage } from './presets';
import type { DifficultyId } from './theater';
import type { CampaignState, GeneratedMission, SovietCapZone } from './types';

// "Quick Start with Combat": one fixed wartime picture of Iceland to fly a single sortie in.
//
// It borrows the campaign's own CampaignState so every campaign system (fleet, SAM sites, CAP, AI traffic, map, atmosphere) works on it
// unchanged, but it is built fresh each time and never saved; a flight is resolved only to judge it for the debrief. Nothing in this file reads or writes storage.
// The picture is the same every time for a given difficulty, so the menu, the briefing and the flight each rebuild an identical copy.

/** Mission ids of the combat quick start all begin with this; campaign mission ids begin `t<turn>-`, so the two can never collide. */
export const QUICK_COMBAT_PREFIX = 'qc-';

export function isQuickCombatMissionId(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith(QUICK_COMBAT_PREFIX));
}

const QUICK_COMBAT_SEED = 1986;

/** Metres east of Keflavík. East of this line is Soviet ground; Akureyri (208 km) and everything west of it is NATO. */
export const QUICK_COMBAT_FRONT_X_M = 235_000;

export interface QuickCombatOptions {
  difficulty?: DifficultyId;
  /** Weather preset id chosen on the start screen. */
  weather?: string;
  /** Time-of-day preset id chosen on the start screen. */
  timeOfDay?: string;
}

const isCampaignTime = (v: string | undefined): v is CampaignState['timeOfDay'] =>
  v === 'dawn' || v === 'morning' || v === 'midday' || v === 'afternoon' || v === 'dusk';

/**
 * A fresh battlefield: the Northern Fleet off the south-east coast, Egilsstaðir and Höfn Soviet-held with their SAMs and columns,
 * a MiG-31 / Su-27 airhead patrol and a Yak-38 fleet patrol in the east, and the NATO I-HAWK and Rapier belts across the west.
 */
export function createQuickCombatTheatre(opts: QuickCombatOptions = {}): CampaignState {
  const c = createCampaignAtStage('stage-3-beachhead', opts.difficulty ?? 'normal', QUICK_COMBAT_SEED);
  // The Stokksnes radar dome stands beside Höfn, which is in Soviet hands here.
  c.formations = c.formations.filter((f) => !(f.faction === 'nato' && f.x > QUICK_COMBAT_FRONT_X_M));
  if (opts.weather) {
    c.weather = opts.weather;
    c.weatherPicked = true;
  }
  if (isCampaignTime(opts.timeOfDay)) c.timeOfDay = opts.timeOfDay;
  // A single sortie: the Keflavík depot never runs short.
  c.ordnanceDepot = { seaEagle: 99, alarm: 99, paveway: 99, maverick: 99, bl755: 99, jp233: 99, mc1000: 99, skyflash: 99, aim9l: 99, redTop: 99 };
  // One sortie on a picture that is already plotted: nothing to find first.
  delete c.intel;
  c.lastDebrief = null;
  c.lastLuckNote = null;
  c.history = ['Combat quick start: Soviet forces hold East Iceland, NATO holds the West.'];
  return c;
}

/** The Soviet patrol a fighter sweep goes after: the airhead patrol if there is one, else whatever is flying. */
export function sweepCapZone(c: CampaignState): SovietCapZone | null {
  const zones = computeSovietCapZones(c);
  return zones.find((z) => z.tier === 'forward') ?? zones.find((z) => z.tier === 'ferry') ?? zones[0] ?? null;
}

function fighterSweepMission(c: CampaignState): GeneratedMission | null {
  const zone = sweepCapZone(c);
  if (!zone) return null;
  const x = Math.round(zone.x);
  const y = Math.round(zone.y);
  const detail = `Shoot down the ${zone.aircraftLabel} patrol over East Iceland.`;
  return {
    id: `${QUICK_COMBAT_PREFIX}sweep-east`,
    turn: c.turn,
    kind: 'FIGHTER-SWEEP',
    title: 'Fighter Sweep — Soviet Air Patrol over East Iceland',
    summary: `Hunt the ${zone.aircraftLabel} patrol flying out of Egilsstaðir.`,
    briefing: `WEAPONS FREE. ${zone.aircraftLabel} fighters flying from Egilsstaðir are patrolling East Iceland inside a Soviet SAM umbrella. Climb out of Keflavík, find them on air-search radar, and clear the sky. Stay clear of the SAM rings around Egilsstaðir and the fleet unless you mean to take them on.`,
    aircraft: 'tsr2',
    recommendedLoadout: 'bvr-skyflash',
    homeAirfield: 'BIKF',
    weather: c.weather,
    timeOfDay: c.timeOfDay,
    targetX: x,
    targetY: y,
    targetName: 'Soviet CAP, East Iceland',
    ipX: x - 56_000,
    ipY: y,
    transitAltFt: 25_000,
    focusId: zone.id,
    primaryTarget: { kind: 'CAP-SWEEP', name: `${zone.label} (${zone.aircraftLabel})`, x, y, focusId: zone.id, detail },
    secondaryTarget: null,
  };
}

/** Every sortie the combat quick start offers: the campaign's own tasking for this picture, plus a fighter sweep. */
export function generateQuickCombatMissions(c: CampaignState): GeneratedMission[] {
  const out = generateMissions(c).map((m) => ({ ...m, id: QUICK_COMBAT_PREFIX + m.id.replace(/^t\d+-/, '') }));
  const sweep = fighterSweepMission(c);
  if (sweep) out.push(sweep);
  return out;
}

/** The west is NATO's: drop any Soviet AI flight that would begin west of the line (the campaign's lone Bear probing toward Reykjavík). */
export function isQuickCombatFlight(flight: { team: 'blue' | 'red'; track: { px: number } }): boolean {
  return flight.team === 'blue' || flight.track.px >= QUICK_COMBAT_FRONT_X_M;
}
