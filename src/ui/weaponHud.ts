import { Vector3, type PerspectiveCamera } from 'three';
import { DEG, add, angleBetween, isCivilShip, isIdleBridge, length, qRotate, scale, sub, PLAYER, type BomberStatus, type Engagement, type PackageTotSnapshot, type Vec3 } from '../sim';
import { toThree } from '../render/frames';
import type { HudRealism } from '../mission/realism';

export interface WaypointMarker {
  label: string;
  pos: Vec3;
  color: string;
  primary?: boolean;
}

export interface WeaponHudOptions {
  hudMode?: HudRealism;
  waypoints?: readonly WaypointMarker[];
  /** Live Falcon 4.0–style Coordinated Package & Time-On-Target (TOT) telemetry banner. */
  packageTot?: PackageTotSnapshot | null;
}

export interface ClickableTarget {
  kind: 'air' | 'ground';
  id: string;
  name: string;
  x: number;
  y: number;
}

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
  private clickables: ClickableTarget[] = [];
  /** Bottom Y pixel of the unified top-center Nav/TOT strip (0 when hidden/not drawn). */
  topBarBottomPx = 0;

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

  /** Return the nearest on-screen target box within `radiusPx` of a mouse click (used for Arcade click-to-target). */
  pickAt(clientX: number, clientY: number, radiusPx = 30): ClickableTarget | null {
    let best: ClickableTarget | null = null;
    let bestD = radiusPx;
    for (const c of this.clickables) {
      const d = Math.hypot(c.x - clientX, c.y - clientY);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  private drawEdgeArrow(
    c: CanvasRenderingContext2D,
    p: { x: number; y: number; front: boolean },
    W: number,
    H: number,
    label: string,
    col: string,
  ): void {
    let dx = p.x - W / 2;
    let dy = p.y - H / 2;
    if (!p.front) { dx = -dx; dy = -dy; }
    const k = Math.min((W / 2 - 42) / Math.max(Math.abs(dx), 1e-6), (H / 2 - 42) / Math.max(Math.abs(dy), 1e-6));
    const ex = W / 2 + dx * k;
    const ey = H / 2 + dy * k;
    const a = Math.atan2(dy, dx);
    c.fillStyle = col;
    c.beginPath();
    c.moveTo(ex + Math.cos(a) * 14, ey + Math.sin(a) * 14);
    c.lineTo(ex + Math.cos(a + 2.5) * 11, ey + Math.sin(a + 2.5) * 11);
    c.lineTo(ex + Math.cos(a - 2.5) * 11, ey + Math.sin(a - 2.5) * 11);
    c.closePath();
    c.fill();
    c.fillText(label, Math.min(Math.max(ex - 64, 8), W - 230), ey + (ey > H / 2 ? -18 : 24));
  }

  private drawWaypoints(
    c: CanvasRenderingContext2D,
    waypoints: readonly WaypointMarker[],
    mePos: Vec3,
    meHeadingDeg: number,
    camera: PerspectiveCamera,
    W: number,
    H: number,
  ): { text: string; color: string } | null {
    let primaryCue: { text: string; color: string } | null = null;
    for (const wp of waypoints) {
      const p = this.project(wp.pos, camera);
      const dxW = wp.pos.x - mePos.x;
      const dyW = wp.pos.y - mePos.y;
      const distNm = Math.hypot(dxW, dyW) / 1852;
      const distText = distNm >= 10 ? `${distNm.toFixed(0)} NM` : `${distNm.toFixed(1)} NM`;
      const brgDeg = Math.round(((Math.atan2(dxW, dyW) / DEG) + 360) % 360) % 360;
      const brgStr = String(brgDeg).padStart(3, '0');
      const onScreen = p.front && p.x > 20 && p.x < W - 20 && p.y > 20 && p.y < H - 20;
      c.strokeStyle = wp.color;
      c.fillStyle = wp.color;

      if (onScreen) {
        const s = wp.primary ? 13 : 8;
        c.lineWidth = wp.primary ? 2.1 : 1.5;
        c.beginPath();
        c.moveTo(p.x, p.y - s);
        c.lineTo(p.x + s, p.y);
        c.lineTo(p.x, p.y + s);
        c.lineTo(p.x - s, p.y);
        c.closePath();
        c.stroke();
        if (wp.primary) {
          // Outer SF2-style corner cross-ticks on the active next waypoint
          c.beginPath();
          c.moveTo(p.x, p.y - s - 5); c.lineTo(p.x, p.y - s - 1);
          c.moveTo(p.x, p.y + s + 1); c.lineTo(p.x, p.y + s + 5);
          c.moveTo(p.x - s - 5, p.y); c.lineTo(p.x - s - 1, p.y);
          c.moveTo(p.x + s + 1, p.y); c.lineTo(p.x + s + 5, p.y);
          c.stroke();
          c.fillText(`WPT · ${wp.label}`, p.x + s + 8, p.y - 1);
          c.fillText(`${distText} · BRG ${brgStr}°`, p.x + s + 8, p.y + 13);
        } else {
          c.fillText(`${wp.label}  ${distText}`, p.x + s + 6, p.y + 4);
        }
        c.lineWidth = 1.6;
      } else if (wp.primary) {
        this.drawEdgeArrow(c, p, W, H, `WPT · ${wp.label}  ${distText}`, wp.color);
      }

      if (wp.primary) {
        let rel = ((brgDeg - meHeadingDeg + 540) % 360) - 180;
        if (Math.abs(rel) < 0.5) rel = 0;
        const steer = Math.abs(rel) <= 6
          ? '▲ ON COURSE'
          : rel < 0
            ? `◄ L ${Math.round(Math.abs(rel))}°`
            : `R ${Math.round(rel)}° ►`;
        primaryCue = {
          text: `◆ ${wp.label} · ${distText} · ${brgStr}° · ${steer}`,
          color: wp.color,
        };
      }
    }
    return primaryCue;
  }

  private drawTopBar(
    c: CanvasRenderingContext2D,
    W: number,
    wptCue: { text: string; color: string } | null,
    pkg: PackageTotSnapshot | null | undefined,
  ): void {
    let pkgCue: { text: string; color: string } | null = null;
    if (pkg) {
      const absTot = Math.round(Math.abs(pkg.timeToTotS));
      const totSign = pkg.timeToTotS >= 0 ? '-' : '+';
      const totStr = `${totSign}${String(Math.floor(absTot / 60)).padStart(2, '0')}:${String(absTot % 60).padStart(2, '0')}`;
      const dSec = Math.round(pkg.deltaS);
      const deltaTag = pkg.windowState === 'WINDOW OPEN'
        ? 'SEAD WINDOW OPEN'
        : pkg.windowState === 'TOT PASSED'
          ? 'TOT PASSED'
          : `${dSec >= 0 ? '+' : ''}${dSec}s ${pkg.windowState}`;
      const seadTag = pkg.seadSuppressLeftS > 0
        ? ` · ${pkg.seadCallsign ?? 'SEAD'}: SAMs SUPPRESSED ${Math.ceil(pkg.seadSuppressLeftS)}s`
        : pkg.seadCallsign
          ? ` · ${pkg.seadCallsign}: ${pkg.seadPhase}`
          : '';
      const barCol = pkg.windowState === 'WINDOW OPEN' || pkg.windowState === 'ON TIME'
        ? GREEN
        : pkg.windowState === 'EARLY' || (pkg.windowState === 'LATE' && dSec < 60)
          ? AMBER
          : RED;
      pkgCue = {
        text: `PKG ${pkg.packageNumber} · TOT ${totStr} · REQ ${pkg.requiredSpeedKt} KT [${deltaTag}]${seadTag}`,
        color: barCol,
      };
    }

    if (!wptCue && !pkgCue) {
      this.topBarBottomPx = 0;
      return;
    }

    c.save();
    c.font = '700 11.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    c.shadowBlur = 0;
    const by = 10;
    const pillH = 24;

    if (wptCue && pkgCue) {
      const w1 = c.measureText(wptCue.text).width;
      const w2 = c.measureText(pkgCue.text).width;
      const sepW = 20;
      const totalW = w1 + sepW + w2 + 24;
      if (totalW <= W - 32) {
        const bx = (W - totalW) / 2;
        c.fillStyle = 'rgba(6, 14, 22, 0.78)';
        c.strokeStyle = 'rgba(130, 195, 240, 0.42)';
        c.lineWidth = 1.2;
        c.beginPath();
        c.roundRect(bx, by, totalW, pillH, 6);
        c.fill();
        c.stroke();
        c.textAlign = 'left';
        c.fillStyle = wptCue.color;
        c.fillText(wptCue.text, bx + 12, by + 16);
        c.fillStyle = 'rgba(180, 205, 225, 0.45)';
        c.fillText('│', bx + 12 + w1 + 6, by + 16);
        c.fillStyle = pkgCue.color;
        c.fillText(pkgCue.text, bx + 12 + w1 + sepW, by + 16);
        this.topBarBottomPx = by + pillH;
      } else {
        // Stack neatly onto two non-overlapping rows on narrow viewports
        const bw1 = Math.min(W - 24, w1 + 22);
        const bx1 = (W - bw1) / 2;
        c.fillStyle = 'rgba(6, 14, 22, 0.78)';
        c.strokeStyle = wptCue.color + 'aa';
        c.lineWidth = 1.2;
        c.beginPath();
        c.roundRect(bx1, by, bw1, pillH, 6);
        c.fill();
        c.stroke();
        c.textAlign = 'center';
        c.fillStyle = wptCue.color;
        c.fillText(wptCue.text, W / 2, by + 16);

        const by2 = by + pillH + 4;
        const bw2 = Math.min(W - 24, w2 + 22);
        const bx2 = (W - bw2) / 2;
        c.fillStyle = 'rgba(6, 14, 22, 0.78)';
        c.strokeStyle = pkgCue.color + 'aa';
        c.beginPath();
        c.roundRect(bx2, by2, bw2, pillH, 6);
        c.fill();
        c.stroke();
        c.fillStyle = pkgCue.color;
        c.fillText(pkgCue.text, W / 2, by2 + 16);
        this.topBarBottomPx = by2 + pillH;
      }
    } else {
      const only = (wptCue ?? pkgCue)!;
      const bw = Math.min(W - 24, c.measureText(only.text).width + 24);
      const bx = (W - bw) / 2;
      c.fillStyle = 'rgba(6, 14, 22, 0.76)';
      c.strokeStyle = only.color + 'aa';
      c.lineWidth = 1.2;
      c.beginPath();
      c.roundRect(bx, by, bw, pillH, 6);
      c.fill();
      c.stroke();
      c.textAlign = 'center';
      c.fillStyle = only.color;
      c.fillText(only.text, W / 2, by + 16);
      this.topBarBottomPx = by + pillH;
    }
    c.restore();
  }

  /**
   * `inCockpit`: in SF2 Standard mode, the cockpit glass HUD draws the bombing sight & seeker circle so this layer leaves them out.
   * `opts.hudMode === 'instruments-only'`: suppresses all 2D screen overlays/boxes/status lines (pure cockpit instruments).
   * `opts.hudMode === 'arcade'`: shows SF2-style floating target boxes for nearby hostiles & designated targets (even in cockpit) plus click-to-target.
   */
  draw(eng: Engagement | null, camera: PerspectiveCamera, hidden: boolean, bomber?: BomberStatus, inCockpit = false, opts: WeaponHudOptions = {}): void {
    const c = this.ctx;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, window.innerWidth, window.innerHeight);
    this.clickables.length = 0;
    if (!eng || hidden) {
      this.topBarBottomPx = 0;
      return;
    }
    const W = window.innerWidth;
    const H = window.innerHeight;
    const me = eng.b.entity('me');
    if (!me) {
      this.topBarBottomPx = 0;
      return;
    }
    const hudMode: HudRealism = opts.hudMode ?? 'normal';
    const arcade = hudMode === 'arcade';
    c.lineWidth = 1.6;
    c.font = '12px ui-monospace, Menlo, Consolas, monospace';
    c.shadowColor = 'rgba(0,0,0,0.85)';
    c.shadowBlur = 3;

    // 3D-projected Waypoint / Objective diamonds (when Waypoints = 'full').
    let wptCue: { text: string; color: string } | null = null;
    if (opts.waypoints && opts.waypoints.length > 0) {
      const nose = qRotate(me.q, { x: 1, y: 0, z: 0 });
      const meHeadingDeg = ((Math.atan2(nose.x, nose.y) / DEG) + 360) % 360;
      wptCue = this.drawWaypoints(c, opts.waypoints, me.pos, meHeadingDeg, camera, W, H);
    }

    // Instruments Only: zero magic target boxes, missile dots, seeker overlays or bottom weapon status lines.
    if (hudMode === 'instruments-only') {
      if (wptCue) this.drawTopBar(c, W, wptCue, null);
      else this.topBarBottomPx = 0;
      return;
    }

    this.drawTopBar(c, W, wptCue, opts.packageTot);

    // Arcade non-HUD target boxes for nearby un-designated hostiles (click any box or press T/E to select).
    if (arcade) {
      for (const at of eng.targets) {
        if (at.down || at.id === eng.designatedId) continue;
        const r = length(sub(at.entity.pos, me.pos));
        if (r > 75_000) continue;
        const p = this.project(at.entity.pos, camera);
        if (!p.front || p.x < 12 || p.x > W - 12 || p.y < 12 || p.y > H - 12) continue;
        const col = at.team === 'blue' ? '#66d9ff' : 'rgba(255,115,96,0.82)';
        c.strokeStyle = col;
        c.fillStyle = col;
        c.strokeRect(p.x - 9, p.y - 9, 18, 18);
        c.fillText(`${at.data.name.split(' ')[0]} ${(r / 1852).toFixed(0)}NM`, p.x + 12, p.y + 4);
        if (at.team !== 'blue') this.clickables.push({ kind: 'air', id: at.id, name: at.data.name, x: p.x, y: p.y });
      }
      // Show up to 10 nearest live ground/naval targets within 28 NM in Arcade mode.
      const desUid = eng.strike.designatedUid;
      const nearbyGround = eng.strike.ground
        .filter((g) => !g.destroyed && !g.type.scoring && !isIdleBridge(g) && g.uid !== desUid)
        .map((g) => ({ g, r: length(sub(g.pos, me.pos)) }))
        .filter((x) => x.r < 52_000)
        .sort((a, b) => a.r - b.r)
        .slice(0, 10);
      for (const { g, r } of nearbyGround) {
        const p = this.project(g.pos, camera);
        if (!p.front || p.x < 12 || p.x > W - 12 || p.y < 12 || p.y > H - 12) continue;
        const col = isCivilShip(g) ? 'rgba(214,224,230,0.8)' : g.type.kind === 'sam' || g.type.kind === 'ship' ? 'rgba(255,140,84,0.82)' : 'rgba(255,204,77,0.72)';
        c.strokeStyle = col;
        c.fillStyle = col;
        c.strokeRect(p.x - 8, p.y - 8, 16, 16);
        c.fillText(`${g.type.name} ${(r / 1852).toFixed(1)}NM`, p.x + 11, p.y + 4);
        this.clickables.push({ kind: 'ground', id: g.uid, name: g.type.name, x: p.x, y: p.y });
      }
    }

    // The picked air target.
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
        if (arcade) this.clickables.push({ kind: 'air', id: t.id, name: t.data.name, x: p.x, y: p.y });
      } else {
        this.drawEdgeArrow(c, p, W, H, label, col);
      }
    }

    // In Arcade mode, also always box + edge-arrow the designated ground/naval target (even in cockpit or before selecting bombs).
    if (arcade && bomber?.target && !bomber.target.destroyed) {
      const gt = bomber.target;
      const p = this.project(gt.pos, camera);
      const label = `TGT: ${gt.name}  ${(gt.rangeM / 1852).toFixed(1)} NM`;
      const col = bomber.armed ? GREEN : AMBER;
      c.strokeStyle = col;
      c.fillStyle = col;
      const onScreen = p.front && p.x > 0 && p.x < W && p.y > 0 && p.y < H;
      if (onScreen) {
        c.strokeRect(p.x - 13, p.y - 13, 26, 26);
        c.fillText(label, p.x + 17, p.y - 6);
        this.clickables.push({ kind: 'ground', id: gt.uid, name: gt.name, x: p.x, y: p.y });
      } else {
        this.drawEdgeArrow(c, p, W, H, label, col);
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

    // The bombing / standoff A/G sight: pipper for bombs, target lock diamond/box for designated ground/ship target (E / WSO).
    const agActive = bomber && bomber.trigger === 'ground' && (bomber.bomb !== null || bomber.agMissile !== null) && !eng.strikePlayer().weightOnWheels;
    if (bomber && agActive && !inCockpit) {
      const agm = bomber.agMissile;
      const col = agm ? (agm.locked && bomber.armed ? GREEN : AMBER) : (bomber.armed ? GREEN : AMBER);
      c.strokeStyle = col;
      c.fillStyle = col;
      const boxPos = agm?.targetPos ?? (bomber.target && !bomber.target.destroyed ? bomber.target.pos : null);
      const boxName = agm?.targetName ?? bomber.target?.name ?? null;
      const boxRangeM = agm?.targetPos ? agm.rangeM : (bomber.target?.rangeM ?? 0);
      if (boxPos && boxName) {
        const p = this.project(boxPos, camera);
        if (p.front && p.x > 0 && p.x < W && p.y > 0 && p.y < H) {
          c.strokeRect(p.x - 14, p.y - 14, 28, 28);
          if (agm?.locked) {
            c.beginPath();
            c.moveTo(p.x, p.y - 9); c.lineTo(p.x + 9, p.y); c.lineTo(p.x, p.y + 9); c.lineTo(p.x - 9, p.y); c.closePath();
            c.stroke();
          }
          const tag = agm ? (agm.locked ? 'LOCK' : 'SRCH') : 'TGT';
          c.fillText(`${tag} · ${boxName.split(' (')[0]}  ${(boxRangeM / 1852).toFixed(1)} NM`, p.x + 18, p.y - 6);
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

    // Missiles in flight (friendly = green/amber/red by seeker mode; hostile inbound = red warning ring).
    for (const m of eng.missiles) {
      const p = this.project(m.st.pos, camera);
      if (!p.front) continue;
      if (m.team === 'red') {
        c.strokeStyle = RED;
        c.beginPath();
        c.arc(p.x, p.y, 6, 0, Math.PI * 2);
        c.stroke();
      } else {
        const mode = m.seeker.state.mode;
        c.strokeStyle = mode === 'tracking' ? GREEN : mode === 'memory' ? AMBER : RED;
        c.beginPath();
        c.arc(p.x, p.y, 5, 0, Math.PI * 2);
        c.stroke();
      }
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
      lines.push({ text: `Backspace picks an A/A missile (${aa.reduce((n, w) => n + w.count, 0)} left)${eng.targets.length && !t ? ' · T picks a target' : ''}`, col: WHITE });
    }
    if (bomber?.dlz) {
      const d = bomber.dlz;
      const zWord = d.zone === 'ne' ? 'IN NEZ' : d.zone === 'max' ? 'IN RANGE' : d.zone === 'min' ? 'MIN RANGE' : 'OUT OF RANGE';
      const zCol = d.zone === 'ne' ? GREEN : d.zone === 'max' ? AMBER : d.zone === 'min' ? RED : WHITE;
      lines.push({
        text: `${d.weaponLabel} DLZ · ${zWord} · Rmax ${(d.rMaxM / 1000).toFixed(1)} km · NEZ ${(d.rNeM / 1000).toFixed(1)} km · TTI ${Math.round(d.tofS)}s`,
        col: zCol,
      });
    }
    if (bomber?.activeMissile) {
      const am = bomber.activeMissile;
      const crankTxt = am.needsIllum
        ? ` · Crank ${Math.round(am.offBoresightDeg)}°/${Math.round(am.gimbalLimitDeg)}°${am.gimbalWarn ? ' · GIMBAL WARN' : ''}`
        : '';
      lines.push({
        text: `LIVE ${am.weaponLabel} · ${am.phase} · TTI ${Math.max(0, Math.round(am.ttiS))}s${crankTxt}`,
        col: am.gimbalWarn ? AMBER : GREEN,
      });
    }
    for (const m of eng.missiles) {
      if (m.team === 'red') {
        if (m.seeker.targetId !== 'me') continue;
        const r = length(sub(me.pos, m.st.pos));
        lines.push({
          text: `WARNING: ${m.weapon.name} INBOUND · ${(r / 1000).toFixed(1)} km · Mach ${m.st.mach.toFixed(1)}`,
          col: RED,
        });
      } else if (m.shooterId) {
        // Friendly AI escort missile (e.g. RAF Lightning F.6 Red Top / AIM-9L) — don't clutter player's own rail status
        continue;
      } else if (m.groundTargetPos) {
        const r = length(sub(m.groundTargetPos, m.st.pos));
        const tgtLabel = m.groundTargetName ? ` → ${m.groundTargetName.split(' (')[0]}` : '';
        const modeTxt = m.seeker.state.mode === 'tracking' ? (m.weapon.class === 'ashm' ? 'active radar lock' : 'homing') : m.seeker.state.reason;
        lines.push({
          text: `${m.weapon.name} in flight · ${modeTxt}${tgtLabel} · ${(r / 1000).toFixed(1)} km · Mach ${m.st.mach.toFixed(1)}`,
          col: m.seeker.state.mode === 'tracking' ? GREEN : AMBER,
        });
      } else {
        const tgt = eng.b.entity(m.seeker.targetId);
        const r = tgt ? length(sub(tgt.pos, m.st.pos)) : 0;
        lines.push({ text: `${m.weapon.name} in flight · ${seekerWords(m.seeker.state.mode, m.seeker.state.reason)} · ${(r / 1000).toFixed(1)} km · Mach ${m.st.mach.toFixed(1)}`, col: m.seeker.state.mode === 'tracking' ? GREEN : m.seeker.state.mode === 'memory' ? AMBER : RED });
      }
    }
    // The bomber's words: what is picked and how it is set, then the terrain-following mode.
    if (bomber) {
      if (bomber.agMissile) {
        const agm = bomber.agMissile;
        const hint = bomber.trigger === 'ground'
          ? (!bomber.armed ? ' · M arms' : agm.locked ? ' · Enter fires' : ' · E cycles target')
          : ' · \\ selects A/G';
        const cue = agm.cueText || (agm.locked ? 'LOCKED' : 'SEARCHING');
        const bayNote = agm.inBay > 0 || bomber.bayDoor > 0.02
          ? ` · ${agm.inBay > 0 ? `${agm.inBay} in bay · ` : ''}${bomber.bayDoor >= 0.98 ? 'BAY OPEN' : bomber.bayDoor > 0.02 ? 'BAY MOVING' : 'BAY AUTO'}`
          : '';
        lines.push({
          text: `${agm.name} x${agm.count} · ${bomber.armed ? 'ARMED' : 'SAFE'} · ${cue}${bayNote}${hint}`,
          col: bomber.trigger === 'ground' ? (bomber.armed && agm.locked ? GREEN : AMBER) : WHITE,
        });
      } else if (bomber.bomb) {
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
    // F-4J centerline 20mm Vulcan gunpod rounds remaining (Space fires)
    if (eng.playerGunMaxRounds > 0) {
      lines.push({
        text: `${eng.playerGunName} · ${eng.playerGunRounds} rds (Space)`,
        col: eng.playerGunFiring ? GREEN : eng.playerGunRounds === 0 ? AMBER : WHITE,
      });
    }
    // Flares and chaff left (X and C drop them).
    if (eng.carries(PLAYER, 'flare') || eng.carries(PLAYER, 'chaff')) {
      const left = eng.countermeasuresLeft();
      lines.push({ text: `Flares ${left.flare} (X) · Chaff ${left.chaff} (C)`, col: left.flare === 0 || left.chaff === 0 ? AMBER : WHITE });
    }
    c.textAlign = 'center';
    lines.forEach((l, i) => {
      c.fillStyle = l.col;
      c.fillText(l.text, W / 2, H - 96 - (lines.length - 1 - i) * 16);
    });

    c.textAlign = 'left';
  }
}
