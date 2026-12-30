import { DETAIL_CURV_RANGE, DETAIL_POSTS, DETAIL_STEP_M, buildDetailReliefHalf, decodeDetailHeights } from './detail';
import type { WorldIndex } from './grid';

export interface DecodedDetailRelief {
  heights: Float32Array;
  halfRgba: Uint16Array;
}

const WORKER_SRC = `
self.onmessage = async (e) => {
  const { id, bytes, hOffset, hStep, posts, stepM, curvRange } = e.data;
  try {
    const raw = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    const n = posts * posts;
    if (raw.byteLength !== n * 2) throw new Error('Detail height size mismatch');
    const d = new Uint16Array(raw.buffer, raw.byteOffset, n);
    const h = new Float32Array(n);
    for (let r = 0; r < posts; r++) {
      let acc = 0;
      const base = r * posts;
      for (let c = 0; c < posts; c++) {
        acc = (acc + d[base + c]) & 0xffff;
        h[base + c] = acc * hStep - hOffset;
      }
    }

    const BINS = 4096;
    const counts = new Int32Array(BINS);
    for (let k = 0; k < n; k++) {
      const b = Math.max(0, Math.min(BINS - 1, Math.floor((h[k] + 10) * 1.6)));
      counts[b]++;
    }
    const offsets = new Int32Array(BINS);
    for (let b = 1; b < BINS; b++) offsets[b] = offsets[b - 1] + counts[b - 1];
    const order = new Int32Array(n);
    const cursor = offsets.slice();
    for (let k = 0; k < n; k++) {
      const b = Math.max(0, Math.min(BINS - 1, Math.floor((h[k] + 10) * 1.6)));
      const idx = cursor[b];
      cursor[b] = idx + 1;
      order[idx] = k;
    }

    const flow = new Float32Array(n);
    flow.fill(1);
    const last = posts - 1;
    const invDiag = 1 / Math.SQRT2;
    for (let idx = n - 1; idx >= 0; idx--) {
      const k = order[idx];
      const hc = h[k];
      if (hc <= 0.05) continue;
      const j = Math.floor(k / posts);
      const i = k - j * posts;
      let bestK = -1;
      let bestDrop = 0;
      const j0 = j > 0 ? j - 1 : j;
      const j1 = j < last ? j + 1 : j;
      const i0 = i > 0 ? i - 1 : i;
      const i1 = i < last ? i + 1 : i;
      for (let nj = j0; nj <= j1; nj++) {
        for (let ni = i0; ni <= i1; ni++) {
          if (nj === j && ni === i) continue;
          const nk = nj * posts + ni;
          const distScale = nj !== j && ni !== i ? invDiag : 1;
          const drop = (hc - h[nk]) * distScale;
          if (drop > bestDrop) { bestDrop = drop; bestK = nk; }
        }
      }
      if (bestK >= 0) flow[bestK] += flow[k];
    }

    const f32 = new Float32Array(1);
    const u32 = new Uint32Array(f32.buffer);
    const toHalf = (v) => {
      f32[0] = v;
      const x = u32[0];
      const s = (x >>> 16) & 0x8000;
      let m = x & 0x007fffff;
      const ex = (x >>> 23) & 0xff;
      if (ex === 0xff) return s | 0x7c00 | (m ? 0x0200 : 0);
      const ne = ex - 127 + 15;
      if (ne >= 31) return s | 0x7c00;
      if (ne <= 0) {
        if (ne < -10) return s;
        m = (m | 0x00800000) >>> (1 - ne);
        return s | ((m + 0x1000) >>> 13);
      }
      return (s | (ne << 10)) + ((m + 0x1000) >>> 13);
    };

    const halfRgba = new Uint16Array(n * 4);
    const inv1 = 1 / (stepM * stepM);
    const inv3 = 1 / (3 * stepM * (3 * stepM));
    const inv7 = 1 / (7 * stepM * (7 * stepM));
    for (let j = 0; j < posts; j++) {
      const jn1 = j > 0 ? j - 1 : j;
      const js1 = j < last ? j + 1 : j;
      const jn3 = Math.max(0, j - 3);
      const js3 = Math.min(last, j + 3);
      const jn7 = Math.max(0, j - 7);
      const js7 = Math.min(last, j + 7);
      const dzScale = 1 / ((js1 - jn1) * stepM);
      for (let i = 0; i < posts; i++) {
        const k = j * posts + i;
        const c = h[k];
        const iw1 = i > 0 ? i - 1 : i;
        const ie1 = i < last ? i + 1 : i;
        const iw3 = Math.max(0, i - 3);
        const ie3 = Math.min(last, i + 3);
        const iw7 = Math.max(0, i - 7);
        const ie7 = Math.min(last, i + 7);
        const dhdx = (h[j * posts + ie1] - h[j * posts + iw1]) / ((ie1 - iw1) * stepM);
        const dhdz = (h[js1 * posts + i] - h[jn1 * posts + i]) * dzScale;
        const slope = Math.hypot(dhdx, dhdz);
        const len = Math.hypot(dhdx, 1, dhdz);
        const lap1 = (h[j * posts + ie1] + h[j * posts + iw1] + h[jn1 * posts + i] + h[js1 * posts + i] - 4 * c) * inv1;
        const lap3 = (h[j * posts + ie3] + h[j * posts + iw3] + h[jn3 * posts + i] + h[js3 * posts + i] - 4 * c) * inv3;
        const lap7 = (h[j * posts + ie7] + h[j * posts + iw7] + h[jn7 * posts + i] + h[js7 * posts + i] - 4 * c) * inv7;
        const curv = (lap1 * 0.50 + lap3 * 2.2 * 0.32 + lap7 * 4.5 * 0.18) / curvRange;
        const slopeMask = Math.max(0, Math.min(1, (slope - 0.05) / 0.16));
        const flowNorm = Math.min(1, Math.log1p(Math.max(0, flow[k] - 1)) / 5.2);
        const gullyIncision = flowNorm * slopeMask * 0.62;
        const talusCone = flowNorm * Math.max(0, Math.min(1, (slope - 0.10) / 0.18)) * (1 - Math.max(0, Math.min(1, (slope - 0.32) / 0.25))) * 0.28;
        const erosion = Math.max(-1, Math.min(1, curv * 0.85 + gullyIncision + talusCone));
        const o = k * 4;
        halfRgba[o] = toHalf(-dhdx / len);
        halfRgba[o + 1] = toHalf(-dhdz / len);
        halfRgba[o + 2] = toHalf(erosion);
        halfRgba[o + 3] = toHalf(Math.max(0, c));
      }
    }
    self.postMessage({ id, heights: h, halfRgba }, [h.buffer, halfRgba.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};
`;

let worker: Worker | null = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map<number, { res: (v: DecodedDetailRelief) => void; rej: (e: unknown) => void }>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof DecompressionStream === 'undefined') {
    return null;
  }
  if (worker) return worker;
  try {
    const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'application/javascript' }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = (e: MessageEvent<{ id: number; heights?: Float32Array; halfRgba?: Uint16Array; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error || !e.data.heights || !e.data.halfRgba) {
        p.rej(new Error(e.data.error ?? 'Detail worker failed'));
      } else {
        p.res({ heights: e.data.heights, halfRgba: e.data.halfRgba });
      }
    };
    worker.onerror = () => {
      workerFailed = true;
      worker = null;
      for (const [, p] of pending) p.rej(new Error('Detail worker crashed'));
      pending.clear();
    };
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

/** Decode 20 m detail heights + geomorphology/D8 hydraulic erosion half-float RGBA off the main thread when supported. */
export async function decodeDetailReliefAsync(packed: Uint8Array, index: WorldIndex): Promise<DecodedDetailRelief> {
  const w = getWorker();
  if (w) {
    const id = nextId++;
    const copy = packed.slice();
    return new Promise<DecodedDetailRelief>((resolve, reject) => {
      pending.set(id, { res: resolve, rej: reject });
      w.postMessage({
        id,
        bytes: copy,
        hOffset: index.hOffset,
        hStep: index.hStep,
        posts: DETAIL_POSTS,
        stepM: DETAIL_STEP_M,
        curvRange: DETAIL_CURV_RANGE,
      }, [copy.buffer]);
    }).catch(async () => {
      const heights = await decodeDetailHeights(packed, index);
      return { heights, halfRgba: buildDetailReliefHalf(heights) };
    });
  }
  const heights = await decodeDetailHeights(packed, index);
  return { heights, halfRgba: buildDetailReliefHalf(heights) };
}
