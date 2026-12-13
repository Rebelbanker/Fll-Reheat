import { HalfFloatType, LinearFilter, NoBlending, RGBAFormat } from 'three';
import { NodeMaterial, QuadMesh, RenderTarget, WebGPURenderer } from 'three/webgpu';
import { agxToneMapping, clamp, dot, exp, float, Fn, Loop, max, mix, normalize, pow, vec2, vec3, vec4, viewportUV } from 'three/tsl';
import { fbm3Node } from './tsl/noiseNodes';
import { selectTierFromBenchmark, type GraphicsTier } from '../mission/graphics';

export const GPU_BENCH_STORAGE_KEY = 'sf2-gpu-bench-v1';

export interface GpuBenchmarkResult {
  version: 1;
  backend: 'WebGPU' | 'WebGL2';
  avgFrameMs: number;
  recommended: 'low' | 'medium' | 'high';
  ultraViable: boolean;
  summary: string;
  timestamp: number;
}

export function getCachedBenchmark(): GpuBenchmarkResult | null {
  try {
    const raw = localStorage.getItem(GPU_BENCH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GpuBenchmarkResult>;
    if (
      parsed.version !== 1 ||
      (parsed.backend !== 'WebGPU' && parsed.backend !== 'WebGL2') ||
      typeof parsed.avgFrameMs !== 'number' ||
      !Number.isFinite(parsed.avgFrameMs) ||
      (parsed.recommended !== 'low' && parsed.recommended !== 'medium' && parsed.recommended !== 'high')
    ) {
      return null;
    }
    return {
      version: 1,
      backend: parsed.backend,
      avgFrameMs: parsed.avgFrameMs,
      recommended: parsed.recommended,
      ultraViable: Boolean(parsed.ultraViable),
      summary: typeof parsed.summary === 'string' ? parsed.summary : `${parsed.avgFrameMs.toFixed(1)} ms (${parsed.backend})`,
      timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : 0,
    };
  } catch {
    return null;
  }
}

export function clearCachedBenchmark(): void {
  try {
    localStorage.removeItem(GPU_BENCH_STORAGE_KEY);
  } catch {
    // ignore storage restriction
  }
}

function saveBenchmark(res: GpuBenchmarkResult): void {
  try {
    localStorage.setItem(GPU_BENCH_STORAGE_KEY, JSON.stringify(res));
  } catch {
    // ignore storage restriction
  }
}

/**
 * Runs a ~1.0–1.3s offscreen 640×360 GPU volumetric + PBR micro-benchmark and caches the result in `localStorage`.
 * Returns the recommended 60 FPS tier (never auto-selects `'ultra'`) plus backend & timing telemetry.
 */
export async function runHardwareBenchmark(existingRenderer?: WebGPURenderer): Promise<GpuBenchmarkResult> {
  const ownRenderer = !existingRenderer;
  let renderer: WebGPURenderer;
  if (existingRenderer) {
    renderer = existingRenderer;
  } else {
    renderer = new WebGPURenderer({ antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(1);
    renderer.setSize(640, 360, false);
    await renderer.init();
  }

  const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true;
  const backend: 'WebGPU' | 'WebGL2' = isWebGPU ? 'WebGPU' : 'WebGL2';

  const rt = new RenderTarget(640, 360, {
    type: HalfFloatType,
    format: RGBAFormat,
    depthBuffer: false,
    stencilBuffer: false,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    generateMipmaps: false,
  });

  const benchMat = new NodeMaterial();
  benchMat.depthTest = false;
  benchMat.depthWrite = false;
  benchMat.fog = false;
  benchMat.toneMapped = false;
  benchMat.blending = NoBlending;
  benchMat.fragmentNode = Fn(() => {
    const dir = normalize(vec3(viewportUV.mul(2.0).sub(1.0), 1.0));
    const sunDir = normalize(vec3(0.45, 0.38, 0.80));
    const cosS = dot(dir, sunDir);
    const col = vec3(0.0).toVar();
    const trans = float(1.0).toVar();
    Loop(24, ({ i }) => {
      const fi = float(i).mul(0.08);
      const p = dir.mul(fi.add(1.2));
      const d = fbm3Node(p);
      const a = clamp(d.sub(0.35).mul(0.45), 0.0, 0.65);
      const beer = exp(d.negate().mul(1.8));
      const hg = float(0.75).div(pow(max(float(1.25).sub(cosS.mul(0.95)), 0.05), 1.5));
      const lit = mix(vec3(0.28, 0.36, 0.48), vec3(1.1, 0.96, 0.82), beer.mul(hg).mul(0.55));
      col.addAssign(lit.mul(trans.mul(a)));
      trans.mulAssign(float(1.0).sub(a));
    });
    const mapped = agxToneMapping(col.add(vec3(0.18, 0.28, 0.44).mul(trans)), float(1.0));
    return vec4(clamp(mapped, vec3(0.0), vec3(1.0)), 1.0);
  })();

  const quad = new QuadMesh(benchMat);
  const prevRt = renderer.getRenderTarget();

  try {
    // Pipeline & shader warmup (3 frames)
    for (let w = 0; w < 3; w++) {
      renderer.setRenderTarget(rt);
      quad.render(renderer);
    }
    await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 2, 2);

    const start = performance.now();
    let frames = 0;
    const maxFrames = 24;
    const maxBudgetMs = 1100;
    while (frames < maxFrames && performance.now() - start < maxBudgetMs) {
      renderer.setRenderTarget(rt);
      quad.render(renderer);
      frames++;
      if (frames % 4 === 0) {
        await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 2, 2);
      }
    }
    if (frames % 4 !== 0) {
      await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 2, 2);
    }
    const elapsedMs = Math.max(performance.now() - start, 1);
    const avgFrameMs = elapsedMs / Math.max(frames, 1);
    const pick = selectTierFromBenchmark(avgFrameMs, isWebGPU);
    const result: GpuBenchmarkResult = {
      version: 1,
      backend,
      avgFrameMs: Math.round(avgFrameMs * 100) / 100,
      recommended: pick.recommended,
      ultraViable: pick.ultraViable,
      summary: pick.summary,
      timestamp: Date.now(),
    };
    saveBenchmark(result);
    return result;
  } catch {
    const fallback: GpuBenchmarkResult = {
      version: 1,
      backend,
      avgFrameMs: 12,
      recommended: isWebGPU ? 'medium' : 'low',
      ultraViable: false,
      summary: `Fallback (${backend})`,
      timestamp: Date.now(),
    };
    return fallback;
  } finally {
    renderer.setRenderTarget(prevRt);
    rt.dispose();
    benchMat.dispose();
    quad.geometry.dispose();
    if (ownRenderer) {
      renderer.dispose();
    }
  }
}

export function isHigherTierThan(a: GraphicsTier, b: GraphicsTier): boolean {
  const rank: Record<GraphicsTier, number> = { low: 0, medium: 1, high: 2, ultra: 3 };
  return rank[a] > rank[b];
}
