import { BufferAttribute, type BufferGeometry, Matrix4, Mesh, type Object3D } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Models put together from many small parts cost the processor a draw call for each part, and one more where they cast a shadow. The parts
// that never move against each other can be drawn together, one draw call for each material, and look exactly the same.

/** What must be equal for two parts to be drawn together. */
function kindOf(m: Mesh): string {
  const g = m.geometry;
  const attributes = Object.keys(g.attributes).sort().map((n) => `${n}${g.attributes[n]!.itemSize}${g.attributes[n]!.array.constructor.name}${g.attributes[n]!.normalized}`);
  return [(m.material as { uuid: string }).uuid, m.castShadow, m.receiveShadow, m.renderOrder, m.layers.mask, m.frustumCulled, ...attributes].join();
}

/** A part that may be drawn with others: a plain mesh with one material and nothing of its own that code could look for later. */
function joinable(o: Object3D): o is Mesh {
  const m = o as Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean };
  return m.isMesh === true && !m.isInstancedMesh && !m.isSkinnedMesh && !Array.isArray(m.material) && m.children.length === 0
    && Object.keys(m.geometry.morphAttributes).length === 0 && m.geometry.drawRange.count === Infinity
    && Object.values(m.geometry.attributes).every((a) => a instanceof BufferAttribute);
}

function baked(m: Mesh, toRoot: Matrix4, indexed: boolean): BufferGeometry {
  const g = m.geometry.index && !indexed ? m.geometry.toNonIndexed() : m.geometry.clone();
  g.clearGroups(); // boxes and cylinders have them, for a material on each side: they mean nothing with one material
  g.applyMatrix4(toRoot);
  if (toRoot.determinant() < 0) {
    // Mirrored: turn the triangles round, or they would be seen from behind.
    for (const a of Object.values(g.attributes)) {
      for (let i = 0; i + 2 < a.count; i += 3) {
        for (let k = 0; k < a.itemSize; k++) {
          const v = a.getComponent(i + 1, k);
          a.setComponent(i + 1, k, a.getComponent(i + 2, k));
          a.setComponent(i + 2, k, v);
        }
      }
    }
  }
  return g;
}

/**
 * Draws the fixed parts under `root` together. Whatever has a name or user data, is hidden, or that `keep` picks may be moved, shown or looked
 * for later: it stays an object of its own, and what is under it is joined within it. Call it once, when the model is complete.
 */
export function joinParts(root: Object3D, keep: (o: Object3D) => boolean = () => false): void {
  const byKind = new Map<string, Array<{ mesh: Mesh; toRoot: Matrix4 }>>();
  const own: Object3D[] = [];
  const visit = (o: Object3D, toParent: Matrix4): void => {
    for (const c of o.children) {
      if (c.name !== '' || !c.visible || Object.keys(c.userData).length > 0 || keep(c)) {
        own.push(c);
        continue;
      }
      if (c.matrixAutoUpdate) c.updateMatrix();
      const toRoot = new Matrix4().multiplyMatrices(toParent, c.matrix);
      if (joinable(c)) {
        const k = kindOf(c);
        const list = byKind.get(k);
        if (list) list.push({ mesh: c, toRoot });
        else byKind.set(k, [{ mesh: c, toRoot }]);
      } else visit(c, toRoot);
    }
  };
  visit(root, new Matrix4());
  for (const parts of byKind.values()) {
    if (parts.length < 2) continue;
    const indexed = parts.every((p) => p.mesh.geometry.index !== null && p.toRoot.determinant() > 0);
    const pieces = parts.map((p) => baked(p.mesh, p.toRoot, indexed));
    const geometry = mergeGeometries(pieces, false);
    for (const g of pieces) g.dispose();
    if (!geometry) continue;
    const first = parts[0]!.mesh;
    const joined = new Mesh(geometry, first.material);
    joined.castShadow = first.castShadow;
    joined.receiveShadow = first.receiveShadow;
    joined.renderOrder = first.renderOrder;
    joined.layers.mask = first.layers.mask;
    joined.frustumCulled = first.frustumCulled;
    for (const p of parts) p.mesh.removeFromParent();
    root.add(joined);
  }
  for (const o of own) joinParts(o, keep);
}
