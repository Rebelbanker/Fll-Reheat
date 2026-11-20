// The landing gear as drawn must match what is known about the real BAC TSR-2 undercarriage: a wide track, long legs
// that splay outward from inside the fuselage, tandem bogies, and a nose gear under the front of the cockpit.
// The sources are secondary (a modelling article and forum posts), so the windows here are deliberately generous.
import { describe, expect, it } from 'vitest';
import { DEG, SIM_DT, startOnRunway, neutralInput, type ControlInput, type GearSpec } from '../src/sim';
import { loadSpec, loadWorld, runway } from './helpers';

const spec = loadSpec();
const unit = (name: string): GearSpec => spec.gear.units.find((u) => u.name === name)!;
const left = unit('main-left');
const right = unit('main-right');
const nose = unit('nose');

/** Compression of each unit when parked on the runway with the brake on. */
function parkedCompression(): Record<string, number> {
  const sim = startOnRunway(spec, loadWorld(), runway);
  const park: ControlInput = { ...neutralInput(), parkingBrake: true, gearDown: true, flapSetting: 1 };
  for (let i = 0; i < 30 / SIM_DT; i++) sim.step(park);
  return Object.fromEntries(sim.state.gear.map((g) => [g.name, g.compression]));
}
const parked = parkedCompression();

/** Angle of a leg from vertical when parked, in degrees: from its hinge inside the airframe to the wheel axle. */
function splayDeg(u: GearSpec): number {
  const d = u.drawing!;
  const axleDown = u.attachM[2] + u.freeLengthM - parked[u.name]! - d.wheelRadiusM;
  const across = Math.abs(u.attachM[1]) - Math.abs(d.rootM[1]);
  return Math.atan2(across, axleDown - d.rootM[2]) / DEG;
}

describe('TSR-2 landing gear geometry', () => {
  it('has the main wheels 4.11 m (13 ft 6 in) apart, tyre centre to tyre centre', () => {
    expect(Math.abs(right.attachM[1] - left.attachM[1])).toBeGreaterThan(4.05);
    expect(Math.abs(right.attachM[1] - left.attachM[1])).toBeLessThan(4.17);
  });

  it('splays the main legs outward by about 18 degrees when parked, the same on both sides', () => {
    for (const u of [left, right]) {
      expect(splayDeg(u)).toBeGreaterThan(15);
      expect(splayDeg(u)).toBeLessThan(21);
    }
    expect(splayDeg(left)).toBeCloseTo(splayDeg(right), 1);
  });

  it('hinges each main leg on its own side of the centreline, inboard of the wheel, with left and right mirrored', () => {
    expect(left.drawing!.rootM[1]).toBeLessThan(0);
    expect(right.drawing!.rootM[1]).toBeGreaterThan(0);
    expect(Math.abs(right.drawing!.rootM[1])).toBeLessThan(Math.abs(right.attachM[1]));
    expect(right.drawing!.rootM[1]).toBeCloseTo(-left.drawing!.rootM[1], 6);
    expect(right.drawing!.rootM[0]).toBe(left.drawing!.rootM[0]);
    expect(right.attachM[0]).toBe(left.attachM[0]);
    expect(right.drawing!.retract).toBe(left.drawing!.retract);
  });

  it('keeps the main legs inside the fuselage width at the top, so they emerge from under the intakes', () => {
    // The supplied model is about 1.1 to 1.5 m either side of the centreline where the main legs are.
    expect(Math.abs(right.drawing!.rootM[1])).toBeLessThan(1.5);
  });

  it('uses tandem bogies on the main legs and a single twin-wheel axle on the nose', () => {
    expect(left.drawing!.axles).toBe(2);
    expect(right.drawing!.axles).toBe(2);
    expect(nose.drawing!.axles).toBe(1);
    expect(nose.drawing!.wheelsPerAxle).toBe(2);
  });

  it('puts the nose gear 4.5 to 6.5 m behind the nose tip, under the front of the cockpit', () => {
    const fromNose = spec.visual!.noseToCgM - nose.attachM[0];
    expect(fromNose).toBeGreaterThan(4.5);
    expect(fromNose).toBeLessThan(6.5);
  });

  it('has the main wheels behind the centre of gravity and the nose gear well ahead of it', () => {
    expect(left.attachM[0]).toBeLessThan(0);
    expect(nose.attachM[0]).toBeGreaterThan(4);
  });

  it('has every leg long enough to reach from its hinge to its axle, with room for the tyre', () => {
    for (const u of [nose, left, right]) {
      const d = u.drawing!;
      const reach = u.attachM[2] + u.freeLengthM - d.rootM[2] - d.wheelRadiusM;
      expect(reach).toBeGreaterThan(1);
      expect(d.wheelRadiusM).toBeGreaterThan(0.2);
      expect(d.wheelRadiusM).toBeLessThan(0.7);
      // A tandem bogie's tyres must not overlap each other.
      if (d.axles === 2) expect(d.axleSpacingM).toBeGreaterThan(2 * d.wheelRadiusM);
    }
  });

  it('sits level enough on the ground: nose a little high, as parked', () => {
    // Nose contact is lower than the mains' by the stance; the sim already tests the pitch, this checks the drawing agrees.
    const noseContact = nose.attachM[2] + nose.freeLengthM - parked['nose']!;
    const mainContact = left.attachM[2] + left.freeLengthM - parked['main-left']!;
    expect(noseContact - mainContact).toBeGreaterThan(0);
    expect(noseContact - mainContact).toBeLessThan(0.8);
  });
});
