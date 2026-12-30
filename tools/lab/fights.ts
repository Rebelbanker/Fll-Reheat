// Runs one scenario in the real combat engine (the same code the game steps) and records what happened.
import { aircraftById } from '../../src/data/aircraft';
import { groundContent } from '../../src/data/ground';
import {
  Engagement, PLAYER, Rng, SIM_DT, flatWorld, loadoutEffect, neutralInput, startAirborne, trimThrottle,
  type GroundTarget, type MissileInFlight, type Simulation, type Vec3,
} from '../../src/sim';
import { KT, LAB_ENV, kt, targetData, weapons } from './common';
import type { LabElement, LabScenario } from './scenarios';

export interface Shot {
  t: number;
  side: 'blue' | 'red';
  shooter: string;
  target: string;
  weapon: string;
  rangeKm: number;
  /** 0 = target flying straight at the shooter, 180 = flying straight away. */
  aspectDeg: number;
  outcome: string;
  fooledBy: string | null;
}

export interface Loss { t: number; side: 'blue' | 'red'; id: string; how: string }

export interface TrackPoint { t: number; id: string; x: number; y: number; altM: number; kt: number; mode: string }

export interface AircraftRecord {
  id: string;
  side: 'blue' | 'red';
  type: string;
  topKt: number;
  minAltM: number;
  maxAltM: number;
  fuelUsedKg: number;
  meanKt: number;
}

export interface FightResult {
  scenario: string;
  seed: number;
  endS: number;
  firstContactS: { blue: number | null; red: number | null };
  shots: Shot[];
  gunBursts: { blue: number; red: number };
  losses: Loss[];
  aircraft: AircraftRecord[];
  closestKm: number;
  /** Seconds enemy fighters spent on blue's fighters, and on the TSR-2, added up. */
  busyS: number;
  onStrikeS: number;
  tracks: TrackPoint[];
}

const radar = (id: string, x: number, y: number): GroundTarget => ({
  uid: `lab-${id}`, type: groundContent().types.find((t) => t.id === id)!, pos: { x, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false,
});

const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function addElement(eng: Engagement, e: LabElement, rng: Rng): void {
  const x = e.x + (rng.next() - 0.5) * 6000;
  const alt = e.altM + (rng.next() - 0.5) * 1000;
  const heading = ((e.headingDeg + (rng.next() - 0.5) * 20) * Math.PI) / 180;
  const speed = (e.speedKt + (rng.next() - 0.5) * 40) * KT;
  for (let i = 0; i < e.count; i++) {
    const px = x + i * 900;
    const py = e.y - i * 300 * Math.cos((e.headingDeg * Math.PI) / 180);
    const t = eng.addTarget(
      targetData(e.type, `${e.side === 'blue' ? 'BLUE' : 'RED'} ${i + 1}`, e.speedKt),
      { px, py, headingRad: heading, legM: 200_000, turnRadiusM: 6000, z: alt, right: true },
      100_000, e.side, e.type === 'lightning-f6' ? { weaponIdOverride: 'aim-9l', escortPlayer: e.escort } : undefined,
    );
    const ai = t.fighterAi;
    if (!ai) throw new Error(`${e.type} has no AI on the ${e.side} side in today's game`);
    const pos = { x: px, y: py, z: alt };
    ai.pos = { ...pos };
    ai.homePos = { ...pos };
    ai.headingRad = heading;
    ai.speedMs = speed;
    ai.vel = { x: Math.sin(heading) * speed, y: Math.cos(heading) * speed, z: 0 };
    t.entity.pos = { ...pos };
    t.entity.vel = { ...ai.vel };
  }
}

export function runFight(sc: LabScenario, seed: number, recordTracks = false): FightResult {
  const rng = new Rng(seed * 7919 + 17);
  const tsr2 = aircraftById('tsr2');
  const world = flatWorld();
  const run = sc.tsr2;
  // With no TSR-2 in the scenario the player's jet is parked 3,000 km away with its radar off: nothing can sense it.
  const { effect } = loadoutEffect(tsr2, run?.loadout ?? 'clean', weapons);
  const headingRad = ((run?.headingDeg ?? 0) * Math.PI) / 180;
  const opts = {
    x: run?.x ?? 0, y: run?.y ?? -3_000_000, altitudeMslM: run?.altM ?? 3000, headingRad, speedMs: (run?.speedKt ?? 400) * KT,
    fuelKg: 9000, stores: effect,
  };
  const trim = run ? trimThrottle(tsr2, world, opts) : 0.6;
  const sim: Simulation = startAirborne(tsr2, world, { ...opts, throttle: trim });
  const eng = new Engagement({
    env: LAB_ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: effect.rcsM2, stores: effect.stores,
    groundAt: () => 0, playerDamage: tsr2.damage, playerEngineCount: tsr2.propulsion.engineCount, playerAircraftId: 'tsr2',
    hostileWeapons: weapons, hostilitiesOpen: true, seed,
  });
  eng.radar.setMode('OFF');
  // A controller each: a radar well behind each side's start.
  const red = sc.elements.find((e) => e.side === 'red');
  const blue = sc.elements.find((e) => e.side === 'blue');
  const posts: GroundTarget[] = [];
  if (red) posts.push(radar('ewr-bar-lock', sc.redPost?.x ?? 0, sc.redPost?.y ?? red.y + 60_000));
  if (blue) posts.push(radar('nato-radome', 0, blue.y - 60_000));
  eng.strike.addGround(posts);
  for (const e of sc.elements) addElement(eng, e, rng);

  const sideOf = (id: string): 'blue' | 'red' => (id === PLAYER ? 'blue' : eng.targets.find((t) => t.id === id)!.team);
  const label = (id: string) => (id === PLAYER ? 'tsr2' : id);
  const posOf = (id: string): Vec3 => (id === PLAYER ? sim.state.pos : eng.targets.find((t) => t.id === id)!.entity.pos);
  const velOf = (id: string): Vec3 => (id === PLAYER ? sim.state.vel : eng.targets.find((t) => t.id === id)!.entity.vel);

  const stats = new Map<string, AircraftRecord & { n: number; fuel0: number }>();
  for (const t of eng.targets) {
    stats.set(t.id, {
      id: t.id, side: t.team, type: t.data.id, topKt: 0, minAltM: Infinity, maxAltM: 0, fuelUsedKg: 0, meanKt: 0, n: 0, fuel0: t.fighterAi!.fuelKg,
    });
  }
  if (run) stats.set(PLAYER, { id: 'tsr2', side: 'blue', type: 'tsr2', topKt: 0, minAltM: Infinity, maxAltM: 0, fuelUsedKg: 0, meanKt: 0, n: 0, fuel0: sim.state.fuelKg });

  const seenMissiles = new Map<MissileInFlight, Shot>();
  const res: FightResult = {
    scenario: sc.id, seed, endS: sc.durationS, firstContactS: { blue: null, red: null }, shots: [], gunBursts: { blue: 0, red: 0 },
    losses: [], aircraft: [], closestKm: Infinity, busyS: 0, onStrikeS: 0, tracks: [],
  };
  const lost = new Set<string>();
  const lose = (id: string, t: number, how: string) => {
    if (lost.has(id)) return;
    lost.add(id);
    res.losses.push({ t, side: sideOf(id), id: label(id), how });
  };
  let eventAt = 0;
  const steps = Math.round(sc.durationS / SIM_DT);
  const sample = Math.max(1, Math.round(0.1 / SIM_DT));
  const trackEvery = sample * 5;

  for (let i = 0; i < steps; i++) {
    if (run && !lost.has(PLAYER)) {
      const v = Math.hypot(sim.state.vel.x, sim.state.vel.y, sim.state.vel.z);
      sim.step({
        ...neutralInput(), gearDown: false, flapSetting: 0, assist: true,
        pitch: clamp((run.altM - sim.state.pos.z) * 0.004 - sim.state.vel.z * 0.03, -0.5, 0.5),
        throttle: clamp(trim + (run.speedKt * KT - v) * 0.03, 0, 1),
      });
      eng.syncPlayer(sim.state, effect.rcsM2);
      if (sim.state.crashed) lose(PLAYER, eng.time, 'flew into the ground');
    }
    eng.step(SIM_DT);
    const t = eng.time;

    for (const m of eng.missiles) {
      if (seenMissiles.has(m) || !m.shooterId || m.shooterId === PLAYER || !m.seeker.targetId) continue;
      const tid = m.seeker.targetId;
      const from = posOf(m.shooterId);
      const to = posOf(tid);
      const tv = velOf(tid);
      const los = { x: from.x - to.x, y: from.y - to.y, z: from.z - to.z };
      const cos = (tv.x * los.x + tv.y * los.y + tv.z * los.z) / ((Math.hypot(tv.x, tv.y, tv.z) * Math.hypot(los.x, los.y, los.z)) || 1);
      const shot: Shot = {
        t, side: sideOf(m.shooterId), shooter: m.shooterId, target: label(tid), weapon: m.weapon.id, rangeKm: dist(from, to) / 1000,
        aspectDeg: (Math.acos(clamp(cos, -1, 1)) * 180) / Math.PI, outcome: 'in flight', fooledBy: null,
      };
      seenMissiles.set(m, shot);
      res.shots.push(shot);
    }
    for (const [m, shot] of seenMissiles) {
      if (m.done) shot.outcome = m.outcome ?? 'ended';
      shot.fooledBy = m.fooledBy;
    }

    for (; eventAt < eng.events.length; eventAt++) {
      const ev = eng.events[eventAt]!;
      // Aircraft only: the engine also reports things about missiles and ground targets.
      if (ev.kind === 'kill' && stats.has(ev.targetId)) lose(ev.targetId, ev.time, ev.cause);
      else if (ev.kind === 'crash' && stats.has(ev.targetId)) lose(ev.targetId, ev.time, 'flew into the ground');
      else if (ev.kind === 'gunBurst' && stats.has(ev.shooterId)) res.gunBursts[sideOf(ev.shooterId)]++;
    }

    if (i % sample) continue;
    for (const [id, s] of stats) {
      if (lost.has(id)) continue;
      const tgt = id === PLAYER ? null : eng.targets.find((o) => o.id === id)!;
      const p = tgt ? tgt.entity.pos : sim.state.pos;
      const v = tgt ? tgt.entity.vel : sim.state.vel;
      const speed = kt(Math.hypot(v.x, v.y, v.z));
      s.topKt = Math.max(s.topKt, speed);
      s.minAltM = Math.min(s.minAltM, p.z);
      s.maxAltM = Math.max(s.maxAltM, p.z);
      s.meanKt += speed;
      s.n++;
      s.fuelUsedKg = s.fuel0 - (tgt ? tgt.fighterAi!.fuelKg : sim.state.fuelKg);
      const ai = tgt?.fighterAi;
      if (s.side === 'red' && ai?.targetId) {
        if (ai.targetId === PLAYER) res.onStrikeS += 0.1;
        else res.busyS += 0.1;
      }
      if (ai?.targetId && res.firstContactS[s.side] === null) res.firstContactS[s.side] = t;
      if (recordTracks && i % trackEvery === 0) {
        res.tracks.push({ t: Math.round(t * 10) / 10, id: s.id, x: p.x, y: p.y, altM: p.z, kt: speed, mode: ai?.mode ?? 'scripted' });
      }
    }
    for (const a of eng.targets) {
      if (a.team !== 'red' || lost.has(a.id)) continue;
      if (run && !lost.has(PLAYER)) res.closestKm = Math.min(res.closestKm, dist(a.entity.pos, sim.state.pos) / 1000);
      for (const b of eng.targets) {
        if (b.team === 'blue' && !lost.has(b.id)) res.closestKm = Math.min(res.closestKm, dist(a.entity.pos, b.entity.pos) / 1000);
      }
    }
    const alive = (side: 'blue' | 'red') => [...stats.keys()].some((id) => !lost.has(id) && stats.get(id)!.side === side);
    if (!alive('blue') || !alive('red')) { res.endS = t; break; }
  }
  for (const s of stats.values()) {
    const { n, fuel0: _fuel0, ...rec } = s;
    res.aircraft.push({ ...rec, meanKt: n ? s.meanKt / n : 0 });
  }
  return res;
}
