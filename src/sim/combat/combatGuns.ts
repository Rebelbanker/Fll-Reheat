import type { SimState } from '../sim';
import { DEG, add, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Vec3 } from '../vec';
import type { Battlespace } from '../battle/battlespace';
import { K_OPTICAL, lineOfSight } from '../sensors/lineOfSight';
import { nearestPart, type DamageSpec, type DamageState, type SurfaceMarkKind } from './damage';
import { muzzleWorld, shellDamage, shellVsJet, stepGun, stepShell, SHELL_LIFE_S, type JetPose, type Shell } from './gun';
import { closestApproach } from './missileFlight';
import type { Strike } from './strike';
import { PLAYER, type CombatEvent, type CombatTarget } from './engagementTypes';

// Pure ballistic gun subsystem: player aircraft cannon, AI defensive gunners, and swept 3D air/ground shell hit resolution.

export interface PlayerGunRuntime {
  trigger: boolean;
  rounds: number;
  firing: boolean;
  acc: number;
  readonly caliberMm: number;
  readonly name: string;
  readonly muzzleMs: number;
  readonly stepS: number;
  readonly roundsPerBurst: number;
  readonly damage: number;
  readonly gunInop?: boolean;
}

export interface StepCombatGunsContext {
  dt: number;
  time: number;
  player: SimState;
  playerPrev: JetPose | null;
  playerSpec: DamageSpec | null;
  playerDamage: DamageState | null;
  playerGun: PlayerGunRuntime;
  targets: ReadonlyArray<CombatTarget>;
  shells: Shell[];
  strike: Strike;
  b: Battlespace;
  events: CombatEvent[];
  lethalityScale: number;
  groundAt: (x: number, y: number) => number;
  hitTargetPart: (index: number, partId: string, points: number, incendiary?: boolean, byPlayer?: boolean) => void;
  hitPlayerParts: (
    parts: Array<{ partId: string; points: number }>,
    byId: string,
    opts?: { incendiary?: boolean; localPos?: Vec3; localDir?: Vec3; caliberMm?: number; markKind?: SurfaceMarkKind },
  ) => void;
}

/** Step player cannon, AI bomber/fighter gunners, shell ballistics, and swept air-to-air / air-to-ground hit checks. */
export function stepCombatGuns(ctx: StepCombatGunsContext): void {
  const { dt, time, player, playerSpec, playerDamage, playerGun, targets, shells, strike, b, events, lethalityScale, groundAt } = ctx;
  const now: JetPose = { pos: player.pos, vel: player.vel, q: player.q };
  const prev = ctx.playerPrev ?? now;
  const playerLive = !!playerSpec && !!playerDamage && !playerDamage.destroyed;

  // Player aircraft cannon (F-4J SUU-23/A 20mm Vulcan OR BAC Lightning F.6 twin 30mm ADEN Mk.4 cannons)
  const canFireGun = playerGun.trigger && playerGun.rounds > 0 && !playerGun.gunInop && !player.crashed && !player.data.weightOnWheels;
  playerGun.firing = canFireGun;
  if (canFireGun) {
    playerGun.acc += dt;
    const stepS = playerGun.stepS;
    while (playerGun.acc >= stepS && playerGun.rounds > 0) {
      playerGun.acc -= stepS;
      playerGun.rounds = Math.max(0, playerGun.rounds - playerGun.roundsPerBurst);
      const sideY = playerGun.caliberMm === 30 ? ((playerGun.rounds % 4 === 0 ? 1 : -1) * 0.48) : 0;
      const muzzleOff = qRotate(player.q, { x: 2.4, y: sideY, z: 1.05 });
      const muzzlePos = { x: player.pos.x + muzzleOff.x, y: player.pos.y + muzzleOff.y, z: player.pos.z + muzzleOff.z };
      const disp = playerGun.caliberMm === 30 ? 0.007 : 0.009;
      const dispY = (b.rng.next() - 0.5) * disp;
      const dispZ = (b.rng.next() - 0.5) * disp;
      const dirW = qRotate(player.q, normalize({ x: 1, y: dispY, z: dispZ }));
      const vel = {
        x: player.vel.x + dirW.x * playerGun.muzzleMs,
        y: player.vel.y + dirW.y * playerGun.muzzleMs,
        z: player.vel.z + dirW.z * playerGun.muzzleMs,
      };
      shells.push({ pos: { ...muzzlePos }, prevPos: { ...muzzlePos }, vel, ageS: 0, tracer: true, incendiary: true, by: PLAYER });
    }
  } else {
    playerGun.acc = 0;
  }

  for (const t of targets) {
    const gun = t.data.gun;
    if (!gun || !t.gun || !t.damage || t.fall || t.down) continue;
    const crew = t.damage.parts[gun.crewPart];
    const e = t.entity;
    const muzzle = muzzleWorld(gun, e.pos, e.q);
    const crewOk = !!crew && !crew.destroyed && !t.damage.gunInop;
    const cosCone = Math.cos(gun.coneHalfAngleDeg * DEG);

    // Pick closest live opposing aircraft (player or AI interceptor) inside tail turret cone & trackRangeM with optical LOS
    let targetId = PLAYER;
    let targetPos = now.pos;
    let targetVel = now.vel;
    let targetEcmDb = b.entity(PLAYER)?.ecmDb ?? 0;
    let losOk = false;
    if (crewOk) {
      let bestDist = Infinity;
      const tryPick = (candId: string, candPos: Vec3, candVel: Vec3, candEcmDb: number) => {
        const to = sub(candPos, muzzle);
        const R = length(to);
        if (R < 1 || R > gun.gunner.trackRangeM || R >= bestDist) return;
        const bodyDir = qRotateInv(e.q, scale(to, 1 / R));
        if (-bodyDir.x < cosCone) return;
        if (b.env.los && !lineOfSight(b.env.los, muzzle, candPos, { k: K_OPTICAL }).clear) return;
        bestDist = R;
        targetId = candId;
        targetPos = candPos;
        targetVel = candVel;
        targetEcmDb = candEcmDb;
        losOk = true;
      };
      if (t.team !== 'blue' && playerLive) {
        tryPick(PLAYER, now.pos, now.vel, b.entity(PLAYER)?.ecmDb ?? 0);
      }
      for (const other of targets) {
        if (other.down || other.fall || other.team === t.team || other.damage?.destroyed) continue;
        tryPick(other.id, other.entity.pos, other.entity.vel, other.entity.ecmDb ?? 0);
      }
      if (!losOk) {
        losOk = t.team !== 'blue' && playerLive && (!b.env.los || lineOfSight(b.env.los, muzzle, now.pos, { k: K_OPTICAL }).clear);
      }
    }

    const effDt = (targetEcmDb >= 8 && t.gun.mode === 'idle') ? dt * 0.55 : dt;
    const r = stepGun(
      gun,
      t.gun,
      { pos: e.pos, vel: e.vel, q: e.q, targetPos, targetVel, crewAlive: crewOk && (losOk || playerLive), losClear: losOk },
      effDt,
      b.rng,
    );
    for (const s of r.shells) {
      s.by = t.id;
      shells.push(s);
    }
    if (r.burstStarted) events.push({ kind: 'gunBurst', time, shooterId: t.id, shooterName: t.data.name, targetId, isTailGun: true, durS: r.burstS, pos: muzzle });
  }

  for (let i = shells.length - 1; i >= 0; i--) {
    const s = shells[i]!;
    stepShell(s, dt);
    if (s.by === PLAYER) {
      let hitSomething = false;
      for (const t of targets) {
        if (t.down || t.team !== 'red') continue;
        const e = t.entity;
        let struckPartId: string | null = null;
        if (t.damage && t.data.damage) {
          const tgtPrevPos = sub(e.pos, scale(e.vel, dt));
          const tgtStrike = shellVsJet(s, { pos: tgtPrevPos, vel: e.vel, q: e.q }, { pos: e.pos, vel: e.vel, q: e.q }, t.data.damage);
          if (tgtStrike) struckPartId = tgtStrike.part.id;
        } else {
          const rHit = t.data.enginesM && t.data.enginesM.length >= 4 ? 18 : 7.5;
          const relPos0 = sub(s.prevPos, sub(e.pos, scale(e.vel, dt)));
          const relVel = sub(s.vel, e.vel);
          if (closestApproach(relPos0, relVel, dt).distanceM <= rHit) struckPartId = '';
        }
        if (struckPartId !== null) {
          hitSomething = true;
          if (t.damage && t.data.damage && struckPartId) {
            ctx.hitTargetPart(targets.indexOf(t), struckPartId, playerGun.damage, true);
          } else {
            t.down = true;
            b.remove(t.id);
            events.push({ kind: 'kill', time, targetId: t.id, targetName: t.data.name, cause: playerGun.name, byPlayer: true });
          }
          break;
        }
      }
      if (!hitSomething) {
        for (const gt of strike.ground) {
          if (gt.destroyed || gt.type.kind === 'marker' || gt.type.kind === 'runway') continue;
          const hr = Math.max(4.5, gt.type.sizeM[0] * 0.55);
          const hTop = gt.pos.z + Math.max(3.0, gt.type.sizeM[2] + 1.5);
          const seg = sub(s.pos, s.prevPos);
          const segLen2 = dot(seg, seg);
          const tNear = segLen2 > 1e-9 ? Math.max(0, Math.min(1, dot(sub(gt.pos, s.prevPos), seg) / segLen2)) : 1;
          const nearPt = add(s.prevPos, scale(seg, tNear));
          if (nearPt.z <= hTop && nearPt.z >= gt.pos.z - 2 && Math.hypot(nearPt.x - gt.pos.x, nearPt.y - gt.pos.y) <= hr) {
            hitSomething = true;
            const dmg = (gt.type.kind === 'vehicle' || gt.type.kind === 'radar' || gt.type.kind === 'sam' || gt.type.kind === 'spaag')
              ? 0.24
              : gt.type.kind === 'ship'
                ? 0.025
                : 0.07;
            gt.damage = Math.min(1, gt.damage + dmg);
            if (gt.damage >= 1) strike.destroyGround(gt.uid);
            break;
          }
        }
      }
      if (hitSomething || s.ageS > 2.4 || s.pos.z <= groundAt(s.pos.x, s.pos.y)) shells.splice(i, 1);
      continue;
    }

    const shooter = targets.find((t) => t.id === s.by);
    const shooterTeam = shooter?.team ?? 'red';
    let hitTarget = false;
    if (shooterTeam === 'red') {
      const dmg = playerSpec;
      const hit = dmg && playerLive ? shellVsJet(s, prev, now, dmg) : null;
      if (hit) {
        const gun = shooter?.data.gun;
        if (gun && dmg) {
          const hits = shellDamage(gun, dmg, hit.entryBody, hit.dirBody, hit.relSpeed);
          ctx.hitPlayerParts(
            lethalityScale === 1 ? hits : hits.map((h) => ({ ...h, points: h.points * lethalityScale })),
            s.by,
            { incendiary: s.incendiary, localPos: hit.entryBody, localDir: hit.dirBody, caliberMm: 23, markKind: 'autocannon' },
          );
        } else if (shooter?.fighterAi && dmg) {
          const near = nearestPart(dmg, playerDamage, hit.entryBody);
          const partId = near.part?.id ?? dmg.parts[0]?.id;
          const pts = (shooter.fighterAi.spec.gunDamagePoints ?? 24) * 0.65 * lethalityScale;
          const cal = (shooter.fighterAi.spec.gunDamagePoints ?? 24) >= 50 ? 30 : 23;
          if (partId) {
            ctx.hitPlayerParts([{ partId, points: pts }], s.by, {
              incendiary: true,
              localPos: hit.entryBody,
              localDir: hit.dirBody,
              caliberMm: cal,
              markKind: cal >= 25 ? 'autocannon' : 'bullet',
            });
          }
        }
        hitTarget = true;
      }
    }
    if (!hitTarget) {
      const aiDmgPts = shooter?.fighterAi?.spec.gunDamagePoints ?? 34;
      for (const t of targets) {
        if (t.down || t.team === shooterTeam || t.id === s.by) continue;
        const e = t.entity;
        let struckPartId: string | null = null;
        if (t.damage && t.data.damage) {
          const tgtPrevPos = sub(e.pos, scale(e.vel, dt));
          const tgtStrike = shellVsJet(s, { pos: tgtPrevPos, vel: e.vel, q: e.q }, { pos: e.pos, vel: e.vel, q: e.q }, t.data.damage);
          if (tgtStrike) struckPartId = tgtStrike.part.id;
        } else {
          const rHit = t.data.enginesM && t.data.enginesM.length >= 4 ? 18 : 7.5;
          const relPos0 = sub(s.prevPos, sub(e.pos, scale(e.vel, dt)));
          if (closestApproach(relPos0, sub(s.vel, e.vel), dt).distanceM <= rHit) struckPartId = '';
        }
        if (struckPartId !== null) {
          hitTarget = true;
          const shooterGun = shooter?.data.gun;
          if (t.damage && t.data.damage && struckPartId) {
            let pts = aiDmgPts;
            if (shooterGun) {
              const e = t.entity;
              const tgtPrev = sub(e.pos, scale(e.vel, dt));
              const detail = shellVsJet(s, { pos: tgtPrev, vel: e.vel, q: e.q }, { pos: e.pos, vel: e.vel, q: e.q }, t.data.damage);
              if (detail) {
                const hits = shellDamage(shooterGun, t.data.damage, detail.entryBody, detail.dirBody, detail.relSpeed);
                pts = hits.reduce((sum, h) => sum + h.points, 0) || aiDmgPts;
              }
            }
            ctx.hitTargetPart(targets.indexOf(t), struckPartId, pts * lethalityScale, true, false);
          } else {
            t.down = true;
            b.remove(t.id);
            events.push({ kind: 'kill', time, targetId: t.id, targetName: t.data.name, cause: `${shooter?.data.name ?? 'AI'} cannon` });
          }
          break;
        }
      }
    }
    if (hitTarget || s.ageS > SHELL_LIFE_S || s.pos.z <= groundAt(s.pos.x, s.pos.y)) shells.splice(i, 1);
  }
}
