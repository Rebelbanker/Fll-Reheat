import { Mesh, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  LIGHTNING_DURATION_S, LightningSystem, lightningEnvelope, thunderDelayS,
} from '../src/render/lightning';
import { MAX_NIGHT_LIGHTS, NightLights } from '../src/render/nightLights';
import { createCanopyGlassMaterial } from '../src/render/cockpit/canopyGlass';
import { SKY_LIGHT } from '../src/render/sky';
import { wxTslUniforms } from '../src/render/tsl/weatherNodes';
import { World } from '../src/sim';

describe('C6 Night World, Storm Lightning & Cockpit Night Glass', () => {
  it('models multi-stroke lightning envelope with initial flash, restrike, and clean fade', () => {
    expect(lightningEnvelope(-0.01)).toBe(0);
    expect(lightningEnvelope(0.014)).toBeCloseTo(1, 3);
    expect(lightningEnvelope(0.09)).toBeLessThan(0.2);
    expect(lightningEnvelope(0.132)).toBeCloseTo(0.88, 3);
    expect(lightningEnvelope(LIGHTNING_DURATION_S)).toBe(0);
    expect(lightningEnvelope(LIGHTNING_DURATION_S + 0.1)).toBe(0);
  });

  it('computes speed-of-sound thunder propagation delay clamped cleanly to [0.05, 18] s', () => {
    expect(thunderDelayS(0)).toBe(0.05);
    expect(thunderDelayS(3430)).toBeCloseTo(10, 2);
    expect(thunderDelayS(50000)).toBe(18);
  });

  it('keeps LightningSystem idle in clear air and fires deterministic multi-stroke flash in storm/force mode', () => {
    const cam = new Vector3(0, 1200, 0);
    const fwd = new Vector3(0, 0, -1);

    const clearSys = new LightningSystem(false);
    const clearThunder = vi.fn();
    for (let i = 0; i < 30; i++) {
      clearSys.update(0.2, cam, fwd, 0.1, 1400, () => 0, clearThunder);
    }
    expect(clearSys.flashIntensity).toBe(0);
    expect(clearThunder).not.toHaveBeenCalled();

    const stormSys = new LightningSystem(true);
    const stormThunder = vi.fn();
    let maxFlash = 0;
    for (let i = 0; i < 140; i++) {
      stormSys.update(0.016, cam, fwd, 0.85, 1600, () => 0, stormThunder);
      maxFlash = Math.max(maxFlash, stormSys.flashIntensity);
    }
    expect(maxFlash).toBeGreaterThan(0.8);
    expect(stormThunder).toHaveBeenCalledTimes(1);
    const [distM, peak] = stormThunder.mock.calls[0]!;
    expect(distM).toBeGreaterThan(2000);
    expect(peak).toBeGreaterThan(0.5);

    // Step past strike duration to ensure flash resets cleanly to 0 before next strike
    for (let i = 0; i < 20; i++) {
      stormSys.update(0.03, cam, fwd, 0.85, 1600);
    }
    expect(stormSys.flashIntensity).toBe(0);
  });

  it('keeps daytime canopy glass free of CRT glow until night falls', () => {
    const { uniforms } = createCanopyGlassMaterial('#ffffff');
    expect(uniforms.uNightGlow.value).toBe(0);
    expect(uniforms.uNvis.value).toBe(0);
  });

  it('caps NightLights within MAX_NIGHT_LIGHTS and hides city glow during daylight', () => {
    const world = { groundHeight: () => 12 } as unknown as World;
    const nl = new NightLights(null, world);
    nl.prime(32_500, 17_800);
    expect(nl.activeCount).toBeGreaterThan(0);
    expect(nl.activeCount).toBeLessThanOrEqual(MAX_NIGHT_LIGHTS);

    const prevNight = SKY_LIGHT.night;
    const prevTwi = SKY_LIGHT.twilight;
    try {
      SKY_LIGHT.night = 0;
      SKY_LIGHT.twilight = 0;
      nl.update(new Vector3(32_500, 1000, -17_800), 10);
      expect(wxTslUniforms.townGlow0.value.w).toBe(0);
      const mesh = nl.group.children[0] as Mesh;
      expect(mesh.visible).toBe(false);
      expect((mesh.material as { depthWrite: boolean }).depthWrite).toBe(false);

      SKY_LIGHT.night = 1;
      SKY_LIGHT.twilight = 0;
      nl.update(new Vector3(32_500, 1000, -17_800), 10);
      expect(wxTslUniforms.townGlow0.value.w).toBeGreaterThan(0.8);
      expect(mesh.visible).toBe(true);
    } finally {
      SKY_LIGHT.night = prevNight;
      SKY_LIGHT.twilight = prevTwi;
    }
  });
});
