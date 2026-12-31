import type { AircraftAiStyleConfig } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';

// How each type fights, and how its side directs it (AI overhaul stage 3). Data only: the decisions are in decisions.ts.
// Loaded per aircraft from content/aircraft/<id>/ai.json (spec.ai.style), with optional runtime overrides.

export interface FighterStyle {
  /** 'turn' stays and manoeuvres; 'slash' makes a pass and gets away; 'standoff' keeps its distance. */
  closeFight: 'turn' | 'slash' | 'standoff';
  /** A 'slash' or 'standoff' fighter breaks away inside this range, m, for this long, s. */
  breakAwayM: number;
  breakAwayS: number;
  /** Passes before it goes home (a 'turn' fighter has no limit). */
  passes: number;
  /** Goes home at bingo fuel times this (above 1 leaves early). */
  fuelMargin: number;
  /** Multipliers on a target's score by what it is; below 1 is preferred. */
  prefers: { fighter: number; highValue: number; other: number };
  /** Breaks off when known enemy fighters outnumber friendly ones nearby by more than this. */
  oddsLimit: number;
  /** Fires its radar missile only inside this fraction of the distance it otherwise would. */
  bvrRangeFrac: number;
  /** Sent to fight by a controller: flies its last order when contact is lost, then searches, then goes home. */
  controlled: boolean;
  /** Runs for its ships' missiles when threatened. */
  shelters: boolean;
  /** Fuel it burns closing fast, kg/s: used by the controller to judge whether an intercept can be done. */
  dashBurnKgS: number;
  /** Patrols forward, toward where the enemy was last reported. */
  sweeps: boolean;
  /** With no long-range missile of his own, he goes in low against a fighter that has them, and pulls up under it to shoot. */
  snapUp: boolean;
}

const BASE: FighterStyle = {
  closeFight: 'turn', breakAwayM: 2400, breakAwayS: 12, passes: Infinity, fuelMargin: 1, prefers: { fighter: 0.9, highValue: 0.9, other: 1 },
  oddsLimit: 2, bvrRangeFrac: 1, controlled: false, shelters: false, dashBurnKgS: 5, sweeps: false, snapUp: false,
};

const toFighterStyle = (o?: AircraftAiStyleConfig): FighterStyle => ({ ...BASE, ...o });

const styleRegistry = new Map<string, FighterStyle>();

export function registerFighterStyle(aircraftId: string, config?: AircraftAiStyleConfig): void {
  styleRegistry.set(aircraftId, toFighterStyle(config));
}

export function unregisterFighterStyle(aircraftId: string): void {
  styleRegistry.delete(aircraftId);
}

export function fighterStyle(aircraftId: string | undefined): FighterStyle {
  if (!aircraftId) return BASE;
  const direct = styleRegistry.get(aircraftId);
  if (direct) return direct;
  const fromSpec = registeredAircraftSpec(aircraftId)?.ai?.style;
  if (fromSpec) return toFighterStyle(fromSpec);
  for (const [k, v] of styleRegistry) {
    if (aircraftId.startsWith(k) || k.startsWith(aircraftId)) return v;
  }
  return BASE;
}
