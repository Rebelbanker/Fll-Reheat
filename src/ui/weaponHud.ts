import { Vector3, type PerspectiveCamera } from 'three';
import { DEG, add, angleBetween, length, qRotate, scale, sub, PLAYER, type BomberStatus, type Engagement, type Vec3 } from '../sim';
import { toThree } from '../render/frames';

// The weapons symbols over the view (build W3), drawn on a transparent canvas in screen pixels so they work in every camera:
//  - a box round the target picked with T, its name and distance (an arrow at the edge of the screen when it is off screen);
//  - the Sidewinder's seeker circle where the seeker on the rail is looking: dashed while it searches, solid with a diamond once locked;
//  - a small mark on each missile in flight;
//  - a status line: weapon and count, what the seeker is doing, what to press next.

const GREEN = '#7dff8a';
const AMBER = '#ffcc4d';
const RED = '#ff6b5e';
const WHITE = '#e8eef5';

export function seekerWords(mode: string, reason: string): string {
  if (mode === 'tracking') return 'LOCKED';
  if (mode === 'decoyed') return reason === 'sun' ? 'ON THE SUN' : reason === 'flare' ? 'ON A FLARE' : reason === 'chaff' ? 'ON CHAFF' : 'DECOYED';
  if (mode === 'memory') return 'MEMORY';
  if (mode === 'lost') return 'LOST';
  return 'SEARCHING';
}

export class WeaponHud {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly v = new Vector3();
  private readonly fwd = new Vector3();
  private dpr = 1;

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'weaponhud';
    this.canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:4';
    parent.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.resize();
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(window.innerWidth * this.dpr);
    this.canvas.height = Math.round(window.innerHeight * this.dpr);
  }

  /** Screen position (CSS pixels) of a sim-world point, and whether it is in front of the camera. */
  private project(p: Vec3, camera: PerspectiveCamera): { x: number; y: number; front: boolean } {
    toThree(p, this.v);
    camera.getWorldDirection(this.fwd);
    const front = this.v.clone().sub(camera.position).dot(this.fwd) > 0;
    this.v.project(camera);
    return { x: ((this.v.x + 1) / 2) * window.innerWidth, y: ((1 - this.v.y) / 2) * window.innerHeight, front };
  }

  /**
   * `inCockpit`: the head-up display on the glass draws the bombing sight itself (the pipper and the box on the ground target, held at the edge of the
   * glass when they fall off it), so this screen layer leaves them out; drawn here they sat on the instrument panel, outside the head-up display.
   * It also leaves out the Sidewinder seeker circle: in the cockpit that sat as a dotted circle round the head-up display's waterline mark (A4). The
   * seeker's state is still in the status words along the bottom.
   */
  draw(eng: Engagement | null, camera: PerspectiveCamera, hidden: boolean, bomber?: BomberStatus, inCockpit = false): void {
    const c = this.ctx;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, window.innerWidth, window.innerHeight);
    if (!eng || hidden) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const me = eng.b.entity('me');
    if (!me) return;
    c.lineWidth = 1.6;
    c.font = '12px ui-monospace, Menlo, Consolas, monospace';
    c.shadowColor = 'rgba(0,0,0,0.85)';
    c.shadowBlur = 3;

    // The picked target.
    const t = eng.target(eng.designatedId);
    if (t && !t.down) {
      const p = this.project(t.entity.pos, camera);
      const r = length(sub(t.entity.pos, me.pos));
      const label = `${t.data.name}  ${(r / 1000).toFixed(1)} km${t.fall ? '  DESTROYED' : t.damage && t.damage.enginesOut.length ? `  ${t.damage.enginesOut.length} engine${t.damage.enginesOut.length > 1 ? 's' : ''} out` : ''}`;
      const col = t.fall ? RED : AMBER;
      c.strokeStyle = col;
      c.fillStyle = col;
      const onScreen = p.front && p.x > 0 && p.x < W && p.y > 0 && p.y < H;
      if (onScreen) {
        const s = 14;
        c.strokeRect(p.x - s, p.y - s, 2 * s, 2 * s);
        c.fillText(label, p.x + s + 6, p.y - s + 10);
      } else {
        // An arrow at the edge of the screen pointing the way to turn.
        let dx = p.x - W / 2;
        let dy = p.y - H / 2;
        if (!p.front) { dx = -dx; dy = -dy; }
        const k = Math.min((W / 2 - 40) / Math.max(Math.abs(dx), 1e-6), (H / 2 - 40) / Math.max(Math.abs(dy), 1e-6));
        const ex = W / 2 + dx * k;
        const ey = H / 2 + dy * k;
        const a = Math.atan2(dy, dx);
        c.beginPath();
        c.moveTo(ex + Math.cos(a) * 14, ey + Math.sin(a) * 14);
        c.lineTo(ex + Math.cos(a + 2.5) * 12, ey + Math.sin(a + 2.5) * 12);
        c.lineTo(ex + Math.cos(a - 2.5) * 12, ey + Math.sin(a - 2.5) * 12);
        c.closePath();
        c.fill();
        c.fillText(label, Math.min(Math.max(ex - 60, 8), W - 220), ey + (ey > H / 2 ? -18 : 26));
      }
    }

    // The seeker circle on the rail.
    const rail = eng.rail;
    if (rail && !inCockpit) {
      const look = add(me.pos, scale(rail.state.pointing, 3000));
      const p = this.project(look, camera);
      const locked = rail.state.mode === 'tracking';
      const decoyed = rail.state.mode === 'decoyed';
      if (p.front) {
        c.strokeStyle = locked ? GREEN : decoyed ? RED : WHITE;
        c.setLineDash(locked || decoyed ? [] : [4, 4]);
        c.beginPath();
        c.arc(p.x, p.y, 18, 0, Math.PI * 2);
        c.stroke();
        c.setLineDash([]);
        if (locked) {
          c.beginPath();
          c.moveTo(p.x, p.y - 7); c.lineTo(p.x + 7, p.y); c.lineTo(p.x, p.y + 7); c.lineTo(p.x - 7, p.y); c.closePath();
          c.stroke();
        }
      }
    }

    // The bombing sight (W1): the pipper where a bomb released now would land, and a box on the ground target picked with E.
    const dropping = bomber && bomber.trigger === 'ground' && bomber.bomb !== null && !eng.strikePlayer().weightOnWheels;
    if (bomber && dropping && !inCockpit) {
      const col = bomber.armed ? GREEN : AMBER;
      c.strokeStyle = col;
      c.fillStyle = col;
      if (bomber.target && !bomber.target.destroyed) {
        const p = this.project(bomber.target.pos, camera);
        if (p.front && p.x > 0 && p.x < W && p.y > 0 && p.y < H) {
          c.strokeRect(p.x - 12, p.y - 12, 24, 24);
          c.fillText(`${bomber.target.name}  ${(bomber.target.rangeM / 1000).toFixed(1)} km`, p.x + 18, p.y - 6);
        }
      }
      if (bomber.pipper) {
        const p = this.project(bomber.pipper.pos, camera);
        if (p.front) {
          c.setLineDash(bomber.armed ? [] : [4, 4]);
          c.beginPath();
          c.arc(p.x, p.y, 16, 0, Math.PI * 2);
          c.stroke();
          c.beginPath();
          c.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
          c.fill();
          c.setLineDash([]);
          c.fillText(`${bomber.pipper.timeS.toFixed(0)} s`, p.x + 22, p.y + 4);
        }
      }
    }
    // Bombs falling: a small mark on each.
    if (eng.strike.bombs.length) {
      c.strokeStyle = WHITE;
      for (const b of eng.strike.bombs) {
        const p = this.project(b.st.pos, camera);
        if (!p.front) continue;
        c.beginPath();
        c.arc(p.x, p.y, 4, 0, Math.PI * 2);
        c.stroke();
      }
    }

    // Missiles in flight.
    for (const m of eng.missiles) {
      const p = this.project(m.st.pos, camera);
      if (!p.front) continue;
      const mode = m.seeker.state.mode;
      c.strokeStyle = mode === 'tracking' ? GREEN : mode === 'memory' ? AMBER : RED;
      c.beginPath();
      c.arc(p.x, p.y, 5, 0, Math.PI * 2);
      c.stroke();
    }

    // Status line, above the throttle bar.
    const lines: Array<{ text: string; col: string }> = [];
    const aa = eng.airToAir();
    const sel = aa.find((w) => w.id === eng.selected);
    if (sel && rail) {
      const words = seekerWords(rail.state.mode, rail.state.reason);
      let hint = '';
      const nose = qRotate(me.q, { x: 1, y: 0, z: 0 });
      if (!t) hint = ' · T picks a target';
      else if (rail.state.mode === 'search') {
        const off = angleBetween(nose, sub(t.entity.pos, me.pos)) / DEG;
        const why = rail.last?.obs.blocked;
        hint = off > rail.spec.gimbalDeg ? ` · target ${off.toFixed(0)}° off the nose (seeker turns ${rail.spec.gimbalDeg}°)` : why ? ` · ${why === 'terrain' ? 'hidden by the ground' : why === 'cloud' ? 'in cloud' : why === 'aspect' ? 'no heat it can see from here' : why}` : ' · signal too weak, get closer or behind it';
      } else if (rail.state.mode === 'tracking') hint = ' · Enter fires';
      lines.push({ text: `${sel.name} x${sel.count} · ${words}${hint}`, col: rail.state.mode === 'tracking' ? GREEN : rail.state.mode === 'decoyed' ? RED : WHITE });
    } else if (aa.length > 0) {
      lines.push({ text: `Backspace picks a Sidewinder (${aa.reduce((n, w) => n + w.count, 0)} left)${eng.targets.length && !t ? ' · T picks a target' : ''}`, col: WHITE });
    }
    for (const m of eng.missiles) {
      const tgt = eng.b.entity(m.seeker.targetId);
      const r = tgt ? length(sub(tgt.pos, m.st.pos)) : 0;
      lines.push({ text: `${m.weapon.name} in flight · ${seekerWords(m.seeker.state.mode, m.seeker.state.reason)} · ${(r / 1000).toFixed(1)} km · Mach ${m.st.mach.toFixed(1)}`, col: m.seeker.state.mode === 'tracking' ? GREEN : m.seeker.state.mode === 'memory' ? AMBER : RED });
    }
    // The bomber's words: what is picked and how it is set, then the terrain-following mode.
    if (bomber) {
      if (bomber.bomb) {
        const bay = bomber.bayDoor >= 0.98 ? 'BAY OPEN' : bomber.bayDoor > 0.02 ? 'BAY MOVING' : 'BAY SHUT';
        const hint = bomber.trigger === 'ground' ? (bomber.armed ? ' · Enter drops' : ' · M arms') : ' · \\ selects bombs';
        lines.push({
          text: `${bomber.bomb.name} x${bomber.bomb.count} · ${bomber.armed ? 'ARMED' : 'SAFE'} · ${bomber.fuze} fuze · ripple ${bomber.rippleWords}${bomber.ripple > 1 ? ` at ${bomber.rippleIntervalS} s` : ''} · ${bay}${hint}`,
          col: bomber.trigger === 'ground' ? (bomber.armed ? GREEN : AMBER) : WHITE,
        });
        if (bomber.queued > 0) lines.push({ text: `${bomber.queued} more to go in the ripple`, col: WHITE });
      }
      const t = bomber.tfr;
      if (t.mode === 'flyup') lines.push({ text: 'TERRAIN FOLLOWING: FLY UP', col: RED });
      else if (t.mode === 'on') lines.push({ text: `Terrain following ON · ${t.clearanceFt} ft · ${t.ride} ride (K off)`, col: GREEN });
      else if (t.mode === 'standby') lines.push({ text: `Terrain following waiting: ${t.reason}`, col: AMBER });
    }
    // Flares and chaff left (X and C drop them).
    if (eng.carries(PLAYER, 'flare') || eng.carries(PLAYER, 'chaff')) {
      const left = eng.countermeasuresLeft();
      lines.push({ text: `Flares ${left.flare} (X) · Chaff ${left.chaff} (C)`, col: left.flare === 0 || left.chaff === 0 ? AMBER : WHITE });
    }
    c.textAlign = 'center';
    lines.forEach((l, i) => {
      c.fillStyle = l.col;
      c.fillText(l.text, W / 2, H - 58 - (lines.length - 1 - i) * 16);
    });
    c.textAlign = 'left';
  }
}
