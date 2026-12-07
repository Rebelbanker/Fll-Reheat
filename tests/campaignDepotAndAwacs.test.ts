import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { createCampaignAtStage, resolveCampaignTurn, sovietAirLiveCounts } from '../src/campaign/engine';
import { missionFuelCapacityKg } from '../src/campaign/fuelPlan';
import { AwacsController, type AwacsStepInput } from '../src/sim';

describe('Keflavik Ordnance Depot, Persistent Kills, Bay Aux Fuel & Live MAGIC 01 AWACS', () => {
  it('tracks Keflavik Ordnance Supply Depot consumption per sortie and restocks every 12h via transatlantic airlift', () => {
    let c = createCampaignAtStage('stage-2-hot-bieg', 'normal', 1986);
    c.squadron.nextReplacementHour = c.elapsedHours + 12; // hold 12h airlift until after Sortie 1 so deduction is isolated
    expect(c.ordnanceDepot).toBeDefined();
    const startSeaEagle = c.ordnanceDepot!.seaEagle;
    const startAim9 = c.ordnanceDepot!.aim9l;

    // Sortie 1: expend 4 Sea Eagles and 2 AIM-9Ls
    c = resolveCampaignTurn(c, {
      missionId: 'm-1',
      kind: 'ANTI-SHIP',
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
      expendedWeapons: { 'sea-eagle': 4, 'aim-9l': 2 },
    });
    expect(c.ordnanceDepot!.seaEagle).toBe(startSeaEagle - 4);
    expect(c.ordnanceDepot!.aim9l).toBe(startAim9 - 2);

    // Advance turns past the 12h resupply clock -> transatlantic C-141B/VC10 airlift restocks the depot!
    c.squadron.nextReplacementHour = c.elapsedHours + 1;
    const beforeRestock = c.ordnanceDepot!.seaEagle;
    c = resolveCampaignTurn(c, {
      missionId: 'm-2',
      kind: 'ANTI-SHIP',
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    expect(c.ordnanceDepot!.seaEagle).toBeGreaterThan(beforeRestock);
    expect(c.lastDebrief?.theaterEvents.some((e) => e.includes('TRANSATLANTIC AIRLIFT'))).toBe(true);
  });

  it('permanently deducts Soviet aircraft kills (player, wingman, or RAF escort) across turns and logs escort losses', () => {
    let c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const mig29Before = sovietAirLiveCounts(c)['mig-29'] ?? 0;
    const floggerBefore = sovietAirLiveCounts(c)['mig-23mld'] ?? 0;
    expect(mig29Before).toBeGreaterThanOrEqual(2);
    expect(floggerBefore).toBeGreaterThanOrEqual(1);

    c = resolveCampaignTurn(c, {
      missionId: 'm-air',
      kind: 'AIRFIELD-STRIKE',
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 3,
      destroyedAirIds: ['mig-29', 'mig-29', 'mig-23mld'],
      destroyedBlueAirIds: ['lightning-f6'],
    });

    expect(sovietAirLiveCounts(c)['mig-29']).toBe(mig29Before - 2);
    expect(c.sovietAir['mig-29'].lost).toBeGreaterThanOrEqual(2);
    expect(c.sovietAir['mig-23mld'].lost).toBeGreaterThanOrEqual(1);
    // The message now names the type and says how many are left, and the loss is permanent.
    expect(c.lastDebrief?.theaterEvents.some((e) => e.includes('NATO LOSS') && e.includes('Lightning'))).toBe(true);
    expect(c.natoAir?.['lightning-f6']).toMatchObject({ available: 9, lost: 1 });
    expect(c.lastDebrief?.theaterEvents.some((e) => e.includes('MIG-29'))).toBe(true);
  });

  it('issues live MAGIC 01 E-3A AWACS warnings for radar-silent Soviet fighters flying Lazur EMCON ambush', () => {
    const awacs = new AwacsController();
    const mkInput = (timeS: number, dt: number): AwacsStepInput => ({
      timeS,
      dt,
      playerCallsign: 'Vulcan 1',
      playerPos: { x: 100_000, y: 50_000, z: 4_000 },
      playerVel: { x: 280, y: 0, z: 0 },
      playerWeightOnWheels: false,
      designatedAirId: null,
      radarLockedId: null,
      contacts: [
        {
          id: 'e3-1',
          name: 'MAGIC 01 (E-3A Sentry)',
          aircraftId: 'e-3a',
          team: 'blue',
          pos: { x: 60_000, y: 110_000, z: 9_200 },
          vel: { x: 0, y: 180, z: 0 },
          alive: true,
        },
        {
          id: 'mig29-1',
          name: 'FULCRUM 1 (MiG-29)',
          aircraftId: 'mig-29',
          team: 'red',
          // 32 NM east (outside 18 NM THREAT range!), flying Lazur radar-off EMCON flanking/hot toward player!
          pos: { x: 100_000 + 32 * 1852, y: 58_000, z: 5_500 },
          vel: { x: -300, y: -40, z: 0 },
          alive: true,
          isFighter: true,
          radarSilent: true,
        },
      ],
      los: null,
      hostilitiesOpen: true,
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: 0, y: 0, runwayHeadingDeg: 200 },
      weatherLabel: 'Overcast',
    });

    // Step past initial check-in (6 s) and next 10 s rotodome sweep (16 s)
    const calls: string[] = [];
    for (let t = 0; t <= 22; t += 1) {
      awacs.step(mkInput(t, 1));
      for (const c of awacs.drainCallouts()) calls.push(c.text);
    }

    expect(awacs.activeController).toBe('MAGIC 01');
    expect(calls.some((txt) => txt.includes('RADAR-SILENT FULCRUM') && txt.includes('GCI AMBUSH'))).toBe(true);
  });

  it('computes TSR-2 empty-bay auxiliary fuel capacity (13,700 kg vs 11,500 kg with bay ordnance)', () => {
    const tsr2 = aircraftById('tsr2');
    const seadEmptyBay = missionFuelCapacityKg(tsr2, 'sead-alarm');
    const bayBombs = missionFuelCapacityKg(tsr2, 'strike-bay');
    expect(seadEmptyBay.bayAuxFuelKg).toBe(2200);
    expect(seadEmptyBay.totalFuelKg).toBe(13_700);
    expect(bayBombs.bayAuxFuelKg).toBe(0);
    expect(bayBombs.totalFuelKg).toBe(11_500);
  });
});
