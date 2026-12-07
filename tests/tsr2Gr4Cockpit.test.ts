import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement,
  TerrainFollower,
  bomberStatus,
  extinguishFires,
  flatWorld,
  newDamageState,
  resolveLoadout,
  startAirborne,
  storesEffect,
} from '../src/sim';

describe('1986 BAC TSR.2 GR.4 Cockpit Avionics, Master Modes, MER Stores & Fire Extinguisher', () => {
  const tsr2 = aircraftById('tsr2');
  const weapons = weaponLibrary();

  function makeEng(loadoutId: string) {
    const preset = tsr2.loadouts!.find((l) => l.id === loadoutId)!;
    const carried = resolveLoadout(preset, tsr2.stations!, weapons);
    const fx = storesEffect(carried, 0);
    const world = flatWorld(0);
    const sim = startAirborne(tsr2, world, {
      x: 0, y: 0, altitudeMslM: 600, headingRad: 0, speedMs: 240, fuelKg: 9000, stores: fx,
    });
    const eng = new Engagement({
      env: { air: null, sunDir: { x: 0, y: 1, z: 0.4 }, los: null },
      stores: carried,
      groundAt: () => 0,
      player: sim.state,
      playerAircraftId: 'tsr2',
      playerSignatures: tsr2.signatures!,
      playerStoresRcsM2: fx.rcsM2,
      playerDamage: tsr2.damage,
      playerEngineCount: 2,
      playerFuelCapacityKg: 13700,
    });
    return { sim, eng, tfr: new TerrainFollower() };
  }

  it('synchronizes 3-way Master Mode (NAV / A-A / A-G) with trigger routing and Blue Vixen radar mode', () => {
    const { eng, tfr } = makeEng('mer-tankbuster');
    expect(eng.masterMode).toBe('ag');
    expect(eng.trigger).toBe('ground');

    eng.setMasterMode('aa');
    expect(eng.masterMode).toBe('aa');
    expect(eng.trigger).toBe('air');
    expect(['AA', 'TWS', 'STT']).toContain(eng.radar.mode);
    expect(bomberStatus(tfr, eng).masterMode).toBe('aa');

    eng.setMasterMode('nav');
    expect(eng.masterMode).toBe('nav');
    expect(bomberStatus(tfr, eng).masterMode).toBe('nav');

    eng.cycleMasterMode();
    expect(eng.masterMode).toBe('aa');
    eng.cycleMasterMode();
    expect(eng.masterMode).toBe('ag');
    expect(eng.trigger).toBe('ground');
    expect(['SEA', 'GMTI']).toContain(eng.radar.mode);
  });

  it('exposes grouped weapon summary and per-pylon F-111 MER counts (24× Mavericks) for the Right CRT Stores Strip', () => {
    const { eng, tfr } = makeEng('mer-tankbuster');
    const st = bomberStatus(tfr, eng);
    const mav = st.storesSummary.find((s) => s.id === 'agm-65d');
    expect(mav).toBeDefined();
    expect(mav!.shortTag).toBe('MAV-D');
    expect(mav!.count).toBe(24);
    expect(mav!.selected).toBe(true);

    expect(st.merPylons).toHaveLength(4);
    expect(st.merPylons.map((p) => `${p.label}:${p.count}/${p.maxCount}`)).toEqual([
      'L-OUT:6/6', 'L-IN:6/6', 'R-IN:6/6', 'R-OUT:6/6',
    ]);
  });

  it('extinguishes active engine fires with finite Halon fire-extinguisher bottles', () => {
    const dmg = newDamageState(tsr2.damage!);
    expect(dmg.extinguisherCharges).toBe(2);

    // No fire -> does not waste a bottle
    const idle = extinguishFires(dmg);
    expect(idle.ok).toBe(false);
    expect(idle.chargesLeft).toBe(2);

    // Ignite left engine -> Halon bottle 1 puts it out
    const engPart = Object.keys(dmg.parts).find((k) => k.includes('engine'))!;
    dmg.parts[engPart]!.burning = true;
    const first = extinguishFires(dmg);
    expect(first.ok).toBe(true);
    expect(dmg.parts[engPart]!.burning).toBe(false);
    expect(first.chargesLeft).toBe(1);

    // Second fire -> bottle 2 puts it out; third fire -> bottles depleted
    dmg.parts[engPart]!.burning = true;
    expect(extinguishFires(dmg).chargesLeft).toBe(0);
    dmg.parts[engPart]!.burning = true;
    const empty = extinguishFires(dmg);
    expect(empty.ok).toBe(false);
    expect(dmg.parts[engPart]!.burning).toBe(true);
  });

  it('cues AI WSO onto the closest hostile ground target near HUD boresight', () => {
    const { eng } = makeEng('mer-tankbuster');
    eng.strike.ground.push(
      {
        uid: 'far-sam',
        type: { id: 'sa-11', name: 'SA-11 Buk', kind: 'sam', faction: 'soviet', sizeM: [9, 3.5, 3.8], killKpa: 60, fragHitsToKill: 3, presentedM2: 18, hard: false, burns: true, scoring: false },
        pos: { x: 25_000, y: 12_000, z: 0 },
        headingRad: 0,
        damage: 0,
        destroyed: false,
        burning: false,
      },
      {
        uid: 'nose-tank',
        type: { id: 't-80', name: 'T-80B Column', kind: 'armour', faction: 'soviet', sizeM: [7, 3.6, 2.2], killKpa: 120, fragHitsToKill: null, presentedM2: 14, hard: true, burns: true, scoring: false },
        pos: { x: 400, y: 11_000, z: 0 }, // dead ahead along heading 0 (+y North)
        headingRad: 0,
        damage: 0,
        destroyed: false,
        burning: false,
      },
    );
    const res = eng.cueWsoNearBoresight();
    expect(res.ok).toBe(true);
    expect(res.targetName).toBe('T-80B Column');
    expect(eng.strike.designatedUid).toBe('nose-tank');
    expect(eng.wso.status.targetUid).toBe('nose-tank');
    expect(eng.wso.status.targetName).toBe('T-80B Column');
    const callouts = eng.wso.drainCallouts();
    expect(callouts.length).toBe(1);
    expect(callouts[0]!.text).toContain('T-80B Column');
  });
});
