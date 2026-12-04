import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CrashSequence, attitudeFromEuler } from '../src/sim';
import { ExplosionManager, createRocketMotorPlume } from '../src/render/explosionFx';
import { makeAim9L, makeHeavyMissileMesh } from '../src/render/sidewinder';

describe('physics-based crash sequence & unified missile/crash explosion VFX', () => {
  it('simulates a high-speed ground crash with skidding/bouncing hulk, detached debris & secondary fuel cook-offs', () => {
    const seq = new CrashSequence();
    const flatLand = () => 45; // 45 m elevation tundra/runway
    seq.start({
      pos: { x: 0, y: 0, z: 45.5 },
      vel: { x: 0, y: 185, z: -22 },
      q: attitudeFromEuler(0, -0.12, 0.25),
      groundAt: flatLand,
      isMidAir: false,
      fuelKg: 5200,
      seed: 1986,
    });

    expect(seq.active).toBe(true);
    expect(seq.hulk).not.toBeNull();
    expect(seq.debris.length).toBeGreaterThanOrEqual(10);
    expect(seq.events.some((e) => e.kind === 'initialImpact' && !e.water)).toBe(true);

    const allEvents = [...seq.events];
    seq.events.length = 0;

    // Step 12 seconds of crash physics
    for (let i = 0; i < 600; i++) {
      seq.step(0.02, flatLand);
      if (seq.events.length > 0) {
        allEvents.push(...seq.events);
        seq.events.length = 0;
      }
    }

    // Secondary fuel-tank cook-off explosions fired along the skid path
    expect(allEvents.some((e) => e.kind === 'secondaryExplosion')).toBe(true);
    // Hulk slid forward along momentum and eventually settled to rest above terrain
    expect(seq.hulk!.pos.y).toBeGreaterThan(40);
    expect(seq.hulk!.pos.z).toBeGreaterThanOrEqual(45);
    expect(seq.hulk!.settled).toBe(true);
    // Detached debris pieces scattered and settled cleanly on the ground
    expect(seq.debris.some((d) => d.kind === 'wing')).toBe(true);
    expect(seq.debris.some((d) => d.kind === 'engine')).toBe(true);
    expect(seq.debris.every((d) => d.pos.z >= 45)).toBe(true);
    expect(seq.debris.filter((d) => d.settled).length).toBeGreaterThanOrEqual(seq.debris.length - 2);
  });

  it('handles water impact with hydrodynamic deceleration and sea splash event', () => {
    const seq = new CrashSequence();
    const ocean = () => 0;
    seq.start({
      pos: { x: 1000, y: 2000, z: 1.0 },
      vel: { x: 140, y: 0, z: -18 },
      q: attitudeFromEuler(Math.PI / 2, -0.1, 0),
      groundAt: ocean,
      isMidAir: false,
      fuelKg: 3000,
      seed: 42,
    });

    expect(seq.events.some((e) => e.kind === 'waterImpact' && e.water)).toBe(true);
    expect(seq.hulk!.inWater).toBe(true);
    for (let i = 0; i < 300; i++) seq.step(0.02, ocean);
    expect(seq.hulk!.settled).toBe(true);
    expect(seq.debris.every((d) => d.inWater || d.settled)).toBe(true);
  });

  it('handles mid-air breakup with tumbling fall until terrain impact fires a secondary crash blast', () => {
    const seq = new CrashSequence();
    const flatLand = () => 10;
    seq.start({
      pos: { x: 0, y: 0, z: 320 },
      vel: { x: 0, y: 210, z: -15 },
      q: attitudeFromEuler(0, 0, 0),
      groundAt: flatLand,
      isMidAir: true,
      fuelKg: 4000,
      seed: 77,
    });

    expect(seq.hulk!.groundContacted).toBe(false);
    seq.events.length = 0;
    let hitGroundEvent = false;
    for (let i = 0; i < 600; i++) {
      seq.step(0.02, flatLand);
      if (seq.events.some((e) => e.kind === 'initialImpact')) hitGroundEvent = true;
      seq.events.length = 0;
    }
    expect(seq.hulk!.groundContacted).toBe(true);
    expect(hitGroundEvent).toBe(true);
  });

  it('builds PBR missile meshes, volumetric rocket motor plumes and runs multi-stage ExplosionManager cleanly', () => {
    const aim9 = makeAim9L();
    const sam = makeHeavyMissileMesh(5.2, 0.38, true);
    expect(aim9.children.length).toBeGreaterThan(5);
    expect(sam.children.length).toBeGreaterThan(5);

    const plume = createRocketMotorPlume(0.28, 5.2, 2.6, true);
    plume.update(1.25, true);
    expect(plume.group.visible).toBe(true);
    plume.update(1.30, false);
    expect(plume.group.visible).toBe(false);

    const mgr = new ExplosionManager();
    let smokeCount = 0;
    let glowCount = 0;
    const sink = { add: () => { smokeCount++; } };
    const glowSink = { add: () => { glowCount++; } };
    mgr.detonate({
      pos: new Vector3(0, 50, 0),
      nowS: 10,
      radiusM: 22,
      water: false,
      onGround: true,
      smoke: sink,
      vapour: sink,
      glow: glowSink,
    });
    expect(smokeCount).toBeGreaterThan(30);
    expect(glowCount).toBeGreaterThan(15);
    mgr.update(10.15);
    mgr.update(12.0);
  });
});
