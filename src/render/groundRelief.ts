// Ground depth: relief from the height channel of the ground material layers (`?gdepth=`).
//
// The material layers (materialArray.ts) carry a height map in the alpha of their colour image. Until now it only decided which of two layers shows
// where they meet; the ground itself stayed a flat picture with tilted light. Here the line of sight is followed down into that height field, so
// stones and lava cracks shift against each other and hide what lies behind them as the aircraft moves, and a second short walk towards the sun
// gives them their own small shadows. The mesh does not change: outlines against the sky stay smooth, which is not visible from the air.
//
// Two copies of the height map are added: the 2.6 m one (stones) and the 23.7 m one (hummocks and flow ridges). The large one carries most of the
// height, because from 100 m up and more it is the one that covers enough pixels to be seen.
import { Break, Fn, If, Loop, clamp, dot, float, floor, int, log2, max, mix, smoothstep, sqrt, vec2, vec3, vec4 } from 'three/tsl';
import { MATERIAL_LAYERS } from './materialArray';
import { hash21Node, hash22Node, texArrayLevel, type TslVal } from './tsl/noiseNodes';

/** (Icelandic lava and tussock ground are about this rough: hummocks of half a metre to a metre, lava ridges of two.)
 * Height in metres from the deepest hollow to the highest point of each layer's relief. A cliff has none: its picture is laid on from above. */
export const RELIEF_METRES: Record<(typeof MATERIAL_LAYERS)[number], number> = {
  basalt: 1.9, 'black-sand': 0.25, cliff: 0, grass: 0.55, gravel: 0.75, heath: 0.95, 'moss-lava': 2.1, snow: 0.5, ice: 0.5, wetland: 0.6, farmland: 0.35, pahoehoe: 1.7,
};

/** The same for the desert versions of the materials: small stones, broken rock, low mounds under the bushes, flat dry lakes. */
export const DESERT_RELIEF_METRES: typeof RELIEF_METRES = {
  ...RELIEF_METRES, basalt: 0.22, 'black-sand': 0.2, grass: 0.4, gravel: 0.35, heath: 0.4, 'moss-lava': 0.35, wetland: 0.04, farmland: 0.25, pahoehoe: 1.0,
};

/** How much of the height comes from the 2.6 m copy; the rest is the 23.7 m copy. */
export const RELIEF_FINE_SHARE = 0.16;

/** How far out the relief reaches (metres) in each graphics tier; it fades over the outer 60 percent. 0 = off, at no cost. */
export const RELIEF_REACH_M = { low: 0, medium: 600, high: 1400, ultra: 2400 } as const;

/** The reach for a graphics tier, or the one asked for in the address (`?gdepth=metres`, 0 = off). */
export function groundReliefReach(tier: keyof typeof RELIEF_REACH_M, asked: string | null = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('gdepth')): number {
  const v = asked === null || asked === '' ? NaN : Number(asked);
  return Number.isFinite(v) && v >= 0 && v <= 5000 ? v : RELIEF_REACH_M[tier];
}

const VIEW_STEPS = 14;
const SUN_STEPS = 5;

export interface ReliefInputs {
  matTex: Parameters<typeof texArrayLevel>[0];
  /** Layer number (float). */
  layer: TslVal;
  /** Relief height here in metres, already faded for distance and for the seam between two layers. */
  amp: TslVal;
  uvA: TslVal;
  uvB: TslVal;
  /** Turn a (east, south) shift in metres into a shift of uvA and uvB. */
  toUvA: (v: TslVal) => TslVal;
  toUvB: (v: TslVal) => TslVal;
  lodA: TslVal;
  lodB: TslVal;
  /** Unit vectors, x east, y up, z south. */
  normal: TslVal;
  toCam: TslVal;
  toSun: TslVal;
}

/** Mip level of a `size` px texture whose uv changes by dx, dy per pixel. The middle of the long and the short axis, or a low view would blur the relief away. */
export function reliefLod(dx: TslVal, dy: TslVal, size: TslVal | number): TslVal {
  const s = typeof size === 'number' ? float(size) : size;
  return max(log2(max(dot(dx, dx).mul(dot(dy, dy)), 1e-20)).mul(0.25).add(log2(s)), 0.0);
}

/**
 * Deterministic organic contour patch ID (0..12) from a slow 0..1 noise field.
 * Shared between `patchShift` UV randomization and multi-variant biome layer selection.
 */
export function patchIdNode(noise: TslVal, tile: TslVal): TslVal {
  const clod = hash21Node(floor(tile.div(0.45)).add(4096.0));
  return floor(noise.mul(13.0).add(clod.sub(0.5).mul(0.3)));
}

/**
 * Breaks up the repeat of the material pictures: the ground is cut into irregular patches some 50 m across, along the contour lines of a slow noise, and
 * each patch reads the pictures from its own random place. Where two patches meet, small clods of one lie scattered in the other, so no line shows.
 * It costs no extra picture reads. `noise` is 0 to 1 and changes over some 70 m; `tile` is the position in metres.
 */
export function patchShift(noise: TslVal, tile: TslVal): TslVal {
  const id = patchIdNode(noise, tile);
  return hash22Node(vec2(id.add(3.0), id.mul(7.0).add(11.0)));
}

/** Returns vec4(east shift, south shift, sunlight 0..1, height 0..1) where the line of sight meets the relief. */
export function reliefNode(r: ReliefInputs): TslVal {
  return Fn(() => {
    const layer = int(r.layer).toVar();
    const depthAt = (shift: TslVal): TslVal => {
      const a = texArrayLevel(r.matTex, r.uvA.add(r.toUvA(shift)), layer, r.lodA).a;
      const b = texArrayLevel(r.matTex, r.uvB.add(r.toUvB(shift)), layer, r.lodB).a;
      return float(1.0).sub(clamp(mix(b, a, RELIEF_FINE_SHARE).sub(0.12).mul(1.32), 0.0, 1.0)).mul(r.amp);
    };
    // Sideways travel per metre of depth. Very flat sight lines are held at about 9 degrees: beyond that the steps would jump over whole stones.
    const cosV = max(dot(r.toCam, r.normal), 0.16).toVar();
    const perM = r.toCam.sub(r.normal.mul(cosV)).div(cosV);
    const side = vec2(perM.x, perM.z).negate().toVar();
    const stepM = r.amp.div(VIEW_STEPS).toVar();
    const d = float(0.0).toVar();
    const field = depthAt(vec2(0.0)).toVar();
    const lastGap = field.toVar();
    Loop({ start: int(0), end: int(VIEW_STEPS), type: 'int', condition: '<' }, () => {
      If(d.greaterThanEqual(field), () => { Break(); });
      lastGap.assign(field.sub(d));
      d.addAssign(stepM);
      field.assign(depthAt(side.mul(d)));
    });
    // Between the last step above the ground and the first below it: where the two straight lines cross.
    const under = max(d.sub(field), 0.0);
    const back = under.div(max(under.add(lastGap), 1e-5));
    const hit = max(d.sub(stepM.mul(clamp(back, 0.0, 1.0))), 0.0).toVar();
    const shift = side.mul(hit).toVar();

    const sinS = max(dot(r.toSun, r.normal), 0.12).toVar();
    const sunPerM = r.toSun.sub(r.normal.mul(sinS)).div(sinS);
    const sunSide = vec2(sunPerM.x, sunPerM.z).toVar();
    const block = float(0.0).toVar();
    Loop({ start: int(1), end: int(SUN_STEPS + 1), type: 'int', condition: '<' }, ({ i }) => {
      const up = hit.mul(float(i as unknown as TslVal).div(SUN_STEPS + 0.5));
      const over = hit.sub(up).sub(depthAt(shift.add(sunSide.mul(up))));
      block.assign(max(block, over.div(max(r.amp.mul(0.10), 1e-4))));
    });
    return vec4(shift, float(1.0).sub(smoothstep(0.05, 1.0, block)), float(1.0).sub(clamp(hit.div(max(r.amp, 1e-4)), 0.0, 1.0)));
  })();
}

/**
 * Height in metres of each layer's humps: rounded swells some 10 to 90 m across with narrow clefts between them, as on Icelandic lava fields (pressure
 * ridges and tumuli of a few metres) and, lower, on heath and hummocky grass. Too small for the height map and too large for the material pictures,
 * these are what the ground shows from 100 to 2000 m up.
 */
export const HUMP_METRES: Record<(typeof MATERIAL_LAYERS)[number], number> = {
  basalt: 9, 'black-sand': 0.4, cliff: 0, grass: 0.45, gravel: 0.55, heath: 2.4, 'moss-lava': 9.5, snow: 0, ice: 0, wetland: 0.5, farmland: 0.15, pahoehoe: 7,
};

/** Size of the two sets of humps (metres) and the distances over which each fades out, before its humps get smaller than a few pixels. */
export const HUMP_SETS = [
  { metres: 170, share: 0.75, near: 5000, far: 13000 },
  { metres: 53, share: 0.5, near: 2600, far: 6000 },
  { metres: 19, share: 0.22, near: 900, far: 2400 },
] as const;

/** Gradient noise with its slope: vec3(value about -0.7 to 0.7, d/dx, d/dy) per cell. */
const noiseSlope = Fn(([p]: [TslVal]): TslVal => {
  const i = floor(p).toVar();
  const f = p.sub(i).toVar();
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6.0).sub(15.0)).add(10.0)).toVar();
  const du = f.mul(f).mul(30.0).mul(f.mul(f.sub(2.0)).add(1.0)).toVar();
  const at = (x: number, y: number): TslVal => hash22Node(i.add(vec2(x, y))).mul(2.0).sub(1.0).toVar();
  const ga = at(0, 0);
  const gb = at(1, 0);
  const gc = at(0, 1);
  const gd = at(1, 1);
  const va = dot(ga, f).toVar();
  const vb = dot(gb, f.sub(vec2(1.0, 0.0))).toVar();
  const vc = dot(gc, f.sub(vec2(0.0, 1.0))).toVar();
  const vd = dot(gd, f.sub(vec2(1.0, 1.0))).toVar();
  const k = va.sub(vb).sub(vc).add(vd).toVar();
  const value = va.add(u.x.mul(vb.sub(va))).add(u.y.mul(vc.sub(va))).add(u.x.mul(u.y).mul(k));
  const slope = ga.add(gb.sub(ga).mul(u.x)).add(gc.sub(ga).mul(u.y)).add(ga.sub(gb).sub(gc).add(gd).mul(u.x).mul(u.y))
    .add(du.mul(vec2(u.y.mul(k).add(vb).sub(va), u.x.mul(k).add(vc).sub(va))));
  return vec3(value, slope);
}) as unknown as (p: TslVal) => TslVal;

/**
 * vec3(slope to the east, slope to the south, height -0.5..0.5 of `amp`) of the humps at `eastSouth` (metres). `amp` is their height in metres and
 * `depth` the distance from the eye.
 */
export function humpsNode(eastSouth: TslVal, amp: TslVal, depth: TslVal): TslVal {
  return Fn(() => {
    const out = vec3(0.0).toVar();
    // Each set is pushed about by the slope of the one before, so the clefts wander and break off instead of running on as even worm tracks.
    const push = vec2(0.0).toVar();
    HUMP_SETS.forEach((set, k) => {
      const seen = float(1.0).sub(smoothstep(set.near, set.far, depth)).mul(set.share).toVar();
      If(seen.greaterThan(0.01), () => {
        const turn = 0.5 + k * 1.1;
        const c = Math.cos(turn);
        const s = Math.sin(turn);
        const q = vec2(eastSouth.x.mul(c).add(eastSouth.y.mul(s)), eastSouth.y.mul(c).sub(eastSouth.x.mul(s))).div(set.metres).add(push);
        const n = noiseSlope(q).toVar();
        push.addAssign(n.yz.mul(0.45));
        // |n| makes round swells that meet in clefts; the root keeps the cleft from being a knife cut.
        const soft = sqrt(n.x.mul(n.x).add(0.0025)).toVar();
        const g = n.yz.mul(n.x.div(soft)).mul(1.45 / set.metres).mul(amp).mul(seen).toVar();
        out.addAssign(vec3(g.x.mul(c).sub(g.y.mul(s)), g.x.mul(s).add(g.y.mul(c)), clamp(soft.mul(2.2), 0.0, 1.0).sub(0.5).mul(seen)));
      });
    });
    return out;
  })();
}
