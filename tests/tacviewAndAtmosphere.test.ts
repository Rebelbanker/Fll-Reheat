import { describe, expect, it } from 'vitest';
import { TacviewRecorder, sampleTapeAt } from '../src/mission/tacviewTape';
import { buildKeflavikBase } from '../src/render/keflavikBase';
import { approachStrobeMaterial, updateApproachStrobes } from '../src/render/runwayLights';
import { StrikeView } from '../src/render/strikeView';
import { Strike, type GroundTarget, type GroundTargetType, type NavalProjectile, type RunwaySpec, type World } from '../src/sim';
import { Rng } from '../src/sim/battle/rng';

describe('TacviewRecorder & sampleTapeAt', () => {
  it('records 1 Hz samples, interpolates positions & shortest-angle heading across 0/2π, and filters active flashes', () => {
    const rec = new TacviewRecorder('Anti-Ship Strike', 'BAC TSR-2', [
      { uid: 'kirov-1', kind: 'ship', name: 'Kirov CGN', x: 60_000, y: 20_000, samRangeM: 45_000 },
    ]);

    rec.sample({
      t: 0,
      force: true,
      player: { x: 0, y: 0, z: 300, hdgRad: 350 * (Math.PI / 180), speedKt: 480, alive: true },
      wingman: { x: -200, y: -150, z: 310, hdgRad: 0, speedKt: 480, alive: true },
      air: [{ id: 'mig-1', team: 'red', name: 'MiG-29', x: 50_000, y: 15_000, z: 4000, hdgRad: Math.PI, down: false }],
      missiles: [{ id: 'm1', team: 'blue', kind: 'ashm', x: 1000, y: 500, z: 120 }],
      ground: [{ uid: 'kirov-1', x: 60_000, y: 20_000, destroyed: false, burning: false }],
    });

    // Should throttle sample within 1.0 s unless forced
    rec.sample({
      t: 0.4,
      player: { x: 100, y: 100, z: 300, hdgRad: 0, speedKt: 480, alive: true },
    });
    expect(rec.frameCount).toBe(1);

    rec.sample({
      t: 2.0,
      player: { x: 1000, y: 2000, z: 500, hdgRad: 10 * (Math.PI / 180), speedKt: 520, alive: true },
      wingman: { x: 800, y: 1850, z: 510, hdgRad: 0.1, speedKt: 520, alive: true },
      air: [{ id: 'mig-1', team: 'red', name: 'MiG-29', x: 48_000, y: 15_000, z: 4000, hdgRad: Math.PI, down: false }],
      missiles: [{ id: 'm1', team: 'blue', kind: 'ashm', x: 3000, y: 1500, z: 40 }],
      ground: [{ uid: 'kirov-1', x: 60_020, y: 20_000, destroyed: true, burning: true }],
    });

    rec.recordFlash({ t: 1.5, x: 60_000, y: 20_000, kind: 'kill', label: 'KILL Kirov' });
    const tape = rec.finalize(10);

    expect(tape.frames.length).toBe(2);
    expect(tape.maxAltFt).toBeGreaterThanOrEqual(1500);
    expect(tape.maxSpeedKt).toBeGreaterThanOrEqual(500);
    expect(tape.bounds.maxX).toBeGreaterThan(60_000);

    // Midpoint interpolation at t = 1.0 s: heading from 350° to 10° wraps through 0° (North), NOT 180°!
    const mid = sampleTapeAt(tape, 1.0);
    expect(mid.player.x).toBeCloseTo(500, 1);
    expect(mid.player.y).toBeCloseTo(1000, 1);
    expect(mid.player.z).toBeCloseTo(400, 1);
    const hdgDeg = ((mid.player.hdgRad * 180) / Math.PI + 360) % 360;
    expect(Math.min(hdgDeg, 360 - hdgDeg)).toBeLessThan(1.0);
    expect(mid.missiles[0]!.x).toBeCloseTo(2000, 1);
    expect(mid.activeFlashes.length).toBe(0); // flash is at t = 1.5 s

    const postKill = sampleTapeAt(tape, 2.5);
    expect(postKill.activeFlashes.length).toBe(1);
    expect(postKill.activeFlashes[0]!.kind).toBe('kill');
    expect(postKill.ground[0]!.destroyed).toBe(true);
    expect(postKill.ground[0]!.burning).toBe(true);
  });

  it('bounds memory by thinning frames on very long sorties', () => {
    const rec = new TacviewRecorder('Marathon Patrol', 'TSR-2');
    for (let t = 0; t <= 1200; t += 1) {
      rec.sample({
        t,
        player: { x: t * 200, y: 0, z: 1000, hdgRad: Math.PI / 2, speedKt: 420, alive: true },
      });
    }
    const tape = rec.finalize(1200);
    expect(tape.frames.length).toBeLessThanOrEqual(720);
    expect(tape.frames[0]!.t).toBe(0);
    expect(tape.frames[tape.frames.length - 1]!.t).toBe(1200);
  });
});

describe('Living NAS Keflavik Airbase & ALSF-2 Strobes', () => {
  it('constructs ALSF-2 strobe material and updates shared clock cleanly', () => {
    updateApproachStrobes(12.5);
    const mat = approachStrobeMaterial();
    expect(mat.transparent).toBe(true);
    expect(mat.toneMapped).toBe(false);
    expect(mat.sizeNode).toBeDefined();
    expect(mat.fragmentNode).toBeDefined();
  });

  it('builds HAS shelters, parked NATO aircraft, rotating ATC radar, crash tenders, and animated pattern traffic', () => {
    const rwSpec: RunwaySpec = {
      id: '11/29',
      widthM: 60,
      ends: [
        { id: '11', xM: -1500, yM: 0, elevationM: 52 },
        { id: '29', xM: 1500, yM: 0, elevationM: 52 },
      ],
    };
    const flatWorld: World = {
      groundHeight: () => 52,
      groundNormal: () => ({ x: 0, y: 0, z: 1 }),
      runways: [rwSpec],
      isPaved: () => true,
      elevationM: 52,
    } as unknown as World;

    // After NATO relief, so there is an F-15C in the circuit (none before; no P-3C circles Keflavik now).
    const rig = buildKeflavikBase(rwSpec, flatWorld, { reliefArrived: true, lightnings: 10 });
    expect(rig.group.children.length).toBeGreaterThan(15);

    // Update at two distinct timestamps — animated traffic and radar dishes move without throwing
    rig.update(0);
    const childPosBefore = rig.group.children.map((c) => c.position.clone());
    rig.update(5.0);
    const movedCount = rig.group.children.filter((c, i) => c.position.distanceTo(childPosBefore[i]!) > 5).length;
    expect(movedCount).toBeGreaterThanOrEqual(1); // The F-15C in the circuit
  });
});

describe('Naval Battlefx (CIWS Tracers, Muzzle Flashes, Damage List & Progressive Sinking)', () => {
  const shipType: GroundTargetType = {
    id: 'ship-kirov',
    name: 'Kirov CGN',
    kind: 'ship',
    sizeM: [252, 28, 36],
    burns: true,
    armor: 'heavy',
    hp: 600,
    blastKpa: 120,
    fragHits: 8,
  } as unknown as GroundTargetType;

  it('emits deck muzzle flashes, water splashes on low-altitude shell expiry, and smoothly sinks destroyed ships', () => {
    let glows = 0;
    let smokes = 0;
    const view = new StrikeView({
      glow: () => { glows++; },
      smoke: () => { smokes++; },
    });

    const strike = new Strike({
      stores: () => [],
      removeStore: () => {},
      emit: () => {},
      groundAt: () => 0,
      windAt: () => ({ x: 0, y: 0, z: 0 }),
      rng: new Rng(7),
    });

    const ship: GroundTarget = {
      uid: 'kirov-test',
      type: shipType,
      pos: { x: 10_000, y: 5_000, z: 0 },
      headingRad: 0.4,
      damage: 0.5,
      destroyed: false,
      burning: true,
    };
    strike.addGround([ship]);
    view.setStrike(strike);

    // Live damaged ship updates radar spin, damage list, and heavy smoke/fire
    view.update(1.0, 0);
    expect(smokes).toBeGreaterThan(0);
    expect(glows).toBeGreaterThan(0);

    // Spawn AK-630 CIWS projectile -> triggers deck muzzle flash!
    const glowsBefore = glows;
    const proj: NavalProjectile = {
      id: 101,
      shipUid: 'kirov-test',
      kind: 'ciws',
      caliberMm: 30,
      weapon: 'AK-630 CIWS',
      pos: { x: 10_000, y: 5_000, z: 8 },
      vel: { x: -400, y: 0, z: -20 },
      ageS: 0,
      maxLifeS: 2.5,
      flakRadiusM: 0,
      damagePoints: 18,
    };
    view.updateNavalFire([proj], [], 1.1);
    expect(glows).toBeGreaterThan(glowsBefore);

    // Expire projectile near sea surface -> triggers white water-splash plume!
    const smokesBefore = smokes;
    view.updateNavalFire([], [], 1.2);
    expect(smokes).toBeGreaterThan(smokesBefore);

    // Kill the ship and step forward 20 s -> hull sinks progressively deeper and lists further
    ship.destroyed = true;
    view.update(2.0, 0);
    const hull = view.group.getObjectByName('ship-hull');
    expect(hull).toBeTruthy();
    const yAtKill = hull!.position.y;
    const rollAtKill = Math.abs(hull!.rotation.z);

    view.update(25.0, 0);
    expect(hull!.position.y).toBeLessThan(yAtKill - 2.0);
    expect(Math.abs(hull!.rotation.z)).toBeGreaterThan(rollAtKill + 0.15);
  });
});
