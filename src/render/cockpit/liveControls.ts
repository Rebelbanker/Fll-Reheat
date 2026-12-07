import {
  BoxGeometry, CanvasTexture, CylinderGeometry, Group, LinearFilter, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, SphereGeometry, type Material,
} from 'three';
import type { Panel } from './panel';

// Controls that move and lamps that change (build W1): the terrain-following and armament switches on the consoles. Everything else on the
// panels is painted once and merged; these are separate small objects so they can be turned and redrawn as the switches change.

/** A group sitting on a panel's face at (u, v), `w` metres proud, turned to the panel's own axes (x right, y up, z out of the face). */
function onPanel(panel: Panel, u: number, v: number, w = 0): Group {
  const g = new Group();
  g.position.copy(panel.at(u, v, w));
  g.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(panel.right, panel.up, panel.normal));
  return g;
}

export interface LiveToggle {
  group: Group;
  /** 1 = up, 0 = centre, -1 = down. */
  set(pos: 1 | 0 | -1): void;
}

/** A bat-handle toggle's lever. The base (and any guard) are painted by `panel.toggle(u, v, null, guard)`. */
export function liveToggle(panel: Panel, u: number, v: number, metal: Material): LiveToggle {
  const group = onPanel(panel, u, v, 0.005);
  const lever = new Group();
  const stem = new Mesh(new CylinderGeometry(0.0016, 0.0024, 0.02, 8).rotateX(Math.PI / 2), metal);
  stem.position.z = 0.01;
  const ball = new Mesh(new SphereGeometry(0.0026, 8, 6), metal);
  ball.position.z = 0.02;
  lever.add(stem, ball);
  group.add(lever);
  let last: number | null = null;
  return {
    group,
    set(pos) {
      if (pos === last) return;
      last = pos;
      // Rotating about the panel's right axis by -tilt leans the lever towards the panel's "up".
      lever.rotation.x = -pos * 0.42;
    },
  };
}

export interface LiveKnob {
  group: Group;
  /** Degrees clockwise from straight up. */
  set(angleDeg: number): void;
}

/** A round knob with a white index line. */
export function liveKnob(panel: Panel, u: number, v: number, r: number, h: number, knob: Material, white: Material): LiveKnob {
  const group = onPanel(panel, u, v, 0);
  const skirt = new Mesh(new CylinderGeometry(r * 1.12, r * 1.18, h * 0.35, 12).rotateX(Math.PI / 2), knob);
  skirt.position.z = h * 0.175;
  const cap = new Mesh(new CylinderGeometry(r * 0.86, r, h * 0.65, 12).rotateX(Math.PI / 2), knob);
  cap.position.z = h * 0.35 + h * 0.325;
  const index = new Mesh(new BoxGeometry(r * 0.16, r * 0.9, 0.0012), white);
  index.position.set(0, r * 0.45, h + 0.0004);
  group.add(skirt, cap, index);
  let last: number | null = null;
  return {
    group,
    set(angleDeg) {
      if (angleDeg === last) return;
      last = angleDeg;
      group.rotation.z = -(angleDeg * Math.PI) / 180;
    },
  };
}

export interface LiveLine { t: string; c?: string }

/** A small lit window on a panel that shows a few lines of words, redrawn only when they change. */
export class LiveText {
  readonly mesh: Mesh;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: CanvasTexture;
  private key = '';

  constructor(panel: Panel, u: number, v: number, readonly wM: number, readonly hM: number, private readonly ppm = 1400, private readonly bg = '#070503') {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(wM * ppm);
    canvas.height = Math.round(hM * ppm);
    this.ctx = canvas.getContext('2d')!;
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearFilter;
    this.texture.generateMipmaps = false;
    this.mesh = new Mesh(new PlaneGeometry(wM, hM), new MeshBasicMaterial({ map: this.texture, toneMapped: false }));
    const g = onPanel(panel, u, v, 0.0007);
    this.mesh.position.copy(g.position);
    this.mesh.quaternion.copy(g.quaternion);
    this.set([{ t: '' }]);
  }

  set(lines: LiveLine[], align: CanvasTextAlign = 'center', bgOverride?: string): void {
    const fillBg = bgOverride ?? this.bg;
    const key = fillBg + '|' + lines.map((l) => `${l.c ?? ''}${l.t}`).join('|') + align;
    if (key === this.key) return;
    this.key = key;
    const c = this.ctx;
    const W = c.canvas.width;
    const H = c.canvas.height;
    c.fillStyle = fillBg;
    c.fillRect(0, 0, W, H);
    c.strokeStyle = 'rgba(255,255,255,0.28)';
    c.lineWidth = 2;
    c.strokeRect(1, 1, W - 2, H - 2);
    const lh = H / lines.length;
    c.textBaseline = 'middle';
    c.textAlign = align;
    const basePx = Math.min(lh * 0.72, this.wM * this.ppm * 0.16);
    const fontAt = (px: number) => `700 ${Math.round(px)}px "Helvetica Neue", Arial, "DejaVu Sans Condensed", sans-serif`;
    lines.forEach((l, i) => {
      // A line that is too long for the window is made smaller until it fits, so no words are cut off at the edges.
      c.font = fontAt(basePx);
      const w = c.measureText(l.t).width;
      if (w > W - 16) c.font = fontAt((basePx * (W - 16)) / w);
      c.fillStyle = l.c ?? '#ffb347';
      c.fillText(l.t, align === 'center' ? W / 2 : align === 'left' ? 8 : W - 8, lh * (i + 0.5));
    });
    this.texture.needsUpdate = true;
  }
}

/** An invisible click target over a patch of panel. `token` is what `click` returns: a message, or `do:<action>` for the main loop to carry out. */
export function clickPad(panel: Panel, u: number, v: number, w: number, h: number, token: string | (() => string | null), label?: string): Mesh {
  const pick = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ visible: false }));
  const g = onPanel(panel, u, v, 0.012);
  pick.position.copy(g.position);
  pick.quaternion.copy(g.quaternion);
  pick.userData.click = () => (typeof token === 'string' ? token : token());
  if (label) pick.userData.label = label;
  return pick;
}
