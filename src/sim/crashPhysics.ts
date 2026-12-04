import { Rng } from './battle/rng';
import { length, type Quat, type Vec3 } from './vec';

// Pure, deterministic physics-based aircraft crash & breakup sequence (zero DOM / Three.js / Math.random).
// Models ground skids, cartwheeling bounces, hydrodynamic water impacts, mid-air structural breakups,
// detached ballistic airframe debris (wings, tailfin, engines, fuselage panels), and timed fuel cook-off blasts.

export type CrashDebrisKind = 'wing' | 'fin' | 'engine' | 'fuselage' | 'panel';

export interface CrashDebrisPiece {
  id: number;
  kind: CrashDebrisKind;
  pos: Vec3;
  vel: Vec3;
  /** Euler orientation (rad) for tumbling render. */
  rot: Vec3;
  angVel: Vec3;
  /** Approximate visual dimensions [length, width, thickness] metres. */
  scale: [number, number, number];
  onFire: boolean;
  settled: boolean;
  bounces: number;
  inWater: boolean;
}

export interface CrashSimEvent {
  kind: 'initialImpact' | 'secondaryExplosion' | 'debrisImpact' | 'waterImpact';
  pos: Vec3;
  /** Normalized blast scale (~0.5 small debris .. ~2.2 full-fuel high-speed impact). */
  intensity: number;
  water: boolean;
}

export interface CrashStartOptions {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  groundAt: (eastM: number, northM: number) => number;
  /** True when the aircraft broke up in mid-air (shot down, overstress, own bomb) rather than striking terrain/water. */
  isMidAir: boolean;
  /** Remaining fuel on board (kg) — scales fireball intensity and secondary cook-offs. */
  fuelKg: number;
  /** Deterministic seed for debris scatter and spin rates. */
  seed?: number;
}

export interface CrashHulkState {
  pos: Vec3;
  vel: Vec3;
  /** Initial aircraft attitude quaternion captured at breakup. */
  baseQ: Quat;
  /** Cumulative tumble angles (rad) applied on top of baseQ. */
  roll: number;
  pitch: number;
  yaw: number;
  rollRate: number;
  pitchRate: number;
  yawRate: number;
  groundContacted: boolean;
  settled: boolean;
  inWater: boolean;
  bounces: number;
}

const G = 9.80665;

export class CrashSequence {
  active = false;
  ageS = 0;
  severity = 1;
  impactOrigin: Vec3 = { x: 0, y: 0, z: 0 };
  hulk: CrashHulkState | null = null;
  debris: CrashDebrisPiece[] = [];
  readonly events: CrashSimEvent[] = [];

  private rng = new Rng(1986);
  private pendingCookoffs: Array<{ atS: number; intensity: number; fired: boolean }> = [];
  private nextId = 1;

  reset(): void {
    this.active = false;
    this.ageS = 0;
    this.severity = 1;
    this.hulk = null;
    this.debris = [];
    this.events.length = 0;
    this.pendingCookoffs = [];
  }

  start(opts: CrashStartOptions): void {
    this.reset();
    this.active = true;
    this.rng = new Rng(opts.seed ?? Math.max(1, Math.round(Math.abs(opts.pos.x + opts.pos.y * 13 + opts.fuelKg * 7))));

    const rawGnd = opts.groundAt(opts.pos.x, opts.pos.y);
    const groundZ = Math.max(0, rawGnd);
    const overWater = rawGnd <= 0.25;
    const speed = length(opts.vel);
    const fuelFactor = 0.72 + 0.55 * Math.min(1, Math.max(0, opts.fuelKg / 7500));
    this.severity = Math.max(0.55, Math.min(2.2, (0.55 + speed / 120) * fuelFactor));

    const startPos: Vec3 = {
      x: opts.pos.x,
      y: opts.pos.y,
      z: opts.isMidAir ? Math.max(opts.pos.z, groundZ + 2) : Math.max(opts.pos.z, groundZ + 0.6),
    };
    this.impactOrigin = { ...startPos };

    const rand = (a: number, b: number) => a + (b - a) * this.rng.next();
    const sign = () => (this.rng.next() < 0.5 ? -1 : 1);

    if (opts.isMidAir) {
      // Mid-air breakup: burning hulk tumbles downward + structural sections shear off cleanly
      this.hulk = {
        pos: { ...startPos },
        vel: { x: opts.vel.x * 0.92, y: opts.vel.y * 0.92, z: opts.vel.z * 0.92 },
        baseQ: { ...opts.q },
        roll: 0,
        pitch: 0,
        yaw: 0,
        rollRate: sign() * rand(1.1, 2.6),
        pitchRate: rand(0.25, 0.75),
        yawRate: sign() * rand(0.2, 0.65),
        groundContacted: false,
        settled: false,
        inWater: false,
        bounces: 0,
      };
      this.events.push({ kind: 'initialImpact', pos: { ...startPos }, intensity: this.severity * 0.95, water: false });
      this.spawnDebrisBurst(startPos, opts.vel, false, false, 10);
      return;
    }

    // Surface impact (land or sea): compute deflected skid/bounce velocity & violent breakup
    const horizSp = Math.hypot(opts.vel.x, opts.vel.y);
    const ux = horizSp > 1 ? opts.vel.x / horizSp : 1;
    const uy = horizSp > 1 ? opts.vel.y / horizSp : 0;
    const downSpeed = Math.max(0, -opts.vel.z);

    if (overWater) {
      // Hydrodynamic slam: sharp horizontal deceleration + towering water spray
      this.hulk = {
        pos: { x: startPos.x, y: startPos.y, z: 0.4 },
        vel: { x: opts.vel.x * 0.34, y: opts.vel.y * 0.34, z: Math.min(18, 4 + downSpeed * 0.22) },
        baseQ: { ...opts.q },
        roll: 0,
        pitch: 0,
        yaw: 0,
        rollRate: sign() * rand(1.4, 3.2),
        pitchRate: rand(0.6, 1.4),
        yawRate: sign() * rand(0.5, 1.4),
        groundContacted: true,
        settled: false,
        inWater: true,
        bounces: 1,
      };
      this.events.push({ kind: 'waterImpact', pos: { x: startPos.x, y: startPos.y, z: 0.2 }, intensity: this.severity * 1.2, water: true });
      this.spawnDebrisBurst({ x: startPos.x, y: startPos.y, z: 1.5 }, opts.vel, true, true, 10);
      return;
    }

    // Terrain / runway impact: forward skid momentum + upward bounce kick + cartwheel spin
    const skidKeep = speed > 80 ? 0.56 : 0.72;
    const bounceUp = Math.min(26, 3.5 + downSpeed * 0.30 + horizSp * 0.045);
    this.hulk = {
      pos: { x: startPos.x, y: startPos.y, z: groundZ + 1.1 },
      vel: {
        x: ux * horizSp * skidKeep + rand(-6, 6),
        y: uy * horizSp * skidKeep + rand(-6, 6),
        z: bounceUp,
      },
      baseQ: { ...opts.q },
      roll: 0,
      pitch: 0,
      yaw: 0,
      rollRate: sign() * rand(1.6, 3.8) * Math.min(1.5, speed / 70 + 0.4),
      pitchRate: sign() * rand(0.8, 2.0),
      yawRate: sign() * rand(0.9, 2.4),
      groundContacted: true,
      settled: false,
      inWater: false,
      bounces: 1,
    };

    this.events.push({
      kind: 'initialImpact',
      pos: { x: startPos.x, y: startPos.y, z: groundZ + 0.5 },
      intensity: this.severity * 1.15,
      water: false,
    });

    // Queue 1-2 secondary fuel / ordnance cook-off explosions as the fuselage breaks up along the skid path
    this.pendingCookoffs.push({ atS: rand(0.45, 0.85), intensity: this.severity * 0.82, fired: false });
    if (opts.fuelKg > 1500) {
      this.pendingCookoffs.push({ atS: rand(1.25, 2.05), intensity: this.severity * 0.65, fired: false });
    }

    const pieceCount = speed > 85 ? 14 : 10;
    this.spawnDebrisBurst({ x: startPos.x, y: startPos.y, z: groundZ + 1.6 }, opts.vel, true, false, pieceCount);
  }

  private spawnDebrisBurst(origin: Vec3, baseVel: Vec3, surfaceBounce: boolean, water: boolean, count: number): void {
    const rand = (a: number, b: number) => a + (b - a) * this.rng.next();
    const kinds: Array<{ kind: CrashDebrisKind; scale: [number, number, number]; fireChance: number }> = [
      { kind: 'wing', scale: [4.6, 2.4, 0.32], fireChance: 0.9 },
      { kind: 'wing', scale: [4.2, 2.1, 0.30], fireChance: 0.85 },
      { kind: 'fin', scale: [3.2, 2.4, 0.24], fireChance: 0.5 },
      { kind: 'engine', scale: [2.8, 1.0, 1.0], fireChance: 0.95 },
      { kind: 'engine', scale: [2.6, 0.95, 0.95], fireChance: 0.95 },
      { kind: 'fuselage', scale: [3.8, 1.6, 1.1], fireChance: 0.8 },
      { kind: 'panel', scale: [1.8, 1.1, 0.16], fireChance: 0.65 },
    ];
    const carryFrac = surfaceBounce ? (water ? 0.32 : 0.62) : 0.88;
    const speed = length(baseVel);
    const blastBase = Math.max(18, Math.min(72, 22 + speed * 0.32));

    for (let i = 0; i < count; i++) {
      const tpl = kinds[i < kinds.length ? i : Math.floor(this.rng.next() * kinds.length)]!;
      const az = (i / count) * Math.PI * 2 + rand(-0.35, 0.35);
      const radial = blastBase * rand(0.35, 1.15);
      const upKick = surfaceBounce
        ? rand(10, 34) * (water ? 0.75 : 1.0)
        : rand(-12, 24);
      const piece: CrashDebrisPiece = {
        id: this.nextId++,
        kind: tpl.kind,
        pos: {
          x: origin.x + rand(-2.5, 2.5),
          y: origin.y + rand(-2.5, 2.5),
          z: origin.z + rand(0.2, 2.2),
        },
        vel: {
          x: baseVel.x * carryFrac + Math.cos(az) * radial,
          y: baseVel.y * carryFrac + Math.sin(az) * radial,
          z: (surfaceBounce ? 0 : baseVel.z * 0.85) + upKick,
        },
        rot: { x: rand(0, 6.28), y: rand(0, 6.28), z: rand(0, 6.28) },
        angVel: { x: rand(-7, 7), y: rand(-7, 7), z: rand(-7, 7) },
        scale: [...tpl.scale],
        onFire: this.rng.next() < tpl.fireChance && !water,
        settled: false,
        bounces: 0,
        inWater: false,
      };
      this.debris.push(piece);
    }
  }

  step(dt: number, groundAt: (eastM: number, northM: number) => number): void {
    if (!this.active || !this.hulk || dt <= 0) return;
    const hdt = Math.min(dt, 0.05);
    this.ageS += hdt;

    // Fire timed secondary fuel/ordnance cook-off blasts near the tumbling fuselage hulk
    for (const c of this.pendingCookoffs) {
      if (!c.fired && this.ageS >= c.atS) {
        c.fired = true;
        this.events.push({
          kind: 'secondaryExplosion',
          pos: { x: this.hulk.pos.x, y: this.hulk.pos.y, z: this.hulk.pos.z + 1.2 },
          intensity: c.intensity,
          water: this.hulk.inWater,
        });
      }
    }

    // 1. Step main burning fuselage hulk
    const h = this.hulk;
    if (!h.settled) {
      const sp = length(h.vel);
      const dragK = h.inWater ? 0.045 : 0.0014;
      h.vel.z -= G * hdt;
      h.vel.x -= h.vel.x * sp * dragK * hdt;
      h.vel.y -= h.vel.y * sp * dragK * hdt;
      h.vel.z -= h.vel.z * sp * dragK * hdt;

      h.pos.x += h.vel.x * hdt;
      h.pos.y += h.vel.y * hdt;
      h.pos.z += h.vel.z * hdt;

      const rawG = groundAt(h.pos.x, h.pos.y);
      const gnd = Math.max(0, rawG);
      const isWater = rawG <= 0.25;
      const floorZ = gnd + (isWater ? -1.4 : 0.85);

      if (h.pos.z <= floorZ) {
        if (!h.groundContacted) {
          // Mid-air falling wreck finally slams into terrain/sea!
          h.groundContacted = true;
          h.inWater = isWater;
          this.events.push({
            kind: isWater ? 'waterImpact' : 'initialImpact',
            pos: { x: h.pos.x, y: h.pos.y, z: gnd + 0.4 },
            intensity: this.severity * 1.25,
            water: isWater,
          });
          this.spawnDebrisBurst({ x: h.pos.x, y: h.pos.y, z: gnd + 1.2 }, h.vel, true, isWater, 8);
        }

        h.pos.z = floorZ;
        h.bounces++;
        const impactVz = Math.abs(h.vel.z);
        if (isWater) {
          h.inWater = true;
          h.vel.x *= Math.exp(-3.5 * hdt);
          h.vel.y *= Math.exp(-3.5 * hdt);
          h.vel.z = 0;
          h.rollRate *= Math.exp(-3.0 * hdt);
          h.pitchRate *= Math.exp(-3.0 * hdt);
          h.yawRate *= Math.exp(-3.0 * hdt);
          if (Math.hypot(h.vel.x, h.vel.y) < 1.2) h.settled = true;
        } else {
          // Ground restitution bounce + Coulomb sliding friction (steel scraping tarmac/tundra!)
          if (impactVz > 4.5 && h.bounces <= 4) {
            h.vel.z = impactVz * 0.28;
            h.vel.x *= 0.78;
            h.vel.y *= 0.78;
            h.rollRate *= 0.72;
            h.pitchRate *= 0.72;
            if (impactVz > 11) {
              this.events.push({
                kind: 'debrisImpact',
                pos: { x: h.pos.x, y: h.pos.y, z: gnd + 0.4 },
                intensity: Math.min(1.0, impactVz / 28),
                water: false,
              });
            }
          } else {
            h.vel.z = 0;
            // Heavy sliding friction deceleration (~18 m/s^2)
            const hSp = Math.hypot(h.vel.x, h.vel.y);
            const decel = Math.min(hSp, (14 + hSp * 0.25) * hdt);
            if (hSp > 0.01) {
              const s = (hSp - decel) / hSp;
              h.vel.x *= s;
              h.vel.y *= s;
            }
            const damp = Math.exp(-4.2 * hdt);
            h.rollRate *= damp;
            h.pitchRate *= damp;
            h.yawRate *= damp;
            if (hSp < 0.8 && Math.abs(h.rollRate) < 0.15) {
              h.vel.x = 0;
              h.vel.y = 0;
              h.rollRate = 0;
              h.pitchRate = 0;
              h.yawRate = 0;
              h.settled = true;
            }
          }
        }
      }

      h.roll += h.rollRate * hdt;
      h.pitch += h.pitchRate * hdt;
      h.yaw += h.yawRate * hdt;
    }

    // 2. Step ballistic detached airframe debris pieces
    for (const d of this.debris) {
      if (d.settled) continue;
      const sp = length(d.vel);
      const drag = d.kind === 'panel' ? 0.0085 : d.kind === 'wing' || d.kind === 'fin' ? 0.0052 : 0.0022;
      d.vel.z -= G * hdt;
      d.vel.x -= d.vel.x * sp * drag * hdt;
      d.vel.y -= d.vel.y * sp * drag * hdt;
      d.vel.z -= d.vel.z * sp * drag * hdt;

      d.pos.x += d.vel.x * hdt;
      d.pos.y += d.vel.y * hdt;
      d.pos.z += d.vel.z * hdt;

      d.rot.x += d.angVel.x * hdt;
      d.rot.y += d.angVel.y * hdt;
      d.rot.z += d.angVel.z * hdt;

      const rawG = groundAt(d.pos.x, d.pos.y);
      const gnd = Math.max(0, rawG);
      const isWater = rawG <= 0.25;
      const floorZ = gnd + (isWater ? -0.4 : Math.max(0.2, d.scale[2] * 0.5));

      if (d.pos.z <= floorZ) {
        d.pos.z = floorZ;
        d.bounces++;
        const vz = Math.abs(d.vel.z);
        if (isWater) {
          d.inWater = true;
          d.onFire = false;
          if (d.bounces === 1 && vz > 8) {
            this.events.push({ kind: 'waterImpact', pos: { x: d.pos.x, y: d.pos.y, z: 0.2 }, intensity: 0.35, water: true });
          }
          d.vel.x *= Math.exp(-5 * hdt);
          d.vel.y *= Math.exp(-5 * hdt);
          d.vel.z = 0;
          if (Math.hypot(d.vel.x, d.vel.y) < 0.8) d.settled = true;
        } else if (vz > 3.2 && d.bounces <= 4) {
          d.vel.z = vz * 0.32;
          d.vel.x *= 0.68;
          d.vel.y *= 0.68;
          d.angVel.x *= 0.65;
          d.angVel.y *= 0.65;
          d.angVel.z *= 0.65;
          if (d.bounces === 1 && vz > 14 && (d.kind === 'wing' || d.kind === 'engine' || d.kind === 'fuselage')) {
            this.events.push({ kind: 'debrisImpact', pos: { x: d.pos.x, y: d.pos.y, z: gnd + 0.3 }, intensity: 0.45, water: false });
          }
        } else {
          d.vel.z = 0;
          const hSp = Math.hypot(d.vel.x, d.vel.y);
          const decel = Math.min(hSp, (16 + hSp * 0.35) * hdt);
          if (hSp > 0.01) {
            const s = (hSp - decel) / hSp;
            d.vel.x *= s;
            d.vel.y *= s;
          }
          const damp = Math.exp(-5 * hdt);
          d.angVel.x *= damp;
          d.angVel.y *= damp;
          d.angVel.z *= damp;
          if (hSp < 0.6) {
            d.vel.x = 0;
            d.vel.y = 0;
            d.settled = true;
          }
        }
      }
    }
  }
}
