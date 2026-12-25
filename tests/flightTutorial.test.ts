import { describe, expect, it } from 'vitest';
import layout from '../content/aircraft/tsr2/gr4-cockpit.json';
import { sf2Keymap } from '../src/input/sf2Keymap';
import { FlightTutorial, TUTORIAL_STEPS, type TutorialView } from '../src/mission/flightTutorial';
import { splitKeys } from '../src/ui/tutorialStrip';

const NM = 1852;
const parked: TutorialView = {
  timeS: 0, inCockpit: false, onGround: true, aglM: 3.4, altitudeM: 40, kias: 0, throttle: 0, reheat: false, gearDown: true, flap: 1, flapMax: 2, autopilot: false,
  terrainFollowing: false, steering: 'off', mapOpen: false, targetM: 380 * NM, photographed: false, homeM: 0, chuteOut: false,
};
/** Flies the view on: each call changes something, waits past the tick, and returns the step then showing. */
const flight = (start: Partial<TutorialView> = {}) => {
  const t = new FlightTutorial();
  let v = { ...parked, ...start };
  const go = (change: Partial<TutorialView> = {}, waitS = 2): string | null => {
    v = { ...v, ...change };
    t.update(v);
    v = { ...v, timeS: v.timeS + waitS };
    return t.update(v)?.id ?? null;
  };
  return { t, go, view: () => v };
};

describe('the flying lesson in the first recon flight', () => {
  it('names only keys the game has and switches the cockpit has', () => {
    const ids = new Set(layout.controls.map((c) => c.id));
    for (const s of TUTORIAL_STEPS) {
      for (const kias of [100, 200, 400]) {
        const text = typeof s.text === 'string' ? s.text : s.text({ ...parked, kias });
        for (const part of splitKeys(text)) if ('action' in part) expect(sf2Keymap.labelFor(part.action), `${s.id}: ${part.action}`).not.toBe('?');
      }
      if (s.control) expect(ids.has(s.control), `${s.id}: ${s.control}`).toBe(true);
      expect(s.say, s.id).not.toMatch(/[{}]/);
    }
  });

  it('goes from the runway to the fleet and home, step by step', () => {
    const { t, go } = flight();
    expect(go()).toBe('cockpit');
    t.takeSpoken();
    expect(go({ inCockpit: true })).toBe('power');
    expect(t.takeSpoken()).toMatch(/Full power/);
    expect(t.takeSpoken()).toBeNull(); // said once
    expect(go({ kias: 60, reheat: true })).toBe('lift-off');
    expect(go({ kias: 170, onGround: false, aglM: 30 })).toBe('gear-up');
    expect(go({ gearDown: false })).toBe('flaps-up');
    expect(go({ flap: 0, homeM: 5000 })).toBe('climb');
    expect(go({ altitudeM: 1000, aglM: 900 })).toBe('speed-up');
    expect(go({ kias: 350 })).toBe('reheat-off');
    expect(go({ reheat: false })).toBe('autopilot');
    expect(go({ autopilot: true })).toBe('look');
    expect(go({ kias: 200 }, 19)).toBe('low-level');
    expect(go({}, 90)).toBe('low-level'); // too slow for it: she waits
    expect(go({ kias: 350 })).toBe('low-level');
    expect(go({ terrainFollowing: true })).toBe('cruise');
    expect(go({ targetM: 40 * NM * 0.8, homeM: 340 * NM })).toBe('photograph');
    expect(go({ photographed: true })).toBe('steer-home');
    expect(go({ steering: 'home' })).toBe('go-home');
    expect(go({ homeM: 30_000 })).toBeNull(); // quiet until it is time to slow down
    expect(go({ homeM: 25_000 })).toBe('slow-down');
    expect(go({ kias: 220 })).toBe('gear-down');
    expect(go({ gearDown: true })).toBe('flaps-down');
    expect(go({ flap: 2 })).toBe('approach');
    expect(go({ aglM: 60, homeM: 3000 })).toBe('touch-down');
    expect(go({ aglM: 300 })).toBe('approach'); // went round again
    expect(go({ aglM: 60 })).toBe('touch-down');
    expect(go({ onGround: true, aglM: 3.4, kias: 130 })).toBe('stop');
    expect(go({ kias: 10 })).toBeNull();
    expect(t.finished).toBe(true);
  });
});
