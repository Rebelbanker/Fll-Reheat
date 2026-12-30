// Shared canvas drawing helpers for the cockpit's screens and dials.

export const CRT_GREEN = '#59ff8a';
export const CRT_DIM = 'rgba(89,255,138,0.45)';
export const CRT_BG = '#020a05';
export const MONO = '"DejaVu Sans Mono", Menlo, Consolas, "Courier New", monospace';
export const SANS = '"Helvetica Neue", "Arial Narrow", Arial, "DejaVu Sans Condensed", sans-serif';

export function font(ctx: CanvasRenderingContext2D, px: number, weight = 'bold', family = SANS): void {
  ctx.font = `${weight} ${Math.round(px)}px ${family}`;
}

export function text(ctx: CanvasRenderingContext2D, t: string, x: number, y: number, align: CanvasTextAlign = 'center', base: CanvasTextBaseline = 'middle'): void {
  ctx.textAlign = align;
  ctx.textBaseline = base;
  ctx.fillText(t, x, y);
}

export function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/** Text with a black box behind it (readouts on top of busy pictures). */
export function boxedText(ctx: CanvasRenderingContext2D, t: string, x: number, y: number, align: CanvasTextAlign, pad = 4, bg = '#000', border?: string): void {
  const w = ctx.measureText(t).width;
  const h = parseInt(ctx.font.match(/(\d+)px/)?.[1] ?? '16', 10);
  const x0 = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(x0 - pad, y - h / 2 - pad, w + 2 * pad, h + 2 * pad);
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 2;
    ctx.strokeRect(x0 - pad, y - h / 2 - pad, w + 2 * pad, h + 2 * pad);
  }
  ctx.restore();
  text(ctx, t, x, y, align);
}

/** A round dial face: dark face, white ticks every `minor` and labels at `labels` (value, text). Values map to angles via `angleOf` (radians clockwise from up). */
export function dialFace(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, ticks: number[], majors: Set<number>, labels: Array<[number, string]>, angleOf: (v: number) => number, title?: string): void {
  const g = ctx.createRadialGradient(cx, cy - r * 0.3, r * 0.1, cx, cy, r);
  g.addColorStop(0, '#1d2023');
  g.addColorStop(1, '#0c0d0f');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#eef0f2';
  ctx.fillStyle = '#eef0f2';
  for (const v of ticks) {
    const a = angleOf(v);
    const major = majors.has(v);
    const r0 = r * (major ? 0.8 : 0.87);
    ctx.lineWidth = major ? r * 0.035 : r * 0.02;
    line(ctx, cx + Math.sin(a) * r0, cy - Math.cos(a) * r0, cx + Math.sin(a) * r * 0.95, cy - Math.cos(a) * r * 0.95);
  }
  font(ctx, r * 0.2);
  for (const [v, t] of labels) {
    const a = angleOf(v);
    text(ctx, t, cx + Math.sin(a) * r * 0.62, cy - Math.cos(a) * r * 0.62);
  }
  if (title) {
    font(ctx, r * 0.13, '600');
    ctx.fillStyle = '#c9ced2';
    text(ctx, title, cx, cy + r * 0.38);
  }
}

/** A tapered needle from the centre at angle a (radians clockwise from up). */
export function needle(ctx: CanvasRenderingContext2D, cx: number, cy: number, a: number, len: number, w: number, color = '#f4f4f0', tail = 0.18): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(a);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-w / 2, len * tail);
  ctx.lineTo(w / 2, len * tail);
  ctx.lineTo(w * 0.18, -len);
  ctx.lineTo(-w * 0.18, -len);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#26292c';
  ctx.beginPath();
  ctx.arc(0, 0, w * 0.75, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** A soft glow behind CRT strokes. Call before drawing, `glowOff` after. */
export function glow(ctx: CanvasRenderingContext2D, color: string, blur: number): void {
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
}

export function glowOff(ctx: CanvasRenderingContext2D): void {
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
}

/** Faint horizontal scan lines and a vignette, so the screens read as CRTs rather than flat pictures. */
export function crtFinish(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.13)';
  for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.72);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
