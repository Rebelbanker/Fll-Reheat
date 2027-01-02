// GPU time per part of the frame, from three.js's own GPUTimer (r188 and later).
//
// `gpuSection()` names the part of the frame that the next GPU passes belong to; each part gets a timer, and the shadow maps, which are drawn inside the
// world's render call, one of their own. Their starts and ends are added up per section by `sumSections`. Diagnostics only: it is created only with
// `?perf=1` (or `perf=gpu`), and without WebGPU timestamp queries it reports itself unavailable and the overlay shows CPU frame times only.

import { GPUTimer, type WebGPURenderer } from 'three/webgpu';
import { sumSections, type PerfSection } from './perfBudget';

let active: GpuTimer | null = null;

/** Names the part of the frame that the next GPU passes belong to. Cheap; safe to call when no timer exists. */
export function gpuSection(section: PerfSection): void {
  active?.section(section);
}

interface RendererInside { backend?: { isWebGPUBackend?: boolean; hasTimestamp?: boolean } }
type Piece = Parameters<typeof sumSections>[0][number];

export class GpuTimer {
  private open: { timer: GPUTimer; section: PerfSection } | null = null;
  private frame: Promise<Piece | null>[] = [];
  /** Timers to use again, so a frame makes no new ones. */
  private readonly spare: GPUTimer[] = [];
  /** Pieces timed and frames read back so far (for the check tools). */
  passesSeen = 0;
  framesRead = 0;
  /** Frames whose timings were lost on the way back. */
  dropped = 0;
  lastError: string | null = null;

  private constructor(private readonly renderer: WebGPURenderer, private readonly onFrame: (totals: Map<PerfSection, number>) => void) {
    const render = renderer.render.bind(renderer);
    renderer.render = (scene, camera) => {
      if (renderer.getRenderTarget()?.depthTexture?.name !== 'Shadow / Depth') return render(scene, camera);
      const timer = this.start();
      render(scene, camera);
      this.stop(timer, 'shadows');
    };
  }

  /** Why GPU timing is not running, or null if it can run with this renderer. */
  static unavailableReason(renderer: WebGPURenderer): string | null {
    const backend = (renderer as unknown as RendererInside).backend;
    if (!backend?.isWebGPUBackend) return 'GPU timing needs WebGPU (this browser is using the WebGL2 fallback)';
    if (!backend.hasTimestamp) return 'this browser does not offer WebGPU timestamp queries';
    return null;
  }

  /** Starts timing, or returns null (see `unavailableReason`). */
  static attach(renderer: WebGPURenderer, onFrame: (totals: Map<PerfSection, number>) => void): GpuTimer | null {
    if (GpuTimer.unavailableReason(renderer) !== null) return null;
    active = new GpuTimer(renderer, onFrame);
    return active;
  }

  section(section: PerfSection): void {
    if (this.open) this.stop(this.open.timer, this.open.section);
    this.open = { timer: this.start(), section };
  }

  /** Call once per frame after the last pass has been encoded. */
  endFrame(): void {
    this.section('other');
    const pieces = this.frame;
    this.frame = [];
    Promise.all(pieces).then(
      (got) => {
        const good = got.filter((p) => p !== null);
        if (good.length === 0) { this.dropped++; return; }
        this.framesRead++;
        this.onFrame(sumSections(good));
      },
      (e: unknown) => { this.dropped++; this.lastError = String(e); },
    );
  }

  private start(): GPUTimer {
    const timer = this.spare.pop() ?? new GPUTimer(this.renderer);
    timer.begin();
    return timer;
  }

  private stop(timer: GPUTimer, section: PerfSection): void {
    this.passesSeen++;
    // No start: nothing was drawn in this part of the frame.
    this.frame.push(timer.end().then((t) => (t && t.start !== null && t.end !== null ? { section, start: t.start, end: t.end } : null)));
    this.spare.push(timer);
  }
}
