import { CanvasTexture, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import { DEG, clamp, overspeedWarning, type Vec3 } from '../../sim';
import { FT, KT, NM, bearingTo, compass3, flightPathMarker, gearWarning, groundTrack, ladderRung, pointOnHud, pullUp, radarAltitudeFt, stallWarning } from '../../cockpit/avionics';
import { approachPosition, chooseApproach, hitsBoxes, hitsCorners, hitsLabel, hitsLeadIndex, hitsReadout, hitsRunwayOutline, type HitsRunway } from '../../cockpit/hits';
import { font, glow, glowOff, line, text } from './draw';
import type { CockpitContext } from './mfd';

// The wide-angle head-up display. Its symbols are drawn on a transparent picture that hangs square to the boresight a
// short way in front of the pilot's eye, framed by the combiner glass. Because the camera sits at the design eye and only
// turns (head look), a symbol drawn where a direction crosses that picture lies exactly over that direction in the world:
// the pitch ladder sits on the real horizon and the flight path marker on the point the aircraft is flying towards.

/** Distance from the eye to the symbol picture (m) and the field of view it covers (degrees from the boresight). */
export const HUD_DISTANCE_M = 0.68;
export const HUD_FIELD = { left: -11, right: 11, up: 7, down: -12.5 };

const GREEN = 'rgba(80,255,130,0.96)';
const GREEN_GLOW = 'rgba(60,255,110,0.7)';

export class HeadUpDisplay {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: CanvasTexture;
  readonly mesh: Mesh;
  private ppm: number;
  private halfW: number;
  private top: number;
  private bottom: number;
  /** The approach drawn on the last frame, so the choice does not flicker between two runways about equally near. */
  private hitsShown: HitsRunway | null = null;

  constructor(widthPx = 1024) {
    const D = HUD_DISTANCE_M;
    this.halfW = D * Math.tan(HUD_FIELD.right * DEG);
    this.top = D * Math.tan(HUD_FIELD.up * DEG);
    this.bottom = D * Math.tan(HUD_FIELD.down * DEG);
    const w = 2 * this.halfW;
    const h = this.top - this.bottom;
    this.ppm = widthPx / w;
    this.canvas = document.createElement('canvas');
    this.canvas.width = widthPx;
    this.canvas.height = Math.round(h * this.ppm);
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearFilter;
    this.texture.generateMipmaps = false;
    const mat = new MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
    this.mesh = new Mesh(new PlaneGeometry(w, h), mat);
    this.mesh.position.set(0, (this.top + this.bottom) / 2, -D);
    this.mesh.renderOrder = 1000;
  }

  /** Pixel position of a tangent-plane point (x right, y up, both as tangents of the angle from the boresight). */
  private px(tx: number, ty: number): [number, number] {
    const D = HUD_DISTANCE_M;
    return [(tx * D + this.halfW) * this.ppm, (this.top - ty * D) * this.ppm];
  }

  /** Pixels per degree near the centre. */
  private get ppd(): number { return HUD_DISTANCE_M * Math.tan(DEG) * this.ppm; }

  draw(c: CockpitContext): void {
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const s = c.s;
    const d = s.data;
    ctx.clearRect(0, 0, W, H);
    // Damaged avionics (D1): below about half working the picture flickers and is blank most of the time; with the avionics gone, it is dead.
    if (c.avionics !== undefined && c.avionics < 0.5) {
      const dead = c.avionics < 0.1;
      if (dead || Math.floor(c.now / 120) % 4 !== 0) {
        this.texture.needsUpdate = true;
        return;
      }
    }
    ctx.save();
    ctx.strokeStyle = GREEN;
    ctx.fillStyle = GREEN;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    glow(ctx, GREEN_GLOW, 5);
    const ppd = this.ppd;
    const [bx, by] = this.px(0, 0);

    // Waterline (boresight) mark.
    ctx.beginPath();
    ctx.moveTo(bx - 34, by); ctx.lineTo(bx - 16, by); ctx.lineTo(bx - 8, by + 12); ctx.lineTo(bx, by);
    ctx.lineTo(bx + 8, by + 12); ctx.lineTo(bx + 16, by); ctx.lineTo(bx + 34, by);
    ctx.stroke();

    // Flight path marker.
    const fpm = flightPathMarker(s);
    let [fx, fy] = fpm.valid ? this.px(fpm.x, fpm.y) : [bx, by];
    const caged = !fpm.valid;
    const margin = 46;
    const clamped = fx < margin || fx > W - margin || fy < 120 || fy > H - 110;
    fx = clamp(fx, margin, W - margin);
    fy = clamp(fy, 120, H - 110);

    // Pitch ladder, centred on the track so it follows the flight path marker.
    const track = groundTrack(s);
    const pitchDeg = d.pitch / DEG;
    ctx.save();
    ctx.beginPath();
    ctx.rect(8, 96, W - 16, H - 190);
    ctx.clip();
    font(ctx, 26, 'bold');
    for (let e = -85; e <= 85; e += 5) {
      if (Math.abs(e - pitchDeg) > 28) continue;
      const horizon = e === 0;
      const half = horizon ? Math.tan(30 * DEG) : Math.tan(6.2 * DEG);
      const rung = ladderRung(s.q, e * DEG, track, half);
      if (!rung) continue;
      const [cx, cy] = this.px(rung.c.x, rung.c.y);
      const [ax, ay] = this.px(rung.a.x, rung.a.y);
      const [qx, qy] = this.px(rung.b.x, rung.b.y);
      const len = Math.hypot(qx - ax, qy - ay);
      if (len < 1) continue;
      const ux = (qx - ax) / len;
      const uy = (qy - ay) / len;
      // "Down" on the rung, towards the horizon for positive rungs (ticks point that way).
      const nx = -uy;
      const ny = ux;
      const gap = horizon ? 2.4 * ppd : 2.2 * ppd;
      ctx.lineWidth = horizon ? 3.5 : 3;
      if (e < 0) ctx.setLineDash([16, 12]);
      line(ctx, ax, ay, cx - ux * gap, cy - uy * gap);
      line(ctx, cx + ux * gap, cy + uy * gap, qx, qy);
      ctx.setLineDash([]);
      if (!horizon) {
        const tick = (e > 0 ? 1 : -1) * 16;
        line(ctx, ax, ay, ax + nx * tick, ay + ny * tick);
        line(ctx, qx, qy, qx + nx * tick, qy + ny * tick);
        const label = String(Math.abs(e));
        const off = 34;
        ctx.save();
        ctx.translate(ax - ux * off, ay - uy * off);
        ctx.rotate(Math.atan2(uy, ux));
        text(ctx, label, 0, 0);
        ctx.restore();
        ctx.save();
        ctx.translate(qx + ux * off, qy + uy * off);
        ctx.rotate(Math.atan2(uy, ux));
        text(ctx, label, 0, 0);
        ctx.restore();
      }
    }
    // Approach: a -2.5 degree glide path reference line while the gear is down.
    if (s.gearPos > 0.99 && !d.weightOnWheels) {
      const rung = ladderRung(s.q, -2.5 * DEG, track, Math.tan(4 * DEG));
      if (rung) {
        const [ax, ay] = this.px(rung.a.x, rung.a.y);
        const [qx, qy] = this.px(rung.b.x, rung.b.y);
        ctx.setLineDash([6, 10]);
        ctx.lineWidth = 2.5;
        line(ctx, ax, ay, qx, qy);
        ctx.setLineDash([]);
      }
    }
    ctx.restore();

    // Highway in the sky: the approach as a tunnel of boxes (drawn under the flight path marker, which the pilot flies through the next box).
    this.highway(c, W, H);

    // The flight path marker itself, with an X through it when it has been pinned to the edge or caged.
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(fx, fy, 14, 0, Math.PI * 2);
    ctx.moveTo(fx - 14, fy); ctx.lineTo(fx - 36, fy);
    ctx.moveTo(fx + 14, fy); ctx.lineTo(fx + 36, fy);
    ctx.moveTo(fx, fy - 14); ctx.lineTo(fx, fy - 30);
    ctx.stroke();
    if (clamped || caged) {
      ctx.lineWidth = 2.5;
      line(ctx, fx - 12, fy - 12, fx + 12, fy + 12);
      line(ctx, fx - 12, fy + 12, fx + 12, fy - 12);
    }
    // Approach angle-of-attack bracket beside the marker (on speed when the marker sits in the middle of it).
    if (s.gearPos > 0.99 && !d.weightOnWheels) {
      const a = d.alpha / DEG;
      const yOff = (a - 10) * ppd * 1.2;
      const x = fx - 52;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x + 10, fy + yOff - 1.5 * ppd * 1.2); ctx.lineTo(x, fy + yOff - 1.5 * ppd * 1.2);
      ctx.lineTo(x, fy + yOff + 1.5 * ppd * 1.2); ctx.lineTo(x + 10, fy + yOff + 1.5 * ppd * 1.2);
      ctx.moveTo(x, fy + yOff); ctx.lineTo(x + 7, fy + yOff);
      ctx.stroke();
    }

    // Heading scale along the top.
    this.headingScale(d.heading, W / 2, 62, 420);

    // Airspeed (left) and altitude (right) boxes, level with the waterline.
    const lx = bx - 8.2 * ppd;
    const rx = bx + 8.2 * ppd;
    const yRow = by + 10;
    font(ctx, 34, 'bold');
    this.box(lx, yRow, 116, 46);
    text(ctx, String(Math.round(d.cas / KT)), lx, yRow + 1);
    this.box(rx, yRow, 140, 46);
    const altFt = Math.round(d.altitudeMsl / FT);
    const thousands = Math.floor(Math.abs(altFt) / 1000);
    const rest = String(Math.abs(altFt) % 1000).padStart(3, '0');
    font(ctx, 34, 'bold');
    text(ctx, (altFt < 0 ? '-' : '') + (thousands > 0 ? `${thousands},` : ''), rx + 6, yRow + 1, 'right');
    font(ctx, 27, 'bold');
    text(ctx, thousands > 0 ? rest : String(Math.abs(altFt)), rx + 6, yRow + 3, 'left');
    font(ctx, 25, 'bold');
    text(ctx, 'CAS', lx, yRow - 44);
    text(ctx, `M ${d.mach.toFixed(2)}`, lx - 50, yRow + 52, 'left');
    text(ctx, `G ${d.nz.toFixed(1)}`, lx - 50, yRow + 84, 'left');
    text(ctx, `α ${d.cas < 20 * KT ? '--' : (d.alpha / DEG).toFixed(1)}`, lx - 50, yRow + 116, 'left');
    const ralt = radarAltitudeFt(s);
    text(ctx, ralt < 5000 ? `R ${Math.round(ralt / 10) * 10}` : 'BARO', rx + 64, yRow - 44, 'right');
    const vsFpm = Math.round(((d.verticalSpeed / FT) * 60) / 10) * 10;
    text(ctx, `${vsFpm >= 0 ? '+' : ''}${vsFpm}`, rx + 64, yRow + 52, 'right');

    // Bank scale at the bottom.
    this.bankScale(d.roll, bx, H - 64, 120);

    // Mode and steering text.
    font(ctx, 25, 'bold');
    const mode = d.weightOnWheels ? 'GND' : s.gearPos > 0.5 ? 'LDG' : 'NAV';
    text(ctx, mode, 70, H - 90, 'left');
    const limited = s.lastInput.assist && s.lastInput.throttle > s.throttleLimit + 0.01;
    text(ctx, `${Math.round((limited ? s.throttleLimit : s.lastInput.throttle) * 100)}%${s.engines.some((e) => e.reheat > 0.05) ? ' RHT' : ''}${limited ? ' LIM' : ''}`, 70, H - 58, 'left');
    const brg = bearingTo(s.pos, c.tacan);
    text(ctx, `${c.tacan.ident} ${compass3(brg.bearing)}`, W - 70, H - 90, 'right');
    text(ctx, `${(brg.rangeM / NM).toFixed(1)}`, W - 70, H - 58, 'right');

    if (c.bomber) this.bomber(c, bx, by, fx, fy, W, H);

    // Warnings: the break-X for ground collision, and words for stall and gear.
    const flash = Math.floor(c.now / 250) % 2 === 0;
    if (pullUp(s) && flash) {
      ctx.lineWidth = 6;
      line(ctx, bx - 120, by - 120, bx + 120, by + 120);
      line(ctx, bx - 120, by + 120, bx + 120, by - 120);
      font(ctx, 36, 'bold');
      text(ctx, 'PULL UP', bx, by - 150);
    }
    font(ctx, 32, 'bold');
    if (stallWarning(s, c.spec) && flash) text(ctx, 'STALL', bx, by + 70);
    else if (gearWarning(s) && flash) text(ctx, 'GEAR', bx, by + 70);
    else if (overspeedWarning(s, c.spec) && flash) text(ctx, 'OVERSPEED', bx, by + 70);
    // What damage has done: flashing words, the most urgent first (build D1).
    if (c.damage && c.damage.length > 0 && !s.crashed) {
      font(ctx, 28, 'bold');
      c.damage.slice(0, 4).forEach((w, i) => { if (flash || i > 0) text(ctx, w, bx, by + 110 + i * 34); });
    }
    if (s.crashed) {
      font(ctx, 40, 'bold');
      text(ctx, 'NO DATA', bx, by + 120);
    }
    glowOff(ctx);
    ctx.restore();
    this.texture.needsUpdate = true;
  }

  /**
   * The bombing symbols (W1): the pipper (CCIP: where a bomb released now would land) with a fall line from the flight path marker, a box on the
   * ground target picked with E, the master arm, bomb, bay and terrain-following words. A pipper or box that falls off the display is held at its
   * edge with an X through it.
   */
  private bomber(c: CockpitContext, bx: number, by: number, fx: number, fy: number, W: number, H: number): void {
    const ctx = this.ctx;
    const b = c.bomber!;
    const s = c.s;
    const flash = Math.floor(c.now / 250) % 2 === 0;
    const place = (p: { x: number; y: number } | null): { x: number; y: number; off: boolean } | null => {
      if (!p) return null;
      const [x, y] = this.px(p.x, p.y);
      const cx = clamp(x, 60, W - 60);
      const cy = clamp(y, 130, H - 130);
      return { x: cx, y: cy, off: cx !== x || cy !== y };
    };
    const air = !s.data.weightOnWheels && b.trigger === 'ground' && (b.bomb !== null || b.agMissile !== null);
    if (air) {
      const boxPos = b.agMissile?.targetPos ?? (b.target && !b.target.destroyed ? b.target.pos : null);
      const boxRangeM = b.agMissile?.targetPos ? b.agMissile.rangeM : (b.target?.rangeM ?? 0);
      const tgt = boxPos ? place(pointOnHud(s, boxPos)) : null;
      if (tgt) {
        ctx.lineWidth = 3;
        ctx.strokeRect(tgt.x - 20, tgt.y - 20, 40, 40);
        if (b.agMissile?.locked) {
          ctx.beginPath();
          ctx.moveTo(tgt.x, tgt.y - 12); ctx.lineTo(tgt.x + 12, tgt.y); ctx.lineTo(tgt.x, tgt.y + 12); ctx.lineTo(tgt.x - 12, tgt.y); ctx.closePath();
          ctx.stroke();
        }
        font(ctx, 22, 'bold');
        const rangeLabel = b.agMissile ? `${(boxRangeM / 1852).toFixed(1)}NM${b.agMissile.locked ? ' LCK' : ''}` : `${(boxRangeM / 1000).toFixed(1)}`;
        text(ctx, rangeLabel, tgt.x + 30, tgt.y - 24, 'left');
        if (tgt.off) { line(ctx, tgt.x - 20, tgt.y - 20, tgt.x + 20, tgt.y + 20); line(ctx, tgt.x - 20, tgt.y + 20, tgt.x + 20, tgt.y - 20); }
      }
      const pip = place(b.pipper ? pointOnHud(s, b.pipper.pos) : null);
      if (pip) {
        // The fall line: from the flight path marker to the pipper (where the bomb's path meets the ground).
        ctx.lineWidth = 2.5;
        ctx.setLineDash([10, 9]);
        line(ctx, fx, fy + 14, pip.x, pip.y - 24);
        ctx.setLineDash(b.armed ? [] : [8, 8]);
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(pip.x, pip.y, 24, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(pip.x, pip.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.setLineDash([]);
        if (pip.off) {
          ctx.lineWidth = 3;
          line(ctx, pip.x - 17, pip.y - 17, pip.x + 17, pip.y + 17);
          line(ctx, pip.x - 17, pip.y + 17, pip.x + 17, pip.y - 17);
        }
        font(ctx, 20, 'bold');
        text(ctx, `${b.pipper!.timeS.toFixed(0)}s`, pip.x + 34, pip.y + 4, 'left');
      }
    }
    // Words down the sides (left: the switches; right: what is picked).
    font(ctx, 25, 'bold');
    if (b.trigger === 'ground' && (b.bomb || b.agMissile)) text(ctx, 'A/G', 70, H - 90 - 0, 'left');
    text(ctx, b.armed ? 'ARM' : 'SAFE', 70, H - 122, 'left');
    if (b.bayCommand === 'open' || b.bayDoor > 0.02) text(ctx, b.bayDoor >= 0.98 ? 'BAY OPEN' : 'BAY', 70, H - 154, 'left');
    if (b.agMissile) {
      const shortAgm = b.agMissile.id === 'sea-eagle' ? 'SEA EAGLE' : b.agMissile.id === 'alarm' ? 'ALARM' : b.agMissile.id === 'agm-65d' ? 'MAVERICK' : b.agMissile.name.toUpperCase();
      text(ctx, `${shortAgm} ${b.agMissile.count}`, W - 70, H - 122, 'right');
      text(ctx, b.agMissile.locked ? 'LOCK · SHOOT' : 'SEARCHING', W - 70, H - 154, 'right');
    } else if (b.bomb) {
      text(ctx, `${b.bomb.name.replace(/^MC /, 'MC').replace(/\s*\(.*\)$/, '')} ${b.bomb.count}`, W - 70, H - 122, 'right'); // without the bracketed detail: the full name ran across the pipper held at the glass edge
      text(ctx, `${b.fuze === 'delay' ? 'DLY' : 'INST'}  ${b.rippleWords}${b.ripple > 1 ? ` @${b.rippleIntervalS}` : ''}`, W - 70, H - 154, 'right');
    }
    // Terrain following: the switch, the mode, and the fly-up cue.
    const t = b.tfr;
    if (t.mode !== 'off') {
      font(ctx, 25, 'bold');
      const word = t.mode === 'flyup' ? 'TFR  FLY UP' : t.mode === 'on' ? `TFR ${t.clearanceFt}` : `TFR STBY  ${t.reason}`;
      if (t.mode !== 'standby' || flash) text(ctx, word, 70, 150, 'left');
    }
    if (t.mode === 'flyup' && flash) {
      ctx.lineWidth = 6;
      font(ctx, 52, 'bold');
      text(ctx, 'FLY UP', bx, by - 190);
      // A big chevron pointing up.
      line(ctx, bx - 70, by - 110, bx, by - 150);
      line(ctx, bx + 70, by - 110, bx, by - 150);
    }
  }

  /**
   * Highway in the sky (build D3, rebuilt in A3). The boxes come from `cockpit/hits.ts` in world axes; each corner is projected through the same
   * direction-to-picture mapping as the pitch ladder, so a box lies exactly over the place in the world it stands for, cloud or no cloud. The tunnel is
   * fixed to the runway: its first box stands at the threshold and the rest climb the 3 degree slope out along the centre line, so the whole run
   * from the runway to the aircraft is drawn, narrowing to the runway's width, with the runway itself outlined on the ground at its foot. Far boxes
   * are fainter and thinner; the ones the aircraft is heading for are brightest. Rails join the corners of neighbouring boxes so the tunnel reads as a
   * tunnel. Words give the runway, the range and how far off the centre line and the slope the aircraft is.
   */
  private highway(c: CockpitContext, W: number, H: number): void {
    const h = c.hits;
    if (!h || !h.on) return;
    const s = c.s;
    if (s.data.weightOnWheels || s.crashed) return;
    const rw = chooseApproach(h.ends, s.pos, groundTrack(s), this.hitsShown);
    this.hitsShown = rw;
    if (!rw) return;
    const ctx = this.ctx;
    const boxes = hitsBoxes(rw, s.pos);
    const lead = hitsLeadIndex(rw, s.pos, boxes);
    // A point more than about 80 degrees off the boresight is outside the picture anyway, and its tangent runs away.
    const project = (corners: readonly Vec3[]): Array<[number, number]> | null => {
      const out: Array<[number, number]> = [];
      for (const corner of corners) {
        const t = pointOnHud(s, corner);
        if (!t || Math.abs(t.x) > 6 || Math.abs(t.y) > 6) return null;
        out.push(this.px(t.x, t.y));
      }
      return out;
    };
    const shapes = boxes.map((b) => project(hitsCorners(b)));
    ctx.save();
    ctx.beginPath();
    ctx.rect(8, 96, W - 16, H - 190);
    ctx.clip();
    ctx.lineJoin = 'miter';
    // How bright a box is: the ones being flown to full, fading with distance beyond; those between the aircraft and the lead (off to one side or below) half.
    const bright = (i: number): number => (i < lead ? 0.5 : i === lead ? 1 : Math.max(0.35, 0.95 - (i - lead) * 0.07));
    // The runway first, on the ground at the foot of the tunnel: its outline, and a bar across the threshold.
    const rwy = project(hitsRunwayOutline(rw));
    if (rwy) {
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(rwy[0]![0], rwy[0]![1]);
      for (let k = 1; k < 4; k++) ctx.lineTo(rwy[k]![0], rwy[k]![1]);
      ctx.closePath();
      ctx.stroke();
      ctx.lineWidth = 4;
      line(ctx, rwy[0]![0], rwy[0]![1], rwy[1]![0], rwy[1]![1]);
    }
    // Rails next (under the boxes), far to near.
    for (let i = shapes.length - 2; i >= 0; i--) {
      const a = shapes[i];
      const b = shapes[i + 1];
      if (!a || !b) continue;
      ctx.globalAlpha = Math.min(bright(i), bright(i + 1)) * 0.45;
      ctx.lineWidth = 1.5;
      for (let k = 0; k < 4; k++) line(ctx, a[k]![0], a[k]![1], b[k]![0], b[k]![1]);
    }
    for (let i = shapes.length - 1; i >= 0; i--) {
      const q = shapes[i];
      if (!q) continue;
      ctx.globalAlpha = bright(i);
      // Thinner as the box shrinks with distance, so far ones do not smear into a blob.
      const width = Math.hypot(q[1]![0] - q[0]![0], q[1]![1] - q[0]![1]);
      ctx.lineWidth = Math.max(1.2, Math.min(i === lead ? 4 : i > lead && i < lead + 3 ? 3 : 2, width / 12));
      ctx.beginPath();
      ctx.moveTo(q[0]![0], q[0]![1]);
      for (let k = 1; k < 4; k++) ctx.lineTo(q[k]![0], q[k]![1]);
      ctx.closePath();
      ctx.stroke();
      if (i >= lead && i < lead + 3) {
        // A short cross at the middle of the boxes being flown to marks the path itself.
        const mx = (q[0]![0] + q[2]![0]) / 2;
        const my = (q[0]![1] + q[2]![1]) / 2;
        ctx.lineWidth = 2;
        line(ctx, mx - 7, my, mx + 7, my);
        line(ctx, mx, my - 7, mx, my + 7);
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    // The glass shows only about 11 degrees either side, and the way in to the line can be steeper than that, so when the box being flown to
    // is outside it an arrow at the edge shows which way to turn or pitch to bring it in.
    const target = boxes[lead];
    if (target) {
      const t = pointOnHud(s, { x: target.x, y: target.y, z: target.z });
      const [cx, cy] = this.px(0, 0);
      let [tx, ty] = t ? this.px(Math.max(-6, Math.min(6, t.x)), Math.max(-6, Math.min(6, t.y))) : [cx + (approachPosition(rw, s.pos).lateral > 0 ? -1 : 1) * 1e4, cy];
      const left = 40, right = W - 40, top = 120, bottom = H - 120;
      if (tx < left || tx > right || ty < top || ty > bottom) {
        const dx = tx - cx;
        const dy = ty - cy;
        const k = Math.min(dx === 0 ? Infinity : (dx > 0 ? right - cx : left - cx) / dx, dy === 0 ? Infinity : (dy > 0 ? bottom - cy : top - cy) / dy);
        tx = cx + dx * k;
        ty = cy + dy * k;
        const a = Math.atan2(dy, dx);
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(a);
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(-26, -18);
        ctx.lineTo(0, 0);
        ctx.lineTo(-26, 18);
        ctx.moveTo(-50, -18);
        ctx.lineTo(-24, 0);
        ctx.lineTo(-50, 18);
        ctx.stroke();
        ctx.restore();
      }
    }
    const r = hitsReadout(rw, s.pos);
    font(ctx, 25, 'bold');
    text(ctx, `HITS ${hitsLabel(rw)}`, W - 70, 150, 'right');
    const lat = Math.round(Math.abs(r.lateralM) / FT / 10) * 10;
    const vert = Math.round(Math.abs(r.verticalM) / FT / 10) * 10;
    text(ctx, `${(r.rangeM / NM).toFixed(1)} NM`, W - 70, 182, 'right');
    text(ctx, `LOC ${lat === 0 ? '' : r.lateralM > 0 ? 'R' : 'L'}${lat}  GS ${vert === 0 ? '' : r.verticalM > 0 ? '+' : '-'}${vert}`, W - 70, 214, 'right');
  }

  private box(x: number, y: number, w: number, h: number): void {
    const ctx = this.ctx;
    ctx.lineWidth = 3;
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
  }

  private headingScale(heading: number, cx: number, y: number, width: number): void {
    const ctx = this.ctx;
    const hdg = ((heading / DEG) % 360 + 360) % 360;
    const pxPerDeg = width / 36;
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - width / 2, y - 40, width, 70);
    ctx.clip();
    ctx.lineWidth = 3;
    font(ctx, 26, 'bold');
    for (let h = Math.ceil(hdg - 20); h <= hdg + 20; h++) {
      if (h % 5 !== 0) continue;
      const x = cx + (h - hdg) * pxPerDeg;
      line(ctx, x, y, x, y - (h % 10 === 0 ? 16 : 9));
      if (h % 10 === 0) text(ctx, String((((h % 360) + 360) % 360) / 10).padStart(2, '0'), x, y - 32);
    }
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(cx, y + 4);
    ctx.lineTo(cx - 9, y + 18);
    ctx.lineTo(cx + 9, y + 18);
    ctx.closePath();
    ctx.stroke();
    font(ctx, 26, 'bold');
    text(ctx, compass3(heading), cx, y + 40);
  }

  private bankScale(roll: number, cx: number, cy: number, r: number): void {
    // An arc along the bottom (lowest point at cy) with its centre r above; the pointer is a ground pointer, so it
    // swings the same way the horizon turns: to the right in a right bank.
    const ctx = this.ctx;
    const ox = cx;
    const oy = cy - r;
    ctx.lineWidth = 3;
    for (const a of [-45, -30, -20, -10, 0, 10, 20, 30, 45]) {
      const ar = a * DEG;
      const l = a % 30 === 0 ? 18 : 10;
      line(ctx, ox + Math.sin(ar) * r, oy + Math.cos(ar) * r, ox + Math.sin(ar) * (r + l), oy + Math.cos(ar) * (r + l));
    }
    const ar = clamp(roll, -60 * DEG, 60 * DEG);
    const sx = Math.sin(ar);
    const cyy = Math.cos(ar);
    const tip = [ox + sx * (r - 3), oy + cyy * (r - 3)];
    const base = [ox + sx * (r - 21), oy + cyy * (r - 21)];
    const t = [cyy, -sx];
    ctx.beginPath();
    ctx.moveTo(tip[0]!, tip[1]!);
    ctx.lineTo(base[0]! + t[0]! * 9, base[1]! + t[1]! * 9);
    ctx.lineTo(base[0]! - t[0]! * 9, base[1]! - t[1]! * 9);
    ctx.closePath();
    ctx.fill();
  }
}
