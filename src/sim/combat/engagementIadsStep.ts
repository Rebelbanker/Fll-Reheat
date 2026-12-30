import type { AircraftSpec } from '../aircraft';
import type { CountermeasureFit } from '../countermeasures';
import type { BattleEntity, BattleEnvironment } from '../battle/battlespace';
import type { Rng } from '../battle/rng';
import type { SensedObject } from '../sensors/observe';
import type { Vec3 } from '../vec';
import type { CombatEvent, CombatTarget } from './engagementTypes';
import type { GroundTarget } from './groundTargets';
import type { NatoAwacsUnit, NatoIads } from './natoIads';
import type { NavalRadarNetwork, NavalTrackedAircraft } from './navalRadar';
import type { QraDirector, QraScrambleSpawn } from './qraDirector';
import type { SovietIads } from './sovietIads';

// Pure IADS, Naval Radar, AWACS, QRA, and MiG-31 APD-518 step helper extracted from Engagement.step().

export interface EngagementIadsStepInput {
  dt: number;
  time: number;
  localPilotId: string;
  playerEnt: BattleEntity;
  playerAlive: boolean;
  playerPos: Vec3;
  targets: ReadonlyArray<CombatTarget>;
  ground: GroundTarget[];
  env: BattleEnvironment;
  groundAt: (x: number, y: number) => number;
  rng: Rng;
  navalRadar: NavalRadarNetwork;
  iads: SovietIads;
  natoIads: NatoIads;
  qra: QraDirector;
  qraLookups: {
    aircraftLookup: (id: string) => AircraftSpec | undefined;
    countermeasureLookup?: (spec: AircraftSpec) => CountermeasureFit | undefined;
  } | null;
  isAlive: (t: CombatTarget) => boolean;
  entityOf: (id: string) => BattleEntity | undefined;
  onQraSpawn: (sp: QraScrambleSpawn) => void;
  events: CombatEvent[];
}

/** Step Soviet/NATO air-search radars, AWACS, and the QRA scramble director. */
export function stepEngagementIads(input: EngagementIadsStepInput): void {
  const {
    dt, time, localPilotId, playerEnt, playerAlive, playerPos, targets, ground,
    env, groundAt, rng, navalRadar, iads, natoIads, qra, qraLookups, isAlive, entityOf, onQraSpawn, events,
  } = input;

  const natoAir: NavalTrackedAircraft[] = [{
    id: localPilotId,
    name: playerEnt.name,
    isPlayer: true,
    obj: playerEnt,
    alive: playerAlive,
  }];
  for (const t of targets) {
    if (t.team === 'blue' && isAlive(t)) {
      natoAir.push({ id: t.id, name: t.data.name, isPlayer: false, obj: t.entity, alive: true });
    }
  }
  navalRadar.step(dt, time, ground, natoAir, env, groundAt);

  const liveNodeUids = new Set<string>();
  for (const g of ground) {
    if (!g.destroyed && !g.burning && !g.withdrawing) liveNodeUids.add(g.uid);
  }
  for (const t of targets) {
    if (t.team === 'red' && isAlive(t)) liveNodeUids.add(t.id);
  }
  iads.pruneDeadNodes(liveNodeUids, time);
  iads.ingestReports(navalRadar.lastConfirmedReports, time);

  const redAir: NavalTrackedAircraft[] = [];
  const natoAwacs: NatoAwacsUnit[] = [];
  const redJammers: Array<{ id: string; pos: Vec3; powerDb: number }> = [];
  const redAwacs: Array<{ id: string; name: string; obj: SensedObject; alive: boolean }> = [];
  for (const t of targets) {
    if (!isAlive(t)) continue;
    if (t.team === 'red') {
      redAir.push({ id: t.id, name: t.data.name, isPlayer: false, obj: t.entity, alive: true });
      if (t.data.id === 'tu-16k') {
        redJammers.push({ id: t.id, pos: t.entity.pos, powerDb: 7 });
      } else if (t.data.id === 'a-50') {
        redAwacs.push({ id: t.id, name: t.data.name, obj: t.entity, alive: true });
      }
    } else if (t.team === 'blue' && t.data.id === 'e-3a') {
      natoAwacs.push({ id: t.id, name: t.data.name, obj: t.entity, alive: true });
    }
  }
  const liveNatoUids = new Set<string>(liveNodeUids);
  for (const aw of natoAwacs) liveNatoUids.add(aw.id);
  natoIads.pruneDeadNodes(liveNatoUids, time);
  natoIads.step(dt, time, ground, redAir, env, groundAt, natoAwacs, false, redJammers);
  iads.stepAwacs(dt, time, redAwacs, natoAir, env, groundAt);

  if (qraLookups) {
    const natoPos = natoIads.tracks(time).map((tr) => tr.pos);
    const sovietPos = [
      ...iads.tracksForBranch('pvo', time).map((tr) => tr.pos),
      ...iads.tracksForBranch('vmf', time).map((tr) => tr.pos),
      ...iads.tracksForBranch('army', time).map((tr) => tr.pos),
    ];
    const notices = qra.step(dt, time, {
      ground,
      natoTrackPositions: natoPos,
      sovietTrackPositions: sovietPos,
      groundAt,
      rng,
      aircraftLookup: qraLookups.aircraftLookup,
      countermeasureLookup: qraLookups.countermeasureLookup,
      viewerPos: playerPos,
      onSpawn: onQraSpawn,
    });
    for (const n of notices) {
      events.push({ kind: 'qraScramble', time, ...n });
    }
  }
}

/** MiG-31 Foxhound APD-518 relay: it passes on what its own radar holds now, so this runs at every step, unlike the networks above. */
export function stepFoxhoundRelay(input: Pick<EngagementIadsStepInput, 'time' | 'localPilotId' | 'targets' | 'isAlive' | 'entityOf' | 'iads' | 'navalRadar'>): void {
  const { time, localPilotId, targets, isAlive, entityOf, iads, navalRadar } = input;
  for (const t of targets) {
    if (t.team !== 'red' || t.data.id !== 'mig-31' || !isAlive(t) || !t.fighterAi?.radarLocked || !t.fighterAi.targetId) continue;
    const trackedEnt = entityOf(t.fighterAi.targetId);
    if (!trackedEnt) continue;
    iads.ingestAirborneTrack({
      sourceId: t.id,
      sourceName: t.data.name,
      radarName: `${t.fighterAi.spec.radar?.name ?? 'RP-31 Zaslon PESA'} (APD-518)`,
      sourcePos: t.entity.pos,
      sourceBranch: 'pvo',
      targetId: t.fighterAi.targetId,
      targetName: trackedEnt.name,
      isPlayer: t.fighterAi.targetId === localPilotId,
      targetPos: trackedEnt.pos,
      targetVel: trackedEnt.vel,
      timeS: time,
    });
    navalRadar.injectAirborneGciTrack({
      sourceId: t.id,
      sourceName: t.data.name,
      radarName: t.fighterAi.spec.radar?.name ?? 'RP-31 Zaslon PESA',
      sourcePos: t.entity.pos,
      sourceBranch: 'pvo',
      targetId: t.fighterAi.targetId,
      targetName: trackedEnt.name,
      isPlayer: t.fighterAi.targetId === localPilotId,
      targetPos: trackedEnt.pos,
      targetVel: trackedEnt.vel,
      timeS: time,
    });
  }
}
