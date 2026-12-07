import { describe, expect, it } from 'vitest';
import {
  createCampaignAtStage,
  generateMissions,
  isKievAlive,
  resolveCampaignTurn,
  sovietAirLiveCounts,
  spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { buildOrderOfBattle } from '../src/campaign/oob';
import { aircraftLibrary } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { buildCampaignAirTraffic } from '../src/sim';

const acMap = aircraftLibrary();
const groundTypes = groundContent().types;

describe('Persistent Soviet Force Accounting & Strategic Player Impact', () => {
  it('sinking Carrier Kiev on the first live-fire mission permanently removes Kiev and all embarked Yak-38M/Ka-27 aircraft', () => {
    const turn2 = createCampaignAtStage('stage-2-hot-bieg');
    expect(isKievAlive(turn2)).toBe(true);
    expect(turn2.sovietAir['yak-38'].available).toBe(12);
    expect(turn2.sovietAir['ka-27'].available).toBe(14);
    const etaBefore = turn2.natoReliefEtaHour;
    const airSupBefore = turn2.natoAirSuperiorityPct;

    // Player sinks Kiev on Turn 2 (first live-fire Anti-Ship mission!)
    const after = resolveCampaignTurn(turn2, {
      missionId: 't2-ashm-tf-kpug',
      kind: 'ANTI-SHIP',
      destroyedUids: ['kpug-kiev'],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });

    // 1. Kiev & all embarked aircraft are permanently removed
    expect(isKievAlive(after)).toBe(false);
    expect(after.sovietAir['yak-38'].available).toBe(0);
    expect(after.sovietAir['yak-38'].lost).toBe(12);
    expect(after.sovietAir['ka-27'].available).toBe(0);
    expect(after.sovietAir['ka-27'].lost).toBe(14);

    // 2. Kiev never spawns into the 3D world again
    const worldTargets = spawnCampaignWorldTargets(after, () => 0, groundTypes);
    expect(worldTargets.some((t) => t.uid === 'kpug-kiev')).toBe(false);

    // 3. No Yak-38M Forger or Ka-27 Helix flights ever spawn again
    const kpug = after.taskForces.find((tf) => tf.id === 'tf-kpug')!;
    const flights = buildCampaignAirTraffic({
      phase: after.phase,
      hostilitiesOpen: after.hostilitiesOpen,
      objectivePos: { x: kpug.x, y: kpug.y },
      eastContested: true,
      kievAlive: isKievAlive(after),
      fleetPos: { x: kpug.x, y: kpug.y },
      sovietAirheadPos: null,
      sovietAir: sovietAirLiveCounts(after),
      aircraftLookup: (id) => acMap.get(id),
    });
    expect(flights.some((f) => f.data.id === 'yak-38' || f.data.id === 'ka-27')).toBe(false);

    // 4. Tasking & OOB accurately reflect Kiev sunk and NATO's boosted ability to fight back
    const kpugMission = generateMissions(after).find((m) => m.focusId === 'tf-kpug');
    expect(kpugMission?.title).toContain('KIEV SUNK');
    expect(after.natoReliefEtaHour).toBeLessThan(etaBefore);
    expect(after.natoAirSuperiorityPct).toBeGreaterThan(airSupBefore);
    expect(after.lastDebrief?.strategicImpacts?.some((s) => s.includes('Carrier Kiev sunk'))).toBe(true);

    const oob = buildOrderOfBattle(after);
    const kievAirGroup = oob.air.find((g) => g.id === 'kiev')!;
    expect(kievAirGroup.availableTotal).toBe(0);
    expect(kievAirGroup.lostTotal).toBe(26);
    expect(kievAirGroup.statusLabel).toContain('SUNK');
  });

  it('tracks permanent air-to-air kills, delays Soviet airhead staging when VTA airlifters are downed, and stops depleted types from spawning', () => {
    const c = createCampaignAtStage('stage-2-hot-bieg');
    const biegBefore = c.airfields.find((a) => a.id === 'BIEG')!;
    const stageBefore = biegBefore.stageNextHour!;
    const backfiresBefore = c.sovietAir['tu-22m3'].available;
    const il76Before = c.sovietAir['il-76md'].available;

    // Player shoots down 2x Backfire-C and 2x Il-76MD VTA airlifters
    const next = resolveCampaignTurn(c, {
      missionId: 't2-cap',
      kind: 'ANTI-SHIP',
      destroyedUids: [],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 4,
      destroyedAirIds: ['tu-22m3', 'tu-22m3', 'il-76md', 'il-76md'],
    });

    expect(next.sovietAir['tu-22m3'].available).toBe(backfiresBefore - 2);
    expect(next.sovietAir['il-76md'].available).toBe(il76Before - 2);
    // VTA losses pushed back BIEG's staging clock (+6h), keeping it from immediately reaching supplying!
    const biegAfter = next.airfields.find((a) => a.id === 'BIEG')!;
    expect(biegAfter.airheadStage).toBe('seized');
    expect(biegAfter.stageNextHour).toBe(stageBefore + 6);

    // Exhausting Tu-22M3 completely prevents any Backfire from spawning
    next.sovietAir['tu-22m3'].available = 0;
    const flights = buildCampaignAirTraffic({
      phase: next.phase,
      hostilitiesOpen: true,
      objectivePos: { x: 380_000, y: 120_000 },
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: 390_000, y: 40_000 },
      sovietAirheadPos: { x: 381_899, y: 169_465 },
      sovietAirheadStage: 'seized',
      sovietAir: sovietAirLiveCounts(next),
      aircraftLookup: (id) => acMap.get(id),
    });
    expect(flights.some((f) => f.data.id === 'tu-22m3')).toBe(false);
  });

  it('halts a ground front when its armour column is wiped out (even if rear SAMs survive) and penalizes fuel-starved columns', () => {
    const base = createCampaignAtStage('stage-2-hot-bieg');
    const vdvCol = base.formations.find((f) => f.id === 'vdv-bieg-armour')!;
    const allColUids = vdvCol.units.map((u) => u.uid);
    const prevPct = base.fronts.find((f) => f.id === 'north')!.progressPct;

    // 1. Wiping out the VDV spearhead halts the Northern Front completely (despite vdv-bieg-sam still alive!)
    const halted = resolveCampaignTurn(base, {
      missionId: 't2-cas-vdv',
      kind: 'GROUND-ATTACK',
      destroyedUids: allColUids,
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    expect(halted.fronts.find((f) => f.id === 'north')!.progressPct).toBe(prevPct);
    expect(halted.formations.find((f) => f.id === 'vdv-bieg-sam')!.units.some((u) => !u.destroyed)).toBe(true);

    // 2. Destroying the column's fuel truck + 2 vehicles slows its advance compared to an untouched column
    const untouched = resolveCampaignTurn(base, {
      missionId: 't2-cas-vdv',
      kind: 'GROUND-ATTACK',
      destroyedUids: [],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    const fuelStruck = resolveCampaignTurn(base, {
      missionId: 't2-cas-vdv',
      kind: 'GROUND-ATTACK',
      destroyedUids: ['vdv-arm-8', 'vdv-arm-1', 'vdv-arm-2'], // kamaz-fuel + 2x BMD-2
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    expect(fuelStruck.fronts.find((f) => f.id === 'north')!.progressPct)
      .toBeLessThan(untouched.fronts.find((f) => f.id === 'north')!.progressPct);
    expect(fuelStruck.lastDebrief?.strategicImpacts?.some((s) => s.includes('fuel convoy'))).toBe(true);
  });

  it('cratering a fighter-ops airhead destroys parked fighters on the ramp and smashing KUG/Kiev unlocks >55% NATO Air Superiority', () => {
    const c3 = createCampaignAtStage('stage-3-beachhead');
    const su27Before = c3.sovietAir['su-27s'].available;
    const mig29Before = c3.sovietAir['mig-29'].available;
    expect(su27Before).toBeGreaterThan(0);
    expect(mig29Before).toBeGreaterThan(0);

    // Player craters BIEG runway AND sinks Kiev + Kirov + Marshal Ustinov across decisive strikes
    const after = resolveCampaignTurn(c3, {
      missionId: 't4-oca-bieg',
      kind: 'AIRFIELD-STRIKE',
      destroyedUids: ['airhead-bieg-rwy', 'kpug-kiev', 'kug-kirov', 'kug-ustinov'],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });

    expect(after.airfields.find((a) => a.id === 'BIEG')!.airheadStage).toBe('cratered');
    expect(after.sovietAir['su-27s'].available).toBe(su27Before - 1);
    expect(after.sovietAir['mig-29'].available).toBe(mig29Before - 2);
    expect(after.natoAirSuperiorityPct).toBeGreaterThanOrEqual(55);
    expect(after.natoReliefEtaHour).toBeLessThanOrEqual(36);

    const oob = buildOrderOfBattle(after);
    // Air superiority alone is not enough: allied strike jets only come with NATO relief.
    expect(oob.natoImpact.alliedStrikesActive).toBe(after.natoReliefArrived);
    expect(buildOrderOfBattle({ ...after, natoReliefArrived: true }).natoImpact.alliedStrikesActive).toBe(true);
    expect(oob.natoImpact.reliefDeltaHours).toBeLessThan(0);
    expect(oob.totals.shipsAlive).toBeLessThan(oob.totals.shipsTotal);
  });
});
