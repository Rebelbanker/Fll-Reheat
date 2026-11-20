import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadSpec } from './helpers';

// Checks the 3D aircraft file without a browser: it must be a well-formed GLB, and its shape must agree with the
// aircraft data (otherwise it would be scaled or placed wrongly on the runway).

function readGlb(path: string) {
  const buf = readFileSync(path);
  expect(buf.toString('ascii', 0, 4)).toBe('glTF');
  const jsonLength = buf.readUInt32LE(12);
  expect(buf.toString('ascii', 16, 20)).toBe('JSON');
  return JSON.parse(buf.toString('utf8', 20, 20 + jsonLength)) as {
    meshes: unknown[];
    images: Array<{ name: string }>;
    accessors: Array<{ count: number; type: string; min?: number[]; max?: number[] }>;
    materials: Array<{ normalTexture?: unknown; pbrMetallicRoughness: { baseColorTexture?: unknown; metallicRoughnessTexture?: unknown } }>;
  };
}

describe('TSR-2 3D model', () => {
  const spec = loadSpec();
  const gltf = readGlb('content/aircraft/tsr2/tsr2.glb');
  const position = gltf.accessors.find((a) => a.type === 'VEC3' && a.min && a.max)!;

  it('is one mesh with paint, roughness-metal and normal maps', () => {
    expect(gltf.meshes).toHaveLength(1);
    expect(gltf.images.map((i) => i.name).sort()).toEqual(['diffuse', 'normal', 'roughness-metal']);
    const m = gltf.materials[0]!;
    expect(m.pbrMetallicRoughness.baseColorTexture).toBeDefined();
    expect(m.pbrMetallicRoughness.metallicRoughnessTexture).toBeDefined();
    expect(m.normalTexture).toBeDefined();
  });

  it('has a sensible number of vertices for a web page', () => {
    expect(position.count).toBeGreaterThan(10_000);
    expect(position.count).toBeLessThan(200_000);
  });

  it('is longer than it is wide, with the nose on +Z as aircraft.json says (yawDeg 180 turns it forward)', () => {
    const size = position.max!.map((hi, i) => hi - position.min![i]!) as [number, number, number];
    expect(size[2]).toBeGreaterThan(size[0]); // length (z) beyond span (x)
    expect(size[0]).toBeGreaterThan(size[1]); // span beyond height (y)
    expect(spec.visual?.yawDeg).toBe(180);
  });

  it("matches the aircraft's real proportions within 10 percent (length to span)", () => {
    const [sx, , sz] = position.max!.map((hi, i) => hi - position.min![i]!) as [number, number, number];
    const modelRatio = sz / sx;
    const realRatio = spec.geometry.lengthM / spec.geometry.spanM;
    expect(Math.abs(modelRatio / realRatio - 1)).toBeLessThan(0.1);
  });

  it('places the exhaust flames at the rear and inside the aircraft length', () => {
    for (const [forward] of spec.visual!.exhaustM) {
      expect(forward).toBeLessThan(0);
      expect(forward).toBeGreaterThan(-(spec.geometry.lengthM - spec.visual!.noseToCgM));
    }
  });
});
