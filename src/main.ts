import {
  DirectionalLight, FogExp2, HemisphereLight, PMREMGenerator, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer,
} from 'three';
import aircraftRaw from '../content/aircraft/tsr2/aircraft.json';
import airfieldRaw from '../content/airfields/bikf.json';
import terrainMeta from '../content/terrain/keflavik/meta.json';
import heightUrl from '../content/terrain/keflavik/height.f32?url';
import hullUrl from '../content/aircraft/tsr2/tsr2.glb?url';
import { AircraftDataError, parseAircraft } from './data/aircraftLoader';
import { DataFileError } from './data/dataErrors';
import { targetLibrary, targetModelUrl } from './data/targets';
import { weaponLibrary } from './data/weapons';
import { fitFor } from './data/countermeasures';
import { loadBinary } from './data/binary';
import {
  DEFAULT_WEATHER_ID, Engagement, LoadoutError, PLAYER, attitudeFromEuler, SIM_DT, WEATHER_PRESETS, angleBetween, length, loadoutEffect, makeSensorCheck, makeTakeoffPilot, makeTerrainWorld,
  neutralInput, parseDem, racetrackState, resolveLoadout, runwayFrame, startAirborne, startOnRunway, storesEffect, storesToDraw, sub, syncPlayer, tasFromKias,
  trackLength, trimThrottle, turnRadius, weatherField, weatherPreset, windFavouredDirection,
  type Battlespace, type CombatEvent, type ControlInput, type LosTerrain, type Racetrack, type RunwaySpec, type Simulation, type World,
} from './sim';
import {
  CHOICE_PARAMS, KT_MS, applyChoice, applyGraphicsParam, choiceFromParams, describeChoice, fuelKgFor, placeById, showsMissionScreen, startAltitudeMslM,
  parseTargetChoice, startSpeedKt, type LoadoutCard, type TargetCard,
} from './mission/mission';
import { confirmEndMission, loadSavedChoice, showMissionScreen, type WorldInfo } from './ui/missionScreen';
import { KeyboardControls } from './input/keyboard';
import { buildAircraftModel } from './render/aircraftModel';
import { buildAirfield } from './render/airfield';
import { CameraRig, type CameraMode } from './render/cameras';
import { CockpitView, type CockpitPreset } from './render/cockpit/cockpitView';
import type { CockpitContext } from './render/cockpit/mfd';
import { loadHull } from './render/hull';
import { modelOrientation, toThree } from './render/frames';
import { BlobShadow } from './render/shadow';
import { SunShadow, type ShadowQuality } from './render/sunShadow';
import { HORIZON, SKY_LIGHT, SUN_DIRECTION, makeSky, setSun } from './render/sky';
import { DEFAULT_TIME_OF_DAY_ID, clockText, hourAfter, parseHour, sunPosition, timeOfDayPreset } from './sim/timeOfDay';
import { WeatherRig, seaStateFromWeather, type CloudQuality } from './render/weatherRig';
import { Windsock } from './render/windsock';
import { buildTerrain } from './render/terrain';
import { Ocean, type OceanQuality } from './render/ocean';
import { seaStateFromBeaufort } from './render/oceanSpectrum';
import { cascadeFields } from './render/oceanFftMath';
import { WorldBuildings } from './render/worldBuildings';
import { WorldRoads } from './render/worldRoads';
import { WorldTrees } from './render/worldTrees';
import { WorldTerrain } from './render/worldTerrain';
import { Hud } from './ui/hud';
import { SensorOverlay } from './render/sensorOverlay';
import { CombatView } from './render/combatView';
import { PostFx, postSupported } from './render/postfx';
import { HAZE_MAX, hazeSource, type HazeSource } from './render/heatHaze';
import { AirEffects, type AirEffectsLevel } from './render/airEffects';
import { humidityFromWeather } from './sim/airEffects';
import { WeaponHud } from './ui/weaponHud';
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
      if (!w) return id === 'keflavik';
      const tx = w.grid.tileX(p.x);
      const ty = w.grid.tileY(p.y);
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
  const spec = parseAircraft(aircraftRaw);
  const weapons = weaponLibrary();
  const targets = targetLibrary();
  // Flares and chaff (CM1): look the cartridges up now, so a broken file stops the game here with a message saying which.
  const playerCm = fitFor(spec.countermeasures, `The aircraft file for the ${spec.name}`);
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
  const loadoutCards: LoadoutCard[] = (spec.loadouts ?? []).map((l) => ({
    id: l.id, name: l.name, blurb: l.blurb, comingIn: l.comingIn, extraKg: storesEffect(resolveLoadout(l, spec.stations ?? [], weapons)).massKg,
  }));

  // The quick-start screen (aircraft, weather, start, loadout, fuel, graphics) writes its choices as the same address options the game has
  // always had, so a link with options and a click on the screen do the same thing. `?menu=0` skips the screen (the tools use it).
  const address = new URLSearchParams(location.search);
  const showScreen = showsMissionScreen(address);
  let params = applyGraphicsParam(address);
  if (showScreen) {
    const picked = await showMissionScreen({
      initial: choiceFromParams(address, loadSavedChoice()),
      worldReady: worldLoad.then(worldInfoFor, () => worldInfoFor(null)),
      loadouts: loadoutCards,
      targets: targetCards,
      targetName: (id) => targets.get(id)?.name,
    });
    params = applyChoice(address, picked);
  }
  const mission = choiceFromParams(params);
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
  // `?weather=clear|fair|showers|overcast|rain|storm` picks the weather (showers by default). The older sea options still work and now set the
  // wind too, so the air and the sea always agree: `?sea=` wind force (Beaufort), `?wind=` the bearing it blows from, `?swell=` swell height (m).
  // `?clouds=0|low|medium|high`, `?rain=0`, `?windsim=0` (calm air for the flight model) and `?wxt=` (freeze the weather clock at that many seconds).
  const weatherId = WEATHER_PRESETS.some((w) => w.id === params.get('weather')) ? params.get('weather')! : DEFAULT_WEATHER_ID;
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
  const weather = new WeatherRig({
    preset: weatherId, ...seaOverride, clouds: cloudQuality, rain: params.get('rain') !== '0',
    frozenS: params.has('wxt') ? Number(params.get('wxt')) : null,
  });
  const windSim = params.get('windsim') !== '0';
  const windFn = windSim ? (x: number, y: number, z: number, t: number, g: { aglM: number; land: boolean }) => weather.system.windAt(x, y, z, t, g) : undefined;

  // ---- Airfield and world ----
  const rwData = airfieldRaw.runways[0]!;
  const runway: RunwaySpec = { id: rwData.id, widthM: rwData.widthM, ends: [rwData.ends[0]!, rwData.ends[1]!] };
  const rw = runwayFrame(runway);
  // The whole-country world (all of Iceland: terrain tiles, satellite photos, every building) lives in a `world` folder next to the
  // game. If it is missing the game falls back to the small built-in Keflavik terrain. `?world=0` forces that fallback.
  const loadedWorld = await worldLoad;
  // Where the flight starts: on the runway, or (an air start) over one of the start places. Without the world folder only Keflavik exists.
  const place = mission.start === 'air' ? placeById(mission.place) ?? null : null;
  const airPlace = place && (loadedWorld || place.id === 'keflavik') ? place : null;
  const startX = airPlace ? airPlace.x : rw.x0;
  const startY = airPlace ? airPlace.y : rw.y0;
  let world: World;
  if (loadedWorld) {
    world = makeTerrainWorld(loadedWorld.heights, runway, windFn);
    // The fine height tiles around the start must be in before the aircraft is placed on the ground. (The runway's too, for the airfield and windsocks.)
    $('loading').textContent = airPlace ? `Loading Iceland around ${airPlace.name}…` : 'Loading Iceland around Keflavik…';
    await loadedWorld.streamer.preload(rw.x0, rw.y0);
    if (airPlace && (airPlace.x !== rw.x0 || airPlace.y !== rw.y0)) await loadedWorld.streamer.preload(airPlace.x, airPlace.y);
  } else {
    const heightBuffer = await loadBinary(heightUrl, 'terrain');
    world = makeTerrainWorld(parseDem(terrainMeta, heightBuffer), runway, windFn);
  }
  const maxFlap = spec.aero.flaps.length - 1;

  // ---- Renderer and scene ----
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
  let worldTerrain: WorldTerrain | null = null;
  let worldBuildings: WorldBuildings | null = null;
  let worldRoads: WorldRoads | null = null;
  let worldTrees: WorldTrees | null = null;
  if (loadedWorld) {
    worldTerrain = new WorldTerrain(loadedWorld, world, ocean, renderer.capabilities.getMaxAnisotropy(), {
      relief: Number(params.get('relief') ?? 0.7),
      detail: Number(params.get('detail') ?? 1),
    });
    // Buildings near the runway sit on the sim's levelled ground, not on the raw terrain.
    worldBuildings = new WorldBuildings(loadedWorld, world, { x: rw.x0 + (rw.ux * rw.length) / 2, y: rw.y0 + (rw.uy * rw.length) / 2, radiusM: rw.length / 2 + 900 });
    scene.add(worldTerrain.group);
    scene.add(worldBuildings.group);
    // Real roads (?roads=0 turns them off, leaving the photo's own faint roads).
    // Trees in the forests (?trees=0 turns them off).
    if (params.get('trees') !== '0') {
      worldTrees = new WorldTrees(loadedWorld, world, worldTerrain.landFields);
      scene.add(worldTrees.group);
    }
    if (params.get('roads') !== '0' && loadedWorld.roads.size > 0) {
      worldRoads = new WorldRoads(loadedWorld, world, renderer.capabilities.getMaxAnisotropy());
      scene.add(worldRoads.group);
    }
  } else {
    scene.add(buildTerrain(world, terrainMeta));
  }
  const airfieldGroup = buildAirfield(runway, world, renderer, !loadedWorld);
  sunShadow.receive(airfieldGroup);
  scene.add(airfieldGroup);
  // Windsocks beside the runway, one near each end, on the side away from the tower.
  const onRunway = (along: number, across: number) => {
    const x = rw.x0 + rw.ux * along - rw.uy * across;
    const y = rw.y0 + rw.uy * along + rw.ux * across;
    return { x, y, ground: world.groundHeight(x, y) };
  };
  const socks = [onRunway(380, 62), onRunway(rw.length - 380, 62)].map((p) => ({ p, sock: new Windsock(p.x, p.ground, -p.y) }));
  for (const k of socks) scene.add(k.sock.group);

  // The aircraft's metal and paint reflect the sky, so its light is built once from the same sky the player sees.
  // (`?hull=0` skips the supplied 3D model and shows the simple built-in shape.) The cockpit's glass and metal use it too.
  let hull;
  const pmrem = new PMREMGenerator(renderer);
  const skyScene = new Scene();
  skyScene.add(makeSky());
  const envMap = pmrem.fromScene(skyScene, 0, 1, 400000).texture;
  if (params.get('hull') !== '0') {
    try {
      hull = await loadHull(hullUrl, spec, { envMap, maxAnisotropy: renderer.capabilities.getMaxAnisotropy() });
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
  const towerAlong = 1000;
  const towerAcross = -190;
  const tx = rw.x0 + rw.ux * towerAlong - rw.uy * towerAcross;
  const ty = rw.y0 + rw.uy * towerAlong + rw.ux * towerAcross;
  const rig = new CameraRig(camera, groundHeight, new Vector3(tx, world.groundHeight(tx, ty) + 29, -ty));
  // The front cockpit (F1, F2, F3, Shift+F1), if the aircraft file gives an eye point. It is its own small scene drawn
  // over the world; see src/render/cockpit/cockpitView.ts.
  const eyeM = spec.visual?.cockpitEyeM;
  const cockpit = eyeM ? new CockpitView({ fwd: eyeM[0], right: eyeM[1], down: eyeM[2] }, { envMap, maxAnisotropy: renderer.capabilities.getMaxAnisotropy() }) : null;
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
  // The navigation beacon the cockpit points at: the Keflavik TACAN, put at the middle of the runway.
  const tacan = { x: rw.x0 + (rw.ux * rw.length) / 2, y: rw.y0 + (rw.uy * rw.length) / 2, ident: 'KEF', channel: '51X' };
  const runwayEnds = { x0: rw.x0, y0: rw.y0, x1: rw.x0 + rw.ux * rw.length, y1: rw.y0 + rw.uy * rw.length };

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
    worldBuildings.prime(px, py);
    await worldRoads?.prime(px, py);
    worldTrees?.prime(px, py);
  }

  const hudRoot = $('hud');
  if (params.get('hud') === '0') hudRoot.style.display = 'none';
  const hud = new Hud(hudRoot, spec);
  const keys = new KeyboardControls(window);

  // ---- Simulation ----
  let sim: Simulation;
  let demoWanted = params.get('demo') === 'takeoff' && !airPlace;
  let demo = makeTakeoffPilot(runway);
  const curPos = new Vector3();
  const prevPos = new Vector3();
  const curQ = new Quaternion();
  const prevQ = new Quaternion();
  const drawPos = new Vector3();
  const drawQ = new Quaternion();
  const forward = new Vector3();
  const focus = new Vector3();

  const capture = () => {
    toThree(sim.state.pos, curPos);
    modelOrientation(sim.state.q, curQ);
  };
  // Which end of the runway to take off from: the one that faces into the wind (`?end=10` or `?end=28` picks one by its number instead).
  const endParam = params.get('end');
  function takeOffEnd(): boolean {
    if (endParam === '10') return false;
    if (endParam === '28') return true;
    const w = weather.system.target;
    return windFavouredDirection(runway, w.windFromDeg, w.windMs).reverse;
  }
  const fuelKg = fuelKgFor(mission.fuel, spec.mass);
  // An air start: over the place, on its heading, at the chosen height (raised if mountains lie ahead), at a believable speed, with the
  // throttle that holds that speed. The throttle is worked out once, on the first start, and kept for restarts.
  let airThrottle: number | null = null;
  function startInAir(p: NonNullable<typeof airPlace>): void {
    const altitudeMslM = startAltitudeMslM((x, y) => world.groundHeight(x, y), p, mission.altitudeFt);
    const opts = { x: p.x, y: p.y, altitudeMslM, headingRad: (p.headingDeg * Math.PI) / 180, speedMs: startSpeedKt(mission.altitudeFt) * KT_MS, fuelKg, stores: storesFx };
    airThrottle ??= trimThrottle(spec, world, opts);
    sim = startAirborne(spec, world, { ...opts, throttle: airThrottle });
    keys.adopt({ ...neutralInput(), throttle: airThrottle, gearDown: false, flapSetting: 0, parkingBrake: false, assist: true });
  }
  let reverse = false;
  function restart(): void {
    if (airPlace) {
      startInAir(airPlace);
    } else {
      reverse = takeOffEnd();
      sim = startOnRunway(spec, world, runway, { reverse, fuelKg, stores: storesFx });
      demo = makeTakeoffPilot(runway, { reverse });
      keys.adopt({ ...neutralInput(), throttle: 0, gearDown: true, flapSetting: 1, parkingBrake: !demoWanted, assist: true });
    }
    capture();
    prevPos.copy(curPos);
    prevQ.copy(curQ);
    if (battle) startSensorCheck(); // the drone is put back ahead of the jet
    startCombat(); // the missiles are back on their rails and the target back on its track
    weaponCam = null;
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
  const combatView = new CombatView(envMap, renderer.capabilities.getMaxAnisotropy());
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
      seed: Number(params.get('seed') ?? 7),
    });
    model.showStores(() => true);
    if (targetSpec && targetChoice) {
      const tas = targetSpec.speedKias ? tasFromKias(targetSpec.speedKias, targetChoice.heightFt * 0.3048) : targetSpec.cruiseMs;
      const { track, s0 } = targetTrack(targetChoice.heightFt, tas);
      eng.addTarget({
        id: targetSpec.id, name: targetSpec.name, signatures: targetSpec.signatures, power: targetSpec.power, speedKias: targetSpec.speedKias,
        cruiseMs: targetSpec.cruiseMs, damage: targetSpec.damage, enginesM: targetSpec.enginesM, countermeasures: targetCm.get(targetSpec.id),
      }, track, s0);
    }
  }
  let targetHinted = false;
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
  let weaponCam: { look: 'weapon' | 'los'; missileId: string; holdUntil: number | null; at: Vector3; lookAt: Vector3 } | null = null;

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
    /** Weapon camera state, for the check tools. */
    weaponCam: () => (weaponCam ? { look: weaponCam.look, missileId: weaponCam.missileId, holding: weaponCam.holdUntil !== null } : null),
    /** The sensor check (W0), or null when it is off: `battle()`, `sensorCheck(true|false)`. */
    battle: () => battle,
    sensorCheck: (on: boolean) => { if (on && !battle) startSensorCheck(); else if (!on && battle) stopSensorCheck(); },
    groundAt: (x: number, y: number) => world.groundHeight(x, y),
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
      ocean: (() => { const o = ocean.info(); return { mode: o.mode, cascades: o.cascades, grid: o.grid, waves: o.waves, hs: +o.hs.toFixed(2), foamThreshold: +o.foamThreshold.toFixed(3), windMs: +o.windMs.toFixed(1) }; })(),
      weather: weather.info(),
      loading: loadedWorld?.streamer.loading ?? 0,
      problems: loadedWorld?.streamer.problems ?? [],
    }),
  };
  (window as unknown as { __sf2: typeof api }).__sf2 = api;

  const frame = (now: number): void => {
    frames++;
    renderer.info.reset();
    if (frames === 2 && showScreen) hud.flash(describeChoice(mission, loadout?.name, targetSpec?.name), now, 4500);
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
          void confirmEndMission().then((yes) => {
            if (yes) location.assign(addressWithoutChoices());
            else { paused = wasPaused; endAsked = false; }
          });
        }
      }
      else if (ev === 'help') hud.toggleHelp();
      else if (ev === 'weatherNext') hud.flash('Weather: ' + weather.next().label, now, 3000);
      else if (ev === 'weaponAaNext' || ev === 'weaponAaPrev') {
        const id = eng.selectNext();
        const w = eng.airToAir().find((x) => x.id === id);
        hud.flash(w ? `${w.name} selected (${w.count} left)${eng.designatedId ? '' : eng.targets.length ? ' · T picks a target' : ''}` : eng.airToAir().length ? 'Missiles off' : 'No air-to-air missiles on board', now);
      } else if (ev === 'fireWeapon') {
        const r = eng.fire();
        hud.flash(r.message, now);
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
      else if (!demoActive) {
        if (ev === 'gearToggle' && (!onGround || !keys.gearDown)) keys.gearDown = !keys.gearDown;
        else if (ev === 'parkingBrake') keys.parkingBrake = !keys.parkingBrake;
        else if (ev === 'flapsRetract') keys.flapSetting = Math.max(0, keys.flapSetting - 1);
        else if (ev === 'flapsExtend') keys.flapSetting = Math.min(maxFlap, keys.flapSetting + 1);
        else if (ev === 'stabilityAssist') keys.assist = !keys.assist;
      }
    }
    for (const message of keys.consumeNotices()) hud.flash(message, now);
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
        prevPos.copy(curPos);
        prevQ.copy(curQ);
        sim.step(demoActive ? demo.controller(sim) : manual);
        eng.syncPlayer(sim.state, sim.stores.rcsM2);
        eng.step(SIM_DT);
        if (eng.takeStoresChanged()) {
          // A missile has left its rail: the jet is lighter, and the rail is empty.
          sim.stores = storesEffect(eng.stores);
          model.showStores((st) => eng.stores.some((c) => c.station.posM === st.mountM));
        }
        if (battle) {
          syncPlayer(battle, sim.state, sim.stores.rcsM2);
          battle.step(SIM_DT);
        }
        capture();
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
      if (e.kind === 'launch') sound.launch();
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
      } else if (e.kind === 'kill') hud.flash(`${e.targetName} destroyed: ${e.cause}`, now, 6000);
      else if (e.kind === 'crash') {
        hud.flash(`The ${e.targetName} has hit the ${groundOrSea(e.pos.x, e.pos.y) > 0 ? 'ground' : 'sea'}`, now, 5000);
        sound.boom(length(sub(e.pos, sim.state.pos)));
      }
    }
    if (!targetHinted && frames > 200 && eng.targets.length > 0) {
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

    const a = paused || sim.state.crashed ? 1 : acc / SIM_DT;
    drawPos.lerpVectors(prevPos, curPos, a);
    drawQ.slerpQuaternions(prevQ, curQ, a);
    model.root.position.copy(drawPos);
    model.root.quaternion.copy(drawQ);
    model.update(sim.state);
    {
      const wx = weather.info();
      airfx.update({
        dt, warp, paused: paused || sim.state.crashed !== null, root: model.root, state: sim.state,
        humidity: humidityFromWeather(wx.overcast, wx.rain), wet: wx.rain, pxScale: renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360)),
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
    const wm = weaponCam ? eng.missiles.find((m) => m.id === weaponCam!.missileId) : undefined;
    if (weaponCam && !wm && weaponCam.holdUntil === null) weaponCam.holdUntil = now + 3000;
    if (weaponCam && weaponCam.holdUntil !== null && now > weaponCam.holdUntil) weaponCam = null;
    if (weaponCam) {
      // Ride behind the missile (F9), or behind it looking at its target (Shift+F9); after the burst, hold the last view for 3 s.
      if (wm) {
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
      const ctx: CockpitContext = { s: sim.state, spec, groundAt: (x, y) => world.groundHeight(x, y), now, tacan, runway: runwayEnds };
      cockpit!.update(dt, { held: (a) => keys.viewHeld(a) }, drawQ, sun, hemi, ctx);
      cockpit!.applyToWorldCamera(camera, drawPos, drawQ);
      for (const c of pendingClicks.splice(0)) {
        const what = cockpit!.click(c.x, c.y);
        if (what === 'gear') {
          if (demoActive) hud.flash('The demo pilot has the controls', now);
          else if (sim.state.data.weightOnWheels && keys.gearDown) hud.flash('Gear lever locked: weight on wheels', now);
          else { keys.gearDown = !keys.gearDown; hud.flash(keys.gearDown ? 'Gear down' : 'Gear up', now); }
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
    for (const k of socks) {
      const w = weather.system.windAt(k.p.x, k.p.y, 8, sim.state.time, { aglM: 8, land: true });
      k.sock.update(w.x, w.y, dt, weather.clock + now / 1000);
    }
    if (loadedWorld && worldTerrain && worldBuildings) {
      const s = sim.state;
      const t0 = performance.now();
      loadedWorld.streamer.update(vista ? vista[0]! : s.pos.x, vista ? vista[1]! : s.pos.y, vista ? (vistaMove?.[0] ?? 0) : s.vel.x, vista ? (vistaMove?.[1] ?? 0) : s.vel.y);
      worldTerrain.update(camera.position);
      ocean.update(camera.position, oceanFrozen ?? now / 1000);
      worldBuildings.update(camera.position);
      worldRoads?.update(camera.position);
      worldTrees?.update(camera.position);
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
    post?.begin();
    renderer.render(scene, camera);
    if (inCockpit() && !weaponCam) {
      post?.captureGlow();
      post?.begin();
      cockpit!.render(renderer);
    }
    post?.finish();
    weaponHud.draw(eng, camera, params.get('hud') === '0');
    hud.update(sim.state, { fps, simRate, paused, demo: demoActive, cameraMode: rig.mode, warp, buildId: __BUILD_ID__, weather: weather.info().label }, now);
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
