import { describe, expect, it } from 'vitest';
import {
  AircraftSystems, CruiseAutopilot, DEG, Rng, Strike, applyDirectHit, attitudeFromEuler, computeAirframeFx, flatRunwayWorld, flatWorld, neutralInput, newDamageState,
  pickLoadout, resolveLoadout, startAirborne, trimThrottle, type CarriedStore, type ControlInput, type DamageState, type GroundTarget, type StrikeEvent, type StrikePlayer,
} from '../src/sim';
import { classifyFlashKind } from '../src/ui/hud';
import { Mfd, MovingMap } from '../src/render/cockpit/mfd';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { HomeSteering } from '../src/cockpit/homeSteer';
import { approachPosition, glideHeight, runwayApproaches } from '../src/cockpit/hits';
import { KT, loadSpec, runway } from './helpers';

// The systems behind the GR.4's switches: what battle damage does to them, the autopilot's holds, the way home, toss bombing and the rest.

const spec = loadSpec();
const parts = spec.damage!.parts;
const field = flatRunwayWorld(runway, 0);

function flying(over: Partial<{ x: number; y: number; altitudeMslM: number; headingRad: number; speedMs: number }> = {}) {
  const o = { x: 0, y: 0, altitudeMslM: 1500, headingRad: 0, speedMs: 200, fuelKg: 8000, ...over };
  const throttle = trimThrottle(spec, field, o);
  return { sim: startAirborne(spec, field, { ...o, throttle }), throttle };
}

/** An aircraft in level flight whose parts can be shot at, with the systems stepped beside it. */
function damaged() {
  const { sim, throttle } = flying();
  const st: DamageState = newDamageState(spec.damage!);
  const sys = new AircraftSystems(() => 'NAV');
  const said: string[] = [];
  const run = (seconds: number, input: Partial<ControlInput> = {}) => {
    const ap = new CruiseAutopilot();
    ap.toggleCruise(sim.state);
    for (let i = 0; i < seconds / 0.01; i++) {
      sim.fx = computeAirframeFx(spec.damage!, st, 2);
      sys.step(0.01, { sim, spec: spec.damage!, damage: st, fx: sim.fx });
      sim.step(ap.step(sim.state, { ...neutralInput(), throttle, gearDown: false, ...input }));
      said.push(...sys.drainCallouts().map((c) => c.text));
    }
  };
  const wreck = (id: string) => applyDirectHit(spec.damage!, st, id, 1e5, new Rng(1));
  return { sim, st, sys, said, run, wreck };
}

describe('battle damage on the systems', () => {
  it('jams the gear when hydraulics fail; the emergency handle still lowers it, for good', () => {
    const { sim, sys, run, wreck } = damaged();
    for (const p of parts) if (p.kind === 'hydraulic') wreck(p.id);
    run(1);
    expect(sys.gearJammed).toBe(true);
    run(12, { gearDown: true });
    expect(sim.state.gearPos).toBe(0);
    sys.pullEmergencyGear();
    run(20, { gearDown: false });
    expect(sim.state.gearPos).toBeCloseTo(1, 6);
  });
});

describe('the way home', () => {
  const ends = runwayApproaches(runway, 'BIKF');
  const ident = { x: 0, y: 0, ident: 'BIKF' };
  it('brings the aircraft from 60 km out to short final on its own', () => {
    const { sim, throttle } = flying({ x: 60_000, y: 10_000, altitudeMslM: 2500, headingRad: 200 * DEG, speedMs: 160 });
    const home = new HomeSteering();
    const ap = new CruiseAutopilot();
    home.set('home');
    ap.toggleCruise(sim.state, 0, 'BIKF'); ap.toggleSpeed(sim.state);
    ap.holdCasMs = 200 * KT;
    let last = home.update(sim.state.pos, 0, false, ident, ends);
    for (let i = 0; i < 1500 / 0.01 && ap.followingWaypoint; i++) {
      if (i % 5 === 0) last = home.update(sim.state.pos, 0, false, ident, ends);
      sim.step(ap.step(sim.state, { ...neutralInput(), throttle, gearDown: false, flapSetting: 1 }, { waypointHeadingRad: last!.heading, approachGammaRad: last!.gamma, landing: last!.mode === 'runway' }, 0.01));
    }
    expect(sim.state.crashed).toBeNull();
    expect(last!.mode).toBe('runway');
    const { along, lateral } = approachPosition(last!.runway!, sim.state.pos);
    expect(sim.state.data.altitudeAgl).toBeLessThan(62);
    expect(Math.abs(lateral)).toBeLessThan(40);
    expect(along).toBeGreaterThan(100);
    expect(Math.abs(sim.state.pos.z - glideHeight(last!.runway!, along))).toBeLessThan(15);
    expect(ap.takeNotice()).toBe('Your landing: autopilot OFF');
  });
});

describe('toss bombing and pylon jettison', () => {
  const weapons = weaponLibrary();
  const setup = () => {
    const stores: CarriedStore[] = [...resolveLoadout(pickLoadout(spec, 'strike-full')!, spec.stations!, weapons)];
    const events: StrikeEvent[] = [];
    const world = flatWorld(0);
    const strike = new Strike({ stores: () => stores, removeStore: (c) => { stores.splice(stores.indexOf(c), 1); }, emit: (e) => events.push(e), groundAt: world.groundHeight, windAt: () => ({ x: 0, y: 0, z: 0 }), rng: new Rng(5) });
    strike.autoSelect();
    const player: StrikePlayer = { pos: { x: 0, y: 0, z: 100 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false };
    const type = groundContent().types.find((t) => t.kind !== 'ship')!;
    const tgt = { uid: 't1', type, pos: { x: 0, y: 14_000, z: 0 }, heading: 0, hp: 1e9, destroyed: false } as unknown as GroundTarget;
    strike.ground.push(tgt);
    strike.designatedUid = 't1';
    return { strike, stores, events, player, tgt };
  };

  it.each([true, false])('lets the bombs go by itself so that they land on the target (pull-up %s)', (pull) => {
    const { strike, events, player, tgt } = setup();
    expect(strike.toggleToss().ok).toBe(true);
    let climb = 0;
    let releasedAt = NaN;
    let cued = false;
    const bursts: number[] = [];
    for (let t = 0; t < 140 && bursts.length === 0; t += 0.01) {
      if (strike.toss?.phase === 'pull') cued = true;
      if (pull && cued && climb < 45 * DEG && Number.isNaN(releasedAt)) climb += ((9.81 * 3) / 250) * 0.01;
      player.vel = { x: 0, y: 250 * Math.cos(climb), z: 250 * Math.sin(climb) };
      player.q = attitudeFromEuler(0, climb, 0);
      player.pos.y += player.vel.y * 0.01;
      player.pos.z += player.vel.z * 0.01;
      strike.step(0.01, player);
      for (const e of events.splice(0)) {
        if (e.kind === 'bombRelease') releasedAt = tgt.pos.y - player.pos.y;
        if (e.kind === 'bombBurst') bursts.push((e as { pos: { y: number } }).pos.y);
      }
    }
    expect(cued).toBe(true);
    expect(bursts).toHaveLength(1);
    expect(Math.abs(bursts[0]! - tgt.pos.y)).toBeLessThan(80);
    if (pull) { expect(releasedAt).toBeGreaterThan(4500); expect(climb / DEG).toBeGreaterThan(24); expect(climb / DEG).toBeLessThan(44); } else expect(releasedAt).toBeLessThan(1500);
    expect(strike.tossOn).toBe(false); // one attack per switch-on
  });
});

describe('HUD message lanes and MFD SMS/MAP OSBs', () => {
  it('routes action chips separately from BDA, damage, weather, and prompt cards', () => {
    expect(classifyFlashKind('CHASE VIEW')).toBe('action');
    expect(classifyFlashKind('Flares 28 (X) · Chaff 59 (C)')).toBe('action');
    expect(classifyFlashKind('Direct hit on the Krivak-II: Radar destroyed')).toBe('bda');
    expect(classifyFlashKind('SAM! SA-10, 12 NM — drop low, chaff (C) & ECM (Z)!')).toBe('damage');
    expect(classifyFlashKind('HAIL: slow down and turn away')).toBe('weather');
    expect(classifyFlashKind('CALL FOR HELP: Höfn, 18 km. Press W to steer there')).toBe('prompt');
  });

  it('switches to SMS on OSB 8 and maps SMS/MAP OSB commands accurately', () => {
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement: () => ({
        width: 128,
        height: 128,
        getContext: () => ({}),
      }),
    };
    try {
      const mfd = new Mfd('Center display', true, 'MAP', new MovingMap(), 256);
      expect(mfd.osbLabel(1)).toBe('RDR');
      expect(mfd.osbLabel(2)).toBe('SAM');
      expect(mfd.press(1)).toContain('OFF');
      expect(mfd.press(2)).toContain('OFF');
      expect(mfd.osbLabel(8)).toBe('SMS');
      expect(mfd.press(8)).toBe('Center display: SMS');
      expect(mfd.page).toBe('SMS');
      expect(mfd.press(0)).toBe('do:bayDoors');
      expect(mfd.press(1)).toBe('do:fuzeToggle');
      expect(mfd.press(2)).toBe('do:rippleNext');
      expect(mfd.press(3)).toBe('do:jettisonPylon');
    } finally {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});
