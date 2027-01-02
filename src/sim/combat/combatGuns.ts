import type { SimState } from '../sim';
import { DEG, add, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Vec3 } from '../vec';
import type { Battlespace } from '../battle/battlespace';
import { K_OPTICAL, lineOfSight } from '../sensors/lineOfSight';
import { type DamageSpec, type DamageState, type SurfaceMarkKind } from './damage';
import { muzzleWorld, shellDamage, shellVsJet, stepGun, stepShell, SHELL_LIFE_S, type JetPose, type Shell } from './gun';
import { canDeployTuchaSmoke, type GroundTarget } from './groundTargets';
import { closestApproach } from './missileFlight';
import type { Strike, StrikePlayer } from './strike';
import { PLAYER, type CombatEvent, type CombatTarget } from './engagementTypes';

// Pure ballistic gun subsystem: player aircraft cannon, AI defensive gunners, and swept 3D air/ground shell hit resolution.

export interface PlayerGunRuntime {
  trigger: boolean;
  rounds: number;
  firing: boolean;
  acc: number;
  readonly caliberMm: number;
  /** How far either side of the middle the barrels are (m), and the full angle the shots scatter over (rad). */
  readonly muzzleSideM: number;
  readonly dispersionRad: number;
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
  groundAt: (x: number, y: number) => number;
  windAt?: (p: Vec3, t: number) => Vec3;
  deltaT?: number;
  hitTargetPart: (index: number, partId: string, points: number, incendiary?: boolean, byPlayer?: boolean, byId?: string) => void;
  hitPlayerParts: (
    parts: Array<{ partId: string; points: number }>,
    byId: string,
    opts?: { incendiary?: boolean; localPos?: Vec3; localDir?: Vec3; caliberMm?: number; markKind?: SurfaceMarkKind },
  ) => void;
}

function findGroundShellHit(
  s: Shell,
  ground: ReadonlyArray<GroundTarget>,
  filterFaction?: 'nato' | 'soviet',
): { gt: GroundTarget; hitPt: Vec3 } | null {
  const seg = sub(s.pos, s.prevPos);
  const segLen2 = dot(seg, seg);
  for (const gt of ground) {
    if (gt.destroyed || gt.type.kind === 'marker' || gt.type.kind === 'runway' || gt.type.kind === 'bridge') continue;
    if (filterFaction && gt.type.faction !== filterFaction) continue;
    const hr = Math.max(4.5, gt.type.sizeM[0] * 0.55);
    const hTop = gt.pos.z + Math.max(3.0, gt.type.sizeM[2] + 1.5);
    const tNear = segLen2 > 1e-9 ? Math.max(0, Math.min(1, dot(sub(gt.pos, s.prevPos), seg) / segLen2)) : 1;
    const nearPt = add(s.prevPos, scale(seg, tNear));
    if (nearPt.z <= hTop && nearPt.z >= gt.pos.z - 2 && Math.hypot(nearPt.x - gt.pos.x, nearPt.y - gt.pos.y) <= hr) {
      return { gt, hitPt: nearPt };
    }
  }
  return null;
}

function strikePlayerFrom(player: SimState): StrikePlayer {
  return { pos: player.pos, vel: player.vel, q: player.q, omega: player.omega, weightOnWheels: player.data.weightOnWheels };
}

/** Step player cannon, AI bomber/fighter gunners, shell ballistics, and swept air-to-air / air-to-ground hit checks. */
export function stepCombatGuns(ctx: StepCombatGunsContext): void {
  const { dt, time, player, playerSpec, playerDamage, playerGun, targets, shells, strike, b, events, groundAt } = ctx;
  const deltaT = ctx.deltaT ?? 0;
  const windAt = ctx.windAt;
  const zeroWind: Vec3 = { x: 0, y: 0, z: 0 };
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
      const sideY = (playerGun.rounds % 4 === 0 ? 1 : -1) * playerGun.muzzleSideM;
      const muzzleOff = qRotate(player.q, { x: 2.4, y: sideY, z: 1.05 });
      const muzzlePos = { x: player.pos.x + muzzleOff.x, y: player.pos.y + muzzleOff.y, z: player.pos.z + muzzleOff.z };
      const disp = playerGun.dispersionRad;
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
    if (!gun || !t.gun || !t.damage || t.fall || t.down || t.calledDead) continue;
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
        if (other.down || other.fall || other.calledDead || other.team === t.team || other.damage?.destroyed) continue;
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
      deltaT,
    );
    for (const s of r.shells) {
      s.by = t.id;
      shells.push(s);
    }
    if (r.burstStarted) events.push({ kind: 'gunBurst', time, shooterId: t.id, shooterName: t.data.name, targetId, isTailGun: true, durS: r.burstS, pos: muzzle });
  }

  for (let i = shells.length - 1; i >= 0; i--) {
    const s = shells[i]!;
    stepShell(s, dt, windAt ? windAt(s.pos, time) : zeroWind, deltaT);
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
            t.creditedTo = PLAYER;
            b.remove(t.id);
            events.push({ kind: 'kill', time, targetId: t.id, targetName: t.data.name, cause: playerGun.name, byPlayer: true, byId: PLAYER });
          }
          break;
        }
      }
      if (!hitSomething) {
        const gHit = findGroundShellHit(s, strike.ground);
        if (gHit) {
          hitSomething = true;
          const { gt } = gHit;
          const dmg = (gt.type.kind === 'vehicle' || gt.type.kind === 'radar' || gt.type.kind === 'sam' || gt.type.kind === 'spaag' || gt.type.kind === 'aircraft')
            ? 0.24
            : gt.type.kind === 'ship'
              ? 0.025
              : 0.07;
          gt.damage = Math.min(1, gt.damage + dmg);
          if (gt.damage >= 1) strike.destroyGround(gt.uid);
        }
      }
      if (hitSomething || s.ageS > 2.4 || s.pos.z <= groundAt(s.pos.x, s.pos.y)) shells.splice(i, 1);
      continue;
    }

    const shooter = targets.find((t) => t.id === s.by);
    const shooterTeam = s.rocketWarhead?.team ?? s.groundDmg?.team ?? shooter?.team ?? 'red';
    let hitTarget = false;
    let struckGround = false;
    // What an enemy or friendly cannon round does is the same whoever it hits: the gun's own shell data if it has it, else its points on the part struck.
    if (!s.rocketWarhead && shooterTeam === 'red') {
      const dmg = playerSpec;
      const hit = dmg && playerLive ? shellVsJet(s, prev, now, dmg) : null;
      if (hit && dmg) {
        const gun = shooter?.data.gun;
        const aiPts = shooter?.fighterAi?.spec.gunDamagePoints ?? 24;
        const cal = gun ? 23 : aiPts >= 50 ? 30 : 23;
        const hits = gun ? shellDamage(gun, dmg, hit.entryBody, hit.dirBody, hit.relSpeed) : [{ partId: hit.part.id, points: aiPts }];
        ctx.hitPlayerParts(hits, s.by, {
          incendiary: gun ? s.incendiary : true,
          localPos: hit.entryBody,
          localDir: hit.dirBody,
          caliberMm: cal,
          markKind: cal >= 25 || gun ? 'autocannon' : 'bullet',
        });
        hitTarget = true;
      }
    }
    if (!s.rocketWarhead && !hitTarget) {
      const aiDmgPts = shooter?.fighterAi?.spec.gunDamagePoints ?? 24;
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
            let hits: Array<{ partId: string; points: number }> = [{ partId: struckPartId, points: aiDmgPts }];
            if (shooterGun) {
              const tgtPrev = sub(e.pos, scale(e.vel, dt));
              const detail = shellVsJet(s, { pos: tgtPrev, vel: e.vel, q: e.q }, { pos: e.pos, vel: e.vel, q: e.q }, t.data.damage);
              if (detail) hits = shellDamage(shooterGun, t.data.damage, detail.entryBody, detail.dirBody, detail.relSpeed);
            }
            const idx = targets.indexOf(t);
            for (const h of hits) ctx.hitTargetPart(idx, h.partId, h.points, true, false, s.by);
          } else {
            t.down = true;
            t.creditedTo = s.by;
            b.remove(t.id);
            events.push({ kind: 'kill', time, targetId: t.id, targetName: t.data.name, cause: `${shooter?.data.name ?? 'AI'} cannon`, byPlayer: false, byId: s.by });
          }
          break;
        }
      }
    }
    if (!hitTarget && (s.rocketWarhead || s.groundDmg)) {
      const opposingFaction: 'nato' | 'soviet' = shooterTeam === 'red' ? 'nato' : 'soviet';
      const gHit = findGroundShellHit(s, strike.ground, opposingFaction);
      if (gHit) {
        hitTarget = true;
        struckGround = true;
        const { gt, hitPt } = gHit;
        if (s.rocketWarhead) {
          strike.burstWarhead(
            { x: hitPt.x, y: hitPt.y, z: Math.max(hitPt.z, groundAt(hitPt.x, hitPt.y) + 0.5) },
            s.rocketWarhead.name,
            s.rocketWarhead.warhead,
            false,
            strikePlayerFrom(player),
            s.by,
            true,
            s.rocketWarhead.team,
          );
        } else if (s.groundDmg) {
          const dmg = gt.type.kind === 'armour' ? s.groundDmg.armour : s.groundDmg.soft;
          gt.damage = Math.min(1, gt.damage + dmg);
          if (gt.damage >= 1) {
            strike.destroyGround(gt.uid, s.by, s.groundDmg.team);
          } else if (canDeployTuchaSmoke(gt) && (gt.smokeCharges ?? 1) > 0 && (gt.smokeRemainingS ?? 0) <= 0) {
            gt.smokeRemainingS = 14;
            gt.smokeCharges = Math.max(0, (gt.smokeCharges ?? 1) - 1);
          }
        }
      }
    }
    const gndZ = groundAt(s.pos.x, s.pos.y);
    const hitGround = s.pos.z <= gndZ;
    if (!hitTarget && hitGround && s.rocketWarhead) {
      strike.burstWarhead(
        { x: s.pos.x, y: s.pos.y, z: Math.max(gndZ, 0) + 0.5 },
        s.rocketWarhead.name,
        s.rocketWarhead.warhead,
        false,
        strikePlayerFrom(player),
        s.by,
        true,
        s.rocketWarhead.team,
      );
    }
    if (s.groundDmg && !s.rocketWarhead && (hitGround || struckGround)) strike.underGunfire(s.pos);
    if (hitTarget || s.ageS > SHELL_LIFE_S || hitGround) shells.splice(i, 1);
  }
}
