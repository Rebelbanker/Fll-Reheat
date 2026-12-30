import { PointLight, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ExplosionManager } from '../src/render/explosionFx';
import { VolumetricPuffPool } from '../src/render/volumetricPuffs';

describe('9.5/10 PBR & visual rendering pipeline checks', () => {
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
});
