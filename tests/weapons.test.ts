// W0: weapon data files, loadouts, and what stores do to the TSR-2's flight (weight, drag, balance, inertia).
import { describe, expect, it } from 'vitest';
import {
  resolveLoadout,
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
      'sea-eagle', 'sky-shadow', 'skyflash', 'tiald',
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
});
