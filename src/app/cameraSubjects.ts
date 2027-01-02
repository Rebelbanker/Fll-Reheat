import { Vector3 } from 'three';
import type { Airfield } from '../data/airfieldLoader';
import type { CameraSubject } from '../render/cameras';
import { toThree, toThreeAt } from '../render/frames';
import { WINGMAN, isCivilShip, isIdleBridge, type Engagement, type Jumper, type Vec3, type WingmanDirector } from '../sim';

// External camera subject discovery & airfield tower lookup extracted from src/main.ts.

export interface ExternalSubjectInfo {
  id: string;
  label: string;
  pos: Vec3;
  /** Set for what is drawn moving between two simulation steps (`toThreeAt`); left out for what is drawn where it stands. */
  vel?: Vec3;
  radiusM: number;
}

/** All live external aircraft subjects (wingman + enemy/friendly flights) for F6 / Shift+F6 cycling. */
export function listExternalAircraft(eng: Engagement, wingman: WingmanDirector | null, jumpers: ReadonlyArray<Jumper> = []): ExternalSubjectInfo[] {
  const out: ExternalSubjectInfo[] = [];
  const listed = Boolean(wingman && wingman.state.active && wingman.state.alive);
  if (wingman && listed) {
    out.push({ id: 'wingman', label: `${wingman.state.callsign} (WINGMAN)`, pos: wingman.state.pos, vel: wingman.state.vel, radiusM: 14 });
  }
  for (const t of eng.targets) {
    if (t.down || (listed && t.id === WINGMAN)) continue;
    out.push({ id: t.id, label: `${t.data.name}${t.team === 'blue' ? ' (NATO)' : ' (HOSTILE)'}`, pos: t.entity.pos, vel: t.entity.vel, radiusM: 16 });
  }
  for (const j of jumpers) {
    if (j.phase !== 'down') out.push({ id: j.id, label: `EJECTED ${j.team === 'blue' ? 'NATO' : 'SOVIET'} FLYER`, pos: j.pos, radiusM: 4 });
  }
  return out;
}

/** All live naval ships & ground targets (Soviet warships prioritized flagship-first) for F7 / Shift+F7 cycling. */
export function listExternalGround(eng: Engagement): ExternalSubjectInfo[] {
  const live = eng.strike.ground.filter((g) => !g.destroyed && !g.type.scoring && !isIdleBridge(g) && !(isCivilShip(g) && g.trueName));
  const ships = live.filter((g) => g.type.kind === 'ship').sort((a, b) => (b.type.sizeM[0] ?? 0) - (a.type.sizeM[0] ?? 0));
  const others = live.filter((g) => g.type.kind !== 'ship');
  return [...ships, ...others].map((g) => ({
    id: g.uid,
    label: g.type.name.split(' — ')[0]!,
    pos: g.pos,
    radiusM: Math.max(14, (g.type.sizeM[0] ?? 20) * 0.52),
  }));
}

/** Resolve currently designated air or ground/ship target (with sensible warship/bandit fallback) for F8 action views. `ahead`: the moment being drawn. */
export function resolveDesignatedSubject(eng: Engagement, outPos: Vector3, ahead = 0): CameraSubject | null {
  const airTgt = eng.target(eng.designatedId);
  if (airTgt && !airTgt.down) {
    toThreeAt(airTgt.entity.pos, airTgt.entity.vel, ahead, outPos);
    return { id: airTgt.id, label: airTgt.data.name, pos: outPos, radiusM: 16 };
  }
  if (eng.strike.designatedUid) {
    const gt = eng.strike.ground.find((g) => g.uid === eng.strike.designatedUid && !g.destroyed);
    if (gt) {
      toThree(gt.pos, outPos);
      return { id: gt.uid, label: gt.type.name.split(' — ')[0]!, pos: outPos, radiusM: Math.max(14, (gt.type.sizeM[0] ?? 20) * 0.5) };
    }
  }
  const ship = eng.strike.ground.find((g) => !g.destroyed && g.type.kind === 'ship' && !isCivilShip(g));
  if (ship) {
    toThree(ship.pos, outPos);
    return { id: ship.uid, label: ship.type.name.split(' — ')[0]!, pos: outPos, radiusM: Math.max(20, (ship.type.sizeM[0] ?? 100) * 0.5) };
  }
  const bandit = eng.targets.find((t) => !t.down);
  if (bandit) {
    toThreeAt(bandit.entity.pos, bandit.entity.vel, ahead, outPos);
    return { id: bandit.id, label: bandit.data.name, pos: outPos, radiusM: 16 };
  }
  return null;
}

/** Find the control tower vantage position of whichever Icelandic airfield is closest to the player. */
export function nearestAirfieldTower(
  playerPos: Vec3,
  homeAirfield: Airfield,
  allAirfields: ReadonlyArray<Airfield>,
  groundAt: (x: number, y: number) => number,
  outPos: Vector3,
): { name: string; pos: Vector3 } {
  let best = homeAirfield;
  let bestD = Infinity;
  for (const af of allAirfields) {
    const d = Math.hypot(af.x - playerPos.x, af.y - playerPos.y);
    if (d < bestD) { bestD = d; best = af; }
  }
  const midX = best.x;
  const midY = best.y;
  const groundZ = Math.max(0, groundAt(midX + 180, midY + 120));
  toThree({ x: midX + 180, y: midY + 120, z: groundZ + 28 }, outPos);
  return { name: `${best.id} (${best.name})`, pos: outPos };
}
