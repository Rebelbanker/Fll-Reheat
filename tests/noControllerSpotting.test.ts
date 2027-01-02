// With no controller directing them, AI fighters know only what their own sensors find (AI overhaul, Stage 0).
// Before this fix, a mission with no directing radar left every fighter knowing where targets were within 52 to 160 km.
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import {
  createFighterAi, fighterAiSpecFor, selectFighterTarget,
  type FighterTargetCandidate,
} from '../src/sim';

const TYPES = [
  'yak-38', 'mig-23mld', 'mig-29', 'su-27s', 'mig-31', 'lightning-f6',
  'f-15c', 'mig-25pd', 'mig-21bis', 'f-16a', 'ja-37', 'f-14a',
];

/** 40 km directly behind a fighter heading north, 60 m up, radar silent. */
const behind: FighterTargetCandidate = {
  id: 'intruder', name: 'intruder', pos: { x: 0, y: -40_000, z: 60 }, vel: { x: 0, y: 250, z: 0 },
  inReheat: false, rcsM2: 5.5, ecmDb: 0, isFighter: false, isPlayer: true, isHighValue: true,
};
const look = { hostilitiesOpen: true, los: null, groundAt: () => 0 };

describe('a fighter with no controller', () => {
  const home = { x: 0, y: 0, z: 5000 };
  const fighter = (id: string) => createFighterAi(home, 0, 260, home, id === 'yak-38', fighterAiSpecFor(id)!, aircraftById(id));

  it('does not know about an unseen aircraft behind it, whatever the type', () => {
    for (const id of TYPES) {
      expect(selectFighterTarget(fighter(id), [behind], look), id).toBeNull();
      expect(selectFighterTarget(fighter(id), [behind], { ...look, gciVector: null }), id).toBeNull();
    }
  });
});

describe('a Soviet pair', () => {
  it('agrees whether to split its targets, so neither pilot chases the other from one target to the next', () => {
    const home = { x: 0, y: 0, z: 5000 };
    const pilot = createFighterAi(home, 0, 260, home, false, fighterAiSpecFor('mig-23mld')!, aircraftById('mig-23mld'));
    const enemy = (id: string, x: number): FighterTargetCandidate => ({
      ...behind, id, name: id, pos: { x, y: 21_000, z: 5000 }, isFighter: true, isPlayer: false, isHighValue: false, armed: true,
    });
    const pick = (mateSplit: boolean) => selectFighterTarget(pilot, [enemy('a', 0), enemy('b', 900)], {
      ...look, mateTargetId: 'b', alliedTargetIds: new Set(['b']), pairAttacks: true, mateSplit,
    })?.candidate.id;
    expect(pick(false)).toBe('b');
    expect(pick(true)).toBe('a');
  });
});
