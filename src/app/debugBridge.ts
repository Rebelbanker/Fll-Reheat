import { Raycaster as ProbeRaycaster, Vector3, type PerspectiveCamera, type Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { groundContent } from '../data/ground';
import type { HitsRunway } from '../cockpit/hits';
import type { GraphicsTier } from '../mission/graphics';
import type { MissionChoice } from '../mission/mission';
import type { SortieLog } from '../mission/debrief';
import type { AirEffects, AirEffectsLevel } from '../render/airEffects';
import type { ReheatFlames } from '../render/reheatFlames';
import type { WingVapour } from '../render/wingVapour';
import type { WheelEffects } from '../render/wheelEffects';
import type { CameraRig } from '../render/cameras';
import type { CockpitView } from '../render/cockpit/cockpitView';
import type { HorizonShadow } from '../render/horizonShadow';
import type { Ocean } from '../render/ocean';
import { cascadeFields } from '../render/oceanFftMath';
import type { PostFx } from '../render/postfx';
import type { RoadMap } from '../render/roadMap';
import type { Roadside } from '../render/roadside';
import type { ScarView } from '../render/scarView';
import type { SmokeWind } from '../render/smokeWind';
import type { SteamPlumes } from '../render/steamPlumes';
import type { WeatherRig } from '../render/weatherRig';
import { wetReflUniforms } from '../render/wetReflection';
import type { WorldBuildings } from '../render/worldBuildings';
import type { WorldRoads } from '../render/worldRoads';
import type { WorldTerrain } from '../render/worldTerrain';
import type { WorldTrees } from '../render/worldTrees';
import { SUN_DIRECTION } from '../render/sky';
import {
  attitudeFromEuler, bomberStatus, routeAdvanceBearing, trailAirAt, trailBands,
  type Battlespace, type ContrailField, type ControlInput, type Engagement, type Jumper, type RouteSet, type Simulation, type TerrainFollower, type Vec3,
} from '../sim';
import { clockText } from '../sim/timeOfDay';
import type { SceneryLevel } from '../world/scenery';
import type { LoadedWorld } from '../world/loadWorld';
import type { FlightSystems } from './flightSystems';
import type { LiveWar } from './liveWar';
import type { SkyTimetable } from './skyTimetable';
import type { SovietRamp } from './sovietRamp';

// Extracted from src/main.ts: window.__sf2 debug/inspection bridge used by tools/check-*.mjs, visual-qa.mjs, and fly-through.mjs.

const KT_MS = 1852 / 3600;

export interface DebugBridgeContext {
  buildId: string;
  vista: number[] | null;
  airfx: AirEffects;
  airfxLevel: AirEffectsLevel;
  wingVapour: WingVapour | null;
  flames: ReheatFlames | null;
  enginesHeard: () => { decibels: number; delaySeconds: number } | null;
  wheelFx: WheelEffects | null;
  trails: ContrailField;
  weather: WeatherRig;
  steamPlumes: SteamPlumes | null;
  getTodHour: () => number;
  post: PostFx | null;
  getFrames: () => number;
  getSim: () => Simulation;
  scene: Scene;
  camera: PerspectiveCamera;
  renderer: WebGPURenderer;
  mission: MissionChoice;
  loadout: { id?: string; name?: string } | null;
  storesFx: { massKg: number; dragAreaM2: number; rcsM2: number };
  getEng: () => Engagement;
  getModelRoot: () => { updateMatrixWorld(force: boolean): void; matrixWorld: Parameters<Vector3['applyMatrix4']>[0]; worldToLocal(v: Vector3): Vector3 } & Parameters<ProbeRaycaster['intersectObject']>[0];
  tfr: TerrainFollower;
  getManual: () => ControlInput;
  setManual: (next: ControlInput) => void;
  stepWorld: () => void;
  getLiveWar: () => LiveWar | null;
  getTraffic: () => SkyTimetable | null;
  getRamp: () => SovietRamp | null;
  getSortieLog: () => SortieLog;
  roadRoutes: RouteSet;
  smokeWind: SmokeWind;
  applyLiveGraphics: (tier: GraphicsTier) => void;
  groundAt: (x: number, y: number) => number;
  scarView: ScarView;
  setCheckCam: (c: { index: number; offset: Vec3 } | null) => void;
  getWeaponCam: () => { look: 'weapon' | 'los'; kind: 'missile' | 'bomb'; weaponId: string; holdUntil: number | null; at: Vector3; lookAt: Vector3 } | null;
  setWeaponCam: (w: { look: 'weapon' | 'los'; kind: 'missile' | 'bomb'; weaponId: string; label: string; holdUntil: number | null; at: Vector3; lookAt: Vector3 } | null) => void;
  getWreck: () => unknown;
  getBattle: () => Battlespace | null;
  startSensorCheck: () => void;
  stopSensorCheck: () => void;
  horizonShadow: HorizonShadow | null;
  worldTerrain: WorldTerrain | null;
  rig: CameraRig;
  getEnvDraws: () => number;
  hitsEnds: HitsRunway[];
  cockpit: CockpitView | null;
  systems: FlightSystems;
  ocean: Ocean;
  perfSnapshot: () => unknown;
  perfReset: () => void;
  getWorldMs: () => number;
  getWorldMsWorst: () => number;
  worldBuildings: WorldBuildings | null;
  worldRoads: WorldRoads | null;
  roadside: Roadside | null;
  roadMap: RoadMap | null;
  worldTrees: WorldTrees | null;
  sceneryLevel: SceneryLevel;
  groundHaze: boolean;
  loadedWorld: LoadedWorld | null;
  blast: (x: number, y: number, z: number, radiusM: number, water: boolean, onGround: boolean) => void;
  crews: () => ReadonlyArray<Jumper>;
}

/** Install the `window.__sf2` inspection and automation handle and return it. */
export function installDebugBridge(ctx: DebugBridgeContext) {
  const { vista, airfx, airfxLevel, trails, weather, steamPlumes, post, scene, camera, renderer } = ctx;

  const api = {
    /** Moves the `?vista=` camera (same five numbers), so that one loaded page can take many pictures. */
    setVista: (v: number[]): void => void vista?.splice(0, vista.length, ...v),
    /** How much of each air effect is showing (0..1), for tools. */
    airfx: Object.assign(() => ({ ...airfx.shown, level: airfxLevel, vapour: ctx.wingVapour?.shown ?? null, flames: ctx.flames?.shown ?? null }), { setDebug: (d: typeof airfx.debug) => { airfx.debug = d; } }),
    /** How loud the player's engines are at the camera, and how old that sound is (for tools). */
    enginesHeard: ctx.enginesHeard,
    /** What the wheels throw up (null when switched off), for tools. */
    wheelFx: ctx.wheelFx,
    /** The condensation trails, and what the air at a place does to one (for tools). */
    contrails: {
      field: trails,
      moveVista: (v: number[]) => { if (vista) v.forEach((n, i) => { vista[i] = n; }); },
      airAt: (x: number, y: number, z: number) => trailAirAt(weather.system, x, y, z),
      bands: (x: number, y: number) => trailBands((z) => trailAirAt(weather.system, x, y, z)),
    },
    /** Steam over the geothermal sites (Build C4b): puffs alive and update counters; null without the whole-Iceland world (for tools). */
    steam: () => (steamPlumes ? { alive: steamPlumes.aliveCount(performance.now() / 1000), ...steamPlumes.stats, newest: steamPlumes.newest() } : null),
    /** The time of day in the game: solar hour, clock text and how high the sun is (for tools). */
    tod: () => ({ hour: ctx.getTodHour(), clock: clockText(ctx.getTodHour()), sunElevationDeg: Math.asin(SUN_DIRECTION.y) * (180 / Math.PI), post: post !== null }),
    /** Sets off an explosion (map east, north, height above sea; radius in metres), for tools. */
    blast: ctx.blast,
    /** Everybody who has left an aircraft, the player's crew first (for tools). */
    crews: ctx.crews,
    ready: false,
    get frames() { return ctx.getFrames(); },
    buildId: ctx.buildId,
    state: () => ctx.getSim().state,
    /** The picture itself, for the check tools (they hide things one at a time to find what covers what). */
    scene,
    camera,
    /** What the quick-start screen chose (or the address asked for), and the ground height at a point, for the tools. */
    mission: ctx.mission,
    /** The loadout flown and what it adds (W0). */
    loadout: { id: ctx.loadout?.id ?? null, name: ctx.loadout?.name ?? null, massKg: ctx.storesFx.massKg, dragAreaM2: ctx.storesFx.dragAreaM2, rcsM2: ctx.storesFx.rcsM2 },
    /** The engagement (W3): the targets, the missiles in flight, what is left on the rails. */
    combat: () => ctx.getEng(),
    /** Test hook: hit the player's jet (a damage part id and hit points), as the tail gun would. */
    hitPlayer: (partId: string, points: number, incendiary = false) => ctx.getEng().hitPlayer(partId, points, 'test', { incendiary }),
    hitTarget: (index: number, partId: string, points: number, incendiary = false) => ctx.getEng().hitTargetPart(index, partId, points, incendiary),
    /** For the check tools: shoots a ray up through the model at (x right, z back) from 4 m below it and lists the heights (model y, m) where it hits the hull and fittings. */
    probeModel: (x: number, z: number): number[] => {
      const root = ctx.getModelRoot();
      root.updateMatrixWorld(true);
      const rc = new ProbeRaycaster(new Vector3(x, -4, z).applyMatrix4(root.matrixWorld), new Vector3(0, 1, 0).transformDirection(root.matrixWorld));
      return rc.intersectObject(root, true).map((h) => +root.worldToLocal(h.point.clone()).y.toFixed(2));
    },
    /** Terrain following (W1): the autopilot, for the check tools (`tfr.toggle()`, `tfr.mode`). */
    tfr: ctx.tfr,
    /** The bomber's switches and sights as the HUD sees them (W1), and the strike system itself (range targets, bombs, craters). */
    bomber: () => bomberStatus(ctx.tfr, ctx.getEng()),
    /**
     * For the check tools: run the world forward `seconds` of simulated time right now, without drawing, holding the controls in `hold`
     * over the pilot's own (for example `{ pitch: 0.1 }`). Returns what the jet was doing at the end.
     */
    advance: (seconds: number, hold: Partial<ControlInput> = {}) => {
      const keep = ctx.getManual();
      ctx.setManual({ ...keep, ...hold });
      const sim = ctx.getSim();
      for (let i = 0; i < seconds / 0.01 && !sim.state.crashed; i++) ctx.stepWorld();
      ctx.setManual(keep);
      const d = sim.state.data;
      return { t: sim.state.time, cas: d.cas / KT_MS, aglM: d.altitudeAgl, altM: d.altitudeMsl, gamma: d.gamma, nz: d.nz, mode: ctx.tfr.mode, crashed: sim.state.crashed };
    },
    /** For the check tools: the war during this flight, its air traffic, and the log for the debrief. */
    war: () => ({ live: ctx.getLiveWar(), traffic: ctx.getTraffic(), ramp: ctx.getRamp(), log: ctx.getSortieLog() }),
    /** `n` places along the road nearest to here, `gapM` apart, with the compass heading of the road. */
    scarRoad: (x: number, y: number, n: number, gapM: number) => {
      const near = Object.values(ctx.roadRoutes).flat().reduce((a, b) => (Math.hypot(a.x - x, a.y - y) <= Math.hypot(b.x - x, b.y - y) ? a : b));
      const route = Object.values(ctx.roadRoutes).find((r) => r.includes(near)) ?? [];
      const out: Array<{ x: number; y: number; a: number }> = [];
      for (let p: { x: number; y: number } = near; out.length < n;) {
        const b = routeAdvanceBearing(p.x, p.y, route);
        out.push({ ...p, a: (b.headingRad * 180) / Math.PI });
        p = { x: p.x + b.ux * gapM, y: p.y + b.uy * gapM };
      }
      return out;
    },
    /** The wind that carries smoke at a place and height (m/s east and north), for checking pictures. */
    smokeWind: (x: number, y: number, z: number) => ctx.smokeWind.at(x, y, z),
    /** For the check tools: change the graphics setting in flight, as the menu does. */
    setGraphics: (tier: GraphicsTier) => ctx.applyLiveGraphics(tier),
    /** A bomb crater of radius `r` at (x, y), as if one had just burst there. */
    addCrater: (x: number, y: number, r: number) => { ctx.getEng().strike.craters.push({ pos: { x, y, z: ctx.groundAt(x, y) }, r, time: ctx.getSim().state.time }); },
    /** Put these craters and wrecks on the ground, as they look at campaign hour `hour`. */
    setScars: (scars: Parameters<ScarView['set']>[0], hour: number) => ctx.scarView.set(scars, hour, groundContent().types),
    /** For the check tools: hold the camera at `offset` (metres, the target's forward, right, down) from target `index`, looking at it; null gives it back. */
    checkCam: (index: number, offset: [number, number, number] | null) => {
      if (!offset) { ctx.setCheckCam(null); ctx.setWeaponCam(null); return; }
      ctx.setCheckCam({ index, offset: { x: offset[0], y: offset[1], z: offset[2] } });
      ctx.setWeaponCam({ look: 'weapon', kind: 'missile', weaponId: '__check__', label: 'CHECK', holdUntil: Number.POSITIVE_INFINITY, at: new Vector3(), lookAt: new Vector3() });
    },
    /** The player's active physics crash hulk, or null. */
    wreck: () => ctx.getWreck(),
    /** Weapon camera state, for the check tools. */
    weaponCam: () => {
      const wc = ctx.getWeaponCam();
      return wc ? { look: wc.look, kind: wc.kind, missileId: wc.weaponId, holding: wc.holdUntil !== null } : null;
    },
    /** The sensor check (W0), or null when it is off: `battle()`, `sensorCheck(true|false)`. */
    battle: () => ctx.getBattle(),
    sensorCheck: (on: boolean) => { if (on && !ctx.getBattle()) ctx.startSensorCheck(); else if (!on && ctx.getBattle()) ctx.stopSensorCheck(); },
    groundAt: (x: number, y: number) => ctx.groundAt(x, y),
    /** For the check tools: the mountain-shadow height map (where it is centred, how often it was redrawn) and one height read back from it. */
    horizon: () => ctx.horizonShadow?.info() ?? null,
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
      if (o.mtnShadow !== undefined && ctx.horizonShadow) {
        ctx.horizonShadow.enabled = o.mtnShadow !== false;
        ctx.horizonShadow.debug = o.mtnShadow === 'debug';
      }
      if (o.delight !== undefined) ctx.worldTerrain?.setGround({ delight: o.delight });
    },
    /** For the check tools: turn the orbit camera (degrees; yaw 0 is behind the aircraft) and read the way the camera faces. */
    cam: (yawDeg: number, pitchDeg?: number, dist?: number) => {
      ctx.rig.yawOffset = yawDeg * (Math.PI / 180);
      ctx.rig.orbitYawDeg = yawDeg;
      if (pitchDeg !== undefined) ctx.rig.setPitchDeg(pitchDeg);
      if (dist !== undefined) ctx.rig.distance = dist;
    },
    camHeadingDeg: () => { const d = camera.getWorldDirection(new Vector3()); return (Math.atan2(d.x, -d.z) * 180 / Math.PI + 360) % 360; },
    /** For the check tools: how often the sky reflections were redrawn. */
    envDraws: () => ctx.getEnvDraws(),
    /** For the check tools: eye adaptation (gain, measured average brightness) and the number of temporal-AA frames resolved. */
    post: () => (post ? { world: post.worldSize, taaFrames: post.taaFrames, exposure: post.exposure, seaRefl: post.seaReflectionsOn } : null),
    autoExposure: () => post?.autoExposureInfo() ?? Promise.resolve(null),
    seaReflStats: () => post?.seaReflectionStats() ?? Promise.resolve(null),
    horizonHeight: (east: number, north: number) => ctx.horizonShadow?.debugHeightAt(east, north) ?? Promise.resolve(null),
    /** For the check tools: the runway ends that the highway in the sky leads to. */
    hitsEnds: () => ctx.hitsEnds,
    /** For the check tools: an attitude from heading, pitch and roll (radians), to put the jet somewhere pointing a given way. */
    attitude: (heading: number, pitch: number, roll: number) => attitudeFromEuler(heading, pitch, roll),
    rig: ctx.rig,
    /** The cockpit view (null if the aircraft has none). */
    cockpit: ctx.cockpit,
    /** The cockpit's systems (app/flightSystems.ts), for the check tools. */
    systems: ctx.systems,
    /** The weather: `weather.setPreset('storm')`, `weather.info()`, and the simulation's weather behind them (`weather.system`). */
    weather,
    /** For tools/check-fft.mjs: the sea itself, and the slow CPU copy of its maths. */
    ocean: ctx.ocean,
    fftReference: cascadeFields,
    /** Build C0: frame times (mean, 95th percentile, worst), JS time and GPU ms per pass (with `?perf=1`). */
    perf: ctx.perfSnapshot,
    /** Build C0: forget the frame times so far (the fly-through calls it once the scenery has loaded). */
    perfReset: ctx.perfReset,
    /** Drawing cost and streaming state, for the screenshot tool and for checking performance on a real GPU. */
    stats: () => ({
      perf: ctx.perfSnapshot(),
      calls: renderer.info.render.drawCalls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      worldMs: +ctx.getWorldMs().toFixed(2),
      worldMsWorst: +ctx.getWorldMsWorst().toFixed(1),
      vista: vista ? [Math.round(vista[0]!), Math.round(vista[1]!)] : null,
      terrain: ctx.worldTerrain?.stats() ?? null,
      buildings: ctx.worldBuildings?.stats() ?? null,
      roads: ctx.worldRoads?.stats() ?? null,
      roadside: ctx.roadside?.stats() ?? null,
      roadMap: ctx.roadMap?.stats() ?? null,
      trees: ctx.worldTrees?.stats() ?? null,
      treeShadows: ctx.worldTrees?.shadowInfo() ?? null,
      scenery: ctx.sceneryLevel,
      groundHaze: ctx.groundHaze,
      ocean: (() => { const o = ctx.ocean.info(); return { mode: o.mode, cascades: o.cascades, grid: o.grid, waves: o.waves, hs: +o.hs.toFixed(2), foamThreshold: +o.foamThreshold.toFixed(3), windMs: +o.windMs.toFixed(1) }; })(),
      weather: weather.info(),
      loading: ctx.loadedWorld?.streamer.loading ?? 0,
      problems: ctx.loadedWorld?.streamer.problems ?? [],
    }),
  };

  (window as unknown as { __sf2: typeof api }).__sf2 = api;
  return api;
}
