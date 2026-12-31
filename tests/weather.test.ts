// Weather: the cloud field, the wind (mean, with height, with gusts), rain and sun shadows, and what the wind does to the aircraft.
import { plumePath } from '../src/render/smokeWind';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { relativeHumidityAt } from '../src/sim/airEffects';
import { ContrailField, MountainWind, WeatherSystem, trailOutlook, weatherPreset, type TrailAir } from '../src/sim';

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

describe('cloud shadows', () => {
  it('stretch along the sunray with a low sun and stay as they are with a high one', () => {
    const w = new WeatherSystem(weatherPreset('fair')!);
    // How much the light changes over 500 m along the sunray (east) and across it.
    const change = (up: number): { along: number; across: number } => {
      const sun = { x: Math.sqrt(1 - up * up), y: 0, z: up };
      const out = { along: 0, across: 0 };
      for (let i = 0; i < 1500; i++) {
        const [x, y] = [(i % 50) * 800, Math.floor(i / 50) * 800];
        const here = w.sunTransmission(x, y, 0, sun);
        out.along += Math.abs(w.sunTransmission(x + 500, y, 0, sun) - here);
        out.across += Math.abs(w.sunTransmission(x, y + 500, 0, sun) - here);
      }
      return out;
    };
    const dawn = change(0.04);
    const noon = change(0.4);
    expect(dawn.across / dawn.along).toBeGreaterThan(1.3); // 0.95 when a shadow is the cloud seen from above
    expect(noon.across / noon.along).toBeLessThan(1.2);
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

describe('wind', () => {
  it('is calm behind a mountain, untouched in front of it, above it and over the open sea', () => {
    // One mountain of 1,000 m, 8 km across, in the middle of a 100 km sea; the storm blows from 245 degrees.
    const cols = 401;
    const data = Float32Array.from({ length: cols * cols }, (_, i) => Math.max(0, 1000 * (1 - Math.hypot((i % cols) - 200, Math.floor(i / cols) - 200) / 16)));
    const w = new WeatherSystem(weatherPreset('storm')!);
    const open = w.surfaceWindAt(0, 0).speed;
    w.mountains = new MountainWind({ data, cols, rows: cols, stepM: 256, westM: -51_200, northM: 51_200 });
    const downwind = (km: number) => w.shelteredSurfaceWindAt(906 * km, 423 * km).speed;
    expect(downwind(6)).toBeLessThan(open * 0.6);
    expect(downwind(-10)).toBeCloseTo(open, 5);
    expect(downwind(30)).toBeCloseTo(open, 5);
    expect(w.mountains.at(5400, 2500, 5000, 20, 10)).toBeNull();
  });

  it('carries smoke the way the wind blows, and lays it flatter in a storm', () => {
    const lean = (id: string) => {
      const w = new WeatherSystem(weatherPreset(id)!);
      const end = plumePath(25, 900, 75, 24, (up) => w.smokeWindAt(0, 0, up, up, true)).at(-1)!;
      const low = w.smokeWindAt(0, 0, 40, 40, true);
      return { end, off: Math.abs(Math.atan2(end.e * low.y - end.n * low.x, end.e * low.x + end.n * low.y)), slope: end.up / Math.hypot(end.e, end.n) };
    };
    const clear = lean('clear'), storm = lean('storm');
    // Clear blows from the north-west, the storm from the south-west; the wind turns a little with height.
    expect(clear.end.e > 0 && clear.end.n < 0 && storm.end.e > 0 && storm.end.n > 0).toBe(true);
    expect(Math.max(clear.off, storm.off)).toBeLessThan(0.35);
    expect(storm.slope).toBeLessThan(clear.slope * 0.4);
    expect(plumePath(25, 900, 75, 24, () => ({ x: 0, y: 0 })).at(-1)!.up).toBeGreaterThan(150);
  });
});

describe('the damp of the air', () => {
  it('rises to the cloud base, soaks in cloud, and is gone above the tops', () => {
    for (const id of ['clear', 'fair', 'showers', 'storm']) {
      const { layers } = weatherPreset(id)!;
      const at = (z: number, cloud = 0) => relativeHumidityAt(z, layers, cloud, 0);
      const base = layers[0]!.baseM;
      expect(at(base)).toBeGreaterThan(at(0));
      expect(at(0)).toBeGreaterThan(0.55);
      expect(at(base + 200, 0.5)).toBeGreaterThan(0.95);
      expect(at(6500)).toBeLessThan(0.5);
    }
  });
});
