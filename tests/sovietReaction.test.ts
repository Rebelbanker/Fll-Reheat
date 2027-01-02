import { describe, expect, it } from 'vitest';
import {
  computeFrontAdvanceRate, computeSovietCapZones, createCampaignAtStage, fighterProgramme, flySquadronSortie, newCampaign, orderTarget, resolveCampaignTurn, strikeRisk, workingOrder,
} from '../src/campaign/engine';
import { isDarkAt, sovietPace } from '../src/campaign/daylight';
import { kievJetsUp } from '../src/campaign/sovietReaction';
import type { CampaignState, SortieReport } from '../src/campaign/types';
import { Rng } from '../src/sim';

const flight = (destroyedUids: string[] = []): SortieReport => ({
  missionId: 'test', kind: 'RECON', destroyedUids, reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
});
const force = (c: CampaignState, id: string) => c.taskForces.find((t) => t.id === id)!;
const afterRecon = (): CampaignState => resolveCampaignTurn(newCampaign('normal', 1986), flight());
const uids = (c: CampaignState, id: string, pick: (typeId: string) => boolean): string[] =>
  force(c, id).ships.filter((s) => !s.destroyed && pick(s.typeId)).map((s) => s.uid);
const isKiev = (typeId: string): boolean => typeId === 'ship-kiev';

describe('what the Soviets know about the TSR-2s (ADR-063)', () => {
  it('lose the air cover over the shore with Kiev, but land on the same timetable', () => {
    const start = afterRecon();
    expect(kievJetsUp(start)).toBeGreaterThan(0);
    const run = (sunk: string[]): { uncovered: boolean; schedule: string[] } => {
      let c = resolveCampaignTurn(start, flight(sunk));
      const uncovered = kievJetsUp(c) === 0 && computeSovietCapZones(c).length === 0;
      const schedule: string[] = [];
      for (let t = 0; t < 8; t++) {
        const tf = force(c, 'tf-deso');
        schedule.push(`${c.elapsedHours} h: ${tf.offloadWaves} waves, next ${tf.nextOffloadHour}, at ${tf.x} ${tf.y}`);
        c = resolveCampaignTurn(c, flight());
      }
      return { uncovered, schedule };
    };
    const withKiev = run([]);
    const without = run(uids(start, 'tf-kpug', isKiev));
    expect(withKiev.uncovered).toBe(false);
    expect(without.uncovered).toBe(true);
    expect(without.schedule).toEqual(withKiev.schedule);
  });
});

describe('Soviets move by day (ADR-063)', () => {
  it('crawl in the dark, land by daylight, and fetch less from the beach', () => {
    const c = afterRecon();
    expect(sovietPace(c, 6)).toBe(1); // 12:00Z to 15:00Z
    expect(sovietPace(c, 18)).toBeCloseTo(0.3); // midnight to 03:00Z
    expect(isDarkAt(c, force(c, 'tf-deso').nextOffloadHour!)).toBe(false);

    const front = { ...c.fronts.find((f) => f.id === 'north')!, active: true };
    const day = computeFrontAdvanceRate(c, front, 0, 1).marchKmPerTurn;
    const night = computeFrontAdvanceRate(c, front, 0, 0.3).marchKmPerTurn;
    expect(day).toBeGreaterThan(0);
    expect(night / day).toBeCloseTo(0.3, 1);
  });
});

describe('Soviet fighter jobs and the other crews (ADR-126)', () => {
  it('cover what is happening, drop the least important job first, and make a strike dangerous', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    c.sovietAir['mig-31'].available = 12;
    force(c, 'tf-deso').nextOffloadHour = null;
    c.elapsedHours += 4;
    const full = fighterProgramme(c);
    expect(full.patrols[0]!.job).toBe('airlift');
    expect(full.alert.length).toBeGreaterThan(0);
    const risk = strikeRisk(c, 'columns', orderTarget(c, 'columns')!, 0);
    expect(strikeRisk(c, 'columns', orderTarget(c, 'columns')!, 2).fighters).toBeLessThan(risk.fighters);

    // Without transports there is no airlift to cover and little fuel; with three jets only the alert pair is left.
    const noLift = structuredClone(c);
    for (const id of ['il-76md', 'an-22', 'an-12'] as const) noLift.sovietAir[id].available = 0;
    expect(fighterProgramme(noLift).patrols.some((p) => p.job === 'airlift')).toBe(false);
    expect(fighterProgramme(noLift).patrols.length).toBeLessThanOrEqual(full.patrols.length);
    const few = structuredClone(c);
    few.sovietAir['mig-31'].available = 3;
    few.sovietAir['su-27s'].available = 0;
    expect(fighterProgramme(few)).toMatchObject({ patrols: [], alert: [{ aircraftId: 'mig-31', laterS: 0 }] });

    const jets = (): number => c.sovietAir['mig-31'].available + c.sovietAir['su-27s'].available;
    const vehicles = (): number => c.formations.filter((f) => f.kind === 'armour-column').flatMap((f) => f.units).filter((u) => u.destroyed).length;
    const before = { jets: jets(), vehicles: vehicles() };
    c.squadron.orders = 'parked';
    const dice = new Rng(7);
    for (let i = 0; i < 12; i++) flySquadronSortie(c, dice, [], [], 'rested');
    expect(jets()).toBeLessThan(before.jets);
    expect(vehicles()).toBe(before.vehicles);
    c.squadron.orders = 'ships';
    c.ordnanceDepot!.seaEagle = 0;
    expect(workingOrder(c)).toBe('columns');
  });
});
