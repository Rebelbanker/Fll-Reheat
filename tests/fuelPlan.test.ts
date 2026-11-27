import { describe, expect, it } from 'vitest';
import {
  calculateLegFuelBurnKg, evaluateMissionFuel, hasEmptyBombBay, missionFuelCapacityKg,
} from '../src/campaign/fuelPlan';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';

describe('Unrefueled Mission Fuel & Combat-Radius Planner (No Tankers)', () => {
  const weapons = weaponLibrary();
  const tsr2 = aircraftById('tsr2');
  const f4j = aircraftById('f-4j');

  const turn1Recon200Nm = {
    kind: 'RECON',
    homeX: -886,
    homeY: 1,
    ipX: 736_000,
    ipY: 154_000,
    targetX: 788_000,
    targetY: 154_000,
    transitAltFt: 30_000,
  };

  it('fits TSR-2 internal bomb-bay auxiliary fuel tank only when bay stations are empty', () => {
    expect(hasEmptyBombBay(tsr2, 'bvr-skyflash')).toBe(true);
    expect(hasEmptyBombBay(tsr2, 'sead-alarm')).toBe(true);
    expect(hasEmptyBombBay(tsr2, 'maritime-strike')).toBe(false); // carries 2x Sea Eagle internally in bay-3/bay-4
    expect(hasEmptyBombBay(tsr2, 'strike-full')).toBe(false);
    expect(missionFuelCapacityKg(tsr2, 'bvr-skyflash').bayAuxFuelKg).toBe(2200);
    expect(missionFuelCapacityKg(tsr2, 'strike-full').bayAuxFuelKg).toBe(0);
    expect(missionFuelCapacityKg(f4j, 'fleet-cap').bayAuxFuelKg).toBe(0);
  });

  it('warns that F-4J Phantom II lacks fuel for the Turn 1 200 NM offshore fleet overflight while TSR-2 passes cleanly', () => {
    const tsrPlan = evaluateMissionFuel(tsr2, 'bvr-skyflash', weapons, turn1Recon200Nm);
    expect(tsrPlan.verdict).toBe('ok');
    expect(tsrPlan.fuelAtHomeKg).toBeGreaterThan(2000);
    expect(tsrPlan.combatRadiusNm).toBeGreaterThan(500);

    const f4CapPlan = evaluateMissionFuel(f4j, 'fleet-cap', weapons, turn1Recon200Nm, [
      { id: 'BIKF', name: 'Keflavik', x: -886, y: 1 },
      { id: 'BIEG', name: 'Egilsstadir', x: 381_899, y: 169_465 },
    ]);
    expect(f4CapPlan.verdict).toBe('insufficient');
    expect(f4CapPlan.fuelAtHomeKg).toBeLessThan(0);
    expect(f4CapPlan.headline).toMatch(/FUEL WARNING/i);
    expect(f4CapPlan.detail).toMatch(/no tanker support/i);
    expect(f4CapPlan.divertNote).toContain('BIEG');

    const f4StrikePlan = evaluateMissionFuel(f4j, 'usmc-cas', weapons, turn1Recon200Nm);
    expect(f4StrikePlan.verdict).toBe('insufficient');
    expect(f4StrikePlan.combatRadiusNm).toBeLessThan(330);
  });

  it('flags tight fuel for heavy F-4J strikes on distant East Iceland targets and ok on closer Ring Road sorties', () => {
    const eastAntiShip = {
      kind: 'ANTI-SHIP',
      homeX: -886,
      homeY: 1,
      ipX: 394_000,
      ipY: 146_000,
      targetX: 446_000,
      targetY: 146_000,
      transitAltFt: 15_000,
    };
    const f4Heavy = evaluateMissionFuel(f4j, 'usmc-cas', weapons, eastAntiShip);
    expect(['tight', 'insufficient']).toContain(f4Heavy.verdict);

    const selfossCas = {
      kind: 'GROUND-ATTACK',
      homeX: -886,
      homeY: 1,
      ipX: 50_000,
      ipY: -5_000,
      targetX: 78_448,
      targetY: -5_771,
      transitAltFt: 5_000,
    };
    const f4Close = evaluateMissionFuel(f4j, 'usmc-cas', weapons, selfossCas);
    expect(f4Close.verdict).toBe('ok');
  });

  it('evaluates one-way Greenland Evacuation ferry and honest unrefueled leg burn', () => {
    const evac = {
      kind: 'EVACUATION',
      homeX: -886,
      homeY: 1,
      ipX: -12_000,
      ipY: 2_000,
      targetX: -24_000,
      targetY: 4_000,
      transitAltFt: 15_000,
      oneWay: true,
    };
    const tsrEvac = evaluateMissionFuel(tsr2, 'clean', weapons, evac);
    const f4Evac = evaluateMissionFuel(f4j, 'clean', weapons, evac);
    expect(tsrEvac.verdict).toBe('ok');
    expect(f4Evac.verdict).toBe('ok');

    // Unrefueled 400 NM transit burns substantial F-4J fuel (> 2,500 kg — no phantom tanker top-off!)
    const f4TransitBurn = calculateLegFuelBurnKg(f4j, 'fleet-cap', weapons, 400 * 1852, false);
    expect(f4TransitBurn).toBeGreaterThan(2500);
    expect(f4TransitBurn).toBeLessThan(5500);
  });
});
