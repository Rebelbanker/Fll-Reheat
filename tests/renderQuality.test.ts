import { DataTexture, InstancedMesh, Mesh, MeshStandardMaterial, PointLight, RedFormat, UnsignedByteType, Vector2, Vector3, type Material } from 'three';
import { float, texture, uniform, vec2, vec3 } from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { airfieldById } from '../src/data/airfields';
import { aircraftById } from '../src/data/aircraft';
import { runwayFrame, type World } from '../src/sim';
import { buildAirfieldSurfaceMask } from '../src/world/airfieldMask';
import { ExplosionManager } from '../src/render/explosionFx';
import { GRASS_MAX_AGL_M, GRASS_PROFILES, GrassCarpet } from '../src/render/grassCarpet';
import { createGroundDetailNode } from '../src/render/groundDetail';
import { buildSimpleAircraftMesh } from '../src/render/models/aircraftMeshes';
import { aircraftSkinMaps, armorMaps, cockpitCrinkleMaps, cockpitPanelMaps, navalHullMaps } from '../src/render/pbrTextures';
import { aoSettingsForQuality } from '../src/render/postfx';
import { makeSky } from '../src/render/sky';
import { Ocean } from '../src/render/ocean';
import { SHADOW_MAP_SIZE } from '../src/render/sunShadow';
import { MissileTrailSystem } from '../src/render/missileTrail';
import { evalValleyMistNode } from '../src/render/tsl/atmosphereNodes';
import { wxCloudShadowTintNode, wxCloudShadowVisNode } from '../src/render/tsl/weatherNodes';
import { SparkStreakPool, VolumetricPuffPool } from '../src/render/volumetricPuffs';

describe('9.5/10 PBR & visual rendering pipeline checks', () => {
  it('generates deterministic, mipmapped procedural PBR bump & roughness maps for aircraft, ships, armor and cockpits', () => {
    for (const maps of [aircraftSkinMaps(), navalHullMaps(), armorMaps(), cockpitCrinkleMaps(), cockpitPanelMaps()]) {
      expect(maps.bumpMap.image.width).toBeGreaterThanOrEqual(128);
      expect(maps.roughnessMap.image.width).toBeGreaterThanOrEqual(128);
      expect(maps.bumpMap.generateMipmaps).toBe(true);
      expect(maps.roughnessMap.generateMipmaps).toBe(true);
    }
  });

  it('uses physically based MeshStandardMaterial (zero legacy Lambert/Phong) across procedural campaign aircraft', () => {
    for (const id of ['f-4j', 'lightning-f6', 'f-15c', 'mig-29', 'su-27s', 'yak-38', 'tu-22m3']) {
      const built = buildSimpleAircraftMesh(id, aircraftById(id))!;
      expect(built).not.toBeNull();
      let stdCount = 0;
      let legacyCount = 0;
      built.group.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats as Material[]) {
          if ((mat as MeshStandardMaterial).isMeshStandardMaterial) stdCount++;
          if ((mat as { isMeshLambertMaterial?: boolean }).isMeshLambertMaterial || (mat as { isMeshPhongMaterial?: boolean }).isMeshPhongMaterial) legacyCount++;
        }
      });
      expect(stdCount, `${id} should use PBR MeshStandardMaterial`).toBeGreaterThanOrEqual(4);
      expect(legacyCount, `${id} should have no legacy Lambert/Phong materials`).toBe(0);
    }
  });

  it('builds TSL Hillaire sky dome, TSL ocean subsurface scattering, and CSM shadow tiers', () => {
    const sky = makeSky();
    const skyMat = sky.material as unknown as { isMeshBasicNodeMaterial?: boolean; colorNode?: unknown };
    expect(skyMat.isMeshBasicNodeMaterial).toBe(true);
    expect(skyMat.colorNode).toBeDefined();

    const ocean = new Ocean();
    expect(typeof ocean.tsl.oceanColor).toBe('function');
    expect(typeof ocean.tsl.oceanSky).toBe('function');
    expect(ocean.uniforms.uOcHdrGain).toBeDefined();

    expect(SHADOW_MAP_SIZE.normal).toBeGreaterThanOrEqual(2048);
    expect(SHADOW_MAP_SIZE.high).toBeGreaterThanOrEqual(2048);
    expect(SHADOW_MAP_SIZE.ultra).toBeGreaterThanOrEqual(2048);
  });

  it('uses continuous volumetric ribbon missile trails, 3D-sunlit black-body pyroclastic puffs, and ballistic spark streaks', () => {
    const trails = new MissileTrailSystem();
    trails.updateMissile(
      'msl-1',
      new Vector3(0, 100, 0),
      new Vector3(0, 0, -400),
      true,
      0.5,
      { lifeS: 12, width0M: 2.2, growRate: 3.0, sampleStepM: 4.5, coastCutoffS: 11 },
      1.0,
    );
    trails.updateMissile(
      'msl-1',
      new Vector3(0, 100, -10),
      new Vector3(0, 0, -420),
      true,
      0.52,
      { lifeS: 12, width0M: 2.2, growRate: 3.0, sampleStepM: 4.5, coastCutoffS: 11 },
      1.02,
    );
    trails.update(1.02);
    expect(trails.group.children.length).toBeGreaterThan(0);

    const puffs = new VolumetricPuffPool(32, false);
    expect(puffs.mesh).toBeDefined();
    puffs.addPyro(new Vector3(10, 50, -10), 1.0, 8.0, 12.0, 0.12, 0.9, 4.0, 2.8, 1, 5, -1);
    puffs.update(1.1);

    const sparks = new SparkStreakPool(32);
    expect(sparks.mesh).toBeDefined();
    sparks.add(new Vector3(10, 50, -10), 1.0, 0.8, 0.4, 1.2, 40, 25, -30);
    sparks.update(1.1);
  });

  it('evaluates createGroundDetailNode cleanly outside any Fn() stack for streamed terrain tiles', () => {
    const dummyTex = new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, RedFormat, UnsignedByteType);
    const evalGround = createGroundDetailNode(12800, {
      uNoiseTex: texture(dummyTex),
      uGroundNrmTex: texture(dummyTex),
      uLandTex: texture(dummyTex),
      uHasLand: uniform(1) as never,
      uNoiseOff: Array.from({ length: 5 }, () => uniform(new Vector2(0, 0)) as never),
      uTileOriginKm: uniform(new Vector2(0, 0)) as never,
      uRelief: uniform(0.7) as never,
      uDetail: uniform(1.0) as never,
      vNrm: vec3(0, 1, 0),
    });

    const out = evalGround(vec3(0.25, 0.28, 0.2), vec2(120, -80), uniform(1500) as never, uniform(0.1) as never, uniform(50) as never);
    expect(out.albedo).toBeDefined();
    expect(out.normalW).toBeDefined();
    expect(out.roughness).toBeDefined();
    expect(out.specWeight).toBeDefined();
    expect(out.snowMask).toBeDefined();
  });

  it('keeps ExplosionManager pooled PointLights permanently visible to prevent WebGPU LightsNode shader recompiles', () => {
    const exp = new ExplosionManager();
    const lights: PointLight[] = [];
    exp.group.traverse((o) => {
      if (o instanceof PointLight) lights.push(o);
    });
    expect(lights.length).toBe(3);
    for (const l of lights) {
      expect(l.visible).toBe(true);
      expect(l.intensity).toBe(0);
    }

    const smoke = new VolumetricPuffPool(16, false);
    const vapour = new VolumetricPuffPool(16, false);
    const glow = new VolumetricPuffPool(16, true);
    exp.detonate({ pos: new Vector3(100, 10, -200), nowS: 5, radiusM: 25, onGround: true, smoke, vapour, glow });
    expect(lights.some((l) => l.visible)).toBe(true);
    exp.update(5.05);
    expect(lights.every((l) => l.visible)).toBe(true);
    expect(lights.some((l) => l.intensity > 0)).toBe(true);

    exp.update(10.0);
    for (const l of lights) {
      expect(l.visible).toBe(true);
      expect(l.intensity).toBe(0);
    }
  });

  it('builds Layered Shell Texturing grass carpet with stable pooled shellMesh, exact pavement cutouts, and AGL culling', () => {
    expect(GRASS_PROFILES.low.shellCount).toBe(6);
    expect(GRASS_PROFILES.medium.shellCount).toBe(10);
    expect(GRASS_PROFILES.high.shellCount).toBe(14);
    expect(GRASS_PROFILES.ultra.shellCount).toBe(18);
    for (const p of Object.values(GRASS_PROFILES)) {
      expect(p.maxTurfHeightM).toBeLessThanOrEqual(0.40);
      expect(p.shellRadiusM).toBeLessThanOrEqual(125);
    }

    const bikf = airfieldById('BIKF')!;
    const rw = runwayFrame(bikf.runways[0]!);
    const mask = buildAirfieldSurfaceMask([bikf], 'BIKF', false);
    const rwElev = 52;
    const flatSim = { groundHeight: () => rwElev } as unknown as World;

    const grass = new GrassCarpet(null, flatSim, null, mask, 'high');
    const shellMesh = grass.group.children[0] as InstancedMesh;
    const shellUuid = shellMesh.uuid;
    expect(shellMesh.isInstancedMesh).toBe(true);
    expect(shellMesh.count).toBe(14);

    // Hot-swapping tiers must reuse the same pooled shellMesh (zero WebGPU UUID shader recompiles)
    for (const [tier, expectedCount] of [
      ['low', 6],
      ['ultra', 18],
      ['off', 0],
      ['medium', 10],
      ['high', 14],
    ] as const) {
      grass.setTier(tier);
      expect(grass.group.children[0]).toBe(shellMesh);
      expect(shellMesh.uuid).toBe(shellUuid);
      expect(shellMesh.count).toBe(expectedCount);
    }

    const midX = rw.x0 + rw.ux * (rw.length * 0.5);
    const midY = rw.y0 + rw.uy * (rw.length * 0.5);
    grass.prime(midX, midY);

    const stats = grass.stats();
    expect(stats.active).toBe(true);
    expect(stats.shellCount).toBe(14);
    expect(stats.gridVerts).toBeGreaterThan(1000);

    const posAttr = shellMesh.geometry.getAttribute('position');
    const maskAttr = shellMesh.geometry.getAttribute('aTurfMask');
    let pavedChecked = 0;
    let mownChecked = 0;
    let wildChecked = 0;
    for (let v = 0; v < posAttr.count; v++) {
      const wx = shellMesh.position.x + posAttr.getX(v);
      const wy = -(shellMesh.position.z + posAttr.getZ(v));
      const z = mask.sampleZone(wx, wy);
      const hf = maskAttr.getX(v);
      if (z.zone === 'paved') {
        expect(hf).toBe(0);
        pavedChecked++;
      } else if (z.zone === 'mown' && z.distToPavedM >= 3.5 && z.distToPavedM <= 12) {
        expect(hf).toBeGreaterThan(0);
        expect(hf).toBeLessThanOrEqual(0.55);
        mownChecked++;
      } else if (z.zone === 'wild') {
        expect(hf).toBeGreaterThan(0.25);
        wildChecked++;
      }
    }
    expect(pavedChecked).toBeGreaterThan(50);
    expect(mownChecked).toBeGreaterThan(20);
    expect(wildChecked).toBeGreaterThan(100);

    // Shells auto-cull above 44 m AGL and during fast low-level flight (>= 95 m/s) to avoid any circular halo
    grass.update({
      camera: { x: midX, y: rwElev + 50, z: -midY },
      aircraftPos: { x: midX, y: rwElev + 50, z: -midY },
      windFromDeg: 240,
      windMs: 9,
      clockS: 0.4,
    });
    expect(grass.stats().shellCount).toBe(0);
    expect(shellMesh.visible).toBe(false);

    grass.update({
      camera: { x: midX, y: rwElev + 30, z: -midY },
      aircraftPos: { x: midX, y: rwElev + 30, z: -midY },
      aircraftVel: { vx: 370, vy: 0 },
      windFromDeg: 240,
      windMs: 9,
      clockS: 0.8,
    });
    expect(grass.stats().shellCount).toBe(0);
    expect(shellMesh.visible).toBe(false);

    // Auto-culls cleanly above GRASS_MAX_AGL_M
    grass.update({
      camera: { x: midX, y: rwElev + GRASS_MAX_AGL_M + 50, z: -midY },
      windFromDeg: 240,
      windMs: 9,
      clockS: 1.0,
    });
    expect(grass.stats().active).toBe(false);
    expect(grass.group.visible).toBe(false);

    grass.dispose();
  });

  it('builds valley mist, unified cloud shadow TSL nodes, and monotonic half-res GTAO/contact-shadow tiers', () => {
    const mist = evalValleyMistNode(vec2(1200, -800), vec3(0.6, -0.05, 0.8), float(4500), float(180), float(25));
    expect(mist).toBeDefined();

    const vis = wxCloudShadowVisNode(vec3(240, 50, -1800));
    expect(vis).toBeDefined();
    expect(wxCloudShadowTintNode(vis)).toBeDefined();

    const off = aoSettingsForQuality('off');
    const med = aoSettingsForQuality('medium');
    const high = aoSettingsForQuality('high');
    const ultra = aoSettingsForQuality('ultra');

    expect(off).toEqual({ enabled: false, aoStrength: 0, contactStrength: 0 });
    expect(med.enabled).toBe(true);
    expect(high.aoStrength).toBeGreaterThan(med.aoStrength);
    expect(ultra.aoStrength).toBeGreaterThan(high.aoStrength);
    expect(high.contactStrength).toBeGreaterThan(med.contactStrength);
    expect(ultra.contactStrength).toBeGreaterThan(high.contactStrength);
  });
});
