import { DirectionalLight } from 'three';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { describe, expect, it } from 'vitest';
import { GroundAwareCsmNode } from '../src/render/sunShadow';

// GroundAwareCsmNode leans on private parts of three.js. If an upgrade renames them, cloud and hill shadows would silently stop at the last cascade again.
describe('ground-aware cascaded shadows', () => {
  it('finds the three.js internals it overrides', () => {
    const node = new GroundAwareCsmNode(new DirectionalLight(), { cascades: 2 }) as unknown as Record<string, unknown>;
    expect(node.camera).toBeNull();
    expect(Array.isArray(node._shadowNodes)).toBe(true);
    expect(typeof node._init).toBe('function');
    expect(node.setup).not.toBe(CSMShadowNode.prototype.setup);
  });
});
