import { registeredAircraftSpec } from '../aircraftRegistry';
import { DEG, length, qRotate, qRotateInv, scale, sub, type Vec3 } from '../vec';
import { K_OPTICAL, lineOfSight } from '../sensors/lineOfSight';
import { transmission } from '../sensors/transmission';
import { ejectDecoy, type DecoyKind } from '../countermeasures';
import type { Battlespace } from '../battle/battlespace';
import { missileTtgS } from './dlz';
import { PLAYER, type CombatEvent, type CombatTarget, type CountermeasureState, type MissileInFlight } from './engagementTypes';

// Pure countermeasure dispensing and AI crew threat-spotting subsystem (extracted from Engagement).

/**
 * Whether a 1986 airframe carries an integrated RWR receiver giving electronic SAM launch warning. The Lightning's is this world's war
 * fit: a receiver added in a hurry with its flare and chaff dispensers, as the RAF did its Harriers for the Falklands in 1982.
 */
export function aircraftHasRwr(aircraftId: string): boolean {
  const spec = registeredAircraftSpec(aircraftId);
  if (spec?.avionics?.hasRwr !== undefined) return spec.avionics.hasRwr;
  return true;
}

/** A crew looks round for missiles this often, seconds. */
const CREW_LOOK_S = 0.25;

/** Flares and chaff an aircraft has left (zeros if it carries none). */
export function countermeasuresLeftOf(cm: ReadonlyMap<string, CountermeasureState>, id: string): Record<DecoyKind, number> {
  const c = cm.get(id);
  const out: Record<DecoyKind, number> = { flare: 0, chaff: 0 };
  if (!c) return out;
  c.fit.dispensers.forEach((d, i) => { out[d.kind] += c.left[i]!; });
  return out;
}

/** Does this aircraft carry dispensers of that kind at all? */
export function carriesDecoy(cm: ReadonlyMap<string, CountermeasureState>, id: string, kind: DecoyKind): boolean {
  return cm.get(id)?.fit.dispensers.some((d) => d.kind === kind) ?? false;
}

/** Throw one flare or chaff cartridge from the aircraft's next alternating dispenser. */
export function dispenseDecoy(opts: {
  cm: Map<string, CountermeasureState>;
  b: Battlespace;
  events: CombatEvent[];
  time: number;
  id: string;
  kind: DecoyKind;
  allocDecoyId: () => number;
}): boolean {
  const { cm, b, events, time, id, kind, allocDecoyId } = opts;
  const c = cm.get(id);
  const e = b.entity(id);
  if (!c || !e) return false;
  const n = c.fit.dispensers.length;
  for (let k = 0; k < n; k++) {
    const i = (c.turn[kind] + k) % n;
    const d = c.fit.dispensers[i]!;
    if (d.kind !== kind || c.left[i]! <= 0) continue;
    c.left[i]!--;
    c.turn[kind] = (i + 1) % n;
    b.addDecoy(ejectDecoy(`${kind}:${allocDecoyId()}`, id, d, e.pos, e.vel, (v) => qRotate(e.q, v)));
    events.push({ kind: 'dispense', time, ownerId: id, decoy: kind, left: countermeasuresLeftOf(cm, id)[kind] });
    return true;
  }
  return false;
}

/**
 * Step AI target crews: dispense queued countermeasure salvos and visually scan for incoming enemy missile trails,
 * respecting line-of-sight, atmospheric visibility, aspect coverage, and enemy skill.
 */
export interface SamMissileLookEntry {
  id: string;
  team: 'blue' | 'red';
  targetId?: string;
  pos: Vec3;
  vel?: Vec3;
  ageS: number;
  isIr?: boolean;
}

export function stepAiCrews(opts: {
  targets: ReadonlyArray<CombatTarget>;
  missiles: ReadonlyArray<MissileInFlight>;
  samMissiles?: ReadonlyArray<SamMissileLookEntry>;
  cm: Map<string, CountermeasureState>;
  b: Battlespace;
  events: CombatEvent[];
  time: number;
  enemySkill: number;
  isAlive: (t: CombatTarget) => boolean;
  dispense: (id: string, kind: DecoyKind) => boolean;
}): void {
  const { targets, missiles, samMissiles, cm, b, events, time, enemySkill, isAlive, dispense } = opts;
  for (const t of targets) {
    const c = cm.get(t.id);
    if (!c) continue;
    if (!isAlive(t)) {
      c.queue.length = 0;
      continue;
    }
    while (c.queue.length > 0 && c.queue[0]!.atS <= time + 1e-9) dispense(t.id, c.queue.shift()!.kind);
    const crew = c.fit.crew;
    if (!crew || time + 1e-9 < c.nextLookS) continue;
    c.nextLookS = time + CREW_LOOK_S;
    const e = t.entity;
    const isNight = b.env.sunDir.z <= -0.05;
    const hasRwr = aircraftHasRwr(t.data.id);
    for (const m of missiles) {
      if (m.done || (m.team ?? 'blue') === t.team || c.seen.has(m.id)) continue;
      const isIr = m.weapon.class === 'aam-ir';
      const isSarh = m.weapon.class === 'aam-sarh';
      const to = sub(m.st.pos, e.pos);
      const R = length(to);
      const rwrWarn = isSarh && hasRwr && m.seeker.targetId === t.id && m.st.t >= 0.4 && R <= 45_000;
      if (!rwrWarn) {
        if (m.st.t > crew.trailS) continue;
        // At night, glowing booster plumes are brighter (1.25x) while post-burnout coasting smoke plunges to 0.22x range
        const nightPlumeScale = isNight ? (m.st.t <= 3.5 && m.st.motorOn ? 1.25 : 0.22) : 1.0;
        const effSeeRangeM = crew.seeRangeM * nightPlumeScale;
        if (R > effSeeRangeM) continue;
        const body = qRotateInv(e.q, scale(to, 1 / Math.max(R, 1e-6)));
        const fromTailDeg = Math.acos(Math.max(-1, Math.min(1, -body.x))) / DEG;
        const watched = fromTailDeg < 60 ? crew.aspect.rear : fromTailDeg < 120 ? crew.aspect.side : crew.aspect.front;
        if (watched <= 0) continue;
        if (b.env.los && !lineOfSight(b.env.los, e.pos, m.st.pos, { k: K_OPTICAL }).clear) continue;
        if (transmission(b.env.air, e.pos, m.st.pos, 'visible').t < crew.minVisibility) continue;
        const near = 1 - (R / effSeeRangeM) ** 2;
        const skill = Math.max(0.35, enemySkill);
        const p = 1 - Math.exp(-crew.seeRatePerS * skill * watched * near * CREW_LOOK_S);
        if (b.rng.next() >= p) continue;
      }
      c.seen.add(m.id);
      events.push({ kind: 'crewSaw', time, targetId: t.id, targetName: t.data.name, missileId: m.id, shooterId: m.shooterId ?? PLAYER });
      const skill = Math.max(0.35, enemySkill);
      const ttgS = missileTtgS(m.st.pos, m.st.vel, e.pos, e.vel);
      // Hold decoy release until the incoming seeker approaches its active terminal/gate zone
      const gateDelayS = isIr ? Math.max(0, ttgS - 4.0) : Math.max(0, ttgS - 6.8);
      const reactDelayS = (crew.reactionS / skill) * (0.7 + 0.6 * b.rng.next());
      const start = Math.max(time + Math.max(reactDelayS, gateDelayS), c.queue[c.queue.length - 1]?.atS ?? 0);
      const pr = crew.program;
      for (let i = 0; i < pr.salvos; i++) {
        if (isIr) {
          for (let f = 0; f < pr.flaresPerSalvo; f++) c.queue.push({ atS: start + i * pr.intervalS, kind: 'flare' });
        } else if (isSarh) {
          for (let f = 0; f < Math.max(1, pr.chaffPerSalvo); f++) c.queue.push({ atS: start + i * pr.intervalS, kind: 'chaff' });
        } else {
          for (let f = 0; f < pr.flaresPerSalvo; f++) c.queue.push({ atS: start + i * pr.intervalS, kind: 'flare' });
          for (let f = 0; f < pr.chaffPerSalvo; f++) c.queue.push({ atS: start + i * pr.intervalS, kind: 'chaff' });
        }
      }
    }
    if (samMissiles && samMissiles.length > 0) {
      for (const sm of samMissiles) {
        if (sm.team === t.team || c.seen.has(sm.id)) continue;
        const isIrSam = sm.isIr === true;
        // RWR-equipped jets receive electronic launch warning for radar-guided SAMs; passive IR SAMs (SA-13) and RWR-less aircraft must spot the plume visually!
        const targetedWarn = !isIrSam && hasRwr && sm.targetId === t.id && sm.ageS >= 0.4;
        const nightSamScale = isNight ? (sm.ageS <= 3.5 ? 1.25 : 0.22) : 1.0;
        const effSamRangeM = Math.max(crew.seeRangeM, 7_500) * nightSamScale;
        const to = sub(sm.pos, e.pos);
        const R = length(to);
        if (!targetedWarn && (R > effSamRangeM || sm.ageS > Math.max(crew.trailS, 6.5))) continue;
        if (!targetedWarn) {
          const body = qRotateInv(e.q, scale(to, 1 / Math.max(R, 1e-6)));
          const fromTailDeg = Math.acos(Math.max(-1, Math.min(1, -body.x))) / DEG;
          const watched = fromTailDeg < 60 ? crew.aspect.rear : fromTailDeg < 120 ? crew.aspect.side : crew.aspect.front;
          if (watched <= 0) continue;
          if (b.env.los && !lineOfSight(b.env.los, e.pos, sm.pos, { k: K_OPTICAL }).clear) continue;
          if (transmission(b.env.air, e.pos, sm.pos, 'visible').t < crew.minVisibility) continue;
          const near = 1 - Math.min(1, (R / effSamRangeM) ** 2);
          const skill = Math.max(0.45, enemySkill);
          const p = 1 - Math.exp(-crew.seeRatePerS * skill * watched * Math.max(0.25, near) * CREW_LOOK_S);
          if (b.rng.next() >= p) continue;
        }
        c.seen.add(sm.id);
        events.push({ kind: 'crewSaw', time, targetId: t.id, targetName: t.data.name, missileId: sm.id });
        const skill = Math.max(0.45, enemySkill);
        const ttgS = missileTtgS(sm.pos, sm.vel, e.pos, e.vel);
        const gateDelayS = isIrSam ? Math.max(0, ttgS - 3.8) : Math.max(0, ttgS - 7.0);
        const start = Math.max(time + Math.max((crew.reactionS / skill) * 0.6, gateDelayS), c.queue[c.queue.length - 1]?.atS ?? 0);
        const pr = crew.program;
        const salvos = Math.max(2, pr.salvos);
        if (isIrSam) {
          const flareCount = Math.max(1, pr.flaresPerSalvo);
          for (let i = 0; i < salvos; i++) {
            for (let f = 0; f < flareCount; f++) c.queue.push({ atS: start + i * Math.min(0.65, pr.intervalS), kind: 'flare' });
          }
        } else {
          const chaffCount = Math.max(2, pr.chaffPerSalvo);
          for (let i = 0; i < salvos; i++) {
            for (let f = 0; f < chaffCount; f++) c.queue.push({ atS: start + i * Math.min(0.65, pr.intervalS), kind: 'chaff' });
          }
        }
      }
    }
  }
}
