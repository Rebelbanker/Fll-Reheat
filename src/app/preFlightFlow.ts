import { aircraftById } from '../data/aircraft';
import { airfieldById } from '../data/airfields';
import type { TargetSpec } from '../data/targetLoader';
import { evaluateMissionFuel, type CustomStoreList } from '../campaign/fuelPlan';
import {
  createQuickCombatTheatre, friendlyNatoAirfields, generateMissions, generateQuickCombatMissions, isQuickCombatMissionId,
  loadSavedCampaign, newCampaign, saveCampaign,
  type GeneratedMission,
} from '../campaign/engine';
import { applyChoice, applyGraphicsParam, choiceFromParams, showsMissionScreen, type LoadoutCard, type TargetCard } from '../mission/mission';
import type { PlannedWaypoint } from '../mission/routePlan';
import { loadoutEffect, type LoadoutSpec, type WeaponSpec } from '../sim';
import { showMissionBriefing } from '../ui/missionBriefing';
import { loadSavedChoice, showMissionScreen } from '../ui/missionScreen';
import type { LoadedWorld } from '../world/loadWorld';
import { worldInfoFor } from './worldSetup';

// Pre-flight UI orchestration: Quick-Start Screen <-> RAF/NATO Campaign Briefing Room & Waypoint Planner.

export interface PreFlightFlowOptions {
  address: URLSearchParams;
  worldLoad: Promise<LoadedWorld | null>;
  weapons: ReadonlyMap<string, WeaponSpec>;
  targets: ReadonlyMap<string, TargetSpec>;
  targetCards: TargetCard[];
  loadoutsFor: (acId: string) => LoadoutCard[];
}

export interface PreFlightFlowResult {
  showScreen: boolean;
  params: URLSearchParams;
  plannedWaypoints: PlannedWaypoint[];
  customLoadout: LoadoutSpec | null;
}

/** Run the pre-flight Mission Screen and Campaign Briefing Room loop, returning finalized launch parameters, waypoints & custom loadout. */
export async function runPreFlightFlow(opts: PreFlightFlowOptions): Promise<PreFlightFlowResult> {
  const { address, worldLoad, weapons, targets, targetCards, loadoutsFor } = opts;

  const evaluateCampaignFuel = (
    acId: string,
    loadId: string,
    gm: GeneratedMission,
    friendlyAfs: readonly { id: string; name: string; x: number; y: number }[],
    routeWaypoints?: ReadonlyArray<PlannedWaypoint>,
    customStores?: CustomStoreList,
  ) => {
    const acSpec = aircraftById(acId);
    const homeAf = airfieldById(gm.homeAirfield) ?? { x: -886, y: 1 };
    return evaluateMissionFuel(
      acSpec,
      loadId,
      weapons,
      {
        kind: gm.kind,
        homeX: homeAf.x,
        homeY: homeAf.y,
        ipX: gm.ipX,
        ipY: gm.ipY,
        targetX: gm.targetX,
        targetY: gm.targetY,
        transitAltFt: gm.transitAltFt,
        oneWay: gm.oneWay,
        routeWaypoints,
      },
      friendlyAfs,
      customStores,
    );
  };

  const showScreen = showsMissionScreen(address);
  let params = applyGraphicsParam(address);
  let plannedWaypoints: PlannedWaypoint[] = [];
  let customLoadout: LoadoutSpec | null = null;
  if (!showScreen) return { showScreen, params, plannedWaypoints, customLoadout };

  let initialChoice = choiceFromParams(address, loadSavedChoice());
  const worldReady = worldLoad.then(worldInfoFor, () => worldInfoFor(null));
  while (true) {
    const picked = await showMissionScreen({
      initial: initialChoice,
      worldReady,
      loadouts: loadoutsFor('tsr2'),
      loadoutsFor,
      fuelEvaluator: evaluateCampaignFuel,
      targets: targetCards,
      targetName: (id) => targets.get(id)?.name,
    });
    if (!picked.campaign) {
      plannedWaypoints = [];
      params = applyChoice(address, picked);
      break;
    }

    // The combat quick start builds its own battlefield in memory and goes straight to the flight unless the briefing was asked for.
    const quick = isQuickCombatMissionId(picked.campaign);
    const { openBriefing, ...choice } = picked;
    if (quick && !openBriefing) {
      plannedWaypoints = [];
      customLoadout = null;
      params = applyChoice(address, choice);
      break;
    }
    const cmp = quick
      ? createQuickCombatTheatre({ difficulty: picked.difficulty, weather: picked.weather, timeOfDay: picked.timeOfDay })
      : loadSavedCampaign() ?? newCampaign(picked.difficulty ?? 'normal');
    const gen = quick ? generateQuickCombatMissions(cmp) : generateMissions(cmp);
    const gm = gen.find((m) => m.id === picked.campaign) ?? gen[0];
    if (!gm) {
      plannedWaypoints = [];
      params = applyChoice(address, picked);
      break;
    }
    const acSpec = aircraftById(picked.aircraft);
    const { loadout: lSpec, effect: lFx } = loadoutEffect(acSpec, picked.loadout, weapons);
    const wCounts = new Map<string, number>();
    for (const st of lFx.stores) wCounts.set(st.weapon.name, (wCounts.get(st.weapon.name) ?? 0) + 1);
    const weaponsList = [...wCounts.entries()].map(([name, n]) => `${n}× ${name}`);
    const friendlyAfs = friendlyNatoAirfields(cmp);
    const loadedForBrief = await worldLoad.catch(() => null);
    const briefGroundAt = loadedForBrief ? (x: number, y: number) => loadedForBrief.heights.heightAt(x, y) : undefined;
    const fuelPlan = evaluateCampaignFuel(picked.aircraft, lSpec?.id ?? picked.loadout, gm, friendlyAfs);
    const res = await showMissionBriefing({
      campaign: cmp,
      mission: gm,
      choice: picked,
      aircraftName: acSpec.name,
      aircraftSpec: acSpec,
      weapons,
      loadout: loadoutsFor(picked.aircraft).find((l) => l.id === (lSpec?.id ?? picked.loadout)),
      weaponsList,
      fuelPlan,
      groundAt: briefGroundAt,
      evaluateFuelForRoute: (wps, customStores) => evaluateCampaignFuel(picked.aircraft, lSpec?.id ?? picked.loadout, gm, friendlyAfs, wps, customStores),
    });
    if (res.action === 'launch' || res.action === 'launch-ip') {
      plannedWaypoints = res.waypoints;
      customLoadout = res.customLoadout ?? null;
      if (res.loadoutId && res.loadoutId !== 'custom') picked.loadout = res.loadoutId;
      if (res.action === 'launch-ip' && gm.kind !== 'EVACUATION') picked.start = 'ip';
      if (gm.kind === 'EVACUATION') picked.start = 'auto';
      params = applyChoice(address, picked);
      break;
    }
    if (res.action === 'new-campaign' && !quick) {
      const fresh = newCampaign(cmp.difficulty, Math.floor(Date.now() % 100000));
      saveCampaign(fresh);
    }
    initialChoice = picked;
  }

  return { showScreen, params, plannedWaypoints, customLoadout };
}
