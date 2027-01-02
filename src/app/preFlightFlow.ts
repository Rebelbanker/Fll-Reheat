import type { ModListing } from './mods';
import { flyableById } from '../data/flyable';
import { airfieldById, setActiveAirfields } from '../data/airfields';
import type { TargetSpec } from '../data/targetLoader';
import { evaluateMissionFuel, type CustomStoreList } from '../campaign/fuelPlan';
import {
  createQuickCombatTheatre, friendlyNatoAirfields, generateMissions, generateQuickCombatMissions, isQuickCombatMissionId,
  campaignBefore, isTheaterPackId, loadSavedCampaign, mergePackAirfields, newCampaignForPack, saveCampaign, sequelOf, theaterPackById,
  type GeneratedMission, type StrikePackagePlan, type TheaterPackId,
} from '../campaign/engine';
import { DEFAULT_PACK_ID, applyChoice, applyGraphicsParam, choiceFromParams, showsMissionScreen, type LoadoutCard, type TargetCard } from '../mission/mission';
import type { PlannedWaypoint } from '../mission/routePlan';
import { loadoutEffect, type LoadoutSpec, type WeaponSpec } from '../sim';
import { showMissionBriefing } from '../ui/missionBriefing';
import { loadSavedChoice, showMissionScreen } from '../ui/missionScreen';
import { ScriptBlobSource } from '../world/blobs';
import { loadWorld, type LoadedWorld } from '../world/loadWorld';
import { worldInfoFor } from './worldSetup';

// Pre-flight UI orchestration: Quick-Start Screen <-> RAF/NATO Campaign Briefing Room & Waypoint Planner.

export interface PreFlightFlowOptions {
  mods?: ModListing | null;
  address: URLSearchParams;
  worldLoad: Promise<LoadedWorld | null>;
  /** The map whose scenery that is. */
  bootWorldUrl: string;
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
  customMission?: GeneratedMission | null;
  customPackagePlan?: StrikePackagePlan | null;
  wingmanLoadout?: LoadoutSpec | null;
  includeWingman?: boolean;
  sandboxUnlimited?: boolean;
}

/** Run the pre-flight Mission Screen and Campaign Briefing Room loop, returning finalized launch parameters, waypoints & custom loadout. */
export async function runPreFlightFlow(opts: PreFlightFlowOptions): Promise<PreFlightFlowResult> {
  const { address, worldLoad, bootWorldUrl, weapons, targets, targetCards, loadoutsFor, mods } = opts;

  const evaluateCampaignFuel = (
    acId: string,
    loadId: string,
    gm: GeneratedMission,
    friendlyAfs: readonly { id: string; name: string; x: number; y: number }[],
    routeWaypoints?: ReadonlyArray<PlannedWaypoint>,
    customStores?: CustomStoreList,
  ) => {
    const acSpec = flyableById(acId);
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
  let customMission: GeneratedMission | null = null;
  let customPackagePlan: StrikePackagePlan | null = null;
  let wingmanLoadout: LoadoutSpec | null = null;
  let includeWingman: boolean | undefined;
  let sandboxUnlimited: boolean | undefined;
  if (!showScreen) return { showScreen, params, plannedWaypoints, customLoadout };

  let initialChoice = choiceFromParams(address, loadSavedChoice());
  const urlPackParam = address.get('pack');
  const bootPackId: TheaterPackId = isTheaterPackId(urlPackParam)
    ? urlPackParam
    : (initialChoice.pack ?? DEFAULT_PACK_ID);
  // Campaigns on the same map share its scenery.
  const packWorldCache = new Map<string, Promise<LoadedWorld | null>>([[bootWorldUrl, worldLoad]]);

  const getPackWorld = (packId: TheaterPackId): Promise<LoadedWorld | null> => {
    const tp = theaterPackById(packId);
    const existing = packWorldCache.get(tp.worldBaseUrl);
    if (existing) return existing;
    const p = address.get('world') === '0'
      ? Promise.resolve(null)
      : loadWorld(new ScriptBlobSource(tp.worldBaseUrl)).catch(() => null);
    packWorldCache.set(tp.worldBaseUrl, p);
    return p;
  };

  const loadPackWorldForUi = async (packId: TheaterPackId) => {
    const tp = theaterPackById(packId);
    const w = await getPackWorld(packId);
    setActiveAirfields(mergePackAirfields(w?.airfields, tp.builtinAirfields));
    return {
      info: worldInfoFor(w, tp.homeBase),
      mapVectors: w?.mapVectors ?? null,
    };
  };

  const worldReady = loadPackWorldForUi(bootPackId).then((r) => r.info);
  while (true) {
    const picked = await showMissionScreen({
      mods,
      fuelFor: (id) => flyableById(id).mass,
      initial: initialChoice,
      worldReady,
      loadouts: loadoutsFor('tsr2'),
      loadoutsFor,
      fuelEvaluator: evaluateCampaignFuel,
      targets: targetCards,
      targetName: (id) => targets.get(id)?.name,
      loadPackWorld: loadPackWorldForUi,
    });
    const pickedPackId: TheaterPackId = picked.pack ?? DEFAULT_PACK_ID;
    const pickedPack = theaterPackById(pickedPackId);
    const loadedForBrief = await getPackWorld(pickedPackId);
    setActiveAirfields(mergePackAirfields(loadedForBrief?.airfields, pickedPack.builtinAirfields));

    if (!picked.campaign) {
      plannedWaypoints = [];
      params = applyChoice(address, picked);
      break;
    }

    // The combat quick start builds its own battlefield in memory and goes straight to the flight unless the briefing was asked for.
    const quick = isQuickCombatMissionId(picked.campaign);
    const { openBriefing, customMission: fraggedMission, ...choice } = picked;
    if (quick && !openBriefing) {
      plannedWaypoints = [];
      customLoadout = null;
      params = applyChoice(address, choice);
      break;
    }
    const cmp = quick
      ? createQuickCombatTheatre({ difficulty: picked.difficulty, weather: picked.weather, timeOfDay: picked.timeOfDay })
      : loadSavedCampaign(pickedPackId) ?? newCampaignForPack(pickedPackId, {
          difficulty: picked.difficulty ?? 'normal',
          tempo: picked.campaignTempo,
          prevCampaign: campaignBefore(pickedPackId),
        });
    const gen = quick ? generateQuickCombatMissions(cmp) : generateMissions(cmp);
    const gm = (!quick && fraggedMission && fraggedMission.id === picked.campaign)
      ? fraggedMission
      : (gen.find((m) => m.id === picked.campaign) ?? gen[0]);
    if (!gm) {
      plannedWaypoints = [];
      params = applyChoice(address, picked);
      break;
    }
    const acSpec = flyableById(picked.aircraft);
    const { loadout: lSpec, effect: lFx } = loadoutEffect(acSpec, picked.loadout, weapons);
    const wCounts = new Map<string, number>();
    for (const st of lFx.stores) wCounts.set(st.weapon.name, (wCounts.get(st.weapon.name) ?? 0) + 1);
    const weaponsList = [...wCounts.entries()].map(([name, n]) => `${n}× ${name}`);
    const friendlyAfs = friendlyNatoAirfields(cmp);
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
      mapVectors: loadedForBrief?.mapVectors ?? null,
      evaluateFuelForRoute: (wps, customStores) => evaluateCampaignFuel(picked.aircraft, lSpec?.id ?? picked.loadout, gm, friendlyAfs, wps, customStores),
    });
    if (res.action === 'launch' || res.action === 'launch-ip') {
      plannedWaypoints = res.waypoints;
      customLoadout = res.customLoadout ?? null;
      customMission = res.mission ?? (!quick && fraggedMission ? fraggedMission : null);
      customPackagePlan = res.packagePlan ?? null;
      wingmanLoadout = res.wingmanLoadout ?? null;
      includeWingman = res.includeWingman;
      sandboxUnlimited = res.sandboxUnlimited;
      if (res.loadoutId && res.loadoutId !== 'custom') picked.loadout = res.loadoutId;
      if (res.action === 'launch-ip' && gm.kind !== 'EVACUATION') picked.start = 'ip';
      if (gm.kind === 'EVACUATION') picked.start = 'auto';
      params = applyChoice(address, picked);
      break;
    }
    const sequel = res.action === 'deploy-next' ? sequelOf(pickedPackId) : null;
    if (sequel) {
      const next = newCampaignForPack(sequel.id, {
        difficulty: cmp.difficulty,
        tempo: cmp.campaignTempo ?? picked.campaignTempo,
        prevCampaign: cmp,
      });
      saveCampaign(next);
      void getPackWorld(sequel.id);
      initialChoice = { ...picked, pack: sequel.id, airfield: sequel.homeBase, campaign: undefined };
      continue;
    }
    if (res.action === 'new-campaign' && !quick) {
      const fresh = newCampaignForPack(pickedPackId, {
        difficulty: cmp.difficulty,
        seed: Math.floor(Date.now() % 100000),
        tempo: cmp.campaignTempo ?? picked.campaignTempo,
        prevCampaign: campaignBefore(pickedPackId),
      });
      saveCampaign(fresh);
    }
    initialChoice = picked;
  }

  return {
    showScreen,
    params,
    plannedWaypoints,
    customLoadout,
    customMission,
    customPackagePlan,
    wingmanLoadout,
    includeWingman,
    sandboxUnlimited,
  };
}
