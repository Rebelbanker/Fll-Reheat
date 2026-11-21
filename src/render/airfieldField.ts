import { Group, type WebGLRenderer } from 'three';
import type { Airfield } from '../data/airfieldLoader';
import { runwayFrame, type World } from '../sim';
import { buildAirfield } from './airfield';
import { Windsock } from './windsock';

// Every airfield in the country, drawn when the aircraft is near it. About a hundred airfields have runways, and building them all at the start would
// cost seconds of loading for places that are mostly out of sight, so each airfield is built the first time the aircraft comes within BUILD_RANGE_M
// of it (one per call, so a pass over several does not stall a frame), kept, and shown or hidden by distance.

/** An airfield is built when the aircraft is this close to its middle (metres), and shown out to SHOW_RANGE_M. The fog hides a runway well before that. */
export const BUILD_RANGE_M = 50000;
export const SHOW_RANGE_M = 56000;
/** Windsocks are only moved when the aircraft is this close; further off they cannot be seen. */
export const SOCK_RANGE_M = 12000;

export interface AirfieldFieldOptions {
  /** Add the stand-in terminal and hangars to Keflavik (only with the built-in Keflavik terrain; the whole-country world has real buildings). */
  placeholdersFor?: string;
  /** Called with each airfield's group as it is built (to let it catch the sun's shadows). */
  onBuilt?: (group: Group, airfield: Airfield) => void;
}

interface Entry {
  airfield: Airfield;
  /** Largest distance from the middle to the end of a runway, so a long runway counts as near when its end is. */
  radius: number;
  group: Group | null;
  socks: Array<{ sock: Windsock; x: number; y: number }>;
}

export class AirfieldField {
  readonly group = new Group();
  private entries: Entry[];

  constructor(airfields: readonly Airfield[], private world: World, private renderer: WebGLRenderer, private opts: AirfieldFieldOptions = {}) {
    this.entries = airfields.map((airfield) => ({
      airfield,
      radius: Math.max(...airfield.runways.flatMap((rw) => rw.ends.map((e) => Math.hypot(e.xM - airfield.x, e.yM - airfield.y)))),
      group: null,
      socks: [],
    }));
  }

  /** How far the aircraft is from the nearest part of an airfield. */
  private distance(e: Entry, x: number, y: number): number {
    return Math.max(Math.hypot(x - e.airfield.x, y - e.airfield.y) - e.radius, 0);
  }

  private build(e: Entry): void {
    const af = e.airfield;
    const g = buildAirfield(af.runways, this.world, this.renderer, this.opts.placeholdersFor === af.id);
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
    e.group = g;
    this.group.add(g);
    this.opts.onBuilt?.(g, af);
  }

  /** Build every airfield within `rangeM` of a point now (used at the start, so the runway is there on the first frame). */
  prime(x: number, y: number, rangeM = 15000): void {
    for (const e of this.entries) if (!e.group && this.distance(e, x, y) < rangeM) this.build(e);
  }

  /**
   * Call every frame. `x`, `y`: where the camera is (map metres). `wind`: the wind's motion at a point (east, north, m/s). Builds at most one airfield,
   * the nearest unbuilt one in range.
   */
  update(x: number, y: number, dt: number, t: number, wind: (x: number, y: number) => { east: number; north: number }): void {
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
      e.group.visible = d < (e.group.visible ? SHOW_RANGE_M : BUILD_RANGE_M);
      if (e.group.visible && d < SOCK_RANGE_M) {
        for (const k of e.socks) {
          const w = wind(k.x, k.y);
          k.sock.update(w.east, w.north, dt, t);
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
