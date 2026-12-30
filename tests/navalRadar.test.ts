import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import {
  NAVAL_RADAR_SPECS,
  attitudeFromEuler, evaluateShipRadar, horizonDistanceM,
  type AtmosphereField, type BattleEnvironment, type GroundTarget, type SensedObject,
} from '../src/sim';

function makeShip(typeId: string, uid: string, x: number, y: number): GroundTarget {
  const type = groundContent().types.find((t) => t.id === typeId);
  if (!type) throw new Error(`Missing ship type ${typeId}`);
  return { uid, type, pos: { x, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
}

function makeTargetObj(opts: {
  x: number; y: number; z: number;
  vx?: number; vy?: number; vz?: number;
  headingRad?: number;
  ecmDb?: number;
  storesRcsM2?: number;
}): SensedObject {
  const tsr2 = aircraftById('tsr2');
  return {
    id: 'me',
    pos: { x: opts.x, y: opts.y, z: opts.z },
    vel: { x: opts.vx ?? 290, y: opts.vy ?? 0, z: opts.vz ?? 0 },
    q: attitudeFromEuler(opts.headingRad ?? Math.PI / 2, 0, 0),
    signatures: tsr2.signatures ?? null,
    engine: { power: 0.9, reheat: 0 },
    mach: 0.9,
    gearDown: 0,
    bayOpen: 0,
    storesRcsM2: opts.storesRcsM2 ?? 0,
    ecmDb: opts.ecmDb ?? 0,
    seed: 1,
  };
}

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('Soviet Shipborne Air-Search Radar & Carrier CAP GCI Vectoring', () => {
  it('hides 200 ft TFR sea-skimming TSR-2 below the 4/3-Earth radar horizon at standoff range (45 NM)', () => {
    const kiev = makeShip('ship-kiev', 'kiev-1', 200_000, 0);
    const kirov = makeShip('ship-kirov', 'kirov-1', 200_000, 0);
    const kievMast = NAVAL_RADAR_SPECS['ship-kiev']!.mastHeightM;
    const horizonM = horizonDistanceM(kievMast, 61);
    // 40 m mast + 61 m (200 ft) target => ~58.3 km (~31.5 NM) radar horizon
    expect(horizonM).toBeGreaterThan(55_000);
    expect(horizonM).toBeLessThan(62_000);

    // At 45 NM (83.3 km) — comfortably inside Sea Eagle's 60 NM standoff envelope — completely below horizon!
    const lowStandoff = makeTargetObj({ x: 200_000 - 83_300, y: 0, z: 61, vx: 320 });
    const obsKiev = evaluateShipRadar(kiev, lowStandoff, FLAT_ENV, () => 0)!;
    const obsKirov = evaluateShipRadar(kirov, lowStandoff, FLAT_ENV, () => 0)!;
    expect(obsKiev.detected).toBe(false);
    expect(obsKiev.blockedBy).toBe('horizon');
    expect(obsKirov.detected).toBe(false);
    expect(obsKirov.blockedBy).toBe('horizon');
  });

  it('enforces overhead cone of silence and band-specific rain attenuation (VHF vs X-band)', () => {
    const kiev = makeShip('ship-kiev', 'kiev-1', 0, 0);
    const overhead = makeTargetObj({ x: 3_000, y: 0, z: 10_000 });
    expect(evaluateShipRadar(kiev, overhead, FLAT_ENV, () => 0)!.blockedBy).toBe('elevation');

    const stormAir: AtmosphereField = {
      cloudBands: () => [],
      cloudExtinctionAt: () => 0,
      rainMmH: () => 60,
      rainTopM: () => 12_000,
      hazeDensity: () => 0,
    };
    const stormEnv: BattleEnvironment = { ...FLAT_ENV, air: stormAir };
    const spoon = makeShip('ewr-spoon-rest', 'ewr-1', 0, 0);
    const flap = makeShip('sa-10-radar', 'fl-1', 0, 0);
    const highTgt = makeTargetObj({ x: 100_000, y: 0, z: 10_000, vx: -280 });
    expect(evaluateShipRadar(spoon, highTgt, stormEnv, () => 0)!.snr).toBeCloseTo(evaluateShipRadar(spoon, highTgt, FLAT_ENV, () => 0)!.snr, 4);
    expect(evaluateShipRadar(flap, highTgt, stormEnv, () => 0)!.snr).toBeLessThan(evaluateShipRadar(flap, highTgt, FLAT_ENV, () => 0)!.snr * 0.1);
  });
});
