import { attitudeFromEuler } from '../attitude';
import { clamp, DEG, qRotate, type Quat, type Vec3 } from '../vec';
import type { SimState } from '../sim';
import type { WsoCallout } from '../avionics/wso';
import type { Engagement } from './engagement';

// Pure AI Wingman flight & tactical director (VULCAN 2 for TSR-2 GR.2/GR.3A, DEVIL 2 for F-4J Phantom II).
// Flies crisp starboard echelon formation off the player's wing, calls out nearby bogeys, and executes
// Tab radio orders: Attack My Target, Engage Air Threats, and Cover Me / Rejoin.

export type WingmanOrder = 'rejoin' | 'attack-target' | 'engage-air' | 'cover-me';

export interface WingmanState {
  active: boolean;
  alive: boolean;
  callsign: string;
  aircraftId: string;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  headingRad: number;
  pitchRad: number;
  rollRad: number;
  speedMs: number;
  order: WingmanOrder;
  targetId: string | null;
  targetKind: 'air' | 'ground' | null;
  targetName: string | null;
  aamLeft: number;
  agmLeft: number;
}

interface PendingStrike {
  kind: 'air' | 'ground';
  targetId: string;
  targetName: string;
  impactAtS: number;
}

function wrapRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

export class WingmanDirector {
  readonly state: WingmanState;
  private time = 0;
  private nextWeaponS = 0;
  private nextSpottedCallS = 10;
  private readonly spottedIds = new Set<string>();
  private readonly callouts: WsoCallout[] = [];
  private readonly pending: PendingStrike[] = [];

  constructor(aircraftId: string) {
    const callsign = aircraftId === 'f-4j' ? 'DEVIL 2' : aircraftId === 'lightning-f6' ? 'LIGHTNING 2' : 'VULCAN 2';
    const isInterceptor = aircraftId === 'lightning-f6';
    this.state = {
      active: false,
      alive: true,
      callsign,
      aircraftId,
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      q: attitudeFromEuler(0, 0, 0),
      headingRad: 0,
      pitchRad: 0,
      rollRad: 0,
      speedMs: 0,
      order: 'rejoin',
      targetId: null,
      targetKind: null,
      targetName: null,
      aamLeft: isInterceptor ? 2 : 4,
      agmLeft: isInterceptor ? 0 : 4,
    };
  }

  /** Place wingman into starboard echelon formation relative to the player. */
  spawnInFormation(player: SimState): void {
    const off = qRotate(player.q, { x: -85, y: 105, z: -8 });
    this.state.pos = {
      x: player.pos.x + off.x,
      y: player.pos.y + off.y,
      z: Math.max(player.pos.z + off.z, 30),
    };
    this.state.vel = { ...player.vel };
    this.state.headingRad = player.data.heading;
    this.state.pitchRad = player.data.pitch;
    this.state.rollRad = player.data.roll;
    this.state.speedMs = Math.max(110, player.data.tas);
    this.state.q = attitudeFromEuler(this.state.headingRad, this.state.pitchRad, this.state.rollRad);
    this.state.active = true;
    this.state.alive = true;
    this.state.order = 'rejoin';
    this.pushCallout('Airborne on your right wing, ready for tasking.', 'normal');
  }

  /** Issue a radio order from the Tab menu. */
  issueOrder(order: WingmanOrder, eng: Engagement, weaponsFree: boolean): string {
    const cs = this.state.callsign;
    if (!this.state.active) {
      return `${cs} will join on your wing once you are airborne`;
    }
    this.state.order = order;

    if (order === 'rejoin') {
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      const msg = 'Copy, breaking off and rejoining your right wing.';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'cover-me') {
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      const msg = 'Roger, checking your six and covering you!';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (!weaponsFree) {
      const msg = 'Negative, ROE is Weapons Hold — staying on your wing.';
      this.state.order = 'rejoin';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'engage-air') {
      const air = this.findNearestHostileAir(eng, this.state.pos, 90_000);
      if (!air) {
        this.state.order = 'cover-me';
        const msg = 'No hostile aircraft within 50 NM — holding combat spread on your wing.';
        this.pushCallout(msg, 'normal');
        return `${cs}: ${msg}`;
      }
      this.state.targetId = air.id;
      this.state.targetKind = 'air';
      this.state.targetName = air.data.name;
      const msg = `Tally ${air.data.name}! Breaking to engage.`;
      this.pushCallout(msg, 'urgent');
      return `${cs}: ${msg}`;
    }

    // 'attack-target': prefer player's designated air target if air trigger, else designated ground/ship target, else nearest hostile
    if (eng.trigger === 'air' && eng.designatedId) {
      const air = eng.targets.find((t) => t.id === eng.designatedId && !t.down && t.team === 'red');
      if (air) {
        this.state.targetId = air.id;
        this.state.targetKind = 'air';
        this.state.targetName = air.data.name;
        const msg = `Copy, engaging your bandit — ${air.data.name}!`;
        this.pushCallout(msg, 'urgent');
        return `${cs}: ${msg}`;
      }
    }
    if (eng.strike.designatedUid) {
      const gt = eng.strike.ground.find(
        (g) => g.uid === eng.strike.designatedUid && !g.destroyed && g.type.faction !== 'nato' && g.type.faction !== 'neutral' && !g.type.scoring,
      );
      if (gt) {
        this.state.targetId = gt.uid;
        this.state.targetKind = 'ground';
        this.state.targetName = gt.type.name;
        const msg = `Roger, rolling in on ${gt.type.name}!`;
        this.pushCallout(msg, 'urgent');
        return `${cs}: ${msg}`;
      }
    }
    // Fallback to nearest live HOSTILE ground/ship target (strictly exclude NATO friendlies and neutral infrastructure,
    // and prefer combat-effective targets ahead of already-burning withdrawing ships!)
    const hostileGround = eng.strike.ground.filter(
      (g) => !g.destroyed && g.type.kind !== 'marker' && !g.type.scoring && g.type.faction !== 'nato' && g.type.faction !== 'neutral',
    );
    const activeHostile = hostileGround.filter((g) => !g.burning && !g.withdrawing);
    const pool = activeHostile.length > 0 ? activeHostile : hostileGround;
    const nearGt = pool
      .sort((a, b) => Math.hypot(a.pos.x - this.state.pos.x, a.pos.y - this.state.pos.y) - Math.hypot(b.pos.x - this.state.pos.x, b.pos.y - this.state.pos.y))[0];
    if (nearGt && Math.hypot(nearGt.pos.x - this.state.pos.x, nearGt.pos.y - this.state.pos.y) < 75_000) {
      this.state.targetId = nearGt.uid;
      this.state.targetKind = 'ground';
      this.state.targetName = nearGt.type.name;
      const msg = `Copy, attacking ${nearGt.type.name}!`;
      this.pushCallout(msg, 'urgent');
      return `${cs}: ${msg}`;
    }
    this.state.order = 'cover-me';
    const msg = 'No designated target in range — staying on your wing.';
    this.pushCallout(msg, 'normal');
    return `${cs}: ${msg}`;
  }

  /** Advance wingman kinematics, target engagements, and radio callouts. */
  step(
    dt: number,
    player: SimState,
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
  ): void {
    this.time += dt;
    if (!this.state.alive) return;

    // Auto-join formation once player climbs cleanly off the runway (> 120 m AGL)
    if (!this.state.active) {
      if (!player.data.weightOnWheels && player.data.altitudeAgl > 120 && !player.crashed) {
        this.spawnInFormation(player);
      }
      return;
    }

    // Resolve any in-flight wingman missile/bomb impacts
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i]!;
      if (this.time < p.impactAtS) continue;
      this.pending.splice(i, 1);
      if (p.kind === 'air') {
        const idx = eng.targets.findIndex((t) => t.id === p.targetId && !t.down);
        if (idx >= 0) {
          const t = eng.targets[idx]!;
          if (t.damage && t.data.damage) {
            this.killTargetViaParts(eng, idx);
          } else {
            t.down = true;
            eng.b.remove(t.id);
          }
          this.pushCallout(`Splash one ${p.targetName}!`, 'urgent');
        }
      } else {
        const gt = eng.strike.ground.find((g) => g.uid === p.targetId && !g.destroyed);
        if (gt) {
          if (gt.type.kind === 'ship') {
            // Wingman anti-ship strike respects realistic warship durability & CIWS (cripples capital ships, sinks escorts!)
            const isCapital = gt.type.id === 'ship-kiev' || gt.type.id === 'ship-kirov' || gt.type.id === 'ship-slava' || gt.type.id === 'ship-sverdlov';
            const ciwsDefeat = isCapital ? 0.18 : 0.10;
            if (eng.b.rng.chance(ciwsDefeat)) {
              this.pushCallout(`Missile intercepted by ${p.targetName} CIWS — re-attacking!`, 'normal');
            } else {
              const dmgAdd = gt.type.id === 'ship-kiev' ? 0.34
                : gt.type.id === 'ship-kirov' ? 0.36
                  : gt.type.id === 'ship-slava' ? 0.58
                    : gt.type.id === 'ship-sverdlov' ? 0.48
                      : (gt.type.id === 'ship-kresta2' || gt.type.id === 'ship-sovremenny' || gt.type.id === 'ship-udaloy') ? 0.65
                        : 1.0;
              gt.damage = Math.min(1, gt.damage + dmgAdd);
              if (gt.damage >= 1) {
                eng.strike.destroyGround(p.targetId);
                this.pushCallout(`Direct hit — ${p.targetName} destroyed!`, 'urgent');
              } else {
                gt.burning = true;
                gt.withdrawing = true;
                gt.anchored = false;
                this.pushCallout(`Direct hit on ${p.targetName} — she's on fire and withdrawing!`, 'urgent');
              }
            }
          } else {
            const destroyed = eng.strike.destroyGround(p.targetId);
            if (destroyed) {
              this.pushCallout(`Direct hit — ${p.targetName} destroyed!`, 'urgent');
            }
          }
        }
      }
    }

    // Periodic visual bogey callout to help player maintain situational awareness
    if (this.time >= this.nextSpottedCallS) {
      const bogey = this.findNearestHostileAir(eng, player.pos, 32_000);
      if (bogey && !this.spottedIds.has(bogey.id)) {
        this.spottedIds.add(bogey.id);
        this.nextSpottedCallS = this.time + 18;
        const nm = Math.max(1, Math.round(Math.hypot(bogey.entity.pos.x - player.pos.x, bogey.entity.pos.y - player.pos.y) / 1852));
        this.pushCallout(`Visual ${bogey.data.name}, ${nm} NM!`, 'urgent');
      }
    }

    // Cover-me auto-intercepts any hostile closing within 18 km of the player
    if (this.state.order === 'cover-me' && weaponsFree && !this.state.targetId && this.state.aamLeft > 0) {
      const threat = this.findNearestHostileAir(eng, player.pos, 18_000);
      if (threat) {
        this.state.targetId = threat.id;
        this.state.targetKind = 'air';
        this.state.targetName = threat.data.name;
        this.pushCallout(`Bandit closing on you — engaging ${threat.data.name}!`, 'urgent');
      }
    }

    // Compute desired 3D steerpoint & speed
    let goalPos: Vec3;
    let wantedSpeed = Math.max(140, player.data.tas);

    if (this.state.targetId && this.state.targetKind === 'air') {
      const air = eng.targets.find((t) => t.id === this.state.targetId && !t.down);
      if (!air) {
        this.state.targetId = null;
        this.state.targetKind = null;
        this.state.targetName = null;
        if (this.state.order !== 'cover-me') this.state.order = 'rejoin';
        goalPos = this.formationPoint(player);
      } else {
        goalPos = air.entity.pos;
        wantedSpeed = Math.min(340, Math.max(240, player.data.tas + 40));
        const d = Math.hypot(goalPos.x - this.state.pos.x, goalPos.y - this.state.pos.y, goalPos.z - this.state.pos.z);
        if (weaponsFree && d < 16_000 && this.state.aamLeft > 0 && this.time >= this.nextWeaponS) {
          this.state.aamLeft--;
          this.nextWeaponS = this.time + 14;
          this.pending.push({ kind: 'air', targetId: air.id, targetName: air.data.name, impactAtS: this.time + clamp(d / 750, 3.5, 9) });
          this.pushCallout(`Fox Two on ${air.data.name}!`, 'urgent');
        }
      }
    } else if (this.state.targetId && this.state.targetKind === 'ground') {
      const gt = eng.strike.ground.find((g) => g.uid === this.state.targetId && !g.destroyed);
      if (!gt) {
        this.state.targetId = null;
        this.state.targetKind = null;
        this.state.targetName = null;
        this.state.order = 'rejoin';
        goalPos = this.formationPoint(player);
      } else {
        goalPos = { x: gt.pos.x, y: gt.pos.y, z: Math.max(gt.pos.z + 450, 500) };
        wantedSpeed = 275;
        const d = Math.hypot(gt.pos.x - this.state.pos.x, gt.pos.y - this.state.pos.y);
        if (weaponsFree && d < 15_000 && this.state.agmLeft > 0 && this.time >= this.nextWeaponS) {
          this.state.agmLeft--;
          this.nextWeaponS = this.time + 16;
          this.pending.push({ kind: 'ground', targetId: gt.uid, targetName: gt.type.name, impactAtS: this.time + clamp(d / 340, 4, 10) });
          this.pushCallout(`Weapons away on ${gt.type.name}!`, 'urgent');
          // Break back toward player after standoff launch
          this.state.targetId = null;
          this.state.targetKind = null;
          this.state.order = 'rejoin';
        }
      }
    } else {
      goalPos = this.formationPoint(player);
      const dist = Math.hypot(goalPos.x - this.state.pos.x, goalPos.y - this.state.pos.y);
      // Smooth catch-up throttle so wingman slides crisply into echelon slot
      wantedSpeed = clamp(player.data.tas + (dist - 120) * 0.25, 115, 360);
    }

    // Smooth 3D pursuit flight dynamics
    const dx = goalPos.x - this.state.pos.x;
    const dy = goalPos.y - this.state.pos.y;
    const horiz = Math.hypot(dx, dy);
    const wantedHdg = horiz > 25 ? Math.atan2(dx, dy) : player.data.heading;
    const hdgErr = wrapRad(wantedHdg - this.state.headingRad);
    const maxTurnRate = 24 * DEG;
    const turnRate = clamp(hdgErr * 1.4, -maxTurnRate, maxTurnRate);
    this.state.headingRad = wrapRad(this.state.headingRad + turnRate * dt);

    const desiredRoll = horiz > 45 ? clamp(turnRate * 2.2, -55 * DEG, 55 * DEG) : player.data.roll;
    this.state.rollRad += (desiredRoll - this.state.rollRad) * Math.min(1, dt * 4.5);

    const terrainFloor = groundAt(this.state.pos.x, this.state.pos.y) + 120;
    const wantedZ = Math.max(goalPos.z, terrainFloor);
    const dz = wantedZ - this.state.pos.z;
    const desiredPitch = clamp(Math.atan2(dz, Math.max(horiz, 350)), -22 * DEG, 26 * DEG);
    this.state.pitchRad += (desiredPitch - this.state.pitchRad) * Math.min(1, dt * 3.5);

    this.state.speedMs += (wantedSpeed - this.state.speedMs) * Math.min(1, dt * 1.6);
    const cp = Math.cos(this.state.pitchRad);
    this.state.vel = {
      x: Math.sin(this.state.headingRad) * cp * this.state.speedMs,
      y: Math.cos(this.state.headingRad) * cp * this.state.speedMs,
      z: Math.sin(this.state.pitchRad) * this.state.speedMs,
    };
    this.state.pos.x += this.state.vel.x * dt;
    this.state.pos.y += this.state.vel.y * dt;
    this.state.pos.z = Math.max(terrainFloor * 0.65, this.state.pos.z + this.state.vel.z * dt);
    this.state.q = attitudeFromEuler(this.state.headingRad, this.state.pitchRad, this.state.rollRad);
  }

  drainCallouts(): WsoCallout[] {
    if (this.callouts.length === 0) return [];
    const out = this.callouts.slice();
    this.callouts.length = 0;
    return out;
  }

  private formationPoint(player: SimState): Vec3 {
    const off = qRotate(player.q, { x: -85, y: 105, z: -8 });
    return {
      x: player.pos.x + off.x,
      y: player.pos.y + off.y,
      z: Math.max(150, player.pos.z + off.z),
    };
  }

  private findNearestHostileAir(eng: Engagement, from: Vec3, maxRangeM: number) {
    let best = null;
    let bestD = maxRangeM;
    for (const t of eng.targets) {
      if (t.down || t.team !== 'red') continue;
      const d = Math.hypot(t.entity.pos.x - from.x, t.entity.pos.y - from.y);
      if (d < bestD) { bestD = d; best = t; }
    }
    return best;
  }

  private killTargetViaParts(eng: Engagement, targetIndex: number): void {
    const t = eng.targets[targetIndex];
    if (!t || !t.data.damage) return;
    for (const p of t.data.damage.parts) {
      if (p.onDestroyed === 'kill') {
        eng.hitTargetPart(targetIndex, p.id, (p.hp ?? 50) * 3, true);
        return;
      }
    }
    const first = t.data.damage.parts[0];
    if (first) eng.hitTargetPart(targetIndex, first.id, (first.hp ?? 50) * 3, true);
  }

  private pushCallout(text: string, priority: WsoCallout['priority']): void {
    this.callouts.push({ callsign: this.state.callsign, text, spoken: `${this.state.callsign}, ${text}`, priority });
  }
}
