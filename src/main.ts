import {
  DirectionalLight, FogExp2, HemisphereLight, PMREMGenerator, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer,
} from 'three';
import { Raycaster as ProbeRaycaster, Vector3 as ProbeVec } from 'three';
import terrainMeta from '../content/terrain/keflavik/meta.json';
import heightUrl from '../content/terrain/keflavik/height.f32?url';
import { aircraftById, aircraftCockpitUrl, aircraftLibrary, aircraftModelUrl, aircraftSkinTextures } from './data/aircraft';
import { AircraftDataError } from './data/aircraftLoader';
import { DataFileError } from './data/dataErrors';
import { damageWarnings } from './cockpit/damageWarnings';
import { targetLibrary, targetModelUrl } from './data/targets';
import { weaponLibrary } from './data/weapons';
import { buildGroundRange, groundContent } from './data/ground';
import { difficultyById } from './campaign/theater';
import {
  activeSovietAirhead, generateMissions, isKievAlive, loadSavedCampaign, newCampaign, resolveCampaignTurn, saveCampaign, spawnCampaignWorldTargets,
  type CampaignState, type GeneratedMission, type SortieReport,
} from './campaign/engine';
import { fitFor } from './data/countermeasures';
import { loadBinary } from './data/binary';
import {
  DEFAULT_WEATHER_ID, Engagement, LoadoutError, PLAYER, TerrainFollower, bomberStatus, buildCampaignAirTraffic, rippleWords, attitudeFromEuler, SIM_DT, WEATHER_PRESETS, angleBetween, length, loadoutEffect, makeSensorCheck, makeTakeoffPilot, makeTerrainWorld,
  neutralInput, parseDem, racetrackState, resolveLoadout, runwayFrame, startAirborne, startOnRunway, storesEffect, storesToDraw, sub, syncPlayer, tasFromKias,
  qRotate, trackLength, trimThrottle, turnRadius, weatherField, weatherPreset, windFavouredDirection, generateWeatherMap,
  type Battlespace, type CombatEvent, type Vec3, type ControlInput, type LosTerrain, type Racetrack, type RunwaySpec, type Simulation, type World, type WsoOrder,
} from './sim';
import {
  CHOICE_PARAMS, DEFAULT_AIRFIELD, KT_MS, applyChoice, applyGraphicsParam, choiceFromParams, describeChoice, fuelKgFor, placeById, showsMissionScreen, startAltitudeMslM,
  parseTargetChoice, startSpeedKt, type LoadoutCard, type TargetCard,
} from './mission/mission';
import { confirmEndMission, loadSavedChoice, showMissionScreen, type WorldInfo } from './ui/missionScreen';
import { showCampaignDebriefModal, showMissionBriefing } from './ui/missionBriefing';
import { KeyboardControls, type KeyEvent } from './input/keyboard';
import { buildAircraftModel } from './render/aircraftModel';
import { AirfieldField } from './render/airfieldField';
import { airfieldById, airfields, allRunways } from './data/airfields';
import { CameraRig, type CameraMode } from './render/cameras';
import { CockpitView, type CockpitPreset } from './render/cockpit/cockpitView';
import type { CockpitContext } from './render/cockpit/mfd';
import { applyHullSkin, loadHull } from './render/hull';
import { preloadWeaponModels } from './render/weaponModels';
import { modelOrientation, toThree } from './render/frames';
import { BlobShadow } from './render/shadow';
import { SunShadow, type ShadowQuality } from './render/sunShadow';
import { HORIZON, SKY_LIGHT, SUN_DIRECTION, makeSky, setSun } from './render/sky';
import { DEFAULT_TIME_OF_DAY_ID, clockText, hourAfter, parseHour, sunPosition, timeOfDayPreset } from './sim/timeOfDay';
import { WeatherRig, seaStateFromWeather, type CloudQuality } from './render/weatherRig';
import { buildTerrain } from './render/terrain';
import { Ocean, type OceanQuality } from './render/ocean';
import { HAZE_STRENGTH, installGroundHaze } from './render/groundHaze';
import { runwayApproaches } from './cockpit/hits';
import { seaStateFromBeaufort } from './render/oceanSpectrum';
import { cascadeFields } from './render/oceanFftMath';
import { WorldBuildings } from './render/worldBuildings';
import { WorldRoads } from './render/worldRoads';
import { WorldTrees } from './render/worldTrees';
import { WorldGroundCover } from './render/worldGroundCover';
import { sceneryFromParams } from './world/scenery';
import { WorldTerrain } from './render/worldTerrain';
import { Hud } from './ui/hud';
import { SensorOverlay } from './render/sensorOverlay';
import { CombatView } from './render/combatView';
import { PostFx, postSupported } from './render/postfx';
import { HAZE_MAX, hazeSource, type HazeSource } from './render/heatHaze';
import { AirEffects, type AirEffectsLevel } from './render/airEffects';
import { humidityFromWeather } from './sim/airEffects';
import { WeaponHud } from './ui/weaponHud';
import { TheaterMap } from './ui/theaterMap';
import { WsoMenu } from './ui/wsoMenu';
import { CrewComms } from './ui/crewComms';
import { Sound } from './ui/sound';
import { sensorPanelLines } from './ui/sensorPanel';
import { WorldLosTerrain } from './world/losTerrain';
import { ScriptBlobSource } from './world/blobs';
import { loadWorld, type LoadedWorld } from './world/loadWorld';

const $ = (id: string) => document.getElementById(id) as HTMLElement;

function fatal(message: string): void {
  const el = $('fatal');
  el.style.display = 'grid';
  el.textContent = message;
  $('mission').hidden = true;
  $('loading').classList.add('done');
}

/** Which start places the loaded world has scenery for. Without a world folder only the built-in Keflavik terrain is there. */
function worldInfoFor(w: LoadedWorld | null): WorldInfo {
  return {
    placeAvailable: (id) => {
      const p = placeById(id);
      if (!p) return false;
      if (!w) return id === 'keflavik' || id === 'range'; // the built-in Keflavik terrain reaches the weapons range
      const tx = w.grid.tileX(p.x);
      const ty = w.grid.tileY(p.y);
      return w.grid.inGrid(tx, ty) && w.grid.hasLand(tx, ty);
    },
    airfieldAvailable: (id) => {
      const a = airfieldById(id);
      if (!a) return false;
      if (!w) return id === DEFAULT_AIRFIELD; // only Keflavik is on the built-in terrain
      const tx = w.grid.tileX(a.x);
      const ty = w.grid.tileY(a.y);
      return w.grid.inGrid(tx, ty) && w.grid.hasLand(tx, ty);
    },
  };
}

/** The address without the choices the quick-start screen makes, so that going back to the screen starts from what was last picked there. */
function addressWithoutChoices(): string {
  const q = new URLSearchParams(location.search);
  for (const k of CHOICE_PARAMS) q.delete(k);
  const text = q.toString();
  return location.pathname + (text ? '?' + text : '');
}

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
  // Practice targets on the quick-start screen (W3): none, or each target that flies at set heights (the Bear), at each of them.
  const targetCards: TargetCard[] = [{ value: 'none', title: 'None', lines: ['Free flight, nothing to shoot at'] }];
  for (const t of targets.values()) {
    for (const ft of t.heightsFt ?? []) {
      const tas = t.speedKias ? tasFromKias(t.speedKias, ft * 0.3048) / KT_MS : t.cruiseMs / KT_MS;
      targetCards.push({ value: `${t.id}@${ft}`, title: `${t.name}, ${ft.toLocaleString('en-US')} ft`, lines: [`${t.speedKias ?? Math.round(tas)} knots indicated`, `${Math.round(tas)} knots true at that height`] });
    }
  }
  const loadoutsFor = (acId: string): LoadoutCard[] => {
    const s = aircraft.get(acId);
    return (s?.loadouts ?? []).map((l) => ({
      id: l.id, name: l.name, blurb: l.blurb, comingIn: l.comingIn, extraKg: storesEffect(resolveLoadout(l, s?.stations ?? [], weapons)).massKg,
    }));
  };

  // The quick-start screen (aircraft, weather, start, loadout, fuel, graphics) writes its choices as the same address options the game has
  // always had, so a link with options and a click on the screen do the same thing. `?menu=0` skips the screen (the tools use it).
  const address = new URLSearchParams(location.search);
  const showScreen = showsMissionScreen(address);
  let params = applyGraphicsParam(address);
  if (showScreen) {
    let initialChoice = choiceFromParams(address, loadSavedChoice());
    const worldReady = worldLoad.then(worldInfoFor, () => worldInfoFor(null));
    while (true) {
      const picked = await showMissionScreen({
        initial: initialChoice,
        worldReady,
        loadouts: loadoutsFor('tsr2'),
        loadoutsFor,
        targets: targetCards,
        targetName: (id) => targets.get(id)?.name,
      });
      if (!picked.campaign) {
        params = applyChoice(address, picked);
        break;
      }
      // Campaign mode: open the dedicated RAF / NATO Mission Briefing Room before launch!
      const cmp = loadSavedCampaign() ?? newCampaign(picked.difficulty ?? 'normal');
      const gen = generateMissions(cmp);
      const gm = gen.find((m) => m.id === picked.campaign) ?? gen[0];
      if (!gm) {
        params = applyChoice(address, picked);
        break;
      }
      const tsrSpec = aircraftById('tsr2');
      const { loadout: lSpec, effect: lFx } = loadoutEffect(tsrSpec, picked.loadout, weapons);
      const wCounts = new Map<string, number>();
      for (const st of lFx.stores) wCounts.set(st.weapon.name, (wCounts.get(st.weapon.name) ?? 0) + 1);
      const weaponsList = [...wCounts.entries()].map(([name, n]) => `${n}× ${name}`);
      const res = await showMissionBriefing({
        campaign: cmp,
        mission: gm,
        choice: picked,
        loadout: loadoutsFor('tsr2').find((l) => l.id === (lSpec?.id ?? picked.loadout)),
        weaponsList,
      });
      if (res === 'launch' || res === 'launch-ip') {
        if (res === 'launch-ip') picked.start = 'ip';
        params = applyChoice(address, picked);
        break;
      }
      if (res === 'new-campaign') {
        const fresh = newCampaign(cmp.difficulty, Math.floor(Date.now() % 100000));
        saveCampaign(fresh);
      }
      initialChoice = picked;
    }
  }
  const mission = choiceFromParams(params);
  let activeCampaign: CampaignState | null = null;
  let activeMission: GeneratedMission | null = null;
  if (mission.campaign) {
    activeCampaign = loadSavedCampaign() ?? newCampaign(mission.difficulty ?? 'normal');
    const generated = generateMissions(activeCampaign);
    activeMission = generated.find((m) => m.id === mission.campaign) ?? generated[0] ?? null;
  }
  const spec = aircraftById(mission.aircraft);
  const playerCm = fitFor(spec.countermeasures, `The aircraft file for the ${spec.name}`);
  // What the jet carries (`?load=` or the screen): its weight, drag, balance and inertia go into the flight model, its radar size into the
  // sensors. An unknown or not-yet-flyable loadout falls back to the first one.
  const { loadout, effect: storesFx } = loadoutEffect(spec, mission.loadout, weapons);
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
  const cloudParam = params.get('clouds');
  const cloudQuality: CloudQuality = cloudParam === '0' || cloudParam === 'off' ? 'off' : cloudParam === 'low' || cloudParam === 'high' ? cloudParam : 'medium';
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
  let airPlace: ReturnType<typeof placeById> | null = null;
  if (mission.start === 'ip' && activeMission) {
    // 15 NM (27.78 km) out from the objective along the briefed IP-to-target attack axis, pointed straight at the objective.
    const standoffM = 15 * 1852;
    let dx = activeMission.ipX - activeMission.targetX;
    let dy = activeMission.ipY - activeMission.targetY;
    let len = Math.hypot(dx, dy);
    if (len < 1000) {
      dx = homeAirfield.x - activeMission.targetX;
      dy = homeAirfield.y - activeMission.targetY;
      len = Math.hypot(dx, dy);
    }
    const ux = len > 1 ? dx / len : -1;
    const uy = len > 1 ? dy / len : 0;
    const spawnX = activeMission.targetX + ux * standoffM;
    const spawnY = activeMission.targetY + uy * standoffM;
    const headingDeg = ((Math.atan2(activeMission.targetX - spawnX, activeMission.targetY - spawnY) * 180) / Math.PI + 360) % 360;
    airPlace = {
      id: 'ip',
      name: `${activeMission.title} (15 NM IP)`,
      note: 'In-flight near the campaign objective.',
      x: spawnX,
      y: spawnY,
      headingDeg,
    };
  } else if (mission.start === 'air') {
    const place = placeById(mission.place) ?? null;
    airPlace = place && (loadedWorld || place.id === 'keflavik' || place.id === 'range') ? place : null;
  }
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
  // The low layer of haze lives in the shared fog code, so it goes in before any material compiles. `?groundhaze=0` leaves the fog even; a number sets how thick the layer is.
  const groundHaze = installGroundHaze(params.has('groundhaze') ? Number(params.get('groundhaze')) : HAZE_STRENGTH);
  let renderer: WebGLRenderer;
  // The picture is drawn into a high-range image first (for glow and a soft highlight roll-off) unless `?post=0` or the browser cannot do it.
  // That image has its own anti-aliasing, so the screen's own is only wanted when it is not used.
  const wantPost = params.get('post') !== '0' && postSupported();
  try {
    renderer = new WebGLRenderer({ antialias: !wantPost, powerPreference: 'high-performance' });
  } catch {
    throw new Error('This browser could not start 3D graphics (WebGL). Try a recent Chrome, Edge, Firefox or Safari with hardware acceleration turned on.');
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, Number(params.get('pr') ?? 2)));
  // Drawing counts are reset once per frame (not per render call), so stats() covers the world and the cockpit together.
  renderer.info.autoReset = false;
  renderer.setSize(window.innerWidth, window.innerHeight);
  $('view').appendChild(renderer.domElement);
  const post = wantPost
    ? PostFx.create(renderer, { bloom: params.get('bloom') !== '0', samples: params.has('msaa') ? Number(params.get('msaa')) : 4, haze: params.get('haze') !== '0', ...(params.has('bloomstr') ? { bloomStrength: Number(params.get('bloomstr')) } : {}) })
    : null;

  const scene = new Scene();
  const fog = new FogExp2(HORIZON, 0.000048);
  scene.fog = fog;
  const sky = makeSky();
  scene.add(sky);
  const hemi = new HemisphereLight('#c3d6ee', '#5d594b', 1.5);
  scene.add(hemi);
  const sun = new DirectionalLight('#fff0d8', 3.1);
  sun.position.copy(SUN_DIRECTION).multiplyScalar(1000);
  scene.add(sun);
  scene.add(sun.target);
  // Real sun shadows round the aircraft (on itself, the runway and the buildings); `?shadows=off|normal|high`.
  const shadowParam = params.get('shadows');
  const sunShadow = new SunShadow(renderer, sun, shadowParam === 'off' || shadowParam === '0' ? 'off' : shadowParam === 'high' ? 'high' : 'normal' satisfies ShadowQuality);
  // The sea follows the weather: the same wind, and the swell the weather brings (see the weather options above).
  const seaState = seaStateFromWeather(weather.system.state);
  const oceanQuality = (['low', 'medium', 'high'].includes(params.get('oceanq') ?? '') ? params.get('oceanq') : 'medium') as OceanQuality;
  const ocean = new Ocean(seaState, oceanQuality, renderer, params.get('oceanfft') !== '0', weather.uniforms);
  weather.attach({ scene, sun, hemi, fog, sky, ocean });
  const oceanFrozen = params.has('seat') ? Number(params.get('seat')) : null;
  // How much scenery to draw: the graphics level picks a tier (Fast low, Balanced medium, Best high); ?scenery=low|medium|high overrides it.
  const scenery = sceneryFromParams(params);
  let worldTerrain: WorldTerrain | null = null;
  let worldBuildings: WorldBuildings | null = null;
  let worldRoads: WorldRoads | null = null;
  let worldTrees: WorldTrees | null = null;
  let worldGroundCover: WorldGroundCover | null = null;
  if (loadedWorld) {
    worldTerrain = new WorldTerrain(loadedWorld, world, ocean, renderer.capabilities.getMaxAnisotropy(), {
      relief: Number(params.get('relief') ?? 0.7),
      detail: Number(params.get('detail') ?? 1),
      reach: scenery.terrainReach,
    });
    const airfieldExclusions = airfields().map((a) => ({ x: a.x, y: a.y, radiusM: a.radiusM + 900 }));
    // Buildings near the runway sit on the sim's levelled ground, not on the raw terrain.
    // (Every airfield in the country has levelled ground, so each has a zone.)
    worldBuildings = new WorldBuildings(loadedWorld, world, airfieldExclusions, scenery.buildingReach, weather.uniforms);
    scene.add(worldTerrain.group);
    scene.add(worldBuildings.group);
    // Real roads (?roads=0 turns them off, leaving the photo's own faint roads).
    // Trees in the forests (?trees=0 turns them off).
    if (params.get('trees') !== '0') {
      worldTrees = new WorldTrees(loadedWorld, world, worldTerrain.landFields, scenery);
      scene.add(worldTrees.group);
    }
    // Procedural 3D Icelandic ground cover: volcanic boulders, mossy lava hummocks, dwarf birch scrub & heather tussocks (?cover=0 turns off).
    if (params.get('cover') !== '0') {
      worldGroundCover = new WorldGroundCover(loadedWorld, world, worldTerrain.landFields, airfieldExclusions, scenery, weather.uniforms);
      scene.add(worldGroundCover.group);
    }
    if (params.get('roads') !== '0' && loadedWorld.roads.size > 0) {
      worldRoads = new WorldRoads(loadedWorld, world, renderer.capabilities.getMaxAnisotropy(), scenery.terrainReach, weather.uniforms);
      scene.add(worldRoads.group);
    }
  } else {
    scene.add(buildTerrain(world, terrainMeta, weather.uniforms));
  }
  // Dynamic sky environment map built from the same live sky uniforms the player sees: refreshes automatically on
  // dawn/dusk/weather shifts so PBR reflections on wet runways, roads, buildings, TSR-2 hull, cockpit & warships stay true.
  const pmrem = new PMREMGenerator(renderer);
  const skyScene = new Scene();
  skyScene.add(makeSky());
  let envRt = pmrem.fromScene(skyScene, 0, 1, 400000);
  scene.environment = envRt.texture;
  let lastEnvAt = -1e9;
  let lastEnvSunY = Number.NaN;
  let lastEnvOv = Number.NaN;
  let lastEnvRain = Number.NaN;

  // Every airfield is drawn when the aircraft comes near it: PBR runways with rain puddles, markings, PAPI/edge lights and windsocks.
  const airfieldField = new AirfieldField(loadedWorld ? airfields() : [homeAirfield], world, renderer, {
    placeholdersFor: loadedWorld ? undefined : DEFAULT_AIRFIELD,
    weatherUniforms: weather.uniforms,
    loadedWorld,
    onBuilt: (g) => sunShadow.receive(g),
  });
  if (!loadedWorld) airfieldField.prime(startX, startY);
  scene.add(airfieldField.group);

  // Preload ported 3D SF2 weapon models (UK 1000 lb Mk 10, AGM-65, Harpoon/Sea Eagle, ALQ-101 ECM, TSR-2 Recon Pod)
  await preloadWeaponModels(renderer.capabilities.getMaxAnisotropy());

  // The aircraft's metal and paint reflect the live `scene.environment` (`?hull=0` skips the supplied 3D model and shows the simple built-in shape).
  let hull;
  const modelUrl = aircraftModelUrl(spec);
  if (modelUrl && params.get('hull') !== '0') {
    try {
      hull = await loadHull(modelUrl, spec, { maxAnisotropy: renderer.capabilities.getMaxAnisotropy() });
      if (mission.skin) {
        const skinMap = aircraftSkinTextures(spec.id, mission.skin);
        if (Object.keys(skinMap).length > 0) await applyHullSkin(hull, skinMap, renderer.capabilities.getMaxAnisotropy());
      }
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

  const camera = new PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.8, 220000);
  const towerAlong = Math.min(1000, rw.length * 0.33);
  const towerAcross = -(rw.spec.widthM / 2 + 160);
  const tx = rw.x0 + rw.ux * towerAlong - rw.uy * towerAcross;
  const ty = rw.y0 + rw.uy * towerAlong + rw.ux * towerAcross;
  const rig = new CameraRig(camera, groundHeight, new Vector3(tx, world.groundHeight(tx, ty) + 29, -ty));
  // The front cockpit (F1, F2, F3, Shift+F1), if the aircraft file gives an eye point. It is its own small scene drawn
  // over the world; see src/render/cockpit/cockpitView.ts.
  const eyeM = spec.visual?.cockpitEyeM;
  const cockpit = eyeM ? new CockpitView({ fwd: eyeM[0], right: eyeM[1], down: eyeM[2] }, { envMap: envRt.texture, maxAnisotropy: renderer.capabilities.getMaxAnisotropy(), aircraftId: spec.id, cockpitUrl: aircraftCockpitUrl(spec) }) : null;
  cockpit?.setAspect(window.innerWidth / window.innerHeight);
  const requested = params.get('cam') as CameraMode | null;
  if (requested === 'chase' || requested === 'orbit' || requested === 'tower') rig.setMode(requested);
  if (requested === 'cockpit' && cockpit) {
    rig.setMode('cockpit');
    // In the cockpit, ?yaw= and ?pitch= turn the head (degrees) and ?fov= sets the field of view (for screenshots).
    cockpit.setPreset((['front', 'wide', 'narrow', 'tilted'] as const).find((p) => p === params.get('cpit')) ?? 'front');
    if (params.has('yaw')) cockpit.baseYaw = Number(params.get('yaw'));
    if (params.has('pitch')) cockpit.basePitch = Number(params.get('pitch'));
    if (params.has('fov')) cockpit.fov = Number(params.get('fov'));
    cockpit.yaw = cockpit.baseYaw;
    cockpit.pitch = cockpit.basePitch;
    if (params.get('cart') === '0') cockpit.artVisible = false;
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
  let hitsOn = params.get('hits') !== '0';

  // Debug camera for checking scenery anywhere in the country: ?vista=east,north,altitude,heading,pitch (metres from Keflavik, degrees).
  // The aircraft stays parked and paused; the camera and the streaming follow the vista instead.
  // ?vistaMove=east,north makes the vista camera travel at that many metres per second (used to test streaming on a long fly-through).
  const vistaMove = params.get('vistaMove')?.split(',').map(Number) ?? null;
  const vistaRaw = params.get('vista')?.split(',').map(Number) ?? null;
  const vista = vistaRaw && vistaRaw.length >= 3 && vistaRaw.every((n) => Number.isFinite(n)) && loadedWorld ? vistaRaw : null;
  if (loadedWorld && worldTerrain && worldBuildings) {
    const px = vista ? vista[0]! : startX;
    const py = vista ? vista[1]! : startY;
    if (vista) await loadedWorld.streamer.preload(px, py);
    $('loading').textContent = 'Building the scenery…';
    await worldTerrain.prime(px, py);
    airfieldField.prime(px, py);
    worldBuildings.prime(px, py);
    await worldRoads?.prime(px, py);
    worldTrees?.prime(px, py);
    worldGroundCover?.prime(px, py);
  }

  const hudRoot = $('hud');
  if (params.get('hud') === '0') hudRoot.style.display = 'none';
  const hud = new Hud(hudRoot, spec);
  const keys = new KeyboardControls(window);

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
  const AXIS_Z = new Vector3(0, 0, 1);
  // The player's jet after it is shot down (D1): the model is hidden, a wreck falls on in the view only, and trails fire and smoke to the ground.
  let wreck: { pos: Vec3; vel: Vec3; landed: boolean; roll: number; rollRate: number; pitch: number; pitchRate: number } | null = null;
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
  const fuelKg = fuelKgFor(mission.fuel, spec.mass);
  // An air start: over the place, on its heading, at the chosen height (raised if mountains lie ahead), at a believable speed, with the
  // throttle that holds that speed. The throttle is worked out once, on the first start, and kept for restarts.
  let airThrottle: number | null = null;
  function startInAir(p: NonNullable<typeof airPlace>): void {
    const isCampaignIp = Boolean(activeMission && mission.start === 'ip');
    const aglFt = isCampaignIp
      ? (activeMission!.kind === 'RECON' || activeMission!.kind === 'ANTI-SHIP' ? 9500 : 4500)
      : mission.altitudeFt;
    const altitudeMslM = startAltitudeMslM((x, y) => world.groundHeight(x, y), p, aglFt);
    const rawKt = isCampaignIp ? 435 : startSpeedKt(aglFt);
    const speedKt = spec.id === 'tsr2' ? rawKt : Math.min(rawKt, Math.max(85, spec.limits.vmoKias * 0.72));
    // Burn realistic outbound transit fuel for a near-objective start, while keeping generous reserves for testing and combat.
    let startFuelKg = fuelKg;
    if (isCampaignIp) {
      const legKm = Math.hypot(p.x - homeAirfield.x, p.y - homeAirfield.y) / 1000;
      const burnedKg = Math.round(legKm * 9.0);
      startFuelKg = Math.max(Math.min(fuelKg, 3600), fuelKg - burnedKg);
    }
    const opts = { x: p.x, y: p.y, altitudeMslM, headingRad: (p.headingDeg * Math.PI) / 180, speedMs: speedKt * KT_MS, fuelKg: startFuelKg, stores: storesFx };
    airThrottle ??= trimThrottle(spec, world, opts);
    sim = startAirborne(spec, world, { ...opts, throttle: airThrottle });
    keys.adopt({ ...neutralInput(), throttle: airThrottle, gearDown: false, flapSetting: 0, parkingBrake: false, assist: true });
  }
  let gunWarned = false;
  let reverse = false;
  function restart(): void {
    if (airPlace) {
      startInAir(airPlace);
    } else {
      const t = takeOff();
      reverse = t.reverse;
      sim = startOnRunway(spec, world, t.runway, { reverse, fuelKg, stores: storesFx });
      demo = makeTakeoffPilot(t.runway, { reverse });
      keys.adopt({ ...neutralInput(), throttle: 0, gearDown: true, flapSetting: 1, parkingBrake: !demoWanted, assist: true });
    }
    wreck = null;
    model.root.visible = true;
    capture();
    prevPos.copy(curPos);
    prevQ.copy(curQ);
    if (battle) startSensorCheck(); // the drone is put back ahead of the jet
    startCombat(); // the missiles are back on their rails and the target back on its track
    weaponCam = null;
    tfr.setSwitch(false);
    tfr.reset();
    lastBayDoor = 0;
    if (tfrAtStart) { tfrAtStart = false; tfr.toggle(); } // ?tfr=1 switches terrain following on at the start (for the check tools)
  }

  // ---- Sensor check (W0): Alt+S or ?sensors=1. A test radar at Keflavik watches the jet; a test heat-seeker on the jet watches a drone. ----
  let battle: Battlespace | null = null;
  let overlay: SensorOverlay | null = null;
  const sensorPanel = $('sensorpanel');
  // The sun, from three.js axes (east, up, -north) into the sim's (east, north, up).
  // The sun moves with the time of day: it starts at `?tod=` (a name, hours, or a clock time) and travels on as the flight goes (`?todrate=60` for a time-lapse).
  // `sunDir` is one object that the sensors keep a hold of, so it is changed in place.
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
  // Terrain following (W1): the TSR-2's autopilot mode for the pitch axis, run before each simulation step (K, or the switch on the left console).
  const tfr = new TerrainFollower();
  let lastBayDoor = 0;
  let tfrAtStart = params.get('tfr') === '1';
  const groundAtFn = (x: number, y: number): number => world.groundHeight(x, y);
  const combatView = new CombatView(null, renderer.capabilities.getMaxAnisotropy());
  scene.add(combatView.group);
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
      if (ac.id === 'tsr2' || ac.id === 'tsr2-gr3a') continue;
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
      playerFuelCapacityKg: spec.mass.fuelCapacityKg,
      seed: Number(params.get('seed') ?? 7),
    });
    model.showStores(() => true);
    model.setBayDoor(0);
    // The weapons range (W1): bombing circle, vehicles, a radar van, a missile launcher, a bunker, a hangar and a runway section on the lava field south of Keflavik.
    if (params.get('range') !== '0' && !activeCampaign) eng.strike.addGround(buildGroundRange(groundAtFn));
    // Dynamic Campaign world (Operation Northern Watch): live Soviet warships at 200 NM east, East Iceland SAMs & Ring Road armour, plus dynamic NATO & Soviet AI airspace.
    reconConfirmed = false;
    airKills = 0;
    if (activeCampaign && activeMission) {
      const diff = difficultyById(activeCampaign.difficulty);
      eng.samDefense.enabled = true;
      // Turn 1 Cold War shadowing overflight: Soviet Northern Fleet holds fire to make NATO question if it is an exercise!
      eng.samDefense.holdFire = !activeCampaign.hostilitiesOpen;
      eng.samDefense.reactionScale = diff.samReactionScale;
      eng.samDefense.lethalityScale = diff.lethalityScale;
      const worldTargets = spawnCampaignWorldTargets(activeCampaign, groundAtFn, groundContent().types);
      eng.strike.addGround(worldTargets);
      let bestT = worldTargets[0] ?? null;
      let bestD = Infinity;
      for (const gt of worldTargets) {
        const d = Math.hypot(gt.pos.x - activeMission.targetX, gt.pos.y - activeMission.targetY);
        if (d < bestD) { bestD = d; bestT = gt; }
      }
      if (bestT) eng.strike.designatedUid = bestT.uid;
      // Set Blue Vixen radar to 40 NM (for 15 NM IP start) or 80 NM SEA/GMTI for normal departure.
      eng.radar.rangeIndex = mission.start === 'ip' ? 2 : 3;
      eng.radar.setMode(activeMission.kind === 'RECON' || activeMission.kind === 'ANTI-SHIP' ? 'SEA' : 'GMTI');
      // Spawn living dynamic NATO & strictly 1986 airfield-gated Soviet AI flights!
      const liveFleet = activeCampaign.taskForces.find((tf) => tf.ships.some((s) => !s.destroyed)) ?? null;
      const airhead = activeSovietAirhead(activeCampaign);
      const aiFlights = buildCampaignAirTraffic({
        phase: activeCampaign.phase,
        hostilitiesOpen: activeCampaign.hostilitiesOpen,
        objectivePos: { x: activeMission.targetX, y: activeMission.targetY },
        eastContested: activeCampaign.fronts.some((f) => f.active),
        kievAlive: isKievAlive(activeCampaign),
        fleetPos: liveFleet ? { x: liveFleet.x, y: liveFleet.y } : null,
        sovietAirheadPos: airhead ? { x: airhead.x, y: airhead.y } : null,
        aircraftLookup: (id) => aircraft.get(id),
      });
      for (const fl of aiFlights) eng.addTarget(fl.data, fl.track, fl.s0, fl.team);
    }
    combatView.setStrike(eng.strike);
    if (targetSpec && targetChoice) {
      const tas = targetSpec.speedKias ? tasFromKias(targetSpec.speedKias, targetChoice.heightFt * 0.3048) : targetSpec.cruiseMs;
      const { track, s0 } = targetTrack(targetChoice.heightFt, tas);
      eng.addTarget({
        id: targetSpec.id, name: targetSpec.name, signatures: targetSpec.signatures, power: targetSpec.power, speedKias: targetSpec.speedKias,
        cruiseMs: targetSpec.cruiseMs, damage: targetSpec.damage, gun: targetSpec.gun, enginesM: targetSpec.enginesM, countermeasures: targetCm.get(targetSpec.id),
      }, track, s0);
    }
  }
  let targetHinted = false;
  let reconConfirmed = false;
  let airKills = 0;
  /** What a burst did, in a sentence. */
  function burstWords(e: Extract<CombatEvent, { kind: 'burst' }>): string {
    const name = e.targetName ?? 'the target';
    const where = e.direct ? `Direct hit on the ${name}` : `Hit: burst ${Math.max(1, Math.round(e.missM))} m from the ${name}`;
    const gone = e.hits.filter((h) => h.destroyedNow).map((h) => `${h.name} destroyed${h.fireNow ? ' (fire)' : ''}`);
    const hurt = e.hits.filter((h) => !h.destroyedNow && h.points > 20).slice(0, 2).map((h) => `${h.name} damaged`);
    const what = [...gone, ...hurt].slice(0, 4).join(', ');
    return `${where}${what ? ': ' + what : ''}${e.killed ? `. ${name} going down (${e.cause})` : ''}`;
  }
  // The weapon camera (F9 behind the missile, Shift+F9 from behind it towards its target), held for a moment on the burst.
  let damageWords: string[] = [];
  let damageWordsAt = 0;
  let weaponCam: { look: 'weapon' | 'los'; missileId: string; holdUntil: number | null; at: Vector3; lookAt: Vector3 } | null = null;
  // For the check tools (`__sf2.checkCam`): a camera held at an offset from a target, in the target's own axes (forward, right, down), looking at it.
  let checkCam: { index: number; offset: Vec3 } | null = null;

  restart();
  if (params.get('sensors') === '1') startSensorCheck();
  let demoActive = demoWanted;
  let paused = params.get('paused') === '1' || vista !== null;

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
  const pendingClicks: Array<{ x: number; y: number }> = [];
  canvas.addEventListener('pointerdown', (e) => { window.focus(); dragging = true; dragDist = 0; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    if (inCockpit() && dragDist < 5) {
      const r = canvas.getBoundingClientRect();
      pendingClicks.push({ x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 });
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    dragDist += Math.abs(e.movementX) + Math.abs(e.movementY);
    if (inCockpit()) cockpit!.drag(e.movementX, e.movementY);
    else rig.drag(e.movementX, e.movementY);
  });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (inCockpit()) cockpit!.zoom(e.deltaY); else rig.zoom(e.deltaY); }, { passive: false });
  canvas.addEventListener('dblclick', () => { if (inCockpit()) cockpit!.reset(); else rig.resetOffsets(); });
  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight);
    post?.resize();
    weaponHud.resize();
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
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
  const wsoMenu = new WsoMenu(
    (order) => runWsoOrder(order, performance.now()),
    document.body,
    eng.wso.profile,
    () => ({
      ecmOn: eng.rwr.ecmOn,
      radarMode: eng.radar.mode,
    }),
  );
  window.addEventListener('keydown', (e) => {
    if (wsoMenu.visible && wsoMenu.handleKey(e.code)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (theaterMap.visible && e.code === 'Escape') {
      theaterMap.hide();
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  const compass8 = (deg: number): string => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;
  const bombWords = (): string => {
    const st = eng.strike;
    if (eng.selectedAgMissile) {
      const m = eng.agMissilesOnBoard().find((x) => x.id === eng.selectedAgMissile);
      if (m) {
        const cue = eng.wso.status.weaponLock.cueText;
        return `${m.name} selected (${m.count} left)${cue ? ` · ${cue}` : ''}`;
      }
    }
    const b = st.bombsOnBoard().find((x) => x.id === st.selectedId);
    if (!b) return st.bombsOnBoard().length || eng.agMissilesOnBoard().length ? 'Air-to-ground weapons off' : 'No air-to-ground weapons on board';
    return `${b.name} selected (${b.count} left${b.inBay ? `, ${b.inBay} in the bay` : ''}) · ${st.fuze} fuze · ripple ${rippleWords(st.rippleCount)}${st.rippleCount > 1 ? ` at ${st.rippleIntervalS} s` : ''}`;
  };
  /** Carry out one of the bomber's or Phase B avionics/WSO actions. Returns true if it was one. */
  const bomberEvent = (ev: KeyEvent | string, now: number): boolean => {
    const st = eng.strike;
    switch (ev) {
      case 'tfrToggle':
        if (demoActive) hud.flash('The demo pilot has the controls', now);
        else hud.flash(tfr.toggle(), now);
        return true;
      case 'tfrClearance': hud.flash(tfr.cycleClearance(), now); return true;
      case 'tfrRide': hud.flash(tfr.cycleRide(), now); return true;
      case 'bayDoors': hud.flash(st.toggleBay().message, now); return true;
      case 'masterArm': hud.flash(st.toggleMaster() ? 'MASTER ARM: ARMED' : 'MASTER ARM: SAFE', now); return true;
      case 'fuzeToggle': hud.flash(`Fuze: ${st.toggleFuze() === 'delay' ? 'DELAY (0.15 s: good against bunkers and runways)' : 'INSTANT (best against soft targets)'}`, now); return true;
      case 'weaponAgNext':
      case 'weaponAgPrev':
        eng.selectAgNext(ev === 'weaponAgPrev' ? -1 : 1);
        eng.trigger = 'ground';
        hud.flash(bombWords(), now, 4000);
        return true;
      case 'rippleNext':
      case 'ripplePrev': {
        const n = st.cycleRipple(ev === 'ripplePrev' ? -1 : 1);
        hud.flash(`Ripple: ${rippleWords(n)} ${n === 1 ? 'bomb' : 'bombs'} per press of Enter`, now);
        return true;
      }
      case 'rippleIntervalNext':
      case 'rippleIntervalPrev':
        hud.flash(`Ripple interval ${st.cycleInterval(ev === 'rippleIntervalPrev' ? -1 : 1)} s`, now);
        return true;
      case 'triggerToggle':
        if (eng.trigger === 'ground') { eng.trigger = 'air'; hud.flash('A/A: Enter fires the missile (Backspace picks it)', now); }
        else { eng.trigger = 'ground'; if (!st.selectedId && !eng.selectedAgMissile) eng.selectAgNext(1); hud.flash(bombWords(), now, 4000); }
        return true;
      case 'jettisonStores': hud.flash(st.jettison(eng.strikePlayer()).message, now, 4000); return true;
      case 'jettisonTanks': hud.flash('No drop tanks are carried (TSR-2 flies on internal fuel)', now); return true;
      case 'targetGroundNext':
      case 'targetGroundPrev':
      case 'targetGroundClosest': {
        const t = st.designate(ev === 'targetGroundNext' ? 'next' : ev === 'targetGroundPrev' ? 'prev' : 'closest', sim.state.pos);
        hud.flash(t ? `Ground target: ${t.type.name}, ${(Math.hypot(t.pos.x - sim.state.pos.x, t.pos.y - sim.state.pos.y) / 1000).toFixed(1)} km, bearing ${Math.round((Math.atan2(t.pos.x - sim.state.pos.x, t.pos.y - sim.state.pos.y) * 180 / Math.PI + 360) % 360)}°` : 'No ground targets left', now);
        return true;
      }
      case 'radioMenu':
        wsoMenu.toggle();
        return true;
      case 'theaterMap':
        theaterMap.toggle();
        return true;
      case 'ecmJammer':
        hud.flash(eng.rwr.toggleEcm(eng.stores).message, now, 4000);
        return true;
      case 'radarOff':
        eng.radar.setMode('OFF');
        hud.flash('Blue Vixen radar: OFF', now);
        return true;
      case 'radarModeNext':
      case 'radarModePrev': {
        const m = eng.radar.cycleMode(ev === 'radarModePrev' ? -1 : 1);
        hud.flash(`Blue Vixen radar: ${m} (${eng.radar.rangeNm} NM)`, now);
        return true;
      }
      case 'radarRangeNext':
      case 'radarRangePrev': {
        const r = eng.radar.cycleRange(ev === 'radarRangePrev' ? -1 : 1);
        hud.flash(`Blue Vixen range: ${r} NM`, now);
        return true;
      }
      case 'radarTargetNext':
      case 'radarTargetPrev': {
        const c = eng.radar.selectNext(ev === 'radarTargetPrev' ? -1 : 1);
        hud.flash(c ? `Radar contact: ${c.name} (${(c.rangeM / 1852).toFixed(1)} NM)` : 'No radar contacts', now);
        return true;
      }
      case 'radarLock': {
        const c = eng.radar.lockSelected();
        if (c && c.kind === 'air') eng.designatedId = c.id;
        else if (c) eng.strike.designatedUid = c.id;
        hud.flash(c ? `Blue Vixen LOCK: ${c.name} (${(c.rangeM / 1852).toFixed(1)} NM)` : 'No radar contact to lock', now);
        return true;
      }
      case 'radarDeselect':
        eng.radar.unlock();
        hud.flash('Blue Vixen radar unlocked', now);
        return true;
      case 'wsoToggleAutoLase':
        runWsoOrder('toggleAutoLase', now);
        return true;
      case 'wsoAcquireThreat':
        runWsoOrder('acquireThreat', now);
        return true;
      case 'skipEncounter': {
        if (!activeMission) {
          hud.flash('Autopilot Skip (Alt+N) is used on Campaign sorties — press Alt+M for Theater Map', now, 4500);
          return true;
        }
        if (sim.state.crashed) return true;
        const distToTgt = Math.hypot(sim.state.pos.x - activeMission.targetX, sim.state.pos.y - activeMission.targetY);
        const anyKills = eng.strike.ground.some((g) => g.destroyed);
        if (!reconConfirmed && !anyKills && distToTgt > 65_000) {
          // Skip outbound transit to the Initial Point (IP), burning realistic Hi-Lo-Hi TSR-2 internal fuel.
          const legKm = Math.hypot(activeMission.ipX - sim.state.pos.x, activeMission.ipY - sim.state.pos.y) / 1000;
          const burnedKg = Math.round(legKm * 9.8);
          const nextFuelKg = Math.max(1800, sim.state.fuelKg - burnedKg);
          const gIp = Math.max(0, groundAtFn(activeMission.ipX, activeMission.ipY));
          const altM = Math.max(gIp + 900, activeMission.kind === 'RECON' || activeMission.kind === 'ANTI-SHIP' ? 3200 : 1400);
          const hdg = Math.atan2(activeMission.targetX - activeMission.ipX, activeMission.targetY - activeMission.ipY);
          const opts = { x: activeMission.ipX, y: activeMission.ipY, altitudeMslM: altM, headingRad: hdg, speedMs: 225, fuelKg: nextFuelKg, stores: sim.stores };
          const thr = trimThrottle(spec, world, opts);
          sim = startAirborne(spec, world, { ...opts, throttle: thr });
          keys.adopt({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, parkingBrake: false, assist: true });
          demoActive = false;
          tfr.setSwitch(false);
          tfr.reset();
          eng.syncPlayer(sim.state, sim.stores.rcsM2);
          capture();
          prevPos.copy(curPos);
          prevQ.copy(curQ);
          if (loadedWorld) void loadedWorld.streamer.preload(activeMission.ipX, activeMission.ipY);
          const rdrHint = activeMission.kind === 'RECON' || activeMission.kind === 'ANTI-SHIP' ? 'SEA' : 'GMTI';
          hud.flash(`AUTOPILOT SKIP → IP (${Math.round(legKm / 1.852)} NM transit, burned ${burnedKg} kg fuel). Target 28 NM ahead — Blue Vixen ${rdrHint} ready!`, now, 8000);
        } else {
          // Skip RTB to Keflavik (BIKF) 12 NM final approach.
          const rtbX = -22_000;
          const rtbY = 0;
          const legKm = Math.hypot(sim.state.pos.x - rtbX, sim.state.pos.y - rtbY) / 1000;
          const burnedKg = Math.round(legKm * 8.5);
          const nextFuelKg = Math.max(850, sim.state.fuelKg - burnedKg);
          const opts = { x: rtbX, y: rtbY, altitudeMslM: 1100, headingRad: Math.PI / 2, speedMs: 175, fuelKg: nextFuelKg, stores: sim.stores };
          const thr = trimThrottle(spec, world, opts);
          sim = startAirborne(spec, world, { ...opts, throttle: thr });
          keys.adopt({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, parkingBrake: false, assist: true });
          demoActive = false;
          tfr.setSwitch(false);
          tfr.reset();
          eng.syncPlayer(sim.state, sim.stores.rcsM2);
          capture();
          prevPos.copy(curPos);
          prevQ.copy(curQ);
          if (loadedWorld) void loadedWorld.streamer.preload(rtbX, rtbY);
          hud.flash(`AUTOPILOT SKIP → RTB Keflavik (12 NM final, burned ${burnedKg} kg fuel). Land on BIKF or press Esc to Debrief!`, now, 8000);
        }
        return true;
      }
      default: return false;
    }
  };

  // ---- Main loop ----
  let acc = 0;
  let endAsked = false;
  let last = performance.now();
  let fps = 60;
  let simRate = 1;
  let manual: ControlInput = keys.read(0, maxFlap);
  // Time the scenery code itself spends each frame (JavaScript only, so it means the same on any computer, unlike frame rate).
  let worldMs = 0;
  let worldMsWorst = 0;
  let frames = 0;
  const api = {
    /** How much of each air effect is showing (0..1), for tools. */
    airfx: Object.assign(() => ({ ...airfx.shown, level: airfxLevel }), { setDebug: (d: typeof airfx.debug) => { airfx.debug = d; } }),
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
      weaponCam = { look: 'weapon', missileId: '__check__', holdUntil: Number.POSITIVE_INFINITY, at: new Vector3(), lookAt: new Vector3() };
    },
    /** The shot-down player's falling wreck (D1), or null. */
    wreck: () => wreck,
    weaponCam: () => (weaponCam ? { look: weaponCam.look, missileId: weaponCam.missileId, holding: weaponCam.holdUntil !== null } : null),
    /** The sensor check (W0), or null when it is off: `battle()`, `sensorCheck(true|false)`. */
    battle: () => battle,
    sensorCheck: (on: boolean) => { if (on && !battle) startSensorCheck(); else if (!on && battle) stopSensorCheck(); },
    groundAt: (x: number, y: number) => world.groundHeight(x, y),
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
    /** Drawing cost and streaming state, for the screenshot tool and for checking performance on a real GPU. */
    stats: () => ({
      calls: renderer.info.render.calls,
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

  /** One hundredth of a second of the whole simulated world: the jet (with terrain following, if it is on), the weapons, the bombs. */
  const stepWorld = (): void => {
    prevPos.copy(curPos);
    prevQ.copy(curQ);
    const wanted = demoActive ? demo.controller(sim) : manual;
    // Terrain following flies the pitch axis between the pilot's inputs and the flight control system (the demo pilot flies without it).
    if (demoActive) tfr.setSwitch(false);
    // What damage has done to the airframe (build D1) reaches the flight model before each step.
    sim.fx = eng.playerFx;
    sim.step(demoActive ? wanted : tfr.step(sim.state, spec, groundAtFn, wanted, SIM_DT));
    eng.syncPlayer(sim.state, sim.stores.rcsM2);
    eng.step(SIM_DT);
    const door = eng.strike.bayDoor;
    if (eng.takeStoresChanged() || door !== lastBayDoor) {
      // A store has left the jet (lighter, empty rail or bay), or the bay doors have moved (they add drag).
      lastBayDoor = door;
      sim.stores = storesEffect(eng.stores, door);
      model.showStores((st) => eng.stores.some((c) => c.station.posM === st.mountM));
      model.setBayDoor(door);
    }
    if (battle) {
      syncPlayer(battle, sim.state, sim.stores.rcsM2);
      battle.step(SIM_DT);
    }
    capture();
  };

  const frame = (now: number): void => {
    frames++;
    renderer.info.reset();
    if (frames === 2 && showScreen) {
      if (activeMission) {
        const distNm = Math.round(Math.hypot(activeMission.targetX - sim.state.pos.x, activeMission.targetY - sim.state.pos.y) / 1852);
        const brg = Math.round(((Math.atan2(activeMission.targetX - sim.state.pos.x, activeMission.targetY - sim.state.pos.y) * 180) / Math.PI + 360) % 360);
        const brgStr = String(brg).padStart(3, '0');
        if (mission.start === 'ip') {
          hud.flash(`IN-FLIGHT IP · ${activeMission.kind}: ${activeMission.title} · Target ${distNm} NM brg ${brgStr}° · Press Alt+N to RTB, Alt+M for Theater Map`, now, 8000);
        } else {
          hud.flash(`${activeMission.kind}: ${activeMission.title} · Target ${distNm} NM brg ${brgStr}° · Press Alt+N to skip to IP, Alt+M for Theater Map`, now, 8000);
        }
      } else {
        hud.flash(describeChoice(mission, loadout?.name, targetSpec?.name), now, 4500);
      }
    }
    if (frames === 3 && loadoutNote) hud.flash(loadoutNote, now, 5000);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    fps += (1 / Math.max(dt, 1e-3) - fps) * 0.08;

    for (const ev of keys.consumeEvents()) {
      const onGround = sim.state.data.weightOnWheels;
      if (ev === 'viewCockpit') enterCockpit('front', now);
      else if (ev === 'viewCockpitWide') enterCockpit('wide', now);
      else if (ev === 'viewCockpitNarrow') enterCockpit('narrow', now);
      else if (ev === 'viewCockpitTilted') enterCockpit('tilted', now);
      else if (ev === 'cockpitArt') {
        if (inCockpit()) {
          cockpit!.artVisible = !cockpit!.artVisible;
          hud.flash(cockpit!.artVisible ? 'Cockpit shown' : 'HUD only', now);
        }
      } else if (ev === 'viewChase') rig.setMode('chase');
      else if (ev === 'viewOrbit') rig.setMode('orbit');
      else if (ev === 'viewTower') rig.setMode('tower');
      else if (ev === 'pause') paused = !paused;
      else if (ev === 'timeCompression') {
        warp = WARP_STEPS.find((w) => w > warp + 1e-6) ?? 1;
        hud.flash(`Time compression x${warp}`, now);
      } else if (ev === 'timeNormal') {
        warp = 1;
        hud.flash('Time compression x1', now);
      } else if (ev === 'restart') { demoWanted = params.get('demo') === 'takeoff' && !airPlace; restart(); demoActive = demoWanted; }
      else if (ev === 'endMission') {
        if (!showScreen) hud.flash('The quick-start screen is switched off (menu=0 in the address)', now, 3500);
        else if (!endAsked) {
          endAsked = true;
          const wasPaused = paused;
          paused = true;
          void confirmEndMission(activeCampaign !== null).then(async (yes) => {
            if (!yes) { paused = wasPaused; endAsked = false; return; }
            if (activeCampaign && activeMission) {
              const destroyedUids = eng.strike.ground.filter((g) => g.destroyed).map((g) => g.uid);
              let landedAtAirfield: string | null = null;
              if (sim.state.data.weightOnWheels && !sim.state.crashed) {
                let bestDist = 5500;
                for (const af of activeCampaign.airfields) {
                  if (af.owner === 'soviet') continue;
                  const d = Math.hypot(sim.state.pos.x - af.x, sim.state.pos.y - af.y);
                  if (d < bestDist) { bestDist = d; landedAtAirfield = af.id; }
                }
              }
              const report: SortieReport = {
                missionId: activeMission.id,
                kind: activeMission.kind,
                destroyedUids,
                reconConfirmed,
                playerCrashed: sim.state.crashed !== null,
                landedAtAirfield,
                airKills,
              };
              const nextState = resolveCampaignTurn(activeCampaign, report);
              saveCampaign(nextState);
              if (nextState.lastDebrief) await showCampaignDebriefModal(nextState.lastDebrief, nextState);
            }
            location.assign(addressWithoutChoices());
          });
        }
      }
      else if (ev === 'help') hud.toggleHelp();
      else if (ev === 'weaponAaNext' || ev === 'weaponAaPrev') {
        eng.trigger = 'air';
        const id = eng.selectNext();
        const w = eng.airToAir().find((x) => x.id === id);
        hud.flash(w ? `${w.name} selected (${w.count} left)${eng.designatedId ? '' : eng.targets.length ? ' · T picks a target' : ''}` : eng.airToAir().length ? 'Missiles off' : 'No air-to-air missiles on board', now);
      } else if (ev === 'fireWeapon') {
        const r = eng.fireCurrent();
        hud.flash(r.message, now, r.ok ? 3000 : 4000);
      } else if (ev === 'dropFlare' || ev === 'dropChaff') {
        const r = eng.drop(ev === 'dropFlare' ? 'flare' : 'chaff');
        if (!r.ok) hud.flash(r.message, now);
      } else if (ev === 'targetAirNext' || ev === 'targetAirPrev' || ev === 'targetAirClosest') {
        const t = eng.designateNext(ev === 'targetAirClosest');
        hud.flash(t ? `Target: ${t.data.name}, ${(eng.b.range('me', t.id) / 1000).toFixed(0)} km` : 'No targets', now);
      } else if (ev === 'viewWeapon' || ev === 'viewLosWeapon') {
        const m = eng.missiles[eng.missiles.length - 1];
        if (weaponCam) weaponCam = null;
        else if (!m) hud.flash('No missile in flight', now);
        else weaponCam = { look: ev === 'viewWeapon' ? 'weapon' : 'los', missileId: m.id, holdUntil: null, at: new Vector3(), lookAt: new Vector3() };
      }
      else if (ev === 'sensorCheck') {
        if (battle) { stopSensorCheck(); hud.flash('Sensor check off', now); }
        else { startSensorCheck(); hud.flash('Sensor check: a test radar and a ground heat-seeker at Keflavik watch you (X flares, C chaff); a test heat-seeker on your nose watches the orange drone ahead', now, 7000); }
      }
      else if (ev === 'hitsToggle') { hitsOn = !hitsOn; hud.flash(hitsOn ? 'Highway in the sky: ON (head-up display, lined up on a runway)' : 'Highway in the sky: OFF', now); }
      else if (bomberEvent(ev, now)) { /* done */ }
      else if (!demoActive) {
        if (ev === 'gearToggle' && (!onGround || !keys.gearDown)) keys.gearDown = !keys.gearDown;
        else if (ev === 'parkingBrake') keys.parkingBrake = !keys.parkingBrake;
        else if (ev === 'flapsRetract') keys.flapSetting = Math.max(0, keys.flapSetting - 1);
        else if (ev === 'flapsExtend') keys.flapSetting = Math.min(maxFlap, keys.flapSetting + 1);
        else if (ev === 'stabilityAssist') keys.assist = !keys.assist;
      }
    }
    for (const message of keys.consumeNotices()) hud.flash(message, now);
    for (let n = tfr.takeNotice(); n; n = tfr.takeNotice()) hud.flash(n, now, tfr.mode === 'flyup' ? 2500 : 4000);
    if (demoActive && keys.takeoverRequested()) {
      demoActive = false;
      keys.adopt(sim.state.lastInput);
    }
    if (!demoActive) manual = keys.read(dt, maxFlap);

    if (!paused && !sim.state.crashed) {
      acc += dt * warp;
      let steps = 0;
      const maxSteps = Math.ceil(0.1 * warp / SIM_DT) + 4;
      const started = performance.now();
      while (acc >= SIM_DT && steps < maxSteps) {
        stepWorld();
        acc -= SIM_DT;
        steps++;
        if (sim.state.crashed || performance.now() - started > 40) break;
      }
      if (acc > 0.25) acc = 0; // never try to catch up after a stall
      simRate += (steps * SIM_DT / Math.max(dt, 1e-3) - simRate) * 0.1;
    } else {
      acc = 0;
    }

    for (const e of eng.events.splice(0)) {
      combatView.onEvent(e, now / 1000);
      if (e.kind === 'bombRelease') sound.clunk();
      else if (e.kind === 'bombBurst') {
        sound.boom(length(sub(e.pos, sim.state.pos)));
        const parts: string[] = [];
        if (e.score) parts.push(e.score.distM < 4 ? `Direct on the ${e.score.targetName}` : `${Math.round(e.score.distM)} m ${compass8(e.score.bearingDeg)} of the ${e.score.targetName}`);
        for (const h of e.hits) if (!h.destroyedNow && h.damage > 0.2) parts.push(`${h.name} damaged`);
        hud.flash(parts.length ? parts.join(' · ') : `Bomb burst${e.buried ? ' (delay fuze)' : ''}: nothing hit`, now, 5000);
      } else if (e.kind === 'bombDud') hud.flash(`Dud: ${e.why}`, now, 5000);
      else if (e.kind === 'groundKill') hud.flash(`${e.name} destroyed${e.burns ? ' and burning' : ''}`, now, 5000);
      else if (e.kind === 'selfHit') {
        if (e.destroyed) {
          sim.state.crashed = 'Blown up by your own bomb';
          hud.flash(`Your own bomb went off ${Math.round(e.distM)} m from the jet and broke it up. Drop from higher, or use the retarded bombs from low level.`, now, 8000);
        } else hud.flash(`Fragments from your own bomb hit the jet (${Math.round(e.distM)} m away)`, now, 5000);
      } else if (e.kind === 'launch') sound.launch();
      else if (e.kind === 'dispense') {
        if (e.ownerId === PLAYER) sound.pop();
      } else if (e.kind === 'crewSaw') hud.flash(`The ${e.targetName}'s crew has seen your missile: flares and chaff`, now, 4500);
      else if (e.kind === 'burst') {
        hud.flash(burstWords(e), now, 6000);
        sound.boom(length(sub(e.pos, sim.state.pos)));
      } else if (e.kind === 'miss') {
        const fooled = e.fooledBy === 'flare' ? 'went for a flare, then ' : e.fooledBy === 'chaff' ? 'went for the chaff, then ' : e.fooledBy === 'sun' ? 'went for the sun, then ' : '';
        hud.flash(`Missed: the missile ${fooled}${e.reason}${Number.isFinite(e.closestM) ? ` (closest ${Math.round(e.closestM)} m)` : ''}`, now, 4500);
        if (e.reason !== 'hit the ground' && e.reason !== 'lost its target') sound.boom(length(sub(e.pos, sim.state.pos)));
      } else if (e.kind === 'kill') {
        if (e.targetId === PLAYER) {
          // Shot down: the jet breaks up where it is (the fireball is drawn by the combat view).
          if (!sim.state.crashed) sim.state.crashed = `Shot down: ${e.cause}`;
          if (!wreck) wreck = { pos: { ...sim.state.pos }, vel: { ...sim.state.vel }, landed: false, roll: 0, rollRate: (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random()), pitch: 0, pitchRate: 0.12 + 0.1 * Math.random() };
          hud.flash(`You are hit: ${e.cause}`, now, 8000);
          sound.boom(0);
        } else {
          airKills++;
          hud.flash(`${e.targetName} destroyed: ${e.cause}`, now, 6000);
        }
      } else if (e.kind === 'samLaunch') {
        const brg = Math.round(((e.relBearingDeg % 360) + 360) % 360);
        hud.flash(`SAM LAUNCH! ${e.systemName} bearing ${String(brg).padStart(3, '0')}° — drop low, chaff (C) & ECM (Z)!`, now, 6500);
        sound.launch();
      } else if (e.kind === 'samHit') {
        hud.flash(`SAM IMPACT! ${e.systemName} proximity burst (${Math.round(e.damage)} dmg)`, now, 6500);
        sound.boom(0);
      } else if (e.kind === 'samMiss') {
        hud.flash(`SAM defeated: ${e.systemName} (${e.reason})`, now, 4500);
      } else if (e.kind === 'gunBurst') {
        sound.cannon(length(sub(e.pos, sim.state.pos)), e.durS);
        if (!gunWarned) { gunWarned = true; hud.flash(`The ${e.shooterName}'s tail gunner is firing at you: get out of its cone, behind the tail`, now, 6000); }
      } else if (e.kind === 'hit') {
        if (e.targetId === PLAYER) {
          hud.flash(`Hit: ${e.partName}${e.destroyedNow ? ' destroyed' : ''}${e.fireNow ? ', FIRE' : ''}`, now, 4000);
          sound.thump(e.points / 60);
        }
      } else if (e.kind === 'crash') {
        hud.flash(`The ${e.targetName} has hit the ${groundOrSea(e.pos.x, e.pos.y) > 0 ? 'ground' : 'sea'}`, now, 5000);
        sound.boom(length(sub(e.pos, sim.state.pos)));
      }
    }
    for (const c of eng.wso.drainCallouts()) crewComms.emit(c, now);
    crewComms.update(now);
    if (activeMission?.kind === 'RECON' && !reconConfirmed && !sim.state.crashed) {
      const dTgt = Math.hypot(sim.state.pos.x - activeMission.targetX, sim.state.pos.y - activeMission.targetY);
      if ((eng.radar.mode === 'SEA' && dTgt <= 44_000) || dTgt <= 22_000) {
        reconConfirmed = true;
        hud.flash(
          activeCampaign && !activeCampaign.hostilitiesOpen
            ? 'OVERFLIGHT IMAGERY CONFIRMED! Loaded Alligator/Ropucha LSTs & cruiser Murmansk photographed (ships holding fire) — press Alt+N to RTB & Debrief!'
            : 'RECON CONFIRMED! Soviet Northern Fleet plotted — press Alt+N to skip RTB or Esc to Debrief!',
          now, 9500,
        );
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
      sound.pause(paused);
    }

    const bomber = bomberStatus(tfr, eng);
    const a = paused || sim.state.crashed ? 1 : acc / SIM_DT;
    if (wreck && !paused) {
      // The wreck falls on under gravity and drag; it trails flames and smoke, and hits the ground in a last big explosion.
      const w = wreck;
      if (!w.landed) {
        const sp = length(w.vel);
        w.vel.z -= 9.81 * dt;
        w.vel.x -= w.vel.x * sp * 3e-4 * dt;
        w.vel.y -= w.vel.y * sp * 3e-4 * dt;
        w.vel.z -= w.vel.z * sp * 3e-4 * dt;
        w.pos.x += w.vel.x * dt;
        w.pos.y += w.vel.y * dt;
        w.pos.z += w.vel.z * dt;
        const ground = groundOrSea(w.pos.x, w.pos.y);
        if (w.pos.z <= ground) {
          w.pos.z = ground;
          w.landed = true;
          const crash: CombatEvent = { kind: 'crash', time: eng.time, targetId: PLAYER, targetName: 'TSR-2', pos: { ...w.pos } };
          combatView.onEvent(crash, now / 1000);
          sound.boom(0);
        }
        // It tumbles as it falls: rolling about its length, and slowly nosing over.
        w.roll += w.rollRate * dt;
        w.pitch = Math.min(1.2, w.pitch + w.pitchRate * dt);
      }
      toThree(w.pos, curPos);
      prevPos.copy(curPos);
      modelOrientation(sim.state.q, curQ);
      curQ.multiply(wreckSpin.setFromAxisAngle(AXIS_Z, w.roll)).multiply(wreckSpin.setFromAxisAngle(AXIS_X, -w.pitch));
      prevQ.copy(curQ);
      if (!w.landed) combatView.wreckTrail(curPos, now / 1000);
    }
    drawPos.lerpVectors(prevPos, curPos, a);
    drawQ.slerpQuaternions(prevQ, curQ, a);
    model.root.position.copy(drawPos);
    model.root.quaternion.copy(drawQ);
    model.update(sim.state);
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
    const wm = weaponCam ? eng.missiles.find((m) => m.id === weaponCam!.missileId) : undefined;
    if (weaponCam && !wm && weaponCam.holdUntil === null) weaponCam.holdUntil = now + 3000;
    if (weaponCam && weaponCam.holdUntil !== null && now > weaponCam.holdUntil) weaponCam = null;
    if (weaponCam) {
      // Ride behind the missile (F9), or behind it looking at its target (Shift+F9); after the burst, hold the last view for 3 s.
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
      }
      camera.position.copy(weaponCam.at);
      camera.up.set(0, 1, 0);
      camera.lookAt(weaponCam.lookAt);
      camera.updateMatrixWorld();
      pendingClicks.length = 0;
    } else if (inCockpit()) {
      const ctx: CockpitContext = {
        s: sim.state, spec, groundAt: groundAtFn, now, tacan, runway: runwayEnds, otherRunways, bomber, damage: damageWords,
        avionics: eng.playerFx.avionics, hits: { on: hitsOn, ends: hitsEnds },
        avionicsData: { radar: eng.radar, rwr: eng.rwr, wso: eng.wso },
        rain: weather.info().rain,
      };
      cockpit!.update(dt, { held: (a) => keys.viewHeld(a) }, drawQ, sun, hemi, ctx);
      cockpit!.applyToWorldCamera(camera, drawPos, drawQ);
      for (const c of pendingClicks.splice(0)) {
        const what = cockpit!.click(c.x, c.y);
        if (what === 'gear') {
          if (demoActive) hud.flash('The demo pilot has the controls', now);
          else if (sim.state.data.weightOnWheels && keys.gearDown) hud.flash('Gear lever locked: weight on wheels', now);
          else { keys.gearDown = !keys.gearDown; hud.flash(keys.gearDown ? 'Gear down' : 'Gear up', now); }
        } else if (what && what.startsWith('do:')) {
          if (demoActive && what !== 'do:masterArm') hud.flash('The demo pilot has the controls', now);
          else bomberEvent(what.slice(3), now);
        } else if (what) hud.flash(what, now);
      }
    } else {
      pendingClicks.length = 0;
      rig.update(dt, drawPos, drawQ);
    }
    hud.setCockpit(inCockpit() && !weaponCam);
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
    sky.position.copy(camera.position);
    focus.copy(vista ? camera.position : drawPos);
    moveSun(sim.state.time);
    if (post) post.exposure = 1 + 1.5 * (1 - SKY_LIGHT.day);
    weather.update({ dt, warp, paused: paused || sim.state.crashed !== null, camera, viewportPx: renderer.domElement.height, focus });
    {
      const wxNow = weather.info();
      const firstEnv = Number.isNaN(lastEnvSunY);
      const envChanged = Math.abs(SUN_DIRECTION.y - lastEnvSunY) > 0.04 || Math.abs(wxNow.overcast - lastEnvOv) > 0.10 || Math.abs(wxNow.rain - lastEnvRain) > 0.14;
      if (firstEnv || (envChanged && now - lastEnvAt > 1500)) {
        const nextRt = pmrem.fromScene(skyScene, 0, 1, 400000);
        scene.environment = nextRt.texture;
        cockpit?.setEnvironment(nextRt.texture);
        envRt.dispose();
        envRt = nextRt;
        lastEnvAt = now;
        lastEnvSunY = SUN_DIRECTION.y;
        lastEnvOv = wxNow.overcast;
        lastEnvRain = wxNow.rain;
      }
    }
    airfieldField.update(vista ? vista[0]! : sim.state.pos.x, vista ? vista[1]! : sim.state.pos.y, dt, weather.clock + now / 1000, (x, y) => {
      const w = weather.system.windAt(x, y, 8, sim.state.time, { aglM: 8, land: true });
      return { east: w.x, north: w.y };
    });
    if (loadedWorld && worldTerrain && worldBuildings) {
      const s = sim.state;
      const t0 = performance.now();
      loadedWorld.streamer.update(vista ? vista[0]! : s.pos.x, vista ? vista[1]! : s.pos.y, vista ? (vistaMove?.[0] ?? 0) : s.vel.x, vista ? (vistaMove?.[1] ?? 0) : s.vel.y);
      worldTerrain.update(camera.position);
      ocean.update(camera.position, oceanFrozen ?? now / 1000);
      worldBuildings.update(camera.position);
      worldRoads?.update(camera.position);
      const wxInfo = weather.info();
      worldTrees?.setSun(SUN_DIRECTION, wxInfo.sunVisible);
      worldTrees?.setWind(wxInfo.windFromDeg, wxInfo.windMs, weather.clock);
      worldTrees?.update(camera.position);
      worldGroundCover?.setWind(wxInfo.windFromDeg, wxInfo.windMs, weather.clock);
      worldGroundCover?.update(camera.position);
      const spent = performance.now() - t0;
      worldMs += (spent - worldMs) * 0.1;
      worldMsWorst = Math.max(spent, worldMsWorst * 0.995);
    }

    if (battle && overlay) {
      overlay.update(battle, camera);
      drawSensorPanel();
    }
    combatView.update(eng, camera, renderer.domElement.height, (a - 1) * SIM_DT, now / 1000);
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
    weather.renderClouds(renderer, camera);
    post?.begin();
    renderer.render(scene, camera);
    model.root.visible = prevModelVis;
    if (inCockpit() && !weaponCam) {
      post?.captureGlow();
      post?.begin();
      cockpit!.render(renderer);
    }
    post?.finish();
    weaponHud.draw(eng, camera, params.get('hud') === '0', bomber, inCockpit() && !weaponCam);
    if (theaterMap.visible) {
      theaterMap.render({
        state: sim.state, groundAt: groundAtFn, radar: eng.radar, rwr: eng.rwr,
        groundTargets: eng.strike.ground, airTargets: eng.targets, designatedGroundUid: eng.strike.designatedUid, mission: activeMission,
        weather: weather.system,
      });
    }
    hud.update(sim.state, { fps, simRate, paused, demo: demoActive, cameraMode: rig.mode, warp, buildId: __BUILD_ID__, weather: weather.info().label, damage: inCockpit() ? [] : damageWords }, now); // in the cockpit the head-up display says it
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
