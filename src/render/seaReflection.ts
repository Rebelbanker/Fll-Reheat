import {
  DataTexture, HalfFloatType, Matrix4, NearestFilter, NoBlending, RGBAFormat, UnsignedByteType, Vector2, Vector3, type PerspectiveCamera,
  type Texture,
} from 'three';
import { NodeMaterial, RenderTarget } from 'three/webgpu';
import {
  Break, clamp, floor, float, Fn, mix, getScreenPosition, getViewPosition, If, Loop, max, min, normalize, pow, smoothstep, texture, uniform, vec2, vec3, vec4, viewportUV,
} from 'three/tsl';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { texSampleLod, type TslVal } from './tsl/noiseNodes';
import { retireTarget } from './retireTargets';

// Sea reflections (Build G2).
//
// The sea used to reflect only a painted sky: no clouds, no ships, no coast, no aircraft. Here the sea looks the reflected ray up in the
// PREVIOUS frame's picture instead. After each frame is drawn, a half-size copy of it is kept (colour, and in the alpha channel how far
// from the camera each pixel was). While the next frame's sea is shaded, each water pixel sends its reflected ray (bent by the waves)
// through that old picture, stepping out from the water in growing strides until it passes behind something that was drawn there: that
// colour is what the sea shows. A ray that never meets anything is looking at the sky, and takes the colour of the sky pixel in the old
// picture in that direction (so the sea shows the real clouds, the sun's haze and the horizon band, not a clear-sky guess). A ray that
// leaves the picture falls back to the painted sky, fading over the last few percent of the screen edge.
//
// The camera has only moved a little between two frames, and the reprojection uses both cameras exactly, so one frame of lag is not
// visible. (After a cut, or when the picture changes size, the copy is switched off for a frame.)

/** Steps of the ray (growing strides: 7.5 m out to ~9.5 km). */
const STEPS = 16;
const FIRST_STEP_M = 7.5;
const GROWTH = 1.61;
const GROUND_STEPS = 15;
const GROUND_FIRST_STEP_M = 1.4;
const GROUND_GROWTH = 1.74;
/** A surface must stand this much above the wet plane (plus a share of the distance, for the half-size copy's depth error) to be mirrored. */
const GROUND_RISE_M = 0.3;
const GROUND_RISE_SLOPE = 0.003;
/** Extra looks at the sky for far water: how much higher (sine of the angle), how far to the side (radians), and the share of the colour. */
const WAVE_STRIP: ReadonlyArray<readonly [number, number, number]> = [
  [0.03, 0.05, 0.2], [0.07, -0.07, 0.2], [0.12, 0.025, 0.17], [0.18, -0.04, 0.14], [0.26, 0.065, 0.11],
];
const WAVE_STRIP_BASE = 0.18;
/** The share that far land keeps of its own place in the mirror. */
const LAND_STRIP_BASE = 0.2;
/** A camera that has jumped further than this in one frame (metres) makes the old picture useless. */
const CUT_M = 600;
/** Depth below this is not the world: it is the cockpit's mask (CockpitView.renderOcclusionMask writes 0.0001), where the world was never shaded. */
const MASK_DEPTH = 0.0003;
/** How far to the side (share of the picture's width) the copy looks for real picture to put under the mask: past an arch, not across the whole panel. */
const MASK_FILL_STEPS: ReadonlyArray<number> = [0.01, 0.02, 0.035, 0.055, 0.08, 0.12];

const DUMMY = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
DUMMY.needsUpdate = true;

/** Shared with the ocean shader: the old picture and the camera it was drawn from. */
export const seaReflUniforms = {
  tex: texture(DUMMY),
  /** 1 when the old picture is good to use. */
  on: uniform(0),
  /** The old camera's projection (view to clip), its world-to-view rotation, and where the current camera is relative to it. */
  proj: uniform(new Matrix4()),
  rotT: uniform(new Matrix4()),
  /** The old camera's view-to-world rotation (the transpose of `rotT`). */
  rot: uniform(new Matrix4()),
  delta: uniform(new Vector3()),
  /** Size of the old picture in pixels (for the smooth colour read at the hit). */
  res: uniform(new Vector2(2, 2)),
  /** 0 off; 1 shows what each water pixel found (red = hit something, green = the sky in the old picture, blue = nothing: painted sky). */
  debug: uniform(0),
};

/**
 * A smooth (bilinear) colour read from the old picture. The picture itself is read texel by texel, because its alpha is a distance and must never be
 * blended. The position, the texel it falls in and the four reads are each computed once (`toVar`): written as one nested expression, the shader compiler
 * repeats the position arithmetic at every use, the texel number and the blend weight then disagree a little at some positions, and the far sea showed
 * evenly spaced bands of a different brightness just below the horizon (found in Build C5-sea; the mean of the read also came out 3 to 6 levels too bright).
 */
const smoothColour = Fn(([uv]: [TslVal]) => {
  const last = seaReflUniforms.res.sub(1.0);
  const pos = clamp(uv.mul(seaReflUniforms.res).sub(0.5), vec2(0.0), last).toVar();
  const base = floor(pos).toVar();
  const fr = pos.sub(base).toVar();
  const at = (dx: number, dy: number): TslVal =>
    texSampleLod(seaReflUniforms.tex, min(base.add(vec2(dx, dy)), last).add(0.5).div(seaReflUniforms.res), 0.0).rgb.toVar();
  const a0 = at(0, 0);
  const a1 = at(1, 0);
  const b0 = at(0, 1);
  const b1 = at(1, 1);
  return mix(mix(a0, a1, fr.x), mix(b0, b1, fr.x), fr.y);
});

/**
 * The brightest that bare sky may be in the mirror, for a direction with sine of elevation `up`. By day 3 (no limit in practice). As night falls it closes
 * in on the sky dome's own night colour there (the same blend of horizon and zenith as `evalSkyRadianceNode`), which cuts the stars and nothing else.
 */
const starlessCap = (up: TslVal): TslVal => {
  const night = atmoUniforms.skyLight.z;
  const dome = mix(atmoUniforms.horizon, atmoUniforms.zenith, pow(clamp(up, 0.0, 1.0), 0.5));
  return mix(vec3(3.0), dome.mul(mix(float(3.0), float(1.04), smoothstep(0.5, 0.97, night))), smoothstep(0.0, 0.3, night));
};

/**
 * What a ray from a point `p` on the sea (metres, relative to the current camera) in unit direction `r` sees in the old picture.
 * Returns vec4(colour, weight): weight 0 means "use the painted sky", 1 means "use this colour".
 */
/**
 * `riseM`/`riseSlope` (0 = off): a hit only counts when the surface found stands at least `riseM + riseSlope * t` metres above the mirror's own plane (the point `p`).
 * Flat wet ground seen at a low angle has a depth that one texel of the half-size copy cannot resolve far away, so without this the mirror would find the
 * far ground itself and smear it over the sky; real mirror images are of things that stand up (aircraft, buildings, hills, lights close by).
 */
/**
 * The tall strip of the old picture that a patch of rough water mirrors round direction `d`: `own` (the colour already found there) with the share `base`, and the
 * rest from looks further up (WAVE_STRIP).
 */
const waveStrip = Fn(([d, own, base]: [TslVal, TslVal, TslVal]) => {
  const strip = own.mul(base).toVar();
  const rest = float(1.0).sub(base).div(1 - WAVE_STRIP_BASE).toVar();
  for (const [lift, side, weight] of WAVE_STRIP) {
    const dir = normalize(vec3(d.x.sub(d.z.mul(side)), d.y.add(lift), d.z.add(d.x.mul(side))));
    const at = getScreenPosition(seaReflUniforms.rotT.mul(vec4(dir, 0.0)).xyz.mul(100000.0), seaReflUniforms.proj);
    const look = texSampleLod(seaReflUniforms.tex, clamp(at, vec2(0.012), vec2(0.988)), 0.0).toVar();
    // Something close (the cockpit's black mask, the aircraft itself) is not sky: keep the colour already found for that share.
    const isNear = look.a.greaterThan(0.5).and(look.a.lessThan(250.0));
    strip.addAssign(min(isNear.select(own, look.rgb), look.a.lessThan(0.5).select(starlessCap(dir.y), vec3(3.0))).mul(rest.mul(weight)));
  }
  return strip;
});

const makeReflectionNode = (steps: number, firstStepM: number, growth: number, riseM = 0, riseSlope = 0, waves = false) => Fn(([p, r]: [TslVal, TslVal]) => {
  const out = vec4(0.0).toVar();
  If(seaReflUniforms.on.greaterThan(0.5), () => {
    const pd = p.add(seaReflUniforms.delta).toVar();
    const pdView = seaReflUniforms.rotT.mul(vec4(pd, 0.0)).xyz.toVar();
    const rView = seaReflUniforms.rotT.mul(vec4(r, 0.0)).xyz.toVar();
    const hit = float(0.0).toVar();
    const hitUv = vec2(0.0).toVar();
    const hitFade = float(1.0).toVar();
    const t = float(firstStepM).toVar();
    Loop(steps, () => {
      If(hit.greaterThan(0.5), () => {
        Break();
      });
      const v = pdView.add(rView.mul(t)).toVar();
      If(v.z.greaterThanEqual(-1.0).and(rView.z.greaterThanEqual(0.0)), () => {
        Break();
      });
      If(v.z.lessThan(-1.0), () => {
        const uv = getScreenPosition(v, seaReflUniforms.proj);
        const edge = min(min(uv.x, uv.y), min(float(1.0).sub(uv.x), float(1.0).sub(uv.y)));
        If(edge.greaterThan(0.004), () => {
          const s = texSampleLod(seaReflUniforms.tex, uv, 0.0);
          const behind = v.z.negate().sub(s.a);
          // The ray has just gone behind something that was drawn here (and is not so far behind that it is only passing through the gap).
          If(s.a.greaterThan(0.5).and(behind.greaterThan(0.0)).and(behind.lessThan(t.mul(0.42).add(5.0))), () => {
            const standsUp = riseM > 0
              ? seaReflUniforms.rot.mul(vec4(v.mul(s.a.div(v.z.negate())), 0.0)).y.sub(pd.y).greaterThan(t.mul(riseSlope).add(riseM))
              : float(1.0).greaterThan(0.5);
            If(standsUp, () => {
              hit.assign(1.0);
              hitUv.assign(uv);
              hitFade.assign(smoothstep(0.004, 0.07, edge));
            });
          });
        });
      });
      t.mulAssign(growth);
    });

    If(hit.greaterThan(0.5), () => {
      // The strides grow with distance, so the crossing found above can lie anywhere in the last one, and the mirror image of a coast or a ship came out in
      // steps. Halve that last stride five times to land on the crossing itself (only pixels that hit something pay for it).
      const tHit = t.div(growth).toVar();
      const lo = tHit.div(growth).toVar();
      const hi = tHit.toVar();
      Loop(5, () => {
        const m = lo.add(hi).mul(0.5).toVar();
        const v = pdView.add(rView.mul(m)).toVar();
        const uv = getScreenPosition(v, seaReflUniforms.proj);
        const s = texSampleLod(seaReflUniforms.tex, clamp(uv, vec2(0.002), vec2(0.998)), 0.0);
        If(v.z.lessThan(-1.0).and(s.a.greaterThan(0.5)).and(v.z.negate().greaterThan(s.a)), () => {
          hi.assign(m);
          hitUv.assign(uv);
        }).Else(() => {
          lo.assign(m);
        });
      });
      const found = smoothColour(hitUv).toVar();
      if (waves) {
        // Land mirrored in open water is not a second mountain standing on its head. Even a light breeze tilts the water by several degrees, so each patch
        // mixes the hillside with the sky above it, the more so the further away the land is and the lower the look. Only something close by keeps its shape.
        const far = smoothstep(30.0, 500.0, tHit);
        const smear = float(1.0).sub(smoothstep(0.12, 0.70, r.y).mul(0.55));
        found.assign(mix(found, waveStrip(r, found, mix(float(0.55), float(LAND_STRIP_BASE), far)), smear));
      }
      out.assign(vec4(found, hit.mul(hitFade)));
    });

    // No hit: the ray is looking at the sky, at cloud, or at something too far to step to. Take the pixel that lies in that direction in the old picture;
    // when that direction is off the edge of the picture, take the nearest edge pixel and fade towards the painted sky the further out it is.
    const why = float(0.0).toVar();
    If(hit.lessThan(0.5), () => {
      // Rays skimming the horizon are lifted to about 3.5 degrees up, so they read the sky and not the old picture of the far sea itself (which would feed
      // the sea back into the sea and grow grain); the direction is then blurred by a 4-tap box in the old picture, as waves send neighbouring pixels to
      // neighbouring directions and a hard texel lookup of a cloud picture is grainy.
      const rl = normalize(vec3(r.x, max(r.y, 0.06), r.z));
      const vs = seaReflUniforms.rotT.mul(vec4(rl, 0.0)).xyz;
      If(vs.z.lessThan(-0.02), () => {
        const uv0 = getScreenPosition(vs.mul(100000.0), seaReflUniforms.proj);
        const over = max(max(uv0.x.negate(), uv0.x.sub(1.0)), max(uv0.y.negate(), uv0.y.sub(1.0)));
        const uv = clamp(uv0, vec2(0.012), vec2(0.988));
        const s = texSampleLod(seaReflUniforms.tex, uv, 0.0);
        // Sky (no distance recorded), cloud and rain (the cloud pass records a distance too, usually 500 m to several km), and anything far away. Only a near
        // solid thing (under 250 m: the aircraft itself, a ship alongside) is refused, because seen from the sea the ray would not pass through it.
        If(s.a.lessThan(0.5).or(s.a.greaterThan(250.0)), () => {
          const bx = float(1.25).div(seaReflUniforms.res.x);
          const by = float(1.25).div(seaReflUniforms.res.y);
          const blur = smoothColour(uv.add(vec2(bx, by)))
            .add(smoothColour(uv.sub(vec2(bx, by))))
            .mul(0.5)
            .toVar();
          // Stars are points of a few texels, much brighter than the night sky round them, and smeared over a wave's height each one stood on the far sea as a
          // pale column. So bare sky (no distance recorded) may not be brighter than the starless night sky in that direction (`starlessCap`).
          If(s.a.lessThan(0.5), () => {
            blur.assign(min(blur, starlessCap(rl.y)));
          });
          const sky = blur.toVar();
          if (waves) {
            // Far water is seen almost edge-on, and what shows of it is the sides of waves that lean towards the camera: each patch mirrors a tall, narrow
            // strip of sky, from the horizon to some 20 degrees up. Read at one height only, every wisp of cloud there became a full-height vertical band.
            const graze = float(1.0).sub(smoothstep(0.05, 0.30, r.y)).toVar();
            If(graze.greaterThan(0.01), () => {
              const strip = waveStrip(rl, blur, float(WAVE_STRIP_BASE));
              sky.assign(mix(sky, strip, graze));
            });
          }
          out.assign(vec4(sky, float(1.0).sub(smoothstep(0.0, 0.55, over))));
          why.assign(over.greaterThan(0.55).select(float(2.0), float(0.0)));
        }).Else(() => {
          why.assign(3.0);
        });
      }).Else(() => {
        why.assign(1.0);
      });
    });
    // The sun itself and very bright glare are left to the sea's own sun glitter.
    out.assign(vec4(min(out.rgb, vec3(3.0)), out.a));
    If(seaReflUniforms.debug.greaterThan(0.5), () => {
      // Red: found something by stepping. Green: read the sky in the old picture. Magenta: that direction is behind the camera. Yellow: far off the picture's edge.
      // Cyan: something nearer stands there in the old picture. Blue: nothing else applied.
      out.assign(vec4(0.0, 0.0, 1.0, 1.0));
      If(why.equal(1.0), () => {
        out.assign(vec4(1.0, 0.0, 1.0, 1.0));
      });
      If(why.equal(2.0), () => {
        out.assign(vec4(1.0, 1.0, 0.0, 1.0));
      });
      If(why.equal(3.0), () => {
        out.assign(vec4(0.0, 1.0, 1.0, 1.0));
      });
      If(hit.lessThan(0.5).and(why.equal(0.0)).and(out.a.greaterThan(0.001)), () => {
        out.assign(vec4(0.0, 1.0, 0.0, 1.0));
      });
      If(hit.greaterThan(0.5), () => {
        out.assign(vec4(1.0, 0.0, 0.0, 1.0));
      });
    });
  });
  return out;
});

/** The sea's lookup: long reach, coarse start (the sea has no small things standing on it). */
export const seaReflectionNode = makeReflectionNode(STEPS, FIRST_STEP_M, GROWTH, 0, 0, true);
/** Wet ground's lookup (Build G3): the same march from a finer first stride (1.2 m) so aircraft, lights and buildings close to the wet surface are found; 20 strides reach about 4 km, further things read as sky. */
export const groundReflectionNode = makeReflectionNode(GROUND_STEPS, GROUND_FIRST_STEP_M, GROUND_GROWTH, GROUND_RISE_M, GROUND_RISE_SLOPE);

export class SeaReflection {
  private target: RenderTarget | null = null;
  private valid = false;
  private enabled = true;
  private readonly captured = new Vector3();
  private readonly rot = new Matrix4();
  private readonly size = new Vector2(2, 2);
  private readonly tColour = texture(DUMMY);
  private readonly tDepth = texture(DUMMY);
  private readonly uProjInv = uniform(new Matrix4());
  private readonly material: NodeMaterial;

  /** Draws a full-screen pass with `material` into `target`. */
  constructor(private readonly draw: (material: NodeMaterial, target: RenderTarget | null) => void) {
    this.material = this.makeCapture();
  }

  get isOn(): boolean {
    return this.enabled && this.valid;
  }

  /** For the check tools: show what each water pixel found instead of the reflection. */
  setDebug(on: boolean): void {
    seaReflUniforms.debug.value = on ? 1 : 0;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      this.valid = false;
      seaReflUniforms.on.value = 0;
    }
  }

  /** Match the size of the main picture: the copy is half as wide and half as tall. */
  resize(w: number, h: number): void {
    retireTarget(this.target);
    const cw = Math.max(Math.round(w / 2), 16);
    const ch = Math.max(Math.round(h / 2), 16);
    this.size.set(cw, ch);
    this.target = new RenderTarget(cw, ch, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false });
    this.target.texture.minFilter = NearestFilter;
    this.target.texture.magFilter = NearestFilter;
    seaReflUniforms.res.value.set(cw, ch);
    this.valid = false;
    seaReflUniforms.on.value = 0;
  }

  /** Call before the world is drawn: tells the sea shader how far the camera has moved since the copy was made. */
  beginFrame(camera: PerspectiveCamera): void {
    if (!this.enabled || !this.valid || !this.target) {
      seaReflUniforms.on.value = 0;
      return;
    }
    const delta = seaReflUniforms.delta.value as Vector3;
    camera.getWorldPosition(delta).sub(this.captured);
    if (delta.lengthSq() > CUT_M * CUT_M) {
      this.valid = false;
      seaReflUniforms.on.value = 0;
      return;
    }
    seaReflUniforms.tex.value = this.target.texture;
    seaReflUniforms.on.value = 1;
  }

  /** Call straight after the world has been drawn (and anti-aliased) into the scene target: keeps a copy for the next frame. */
  capture(camera: PerspectiveCamera, scene: Texture, depth: Texture | null): void {
    if (!this.enabled || !this.target || !depth) return;
    camera.getWorldPosition(this.captured);
    this.rot.extractRotation(camera.matrixWorld);
    (seaReflUniforms.proj.value as Matrix4).copy(camera.projectionMatrix);
    (seaReflUniforms.rot.value as Matrix4).copy(this.rot);
    (seaReflUniforms.rotT.value as Matrix4).copy(this.rot).transpose();
    this.uProjInv.value.copy(camera.projectionMatrixInverse);
    this.tColour.value = scene;
    this.tDepth.value = depth;
    this.draw(this.material, this.target);
    this.valid = true;
  }

  /** For the check tools: what the old picture holds. Counts of pixels with no distance (sky), a distance under 9 km, over 9 km, and not-a-number, plus the distances down the middle column. */
  async debugStats(read: (rt: RenderTarget, w: number, h: number) => Promise<ArrayBufferView>): Promise<unknown> {
    if (!this.target) return null;
    const w = this.target.width;
    const h = this.target.height;
    const d = (await read(this.target, w, h)) as Uint16Array | Float32Array;
    const val = (i: number): number => (d instanceof Uint16Array ? halfToFloat(d[i] ?? 0) : (d[i] ?? 0));
    let zero = 0, mid = 0, far = 0, nan = 0;
    const column: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = val((y * w + x) * 4 + 3);
        if (Number.isNaN(a)) nan++;
        else if (a < 0.5) zero++;
        else if (a <= 9000) mid++;
        else far++;
        if (x === Math.floor(w * 0.75) && y % Math.floor(h / 18) === 0) column.push(Math.round(a));
      }
    }
    return { w, h, zero, mid, far, nan, columnAt75pct: column };
  }

  /** Forget the copy (after a cut). */
  reset(): void {
    this.valid = false;
    seaReflUniforms.on.value = 0;
  }

  private makeCapture(): NodeMaterial {
    const frag = Fn(() => {
      const uv = viewportUV.toVar();
      const depth = this.tDepth.sample(uv).r.toVar();
      // The land and sky behind the cockpit are masked out before the world is drawn, so they are black here, and the sea beside a windscreen arch would
      // mirror that black as a dark strip. Put the nearest real picture to the left or right there instead. (Two pixels of margin: the edge is anti-aliased.)
      const margin = float(2.0).div(seaReflUniforms.res.x).toVar();
      const isMask = (u: TslVal): TslVal => this.tDepth.sample(u).r.lessThan(MASK_DEPTH);
      const found = float(1.0).toVar();
      If(depth.lessThan(MASK_DEPTH).or(isMask(uv.add(vec2(margin, 0.0)))).or(isMask(uv.sub(vec2(margin, 0.0)))), () => {
        found.assign(0.0);
        const from = uv.toVar();
        for (const step of MASK_FILL_STEPS) {
          for (const side of [step, -step]) {
            If(found.lessThan(0.5), () => {
              const at = from.add(vec2(side, 0.0)).toVar();
              const beyond = at.add(vec2(margin.mul(Math.sign(side) * 2), 0.0)).toVar();
              If(beyond.x.greaterThan(0.0).and(beyond.x.lessThan(1.0)).and(isMask(at).not()).and(isMask(beyond).not()), () => {
                uv.assign(beyond);
                found.assign(1.0);
              });
            });
          }
        }
        depth.assign(this.tDepth.sample(uv).r);
      });
      const col = texSampleLod(this.tColour, uv, 0.0).rgb;
      const posV = getViewPosition(uv, depth, this.uProjInv);
      // Distance in front of the camera (metres); 0 means sky, the far sea sheet or nothing drawn.
      const dist = depth.greaterThan(0.99999).select(float(0.0), posV.z.negate());
      return vec4(clamp(col, vec3(0.0), vec3(16.0)), dist);
    });
    const mat = new NodeMaterial();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.fog = false;
    mat.toneMapped = false;
    mat.blending = NoBlending;
    mat.fragmentNode = frag();
    return mat;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
    this.material.dispose();
  }
}


/** Half-precision float to number. */
function halfToFloat(h: number): number {
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  const sign = h & 0x8000 ? -1 : 1;
  if (e === 0) return sign * 5.960464477539063e-8 * f;
  if (e === 31) return f ? Number.NaN : sign * Number.POSITIVE_INFINITY;
  return sign * 2 ** (e - 15) * (1 + f / 1024);
}
