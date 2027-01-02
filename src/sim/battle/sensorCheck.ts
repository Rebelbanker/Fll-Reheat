import type { EngineHeat, Signatures, StoresRcsProfile } from '../signatures';
import { N_IDLE, type EngineState } from '../engine';
import type { SimState } from '../sim';
import type { SeekerSpec } from '../sensors/seeker';
import { Battlespace, blankObject, type BattleEnvironment } from './battlespace';

// The W0 "sensor check" (Alt+S, or ?sensors=1): a way to see the new sensor foundation working before any weapon flies. A test radar by
// Keflavik's tower watches the player's jet (terrain, the Earth's curve, rain, the jet's radar cross section from that side, the ground echo),
// and a test heat-seeker on the jet's nose (the AIM-9L's numbers) watches a target drone circling ahead (cloud, sun, aspect, its own patch of
// sky). The debug overlay draws both lines and their states. Pure: tests drive it the same way. Build CM1 adds a ground heat-seeker beside
// the radar, aimed at the jet, so the player can watch flares pull it off (and chaff pull the radar off when flying across its beam).

/**
 * A generic ground radar for the check: X band like a SAM tracking radar, on a 10 m mast, seeing a 1 m2 target at 40 km in clear air, filtering
 * out anything low and crossing slower than 25 m/s. All estimated; not any real radar.
 */
export const TEST_GROUND_RADAR: SeekerSpec = {
  kind: 'radar', band: 'radar-x', fovDeg: 360, beamDeg: 2, gimbalDeg: 180, trackRateDegS: 720, memoryS: 4, settleS: 0.5, acquireSnr: 1, loseSnr: 0.6, noiseDeg: 0.1,
  refRangeM: 40000, radar: { notchMs: 25, clutterElevDeg: 1.5, maxRangeM: 150000, heightM: 10, dopplerGateMs: 15, rangeGateM: 150 },
};

/**
 * A ground heat-seeker for the check (build CM1): the eye of an early shoulder-launched missile, held by a gunner at the tower who keeps it on
 * you. Rear-aspect, uncooled, no flare rejection: it sees your hot tailpipe and some of the plume, not the skin. All estimated; not any real
 * missile. It shows whether your flares pull it off.
 */
export const TEST_GROUND_HEAT: SeekerSpec = {
  kind: 'ir', band: 'ir', fovDeg: 4, gimbalDeg: 180, trackRateDegS: 30, memoryS: 0.5, settleS: 0.3, acquireSnr: 1, loseSnr: 0.6, noiseDeg: 0.4,
  refRangeM: 5000, ir: { sees: { tailpipe: 1, plume: 0.3, skin: 0 }, sunSnr: 120, sunConeDeg: 10, decoyRejection: 1 },
};

export const PLAYER_ID = 'me';
export const DRONE_ID = 'drone';
export const RADAR_ID = 'test-radar';
export const SEEKER_ID = 'test-seeker';
export const GROUND_HEAT_ID = 'test-ground-heat';

/** Engine heat from the simulation's engines: dry power 0 (idle) to 1 (military), reheat 0..1, averaged over the engines. */
export function engineHeat(engines: EngineState[]): EngineHeat {
  if (engines.length === 0) return { power: 0, reheat: 0 };
  let p = 0;
  let r = 0;
  for (const e of engines) {
    p += Math.max(0, Math.min(1, (e.n - N_IDLE) / (1 - N_IDLE)));
    r += e.reheat;
  }
  return { power: p / engines.length, reheat: r / engines.length };
}

export interface SensorCheckSetup {
  env: BattleEnvironment;
  player: SimState;
  playerSignatures: Signatures | null;
  playerStoresRcsM2: number;
  playerStoresRcs?: StoresRcsProfile;
  /** Where the test radar stands (on the ground; the mast height is added). */
  radarSite: { x: number; y: number; groundM: number };
  drone: { signatures: Signatures; engine: EngineHeat; cruiseMs: number };
  /** The heat-seeker to test (the AIM-9L's from its data file). */
  seeker: SeekerSpec;
  groundAt: (x: number, y: number) => number;
  seed?: number;
}

/** Build the check: the player, a drone circling 5 km ahead at the player's height (at least 450 m above the ground), the two sensors. */
export function makeSensorCheck(o: SensorCheckSetup): Battlespace {
  const b = new Battlespace(o.env, o.seed ?? 1);
  const s = o.player;
  b.add({
    ...blankObject(PLAYER_ID, o.playerSignatures, s.pos), name: 'TSR-2', team: 'blue', kind: 'aircraft',
    storesRcsM2: o.playerStoresRcsM2, ...(o.playerStoresRcs ? { storesRcs: o.playerStoresRcs } : {}),
  });
  syncPlayer(b, s, o.playerStoresRcsM2, o.playerStoresRcs);
  const hdg = s.data.heading;
  const cx = s.pos.x + Math.sin(hdg) * 5000;
  const cy = s.pos.y + Math.cos(hdg) * 5000;
  const radius = 2500;
  const z = Math.max(s.pos.z, o.groundAt(cx, cy) + 450, 450);
  // Start on the near side of the circle, crossing in front of the jet.
  const phase = Math.atan2(s.pos.y - cy, s.pos.x - cx);
  b.add({
    ...blankObject(DRONE_ID, o.drone.signatures), engine: o.drone.engine, mach: o.drone.cruiseMs / 330, name: 'Target drone', team: 'red', kind: 'target',
    path: { kind: 'circle', cx, cy, z, radiusM: radius, speedMs: o.drone.cruiseMs, clockwise: true, phaseRad: phase },
  });
  const mast = TEST_GROUND_RADAR.radar?.heightM ?? 10;
  b.addSensor({
    id: RADAR_ID, kind: 'radar', spec: TEST_GROUND_RADAR, hostId: null, fixedPos: { x: o.radarSite.x, y: o.radarSite.y, z: Math.max(o.radarSite.groundM, 0) + mast },
    targetId: PLAYER_ID, everyTicks: 5, caged: false, recage: true,
  });
  b.addSensor({ id: SEEKER_ID, kind: 'heat', spec: o.seeker, hostId: PLAYER_ID, targetId: DRONE_ID, everyTicks: 2, caged: true, recage: true });
  // The ground heat-seeker stands beside the radar, at head height, and is aimed at the jet by its gunner (syncPlayer keeps it aimed).
  b.addSensor({
    id: GROUND_HEAT_ID, kind: 'heat', spec: TEST_GROUND_HEAT, hostId: null, fixedPos: { x: o.radarSite.x + 30, y: o.radarSite.y, z: Math.max(o.radarSite.groundM, 0) + 2 },
    fixedBoresight: { x: 0, y: 1, z: 0 }, targetId: PLAYER_ID, everyTicks: 2, caged: true, recage: true,
  });
  aimGroundSeeker(b);
  return b;
}

/** The gunner keeps the ground heat-seeker's sight on the jet (its seeker looks along the sight while it searches). */
function aimGroundSeeker(b: Battlespace): void {
  const u = b.sensors.find((x) => x.id === GROUND_HEAT_ID);
  const me = b.entity(PLAYER_ID);
  if (!u || !u.fixedPos || !me) return;
  const d = { x: me.pos.x - u.fixedPos.x, y: me.pos.y - u.fixedPos.y, z: me.pos.z - u.fixedPos.z };
  const n = Math.hypot(d.x, d.y, d.z);
  if (n > 1) u.fixedBoresight = { x: d.x / n, y: d.y / n, z: d.z / n };
}

/** Copy the player's simulated jet into the check. */
export function syncPlayer(b: Battlespace, s: SimState, storesRcsM2: number, storesRcs?: StoresRcsProfile): void {
  b.sync(PLAYER_ID, { pos: s.pos, vel: s.vel, q: s.q, mach: s.data.mach, engine: engineHeat(s.engines), gearDown: s.gearPos, storesRcsM2, ...(storesRcs ? { storesRcs } : {}) });
  aimGroundSeeker(b);
}
