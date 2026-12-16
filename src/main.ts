import {
  AgXToneMapping, DirectionalLight, FogExp2, HemisphereLight, NoToneMapping, PerspectiveCamera, Quaternion, Scene, Vector3,
} from 'three';
import { PMREMGenerator, WebGPURenderer } from 'three/webgpu';
import { Raycaster as ProbeRaycaster, Vector3 as ProbeVec } from 'three';
import terrainMeta from '../content/terrain/keflavik/meta.json';
import heightUrl from '../content/terrain/keflavik/height.f32?url';
import { aircraftById, aircraftLibrary, aircraftModelUrl } from './data/aircraft';
import { AircraftDataError } from './data/aircraftLoader';
import { DataFileError } from './data/dataErrors';
import { damageWarnings } from './cockpit/damageWarnings';
import { targetLibrary, targetModelUrl } from './data/targets';
import { weaponLibrary } from './data/weapons';
import { buildGroundRange, groundContent } from './data/ground';
import { difficultyById, type DifficultyId } from './campaign/theater';
import {
  DEV_CAMPAIGN_STAGES, activeSovietAirhead, activeSovietFighterAirhead, buildStrikePackage, buildTheaterAto,
  computeAwacsOrbits, computeSovietCapZones, QUICK_COMBAT_FRONT_X_M, createCampaignAtStage, createQuickCombatTheatre,
  friendlyNatoAirfields, generateMissions, generateQuickCombatMissions, isKievAlive, isQuickCombatFlight,
  isQuickCombatMissionId, loadSavedCampaign, natoAirLiveCounts, newCampaign, resolveCampaignTurn, saveCampaign,
  sovietAirLiveCounts, spawnCampaignRampAircraft, spawnCampaignWorldTargets, squadronCanFlyWingman,
  type AwacsOrbitPlan, type CampaignState, type DevCampaignStageId, type GeneratedMission, type SortieReport, type StrikePackagePlan,
} from './campaign/engine';
import { calculateLegFuelBurnKg, evaluateMissionFuel, missionFuelCapacityKg } from './campaign/fuelPlan';
import { buildCampaignAtmospherePlan, buildFreeFlightAtmospherePlan } from './campaign/atmospherePlan';
import { fitFor } from './data/countermeasures';
import { loadBinary } from './data/binary';
import {
  AwacsController, CrashSequence, CruiseAutopilot, DEFAULT_WEATHER_ID, EjectionSequence, Engagement, GroundWarSystem, ICELAND_GCI_SITES, LoadoutError, NavalGunSystem, PLAYER, RadioChatterDirector, StrikePackageDirector, TerrainFollower, WINGMAN, WingmanDirector, bomberStatus, buildCampaignAirTraffic, overspeedWarning, rippleWords, attitudeFromEuler, SIM_DT, WEATHER_PRESETS, angleBetween, length, loadoutEffect, makeSensorCheck, makeTakeoffPilot, makeTerrainWorld,
  neutralInput, parseDem, racetrackState, resolveLoadout, runwayFrame, startAirborne, startOnRunway, storesEffect, storesToDraw, sub, syncPlayer, tasFromKias,
  qRotate, sovietBranchForGroundType, trackLength, trimThrottle, turnRadius, weatherField, weatherPreset, windFavouredDirection, generateWeatherMap,
  type AiRunwayRef, type AwacsRequest, type AwacsStepInput, type Battlespace, type CombatEvent, type PackageTotSnapshot, type QraBaseConfig, type Vec3, type ControlInput, type LosTerrain, type Racetrack, type RunwaySpec, type Simulation, type WingmanOrder, type World, type WsoOrder,
  describeBlow,
} from './sim';
import { CREW_ALERTNESS, type CrewAlertnessId } from './sim/ai/senses';
import { daylightVisualFactor } from './sim/sensors/observe';
import {
  CHOICE_PARAMS, DEFAULT_AIRFIELD, KT_MS, applyChoice, applyGraphicsParam, choiceFromParams, describeChoice, fuelKgFor, placeById, realismForChoice, showsMissionScreen, startAltitudeMslM,
  parseTargetChoice, startSpeedKt, type LoadoutCard, type TargetCard,
} from './mission/mission';
import { describeRealism } from './mission/realism';
import { buildWaypointRoute, findPrimaryObjectiveTarget, reconOverflightRadiusM, resolveActiveWaypoint, type DiversionAirfield } from './mission/waypoints';
import { buildDefaultMissionRoute, summarizeRouteLegs, type PlannedWaypoint } from './mission/routePlan';
import { createLandingTracker, findNearestFriendlyAirfield, stepLandingCompletion, type FriendlyAirfieldRef } from './mission/landing';
import { SortieLog, formatMissionTime, type SortieEndReason } from './mission/debrief';
import { TacviewRecorder } from './mission/tacviewTape';
import { confirmEndMission, loadSavedChoice, saveChoice, showMissionScreen, type WorldInfo } from './ui/missionScreen';
import { createGraphicsPanel } from './ui/graphicsPanel';
import { resolveGraphicsProfile, isFoliageTier, type FoliageTier, type GraphicsOverrides, type GraphicsTier } from './mission/graphics';
import { getCachedBenchmark, runHardwareBenchmark } from './render/hardwareBenchmark';
import { showMissionBriefing } from './ui/missionBriefing';
import { showDetailedDebriefModal } from './ui/debriefModal';
import { CameraHudBar, cameraModeToBarId, type CameraBarAction } from './ui/cameraBar';
import { getConnectedSaveDir, recordTurnAutosave, writeDiskSave } from './campaign/saves';
import { KeyboardControls, type KeyEvent } from './input/keyboard';
import { GamepadControls } from './input/gamepad';
import { buildAircraftModel } from './render/aircraftModel';
import { AirfieldField } from './render/airfieldField';
import { TheaterAtmosphereView } from './render/theaterAtmosphere';
import { airfieldById, airfields, allRunways } from './data/airfields';
import { CameraRig, type CameraMode, type CameraSubject } from './render/cameras';
import { CockpitView, type CockpitPreset } from './render/cockpit/cockpitView';
import type { CockpitContext, NavLightMode } from './render/cockpit/mfd';
import { loadHull } from './render/hull';
import { preloadWeaponModels } from './render/weaponModels';
import { modelOrientation, toThree } from './render/frames';
import { BlobShadow } from './render/shadow';
import { SunShadow, type ShadowQuality } from './render/sunShadow';
import { HORIZON, SKY_LIGHT, SUN_DIRECTION, SUN_TINT, makeEnvironmentCloudDome, makeSky, setPhysicalSky, setPlanetCurvature, setSun, updateSkyViewLut } from './render/sky';
import { DEFAULT_TIME_OF_DAY_ID, clockText, hourAfter, parseHour, sunPosition, timeOfDayPreset } from './sim/timeOfDay';
import { MARCH_1986_SEASON } from './sim/season';
import { SteamPlumes } from './render/steamPlumes';
import { WeatherRig, seaStateFromWeather, type CloudQuality } from './render/weatherRig';
import { buildTerrain } from './render/terrain';
import { Ocean, type OceanQuality } from './render/ocean';
import { HAZE_STRENGTH, createGroundHazeFogNode, installGroundHaze } from './render/groundHaze';
import { runwayApproaches } from './cockpit/hits';
import { seaStateFromBeaufort } from './render/oceanSpectrum';
import { cascadeFields } from './render/oceanFftMath';
import { WorldBuildings } from './render/worldBuildings';
import { NightLights } from './render/nightLights';
import { LightningSystem } from './render/lightning';
import { WorldRoads } from './render/worldRoads';
import { WorldTrees } from './render/worldTrees';
import { WorldGroundCover } from './render/worldGroundCover';
import { GrassCarpet } from './render/grassCarpet';
import { buildAirfieldSurfaceMask } from './world/airfieldMask';
import { sceneryFromParams } from './world/scenery';
import { WorldTerrain } from './render/worldTerrain';
import { HorizonShadow } from './render/horizonShadow';
import { Hud } from './ui/hud';
import { SensorOverlay } from './render/sensorOverlay';
import { CombatView } from './render/combatView';
import { PostFx, postSupported, recommendedMsaaSamples, type AoQuality } from './render/postfx';
import { msaaUniforms } from './render/tsl/noiseNodes';
import { GpuTimer, gpuSection } from './render/gpuTimer';
import { FrameTimes, SectionTimes } from './render/perfBudget';
import { PerfOverlay } from './ui/perfOverlay';
import { wetReflUniforms } from './render/wetReflection';
import { HAZE_MAX, hazeSource, type HazeSource } from './render/heatHaze';
import { AirEffects, type AirEffectsLevel } from './render/airEffects';
import { humidityFromWeather } from './sim/airEffects';
import { WeaponHud, type WaypointMarker } from './ui/weaponHud';
import { TheaterMap } from './ui/theaterMap';
import { WsoMenu } from './ui/wsoMenu';
import { CrewComms, voiceTrafficLabel } from './ui/crewComms';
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
import { collectCampaignSortieReport } from './app/debriefCollector';
import { routeCombatEvent } from './app/combatEventRouter';
import { dispatchBomberCommand } from './app/bomberCommands';
import { dispatchKeyEvent } from './app/inputDispatcher';
import { createFixedStepRunner, stepSimulationTick, type SimulationTickState } from './app/frameLoop';
import { LocalSessionTransport } from './app/sessionTransport';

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
  // The world data starts loading straight away, while the quick-start screen is on show, so it is usually ready by the time Fly is pressed.
  const worldParam = new URLSearchParams(location.search).get('world');
  const worldLoad: Promise<LoadedWorld | null> = worldParam === '0' ? Promise.resolve(null) : loadWorld(new ScriptBlobSource(worldParam ?? './world/'));
  worldLoad.catch(() => undefined); // a failure is reported where the load is awaited below

  // ---- Content (checked before the screen, so a broken data file is reported straight away) ----
  const aircraft = aircraftLibrary();
  const weapons = weaponLibrary();
  const targets = targetLibrary();
  // Flares and chaff (CM1): look the cartridges up now, so a broken file stops the game here with a message saying which.
  const targetCm = new Map([...targets.values()].map((t) => [t.id, fitFor(t.countermeasures, `The target file content/targets/${t.id}/target.json`)]));
  const drone = targets.get('drone')!;
  const targetCards = buildTargetCards(targets);
  const loadoutsFor = (acId: string) => buildLoadoutCards(aircraft, weapons, acId);

  // The quick-start screen (aircraft, weather, start, loadout, fuel, graphics) writes its choices as the same address options the game has
  // always had, so a link with options and a click on the screen do the same thing. `?menu=0` skips the screen (the tools use it).
  const address = new URLSearchParams(location.search);
  // Developer URL shortcut: `?stage=stage-2-hot-bieg` jumps directly to that campaign stage!
  const devStageParam = address.get('stage');
  if (devStageParam && DEV_CAMPAIGN_STAGES.some((s) => s.id === devStageParam)) {
    const devCmp = createCampaignAtStage(devStageParam as DevCampaignStageId, 'normal');
    saveCampaign(devCmp);
  }
  const { showScreen, params, plannedWaypoints, customLoadout } = await runPreFlightFlow({
    address,
    worldLoad,
    weapons,
    targets,
    targetCards,
    loadoutsFor,
  });
  const mission = choiceFromParams(params);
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
      : loadSavedCampaign() ?? newCampaign(realism.enemySkill);
    activeCampaign.difficulty = realism.enemySkill;
    const generated = quickCombat ? generateQuickCombatMissions(activeCampaign) : generateMissions(activeCampaign);
    activeMission = generated.find((m) => m.id === mission.campaign) ?? generated[0] ?? null;
    // Apply the pilot's edited IP & attack axis from the Mission Briefing map so Start-at-IP & Shift+N honor it!
    const customIp = plannedWaypoints.find((w) => w.kind === 'ip');
    if (activeMission && customIp) {
      activeMission = { ...activeMission, ipX: customIp.x, ipY: customIp.y };
    }
  }
  const spec = aircraftById(mission.aircraft);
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
  const targetChoice = parseTargetChoice(mission.target);
  const targetSpec = targetChoice ? targets.get(targetChoice.id) ?? null : null;
  const loadoutNote = params.has('load') && loadout && loadout.id !== params.get('load') ? `Loadout "${params.get('load')}" is not flyable yet; using ${loadout.name}` : null;
  // Time compression. `?warp=` sets the start value; Alt+T and Alt+R change it in flight (SF2 steps: x2, x4, x8, back to x1).
  let warp = Math.max(0.1, Math.min(20, Number(params.get('warp') ?? 1)));
  const WARP_STEPS = [2, 4, 8, 1];

  // ---- Weather ----
  // During campaigns, weather is rolled randomly per turn by the campaign engine (no manual override).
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
  const basePreset = weatherPreset(weatherId)!;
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
  // Generate a plausible 2D synoptic Iceland & GIUK Gap weather map anchored to the departure airfield's chosen/rolled weather.
  // Clear/Fair takeoff puts Keflavik in a clear ridge with real frontal rain bands & showers downrange to fly into!
  const anchorApt = airfieldById(mission.airfield) ?? airfieldById(DEFAULT_AIRFIELD)!;
  const wxSeed = activeCampaign
    ? activeCampaign.seed + activeCampaign.turn * 1013
    : params.has('wxseed')
      ? Number(params.get('wxseed')) || 1986
      : params.has('wxt')
        ? 1986
        : Math.floor(Date.now() % 1_000_000) || 1986;
  const synopticMap = params.get('synoptic') === '0'
    ? null
    : generateWeatherMap({ seed: wxSeed, anchorPreset: weatherId, anchorEastM: anchorApt.x, anchorNorthM: anchorApt.y });
  const weather = new WeatherRig({
    preset: weatherId, ...seaOverride, clouds: cloudQuality, rain: params.get('rain') !== '0',
    frozenS: params.has('wxt') ? Number(params.get('wxt')) : null,
    weatherMap: synopticMap,
  });
  const windSim = params.get('windsim') !== '0';
  const windFn = windSim ? (x: number, y: number, z: number, t: number, g: { aglM: number; land: boolean }) => weather.system.windAt(x, y, z, t, g) : undefined;

  // ---- Airfield and world ----
  // The whole-country world (all of Iceland: terrain tiles, satellite photos, every building) lives in a `world` folder next to the
  // game. If it is missing the game falls back to the small built-in Keflavik terrain. `?world=0` forces that fallback.
  const loadedWorld = await worldLoad;
  // The airfield the flight starts from (Keflavik unless the screen or `?apt=` says another; without the world folder only Keflavik has scenery), and
  // its longest runway, which the tower camera, the map and the first look at the scenery are set up round. Every runway in the country is in the sim.
  const homeAirfield = (loadedWorld ? airfieldById(mission.airfield) : undefined) ?? airfieldById(DEFAULT_AIRFIELD)!;
  const mainRunway: RunwaySpec = homeAirfield.runways.reduce((a, b) => (runwayFrame(b).length > runwayFrame(a).length ? b : a));
  const rw = runwayFrame(mainRunway);
  const countryRunways = loadedWorld ? allRunways() : homeAirfield.runways;
  // Where the flight starts: on the runway, over a free-flight start place (`at=<place>`), or in-flight 15 NM inbound to the campaign objective (`at=ip`).
  const airPlace = resolveAirStartPlace(mission, activeMission, homeAirfield, Boolean(loadedWorld));
  const startX = airPlace ? airPlace.x : homeAirfield.x;
  const startY = airPlace ? airPlace.y : homeAirfield.y;
  let world: World;
  if (loadedWorld) {
    world = makeTerrainWorld(loadedWorld.heights, countryRunways, windFn);
    // The fine height tiles around the start must be in before the aircraft is placed on the ground. (The runway's too, for the airfield and windsocks.)
    $('loading').textContent = airPlace ? `Loading Iceland around ${airPlace.name}…` : `Loading Iceland around ${homeAirfield.name}…`;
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
      ...(requiredLimits ? { requiredLimits } : {}),
      ...(perfOn ? { trackTimestamp: true } : {}),
    });
    await renderer.init();
  } catch {
    try {
      renderer = new WebGPURenderer({ antialias: !wantPost, powerPreference: 'high-performance', ...(perfOn ? { trackTimestamp: true } : {}) });
      await renderer.init();
    } catch {
      throw new Error('This browser could not start 3D graphics (WebGPU or WebGL2). Try a recent Chrome, Edge, Firefox or Safari with hardware acceleration turned on.');
    }
  }
  renderer.toneMapping = wantPost ? NoToneMapping : AgXToneMapping;
  const initResScale = params.has('resscale') ? Math.max(0.5, Math.min(1, Number(params.get('resscale')))) : gfxInitialProfile.resolutionScale;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, Number(params.get('pr') ?? gfxInitialProfile.maxDpr)) * initResScale);
  // Drawing counts are reset once per frame (not per render call), so stats() covers the world and the cockpit together.
  renderer.info.autoReset = false;
  renderer.setSize(window.innerWidth, window.innerHeight);
  $('view').appendChild(renderer.domElement);
  // The graphics profile (tier plus the H-menu choices) decides; an address option of 0 still forces a feature off.
  const aoParam = params.get('ao');
  const initAoQuality: AoQuality = aoParam === '0' || aoParam === 'off'
    ? 'off'
    : aoParam === 'medium' || aoParam === 'high' || aoParam === 'ultra' ? aoParam : gfxInitialProfile.ao;
  if (params.get('wetrefl') === '0' || !gfxInitialProfile.wetReflections) wetReflUniforms.on.value = 0; // Build G3: wet-ground reflections off
  const taaOn = params.get('taa') !== '0' && gfxInitialProfile.taa;
  const msaaSamples = params.has('msaa')
    ? Number(params.get('msaa'))
    : recommendedMsaaSamples(taaOn, renderer.domElement.width, renderer.domElement.height);
  msaaUniforms.samples.value = msaaSamples;
  const post = wantPost
    ? PostFx.create(renderer, {
      bloom: params.get('bloom') !== '0' && gfxInitialProfile.bloom,
      samples: msaaSamples,
      haze: params.get('haze') !== '0',
      aoQuality: initAoQuality,
      taa: taaOn,
      autoExposure: params.get('autoexp') !== '0' && gfxInitialProfile.autoExposure,
      seaReflections: params.get('searefl') !== '0' && gfxInitialProfile.seaReflections,
      ...(params.has('bloomstr') ? { bloomStrength: Number(params.get('bloomstr')) } : {}),
    })
    : null;

  const scene = new Scene();
  const fog = new FogExp2(HORIZON, 0.000048);
  scene.fog = fog;
  scene.fogNode = createGroundHazeFogNode();
  const sky = makeSky();
  scene.add(sky);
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
        : 'normal';
  const sunShadow = new SunShadow(renderer, sun, shadowQuality);
  // The sea follows the weather: the same wind, and the swell the weather brings (see the weather options above).
  const seaState = seaStateFromWeather(weather.system.state);
  const oceanQuality = (['low', 'medium', 'high'].includes(params.get('oceanq') ?? '') ? params.get('oceanq') : 'medium') as OceanQuality;
  const ocean = new Ocean(seaState, oceanQuality, renderer, params.get('oceanfft') !== '0', weather.uniforms);
  weather.attach({ scene, sun, hemi, fog, sky, ocean });
  const oceanFrozen = params.has('seat') ? Number(params.get('seat')) : null;
  // How much scenery to draw: the graphics level picks a tier; `?scenery=low|medium|high` overrides it.
  const scenery = sceneryFromParams(params);
  let worldTerrain: WorldTerrain | null = null;
  let horizonShadow: HorizonShadow | null = null;
  let worldBuildings: WorldBuildings | null = null;
  let worldRoads: WorldRoads | null = null;
  let worldTrees: WorldTrees | null = null;
  let worldGroundCover: WorldGroundCover | null = null;
  let grassCarpet: GrassCarpet | null = null;
  const activeAirfields = loadedWorld ? airfields() : [homeAirfield];
  const airfieldExclusions = activeAirfields.map((a) => ({ x: a.x, y: a.y, radiusM: a.radiusM + 900 }));
  const airfieldMask = buildAirfieldSurfaceMask(activeAirfields, DEFAULT_AIRFIELD, !loadedWorld);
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
    worldTerrain = new WorldTerrain(loadedWorld, world, ocean, renderer.getMaxAnisotropy(), {
      relief: Number(params.get('relief') ?? 0.7),
      detail: Number(params.get('detail') ?? 1),
      reach: scenery.terrainReach,
      delight: Number(params.get('delight') ?? 0.85),
      // Build C2: 20 m height detail in the lighting near the aircraft (?fineterrain=0 turns it off; off on the Low tier).
      fineRelief: params.get('fineterrain') !== '0' && gfxInitialProfile.fineTerrain ? 1 : 0,
      mountainMesh,
      // Build C3: real ground material layers from world/mat/ (?gmat=0 turns them off; off on the Low tier).
      materials: params.get('gmat') !== '0' && gfxInitialProfile.groundMaterials ? 1 : 0,
      // Operation Northern Watch is locked to mid-March 1986 Iceland snowline & lowland drabness.
      snowlineM: MARCH_1986_SEASON.snowlineM,
      drab: MARCH_1986_SEASON.drab,
      materialsSupported: (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true,
    });
    // Mountain shadows (Build G1): a height map of the land the sun's rays are walked over (?mtnshadow=0 turns them off; off on the Low tier).
    horizonShadow = new HorizonShadow(renderer, worldTerrain);
    horizonShadow.enabled = params.get('mtnshadow') !== '0' && gfxInitialProfile.mountainShadows;
    horizonShadow.debug = params.get('mtnshadow') === 'debug';
    // Buildings near the runway sit on the sim's levelled ground, not on the raw terrain.
    // (Every airfield in the country has levelled ground, so each has a zone.)
    worldBuildings = new WorldBuildings(loadedWorld, world, airfieldExclusions, scenery.buildingReach, weather.uniforms);
    worldBuildings.setShadowRange(sunShadow.maxFarM);
    scene.add(worldTerrain.group);
    scene.add(worldBuildings.group);
    // Real roads (?roads=0 turns them off, leaving the photo's own faint roads).
    // Trees in the forests (?trees=0 turns off).
    if (params.get('trees') !== '0') {
      worldTrees = new WorldTrees(loadedWorld, world, worldTerrain.landFields, scenery);
      scene.add(worldTrees.group);
    }
    if (params.get('roads') !== '0' && loadedWorld.roads.size > 0) {
      worldRoads = new WorldRoads(loadedWorld, world, renderer.getMaxAnisotropy(), scenery.terrainReach, weather.uniforms);
      scene.add(worldRoads.group);
    }
  } else {
    scene.add(buildTerrain(world, terrainMeta, weather.uniforms));
  }
  // Procedural 3D Icelandic ground cover & living grass/wildflower carpet run in both ./world/ and standalone Play-SF2-Modern.html (?cover=0 / ?foliage=0 disable).
  if (params.get('cover') !== '0') {
    worldGroundCover = new WorldGroundCover(loadedWorld, world, worldTerrain?.landFields ?? null, airfieldExclusions, scenery, weather.uniforms, airfieldMask);
    scene.add(worldGroundCover.group);
  }
  if (initialFoliageTier !== 'off') {
    grassCarpet = new GrassCarpet(loadedWorld, world, worldTerrain?.landFields ?? null, airfieldMask, initialFoliageTier);
    scene.add(grassCarpet.group);
  }
  const nightLights = new NightLights(loadedWorld, world);
  scene.add(nightLights.group);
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
  const envState = { sunY: SUN_DIRECTION.y, overcast: 0, atMs: performance.now(), draws: 0 };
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
    onBuilt: (g) => sunShadow.receive(g),
    keflavikForce: activeCampaign
      ? { reliefArrived: activeCampaign.natoReliefArrived, lightnings: natoAirLiveCounts(activeCampaign)['lightning-f6'] ?? 0 }
      : undefined,
  });
  if (!loadedWorld) airfieldField.prime(startX, startY);
  scene.add(airfieldField.group);

  // Preload any optional bundled 3D weapon models (falls back to procedural weapon meshes when absent)
  await preloadWeaponModels(renderer.getMaxAnisotropy());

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
  // The air made visible (contrails, wingtip vapour, the cone at Mach 1, tyre smoke). `?airfx=0` turns it off, `?airfx=low` leaves out the cone.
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
  // The blob shadow and the camera floor both ask for (east, north); this used to flip north a second time, which only went unnoticed on the flat airfield.
  const groundHeight = (x: number, north: number) => world.groundHeight(x, north);
  const shadow = new BlobShadow(groundHeight);
  scene.add(shadow.mesh);

  const camera = new PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.8, 300000);
  const towerAlong = Math.min(1000, rw.length * 0.33);
  const towerAcross = -(rw.spec.widthM / 2 + 160);
  const tx = rw.x0 + rw.ux * towerAlong - rw.uy * towerAcross;
  const ty = rw.y0 + rw.uy * towerAlong + rw.ux * towerAcross;
  const rig = new CameraRig(camera, groundHeight, new Vector3(tx, world.groundHeight(tx, ty) + 29, -ty));
  // The front cockpit (F1, F2, F3, Shift+F1), if the aircraft file gives an eye point. It is its own small scene drawn
  // over the world; see src/render/cockpit/cockpitView.ts.
  const eyeM = spec.visual?.cockpitEyeM;
  const cockpit = eyeM ? new CockpitView({ fwd: eyeM[0], right: eyeM[1], down: eyeM[2] }, { envMap: envRt.texture, maxAnisotropy: renderer.getMaxAnisotropy(), aircraftId: spec.id }) : null;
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

  // Debug camera for checking scenery anywhere in the country: ?vista=east,north,altitude,heading,pitch (metres from Keflavik, degrees).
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
    worldTrees?.prime(primeX, primeY);
  }
  nightLights.prime(primeX, primeY);
  worldGroundCover?.prime(primeX, primeY);
  grassCarpet?.prime(primeX, primeY);

  const hudRoot = $('hud');
  if (params.get('hud') === '0') hudRoot.style.display = 'none';
  const hud = new Hud(hudRoot, spec);
  const keys = new KeyboardControls(window);
  const gamepad = new GamepadControls();
  const autopilot = new CruiseAutopilot();
  const navalGuns = new NavalGunSystem();
  const ejection = new EjectionSequence();
  const awacs = new AwacsController();
  const radioChatter = new RadioChatterDirector();
  const cockpitFx = new CockpitOverlayFx(document.body);
  let prevWeightOnWheels = !airPlace;
  const newWingman = (): WingmanDirector => new WingmanDirector({ spec, weapons, countermeasures: playerCm });
  // Losses can leave the squadron with no second jet or no crew for it; then you fly alone.
  let wingman = activeCampaign && squadronCanFlyWingman(activeCampaign) ? newWingman() : null;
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
  const configureWingman = (): void => {
    if (!wingman) return;
    wingman.setRunways(simRunways, homeAirfield.id);
    wingman.setLoadout(storesFx.stores);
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
  let prevMachAbove1 = false;
  let prevHeatLevel = 0;
  let lastHeatS = -Infinity;
  let lastWaypointHeadingRad: number | undefined;
  let lastWaypointLabel: string | undefined;
  let manualWaypointIndex: number | null = null;
  let lastActiveWaypointIdx = 1;
  let navLightMode: NavLightMode = activeMission && mission.start === 'ip' ? 'off' : 'flash';
  let hudFlirOn = false;
  let cockpitNvis = false;
  let crtHitFlicker = 0;
  let extAircraftIndex = 0;
  let extGroundIndex = 0;
  let actionEnlarged = false;
  let crashDebriefAt: number | null = null;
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
      air: eng.targets.filter((t) => t.id !== WINGMAN).map((t) => ({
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
      ground: eng.strike.ground.map((g) => ({
        uid: g.uid,
        x: g.pos.x,
        y: g.pos.y,
        destroyed: g.destroyed,
        burning: Boolean(g.burning),
      })),
    });
  };
  const padlockVec = new Vector3();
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
  const missionCapKg = activeCampaign
    ? missionFuelCapacityKg(spec, mission.loadout, customStores).totalFuelKg
    : spec.mass.fuelCapacityKg;
  const fuelKg = activeCampaign && mission.fuel === 'full'
    ? missionCapKg
    : fuelKgFor(mission.fuel, spec.mass);
  // An air start: over the place, on its heading, at the chosen height (raised if mountains lie ahead), at a believable speed, with the
  // throttle that holds that speed. The throttle is worked out once, on the first start, and kept for restarts.
  let airThrottle: number | null = null;
  function startInAir(p: NonNullable<typeof airPlace>): void {
    const isCampaignIp = Boolean(activeMission && mission.start === 'ip');
    const aglFt = isCampaignIp
      ? (activeMission!.kind === 'FIGHTER-SWEEP' ? 25000 : activeMission!.kind === 'RECON' || activeMission!.kind === 'ANTI-SHIP' ? 9500 : 4500)
      : mission.altitudeFt;
    const altitudeMslM = startAltitudeMslM((x, y) => world.groundHeight(x, y), p, aglFt);
    const rawKt = isCampaignIp ? 435 : startSpeedKt(aglFt);
    const speedKt = spec.id === 'tsr2' ? rawKt : Math.min(rawKt, Math.max(85, spec.limits.vmoKias * 0.72));
    // Honest unrefueled IP fuel (NO tankers!): deduct real cruise burn from Keflavík to the IP!
    const startFuelKg = isCampaignIp
      ? Math.max(
          220,
          missionCapKg - calculateLegFuelBurnKg(spec, mission.loadout, weapons, Math.hypot(p.x - homeAirfield.x, p.y - homeAirfield.y), false, customStores),
        )
      : fuelKg;
    const opts = { x: p.x, y: p.y, altitudeMslM, headingRad: (p.headingDeg * Math.PI) / 180, speedMs: speedKt * KT_MS, fuelKg: startFuelKg, stores: storesFx };
    airThrottle ??= trimThrottle(spec, world, opts);
    sim = startAirborne(spec, world, { ...opts, throttle: thrOr(airThrottle) });
    keys.adopt({ ...neutralInput(), throttle: airThrottle, gearDown: false, flapSetting: 0, parkingBrake: false, assist: allowAssist });
  }
  const thrOr = (t: number) => t;
  let gunWarned = false;
  let reverse = false;
  let activeTakeoffRunway: RunwaySpec = mainRunway;
  const friendlyLandingFields: FriendlyAirfieldRef[] = activeCampaign
    ? activeCampaign.airfields.filter((a) => a.owner === 'nato').map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y }))
    : [];
  const hostileLandingFields: FriendlyAirfieldRef[] = activeCampaign
    ? activeCampaign.airfields.filter((a) => a.owner === 'soviet').map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y }))
    : [];
  if (!friendlyLandingFields.some((a) => a.id === homeAirfield.id) && (!activeCampaign || activeCampaign.airfields.find((a) => a.id === homeAirfield.id)?.owner !== 'soviet')) {
    friendlyLandingFields.push({ id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y });
  }
  let landingTracker = createLandingTracker(airPlace !== null);
  function restart(): void {
    if (airPlace) {
      startInAir(airPlace);
    } else {
      const t = takeOff();
      reverse = t.reverse;
      activeTakeoffRunway = t.runway;
      sim = startOnRunway(spec, world, t.runway, { reverse, fuelKg, stores: storesFx });
      demo = makeTakeoffPilot(t.runway, { reverse });
      keys.adopt({ ...neutralInput(), throttle: 0, gearDown: true, flapSetting: 1, parkingBrake: !demoWanted, assist: allowAssist });
    }
    landingTracker = createLandingTracker(airPlace !== null);
    autopilot.reset();
    navalGuns.reset();
    model.clearDamageMarks();
    ejection.reset();
    awacs.reset();
    radioChatter.reset();
    cockpitFx.reset();
    prevWeightOnWheels = !airPlace;
    prevHeatLevel = 0;
    lastHeatS = -Infinity;
    padlockOn = false;
    manualWaypointIndex = null;
    lastActiveWaypointIdx = 1;
    crashDebriefAt = null;
    tickState.lastAirborneSinkFpm = 0;
    navLightMode = activeMission && mission.start === 'ip' ? 'off' : 'flash';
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
    tickState.prevGunRoundsLeft = eng.playerGunRounds;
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
    const defaultSamRange = (typeId: string): number | undefined =>
      typeId === 'sa-10-tel' || typeId === 'ship-kirov' ? 68_000
      : typeId === 'ship-slava' ? 65_000
      : typeId === 'ship-kara' || typeId === 'ship-kiev' ? 36_000
      : typeId === 'sa-11-telar' || typeId === 'ship-sovremenny' ? 30_000
      : typeId === 'sa-6-tel' ? 24_000
      : typeId === 'sa-8-telar' || typeId === 'ship-krivak' || typeId === 'ship-udaloy' ? 12_000
      : undefined;
    tacview = new TacviewRecorder(
      activeMission ? `${activeMission.kind}: ${activeMission.title}` : describeChoice(mission, loadout?.name, targetSpec?.name),
      spec.name,
      eng.strike.ground.map((g) => ({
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
  const startHour = parseHour(params.get('tod')) ?? timeOfDayPreset(DEFAULT_TIME_OF_DAY_ID)!.hour;
  const todRate = params.has('todrate') && Number.isFinite(Number(params.get('todrate'))) ? Number(params.get('todrate')) : 1;
  const sunDir = { x: 0, y: 0, z: 1 };
  let todHour = startHour;
  const moveSun = (simSeconds: number): void => {
    todHour = hourAfter(startHour, simSeconds, todRate);
    const sp = sunPosition(todHour);
    setSun(sp.east, sp.north, sp.up, sp.elevationDeg);
    sunDir.x = sp.east;
    sunDir.y = sp.north;
    sunDir.z = sp.up;
  };
  moveSun(0);
  updateSkyViewLut(0, 1, true);
  const losTerrain: LosTerrain = loadedWorld
    ? new WorldLosTerrain(loadedWorld.heights, loadedWorld.coarseMax)
    : { heightAt: (x, y) => world.groundHeight(x, y), postM: 64 };
  function startSensorCheck(): void {
    battle = makeSensorCheck({
      env: { los: losTerrain, air: weatherField(weather.system), sunDir, sunTransmissionAt: (p) => weather.system.sunTransmission(p.x, p.y, p.z, sunDir) },
      player: sim.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: storesFx.rcsM2,
      radarSite: { x: tx, y: ty, groundM: world.groundHeight(tx, ty) },
      drone: { signatures: drone.signatures, engine: drone.power, cruiseMs: drone.cruiseMs },
      seeker: weapons.get('aim-9l')!.seeker!,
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
  const combatView = new CombatView(null, renderer.getMaxAnisotropy());
  scene.add(combatView.group);
  const theaterAtmosphere = new TheaterAtmosphereView(combatView.effects, groundAtFn);
  scene.add(theaterAtmosphere.group);
  // Steam over the geothermal sites (Build C4b): only with the whole-Iceland world, because the sites are real places on the real map.
  const steamPlumes = loadedWorld ? new SteamPlumes() : null;
  if (steamPlumes) scene.add(steamPlumes.group);
  const steamSeason = MARCH_1986_SEASON.steam;
  const steamLevel = airfxLevel === 'off' ? 0 : airfxLevel === 'low' ? 0.6 : 1;
  const weaponHud = new WeaponHud(document.body);
  const sound = new Sound(params.get('sound') !== '0');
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
      player: sim.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: storesFx.rcsM2, stores: storesFx.stores,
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
      runways: simRunways,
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
    eng.airHumidity = humidityFromWeather(weather.info().overcast, weather.info().rain);
    // The weapons range (W1): bombing circle, vehicles, a radar van, a missile launcher, a bunker, a hangar and a runway section on the lava field south of Keflavik.
    if (params.get('range') !== '0' && !activeCampaign) eng.strike.addGround(buildGroundRange(groundAtFn));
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
      eng.strike.addGround(worldTargets);
      if (realism.targeting === 'any') {
        let bestT = worldTargets[0] ?? null;
        let bestD = Infinity;
        for (const gt of worldTargets) {
          const d = Math.hypot(gt.pos.x - activeMission.targetX, gt.pos.y - activeMission.targetY);
          if (d < bestD) { bestD = d; bestT = gt; }
        }
        if (bestT) eng.strike.designatedUid = bestT.uid;
      } else {
        eng.strike.designatedUid = null;
      }
      // Set radar range to 40 NM (15 NM IP start) or 80 NM (clamped per airframe, e.g. Lightning AI.23B <= 40 NM) & mode.
      eng.radar.rangeIndex = mission.start === 'ip' ? 2 : 3;
      const desiredInitMode = activeMission.kind === 'FIGHTER-SWEEP' ? 'TWS' : activeMission.kind === 'RECON' || activeMission.kind === 'ANTI-SHIP' ? 'SEA' : 'GMTI';
      if (eng.radar.profile.supportedModes.includes(desiredInitMode)) {
        eng.radar.setMode(desiredInitMode);
      }
      // Spawn living dynamic NATO & strictly 1986 clock-staged Soviet AI flights!
      const liveFleet = activeCampaign.taskForces.find((tf) => tf.role === 'carrier' && tf.ships.some((s) => !s.destroyed))
        ?? activeCampaign.taskForces.find((tf) => tf.ships.some((s) => !s.destroyed))
        ?? null;
      const fighterAh = activeSovietFighterAirhead(activeCampaign);
      const anyAh = fighterAh ?? activeSovietAirhead(activeCampaign);
      const biarAf = activeCampaign.airfields.find((a) => a.id === 'BIAR');
      // Build Falcon 4.0–style Coordinated ATO Strike Package (pluggable by scenario doctrine:
      // Operation Northern Watch 1986 runs strictly RAF TSR-2 Strike/SEAD + RAF BAC Lightning F.6 Escort!)
      activePackagePlan = activeMission.kind !== 'EVACUATION'
        ? buildStrikePackage(activeCampaign, activeMission, {
            outboundNm: plannedWaypoints.length >= 2 && mission.start !== 'ip'
              ? summarizeRouteLegs(plannedWaypoints).outboundNm
              : undefined,
            startAtIp: mission.start === 'ip',
            playerAircraftId: spec.id,
            playerAircraftLabel: spec.name,
            playerLoadoutId: loadout?.id ?? mission.loadout,
            playerLoadoutLabel: loadout?.name ?? mission.loadout,
            homePos: homeAirfield,
          })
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
      const sovLive = sovietAirLiveCounts(activeCampaign);
      const natoLive = natoAirLiveCounts(activeCampaign);
      const sovietHomeAirfieldId = activeCampaign.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops')?.id ?? anyAh?.id;
      const useExternalQra = Boolean(!quickCombat && loadedWorld);
      const activeAto = !quickCombat ? buildTheaterAto(activeCampaign, activeMission) : null;
      if (activeAto && loadedWorld) {
        const rampTargets = spawnCampaignRampAircraft(activeAto, airfields(), groundContent().types, groundAtFn);
        if (rampTargets.length > 0) eng.strike.addGround(rampTargets);
      }
      const aiFlights = buildCampaignAirTraffic({
        phase: activeCampaign.phase,
        turn: activeCampaign.turn,
        hostilitiesOpen: activeCampaign.hostilitiesOpen,
        objectivePos: { x: activeMission.targetX, y: activeMission.targetY },
        playerPos: { x: startX, y: startY },
        playerAircraftId: spec.id,
        eastContested: activeCampaign.fronts.some((f) => f.active),
        kievAlive: isKievAlive(activeCampaign),
        fleetPos: liveFleet ? { x: liveFleet.x, y: liveFleet.y } : null,
        sovietAirheadPos: anyAh ? { x: anyAh.x, y: anyAh.y } : null,
        sovietAirheadStage: anyAh ? anyAh.airheadStage : 'none',
        biarSovietFighterOps: Boolean(biarAf && biarAf.owner === 'soviet' && biarAf.operational && biarAf.airheadStage === 'fighter-ops'),
        sovietAir: activeAto && useExternalQra ? activeAto.airborneSovietBudgets : sovLive,
        natoAir: natoLive,
        natoReliefArrived: activeCampaign.natoReliefArrived,
        sovietCapZones: computeSovietCapZones(activeCampaign),
        packageFlights: packageSpawns,
        seed: activeCampaign.seed + activeCampaign.turn * 997,
        awacsOrbits: activeAwacsOrbits ?? undefined,
        sovietHomeAirfieldId,
        externalQra: useExternalQra,
        aircraftLookup: (id) => aircraft.get(id),
        countermeasureLookup: (acSpec) => fitFor(acSpec.countermeasures, `The aircraft file for the ${acSpec.name}`),
      });
      // In the combat quick start the West is NATO's: no Soviet flight begins out there.
      for (const fl of quickCombat ? aiFlights.filter(isQuickCombatFlight) : aiFlights) {
        eng.addTarget(fl.data, fl.track, fl.s0, fl.team, {
          escortPlayer: fl.escortPlayer,
          weaponIdOverride: fl.weaponIdOverride,
          initialFuelFrac: fl.initialFuelFrac,
          rtbAirfieldId: fl.rtbAirfieldId,
          baseOps: fl.baseOps,
          casRole: fl.casRole,
        });
      }
      if (useExternalQra) {
        const qraConfigs: QraBaseConfig[] = [];
        const bikfCamp = activeCampaign.airfields.find((a) => a.id === 'BIKF');
        const bikfRw = simRunways.find((r) => r.airfieldId === 'BIKF');
        if (bikfCamp && bikfCamp.owner === 'nato' && bikfCamp.operational && bikfRw) {
          const blueId = (natoLive['lightning-f6'] ?? 0) >= 2
            ? 'lightning-f6'
            : activeCampaign.natoReliefArrived && (natoLive['f-15c'] ?? 0) >= 2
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
              weaponIdOverride: blueId === 'lightning-f6' ? 'aim-9l' : undefined,
            });
          }
        }
        for (const af of activeCampaign.airfields) {
          if (af.owner !== 'soviet' || !af.operational) continue;
          if (af.airheadStage !== 'fighter-ops' && af.airheadStage !== 'supplying') continue;
          const rwRef = simRunways.find((r) => r.airfieldId === af.id);
          if (!rwRef) continue;
          const redId = af.id === 'BIAR' && af.airheadStage === 'fighter-ops' && (sovLive['mig-31'] ?? 0) >= 2
            ? 'mig-31'
            : af.airheadStage === 'fighter-ops' && (sovLive['mig-29'] ?? 0) >= 2
              ? 'mig-29'
              : af.airheadStage === 'fighter-ops' && (sovLive['su-27s'] ?? 0) >= 2
                ? 'su-27s'
                : (sovLive['mig-23mld'] ?? 0) >= 2
                  ? 'mig-23mld'
                  : null;
          if (!redId) continue;
          qraConfigs.push({
            airfieldId: af.id,
            airfieldName: af.name,
            team: 'red',
            aircraftId: redId,
            callsignPrefix: redId === 'mig-31' ? 'FOXTROT QRA' : redId === 'su-27s' ? 'FLANKER QRA' : 'FULCRUM QRA',
            runway: rwRef.runway,
            count: 2,
            operational: true,
          });
        }
        if (qraConfigs.length > 0) {
          eng.initQra(qraConfigs, groundContent().types, {
            aircraftLookup: (id) => aircraft.get(id),
            countermeasureLookup: (acSpec) => fitFor(acSpec.countermeasures, `The aircraft file for the ${acSpec.name}`),
          });
        }
      }
    } else {
      activeAwacsOrbits = null;
    }
    combatView.setStrike(eng.strike);
    const atmoAirfields = loadedWorld ? airfields() : [homeAirfield];
    const atmoPlan = activeCampaign
      ? buildCampaignAtmospherePlan(activeCampaign, atmoAirfields, {
          skipSovietRampAircraft: Boolean(!quickCombat && loadedWorld),
        })
      : buildFreeFlightAtmospherePlan(atmoAirfields);
    groundWar = new GroundWarSystem({
      zones: atmoPlan.battleZones,
      routes: atmoPlan.routes,
      hostilitiesOpen: atmoPlan.hostilitiesOpen,
      seed: activeCampaign ? activeCampaign.seed + activeCampaign.turn * 313 : 1986,
    });
    theaterAtmosphere.setPlan(atmoPlan);
    theaterAtmosphere.prime(startX, startY);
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
    const ok = ejection.trigger(sim.state.pos, sim.state.vel, sim.state.q, groundAtFn);
    if (!ok) return;
    sound.ejectionBoom();
    padlockOn = false;
    weaponCam = null;
    autopilot.reset();
    tfr.setSwitch(false);
    // Switch to external orbit view centered on the descending pilot under canopy
    rig.setMode('aircraft');
    rig.distance = 26;
    const aglFt = ejection.state.ejectAltAglM / 0.3048;
    sortieLog.recordEjection(sim.state.time, aglFt);
    hud.flash(`EJECTION! Martin-Baker seat fired at ${Math.round(aglFt).toLocaleString('en-US')} ft AGL — descending under canopy`, now, 6500);
  };

  const listExternalAircraft = () => findExternalAircraft(eng, wingman);
  const listExternalGround = () => findExternalGround(eng);
  const resolveDesignatedSubject = () => findDesignatedSubject(eng, tmpActionPos);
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
    const lbl = cockpit!.hoverLabel(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    if (lbl) {
      canvas.style.cursor = 'pointer';
      cockpitTip.textContent = lbl;
      cockpitTip.style.left = `${Math.min(window.innerWidth - 240, e.clientX + 14)}px`;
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
  const crewComms = new CrewComms(eng.wso.profile, sound, params.get('sound') !== '0', document.body);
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
    for (const c of eng.wso.drainCallouts()) crewComms.emit(c, now);
  };
  const runWingmanOrder = (order: WingmanOrder, now: number): void => {
    if (!wingman) {
      hud.flash('AI Wingman is active on Operation Northern Watch Campaign sorties', now, 3500);
      return;
    }
    const msg = wingman.issueOrder(order, eng, Boolean(activeCampaign?.hostilitiesOpen));
    for (const c of wingman.drainCallouts()) crewComms.emit(c, now);
    hud.flash(msg, now, 4500);
  };
  const computeActiveNatoGci = () => {
    const spawnedRadomes = eng.strike.ground.filter((g) => g.type.faction === 'nato' && g.type.id === 'nato-radome');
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
    const stokksnesHeldBySoviet = Boolean(activeCampaign?.airfields.some((a) => a.id === 'BIHN' && a.owner === 'soviet'));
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
    const rwyFrame = runwayFrame(mainRunway);
    const activeGciSites = computeActiveNatoGci();
    const jammers = eng.targets
      .filter((t) => t.team === 'red' && t.data.id === 'tu-16k' && !t.down && !t.fall && !(t.damage?.destroyed ?? false))
      .map((t) => ({ id: t.id, pos: t.entity.pos, powerDb: 7 }));
    return {
      timeS: sim.state.time,
      dt: dtS,
      playerCallsign: spec.id === 'f-4j' ? 'Devil 1' : spec.id === 'lightning-f6' ? 'Lightning 1' : 'Vulcan 1',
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
        alive: !t.down && !t.fall && !(t.damage?.destroyed ?? false),
        isFighter: Boolean(t.fighterAi),
        // Only flag radar-equipped Soviet fighters running Lazur EMCON (never radar-less Yak-38M Forgers!)
        radarSilent: Boolean(t.fighterAi && t.fighterAi.spec.radar && !t.fighterAi.radarEmitting),
        rcsM2: t.entity.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5,
      })),
      los: losTerrain,
      hostilitiesOpen: activeCampaign ? activeCampaign.hostilitiesOpen : true,
      homeAirfield: {
        id: homeAirfield.id,
        name: homeAirfield.name,
        x: homeAirfield.x,
        y: homeAirfield.y,
        runwayHeadingDeg: (rwyFrame.heading * 180) / Math.PI,
      },
      weatherLabel: weather.info().label,
      activeGciSites,
      jammers,
    };
  };
  const runAwacsRequest = (req: AwacsRequest, now: number): void => {
    awacs.handleRequest(req, buildAwacsInput(0));
    for (const c of awacs.drainCallouts()) crewComms.emit(c, now);
  };
  const wsoMenu = new WsoMenu(
    (order) => runWsoOrder(order, performance.now()),
    document.body,
    eng.wso.profile,
    () => ({
      ecmOn: eng.rwr.ecmOn,
      radarMode: eng.radar.mode,
      wingmanCallsign: wingman?.state.callsign,
      wingmanOrder: wingman?.state.order,
      awacsController: awacs.activeController,
      awacsJudy: awacs.judy,
      voiceMode: crewComms.voiceMode,
    }),
    (wo) => runWingmanOrder(wo, performance.now()),
    wingman?.state.callsign,
    (req) => runAwacsRequest(req, performance.now()),
    () => {
      const next = crewComms.cycleVoiceMode();
      hud.flash(`Radio Voice Filter → ${voiceTrafficLabel(next)}`, performance.now(), 3200);
      return next;
    },
  );
  window.addEventListener('keydown', (e) => {
    if (wsoMenu.visible && wsoMenu.handleKey(e.code)) {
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
    setSim: (next) => { sim = next; },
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
  let liveGfxTier: GraphicsTier = mission.graphics;
  let liveGfxOverrides: GraphicsOverrides | undefined = mission.graphicsOverrides;
  let liveBench = getCachedBenchmark();
  let liveBenchRunning = false;
  const liveBackend: 'WebGPU' | 'WebGL2' =
    (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true ? 'WebGPU' : 'WebGL2';

  const applyLiveGraphics = (tier: GraphicsTier, overrides?: GraphicsOverrides): void => {
    liveGfxTier = tier;
    liveGfxOverrides = overrides;
    const prof = resolveGraphicsProfile(tier, overrides);
    weather.setQuality(prof.clouds);
    sunShadow.setQuality(prof.shadows);
    worldBuildings?.setShadowRange(sunShadow.maxFarM);
    // The drawing size is changed only when the choice really changes it: a resize destroys and rebuilds every full-size picture, and doing
    // that for every switch (Glow, Ground Materials ...) froze the game in flight.
    const wantRatio = Math.min(window.devicePixelRatio, prof.maxDpr) * prof.resolutionScale;
    if (Math.abs(wantRatio - renderer.getPixelRatio()) > 1e-6) {
      renderer.setPixelRatio(wantRatio);
      renderer.setSize(window.innerWidth, window.innerHeight);
    }
    // A choice made here wins over the address it started with (the address only mirrors the last saved choice).
    post?.setBloom(prof.bloom);
    post?.setTaa(prof.taa);
    post?.setAutoExposure(prof.autoExposure);
    post?.setSeaReflections(prof.seaReflections);
    wetReflUniforms.on.value = prof.wetReflections ? 1 : 0;
    post?.setAoQuality(prof.ao);
    post?.resize();
    worldTerrain?.setGround({ detail: prof.detail, fineRelief: prof.fineTerrain ? 1 : 0, materials: prof.groundMaterials ? 1 : 0 });
    setPhysicalSky(prof.physicalSky);
    updateSkyViewLut(camera.position.y, 1, true);
    if (horizonShadow) horizonShadow.enabled = prof.mountainShadows;
    liveGfxPanel?.setState({ tier: liveGfxTier, overrides: liveGfxOverrides, benchmark: liveBench, benchmarkRunning: liveBenchRunning, liveBackend });
    if (grassCarpet) {
      grassCarpet.setTier(prof.foliage);
    } else if (prof.foliage !== 'off' && params.get('foliage') !== '0') {
      grassCarpet = new GrassCarpet(loadedWorld, world, worldTerrain?.landFields ?? null, airfieldMask, prof.foliage);
      scene.add(grassCarpet.group);
      grassCarpet.prime(sim.state.pos.x, sim.state.pos.y);
    }
    const saved = loadSavedChoice();
    saved.graphics = tier;
    if (overrides && Object.keys(overrides).length > 0) saved.graphicsOverrides = overrides;
    else delete saved.graphicsOverrides;
    saveChoice(saved);
  };

  const liveGfxPanel = createGraphicsPanel({
    compact: true,
    live: true,
    describeResolution: () => {
      const w = renderer.domElement.width;
      const h = renderer.domElement.height;
      return `Drawing ${w} × ${h} pixels (window ${window.innerWidth} × ${window.innerHeight} at ${renderer.getPixelRatio().toFixed(2)}×) · ${liveBackend}`;
    },
    perfOverlay: {
      get: () => perfOverlay !== null,
      set: setPerfOverlay,
      note: gpuTimer ? 'GPU time per pass is on' : 'GPU time per pass starts from the next flight (WebGPU only)',
    },
    initial: {
      tier: liveGfxTier,
      overrides: liveGfxOverrides,
      benchmark: liveBench,
      benchmarkRunning: liveBenchRunning,
      liveBackend,
    },
    onChange: (tier, overrides) => applyLiveGraphics(tier, overrides),
    onRerunBenchmark: () => {
      if (liveBenchRunning) return;
      liveBenchRunning = true;
      liveGfxPanel.setState({
        tier: liveGfxTier,
        overrides: liveGfxOverrides,
        benchmark: liveBench,
        benchmarkRunning: true,
        liveBackend,
      });
      void runHardwareBenchmark(renderer).then((res) => {
        liveBenchRunning = false;
        liveBench = res;
        applyLiveGraphics(res.recommended, undefined);
        liveGfxPanel.setState({
          tier: liveGfxTier,
          overrides: liveGfxOverrides,
          benchmark: liveBench,
          benchmarkRunning: false,
          liveBackend,
        });
      });
    },
  });
  hud.setSettingsPanel(liveGfxPanel.element);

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
    const tape = tacview.finalize(sim.state.time);
    sortieLog.recordHitsTaken(eng.playerBlows.map((b) => `${formatMissionTime(b.time)} — ${describeBlow(b)}`));
    const stats = sortieLog.finalize(sim.state.time, sim.state.fuelKg, endReason, reconConfirmed || evacuationCompleted);
    let campaignBundle: { debrief: NonNullable<CampaignState['lastDebrief']>; nextState: CampaignState; aircraftId?: string } | null = null;
    // Only a campaign sortie is resolved and saved. Free flight and the combat quick start leave no trace.
    if (activeCampaign && activeMission && !quickCombat) {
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
      });
      const nextState = resolveCampaignTurn(activeCampaign, report);
      saveCampaign(nextState);
      const autoSnap = recordTurnAutosave(nextState, spec.id);
      if (getConnectedSaveDir()) {
        try { await writeDiskSave(autoSnap); } catch { /* ignore folder permission expiry */ }
      }
      if (nextState.lastDebrief) {
        campaignBundle = { debrief: nextState.lastDebrief, nextState, aircraftId: spec.id };
      }
    }
    const res = await showDetailedDebriefModal({ stats, tape, campaign: campaignBundle });
    if (res === 'fly-again' && (!activeCampaign || quickCombat)) {
      lastFogBgUpdateS = -10;
      restart();
      theaterMap.resetFog();
      crewComms.clear();
      endAsked = false;
      paused = false;
      return;
    }
    location.assign(addressWithoutChoices());
  };

  let last = performance.now();
  let lastFogBgUpdateS = -10;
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
  const api = {
    /** How much of each air effect is showing (0..1), for tools. */
    airfx: Object.assign(() => ({ ...airfx.shown, level: airfxLevel }), { setDebug: (d: typeof airfx.debug) => { airfx.debug = d; } }),
    /** Steam over the geothermal sites (Build C4b): puffs alive and update counters; null without the whole-Iceland world (for tools). */
    steam: () => (steamPlumes ? { alive: steamPlumes.aliveCount(performance.now() / 1000), ...steamPlumes.stats, newest: steamPlumes.newest() } : null),
    /** The time of day in the game: solar hour, clock text and how high the sun is (for tools). */
    tod: () => ({ hour: todHour, clock: clockText(todHour), sunElevationDeg: Math.asin(SUN_DIRECTION.y) * (180 / Math.PI), post: post !== null }),
    ready: false,
    get frames() { return frames; },
    buildId: __BUILD_ID__,
    state: () => sim.state,
    /** The picture itself, for the check tools (they hide things one at a time to find what covers what). */
    scene,
    camera,
    /** What the quick-start screen chose (or the address asked for), and the ground height at a point, for the tools. */
    mission,
    /** The loadout flown and what it adds (W0). */
    loadout: { id: loadout?.id ?? null, name: loadout?.name ?? null, massKg: storesFx.massKg, dragAreaM2: storesFx.dragAreaM2, rcsM2: storesFx.rcsM2 },
    /** The engagement (W3): the targets, the missiles in flight, what is left on the rails. */
    combat: () => eng,
    /** Test hook: hit the player's jet (a damage part id and hit points), as the tail gun would. */
    hitPlayer: (partId: string, points: number, incendiary = false) => eng.hitPlayer(partId, points, 'test', { incendiary }),
    hitTarget: (index: number, partId: string, points: number, incendiary = false) => eng.hitTargetPart(index, partId, points, incendiary),
    /** For the check tools: shoots a ray up through the model at (x right, z back) from 4 m below it and lists the heights (model y, m) where it hits the hull and fittings. */
    probeModel: (x: number, z: number): number[] => {
      model.root.updateMatrixWorld(true);
      const rc = new ProbeRaycaster(new ProbeVec(x, -4, z).applyMatrix4(model.root.matrixWorld), new ProbeVec(0, 1, 0).transformDirection(model.root.matrixWorld));
      return rc.intersectObject(model.root, true).map((h) => +model.root.worldToLocal(h.point.clone()).y.toFixed(2));
    },
    /** Terrain following (W1): the autopilot, for the check tools (`tfr.toggle()`, `tfr.mode`). */
    tfr,
    /** The bomber's switches and sights as the HUD sees them (W1), and the strike system itself (range targets, bombs, craters). */
    bomber: () => bomberStatus(tfr, eng),
    /**
     * For the check tools: run the world forward `seconds` of simulated time right now, without drawing, holding the controls in `hold`
     * over the pilot's own (for example `{ pitch: 0.1 }`). Returns what the jet was doing at the end.
     */
    advance: (seconds: number, hold: Partial<ControlInput> = {}) => {
      const keep = manual;
      manual = { ...manual, ...hold };
      for (let i = 0; i < seconds / SIM_DT && !sim.state.crashed; i++) stepWorld();
      manual = keep;
      const d = sim.state.data;
      return { t: sim.state.time, cas: d.cas / KT_MS, aglM: d.altitudeAgl, altM: d.altitudeMsl, gamma: d.gamma, nz: d.nz, mode: tfr.mode, crashed: sim.state.crashed };
    },
    /** Weapon camera state, for the check tools. */
    /** For the check tools: hold the camera at `offset` (metres, the target's forward, right, down) from target `index`, looking at it; null gives it back. */
    checkCam: (index: number, offset: [number, number, number] | null) => {
      if (!offset) { checkCam = null; weaponCam = null; return; }
      checkCam = { index, offset: { x: offset[0], y: offset[1], z: offset[2] } };
      weaponCam = { look: 'weapon', kind: 'missile', weaponId: '__check__', label: 'CHECK', holdUntil: Number.POSITIVE_INFINITY, at: new Vector3(), lookAt: new Vector3() };
    },
    /** The player's active physics crash hulk, or null. */
    wreck: () => crashSeq.hulk,
    weaponCam: () => (weaponCam ? { look: weaponCam.look, kind: weaponCam.kind, missileId: weaponCam.weaponId, holding: weaponCam.holdUntil !== null } : null),
    /** The sensor check (W0), or null when it is off: `battle()`, `sensorCheck(true|false)`. */
    battle: () => battle,
    sensorCheck: (on: boolean) => { if (on && !battle) startSensorCheck(); else if (!on && battle) stopSensorCheck(); },
    groundAt: (x: number, y: number) => world.groundHeight(x, y),
    /** For the check tools: the mountain-shadow height map (where it is centred, how often it was redrawn) and one height read back from it. */
    horizon: () => horizonShadow?.info() ?? null,
    /** For the check tools: switch the Build G1 picture features on or off while running. */
    fx: (o: { taa?: boolean; wetRefl?: boolean | number; seaRefl?: boolean | 'debug'; autoExposure?: boolean; mtnShadow?: boolean | 'debug'; delight?: number; autoTarget?: number }) => {
      if (o.taa !== undefined) post?.setTaa(o.taa);
      if (o.wetRefl !== undefined) {
        wetReflUniforms.on.value = o.wetRefl === false ? 0 : 1;
        wetReflUniforms.gain.value = typeof o.wetRefl === 'number' ? o.wetRefl : 1;
      }
      if (o.seaRefl !== undefined) {
        post?.setSeaReflections(o.seaRefl !== false);
        post?.setSeaReflectionDebug(o.seaRefl === 'debug');
      }
      if (o.autoExposure !== undefined) post?.setAutoExposure(o.autoExposure);
      if (o.autoTarget !== undefined) post?.configureAutoExposure({ targetLum: o.autoTarget });
      if (o.mtnShadow !== undefined && horizonShadow) {
        horizonShadow.enabled = o.mtnShadow !== false;
        horizonShadow.debug = o.mtnShadow === 'debug';
      }
      if (o.delight !== undefined) worldTerrain?.setGround({ delight: o.delight });
    },
    /** For the check tools: turn the orbit camera (degrees; yaw 0 is behind the aircraft) and read the way the camera faces. */
    cam: (yawDeg: number, pitchDeg?: number, dist?: number) => {
      rig.yawOffset = yawDeg * (Math.PI / 180);
      rig.orbitYawDeg = yawDeg;
      if (pitchDeg !== undefined) rig.setPitchDeg(pitchDeg);
      if (dist !== undefined) rig.distance = dist;
    },
    camHeadingDeg: () => { const d = camera.getWorldDirection(new Vector3()); return (Math.atan2(d.x, -d.z) * 180 / Math.PI + 360) % 360; },
    /** For the check tools: how often the sky reflections were redrawn. */
    envDraws: () => envState.draws,
    /** For the check tools: eye adaptation (gain, measured average brightness) and the number of temporal-AA frames resolved. */
    post: () => (post ? { taaFrames: post.taaFrames, exposure: post.exposure, seaRefl: post.seaReflectionsOn } : null),
    autoExposure: () => post?.autoExposureInfo() ?? Promise.resolve(null),
    seaReflStats: () => post?.seaReflectionStats() ?? Promise.resolve(null),
    horizonHeight: (east: number, north: number) => horizonShadow?.debugHeightAt(east, north) ?? Promise.resolve(null),
    /** For the check tools: the runway ends that the highway in the sky leads to. */
    hitsEnds: () => hitsEnds,
    /** For the check tools: an attitude from heading, pitch and roll (radians), to put the jet somewhere pointing a given way. */
    attitude: (heading: number, pitch: number, roll: number) => attitudeFromEuler(heading, pitch, roll),
    rig,
    /** The cockpit view (null if the aircraft has none). */
    cockpit,
    /** The weather: `weather.setPreset('storm')`, `weather.info()`, and the simulation's weather behind them (`weather.system`). */
    weather,
    /** For tools/check-fft.mjs: the sea itself, and the slow CPU copy of its maths. */
    ocean,
    fftReference: cascadeFields,
    /** Build C0: frame times (mean, 95th percentile, worst), JS time and GPU ms per pass (with `?perf=1`). */
    perf: perfSnapshot,
    /** Build C0: forget the frame times so far (the fly-through calls it once the scenery has loaded). */
    perfReset: () => { perfFrames.clear(); perfCpu.clear(); },
    /** Drawing cost and streaming state, for the screenshot tool and for checking performance on a real GPU. */
    stats: () => ({
      perf: perfSnapshot(),
      calls: renderer.info.render.drawCalls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      worldMs: +worldMs.toFixed(2),
      worldMsWorst: +worldMsWorst.toFixed(1),
      vista: vista ? [Math.round(vista[0]!), Math.round(vista[1]!)] : null,
      terrain: worldTerrain?.stats() ?? null,
      buildings: worldBuildings?.stats() ?? null,
      roads: worldRoads?.stats() ?? null,
      trees: worldTrees?.stats() ?? null,
      treeShadows: worldTrees?.shadowInfo() ?? null,
      scenery: scenery.level,
      groundHaze,
      ocean: (() => { const o = ocean.info(); return { mode: o.mode, cascades: o.cascades, grid: o.grid, waves: o.waves, hs: +o.hs.toFixed(2), foamThreshold: +o.foamThreshold.toFixed(3), windMs: +o.windMs.toFixed(1) }; })(),
      weather: weather.info(),
      loading: loadedWorld?.streamer.loading ?? 0,
      problems: loadedWorld?.streamer.problems ?? [],
    }),
  };
  (window as unknown as { __sf2: typeof api }).__sf2 = api;

  const stepWorld = (): void => {
    stepSimulationTick({
      sim,
      spec,
      eng,
      tfr,
      autopilot,
      groundWar,
      navalGuns,
      wingman,
      packageDirector,
      awacs,
      ejection,
      battle,
      sortieLog,
      tacview,
      transport,
      manual,
      demoActive,
      demoController: (s) => demo.controller(s),
      lastWaypointHeadingRad,
      hostilitiesOpen: activeCampaign ? activeCampaign.hostilitiesOpen : true,
      initialStores: storesFx.stores,
      groundAt: groundAtFn,
      buildAwacsInput,
      state: tickState,
      onBeforeStep: () => {
        prevPos.copy(curPos);
        prevQ.copy(curQ);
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
  const stepRunner = createFixedStepRunner({
    onStep: stepWorld,
    onEjectionStep: () => ejection.step(SIM_DT, groundAtFn),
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
          hud.flash(`IN-FLIGHT IP · ${activeMission.kind}: ${activeMission.title} · Target ${distNm} NM brg ${brgStr}° · ${rTag}`, now, 8000);
        } else {
          hud.flash(`${activeMission.kind}: ${activeMission.title} · Target ${distNm} NM brg ${brgStr}° · ${rTag} · Shift+N skip to IP, Shift+M Map`, now, 8000);
        }
      } else {
        hud.flash(`${describeChoice(mission, loadout?.name, targetSpec?.name)} · ${describeRealism(realism)}`, now, 4500);
      }
    }
    if (frames === 3 && loadoutNote) hud.flash(loadoutNote, now, 5000);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    fps += (1 / Math.max(dt, 1e-3) - fps) * 0.08;

    const gpSample = gamepad.poll(dt);
    const allEvents: KeyEvent[] = [...keys.consumeEvents(), ...gamepad.consumeEvents()];
    for (const ev of allEvents) {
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
        setPadlock: (v) => { padlockOn = v; },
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
            homeAirfield: { id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y },
            groundAt: groundAtFn,
            mission: activeMission,
            hostilitiesOpen: Boolean(activeCampaign?.hostilitiesOpen),
            reconConfirmed,
            groundTargets: eng.strike.ground,
            airTargets: eng.targets,
            designatedAirId: eng.designatedId,
            hasAgOrdnance: eng.strike.bombsOnBoard().length > 0 || eng.agMissilesOnBoard().length > 0,
            rangeEnabled: params.get('range') !== '0',
            customWaypoints: plannedWaypoints.length >= 2 ? plannedWaypoints : undefined,
          };
          const route = buildWaypointRoute(wpQuery, diversionAirfields);
          if (route.length > 0) {
            const curActive = resolveActiveWaypoint(wpQuery, manualWaypointIndex, diversionAirfields);
            const nextIdx = (curActive.index - 1 + dir + route.length) % route.length;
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
            await finishSortie();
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
        dispatchBomber: bomberEvent,
        getDemoActive: () => demoActive,
        getLastWaypointHeadingRad: () => lastWaypointHeadingRad,
        getLastWaypointLabel: () => lastWaypointLabel,
        playGearClunk: () => sound.gearClunk(),
        flash: (text, t, dur) => hud.flash(text, t, dur),
      });
    }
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
    }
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

    if (tickState.pendingNavalFlakAudio > 0.05 && !paused) {
      sound.flakBurst(tickState.pendingNavalFlakAudio);
      cockpit?.addImpulse(Math.min(0.85, tickState.pendingNavalFlakAudio * 0.9));
      tickState.pendingNavalFlakAudio = 0;
    }

    for (const e of eng.events.splice(0)) {
      if (e.kind === 'aiCasAttack') groundWar.spawnCasSalvo(e.originPos, e.impactPos, e.team);
      combatView.onEvent(e, now / 1000);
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
    for (const c of eng.wso.drainCallouts()) crewComms.emit(c, now);
    if (tickState.pendingPackageCallouts.length > 0) {
      for (const pc of tickState.pendingPackageCallouts.splice(0)) {
        crewComms.emit(pc, now);
        if (pc.priority === 'urgent') hud.flash(`${pc.callsign}: ${pc.text}`, now, 6500);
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
          label: imp.destroyed ? 'SEAD ALARM KILL' : 'SEAD MAGNUM',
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
      const rwyId = mainRunway.ends[reverse ? 1 : 0].id;
      const wxNow = weather.system.target;
      const inHotCombat = eng.rwr.threats.some((t) => t.level === 'lock' || t.level === 'launch')
        || eng.targets.some((t) => t.team === 'red' && !t.down && !t.fall && Math.hypot(t.entity.pos.x - sim.state.pos.x, t.entity.pos.y - sim.state.pos.y) < 18_000);
      const homeOcc = eng.atc.occupantOf(homeAirfield.id, sim.state.time);
      const occTarget = homeOcc ? eng.targets.find((t) => t.id === homeOcc.actorId) : undefined;
      const awacsAlive = eng.targets.some((t) => t.team === 'blue' && t.data.id === 'e-3a' && !t.down && !t.fall && !t.landed);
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
      radioChatter.step({
        timeS: sim.state.time,
        playerCallsign: spec.id === 'f-4j' ? 'Devil 1' : spec.id === 'lightning-f6' ? 'Lightning 1' : 'Vulcan 1',
        playerPos: sim.state.pos,
        playerVel: sim.state.vel,
        playerSpeedMs: sim.state.data.groundSpeed,
        playerThrottle: sim.state.lastInput.throttle,
        playerWeightOnWheels: sim.state.data.weightOnWheels,
        playerCrashed: Boolean(sim.state.crashed),
        hasBeenAirborne: landingTracker.hasBeenAirborne,
        inCombat: inHotCombat,
        hostilitiesOpen: activeCampaign ? activeCampaign.hostilitiesOpen : true,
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
      });
      for (const rc of radioChatter.drainCallouts()) crewComms.emit(rc, now);
    }
    crewComms.update(now);
    if (activeMission?.kind === 'RECON' && !reconConfirmed && !sim.state.crashed && !ejection.active) {
      const flagship = findPrimaryObjectiveTarget(activeMission, eng.strike.ground);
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
      hud.flash('PILOT TOUCHDOWN — Sortie ended. Opening Debrief…', now, 4000);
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
      sound.boom(0);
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
      const feetWetWest = sim.state.pos.x <= -18_000 && groundAtFn(sim.state.pos.x, sim.state.pos.y) <= 1;
      if (!sim.state.data.weightOnWheels && sim.state.data.altitudeAgl > 25 && westbound && feetWetWest) {
        endAsked = true;
        paused = true;
        sortieLog.add(sim.state.time, 'NAV', 'Cleared Keflavík westbound — feet wet over Denmark Strait bound for Greenland');
        hud.flash('FEET WET WESTBOUND — COURSE SET FOR GREENLAND. GOODBYE ICELAND.', now, 5000);
        void finishSortie('landed', 'GREENLAND-BOUND', true);
      }
    }
    // Automatically complete the sortie & open Debrief once the pilot lands and rolls out at a friendly NATO airfield
    // (including emergency diversion when battle-damaged or low on fuel!).
    if (showScreen && !endAsked && !paused && !ejection.active) {
      const anyGroundKill = eng.strike.ground.some((g) => g.destroyed);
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
    // The seeker's tone: a growl that rises as it sees the target, a steady note when locked.
    {
      const r = eng.rail;
      const o = r?.last?.obs;
      const inView = r && o && !o.blocked && angleBetween(r.state.pointing, o.dir) <= (r.spec.fovDeg / 2) * (Math.PI / 180);
      sound.seeker(inView ? Math.min(1, o.snr / (r.spec.acquireSnr * 4)) : 0, r?.state.mode === 'tracking', !!r && !paused);
      sound.airbrake(sim.state.speedBrakePos, sim.state.data.tas, !paused && !sim.state.crashed);
      sound.vulcan(eng.playerGunFiring && !paused);
      const rwrTop = eng.rwr.threats.some((t) => t.level === 'launch')
        ? 'launch'
        : eng.rwr.threats.some((t) => t.level === 'lock')
          ? 'lock'
          : eng.rwr.threats.length > 0
            ? 'search'
            : 'none';
      if (!paused && !sim.state.crashed) {
        const nowS = now / 1000;
        const nEng = Math.max(1, sim.state.engines.length);
        const rpmAvg = sim.state.engines.reduce((s, e) => s + e.n, 0) / nEng;
        const rhAvg = sim.state.engines.reduce((s, e) => s + e.reheat, 0) / nEng;
        const camDist = inCockpit() ? 0 : camera.position.distanceTo(curPos);
        // Subtle fly-by / tower Doppler pitch shift based on radial closing velocity toward camera
        let doppler = 1.0;
        if (!inCockpit() && (rig.mode === 'flyby' || rig.mode === 'tower') && camDist > 8) {
          toThree(sim.state.vel, velVec);
          const toCamX = (camera.position.x - curPos.x) / camDist;
          const toCamY = (camera.position.y - curPos.y) / camDist;
          const toCamZ = (camera.position.z - curPos.z) / camDist;
          const closing = velVec.x * toCamX + velVec.y * toCamY + velVec.z * toCamZ;
          doppler = 340 / Math.max(200, Math.min(540, 340 - closing * 0.45));
        }
        sound.engine({
          rpm: rpmAvg,
          reheat: rhAvg,
          casMs: sim.state.data.cas,
          tasMs: sim.state.data.tas,
          aoaDeg: (sim.state.data.alpha * 180) / Math.PI,
          nz: sim.state.data.nz,
          groundSpeedMs: sim.state.data.groundSpeed,
          weightOnWheels: sim.state.data.weightOnWheels,
          inCockpit: inCockpit(),
          cameraDistM: camDist,
          doppler,
          alive: !sim.state.crashed && !ejection.active,
        });
        sound.rwrTone(rwrTop, nowS);
        if (!prevMachAbove1 && sim.state.data.mach >= 1.0) {
          sound.sonicBoom();
          cockpit?.addImpulse(0.45);
        }
        prevMachAbove1 = sim.state.data.mach >= 0.98;
        // Touchdown tyre chirp & oleo thump when wheels kiss the runway
        if (!prevWeightOnWheels && sim.state.data.weightOnWheels && landingTracker.hasBeenAirborne) {
          sound.touchdownChirp(Math.max(1.2, -sim.state.vel.z));
          cockpit?.addImpulse(Math.min(0.9, 0.35 + Math.abs(sim.state.vel.z) * 0.12));
        }
        prevWeightOnWheels = sim.state.data.weightOnWheels;
        // Authentic RAF cockpit audio warnings: overspeed clacker, low-AGL terrain pull-up, bingo caution
        if (overspeedWarning(sim.state, spec)) sound.overspeedClacker(nowS);
        // Temperature limit (TSR-2): a tone when the countdown starts, and again when the limit takes the power away.
        const heatLevel = sim.state.heatLimited ? 2 : spec.propulsion.heatSoak.releaseHeat !== undefined && sim.state.heatMinutesLeft !== null ? 1 : 0;
        if (heatLevel > prevHeatLevel && (heatLevel === 2 || nowS - lastHeatS > 20)) sound.masterCaution(nowS);
        if (heatLevel > 0) lastHeatS = nowS;
        prevHeatLevel = heatLevel;
        if (!sim.state.data.weightOnWheels && sim.state.data.altitudeAgl < 42 && sim.state.vel.z < -8 && !sim.state.gearPos) {
          sound.pullUpTone(nowS);
        }
        if (sim.state.fuelKg < missionCapKg * 0.14 && !sim.state.data.weightOnWheels) {
          sound.masterCaution(nowS);
        }
      } else {
        sound.engine({
          rpm: 0, reheat: 0, casMs: 0, tasMs: 0, aoaDeg: 0, nz: 1,
          groundSpeedMs: 0, weightOnWheels: true, inCockpit: true, cameraDistM: 0, alive: false,
        });
      }
      // Update visceral G-greyout/redout & cockpit windscreen rain streaks (rain stops above cloud deck tops!)
      const localPrecip = sim.state.pos.z < 3200
        ? (weather.system.sampleMapAt(sim.state.pos.x, sim.state.pos.y)?.precip ?? weather.system.target.rain)
        : 0;
      cockpitFx.update({
        dt,
        nz: sim.state.data.nz,
        casMs: sim.state.data.cas,
        precip: localPrecip,
        inCockpit: inCockpit() && !weaponCam,
        active: !paused && !sim.state.crashed && !ejection.active,
      });
      sound.pause(paused);
      if (paused) crewComms.setPaused(true);
    }

    const bomber = bomberStatus(tfr, eng);
    const a = stepRunner.alpha(paused || Boolean(sim.state.crashed));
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
            sound.boom(ce.kind === 'initialImpact' || ce.kind === 'waterImpact' ? 0 : 120);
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
      if (!paused && !h.inWater) combatView.wreckTrail(curPos, nowS);
    }
    drawPos.lerpVectors(prevPos, curPos, a);
    drawQ.slerpQuaternions(prevQ, curQ, a);
    model.root.position.copy(drawPos);
    model.root.quaternion.copy(drawQ);
    model.update(sim.state, eng.b.env.sunDir.z);
    model.syncDamageMarks(eng.playerDamage?.marks);
    {
      const wx = weather.info();
      airfx.update({
        dt, warp, paused: paused || sim.state.crashed !== null, root: model.root, state: sim.state,
        humidity: humidityFromWeather(wx.overcast, wx.rain), wet: wx.rain, pxScale: renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360)), groundAt: groundHeight,
      });
    }
    forward.set(0, 0, -1).applyQuaternion(drawQ);
    shadow.update(drawPos, Math.atan2(forward.x, forward.z), sunShadow.on ? 0.55 : 1);
    // Zoom and pan keys also work outside the cockpit: they move the chase and orbit cameras.
    if (!inCockpit()) {
      if (keys.viewHeld('zoomIn')) rig.zoom(-900 * dt);
      if (keys.viewHeld('zoomOut')) rig.zoom(900 * dt);
      const px = (keys.viewHeld('panRight') ? 1 : 0) - (keys.viewHeld('panLeft') ? 1 : 0);
      const py = (keys.viewHeld('panDown') ? 1 : 0) - (keys.viewHeld('panUp') ? 1 : 0);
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
          const ah = (a - 1) * SIM_DT;
          const w = qRotate(e.q, checkCam.offset);
          toThree({ x: e.pos.x + w.x + e.vel.x * ah, y: e.pos.y + w.y + e.vel.y * ah, z: e.pos.z + w.z + e.vel.z * ah }, weaponCam.at);
          toThree({ x: e.pos.x + e.vel.x * ah, y: e.pos.y + e.vel.y * ah, z: e.pos.z + e.vel.z * ah }, weaponCam.lookAt);
        }
      } else if (wm) {
        const v = wm.st.vel;
        const sp = Math.max(length(v), 1);
        const back = { x: wm.st.pos.x - (v.x / sp) * 14, y: wm.st.pos.y - (v.y / sp) * 14, z: wm.st.pos.z - (v.z / sp) * 14 + 2.5 };
        toThree(back, weaponCam.at);
        const tgt = eng.b.entity(wm.seeker.targetId);
        if (weaponCam.look === 'los' && tgt) toThree(tgt.pos, weaponCam.lookAt);
        else toThree({ x: wm.st.pos.x + (v.x / sp) * 60, y: wm.st.pos.y + (v.y / sp) * 60, z: wm.st.pos.z + (v.z / sp) * 60 }, weaponCam.lookAt);
        cameraSubjectLine = `WEAPON · ${weaponCam.label.toUpperCase()} · ${Math.round(sp / KT_MS)} KT · ${Math.round(wm.st.pos.z / 0.3048).toLocaleString('en-US')} FT`;
      } else if (wb) {
        const v = wb.st.vel;
        const sp = Math.max(length(v), 1);
        const back = { x: wb.st.pos.x - (v.x / sp) * 12, y: wb.st.pos.y - (v.y / sp) * 12, z: wb.st.pos.z - (v.z / sp) * 12 + 3.2 };
        toThree(back, weaponCam.at);
        const desigGt = eng.strike.designatedUid ? eng.strike.ground.find((g) => g.uid === eng.strike.designatedUid) : null;
        if (weaponCam.look === 'los' && desigGt) toThree(desigGt.pos, weaponCam.lookAt);
        else toThree({ x: wb.st.pos.x + (v.x / sp) * 55, y: wb.st.pos.y + (v.y / sp) * 55, z: wb.st.pos.z + (v.z / sp) * 55 }, weaponCam.lookAt);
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
      const ctx: CockpitContext = {
        s: sim.state, spec, groundAt: groundAtFn, now, tacan, runway: runwayEnds, otherRunways, bomber, damage: damageWords,
        avionics: eng.playerFx.avionics, hits: { on: hitsOn, ends: hitsEnds },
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
      };
      // Cockpit target padlock: keep pilot head tracking designated air bandit or ground/ship target
      if (padlockOn) {
        let tgtPos: Vec3 | null = null;
        const airTgt = eng.target(eng.designatedId);
        if (airTgt && !airTgt.down) tgtPos = airTgt.entity.pos;
        else if (eng.strike.designatedUid) {
          const gt = eng.strike.ground.find((g) => g.uid === eng.strike.designatedUid && !g.destroyed);
          if (gt) tgtPos = gt.pos;
        }
        if (tgtPos) {
          toThree(tgtPos, padlockVec).sub(drawPos);
          cockpit!.setPadlockDirection(padlockVec);
        } else {
          cockpit!.setPadlockDirection(null);
        }
      } else {
        cockpit!.setPadlockDirection(null);
      }
      cockpit!.setLightningFlash(lightning.flashIntensity);
      cockpit!.update(dt, { held: (a) => keys.viewHeld(a) }, drawQ, sun, hemi, ctx);
      cockpit!.applyToWorldCamera(camera, drawPos, drawQ);
      cameraSubjectLine = `COCKPIT · ${spec.name.toUpperCase()} · ${bomber.masterMode.toUpperCase()}${hudFlirOn ? ' · FLIR' : ''}${cockpitNvis ? ' · NVIS' : ''}${padlockOn ? ' · PADLOCK' : ''}`;
      for (const c of pendingClicks.splice(0)) {
        const what = cockpit!.click(c.x, c.y);
        if (what === 'gear') {
          if (demoActive) hud.flash('The demo pilot has the controls', now);
          else if (sim.state.data.weightOnWheels && keys.gearDown) hud.flash('Gear lever locked: weight on wheels', now);
          else { keys.gearDown = !keys.gearDown; sound.gearClunk(); hud.flash(keys.gearDown ? 'Gear down' : 'Gear up', now); }
        } else if (what === 'do:flapCycle') {
          if (demoActive) hud.flash('The demo pilot has the controls', now);
          else {
            const maxF = Math.max(1, spec.aero.flaps.length - 1);
            const nextF = (keys.flapSetting + 1) % (maxF + 1);
            keys.adopt({ ...sim.state.lastInput, flapSetting: nextF });
            sound.switchClick(false);
            sound.gearClunk();
            const lbl = nextF === 0 ? 'FLAPS: UP' : nextF === 1 ? 'FLAPS: T-O (BLC ACTIVE)' : 'FLAPS: LAND (BLC ACTIVE)';
            hud.flash(lbl, now, 2600);
          }
        } else if (what === 'do:hudFlirToggle') {
          sound.switchClick(false);
          hudFlirOn = !hudFlirOn;
          hud.flash(hudFlirOn ? 'HUD NIGHT VISION (FLIR): ON' : 'HUD NIGHT VISION (FLIR): OFF', now, 2600);
        } else if (what === 'do:cockpitNvisToggle') {
          sound.switchClick(false);
          cockpitNvis = !cockpitNvis;
          hud.flash(cockpitNvis ? 'COCKPIT LIGHTING: NIGHT-NVIS GREEN' : 'COCKPIT LIGHTING: DAY', now, 2600);
        } else if (what === 'do:navLights') {
          sound.switchClick(false);
          cycleNavLights(now);
        } else if (what === 'do:dispenseChaff') {
          sound.switchClick(false);
          if (eng.dispense(PLAYER, 'chaff')) hud.flash(`Chaff out (${eng.countermeasuresLeft().chaff} left)`, now, 1800);
          else hud.flash('Out of chaff', now, 1800);
        } else if (what === 'do:dispenseFlare') {
          sound.switchClick(false);
          if (eng.dispense(PLAYER, 'flare')) hud.flash(`Flare out (${eng.countermeasuresLeft().flare} left)`, now, 1800);
          else hud.flash('Out of flares', now, 1800);
        } else if (what && what.startsWith('do:')) {
          const allowDuringDemo = what === 'do:masterArm' || what === 'do:masterModeNav' || what === 'do:masterModeAa' || what === 'do:masterModeAg' || what === 'do:extinguishFire' || what === 'do:cueWso';
          if (demoActive && !allowDuringDemo) hud.flash('The demo pilot has the controls', now);
          else {
            if (what !== 'do:extinguishFire') {
              const heavy = what === 'do:masterArm' || what === 'do:bayDoors' || what === 'do:jettisonStores';
              sound.switchClick(heavy);
            }
            bomberEvent(what.slice(3), now);
          }
        } else if (what) { sound.switchClick(false); hud.flash(what, now); }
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
          : `PARACHUTE DESCENT · ${aglFt.toLocaleString('en-US')} FT AGL`;
      } else if (rig.mode === 'aircraft') {
        const list = listExternalAircraft();
        if (list.length > 0) {
          extAircraftIndex = ((extAircraftIndex % list.length) + list.length) % list.length;
          const item = list[extAircraftIndex]!;
          toThree(item.pos, tmpSubjectPos);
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
        actionTarget = resolveDesignatedSubject();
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
      lightning.update(ltDt, camera.position, camFwd, stormStrength, cloudBaseM, groundAtFn, (distM, peak) => {
        sound.thunder(distM, peak);
      });
      weather.setLightningFlash(lightning.flashIntensity);
    }
    weather.update({ dt, warp, paused: paused || sim.state.crashed !== null, camera, viewportPx: renderer.domElement.height, focus });
    nightLights.update(camera.position, now / 1000);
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
    const velXZ = vista ? { vx: vistaMove?.[0] ?? 0, vy: vistaMove?.[1] ?? 0 } : { vx: sNow.vel.x, vy: sNow.vel.y };
    const cullFwd = velVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
    if (loadedWorld && worldTerrain && worldBuildings) {
      const t0 = performance.now();
      loadedWorld.streamer.update(vista ? vista[0]! : sNow.pos.x, vista ? vista[1]! : sNow.pos.y, velXZ.vx, velXZ.vy);
      worldTerrain.update(camera.position);
      ocean.update(camera.position, oceanFrozen ?? now / 1000);
      worldBuildings.update(camera.position, 8, 2, cullFwd, 2.5, SUN_DIRECTION);
      worldRoads?.update(camera.position, 1, cullFwd);
      worldTrees?.setSun(SUN_DIRECTION, wxInfo.sunVisible);
      worldTrees?.setWind(wxInfo.windFromDeg, wxInfo.windMs, weather.clock);
      worldTrees?.update(camera.position, 2, cullFwd);
      const spent = performance.now() - t0;
      worldMs += (spent - worldMs) * 0.1;
      worldMsWorst = Math.max(spent, worldMsWorst * 0.995);
    }
    worldGroundCover?.setWind(wxInfo.windFromDeg, wxInfo.windMs, weather.clock);
    worldGroundCover?.update(camera.position, 2, velXZ, cullFwd);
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
    combatView.update(eng, camera, renderer.domElement.height, (a - 1) * SIM_DT, now / 1000);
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
    combatView.updateEjection(ejection.state, now / 1000);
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
    const hideExteriorInPit = inCockpit() && !weaponCam && spec.id !== 'tsr2';
    const prevModelVis = model.root.visible;
    if (hideExteriorInPit) model.root.visible = false;
    if (post) {
      // Project sun direction to screen UV for optical corona & subtle anamorphic streak (fades naturally with clouds/dusk)
      const sunWorld = tmpSubjectPos.copy(camera.position).addScaledVector(SUN_DIRECTION, 50_000);
      sunWorld.project(camera);
      const camFwd = velVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
      const align = Math.max(0, camFwd.dot(SUN_DIRECTION));
      const wxGlare = weather.info().sunVisible * SKY_LIGHT.beam;
      const inFront = sunWorld.z < 1 && align > 0.25;
      const glareStr = inFront ? Math.pow((align - 0.25) / 0.75, 1.8) * wxGlare * 0.88 : 0;
      post.setSunGlare(sunWorld.x * 0.5 + 0.5, sunWorld.y * 0.5 + 0.5, glareStr, SUN_TINT.r, SUN_TINT.g, SUN_TINT.b);
      post.setCameraAndSun(camera, SUN_DIRECTION, wxGlare);
    }
    gpuSection('horizon-shadow');
    horizonShadow?.update(camera.position.x, -camera.position.z, SUN_DIRECTION, dt);
    gpuSection('env-probe');
    refreshEnvironment(wxInfo.overcast, now);
    gpuSection('clouds');
    weather.renderClouds(renderer, camera);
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
    const nextWp = resolveActiveWaypoint({
      playerPos: sim.state.pos,
      homeAirfield: { id: homeAirfield.id, name: homeAirfield.name, x: homeAirfield.x, y: homeAirfield.y },
      groundAt: groundAtFn,
      mission: activeMission,
      hostilitiesOpen: Boolean(activeCampaign?.hostilitiesOpen),
      reconConfirmed,
      groundTargets: eng.strike.ground,
      airTargets: eng.targets,
      designatedAirId: eng.designatedId,
      hasAgOrdnance: eng.strike.bombsOnBoard().length > 0 || eng.agMissilesOnBoard().length > 0,
      rangeEnabled: params.get('range') !== '0',
      customWaypoints: plannedWaypoints.length >= 2 ? plannedWaypoints : undefined,
    }, manualWaypointIndex, diversionAirfields);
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
    weaponHud.draw(eng, camera, params.get('hud') === '0', bomber, inCockpit() && !weaponCam, {
      hudMode: realism.hud,
      waypoints,
      packageTot: tickState.latestPackageTot,
    });
    const fogOrMapNeeded = theaterMap.visible || sim.state.time - lastFogBgUpdateS >= 1.0;
    if (fogOrMapNeeded) {
      mapActiveGciIds.clear();
      for (const s of computeActiveNatoGci()) mapActiveGciIds.add(s.id);
      mapIadsAirIds.clear();
      if (theaterMap.visible) {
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
    }
    cameraBar.update({
      visible: params.get('hud') !== '0' && !endAsked && !theaterMap.visible && !vista && !hud.isHelpOpen(), // the H menu's settings reach the bottom of the screen
      activeId: cameraModeToBarId(rig.mode, weaponCam !== null, actionEnlarged),
      subjectLine: cameraSubjectLine,
      canCycle: !weaponCam && !ejection.active && (rig.mode === 'aircraft' || rig.mode === 'ground'),
      hasWeapon: eng.missiles.some((m) => !m.done) || eng.strike.bombs.length > 0,
      hasTarget: eng.targets.some((t) => !t.down) || eng.strike.ground.some((g) => !g.destroyed && !g.type.scoring),
      cockpitLocked,
    });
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
      api.ready = true;
      $('loading').classList.add('done');
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch((e: unknown) => {
  console.error(e);
  fatal(e instanceof AircraftDataError || e instanceof DataFileError || e instanceof LoadoutError ? e.message : `Something went wrong while starting:\n\n${e instanceof Error ? e.message : String(e)}`);
});
