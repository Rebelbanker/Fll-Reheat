import { Box3, Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { buildAircraftModel } from '../src/render/aircraftModel';
import { buildSimpleAircraftMesh } from '../src/render/models/aircraftMeshes';
import { cloneWeaponModel } from '../src/render/weaponModels';
import { atmosphere, DEG, dragCoefficient, flatRunwayWorld, liftCoefficient, neutralInput, runwayCoords, runwayFrame, SIM_DT, Simulation } from '../src/sim';
import { KT, loadWorld, runway } from './helpers';

function countMeshes(root: { traverse: (cb: (o: unknown) => void) => void }): number {
  let n = 0;
  root.traverse((o) => { if ((o as Mesh).isMesh) n++; });
  return n;
}

describe('Recreated Original 3D Models (F-4J Phantom II & Weapons/Pods)', () => {
  it('builds a dedicated, accurately proportioned PBR 3D F-4J Phantom II with single fin, pivoting rudder, and anhedral stabilators', () => {
    const f4j = aircraftById('f-4j');
    const built = buildSimpleAircraftMesh('f-4j', f4j);
    expect(built).not.toBeNull();
    expect(built!.tails).toHaveLength(2);
    expect(built!.rudder).toBeDefined();
    expect(countMeshes(built!.group)).toBeGreaterThanOrEqual(25);

    const size = new Box3().setFromObject(built!.group).getSize(new Vector3());
    // Published F-4J dimensions: span 11.71 m, length 17.76 m (+ pitot), height ~5 m
    expect(size.x).toBeGreaterThan(11.3);
    expect(size.x).toBeLessThan(12.2);
    expect(size.z).toBeGreaterThan(17.5);
    expect(size.z).toBeLessThan(19.0);
    expect(size.y).toBeGreaterThan(3.8);
    expect(size.y).toBeLessThan(5.4);
  });

  it('recreates original 3D models for every removed weapon & pod with accurate lengths and geometry', () => {
    const weapons = weaponLibrary();
    const recreatedIds = [
      'sea-eagle',
      'agm-65d',
      'mc-1000',
      'tiald',
      'sky-shadow',
      'paveway-ii-1000',
      'bl755',
      'pave-spike',
      'skyflash',
      'alarm',
    ] as const;

    for (const id of recreatedIds) {
      const spec = weapons.get(id);
      expect(spec, `missing weapon spec ${id}`).toBeDefined();
      const L = spec!.physical.lengthM;
      const model = cloneWeaponModel(id, L);
      expect(model, `missing recreated 3D model for ${id}`).not.toBeNull();
      expect(countMeshes(model!)).toBeGreaterThanOrEqual(3);

      const sz = new Box3().setFromObject(model!).getSize(new Vector3());
      expect(sz.z, `${id} Z length mismatch`).toBeGreaterThan(L * 0.85);
      expect(sz.z, `${id} Z length mismatch`).toBeLessThan(L * 1.15);
      expect(sz.x, `${id} width`).toBeGreaterThan(0.2);
      expect(sz.y, `${id} height`).toBeGreaterThan(0.2);
    }
  });
});

describe('TSR-2 Flight Model Fixes (Landing Speed, Realistic Range & Light Placement)', () => {
  const tsr2 = aircraftById('tsr2');

  it('lands comfortably around 135-150 kt with blown LAND flaps and stays well below 200 kt even flaps-up', () => {
    const g = 9.80665;
    const rho0 = 1.225;
    const S = tsr2.geometry.wingAreaM2;
    const landMassKg = tsr2.mass.emptyKg + tsr2.mass.crewKg + 4500; // ~29.5 t landing weight

    // Blown LAND flaps at 7° AoA (realistic ~4° nose-up approach on 3° glideslope): ~135-150 kt
    const clLand = liftCoefficient(tsr2, 0.22, 7 * DEG, 2);
    const vLandKt = Math.sqrt((2 * landMassKg * g) / (rho0 * S * clLand)) / 0.514444;
    expect(vLandKt).toBeGreaterThan(128);
    expect(vLandKt).toBeLessThan(155);

    // Clean (Flaps UP) at 14° AoA: well below 195 kt (previously > 240 kt!)
    const clClean = liftCoefficient(tsr2, 0.28, 14 * DEG, 0);
    const vCleanKt = Math.sqrt((2 * landMassKg * g) / (rho0 * S * clClean)) / 0.514444;
    expect(vCleanKt).toBeLessThan(190);
  });

  it('delivers crisp blown-flap low-speed roll damping, flare authority, and STOL runway landing around 115-130 kt', () => {
    const flat = flatRunwayWorld(runway, 0);

    // 1. Low-speed roll authority & dead-stop damping at 130 kt (28.5 t landing weight, LAND flaps, gear down)
    const simR = new Simulation(tsr2, flat, {
      pos: { x: 0, y: -30000, z: 500 },
      heading: 0,
      speed: 130 * KT,
      fuelKg: 3500,
      gearDown: true,
      flapSetting: 2,
      throttle: 0.42,
    });
    for (let i = 0; i < 200; i++) simR.step({ ...neutralInput(), gearDown: true, flapSetting: 2, throttle: 0.42, assist: true });
    let peakRollDegS = 0;
    for (let i = 0; i < 90; i++) {
      simR.step({ ...neutralInput(), gearDown: true, flapSetting: 2, throttle: 0.42, roll: 0.7, assist: true });
      peakRollDegS = Math.max(peakRollDegS, Math.abs(simR.state.omega.x) / DEG);
    }
    for (let i = 0; i < 80; i++) {
      simR.step({ ...neutralInput(), gearDown: true, flapSetting: 2, throttle: 0.42, roll: 0, assist: true });
    }
    const stopRollDegS = Math.abs(simR.state.omega.x) / DEG;
    expect(peakRollDegS).toBeGreaterThan(50);
    expect(stopRollDegS).toBeLessThan(12);

    // 2. Full simulated 3° glideslope -> flare -> main-gear touchdown -> STOL rollout on Keflavik runway
    const world = loadWorld();
    const rw = runwayFrame(runway);
    const appKt = 130;
    const startDist = -1800;
    const rwElev = world.groundHeight(rw.x0 + rw.ux * 400, rw.y0 + rw.uy * 400);
    const sim = new Simulation(tsr2, world, {
      pos: { x: rw.x0 + rw.ux * startDist, y: rw.y0 + rw.uy * startDist, z: rwElev + 2150 * Math.tan(3 * DEG) },
      heading: rw.heading,
      pitch: 3 * DEG,
      speed: appKt * KT,
      fuelKg: 3500,
      gearDown: true,
      flapSetting: 2,
      throttle: 0.35,
    });
    const v = appKt * KT;
    sim.state.vel = { x: rw.ux * v * Math.cos(3 * DEG), y: rw.uy * v * Math.cos(3 * DEG), z: -v * Math.sin(3 * DEG) };

    let touched = false;
    let tdCasKt = 0;
    let tdSinkMs = 0;
    let tdPitchDeg = 0;
    let tdAlong = 0;
    let mainFirst = false;
    let thr = 0.35;
    for (let i = 0; i < 60 / SIM_DT && !sim.state.crashed; i++) {
      const d = sim.state.data;
      const c = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y);
      let pitch = 0;
      let brake = 0;
      if (!touched && !d.weightOnWheels) {
        if (d.altitudeAgl > 16) {
          const targetZ = rwElev + Math.max(0, 350 - c.along) * Math.tan(3 * DEG);
          const targetGamma = -3 * DEG + Math.max(-2 * DEG, Math.min(2 * DEG, (targetZ - sim.state.pos.z) * 0.002));
          pitch = Math.max(-0.5, Math.min(0.6, (targetGamma - d.gamma) * 5.0));
          thr = Math.max(0.1, Math.min(0.75, thr + (appKt - d.cas / KT) * 0.005));
        } else {
          thr = 0;
          const targetVz = -0.6 - Math.max(0, (d.altitudeAgl - 4) * 0.12);
          pitch = Math.max(-0.2, Math.min(0.65, (targetVz - d.verticalSpeed) * 0.22));
        }
      } else {
        if (!touched) {
          touched = true;
          tdAlong = c.along;
          tdCasKt = d.cas / KT;
          tdSinkMs = -d.verticalSpeed;
          tdPitchDeg = d.pitch / DEG;
          mainFirst = sim.state.gear[1]!.load + sim.state.gear[2]!.load > sim.state.gear[0]!.load;
        }
        thr = 0;
        brake = 0.85;
        if (d.groundSpeed < 1) break;
      }
      let herr = rw.heading - d.heading;
      while (herr > Math.PI) herr -= 2 * Math.PI;
      while (herr < -Math.PI) herr += 2 * Math.PI;
      const yaw = Math.max(-1, Math.min(1, herr * 2.5 + c.across * 0.025 - sim.state.omega.z * 0.5));
      sim.step({ ...neutralInput(), gearDown: true, flapSetting: 2, throttle: thr, pitch, yaw, brake, assist: true });
    }
    const rolloutM = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y).along - tdAlong;
    expect(sim.state.crashed).toBeNull();
    expect(touched).toBe(true);
    expect(mainFirst).toBe(true);
    expect(tdCasKt).toBeGreaterThan(108);
    expect(tdCasKt).toBeLessThan(126);
    expect(tdSinkMs).toBeLessThan(1.5);
    expect(tdPitchDeg).toBeGreaterThan(5);
    expect(tdPitchDeg).toBeLessThan(10.8);
    expect(rolloutM).toBeLessThan(950);
  });

  it('achieves realistic BAC TSR-2 subsonic cruise efficiency and > 2,300 NM unrefueled range on internal fuel', () => {
    const air = atmosphere(9144); // 30,000 ft
    const mach = 0.85;
    const tas = mach * air.soundSpeed;
    const q = 0.5 * air.density * tas * tas;
    const S = tsr2.geometry.wingAreaM2;
    const midMass = tsr2.mass.emptyKg + tsr2.mass.crewKg + tsr2.mass.fuelCapacityKg * 0.5;
    const cl = (midMass * 9.80665) / (q * S);
    const cd = dragCoefficient(tsr2, mach, 4 * DEG, cl, 0, 0, 0);
    const ld = cl / cd;
    const dragN = cd * q * S;
    const ffKgS = dragN * tsr2.propulsion.sfcDry;
    const totalRangeNm = ((tsr2.mass.fuelCapacityKg / ffKgS) * tas) / 1852;

    expect(ld).toBeGreaterThan(8.0);
    expect(totalRangeNm).toBeGreaterThan(2300);
    expect(totalRangeNm).toBeLessThan(3400);
  });

  it('places TSR-2 wingtip nav lights, fin strobe, ventral beacon, and nose-gear landing light on the actual airframe geometry', () => {
    const model = buildAircraftModel(tsr2, undefined, []);
    const port = model.root.getObjectByName('nav-light-port')!;
    const stbd = model.root.getObjectByName('nav-light-stbd')!;
    const fin = model.root.getObjectByName('strobe-fin')!;
    const ventral = model.root.getObjectByName('beacon-ventral')!;
    const landing = model.root.getObjectByName('landing-light')!;

    expect(port).toBeDefined();
    expect(stbd).toBeDefined();
    // Exact match to wingtipM [[-9.5, -5.9, 0.4], [-9.5, 5.9, 0.4]] -> model (±5.9, -0.4, +9.5)
    expect(port.position.x).toBeCloseTo(-5.9, 2);
    expect(port.position.y).toBeCloseTo(-0.4, 2);
    expect(port.position.z).toBeCloseTo(9.5, 2);
    expect(stbd.position.x).toBeCloseTo(5.9, 2);
    expect(stbd.position.z).toBeCloseTo(9.5, 2);

    // Fin top strobe near (0, +3.64, +14.15), ventral beacon on belly (y ≈ -2.36), landing light on nose gear leg (y < -2.4, z ≈ -6.88)
    expect(fin.position.y).toBeGreaterThan(3.5);
    expect(fin.position.z).toBeGreaterThan(13.8);
    expect(ventral.position.y).toBeLessThan(-2.2);
    expect(landing.position.y).toBeLessThan(-2.5);
    expect(landing.position.z).toBeLessThan(-6.6);
  });
});
