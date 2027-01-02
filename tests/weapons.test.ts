// W0: weapon data files, loadouts, and what stores do to the TSR-2's flight (weight, drag, balance, inertia).
import { describe, expect, it } from 'vitest';
import {
  flightSpecOf,
  forecastImpact,
  resolveLoadout,
  stepShell,
  storesEffect,
  thrustAt,
  type Shell,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';
import { loadSpec } from './helpers';

const spec = loadSpec();
const weapons = weaponLibrary();

describe('weapon data files', () => {
  it('load and check, one folder per weapon, every number labelled cited or estimated', () => {
    expect([...weapons.keys()].sort()).toEqual([
      'agm-65d', 'aim-7m', 'aim-9-rear-test', 'aim-9l', 'alarm', 'bl755', 'jp233', 'mc-1000', 'mc-1000-ret',
      'pave-spike', 'paveway-ii-1000', 'r-24r', 'r-27r', 'r-33', 'r-60m', 'r-73', 'red-top',
      's-8', 'sea-eagle', 'sky-shadow', 'skyflash', 'tiald',
    ]);
    const aim9 = weapons.get('aim-9l')!;
    expect(aim9.physical.massKg).toBe(85.3);
    expect(aim9.warhead!.totalMassKg).toBe(9.4);
    expect(weapons.get('skyflash')!.physical.massKg).toBe(193);
    expect(weapons.get('pave-spike')!.physical.massKg).toBeCloseTo(190.5, 1); // 420 lb
  });
});

describe('loadouts', () => {
  it('every loadout, flyable or not, fits its stations', () => {
    for (const l of spec.loadouts!) expect(() => resolveLoadout(l, spec.stations!, weapons)).not.toThrow();
  });

  it('computes asymmetric pylon drag yaw, altitude/wind shell ballistics, cold-air bomb drag, and rocket pressure-thrust', () => {
    const rightOnly = resolveLoadout(
      { id: 'asym', name: 'Asym', blurb: '', stores: [{ station: 'pylon-ro', weapon: 'mc-1000' }] },
      spec.stations!,
      weapons,
    );
    const eff = storesEffect(rightOnly, 0);
    expect(eff.dragMomentM3!.y).toBeGreaterThan(0.1);

    const mkShell = (z: number): Shell => ({
      pos: { x: 0, y: 0, z }, prevPos: { x: 0, y: 0, z }, vel: { x: 1000, y: 0, z: 0 },
      ageS: 0, tracer: false, incendiary: false, by: 'me',
    });
    const sLow = mkShell(50);
    const sHigh = mkShell(10_000);
    for (let i = 0; i < 100; i++) {
      stepShell(sLow, 0.01, { x: 0, y: 20, z: 0 }, 0);
      stepShell(sHigh, 0.01, { x: 0, y: 20, z: 0 }, 0);
    }
    expect(sHigh.vel.x).toBeGreaterThan(sLow.vel.x + 120);
    expect(sLow.pos.y).toBeGreaterThan(0.2);

    const bomb = weapons.get('mc-1000')!;
    const isa = forecastImpact(bomb, { x: 0, y: 0, z: 3000 }, { x: 250, y: 0, z: 0 }, () => 0, () => ({ x: 0, y: 0, z: 0 }), 0, 0.05, 120, 0)!;
    const cold = forecastImpact(bomb, { x: 0, y: 0, z: 3000 }, { x: 250, y: 0, z: 0 }, () => 0, () => ({ x: 0, y: 0, z: 0 }), 0, 0.05, 120, -14.5)!;
    expect(cold.pos.x).toBeLessThan(isa.pos.x);

    const fs = flightSpecOf(weapons.get('aim-7m')!);
    expect(thrustAt(fs, 0.5, 0.2).thrustN).toBeGreaterThan(thrustAt(fs, 0.5, 1.0).thrustN * 1.05);
  });
});
