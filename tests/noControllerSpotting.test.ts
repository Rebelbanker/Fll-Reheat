// With no controller directing them, AI fighters know only what their own sensors find (AI overhaul, Stage 0).
// Before this fix, a mission with no directing radar left every fighter knowing where targets were within 52 to 160 km.
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, SIM_DT, createFighterAi, fighterAiSpecFor, flatWorld, neutralInput, selectFighterTarget, startAirborne, trimThrottle,
  type BattleEnvironment, type FighterTargetCandidate,
} from '../src/sim';

const TYPES = ['yak-38', 'mig-23mld', 'mig-29', 'su-27s', 'mig-31', 'lightning-f6', 'f-15c', 'tornado-f3', 'f-4j', 'sea-harrier'];
const ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };

/** 40 km directly behind a fighter heading north, 60 m up, radar silent. */
const behind: FighterTargetCandidate = {
  id: 'intruder', name: 'intruder', pos: { x: 0, y: -40_000, z: 60 }, vel: { x: 0, y: 250, z: 0 },
  inReheat: false, rcsM2: 5.5, ecmDb: 0, isFighter: false, isPlayer: true, isHighValue: true,
};
const look = { hostilitiesOpen: true, los: null, groundAt: () => 0 };

describe('a fighter with no controller', () => {
  it.each(TYPES)('%s does not know about an unseen aircraft behind it', (id) => {
    const home = { x: 0, y: 0, z: 5000 };
    const ai = createFighterAi(home, 0, 260, home, id === 'yak-38', fighterAiSpecFor(id)!, aircraftById(id));
    expect(selectFighterTarget(ai, [behind], look)).toBeNull();
    expect(selectFighterTarget(ai, [behind], { ...look, gciVector: null })).toBeNull();
  });

  it.each(TYPES)('%s still takes a target that a controller calls', (id) => {
    const home = { x: 0, y: 0, z: 5000 };
    const ai = createFighterAi(home, 0, 260, home, id === 'yak-38', fighterAiSpecFor(id)!, aircraftById(id));
    const picked = selectFighterTarget(ai, [behind], {
      ...look,
      gciVector: {
        targetId: 'intruder', targetName: 'intruder', isPlayer: true, targetPos: behind.pos, targetVel: behind.vel,
        interceptPos: behind.pos, detectedByName: 'test controller', radarName: 'test radar', fresh: true, intruderDistFromAnchorM: 40_000,
      },
    });
    expect(picked?.detectedBy).toBe('gci');
  });

  it('in a mission with no directing radar, a Soviet fighter ignores a player it cannot sense', () => {
    const tsr2 = aircraftById('tsr2');
    const mig = aircraftById('mig-29');
    const world = flatWorld();
    const opts = { x: 0, y: -40_000, altitudeMslM: 150, headingRad: 0, speedMs: 250, fuelKg: 9000 };
    const thr = trimThrottle(tsr2, world, opts);
    const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0,
      playerDamage: tsr2.damage, playerEngineCount: 2, playerAircraftId: 'tsr2', hostileWeapons: weaponLibrary(),
      hostilitiesOpen: true, seed: 3,
    });
    // Radar off: otherwise the MiG's warning receiver would rightly hear it from behind.
    eng.radar.setMode('OFF');
    eng.addTarget(
      { id: 'mig-29', name: 'MiG-29', airframe: mig, signatures: mig.signatures!, power: { power: 0.8, reheat: 0 }, cruiseMs: 240, speedKias: 400, damage: mig.damage, enginesM: mig.visual?.exhaustM },
      { px: 0, py: 0, headingRad: 0, legM: 30_000, turnRadiusM: 5000, z: 5000, right: true },
      0,
      'red',
    );
    for (let i = 0; i < Math.round(5 / SIM_DT); i++) {
      sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT);
    }
    const ai = eng.targets[0]!.fighterAi!;
    expect(ai.targetId).toBeNull();
    expect(ai.mode).toBe('cap');
    expect(ai.gciAlerted).toBe(false);
  });
});
