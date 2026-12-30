// Build C0: on-screen frame-time graph and GPU time per pass (`?perf=1`).
// Bottom-left box (clear of the flight data panels): a graph of the last 240 frame times (lines at 60 and 30 fps), frame time mean / 95th percentile /
// worst, the JavaScript time of the frame, the drawing size, draw calls, and, where the browser offers WebGPU timestamp
// queries, the GPU milliseconds of each pass against its budget (green within, amber close, red over).

import { FrameTimes, PERF_FRAME_TARGET_MS, PERF_SECTION_LABEL, type SectionTimes } from '../render/perfBudget';

export interface PerfOverlayInput {
  frames: FrameTimes;
  cpu: FrameTimes;
  gpu: SectionTimes | null;
  gpuNote: string | null;
  drawW: number;
  drawH: number;
  calls: number;
  triangles: number;
  tier: string;
}

const COLOR = { ok: '#8fe08f', near: '#ffc04d', over: '#ff6b6b' } as const;

export class PerfOverlay {
  private readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly text: HTMLDivElement;
  private lastText = 0;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'perf-overlay';
    Object.assign(this.root.style, {
      position: 'fixed', left: '8px', bottom: '30px', zIndex: '60', pointerEvents: 'none',
      background: 'rgba(0,0,0,0.62)', color: '#d8e8d8', font: '11px/1.35 ui-monospace, Menlo, Consolas, monospace',
      padding: '6px 8px', borderRadius: '4px', minWidth: '250px', maxWidth: '300px',
    } satisfies Partial<CSSStyleDeclaration>);
    this.canvas = document.createElement('canvas');
    this.canvas.width = 240;
    this.canvas.height = 56;
    this.canvas.style.display = 'block';
    this.text = document.createElement('div');
    this.root.append(this.canvas, this.text);
    parent.appendChild(this.root);
  }

  update(nowMs: number, d: PerfOverlayInput): void {
    this.drawGraph(d.frames);
    if (nowMs - this.lastText < 250) return;
    this.lastText = nowMs;
    const mean = d.frames.mean();
    const lines: string[] = [];
    lines.push(`<b>${mean > 0 ? (1000 / mean).toFixed(0) : '–'} fps</b>  frame ${mean.toFixed(1)} ms · p95 ${d.frames.percentile(95).toFixed(1)} · worst ${d.frames.worst().toFixed(1)}`);
    lines.push(`JS ${d.cpu.mean().toFixed(1)} ms · ${d.drawW}×${d.drawH} · ${d.tier}`);
    lines.push(`${d.calls} draw calls · ${(d.triangles / 1e6).toFixed(2)} M triangles`);
    if (d.gpu && d.gpu.framesMeasured > 0) {
      const total = d.gpu.totalMs();
      const tc = total > PERF_FRAME_TARGET_MS ? COLOR.over : total > PERF_FRAME_TARGET_MS * 0.8 ? COLOR.near : COLOR.ok;
      lines.push(`<span style="color:${tc}">GPU ${total.toFixed(2)} ms</span> (budget ${PERF_FRAME_TARGET_MS.toFixed(1)} at 4K Best)`);
      for (const r of d.gpu.snapshot()) {
        if (r.ms < 0.005 && r.section === 'other') continue;
        lines.push(`<span style="color:${COLOR[r.state]}">${r.ms.toFixed(2).padStart(5)}</span> / ${r.budgetMs.toFixed(1)}  ${PERF_SECTION_LABEL[r.section]}`);
      }
    } else {
      lines.push(`<span style="color:#aaa">GPU per pass: ${d.gpuNote ?? 'waiting for the first timings'}</span>`);
    }
    this.text.innerHTML = lines.join('<br>');
  }

  private drawGraph(frames: FrameTimes): void {
    const g = this.canvas.getContext('2d');
    if (!g) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const maxMs = 50;
    const y = (ms: number) => h - Math.min(ms, maxMs) / maxMs * h;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.05)';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(143,224,143,0.5)';
    g.beginPath(); g.moveTo(0, y(1000 / 60)); g.lineTo(w, y(1000 / 60)); g.stroke();
    g.strokeStyle = 'rgba(255,192,77,0.5)';
    g.beginPath(); g.moveTo(0, y(1000 / 30)); g.lineTo(w, y(1000 / 30)); g.stroke();
    const v = frames.values();
    const x0 = w - v.length;
    for (let i = 0; i < v.length; i++) {
      const ms = v[i]!;
      g.fillStyle = ms > 1000 / 30 ? COLOR.over : ms > 1000 / 55 ? COLOR.near : COLOR.ok;
      const top = y(ms);
      g.fillRect(x0 + i, top, 1, h - top);
    }
  }

  dispose(): void {
    this.root.remove();
  }
}
