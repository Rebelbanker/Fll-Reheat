// Weather: the cloud field, the wind (mean, with height, with gusts), rain and sun shadows, and what the wind does to the aircraft.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ContrailField, trailOutlook, type TrailAir } from '../src/sim';

describe('the cloud formulas agree with the shader copy', () => {
  // The TSL shared helpers in weatherNodes.ts + cloudShader.ts hold the same numbers; fails if one side drifts.
  const wxNodes = readFileSync(new URL('../src/render/tsl/weatherNodes.ts', import.meta.url), 'utf8');
  const cloudSrc = readFileSync(new URL('../src/render/cloudShader.ts', import.meta.url), 'utf8');
  it('uses the same constants in both places', () => {
    expect(wxNodes).toContain('0.89');
    expect(wxNodes).toContain('float(1.0).sub(th).mul(float(1.0).sub(th))');
    expect(wxNodes).toContain('max(c.sub(0.85), 0.0).mul(0.8)');
    expect(wxNodes).toContain('smoothstep(t, t.add(mix(0.45, max(float(1.0).sub(t), 0.45), puff.mul(float(1.0).sub(smoothstep(0.7, 1.0, cover))))), n)');
    expect(cloudSrc).toContain('CLOUD_SIGMA');
    expect(wxNodes).toContain('ORG_SHARE');
    expect(wxNodes).toContain('smoothstep(0.45, 0.7, puff)');
    expect(wxNodes).toContain('smoothstep(0.1, 0.4, precip)');
  });
});

describe('condensation trails', () => {
  it('form only in cold air, last only in damp air, and stay after the aircraft has gone', () => {
    const air = (tempC: number, rhIce: number, pressurePa = 30_000): TrailAir => ({ tempK: tempC + 273.15, pressurePa, rhIce });
    expect(trailOutlook(air(-15, 1, 60_000), 1).strength).toBe(0);
    expect(trailOutlook(air(-55, 0.4), 1).lifeS).toBeLessThan(60);
    expect(trailOutlook(air(-55, 1.2), 1).lifeS).toBeGreaterThan(3600);

    const field = new ContrailField({ airAt: () => air(-55, 1.2), windAt: () => ({ east: 20, north: 0 }) }, 256);
    for (let t = 0; t <= 100; t++) field.step([{ id: 'a', pos: { x: 0, y: t * 230, z: 9000 }, vel: { x: 0, y: 230, z: 0 }, power: 1, reheat: 0, size: 1 }], t);
    const laid = field.alive(100);
    expect(laid).toBeGreaterThan(8);
    field.step([], 1900);
    expect(field.alive(1900)).toBe(laid);
  });
});
