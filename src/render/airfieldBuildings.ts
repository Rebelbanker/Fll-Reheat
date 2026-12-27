import { BufferAttribute, BufferGeometry, Color, DataTexture, Group, LinearFilter, Mesh, RGBAFormat, UnsignedByteType } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { abs, attribute, clamp, dFdx, dFdy, float, floor, fract, fwidth, max, min, mix, normalWorldGeometry, positionWorld, sin, smoothstep, step, texture, uniform, varying, vec2, vec3 } from 'three/tsl';
import { bearingVector, buildingRing, type AirfieldBuilding, type AirfieldLayout } from '../world/airfieldLayout';
import { shareGroundLight } from './airfieldGround';
import { SKY_LIGHT } from './sky';
import { getEnvTexture } from './textureLoader';
import { climateTslUniforms } from './tsl/climateNodes';
import { gnoise2Node, hash21Node, texSampleGrad, type TslVal } from './tsl/noiseNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

// The hangars, shelters, towers and terminals of an airfield, from its layout: one mesh per airfield, shaped here and detailed in the shader
// (ribbed iron, sliding doors, windows that light up after dark, snow on the roofs).

/** What covers a face. The shader reads the place on the face in metres. */
const FACE = { plain: 0, ribbed: 1, doors: 2, windows: 3, roof: 4, glass: 5, dark: 6 } as const;

type P3 = readonly [number, number, number];

const night = uniform(0);
let material: MeshStandardNodeMaterial | null = null;

/** Call every frame while an airfield shows. */
export function updateAirfieldBuildings(): void {
  night.value = Math.max(0, Math.min(1, (0.78 - SKY_LIGHT.day) / 0.6));
}

function makeMaterial(): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ roughness: 0.8, metalness: 0.05 });
  const archColorTex = getEnvTexture('arch-atlas-color');
  const archDetailTex = getEnvTexture('arch-atlas-detail');
  const fallbackColor = new DataTexture(new Uint8Array([199, 199, 199, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  fallbackColor.minFilter = LinearFilter;
  fallbackColor.magFilter = LinearFilter;
  fallbackColor.needsUpdate = true;
  const fallbackDet = new DataTexture(new Uint8Array([128, 128, 200, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  fallbackDet.minFilter = LinearFilter;
  fallbackDet.magFilter = LinearFilter;
  fallbackDet.needsUpdate = true;
  const archColNode = texture(archColorTex ?? fallbackColor);
  const archDetNode = texture(archDetailTex ?? fallbackDet);
  const hasArch = archColorTex && archDetailTex ? 1.0 : 0.0;

  const paint = varying(attribute('aPaint', 'vec3')) as unknown as TslVal;
  const face = varying(attribute('aFace', 'vec4')) as unknown as TslVal; // metres along the face, metres up, what covers it, width of one door
  const u = face.x;
  const v = face.y;
  const is = (k: number): TslVal => float(1.0).sub(step(0.5, abs(face.z.sub(k))));
  const p = positionWorld;
  const grime = gnoise2Node(vec2(u.div(3.7).add(p.x.div(41.0)), v.div(6.0)) as unknown as TslVal);
  const streak = gnoise2Node(vec2(u.div(0.8), v.div(14.0)) as unknown as TslVal);
  // Height-driven foundation ground-splash damp/mud trim (0..1.6 m) + eave drip weathering
  const groundSplash = float(1.0).sub(smoothstep(0.0, 1.6, v.add(grime.sub(0.5).mul(0.55)))).mul(float(1.0).sub(is(FACE.roof)));
  const splashShade = float(1.0).sub(groundSplash.mul(0.30));

  const archBaseUv = vec2(u.add(p.x.mul(0.13)), v).div(6.0);
  const archDx = dFdx(archBaseUv).mul(0.46);
  const archDy = dFdy(archBaseUv).mul(0.46);
  const sampleArch = (texNode: ReturnType<typeof texture>, qx: number, qy: number): TslVal => {
    const qUv = vec2(qx * 0.5 + 0.02, qy * 0.5 + 0.02).add(fract(archBaseUv).mul(0.46));
    return texSampleGrad(texNode, qUv, archDx, archDy);
  };
  const archRibCol = sampleArch(archColNode, 0, 0).rgb;
  const archConcCol = sampleArch(archColNode, 1, 0).rgb;
  const archRoofCol = sampleArch(archColNode, 1, 1).rgb;
  const archRibDet = sampleArch(archDetNode, 0, 0);
  const archConcDet = sampleArch(archDetNode, 1, 0);
  const archRoofDet = sampleArch(archDetNode, 1, 1);

  const line = (d: TslVal, half: number, pix: TslVal): TslVal => clamp(float(half).sub(abs(d)).div(max(pix, 0.001)).add(0.5), 0.0, 1.0).mul(min(float(1.0), float(half * 2).div(max(pix, 0.001))));
  const pu = fwidth(u);
  const pv = fwidth(v);

  // Ribs a third of a metre apart: seen close up, gone when they are finer than the picture.
  const rib = sin(u.mul(2 * Math.PI / 0.33)).mul(0.5).add(0.5);
  const ribShade = mix(float(1.0), mix(0.80, 1.06, rib), float(1.0).sub(smoothstep(0.06, 0.16, pu)));
  const ironAtlas = mix(vec3(1.0), clamp(archRibCol.div(vec3(0.579, 0.606, 0.614)), vec3(0.55), vec3(1.38)).mul(mix(0.82, 1.08, archRibDet.a)), hasArch);
  const iron = paint.mul(ironAtlas).mul(ribShade).mul(mix(0.80, 1.05, grime)).mul(mix(0.88, 1.04, streak)).mul(splashShade);
  // Doors in leaves of about 6 m, a small window row high up in each, a gap of shadow between them.
  const leafM = max(face.w, 1.0);
  const leaf = u.div(leafM);
  const leafTone = hash21Node(vec2(floor(leaf), float(3.0)) as unknown as TslVal);
  const seam = line(fract(leaf.add(0.5)).sub(0.5).mul(leafM), 0.09, pu);
  const pane = step(abs(fract(leaf).sub(0.5)), 0.3).mul(step(4.2, v)).mul(step(v, 5.3));
  const doorCol = paint.mul(ironAtlas).mul(mix(0.82, 1.02, leafTone)).mul(ribShade).mul(mix(0.85, 1.05, grime)).mul(splashShade).mul(float(1.0).sub(seam.mul(0.75))).mul(float(1.0).sub(line(v.sub(0.1), 0.14, pv).mul(0.6)));
  // Office windows in bands, one to a storey.
  const cell = vec2(u.div(2.4), v.sub(0.9).div(3.0)) as unknown as TslVal;
  const f = fract(cell);
  const window = step(abs(f.x.sub(0.5)), 0.36).mul(step(abs(f.y.sub(0.42)), 0.24)).mul(step(0.0, cell.y));
  const lot = hash21Node(floor(cell).add(vec2(p.x.div(400.0).floor(), 7.0)) as unknown as TslVal);
  const glassCol = mix(vec3(0.02, 0.028, 0.036), vec3(0.06, 0.08, 0.1), lot);
  const concAtlas = mix(vec3(1.0), clamp(archConcCol.div(vec3(0.558, 0.554, 0.507)), vec3(0.55), vec3(1.38)).mul(mix(0.80, 1.08, archConcDet.a)), hasArch);
  const wallCol = paint.mul(concAtlas).mul(mix(0.80, 1.05, grime)).mul(mix(0.90, 1.03, streak)).mul(splashShade);
  const roofAtlas = mix(vec3(1.0), clamp(archRoofCol.div(vec3(0.515, 0.540, 0.543)), vec3(0.55), vec3(1.38)).mul(mix(0.82, 1.08, archRoofDet.a)), hasArch);
  const roofCol = paint.mul(roofAtlas).mul(mix(0.76, 1.06, gnoise2Node(vec2(u.div(5.0), v.div(5.0)) as unknown as TslVal))).mul(float(1.0).sub(line(fract(u.div(6.0)).sub(0.5).mul(6.0), 0.06, pu).mul(0.35)));

  const glazed = window.mul(is(FACE.windows)).add(is(FACE.glass)).add(pane.mul(is(FACE.doors)));
  const bare = wallCol.mul(is(FACE.plain).add(is(FACE.windows))).add(iron.mul(is(FACE.ribbed))).add(doorCol.mul(is(FACE.doors))).add(roofCol.mul(is(FACE.roof)))
    .add(vec3(0.012, 0.013, 0.015).mul(is(FACE.dark)));
  const up = normalWorldGeometry.y;
  const drift = gnoise2Node(p.xz.div(5.3)).mul(0.7).add(gnoise2Node(p.xz.div(1.4)).mul(0.3));
  // Wind strips a rounded or steep roof; flat ones keep their snow.
  const snow = smoothstep(0.30, 0.46, clamp(climateTslUniforms.roofSnow, 0.0, 1.0).mul(smoothstep(0.55, 0.995, up)).mul(mix(0.35, 1.0, drift))).mul(is(FACE.roof));
  const wet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
  const col = mix(bare, glassCol, glazed).mul(mix(1.0, 0.78, wet.mul(0.7)));
  mat.colorNode = mix(col, mix(vec3(0.74, 0.81, 0.90), vec3(0.90, 0.93, 0.97), drift), snow);
  const atlasRough = mix(archConcDet.b, mix(archRibDet.b, archRoofDet.b, is(FACE.roof)), max(is(FACE.ribbed).add(is(FACE.doors)), is(FACE.roof)));
  const baseRough = mix(mix(float(0.86), float(0.55), is(FACE.ribbed).add(is(FACE.doors))), atlasRough, hasArch);
  mat.roughnessNode = mix(mix(baseRough, float(0.14), glazed), float(0.6), snow);
  mat.metalnessNode = mix(float(0.03), float(0.25), is(FACE.ribbed).mul(float(1.0).sub(snow)));
  const lamp = step(0.45, lot).mul(window).mul(is(FACE.windows)).add(is(FACE.glass).mul(0.25)).add(pane.mul(is(FACE.doors)).mul(step(0.5, leafTone)).mul(0.7));
  mat.emissiveNode = vec3(1.15, 0.84, 0.46).mul(lamp).mul(night).mul(1.1);
  shareGroundLight(mat);
  return mat;
}

/** Builds in a building's own axes: x along `u`, z along `v` (both level), y up. */
class Builder {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly paint: number[] = [];
  readonly face: number[] = [];
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private u: [number, number] = [1, 0];
  private c = new Color();

  frame(x: number, y: number, ground: number, bearing: number): void {
    this.ox = x;
    this.oy = y;
    this.oz = ground;
    this.u = bearingVector(bearing);
  }

  /** `a` to `d` run anticlockwise seen from outside; the face coordinates start at `a`, or are given. */
  quad(a: P3, b: P3, c: P3, d: P3, colour: string, what: number, door = 0, uv?: readonly number[], smooth?: readonly P3[]): void {
    const w = (p: P3): P3 => [this.ox + this.u[0] * p[0] + this.u[1] * p[2], this.oz + p[1], -(this.oy + this.u[1] * p[0] - this.u[0] * p[2])];
    const q = [w(a), w(b), w(c), w(d)];
    const sub = (m: P3, n: P3): [number, number, number] => [m[0] - n[0], m[1] - n[1], m[2] - n[2]];
    const e = sub(q[1]!, q[0]!);
    const g = sub(q[2]!, q[0]!);
    const h = sub(q[3]!, q[0]!);
    const cross = (m: P3, n: P3): [number, number, number] => [m[1] * n[2] - m[2] * n[1], m[2] * n[0] - m[0] * n[2], m[0] * n[1] - m[1] * n[0]];
    let n = cross(e, g);
    if (Math.hypot(...n) < 1e-6) n = cross(g, h);
    const l = Math.hypot(...n) || 1;
    const el = Math.hypot(...e) || 1;
    const hl = Math.hypot(...h) || 1;
    const st = uv ?? [0, 0, el, 0, el, hl, 0, hl];
    this.c.set(colour);
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(...q[i]!);
      const s = smooth?.[i];
      if (s) {
        const o = w([0, 0, 0]);
        this.nor.push(...sub(w(s), o));
      } else this.nor.push(n[0] / l, n[1] / l, n[2] / l);
      this.paint.push(this.c.r, this.c.g, this.c.b);
      this.face.push(st[i * 2]!, st[i * 2 + 1]!, what, door);
    }
  }

  /** Walls and a flat top. */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, wall: string, top: string, side: number = FACE.plain, lid: number = FACE.roof): void {
    const lift = (w: number): number[] => [0, y0, w, y0, w, y1, 0, y1];
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], wall, side, 0, lift(x1 - x0));
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], wall, side, 0, lift(x1 - x0));
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], wall, side, 0, lift(z1 - z0));
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], wall, side, 0, lift(z1 - z0));
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], top, lid);
  }

  /** A round wall from radius `r0` at `y0` to `r1` at `y1`, with a lid. */
  drum(x: number, z: number, r0: number, r1: number, y0: number, y1: number, colour: string, what: number = FACE.plain, lid: string | null = null, sides = 20): void {
    for (let i = 0; i < sides; i++) {
      const at = (k: number, r: number, y: number): P3 => [x + Math.cos((k / sides) * 2 * Math.PI) * r, y, z - Math.sin((k / sides) * 2 * Math.PI) * r];
      const n = (k: number): P3 => [Math.cos((k / sides) * 2 * Math.PI), 0, -Math.sin((k / sides) * 2 * Math.PI)];
      const s = (2 * Math.PI * Math.max(r0, r1)) / sides;
      this.quad(at(i, r0, y0), at(i + 1, r0, y0), at(i + 1, r1, y1), at(i, r1, y1), colour, what, 0, [i * s, y0, (i + 1) * s, y0, (i + 1) * s, y1, i * s, y1], [n(i), n(i + 1), n(i + 1), n(i)]);
      if (lid) this.quad([x, y1, z], at(i, r1, y1), at(i + 1, r1, y1), [x, y1, z], lid, FACE.roof);
    }
  }

  ball(y: number, r: number, colours: readonly string[], from = -0.6): void {
    const rows = 10;
    const sides = 20;
    for (let j = 0; j < rows; j++) {
      const lat = (k: number): number => from + ((Math.PI / 2 - from) * k) / rows;
      for (let i = 0; i < sides; i++) {
        const n = (k: number, m: number): P3 => {
          const a = (k / sides) * 2 * Math.PI;
          const b = lat(m);
          return [Math.cos(a) * Math.cos(b), Math.sin(b), -Math.sin(a) * Math.cos(b)];
        };
        const at = (k: number, m: number): P3 => {
          const q = n(k, m);
          return [q[0] * r, y + q[1] * r, q[2] * r];
        };
        const c = colours[((i >> 2) + (j >> 1)) % colours.length]!;
        this.quad(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1), c, FACE.plain, 0, undefined, [n(i, j), n(i + 1, j), n(i + 1, j + 1), n(i, j + 1)]);
      }
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('aPaint', new BufferAttribute(new Float32Array(this.paint), 3));
    g.setAttribute('aFace', new BufferAttribute(new Float32Array(this.face), 4));
    g.computeBoundingSphere();
    return g;
  }
}

const FOOT_M = 1.2;

/** A hall with its ridge along x and the doors at +x: `long` deep, `wide` across, centred `z` to the side. */
function hall(b: Builder, long: number, wide: number, h: number, z: number, wall: string, roof: string, doors: boolean): void {
  const x0 = -long / 2;
  const x1 = long / 2;
  const z0 = z - wide / 2;
  const z1 = z + wide / 2;
  const rise = Math.min(wide * 0.09, h * 0.3);
  const e = h - rise;
  const side = (w: number): number[] => [0, -FOOT_M, w, -FOOT_M, w, e, 0, e];
  b.quad([x0, -FOOT_M, z1], [x1, -FOOT_M, z1], [x1, e, z1], [x0, e, z1], wall, FACE.ribbed, 0, side(long));
  b.quad([x1, -FOOT_M, z0], [x0, -FOOT_M, z0], [x0, e, z0], [x1, e, z0], wall, FACE.ribbed, 0, side(long));
  b.quad([x1, -FOOT_M, z1], [x1, -FOOT_M, z0], [x1, e, z0], [x1, e, z1], wall, FACE.ribbed, 0, side(wide));
  b.quad([x0, -FOOT_M, z0], [x0, -FOOT_M, z1], [x0, e, z1], [x0, e, z0], wall, FACE.ribbed, 0, side(wide));
  b.quad([x1, e, z1], [x1, e, z0], [x1, h, z], [x1, h, z], wall, FACE.ribbed, 0, [0, e, wide, e, wide / 2, h, wide / 2, h]);
  b.quad([x0, e, z0], [x0, e, z1], [x0, h, z], [x0, h, z], wall, FACE.ribbed, 0, [0, e, wide, e, wide / 2, h, wide / 2, h]);
  const o = 0.5;
  const drop = (o * rise) / (wide / 2);
  b.quad([x0 - o, e - drop, z1 + o], [x1 + o, e - drop, z1 + o], [x1 + o, h, z], [x0 - o, h, z], roof, FACE.roof);
  b.quad([x1 + o, e - drop, z0 - o], [x0 - o, e - drop, z0 - o], [x0 - o, h, z], [x1 + o, h, z], roof, FACE.roof);
  if (doors) door(b, x1, z, wide * 0.84, Math.min(e * 0.88, 19), wall);
}

/** Sliding doors standing a little proud of a wall at x, under their rail. */
function door(b: Builder, x: number, z: number, wide: number, high: number, colour: string): void {
  const leaves = Math.max(2, Math.round(wide / 6));
  const f = x + 0.35;
  b.quad([f, -FOOT_M, z + wide / 2], [f, -FOOT_M, z - wide / 2], [f, high, z - wide / 2], [f, high, z + wide / 2], colour, FACE.doors, wide / leaves, [0, -FOOT_M, wide, -FOOT_M, wide, high, 0, high]);
  b.box(x, x + 0.7, high, high + 0.7, z - wide / 2 - 1.5, z + wide / 2 + 1.5, '#565b5e', '#565b5e', FACE.plain, FACE.plain);
}

/** A round roof down to the ground (or to low walls), along x, open end at +x. */
function vault(b: Builder, long: number, wide: number, h: number, wall: number, colour: string, end: string, what: number): void {
  const n = 18;
  const half = wide / 2;
  const x0 = -long / 2;
  const x1 = long / 2;
  const at = (k: number): [number, number] => [Math.cos((k / n) * Math.PI) * half, wall + Math.sin((k / n) * Math.PI) * (h - wall)];
  const nor = (k: number): P3 => {
    const y = Math.sin((k / n) * Math.PI) / (h - wall);
    const z = Math.cos((k / n) * Math.PI) / half;
    const l = Math.hypot(y, z);
    return [0, y / l, z / l];
  };
  const arc = (Math.PI * (half + h)) / 2 / n;
  for (let k = 0; k < n; k++) {
    const [za, ya] = at(k);
    const [zb, yb] = at(k + 1);
    b.quad([x0, ya, za], [x1, ya, za], [x1, yb, zb], [x0, yb, zb], colour, what, 0, [0, k * arc, long, k * arc, long, (k + 1) * arc, 0, (k + 1) * arc], [nor(k), nor(k), nor(k + 1), nor(k + 1)]);
    b.quad([x1, wall, 0], [x1, yb, zb], [x1, ya, za], [x1, wall, 0], end, FACE.ribbed, 0, [half, wall, half - zb, yb, half - za, ya, half, wall]);
    b.quad([x0, wall, 0], [x0, ya, za], [x0, yb, zb], [x0, wall, 0], end, FACE.ribbed, 0, [half, wall, half - za, ya, half - zb, yb, half, wall]);
  }
  b.box(x0, x1, -FOOT_M, wall, -half, half, end, end, FACE.ribbed, FACE.plain);
}

/** The nearest height that holds whole rows of windows, which are 3 m apart. */
const storeys = (h: number): number => Math.max(1, Math.round(h / 3)) * 3;

function raise(b: Builder, k: AirfieldBuilding, ground: number): void {
  const alongDoors = k.doors === undefined || Math.abs(Math.cos(((k.doors - k.brg) * Math.PI) / 180)) > 0.7;
  const face = k.doors ?? k.brg;
  // The deep side runs toward the doors.
  const deep = alongDoors ? k.len : k.wid;
  const across = alongDoors ? k.wid : k.len;
  b.frame(k.x, k.y, ground, face);
  switch (k.kind) {
    case 'hangar': {
      const bays = k.bays ?? 1;
      for (let i = 0; i < bays; i++) hall(b, deep, across / bays - (bays > 1 ? 0.6 : 0), k.h, (i + 0.5 - bays / 2) * (across / bays), i % 2 ? k.roof : k.wall, i % 2 ? k.wall : k.roof, k.doors !== undefined);
      if (bays === 1 && across > 40) {
        // The long low workshops built against a big hangar.
        const z = across / 2;
        for (const s of [-1, 1]) b.box(-deep * 0.42, deep * 0.3, -FOOT_M, 5.2, s > 0 ? z : -z - 5, s > 0 ? z + 5 : -z, k.wall, k.roof, FACE.windows);
      }
      break;
    }
    case 'arch':
      vault(b, deep, across, k.h, k.h * 0.22, k.roof, k.wall, FACE.roof);
      door(b, deep / 2, 0, across * 0.7, k.h * 0.62, k.wall);
      break;
    case 'shelter': {
      // A steel vault under half a metre of concrete, its thick front frame standing out, the doors run back to both sides.
      vault(b, deep, across, k.h, 0.4, k.roof, k.wall, FACE.plain);
      const x = deep / 2;
      b.quad([x + 0.06, -0.3, 8.2], [x + 0.06, -0.3, -8.2], [x + 0.06, 5.2, -6.4], [x + 0.06, 5.2, 6.4], '#0d0e10', FACE.dark);
      for (const s of [-1, 1]) b.box(x + 0.4, x + 1.5, -0.4, 5.9, s > 0 ? 6.9 : -13.6, s > 0 ? 13.6 : -6.9, '#6d726b', '#6d726b', FACE.ribbed, FACE.plain);
      b.box(x, x + 1.9, 5.4, 6.7, -9.5, 9.5, k.wall, k.wall, FACE.plain, FACE.plain);
      // The blast vent at the back.
      b.box(-x - 5.5, -x, -FOOT_M, 3.4, -4, 4, k.wall, k.wall, FACE.plain, FACE.plain);
      break;
    }
    case 'terminal': {
      const x = k.len / 2;
      const z = k.wid / 2;
      b.frame(k.x, k.y, ground, k.brg);
      const e = storeys(k.h * 0.68);
      const ridge = e + k.h * 0.32;
      const uv = (w: number): number[] => [0, 0, w, 0, w, e, 0, e];
      b.quad([-x, 0, z], [x, 0, z], [x, e, z], [-x, e, z], k.wall, FACE.windows, 0, uv(k.len));
      b.quad([x, 0, -z], [-x, 0, -z], [-x, e, -z], [x, e, -z], k.wall, FACE.windows, 0, uv(k.len));
      b.quad([x, 0, z], [x, 0, -z], [x, e, -z], [x, e, z], k.wall, FACE.plain, 0, uv(k.wid));
      b.quad([-x, 0, -z], [-x, 0, z], [-x, e, z], [-x, e, -z], k.wall, FACE.plain, 0, uv(k.wid));
      b.box(-x, x, -FOOT_M, 0, -z, z, '#77756e', '#77756e', FACE.plain, FACE.plain);
      b.quad([x, e, z], [x, e, -z], [x, ridge, 0], [x, ridge, 0], k.wall, FACE.plain);
      b.quad([-x, e, -z], [-x, e, z], [-x, ridge, 0], [-x, ridge, 0], k.wall, FACE.plain);
      b.quad([-x - 0.5, e - 0.2, z + 0.7], [x + 0.5, e - 0.2, z + 0.7], [x + 0.5, ridge, 0], [-x - 0.5, ridge, 0], k.roof, FACE.roof);
      b.quad([x + 0.5, e - 0.2, -z - 0.7], [-x - 0.5, e - 0.2, -z - 0.7], [-x - 0.5, ridge, 0], [x + 0.5, ridge, 0], k.roof, FACE.roof);
      break;
    }
    case 'tower': {
      const x = k.len / 2;
      const z = k.wid / 2;
      b.box(-x, x, -FOOT_M, 6.5, -z, z, k.wall, k.roof, FACE.windows);
      b.box(-4, 4, 6.5, k.h - 5, -4, 4, k.wall, k.roof, FACE.plain);
      b.drum(0, 0, 6.2, 6.2, k.h - 5.6, k.h - 4.6, k.wall, FACE.plain, k.roof, 8);
      b.drum(0, 0, 4.9, 6.0, k.h - 4.6, k.h - 1.2, '#1c2a33', FACE.glass, null, 8);
      b.drum(0, 0, 6.5, 6.5, k.h - 1.2, k.h - 0.5, '#4d5357', FACE.plain, k.roof, 8);
      break;
    }
    case 'watertower': {
      const r = k.len / 2;
      const y = k.h - r * 0.9;
      for (let i = 0; i < 6; i++) b.drum(Math.cos((i * Math.PI) / 3) * r * 0.72, Math.sin((i * Math.PI) / 3) * r * 0.72, 0.4, 0.4, -FOOT_M, y - r * 0.2, '#c9c6bd', FACE.plain, null, 6);
      b.drum(0, 0, 0.9, 0.9, -FOOT_M, y - r * 0.4, '#c9c6bd', FACE.plain, null, 8);
      b.ball(y, r, [k.wall, k.roof], -1.2);
      break;
    }
    case 'radome': {
      const r = k.len / 2;
      const y = Math.max(k.h - r, r * 0.6);
      b.drum(0, 0, r * 0.82, r * 0.82, -FOOT_M, y - r * 0.5, '#8d908c', FACE.windows, null, 16);
      b.ball(y, r, [k.wall]);
      break;
    }
    case 'tank':
      b.drum(0, 0, k.len / 2, k.len / 2, -FOOT_M, k.h, k.wall, FACE.plain, k.roof, 24);
      break;
    case 'shell': {
      // A building going up: floors and columns, no walls yet, a hut and stacks beside it.
      const x = k.len / 2;
      const z = k.wid / 2;
      b.frame(k.x, k.y, ground, k.brg);
      const floors = 3;
      for (let f = 0; f <= floors; f++) {
        const y = (k.h * f) / floors;
        const cut = f === floors ? 0.55 : 1;
        b.box(-x, -x + 2 * x * cut, y - (f ? 0.5 : FOOT_M), y, -z, z, k.wall, k.roof, FACE.plain, FACE.plain);
        if (f === floors) break;
        for (let i = 0; i <= 8; i++) for (const s of [-1, 0, 1]) b.box(-x + 0.4 + ((2 * x - 1.4) * i) / 8, -x + 1 + ((2 * x - 1.4) * i) / 8, y, y + k.h / floors - 0.5, s * (z - 0.6) - 0.3, s * (z - 0.6) + 0.3, k.wall, k.wall, FACE.plain, FACE.plain);
      }
      b.box(x + 8, x + 20, -FOOT_M, 2.8, -4, 0, '#a85a35', '#8f918e');
      b.box(x + 8, x + 20, -FOOT_M, 2.8, 4, 8, '#3f6485', '#8f918e');
      break;
    }
    default: {
      b.frame(k.x, k.y, ground, k.brg);
      const x = k.len / 2;
      const z = k.wid / 2;
      const top = storeys(k.h);
      b.box(-x, x, -FOOT_M, top, -z, z, k.wall, k.roof, FACE.windows);
      if (k.len > 25) b.box(-x * 0.5, -x * 0.2, top, top + 1.6, -z * 0.4, z * 0.3, '#8b8e8c', '#7d807e');
    }
  }
}

/** All the buildings of a layout, standing on the ground `groundAt` gives. */
export function buildAirfieldBuildings(layout: AirfieldLayout, groundAt: (x: number, y: number) => number): Group {
  const group = new Group();
  if (layout.buildings.length === 0) return group;
  const b = new Builder();
  for (const k of layout.buildings) {
    // Hangar floors are level with the ramp before their doors; everything else stands on its middle.
    const r = buildingRing(k);
    let ground = groundAt(k.x, k.y);
    if (k.doors !== undefined) {
      const [ux, uy] = bearingVector(k.doors);
      const half = (Math.abs(Math.cos(((k.doors - k.brg) * Math.PI) / 180)) > 0.7 ? k.len : k.wid) / 2 + 4;
      ground = groundAt(k.x + ux * half, k.y + uy * half);
    } else {
      for (let i = 0; i < r.length; i += 2) ground = Math.max(ground, Math.min(groundAt(r[i]!, r[i + 1]!), ground + 0.8));
    }
    raise(b, k, ground + 0.15);
  }
  const mesh = new Mesh(b.geometry(), (material ??= makeMaterial()));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'airfield-buildings';
  group.add(mesh);
  return group;
}
