import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Battlespace, Engagement, TEST_GROUND_HEAT, TEST_GROUND_RADAR, attitudeFromEuler, blankObject, chaffRcs, ejectDecoy, flareHeat, length, newSeeker,
  qRotate, stepDecoy, stepSeeker, sub, type AtmosphereField, type CombatEvent, type CountermeasureFit, type Decoy, type Racetrack, type SeekerObservation,
  type SimState, type Vec3,
} from '../src/sim';
import { countermeasureLibrary, fitFor } from '../src/data/countermeasures';
import { parseCountermeasure } from '../src/data/countermeasureLoader';
import { DataFileError } from '../src/data/dataErrors';
import { weaponLibrary } from '../src/data/weapons';
import { parseTarget } from '../src/data/targetLoader';
import { resolveLoadout } from '../src/sim/weapons';
import { loadSpec } from './helpers';

// Build CM1: flares and chaff on the TSR-2 and the Tu-95, and what they do to heat-seekers and radars.

const weapons = weaponLibrary();
const aim9 = weapons.get('aim-9l')!;
const skyflash = weapons.get('skyflash')!;
const lib = countermeasureLibrary();
const bear = parseTarget(JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8')), 'tu-95');
const spec = loadSpec();
const tsrFit = fitFor(spec.countermeasures, 'TSR-2')!;
const bearFit = fitFor(bear.countermeasures, 'Tu-95')!;
const mju7 = lib.get('mju-7')!;
const rr170 = lib.get('rr-170')!;
const north = { x: 0, y: 1, z: 0 };

describe('cartridge files and fits', () => {
  it('load: the TSR-2 carries 30 flares and 60 chaff in four ALE-40s, the Bear 64 of each in its gear fairings, with a crew', () => {
    expect([...lib.keys()].sort()).toEqual(['app-50-chaff', 'app-50-flare', 'mju-7', 'rr-170']);
    const count = (f: CountermeasureFit, k: string) => f.dispensers.filter((d) => d.kind === k).reduce((n, d) => n + d.count, 0);
    expect(count(tsrFit, 'flare')).toBe(30);
    expect(count(tsrFit, 'chaff')).toBe(60);
    expect(tsrFit.crew).toBeUndefined();
    expect(count(bearFit, 'flare')).toBe(64);
    expect(count(bearFit, 'chaff')).toBe(64);
    expect(bearFit.crew?.aspect.rear).toBe(1);
  });

  it('refuses a flare file with no flare block, and a file with an unlabelled number, in plain English', () => {
    const raw = JSON.parse(JSON.stringify(mju7));
    delete raw.flare;
    expect(() => parseCountermeasure(raw, 'X')).toThrow(DataFileError);
    const raw2 = JSON.parse(JSON.stringify(mju7));
    raw2.provenance = raw2.provenance.filter((p: { fields: string[] }) => !p.fields.includes('flare.dragPerM'));
    expect(() => parseCountermeasure(raw2, 'X')).toThrow(/flare\.dragPerM/);
  });
});

describe('flare and chaff physics', () => {
  const fit = tsrFit.dispensers;
  const jetVel = { x: 0, y: 230, z: 0 };
  const level = attitudeFromEuler(0, 0, 0);

  it('a flare falls behind the jet fast, drops, burns 4.5 s and goes; it is dimmer in thin air', () => {
    const f = ejectDecoy('flare:1', 'me', fit[0]!, { x: 0, y: 0, z: 3000 }, jetVel, (v) => qRotate(level, v));
    const jet = { x: 0, y: 0, z: 3000 };
    for (let i = 0; i < 100; i++) {
      stepDecoy(f, 0.01, { x: 0, y: 0, z: 0 });
      jet.y += 230 * 0.01;
    }
    expect(jet.y - f.pos.y).toBeGreaterThan(80); // 1 s: well behind
    expect(length(f.vel)).toBeLessThan(120);
    expect(f.pos.z).toBeLessThan(3000 - 5);
    for (let i = 0; i < 360; i++) stepDecoy(f, 0.01, { x: 0, y: 0, z: 0 });
    expect(f.done).toBe(true);
    expect(flareHeat(mju7, 0.05, 0)).toBeLessThan(flareHeat(mju7, 0.5, 0));
    expect(flareHeat(mju7, 0.5, 0)).toBeCloseTo(16, 6);
    expect(flareHeat(mju7, 4.4, 0)).toBeLessThan(3);
    expect(flareHeat(mju7, 4.6, 0)).toBe(0);
    const high = flareHeat(mju7, 1, 10668) / flareHeat(mju7, 1, 0);
    expect(high).toBeGreaterThan(0.5);
    expect(high).toBeLessThan(0.62);
  });

  it('chaff stops in the air within a second, then drifts with the wind; its echo blooms in about a second and fades after 8 s', () => {
    const c = ejectDecoy('chaff:1', 'me', fit[2]!, { x: 0, y: 0, z: 3000 }, jetVel, (v) => qRotate(level, v));
    const wind = { x: 10, y: 0, z: 0 };
    for (let i = 0; i < 100; i++) stepDecoy(c, 0.01, wind);
    expect(Math.abs(c.vel.x - 10)).toBeLessThan(0.5);
    expect(Math.abs(c.vel.y)).toBeLessThan(2);
    expect(chaffRcs(rr170, 'x', 1)).toBeGreaterThan(0.95 * 50);
    expect(chaffRcs(rr170, 'x', 0.1)).toBeLessThan(20);
    expect(chaffRcs(rr170, 'x', 20)).toBeLessThan(0.7 * 50);
    expect(chaffRcs(rr170, 'vhf', 1)).toBeLessThan(3);
  });
});

describe('what a seeker does with a decoy in its patch', () => {
  const DT = 0.02;
  const obs = (id: string, snr: number, dir: Vec3, decoy = false): SeekerObservation => ({ id, decoy, dir, rangeM: 3000, snr, blocked: null });
  const off = (deg: number) => ({ x: Math.sin((deg * Math.PI) / 180), y: Math.cos((deg * Math.PI) / 180), z: 0 });

  it('steers for the bright-weighted middle; a brighter flare drifting away drags it off and the target drops out of the patch', () => {
    const s = newSeeker(north, 'T');
    for (let i = 0; i < 20; i++) stepSeeker(aim9.seeker!, s, [obs('T', 5, north)], north, DT, { caged: true });
    expect(s.mode).toBe('tracking');
    // A flare four times as bright (after the AIM-9L's rejection of 1.5) appears just beside the target and drifts away at 1 degree a second.
    let mode = '';
    for (let i = 0; i < 150; i++) {
      stepSeeker(aim9.seeker!, s, [obs('T', 5, north), obs('flare:1', 30, off(0.2 + i * DT), true)], north, DT);
      if (i === 0) {
        // Its aim is now between the two, much nearer the flare.
        const ang = Math.atan2(s.aim.x, s.aim.y) * (180 / Math.PI);
        expect(ang).toBeGreaterThan(0.1);
        expect(ang).toBeLessThan(0.2);
      }
      mode = s.mode;
    }
    expect(mode).toBe('decoyed');
    expect(s.trackedId).toBe('flare:1');
    expect(s.reason).toBe('flare');
    // The target is now outside the patch: even when the flare burns out, the seeker does not find it again.
    for (let i = 0; i < 60; i++) stepSeeker(aim9.seeker!, s, [obs('T', 5, north)], north, DT);
    expect(['memory', 'lost']).toContain(s.mode);
  });

  it('a flare fainter than the target only nudges it, then drops out of the patch, and the lock holds', () => {
    const s = newSeeker(north, 'T');
    for (let i = 0; i < 20; i++) stepSeeker(aim9.seeker!, s, [obs('T', 20, north)], north, DT, { caged: true });
    for (let i = 0; i < 150; i++) {
      stepSeeker(aim9.seeker!, s, [obs('T', 20, north), obs('flare:1', 15, off(0.2 + i * DT), true)], north, DT);
      expect(s.mode).toBe('tracking');
    }
    expect(Math.atan2(s.pointing.x, s.pointing.y) * (180 / Math.PI)).toBeLessThan(0.1);
  });
});

/** A battlespace with the TSR-2 flying north and a fixed seeker or radar watching it. */
function watchTsr2(o: { kind: 'heat' | 'radar'; seekerAt: Vec3; jetVel: Vec3; power: number; reheat: number; useSpec?: typeof TEST_GROUND_HEAT }) {
  const b = new Battlespace({ los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, 5);
  const jet = b.add({ ...blankObject('me', spec.signatures!, { x: 0, y: 0, z: 3000 }), vel: o.jetVel, q: attitudeFromEuler(Math.atan2(o.jetVel.x, o.jetVel.y), 0, 0), engine: { power: o.power, reheat: o.reheat }, mach: 0.7, name: 'TSR-2', team: 'blue', kind: 'aircraft' });
  const toJet = sub(jet.pos, o.seekerAt);
  const n = length(toJet);
  const u = b.addSensor({
    id: 'eye', kind: o.kind, spec: o.useSpec ?? (o.kind === 'heat' ? aim9.seeker! : TEST_GROUND_RADAR), hostId: null, fixedPos: o.seekerAt,
    fixedBoresight: { x: toJet.x / n, y: toJet.y / n, z: toJet.z / n }, targetId: 'me', everyTicks: 1, caged: o.kind === 'heat', recage: false,
  });
  const step = (dt: number) => {
    jet.pos = { x: jet.pos.x + jet.vel.x * dt, y: jet.pos.y + jet.vel.y * dt, z: jet.pos.z };
    const d = sub(jet.pos, o.seekerAt);
    const m = length(d);
    u.fixedBoresight = { x: d.x / m, y: d.y / m, z: d.z / m };
    b.step(dt);
  };
  const drop = (k: number, i: number) => b.addDecoy(ejectDecoy(`${tsrFit.dispensers[k]!.kind}:${i}`, 'me', tsrFit.dispensers[k]!, jet.pos, jet.vel, (v) => qRotate(jet.q, v)));
  return { b, jet, u, step, drop };
}

describe("the TSR-2's flares against a heat-seeker behind it", () => {
  it('at full dry power one flare pulls an AIM-9L seeker 3 km behind off the jet; in full reheat the engines outshine the flare and the lock holds', () => {
    const result = (power: number, reheat: number) => {
      const w = watchTsr2({ kind: 'heat', seekerAt: { x: 0, y: -3000, z: 3000 }, jetVel: { x: 0, y: 230, z: 0 }, power, reheat });
      for (let i = 0; i < 100; i++) w.step(0.01);
      expect(w.u.state.mode).toBe('tracking');
      w.drop(0, 1);
      let decoyed = false;
      for (let i = 0; i < 300; i++) {
        w.step(0.01);
        if (w.u.state.mode === 'decoyed') decoyed = true;
      }
      return { decoyed, mode: w.u.state.mode };
    };
    expect(result(1, 0).decoyed).toBe(true);
    const hot = result(1, 1);
    expect(hot.decoyed).toBe(false);
    expect(hot.mode).toBe('tracking');
  });

  it('the sensor check ground heat-seeker (no flare rejection, rear-aspect) is pulled off by a flare at dry power', () => {
    const w = watchTsr2({ kind: 'heat', seekerAt: { x: 0, y: -2500, z: 2000 }, jetVel: { x: 0, y: 230, z: 0 }, power: 1, reheat: 0, useSpec: TEST_GROUND_HEAT });
    for (let i = 0; i < 100; i++) w.step(0.01);
    expect(w.u.state.mode).toBe('tracking');
    w.drop(1, 1);
    let decoyed = false;
    for (let i = 0; i < 300; i++) {
      w.step(0.01);
      if (w.u.state.mode === 'decoyed') decoyed = true;
    }
    expect(decoyed).toBe(true);
  });
});

describe('chaff against Doppler radars', () => {
  it('flying straight at the radar, chaff is sorted out by its Doppler shift and the radar stays on the jet', () => {
    const w = watchTsr2({ kind: 'radar', seekerAt: { x: 0, y: 30000, z: 10 }, jetVel: { x: 0, y: 230, z: 0 }, power: 1, reheat: 0 });
    for (let i = 0; i < 200; i++) w.step(0.01);
    expect(w.u.state.mode).toBe('tracking');
    for (let k = 0; k < 4; k++) w.drop(2 + (k % 2), k);
    const blocked: string[] = [];
    for (let i = 0; i < 300; i++) {
      w.step(0.01);
      for (const o of w.b.look(w.u)) if (o.id.startsWith('chaff') && o.blocked) blocked.push(o.blocked);
      expect(w.u.state.mode).toBe('tracking');
    }
    expect(blocked).toContain('doppler');
  });

  it('flying across the beam (nose-on is 12 m2, but side-on the jet shows 60-80 m2), several chaff cartridges pull the radar off and then it cannot see the jet', () => {
    // The radar is to the east, 20 km away, looking up at the jet (well above its ground-echo angle); the jet flies north, square to it.
    const w = watchTsr2({ kind: 'radar', seekerAt: { x: 20000, y: 0, z: 10 }, jetVel: { x: 0, y: 230, z: 0 }, power: 1, reheat: 0 });
    for (let i = 0; i < 200; i++) w.step(0.01);
    expect(w.u.state.mode).toBe('tracking');
    for (let k = 0; k < 6; k++) w.drop(2 + (k % 2), k);
    let decoyed = false;
    let jetGated = false;
    for (let i = 0; i < 400; i++) {
      w.step(0.01);
      if (w.u.state.mode === 'decoyed') {
        decoyed = true;
        if (w.u.last?.obs.blocked === 'range gate' || w.u.last?.obs.blocked === 'doppler') jetGated = true;
      }
    }
    expect(decoyed).toBe(true);
    expect(w.u.state.reason).toBe('chaff');
    expect(jetGated).toBe(true);
  });

  it("Sky Flash's seeker (Doppler gate 15 m/s) ignores chaff behind a target coming at it, but not beside one crossing its view", () => {
    const sf = skyflash.seeker!;
    const make = (jetVel: Vec3, at: Vec3) => {
      const w = watchTsr2({ kind: 'radar', seekerAt: at, jetVel, power: 1, reheat: 0 });
      w.u.spec = sf;
      return w;
    };
    const run = (jetVel: Vec3, at: Vec3) => {
      const w = make(jetVel, at);
      w.u.state = newSeeker(w.u.fixedBoresight!, 'me');
      for (let i = 0; i < 100; i++) w.step(0.01);
      expect(w.u.state.mode).toBe('tracking');
      for (let k = 0; k < 6; k++) w.drop(2 + (k % 2), k);
      let decoyed = false;
      for (let i = 0; i < 300; i++) {
        w.step(0.01);
        if (w.u.state.mode === 'decoyed') decoyed = true;
      }
      return decoyed;
    };
    // The seeker is below the jet, looking up (level, everything falling below the line would be in the ground echo).
    expect(run({ x: 0, y: -230, z: 0 }, { x: 0, y: -15000, z: 1500 })).toBe(false); // head-on, closing at 230 m/s
    expect(run({ x: 0, y: 230, z: 0 }, { x: 15000, y: 0, z: 1500 })).toBe(true); // crossing
  });
});

// ---- Whole Sidewinder shots at the Bear, with and without its crew's flares ----

interface Stub { state: SimState; step(dt: number): void }
function stubPlayer(pos: Vec3, headingRad: number, speed: number): Stub {
  const vel = { x: Math.sin(headingRad) * speed, y: Math.cos(headingRad) * speed, z: 0 };
  const state = {
    pos: { ...pos }, vel, q: attitudeFromEuler(headingRad, 0, 0), data: { mach: speed / 320, heading: headingRad, weightOnWheels: false },
    engines: [{ n: 0.95, reheat: 0 }, { n: 0.95, reheat: 0 }], gearPos: 0,
  } as unknown as SimState;
  return { state, step: (dt) => { state.pos = { x: state.pos.x + vel.x * dt, y: state.pos.y + vel.y * dt, z: state.pos.z }; } };
}

const tipStores = resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'tip-l', weapon: 'aim-9l' }, { station: 'tip-r', weapon: 'aim-9l' }] }, spec.stations!, weapons);

function shot(o: { seed: number; withCm: boolean; headOn?: boolean; fireAtM: number; air?: AtmosphereField | null; playerFit?: CountermeasureFit }) {
  const z = 3000;
  const player = stubPlayer({ x: 0, y: o.headOn ? -16000 : -8000, z }, 0, 250);
  const eng = new Engagement({
    env: { los: null, air: o.air ?? null, sunDir: { x: 0, y: 0, z: 1 } }, player: player.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 0,
    stores: tipStores, groundAt: () => 0, seed: o.seed, playerCountermeasures: o.playerFit, perfectShots: true,
  });
  const track: Racetrack = { px: 0, py: 0, headingRad: o.headOn ? Math.PI : 0, legM: 200000, turnRadiusM: 8000, z, right: true };
  const t = eng.addTarget({
    id: bear.id, name: bear.name, signatures: bear.signatures, power: bear.power, speedKias: bear.speedKias, cruiseMs: bear.cruiseMs, damage: bear.damage,
    enginesM: bear.enginesM, countermeasures: o.withCm ? bearFit : undefined,
  }, track, track.legM / 2);
  eng.selectNext();
  eng.designateNext(true);
  const events: CombatEvent[] = [];
  let fired = false;
  for (let i = 0; i < 9000; i++) {
    player.step(0.01);
    eng.syncPlayer(player.state, 0);
    eng.step(0.01);
    if (!fired && eng.rail?.state.mode === 'tracking' && eng.b.range('me', t.id) < o.fireAtM) {
      expect(eng.fire().ok).toBe(true);
      fired = true;
    }
    events.push(...eng.events.splice(0));
    if (fired && eng.missiles.length === 0 && events.some((e) => e.kind === 'burst' || e.kind === 'miss')) break;
  }
  return { eng, events, fired, hit: events.some((e) => e.kind === 'burst'), saw: events.some((e) => e.kind === 'crewSaw'), flares: events.filter((e) => e.kind === 'dispense' && e.decoy === 'flare').length };
}

describe('Sidewinder shots at a Bear whose crew drops flares', () => {
  it('from behind at 3 km: without flares nearly every shot hits; with them the crew usually sees the missile and most shots go for a flare and miss', () => {
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const without = seeds.map((seed) => shot({ seed, withCm: false, fireAtM: 3000 }));
    const withCm = seeds.map((seed) => shot({ seed, withCm: true, fireAtM: 3000 }));
    expect(without.every((r) => r.fired)).toBe(true);
    expect(without.filter((r) => r.hit).length).toBeGreaterThanOrEqual(9);
    expect(withCm.filter((r) => r.saw).length).toBeGreaterThanOrEqual(7);
    expect(withCm.filter((r) => r.hit).length).toBeLessThanOrEqual(4);
    // A missile that went for a flare says so when it misses.
    const fooled = withCm.flatMap((r) => r.events).filter((e) => e.kind === 'miss' && e.fooledBy === 'flare');
    expect(fooled.length).toBeGreaterThanOrEqual(4);
    expect(withCm[0]!.eng.countermeasuresLeft(withCm[0]!.eng.targets[0]!.id).flare).toBeLessThan(64);
  }, 60000);

  it('the closer the shot, the less time the crew has: from 700 m far more shots hit than from 3 km', () => {
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const near = seeds.map((seed) => shot({ seed, withCm: true, fireAtM: 700 })).filter((x) => x.hit).length;
    const far = seeds.map((seed) => shot({ seed, withCm: true, fireAtM: 3000 })).filter((x) => x.hit).length;
    expect(near).toBeGreaterThanOrEqual(3);
    expect(near).toBeGreaterThanOrEqual(far + 2);
  }, 60000);

  it('head-on the crew rarely sees the missile coming', () => {
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const r = seeds.map((seed) => shot({ seed, withCm: true, headOn: true, fireAtM: 7000 }));
    expect(r.every((x) => x.fired)).toBe(true);
    expect(r.filter((x) => x.saw).length).toBeLessThanOrEqual(3);
  }, 60000);

  it('in thick mist the crew sees the smoke trail too late (mist dims light far more than heat): from 2 km most shots miss in clear air and hit in mist', () => {
    // Mist so thick that the crew (needing 30 % of the light) can only see a trail within about 1.1 km, while 70 % of the seeker's heat
    // still gets through from 2 km.
    const air = { cloudBands: () => [], cloudExtinctionAt: () => 0, rainMmH: () => 0, rainTopM: () => 0, hazeDensity: () => 1e-3 } as AtmosphereField;
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    const clear = seeds.map((seed) => shot({ seed, withCm: true, fireAtM: 2000 }));
    const misty = seeds.map((seed) => shot({ seed, withCm: true, fireAtM: 2000, air }));
    expect(misty.every((r) => r.fired)).toBe(true);
    expect(clear.filter((r) => r.hit).length).toBeLessThanOrEqual(3);
    expect(misty.filter((r) => r.hit).length).toBeGreaterThanOrEqual(5);
  }, 60000);
});

describe('the player drops flares and chaff', () => {
  it('X and C throw out one cartridge each, taking turns left and right, and count down; out is out', () => {
    const player = stubPlayer({ x: 0, y: 0, z: 3000 }, 0, 230);
    const eng = new Engagement({ env: { los: null, air: null, sunDir: north }, player: player.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0, playerCountermeasures: tsrFit });
    expect(eng.countermeasuresLeft()).toEqual({ flare: 30, chaff: 60 });
    expect(eng.drop('flare').ok).toBe(true);
    expect(eng.drop('flare').ok).toBe(true);
    const flares = eng.b.decoys.filter((d) => d.kind === 'flare');
    expect(flares.length).toBe(2);
    expect(Math.sign(flares[0]!.pos.x)).toBe(-Math.sign(flares[1]!.pos.x)); // one from each side
    expect(eng.countermeasuresLeft().flare).toBe(28);
    for (let i = 0; i < 28; i++) eng.drop('flare');
    expect(eng.drop('flare')).toEqual({ ok: false, message: 'Out of flares' });
    expect(eng.drop('chaff').ok).toBe(true);
    const none = new Engagement({ env: { los: null, air: null, sunDir: north }, player: player.state, playerSignatures: null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0 });
    expect(none.drop('flare').message).toMatch(/No flare dispensers/);
    // Decoys move on with the engagement and are gone when they burn out.
    for (let i = 0; i < 500; i++) eng.step(0.01);
    expect(eng.b.decoys.filter((d: Decoy) => d.kind === 'flare').length).toBe(0);
    expect(eng.b.decoys.filter((d: Decoy) => d.kind === 'chaff').length).toBe(1);
  });
});
