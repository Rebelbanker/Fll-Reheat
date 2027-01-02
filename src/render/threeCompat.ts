// three.js r188: an InstancedMesh's own matrix is now applied before `material.positionNode`, which then overwrites it (every instance lands on the
// mesh's origin). Up to r180 the node came first and the matrix after it, and the game's instanced materials are written for that order. This keeps it.
import { float, instancedMesh, normalView, positionLocal, positionViewDirection, roughness, subBuild } from 'three/tsl';
import { HemisphereLightNode, NodeMaterial, PhysicalLightingModel } from 'three/webgpu';

type Setup = (this: { positionNode: unknown }, builder: { object: { isInstancedMesh?: boolean; instanceMatrix?: { isInstancedBufferAttribute?: boolean } } }) => unknown;
const proto = NodeMaterial.prototype as unknown as { setupPosition: Setup };
const original = proto.setupPosition;
proto.setupPosition = function (builder) {
  const { object } = builder;
  if (this.positionNode === null || !object.isInstancedMesh || object.instanceMatrix?.isInstancedBufferAttribute !== true) return original.call(this, builder);
  (positionLocal as unknown as { assign(n: unknown): void }).assign((subBuild as unknown as (n: unknown, name: string, type: string) => unknown)(this.positionNode, 'POSITION', 'vec3'));
  (instancedMesh as unknown as (o: unknown) => unknown)(object);
  return positionLocal;
};

// r188 also changed two parts of the lighting: the hemisphere light now reflects in every surface (black cockpit parts turn grey), and ambient occlusion
// is weaker on bright surfaces (folds in snowy hills flatten). Both switches below put back what the game's light was tuned with. `?newlight=1` keeps r188's.
const keepOldLight = typeof location === 'undefined' || !/[?&]newlight=1/.test(location.search);
if (keepOldLight) {
  type Ctx = { context: Record<string, never> & { ambientOcclusion: unknown; reflectedLight: Record<string, { mulAssign(n: unknown): void }>; lightingModel: { indirectRadiance?: unknown } } };
  const hemi = HemisphereLightNode.prototype as unknown as { setup(b: Ctx): unknown };
  const hemiSetup = hemi.setup;
  hemi.setup = function (b) {
    const model = b.context.lightingModel;
    model.indirectRadiance = () => undefined;
    try { return hemiSetup.call(this, b); } finally { delete model.indirectRadiance; }
  };
  const phys = PhysicalLightingModel.prototype as unknown as { indirectDiffuse(b: Ctx): void; ambientOcclusion(b: Ctx): void; clearcoat: boolean; clearcoatSpecularIndirect: { mulAssign(n: unknown): void } };
  const diffuse = phys.indirectDiffuse;
  phys.indirectDiffuse = function (b) {
    const ao = b.context.ambientOcclusion;
    b.context.ambientOcclusion = float(1);
    try { diffuse.call(this, b); } finally { b.context.ambientOcclusion = ao; }
  };
  phys.ambientOcclusion = function (b) {
    const ao = b.context.ambientOcclusion as any;
    const nv = (normalView as any).dot(positionViewDirection).clamp();
    const spec = ao.sub(nv.add(ao).pow((roughness as any).mul(-16).oneMinus().negate().exp2()).oneMinus()).clamp();
    if (this.clearcoat) this.clearcoatSpecularIndirect.mulAssign(ao);
    b.context.reflectedLight.indirectDiffuse!.mulAssign(ao);
    b.context.reflectedLight.indirectSpecular!.mulAssign(spec);
  };
}
