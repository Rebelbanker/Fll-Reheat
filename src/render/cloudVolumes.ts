import { Data3DTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, NearestFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';
import { Storage3DTexture, type WebGPURenderer } from 'three/webgpu';
import {
  clamp, dot, float, floor, Fn, fract, instanceIndex, int, ivec3, length, Loop, max, min, mix, mod, pow, sqrt,
  textureStore, vec3, vec4,
} from 'three/tsl';
import type { TslVal } from './tsl/noiseNodes';

// Procedural seamless 3D volumetric cloud noise textures:
//   - High-resolution WebGPU compute 128^3 shape + 64^3 detail Storage3DTexture (dispatched once on WebGPUBackend)
//   - Deterministic 64^3 shape + 32^3 detail Data3DTexture fallback for WebGL2 and headless CPU parity
//   - 64x64 isotropic tileable Blue Noise texture for raymarch jitter without screen-door patterns.

export type Cloud3DTexture = Data3DTexture | Storage3DTexture;

export interface CloudVolumeTextures {
  shape: Cloud3DTexture;
  detail: Cloud3DTexture;
  blueNoise: DataTexture;
  shapeBytes: Uint8Array;
  shapeSize: number;
  webgpuUpgraded: boolean;
}

const hash3 = (x: number, y: number, z: number, seed: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const wrap = (v: number, p: number): number => ((v % p) + p) % p;
const wrap01 = (v: number): number => v - Math.floor(v);
const smooth = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);

/** Seamless 3D periodic value noise with period `p` cells per unit cube. */
function tilePerlin3D(u: number, v: number, w: number, p: number, seed: number): number {
  const x = wrap01(u) * p;
  const y = wrap01(v) * p;
  const z = wrap01(w) * p;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const sx = smooth(fx);
  const sy = smooth(fy);
  const sz = smooth(fz);

  const ix0 = wrap(x0, p);
  const ix1 = wrap(x0 + 1, p);
  const iy0 = wrap(y0, p);
  const iy1 = wrap(y0 + 1, p);
  const iz0 = wrap(z0, p);
  const iz1 = wrap(z0 + 1, p);

  const c000 = hash3(ix0, iy0, iz0, seed);
  const c100 = hash3(ix1, iy0, iz0, seed);
  const c010 = hash3(ix0, iy1, iz0, seed);
  const c110 = hash3(ix1, iy1, iz0, seed);
  const c001 = hash3(ix0, iy0, iz1, seed);
  const c101 = hash3(ix1, iy0, iz1, seed);
  const c011 = hash3(ix0, iy1, iz1, seed);
  const c111 = hash3(ix1, iy1, iz1, seed);

  const x00 = c000 + (c100 - c000) * sx;
  const x10 = c010 + (c110 - c010) * sx;
  const x01 = c001 + (c101 - c001) * sx;
  const x11 = c011 + (c111 - c011) * sx;
  const xy0 = x00 + (x10 - x00) * sy;
  const xy1 = x01 + (x11 - x01) * sy;
  return xy0 + (xy1 - xy0) * sz;
}

function perlinFbm3D(u: number, v: number, w: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tilePerlin3D(u, v, w, basePeriod << o, seed + o * 31);
    norm += amp;
    amp *= 0.52;
  }
  return sum / norm;
}

interface WorleyGrid {
  p: number;
  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
}

function makeWorleyGrid(p: number, seed: number): WorleyGrid {
  const count = p * p * p;
  const px = new Float32Array(count);
  const py = new Float32Array(count);
  const pz = new Float32Array(count);
  let idx = 0;
  for (let z = 0; z < p; z++) {
    for (let y = 0; y < p; y++) {
      for (let x = 0; x < p; x++) {
        // Full [0.05, 0.95] jitter breaks grid regularity so cauliflower clusters clump naturally.
        px[idx] = 0.05 + 0.90 * hash3(x, y, z, seed + 1);
        py[idx] = 0.05 + 0.90 * hash3(x, y, z, seed + 7);
        pz[idx] = 0.05 + 0.90 * hash3(x, y, z, seed + 19);
        idx++;
      }
    }
  }
  return { p, px, py, pz };
}

/** Seamless inverted 3D Worley billow with crisp cauliflower ridges (not soft Gaussian bells). */
function sampleWorley3D(grid: WorleyGrid, u: number, v: number, w: number): number {
  const p = grid.p;
  const x = wrap01(u) * p;
  const y = wrap01(v) * p;
  const z = wrap01(w) * p;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const cz = Math.floor(z);
  const fx = x - cx;
  const fy = y - cy;
  const fz = z - cz;
  let minD2 = 10.0;
  const p2 = p * p;

  for (let dz = -1; dz <= 1; dz++) {
    const nz = wrap(cz + dz, p);
    const zOff = nz * p2;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = wrap(cy + dy, p);
      const yzOff = zOff + ny * p;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = wrap(cx + dx, p);
        const idx = yzOff + nx;
        const rx = dx + grid.px[idx]! - fx;
        const ry = dy + grid.py[idx]! - fy;
        const rz = dz + grid.pz[idx]! - fz;
        const d2 = rx * rx + ry * ry + rz * rz;
        if (d2 < minD2) minD2 = d2;
      }
    }
  }
  const d = Math.min(Math.sqrt(minD2), 1.0);
  return Math.pow(1.0 - d, 1.35);
}

const remap01 = (v: number, lo: number, hi: number): number => {
  const t = (v - lo) / Math.max(hi - lo, 1e-5);
  return t < 0 ? 0 : t > 1 ? 1 : t;
};

const toByte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));

/** 64^3 domain-warped Perlin-Worley + 3-octave Worley base shape volume. */
function buildShapeVolume(size: number): { tex: Data3DTexture; data: Uint8Array } {
  const g3 = makeWorleyGrid(3, 101);
  const g6 = makeWorleyGrid(6, 211);
  const g12 = makeWorleyGrid(12, 307);
  const g24 = makeWorleyGrid(24, 409);

  const data = new Uint8Array(size * size * size * 4);
  let ptr = 0;
  for (let z = 0; z < size; z++) {
    const w = (z + 0.5) / size;
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;

        // 3D turbulent domain warp breaks any periodic Worley grid regularity into asymmetric wind-sculpted cumulus.
        const wx = (perlinFbm3D(u, v, w, 3, 2, 17) - 0.5) * 0.17;
        const wy = (perlinFbm3D(u, v, w, 3, 2, 59) - 0.5) * 0.17;
        const wz = (perlinFbm3D(u, v, w, 3, 2, 97) - 0.5) * 0.13;
        const uu = u + wx;
        const vv = v + wy;
        const ww = w + wz;

        const w3 = sampleWorley3D(g3, uu, vv, ww);
        const w6 = sampleWorley3D(g6, uu, vv, ww);
        const w12 = sampleWorley3D(g12, uu, vv, ww);
        const w24 = sampleWorley3D(g24, u + wx * 0.5, v + wy * 0.5, w + wz * 0.5);

        const wf1 = w3 * 0.58 + w6 * 0.28 + w12 * 0.14;
        const wf2 = w6 * 0.60 + w12 * 0.26 + w24 * 0.14;
        const wf3 = w12 * 0.65 + w24 * 0.35;

        const perl = perlinFbm3D(uu, vv, ww, 4, 4, 131);
        const pw = remap01(perl, 1.0 - wf1 * 0.88, 1.0);
        const baseShape = Math.min(1, pw * 0.68 + wf1 * 0.42);

        data[ptr++] = toByte(baseShape);
        data[ptr++] = toByte(wf1);
        data[ptr++] = toByte(wf2);
        data[ptr++] = toByte(wf3);
      }
    }
  }

  const tex = new Data3DTexture(data, size, size, size);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return { tex, data };
}

/** 40^3 domain-warped high-frequency Worley + turbulent FBM detail erosion volume. */
function buildDetailVolume(size: number): Data3DTexture {
  const g6 = makeWorleyGrid(6, 503);
  const g12 = makeWorleyGrid(12, 607);
  const g20 = makeWorleyGrid(20, 709);

  const data = new Uint8Array(size * size * size * 4);
  let ptr = 0;
  for (let z = 0; z < size; z++) {
    const w = (z + 0.5) / size;
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        const dx = (tilePerlin3D(u, v, w, 4, 811) - 0.5) * 0.14;
        const dy = (tilePerlin3D(u, v, w, 4, 853) - 0.5) * 0.14;
        const dz = (tilePerlin3D(u, v, w, 4, 907) - 0.5) * 0.12;

        const w6 = sampleWorley3D(g6, u + dx, v + dy, w + dz);
        const w12 = sampleWorley3D(g12, u + dx * 0.7, v + dy * 0.7, w + dz * 0.7);
        const w20 = sampleWorley3D(g20, u, v, w);
        const turb = perlinFbm3D(u + dx, v + dy, w + dz, 4, 4, 941);

        data[ptr++] = toByte(w6 * 0.55 + w12 * 0.30 + w20 * 0.15);
        data[ptr++] = toByte(w12 * 0.62 + w20 * 0.38);
        data[ptr++] = toByte(w20);
        data[ptr++] = toByte(turb);
      }
    }
  }

  const tex = new Data3DTexture(data, size, size, size);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 64x64 tileable isotropic Blue Noise texture (zero diagonal screen-door lattice unlike static IGN without TAA).
 * Built by subtracting a periodic Gaussian low-pass filter from white noise and rank-equalising to uniform [0, 1].
 */
function buildBlueNoise(size: number): DataTexture {
  const n = size * size;
  const white = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      white[y * size + x] = hash3(x, y, 7, 1337);
    }
  }
  // 2 passes of periodic high-pass subtraction push spectral energy cleanly into high isotropic frequencies.
  const work = new Float32Array(white);
  const blur = new Float32Array(n);
  const k = [1, 4, 6, 4, 1];
  for (let pass = 0; pass < 3; pass++) {
    // Horizontal blur
    for (let y = 0; y < size; y++) {
      const row = y * size;
      for (let x = 0; x < size; x++) {
        let s = 0;
        for (let d = -2; d <= 2; d++) s += work[row + wrap(x + d, size)]! * k[d + 2]!;
        blur[row + x] = s / 16;
      }
    }
    // Vertical blur + high-pass residual
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let s = 0;
        for (let d = -2; d <= 2; d++) s += blur[wrap(y + d, size) * size + x]! * k[d + 2]!;
        work[y * size + x] = work[y * size + x]! - (s / 16) * 0.85;
      }
    }
  }
  // Rank-normalise to exact uniform [0, 1] histogram.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => work[a]! - work[b]!);
  const bytes = new Uint8Array(n * 4);
  for (let r = 0; r < n; r++) {
    const idx = order[r]! * 4;
    const v = Math.round((r / (n - 1)) * 255);
    bytes[idx] = v;
    bytes[idx + 1] = v;
    bytes[idx + 2] = v;
    bytes[idx + 3] = 255;
  }
  const tex = new DataTexture(bytes, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = NearestFilter;
  tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

let cachedVolumes: CloudVolumeTextures | null = null;

/** Returns shared 3D volumetric cloud noise + isotropic blue-noise textures (built once and cached). */
export function getCloudVolumeTextures(): CloudVolumeTextures {
  if (!cachedVolumes) {
    const shapeBuilt = buildShapeVolume(64);
    cachedVolumes = {
      shape: shapeBuilt.tex,
      detail: buildDetailVolume(32),
      blueNoise: buildBlueNoise(64),
      shapeBytes: shapeBuilt.data,
      shapeSize: 64,
      webgpuUpgraded: false,
    };
  }
  return cachedVolumes;
}

/** GPU TSL hash3 -> [0, 1]^3 */
const gpuHash3 = Fn(([ip, seed]: [TslVal, TslVal]) => {
  const p3 = fract(vec3(ip).add(seed).mul(vec3(0.1031, 0.1030, 0.0973))).toVar();
  p3.addAssign(dot(p3, p3.yxz.add(33.33)));
  return fract(p3.xxy.add(p3.yxx).mul(p3.zyx));
});

const gpuTilePerlin3D = (uvw: TslVal, period: number, seed: number): TslVal => {
  const pF = float(period);
  const pI = float(period);
  const x = fract(uvw).mul(pF);
  const c0 = floor(x);
  const f = x.sub(c0);
  const s = f.mul(f).mul(f).mul(f.mul(f.mul(6.0).sub(15.0)).add(10.0));
  const i0 = mod(c0, pI);
  const i1 = mod(c0.add(1.0), pI);
  const sd = float(seed);

  const c000 = gpuHash3(vec3(i0.x, i0.y, i0.z), sd).x;
  const c100 = gpuHash3(vec3(i1.x, i0.y, i0.z), sd).x;
  const c010 = gpuHash3(vec3(i0.x, i1.y, i0.z), sd).x;
  const c110 = gpuHash3(vec3(i1.x, i1.y, i0.z), sd).x;
  const c001 = gpuHash3(vec3(i0.x, i0.y, i1.z), sd).x;
  const c101 = gpuHash3(vec3(i1.x, i0.y, i1.z), sd).x;
  const c011 = gpuHash3(vec3(i0.x, i1.y, i1.z), sd).x;
  const c111 = gpuHash3(vec3(i1.x, i1.y, i1.z), sd).x;

  const x00 = mix(c000, c100, s.x);
  const x10 = mix(c010, c110, s.x);
  const x01 = mix(c001, c101, s.x);
  const x11 = mix(c011, c111, s.x);
  return mix(mix(x00, x10, s.y), mix(x01, x11, s.y), s.z);
};

const gpuPerlinFbm3D = (uvw: TslVal, basePeriod: number, octaves: number, seed: number): TslVal => {
  let sum: TslVal = float(0.0);
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum = sum.add(gpuTilePerlin3D(uvw, basePeriod << o, seed + o * 31).mul(amp));
    norm += amp;
    amp *= 0.52;
  }
  return sum.div(norm);
};

const gpuWorley3D = Fn(([uvw, period, seed]: [TslVal, TslVal, TslVal]) => {
  const x = fract(uvw).mul(period);
  const c = floor(x);
  const f = x.sub(c);
  const minD2 = float(10.0).toVar();
  // Each count is copied into a variable (toVar) before the loop inside it starts: all three loops call their counter `i` in the finished shader,
  // so without the copy the innermost one was read three times. Only 3 of the 27 neighbours were then looked at, on the diagonal, which cut
  // the heaps off along the edges of the cells: square clouds with straight sides, and a grid under the anvils.
  Loop(3, ({ i: iz }) => {
    const dz = float(iz).sub(1.0).toVar();
    Loop(3, ({ i: iy }) => {
      const dy = float(iy).sub(1.0).toVar();
      Loop(3, ({ i: ix }) => {
        const dx = float(ix).sub(1.0).toVar();
        const offset = vec3(dx, dy, dz);
        const nCell = mod(c.add(offset).add(period), period);
        const pt = float(0.05).add(gpuHash3(nCell, seed).mul(0.90));
        const r = offset.add(pt).sub(f);
        minD2.assign(min(minD2, dot(r, r)));
      });
    });
  });
  const d = min(sqrt(minD2), 1.0);
  return pow(float(1.0).sub(d), 1.35);
});

const MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_3d<f32>;
@group(0) @binding(1) var dst: texture_storage_3d<rgba8unorm, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= textureDimensions(dst))) { return; }
  var sum = vec4f(0.0);
  for (var k = 0u; k < 8u; k++) {
    sum += textureLoad(src, id * 2u + vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u), 0);
  }
  textureStore(dst, id, sum / 8.0);
}`;

/**
 * Fills the smaller copies (mip levels) of 3D textures made by a compute shader; three.js r180 cannot do that for 3D textures. Without them far
 * cloud reads single points of the finest noise, which gives crumbs and grain at its edges, and is slower.
 */
function fillMips3D(renderer: WebGPURenderer, textures: Storage3DTexture[]): void {
  const backend = renderer.backend as unknown as { device: GPUDevice; get(t: Storage3DTexture): { texture: GPUTexture } };
  const { device } = backend;
  const pipeline = device.createComputePipeline({
    label: 'cloud-noise-mips',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: MIP_WGSL }), entryPoint: 'main' },
  });
  const encoder = device.createCommandEncoder({ label: 'cloud-noise-mips' });
  for (const t of textures) {
    const gpu = backend.get(t).texture;
    for (let level = 1; level < gpu.mipLevelCount; level++) {
      const view = (baseMipLevel: number) => gpu.createView({ dimension: '3d', baseMipLevel, mipLevelCount: 1 });
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: view(level - 1) }, { binding: 1, resource: view(level) }],
      }));
      const groups = Math.ceil(Math.max(gpu.width >> level, 1) / 4);
      pass.dispatchWorkgroups(groups, groups, groups);
      pass.end();
    }
  }
  device.queue.submit([encoder.finish()]);
}

function makeStorage3D(size: number): Storage3DTexture {
  const tex = new Storage3DTexture(size, size, size);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true; // makes room for the smaller copies; fillMips3D fills them
  return tex;
}

/**
 * Upgrade cloud volumes in-place to high-resolution 128^3 shape + 64^3 detail `Storage3DTexture` via WebGPU compute
 * shaders when running on `WebGPUBackend`. Keeps WebGL2 `Data3DTexture` untouched when WebGPU is unavailable.
 */
export function upgradeCloudVolumesWebGPU(renderer: WebGPURenderer, vols: CloudVolumeTextures): boolean {
  if (vols.webgpuUpgraded) return false;
  const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true;
  if (!isWebGPU) return false;

  try {
    const shapeSize = 128;
    const detailSize = 64;
    const shapeTex = makeStorage3D(shapeSize);
    const detailTex = makeStorage3D(detailSize);
    for (const t of [shapeTex, detailTex]) {
      renderer.initTexture(t);
      t.generateMipmaps = false; // the room is made now; left on, three.js would try to fill it in its 2D way and fail with thousands of GPU errors
    }

    const shapeKernel = Fn(() => {
      const idx = instanceIndex;
      const n = int(shapeSize);
      const n2 = int(shapeSize * shapeSize);
      const z = idx.div(n2);
      const rem = idx.mod(n2);
      const y = rem.div(n);
      const x = rem.mod(n);
      const uvw = vec3(float(x).add(0.5), float(y).add(0.5), float(z).add(0.5)).div(shapeSize);

      const wx = gpuPerlinFbm3D(uvw, 3, 2, 17).sub(0.5).mul(0.17);
      const wy = gpuPerlinFbm3D(uvw, 3, 2, 59).sub(0.5).mul(0.17);
      const wz = gpuPerlinFbm3D(uvw, 3, 2, 97).sub(0.5).mul(0.13);
      const uvwW = uvw.add(vec3(wx, wy, wz));

      const w3 = gpuWorley3D(uvwW, float(3.0), float(101.0));
      const w6 = gpuWorley3D(uvwW, float(6.0), float(211.0));
      const w12 = gpuWorley3D(uvwW, float(12.0), float(307.0));
      const w24 = gpuWorley3D(uvw.add(vec3(wx, wy, wz).mul(0.5)), float(24.0), float(409.0));

      const wf1 = w3.mul(0.58).add(w6.mul(0.28)).add(w12.mul(0.14));
      const wf2 = w6.mul(0.60).add(w12.mul(0.26)).add(w24.mul(0.14));
      const wf3 = w12.mul(0.65).add(w24.mul(0.35));

      const perl = gpuPerlinFbm3D(uvwW, 4, 4, 131);
      const lo = float(1.0).sub(wf1.mul(0.88));
      const pw = clamp(perl.sub(lo).div(max(float(1.0).sub(lo), 1e-5)), 0.0, 1.0);
      const baseShape = min(float(1.0), pw.mul(0.68).add(wf1.mul(0.42)));

      textureStore(shapeTex, ivec3(x, y, z) as unknown as ReturnType<typeof float>, vec4(baseShape, wf1, wf2, wf3)).toWriteOnly();
    })().compute(shapeSize * shapeSize * shapeSize);

    const detailKernel = Fn(() => {
      const idx = instanceIndex;
      const n = int(detailSize);
      const n2 = int(detailSize * detailSize);
      const z = idx.div(n2);
      const rem = idx.mod(n2);
      const y = rem.div(n);
      const x = rem.mod(n);
      const uvw = vec3(float(x).add(0.5), float(y).add(0.5), float(z).add(0.5)).div(detailSize);

      const dx = gpuTilePerlin3D(uvw, 4, 811).sub(0.5).mul(0.14);
      const dy = gpuTilePerlin3D(uvw, 4, 853).sub(0.5).mul(0.14);
      const dz = gpuTilePerlin3D(uvw, 4, 907).sub(0.5).mul(0.12);
      const disp = vec3(dx, dy, dz);

      const w6 = gpuWorley3D(uvw.add(disp), float(6.0), float(503.0));
      const w12 = gpuWorley3D(uvw.add(disp.mul(0.7)), float(12.0), float(607.0));
      const w20 = gpuWorley3D(uvw, float(20.0), float(709.0));
      const turb = gpuPerlinFbm3D(uvw.add(disp), 4, 4, 941);

      const c0 = w6.mul(0.55).add(w12.mul(0.30)).add(w20.mul(0.15));
      const c1 = w12.mul(0.62).add(w20.mul(0.38));
      textureStore(detailTex, ivec3(x, y, z) as unknown as ReturnType<typeof float>, vec4(c0, c1, w20, turb)).toWriteOnly();
    })().compute(detailSize * detailSize * detailSize);

    renderer.compute(shapeKernel);
    renderer.compute(detailKernel);
    fillMips3D(renderer, [shapeTex, detailTex]);

    vols.shape.dispose();
    vols.detail.dispose();
    vols.shape = shapeTex;
    vols.detail = detailTex;
    vols.webgpuUpgraded = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Hardware-equivalent trilinear sample of the 64^3 shape volume at periodic UVW in [0, 1]^3.
 * Used by WeatherRig so in-cloud fog ONLY activates when the camera is genuinely inside the sculpted 3D cloud volume
 * (never in the clear air pockets carved away by 3D Perlin-Worley!).
 */
export function sampleShapeVolume3D(vols: CloudVolumeTextures, u: number, v: number, w: number): [number, number, number, number] {
  const n = vols.shapeSize;
  const d = vols.shapeBytes;
  const x = wrap01(u) * n - 0.5;
  const y = wrap01(v) * n - 0.5;
  const z = wrap01(w) * n - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const ix0 = wrap(x0, n);
  const ix1 = wrap(x0 + 1, n);
  const iy0 = wrap(y0, n);
  const iy1 = wrap(y0 + 1, n);
  const iz0 = wrap(z0, n);
  const iz1 = wrap(z0 + 1, n);
  const n2 = n * n;

  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const at = (ix: number, iy: number, iz: number) => d[((iz * n2 + iy * n + ix) << 2) + c]! / 255;
    const c00 = at(ix0, iy0, iz0) * (1 - fx) + at(ix1, iy0, iz0) * fx;
    const c10 = at(ix0, iy1, iz0) * (1 - fx) + at(ix1, iy1, iz0) * fx;
    const c01 = at(ix0, iy0, iz1) * (1 - fx) + at(ix1, iy0, iz1) * fx;
    const c11 = at(ix0, iy1, iz1) * (1 - fx) + at(ix1, iy1, iz1) * fx;
    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;
    out[c] = c0 * (1 - fz) + c1 * fz;
  }
  return out;
}
