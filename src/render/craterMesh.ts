import { BufferAttribute, BufferGeometry, Mesh, MeshLambertMaterial, Quaternion, Vector3 } from 'three';
import { offsetUnits } from './depthDir';

// Bomb craters and burnt ground (ADR-078), drawn alike in the flight that makes them and in the flights after it.

export const UP = new Vector3(0, 1, 0);
export const SCORCH = new MeshLambertMaterial({ vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: offsetUnits(-2) });

/** Something repeatable in 0..1 for the i-th spoke. */
export const jag = (i: number, k: number): number => {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** How far the earth was thrown along the i-th of `n` spokes, 0..1: broad lobes with a little raggedness, no star of thin points. */
const reach = (i: number, n: number): number => {
  const j = (k: number): number => jag((i + k + n) % n, 1);
  return 0.35 * j(0) + 0.2 * (j(-1) + j(1)) + 0.125 * (j(-2) + j(2));
};

/**
 * A bomb crater of radius 1: a dark hole, a rim of thrown-up earth and burnt streaks running out from it, fading into the ground.
 * `deep` false: only the burnt ground, for under a wreck.
 * `paved`: through a runway, with broken and lifted concrete round the hole.
 */
function scorchGeometry(deep: boolean, paved = false): BufferGeometry {
  const N = 40;
  // radius, height, red, green, blue, opacity
  const rings: Array<[number, number, number, number, number, number]> = paved
    ? [[0, 0.02, 0.010, 0.009, 0.008, 1], [0.65, 0.02, 0.016, 0.014, 0.012, 1], [0.9, 0.06, 0.24, 0.225, 0.2, 1], [1.1, 0.12, 0.52, 0.5, 0.46, 1],
      [1.6, 0.04, 0.42, 0.4, 0.365, 0.95], [2.4, 0.02, 0.32, 0.305, 0.28, 0]] // pale: the concrete under the tarmac, or it can't be seen from the air
    : deep
    ? [[0, 0.02, 0.012, 0.011, 0.010, 0.97], [0.55, 0.02, 0.018, 0.016, 0.014, 0.96], [0.86, 0.05, 0.05, 0.042, 0.033, 0.95],
      [1.05, 0.13, 0.10, 0.083, 0.062, 0.94], [1.35, 0.04, 0.062, 0.052, 0.041, 0.8], [1.72, 0.03, 0.061, 0.052, 0.041, 0.6], [2.1, 0.02, 0.06, 0.051, 0.041, 0.4],
      [2.53, 0.02, 0.06, 0.051, 0.041, 0.27], [2.96, 0.02, 0.06, 0.051, 0.041, 0.135], [3.4, 0.02, 0.06, 0.051, 0.041, 0]]
    : [[0, 0.02, 0.014, 0.013, 0.012, 0.92], [0.7, 0.02, 0.02, 0.018, 0.016, 0.85], [1.2, 0.02, 0.028, 0.025, 0.022, 0.5], [2, 0.02, 0.03, 0.027, 0.023, 0]];
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  rings.forEach(([r, y, cr, cg, cb, o], k) => {
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      // The same spokes on every ring, longer the further out, so that no ring crosses the next.
      const wob = 1 + (reach(i, N) - 0.5) * Math.min(0.9, Math.max(0.12, (r - 0.9) * 0.55));
      pos.push(Math.sin(a) * r * wob, y * (r < 0.8 ? 1 : 0.7 + 0.6 * jag(i, 3)), Math.cos(a) * r * wob);
      const tone = r < 0.8 ? 1 : 0.8 + 0.4 * jag(i, k + 20);
      col.push(cr * tone, cg * tone, cb * tone, o * (r > 1.5 ? 0.6 + 0.7 * reach(i, N) : 1));
    }
  });
  for (let k = 0; k + 1 < rings.length; k++) {
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      idx.push(k * N + i, (k + 1) * N + i, (k + 1) * N + j, k * N + i, (k + 1) * N + j, k * N + j);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export const CRATER_GEO = scorchGeometry(true);
/** A hole in a runway. It stands on the runway as drawn (`drawnRunwayHeight`), and is pulled towards the eye more than the runway is (airfield.ts). */
export const PAVED_GEO = scorchGeometry(true, true);
export const PAVED_UP_M = 0.12;
export const PAVED_ORDER = 8;
export const RUBBLE = SCORCH.clone();
RUBBLE.polygonOffsetFactor = -11;
RUBBLE.polygonOffsetUnits = offsetUnits(-60);
// three.js (r180, WebGPU) keeps one pipeline for materials that differ only in polygonOffset, so this one would be drawn with SCORCH's weak pull
// and vanish under the runway. The stencil mask is part of its pipeline key and does nothing here (no stencil test), so it keeps the two apart.
RUBBLE.stencilFuncMask = 0xfe;
export const BURN_GEO = scorchGeometry(false);

/**
 * A fresh crater in open ground, laid on the ground as it is drawn: a flat disc 24 m out would stand clear of a fold in it and sink into the next.
 * It is level itself, so only its place needs setting; `drape` again when the ground is drawn at other heights.
 */
export function makeDrapedCrater(radiusM: number, spin: number): Mesh {
  const g = CRATER_GEO.clone();
  const m = new Mesh(g, SCORCH);
  m.scale.setScalar(radiusM);
  m.rotation.y = spin;
  m.renderOrder = 1;
  return m;
}

/** `rise` is the height of the drawn ground at an offset (metres east, metres north) from the crater's middle, above the ground at its middle. */
export function drape(m: Mesh, rise: (east: number, north: number) => number): void {
  const from = CRATER_GEO.attributes.position!;
  const to = m.geometry.attributes.position!;
  const r = m.scale.x;
  const c = Math.cos(m.rotation.y);
  const s = Math.sin(m.rotation.y);
  for (let i = 0; i < from.count; i++) {
    const x = from.getX(i);
    const z = from.getZ(i);
    to.setY(i, from.getY(i) + rise((x * c + z * s) * r, (x * s - z * c) * r) / r);
  }
  to.needsUpdate = true;
  m.geometry.computeVertexNormals();
  m.geometry.computeBoundingSphere();
}

/** A fresh crater for the flight that makes it: the same as the next flight will see. Stands at the ground, tilted with `up`. */
export function makeCrater(radiusM: number, spin: number, up: Vector3, paved = false): Mesh {
  const m = new Mesh(paved ? PAVED_GEO : CRATER_GEO, paved ? RUBBLE : SCORCH);
  m.scale.setScalar(radiusM);
  m.quaternion.setFromUnitVectors(UP, up).multiply(new Quaternion().setFromAxisAngle(UP, spin));
  m.renderOrder = paved ? PAVED_ORDER : 1;
  return m;
}
