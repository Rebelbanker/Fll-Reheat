import {
  SIM_DT, WINGMAN, neutralInput, sovietBranchForGroundType, storesEffect, syncPlayer,
  type AaaThreatCue, type AircraftSpec, type AutopilotTarget, type AwacsController, type AwacsStepInput, type Battlespace, type CarriedStore,
  type ControlInput, type CrewEscape, type CruiseAutopilot, type EjectionSequence, type PathHold, type Engagement, type GroundWarSystem,
  type NavalGunSystem, type PackageTotSnapshot, type Simulation, type StrikePackageDirector,
  type TerrainFollower, type Vec3, type WingmanDirector,
} from '../sim';
import type { SortieLog } from '../mission/debrief';
import type { TacviewRecorder } from '../mission/tacviewTape';
import type { SessionTransport } from './sessionTransport';

// Extracted from src/main.ts: fixed-timestep accumulator runner & single-tick simulation coordinator.
// Keeps `src/main.ts` focused on composition & WebGPU rendering while making the sim loop testable in Node.

const KT_MS = 1852 / 3600;

export interface FixedStepRunnerOptions {
  simDt?: number;
  maxWallMs?: number;
  onStep: () => void;
  onEjectionStep: () => void;
}

export interface FixedStepAdvanceInput {
  dt: number;
  warp: number;
  paused: boolean;
  crashed: boolean;
  ejectionActive: boolean;
  nowMs?: () => number;
}

export interface FixedStepRunner {
  readonly simRate: number;
  readonly accumulator: number;
  alpha(holdPose: boolean): number;
  resetAccumulator(): void;
  advance(input: FixedStepAdvanceInput): number;
}

/** Create a fixed-timestep accumulator runner with wall-clock stall guard and time-warp clamping. */
export function createFixedStepRunner(opts: FixedStepRunnerOptions): FixedStepRunner {
  const simDt = opts.simDt ?? SIM_DT;
  const maxWallMs = opts.maxWallMs ?? 40;
  let acc = 0;
  let simRate = 1;

  return {
    get simRate() { return simRate; },
    get accumulator() { return acc; },
    alpha(holdPose: boolean): number {
      return holdPose ? 1 : acc / simDt;
    },
    resetAccumulator(): void {
      acc = 0;
    },
    advance(input: FixedStepAdvanceInput): number {
      const { dt, warp, paused, crashed, ejectionActive } = input;
      const clock = input.nowMs ?? (() => performance.now());
      if (!paused && (!crashed || ejectionActive)) {
        acc += dt * warp;
        let steps = 0;
        const maxSteps = Math.ceil((0.1 * warp) / simDt) + 4;
        const started = clock();
        while (acc >= simDt && steps < maxSteps) {
          if (crashed && ejectionActive) {
            opts.onEjectionStep();
          } else {
            opts.onStep();
          }
          acc -= simDt;
          steps++;
          if ((crashed && !ejectionActive) || clock() - started > maxWallMs) break;
        }
        if (acc > 0.25) acc = 0;
        simRate += ((steps * simDt) / Math.max(dt, 1e-3) - simRate) * 0.1;
        return steps;
      }
      acc = 0;
      return 0;
    },
  };
}

export interface SimulationTickState {
  lastBayDoor: number;
  lastAirborneSinkFpm: number;
  lastGroundBattleHudMs: number;
  prevGunRoundsLeft: number;
  pendingNavalFlakAudio: number;
  latestPackageTot: PackageTotSnapshot | null;
  pendingPackageCallouts: Array<{ callsign: string; text: string; spoken: string; priority: 'normal' | 'urgent' }>;
  pendingPackageImpacts: Array<{ pos: Vec3; targetName: string; destroyed: boolean; suppressedCount: number }>;
}

export interface SimulationTickContext {
  sim: Simulation;
  spec: AircraftSpec;
  eng: Engagement;
  tfr: TerrainFollower;
  autopilot: CruiseAutopilot;
  /** Automatic trim: keeps the climb angle and bank the pilot left the aircraft in. */
  pathHold: PathHold;
  groundWar: GroundWarSystem;
  navalGuns: NavalGunSystem;
  wingman: WingmanDirector | null;
  packageDirector: StrikePackageDirector | null;
  awacs: AwacsController;
  ejection: EjectionSequence;
  /** The crews of all other aircraft, when they have to get out. */
  crews?: CrewEscape;
  battle: Battlespace | null;
  sortieLog: SortieLog;
  tacview: TacviewRecorder;
  transport?: SessionTransport;
  manual: ControlInput;
  demoActive: boolean;
  demoController: (s: Simulation) => ControlInput;
  /** What the autopilot's route hold follows: the next waypoint, or the way home. */
  autopilotTarget: () => AutopilotTarget;
  hostilitiesOpen: boolean;
  initialStores: ReadonlyArray<CarriedStore>;
  groundAt: (x: number, y: number) => number;
  rainRate?: () => number;
  buildAwacsInput: (dtS: number) => AwacsStepInput;
  state: SimulationTickState;
  nowMs?: () => number;
  onBeforeStep?: () => void;
  onCapturePose?: () => void;
  onStoresVisualChange?: (bayDoor: number) => void;
  sampleTacview?: (force: boolean) => void;
  flashHud?: (text: string, nowMs: number, durationMs?: number) => void;
}

/** Execute one deterministic `SIM_DT` tick of flight physics, combat, IADS, naval AAA, wingman, AWACS, and telemetry. */
export function stepSimulationTick(ctx: SimulationTickContext): void {
  const {
    sim, spec, eng, tfr, autopilot, pathHold, groundWar, navalGuns, wingman, packageDirector,
    awacs, ejection, battle, sortieLog, tacview, transport, manual, demoActive,
    demoController, autopilotTarget, hostilitiesOpen, initialStores, groundAt,
    buildAwacsInput, state,
  } = ctx;

  ctx.onBeforeStep?.();
  const unmanned = ejection.active;
  const wanted = unmanned
    ? { ...neutralInput(), throttle: Math.min(sim.state.lastInput.throttle, 0.35), gearDown: sim.state.lastInput.gearDown, flapSetting: sim.state.lastInput.flapSetting, assist: false }
    : demoActive ? demoController(sim) : manual;
  if (demoActive || unmanned) {
    tfr.setSwitch(false);
    autopilot.reset();
  }
  const afterAp = demoActive || unmanned
    ? wanted
    : autopilot.step(sim.state, wanted, { ...autopilotTarget(), tfrActive: tfr.mode === 'on' || tfr.mode === 'flyup' }, SIM_DT);

  const afterTfr = demoActive || unmanned ? wanted : tfr.step(sim.state, spec, groundAt, afterAp, SIM_DT, ctx.rainRate ? ctx.rainRate() : 0);
  if (demoActive || unmanned) pathHold.reset();
  const finalInput = demoActive || unmanned
    ? wanted
    : pathHold.step(sim.state, spec, afterTfr, { climbTaken: tfr.active || autopilot.altitudeHold, bankTaken: autopilot.lateralHold || tfr.mode === 'flyup' }, SIM_DT);
  transport?.submitLocalInput(finalInput, sim.state.tick);
  sim.fx = eng.playerFx;
  sim.step(finalInput);

  if (!sim.state.data.weightOnWheels) {
    state.lastAirborneSinkFpm = -sim.state.vel.z / 0.00508;
  }
  sortieLog.sampleFlight(sim.state.data.tas / KT_MS);
  eng.syncPlayer(sim.state, sim.stores.rcsM2, sim.stores.rcsProfile);
  eng.step(SIM_DT);
  ctx.crews?.step(SIM_DT, eng, groundAt);

  groundWar.step(SIM_DT, eng.strike.ground, sim.state.pos, groundAt, {
    air: eng.b.env.air,
    jets: () => [
      ...(sim.state.crashed || ejection.active ? [] : [{ pos: sim.state.pos, vel: sim.state.vel, team: 'blue' as const }]),
      ...eng.targets.filter((t) => !t.down && !t.fall && !t.landed).map((t) => ({ pos: t.entity.pos, vel: t.entity.vel, team: t.team })),
    ],
  });
  const nowMs = (ctx.nowMs ?? (() => performance.now()))();
  for (const ge of groundWar.drainEvents()) {
    tacview.recordFlash({
      t: sim.state.time,
      x: ge.pos.x,
      y: ge.pos.y,
      kind: 'kill',
      label: `${ge.killerFaction === 'nato' ? 'NATO' : 'RED'} GND ${ge.victimName.slice(0, 12)}`,
    });
    if (Math.hypot(ge.pos.x - sim.state.pos.x, ge.pos.y - sim.state.pos.y) <= 18_000 && nowMs - state.lastGroundBattleHudMs >= 8_000) {
      state.lastGroundBattleHudMs = nowMs;
      ctx.flashHud?.(
        ge.killerFaction === 'nato'
          ? `GROUND BATTLE: ${ge.killerName} knocked out Soviet ${ge.victimName}`
          : `GROUND BATTLE: Soviet ${ge.killerName} knocked out NATO ${ge.victimName}`,
        nowMs,
        4500,
      );
    }
  }

  if (eng.playerGunRounds < state.prevGunRoundsLeft) {
    sortieLog.recordGunRounds(state.prevGunRoundsLeft - eng.playerGunRounds);
    state.prevGunRoundsLeft = eng.playerGunRounds;
  }

  // Only NATO weapons: ships do not shoot at bombs and missiles from their own side.
  const incomingOrdnance = [
    ...eng.strike.bombs.filter((b) => !b.safe && !(b.ownerId && eng.targets.some((t) => t.id === b.ownerId && t.team === 'red'))).map((b) => ({ id: `bomb:${b.id}`, pos: b.st.pos, vel: b.st.vel })),
    ...eng.missiles.filter((m) => !m.done && m.team !== 'red' && m.weapon.class !== 'aam-ir' && m.weapon.class !== 'aam-sarh').map((m) => ({
      id: `msl:${m.id}`, pos: m.st.pos, vel: m.st.vel, visualCiwsOnly: m.weapon.class === 'ashm',
    })),
  ];
  const aiGunThreatTargets = eng.targets
    .filter((t) => !t.down && !t.fall && !t.calledDead && !(t.damage?.destroyed ?? false))
    .map((t) => ({
      id: t.id,
      pos: t.entity.pos,
      vel: t.entity.vel,
      nz: t.fighterAi?.lastG ?? 1,
      alive: true,
      q: t.entity.q,
      team: t.team,
      damageSpec: t.data.damage,
    }));
  const cuedTargets = eng.iads.cuedTargetsForNavalGuns(sim.state.time);
  const natoCuedTargets = eng.natoIads.cuedTargetsForGuns(sim.state.time);
  for (const st of eng.samDefense.sites.values()) {
    if (!st.locking || !st.lockedTargetId) continue;
    const g = eng.strike.ground.find((x) => x.uid === st.uid && !x.destroyed);
    if (g) {
      cuedTargets.push({ targetId: st.lockedTargetId, pos: g.pos, branch: sovietBranchForGroundType(g.type.id) });
    }
  }
  const alertSources: Array<{ x: number; y: number; z: number }> = [];
  for (const c of eng.strike.craters) {
    if (sim.state.time - c.time <= 180) alertSources.push(c.pos);
  }
  for (const m of eng.samDefense.missiles) {
    if (!m.done) alertSources.push(m.st.pos);
  }

  const localId = eng.localPilotId;
  const navalOut = navalGuns.step(
    SIM_DT,
    eng.strike.ground,
    {
      id: localId,
      pos: sim.state.pos,
      vel: sim.state.vel,
      nz: sim.state.data.nz,
      alive: !sim.state.crashed && !ejection.active && !eng.playerOut,
      q: sim.state.q,
      team: 'blue',
      damageSpec: eng.playerSpec ?? undefined,
      ecmDb: eng.rwr.activeEcmDb(eng.stores),
    },
    incomingOrdnance,
    hostilitiesOpen,
    eng.b.env.los,
    groundAt,
    aiGunThreatTargets,
    { air: eng.b.env.air, cuedTargets, alertSources, natoCuedTargets, sunDir: eng.b.env.sunDir, windAt: eng.b.env.windAt, deltaT: sim.deltaT, timeS: sim.state.time },
  );
  eng.ingestAaaSpots(navalOut.spottedContacts);
  eng.setActiveGunLocks(navalGuns.activeRadarLockUids(localId));
  if (navalGuns.hasActiveFire()) {
    const aaaMap = new Map<string, AaaThreatCue[]>();
    for (const t of eng.targets) {
      if (t.id === WINGMAN || t.down || t.fall || t.landed) continue;
      const cues = navalGuns.activeAaaThreatsFor(t.id, t.entity.pos, eng.strike.ground, t.team);
      if (cues.length > 0) aaaMap.set(t.id, cues);
    }
    eng.setActiveAaaThreats(aaaMap);
  } else {
    eng.setActiveAaaThreats(null);
  }
  if (navalOut.newBursts > 0) state.pendingNavalFlakAudio = Math.min(1, state.pendingNavalFlakAudio + 0.35 * navalOut.newBursts);
  for (const hit of navalOut.playerHits) {
    eng.applyExternalProjectileHit(hit, localId);
    sortieLog.recordDamage(sim.state.time, `Hit by Soviet ${hit.weapon} (${hit.caliberMm}mm naval AAA, ${Math.round(hit.damagePoints)} dmg)`, true);
  }
  for (const hit of navalOut.aiHits) {
    eng.applyExternalProjectileHit(hit, hit.targetId);
  }
  for (const ordId of navalOut.interceptedOrdnanceIds) {
    if (ordId.startsWith('bomb:')) {
      const bid = ordId.slice(5);
      const idx = eng.strike.bombs.findIndex((x) => x.id === bid);
      if (idx >= 0) {
        const b = eng.strike.bombs[idx]!;
        tacview.recordFlash({ t: sim.state.time, x: b.st.pos.x, y: b.st.pos.y, kind: 'ciws', label: 'CIWS INT' });
        eng.strike.bombs.splice(idx, 1);
        sortieLog.add(sim.state.time, 'THREAT', `Soviet close-in guns intercepted ${b.weapon.name} in flight!`);
      }
    } else if (ordId.startsWith('msl:')) {
      const mid = ordId.slice(4);
      const m = eng.missiles.find((x) => x.id === mid && !x.done);
      if (m) {
        m.done = true;
        tacview.recordFlash({ t: sim.state.time, x: m.st.pos.x, y: m.st.pos.y, kind: 'ciws', label: 'CIWS INT' });
        sortieLog.add(sim.state.time, 'THREAT', `Soviet close-in guns intercepted ${m.weapon.name} in flight!`);
      }
    }
  }

  if (wingman) {
    const wmAaaThreats = wingman.state.active && wingman.state.alive
      ? navalGuns.activeAaaThreatsFor(WINGMAN, wingman.state.pos, eng.strike.ground)
      : [];
    wingman.step(SIM_DT, sim.state, eng, groundAt, hostilitiesOpen, wmAaaThreats);
  }
  if (packageDirector) {
    const seadPrefix = packageDirector.cfg.seadFlight?.callsign.split(' ')[0]?.toUpperCase();
    const escPrefix = packageDirector.cfg.escortFlight?.callsign.split(' ')[0]?.toUpperCase();
    const seadMembers = seadPrefix ? eng.targets.filter((t) => t.team === 'blue' && t.id !== WINGMAN && t.data.name.toUpperCase().startsWith(seadPrefix)) : [];
    const escMembers = escPrefix ? eng.targets.filter((t) => t.team === 'blue' && t.id !== WINGMAN && t.data.name.toUpperCase().startsWith(escPrefix)) : [];
    const seadAlive = seadMembers.length === 0 || seadMembers.some((t) => !t.down && !t.fall && !t.calledDead && !(t.damage?.destroyed ?? false));
    const escortAlive = escMembers.length === 0 || escMembers.some((t) => !t.down && !t.fall && !t.calledDead && !(t.damage?.destroyed ?? false));
    const pkgStep = packageDirector.step(sim.state.time, sim.state.pos, sim.state.data.groundSpeed, eng, eng.b.rng, { seadAlive, escortAlive });
    state.latestPackageTot = pkgStep.snapshot;
    if (pkgStep.callouts.length > 0) state.pendingPackageCallouts.push(...pkgStep.callouts);
    if (pkgStep.seadImpacts.length > 0) state.pendingPackageImpacts.push(...pkgStep.seadImpacts);
  }

  awacs.step(buildAwacsInput(SIM_DT));
  if (ejection.active) {
    ejection.step(SIM_DT, groundAt, eng.b.env.windAt, sim.state.time);
  }

  const door = eng.strike.bayDoor;
  if (eng.takeStoresChanged() || door !== state.lastBayDoor) {
    state.lastBayDoor = door;
    const fittedExternalStations = initialStores
      .map((c) => c.station)
      .filter((st) => st.kind !== 'bay' && (st.pylonDragAreaM2 > 0 || st.pylonMassKg > 0));
    sim.stores = storesEffect(eng.stores, door, fittedExternalStations);
    ctx.onStoresVisualChange?.(door);
  }

  if (battle) {
    syncPlayer(battle, sim.state, sim.stores.rcsM2, sim.stores.rcsProfile);
    battle.step(SIM_DT);
  }
  ctx.sampleTacview?.(false);
  ctx.onCapturePose?.();
}
