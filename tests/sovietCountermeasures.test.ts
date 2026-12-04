import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { targetLibrary } from '../src/data/targets';
import {
  Engagement, SIM_DT, buildCampaignAirTraffic, flatWorld, neutralInput, startAirborne, trimThrottle,
  type BattleEnvironment,
} from '../src/sim';

const EMPTY_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

const SOVIET_NO_CM = ['yak-38', 'mig-31', 'ka-27', 'an-22'] as const;

const SOVIET_WITH_CM: ReadonlyArray<{ id: string; flare: number; chaff: number }> = [
  { id: 'mig-23mld', flare: 30, chaff: 30 },
  { id: 'mig-29', flare: 30, chaff: 30 },
  { id: 'su-27s', flare: 48, chaff: 48 },
  { id: 'su-24m', flare: 24, chaff: 30 },
  { id: 'su-25', flare: 128, chaff: 128 },
  { id: 'tu-95', flare: 64, chaff: 64 },
  { id: 'tu-16k', flare: 0, chaff: 96 },
  { id: 'tu-22m3', flare: 64, chaff: 64 },
  { id: 'mi-24v', flare: 96, chaff: 32 },
  { id: 'mi-8', flare: 96, chaff: 32 },
  { id: 'il-76md', flare: 96, chaff: 96 },
  { id: 'an-12', flare: 48, chaff: 48 },
  { id: 'a-50', flare: 48, chaff: 96 },
];

describe('1986 Soviet aircraft countermeasure historical audit', () => {
  it('gives zero countermeasures to Yak-38M (aircraft & practice target), baseline MiG-31, Ka-27PL, and An-22', () => {
    for (const id of SOVIET_NO_CM) {
      const spec = aircraftById(id);
      expect(spec.countermeasures, `${id} should have no countermeasures`).toBeUndefined();
      expect(fitFor(spec.countermeasures, id)).toBeUndefined();
    }
    const yakTarget = targetLibrary().get('yak-38');
    expect(yakTarget).toBeDefined();
    expect(yakTarget!.countermeasures).toBeUndefined();
  });

  it('gives every countermeasure-equipped 1986 Soviet aircraft authentic Soviet cartridges and historical capacities', () => {
    for (const row of SOVIET_WITH_CM) {
      const spec = aircraftById(row.id);
      expect(spec.countermeasures, `${row.id} missing countermeasures`).toBeDefined();
      const fit = fitFor(spec.countermeasures, row.id)!;
      const flares = fit.dispensers.filter((d) => d.kind === 'flare').reduce((n, d) => n + d.count, 0);
      const chaff = fit.dispensers.filter((d) => d.kind === 'chaff').reduce((n, d) => n + d.count, 0);
      expect(flares, `${row.id} flare count`).toBe(row.flare);
      expect(chaff, `${row.id} chaff count`).toBe(row.chaff);
      for (const d of fit.dispensers) {
        expect(d.cartridge, `${row.id} should use Soviet app-50 cartridges`).toMatch(/^app-50-(flare|chaff)$/);
      }
    }
  });

  it('wires real countermeasures into campaign AI flights while keeping CM-less Soviet jets at zero in combat', () => {
    const flights = buildCampaignAirTraffic({
      phase: 3,
      turn: 4,
      hostilitiesOpen: true,
      objectivePos: { x: 260_000, y: 120_000 },
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: 460_000, y: 120_000 },
      sovietAirheadPos: { x: 340_000, y: 120_000 },
      sovietAirheadStage: 'fighter-ops',
      biarSovietFighterOps: true,
      aircraftLookup: (id) => aircraftById(id),
      countermeasureLookup: (spec) => fitFor(spec.countermeasures, spec.name),
    });

    const tsr2 = aircraftById('tsr2');
    const world = flatWorld();
    const opts = { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 240, fuelKg: 5000 };
    const sim = startAirborne(tsr2, world, { ...opts, throttle: trimThrottle(tsr2, world, opts) });
    const eng = new Engagement({
      env: EMPTY_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      seed: 42,
    });

    const spawned = new Map<string, string>();
    for (const fl of flights) {
      const t = eng.addTarget(fl.data, fl.track, fl.s0, fl.team);
      if (!spawned.has(fl.data.id)) spawned.set(fl.data.id, t.id);
    }

    // Step one tick to confirm clean simulation
    sim.step({ ...neutralInput(), throttle: 0.7, gearDown: false, assist: true });
    eng.syncPlayer(sim.state, 0);
    eng.step(SIM_DT);

    // Yak-38M, MiG-31, Ka-27PL, An-22 carry ZERO countermeasures and cannot dispense
    for (const id of SOVIET_NO_CM) {
      const tid = spawned.get(id);
      expect(tid, `expected ${id} in campaign traffic`).toBeDefined();
      expect(eng.countermeasuresLeft(tid!)).toEqual({ flare: 0, chaff: 0 });
      expect(eng.dispense(tid!, 'flare')).toBe(false);
      expect(eng.dispense(tid!, 'chaff')).toBe(false);
    }

    // Tu-16K Badger is chaff-only (can dispense chaff, cannot dispense flares)
    const badgerTid = spawned.get('tu-16k')!;
    expect(eng.countermeasuresLeft(badgerTid)).toEqual({ flare: 0, chaff: 96 });
    expect(eng.dispense(badgerTid, 'flare')).toBe(false);
    expect(eng.dispense(badgerTid, 'chaff')).toBe(true);
    expect(eng.countermeasuresLeft(badgerTid)).toEqual({ flare: 0, chaff: 95 });

    // MiG-29, Su-27S, Tu-22M3 carry active Soviet flares & chaff with AI crew programs
    for (const [id, flare, chaff] of [['mig-29', 30, 30], ['su-27s', 48, 48], ['tu-22m3', 64, 64]] as const) {
      const tid = spawned.get(id)!;
      expect(eng.countermeasuresLeft(tid)).toEqual({ flare, chaff });
      expect(eng.dispense(tid, 'flare')).toBe(true);
      expect(eng.dispense(tid, 'chaff')).toBe(true);
    }
  });
});
