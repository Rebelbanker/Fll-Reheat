import type { Rng } from '../sim';
import { refreshCampaignWeather } from './campaignWeather';
import { columnLoads } from './supply';
import type { CampaignTempoId } from './theater';
import type { CampaignState, NatoAirId, OrdnanceDepot, SortieReport, SovietAirTypeId, StoryEventOutcome, TheaterPackId, TurnDebrief } from './types';

// Data-driven branching campaign story arc & random event engine.
// Evaluates deterministic conditions against CampaignState, SortieReport, outcome, and Rng.

export type StoryFlagValue = boolean | number | string;

const LANDING_SHIP_IDS = new Set(['ship-alligator', 'ship-ropucha', 'ship-aist', 'ship-ondatra']);

export interface StoryEventCondition {
  packIds?: ReadonlyArray<TheaterPackId>;
  minTurn?: number;
  maxTurn?: number;
  outcomes?: ReadonlyArray<TurnDebrief['outcome']>;
  hostilitiesOpen?: boolean;
  minMaxFrontPct?: number;
  maxMaxFrontPct?: number;
  minAirSupPct?: number;
  maxAirSupPct?: number;
  natoReliefArrived?: boolean;
  requireOperationalSovietAirhead?: boolean;
  requireKievSunk?: boolean;
  maxLandingCraft?: number;
  maxSquadronAirframes?: number;
  minLowDepotWeapon?: boolean;
  tempos?: ReadonlyArray<CampaignTempoId>;
  requireLiberatedAirfield?: boolean;
  requiredFlags?: Readonly<Record<string, StoryFlagValue>>;
  forbiddenFlags?: ReadonlyArray<string>;
  chance?: number;
}

export interface StoryEventEffect {
  category?: StoryEventOutcome['category'];
  setFlags?: Readonly<Record<string, StoryFlagValue>>;
  weatherOverride?: string;
  reliefEtaDeltaHours?: number;
  natoStrengthDelta?: number;
  depotDelta?: Partial<Record<keyof OrdnanceDepot, number>>;
  airframesDelta?: number;
  natoAirDelta?: Partial<Record<NatoAirId, number>>;
  sovietAirDelta?: Partial<Record<SovietAirTypeId, number>>;
  airheadRepairDeltaHours?: number;
  frontPushDeltaPct?: number;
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
  const activePack: TheaterPackId = state.packId ?? 'iceland-1986';
  const allowedPacks: ReadonlyArray<TheaterPackId> = c.packIds ?? ['iceland-1986'];
  if (!allowedPacks.includes(activePack)) return false;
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

  if (c.natoReliefArrived !== undefined && Boolean(state.natoReliefArrived) !== c.natoReliefArrived) return false;
  if (c.requireOperationalSovietAirhead !== undefined) {
    const hasOp = state.airfields.some((a) => a.owner === 'soviet' && a.operational);
    if (hasOp !== c.requireOperationalSovietAirhead) return false;
  }
  if (c.requireKievSunk !== undefined) {
    const kievAlive = state.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed && !s.withdrawing));
    if (c.requireKievSunk && kievAlive) return false;
    if (!c.requireKievSunk && !kievAlive) return false;
  }
  if (c.maxLandingCraft !== undefined) {
    const lcLeft = state.taskForces.find((t) => t.id === 'tf-deso')?.ships
      .filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length ?? 0;
    if (lcLeft > c.maxLandingCraft) return false;
  }
  if (c.maxSquadronAirframes !== undefined && state.squadron.airframesAvailable > c.maxSquadronAirframes) return false;
  if (c.minLowDepotWeapon) {
    const dep = state.ordnanceDepot;
    if (!dep) return false;
    const isLow = dep.seaEagle <= 8 || dep.alarm <= 6 || dep.paveway <= 6 || dep.aim9l <= 10 || dep.maverick <= 12;
    if (!isLow) return false;
  }
  if (c.tempos && !c.tempos.includes(state.campaignTempo ?? 'standard')) return false;

  const flags = state.storyFlags ?? {};
  if (c.requireLiberatedAirfield && !flags.airfieldLiberated) return false;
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
      // A storm the story asks for arrives as a polar low, which really can grow in three hours.
      if (eff.weatherOverride === 'storm') state.polarLowHours = [...(state.polarLowHours ?? []), state.elapsedHours];
      refreshCampaignWeather(state);
    }
    if (eff.reliefEtaDeltaHours !== undefined && !state.natoReliefArrived) {
      state.natoReliefEtaHour = Math.max(30, Math.min(60, state.natoReliefEtaHour + eff.reliefEtaDeltaHours));
    }
    if (eff.natoStrengthDelta !== undefined) {
      for (const f of state.fronts) {
        if (!f.active) continue;
        if (f.natoStrength > 0 || (state.natoReliefArrived && eff.natoStrengthDelta > 0)) {
          f.natoStrength = Math.max(0, Math.min(85, f.natoStrength + eff.natoStrengthDelta));
        }
      }
    }
    if (eff.depotDelta && state.ordnanceDepot) {
      const dep = state.ordnanceDepot;
      for (const [key, rawDelta] of Object.entries(eff.depotDelta)) {
        const k = key as keyof OrdnanceDepot;
        if (typeof rawDelta === 'number' && k in dep) {
          dep[k] = Math.max(0, (dep[k] ?? 0) + Math.round(rawDelta));
        }
      }
    }
    if (eff.airframesDelta !== undefined) {
      state.squadron.airframesAvailable = Math.max(
        1,
        Math.min(state.squadron.airframesMax, state.squadron.airframesAvailable + Math.round(eff.airframesDelta)),
      );
    }
    if (eff.natoAirDelta && state.natoAir) {
      for (const [id, rawDelta] of Object.entries(eff.natoAirDelta)) {
        const entry = state.natoAir[id as NatoAirId];
        if (!entry || typeof rawDelta !== 'number') continue;
        entry.available = Math.max(0, entry.available + Math.round(rawDelta));
        if (rawDelta > 0) entry.initial += Math.round(rawDelta);
      }
    }
    if (eff.sovietAirDelta && state.sovietAir) {
      for (const [id, rawDelta] of Object.entries(eff.sovietAirDelta)) {
        const entry = state.sovietAir[id as SovietAirTypeId];
        if (!entry || typeof rawDelta !== 'number') continue;
        const delta = Math.round(rawDelta);
        if (delta >= 0) {
          entry.available += delta;
          entry.committed += delta;
        } else {
          const loss = Math.min(entry.available, -delta);
          entry.available -= loss;
          entry.lost += loss;
        }
      }
    }
    if (eff.airheadRepairDeltaHours !== undefined) {
      for (const af of state.airfields) {
        if (af.owner !== 'soviet') continue;
        if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null) {
          af.repairCompleteHour = Math.max(state.elapsedHours + 3, af.repairCompleteHour + eff.airheadRepairDeltaHours);
        } else if (af.operational && af.stageNextHour !== null) {
          af.stageNextHour = Math.max(state.elapsedHours + 3, af.stageNextHour + eff.airheadRepairDeltaHours);
        }
      }
    }
    if (eff.frontPushDeltaPct !== undefined) {
      for (const f of state.fronts) {
        if (!f.active || (eff.frontPushDeltaPct > 0 && columnLoads(state, f.id) <= 0)) continue; // no fuel, no push
        const oldPct = f.progressPct;
        const leadNato = state.formations.find(
          (fm) => fm.faction === 'nato' && fm.frontId === f.id && fm.kind === 'armour-column' && fm.units.some((u) => !u.destroyed),
        );
        const leadPct = leadNato?.routeProgressPct;
        const maxWest = leadPct !== undefined ? Math.max(oldPct, Math.min(97, leadPct - 0.5)) : 97;
        f.progressPct = Math.max(0, Math.min(maxWest, Math.round((oldPct + eff.frontPushDeltaPct) * 10) / 10));
        if (leadNato && leadPct !== undefined && f.progressPct < oldPct && leadPct - oldPct <= 3.5) {
          leadNato.routeProgressPct = Math.min(99.5, Math.round((f.progressPct + 0.5) * 10) / 10);
        }
      }
    }
    state.triggeredEventIds = [...(state.triggeredEventIds ?? []), def.id];

    const out: StoryEventOutcome = {
      id: def.id,
      title: def.title,
      ...(eff.category ? { category: eff.category } : {}),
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
