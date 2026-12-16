// Build C0: GPU time per pass, from WebGPU timestamp queries.
//
// three r180 can write a timestamp pair around every render and compute pass (`trackTimestamp: true`), but it only
// reports the sum of the whole frame. This wraps the WebGPU backend's `initTimestampQuery` to note which section of the
// frame (`gpuSection()`) each pass belongs to, then resolves the queries itself once per frame into a small ring of
// read-back buffers and adds them up per section. Diagnostics only: it is created only with `?perf=1` (or `perf=gpu`),
// and on a browser without the `timestamp-query` feature (or on the WebGL2 fallback) it reports itself unavailable and
// the overlay shows CPU frame times only.
//
// It reaches into three's backend internals (`timestampQueryPool`, `initTimestampQuery`), checked against r180.
// When three is upgraded (plan decision D7) re-check this file first; it fails safe (returns null) if the shape differs.

import { REVISION } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { sumSections, type PerfSection } from './perfBudget';

let current: PerfSection = 'other';

/** Names the part of the frame that the next GPU passes belong to. Cheap; safe to call when no timer exists. */
export function gpuSection(section: PerfSection): void {
  current = section;
}

type QueryType = 'render' | 'compute';

interface PoolLike {
  querySet: GPUQuerySet;
  currentQueryIndex: number;
  maxQueries: number;
  queryOffsets: Map<unknown, number>;
}

interface BackendLike {
  isWebGPUBackend?: boolean;
  trackTimestamp?: boolean;
  device?: GPUDevice;
  timestampQueryPool?: Record<string, PoolLike | null | undefined>;
  initTimestampQuery?: (type: string, uid: unknown, descriptor: { timestampWrites?: { beginningOfPassWriteIndex?: number | null } }) => void;
}

interface Slot {
  buf: GPUBuffer;
  busy: boolean;
}

const RING = 3;

export class GpuTimer {
  private readonly records: Record<QueryType, [number, PerfSection][]> = { render: [], compute: [] };
  private readonly resolveBuf: Record<QueryType, GPUBuffer | null> = { render: null, compute: null };
  private readonly slots: Record<QueryType, Slot[]> = { render: [], compute: [] };
  private pendingFrame = new Map<number, { left: number; failed?: boolean; totals: Map<PerfSection, number> }>();
  private frameId = 0;
  private disposed = false;
  /** Frames whose timings were thrown away because every read-back buffer was still busy. */
  dropped = 0;
  /** Passes seen and frames read back so far (for the check tools). */
  passesSeen = 0;
  framesRead = 0;
  lastError: string | null = null;

  private constructor(
    private readonly device: GPUDevice,
    private readonly backend: BackendLike,
    private readonly renderer: WebGPURenderer,
    private readonly onFrame: (totals: Map<PerfSection, number>) => void,
  ) {
    const orig = backend.initTimestampQuery!.bind(backend);
    backend.initTimestampQuery = (type, uid, descriptor) => {
      orig(type, uid, descriptor);
      const off = descriptor.timestampWrites?.beginningOfPassWriteIndex;
      if (typeof off !== 'number' || (type !== 'render' && type !== 'compute')) return;
      // Shadow maps are drawn inside the world's render call; three names their target 'ShadowMap'.
      const rt = this.renderer.getRenderTarget();
      const section: PerfSection = type === 'render' && rt?.texture?.name === 'ShadowMap' ? 'shadows' : current;
      this.records[type].push([off, section]);
      this.passesSeen++;
    };
  }

  /** Why GPU timing is not running, or null if it can run with this renderer. */
  static unavailableReason(renderer: WebGPURenderer): string | null {
    const backend = (renderer as unknown as { backend?: BackendLike }).backend;
    if (!backend?.isWebGPUBackend) return 'GPU timing needs WebGPU (this browser is using the WebGL2 fallback)';
    if (!backend.trackTimestamp) return 'this browser does not offer WebGPU timestamp queries';
    if (!backend.device || typeof backend.initTimestampQuery !== 'function' || !backend.timestampQueryPool) return `three r${REVISION} internals differ from r180; GPU timing disabled`;
    return null;
  }

  /** Starts timing, or returns null (see `unavailableReason`). The renderer must be made with `trackTimestamp: true`. */
  static attach(renderer: WebGPURenderer, onFrame: (totals: Map<PerfSection, number>) => void): GpuTimer | null {
    if (GpuTimer.unavailableReason(renderer) !== null) return null;
    const backend = (renderer as unknown as { backend: BackendLike }).backend;
    return new GpuTimer(backend.device!, backend, renderer, onFrame);
  }

  /** Call once per frame after the last pass has been encoded. Resolves this frame's queries and resets three's pool. */
  endFrame(): void {
    if (this.disposed) return;
    gpuSection('other');
    const id = ++this.frameId;
    const pending: { left: number; failed?: boolean; totals: Map<PerfSection, number> } = { left: 0, totals: new Map<PerfSection, number>() };
    for (const type of ['render', 'compute'] as const) {
      const pool = this.backend.timestampQueryPool?.[type];
      const recs = this.records[type];
      this.records[type] = [];
      if (!pool || pool.currentQueryIndex === 0) continue;
      const count = pool.currentQueryIndex;
      // Always hand the pool back empty, so three never runs out of queries (it would write an invalid index).
      pool.currentQueryIndex = 0;
      pool.queryOffsets.clear();
      const slot = this.freeSlot(type, pool.maxQueries);
      if (!slot) {
        this.dropped++;
        continue;
      }
      const bytes = count * 8;
      const enc = this.device.createCommandEncoder({ label: 'sf2-gpu-timer' });
      enc.resolveQuerySet(pool.querySet, 0, count, this.resolveBuf[type]!, 0);
      enc.copyBufferToBuffer(this.resolveBuf[type]!, 0, slot.buf, 0, bytes);
      this.device.queue.submit([enc.finish()]);
      slot.busy = true;
      pending.left++;
      slot.buf.mapAsync(GPUMapMode.READ, 0, bytes).then(
        () => {
          if (this.disposed) return;
          const times = new BigUint64Array(slot.buf.getMappedRange(0, bytes));
          const sums = sumSections(recs.filter(([o]) => o + 1 < count), times);
          slot.buf.unmap();
          slot.busy = false;
          for (const [k, v] of sums) pending.totals.set(k, (pending.totals.get(k) ?? 0) + v);
          this.settle(id, true);
        },
        (e: unknown) => {
          slot.busy = false;
          this.lastError = String(e);
          this.settle(id, false);
        },
      );
    }
    if (pending.left > 0) this.pendingFrame.set(id, pending);
  }

  private settle(id: number, ok: boolean): void {
    const p = this.pendingFrame.get(id);
    if (!p) return;
    if (!ok) p.failed = true;
    p.left--;
    if (p.left > 0) return;
    this.pendingFrame.delete(id);
    if (p.failed) return;
    this.framesRead++;
    this.onFrame(p.totals);
  }

  private freeSlot(type: QueryType, maxQueries: number): Slot | null {
    if (!this.resolveBuf[type]) {
      const size = maxQueries * 8;
      this.resolveBuf[type] = this.device.createBuffer({ label: `sf2-gpu-timer-resolve-${type}`, size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      for (let i = 0; i < RING; i++) {
        this.slots[type].push({ buf: this.device.createBuffer({ label: `sf2-gpu-timer-read-${type}-${i}`, size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false });
      }
    }
    return this.slots[type].find((s) => !s.busy && s.buf.mapState === 'unmapped') ?? null;
  }

  dispose(): void {
    this.disposed = true;
    for (const type of ['render', 'compute'] as const) {
      this.resolveBuf[type]?.destroy();
      for (const s of this.slots[type]) s.buf.destroy();
    }
  }
}

