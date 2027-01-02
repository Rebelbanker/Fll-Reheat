import { Group, Mesh, Points, Sprite, type Material, type MeshStandardMaterial } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { Airfield } from '../data/airfieldLoader';
import { runwayFrame, type World } from '../sim';
import type { LoadedWorld } from '../world/loadWorld';
import { buildAirfield, runwaySamples } from './airfield';
import type { AirfieldLayout } from '../world/airfieldLayout';
import { buildAirfieldBuildings, updateAirfieldBuildings } from './airfieldBuildings';
import { buildAirfieldGround } from './airfieldGround';
import { buildKeflavikBase, type KeflavikBaseRig, type KeflavikForce } from './keflavikBase';
import { updateApproachStrobes } from './runwayLights';
import { atmoUniforms, planetCurvatureDropM } from './tsl/atmosphereNodes';
import type { WeatherUniforms } from './weatherUniforms';
import { Windsock } from './windsock';

// Every airfield in the country, drawn when the aircraft is near it. About a hundred airfields have runways, and building them all at the start would
// cost seconds of loading for places that are mostly out of sight, so each airfield is built the first time the aircraft comes within BUILD_RANGE_M
// of it (one per call, so a pass over several does not stall a frame), kept, and shown or hidden by distance.
// When a whole-country world streams in the fine 64 m height tile for an airfield that was built early from the coarse DEM, its runway surface is
// rebuilt once to lock flush against the exact Level-0 terrain triangulation.

/** An airfield is built when the aircraft is this close to its middle (metres), and shown out to SHOW_RANGE_M. The fog hides a runway well before that. */
export const BUILD_RANGE_M = 50000;
export const SHOW_RANGE_M = 56000;
/** Windsocks are only moved when the aircraft is this close; further off they cannot be seen. */
export const SOCK_RANGE_M = 12000;

export interface AirfieldFieldOptions {
  /** Add the stand-in terminal and hangars to Keflavik (only with the built-in Keflavik terrain; the whole-country world has real buildings). */
  placeholdersFor?: string;
  /** Shared weather uniforms so paved runways darken and pool mirror puddles in rain/showers/storm. */
  weatherUniforms?: WeatherUniforms;
  /** Whole-country world grid + streaming heights so runway ribbons conform exactly to the Level-0 terrain mesh. */
  loadedWorld?: LoadedWorld | null;
  /** Taxiways, ramps and buildings by airfield id (only with the whole-country world, whose ground they are laid out on). */
  layouts?: ReadonlyMap<string, AirfieldLayout>;
  /** Called with each airfield's group as it is built (to let it catch the sun's shadows). */
  onBuilt?: (group: Group, airfield: Airfield) => void;
  /** Which NATO jets are at Keflavík this sortie (campaign); the opening force when absent. */
  keflavikForce?: KeflavikForce;
}

interface Entry {
  airfield: Airfield;
  /** Largest distance from the middle to the end of a runway, so a long runway counts as near when its end is. */
  radius: number;
  group: Group | null;
  /** True once built with all fine 64 m height tiles resident (or when running without streamed tiles). */
  fineReady: boolean;
  socks: Array<{ sock: Windsock; x: number; y: number }>;
  /** Optional living Cold War base atmosphere rig (attached to NAS Keflavik BIKF). */
  baseRig: KeflavikBaseRig | null;
}

function disposeAirfieldGroup(group: Group): void {
  group.traverse((obj) => {
    if (obj instanceof Mesh || obj instanceof Points || obj instanceof Sprite) {
      // Every Sprite in three.js shares ONE geometry object. Disposing it destroys the GPU buffer all the light sprites in the game draw from,
      // after which the whole 3D picture stopped updating for good (seen when the airfield near Eyjafjallajokull was rebuilt).
      if (!(obj instanceof Sprite)) obj.geometry.dispose();
      const mats: Material[] = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        const std = m as MeshStandardMaterial;
        if (std.map) std.map.dispose();
        m.dispose();
      }
    }
  });
}

export class AirfieldField {
  readonly group = new Group();
  private entries: Entry[];

  constructor(airfields: readonly Airfield[], private world: World, private renderer: WebGPURenderer, private opts: AirfieldFieldOptions = {}) {
    this.entries = airfields.map((airfield) => ({
      airfield,
      radius: Math.max(...airfield.runways.flatMap((rw) => rw.ends.map((e) => Math.hypot(e.xM - airfield.x, e.yM - airfield.y)))),
      group: null,
      fineReady: false,
      socks: [],
      baseRig: null,
    }));
  }

  /** How far the aircraft is from the nearest part of an airfield. */
  private distance(e: Entry, x: number, y: number): number {
    return Math.max(Math.hypot(x - e.airfield.x, y - e.airfield.y) - e.radius, 0);
  }

  /** Are the fine 64 m height tiles covering every runway end of this airfield resident? */
  private hasFineHeights(af: Airfield): boolean {
    const lw = this.opts.loadedWorld;
    if (!lw) return true;
    const g = lw.grid;
    const ready = (x: number, y: number): boolean => {
      const tx = g.tileX(x);
      const ty = g.tileY(y);
      return !g.hasLand(tx, ty) || lw.heights.has(tx, ty);
    };
    return af.runways.every((rw) => rw.ends.every((e) => ready(e.xM, e.yM))) && (this.opts.layouts?.get(af.id)?.stands ?? []).every((s) => ready(s.x, s.y));
  }

  private build(e: Entry): void {
    if (e.group) {
      this.group.remove(e.group);
      disposeAirfieldGroup(e.group);
      e.group = null;
      e.socks = [];
      e.baseRig = null;
    }
    const af = e.airfield;
    const g = buildAirfield(
      af.runways,
      this.world,
      this.renderer,
      this.opts.placeholdersFor === af.id,
      this.opts.weatherUniforms,
      this.opts.loadedWorld?.grid ?? null,
    );
    const layout = this.opts.layouts?.get(af.id);
    if (layout) {
      g.add(buildAirfieldGround(layout, { runways: af.runways, world: this.world, grid: this.opts.loadedWorld?.grid ?? null, lit: af.airport }));
      g.add(buildAirfieldBuildings(layout, (x, y) => this.world.groundHeight(x, y)));
    }
    // Windsocks: an airport gets one near each end of its longest runway; a strip gets one by the middle of it.
    const longest = af.runways.reduce((a, b) => (runwayFrame(b).length > runwayFrame(a).length ? b : a));
    const rw = runwayFrame(longest);
    const spots = af.airport ? [380, rw.length - 380] : [rw.length / 2];
    const side = af.airport ? 62 : 28 + longest.widthM / 2;
    for (const along of spots) {
      const x = rw.x0 + rw.ux * along - rw.uy * side;
      const y = rw.y0 + rw.uy * along + rw.ux * side;
      const sock = new Windsock(x, this.world.groundHeight(x, y), -y);
      g.add(sock.group);
      e.socks.push({ sock, x, y });
    }
    // Living 1986 NAS Keflavik Cold War NATO Air Base (HAS shelters, parked QRA aircraft, rotating ATC radar, crash tenders, pattern traffic)
    if (af.id === 'BIKF') {
      const baseRig = buildKeflavikBase(longest, this.world, this.opts.keflavikForce, layout);
      g.add(baseRig.group);
      e.baseRig = baseRig;
    }
    e.group = g;
    e.fineReady = this.hasFineHeights(af);
    this.group.add(g);
    this.opts.onBuilt?.(g, af);
  }

  /** Surfaces to prepare shaders with (prepareShaders.ts). Give them back to `dropSamples`. */
  samples(): Group {
    return runwaySamples(this.entries.filter((e) => !e.group).map((e) => e.airfield), this.world, this.renderer, this.opts.loadedWorld?.grid ?? null);
  }

  dropSamples(samples: Group): void {
    samples.removeFromParent();
    disposeAirfieldGroup(samples);
  }

  /** Build every airfield within `rangeM` of a point now (used at the start, so the runway is there on the first frame). */
  prime(x: number, y: number, rangeM = 15000): void {
    for (const e of this.entries) {
      if (this.distance(e, x, y) >= rangeM) continue;
      if (!e.group || (!e.fineReady && this.hasFineHeights(e.airfield))) this.build(e);
    }
  }

  /**
   * Call every frame. `x`, `y`: where the camera is (map metres). `wind`: the wind's motion at a point (east, north, m/s). Builds at most one airfield,
   * the nearest unbuilt one in range (or upgrades one early-built airfield once its fine 64 m height tile finishes streaming in).
   */
  update(x: number, y: number, dt: number, t: number, wind: (x: number, y: number) => { east: number; north: number }): void {
    updateApproachStrobes(t);
    updateAirfieldBuildings();
    let toBuild: Entry | null = null;
    let nearest = Infinity;
    for (const e of this.entries) {
      const d = this.distance(e, x, y);
      if (!e.group) {
        if (d < BUILD_RANGE_M && d < nearest) {
          nearest = d;
          toBuild = e;
        }
        continue;
      }
      if (!e.fineReady && d < 24000 && this.hasFineHeights(e.airfield) && d < nearest) {
        nearest = d;
        toBuild = e;
      }
      e.group.visible = d < (e.group.visible ? SHOW_RANGE_M : BUILD_RANGE_M);
      if (e.group.visible && d < SOCK_RANGE_M) {
        for (const k of e.socks) {
          const w = wind(k.x, k.y);
          k.sock.update(w.east, w.north, dt, t);
        }
      }
      if (e.group.visible && e.baseRig) {
        const showBase = d < 18000;
        e.baseRig.group.visible = showBase;
        if (showBase) {
          e.baseRig.group.position.y = -planetCurvatureDropM(e.airfield.x - x, -(e.airfield.y - y), atmoUniforms.curvature.value > 0.5);
          e.baseRig.update(t);
        }
      }
    }
    if (toBuild) this.build(toBuild);
  }

  /** How many airfields are built so far, and how many are showing (for the check tools). */
  stats(): { built: number; visible: number; total: number } {
    let built = 0;
    let visible = 0;
    for (const e of this.entries) {
      if (e.group) built++;
      if (e.group?.visible) visible++;
    }
    return { built, visible, total: this.entries.length };
  }
}
