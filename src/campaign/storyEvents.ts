import type { Rng } from '../sim';
import type { CampaignState, SortieReport, StoryEventOutcome, TurnDebrief } from './types';

// Data-driven branching campaign story arc & random event engine.
// Evaluates deterministic conditions against CampaignState, SortieReport, outcome, and Rng.

export type StoryFlagValue = boolean | number | string;

export interface StoryEventCondition {
  minTurn?: number;
  maxTurn?: number;
  outcomes?: ReadonlyArray<TurnDebrief['outcome']>;
  hostilitiesOpen?: boolean;
  minMaxFrontPct?: number;
  maxMaxFrontPct?: number;
  minAirSupPct?: number;
  maxAirSupPct?: number;
  requiredFlags?: Readonly<Record<string, StoryFlagValue>>;
  forbiddenFlags?: ReadonlyArray<string>;
  chance?: number;
}

export interface StoryEventEffect {
  setFlags?: Readonly<Record<string, StoryFlagValue>>;
  weatherOverride?: string;
  theaterEvent?: string;
  strategicImpact?: string;
  narrativeDispatch?: string;
}

export interface StoryEventDefinition {
  id: string;
  title: string;
  once?: boolean;
  priority?: number;
  condition: StoryEventCondition;
  effect: StoryEventEffect;
}

export interface StoryEvaluationResult {
  triggered: StoryEventOutcome[];
  theaterEvents: string[];
  strategicImpacts: string[];
  narrativeOverride?: string;
}

const storyEventRegistry: StoryEventDefinition[] = [];

/** Register a story arc or random event definition (idempotent by id). */
export function registerStoryEvent(def: StoryEventDefinition): void {
  const idx = storyEventRegistry.findIndex((e) => e.id === def.id);
  if (idx >= 0) storyEventRegistry[idx] = def;
  else storyEventRegistry.push(def);
}

/** Return registered story event definitions. */
export function getRegisteredStoryEvents(): readonly StoryEventDefinition[] {
  return storyEventRegistry;
}

/** Clear all registered story events (useful for isolated tests or expansion pack swaps). */
export function clearStoryEvents(): void {
  storyEventRegistry.length = 0;
}

function matchesCondition(
  def: StoryEventDefinition,
  state: CampaignState,
  _report: SortieReport,
  outcome: TurnDebrief['outcome'],
  rng: Rng,
): boolean {
  const c = def.condition;
  const triggeredIds = state.triggeredEventIds ?? [];
  if (def.once !== false && triggeredIds.includes(def.id)) return false;
  if (c.minTurn !== undefined && state.turn < c.minTurn) return false;
  if (c.maxTurn !== undefined && state.turn > c.maxTurn) return false;
  if (c.outcomes && !c.outcomes.includes(outcome)) return false;
  if (c.hostilitiesOpen !== undefined && state.hostilitiesOpen !== c.hostilitiesOpen) return false;

  const maxFront = state.fronts.length > 0 ? Math.max(...state.fronts.map((f) => f.progressPct)) : 0;
  if (c.minMaxFrontPct !== undefined && maxFront < c.minMaxFrontPct) return false;
  if (c.maxMaxFrontPct !== undefined && maxFront > c.maxMaxFrontPct) return false;

  if (c.minAirSupPct !== undefined && state.natoAirSuperiorityPct < c.minAirSupPct) return false;
  if (c.maxAirSupPct !== undefined && state.natoAirSuperiorityPct > c.maxAirSupPct) return false;

  const flags = state.storyFlags ?? {};
  if (c.requiredFlags) {
    for (const [k, v] of Object.entries(c.requiredFlags)) {
      if (flags[k] !== v) return false;
    }
  }
  if (c.forbiddenFlags) {
    for (const k of c.forbiddenFlags) {
      if (flags[k] !== undefined && flags[k] !== false) return false;
    }
  }
  if (c.chance !== undefined && c.chance < 1) {
    if (c.chance <= 0 || !rng.chance(c.chance)) return false;
  }
  return true;
}

/** Evaluate branching story/random events against the resolved turn state and apply their effects. */
export function evaluateStoryEvents(
  state: CampaignState,
  report: SortieReport,
  outcome: TurnDebrief['outcome'],
  rng: Rng,
  catalog: readonly StoryEventDefinition[] = storyEventRegistry,
): StoryEvaluationResult {
  const triggered: StoryEventOutcome[] = [];
  const theaterEvents: string[] = [];
  const strategicImpacts: string[] = [];
  let narrativeOverride: string | undefined;

  if (catalog.length === 0) {
    return { triggered, theaterEvents, strategicImpacts };
  }

  const ordered = [...catalog].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  for (const def of ordered) {
    if (!matchesCondition(def, state, report, outcome, rng)) continue;
    const eff = def.effect;
    if (eff.setFlags) {
      state.storyFlags = { ...(state.storyFlags ?? {}), ...eff.setFlags };
    }
    if (eff.weatherOverride) {
      state.weather = eff.weatherOverride;
    }
    state.triggeredEventIds = [...(state.triggeredEventIds ?? []), def.id];

    const out: StoryEventOutcome = {
      id: def.id,
      title: def.title,
      ...(eff.theaterEvent ? { theaterEvent: eff.theaterEvent } : {}),
      ...(eff.strategicImpact ? { strategicImpact: eff.strategicImpact } : {}),
      ...(eff.narrativeDispatch ? { narrativeDispatch: eff.narrativeDispatch } : {}),
    };
    triggered.push(out);
    if (eff.theaterEvent) theaterEvents.push(eff.theaterEvent);
    if (eff.strategicImpact) strategicImpacts.push(eff.strategicImpact);
    if (eff.narrativeDispatch && narrativeOverride === undefined) {
      narrativeOverride = eff.narrativeDispatch;
    }
  }

  return { triggered, theaterEvents, strategicImpacts, narrativeOverride };
}
