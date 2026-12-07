import { describe, expect, it } from 'vitest';
import { fly } from '../tools/miss-lab';
import { addBlow, clockAndHeight, describeBlow, type PlayerBlow } from '../src/sim';

const level = { w: 1, x: 0, y: 0, z: 0 };
const blow = (o: Partial<PlayerBlow> = {}): PlayerBlow => ({
  time: 60, kind: 'aam', weapon: 'R-60M', from: 'Yak-38 Forger', clock: 6, vertical: 'low', launchRangeM: 2600, missM: 4, direct: false,
  parts: ['right engine'], destroyed: ['right engine'], fire: true, warnedS: null, strikes: 1, ...o,
});

describe('what hit you, and from where', () => {
  it('reads the clock position and height from where it came', () => {
    // Identity attitude: the nose is the body x axis, which is world east.
    expect(clockAndHeight(level, { x: 1, y: 0, z: 0 }).clock).toBe(12);
    expect(clockAndHeight(level, { x: -1, y: 0, z: -0.5 })).toEqual({ clock: 6, vertical: 'low' });
    expect(clockAndHeight(level, { x: 0, y: -1, z: 0 }).clock).toBe(3);
    expect(clockAndHeight(level, { x: 0, y: 1, z: 0.5 })).toEqual({ clock: 9, vertical: 'high' });
  });

  it('says it in one sentence', () => {
    expect(describeBlow(blow())).toBe(
      "R-60M from Yak-38 Forger, 6 o'clock low, fired at 1.4 nm. Burst 4 m away. Destroyed: right engine. Fire. No warning.",
    );
    expect(describeBlow(blow({ warnedS: 3.2 }))).toContain('Warned 3 s before.');
  });

  it('counts one burst of cannon fire once', () => {
    const blows: PlayerBlow[] = [];
    addBlow(blows, blow({ kind: 'gun', weapon: 'cannon', parts: ['fin'], destroyed: [] }));
    addBlow(blows, blow({ kind: 'gun', weapon: 'cannon', time: 61, parts: ['left wing'], destroyed: [] }));
    addBlow(blows, blow({ kind: 'gun', weapon: 'cannon', time: 90, parts: ['fin'], destroyed: [] }));
    expect(blows).toHaveLength(2);
    expect(blows[0]!.parts).toEqual(['fin', 'left wing']);
  });

  it('records who hit you, from where, and what warning you had', () => {
    let seen = 0;
    for (let seed = 1; seed <= 12 && seen === 0; seed++) {
      const { eng } = fly('r-60m', 0, 2200, 'straight', seed, true);
      const b = eng.playerBlows[0];
      if (!b) continue;
      seen++;
      expect(b.kind).toBe('aam');
      expect(b.from).toContain('MiG-29');
      expect(b.clock).toBe(6);
      expect((b.launchRangeM ?? 0) / 1000).toBeCloseTo(2.2, 0);
      expect(describeBlow(b)).toContain('nm');
    }
    expect(seen).toBe(1);
  });

  it('warns the crew only once they would know of the missile', () => {
    // A radar missile is heard on the warning receiver, after the crew's reaction time.
    const { eng } = fly('r-24r', 0, 7000, 'straight', 3);
    const launched = eng.events.find((e) => e.kind === 'enemyMissileLaunch')!;
    const warned = eng.events.filter((e) => e.kind === 'crewWarned');
    expect(warned).toHaveLength(1);
    expect(warned[0]!.time - launched.time).toBeGreaterThan(0.5);
  });
});
