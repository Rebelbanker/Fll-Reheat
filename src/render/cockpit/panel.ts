import {
  BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, LinearMipmapLinearFilter, Matrix4, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace,
  Vector3, BoxGeometry, CylinderGeometry, SphereGeometry, type Material,
} from 'three';
import { Collector, alongMatrix } from './geom';

// A flat cockpit panel: a painted face (a canvas texture with the labels, outlines, scales and screw heads drawn on it)
// plus the 3D things that stand proud of it (push buttons, knobs, toggle switches). Items are placed in the panel's own
// 2D coordinates in metres: u to the right and v up from the panel centre, w out of the face towards the pilot.

export const PANEL_GREY = '#2b2e32';
export const LABEL_WHITE = '#e9ecef';
const FONT = '"Helvetica Neue", "Arial Narrow", Arial, "DejaVu Sans Condensed", sans-serif';

export interface PanelMaterials {
  knob: Material;
  metal: Material;
  white: Material;
  red: Material;
  stripe: Material;
}

export interface PanelFrame {
  /** Centre of the face, eye frame. */
  center: Vector3;
  /** Panel's "right" and "up" directions (they need not be exactly square; up is corrected). */
  right: Vector3;
  up: Vector3;
}

export class Panel {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly matrix: Matrix4;
  readonly normal: Vector3;
  readonly right: Vector3;
  readonly up: Vector3;
  private raised: BufferGeometry[] = [];
  private extras: Array<{ geo: BufferGeometry; mat: keyof PanelMaterials; matrix: Matrix4 }> = [];

  constructor(readonly w: number, readonly h: number, frame: PanelFrame, readonly ppm = 1500, bg = PANEL_GREY) {
    this.right = frame.right.clone().normalize();
    this.normal = new Vector3().crossVectors(this.right, frame.up).normalize();
    this.up = new Vector3().crossVectors(this.normal, this.right).normalize();
    this.matrix = new Matrix4().makeBasis(this.right, this.up, this.normal).setPosition(frame.center);
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.max(8, Math.round(w * ppm));
    this.canvas.height = Math.max(8, Math.round(h * ppm));
    this.ctx = this.canvas.getContext('2d')!;
    const ctx = this.ctx;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    // A faint mottle so large areas do not look like flat plastic.
    for (let i = 0; i < (this.canvas.width * this.canvas.height) / 900; i++) {
      ctx.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.03)';
      ctx.fillRect(Math.random() * this.canvas.width, Math.random() * this.canvas.height, 2 + Math.random() * 6, 2 + Math.random() * 6);
    }
    // Edge highlight and shadow line, as panels are separate plates with a gap between them.
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = Math.max(2, ppm * 0.002);
    ctx.strokeRect(1, 1, this.canvas.width - 2, this.canvas.height - 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.strokeRect(ctx.lineWidth + 1, ctx.lineWidth + 1, this.canvas.width - 2 * ctx.lineWidth - 2, this.canvas.height - 2 * ctx.lineWidth - 2);
  }

  // ---- coordinates ----
  px(u: number): number { return (u + this.w / 2) * this.ppm; }
  py(v: number): number { return (this.h / 2 - v) * this.ppm; }
  uv(u: number, v: number): [number, number] { return [(u + this.w / 2) / this.w, (v + this.h / 2) / this.h]; }
  /** A point on (or w metres in front of) the face, in the eye frame. */
  at(u: number, v: number, w = 0): Vector3 { return new Vector3(u, v, w).applyMatrix4(this.matrix); }

  // ---- painting ----
  text(t: string, u: number, v: number, sizeM = 0.0065, opts: { color?: string; align?: CanvasTextAlign; weight?: string; base?: CanvasTextBaseline } = {}): void {
    const ctx = this.ctx;
    ctx.font = `${opts.weight ?? '600'} ${Math.round(sizeM * this.ppm)}px ${FONT}`;
    ctx.fillStyle = opts.color ?? LABEL_WHITE;
    ctx.textAlign = opts.align ?? 'center';
    ctx.textBaseline = opts.base ?? 'middle';
    ctx.fillText(t, this.px(u), this.py(v));
  }

  /** A thin outline box with a title set into its top edge, the usual way switch groups are marked. */
  group(u: number, v: number, w: number, h: number, title?: string, sizeM = 0.0052): void {
    const ctx = this.ctx;
    ctx.strokeStyle = 'rgba(233,236,239,0.75)';
    ctx.lineWidth = Math.max(1.5, this.ppm * 0.0009);
    const x0 = this.px(u - w / 2);
    const y0 = this.py(v + h / 2);
    if (!title) {
      ctx.strokeRect(x0, y0, w * this.ppm, h * this.ppm);
      return;
    }
    ctx.font = `600 ${Math.round(sizeM * this.ppm)}px ${FONT}`;
    const tw = ctx.measureText(title).width + sizeM * this.ppm;
    const cx = this.px(u);
    ctx.beginPath();
    ctx.moveTo(cx - tw / 2, y0);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0, y0 + h * this.ppm);
    ctx.lineTo(x0 + w * this.ppm, y0 + h * this.ppm);
    ctx.lineTo(x0 + w * this.ppm, y0);
    ctx.lineTo(cx + tw / 2, y0);
    ctx.stroke();
    this.text(title, u, v + h / 2, sizeM);
  }

  rect(u: number, v: number, w: number, h: number, fill: string, stroke?: string): void {
    const ctx = this.ctx;
    ctx.fillStyle = fill;
    ctx.fillRect(this.px(u - w / 2), this.py(v + h / 2), w * this.ppm, h * this.ppm);
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(1.5, this.ppm * 0.0008);
      ctx.strokeRect(this.px(u - w / 2), this.py(v + h / 2), w * this.ppm, h * this.ppm);
    }
  }

  /** Yellow and black warning stripes. */
  stripes(u: number, v: number, w: number, h: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.px(u - w / 2), this.py(v + h / 2), w * this.ppm, h * this.ppm);
    ctx.clip();
    ctx.fillStyle = '#e2b425';
    ctx.fillRect(this.px(u - w / 2), this.py(v + h / 2), w * this.ppm, h * this.ppm);
    ctx.fillStyle = '#141414';
    const step = 0.008 * this.ppm;
    for (let x = -h * this.ppm; x < w * this.ppm + h * this.ppm; x += step * 2) {
      ctx.beginPath();
      const bx = this.px(u - w / 2) + x;
      const by = this.py(v + h / 2);
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + step, by);
      ctx.lineTo(bx + step - h * this.ppm, by + h * this.ppm);
      ctx.lineTo(bx - h * this.ppm, by + h * this.ppm);
      ctx.fill();
    }
    ctx.restore();
  }

  /** A slotted fastener head. */
  screw(u: number, v: number, r = 0.0028): void {
    const ctx = this.ctx;
    const x = this.px(u);
    const y = this.py(v);
    const R = r * this.ppm;
    const g = ctx.createRadialGradient(x - R * 0.3, y - R * 0.3, R * 0.1, x, y, R);
    g.addColorStop(0, '#9aa0a6');
    g.addColorStop(1, '#3a3e42');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1b1d20';
    ctx.lineWidth = Math.max(1, R * 0.28);
    ctx.beginPath();
    ctx.moveTo(x - R * 0.7, y + R * 0.2);
    ctx.lineTo(x + R * 0.7, y - R * 0.2);
    ctx.stroke();
  }

  /** Fasteners in the four corners. */
  cornerScrews(inset = 0.007): void {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) this.screw(sx * (this.w / 2 - inset), sy * (this.h / 2 - inset));
  }

  /** Tick marks and labels round a rotary knob: `marks` are [angle in degrees clockwise from up, label]. */
  dial(u: number, v: number, r: number, marks: Array<[number, string]>, sizeM = 0.0045): void {
    const ctx = this.ctx;
    ctx.strokeStyle = LABEL_WHITE;
    ctx.lineWidth = Math.max(1.5, this.ppm * 0.0008);
    for (const [deg, label] of marks) {
      const a = (deg * Math.PI) / 180;
      const sx = Math.sin(a);
      const sy = Math.cos(a);
      ctx.beginPath();
      ctx.moveTo(this.px(u + sx * r), this.py(v + sy * r));
      ctx.lineTo(this.px(u + sx * (r + 0.003)), this.py(v + sy * (r + 0.003)));
      ctx.stroke();
      if (label) this.text(label, u + sx * (r + 0.008), v + sy * (r + 0.008), sizeM);
    }
  }

  // ---- 3D items ----
  /**
   * A raised push button whose top shows the panel art underneath it (so paint the button face first with `buttonFace`).
   * Its sides take the colour at the edge of that face.
   */
  button(u: number, v: number, bw: number, bh: number, depth = 0.004): void {
    const top: [number, number, number, number] = [...this.uv(u - bw / 2, v - bh / 2), ...this.uv(u + bw / 2, v + bh / 2)];
    const side = this.uv(u - bw / 2 + Math.min(bw, bh) * 0.08, v);
    this.raised.push(raisedBox(u, v, bw, bh, depth, top, side));
  }

  /** Paint a button top: dark rounded square with a label, optionally with a lamp colour bar. */
  buttonFace(u: number, v: number, bw: number, bh: number, label: string, opts: { sizeM?: number; color?: string; fill?: string; lines?: string[] } = {}): void {
    const ctx = this.ctx;
    const x = this.px(u - bw / 2);
    const y = this.py(v + bh / 2);
    ctx.fillStyle = opts.fill ?? '#1d1f22';
    ctx.fillRect(x, y, bw * this.ppm, bh * this.ppm);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = Math.max(1, this.ppm * 0.0006);
    ctx.strokeRect(x + 1, y + 1, bw * this.ppm - 2, bh * this.ppm - 2);
    const lines = opts.lines ?? (label ? [label] : []);
    const size = opts.sizeM ?? Math.min(0.0048, bh * 0.38);
    lines.forEach((t, i) => this.text(t, u, v + ((lines.length - 1) / 2 - i) * size * 1.15, size, { color: opts.color ?? LABEL_WHITE }));
  }

  /** A painted and raised push button in one go. */
  push(u: number, v: number, bw: number, bh: number, label: string, opts: { sizeM?: number; color?: string; fill?: string; lines?: string[]; depth?: number } = {}): void {
    this.buttonFace(u, v, bw, bh, label, opts);
    this.button(u, v, bw, bh, opts.depth ?? 0.004);
  }

  /** A round control knob with a white index line. `angleDeg` turns the index clockwise from straight up. */
  knob(u: number, v: number, r = 0.008, h = 0.012, angleDeg = 0, kind: 'round' | 'fluted' = 'fluted'): void {
    const base = this.at(u, v, 0);
    const n = this.normal;
    const seg = kind === 'fluted' ? 12 : 20;
    const skirt = new CylinderGeometry(r * 1.12, r * 1.18, h * 0.35, seg);
    this.extras.push({ geo: skirt, mat: 'knob', matrix: alongMatrix(base.clone().addScaledVector(n, h * 0.175), n) });
    const cap = new CylinderGeometry(r * 0.86, r, h * 0.65, seg);
    this.extras.push({ geo: cap, mat: 'knob', matrix: alongMatrix(base.clone().addScaledVector(n, h * 0.35 + h * 0.325), n) });
    const a = (angleDeg * Math.PI) / 180;
    const dirU = Math.sin(a);
    const dirV = Math.cos(a);
    const tip = this.at(u + dirU * r * 0.45, v + dirV * r * 0.45, h + 0.0004);
    const line = new BoxGeometry(r * 0.16, r * 0.9, 0.0012);
    const along = this.right.clone().multiplyScalar(dirU).addScaledVector(this.up, dirV);
    this.extras.push({ geo: line, mat: 'white', matrix: alongMatrix(tip, along, n) });
  }

  /** A bat-handle toggle switch. `pos` 1 = up, 0 = centre, -1 = down. Optional guard (red flip cover or striped). */
  toggle(u: number, v: number, pos: 1 | 0 | -1 | null = 1, guard?: 'red' | 'stripe'): void {
    const n = this.normal;
    const base = this.at(u, v, 0);
    this.extras.push({ geo: new CylinderGeometry(0.0055, 0.0062, 0.005, 6), mat: 'metal', matrix: alongMatrix(base.clone().addScaledVector(n, 0.0025), n) });
    // `pos` null leaves the lever off: the caller adds a moving one (see liveControls.ts).
    if (pos !== null) {
      const tilt = pos * 0.42;
      const dir = n.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(this.up, Math.sin(tilt));
      const lever = new CylinderGeometry(0.0016, 0.0024, 0.02, 8);
      this.extras.push({ geo: lever, mat: 'metal', matrix: alongMatrix(base.clone().addScaledVector(n, 0.005).addScaledVector(dir, 0.01), dir) });
      this.extras.push({ geo: new SphereGeometry(0.0026, 8, 6), mat: 'metal', matrix: alongMatrix(base.clone().addScaledVector(n, 0.005).addScaledVector(dir, 0.02), dir) });
    }
    if (guard) {
      const mat: keyof PanelMaterials = guard === 'red' ? 'red' : 'stripe';
      for (const s of [-1, 1]) {
        const plate = new BoxGeometry(0.0015, 0.026, 0.016);
        this.extras.push({ geo: plate, mat, matrix: alongMatrix(this.at(u + s * 0.0085, v, 0.008), this.up, n) });
      }
      const back = new BoxGeometry(0.018, 0.0015, 0.016);
      this.extras.push({ geo: back, mat, matrix: new Matrix4().makeBasis(this.right, this.up, n).setPosition(this.at(u, v - 0.013, 0.008)) });
    }
  }

  /** Something else proud of the face, given in panel coordinates (centre u, v, height above the face w) with its own geometry. */
  addLocal(geo: BufferGeometry, mat: keyof PanelMaterials, u: number, v: number, w: number): void {
    const m = new Matrix4().makeBasis(this.right, this.up, this.normal).setPosition(this.at(u, v, w));
    this.extras.push({ geo, mat, matrix: m });
  }

  /** Put the face, the raised buttons and the knobs and switches into the collector. */
  finish(c: Collector, mats: PanelMaterials, maxAnisotropy = 4): MeshStandardMaterial {
    const tex = new CanvasTexture(this.canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    tex.minFilter = LinearMipmapLinearFilter;
    const emissiveMap = buildBacklitLegendTexture(this.canvas, maxAnisotropy);
    const mat = new MeshStandardMaterial({
      map: tex,
      roughness: 0.82,
      metalness: 0.05,
      ...(emissiveMap ? { emissiveMap, emissive: new Color('#ffad58'), emissiveIntensity: 0 } : {}),
    });
    const face = new PlaneGeometry(this.w, this.h);
    c.add(face, mat, this.matrix);
    for (const g of this.raised) c.add(g, mat, this.matrix);
    for (const e of this.extras) c.add(e.geo, mats[e.mat], e.matrix);
    return mat;
  }
}

/** Extract high-luminance painted panel labels/scales/outlines into a companion night-backlighting emissive mask texture. */
function buildBacklitLegendTexture(src: HTMLCanvasElement, maxAnisotropy: number): CanvasTexture | null {
  try {
    const ctx = src.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return null;
    const img = ctx.getImageData(0, 0, src.width, src.height);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = src.width;
    outCanvas.height = src.height;
    const octx = outCanvas.getContext('2d');
    if (!octx) return null;
    const dst = octx.createImageData(src.width, src.height);
    const s = img.data;
    const d = dst.data;
    for (let i = 0; i < s.length; i += 4) {
      const r = s[i]!;
      const g = s[i + 1]!;
      const b = s[i + 2]!;
      const peak = Math.max(r, g, b);
      const t = Math.max(0, Math.min(1, (peak - 128) / 88));
      const w = t * t * (3 - 2 * t);
      d[i] = Math.round(r * w);
      d[i + 1] = Math.round(g * w);
      d[i + 2] = Math.round(b * w);
      d[i + 3] = 255;
    }
    octx.putImageData(dst, 0, 0);
    const tex = new CanvasTexture(outCanvas);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = maxAnisotropy;
    tex.minFilter = LinearMipmapLinearFilter;
    return tex;
  } catch {
    return null;
  }
}

/** A box standing on the face (local coordinates), top textured with uv rectangle `top`, sides a single uv point. */
function raisedBox(u: number, v: number, w: number, h: number, depth: number, top: [number, number, number, number], side: [number, number]): BufferGeometry {
  const x0 = u - w / 2;
  const x1 = u + w / 2;
  const y0 = v - h / 2;
  const y1 = v + h / 2;
  const z = depth;
  const pos: number[] = [];
  const uv: number[] = [];
  const tri = (a: number[], b: number[], c: number[], ta: number[], tb: number[], tc: number[]) => {
    pos.push(...a, ...b, ...c);
    uv.push(...ta, ...tb, ...tc);
  };
  const [u0, v0, u1, v1] = top;
  // top
  tri([x0, y0, z], [x1, y0, z], [x1, y1, z], [u0, v0], [u1, v0], [u1, v1]);
  tri([x0, y0, z], [x1, y1, z], [x0, y1, z], [u0, v0], [u1, v1], [u0, v1]);
  // sides
  const s = side;
  const sides: Array<[number[], number[]]> = [
    [[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]],
  ];
  for (const [[ax, ay], [bx, by]] of sides) {
    tri([ax!, ay!, 0], [bx!, by!, 0], [bx!, by!, z], s, s, s);
    tri([ax!, ay!, 0], [bx!, by!, z], [ax!, ay!, z], s, s, s);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
