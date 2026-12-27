// Visceral cockpit visual immersion overlay (pure 2D canvas, zero FPS hit, pointer-events: none):
//  1. Physiological G-Effects: sustained high-G peripheral greyout / tunnel vision / blackout above +4.8 G,
//     and crimson redout below -1.8 G, with realistic blood-pooling buildup and recovery.
//  2. Canopy Windscreen Rain (F1 cockpit view only): physically-directed water droplets & rivulets strictly
//     on the upper canopy glass (never over the instrument panel). Trickles down by gravity while parked/slow,
//     then shears smoothly UP and OUTWARD along the raked windscreen slipstream as airspeed climbs, clearing
//     the center HUD at high jet speeds into subtle fine edge rivulets.

export interface CockpitFxInput {
  dt: number;
  /** Normal G-load (`sim.state.data.nz`). */
  nz: number;
  /** Calibrated airspeed in m/s (drives rain flow direction & slipstream shear). */
  casMs: number;
  /** Local precipitation intensity (0 clear .. 1 heavy storm). */
  precip: number;
  /** True only in F1 cockpit view (rain streaks only render on the canopy glass). */
  inCockpit: boolean;
  /** True when alive & unpaused. */
  active: boolean;
  /** Airframe icing severity (0..1) from sim.state.data.icingSeverity for canopy edge frost. */
  icingSeverity?: number;
  /** Optional pure-sim physiological greyout & redout levels (0..1). */
  greyOut?: number;
  redOut?: number;
}

interface CanopyDrop {
  /** Normalized x across windscreen (0..1). */
  x: number;
  /** Normalized y across windscreen (0..0.60, strictly above the glareshield). */
  y: number;
  /** Individual slipstream speed multiplier (0.65..1.35). */
  spd: number;
  /** Droplet width (px). */
  width: number;
  /** Base opacity (0.10..0.24). */
  alpha: number;
  /** Slight organic wiggle phase for slow rivulets. */
  phase: number;
}

const DROP_COUNT = 54;
const GLAZING_BOTTOM = 0.58; // Keep droplets strictly on the windscreen above the glareshield / HUD console

export class CockpitOverlayFx {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private gStrain = 0; // 0..1 positive-G greyout/blackout
  private redStrain = 0; // 0..1 negative-G redout
  private clock = 0;
  private readonly drops: CanopyDrop[] = [];
  private lastW = 0;
  private lastH = 0;

  constructor(parent: HTMLElement = document.body) {
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9;';
    this.ctx = this.canvas.getContext('2d')!;
    parent.append(this.canvas);

    for (let i = 0; i < DROP_COUNT; i++) {
      this.drops.push({
        x: 0.04 + Math.random() * 0.92,
        y: Math.random() * GLAZING_BOTTOM,
        spd: 0.65 + Math.random() * 0.7,
        width: 0.9 + Math.random() * 1.1,
        alpha: 0.09 + Math.random() * 0.14,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  /** Current physiological positive-G blackout strain (0..1), exported for audio/tests. */
  get blackoutLevel(): number {
    return this.gStrain;
  }

  reset(): void {
    this.gStrain = 0;
    this.redStrain = 0;
  }

  update(inp: CockpitFxInput): void {
    const dt = Math.min(0.1, Math.max(0, inp.dt));
    this.clock += dt;
    if (!inp.active) {
      this.gStrain = Math.max(0, this.gStrain - dt * 0.8);
      this.redStrain = Math.max(0, this.redStrain - dt * 1.2);
    } else if (inp.greyOut !== undefined && inp.redOut !== undefined) {
      this.gStrain = Math.min(0.92, Math.max(0, inp.greyOut * 0.92));
      this.redStrain = Math.min(0.85, Math.max(0, inp.redOut * 0.85));
    } else {
      // Positive G blood pooling (anti-G suit delays onset until ~+4.8 G, rapid above +6.5 G)
      if (inp.nz > 4.8) {
        const rate = (inp.nz - 4.8) * 0.16;
        this.gStrain = Math.min(0.92, this.gStrain + rate * dt);
      } else {
        this.gStrain = Math.max(0, this.gStrain - dt * 0.48);
      }
      // Negative G redout below -1.8 G
      if (inp.nz < -1.8) {
        const rate = (-1.8 - inp.nz) * 0.28;
        this.redStrain = Math.min(0.85, this.redStrain + rate * dt);
      } else {
        this.redStrain = Math.max(0, this.redStrain - dt * 0.65);
      }
    }

    const showRain = inp.inCockpit && inp.precip > 0.12;
    const iceAmt = inp.inCockpit ? Math.min(1, Math.max(0, inp.icingSeverity ?? 0)) : 0;
    const showIce = iceAmt > 0.08;
    const showG = this.gStrain > 0.015 || this.redStrain > 0.015;
    if (!showRain && !showIce && !showG) {
      if (this.lastW > 0) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.lastW = 0;
      }
      return;
    }

    const w = Math.max(320, Math.round(window.innerWidth * 0.75));
    const h = Math.max(180, Math.round(window.innerHeight * 0.75));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.lastW = w;
    this.lastH = h;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    // 1. Physically-Directed Windscreen Rain (strictly on canopy glass above glareshield!)
    if (showRain) {
      const kias = inp.casMs / 0.514444;
      const precipVis = Math.min(1, (inp.precip - 0.12) / 0.65);
      // Below ~45 kt gravity pulls beads gently DOWN; above ~55 kt airflow pushes water UP & gently OUTWARD up the sloped glass!
      const slipstream = Math.min(1, Math.max(0, (kias - 45) / 260));
      const highSpeedClear = Math.min(1, Math.max(0, (kias - 260) / 360)); // Center HUD clears at high jet speeds
      const activeDrops = Math.round(DROP_COUNT * (0.3 + 0.7 * precipVis));

      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < activeDrops; i++) {
        const d = this.drops[i]!;
        const fromCenter = d.x - 0.5; // -0.5 left .. +0.5 right

        // Vertical velocity (normalized screen height/s): +down when slow, -UP when slipstream dominates!
        const vy = slipstream < 0.08
          ? (0.045 + 0.025 * precipVis) * d.spd
          : -(0.12 + slipstream * 0.85 + highSpeedClear * 0.45) * d.spd;
        // Horizontal slipstream fan-out away from nose centerline as air sweeps back over canopy curves
        const vx = slipstream < 0.08
          ? Math.sin(this.clock * 1.4 + d.phase) * 0.004
          : fromCenter * (0.28 + slipstream * 0.72) * d.spd;

        d.x += vx * dt;
        d.y += vy * dt;

        // Respawn smoothly at the upwind edge (top when parked, lower windscreen base when flying!)
        if (d.y < -0.04 || d.y > GLAZING_BOTTOM + 0.03 || d.x < -0.04 || d.x > 1.04) {
          d.x = 0.06 + Math.random() * 0.88;
          d.y = vy < 0 ? GLAZING_BOTTOM * (0.45 + Math.random() * 0.55) : Math.random() * 0.12;
        }

        // Smooth fade near glareshield bottom AND clear out the center HUD glass at > 260 kt!
        const edgeFade = Math.min(1, Math.max(0, (GLAZING_BOTTOM - d.y) / 0.14));
        const hudCenterMask = Math.max(0, 1 - Math.abs(fromCenter) / 0.24);
        const centerClear = 1 - highSpeedClear * 0.78 * hudCenterMask;
        const alpha = d.alpha * precipVis * edgeFade * centerClear;
        if (alpha <= 0.01) continue;

        const px = d.x * w;
        const py = d.y * h;

        if (slipstream < 0.12) {
          // Parked / slow taxi: soft refractive rain bead on glass
          const rad = d.width * 1.35;
          ctx.fillStyle = `rgba(210, 232, 248, ${(alpha * 0.95).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, rad, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.75).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px - rad * 0.3, py - rad * 0.3, rad * 0.38, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // In flight: delicate tapered water rivulet trailing BEHIND the droplet head (tail points DOWN/INWARD toward nose)
          const vMag = Math.max(0.05, Math.hypot(vx * w, vy * h));
          const ux = (vx * w) / vMag;
          const uy = (vy * h) / vMag;
          const tailLen = (8 + slipstream * 26 + highSpeedClear * 12) * d.spd;
          const tx = px - ux * tailLen;
          const ty = py - uy * tailLen;

          const grad = ctx.createLinearGradient(px, py, tx, ty);
          grad.addColorStop(0, `rgba(225, 242, 255, ${(alpha * 1.15).toFixed(3)})`);
          grad.addColorStop(0.35, `rgba(195, 222, 244, ${(alpha * 0.65).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(185, 215, 240, 0)');
          ctx.strokeStyle = grad;
          ctx.lineWidth = d.width * (0.95 - highSpeedClear * 0.35);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(tx, ty);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 1b. Canopy Perimeter Icing Frost (leaves central HUD sightline clear)
    if (showIce) {
      const iceVis = Math.min(1, (iceAmt - 0.08) / 0.72);
      const cx = w * 0.5;
      const cy = h * 0.34;
      const outerR = Math.hypot(w * 0.58, h * 0.58);
      const innerR = outerR * (0.76 - iceVis * 0.24);
      const frostGrad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      frostGrad.addColorStop(0, 'rgba(218, 238, 255, 0)');
      frostGrad.addColorStop(0.65, `rgba(212, 234, 252, ${(iceVis * 0.16).toFixed(3)})`);
      frostGrad.addColorStop(1, `rgba(232, 245, 255, ${(iceVis * 0.42).toFixed(3)})`);
      ctx.save();
      ctx.fillStyle = frostGrad;
      ctx.fillRect(0, 0, w, Math.round(h * 0.72));
      // Delicate deterministic crystalline frost needles along upper & side canopy edges
      ctx.strokeStyle = `rgba(236, 248, 255, ${(iceVis * 0.38).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      for (let i = 0; i < 28; i++) {
        const side = i % 3;
        const t = ((i * 37) % 100) / 100;
        const bx = side === 0 ? w * (0.04 + 0.92 * t) : side === 1 ? w * 0.01 : w * 0.99;
        const by = side === 0 ? h * 0.01 : h * (0.04 + 0.54 * t);
        const reach = (14 + 34 * iceVis) * (0.7 + ((i * 19) % 7) * 0.08);
        const ang = side === 0 ? Math.PI * 0.5 + (t - 0.5) * 0.5 : side === 1 ? 0.22 : Math.PI - 0.22;
        const ex = bx + Math.cos(ang) * reach;
        const ey = by + Math.sin(ang) * reach;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(ex, ey);
        ctx.moveTo((bx + ex) * 0.55, (by + ey) * 0.55);
        ctx.lineTo(ex + Math.cos(ang + 0.55) * reach * 0.35, ey + Math.sin(ang + 0.55) * reach * 0.35);
        ctx.moveTo((bx + ex) * 0.55, (by + ey) * 0.55);
        ctx.lineTo(ex + Math.cos(ang - 0.55) * reach * 0.35, ey + Math.sin(ang - 0.55) * reach * 0.35);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Positive-G Greyout / Tunnel Vision / Blackout Vignette
    if (this.gStrain > 0.015) {
      const g = this.gStrain;
      const cx = w * 0.5;
      const cy = h * 0.5;
      const outerR = Math.hypot(cx, cy) * 1.05;
      const innerR = outerR * Math.max(0.08, 0.72 - g * 0.62);
      const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      grad.addColorStop(0, `rgba(10, 12, 16, ${(Math.max(0, g - 0.55) * 1.45).toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(8, 10, 14, ${(g * 0.58).toFixed(3)})`);
      grad.addColorStop(1, `rgba(4, 6, 8, ${(Math.min(0.96, g * 1.12)).toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // 3. Negative-G Redout Vignette
    if (this.redStrain > 0.015) {
      const r = this.redStrain;
      const cx = w * 0.5;
      const cy = h * 0.5;
      const outerR = Math.hypot(cx, cy) * 1.05;
      const grad = ctx.createRadialGradient(cx, cy, outerR * 0.25, cx, cy, outerR);
      grad.addColorStop(0, `rgba(145, 16, 12, ${(r * 0.28).toFixed(3)})`);
      grad.addColorStop(1, `rgba(165, 18, 12, ${(Math.min(0.86, r * 0.85)).toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }
  }
}
