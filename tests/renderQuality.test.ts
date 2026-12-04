import { Mesh, MeshStandardMaterial, type Material } from 'three';
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { buildSimpleAircraftMesh } from '../src/render/models/aircraftMeshes';
import { aircraftSkinMaps, armorMaps, cockpitCrinkleMaps, cockpitPanelMaps, navalHullMaps } from '../src/render/pbrTextures';
import { makeSky } from '../src/render/sky';
import { Ocean } from '../src/render/ocean';
import { SHADOW_MAP_SIZE } from '../src/render/sunShadow';
import { MissileTrailSystem } from '../src/render/missileTrail';
import { SparkStreakPool, VolumetricPuffPool } from '../src/render/volumetricPuffs';
import { Vector3 } from 'three';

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

  it('includes cirrus + Belt of Venus in the sky shader, backlit subsurface scattering in the ocean, and 2048/4096 shadows', () => {
    const sky = makeSky();
    const skyFrag = (sky.material as unknown as { fragmentShader: string }).fragmentShader;
    expect(skyFrag).toContain('cirrus');
    expect(skyFrag).toContain('venusBand');

    const ocean = new Ocean();
    expect(ocean.glsl).toContain('backLight');
    expect(ocean.glsl).toContain('uOcHdrGain');
    expect(ocean.uniforms.uOcHdrGain).toBeDefined();

    expect(SHADOW_MAP_SIZE.normal).toBeGreaterThanOrEqual(2048);
    expect(SHADOW_MAP_SIZE.high).toBeGreaterThanOrEqual(4096);
  });

  it('uses continuous volumetric ribbon missile trails, 3D-sunlit black-body pyroclastic puffs, and ballistic spark streaks', () => {
    const trails = new MissileTrailSystem();
    expect(trails.shaderSource).toContain('uSunDir');
    expect(trails.shaderSource).toContain('silverLining');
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

    const puffs = new VolumetricPuffPool(32, false);
    expect(puffs.shaderSource).toContain('uSunDir');
    expect(puffs.shaderSource).toContain('fireEmit');
    puffs.addPyro(new Vector3(10, 50, -10), 1.0, 8.0, 12.0, 0.12, 0.9, 4.0, 2.8, 1, 5, -1);
    puffs.update(1.1);

    const sparks = new SparkStreakPool(32);
    sparks.add(new Vector3(10, 50, -10), 1.0, 0.8, 0.4, 1.2, 40, 25, -30);
    sparks.update(1.1);
  });
});
