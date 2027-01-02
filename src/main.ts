import './render/threeCompat';
import { setSideNames } from './ui/sideNames';
import { keepPrograms, prepareShaders } from './render/prepareShaders';
import { logPipelines } from './render/pipelineLog';
import { depthDir, useDepthDir } from './render/depthDir';
import {
  AgXToneMapping, Color, DirectionalLight, FogExp2, HemisphereLight, NoToneMapping, PerspectiveCamera, Quaternion, Scene, Vector3,
} from 'three';
import { PMREMGenerator, WebGPURenderer } from 'three/webgpu';
import { meshHeightAt } from './world/tileMesh';
import terrainMeta from '../content/terrain/keflavik/meta.json';
import heightUrl from '../content/terrain/keflavik/height.f32?url';
import { aircraftLibrary, aircraftModelUrl } from './data/aircraft';
import { flyableById, flyableLibrary } from './data/flyable';
import { refreshMods } from './app/mods';
import { AircraftDataError } from './data/aircraftLoader';
import { DataFileError } from './data/dataErrors';
import { damageWarnings } from './cockpit/damageWarnings';
import { targetLibrary, targetModelUrl } from './data/targets';
import { weaponLibrary } from './data/weapons';
import { buildGroundRange, groundContent } from './data/ground';
import { difficultyById, type DifficultyId } from './campaign/theater';
import {
  DEV_CAMPAIGN_STAGES, NORTH_ROUTE, REYKJAVIK_PORT_FEEDER, SOUTH_BEACH_FEEDER, SOUTH_ROUTE, activeSovietAirhead, activeSovietFighterAirhead, buildSortieDisembarkQueues, buildStrikePackage, buildTheaterAto,
  campaignWeatherSetup, computeAwacsOrbits, fighterProgramme, flownInFlight, workingOrder, computeSovietCapZones, QUICK_COMBAT_FRONT_X_M, createCampaignAtStage, createQuickCombatTheatre,
  friendlyNatoAirfields, generateMissions, generateQuickCombatMissions, isKievAlive, kievJetsUp, isQuickCombatFlight,
  isCrater, isQuickCombatMissionId, campaignBridges, loadSavedCampaign, campaignBefore, sequelOf, dateAfter, isTheaterPackId, mergePackAirfields, natoAirLiveCounts, newCampaign, newCampaignForPack, recomputePackageTot, landSortie, resolveCampaignTurn, saveCampaign,
  sovietAirLiveCounts, sovietAlertCallsign, sovietAlertPairs, spawnCampaignWorldTargets, squadronCanFlyWingman, theaterPackById,
  type AwacsOrbitPlan, type CampaignState, type DevCampaignStageId, type GeneratedMission, type SortieReport, type StrikePackagePlan, type TheaterPackId,
} from './campaign/engine';
import { ICELAND_BRIDGES } from './campaign/bridgeSites';
import { calculateLegFuelBurnKg, evaluateMissionFuel, missionFuelCapacityKg } from './campaign/fuelPlan';
import { buildCampaignAtmospherePlan, buildFreeFlightAtmospherePlan, clearRoundParked, isClearOfAirfieldRunways, keepPavingClear } from './campaign/atmospherePlan';
import { fitFor } from './data/countermeasures';
import { loadBinary } from './data/binary';
import {
  AwacsController, CrashSequence, CrewEscape, CruiseAutopilot, DEFAULT_WEATHER_ID, EjectionSequence, Engagement, GroundWarSystem, ICELAND_BULLSEYE, ICELAND_GCI_SITES, LoadoutError, NavalGunSystem, PLAYER, RadioChatterDirector, PathHold, RadioSilence, StrikePackageDirector, createGPhysiology, stepGPhysiology, TerrainFollower, WINGMAN, WingmanDirector, bomberStatus, buildCampaignAirTraffic, rippleWords, SIM_DT, WEATHER_PRESETS, isIdleBridge, length, loadoutEffect, makeBridgeTargets, makeSensorCheck, makeTakeoffPilot, makeTerrainWorld, onRunway,
  neutralInput, parseDem, racetrackState, resolveLoadout, runwayFrame, startAirborne, startOnRunway, storesEffect, TFR_CLEARANCES_FT, storesToDraw, sub, syncPlayer, tasFromKias,
  qRotate, sovietBranchForGroundType, trackLength, trimThrottle, turnRadius, weatherField, weatherPreset, windFavouredDirection, generateWeatherMap, StormHazards,
  type AiRunwayRef, type AwacsRequest, type AwacsStepInput, type Battlespace, type CombatEvent, type PackageTotSnapshot, type QraBaseConfig, type Vec3, type ControlInput, type LosTerrain, type Racetrack, type RunwaySpec, type Simulation, type WingmanOrder, type World, type WsoOrder,
  describeBlow, hazeVisibilityM, type NavigatorView,
  ContrailField,
  trailAirAt,
  MountainWind,
  samSpecOf,
  registeredAircraftSpec, standardLoads,
} from './sim';
import { ExerciseDirector } from './sim';
import { CREW_ALERTNESS, type CrewAlertnessId } from './sim/ai/senses';
import { daylightVisualFactor } from './sim/sensors/observe';
import { PADLOCK_WHY, PadlockEyes, type PadlockTarget } from './sim/sensors/padlock';
import {
  CHOICE_PARAMS, DEFAULT_AIRFIELD, DEFAULT_PACK_ID, KT_MS, applyChoice, applyGraphicsParam, choiceFromParams, describeChoice, fuelKgFor, placeById, realismForChoice, showsMissionScreen, startAltitudeMslM,
  parseTargetChoice, startSpeedKt, type LoadoutCard, type TargetCard,
} from './mission/mission';
import { describeRealism } from './mission/realism';
import { sf2Keymap } from './input/sf2Keymap';
import { FlightTutorial } from './mission/flightTutorial';
import { CivilShipWatch, spawnCivilShips } from './mission/civilShipping';
import { buildWaypointRoute, findPrimaryObjectiveTarget, followRoute, legSpeed, reconOverflightRadiusM, resolveActiveWaypoint, steerForNavigator, type DiversionAirfield, type RouteProgress, type WaypointQuery } from './mission/waypoints';
import { buildDefaultMissionRoute, summarizeRouteLegs, type PlannedWaypoint } from './mission/routePlan';
import { createLandingTracker, findNearestFriendlyAirfield, stepLandingCompletion, type FriendlyAirfieldRef } from './mission/landing';
import { SortieLog, formatMissionTime, type SortieEndReason } from './mission/debrief';
import { TacviewRecorder } from './mission/tacviewTape';
import { confirmEndMission, showMissionScreen, type WorldInfo } from './ui/missionScreen';
import { needsFullGround, resolveGraphicsProfile, isFoliageTier, type FoliageTier, type GraphicsTier } from './mission/graphics';
import { showMissionBriefing } from './ui/missionBriefing';
import { showDetailedDebriefModal } from './ui/debriefModal';
import { CameraHudBar, cameraModeToBarId, type CameraBarAction } from './ui/cameraBar';
import { Kneeboard } from './ui/kneeboard';
import { getConnectedSaveDir, recordTurnAutosave, removeObsoleteSaves, writeDiskSave } from './campaign/saves';
import { KeyboardControls, type KeyEvent } from './input/keyboard';
import { GamepadControls } from './input/gamepad';
import { loadJoystickSettings, saveJoystickSettings } from './input/joystickSettings';
import { createJoystickPanel } from './ui/joystickPanel';
import { buildAircraftModel } from './render/aircraftModel';
import { drawnRunwayHeight } from './render/airfield';
import { AirfieldField } from './render/airfieldField';
import { TheaterAtmosphereView } from './render/theaterAtmosphere';
import { airfieldById, airfields, allRunways, setActiveAirfields } from './data/airfields';
import { airfieldLayouts } from './data/airfieldLayouts';
import { CameraRig, type CameraMode, type CameraSubject } from './render/cameras';
import { CockpitView, cockpitLayoutFor, type CockpitPreset } from './render/cockpit/cockpitView';
import { gr4CockpitReady, preloadGr4Cockpit } from './render/cockpit/tsr2Gr4Cockpit';
import { upgradePbrSurfaceTextures } from './render/pbrTextures';
import { preloadEnvironmentTextures } from './render/textureLoader';
import type { CockpitContext, NavLightMode } from './render/cockpit/mfd';
import { loadHull } from './render/hull';
import { loadUnitModels, setUnitModelQuality } from './render/unitModels';
import { PARKED_TARGETS } from './render/models/groundMeshes';
import { preloadWeaponModels } from './render/weaponModels';
import { modelOrientation, toThree, toThreeAt } from './render/frames';
import { BlobShadow } from './render/shadow';
import { SunShadow, type ShadowQuality } from './render/sunShadow';
import { darkAtSolarHour } from './sim/nightMarch';
import { isDarkAt, solarHourAt } from './campaign/daylight';
import { LiveWar, callForHelp } from './app/liveWar';
import { SkyTimetable, slotName } from './app/skyTimetable';
import { SovietRamp } from './app/sovietRamp';
import type { AiFlightSpawn } from './sim';
import type { WarNews } from './campaign/engine';
import { roadPace } from './campaign/roadMarch';
import { HORIZON, SKY_LIGHT, SUN_DIRECTION, SUN_TINT, makeEnvironmentCloudDome, setMoon, makeSky, setPhysicalSky, setPlanetCurvature, setSun, updateSkyViewLut } from './render/sky';
import { DEFAULT_TIME_OF_DAY_ID, LATITUDE_DEG, hourAfter, parseHour, sunPosition, timeOfDayPreset } from './sim/timeOfDay';
import { MARCH_1986_SEASON, airTemperatureC, climatePreset } from './sim/season';
import { applyClimateTslUniforms, climateTslUniforms } from './render/tsl/climateNodes';
import { SteamPlumes } from './render/steamPlumes';
import { WeatherRig, seaStateFromWeather, type CloudQuality } from './render/weatherRig';
import { buildTerrain } from './render/terrain';
import { Ocean, type OceanQuality } from './render/ocean';
import { SeaSpray } from './render/seaSpray';
import { SeaWind, shelteredWindOf, surfaceWindOf } from './render/seaWind';
import { HAZE_STRENGTH, createGroundHazeFogNode, installGroundHaze } from './render/groundHaze';
import { runwayApproaches } from './cockpit/hits';
import { seaStateFromBeaufort } from './render/oceanSpectrum';
import { WorldBuildings } from './render/worldBuildings';
import { NightLights } from './render/nightLights';
import { LightningSystem } from './render/lightning';
import { BridgeView, cutRoadAtBridges } from './render/bridgeView';
import { WorldRoads } from './render/worldRoads';
import { seasonalTreeTheme } from './render/treeModels';
import { SnowGlow } from './render/snowGlow';
import { NightSky, auroraActivity } from './render/nightSky';
import { julianDay, moonPosition, moonStrength } from './sim/moon';
import { LAMP_GLOW_M, Roadside } from './render/roadside';
import { RoadMap, useSmallRoadMap } from './render/roadMap';
import { WorldTrees } from './render/worldTrees';
import { loadBakedTrees } from './render/bakedTrees';
import { WorldGroundCover } from './render/worldGroundCover';
import { GrassCarpet } from './render/grassCarpet';
import { buildAirfieldSurfaceMask } from './world/airfieldMask';
import { LayoutIndex, alertStands, secondAlertStands, halfSpanM, roadOutside, withoutBuildings } from './world/airfieldLayout';
import { sceneryFromParams } from './world/scenery';
import { groundReliefReach } from './render/groundRelief';
import { erosionWanted } from './render/tsl/erosionFilter';
import { WorldTerrain } from './render/worldTerrain';
import { AIR_LIGHT_DIVISOR, snowPlumeAmount } from './render/airLight';
import { updateSnowDrift } from './render/tsl/snowDrift';
import { HorizonShadow } from './render/horizonShadow';
import { Hud } from './ui/hud';
import { SensorOverlay } from './render/sensorOverlay';
import { CombatView } from './render/combatView';
import { pixelScale, setUnitLodEnabled } from './render/unitLod';
import { PostFx, postSupported, recommendedMsaaSamples, type AoQuality, type DynamicLight } from './render/postfx';
import { aircraftWeatherUniforms } from './render/hull';
import { msaaUniforms } from './render/tsl/noiseNodes';
import { GpuTimer, gpuSection } from './render/gpuTimer';
import { FrameTimes, SectionTimes } from './render/perfBudget';
import { PerfOverlay } from './ui/perfOverlay';
import { wetReflUniforms } from './render/wetReflection';
import { HAZE_MAX, hazeSource, type HazeSource } from './render/heatHaze';
import { AirEffects, type AirEffectsLevel } from './render/airEffects';
import { ContrailView } from './render/contrailView';
import { WheelEffects } from './render/wheelEffects';
import { wxTslUniforms } from './render/tsl/weatherNodes';
import { makeRollingGuests } from './app/rollingGuests';
import { makeTrailMakers } from './app/trailMakers';
import { humidityFromWeather, relativeHumidityAt } from './sim/airEffects';
import { ReheatFlames } from './render/reheatFlames';
import { WingVapour } from './render/wingVapour';
import { atmosphere } from './sim/atmosphere';
import { WeaponHud, type WaypointMarker } from './ui/weaponHud';
import { TutorialStrip, createTutorialSwitch, setTutorialWanted, tutorialWanted } from './ui/tutorialStrip';
import { TheaterMap } from './ui/theaterMap';
import { WsoMenu } from './ui/wsoMenu';
import { CrewComms } from './ui/crewComms';
import { CockpitOverlayFx } from './ui/cockpitFx';
import { Sound } from './ui/sound';
import { sensorPanelLines } from './ui/sensorPanel';
import { WorldLosTerrain } from './world/losTerrain';
import { ScriptBlobSource } from './world/blobs';
import { loadWorld, type LoadedWorld } from './world/loadWorld';
import { addressWithoutChoices, buildLoadoutCards, buildTargetCards, resolveAirStartPlace } from './app/worldSetup';
import { runPreFlightFlow } from './app/preFlightFlow';
import { handleCameraBarAction } from './app/cameraBarController';
import {
  listExternalAircraft as findExternalAircraft,
  listExternalGround as findExternalGround,
  nearestAirfieldTower as findNearestAirfieldTower,
  resolveDesignatedSubject as findDesignatedSubject,
} from './app/cameraSubjects';
import { SortieIntel } from './app/sortieIntel';
import { collectScars } from './app/battleScars';
import { ScarView } from './render/scarView';
import { WreckFires } from './render/wreckFires';
import { SmokeWind } from './render/smokeWind';
import { collectCampaignSortieReport } from './app/debriefCollector';
import { routeCombatEvent } from './app/combatEventRouter';
import { FlightSystems } from './app/flightSystems';
import { dispatchBomberCommand } from './app/bomberCommands';
import { LOW_ARRIVAL_FT, LOW_ARRIVAL_MS, lowArrivalAltitudeM, missileReach } from './mission/skipArrival';
import { dispatchKeyEvent } from './app/inputDispatcher';
import { createFixedStepRunner, stepSimulationTick, type SimulationTickState } from './app/frameLoop';
import { LocalSessionTransport } from './app/sessionTransport';
import { createFlightAudioController, otherJets, stereoPanFromRelEn, type FlightAudioController } from './app/audioController';
import { createLiveGraphicsController } from './app/liveGraphics';
import { installDebugBridge } from './app/debugBridge';

const $ = (id: string) => document.getElementById(id) as HTMLElement;

function fatal(message: string): void {
  const el = $('fatal');
  el.style.display = 'grid';
  el.textContent = message;
  $('mission').hidden = true;
  $('loading').classList.add('done');
}

const CREW_BY_DIFFICULTY: Record<DifficultyId, CrewAlertnessId> = { cadet: 'generous', normal: 'good', veteran: 'fair', ace: 'strict' };

async function boot(): Promise<void> {
  removeObsoleteSaves();
  // The world data starts loading straight away, while the quick-start screen is on show, so it is usually ready by the time Fly is pressed.
  const initParams = new URLSearchParams(location.search);
  const worldParam = initParams.get('world');
  const packParam = initParams.get('pack');
  const initialPackId: TheaterPackId = isTheaterPackId(packParam) ? packParam : DEFAULT_PACK_ID;
  const initialPack = theaterPackById(initialPackId);
  if (initialPack.builtinAirfields) setActiveAirfields(initialPack.builtinAirfields);
  const bootWorldUrl = worldParam ?? initialPack.worldBaseUrl;
  const worldLoad: Promise<LoadedWorld | null> = worldParam === '0' ? Promise.resolve(null) : loadWorld(new ScriptBlobSource(bootWorldUrl));
  worldLoad.catch(() => undefined); // a failure is reported where the load is awaited below

  // ---- Content (checked before the screen, so a broken data file is reported straight away) ----
  const aircraft = aircraftLibrary();
  const weapons = weaponLibrary();
  // The player's mods join the same two libraries. `?mods=0` starts without them.
  const mods = initParams.get('mods') === '0' ? null : await refreshMods().catch((e: unknown) => { console.warn('Mods could not be read.', e); return null; });
  const targets = targetLibrary();
  // Flares and chaff (CM1): look the cartridges up now, so a broken file stops the game here with a message saying which.
  const targetCm = new Map([...targets.values()].map((t) => [t.id, fitFor(t.countermeasures, `The target file content/targets/${t.id}/target.json`)]));
  const drone = targets.get('drone')!;
  const targetCards = buildTargetCards(targets);
  const loadoutsFor = (acId: string) => buildLoadoutCards(flyableLibrary(), weapons, acId);

  // The quick-start screen (aircraft, weather, start, loadout, fuel, graphics) writes its choices as the same address options the game has
  // always had, so a link with options and a click on the screen do the same thing. `?menu=0` skips the screen (the tools use it).
  const address = new URLSearchParams(location.search);
  // Developer URL shortcut: `?stage=stage-2-hot-bieg` jumps directly to that campaign stage!
  const devStageParam = address.get('stage');
  if (devStageParam && DEV_CAMPAIGN_STAGES.some((s) => s.id === devStageParam)) {
    const devCmp = createCampaignAtStage(devStageParam as DevCampaignStageId, 'normal');
    saveCampaign(devCmp);
  }
  const {
    showScreen,
    params,
    plannedWaypoints,
    customLoadout,
    customMission,
    customPackagePlan,
    wingmanLoadout,
    includeWingman,
    sandboxUnlimited,
  } = await runPreFlightFlow({
    address,
    worldLoad,
    bootWorldUrl: initialPack.worldBaseUrl,
    weapons,
    targets,
    targetCards,
    loadoutsFor,
    mods,
  });
  const mission = choiceFromParams(params);
  const activePackId: TheaterPackId = mission.pack ?? DEFAULT_PACK_ID;
  const activePack = theaterPackById(activePackId);
  setSideNames(activePack.war.sides);
  const roadRoutes = Object.fromEntries(activePack.fronts.map((f) => [f.id, f.route]));
  const loadedWorld = worldParam === '0'
    ? null
    : activePack.worldBaseUrl === bootWorldUrl
      ? await worldLoad
      : await loadWorld(new ScriptBlobSource(activePack.worldBaseUrl));
  setActiveAirfields(mergePackAirfields(loadedWorld?.airfields, activePack.builtinAirfields));
  const realism = realismForChoice(mission);
  const enemyDiff = difficultyById(realism.enemySkill);
  const allowAssist = realism.flightModel === 'assisted';
  const cockpitLocked = realism.views === 'cockpit-only';
  let activeCampaign: CampaignState | null = null;
  let activeMission: GeneratedMission | null = null;
  // Quick Start · Combat flies on its own in-memory battlefield. `activeCampaign` carries it so the world, AI and map work the same way,
  // but nothing about such a sortie is ever read from or written to the saved campaign.
  const quickCombat = isQuickCombatMissionId(mission.campaign);
  if (mission.campaign) {
    activeCampaign = quickCombat
      ? createQuickCombatTheatre({ difficulty: realism.enemySkill, weather: mission.weather, timeOfDay: mission.timeOfDay })
      : loadSavedCampaign(activePackId) ?? newCampaignForPack(activePackId, {
          difficulty: realism.enemySkill,
          tempo: mission.campaignTempo,
          prevCampaign: campaignBefore(activePackId),
        });
    activeCampaign.difficulty = realism.enemySkill;
    const generated = quickCombat ? generateQuickCombatMissions(activeCampaign) : generateMissions(activeCampaign);
    activeMission = (!quickCombat && customMission)
      ? { ...customMission }
      : (generated.find((m) => m.id === mission.campaign) ?? generated[0] ?? null);
    // Apply the pilot's edited IP & attack axis from the Mission Briefing map so Start-at-IP & Shift+N honor it!
    const customIp = plannedWaypoints.find((w) => w.kind === 'ip');
    if (activeMission && customIp) {
      activeMission = { ...activeMission, ipX: customIp.x, ipY: customIp.y };
    }
  }
  const spec = flyableById(mission.aircraft);
  const playerCm = fitFor(spec.countermeasures, `The aircraft file for the ${spec.name}`);
  // What the jet carries (`?load=` or the screen, or custom per-station rack from the Briefing Loadout Maker):
  // its weight, drag, balance and inertia go into the flight model, its radar size into the sensors.
  const customStores = customLoadout ? customLoadout.stores : undefined;
  const resolvedPreset = loadoutEffect(spec, mission.loadout, weapons);
  const loadout = customLoadout ?? resolvedPreset.loadout;
  const resolvedCustomStores = customLoadout ? resolveLoadout(customLoadout, spec.stations ?? [], weapons) : null;
  const storesFx = resolvedCustomStores
    ? storesEffect(resolvedCustomStores, 0, resolvedCustomStores.map((st) => st.station))
    : resolvedPreset.effect;
  const resolvedWingStores = wingmanLoadout ? resolveLoadout(wingmanLoadout, spec.stations ?? [], weapons) : null;
  const wingmanStoresFx = resolvedWingStores
    ? storesEffect(resolvedWingStores, 0, resolvedWingStores.map((st) => st.station))
    : storesFx;
  const targetChoice = parseTargetChoice(mission.target);
  const targetSpec = targetChoice ? targets.get(targetChoice.id) ?? null : null;
  const loadoutNote = params.has('load') && loadout && loadout.id !== params.get('load') ? `Loadout "${params.get('load')}" is not flyable yet; using ${loadout.name}` : null;
  // Distance levels for units (build U1): `?unitlod=0` draws every unit's full model at every distance, for comparisons.
  setUnitLodEnabled(params.get('unitlod') !== '0');
  // Time compression. `?warp=` sets the start value; Alt+T and Alt+R change it in flight (SF2 steps: x2, x4, x8, back to x1).
  let warp = Math.max(0.1, Math.min(20, Number(params.get('warp') ?? 1)));
  const WARP_STEPS = [2, 4, 8, 1];

  // ---- Weather ----
  // During campaigns, the weather is the campaign's own: lows and fronts that move with its clock (campaign/campaignWeather.ts).
  // During free flight, `?weather=clear|fair|showers|overcast|rain|storm` uses the weather chosen on the start screen.
  // `?clouds=0|low|medium|high`, `?rain=0`, `?windsim=0` (calm air for the flight model) and `?wxt=` (freeze the weather clock at that many seconds).
  const campaignWeather = activeCampaign && WEATHER_PRESETS.some((w) => w.id === activeCampaign.weather) ? activeCampaign.weather : null;
  const weatherId = campaignWeather ?? (WEATHER_PRESETS.some((w) => w.id === params.get('weather')) ? params.get('weather')! : DEFAULT_WEATHER_ID);
  const gfxInitialProfile = resolveGraphicsProfile(mission.graphics, mission.graphicsOverrides);
  const cloudParam = params.get('clouds');
  const cloudQuality: CloudQuality =
    cloudParam === '0' || cloudParam === 'off'
      ? 'off'
      : cloudParam === 'low' || cloudParam === 'medium' || cloudParam === 'high' || cloudParam === 'ultra'
        ? cloudParam
        : gfxInitialProfile.clouds;
  const campaignSky = activeCampaign ? campaignWeatherSetup(activeCampaign) : null;
  const basePreset = campaignSky?.state ?? weatherPreset(weatherId)!;
  const seaOverride: Record<string, number> = {};
  if (params.has('sea') || params.has('wind')) {
    const from = params.has('wind') ? Number(params.get('wind')) : basePreset.windFromDeg;
    seaOverride.windFromDeg = from;
    if (params.has('sea')) {
      const bf = seaStateFromBeaufort(Number(params.get('sea')), from);
      Object.assign(seaOverride, { windMs: bf.windMs, swellHsM: bf.swellHsM, swellPeriodS: bf.swellPeriodS, swellFromDeg: bf.swellFromDeg });
    } else {
      seaOverride.swellFromDeg = basePreset.swellFromDeg + (from - basePreset.windFromDeg);
    }
  }
  if (params.has('swell')) seaOverride.swellHsM = Math.max(0, Number(params.get('swell')));
  // The weather map: the campaign's own for this hour, or for a single flight an hour of North Atlantic weather that has the picked weather at the airfield.
  const anchorApt = airfieldById(mission.airfield) ?? airfieldById(activePack.homeBase) ?? airfieldById(DEFAULT_AIRFIELD) ?? airfields()[0]!;
  const wxSeed = activeCampaign
    ? activeCampaign.seed + activeCampaign.turn * 1013
    : params.has('wxseed')
      ? Number(params.get('wxseed')) || 1986
      : params.has('wxt')
        ? 1986
        : Math.floor(Date.now() % 1_000_000) || 1986;
  const synopticMap = params.get('synoptic') === '0'
    ? null
    : campaignSky?.map ?? generateWeatherMap({ seed: wxSeed, anchorPreset: weatherId, anchorEastM: anchorApt.x, anchorNorthM: anchorApt.y, windFromDeg: basePreset.windFromDeg, windMs: basePreset.windMs });
  const weather = new WeatherRig({
    preset: weatherId, state: campaignSky?.state ?? null, ...seaOverride, clouds: cloudQuality, rain: params.get('rain') !== '0',
    frozenS: params.has('wxt') ? Number(params.get('wxt')) : null,
    weatherMap: synopticMap,
  });
  weather.airClarity = activePack.airHaze ?? 1;
  const activeClimate = climatePreset(params.get('climate') ?? activePack.climateId) ?? MARCH_1986_SEASON;
  applyClimateTslUniforms(activeClimate);
  if (activePack.gravelTint) climateTslUniforms.gravelTint.value.fromArray(activePack.gravelTint);
  weather.system.setSeaLevelTempC(activeClimate.seaLevelTempC);
  weather.setGroundBounceColor(activeClimate.groundBounceColor);
  const windSim = params.get('windsim') !== '0';
  if (loadedWorld && params.get('windshelter') !== '0') {
    const { x0, y1, index } = loadedWorld.heights.grid;
    const { data, cols, rows } = loadedWorld.heights.coarseGrid;
    weather.system.mountains = new MountainWind({ data, cols, rows, stepM: index.coarseM, westM: x0, northM: y1 });
  }
  const windFn = windSim ? (x: number, y: number, z: number, t: number, g: { aglM: number; land: boolean }) => weather.system.windAt(x, y, z, t, g) : undefined;

  // ---- Airfield and world ----
  const snowGlowOn = params.get('snowglow') !== '0';
  const homeAirfield = (loadedWorld ? airfieldById(mission.airfield) : undefined) ?? airfieldById(activePack.homeBase) ?? airfieldById(DEFAULT_AIRFIELD) ?? airfields()[0]!;
  const mainRunway: RunwaySpec = homeAirfield.runways.reduce((a, b) => (runwayFrame(b).length > runwayFrame(a).length ? b : a));
  const rw = runwayFrame(mainRunway);
  const countryRunways = loadedWorld ? allRunways() : homeAirfield.runways;
  // Where the flight starts: on the runway, over a free-flight start place (`at=<place>`), or in-flight short of the campaign objective, out of missile range (`at=ip`).
  const roughGroundAt = (x: number, y: number): number => loadedWorld?.heights.heightAt(x, y) ?? 0;
  const airPlace = resolveAirStartPlace(mission, activeMission, homeAirfield, Boolean(loadedWorld), {
    low: Boolean(spec.role?.lowLevelStrike),
    missiles: mission.start === 'ip' && activeCampaign?.hostilitiesOpen ? missileReach(spawnCampaignWorldTargets(activeCampaign, roughGroundAt, groundContent().types)) : [],
    groundAt: roughGroundAt,
  });
  /** Low-level strike start near the objective: at 200 ft, with terrain following flying it when flight assist is on. */
  const lowStart = Boolean(activeMission && mission.start === 'ip' && spec.role?.lowLevelStrike);
  const startX = airPlace ? airPlace.x : homeAirfield.x;
  const startY = airPlace ? airPlace.y : homeAirfield.y;
  let world: World;
  let paving: LayoutIndex | undefined;
  // Taxiways, ramps and hangars of the airfields. They take the place of today's buildings and roads there, which the world files still hold.
  const layouts = loadedWorld ? airfields().flatMap((a) => airfieldLayouts().get(a.id) ?? []) : [];
  if (loadedWorld) {
    const g = loadedWorld.grid;
    const hidden = layouts.flatMap((l) => l.hideBuildings);
    loadedWorld.buildings = loadedWorld.buildings.map((t) => withoutBuildings(t, g.west(t.tx), g.north(t.ty), hidden));
    for (const l of layouts) loadedWorld.heights.level(l.levels);
    const paved = (paving = new LayoutIndex(layouts));
    world = makeTerrainWorld(loadedWorld.heights, countryRunways, windFn, (x, y) => paved.pavingAt(x, y));
    // The fine height tiles around the start must be in before the aircraft is placed on the ground. (The runway's too, for the airfield and windsocks.)
    $('loading').textContent = airPlace ? `Loading ${activePack.freeFlightArea} around ${airPlace.name}…` : `Loading ${activePack.freeFlightArea} around ${homeAirfield.name}…`;
    await loadedWorld.streamer.preload(homeAirfield.x, homeAirfield.y);
    if (airPlace && (airPlace.x !== homeAirfield.x || airPlace.y !== homeAirfield.y)) await loadedWorld.streamer.preload(airPlace.x, airPlace.y);
    if (activeMission && mission.start === 'ip') await loadedWorld.streamer.preload(activeMission.targetX, activeMission.targetY);
  } else {
    const heightBuffer = await loadBinary(heightUrl, 'terrain');
    world = makeTerrainWorld(parseDem(terrainMeta, heightBuffer), countryRunways, windFn);
  }
  const maxFlap = spec.aero.flaps.length - 1;

  // ---- Renderer and scene ----
  // The low layer of haze lives in the shared ground-haze TSL fog node; `?groundhaze=0` leaves the fog uniform.
  const groundHaze = installGroundHaze(params.has('groundhaze') ? Number(params.get('groundhaze')) : HAZE_STRENGTH);
  const wantPost = params.get('post') !== '0' && postSupported();
  let requiredLimits: Record<string, number> | undefined;
  try {
    if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
      const gpuApi = (navigator as unknown as {
        gpu?: { requestAdapter(opts?: { powerPreference?: string }): Promise<{ limits?: Record<string, number> } | null> };
      }).gpu;
      const adapter = await gpuApi?.requestAdapter({ powerPreference: 'high-performance' });
      const lim = adapter?.limits;
      if (lim) {
        const next: Record<string, number> = {};
        if ((lim.maxSampledTexturesPerShaderStage ?? 0) > 16) {
          next.maxSampledTexturesPerShaderStage = Math.min(lim.maxSampledTexturesPerShaderStage!, 32);
        }
        if ((lim.maxSamplersPerShaderStage ?? 0) > 16) {
          next.maxSamplersPerShaderStage = Math.min(lim.maxSamplersPerShaderStage!, 32);
        }
        if (Object.keys(next).length > 0) requiredLimits = next;
      }
    }
  } catch {
    // Ignore adapter probe failures and fall back to default WebGPURenderer device limits.
  }

  let renderer: WebGPURenderer;
  // Build C0: `?perf=1` shows the frame-time overlay and times each GPU pass (WebGPU timestamp queries, where offered).
  // The H-menu switch "Show frame rate and timings" saves the same choice for the next flights.
  const PERF_KEY = 'sf2-perf-overlay';
  const perfSaved = (() => { try { return localStorage.getItem(PERF_KEY) === '1'; } catch { return false; } })();
  const perfOn = params.get('perf') === '1' || params.get('perf') === 'gpu' || (params.get('perf') !== '0' && perfSaved);
  // The picture is drawn into a high-range image first (for glow and AgX tone mapping) unless `?post=0`.
  try {
    renderer = new WebGPURenderer({
      antialias: !wantPost,
      powerPreference: 'high-performance',
      reversedDepthBuffer: depthDir.reversed,
      ...(requiredLimits ? { requiredLimits } : {}),
    });
    await renderer.init();
  } catch {
    try {
      renderer = new WebGPURenderer({ antialias: !wantPost, powerPreference: 'high-performance', reversedDepthBuffer: depthDir.reversed });
      await renderer.init();
    } catch {
      throw new Error('This browser could not start 3D graphics (WebGPU or WebGL2). Try a recent Chrome, Edge, Firefox or Safari with hardware acceleration turned on.');
    }
  }
  // An old WebGL2 browser may not be able to count depth backwards: three.js then quietly does without.
  depthDir.reversed = renderer.reversedDepthBuffer;
  if (params.get('prep') !== '0') keepPrograms(renderer);
  const pipes = params.get('pipes') === '1' ? logPipelines(renderer, () => Boolean((window as unknown as { __sf2?: { ready?: boolean } }).__sf2?.ready)) : null;
  renderer.toneMapping = wantPost ? NoToneMapping : AgXToneMapping;
  const initResScale = params.has('resscale') ? Math.max(0.5, Math.min(1, Number(params.get('resscale')))) : gfxInitialProfile.resolutionScale;
  const taaOn = params.get('taa') !== '0' && gfxInitialProfile.taa;
  // With temporal anti-aliasing the screen keeps its full size and only the world is drawn smaller, then rebuilt (PostFx.setRenderScale). Without it
  // (or with `?upscale=0`) the whole picture is drawn smaller and the browser stretches it.
  const canUpscale = (taa: boolean): boolean => wantPost && taa && params.get('upscale') !== '0';
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, Number(params.get('pr') ?? gfxInitialProfile.maxDpr)) * (canUpscale(taaOn) ? 1 : initResScale));
  // Drawing counts are reset once per frame (not per render call), so stats() covers the world and the cockpit together.
  renderer.info.autoReset = false;
  renderer.setSize(window.innerWidth, window.innerHeight);
  $('view').appendChild(renderer.domElement);
  const smallPictures = gfxInitialProfile.tier === 'low' && params.get('smallpics') !== '0';
  useSmallRoadMap(smallPictures);
  await Promise.all([
    preloadEnvironmentTextures(renderer.getMaxAnisotropy(), smallPictures),
    new URLSearchParams(location.search).get('grown') === '0' ? null : loadBakedTrees().catch((e) => console.warn('The full tree models did not load:', e)),
  ]);
  upgradePbrSurfaceTextures(renderer.getMaxAnisotropy());
  // The graphics profile (tier plus the H-menu choices) decides; an address option of 0 still forces a feature off.
  const aoParam = params.get('ao');
  const initAoQuality: AoQuality = aoParam === '0' || aoParam === 'off'
    ? 'off'
    : aoParam === 'medium' || aoParam === 'high' || aoParam === 'ultra' ? aoParam : gfxInitialProfile.ao;
  if (params.get('wetrefl') === '0' || !gfxInitialProfile.wetReflections) wetReflUniforms.on.value = 0; // Build G3: wet-ground reflections off
  const msaaSamples = params.has('msaa')
    ? Number(params.get('msaa'))
    : canUpscale(taaOn) && initResScale < 1 ? 1 // the upscaler smooths edges itself
    : recommendedMsaaSamples(taaOn, renderer.domElement.width, renderer.domElement.height);
  msaaUniforms.samples.value = msaaSamples;
  // Sun shafts, cliff mist and blowing snow (airLight.ts; ?air=0 turns them off, Low has none).
  const airOff = params.get('air') === '0';
  let airOn = !airOff && AIR_LIGHT_DIVISOR[gfxInitialProfile.tier] > 0;
  const post = wantPost
    ? PostFx.create(renderer, {
      bloom: params.get('bloom') !== '0' && gfxInitialProfile.bloom,
      samples: msaaSamples,
      haze: params.get('haze') !== '0',
      aoQuality: initAoQuality,
      taa: taaOn,
      renderScale: canUpscale(taaOn) ? initResScale : 1,
      autoExposure: params.get('autoexp') !== '0' && gfxInitialProfile.autoExposure,
      seaReflections: params.get('searefl') !== '0' && gfxInitialProfile.seaReflections,
      ...(params.has('bloomstr') ? { bloomStrength: Number(params.get('bloomstr')) } : {}),
    })
    : null;
  post?.setAirLight(airOff ? 0 : AIR_LIGHT_DIVISOR[gfxInitialProfile.tier]);
  const motionBlurForTier = (t: GraphicsTier): number =>
    params.get('motionblur') === '0' ? 0 : t === 'ultra' ? 0.72 : t === 'high' ? 0.50 : 0;
  let activeMotionBlur = motionBlurForTier(gfxInitialProfile.tier);
  post?.setMotionBlur(activeMotionBlur);
  const tmpBounceCol = new Color();
  const tmpDynPos = new Vector3();
  const dynLightsPool: DynamicLight[] = Array.from({ length: 6 }, () => ({ x: 0, y: 0, z: 0, radius: 50, r: 0, g: 0, b: 0 }));
  const activeDynLights: DynamicLight[] = [];

  const scene = new Scene();
  const fog = new FogExp2(HORIZON, 0.000048);
  scene.fog = fog;
  scene.fogNode = createGroundHazeFogNode();
  const sky = makeSky();
  scene.add(sky);
  // The date decides the moon and how lively the northern lights are: the campaign's own, or for a single flight the night of 24 March 1986, two days
  // before the full moon (`?day=` picks another day of March, `?aurora=` 0 to 1).
  const night = params.has('day') ? { year: 1986, month: 3, day: Number(params.get('day')) }
    : activeCampaign ? dateAfter(activePack.start, activeCampaign.elapsedHours) : { year: 1986, month: 3, day: 24 };
  const nightDay = julianDay(night.year, night.month, night.day, 0) - julianDay(1986, 3, 0, 0);
  const nightSky = new NightSky(params.has('aurora') ? Number(params.get('aurora')) : activePack.originLat < 55 ? 0 : auroraActivity(nightDay));
  scene.add(nightSky.mesh);
  const hemi = new HemisphereLight('#c3d6ee', '#5d594b', 1.5);
  scene.add(hemi);
  const sun = new DirectionalLight('#fff0d8', 3.1);
  sun.position.copy(SUN_DIRECTION).multiplyScalar(1000);
  scene.add(sun);
  scene.add(sun.target);
  // Real sun CSM shadows round the aircraft, Keflavik base & nearby hills; `?shadows=off|low|medium|normal|high|ultra`.
  const shadowParam = params.get('shadows');
  const shadowQuality: ShadowQuality =
    shadowParam === 'off' || shadowParam === '0'
      ? 'off'
      : shadowParam === 'low' || shadowParam === 'medium' || shadowParam === 'normal' || shadowParam === 'high' || shadowParam === 'ultra'
        ? shadowParam
        : gfxInitialProfile.shadows; // the chosen graphics level's own shadows (was always 'normal' when the address had no ?shadows=)
  const sunShadow = new SunShadow(renderer, sun, shadowQuality);
  // The sea follows the weather: the same wind, and the swell the weather brings (see the weather options above).
  const seaState = seaStateFromWeather(weather.system.state);
  const oceanQuality = (['low', 'medium', 'high'].includes(params.get('oceanq') ?? '') ? params.get('oceanq') : 'medium') as OceanQuality;
  const ocean = new Ocean(seaState, oceanQuality, renderer, params.get('oceanfft') !== '0', weather.uniforms);
  weather.attach({ scene, sun, hemi, fog, sky, ocean });
  // As the aircraft flies, the sea takes the wind of the place it is over (src/render/seaWind.ts), sheltered behind land (src/render/seaField.ts).
  const seaWind = new SeaWind();
  const seaSpray = new SeaSpray(scene, ocean, oceanQuality);
  const seaWindAt = surfaceWindOf(weather.system);
  const seaFieldWindAt = shelteredWindOf(weather.system);
  const oceanFrozen = params.has('seat') ? Number(params.get('seat')) : null;
  // How much scenery to draw: the graphics level picks a tier; `?scenery=low|medium|high` overrides it.
  const scenery = sceneryFromParams(params);
  let worldTerrain: WorldTerrain | null = null;
  let horizonShadow: HorizonShadow | null = null;
  let worldBuildings: WorldBuildings | null = null;
  let worldRoads: WorldRoads | null = null;
  let bridgeView: BridgeView | null = null;
  let roadMap: RoadMap | null = null;
  let roadside: Roadside | null = null;
  let worldTrees: WorldTrees | null = null;
  let worldGroundCover: WorldGroundCover | null = null;
  let grassCarpet: GrassCarpet | null = null;
  const activeAirfields = loadedWorld ? airfields() : [homeAirfield];
  const airfieldExclusions = activeAirfields.map((a) => ({ x: a.x, y: a.y, radiusM: a.radiusM + 900 }));
  const airfieldMask = buildAirfieldSurfaceMask(activeAirfields, activePack.homeBase, !loadedWorld, loadedWorld ? airfieldLayouts() : undefined);
  const foliageParam = params.get('foliage');
  const initialFoliageTier: FoliageTier =
    foliageParam === '0' || foliageParam === 'off'
      ? 'off'
      : isFoliageTier(foliageParam)
        ? foliageParam
        : gfxInitialProfile.foliage;

  if (loadedWorld) {
    const mtnMeshParam = params.get('mtnmesh');
    const mountainMesh: 'off' | 'medium' | 'high' =
      mtnMeshParam === '0' || mtnMeshParam === 'off'
        ? 'off'
        : mtnMeshParam === 'medium' || mtnMeshParam === 'high'
          ? mtnMeshParam
          : gfxInitialProfile.tier === 'low' || !gfxInitialProfile.fineTerrain
            ? 'off'
            : gfxInitialProfile.tier === 'medium'
              ? 'medium'
              : 'high';
    // Roads drawn by the ground shader (?roadmap=0 goes back to ribbons laid on top; ?roads=0 draws none).
    const groundRoads = params.get('roadmap') !== '0' && params.get('roads') !== '0' && loadedWorld.roads.size > 0;
    worldTerrain = new WorldTerrain(loadedWorld, world, ocean, renderer.getMaxAnisotropy(), {
      desert: activePack.desert,
      photoSun: activePack.photoSun,
      relief: Number(params.get('relief') ?? 0.7),
      detail: Number(params.get('detail') ?? 1),
      reach: scenery.terrainReach,
      delight: Number(params.get('delight') ?? 0.85),
      // Build C2: 20 m height detail in the lighting near the aircraft (?fineterrain=0 turns it off; off on the Low tier).
      fineRelief: params.get('fineterrain') !== '0' && gfxInitialProfile.fineTerrain ? 1 : 0,
      mountainMesh,
      // Distance-based mountain patches: ?lodnear=N stretches where they switch from 20 to 40 to 80 m (1 = standard).
      patchScale: Number(params.get('lodnear') ?? 1),
      // Build C2b: 10 m near mesh from world/d10/ (?fine10=0 off; ?finenear=N stretches its 700 m reach).
      fineMesh: params.get('fine10') !== '0',
      // The far ring: the whole country out to the horizon at 1280 m (?farring=0 keeps the old 75 km edge).
      farRing: params.get('farring') !== '0',
      drySplit: params.get('drysplit') !== '0',
      fineScale: Number(params.get('finenear') ?? 1),
      // Build C3: real ground material layers from world/mat/ (?gmat=0 turns them off; off on the Low tier).
      materials: params.get('gmat') !== '0' && gfxInitialProfile.groundMaterials ? 1 : 0,
      // Ground depth: stones and cracks with real relief close to the aircraft (?gdepth=metres of reach, 0 = off; the tier picks it otherwise).
      reliefReachM: groundReliefReach(gfxInitialProfile.tier),
      // Data-driven theater climate preset (March 1986 Iceland defaults; expansion packs register custom climates).
      snowlineM: Number(params.get('snowline') ?? activeClimate.snowlineM),
      drab: activeClimate.drab,
      materialsSupported: true,
      // Low's ground shader leaves out what Low has switched off (?lean=0 keeps the whole shader, to compare).
      lean: params.get('lean') !== '0' && !needsFullGround(gfxInitialProfile),
      erosion: erosionWanted(gfxInitialProfile.tier),
      // Ground pictures packed for the graphics chip where it can read them (?gbc=0 loads the plain ones, to compare).
      materialsCompressed: params.get('gbc') !== '0' && (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true
        && (renderer as unknown as { hasFeature(name: string): boolean }).hasFeature('texture-compression-bc'),
      groundRoads,
      airfields: paving,
    });
    // Mountain shadows (Build G1): a height map of the land the sun's rays are walked over (?mtnshadow=0 turns them off; off on the Low tier).
    horizonShadow = new HorizonShadow(renderer, worldTerrain);
    horizonShadow.enabled = params.get('mtnshadow') !== '0' && gfxInitialProfile.mountainShadows;
    horizonShadow.debug = params.get('mtnshadow') === 'debug';
    // Buildings near the runway sit on the sim's levelled ground, not on the raw terrain.
    // (Every airfield in the country has levelled ground, so each has a zone.)
    worldBuildings = new WorldBuildings(loadedWorld, world, airfieldExclusions, scenery.buildingReach, weather.uniforms);
    worldBuildings.setShadowRange(sunShadow.maxFarM);
    worldBuildings.setDrawnGround(worldTerrain);
    scene.add(worldTerrain.group);
    worldBuildings.group.name = 'buildings';
    scene.add(worldBuildings.group);
    // Real roads (?roads=0 turns them off, leaving the photo's own faint roads).
    // Trees in the forests (?trees=0 turns off).
    if (params.get('trees') !== '0') {
      worldTrees = new WorldTrees(loadedWorld, world, worldTerrain.landFields, scenery, seasonalTreeTheme(activePack.treeThemeId, Number(params.get('snowline') ?? activeClimate.snowlineM)));
      worldTrees.setDrawnGround(worldTerrain);
      worldTrees.group.name = 'trees';
      scene.add(worldTrees.group);
    }
    if (activePack.isIceland && params.get('bridges') !== '0') {
      const terrain = worldTerrain;
      bridgeView = new BridgeView(ICELAND_BRIDGES, [NORTH_ROUTE, SOUTH_ROUTE, SOUTH_BEACH_FEEDER, REYKJAVIK_PORT_FEEDER],
        (x, y) => world.groundHeight(x, y), (x, y) => terrain?.drawnHeight(x, y) ?? null);
      scene.add(bridgeView.group);
    }
    if (params.get('roads') !== '0' && loadedWorld.roads.size > 0) {
      worldRoads = new WorldRoads(loadedWorld, world, renderer.getMaxAnisotropy(), scenery.terrainReach, weather.uniforms);
      worldRoads.setDrawnGround(worldTerrain!);
      if (groundRoads) {
        // The ground shader draws the roads; only the bridges are left to lay as ribbons.
        const newer = layouts.flatMap((l) => l.clearRoads ?? []);
        roadMap = new RoadMap(renderer, loadedWorld, (l, west, south) =>
          roadOutside(l, west, south, newer).flatMap((part) => (bridgeView ? cutRoadAtBridges(part, west, south, ICELAND_BRIDGES) : [part])));
        worldRoads.setBridgesOnly(worldTerrain!.landFields, (x, y) => bridgeView?.covers(x, y) ?? false);
      }
      scene.add(worldRoads.group);
    }
  } else {
    scene.add(buildTerrain(world, terrainMeta, weather.uniforms, activeClimate));
  }
  // Procedural 3D Icelandic ground cover & living grass/wildflower carpet run in both ./world/ and standalone Play-Full-Reheat.html (?cover=0 / ?foliage=0 disable).
  if (params.get('cover') !== '0') {
    worldGroundCover = new WorldGroundCover(loadedWorld, world, worldTerrain?.landFields ?? null, airfieldExclusions, scenery, weather.uniforms, airfieldMask, activeClimate.snowlineM, activePack.desert);
    if (roadMap) worldGroundCover.onRoad = (x, y) => roadMap!.onRoad(x, y);
    worldGroundCover.group.name = 'ground-cover';
    scene.add(worldGroundCover.group);
  }
  // Fences, power lines and marker posts along the roads: not on Low.
  if (roadMap && loadedWorld && scenery.level !== 'low' && params.get('roadside') !== '0') {
    roadside = new Roadside(loadedWorld, world, worldTerrain?.landFields ?? null, roadMap, airfieldMask);
    if (worldTerrain) roadside.setDrawnGround(worldTerrain);
    scene.add(roadside.group);
  }
  if (initialFoliageTier !== 'off' && activeClimate.grassCoverScale > 0.01) {
    grassCarpet = new GrassCarpet(loadedWorld, world, worldTerrain?.landFields ?? null, airfieldMask, initialFoliageTier);
    scene.add(grassCarpet.group);
  }
  const nightLights = new NightLights(loadedWorld, world);
  scene.add(nightLights.group);
  if (roadside) nightLights.uNear.value = LAMP_GLOW_M;
  const lightning = new LightningSystem(params.get('lightning') === '1');
  scene.add(lightning.group);
  // Dynamic sky+cloud environment map built once at startup (mid-flight IBL brightness scales via scene.environmentIntensity
  // rather than swapping scene.environment texture, avoiding WebGPU pipeline cache invalidation mid-flight).
  const pmrem = new PMREMGenerator(renderer);
  const skyScene = new Scene();
  skyScene.add(makeSky());
  skyScene.add(makeEnvironmentCloudDome());
  const envRt = pmrem.fromScene(skyScene, 0, 1, 400000);
  scene.environment = envRt.texture;
  // The reflections are redrawn into the same texture now and then (Build G1), so a long flight, a change of weather or a sun that has
  // moved no longer leaves the aircraft's metal and the wet runways reflecting the sky from the start of the flight. The texture is the
  // same object, so no shader is rebuilt.
  // The first redraw may come at once: the picture above is drawn before the time of day is set, and loading can be over within 15 seconds.
  const envState = { sunY: SUN_DIRECTION.y, overcast: 0, atMs: -Infinity, draws: 0 };
  const refreshEnvironment = (overcast: number, nowMs: number): void => {
    if (params.get('envrefresh') === '0' || nowMs - envState.atMs < 15000) return;
    if (Math.abs(SUN_DIRECTION.y - envState.sunY) < 0.05 && Math.abs(overcast - envState.overcast) < 0.12) return;
    pmrem.fromScene(skyScene, 0, 1, 400000, { renderTarget: envRt });
    envState.sunY = SUN_DIRECTION.y;
    envState.overcast = overcast;
    envState.atMs = nowMs;
    envState.draws++;
  };

  // Every airfield is drawn when the aircraft comes near it: PBR runways with rain puddles, markings, PAPI/edge lights and windsocks.
  const airfieldField = new AirfieldField(loadedWorld ? airfields() : [homeAirfield], world, renderer, {
    placeholdersFor: loadedWorld ? undefined : DEFAULT_AIRFIELD,
    weatherUniforms: weather.uniforms,
    loadedWorld,
    layouts: loadedWorld ? airfieldLayouts() : undefined,
    onBuilt: (g) => sunShadow.receive(g),
    keflavikForce: activeCampaign
      ? { reliefArrived: activeCampaign.natoReliefArrived, lightnings: natoAirLiveCounts(activeCampaign)['lightning-f6'] ?? 0 }
      : undefined,
  });
  if (!loadedWorld) airfieldField.prime(startX, startY);
  scene.add(airfieldField.group);

  // Preload any optional bundled 3D weapon models (falls back to procedural weapon meshes when absent)
  await preloadWeaponModels(renderer.getMaxAnisotropy());

  // Every other Blender model is read when a mission first needs it (unitModels.ts). Its pictures cost 64 MB a type at 2048 and 16 MB at 1024, so only Ultra keeps them whole.
  setUnitModelQuality(renderer.getMaxAnisotropy(), gfxInitialProfile.tier === 'low' ? 512 : gfxInitialProfile.tier === 'ultra' ? 4096 : 1024);

  // The aircraft's metal and paint reflect the live `scene.environment` (`?hull=0` skips the supplied 3D model and shows the simple built-in shape).
  let hull;
  const modelUrl = aircraftModelUrl(spec);
  if (modelUrl && params.get('hull') !== '0') {
    try {
      hull = await loadHull(modelUrl, spec, { maxAnisotropy: renderer.getMaxAnisotropy() });
    } catch (err) {
      console.warn('Could not load the 3D aircraft model; using the built-in shape instead.', err);
    }
  }
  const model = buildAircraftModel(spec, hull, storesToDraw(storesFx.stores));
  // The air made visible (wingtip vapour, the cone at Mach 1; what the wheels throw up: wheelEffects.ts). `?airfx=0` turns it off, `?airfx=low` leaves out the cone.
  const airfxParam = params.get('airfx');
  const airfxLevel: AirEffectsLevel = airfxParam === '0' ? 'off' : airfxParam === 'low' ? 'low' : 'full';
  const airfx = new AirEffects(spec, airfxLevel);
  const hazeRaw = Array.from({ length: HAZE_MAX }, () => ({ pos: new Vector3(), dir: new Vector3(), strength: 0 }));
  const hazeOut: HazeSource[] = Array.from({ length: HAZE_MAX }, () => ({ x0: 0, y0: 0, x1: 0, y1: 0, r0: 0, r1: 0, amp: 0 }));
  const hazeList: HazeSource[] = [];
  let hazeClock = 0;
  sunShadow.castAndReceive(model.root);
  scene.add(model.root);
  airfx.attach(model.root, scene);
  // Vapour worked out from the pressure round the wing (wingVapour.ts) takes the place of the simple wingtip ribbons and cone, except without
  // post-processing or with `?vapour=0`.
  const wingVapour = post && airfxLevel !== 'off' && params.get('vapour') !== '0' ? new WingVapour(spec, model.root, post.worldDepth, gfxInitialProfile.tier) : null;
  if (wingVapour) {
    airfx.wingVapour = true;
    post!.setWingVapour(wingVapour);
    if (hull) void wingVapour.measure(hull);
  }
  // The player's reheat flames worked out from the exhaust gas (reheatFlames.ts) take the place of the model's own, except without
  // post-processing or with `?flames=0`.
  const flames = post && params.get('flames') !== '0' ? new ReheatFlames(spec, model.root, post.worldDepth, gfxInitialProfile.tier) : null;
  if (flames) {
    model.hideFlames();
    post!.setFlames(flames);
  }
  const vapourSun = new Color();
  const vapourSky = new Color();
  // Every aircraft's condensation trail (sim/contrails.ts), kept for as long as the air lets it last.
  const trails = new ContrailField({
    airAt: (x, y, z) => trailAirAt(weather.system, x, y, z),
    windAt: (x, y, z) => weather.system.steadyWindAt(x, y, z),
  }, airfxLevel === 'low' ? 4096 : 8192);
  const trailView = airfxLevel === 'off' ? null : new ContrailView(trails, airfxLevel);
  if (trailView) scene.add(trailView.mesh);
  // The blob shadow and the camera floor both ask for (east, north); this used to flip north a second time, which only went unnoticed on the flat airfield.
  const groundHeight = (x: number, north: number) => world.groundHeight(x, north);
  const shadow = new BlobShadow(groundHeight);
  scene.add(shadow.mesh);

  const camera = new PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.8, 300000);
  useDepthDir(camera);
  const towerAlong = Math.min(1000, rw.length * 0.33);
  const towerAcross = -(rw.spec.widthM / 2 + 160);
  const tx = rw.x0 + rw.ux * towerAlong - rw.uy * towerAcross;
  const ty = rw.y0 + rw.uy * towerAlong + rw.ux * towerAcross;
  const rig = new CameraRig(camera, groundHeight, new Vector3(tx, world.groundHeight(tx, ty) + 29, -ty));
  // The front cockpit (F1, F2, F3, Shift+F1), if the aircraft file gives an eye point. It is its own small scene drawn
  // over the world; see src/render/cockpit/cockpitView.ts.
  const eyeM = spec.visual?.cockpitEyeM;
  // The TSR-2 GR.4's cockpit is a Blender model that has to be loaded first; the others are built in code.
  const layout = cockpitLayoutFor(spec);
  if (eyeM) await preloadGr4Cockpit(renderer.getMaxAnisotropy(), smallPictures);
  const cockpit = eyeM && gr4CockpitReady()
    ? new CockpitView({ fwd: eyeM[0], right: eyeM[1], down: eyeM[2] }, { envMap: envRt.texture, maxAnisotropy: renderer.getMaxAnisotropy(), layout, spec })
    : null;
  cockpit?.setAspect(window.innerWidth / window.innerHeight);
  const requested = params.get('cam') as CameraMode | null;
  if (requested === 'chase' || requested === 'orbit' || requested === 'tower') rig.setMode(requested);
  if ((requested === 'cockpit' || (!requested && cockpitLocked)) && cockpit) {
    rig.setMode('cockpit');
    // In the cockpit, ?yaw= and ?pitch= turn the head (degrees) and ?fov= sets the field of view (for screenshots).
    cockpit.setPreset((['front', 'wide', 'narrow', 'tilted'] as const).find((p) => p === params.get('cpit')) ?? 'front');
    if (params.has('yaw')) cockpit.baseYaw = Number(params.get('yaw'));
    if (params.has('pitch')) cockpit.basePitch = Number(params.get('pitch'));
    if (params.has('fov')) cockpit.fov = Number(params.get('fov'));
    cockpit.yaw = cockpit.baseYaw;
    cockpit.pitch = cockpit.basePitch;
    if (params.get('cart') === '0' && !cockpitLocked) cockpit.artVisible = false;
  } else {
    if (params.has('yaw')) {
      rig.yawOffset = Number(params.get('yaw')) * (Math.PI / 180);
      rig.orbitYawDeg = Number(params.get('yaw'));
    }
    if (params.has('pitch')) rig.setPitchDeg(Number(params.get('pitch')));
  }
  if (params.has('dist')) rig.distance = Number(params.get('dist'));
  // The navigation beacon the cockpit points at: the home airfield's TACAN (Keflavik's is KEF, channel 51X), put in the middle of its runways.
  // The others have none in the game: the beacon is the airfield's own code (its IATA letters where it has them), with no channel.
  const tacan = homeAirfield.id === DEFAULT_AIRFIELD
    ? { x: homeAirfield.x, y: homeAirfield.y, ident: 'KEF', channel: '51X' }
    : { x: homeAirfield.x, y: homeAirfield.y, ident: homeAirfield.iata ?? homeAirfield.id.replace(/^BI/, ''), channel: '---' };
  const endsOf = (r: RunwaySpec) => ({ x0: r.ends[0].xM, y0: r.ends[0].yM, x1: r.ends[1].xM, y1: r.ends[1].yM });
  const runwayEnds = endsOf(mainRunway);
  const otherRunways = countryRunways.filter((r) => r !== mainRunway).map(endsOf);
  // Highway in the sky: the approach to each end of every runway in the country, and whether the display draws it (`?hits=0` starts with it off; the key toggles it).
  // It is plain geometry (a 3 degree path to the runway), not tied to any radio aid: it shows for whichever runway you are lined up on.
  const hitsEnds = (loadedWorld ? airfields() : [homeAirfield]).flatMap((a) => a.runways.flatMap((r) => runwayApproaches(r, a.id)));
  let hitsOn = params.has('hits') ? params.get('hits') !== '0' : realism.hud !== 'instruments-only';

  // Debug camera for checking scenery anywhere in the country: ?vista=east,north,altitude,heading,pitch,roll (metres from Keflavik, degrees; right wing down is positive).
  // The aircraft stays parked and paused; the camera and the streaming follow the vista instead.
  // ?vistaMove=east,north makes the vista camera travel at that many metres per second (used to test streaming on a long fly-through).
  const vistaMove = params.get('vistaMove')?.split(',').map(Number) ?? null;
  const vistaRaw = params.get('vista')?.split(',').map(Number) ?? null;
  const vista = vistaRaw && vistaRaw.length >= 3 && vistaRaw.every((n) => Number.isFinite(n)) && loadedWorld ? vistaRaw : null;
  const primeX = vista ? vista[0]! : startX;
  const primeY = vista ? vista[1]! : startY;
  if (loadedWorld && worldTerrain && worldBuildings) {
    if (vista) await loadedWorld.streamer.preload(primeX, primeY);
    $('loading').textContent = 'Building the scenery…';
    await worldTerrain.prime(primeX, primeY);
    airfieldField.prime(primeX, primeY);
    worldBuildings.prime(primeX, primeY);
    await worldRoads?.prime(primeX, primeY);
    await roadMap?.prime(primeX, primeY);
    worldTrees?.prime(primeX, primeY);
    roadside?.prime({ position: new Vector3(primeX, world.groundHeight(primeX, primeY) + 50, -primeY), fov: camera.fov }, renderer.domElement.height);
  }
  nightLights.prime(primeX, primeY);
  worldGroundCover?.prime(primeX, primeY);
  grassCarpet?.prime(primeX, primeY);

  const hudRoot = $('hud');
  if (params.get('hud') === '0') hudRoot.style.display = 'none';
  const hud = new Hud(hudRoot, spec);
  const keys = new KeyboardControls(window);
  const gamepad = new GamepadControls(loadJoystickSettings());
  const viewHeld = (action: string): boolean => keys.viewHeld(action) || gamepad.viewHeld(action);
  const autopilot = new CruiseAutopilot();
  // Automatic trim: hands off, the aircraft keeps the climb angle and bank it was left in.
  const pathHold = new PathHold();
  /** Pilot G-strain physiology (positive-G greyout, negative-G redout, push-pull penalty). */
  let gPhys = createGPhysiology();
  let lastRainRate = 0;
  const greyOutEl = document.getElementById('greyout')!;
  const navalGuns = new NavalGunSystem();
  const ejection = new EjectionSequence();
  const crews = new CrewEscape();
  const awacs = new AwacsController();
  const radioChatter = new RadioChatterDirector();
  const radioSilence = new RadioSilence();
  /** Radio silence from take-off on flights into enemy country, once the war has started. */
  const startRadioSilence = (): void => {
    const kind = activeMission?.kind;
    radioSilence.start(Boolean(activeCampaign?.hostilitiesOpen) && kind !== undefined && kind !== 'FIGHTER-SWEEP' && kind !== 'EVACUATION');
  };
  startRadioSilence();
  const cockpitFx = new CockpitOverlayFx(document.body);
  let flightAudio!: FlightAudioController;
  const tmpCamRight = new Vector3(1, 0, 0);
  const newWingman = (): WingmanDirector => new WingmanDirector({
    spec, weapons, countermeasures: playerCm,
    ...(activeCampaign && spec.id === 'tsr2' ? { leadCallsign: `${activePack.forces.strikePackage.roles.strike.callsignPrefix} 1` } : {}),
  });
  // Losses can leave the squadron with no second jet or no crew for it; then you fly alone unless toggled off or Sandbox.
  const canFlyWing = Boolean(activeCampaign && (sandboxUnlimited || squadronCanFlyWingman(activeCampaign)));
  /** The war as it goes on during this flight. `activeCampaign` stays as it was at take-off. */
  let liveWar: LiveWar | null = null;
  let traffic: SkyTimetable | null = null;
  let ramp: SovietRamp | null = null;
  let rampWatchedS = 0;
  let skyWatchedS = 0;
  /** Send up what the war has ready now (set when the flight's world is built). */
  let nextFlights: (war: CampaignState, player: { x: number; y: number }) => void = () => {};
  const warNow = (): CampaignState | null => liveWar?.campaign ?? activeCampaign;
  let wingman = activeCampaign && includeWingman !== false && canFlyWing ? newWingman() : null;
  const wingmanBriefRoute = activeMission
    ? (plannedWaypoints.length >= 2
      ? plannedWaypoints
      : buildDefaultMissionRoute(activeMission, { id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y }))
    : [];
  const simRunways: AiRunwayRef[] = (loadedWorld ? airfields() : [homeAirfield]).map((af) => {
    const campAf = activeCampaign?.airfields.find((ca) => ca.id === af.id);
    const longestRw = af.runways.reduce((a, b) => (runwayFrame(b).length > runwayFrame(a).length ? b : a));
    return {
      airfieldId: af.id,
      name: af.name,
      faction: campAf?.owner === 'soviet' ? 'soviet' : 'nato',
      operational: campAf ? campAf.operational && campAf.owner !== 'contested' : true,
      runway: longestRw,
    };
  });
  /** A runway that was cut on this flight is shut at once; the campaign only books it when the jet is home. */
  const cutThisFlight = (ref: AiRunwayRef): boolean => eng.strike.ground.some((g) => g.runway && g.destroyed && onRunway(g.runway, runwayFrame(ref.runway).x0 + runwayFrame(ref.runway).ux * 50, runwayFrame(ref.runway).y0 + runwayFrame(ref.runway).uy * 50).inside);
  const configureWingman = (): void => {
    if (!wingman) return;
    wingman.setRunways(simRunways, homeAirfield.id);
    wingman.setLoadout(wingmanStoresFx.stores);
    if (wingmanBriefRoute.length >= 2) {
      wingman.setRoute(wingmanBriefRoute.map((w) => ({
        code: w.code,
        label: w.label,
        kind: w.kind,
        x: w.x,
        y: w.y,
        altitudeFt: w.altitudeFt,
      })));
    }
  };
  configureWingman();
  let padlockOn = false;
  let gunlessWarnAt = 0;
  let lastWaypointHeadingRad: number | undefined;
  let lastWaypointLabel: string | undefined;
  let manualWaypointIndex: number | null = null;
  /** How far along the briefed route we are, while the navigator picks the points. */
  const routeProgress: RouteProgress = { leg: 0 };
  /** NATO troops have asked for help here; until `untilS` one press of W steers there. */
  /** An exercise: range control, and the navigator when they have been shot down (sim/exercise.ts). */
  let exercise: ExerciseDirector | null = null;
  let exerciseSeenS = 0;
  /** Seconds after the time over target at which the first bomb burst. */
  let firstBombLateS: number | null = null;
  const newExercise = (): void => {
    const r = activeCampaign && activeMission ? activePack.war.range : undefined;
    exercise = r ? new ExerciseDirector({
      callsign: r.callsign, control: r.control, backAt: { x: r.backAt.at[0], y: r.backAt.at[1], name: r.backAt.name },
      keepOut: (r.keepOut ?? []).map((k) => ({ x: k.at[0], y: k.at[1], radiusM: k.radiusKm * 1000, name: k.name })),
    }) : null;
    exerciseSeenS = 0;
    firstBombLateS = null;
  };
  newExercise();
  let helpCall: { x: number; y: number; label: string; untilS: number } | null = null;
  let lastActiveWaypointIdx = 1;
  let navLightMode: NavLightMode = 'off'; // every flight starts dark; N turns them on
  let hudFlirOn = false;
  let cockpitNvis = false;
  let crtHitFlicker = 0;
  /** Hail and lightning strikes on the player's jet inside storms (sim/stormHazards.ts). */
  const stormHazards = new StormHazards(wxSeed);
  let stormWarnedAt = -1e9;
  let extAircraftIndex = 0;
  let extGroundIndex = 0;
  let actionEnlarged = false;
  let crashDebriefAt: number | null = null;
  // What this flight finds, and what may be shown because NATO knows it (app/sortieIntel.ts).
  let civilWatch = new CivilShipWatch();
  let intel = new SortieIntel(quickCombat ? null : activeCampaign);
  let sortieLog: SortieLog = new SortieLog(spec.name, loadout?.name ?? mission.loadout, activeMission?.title ?? 'Free Flight', fuelKgFor(mission.fuel, spec.mass));
  let activePackagePlan: StrikePackagePlan | null = null;
  let packageDirector: StrikePackageDirector | null = null;
  let activeAwacsOrbits: { nato: AwacsOrbitPlan | null; soviet: AwacsOrbitPlan | null } | null = null;
  const transport = new LocalSessionTransport(PLAYER);
  const tickState: SimulationTickState = {
    lastBayDoor: 0,
    lastAirborneSinkFpm: 0,
    lastGroundBattleHudMs: -30_000,
    prevGunRoundsLeft: 0,
    pendingNavalFlakAudio: 0,
    latestPackageTot: null,
    pendingPackageCallouts: [],
    pendingPackageImpacts: [],
  };
  let tacview: TacviewRecorder = new TacviewRecorder(activeMission?.title ?? 'Free Flight', spec.name);
  const sampleTacview = (force = false): void => {
    const wm = wingman?.state;
    const samMissiles = eng.samDefense.missiles
      .filter((sm) => !sm.done)
      .map((sm) => ({ id: `sam:${sm.id}`, team: 'red' as const, kind: 'sam' as const, x: sm.st.pos.x, y: sm.st.pos.y, z: sm.st.pos.z }));
    const aamMissiles = eng.missiles
      .filter((m) => !m.done)
      .map((m) => ({
        id: m.id,
        team: (m.team ?? 'blue') as 'blue' | 'red',
        kind: (m.weapon.class === 'ashm' || m.weapon.class === 'agm-tv' || m.weapon.class === 'agm-arm' ? 'ashm' : 'aam') as 'aam' | 'ashm',
        x: m.st.pos.x,
        y: m.st.pos.y,
        z: m.st.pos.z,
      }));
    const bombs = eng.strike.bombs
      .map((b) => ({ id: `b:${b.id}`, team: 'blue' as const, kind: 'bomb' as const, x: b.st.pos.x, y: b.st.pos.y, z: b.st.pos.z }));
    tacview.sample({
      t: sim.state.time,
      force,
      player: {
        x: sim.state.pos.x,
        y: sim.state.pos.y,
        z: sim.state.pos.z,
        hdgRad: sim.state.data.heading,
        speedKt: sim.state.data.tas / KT_MS,
        alive: !sim.state.crashed && !ejection.active,
      },
      wingman: wm && wm.active
        ? { x: wm.pos.x, y: wm.pos.y, z: wm.pos.z, hdgRad: wm.headingRad, speedKt: wm.speedMs / KT_MS, alive: wm.alive }
        : null,
      // The wingman has his own track above, so he is left out of the other aircraft.
      air: eng.targets.filter((t) => t.id !== WINGMAN && (t.team === 'blue' || intel.seesAir(t.id))).map((t) => ({
        id: t.id,
        team: t.team,
        name: t.data.name,
        x: t.entity.pos.x,
        y: t.entity.pos.y,
        z: t.entity.pos.z,
        hdgRad: Math.atan2(t.entity.vel.x, t.entity.vel.y),
        down: t.down || Boolean(t.fall),
      })),
      missiles: [...aamMissiles, ...samMissiles, ...bombs],
      ground: eng.strike.ground.filter((g) => !isIdleBridge(g)).map((g) => ({
        uid: g.uid,
        x: g.pos.x,
        y: g.pos.y,
        destroyed: g.destroyed,
        burning: Boolean(g.burning),
      })),
    });
  };
  const padlockVec = new Vector3();
  const padlockEyes = new PadlockEyes();
  const velVec = new Vector3();
  const tmpSubjectPos = new Vector3();
  const tmpActionPos = new Vector3();
  const tmpTowerPos = new Vector3();
  const diversionAirfields: DiversionAirfield[] = airfields()
    .filter((a) => a.id !== homeAirfield.id)
    .map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y }));

  // ---- Simulation ----
  let sim: Simulation;
  let demoWanted = params.get('demo') === 'takeoff' && !airPlace;
  let demo = makeTakeoffPilot(mainRunway);
  const curPos = new Vector3();
  const prevPos = new Vector3();
  const curQ = new Quaternion();
  const prevQ = new Quaternion();
  const drawPos = new Vector3();
  const wreckSpin = new Quaternion();
  const AXIS_X = new Vector3(1, 0, 0);
  const AXIS_Y = new Vector3(0, 1, 0);
  const AXIS_Z = new Vector3(0, 0, 1);
  // Physics-based crash & breakup sequence: models ground skids, cartwheeling bounces, water slams, mid-air breakups,
  // detached ballistic airframe debris (wings, fin, engines, panels), and secondary fuel-tank cook-off explosions.
  const crashSeq = new CrashSequence();
  let crashMidAirHint = false;
  const drawQ = new Quaternion();
  const forward = new Vector3();
  const focus = new Vector3();

  const capture = () => {
    toThree(sim.state.pos, curPos);
    modelOrientation(sim.state.q, curQ);
  };
  // Which runway and end to take off from: the end `?end=` names (the screen's choice) if the home airfield has it, otherwise the one that faces
  // most nearly into the wind, preferring the longest runway when the wind is light.
  const endParam = params.get('end');
  function takeOff(): { runway: RunwaySpec; reverse: boolean } {
    if (endParam) {
      for (const r of homeAirfield.runways) {
        if (r.ends[0].id === endParam) return { runway: r, reverse: false };
        if (r.ends[1].id === endParam) return { runway: r, reverse: true };
      }
    }
    const w = weather.system.target;
    let best = { runway: mainRunway, reverse: false, score: -Infinity };
    for (const r of homeAirfield.runways) {
      const f = windFavouredDirection(r, w.windFromDeg, w.windMs);
      // Headwind counts, a crosswind counts against, and a longer runway breaks ties (a light wind is within a metre per second of equal).
      const score = f.headwindMs - 0.6 * Math.abs(f.crosswindMs) + runwayFrame(r).length / 4000;
      if (score > best.score) best = { runway: r, reverse: f.reverse, score };
    }
    return best;
  }
  /** The runway end the tower gives to whoever comes home now. */
  const runwayInUse = (): string => {
    const t = takeOff();
    return t.runway.ends[t.reverse ? 1 : 0].id;
  };
  const missionCapKg = activeCampaign
    ? missionFuelCapacityKg(spec, mission.loadout, customStores).totalFuelKg
    : spec.mass.fuelCapacityKg;
  const fuelKg = activeCampaign && mission.fuel === 'full'
    ? missionCapKg
    : fuelKgFor(mission.fuel, spec.mass);
  // An air start: over the place, on its heading, at the chosen height (raised if mountains lie ahead), at a believable speed, with the
  // throttle that holds that speed. The throttle is worked out once, on the first start, and kept for restarts.
  let airThrottle: number | null = null;
  /** On the runway before take-off: the lowest throttle seen so far. Pushing up from there lets the parking brake go by itself, and a throttle lever left forward does not. */
  let brakeWaitsAbove: number | null = null;
  function startInAir(p: NonNullable<typeof airPlace>): void {
    const isCampaignIp = Boolean(activeMission && mission.start === 'ip');
    const aglFt = isCampaignIp
      ? (activeMission!.kind === 'FIGHTER-SWEEP' ? 25000 : activeMission!.kind === 'RECON' || activeMission!.kind === 'ANTI-SHIP' ? 9500 : 4500)
      : mission.altitudeFt;
    const groundAt = (x: number, y: number): number => world.groundHeight(x, y);
    const altitudeMslM = lowStart ? lowArrivalAltitudeM(groundAt, p, (p.headingDeg * Math.PI) / 180, allowAssist) : startAltitudeMslM(groundAt, p, aglFt);
    const rawKt = lowStart ? LOW_ARRIVAL_MS / KT_MS : isCampaignIp ? 435 : startSpeedKt(aglFt);
    const speedKt = spec.role?.lowLevelStrike ? rawKt : Math.min(rawKt, Math.max(85, spec.limits.vmoKias * 0.72));
    // Honest unrefueled IP fuel (NO tankers!): deduct real cruise burn from Keflavík to the IP!
    const startFuelKg = isCampaignIp
      ? Math.max(
          220,
          missionCapKg - calculateLegFuelBurnKg(spec, mission.loadout, weapons, Math.hypot(p.x - homeAirfield.x, p.y - homeAirfield.y), false, customStores),
        )
      : fuelKg;
    const opts = { x: p.x, y: p.y, altitudeMslM, headingRad: (p.headingDeg * Math.PI) / 180, speedMs: speedKt * KT_MS, fuelKg: startFuelKg, stores: storesFx, deltaT: activeClimate.isaDeltaTK };
    airThrottle ??= trimThrottle(spec, world, opts);
    sim = startAirborne(spec, world, { ...opts, throttle: thrOr(airThrottle) });
    sim.deltaT = activeClimate.isaDeltaTK;
    keys.adopt({ ...neutralInput(), throttle: airThrottle, gearDown: false, flapSetting: 0, parkingBrake: false, assist: allowAssist });
  }
  const thrOr = (t: number) => t;
  let gunWarned = false;
  let lastRoundHeard = 0;
  const STILL = { x: 0, y: 0, z: 0 };
  let reverse = false;
  let activeTakeoffRunway: RunwaySpec = mainRunway;
  // Who holds which airfield. It can change during the flight, so these lists are filled again in place.
  const friendlyLandingFields: FriendlyAirfieldRef[] = [];
  const hostileLandingFields: FriendlyAirfieldRef[] = [];
  const sortLandingFields = (): void => {
    const held = (owner: string): FriendlyAirfieldRef[] => (warNow()?.airfields ?? []).filter((a) => a.owner === owner && !(a.id === homeAirfield.id && liveWar?.homeShut())).map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y }));
    friendlyLandingFields.splice(0, Infinity, ...held('nato'));
    hostileLandingFields.splice(0, Infinity, ...held('soviet'));
    if (friendlyLandingFields.length === 0 || (!liveWar?.homeShut() && ![...friendlyLandingFields, ...hostileLandingFields].some((a) => a.id === homeAirfield.id))) {
      friendlyLandingFields.push({ id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y });
    }
  };
  sortLandingFields();
  let landingTracker = createLandingTracker(airPlace !== null);
  /** Set once the flying lesson exists (the first start comes before it). */
  let tutorialRestart = (): void => {};
  function restart(): void {
    if (airPlace) {
      startInAir(airPlace);
    } else {
      const t = takeOff();
      reverse = t.reverse;
      activeTakeoffRunway = t.runway;
      sim = startOnRunway(spec, world, t.runway, { reverse, fuelKg, stores: storesFx, deltaT: activeClimate.isaDeltaTK });
      sim.deltaT = activeClimate.isaDeltaTK;
      demo = makeTakeoffPilot(t.runway, { reverse });
      keys.adopt({ ...neutralInput(), throttle: 0, gearDown: true, flapSetting: 1, parkingBrake: !demoWanted, assist: allowAssist });
      brakeWaitsAbove = demoWanted ? null : 1;
    }
    landingTracker = createLandingTracker(airPlace !== null);
    tutorialRestart();
    autopilot.reset();
    pathHold.reset();
    gPhys = createGPhysiology();
    lastRainRate = 0;
    navalGuns.reset();
    model.clearDamageMarks();
    ejection.reset();
    crews.reset();
    awacs.reset();
    radioChatter.reset();
    startRadioSilence();
    cockpitFx.reset();
    flightAudio?.reset(!airPlace);
    padlockOn = false;
    manualWaypointIndex = null;
    routeProgress.leg = 0;
    helpCall = null;
    newExercise();
    lastActiveWaypointIdx = 1;
    crashDebriefAt = null;
    tickState.lastAirborneSinkFpm = 0;
    navLightMode = 'off';
    model.setNavLights(navLightMode);
    // A flown-again sortie gets a fresh wingman, not the one left wherever the last sortie ended.
    if (wingman) wingman = newWingman();
    configureWingman();
    if (wingman) {
      if (airPlace) {
        wingman.spawnInFormation(sim.state);
      } else {
        wingman.spawnOnRunway(sim.state, activeTakeoffRunway, { reverse, groundAt: groundAtFn });
      }
    }
    crashSeq.reset();
    crashMidAirHint = false;
    combatView.clearCrashDebris();
    combatView.resetTargets();
    model.root.visible = true;
    capture();
    prevPos.copy(curPos);
    prevQ.copy(curQ);
    if (battle) startSensorCheck(); // the drone is put back ahead of the jet
    startCombat(); // the missiles are back on their rails and the target back on its track
    systems.reset();
    tickState.prevGunRoundsLeft = eng.playerGunRounds;
    intel = new SortieIntel(quickCombat ? null : activeCampaign);
    sortieLog = new SortieLog(
      spec.name,
      loadout?.name ?? mission.loadout,
      activeMission ? `${activeMission.kind}: ${activeMission.title}` : describeChoice(mission, loadout?.name, targetSpec?.name),
      sim.state.fuelKg,
    );
    const samRangeByUid = new Map<string, number>();
    for (const [uid, s] of eng.samDefense.sites) {
      samRangeByUid.set(uid, Math.max(samRangeByUid.get(uid) ?? 0, s.spec.maxRangeM));
    }
    const defaultSamRange = (typeId: string): number | undefined => samSpecOf(typeId)?.maxRangeM;
    tacview = new TacviewRecorder(
      activeMission ? `${activeMission.kind}: ${activeMission.title}` : describeChoice(mission, loadout?.name, targetSpec?.name),
      spec.name,
      eng.strike.ground.filter((g) => !isIdleBridge(g)).map((g) => ({
        uid: g.uid,
        kind: g.type.kind,
        name: g.type.name,
        x: g.pos.x,
        y: g.pos.y,
        samRangeM: samRangeByUid.get(g.uid) ?? defaultSamRange(g.type.id),
      })),
    );
    sampleTacview(true);
    weaponCam = null;
    tfr.setSwitch(false);
    tfr.reset();
    tickState.lastBayDoor = 0;
    if (lowStart && allowAssist) {
      tfr.clearanceIdx = TFR_CLEARANCES_FT.indexOf(LOW_ARRIVAL_FT);
      tfr.setSwitch(true, true);
    }
    if (tfrAtStart) { tfrAtStart = false; tfr.toggle(); } // ?tfr=1 switches terrain following on at the start (for the check tools)
  }

  // ---- Sensor check (W0): Alt+S or ?sensors=1. A test radar at Keflavik watches the jet; a test heat-seeker on the jet watches a drone. ----
  let battle: Battlespace | null = null;
  let overlay: SensorOverlay | null = null;
  const sensorPanel = $('sensorpanel');
  // The sun, from three.js axes (east, up, -north) into the sim's (east, north, up).
  // The sun moves with the time of day: it starts at `?tod=` (a name, hours, or a clock time) and travels on as the flight goes (`?todrate=60` for a time-lapse).
  // `sunDir` is one object that the sensors keep a hold of, so it is changed in place.
  // Build C5a: `?atmo=painted` keeps the old hand-picked sky colours; otherwise they follow the sun's height by a physical atmosphere (skyModel.ts).
  setPhysicalSky(gfxInitialProfile.physicalSky);
  setPlanetCurvature(params.get('curve') !== '0');
  // A campaign flight is lit by the war's own clock; an address that names an hour (the check tools) still wins.
  const startHour = (activeCampaign && !quickCombat ? parseHour(address.get('tod')) ?? solarHourAt(activeCampaign, activeCampaign.elapsedHours) : parseHour(params.get('tod')))
    ?? timeOfDayPreset(DEFAULT_TIME_OF_DAY_ID)!.hour;
  const todRate = params.has('todrate') && Number.isFinite(Number(params.get('todrate'))) ? Number(params.get('todrate')) : 1;
  const sunDir = { x: 0, y: 0, z: 1 };
  const theatreLatDeg = loadedWorld?.grid.index.originLat ?? LATITUDE_DEG;
  const theatreLonDeg = loadedWorld?.grid.index.originLon ?? -22.6;
  let todHour = startHour;
  const moveSun = (simSeconds: number): void => {
    todHour = hourAfter(startHour, simSeconds, todRate);
    const sp = sunPosition(todHour, theatreLatDeg, activeClimate.declinationDeg);
    setSun(sp.east, sp.north, sp.up, sp.elevationDeg);
    if (sp.elevationDeg < 2) {
      const moon = moonPosition(julianDay(night.year, night.month, night.day, todHour - theatreLonDeg / 15), theatreLatDeg, theatreLonDeg);
      setMoon(moon.east, moon.north, moon.up, moonStrength(moon));
    }
    sunDir.x = sp.east;
    sunDir.y = sp.north;
    sunDir.z = sp.up;
  };
  moveSun(0);
  const snowGlow = loadedWorld && snowGlowOn
    ? new SnowGlow((x, y) => world.groundHeight(x, y), {
      west: loadedWorld.grid.x0, east: loadedWorld.grid.x0 + loadedWorld.grid.nx * loadedWorld.grid.tileM,
      north: loadedWorld.grid.y1, south: loadedWorld.grid.y1 - loadedWorld.grid.ny * loadedWorld.grid.tileM,
    }, Number(params.get('snowline') ?? activeClimate.snowlineM), activeClimate.drab)
    : null;
  updateSkyViewLut(0, 1, true);
  const losTerrain: LosTerrain = loadedWorld
    ? new WorldLosTerrain(loadedWorld.heights, loadedWorld.coarseMax)
    : { heightAt: (x, y) => world.groundHeight(x, y), postM: 64 };
  function startSensorCheck(): void {
    battle = makeSensorCheck({
      env: { los: losTerrain, air: weatherField(weather.system), sunDir, sunTransmissionAt: (p) => weather.system.sunTransmission(p.x, p.y, p.z, sunDir) },
      player: sim.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: storesFx.rcsM2, playerStoresRcs: storesFx.rcsProfile,
      radarSite: { x: tx, y: ty, groundM: world.groundHeight(tx, ty) },
      drone: { signatures: drone.signatures, engine: drone.power, cruiseMs: drone.cruiseMs },
      seeker: weapons.get(standardLoads().sensorCheck)!.seeker!,
      groundAt: (x, y) => world.groundHeight(x, y),
    });
    // The check's sensors also see the flares and chaff the jet throws out in the main engagement.
    battle.decoySource = () => eng.b.decoys;
    if (!overlay) {
      overlay = new SensorOverlay();
      scene.add(overlay.group);
    }
    sensorPanel.hidden = false;
  }
  function stopSensorCheck(): void {
    battle = null;
    overlay?.dispose();
    overlay = null;
    sensorPanel.hidden = true;
  }
  let panelFrame = 0;
  function drawSensorPanel(): void {
    if (!battle || panelFrame++ % 6 !== 0) return;
    sensorPanel.replaceChildren(...sensorPanelLines(battle).map((line) => {
      const m = /^ {2}(TRACKING|MEMORY|LOST|DECOYED|SEARCHING)/.exec(line);
      const div = document.createElement('div');
      if (m) {
        const span = document.createElement('span');
        span.className = `st-${m[1] === 'SEARCHING' ? 'search' : m[1]!.toLowerCase()}`;
        span.textContent = line.slice(0, 2 + m[1]!.length);
        div.append(span, line.slice(2 + m[1]!.length));
      } else div.textContent = line;
      return div;
    }));
  }

  // ---- Weapons and targets (W3): Backspace picks a Sidewinder, T a target, Enter fires; F9 rides with the missile. ----
  let eng!: Engagement;
  let groundWar!: GroundWarSystem;
  // Terrain following (W1): the TSR-2's autopilot mode for the pitch axis, run before each simulation step (K, or the switch on the left console).
  const tfr = new TerrainFollower();
  let tfrAtStart = params.get('tfr') === '1';
  const groundAtFn = (x: number, y: number): number => world.groundHeight(x, y);
  // The cockpit's systems (app/flightSystems.ts): autopilot holds, the way home, battle damage, self-defence and landing switches, voice warnings.
  let navigatorSteer: NavigatorView['steer'] = null;
  /** The point to fly to: the one picked with W, or the next one of the briefed route. The first flight is talked straight to the fleet. */
  const activeWaypoint = (q: WaypointQuery) => (manualWaypointIndex !== null || tutorialOn
    ? resolveActiveWaypoint(q, manualWaypointIndex, diversionAirfields)
    : followRoute(q, routeProgress, diversionAirfields));
  const systems = new FlightSystems({
    spec, autopilot, tfr, groundAt: groundAtFn,
    hidden: (uid) => intel.hidden(uid),
    getSim: () => sim,
    getEng: () => eng,
    getStores: () => eng.stores,
    getDemoActive: () => demoActive,
    getWaypoint: () => ({ headingRad: lastWaypointHeadingRad, label: lastWaypointLabel }),
    getSteer: () => navigatorSteer,
    nextWaypoint: () => { if (manualWaypointIndex !== null) manualWaypointIndex++; else routeProgress.leg++; },
    friendlyFields: () => friendlyLandingFields,
    hostilitiesOpen: () => !activeCampaign || activeCampaign.hostilitiesOpen,
    getTutorialOn: () => tutorialOn,
    home: () => homeForSteering,
    setGearDown: (down) => { keys.gearDown = down; },
    extinguish: () => { if (eng.extinguishPlayerFire().ok) sound.halonHiss(); },
    gearClunk: () => sound.gearClunk(),
    brakeChute: () => sound.brakeChute(),
    flash: (text, t, ms) => hud.flash(text, t, ms),
  });
  /** Where "home" is on the head-up display: the home airfield, or the nearest friendly one if home has been lost. */
  const homeField = friendlyLandingFields.some((f) => f.id === homeAirfield.id) || friendlyLandingFields.length === 0
    ? homeAirfield
    : friendlyLandingFields.reduce((a, b) => (Math.hypot(a.x - homeAirfield.x, a.y - homeAirfield.y) <= Math.hypot(b.x - homeAirfield.x, b.y - homeAirfield.y) ? a : b));
  const homeForSteering = { x: homeField.x, y: homeField.y, ident: homeField.id, name: homeField.name, ends: hitsEnds.filter((e) => e.airfield === homeField.id) };
  const combatView = new CombatView(null, renderer.getMaxAnisotropy());
  combatView.setGroundAt(groundAtFn);
  /** The ground as it is on screen now: close up from finer heights than the simulation's, elsewhere flat triangles between its posts. */
  const drawnGroundAt = (x: number, y: number): number => worldTerrain?.shownHeight(x, y) ?? (loadedWorld ? meshHeightAt(loadedWorld.grid, groundAtFn, x, y) : groundAtFn(x, y));
  combatView.setDrawnGround(drawnGroundAt);
  if (bridgeView) combatView.setDrawnLift((x, y) => bridgeView!.lift(x, y));
  const runwayTop = drawnRunwayHeight(loadedWorld ? airfields() : [homeAirfield], world, loadedWorld?.grid);
  combatView.setRunwayTop(runwayTop);
  scene.add(combatView.group);
  // All smoke goes with the game's own wind at its place and height (ADR-082).
  const smokeWind = new SmokeWind((x, y, z) => {
    if (!windSim) return { x: 0, y: 0 };
    const g = groundAtFn(x, y);
    return weather.system.smokeWindAt(x, y, z, z - Math.max(0, g), g > 0);
  });
  combatView.setSmokeWind(smokeWind, groundAtFn);
  const wheelFx = airfxLevel === 'off' || params.get('wheelfx') === '0' ? null : new WheelEffects(scene, gfxInitialProfile.tier === 'low');
  if (wheelFx) wheelFx.wind = smokeWind;
  // Baked explosions where the graphics chip reads BC7 pictures (?blast=0 keeps the older puffs, to compare).
  const readsBc7 = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true
    ? (renderer as unknown as { hasFeature(name: string): boolean }).hasFeature('texture-compression-bc')
    : Boolean((renderer.backend as unknown as { extensions?: { has(name: string): boolean } }).extensions?.has('EXT_texture_compression_bptc'));
  if (readsBc7 && params.get('blast') !== '0') {
    combatView.loadBlastPictures(gfxInitialProfile.tier === 'low').catch((e) => console.warn('Explosion pictures did not load:', e));
  }
  const theaterAtmosphere = new TheaterAtmosphereView(combatView.effects, groundAtFn, smokeWind);
  scene.add(theaterAtmosphere.group);
  // Craters and wrecks of earlier flights (?scars=0 leaves them out).
  const scarView = new ScarView(combatView.effects, drawnGroundAt, smokeWind, runwayTop);
  scene.add(scarView.group);
  if (new URLSearchParams(location.search).get('fire') !== '0') {
    WreckFires.load(gfxInitialProfile.tier === 'low', smokeWind).then((f) => {
      if (!f) return;
      scene.add(f.mesh);
      scarView.flames = f;
      combatView.setFlames(f);
    }).catch((e) => console.warn('Fire pictures did not load:', e));
    combatView.loadAirFires(smokeWind).catch((e) => console.warn('Aircraft fire pictures did not load:', e));
  }
  let airFiresAt = 0;
  // Steam over the geothermal sites (Build C4b): only when the active theater pack has geothermal sites and world is loaded.
  const steamPlumes = loadedWorld && activePack.hasGeothermalSteam ? new SteamPlumes() : null;
  if (steamPlumes) scene.add(steamPlumes.group);
  const steamSeason = activeClimate.steam;
  const steamLevel = airfxLevel === 'off' ? 0 : airfxLevel === 'low' ? 0.6 : 1;
  const weaponHud = new WeaponHud(document.body);
  const sound = new Sound(params.get('sound') !== '0');
  await sound.attachEngines(spec, model.root, camera, () => new Promise((done) => setTimeout(done)));
  if (targetSpec) {
    const url = targetModelUrl(targetSpec);
    if (url) {
      $('loading').textContent = `Loading the ${targetSpec.name}…`;
      try {
        await combatView.loadModel(targetSpec.id, url);
      } catch (err) {
        console.warn(`Could not load the ${targetSpec.name} model; a simple marker is drawn instead.`, err);
      }
    }
  }
  // Load bundled 3D .glb models for AI aircraft (e.g. Tu-95 Bear-D, VMFA-232 F-4J Phantom II) so campaign airspace shows real models!
  if (activeCampaign) {
    for (const t of targets.values()) {
      const url = targetModelUrl(t);
      if (url && t.id !== targetSpec?.id) {
        try { await combatView.loadModel(t.id, url); } catch { /* fallback mesh */ }
      }
    }
    for (const ac of aircraft.values()) {
      if (ac.id === 'tsr2') continue;
      const url = aircraftModelUrl(ac);
      if (url) {
        try { await combatView.loadModel(ac.id, url); } catch { /* fallback mesh */ }
      }
    }
  }
  // What stands on the ground at the start of this mission: read now, so that nothing changes its shape in sight.
  {
    const types = new Set(activeCampaign
      ? [
        ...spawnCampaignWorldTargets(activeCampaign, groundAtFn, groundContent().types).map((g) => g.type.id),
        ...(activeCampaign.scars ?? []).map((s) => s.t),
        ...groundContent().types.map((t) => t.id).filter((id) => id.startsWith('civ-')),
      ]
      : activePack.isIceland ? buildGroundRange(groundAtFn).map((g) => g.type.id) : []);
    await loadUnitModels([...types].map((id) => (PARKED_TARGETS[id] ? ['aircraft', PARKED_TARGETS[id].id] as const : ['targets', id] as const)));
  }
  const groundOrSea = (x: number, y: number) => Math.max(world.groundHeight(x, y), 0);
  /** Where the target flies: a racetrack whose first leg crosses the player's path 40 km ahead, left to right, high enough over the hills. */
  function targetTrack(heightFt: number, tasMs: number): { track: Racetrack; s0: number } {
    const s0state = sim.state;
    const hdg = s0state.data.heading;
    const px = s0state.pos.x + Math.sin(hdg) * 40000;
    const py = s0state.pos.y + Math.cos(hdg) * 40000;
    const track: Racetrack = { px, py, headingRad: hdg + Math.PI / 2, legM: 80000, turnRadiusM: turnRadius(tasMs), z: heightFt * 0.3048, right: true };
    let highest = 0;
    const L = trackLength(track);
    for (let d = 0; d < L; d += 1500) {
      const p = racetrackState(track, d, tasMs).pos;
      highest = Math.max(highest, groundOrSea(p.x, p.y));
    }
    track.z = Math.max(track.z, highest + 300);
    // Time it so the target reaches the crossing point about when the player does (a runway start allows a minute or two to get airborne).
    const playerMs = Math.max(length(s0state.vel), 1);
    const crossInS = s0state.data.weightOnWheels ? 260 : Math.max(60, 40000 / playerMs - 20);
    const s0 = track.legM / 2 - tasMs * crossInS;
    return { track, s0: ((s0 % L) + L) % L };
  }
  function startCombat(): void {
    eng = new Engagement({
      env: { los: losTerrain, air: weatherField(weather.system), sunDir, sunTransmissionAt: (p) => weather.system.sunTransmission(p.x, p.y, p.z, sunDir) },
      player: sim.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: storesFx.rcsM2, playerStoresRcs: storesFx.rcsProfile, stores: storesFx.stores,
      groundAt: (x, y) => world.groundHeight(x, y),
      windAt: (p, t) => {
        const g = world.groundHeight(p.x, p.y);
        return weather.system.windAt(p.x, p.y, p.z, t, { aglM: Math.max(0, p.z - Math.max(g, 0)), land: g > 0 });
      },
      playerCountermeasures: playerCm,
      playerDamage: spec.damage,
      playerEngineCount: spec.propulsion.engineCount,
      playerAircraftId: spec.id,
      playerAircraftSpec: spec,
      localPilotId: transport.localPilotId,
      playerFuelCapacityKg: missionCapKg,
      hostileWeapons: weaponLibrary(),
      hostilitiesOpen: activeCampaign ? activeCampaign.hostilitiesOpen : true,
      exercise: Boolean(activeCampaign && activePack.war.range),
      runways: simRunways,
      deltaT: sim.deltaT,
      seed: Number(params.get('seed') ?? 7),
    });
    eng.setActiveGunLocks(new Set());
    model.showStores(() => true);
    model.setBayDoor(0);
    model.clearDamageMarks();
    // Apply customizable enemy skill & lethality scaling in both Campaign and Free Flight.
    eng.enemySkill = enemyDiff.enemyPilotSkill;
    eng.samDefense.reactionScale = enemyDiff.samReactionScale;
    eng.samDefense.lethalityScale = enemyDiff.lethalityScale;
    // How much help the crew and wingman are: generous on the easiest level, held to the enemy pilots' limits on the hardest.
    // Crew fatigue from consecutive 3h surge sorties degrades WSO/wingman alertness unless the crew rests.
    const crewTierOrder: CrewAlertnessId[] = ['generous', 'good', 'fair', 'strict'];
    const baseTierIdx = crewTierOrder.indexOf(CREW_BY_DIFFICULTY[enemyDiff.id]);
    const fatPct = activeCampaign?.squadron.fatiguePct ?? 0;
    const fatiguePenalty = fatPct >= 85 ? 2 : fatPct >= 60 ? 1 : 0;
    const effectiveTier = crewTierOrder[Math.min(crewTierOrder.length - 1, Math.max(0, baseTierIdx + fatiguePenalty))]!;
    eng.crewAlertness = CREW_ALERTNESS[effectiveTier];
    // The same trails the picture draws are what pilots can see.
    eng.trailAir = (x, y, z) => trailAirAt(weather.system, x, y, z);
    trails.clear();
    // The weapons range (W1): bombing circle, vehicles, a radar van, a missile launcher, a bunker, a hangar and a runway section on the lava field south of Keflavik.
    if (params.get('range') !== '0' && !activeCampaign && activePack.isIceland) eng.strike.addGround(buildGroundRange(groundAtFn));
    if (!activeCampaign && activePack.isIceland) eng.strike.addGround(makeBridgeTargets(ICELAND_BRIDGES, groundAtFn));
    // Dynamic Campaign world (Operation Northern Watch): live Soviet warships at 200 NM east, East Iceland SAMs & Ring Road armour, plus dynamic NATO & Soviet AI airspace.
    reconConfirmed = false;
    rtbAnnounced = false;
    divertPrompted = false;
    airKills = 0;
    tickState.lastGroundBattleHudMs = -30_000;
    if (activeCampaign && activeMission) {
      eng.samDefense.enabled = true;
      // Turn 1 Cold War shadowing overflight: Soviet Northern Fleet holds fire to make NATO question if it is an exercise!
      eng.samDefense.holdFire = !activeCampaign.hostilitiesOpen;
      const worldTargets = spawnCampaignWorldTargets(activeCampaign, groundAtFn, groundContent().types);
      const aimPoint = worldTargets.find((g) => g.uid === activeMission.dmpiUid);
      if (aimPoint?.bridge) aimPoint.tasked = true;
      eng.strike.runways = (loadedWorld ? airfields() : [homeAirfield]).flatMap((a) => a.runways);
      eng.strike.addGround(worldTargets);
      if (activePack.isIceland && !quickCombat) {
        eng.strike.addGround(spawnCivilShips({
          types: groundContent().types,
          war: activeCampaign.hostilitiesOpen,
          warships: worldTargets.filter((g) => g.type.kind === 'ship').map((g) => g.pos),
          seed: activeCampaign.seed + Math.round(activeCampaign.elapsedHours) * 977,
          groundAt: groundAtFn,
        }));
      }
      civilWatch = new CivilShipWatch();
      if (realism.targeting === 'any') {
        let bestT = worldTargets[0] ?? null;
        let bestD = Infinity;
        for (const gt of worldTargets) {
          if (isIdleBridge(gt) || gt.type.faction === 'nato' || intel.hidden(gt.uid)) continue;
          const d = Math.hypot(gt.pos.x - activeMission.targetX, gt.pos.y - activeMission.targetY);
          if (d < bestD) { bestD = d; bestT = gt; }
        }
        bestT = aimPoint?.bridge ? aimPoint : bestT;
        if (bestT) eng.strike.designatedUid = bestT.uid;
      } else {
        eng.strike.designatedUid = null;
      }
      // Set radar range to 40 NM (a start that near the target) or 80 NM (clamped per airframe, e.g. Lightning AI.23B <= 40 NM) & mode.
      const startDistM = airPlace && mission.start === 'ip' ? Math.hypot(activeMission.targetX - airPlace.x, activeMission.targetY - airPlace.y) : undefined;
      eng.radar.rangeIndex = startDistM !== undefined && startDistM < 35 * 1852 ? 2 : 3;
      const desiredInitMode = activeMission.kind === 'FIGHTER-SWEEP' ? 'TWS' : activeMission.kind === 'RECON' || activeMission.kind === 'ANTI-SHIP' ? 'SEA' : 'GMTI';
      if (eng.radar.profile.supportedModes.includes(desiredInitMode)) {
        eng.radar.setMode(desiredInitMode);
      }
      // Spawn living dynamic NATO & strictly 1986 clock-staged Soviet AI flights!
      // Build Falcon 4.0–style Coordinated ATO Strike Package (honoring any Briefing Room toggles / TOT edits!)
      const calcOutboundNm = plannedWaypoints.length >= 2 && mission.start !== 'ip'
        ? summarizeRouteLegs(plannedWaypoints).outboundNm
        : undefined;
      activePackagePlan = activeMission.kind !== 'EVACUATION'
        ? (customPackagePlan
            ? recomputePackageTot(
                customPackagePlan,
                mission.start === 'ip' ? customPackagePlan.outboundNm : (calcOutboundNm ?? customPackagePlan.outboundNm),
                mission.start === 'ip',
              )
            : buildStrikePackage(activeCampaign, activeMission, {
                outboundNm: calcOutboundNm,
                startAtIp: mission.start === 'ip',
                playerAircraftId: spec.id,
                playerAircraftLabel: spec.name,
                playerLoadoutId: loadout?.id ?? mission.loadout,
                playerLoadoutLabel: loadout?.name ?? mission.loadout,
                homePos: homeAirfield,
              }))
        : null;
      const seadPlan = activePackagePlan?.flights.find((f) => f.role === 'sead' && !f.isPlayer) ?? null;
      const escortPlan = activePackagePlan?.flights.find((f) => f.role === 'escort' && !f.isPlayer) ?? null;
      packageDirector = activePackagePlan
        ? new StrikePackageDirector({
            packageNumber: activePackagePlan.packageNumber,
            packName: activePackagePlan.packName,
            strikeTotS: activePackagePlan.strikeTotS,
            targetName: activePackagePlan.targetName,
            targetPos: { x: activePackagePlan.targetX, y: activePackagePlan.targetY },
            hostilitiesOpen: activePackagePlan.hostilitiesOpen,
            startAtIp: activePackagePlan.startAtIp,
            runIn: startDistM === undefined ? undefined : { distM: startDistM, speedMs: sim.state.data.tas },
            seadFlight: seadPlan ? {
              callsign: seadPlan.callsign,
              aircraftId: seadPlan.aircraftId,
              aircraftLabel: seadPlan.aircraftLabel,
              totOffsetS: seadPlan.totOffsetS,
              totS: seadPlan.totS,
            } : null,
            escortFlight: escortPlan ? {
              callsign: escortPlan.callsign,
              aircraftId: escortPlan.aircraftId,
              aircraftLabel: escortPlan.aircraftLabel,
              totOffsetS: escortPlan.totOffsetS,
              totS: escortPlan.totS,
            } : null,
          })
        : null;
      tickState.latestPackageTot = null;
      tickState.pendingPackageCallouts.length = 0;
      tickState.pendingPackageImpacts.length = 0;

      const packageSpawns = [
        ...(seadPlan ? [{
          role: 'sead' as const,
          aircraftId: seadPlan.aircraftId,
          callsign: seadPlan.callsign,
          cruiseKt: seadPlan.cruiseKt,
          altM: seadPlan.cruiseAltFt * 0.3048,
          count: seadPlan.aircraftCount,
        }] : []),
        ...(escortPlan ? [{
          role: 'escort' as const,
          aircraftId: escortPlan.aircraftId,
          callsign: escortPlan.callsign,
          cruiseKt: escortPlan.cruiseKt,
          altM: escortPlan.cruiseAltFt * 0.3048,
          count: escortPlan.aircraftCount,
          weaponIdOverride: escortPlan.loadoutId,
        }] : []),
      ];

      activeAwacsOrbits = computeAwacsOrbits(activeCampaign);
      const useExternalQra = Boolean(!quickCombat && loadedWorld);
      const frag = activeMission;
      /** The flights this state of the war has up. */
      const flightsFor = (c: CampaignState, pkg: typeof packageSpawns): AiFlightSpawn[] => {
        const liveFleet = c.taskForces.find((tf) => tf.role === 'carrier' && tf.ships.some((s) => !s.destroyed))
          ?? c.taskForces.find((tf) => tf.ships.some((s) => !s.destroyed))
          ?? null;
        const fighterAh = activeSovietFighterAirhead(c);
        const anyAh = fighterAh ?? activeSovietAirhead(c);
        const biarAf = c.airfields.find((a) => a.id === activePack.siegeBase);
        const sovLive = sovietAirLiveCounts(c);
        const natoLive = natoAirLiveCounts(c);
        const sovietHomeAirfieldId = c.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops')?.id ?? anyAh?.id;
        const budgets = useExternalQra ? buildTheaterAto(c, frag).airborneSovietBudgets : sovLive;
        return buildCampaignAirTraffic({
          phase: c.phase,
          turn: c.turn,
          hostilitiesOpen: c.hostilitiesOpen,
          objectivePos: { x: frag.targetX, y: frag.targetY },
          playerPos: { x: startX, y: startY },
          playerAircraftId: spec.id,
          eastContested: c.fronts.some((f) => f.active),
          kievAlive: isKievAlive(c),
          kievJets: kievJetsUp(c),
          fleetPos: liveFleet ? { x: liveFleet.x, y: liveFleet.y } : null,
          sovietAirheadPos: anyAh ? { x: anyAh.x, y: anyAh.y } : null,
          sovietAirheadStage: anyAh ? anyAh.airheadStage : 'none',
          biarSovietFighterOps: Boolean(biarAf && biarAf.owner === 'soviet' && biarAf.operational && biarAf.airheadStage === 'fighter-ops'),
          sovietAir: budgets,
          fighterPatrols: quickCombat ? null : fighterProgramme(c).patrols,
          natoAir: sandboxUnlimited ? { ...natoLive, 'lightning-f6': Math.max(2, natoLive['lightning-f6'] ?? 0) } : natoLive,
          natoReliefArrived: c.natoReliefArrived,
          inland: activePack.desert,
          noEscort: Boolean(frag.with && !pkg.some((f) => f.role === 'escort')),
          sovietCapZones: computeSovietCapZones(c),
          packageFlights: pkg,
          seed: c.seed + c.turn * 997,
          awacsOrbits: computeAwacsOrbits(c) ?? undefined,
          sovietHomeAirfieldId,
          externalQra: useExternalQra,
          aircraftLookup: (id) => aircraft.get(id),
          countermeasureLookup: (acSpec) => fitFor(acSpec.countermeasures, `The aircraft file for the ${acSpec.name}`),
        });
      };
      const aiFlights = flightsFor(activeCampaign, packageSpawns);
      // In the combat quick start the West is NATO's: no Soviet flight begins out there.
      ramp = loadedWorld ? new SovietRamp(eng, airfields(), { types: groundContent().types, groundAt: groundAtFn, surfaceAt: (x, y) => paving?.at(x, y) ?? null, wrecks: (activeCampaign.scars ?? []).filter((s) => !isCrater(s)) }) : null;
      traffic = quickCombat || !loadedWorld ? null : new SkyTimetable(eng, homeAirfield, (id) => aircraft.get(id), activeCampaign.seed + Math.round(activeCampaign.elapsedHours * 60) * 31, ramp);
      for (const fl of quickCombat ? aiFlights.filter(isQuickCombatFlight) : aiFlights) {
        const flight = eng.addTarget(fl.data, fl.track, fl.s0, fl.team, {
          escortPlayer: fl.escortPlayer,
          weaponIdOverride: fl.weaponIdOverride,
          initialFuelFrac: fl.initialFuelFrac,
          rtbAirfieldId: fl.rtbAirfieldId,
          baseOps: fl.baseOps,
          casRole: fl.casRole,
          seadOrder: fl.seadOrder,
        });
        // They have been up for a while, each for a time of its own.
        traffic?.enter(slotName(fl), flight, -600 * ((aiFlights.indexOf(fl) * 0.37) % 1));
      }
      /** The alert pairs, one for each base that has fighters. */
      const qraFor = (c: CampaignState): QraBaseConfig[] => {
        const qraConfigs: QraBaseConfig[] = [];
        const bikfCamp = c.airfields.find((a) => a.id === activePack.homeBase);
        const bikfRw = simRunways.find((r) => r.airfieldId === activePack.homeBase);
        if (bikfCamp && bikfCamp.owner === 'nato' && bikfCamp.operational && bikfRw) {
          const blueId = (natoAirLiveCounts(c)['lightning-f6'] ?? 0) >= 2
            ? 'lightning-f6'
            : c.natoReliefArrived && (natoAirLiveCounts(c)['f-15c'] ?? 0) >= 2
              ? 'f-15c'
              : null;
          if (blueId) {
            qraConfigs.push({
              airfieldId: bikfCamp.id,
              airfieldName: bikfCamp.name,
              team: 'blue',
              aircraftId: blueId,
              callsignPrefix: blueId === 'f-15c' ? 'EAGLE QRA' : 'LIGHTNING QRA',
              runway: bikfRw.runway,
              count: 2,
              operational: true,
              weaponIdOverride: registeredAircraftSpec(blueId)?.ai?.fighter?.campaignMissileWeaponId,
            });
          }
        }
        for (const { airfieldId, aircraftId: redId, laterS } of sovietAlertPairs(c)) {
          const af = c.airfields.find((x) => x.id === airfieldId)!;
          const rwRef = simRunways.find((r) => r.airfieldId === airfieldId);
          if (!rwRef) continue;
          qraConfigs.push({
            airfieldId: af.id,
            airfieldName: af.name,
            team: 'red',
            aircraftId: redId,
            callsignPrefix: `${sovietAlertCallsign(redId)}${laterS > 0 ? ' B' : ''}`,
            runway: rwRef.runway,
            count: 2,
            operational: true,
            laterS,
          });
        }
        return qraConfigs;
      };
      const qraBases = new Set<string>();
      const alertPairs = (configs: QraBaseConfig[], more: boolean): void => {
        if (configs.length === 0) return;
        for (const q of configs) qraBases.add(q.airfieldId);
        const placed = loadedWorld ? configs.map((q) => ({ ...q, stands: (q.laterS ? secondAlertStands : alertStands)(airfieldById(q.airfieldId)?.stands ?? []) })) : configs;
        eng.initQra(placed, groundContent().types, {
          aircraftLookup: (id) => aircraft.get(id),
          countermeasureLookup: (acSpec) => fitFor(acSpec.countermeasures, `The aircraft file for the ${acSpec.name}`),
        }, more);
      };
      if (useExternalQra) alertPairs(qraFor(activeCampaign), false);
      ramp?.fill(activeCampaign, buildTheaterAto(activeCampaign, activeMission));
      nextFlights = (c, player) => {
        traffic?.refill({ war: c, timeS: sim.state.time, player, wanted: () => flightsFor(c, []) });
        if (useExternalQra) {
          alertPairs(qraFor(c).filter((q) => {
            const [e0] = q.runway.ends;
            return !qraBases.has(q.airfieldId) && Math.hypot(e0.xM - player.x, e0.yM - player.y) > 40_000;
          }), true);
        }
        ramp?.sync(c, player);
      };
    } else {
      activeAwacsOrbits = null;
      traffic = null;
      ramp = null;
      nextFlights = () => {};
    }
    combatView.setStrike(eng.strike);
    const atmoAirfields = loadedWorld ? airfields() : [homeAirfield];
    const atmoPlan = activeCampaign
      ? buildCampaignAtmospherePlan(activeCampaign, atmoAirfields, {
          skipSovietRampAircraft: Boolean(loadedWorld),
        })
      : buildFreeFlightAtmospherePlan(atmoAirfields);
    if (paving) keepPavingClear(atmoPlan, atmoAirfields, (x, y) => paving!.distance(x, y) > 15 && world.groundHeight(x, y) > 1);
    if (ramp) clearRoundParked(atmoPlan, eng.strike.ground.flatMap((g) => (g.qraAircraftId ? [{ x: g.pos.x, y: g.pos.y, half: halfSpanM(g.qraAircraftId) }] : [])));
    groundWar = new GroundWarSystem({
      zones: atmoPlan.battleZones,
      routes: roadRoutes,
      hostilitiesOpen: atmoPlan.hostilitiesOpen,
      seed: activeCampaign ? activeCampaign.seed + activeCampaign.turn * 313 : 1986,
      los: losTerrain,
      // The war's own clock: its flights are lit as dusk all night long.
      dark: activeCampaign && !quickCombat ? isDarkAt(activeCampaign, activeCampaign.elapsedHours) : darkAtSolarHour(startHour),
      roadPace: activeCampaign ? (id, frac) => roadPace(activeCampaign!, id, frac * 100) : undefined,
      bridges: activeCampaign ? campaignBridges(activeCampaign) : activePack.isIceland ? ICELAND_BRIDGES : [],
      feeders: { southBeach: activePack.landingBeach?.track ?? [], reykjavikPort: activePack.isIceland ? REYKJAVIK_PORT_FEEDER : [] },
      disembarkQueue: activeCampaign && !quickCombat
        ? buildSortieDisembarkQueues(activeCampaign, groundContent().types)
        : undefined,
    });
    theaterAtmosphere.setPlan(atmoPlan);
    theaterAtmosphere.prime(startX, startY);
    const scars = activeCampaign && params.get('scars') !== '0' ? activeCampaign.scars ?? [] : [];
    scarView.set(scars, activeCampaign?.elapsedHours ?? 0, groundContent().types);
    worldTrees?.setOldBlasts(scars.filter((s) => isCrater(s) && !s.p).map((s) => ({ x: s.x, y: s.y, r: s.a })));
    liveWar = activeCampaign && !quickCombat ? new LiveWar(activeCampaign, groundContent().types, groundAtFn) : null;
    skyWatchedS = 0;
    rampWatchedS = 0;
    if (liveWar && traffic) liveWar.strikesFlown = workingOrder(activeCampaign!) === 'rest' || flownInFlight(workingOrder(activeCampaign!));
    sortLandingFields();
    if (targetSpec && targetChoice) {
      const tas = targetSpec.speedKias ? tasFromKias(targetSpec.speedKias, targetChoice.heightFt * 0.3048) : targetSpec.cruiseMs;
      const { track, s0 } = targetTrack(targetChoice.heightFt, tas);
      eng.addTarget({
        id: targetSpec.id, name: targetSpec.name, signatures: targetSpec.signatures, power: targetSpec.power, speedKias: targetSpec.speedKias,
        cruiseMs: targetSpec.cruiseMs, damage: targetSpec.damage, gun: targetSpec.gun, enginesM: targetSpec.enginesM, countermeasures: targetCm.get(targetSpec.id),
        // A practice target that has a fighter AI flies on the flight model of the aircraft with the same id.
        airframe: aircraft.get(targetSpec.id),
      }, track, s0);
    }
  }
  /** The airfield on whose ramps or runways this point lies, or null. */
  const pavedField = (x: number, y: number): string | null => {
    const af = (loadedWorld ? airfields() : [homeAirfield]).find((a) => Math.hypot(a.x - x, a.y - y) < 5000);
    return af && ((paving?.distance(x, y) ?? 1) <= 0 || !isClearOfAirfieldRunways(af.runways, x, y, 3)) ? af.id : null;
  };
  /** Let the war catch up with the flight, and bring what has changed far away into the flight's world. */
  const stepLiveWar = (): void => {
    if (!liveWar) return;
    const { news, add } = liveWar.advance(sim.state.time, { ground: eng.strike.ground, player: sim.state.pos, routes: roadRoutes });
    const war = liveWar.campaign;
    if (add.length > 0) {
      eng.strike.addGround(add);
      groundWar.alreadyAshore(new Set(add.map((g) => g.uid)));
      intel.meet(war);
    }
    groundWar.setConditions(isDarkAt(war, war.elapsedHours), war.hostilitiesOpen);
    eng.samDefense.holdFire = !war.hostilitiesOpen;
    sortLandingFields();
    for (const ref of simRunways) {
      const af = war.airfields.find((a) => a.id === ref.airfieldId);
      if (!af) continue;
      ref.faction = af.owner === 'soviet' ? 'soviet' : 'nato';
      ref.operational = af.operational && af.owner !== 'contested' && !(af.id === homeAirfield.id && liveWar.homeShut()) && !cutThisFlight(ref);
    }
    nextFlights(war, sim.state.pos);
    hearNews(news);
  };
  const hearNews = (news: ReadonlyArray<WarNews>): void => {
    radioChatter.hearWarNews(news);
    for (const n of news) sortieLog.add(sim.state.time, 'WAR', n.text);
  };
  /** Where to go home to: the home base, or the nearest NATO field while its runway is shut. */
  const homeNow = (): FriendlyAirfieldRef => {
    const home = { id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y };
    if (!liveWar?.homeShut() || friendlyLandingFields.length === 0) return home;
    const away = (f: FriendlyAirfieldRef): number => Math.hypot(f.x - home.x, f.y - home.y);
    return friendlyLandingFields.reduce((a, b) => (away(a) <= away(b) ? a : b));
  };
  /** Range control and the navigator in an exercise. */
  /** Low, with a fighter close behind and a retarded bomb to drop in front of him. */
  const chasedLow = (): boolean => {
    const s = sim.state, v = Math.max(1, Math.hypot(s.vel.x, s.vel.y));
    return s.data.altitudeAgl < 150 && !s.data.weightOnWheels && eng.stores.some((w) => w.weapon.class === 'bomb-retarded') && eng.targets.some((t) => {
      if (t.team !== 'red' || !t.fighterAi || t.calledDead || t.down || t.fall) return false;
      const dx = s.pos.x - t.entity.pos.x, dy = s.pos.y - t.entity.pos.y, d = Math.hypot(dx, dy);
      return d > 300 && d < 1500 && (dx * s.vel.x + dy * s.vel.y) / (d * v) > 0.94 && Math.abs(t.entity.pos.z - s.pos.z) < 250;
    });
  };
  const stepExercise = (now: number): void => {
    if (!exercise || sim.state.crashed || ejection.active) return;
    const s = sim.state;
    const dt = Math.min(1, Math.max(0, s.time - exerciseSeenS));
    exerciseSeenS = s.time;
    if (dt === 0) return;
    const { lines, back } = exercise.step(dt, {
      timeS: s.time, pos: s.pos, vel: s.vel, rollRate: s.omega.x, onGround: s.data.weightOnWheels, following: tfr.switchOn, fuel: s.fuelKg / Math.max(1, missionCapKg),
      target: activeMission ? { x: activeMission.targetX, y: activeMission.targetY } : null, chased: chasedLow(),
    });
    for (const l of lines) {
      const callsign = l.from === 'control' ? exercise.rules.control.toUpperCase() : eng.wso.profile.callsign;
      crewComms.emit({ callsign, text: l.text, spoken: l.text, priority: l.urgent ? 'urgent' : 'normal', asked: true }, now);
      sortieLog.add(s.time, l.from === 'control' ? 'THREAT' : 'NAV', `${callsign}: ${l.text}`);
    }
    if (back) eng.bringPlayerBack();
  };
  /** Once a flight, troops in a fight not far off may ask for help. It is only an offer. */
  const askForHelp = (): void => {
    if (!liveWar || helpCall || !activeMission || sim.state.data.weightOnWheels || sim.state.time < 300) return;
    if (eng.strike.bombsOnBoard().length === 0 && eng.agMissilesOnBoard().length === 0) return;
    if (eng.rwr.threats.some((t) => t.level === 'lock' || t.level === 'launch')) return;
    const spot = callForHelp(liveWar.campaign, eng.strike.ground, sim.state.pos, { x: activeMission.targetX, y: activeMission.targetY });
    if (!spot) return;
    helpCall = { x: spot.x, y: spot.y, label: `HELP: ${spot.sector}`, untilS: sim.state.time + 180 };
    const km = Math.round(Math.hypot(spot.x - sim.state.pos.x, spot.y - sim.state.pos.y) / 1000);
    hearNews([{ hour: liveWar.campaign.elapsedHours, text: `NATO troops near ${spot.sector} ask for help against ${spot.vehicles}, ${km} km from you.`, big: true, asksUs: true }]);
    hud.flash(`CALL FOR HELP: ${spot.sector}, ${km} km. Press W to steer there, or fly on`, performance.now(), 9000);
  };
  /** Every five seconds: flights that go home, the other crew's strike, a raid on the home runway. */
  const pair = activeMission?.with?.includes('pair') ? activePack.forces.strikePackage.roles.strike.callsignPrefix : null;
  const secondPair = pair && activeMission ? {
    x: activeMission.targetX, y: activeMission.targetY, callsigns: [`${pair} 3`, `${pair} 4`] as const, groundAt: groundAtFn,
    avoid: (activePack.war.range?.keepOut ?? []).map((k) => ({ x: k.at[0], y: k.at[1] })),
  } : null;
  const watchSky = (): void => {
    if (!traffic || !liveWar || sim.state.time - skyWatchedS < 5) return;
    skyWatchedS = sim.state.time;
    const { news, homeHit } = traffic.watch({ war: liveWar.campaign, timeS: sim.state.time, player: sim.state.pos, wanted: () => [], ...(secondPair ? { pair: secondPair } : {}) });
    if (homeHit) {
      news.push(liveWar.shutHome(2));
      const ref = simRunways.find((r) => r.airfieldId === homeAirfield.id);
      if (ref) ref.operational = false;
      sortLandingFields();
    }
    hearNews(news);
    askForHelp();
  };
  let targetHinted = false;
  let reconConfirmed = false;
  let rtbAnnounced = false;
  let divertPrompted = false;
  let airKills = 0;
  // The weapon camera (6 / F9 behind missile or bomb, Shift+F9 looking from behind weapon toward target), held briefly on impact.
  let damageWords: string[] = [];
  let damageWordsAt = 0;
  let weaponCam: {
    look: 'weapon' | 'los';
    kind: 'missile' | 'bomb';
    weaponId: string;
    label: string;
    holdUntil: number | null;
    at: Vector3;
    lookAt: Vector3;
  } | null = null;
  // For the check tools (`__sf2.checkCam`): a camera held at an offset from a target, in the target's own axes (forward, right, down), looking at it.
  let checkCam: { index: number; offset: Vec3 } | null = null;

  /** Cycle exterior navigation, anti-collision strobe, and nose landing lights (keyboard N or clickable cockpit switch). */
  const cycleNavLights = (now: number): void => {
    navLightMode = navLightMode === 'off' ? 'flash' : navLightMode === 'flash' ? 'steady' : 'off';
    model.setNavLights(navLightMode);
    const label = navLightMode === 'off' ? 'EXTERIOR NAV LIGHTS: OFF (Blackout)' : navLightMode === 'flash' ? 'EXTERIOR NAV LIGHTS: FLASHING + STROBE' : 'EXTERIOR NAV LIGHTS: STEADY';
    hud.flash(label, now, 2600);
  };

  /** Initiate emergency Martin-Baker ejection — pilot floats under canopy to the ground/sea and the sortie ends cleanly. */
  const triggerEjection = (now: number): void => {
    if (ejection.active) return;
    if (sim.state.crashed && !(crashSeq.hulk && !crashSeq.hulk.groundContacted)) return;
    // After a break-up the cockpit falls on with the wreck, away from where the jet was hit.
    const from = sim.state.crashed ? crashSeq.hulk : null;
    const ok = ejection.trigger(from?.pos ?? sim.state.pos, from?.vel ?? sim.state.vel, from?.baseQ ?? sim.state.q, groundAtFn, spec.id, { spec: spec.damage, state: eng.playerDamage }, Boolean(sim.state.crashed));
    if (!ok) {
      if (ejection.killed) hud.flash('NO EJECTION: THE CREW WAS KILLED BY THE HIT', now, 6500);
      return;
    }
    sound.ejectionBoom();
    padlockOn = false;
    weaponCam = null;
    autopilot.reset();
    pathHold.reset();
    gPhys = createGPhysiology();
    tfr.setSwitch(false);
    // Switch to external orbit view centered on the descending pilot under canopy
    rig.setMode('aircraft');
    rig.distance = 19;
    const aglFt = ejection.state.ejectAltAglM / 0.3048;
    sortieLog.recordEjection(sim.state.time, aglFt, ejection.navigatorLost);
    hud.flash(ejection.navigatorLost ? 'EJECTION! YOUR NAVIGATOR DID NOT GET OUT' : `EJECTION! Martin-Baker seat fired at ${Math.round(aglFt).toLocaleString('en-US')} ft AGL`, now, 6500);
  };

  const listExternalAircraft = () => findExternalAircraft(eng, wingman, crews.jumpers);
  const listExternalGround = () => findExternalGround(eng);
  const resolveDesignatedSubject = (ahead = 0) => findDesignatedSubject(eng, tmpActionPos, ahead);
  const nearestAirfieldTower = () => findNearestAirfieldTower(sim.state.pos, homeAirfield, airfields(), groundAtFn, tmpTowerPos);

  /** Attach weapon camera to the newest active missile OR dropped bomb (toggles off if already active). */
  const toggleWeaponCamera = (look: 'weapon' | 'los', now: number): void => {
    if (cockpitLocked && cockpit) {
      hud.flash('Weapon camera disabled (Cockpit Only realism)', now);
      return;
    }
    if (weaponCam) { weaponCam = null; return; }
    const activeMissiles = eng.missiles.filter((m) => !m.done);
    const activeBombs = eng.strike.bombs;
    const latestM = activeMissiles[activeMissiles.length - 1];
    const latestB = activeBombs[activeBombs.length - 1];
    if (!latestM && !latestB) {
      hud.flash('No missile or bomb currently in flight', now);
      return;
    }
    // Pick whichever weapon was released most recently (smallest flight age)
    const pickBomb = latestB && (!latestM || latestB.st.age <= latestM.st.t);
    if (pickBomb && latestB) {
      weaponCam = {
        look,
        kind: 'bomb',
        weaponId: latestB.id,
        label: latestB.weapon.name,
        holdUntil: null,
        at: new Vector3(),
        lookAt: new Vector3(),
      };
      hud.flash(`WEAPON CAM: ${latestB.weapon.name}`, now);
    } else if (latestM) {
      weaponCam = {
        look,
        kind: 'missile',
        weaponId: latestM.id,
        label: latestM.weapon.name,
        holdUntil: null,
        at: new Vector3(),
        lookAt: new Vector3(),
      };
      hud.flash(`WEAPON CAM: ${latestM.weapon.name}`, now);
    }
  };

  restart();
  if (params.get('sensors') === '1') startSensorCheck();
  let demoActive = demoWanted;
  let paused = params.get('paused') === '1' || vista !== null;
  let helpSavedPaused: boolean | null = null;

  const skip = Number(params.get('skip') ?? 0);
  for (let i = 0; i < skip / SIM_DT && !sim!.state.crashed; i++) sim!.step(demoActive ? demo.controller(sim!) : { ...neutralInput(), parkingBrake: true });
  capture();
  prevPos.copy(curPos);
  prevQ.copy(curQ);
  weather.skip(skip);

  // ---- Mouse ----
  // Drag moves the camera (in the cockpit: turns your head), the wheel zooms, a double-click resets. In the cockpit a
  // click that does not drag presses what is under the pointer: display buttons, the gear lever, the master caution.
  const canvas = renderer.domElement;
  const inCockpit = () => rig.mode === 'cockpit' && cockpit !== null;
  let dragging = false;
  let dragDist = 0;
  const pendingClicks: Array<{ x: number; y: number; clientX: number; clientY: number }> = [];
  const selectClickedTarget = (clientX: number, clientY: number, now: number): boolean => {
    if (realism.hud !== 'arcade' || realism.targeting !== 'any') return false;
    const hit = weaponHud.pickAt(clientX, clientY);
    if (!hit) return false;
    if (hit.kind === 'air') {
      eng.designatedId = hit.id;
      eng.trigger = 'air';
      hud.flash(`Target selected: ${hit.name}`, now);
    } else {
      eng.strike.designatedUid = hit.id;
      hud.flash(`Ground target selected: ${hit.name}`, now);
    }
    return true;
  };
  const cockpitTip = document.createElement('div');
  cockpitTip.style.cssText = 'position:fixed;display:none;pointer-events:none;z-index:25;padding:4px 8px;border-radius:4px;background:rgba(5,12,8,0.92);border:1px solid rgba(109,255,152,0.52);color:#8effad;font:600 11px/1.25 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:0.03em;white-space:nowrap;box-shadow:0 2px 10px rgba(0,0,0,0.45);';
  document.body.appendChild(cockpitTip);
  const hideCockpitTip = (): void => { cockpitTip.style.display = 'none'; canvas.style.cursor = ''; };
  canvas.addEventListener('pointerdown', (e) => { window.focus(); dragging = true; dragDist = 0; hideCockpitTip(); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    if (dragDist < 5) {
      if (inCockpit()) {
        const r = canvas.getBoundingClientRect();
        pendingClicks.push({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1, clientX: e.clientX, clientY: e.clientY });
      } else {
        selectClickedTarget(e.clientX, e.clientY, performance.now());
      }
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragging) {
      dragDist += Math.abs(e.movementX) + Math.abs(e.movementY);
      if (inCockpit()) cockpit!.drag(e.movementX, e.movementY);
      else rig.drag(e.movementX, e.movementY);
      return;
    }
    if (!inCockpit() || endAsked || theaterMap.visible || hud.isHelpOpen()) {
      hideCockpitTip();
      return;
    }
    const r = canvas.getBoundingClientRect();
    const det = cockpit!.hoverDetail(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    if (det) {
      canvas.style.cursor = 'pointer';
      let tip = det.label;
      if (!det.isOsb) {
        const bNow = bomberStatus(tfr, eng);
        let stateTag = '';
        if (det.controlId === 'tfr_master') stateTag = bNow.tfr.switchOn ? 'ON' : 'OFF';
        else if (det.controlId === 'tfr_clearance') stateTag = `${bNow.tfr.clearanceFt} FT`;
        else if (det.controlId === 'tfr_ride') stateTag = bNow.tfr.ride.toUpperCase();
        else if (det.controlId === 'master_arm') stateTag = bNow.armed ? 'ARMED' : 'SAFE';
        else if (det.controlId === 'bay_doors') stateTag = bNow.bayCommand.toUpperCase();
        else if (det.controlId === 'fuze') stateTag = bNow.fuze.toUpperCase();
        else if (det.controlId === 'nav_lights') stateTag = navLightMode.toUpperCase();
        else if (det.controlId === 'gear_lever') stateTag = keys.gearDown ? 'DOWN' : 'UP';
        else if (det.controlId === 'flap_lever') stateTag = spec.aero.flaps[keys.flapSetting]?.name ?? `${keys.flapSetting}`;
        else if (det.controlId === 'hud_flir') stateTag = hudFlirOn ? 'ON' : 'OFF';
        else if (det.controlId === 'cockpit_nvis') stateTag = cockpitNvis ? 'NVIS' : 'DAY';
        const actName = det.action === 'gear'
          ? 'gearToggle'
          : det.action?.startsWith('do:')
            ? det.action.slice(3)
            : null;
        const keyHint = actName ? sf2Keymap.labelFor(actName).split(' / ')[0] : '';
        if (stateTag) tip += ` · ${stateTag}`;
        if (keyHint && !keyHint.startsWith('(')) tip += ` [${keyHint}]`;
      }
      cockpitTip.textContent = tip;
      cockpitTip.style.left = `${Math.min(window.innerWidth - 260, e.clientX + 14)}px`;
      cockpitTip.style.top = `${Math.max(10, e.clientY - 26)}px`;
      cockpitTip.style.display = 'block';
    } else {
      hideCockpitTip();
    }
  });
  canvas.addEventListener('pointerleave', hideCockpitTip);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (inCockpit()) cockpit!.zoom(e.deltaY); else rig.zoom(e.deltaY); }, { passive: false });
  canvas.addEventListener('dblclick', () => { if (inCockpit()) cockpit!.reset(); else rig.resetOffsets(); });
  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight);
    post?.resize();
    weaponHud.resize();
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    sunShadow.updateFrustums();
    cockpit?.setAspect(window.innerWidth / window.innerHeight);
  });
  let cockpitHinted = false;
  const enterCockpit = (preset: CockpitPreset, now: number) => {
    if (!cockpit) {
      hud.flash('This aircraft has no cockpit yet', now);
      return;
    }
    cockpit.setPreset(preset);
    rig.setMode('cockpit');
    if (!cockpitHinted) {
      cockpitHinted = true;
      hud.flash('Cockpit: drag the mouse to look around, wheel to zoom, double-click to reset. Click display buttons to change pages.', now, 6000);
    }
  };

  // ---- The bomber's switches (W1) & Phase B Avionics/WSO ----
  const theaterMap = new TheaterMap(document.body);
  theaterMap.setPack(activePack.id, loadedWorld?.mapVectors ?? null);
  const crewComms = new CrewComms(eng.wso.profile, sound, params.get('sound') !== '0', document.body);
  flightAudio = createFlightAudioController({ sound, cockpitFx, crewComms }, !airPlace);
  const kneeboard = new Kneeboard(document.body);
  crewComms.getSimTimeS = () => sim.state.time;
  crewComms.onLogEntry = (entry) => kneeboard.pushComms(entry);
  hud.onFeedLog = (kind, text) => kneeboard.pushHudEvent(sim.state.time, kind, text);
  hud.onKneeboardToggle = () => {
    sound.switchClick('osb');
    kneeboard.toggle();
  };
  kneeboard.onVisibilityChange = (open) => {
    hud.setKneeboardOpen(open);
  };
  const runWsoOrder = (order: WsoOrder, now: number): void => {
    const agId = eng.selectedAgMissile ?? eng.strike.selectedId;
    const agClass = agId ? eng.stores.find((s) => s.weapon.id === agId)?.weapon.class ?? null : null;
    eng.wso.executeOrder(order, {
      stores: eng.stores,
      ground: eng.strike.ground,
      radar: eng.radar,
      rwr: eng.rwr,
      designateGround: (uid) => { eng.strike.designatedUid = uid; },
      hostPos: sim.state.pos,
      designatedUid: eng.strike.designatedUid,
      selectedAgWeaponClass: agClass,
      setBayDoor: (cmd) => { eng.strike.bayCommand = cmd; },
    });
    if (eng.radar.mode === 'STT' && eng.radar.lockedId) eng.designatedId = eng.radar.lockedId;
    for (const c of eng.wso.drainCallouts()) crewComms.emit({ ...c, asked: true }, now);
  };
  const runWingmanOrder = (order: WingmanOrder, now: number): void => {
    if (!wingman) {
      hud.flash('AI Wingman is active on Operation Northern Watch Campaign sorties', now, 3500);
      return;
    }
    const msg = wingman.issueOrder(order, eng, Boolean(activeCampaign?.hostilitiesOpen));
    for (const c of wingman.drainCallouts()) crewComms.emit({ ...c, asked: true }, now);
    hud.flash(msg, now, 4500);
  };
  const computeActiveNatoGci = () => {
    const spawnedRadomes = eng.strike.ground.filter((g) => g.type.faction === 'nato' && g.type.id === 'nato-radome');
    if (!activePack.isIceland) {
      const mPerLat = 111_132;
      const mPerLon = 111_320 * Math.cos((activePack.originLat * Math.PI) / 180);
      const out: Array<{ id: string; name: string; pos: Vec3; maxRangeM: number }> = [];
      for (const site of activePack.gciSites.slice(0, 2)) {
        const sx = (site.lon - activePack.originLon) * mPerLon;
        const sy = (site.lat - activePack.originLat) * mPerLat;
        const match = spawnedRadomes.find((g) => Math.hypot(g.pos.x - sx, g.pos.y - sy) < 35_000);
        if (match && (match.destroyed || match.burning)) continue;
        out.push({
          id: site.label,
          name: `${site.label} IADS Radar`,
          pos: match ? { x: match.pos.x, y: match.pos.y, z: match.pos.z + 24 } : { x: sx, y: sy, z: Math.max(20, groundAtFn(sx, sy)) + 24 },
          maxRangeM: 320_000,
        });
      }
      return out;
    }
    const h1Spawned = spawnedRadomes.find((g) => !g.uid.includes('h3') && g.pos.x <= 180_000);
    const h3Spawned = spawnedRadomes.find((g) => g.uid.includes('h3') || g.pos.x > 180_000);
    const h1Base = ICELAND_GCI_SITES[0]!;
    const h3Base = ICELAND_GCI_SITES[1]!;
    const out: Array<{ id: string; name: string; pos: Vec3; maxRangeM: number }> = [];
    if (!h1Spawned) {
      out.push(h1Base);
    } else if (!h1Spawned.destroyed && !h1Spawned.burning) {
      out.push({ id: 'H-1', name: h1Spawned.type.name, pos: { x: h1Spawned.pos.x, y: h1Spawned.pos.y, z: h1Spawned.pos.z + Math.max(24, h1Spawned.type.sizeM[2]) }, maxRangeM: 389_000 });
    }
    const stokksnesHeldBySoviet = Boolean(warNow()?.airfields.some((a) => a.id === 'BIHN' && a.owner === 'soviet'));
    if (h3Spawned) {
      if (!h3Spawned.destroyed && !h3Spawned.burning && !stokksnesHeldBySoviet) {
        out.push({ id: 'H-3', name: h3Spawned.type.name, pos: { x: h3Spawned.pos.x, y: h3Spawned.pos.y, z: h3Spawned.pos.z + Math.max(24, h3Spawned.type.sizeM[2]) }, maxRangeM: 389_000 });
      }
    } else if (!stokksnesHeldBySoviet) {
      out.push(h3Base);
    }
    return out;
  };
  const buildAwacsInput = (dtS: number): AwacsStepInput => {
    const activeGciSites = computeActiveNatoGci();
    const jammers = eng.targets
      .filter((t) => t.team === 'red' && !t.down && !t.fall && !(t.damage?.destroyed ?? false) && ((t.data.airframe ?? aircraftLibrary().get(t.data.id))?.avionics?.standoffJammerDb ?? 0) > 0)
      .map((t) => ({ id: t.id, pos: t.entity.pos, powerDb: (t.data.airframe ?? aircraftLibrary().get(t.data.id))?.avionics?.standoffJammerDb ?? 7 }));
    return {
      timeS: sim.state.time,
      dt: dtS,
      playerCallsign: spec.role?.defaultCallsign ?? 'Vulcan 1',
      playerPos: sim.state.pos,
      playerVel: sim.state.vel,
      playerWeightOnWheels: sim.state.data.weightOnWheels,
      designatedAirId: eng.designatedId,
      radarLockedId: eng.radar.lockedId,
      contacts: eng.targets.map((t) => ({
        id: t.id,
        name: t.data.name,
        aircraftId: t.data.id,
        team: t.team,
        pos: t.entity.pos,
        vel: t.entity.vel,
        alive: !t.down && !t.fall && !t.calledDead && !(t.damage?.destroyed ?? false),
        isFighter: Boolean(t.fighterAi),
        // Only flag radar-equipped Soviet fighters running Lazur EMCON (never radar-less Yak-38M Forgers!)
        radarSilent: Boolean(t.fighterAi && t.fighterAi.spec.radar && !t.fighterAi.radarEmitting),
        q: t.entity.q,
        signatures: t.entity.signatures,
        gearDown: t.entity.gearDown,
        bayOpen: t.entity.bayOpen,
        storesRcsM2: t.entity.storesRcsM2,
        storesRcs: t.entity.storesRcs,
        mach: t.entity.mach,
        rcsM2: 5.5,
      })),
      los: losTerrain,
      hostilitiesOpen: activeCampaign ? activeCampaign.hostilitiesOpen : true,
      homeAirfield: {
        id: homeAirfield.id,
        name: homeAirfield.name,
        x: homeAirfield.x,
        y: homeAirfield.y,
        runwayId: runwayInUse(),
      },
      weatherLabel: weather.info().label,
      activeGciSites,
      jammers,
    };
  };
  const runAwacsRequest = (req: AwacsRequest, now: number): void => {
    awacs.handleRequest(req, buildAwacsInput(0));
    for (const c of awacs.drainCallouts()) crewComms.emit({ ...c, asked: true }, now);
  };
  crewComms.radioSilent = () => radioSilence.on;
  const stepRadioSilence = (now: number): void => {
    const s = sim.state;
    const ev = radioSilence.step({
      timeS: s.time,
      underWay: !s.data.weightOnWheels || s.data.groundSpeed > 8,
      done: navigatorSteer?.kind === 'home' || navigatorSteer?.done === true,
      weaponsLeft: eng.strike.bombsOnBoard().length + eng.agMissilesOnBoard().length,
      threat: eng.wso.underThreat || systems.inMissileReach,
      targetM: activeMission ? Math.hypot(activeMission.targetX - s.pos.x, activeMission.targetY - s.pos.y) : Infinity,
      homeM: Math.hypot(homeAirfield.x - s.pos.x, homeAirfield.y - s.pos.y),
    });
    if (!ev || s.crashed) return;
    const say = (callsign: string, text: string): void => crewComms.emit({ callsign, text, spoken: callsign === 'WSO' ? text : `${callsign}, ${text}`, priority: 'normal', asked: true }, now);
    if (ev === 'begin') say('WSO', s.data.weightOnWheels ? "Green light from the tower. Radio silent until we're off target." : "Radio silent until we're off target.");
    else if (ev === 'open') say('WSO', "We're clear. Radio's back on.");
    else if (wingman?.state.alive && wingman.state.active && !wingman.state.landed) {
      const w = wingman.state;
      const nm = Math.round(Math.hypot(w.pos.x - s.pos.x, w.pos.y - s.pos.y) / 1852);
      say(w.callsign, `Off target${nm > 3 ? `, ${nm} miles from you` : ', with you'}${w.condition === 'damaged' ? ". I'm hit" : ''}.`);
    }
  };
  const wsoMenu = new WsoMenu(eng.wso.profile, () => ({
    radarMode: eng.radar.mode,
    wingman: wingman ? { callsign: wingman.state.callsign, order: wingman.state.order } : null,
    controller: awacs.activeController,
    judy: awacs.judy,
    silence: radioSilence.on,
    voiceMode: crewComms.voiceMode,
  }), {
    wso: (order) => runWsoOrder(order, performance.now()),
    sayLeg: () => systems.askLeg(),
    wingman: (order) => runWingmanOrder(order, performance.now()),
    awacs: (req) => runAwacsRequest(req, performance.now()),
    tower: (what) => radioChatter.askTower(what),
    toggleSilence: () => { radioSilence.toggle(); },
    cycleVoices: () => { crewComms.cycleVoiceMode(); },
  });
  window.addEventListener('keydown', (e) => {
    // Shift+Escape is the ejection handle, menu or not.
    if (wsoMenu.visible && !(e.code === 'Escape' && e.shiftKey) && wsoMenu.handleKey(e.code)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }
    if (theaterMap.visible && e.code === 'Escape') {
      theaterMap.hide();
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);

  /** Cruising speed over a leg that is skipped with Shift+N. */
  const SKIP_LEG_MS = 225;
  const bomberEvent = (ev: KeyEvent | string, now: number): boolean => dispatchBomberCommand(ev, now, {
    eng,
    tfr,
    autopilot,
    spec,
    world,
    weapons,
    loadoutId: mission.loadout,
    customStores,
    missionCapKg,
    realism,
    allowAssist,
    activeMission,
    homeAirfield: { id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y },
    friendlyLandingFields,
    groundAt: groundAtFn,
    getSim: () => sim,
    setSim: (next) => {
      // The skipped leg takes as long as it would have taken to fly, and the war uses the time too.
      const skippedS = Math.hypot(next.state.pos.x - sim.state.pos.x, next.state.pos.y - sim.state.pos.y) / SKIP_LEG_MS;
      next.state.time = sim.state.time + skippedS;
      for (let t = 0; t < skippedS; t += 1) groundWar.step(1, eng.strike.ground, next.state.pos, groundAtFn);
      sim = next;
    },
    getDemoActive: () => demoActive,
    setDemoActive: (v) => { demoActive = v; },
    getReconConfirmed: () => reconConfirmed,
    getWingman: () => wingman,
    adoptControls: (inp) => keys.adopt(inp),
    markAirborne: () => { landingTracker.hasBeenAirborne = true; },
    captureAndSnapPose: () => {
      capture();
      prevPos.copy(curPos);
      prevQ.copy(curQ);
    },
    preloadWorldAt: (x, y) => { if (loadedWorld) void loadedWorld.streamer.preload(x, y); },
    loadGroundAt: async (x, y) => {
      if (!loadedWorld) return true;
      const { streamer, heights } = loadedWorld;
      const g = heights.grid;
      const known = (): boolean => !g.land.has(g.key(g.tileX(x), g.tileY(y))) || heights.fineAt(x, y) !== null;
      // Asked for again now and then: the streamer drops tiles far from the jet as it goes.
      for (let tries = 0; tries < 20; tries++) {
        await streamer.preload(x, y, 14_000, 0, 0, 0);
        if (known()) return true;
        await new Promise((done) => { setTimeout(done, 100); });
      }
      return false;
    },
    toggleRadioMenu: () => wsoMenu.toggle(),
    toggleTheaterMap: () => theaterMap.toggle(),
    runWsoOrder,
    onExtinguishFire: (ok) => { if (ok) sound.halonHiss(); else sound.switchClick(false); },
    flash: (text, t, dur) => hud.flash(text, t, dur),
  });

  const cameraBar = new CameraHudBar((action: CameraBarAction) => {
    handleCameraBarAction(action, {
      nowMs: performance.now(),
      cockpitLocked,
      hasCockpit: Boolean(cockpit),
      rig,
      hud,
      clearWeaponCam: () => { weaponCam = null; },
      clearPadlock: () => { padlockOn = false; },
      enterCockpit,
      toggleWeaponCamera,
      nearestAirfieldTower,
      resolveDesignatedSubject,
      listExternalAircraft,
      listExternalGround,
      setActionEnlarged: (v) => { actionEnlarged = v; },
      getExtAircraftIndex: () => extAircraftIndex,
      setExtAircraftIndex: (v) => { extAircraftIndex = v; },
      getExtGroundIndex: () => extGroundIndex,
      setExtGroundIndex: (v) => { extGroundIndex = v; },
    });
  });

  // Build C0: frame times always (cheap); GPU time per pass and the overlay only with `?perf=1`.
  const perfFrames = new FrameTimes(240);
  const perfCpu = new FrameTimes(240);
  const perfGpu = perfOn ? new SectionTimes(0.1) : null;
  const gpuTimer = perfGpu ? GpuTimer.attach(renderer, (totals) => perfGpu.addFrame(totals)) : null;
  const gpuNote = perfOn ? GpuTimer.unavailableReason(renderer) : 'starts from the next flight';
  let perfOverlay = perfOn && params.get('hud') !== '0' ? new PerfOverlay(document.body) : null;
  const setPerfOverlay = (on: boolean): void => {
    try { localStorage.setItem(PERF_KEY, on ? '1' : '0'); } catch { /* private mode */ }
    if (on && !perfOverlay) perfOverlay = new PerfOverlay(document.body);
    if (!on && perfOverlay) { perfOverlay.dispose(); perfOverlay = null; }
  };
  // ---- Live Graphics Settings (mounted inside the H menu Settings tab) ----
  const { panel: liveGfxPanel, applyLiveGraphics } = createLiveGraphicsController({
    initialTier: mission.graphics,
    initialOverrides: mission.graphicsOverrides,
    renderer,
    scene,
    camera,
    post,
    weather,
    sunShadow,
    worldBuildings,
    worldTerrain,
    horizonShadow,
    getGrassCarpet: () => grassCarpet,
    createGrassCarpet: (tier) => {
      if (params.get('foliage') === '0' || activeClimate.grassCoverScale <= 0.01) return null;
      grassCarpet = new GrassCarpet(loadedWorld, world, worldTerrain?.landFields ?? null, airfieldMask, tier);
      scene.add(grassCarpet.group);
      return grassCarpet;
    },
    airOff,
    canUpscale,
    motionBlurForTier: (t) => motionBlurForTier(t),
    setVapourTier: (t) => wingVapour?.setTier(t),
    setFlamesTier: (t) => flames?.setTier(t),
    setAirOn: (on) => { airOn = on; },
    setActiveMotionBlur: (blur) => { activeMotionBlur = blur; },
    getPerfOverlay: () => perfOverlay !== null,
    setPerfOverlay,
    hasGpuTimer: gpuTimer !== null,
    getPlayerPos: () => ({ x: sim.state.pos.x, y: sim.state.pos.y }),
  });
  hud.setSettingsPanel(liveGfxPanel.element);
  let helpCloseAsked = false;
  hud.onHelpClose = () => { helpCloseAsked = true; };
  const joystickPanel = createJoystickPanel(gamepad, saveJoystickSettings);
  hud.setJoystickPanel(joystickPanel.element);
  // ---- The flying lesson: only in the peacetime recon flight that opens a campaign, in the TSR-2 (its cockpit and its keys are what it teaches) ----
  const tutorialHere = activeMission?.kind === 'RECON' && activeCampaign !== null && !activeCampaign.hostilitiesOpen && !quickCombat && spec.id === 'tsr2';
  const tutorial = new FlightTutorial();
  let tutorialOn = tutorialHere && params.get('tutorial') !== '0' && (params.get('tutorial') === '1' || tutorialWanted());
  let tutorialReadAt = 0;
  tutorialRestart = () => tutorial.reset();
  const showTutorialOff = (): void => { tutorialStrip?.render(null, null); cockpit?.marker.point(null); };
  const setTutorial = (on: boolean): void => {
    tutorialOn = on;
    setTutorialWanted(on);
    if (!on) showTutorialOff();
  };
  const tutorialSwitch = tutorialHere ? createTutorialSwitch(() => tutorialOn, setTutorial) : null;
  if (tutorialSwitch) hud.setTutorialSwitch(tutorialSwitch);
  const tutorialStrip = tutorialHere ? new TutorialStrip(document.body, (action) => sf2Keymap.labelFor(action).split(' / ')[0]!, {
    skip: () => tutorial.skipStep(),
    off: () => {
      setTutorial(false);
      const box = tutorialSwitch?.querySelector('input');
      if (box) box.checked = false;
      hud.flash(`Lesson off. ${sf2Keymap.labelFor('help')} brings it back.`, performance.now(), 4000);
    },
  }) : null;
  const stepTutorial = (now: number): void => {
    if (!tutorialStrip || !tutorialOn || now < tutorialReadAt) return;
    tutorialReadAt = now + 150;
    const s = sim.state;
    if (demoActive || endAsked || s.crashed || ejection.active) { showTutorialOff(); return; }
    const ship = findPrimaryObjectiveTarget(activeMission!, eng.strike.ground, intel.hidden)?.pos ?? { x: activeMission!.targetX, y: activeMission!.targetY };
    const shown = tutorial.update({
      timeS: s.time,
      inCockpit: inCockpit(),
      onGround: s.data.weightOnWheels,
      aglM: s.data.altitudeAgl,
      altitudeM: s.data.altitudeMsl,
      kias: s.data.cas / KT_MS,
      throttle: s.lastInput.throttle,
      reheat: s.engines.some((e) => e.reheat > 0.05),
      gearDown: s.lastInput.gearDown,
      flap: s.lastInput.flapSetting,
      flapMax: maxFlap,
      autopilot: autopilot.mode === 'cruise',
      terrainFollowing: tfr.mode === 'on',
      steering: systems.steering.mode,
      mapOpen: theaterMap.visible,
      targetM: Math.hypot(ship.x - s.pos.x, ship.y - s.pos.y),
      photographed: reconConfirmed,
      homeM: Math.hypot(homeAirfield.x - s.pos.x, homeAirfield.y - s.pos.y),
      chuteOut: systems.systems.chute === 'open',
    });
    // Down and home: that was the whole lesson, so the next war starts without it.
    if (s.data.weightOnWheels && reconConfirmed) setTutorialWanted(false);
    cockpit?.marker.point(shown?.control ?? null);
    tutorialStrip.render(shown, cockpit && inCockpit() ? cockpit.marker.lookTowards(cockpit.camera) : null);
    const say = tutorial.takeSpoken();
    if (say) crewComms.speakOnly(eng.wso.profile.callsign, say, now);
  };

  // ---- Main loop ----
  let endAsked = false;
  /** Resolve sortie telemetry + campaign results, show the Detailed Debrief & Timeline modal, and return or fly again. */
  const finishSortie = async (
    endReason: SortieEndReason = 'manual',
    landedAtOverride?: string | null,
    evacuationCompleted = false,
    capturedAtAirfield: string | null = null,
  ): Promise<void> => {
    sampleTacview(true);
    // The replay shows what was seen or known, and what the flight itself destroyed.
    const ownKills = new Set(eng.strike.ground.filter((g) => g.destroyed && g.killedBy !== 'allied' && g.killedBy !== 'soviet' && (!g.bridge || g.killedBy)).map((g) => g.uid));
    const tape = tacview.finalize(sim.state.time, (uid) => intel.shows(uid) || ownKills.has(uid));
    sortieLog.recordHitsTaken(eng.playerBlows.map((b) => `${formatMissionTime(b.time)} — ${describeBlow(b)}`));
    const stats = sortieLog.finalize(sim.state.time, sim.state.fuelKg, endReason, reconConfirmed || evacuationCompleted);
    let single: Pick<NonNullable<CampaignState['lastDebrief']>, 'outcome' | 'result' | 'wingman'> | null = null;
    let campaignBundle: { debrief: NonNullable<CampaignState['lastDebrief']>; nextState: CampaignState; aircraftId?: string } | null = null;
    // Only a campaign sortie is saved. The combat quick start is worked out the same way for its result, then forgotten; free flight has none.
    if (activeCampaign && activeMission) {
      const wingTarget = eng.targets.find((t) => t.id === WINGMAN);
      const wingMortallyHit = Boolean(wingTarget && (wingTarget.down || wingTarget.fall || wingTarget.limp || wingTarget.damage?.destroyed || wingTarget.damage?.crippled));
      const report = collectCampaignSortieReport({
        mission: activeMission,
        simState: sim.state,
        endReason,
        landedAtOverride,
        capturedAtAirfield,
        evacuationCompleted,
        reconConfirmed,
        airKillsCount: airKills,
        groundTargets: eng.strike.ground,
        airTargets: eng.targets,
        initialStores: storesFx.stores,
        remainingStores: eng.stores,
        friendlyLandingFields,
        playerDamage: eng.playerDamage,
        wingmanKills: stats.wingmanKills,
        wingmanGroundKills: stats.wingmanGroundKills,
        wingmanAlive: wingman ? wingman.state.alive : undefined,
        wingmanExpended: wingman?.expendedStores(wingMortallyHit),
        sortieDurationS: sim.state.time,
        disembarkedCargoUids: groundWar?.disembarkedUids,
        routes: roadRoutes,
        sandboxUnlimited: Boolean(sandboxUnlimited),
        sightings: intel.sightings(),
        ...(exercise ? { exercise: { deaths: exercise.deaths.map((d) => ({ by: d.by, back: d.backAtS !== null })), trespassed: exercise.trespassed } } : {}),
        ...(firstBombLateS !== null ? { firstBombLateS } : {}),
      });
      // Ended in the air: the crew still has to fly home.
      if (!sim.state.data.weightOnWheels && !sim.state.crashed && endReason === 'manual') {
        sim.state.time += Math.hypot(sim.state.pos.x - homeAirfield.x, sim.state.pos.y - homeAirfield.y) / SKIP_LEG_MS;
      }
      stepLiveWar();
      report.sortieDurationS = sim.state.time;
      report.scars = collectScars({
        ground: eng.strike.ground, craters: eng.strike.craters, aircraft: eng.targets,
        playerCrash: sim.state.crashed ? sim.state.pos : null, groundAt: groundAtFn, fieldAt: pavedField,
      });
      const nextState = liveWar ? landSortie(activeCampaign, liveWar.campaign, report) : resolveCampaignTurn(activeCampaign, report);
      if (quickCombat) {
        single = nextState.lastDebrief;
      } else {
        saveCampaign(nextState);
        const autoSnap = recordTurnAutosave(nextState, spec.id);
        if (getConnectedSaveDir()) {
          try { await writeDiskSave(autoSnap); } catch { /* ignore folder permission expiry */ }
        }
      }
      if (nextState.lastDebrief && !quickCombat) {
        campaignBundle = { debrief: nextState.lastDebrief, nextState, aircraftId: spec.id };
      }
    }
    const res = await showDetailedDebriefModal({
      stats, tape, single, campaign: campaignBundle,
      map: {
        hits: eng.strike.ground.filter((g) => ownKills.has(g.uid)).map((g) => ({ x: g.pos.x, y: g.pos.y })),
        target: activeMission && activeMission.kind !== 'EVACUATION' ? { x: activeMission.targetX, y: activeMission.targetY, name: activeMission.targetName } : null,
        packId: activePack.id, homeId: homeAirfield.id, groundAt: loadedWorld ? groundAtFn : undefined, mapVectors: loadedWorld?.mapVectors ?? null,
      },
    });
    const sequel = res === 'deploy-next' ? sequelOf(activePack.id) : null;
    if (sequel && activeCampaign) {
      const next = newCampaignForPack(sequel.id, {
        difficulty: activeCampaign.difficulty,
        tempo: activeCampaign.campaignTempo,
        prevCampaign: campaignBundle?.nextState ?? activeCampaign,
      });
      saveCampaign(next);
      const baseAddr = addressWithoutChoices();
      location.assign(baseAddr + (baseAddr.includes('?') ? '&' : '?') + `pack=${sequel.id}`);
      return;
    }
    if (res === 'fly-again' && (!activeCampaign || quickCombat)) {
      lastFogBgUpdateS = -10;
      lastIntelLookS = -10;
      restart();
      theaterMap.resetFog();
      crewComms.clear();
      kneeboard.clearLogs();
      endAsked = false;
      paused = false;
      return;
    }
    const baseAddr = addressWithoutChoices();
    location.assign(
      activePackId !== DEFAULT_PACK_ID
        ? `${baseAddr}${baseAddr.includes('?') ? '&' : '?'}pack=${activePackId}`
        : baseAddr,
    );
  };

  let last = performance.now();
  let lastFogBgUpdateS = -10;
  let lastIntelLookS = -10;
  let lastSiteHeightsS = -100;
  const mapActiveGciIds = new Set<string>();
  const mapIadsAirIds = new Set<string>();
  // Which strips the flight map paints blue. The combat quick start says "the West is NATO's", so every western strip counts,
  // not only the few the campaign keeps track of.
  const friendlyAirfieldIdSet = quickCombat
    ? new Set<string>(airfields().filter((a) => a.x < QUICK_COMBAT_FRONT_X_M && !hostileLandingFields.some((h) => h.id === a.id)).map((a) => a.id))
    : activeCampaign
      ? new Set<string>(friendlyLandingFields.map((f) => f.id))
      : undefined;
  let fps = 60;
  let manual: ControlInput = keys.read(0, maxFlap);
  // Time the scenery code itself spends each frame (JavaScript only, so it means the same on any computer, unlike frame rate).
  let worldMs = 0;
  let worldMsWorst = 0;
  let frames = 0;
  let lastFrameNow = -1;
  const perfSnapshot = () => ({
    fps: perfFrames.mean() > 0 ? +(1000 / perfFrames.mean()).toFixed(1) : 0,
    frameMs: +perfFrames.mean().toFixed(2),
    frameMsP95: +perfFrames.percentile(95).toFixed(2),
    frameMsWorst: +perfFrames.worst().toFixed(2),
    jsMs: +perfCpu.mean().toFixed(2),
    gpuMs: perfGpu && perfGpu.framesMeasured > 0 ? +perfGpu.totalMs().toFixed(3) : null,
    gpu: perfGpu ? perfGpu.snapshot().map((r) => ({ section: r.section, ms: +r.ms.toFixed(3), budgetMs: r.budgetMs, state: r.state })) : [],
    gpuNote: gpuTimer ? null : gpuNote,
    gpuFramesDropped: gpuTimer?.dropped ?? 0,
    gpuTimer: gpuTimer ? { passes: gpuTimer.passesSeen, framesRead: gpuTimer.framesRead, error: gpuTimer.lastError } : null,
    drawW: renderer.domElement.width,
    drawH: renderer.domElement.height,
    tier: gfxInitialProfile.tier,
  });
  if (pipes) (window as unknown as { __pipes: unknown }).__pipes = pipes;
  const api = installDebugBridge({
    wingVapour,
    flames,
    enginesHeard: () => sound.enginesHeard,
    blast: (x, y, z, radiusM, water, onGround) => combatView.triggerCrashBlast({ x, y, z }, performance.now() / 1000, radiusM, water, onGround),
    buildId: __BUILD_ID__,
    vista,
    airfx,
    airfxLevel,
    wheelFx,
    trails,
    weather,
    steamPlumes,
    getTodHour: () => todHour,
    post,
    getFrames: () => frames,
    getSim: () => sim,
    scene,
    camera,
    renderer,
    mission,
    loadout: loadout ? { id: loadout.id, name: loadout.name } : null,
    storesFx,
    getEng: () => eng,
    getModelRoot: () => model.root,
    tfr,
    getManual: () => manual,
    setManual: (next) => { manual = next; },
    stepWorld: () => stepWorld(),
    getLiveWar: () => liveWar,
    getTraffic: () => traffic,
    getRamp: () => ramp,
    getSortieLog: () => sortieLog,
    roadRoutes,
    smokeWind,
    applyLiveGraphics: (tier) => applyLiveGraphics(tier),
    groundAt: groundAtFn,
    scarView,
    setCheckCam: (c) => { checkCam = c; },
    getWeaponCam: () => weaponCam,
    setWeaponCam: (w) => { weaponCam = w; },
    getWreck: () => crashSeq.hulk,
    getBattle: () => battle,
    startSensorCheck,
    stopSensorCheck,
    horizonShadow,
    worldTerrain,
    rig,
    getEnvDraws: () => envState.draws,
    hitsEnds,
    cockpit,
    systems,
    ocean,
    perfSnapshot,
    perfReset: () => { perfFrames.clear(); perfCpu.clear(); },
    getWorldMs: () => worldMs,
    getWorldMsWorst: () => worldMsWorst,
    worldBuildings,
    worldRoads,
    roadside,
    roadMap,
    crews: () => [...ejection.crew, ...crews.jumpers],
    worldTrees,
    sceneryLevel: scenery.level,
    groundHaze,
    loadedWorld,
  });

  const stepWorld = (): void => {
    stepSimulationTick({
      sim,
      spec,
      eng,
      tfr,
      autopilot,
      pathHold,
      groundWar,
      navalGuns,
      wingman,
      packageDirector,
      awacs,
      ejection,
      crews,
      battle,
      sortieLog,
      tacview,
      transport,
      manual,
      demoActive,
      demoController: (s) => demo.controller(s),
      autopilotTarget: () => systems.autopilotTarget(),
      hostilitiesOpen: warNow()?.hostilitiesOpen ?? true,
      initialStores: storesFx.stores,
      groundAt: groundAtFn,
      rainRate: () => lastRainRate,
      buildAwacsInput,
      state: tickState,
      onBeforeStep: () => {
        prevPos.copy(curPos);
        prevQ.copy(curQ);
        combatView.rememberAttitudes(eng);
        systems.step(SIM_DT);
        gPhys = stepGPhysiology(gPhys, sim.state.data.weightOnWheels ? 1 : sim.state.data.nz, SIM_DT);
        const p = sim.state.pos;
        const wxSample = weather.system.sampleAt(p.x, p.y, p.z, sim.state.time);
        lastRainRate = wxSample.rainRate;
        const surfaceElevM = Math.max(0, groundAtFn(p.x, p.y));
        const surfaceTempC = airTemperatureC(surfaceElevM, weather.system.seaLevelTempAt(p.x, p.y));
        const wxMeta = weather.info();
        sim.setEnvironmentWeather({
          temperatureC: wxSample.temperatureC,
          liquidWaterGPerM3: wxSample.liquidWaterGPerM3,
          rainRate: wxSample.rainRate,
          surfaceTempC,
          surfaceWetness: Math.max(wxMeta.rain, wxMeta.overcast * 0.35),
        });
        const airborne = !sim.state.data.weightOnWheels;
        for (const ev of stormHazards.step(SIM_DT, wxSample, sim.state.data.tas, airborne)) {
          const parts = eng.playerSpec?.parts ?? [];
          if (ev.kind === 'strike') {
            crtHitFlicker = 1;
            sound.thunder(60, 1);
            hud.flash('LIGHTNING STRIKE: instruments upset, stand by', performance.now(), 3500);
            const part = parts[Math.floor(sim.state.time * 7) % Math.max(parts.length, 1)];
            if (part && ev.points > 0) eng.hitPlayer(part.id, ev.points, 'lightning');
          } else {
            // Hail meets the parts that face forward.
            const front = parts.reduce<(typeof parts)[number] | null>((best, p) => (!best || Math.max(p.box[0][0], p.box[1][0]) > Math.max(best.box[0][0], best.box[1][0]) ? p : best), null);
            crtHitFlicker = Math.max(crtHitFlicker, 0.35);
            hud.flash('HAIL: slow down and turn away', performance.now(), 2600);
            if (front) eng.hitPlayer(front.id, ev.points, 'hail', { skipAutoMark: true });
          }
        }
        // A word of warning in the rough air near a storm, before it gets worse.
        if (airborne && wxSample.convectiveIntensity > 0.25 && sim.state.time - stormWarnedAt > 90) {
          stormWarnedAt = sim.state.time;
          hud.flash('STORM: severe turbulence, ice and hail inside. Go round it, 20 miles is safe', performance.now(), 4500);
        }
      },
      onCapturePose: capture,
      onStoresVisualChange: (door) => {
        model.showStores((st) => eng.stores.some((c) => c.station.posM === st.mountM));
        model.setBayDoor(door);
      },
      sampleTacview,
      flashHud: (text, nowMs, dur) => hud.flash(text, nowMs, dur),
    });
  };
  /** Seconds since the player's empty jet crashed: its clock stands still then, the parachutes do not. */
  let crewsAloneS = 0;
  const stepRunner = createFixedStepRunner({
    onStep: stepWorld,
    onEjectionStep: () => {
      crewsAloneS += SIM_DT;
      ejection.step(SIM_DT, groundAtFn, eng.b.env.windAt, sim.state.time + crewsAloneS);
      crews.stepAlone(SIM_DT, sim.state.time + crewsAloneS, groundAtFn, eng.b.env.windAt);
    },
  });

  const frame = (now: number): void => {
    frames++;
    const perfT0 = performance.now();
    if (lastFrameNow >= 0) perfFrames.push(now - lastFrameNow);
    lastFrameNow = now;
    gpuSection('scenery-compute');
    renderer.info.reset();
    if (frames === 2 && showScreen) {
      if (activeMission) {
        const distNm = Math.round(Math.hypot(activeMission.targetX - sim.state.pos.x, activeMission.targetY - sim.state.pos.y) / 1852);
        const brg = Math.round(((Math.atan2(activeMission.targetX - sim.state.pos.x, activeMission.targetY - sim.state.pos.y) * 180) / Math.PI + 360) % 360);
        const brgStr = String(brg).padStart(3, '0');
        const rTag = describeRealism(realism);
        if (mission.start === 'ip') {
          hud.flash(`${lowStart && allowAssist ? `Terrain following ON at ${LOW_ARRIVAL_FT} ft · ` : ''}${activeMission.kind}: ${activeMission.title} · Target ${distNm} NM brg ${brgStr}° · ${rTag}`, now, 8000);
        } else {
          hud.flash(`${activeMission.kind}: ${activeMission.title} · Target ${distNm} NM brg ${brgStr}° · ${rTag} · Shift+N skip ahead, Shift+M Map`, now, 8000);
        }
      } else {
        hud.flash(`${describeChoice(mission, loadout?.name, targetSpec?.name)} · ${describeRealism(realism)}`, now, 4500);
      }
    }
    if (frames === 3 && loadoutNote) hud.flash(loadoutNote, now, 5000);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    fps += (1 / Math.max(dt, 1e-3) - fps) * 0.08;

    gamepad.menuOpen = wsoMenu.visible;
    const gpSample = gamepad.poll(dt);
    for (const way of gamepad.menuHat) wsoMenu.hat(way);
    gamepad.setupOpen = hud.isJoystickTabOpen();
    if (gamepad.setupOpen) joystickPanel.update(gpSample, dt);
    else joystickPanel.cancel();
    const allEvents: KeyEvent[] = [...keys.consumeEvents(), ...gamepad.consumeEvents()];
    if (helpCloseAsked) {
      helpCloseAsked = false;
      if (hud.isHelpOpen()) allEvents.push('help');
    }
    const routeKeyEvent = (ev: KeyEvent): void => {
      if (systems.command(ev, now)) return;
      dispatchKeyEvent(ev, now, {
        eng,
        keys,
        rig,
        cockpit,
        autopilot,
        realism,
        cockpitLocked,
        allowAssist,
        maxFlap,
        showScreen,
        getSim: () => sim,
        inCockpit,
        enterCockpit,
        clearWeaponCam: () => { weaponCam = null; },
        toggleWeaponCamera,
        getPadlock: () => padlockOn,
        setPadlock: (v) => { padlockOn = v; padlockEyes.reset(); },
        nearestAirfieldTower,
        listExternalAircraft,
        listExternalGround,
        resolveDesignatedSubject,
        getExtAircraftIndex: () => extAircraftIndex,
        setExtAircraftIndex: (v) => { extAircraftIndex = v; },
        getExtGroundIndex: () => extGroundIndex,
        setExtGroundIndex: (v) => { extGroundIndex = v; },
        setActionEnlarged: (v) => { actionEnlarged = v; },
        cycleNavLights,
        triggerEjection,
        cycleWaypoint: (dir, t) => {
          const wpQuery = {
            playerPos: sim.state.pos,
            homeAirfield: homeNow(),
            groundAt: groundAtFn,
            mission: activeMission,
            hostilitiesOpen: Boolean(warNow()?.hostilitiesOpen),
            reconConfirmed,
            groundTargets: eng.strike.ground,
            airTargets: eng.targets,
            designatedAirId: eng.designatedId,
            hasAgOrdnance: eng.strike.bombsOnBoard().length > 0 || eng.agMissilesOnBoard().length > 0,
            rangeEnabled: params.get('range') !== '0',
            hidden: intel.hidden,
            customWaypoints: plannedWaypoints.length >= 2 ? plannedWaypoints : undefined,
            help: helpCall,
            sent: exercise?.steerTo(),
          };
          const route = buildWaypointRoute(wpQuery, diversionAirfields);
          if (route.length > 0) {
            const curActive = activeWaypoint(wpQuery);
            // The first press after a call for help goes straight there.
            const nextIdx = helpCall && dir > 0 && sim.state.time < helpCall.untilS ? route.length - 1 : (curActive.index - 1 + dir + route.length) % route.length;
            if (helpCall) helpCall.untilS = 0;
            manualWaypointIndex = nextIdx;
            const wp = route[nextIdx]!;
            const distNm = Math.hypot(wp.pos.x - sim.state.pos.x, wp.pos.y - sim.state.pos.y) / 1852;
            hud.flash(`WP ${wp.index}/${wp.total} · ${wp.label} (${distNm.toFixed(1)} NM)`, t, 3200);
            sortieLog.add(sim.state.time, 'NAV', `Selected WP ${wp.index}/${wp.total}: ${wp.label}`);
          }
        },
        getPaused: () => paused,
        setPaused: (v) => { paused = v; },
        getHelpSavedPaused: () => helpSavedPaused,
        setHelpSavedPaused: (v) => { helpSavedPaused = v; },
        getWarp: () => warp,
        setWarp: (v) => { warp = v; },
        requestEndMission: () => {
          if (endAsked) return;
          endAsked = true;
          const wasPaused = paused;
          paused = true;
          void confirmEndMission(activeCampaign !== null && !quickCombat).then(async (yes) => {
            if (!yes) { paused = wasPaused; endAsked = false; return; }
            // Asked for after an ejection or a crash, the aircraft is gone all the same.
            await finishSortie(ejection.active ? 'ejected' : sim.state.crashed ? 'crashed' : 'manual');
          });
        },
        toggleHelp: () => hud.toggleHelp(),
        toggleSensorCheck: (t) => {
          if (battle) { stopSensorCheck(); hud.flash('Sensor check off', t); }
          else { startSensorCheck(); hud.flash('Sensor check: a test radar and a ground heat-seeker at Keflavik watch you (X flares, C chaff); a test heat-seeker on your nose watches the orange drone ahead', t, 7000); }
        },
        getHitsOn: () => hitsOn,
        setHitsOn: (v) => { hitsOn = v; },
        toggleHudFlir: (t) => {
          sound.switchClick(false);
          hudFlirOn = !hudFlirOn;
          hud.flash(hudFlirOn ? 'HUD NIGHT VISION (FLIR): ON' : 'HUD NIGHT VISION (FLIR): OFF', t, 2600);
        },
        toggleCockpitNvis: (t) => {
          sound.switchClick(false);
          cockpitNvis = !cockpitNvis;
          hud.flash(cockpitNvis ? 'COCKPIT LIGHTING: NIGHT-NVIS GREEN' : 'COCKPIT LIGHTING: DAY', t, 2600);
        },
        toggleKneeboard: () => {
          sound.switchClick('osb');
          kneeboard.toggle();
        },
        dispatchBomber: bomberEvent,
        getDemoActive: () => demoActive,
        getLastWaypointHeadingRad: () => lastWaypointHeadingRad,
        getLastWaypointLabel: () => lastWaypointLabel,
        playGearClunk: () => sound.gearClunk(),
        flash: (text, t, dur) => hud.flash(text, t, dur),
      });
    };
    for (const ev of allEvents) routeKeyEvent(ev);
    for (const message of keys.consumeNotices()) hud.flash(message, now);
    for (let n = tfr.takeNotice(); n; n = tfr.takeNotice()) hud.flash(n, now, tfr.mode === 'flyup' ? 2500 : 4000);
    if (demoActive && (keys.takeoverRequested() || gpSample.activeStick)) {
      demoActive = false;
      keys.adopt(sim.state.lastInput);
    }
    if (!demoActive) {
      manual = gamepad.applyToInput(keys.read(dt, maxFlap), gpSample);
      if (gpSample.connected && (gpSample.throttleAbs !== null || gpSample.throttleDelta !== 0)) {
        keys.throttle = manual.throttle;
      }
      if (brakeWaitsAbove !== null) {
        brakeWaitsAbove = Math.min(brakeWaitsAbove, manual.throttle);
        if (manual.throttle > brakeWaitsAbove + 0.15 || !manual.parkingBrake) {
          brakeWaitsAbove = null;
          keys.parkingBrake = false;
          manual = { ...manual, parkingBrake: false };
        }
      }
    }
    gamepad.rumble(paused || sim.state.crashed ? 0 : sim.state.data.buffet, now);
    const wantGun = !paused && !sim.state.crashed && (keys.gunHeld() || gpSample.gunHeld);
    if (wantGun && eng.playerGunMaxRounds === 0 && now - gunlessWarnAt > 3500) {
      gunlessWarnAt = now;
      hud.flash(`${spec.name} carries no internal cannon — use AIM-9L / Sky Flash / bombs`, now, 3000);
    }
    eng.setGunTrigger(wantGun);

    stepRunner.advance({
      dt,
      warp,
      paused,
      crashed: Boolean(sim.state.crashed),
      ejectionActive: ejection.active,
    });

    const leverAt = systems.afterSteps(now);
    if (leverAt !== null) keys.throttle = leverAt;
    tmpCamRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    if (tickState.pendingNavalFlakAudio > 0.05 && !paused) {
      sound.flakBurst(tickState.pendingNavalFlakAudio);
      cockpit?.addImpulse(Math.min(0.85, tickState.pendingNavalFlakAudio * 0.9));
      tickState.pendingNavalFlakAudio = 0;
    }

    // Ships' and ground guns. Streams of small rounds: one in three is enough to hear.
    for (const p of navalGuns.projectiles) {
      if (p.id <= lastRoundHeard) continue;
      lastRoundHeard = p.id;
      if (p.caliberMm > 40 || p.id % 3 === 0) sound.gunRound(p.pos, p.caliberMm);
    }
    for (const e of eng.events.splice(0)) {
      if (e.kind === 'aiCasAttack' && !e.physicalOrdnance) groundWar.spawnCasSalvo(e.originPos, e.impactPos, e.team);
      combatView.onEvent(e, now / 1000);
      if (e.kind === 'launch') {
        cockpit?.triggerCombatFlash(0.58, 1.0, 0.62, 0.24);
      } else if (e.kind === 'selfHit') {
        cockpit?.triggerCombatFlash(0.95, 1.0, 0.55, 0.22);
      } else if ((e.kind === 'burst' || e.kind === 'bombBurst' || e.kind === 'samHit' || e.kind === 'natoSamHit') && 'pos' in e && e.pos) {
        const dx = e.pos.x - sim.state.pos.x;
        const dy = e.pos.y - sim.state.pos.y;
        const dz = e.pos.z - sim.state.pos.z;
        const dBlast = Math.hypot(dx, dy, dz);
        if (dBlast < 900) cockpit?.triggerCombatFlash(Math.min(1, 0.9 * (1 - dBlast / 900)), 1.0, 0.72, 0.34);
      }
      if (e.kind === 'calledDead') exercise?.hit(e.by, sim.state.time);
      if (e.kind === 'bombBurst' && !e.byId && firstBombLateS === null && activeMission?.onTimeS !== undefined && packageDirector) {
        firstBombLateS = Math.round(sim.state.time - packageDirector.cfg.strikeTotS);
        const off = Math.abs(firstBombLateS);
        const text = off === 0 ? 'First bomb on time, to the second.' : `First bomb ${off} second${off === 1 ? '' : 's'} ${firstBombLateS > 0 ? 'late' : 'early'}.`;
        crewComms.emit({ callsign: eng.wso.profile.callsign, text, spoken: text, priority: 'normal' }, now);
        sortieLog.add(sim.state.time, 'NAV', text);
      }
      routeCombatEvent(e, {
        nowMs: now,
        simState: sim.state,
        eng,
        wsoCallsign: eng.wso.profile.callsign,
        wingmanCallsign: wingman?.state.callsign,
        groundOrSea,
        sound,
        hud,
        crewComms,
        radioChatter,
        sortieLog,
        onTacviewFlash: (fl) => tacview.recordFlash(fl),
        onSamLaunch: (shooter, target) => intel.launched(shooter, target, eng.targets),
        addCockpitImpulse: (str) => {
          cockpit?.addImpulse(str);
          if (str >= 0.35) crtHitFlicker = Math.min(1, Math.max(crtHitFlicker, str));
        },
        onPlayerAirKill: () => { airKills++; },
        onPlayerMidAirBreakup: (reason) => {
          crashMidAirHint = true;
          if (!sim.state.crashed) sim.state.crashed = reason;
        },
        getGunWarned: () => gunWarned,
        setGunWarned: () => { gunWarned = true; },
      });
    }
    if (!paused) stepRadioSilence(now);
    if (!paused) stepExercise(now);
    for (const c of systems.drainCallouts()) crewComms.emit(c, now);
    for (const site of intel.takeNews()) {
      crewComms.emit({ callsign: eng.wso.profile.callsign, text: `Missile site plotted: ${site}.`, spoken: 'New missile site, I have it plotted.', priority: 'normal' }, now);
      sortieLog.add(sim.state.time, 'THREAT', `Missile site located: ${site}`);
    }
    for (const c of eng.wso.drainCallouts()) crewComms.emit(c, now);
    if (tickState.pendingPackageCallouts.length > 0) {
      for (const pc of tickState.pendingPackageCallouts.splice(0)) {
        crewComms.emit(pc, now);
        sortieLog.add(sim.state.time, pc.priority === 'urgent' ? 'WINGMAN' : 'NAV', `${pc.callsign}: ${pc.text}`);
      }
    }
    if (tickState.pendingPackageImpacts.length > 0) {
      for (const imp of tickState.pendingPackageImpacts.splice(0)) {
        combatView.triggerCrashBlast(imp.pos, now / 1000, imp.destroyed ? 18 : 11, imp.pos.z <= 2, imp.pos.z > 2);
        tacview.recordFlash({
          t: sim.state.time,
          x: imp.pos.x,
          y: imp.pos.y,
          kind: imp.destroyed ? 'kill' : 'explosion',
          label: imp.destroyed ? 'SEAD KILL' : 'SEAD MAGNUM',
        });
      }
    }
    for (const c of awacs.drainCallouts()) {
      crewComms.emit(c, now);
      if (c.priority === 'urgent') sortieLog.add(sim.state.time, 'THREAT', `${c.callsign}: ${c.text}`);
    }
    if (wingman) {
      // (His kills are logged from the combat events, which say who did what.)
      for (const c of wingman.drainCallouts()) crewComms.emit(c, now);
    }
    if (!paused && !sim.state.crashed) {
      const rwyId = activeTakeoffRunway.ends[reverse ? 1 : 0].id;
      const wxNow = weather.system.target;
      const inHotCombat = eng.rwr.threats.some((t) => t.level === 'lock' || t.level === 'launch')
        || eng.targets.some((t) => t.team === 'red' && !t.calledDead && !t.down && !t.fall && Math.hypot(t.entity.pos.x - sim.state.pos.x, t.entity.pos.y - sim.state.pos.y) < 18_000);
      const homeOcc = eng.atc.occupantOf(homeAirfield.id, sim.state.time);
      const occTarget = homeOcc ? eng.targets.find((t) => t.id === homeOcc.actorId) : undefined;
      const awacsAlive = eng.targets.some((t) => t.team === 'blue' && !t.down && !t.fall && !t.landed && (t.data.airframe ?? aircraftLibrary().get(t.data.id))?.role?.category === 'awacs');
      const liveFlights = eng.targets
        .filter((t) => !t.down && !t.fall && !t.landed && t.id !== WINGMAN)
        .map((t) => ({
          id: t.id,
          callsign: t.data.name,
          aircraftId: t.data.id,
          team: t.team,
          pos: t.entity.pos,
          vel: t.entity.vel,
          baseOpsPhase: t.baseTraffic?.phase,
          rtb: t.fighterAi?.mode === 'rtb',
        }));
      if (ramp && sim.state.time - rampWatchedS >= 1) {
        rampWatchedS = sim.state.time;
        ramp.watch(sim.state.time, sim.state.pos);
      }
      if (liveWar?.due(sim.state.time)) stepLiveWar();
      watchSky();
      radioChatter.step({
        timeS: sim.state.time,
        playerCallsign: spec.role?.defaultCallsign ?? 'Vulcan 1',
        playerPos: sim.state.pos,
        playerVel: sim.state.vel,
        playerSpeedMs: sim.state.data.groundSpeed,
        playerThrottle: sim.state.lastInput.throttle,
        playerWeightOnWheels: sim.state.data.weightOnWheels,
        playerCrashed: Boolean(sim.state.crashed),
        hasBeenAirborne: landingTracker.hasBeenAirborne,
        inCombat: inHotCombat,
        hostilitiesOpen: warNow()?.hostilitiesOpen ?? true,
        weatherLabel: weather.info().label,
        windFromDeg: wxNow.windFromDeg,
        windKt: wxNow.windMs / KT_MS,
        homeAirfield: { id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y, runwayId: rwyId },
        friendlyAirfields: friendlyLandingFields,
        friendlyCallsigns: liveFlights.filter((f) => f.team === 'blue').map((f) => f.callsign.split(' (')[0] ?? f.callsign),
        liveFlights,
        homeRunwayStatus: homeOcc
          ? { airfieldId: homeAirfield.id, occupantCallsign: occTarget?.data.name ?? null, phase: homeOcc.phase }
          : null,
        awacsActive: awacsAlive,
        activeQraAlerts: eng.qra.getAlerts(),
        silent: radioSilence.on,
      });
      for (const rc of radioChatter.drainCallouts()) crewComms.emit(rc, now);
    }
    crewComms.update(now, eng.wso.underThreat);
    stepTutorial(now);
    if (activeMission?.kind === 'RECON' && !reconConfirmed && !sim.state.crashed && !ejection.active) {
      const flagship = findPrimaryObjectiveTarget(activeMission, eng.strike.ground, intel.hidden);
      const refX = flagship ? flagship.pos.x : activeMission.targetX;
      const refY = flagship ? flagship.pos.y : activeMission.targetY;
      const dTgt = Math.hypot(sim.state.pos.x - refX, sim.state.pos.y - refY);
      const rad = reconOverflightRadiusM(Boolean(activeCampaign?.hostilitiesOpen), eng.radar.mode);
      if (dTgt <= rad.visualM || (eng.radar.mode === 'SEA' && dTgt <= rad.radarM)) {
        reconConfirmed = true;
        rtbAnnounced = true;
        manualWaypointIndex = null;
        sortieLog.add(sim.state.time, 'NAV', 'Reconnaissance overflight confirmed — returning to base');
        hud.flash(
          activeCampaign && !activeCampaign.hostilitiesOpen
            ? `OVERFLIGHT COMPLETE! Soviet Flagship & LST decks photographed — NEXT WAYPOINT → RTB ${homeAirfield.id} (${homeAirfield.name})! Land to complete sortie (Shift+N skips RTB).`
            : `RECON CONFIRMED! Soviet Northern Fleet plotted — NEXT WAYPOINT → RTB ${homeAirfield.id}! Land to complete sortie (Shift+N skips RTB).`,
          now, 9500,
        );
      }
    }
    // End sortie cleanly once ejected pilot touches down under parachute (no pilot survival minigame).
    if (ejection.state.missionEnd && showScreen && !endAsked) {
      endAsked = true;
      paused = true;
      hud.flash(`${ejection.state.phase === 'landed' ? 'PILOT DOWN' : ejection.state.phase === 'chute' ? 'PILOT SAFE UNDER CANOPY' : 'PILOT CLEAR, PARACHUTE OPENS AT 10,000 FT'} — Sortie ended. Opening Debrief…`, now, 4000);
      void finishSortie('ejected', null);
    }
    // Start physics-based crash & breakup sequence the moment sim.state.crashed triggers (ground impact, water slam, or mid-air breakup!)
    if (sim.state.crashed && !crashSeq.active) {
      const gndAtCrash = Math.max(0, groundAtFn(sim.state.pos.x, sim.state.pos.y));
      const isMidAir = crashMidAirHint || (sim.state.pos.z - gndAtCrash > 24);
      crashSeq.start({
        pos: sim.state.pos,
        vel: sim.state.vel,
        q: sim.state.q,
        groundAt: groundAtFn,
        isMidAir,
        fuelKg: sim.state.fuelKg,
        seed: Math.round(now) & 0x7fffffff,
      });
      // Switch to dramatic external orbit camera so the player watches the physics-based breakup, fireballs & tumbling debris!
      if (!ejection.active && !vista && !weaponCam) {
        padlockOn = false;
        rig.setMode('orbit');
        rig.distance = isMidAir ? 48 : 62;
        rig.setPitchDeg(18);
      }
      sound.explosionHere();
    }
    // Automatically open Debrief after letting the physics-based crash sequence & secondary blasts play out (unless player ejected).
    if (sim.state.crashed && !ejection.active && showScreen && !endAsked && !paused) {
      if (crashDebriefAt === null) {
        sortieLog.recordCrash(sim.state.time, sim.state.crashed);
        crashDebriefAt = now + 5200;
      } else if (now >= crashDebriefAt) {
        endAsked = true;
        paused = true;
        void finishSortie('crashed', null);
      }
    }
    // Final Defeat Mission — Evacuation West to Greenland: auto-complete in-flight once airborne, westbound & feet-wet!
    if (activeMission?.kind === 'EVACUATION' && showScreen && !endAsked && !paused && !sim.state.crashed && !ejection.active) {
      const hdgDeg = ((sim.state.data.heading * 180) / Math.PI + 360) % 360;
      const westbound = hdgDeg >= 215 && hdgDeg <= 325;
      // Off Iceland that is over the sea; elsewhere the way west is over land.
      const clearWest = activePack.isIceland ? sim.state.pos.x <= -18_000 && groundAtFn(sim.state.pos.x, sim.state.pos.y) <= 1 : sim.state.pos.x <= homeAirfield.x - 18_000;
      if (!sim.state.data.weightOnWheels && sim.state.data.altitudeAgl > 25 && westbound && clearWest) {
        endAsked = true;
        paused = true;
        sortieLog.add(sim.state.time, 'NAV', activePack.words.evacLog);
        hud.flash(activePack.words.evacFlash, now, 5000);
        void finishSortie('landed', `${activePack.words.evacuateTo.toUpperCase()}-BOUND`, true);
      }
    }
    // Automatically complete the sortie & open Debrief once the pilot lands and rolls out at a friendly NATO airfield
    // (including emergency diversion when battle-damaged or low on fuel!).
    if (showScreen && !endAsked && !paused && !ejection.active) {
      const anyGroundKill = eng.strike.ground.some((g) => g.destroyed && (!g.bridge || Boolean(g.killedBy)));
      const missionProgressed = reconConfirmed || anyGroundKill || airKills > 0 || rtbAnnounced;
      const dmgCount = eng.playerWasHit ? damageWarnings(eng.playerSpec, eng.playerDamage, eng.playerFx).length : 0;
      const lowFuel = sim.state.fuelKg < missionCapKg * 0.22;
      const diversionEmergency = dmgCount > 0 || lowFuel;
      if (activeCampaign && diversionEmergency && !divertPrompted && !sim.state.data.weightOnWheels && friendlyLandingFields.length > 0) {
        divertPrompted = true;
        let nearest = friendlyLandingFields[0]!;
        let bestD = Infinity;
        for (const af of friendlyLandingFields) {
          const d = Math.hypot(sim.state.pos.x - af.x, sim.state.pos.y - af.y);
          if (d < bestD) { bestD = d; nearest = af; }
        }
        const brg = Math.round(((Math.atan2(nearest.x - sim.state.pos.x, nearest.y - sim.state.pos.y) * 180) / Math.PI + 360) % 360);
        hud.flash(
          `${dmgCount > 0 ? 'BATTLE DAMAGE' : 'BINGO FUEL'} — SAFE NATO DIVERT: ${nearest.name} (${nearest.id}) ${Math.round(bestD / 1852)} NM BRG ${String(brg).padStart(3, '0')}° (press W to steer)!`,
          now, 9500,
        );
      }
      const landRes = stepLandingCompletion(landingTracker, {
        dtS: dt,
        simTimeS: sim.state.time,
        posX: sim.state.pos.x,
        posY: sim.state.pos.y,
        altitudeAglM: sim.state.data.altitudeAgl,
        groundSpeedMs: sim.state.data.groundSpeed,
        weightOnWheels: sim.state.data.weightOnWheels,
        crashed: sim.state.crashed !== null,
        missionProgressed,
        diversionEmergency,
        friendlyAirfields: friendlyLandingFields,
        hostileAirfields: hostileLandingFields,
      });
      landingTracker = landRes.state;
      if (landRes.touchdownAirfield) {
        sortieLog.recordTouchdown(sim.state.time, tickState.lastAirborneSinkFpm, sim.state.data.groundSpeed / KT_MS, `${landRes.touchdownAirfield.name} (${landRes.touchdownAirfield.id})`);
        hud.flash(
          missionProgressed || diversionEmergency
            ? `TOUCHDOWN AT FRIENDLY ${landRes.touchdownAirfield.name} (${landRes.touchdownAirfield.id}) — slow below 35 kt to complete sortie & debrief`
            : `TOUCHDOWN AT ${landRes.touchdownAirfield.name} (${landRes.touchdownAirfield.id}) — come to a stop to end sortie`,
          now, 6000,
        );
      }
      if (landRes.capturedAirfield) {
        endAsked = true;
        paused = true;
        hud.flash(`LANDED AT SOVIET-HELD ${landRes.capturedAirfield.name} (${landRes.capturedAirfield.id}) — AIRFRAME CAPTURED!`, now, 5000);
        void finishSortie('landed', null, false, landRes.capturedAirfield.id);
      } else if (landRes.completedAirfield) {
        endAsked = true;
        paused = true;
        hud.flash(`SORTIE COMPLETE — Safely recovered at ${landRes.completedAirfield.name} (${landRes.completedAirfield.id})!`, now, 4000);
        void finishSortie('landed', landRes.completedAirfield.id);
      }
    }
    if (!targetHinted && !activeCampaign && frames > 200 && eng.targets.length > 0) {
      targetHinted = true;
      const t = eng.targets[0]!;
      hud.flash(`${t.data.name} at ${Math.round(t.track.z / 0.3048).toLocaleString('en-US')} ft, crossing about 40 km ahead. T picks it, Backspace picks a Sidewinder, Enter fires.`, now, 7000);
    }
    // Update seeker growl, engine/reheat/wind/buffet/G-suit audio, RWR/cockpit tones, and G/rain overlays
    const localPrecip = sim.state.pos.z < 3200
      ? (weather.system.sampleMapAt(sim.state.pos.x, sim.state.pos.y)?.precip ?? weather.system.target.rain)
      : 0;
    flightAudio.updateFrame({
      dt,
      nowMs: now,
      paused,
      simState: sim.state,
      spec,
      eng,
      missionCapKg,
      ejectionActive: ejection.active,
      hasBeenAirborne: landingTracker.hasBeenAirborne,
      inCockpit: inCockpit(),
      weaponCamActive: weaponCam !== null,
      cameraPosThree: camera.position,
      aircraftPosThree: curPos,
      localPrecip,
      gPhys,
      addCockpitImpulse: (str) => cockpit?.addImpulse(str),
    });

    const bomber = bomberStatus(tfr, eng);
    const a = stepRunner.alpha(paused || Boolean(sim.state.crashed));
    /** From the last simulation step to the moment being drawn, s (negative: a little before it). Cameras and drawing must share it. */
    const ahead = (a - 1) * SIM_DT;
    if (crashSeq.active && crashSeq.hulk) {
      const nowS = now / 1000;
      if (!paused) {
        crashSeq.step(dt, groundAtFn);
        for (const ce of crashSeq.events.splice(0)) {
          const radiusM = ce.kind === 'initialImpact' || ce.kind === 'waterImpact'
            ? 26 * ce.intensity
            : ce.kind === 'secondaryExplosion'
              ? 20 * ce.intensity
              : 10 * ce.intensity;
          const onGround = !ce.water && (ce.pos.z - Math.max(0, groundAtFn(ce.pos.x, ce.pos.y))) < 8;
          combatView.triggerCrashBlast(ce.pos, nowS, radiusM, ce.water, onGround);
          if (ce.kind !== 'debrisImpact' || ce.intensity > 0.4) {
            if (ce.kind === 'initialImpact' || ce.kind === 'waterImpact') sound.explosionHere();
            else sound.explosion(ce.pos, 15 * ce.intensity);
          }
        }
        combatView.syncCrashDebris(crashSeq.debris, nowS);
      }
      const h = crashSeq.hulk;
      toThree(h.pos, curPos);
      prevPos.copy(curPos);
      modelOrientation(h.baseQ, curQ);
      curQ.multiply(wreckSpin.setFromAxisAngle(AXIS_Z, h.roll))
        .multiply(wreckSpin.setFromAxisAngle(AXIS_X, -h.pitch))
        .multiply(wreckSpin.setFromAxisAngle(AXIS_Y, h.yaw));
      prevQ.copy(curQ);
      if (!paused && !h.inWater) combatView.wreckTrail(curPos, nowS, Math.hypot(h.vel.x, h.vel.y, h.vel.z), 26);
    }
    drawPos.lerpVectors(prevPos, curPos, a);
    drawQ.slerpQuaternions(prevQ, curQ, a);
    model.root.position.copy(drawPos);
    model.root.quaternion.copy(drawQ);
    model.setLandingLamp(systems.landingLamp);
    model.setBrakeChute(systems.systems.chuteOpen);
    model.update(sim.state, eng.b.env.sunDir.z);
    model.syncDamageMarks(eng.playerDamage?.marks);
    {
      const wx = weather.info();
      airfx.update({
        dt, warp, paused: paused || sim.state.crashed !== null, root: model.root, state: sim.state,
        humidity: humidityFromWeather(wx.overcast, wx.rain), pxScale: renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360)), groundAt: groundHeight,
      });
    }
    if (wheelFx) {
      const wx = weather.info();
      const lying = sim.state.runwaySurface?.condition;
      const cold = lying === 'icy' || lying === 'slush';
      wheelFx.update(spec, {
        dt: paused || sim.state.crashed ? 0 : dt * warp, camera, body: model.root.matrixWorld, runwayTop, state: sim.state,
        pxScale: renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360)), guests: makeRollingGuests(eng, groundAtFn),
        surfaceAt: (x, y) => world.surfaceAt(x, y).kind,
        // Snow and slush lie under grey skies too; water goes by how wet the runway looks.
        runway: { wet: cold ? Math.max(wx.rain, wx.overcast * 0.35) : wxTslUniforms.light.value.w, frozen: lying === 'icy', slushy: lying === 'slush', snowlineM: activeClimate.snowlineM },
      });
      flames?.update({ engines: sim.state.engines, altitudeM: sim.state.pos.z, tasMs: sim.state.data.tas, day: SKY_LIGHT.day, paused });
      if (wingVapour) {
        const p = sim.state.pos;
        const d = sim.state.data;
        const air = weather.system.sampleAt(p.x, p.y, p.z, sim.state.time);
        const dbg = airfx.debug;
        const tasMs = dbg?.mach !== undefined ? dbg.mach * atmosphere(p.z).soundSpeed : d.tas;
        const light = wxTslUniforms.light.value.y;
        // Light like the clouds': a sunlit side near white, a shaded one the colour of the sky.
        vapourSun.copy(SUN_TINT).multiplyScalar(3.2 * light * wx.sunVisible * SKY_LIGHT.day);
        vapourSky.copy(wxTslUniforms.amb.value).multiplyScalar(0.42 * light);
        wingVapour.update({
          paused, warp, tasMs,
          alphaRad: dbg?.nz !== undefined ? wingVapour.alphaForLoad(dbg.nz, tasMs) : sim.state.crashed ? 0 : d.alpha - (sim.spec.aero.alphaZeroDeg * Math.PI) / 180,
          betaRad: d.beta, altitudeM: p.z,
          humidity: sim.state.crashed ? 0 : dbg?.humidity ?? relativeHumidityAt(p.z, weather.system.state.layers, air.cloudDensity, air.rainRate),
          sunDir: SUN_DIRECTION, sun: vapourSun, sky: vapourSky,
        });
      }
    }
    if (trailView && !paused && !vista) trails.step(makeTrailMakers(eng, sim.state), sim.state.time);
    forward.set(0, 0, -1).applyQuaternion(drawQ);
    shadow.update(drawPos, Math.atan2(forward.x, forward.z), sunShadow.on ? 0.55 : 1);
    // Zoom and pan keys also work outside the cockpit: they move the chase and orbit cameras.
    if (!inCockpit()) {
      if (viewHeld('zoomIn')) rig.zoom(-900 * dt);
      if (viewHeld('zoomOut')) rig.zoom(900 * dt);
      const px = (viewHeld('panRight') ? 1 : 0) - (viewHeld('panLeft') ? 1 : 0);
      const py = (viewHeld('panDown') ? 1 : 0) - (viewHeld('panUp') ? 1 : 0);
      if (px || py) rig.drag(-px * 300 * dt, py * 250 * dt);
    }
    // What is wrong with the jet, in words for the HUD and the cockpit (D1); worked out a few times a second, not every frame.
    if (now - damageWordsAt > 250) {
      damageWordsAt = now;
      damageWords = eng.playerWasHit ? damageWarnings(eng.playerSpec, eng.playerDamage, eng.playerFx) : [];
    }
    const wm = weaponCam && weaponCam.kind === 'missile' ? eng.missiles.find((m) => m.id === weaponCam!.weaponId && !m.done) : undefined;
    const wb = weaponCam && weaponCam.kind === 'bomb' ? eng.strike.bombs.find((b) => b.id === weaponCam!.weaponId) : undefined;
    if (weaponCam && !checkCam && !wm && !wb && weaponCam.holdUntil === null) weaponCam.holdUntil = now + 2800;
    if (weaponCam && weaponCam.holdUntil !== null && now > weaponCam.holdUntil) weaponCam = null;

    let cameraSubjectLine = 'COCKPIT';
    if (weaponCam) {
      // Ride behind missile or bomb (6 / F9), or behind it looking at its target (Shift+F9); holds 2.8 s on impact.
      if (checkCam) {
        const e = eng.targets[checkCam.index]?.entity;
        if (e) {
          const ah = ahead;
          const w = qRotate(e.q, checkCam.offset);
          toThree({ x: e.pos.x + w.x + e.vel.x * ah, y: e.pos.y + w.y + e.vel.y * ah, z: e.pos.z + w.z + e.vel.z * ah }, weaponCam.at);
          toThree({ x: e.pos.x + e.vel.x * ah, y: e.pos.y + e.vel.y * ah, z: e.pos.z + e.vel.z * ah }, weaponCam.lookAt);
        }
      } else if (wm) {
        const v = wm.st.vel;
        const at = { x: wm.st.pos.x + v.x * ahead, y: wm.st.pos.y + v.y * ahead, z: wm.st.pos.z + v.z * ahead };
        const sp = Math.max(length(v), 1);
        const back = { x: at.x - (v.x / sp) * 14, y: at.y - (v.y / sp) * 14, z: at.z - (v.z / sp) * 14 + 2.5 };
        toThree(back, weaponCam.at);
        const tgt = eng.b.entity(wm.seeker.targetId);
        if (weaponCam.look === 'los' && tgt) toThreeAt(tgt.pos, tgt.vel, ahead, weaponCam.lookAt);
        else toThree({ x: at.x + (v.x / sp) * 60, y: at.y + (v.y / sp) * 60, z: at.z + (v.z / sp) * 60 }, weaponCam.lookAt);
        cameraSubjectLine = `WEAPON · ${weaponCam.label.toUpperCase()} · ${Math.round(sp / KT_MS)} KT · ${Math.round(wm.st.pos.z / 0.3048).toLocaleString('en-US')} FT`;
      } else if (wb) {
        const v = wb.st.vel;
        const at = { x: wb.st.pos.x + v.x * ahead, y: wb.st.pos.y + v.y * ahead, z: wb.st.pos.z + v.z * ahead };
        const sp = Math.max(length(v), 1);
        const back = { x: at.x - (v.x / sp) * 12, y: at.y - (v.y / sp) * 12, z: at.z - (v.z / sp) * 12 + 3.2 };
        toThree(back, weaponCam.at);
        const desigGt = eng.strike.designatedUid ? eng.strike.ground.find((g) => g.uid === eng.strike.designatedUid) : null;
        if (weaponCam.look === 'los' && desigGt) toThree(desigGt.pos, weaponCam.lookAt);
        else toThree({ x: at.x + (v.x / sp) * 55, y: at.y + (v.y / sp) * 55, z: at.z + (v.z / sp) * 55 }, weaponCam.lookAt);
        cameraSubjectLine = `BOMB CAM · ${weaponCam.label.toUpperCase()} · ${Math.max(0, Math.round(wb.st.pos.z / 0.3048)).toLocaleString('en-US')} FT`;
      } else {
        cameraSubjectLine = `WEAPON IMPACT · ${weaponCam.label.toUpperCase()}`;
      }
      camera.position.copy(weaponCam.at);
      camera.up.set(0, 1, 0);
      camera.lookAt(weaponCam.lookAt);
      camera.updateMatrixWorld();
      pendingClicks.length = 0;
    } else if (inCockpit()) {
      crtHitFlicker = Math.max(0, crtHitFlicker - dt * 1.4);
      const dmgSt = eng.playerDamage;
      const cockpitDlz = bomber.dlz;
      const ctx: CockpitContext = {
        s: sim.state, spec, groundAt: groundAtFn, now, tacan, runway: runwayEnds, otherRunways, bomber, damage: damageWords,
        avionics: Math.min(eng.playerFx.avionics, stormHazards.electrics), storms: weather.system.storms,
        // On the way down to a runway the tunnel to it is always drawn.
        hits: systems.steer?.mode === 'runway' && systems.steer.runway ? { on: true, ends: [systems.steer.runway] } : { on: hitsOn, ends: hitsEnds },
        systems: systems.cockpit(),
        avionicsData: { radar: eng.radar, rwr: eng.rwr, wso: eng.wso },
        rain: weather.info().rain,
        navLights: navLightMode,
        countermeasures: eng.countermeasuresLeft(),
        fuelCapacityKg: missionCapKg,
        routeWaypoints: wingmanBriefRoute.length >= 2 ? wingmanBriefRoute : undefined,
        activeWaypointIdx: lastActiveWaypointIdx,
        hudFlirOn,
        cockpitNvis,
        hitFlicker: crtHitFlicker,
        bullseye: ICELAND_BULLSEYE,
        packageTot: tickState.latestPackageTot,
        weaponDamage: dmgSt ? {
          inopStations: dmgSt.inopStations ?? [],
          bayJammed: Boolean(dmgSt.bayJammed),
          gunInop: Boolean(dmgSt.gunInop),
          fireControlInop: Boolean(dmgSt.fireControlInop),
        } : undefined,
        dlz: cockpitDlz,
        gunSight: eng.playerGunMaxRounds > 0 ? { hasGun: true, rounds: eng.playerGunRounds, maxRounds: eng.playerGunMaxRounds } : null,
      };
      // Cockpit target padlock: keep pilot head tracking designated air bandit or ground/ship target
      if (padlockOn) {
        let tgt: PadlockTarget | null = null;
        const airTgt = eng.target(eng.designatedId);
        if (airTgt && !airTgt.down) {
          const e = airTgt.entity;
          tgt = { id: airTgt.id, pos: e.pos, vel: e.vel, visualAreaM2: e.signatures?.visual?.presentedAreaM2?.side, reheat: e.engine.reheat > 0.15, contrail: eng.trailOf(e) };
        } else if (eng.strike.designatedUid) {
          const gt = eng.strike.ground.find((g) => g.uid === eng.strike.designatedUid && !g.destroyed);
          if (gt) tgt = { id: gt.uid, pos: gt.pos, vel: { x: 0, y: 0, z: 0 }, ground: { kind: gt.type.kind, lengthM: gt.type.sizeM[0] } };
        }
        // The pilot follows it with his own eyes: what he could not see, he loses.
        const look = tgt ? padlockEyes.step(paused ? 0 : dt, sim.state, tgt, { los: eng.b.env.los, air: eng.b.env.air, sunDir: eng.b.env.sunDir }, eng.crewAlertness.allSeeing) : null;
        if (look && look.state !== 'lost') {
          toThree(look.at, padlockVec).sub(drawPos);
          cockpit!.setPadlockDirection(padlockVec);
        } else {
          cockpit!.setPadlockDirection(null);
          if (look) {
            padlockOn = false;
            hud.flash(`${look.seen ? 'PADLOCK LOST' : 'NO PADLOCK'} — target ${PADLOCK_WHY[look.why]}`, now, 3000);
          }
        }
      } else {
        cockpit!.setPadlockDirection(null);
      }
      if (eng.playerGunFiring && !paused && !sim.state.crashed) {
        cockpit!.triggerCombatFlash(0.22, 1.0, 0.68, 0.28);
      }
      {
        const gH = groundAtFn(sim.state.pos.x, sim.state.pos.y);
        const wxB = weather.info();
        if (gH >= activeClimate.snowlineM * 0.72) tmpBounceCol.setRGB(0.48, 0.55, 0.66);
        else if (gH <= 0.5) tmpBounceCol.setRGB(0.11, 0.16, 0.22);
        else tmpBounceCol.setRGB(0.22, 0.21, 0.18);
        tmpBounceCol.multiplyScalar((0.30 + 0.70 * SKY_LIGHT.day) * (1 - 0.35 * wxB.overcast));
        cockpit!.setWorldBounce(tmpBounceCol);
      }
      cockpit!.setLightningFlash(lightning.flashIntensity);
      cockpit!.update(dt, { held: viewHeld }, drawQ, sun, hemi, ctx);
      cockpit!.applyToWorldCamera(camera, drawPos, drawQ);
      cameraSubjectLine = `COCKPIT · ${spec.name.toUpperCase()} · ${bomber.masterMode.toUpperCase()}${hudFlirOn ? ' · FLIR' : ''}${cockpitNvis ? ' · NVIS' : ''}${padlockOn ? ' · PADLOCK' : ''}`;
      for (const c of pendingClicks.splice(0)) {
        const what = cockpit!.click(c.x, c.y);
        if (what === 'gear' && systems.command('gearToggle', now)) {
          sound.switchClick(true);
        } else if (what === 'gear') {
          if (demoActive) hud.flash('The demo pilot has the controls', now);
          else if (sim.state.data.weightOnWheels && keys.gearDown) hud.flash('Gear lever locked: weight on wheels', now);
          else { keys.gearDown = !keys.gearDown; sound.gearClunk(); hud.flash(keys.gearDown ? 'Gear down' : 'Gear up', now); }
        } else if (what === 'do:flapCycle') {
          if (demoActive) hud.flash('The demo pilot has the controls', now);
          else {
            const maxF = Math.max(1, spec.aero.flaps.length - 1);
            const nextF = (keys.flapSetting + 1) % (maxF + 1);
            keys.adopt({ ...sim.state.lastInput, flapSetting: nextF });
            sound.switchClick('heavy');
            sound.gearClunk();
            sound.hydraulicTransit(0.45);
            const lbl = nextF === 0 ? 'FLAPS: UP' : nextF === 1 ? 'FLAPS: T-O (BLC ACTIVE)' : 'FLAPS: LAND (BLC ACTIVE)';
            hud.flash(lbl, now, 2600);
          }
        } else if (what === 'do:hudFlirToggle') {
          sound.switchClick('toggle');
          hudFlirOn = !hudFlirOn;
          hud.flash(hudFlirOn ? 'HUD NIGHT VISION (FLIR): ON' : 'HUD NIGHT VISION (FLIR): OFF', now, 2600);
        } else if (what === 'do:cockpitNvisToggle') {
          sound.switchClick('toggle');
          cockpitNvis = !cockpitNvis;
          hud.flash(cockpitNvis ? 'COCKPIT LIGHTING: NIGHT-NVIS GREEN' : 'COCKPIT LIGHTING: DAY', now, 2600);
        } else if (what === 'do:navLights') {
          sound.switchClick('toggle');
          cycleNavLights(now);
        } else if (what && what.startsWith('do:') && systems.command(what.slice(3), now)) {
          sound.switchClick(what === 'do:jettisonPylon' || what === 'do:emergencyGear' ? 'heavy' : 'toggle');
        } else if (what === 'do:waypointNext') {
          sound.switchClick('osb');
          routeKeyEvent('waypointNext');
        } else if (what && what.startsWith('do:')) {
          const allowDuringDemo = what === 'do:masterArm' || what === 'do:masterModeNav' || what === 'do:masterModeAa' || what === 'do:masterModeAg' || what === 'do:extinguishFire' || what === 'do:cueWso';
          if (demoActive && !allowDuringDemo) hud.flash('The demo pilot has the controls', now);
          else {
            if (what !== 'do:extinguishFire') {
              const style = (what === 'do:masterArm' || what === 'do:bayDoors' || what === 'do:jettisonStores')
                ? 'heavy'
                : (what === 'do:tfrClearance' || what === 'do:tfrRide' || what === 'do:radarModeNext' || what === 'do:radarRangeNext')
                  ? 'rotary'
                  : 'toggle';
              sound.switchClick(style);
              if (what === 'do:bayDoors') sound.hydraulicTransit(0.55);
            }
            bomberEvent(what.slice(3), now);
          }
        } else if (what) {
          const isRotaryMfd = what.startsWith('Map range') || what.startsWith('Bingo fuel');
          const isOsb = isRotaryMfd || what.includes('display:') || what.startsWith('Left CRT:') || what.startsWith('FLIR Repeater:') || what.startsWith('Fuel MPD');
          sound.switchClick(isRotaryMfd ? 'rotary' : isOsb ? 'osb' : 'toggle');
          hud.flash(what, now);
        }
        else selectClickedTarget(c.clientX, c.clientY, now);
      }
    } else {
      hideCockpitTip();
      pendingClicks.length = 0;
      velVec.set(sim.state.vel.x, sim.state.vel.z, -sim.state.vel.y);
      let subject: CameraSubject | null = null;
      let actionTarget: CameraSubject | null = null;
      let towerInfo: { name: string; pos: Vector3 } | null = null;

      if (ejection.active) {
        toThree(ejection.state.pos, tmpSubjectPos);
        subject = { id: 'pilot', label: 'EJECTED PILOT', pos: tmpSubjectPos, radiusM: 8 };
        const aglFt = Math.max(0, Math.round((ejection.state.pos.z - Math.max(0, groundAtFn(ejection.state.pos.x, ejection.state.pos.y))) / 0.3048));
        cameraSubjectLine = ejection.state.phase === 'landed'
          ? 'PILOT TOUCHDOWN · ENDING SORTIE…'
          : `${ejection.state.phase === 'chute' ? 'PARACHUTE DESCENT' : 'SEAT AND DROGUE'} · ${aglFt.toLocaleString('en-US')} FT AGL`;
      } else if (rig.mode === 'aircraft') {
        const list = listExternalAircraft();
        if (list.length > 0) {
          extAircraftIndex = ((extAircraftIndex % list.length) + list.length) % list.length;
          const item = list[extAircraftIndex]!;
          if (item.vel) toThreeAt(item.pos, item.vel, ahead, tmpSubjectPos);
          else toThree(item.pos, tmpSubjectPos);
          subject = { id: item.id, label: item.label, pos: tmpSubjectPos, radiusM: item.radiusM };
          const nm = (Math.hypot(item.pos.x - sim.state.pos.x, item.pos.y - sim.state.pos.y) / 1852).toFixed(1);
          const altFt = Math.round(item.pos.z / 0.3048).toLocaleString('en-US');
          cameraSubjectLine = `AIRCRAFT (${extAircraftIndex + 1}/${list.length}) · ${item.label} · ${nm} NM · ${altFt} FT`;
        } else {
          cameraSubjectLine = `ORBIT · ${spec.name.toUpperCase()}`;
        }
      } else if (rig.mode === 'ground') {
        const list = listExternalGround();
        if (list.length > 0) {
          extGroundIndex = ((extGroundIndex % list.length) + list.length) % list.length;
          const item = list[extGroundIndex]!;
          toThree(item.pos, tmpSubjectPos);
          subject = { id: item.id, label: item.label, pos: tmpSubjectPos, radiusM: item.radiusM };
          const nm = (Math.hypot(item.pos.x - sim.state.pos.x, item.pos.y - sim.state.pos.y) / 1852).toFixed(1);
          cameraSubjectLine = `SURFACE (${extGroundIndex + 1}/${list.length}) · ${item.label.toUpperCase()} · ${nm} NM`;
        } else {
          cameraSubjectLine = `CHASE · ${spec.name.toUpperCase()}`;
        }
      } else if (rig.mode === 'action') {
        actionTarget = resolveDesignatedSubject(ahead);
        if (actionTarget) {
          const nm = (drawPos.distanceTo(actionTarget.pos) / 1852).toFixed(1);
          cameraSubjectLine = `${actionEnlarged ? 'TARGET ZOOM' : 'LINE-OF-SIGHT'} · ${actionTarget.label.toUpperCase()} · ${nm} NM`;
        } else {
          cameraSubjectLine = `CHASE · ${spec.name.toUpperCase()}`;
        }
      } else if (rig.mode === 'tower') {
        towerInfo = nearestAirfieldTower();
        cameraSubjectLine = `TOWER · ${towerInfo.name}`;
      } else {
        const kt = Math.round(sim.state.data.cas / KT_MS);
        const ft = Math.round(sim.state.data.altitudeMsl / 0.3048).toLocaleString('en-US');
        const tag = rig.mode === 'flyby' ? 'FLY-BY' : rig.mode === 'rear' ? 'REAR' : rig.mode === 'orbit' ? 'ORBIT' : 'CHASE';
        cameraSubjectLine = `${tag} · ${spec.name.toUpperCase()} · ${kt} KT · ${ft} FT`;
      }

      rig.update(dt, drawPos, drawQ, {
        vel: velVec,
        subject,
        actionTarget,
        enlargedTarget: actionEnlarged,
        towerPos: towerInfo?.pos,
      });
    }
    hud.setCockpit(inCockpit() && !weaponCam);
    hud.setInstrumentsOnly(realism.hud === 'instruments-only');
    if (vista && vistaMove && vistaMove.length >= 2 && Number.isFinite(vistaMove[0]) && Number.isFinite(vistaMove[1])) {
      vista[0] = vista[0]! + vistaMove[0]! * dt;
      vista[1] = vista[1]! + vistaMove[1]! * dt;
    }
    if (vista) {
      const yaw = ((vista[3] ?? 0) * Math.PI) / 180;
      const pitch = ((vista[4] ?? 0) * Math.PI) / 180;
      camera.position.set(vista[0]!, vista[2]!, -vista[1]!);
      camera.lookAt(vista[0]! + Math.sin(yaw) * Math.cos(pitch), vista[2]! + Math.sin(pitch), -(vista[1]! + Math.cos(yaw) * Math.cos(pitch)));
      if (vista[5]) camera.rotateZ((-vista[5] * Math.PI) / 180);
      camera.updateMatrixWorld();
    }
    // Nothing is drawn closer to the camera than a couple of metres except at the runway or in the weapon camera, and a nearer 'near' plane
    // gives the distant ground twice the depth precision (less z-fighting on far roads and coast lines).
    {
      const wantNear = weaponCam ? 0.5 : sim.state.data.altitudeAgl < 40 ? 0.8 : 2.0;
      if (Math.abs(camera.near - wantNear) > 1e-3) {
        camera.near = wantNear;
        camera.updateProjectionMatrix();
      }
    }
    sky.position.copy(camera.position);
    focus.copy(vista ? camera.position : drawPos);
    moveSun(sim.state.time);
    {
      const camFwd = tmpSubjectPos.set(0, 0, -1).applyQuaternion(camera.quaternion);
      const wxNow = weather.info();
      const stormStrength = Math.max(wxNow.rain, wxNow.overcast * (weather.system.state.rain > 0.25 ? 0.85 : 0));
      const baseLayer = weather.system.state.layers[0];
      const cloudBaseM = baseLayer && baseLayer.cover > 0.05 ? baseLayer.baseM : 1400;
      const ltDt = params.get('lightning') === '1' ? Math.max(dt, 0.016) : paused || sim.state.crashed !== null ? 0 : dt;
      lightning.update(ltDt, camera.position, camFwd, stormStrength, cloudBaseM, groundAtFn, (distM, peak, relEn) => {
        tmpCamRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
        sound.thunder(distM, peak, relEn ? stereoPanFromRelEn(relEn.east, relEn.north, tmpCamRight) : 0);
      }, weather.system.storms);
      weather.setLightningFlash(lightning.flashIntensity);
    }
    if (snowGlow) weather.setGroundGlow(snowGlow.update(camera.position.x, -camera.position.z), dt);
    weather.update({ dt, warp, paused: paused || sim.state.crashed !== null, camera, viewportPx: renderer.domElement.height, focus });
    nightLights.update(camera.position, now / 1000);
    weather.auroraLight = nightSky.update(camera.position, now / 1000);
    if (post) {
      post.exposure = 1 + 1.5 * (1 - SKY_LIGHT.day);
      post.setFrameDt(dt);
      post.setCloudVeil(weather.cloudVeilColor, weather.cloudInterior * 0.58);
    }
    {
      const wxNow = weather.info();
      scene.environmentIntensity = (0.35 + 0.65 * SKY_LIGHT.day) * (1 - 0.35 * wxNow.overcast);
    }
    airfieldField.update(vista ? vista[0]! : sim.state.pos.x, vista ? vista[1]! : sim.state.pos.y, dt, weather.clock + now / 1000, (x, y) => {
      const w = weather.system.windAt(x, y, 8, sim.state.time, { aglM: 8, land: true });
      return { east: w.x, north: w.y };
    });
    const wxInfo = weather.info();
    const sNow = sim.state;
    wetReflUniforms.time.value = weather.clock + now / 1000;
    wetReflUniforms.rain.value = wxInfo.rain;
    {
      const radW = (wxInfo.windFromDeg * Math.PI) / 180;
      wetReflUniforms.wind.value.set(-Math.sin(radW) * wxInfo.windMs, Math.cos(radW) * wxInfo.windMs);
    }
    aircraftWeatherUniforms.rain.value = sNow.pos.z < 3200 ? wxInfo.rain : 0;
    if (loadedWorld && Math.abs(sNow.time - lastSiteHeightsS) >= 10) {
      lastSiteHeightsS = sNow.time;
      loadedWorld.streamer.keepHeightsNear(eng.strike.ground.filter((g) => !g.destroyed && (g.type.kind === 'sam' || g.type.kind === 'radar')).map((g) => g.pos));
    }
    const velXZ = vista ? { vx: vistaMove?.[0] ?? 0, vy: vistaMove?.[1] ?? 0 } : { vx: sNow.vel.x, vy: sNow.vel.y };
    const cullFwd = velVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
    if (loadedWorld && worldTerrain && worldBuildings) {
      const t0 = performance.now();
      loadedWorld.streamer.update(vista ? vista[0]! : sNow.pos.x, vista ? vista[1]! : sNow.pos.y, velXZ.vx, velXZ.vy);
      worldTerrain.update(camera.position);
      ocean.follow(
        seaWind.update(weather.system, seaWindAt(camera.position.x, -camera.position.z), dt), camera.position, dt,
        { windAt: seaFieldWindAt, groundAt: (x, y) => world.groundHeight(x, y) },
      );
      ocean.update(camera.position, oceanFrozen ?? now / 1000);
      seaSpray.update(camera.position);
      worldBuildings.update(camera.position, 8, 2, cullFwd, 2.5, SUN_DIRECTION);
      worldRoads?.update(camera.position, 1, cullFwd);
      bridgeView?.update(camera.position.x, camera.position.z, now / 1000, eng?.strike.ground ?? []);
      roadMap?.update(camera.position.x, -camera.position.z);
      worldTrees?.setSun(SUN_DIRECTION, wxInfo.sunVisible);
      worldTrees?.setWind(wxInfo.windFromDeg, wxInfo.windMs, weather.clock);
      if (eng) worldTrees?.setCraters(eng.strike.craters);
      worldTrees?.update(camera.position, 2, cullFwd);
      const spent = performance.now() - t0;
      worldMs += (spent - worldMs) * 0.1;
      worldMsWorst = Math.max(spent, worldMsWorst * 0.995);
    }
    worldGroundCover?.setWind(wxInfo.windFromDeg, wxInfo.windMs, weather.clock);
    if (worldTerrain) worldGroundCover?.setMaterials(worldTerrain.photoMaterials);
    worldGroundCover?.update(camera.position, 2, velXZ, cullFwd);
    roadside?.update(camera, renderer.domElement.height);
    if (grassCarpet) {
      const nEng = sNow.engines.length;
      const rhAvg = nEng > 0 ? sNow.engines.reduce((sum, e) => sum + e.reheat, 0) / nEng : 0;
      grassCarpet.update({
        camera: camera.position,
        aircraftPos: drawPos,
        aircraftVel: velXZ,
        thrust01: Math.max(sNow.lastInput.throttle, rhAvg * 1.45),
        windFromDeg: wxInfo.windFromDeg,
        windMs: wxInfo.windMs,
        clockS: weather.clock,
      });
    }

    if (battle && overlay) {
      overlay.update(battle, camera);
      drawSensorPanel();
    }
    combatView.update(eng, camera, renderer.domElement.height, ahead, now / 1000);
    steamPlumes?.update({
      x: vista ? vista[0]! : sim.state.pos.x,
      y: vista ? vista[1]! : sim.state.pos.y,
      nowS: now / 1000,
      scale: steamSeason * steamLevel,
      groundAt: groundAtFn,
      windAt: (x, y, z) => {
        const g = groundAtFn(x, y);
        const w = weather.system.windAt(x, y, z, sim.state.time, { aglM: Math.max(0, z - Math.max(g, 0)), land: g > 0 });
        return { x: w.x, y: w.y };
      },
    });
    combatView.updateNavalFire(navalGuns.projectiles, navalGuns.bursts, now / 1000);
    theaterAtmosphere.update(
      vista ? vista[0]! : sim.state.pos.x,
      vista ? vista[1]! : sim.state.pos.y,
      dt,
      now / 1000,
      groundWar.tracers,
      groundWar.bursts,
    );
    scarView.update(camera.position.x, -camera.position.z, now / 1000);
    combatView.updateCrews(ejection.active ? [...ejection.crew, ...crews.jumpers] : crews.jumpers, camera, sun, (x, y) => runwayTop(x, y) ?? drawnGroundAt(x, y), now / 1000);
    const flown = eng.time - airFiresAt; // after a crash the flight's clock stands still, but the wreck still falls and burns
    airFiresAt = eng.time;
    const inAir = combatView.updateAirFires(paused ? 0 : sim.state.crashed ? dt : Math.min(1, Math.max(0, flown)), camera, renderer.domElement.height);
    if (scarView.flames) {
      if (inAir) scarView.flames.set('fallen', inAir.upright);
      scarView.flames.update(now / 1000, camera);
      const far = (f: { x: number; z: number }): number => (f.x - camera.position.x) ** 2 + (f.z - camera.position.z) ** 2;
      combatView.lightFires(inAir?.lights.length ? [...scarView.flames.drawn, ...inAir.lights].sort((p, q) => far(q) - far(p)) : scarView.flames.drawn, now / 1000);
    }
    sunShadow.update(drawPos, Math.max(drawPos.y - groundHeight(drawPos.x, -drawPos.z), 0), SUN_DIRECTION);
    if (post && airfxLevel !== 'off') {
      // Hot air behind the engines, put on the screen as cones for the final pass (only those in view and hot enough).
      camera.updateMatrixWorld();
      const n = airfx.shimmerSources(model.root, sim.state, hazeRaw);
      hazeList.length = 0;
      for (let i = 0; i < n; i++) {
        const h = hazeRaw[i]!;
        const src = hazeSource(camera, h.pos, h.dir, h.strength, renderer.domElement.width, renderer.domElement.height, hazeOut[hazeList.length]);
        if (src) hazeList.push(src);
      }
      if (!(paused || sim.state.crashed)) hazeClock += dt;
      post.setHaze(hazeList, hazeClock);
    }
    // Hide exterior airframe hull while in F1 cockpit view on ported SF2 aircraft so the exterior canopy/dash never ghosts through the windscreen.
    const hideExteriorInPit = inCockpit() && !weaponCam && (spec.cockpit?.hideExteriorInCockpit ?? true);
    const prevModelVis = model.root.visible;
    if (hideExteriorInPit) model.root.visible = false;
    model.setPilotInside(inCockpit() && !weaponCam);
    if (post) {
      // Project sun direction to screen UV for optical corona & subtle anamorphic streak (fades naturally with clouds/dusk)
      const sunWorld = tmpSubjectPos.copy(camera.position).addScaledVector(SUN_DIRECTION, 50_000);
      sunWorld.project(camera);
      const camFwd = velVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
      const align = Math.max(0, camFwd.dot(SUN_DIRECTION));
      const wxGlare = weather.info().sunVisible * SKY_LIGHT.beam;
      const inFront = sunWorld.z < 1 && align > 0.25;
      // High up the air is thin: the sun is whiter and its glare is a small bright disc, not a wide brown-grey wash with a streak across the dark sky.
      const glareT = Math.min(Math.max((camera.position.y - 3000) / 12000, 0), 1);
      const glareThin = glareT * glareT * (3 - 2 * glareT);
      const glareStr = (inFront ? Math.pow((align - 0.25) / 0.75, 1.8) * wxGlare * 0.88 : 0) * (1 - 0.8 * glareThin);
      const glareWhite = 0.85 * glareThin;
      post.setSunGlare(
        sunWorld.x * 0.5 + 0.5, sunWorld.y * 0.5 + 0.5, glareStr,
        SUN_TINT.r + (1 - SUN_TINT.r) * glareWhite, SUN_TINT.g + (1 - SUN_TINT.g) * glareWhite, SUN_TINT.b + (1 - SUN_TINT.b) * glareWhite,
      );
      post.setCameraAndSun(camera, SUN_DIRECTION, wxGlare);
      post.setMotionBlur(paused || sim.state.crashed !== null || vista !== null ? 0 : activeMotionBlur);
      activeDynLights.length = 0;
      let dynIdx = 0;
      const rhMax = sNow.engines.reduce((m, e) => Math.max(m, e.reheat), 0);
      if (rhMax > 0.05 && sNow.data.altitudeAgl < 120 && dynIdx < dynLightsPool.length) {
        const l = dynLightsPool[dynIdx++]!;
        // Position exhaust light 16.5 m aft of CG behind the twin nozzles so it warms the tarmac/wake behind the tail rather than the fuselage
        tmpDynPos.set(0, -0.6, 16.5).applyQuaternion(drawQ).add(drawPos);
        const duskFactor = Math.max(0.18, Math.min(1.6, (1.05 - SKY_LIGHT.day) * 1.65));
        const pGain = 22 * rhMax * duskFactor;
        l.x = tmpDynPos.x;
        l.y = tmpDynPos.y;
        l.z = tmpDynPos.z;
        l.radius = 45 + 65 * rhMax;
        l.r = 1.0 * pGain;
        l.g = 0.52 * pGain;
        l.b = 0.16 * pGain;
        activeDynLights.push(l);
      }
      let flareCount = 0;
      for (const d of eng.b.decoys) {
        if (flareCount >= 3 || dynIdx >= dynLightsPool.length) break;
        if (d.kind !== 'flare') continue;
        toThree(d.pos, tmpDynPos);
        if (tmpDynPos.distanceToSquared(camera.position) > 1200 * 1200) continue;
        const l = dynLightsPool[dynIdx++]!;
        l.x = tmpDynPos.x;
        l.y = tmpDynPos.y;
        l.z = tmpDynPos.z;
        l.radius = 120;
        l.r = 95;
        l.g = 76;
        l.b = 48;
        activeDynLights.push(l);
        flareCount++;
      }
      for (const mList of [eng.missiles, eng.samDefense.missiles] as const) {
        for (const m of mList) {
          if (dynIdx >= dynLightsPool.length) break;
          toThree(m.st.pos, tmpDynPos);
          if (tmpDynPos.distanceToSquared(camera.position) > 1500 * 1500) continue;
          const l = dynLightsPool[dynIdx++]!;
          l.x = tmpDynPos.x;
          l.y = tmpDynPos.y;
          l.z = tmpDynPos.z;
          l.radius = 95;
          l.r = 76;
          l.g = 42;
          l.b = 14;
          activeDynLights.push(l);
        }
      }
      post.setDynamicLights(activeDynLights);
    }
    gpuSection('horizon-shadow');
    horizonShadow?.update(camera.position.x, -camera.position.z, SUN_DIRECTION, dt);
    nightSky.render(renderer);
    gpuSection('env-probe');
    refreshEnvironment(wxInfo.overcast, now);
    if (post && !airOff) {
      const camE = camera.position.x;
      const camN = -camera.position.z;
      // The steady wind over the ridges: gusts would make the drifting mist jump about.
      const ridge = weather.system.meanWind(400);
      post.setAirFrame({
        heights: horizonShadow,
        windE: ridge.east,
        windN: ridge.north,
        tempC: weather.system.sampleAt(camE, camN, 400, 0).temperatureC,
        snowlineM: activeClimate.snowlineM,
        visibilityM: hazeVisibilityM(fog.density),
        clock: weather.clock,
      });
      const low = weather.system.meanWind(30);
      const lowTemp = weather.system.sampleAt(camE, camN, 30, 0).temperatureC;
      updateSnowDrift(low.east, low.north, airOn ? snowPlumeAmount(Math.hypot(low.east, low.north), lowTemp) : 0, dt);
    }
    gpuSection('clouds');
    weather.renderClouds(renderer, camera, post?.wantsSkyMirror ?? false);
    post?.setClouds(weather.cloudPicture?.depth ?? null);
    trailView?.update(sim.state.time, pixelScale(renderer.domElement.height, camera.fov), camera.position, weather.cloudPicture);
    gpuSection('world');
    post?.begin();
    post?.beginWorld(camera);
    const useCockpitMask = inCockpit() && !weaponCam && Boolean(cockpit?.hasOcclusionMask);
    if (useCockpitMask) {
      const prevAuto = renderer.autoClear;
      renderer.clear(true, true, false);
      cockpit!.renderOcclusionMask(renderer);
      renderer.autoClear = false;
      renderer.render(scene, camera);
      renderer.autoClear = prevAuto;
    } else {
      renderer.render(scene, camera);
    }
    post?.endWorld(camera);
    camera.updateMatrixWorld();
    tmpCamRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    const cameraAlong = rig.mode !== 'flyby' && rig.mode !== 'tower' && !weaponCam && !vista;
    sound.engines({
      dt: paused ? 0 : dt * warp, engines: sim.state.engines, tasMs: sim.state.data.tas, alphaRad: sim.state.data.alpha, betaRad: sim.state.data.beta,
      altitudeM: sim.state.pos.z, nz: sim.state.data.nz, humidity: 0.7, inCockpit: inCockpit() && !weaponCam,
      cameraAlong, alive: !sim.state.crashed && !ejection.active, warp,
      others: otherJets(eng), distanceM: camera.position.distanceTo(model.root.position),
      ears: {
        pos: { x: camera.position.x, y: -camera.position.z, z: camera.position.y },
        vel: cameraAlong && !sim.state.crashed && !ejection.active ? sim.state.vel : STILL,
        right: { x: tmpCamRight.x, y: -tmpCamRight.z, z: tmpCamRight.y },
      },
    });
    model.root.visible = prevModelVis;
    if (inCockpit() && !weaponCam) {
      post?.captureGlow();
      post?.begin();
      gpuSection('cockpit');
      cockpit!.render(renderer);
    }
    post?.finish();
    gpuTimer?.endFrame();
    const waypoints: WaypointMarker[] = [];
    const wpQuery: WaypointQuery = {
      playerPos: sim.state.pos,
      homeAirfield: homeNow(),
      groundAt: groundAtFn,
      mission: activeMission,
      hostilitiesOpen: Boolean(warNow()?.hostilitiesOpen),
      reconConfirmed,
      groundTargets: eng.strike.ground,
      airTargets: eng.targets,
      designatedAirId: eng.designatedId,
      hasAgOrdnance: eng.strike.bombsOnBoard().length > 0 || eng.agMissilesOnBoard().length > 0,
      rangeEnabled: params.get('range') !== '0',
      hidden: intel.hidden,
      customWaypoints: plannedWaypoints.length >= 2 ? plannedWaypoints : undefined,
      help: helpCall,
      sent: exercise?.steerTo(),
    };
    const nextWp = activeWaypoint(wpQuery);
    const fullRoute = buildWaypointRoute(wpQuery, diversionAirfields);
    navigatorSteer = steerForNavigator(nextWp, fullRoute[nextWp.index]);
    if (navigatorSteer && activeMission) {
      const plan = nextWp.code === 'RTB' ? undefined : plannedWaypoints.find((w) => w.code === nextWp.code);
      const cruiseKt = activePackagePlan?.flights.find((f) => f.isPlayer)?.cruiseKt ?? 480;
      const leg = legSpeed(fullRoute, nextWp, sim.state.pos, sim.state.data.groundSpeed, cruiseKt, warNow()?.hostilitiesOpen ? tickState.latestPackageTot?.timeToTotS ?? null : null);
      navigatorSteer = { ...navigatorSteer, ...leg, ...(plan && plan.altitudeFt > 0 ? { altFt: plan.altitudeFt } : {}) };
    }
    lastWaypointHeadingRad = Math.atan2(nextWp.pos.x - sim.state.pos.x, nextWp.pos.y - sim.state.pos.y);
    lastWaypointLabel = `WP ${nextWp.index}/${nextWp.total} ${nextWp.label}`;
    lastActiveWaypointIdx = nextWp.code === 'ALT'
      ? -1
      : wingmanBriefRoute.length >= 2
        ? Math.min(wingmanBriefRoute.length - 1, Math.max(0, nextWp.index))
        : 0;
    if (activeMission && nextWp.objectiveComplete && !rtbAnnounced && manualWaypointIndex === null) {
      rtbAnnounced = true;
      hud.flash(`OBJECTIVE COMPLETE! NEXT WAYPOINT → ${nextWp.label} (Press Shift+N to skip RTB)`, now, 8000);
    }
    if (realism.waypoints === 'full') {
      waypoints.push({
        label: `WP ${nextWp.index}/${nextWp.total} · ${nextWp.label}`,
        pos: nextWp.pos,
        color: nextWp.color,
        primary: true,
      });
    }
    weaponHud.draw(eng, camera, params.get('hud') === '0' || hud.isHelpOpen(), bomber, inCockpit() && !weaponCam, {
      hudMode: realism.hud,
      waypoints,
      packageTot: tickState.latestPackageTot,
    });
    crewComms.setTopOffset(weaponHud.topBarBottomPx > 0 ? weaponHud.topBarBottomPx + 8 : 16);
    kneeboard.setNvis(cockpitNvis);
    kneeboard.update({
      simTimeS: sim.state.time,
      pos: sim.state.pos,
      fuelKg: sim.state.fuelKg,
      fuelCapKg: missionCapKg,
      storesDragM2: storesEffect(eng.stores).dragAreaM2,
      spec,
      missionTitle: activeMission ? `${activeMission.kind}: ${activeMission.title}` : `${activePack.freeFlightArea} Sortie`,
      callsign: activePackagePlan?.flights.find((f) => f.isPlayer)?.callsign ?? (spec.role?.defaultCallsign ?? 'VULCAN 1').toUpperCase(),
      bullseye: ICELAND_BULLSEYE,
      waypoints: wingmanBriefRoute,
      activeWaypointIdx: lastActiveWaypointIdx,
      packageTot: tickState.latestPackageTot,
      packageCallsigns: (activePackagePlan?.flights ?? []).map((f) => ({
        role: f.role.toUpperCase(),
        callsign: f.callsign,
        aircraft: f.aircraftLabel,
      })),
      runways: simRunways,
      homeAirfieldId: homeAirfield.id,
    }, now);
    const fogOrMapNeeded = theaterMap.visible || sim.state.time - lastFogBgUpdateS >= 1.0;
    if (fogOrMapNeeded) {
      mapActiveGciIds.clear();
      for (const s of computeActiveNatoGci()) mapActiveGciIds.add(s.id);
      mapIadsAirIds.clear();
      {
        for (const tr of eng.natoIads.tracks(sim.state.time)) mapIadsAirIds.add(tr.targetId);
        for (const tc of awacs.trackedContacts()) if (tc.team === 'red') mapIadsAirIds.add(tc.id);
      }
      const mapRenderOpts = {
        state: sim.state,
        simTimeS: sim.state.time,
        groundAt: groundAtFn,
        radar: eng.radar,
        rwr: eng.rwr,
        groundTargets: eng.strike.ground,
        airTargets: eng.targets,
        designatedGroundUid: eng.strike.designatedUid,
        mission: activeMission,
        routeWaypoints: plannedWaypoints.length >= 2 ? plannedWaypoints : undefined,
        weather: weather.system,
        friendlyAirfieldIds: friendlyAirfieldIdSet,
        fogOfWar: realism.waypoints === 'off',
        activeGciIds: mapActiveGciIds,
        authoritativeSensors: true,
        iadsAirIds: mapIadsAirIds,
        trailAirIds: eng.trailsInSight(),
        playerVisualRadiusM: 12_000 * daylightVisualFactor(eng.b.env.sunDir.z, false),
        envLos: losTerrain,
        awacsOrbits: activeAwacsOrbits ?? undefined,
        qraAlerts: eng.qra.getAlerts(),
      };
      if (theaterMap.visible) {
        theaterMap.render(mapRenderOpts);
        lastFogBgUpdateS = sim.state.time;
      } else {
        theaterMap.updateFogOnly(mapRenderOpts);
        lastFogBgUpdateS = sim.state.time;
      }
      if (activeCampaign && !quickCombat && sim.state.time - lastIntelLookS >= 1) {
        lastIntelLookS = sim.state.time;
        intel.look({
          contacts: theaterMap.heldContacts(), ground: eng.strike.ground, air: eng.targets, los: losTerrain,
          daylight: daylightVisualFactor(eng.b.env.sunDir.z, false), trackedAir: mapIadsAirIds,
        });
        const civil = civilWatch.look({
          ground: eng.strike.ground, eye: sim.state.pos, los: losTerrain, daylight: daylightVisualFactor(eng.b.env.sunDir.z, false),
          designatedUid: eng.strike.designatedUid, hasPod: eng.wso.status.hasPod, armed: eng.trigger === 'ground',
        });
        for (const uid of civil.identified) intel.reveal(uid);
        for (const text of civil.said) crewComms.emit({ callsign: eng.wso.profile.callsign, text, spoken: text, priority: 'normal' }, now);
      }
    }
    cameraBar.update({
      visible: params.get('hud') !== '0' && !endAsked && !theaterMap.visible && !vista && !hud.isHelpOpen(), // the H menu's settings reach the bottom of the screen
      activeId: cameraModeToBarId(rig.mode, weaponCam !== null, actionEnlarged),
      subjectLine: cameraSubjectLine,
      canCycle: !weaponCam && !ejection.active && (rig.mode === 'aircraft' || rig.mode === 'ground'),
      hasWeapon: eng.missiles.some((m) => !m.done) || eng.strike.bombs.length > 0,
      hasTarget: eng.targets.some((t) => !t.down) || eng.strike.ground.some((g) => !g.destroyed && !g.type.scoring && !isIdleBridge(g)),
      cockpitLocked,
    });
    greyOutEl.style.opacity = inCockpit() && gPhys.greyOut > 0.01 && !sim.state.crashed ? gPhys.greyOut.toFixed(3) : '0';
    hud.update(sim.state, { fps, simRate: stepRunner.simRate, paused, demo: demoActive, cameraMode: rig.mode, warp, buildId: __BUILD_ID__, weather: weather.info().label, damage: inCockpit() ? [] : damageWords, autopilot: autopilot.badge() }, now); // in the cockpit the head-up display says it
    perfCpu.push(performance.now() - perfT0);
    perfOverlay?.update(now, {
      frames: perfFrames,
      cpu: perfCpu,
      gpu: perfGpu,
      gpuNote: gpuTimer?.lastError ? `GPU timing failed: ${gpuTimer.lastError}` : gpuNote,
      drawW: renderer.domElement.width,
      drawH: renderer.domElement.height,
      calls: renderer.info.render.drawCalls,
      triangles: renderer.info.render.triangles,
      tier: gfxInitialProfile.tier,
    });
    if (!api.ready) {
      hiddenFrames++;
      if (hiddenFrames === 1 && params.get('prep') !== '0') {
        void prepareViews().catch((e: unknown) => console.warn('Could not prepare every shader:', e)).then(() => requestAnimationFrame(frame));
        return;
      }
      if (hiddenFrames >= HIDDEN_FRAMES) {
        api.ready = true;
        $('loading').classList.add('done');
      }
    }
    requestAnimationFrame(frame);
  };
  /** Frames drawn behind the loading screen: some passes (the mirror, the anti-aliasing) only start once there is an earlier picture. */
  const HIDDEN_FRAMES = 4;
  let hiddenFrames = 0;
  /** Build the drawing programs of the world and the cockpit behind the loading screen, the ones not in view too. */
  const prepareViews = async (): Promise<void> => {
    const t0 = performance.now();
    $('loading').textContent = 'Preparing the graphics…';
    const target = renderer.getRenderTarget();
    const samples = airfieldField.samples();
    scene.add(samples);
    post?.beginScene();
    const world = prepareShaders(renderer, scene, camera).finally(() => airfieldField.dropSamples(samples));
    post?.beginOverlay();
    const inside = cockpit?.prepare(renderer);
    renderer.setRenderTarget(target);
    await Promise.all([world, inside]);
    if (pipes) console.log(`prepared in ${(performance.now() - t0).toFixed(0)} ms`);
  };
  requestAnimationFrame(frame);
}

boot().catch((e: unknown) => {
  console.error(e);
  fatal(e instanceof AircraftDataError || e instanceof DataFileError || e instanceof LoadoutError ? e.message : `Something went wrong while starting:\n\n${e instanceof Error ? e.message : String(e)}`);
});
