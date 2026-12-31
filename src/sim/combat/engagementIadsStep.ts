import { attitudeFromEuler, bodyAxes } from '../attitude';
import type { AircraftSpec } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';
import type { CountermeasureFit } from '../countermeasures';
import type { BattleEntity, BattleEnvironment } from '../battle/battlespace';
import type { Rng } from '../battle/rng';
import type { SensedObject } from '../sensors/observe';
import { length, sub, type Vec3 } from '../vec';
import type { CombatEvent, CombatTarget } from './engagementTypes';
import { evaluateFighterRadar } from './fighterAi';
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
    const tSpec = t.data.airframe ?? registeredAircraftSpec(t.data.id);
    if (t.team === 'red') {
      redAir.push({ id: t.id, name: t.data.name, isPlayer: false, obj: t.entity, alive: true });
      const jamDb = tSpec?.avionics?.standoffJammerDb;
      if (jamDb && jamDb > 0) {
        redJammers.push({ id: t.id, pos: t.entity.pos, powerDb: jamDb });
      } else if (tSpec?.role?.category === 'awacs') {
        redAwacs.push({ id: t.id, name: t.data.name, obj: t.entity, alive: true });
      }
    } else if (t.team === 'blue' && tSpec?.role?.category === 'awacs') {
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

/**
 * MiG-31 Foxhound APD-518 relay (`RP-31 Zaslon` PESA): sweeps its ±70° nose cone across all live NATO aircraft
 * and relays up to 10 simultaneous tracked contacts into Soviet IADS and naval PVO GCI channels every step.
 */
export function stepFoxhoundRelay(
  input: Pick<
    EngagementIadsStepInput,
    'time' | 'localPilotId' | 'playerEnt' | 'playerAlive' | 'env' | 'groundAt' | 'targets' | 'isAlive' | 'iads' | 'navalRadar'
  >,
): void {
  const { time, localPilotId, playerEnt, playerAlive, env, groundAt, targets, isAlive, iads, navalRadar } = input;
  const contacts: Array<{ id: string; name: string; isPlayer: boolean; ent: BattleEntity; rcsM2: number; ecmDb: number }> = [];
  if (playerAlive) {
    contacts.push({
      id: localPilotId,
      name: playerEnt.name,
      isPlayer: true,
      ent: playerEnt,
      rcsM2: (playerEnt.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5) + (playerEnt.storesRcsM2 ?? 0),
      ecmDb: playerEnt.ecmDb ?? 0,
    });
  }
  for (const o of targets) {
    if (o.team !== 'blue' || !isAlive(o)) continue;
    contacts.push({
      id: o.id,
      name: o.data.name,
      isPlayer: false,
      ent: o.entity,
      rcsM2: (o.entity.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5) + (o.entity.storesRcsM2 ?? 0),
      ecmDb: o.entity.ecmDb ?? 0,
    });
  }
  if (contacts.length === 0) return;

  for (const t of targets) {
    const ai = t.fighterAi;
    const tSpec = t.data.airframe ?? registeredAircraftSpec(t.data.id);
    const relayCap = tSpec?.avionics?.gciRelayTracks ?? 0;
    if (t.team !== 'red' || relayCap <= 0 || !isAlive(t) || !ai || (!ai.radarEmitting && !ai.radarLocked)) continue;
    const radar = ai.spec.radar ?? tSpec?.avionics?.radar;
    if (!radar) continue;
    const q = attitudeFromEuler(ai.headingRad, ai.pitchRad, ai.bankRad);
    const fwd = bodyAxes(q).f;
    const hits: Array<{ c: (typeof contacts)[number]; locked: boolean; rangeM: number; snr: number }> = [];
    for (const c of contacts) {
      const check = evaluateFighterRadar(radar, t.entity.pos, t.entity.vel, fwd, c.ent.pos, c.ent.vel, {
        targetRcsM2: c.rcsM2,
        targetEcmDb: c.ecmDb,
        los: env.los,
        groundAt,
        air: env.air,
        fighterQ: q,
      });
      const isStt = Boolean(ai.radarLocked && ai.targetId === c.id);
      if (check.detected || isStt) {
        hits.push({
          c,
          locked: isStt,
          rangeM: length(sub(c.ent.pos, t.entity.pos)),
          snr: check.snr,
        });
      }
    }
    hits.sort((a, b) => Number(b.locked) - Number(a.locked) || b.snr - a.snr || a.rangeM - b.rangeM);
    const radarName = radar.name;
    for (const h of hits.slice(0, relayCap)) {
      iads.ingestAirborneTrack({
        sourceId: t.id,
        sourceName: t.data.name,
        radarName: `${radarName} (APD-518)`,
        sourcePos: t.entity.pos,
        sourceBranch: 'pvo',
        targetId: h.c.id,
        targetName: h.c.name,
        isPlayer: h.c.isPlayer,
        targetPos: h.c.ent.pos,
        targetVel: h.c.ent.vel,
        timeS: time,
      });
      navalRadar.injectAirborneGciTrack({
        sourceId: t.id,
        sourceName: t.data.name,
        radarName,
        sourcePos: t.entity.pos,
        sourceBranch: 'pvo',
        targetId: h.c.id,
        targetName: h.c.name,
        isPlayer: h.c.isPlayer,
        targetPos: h.c.ent.pos,
        targetVel: h.c.ent.vel,
        timeS: time,
      });
    }
  }
}
