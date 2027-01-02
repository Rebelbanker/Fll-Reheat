import type { Camera, Object3D, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';

interface Drawable extends Object3D {
  isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean; isInstancedMesh?: boolean;
  geometry?: { attributes: Record<string, unknown>; index: unknown };
  material?: { uuid: string } | { uuid: string }[];
}

/**
 * One object for each look in the scene, hidden and out-of-view ones too: the graphics chip's program depends on the material and on what the
 * shape carries (its attributes), so two meshes that share both need it once.
 */
export function oneOfEachLook(scene: Object3D): Object3D[] {
  const seen = new Set<string>();
  const out: Object3D[] = [];
  scene.traverse((o) => {
    const d = o as Drawable;
    if (!(d.isMesh || d.isLine || d.isPoints || d.isSprite) || !d.material || !d.geometry?.attributes.position) return;
    const mats = Array.isArray(d.material) ? d.material : [d.material];
    const key = [d.type, d.isInstancedMesh, d.receiveShadow, d.geometry.index !== null, ...mats.map((m) => m.uuid), ...Object.keys(d.geometry.attributes)].join();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(o);
  });
  return out;
}

/**
 * Build the drawing programs of everything in `scene` while the loading screen is still up. Otherwise each is built the first time its object comes
 * into view, and the picture freezes meanwhile. The caller sets the render target the scene is drawn into: a program only fits one kind of target.
 */
export function prepareShaders(renderer: WebGPURenderer, scene: Scene, camera: Camera): Promise<void> {
  const wanted = new Set(oneOfEachLook(scene));
  const before: [Object3D, boolean, boolean][] = [];
  const show = new Set<Object3D>();
  for (const o of wanted) for (let p: Object3D | null = o; p && !show.has(p); p = p.parent) show.add(p);
  scene.traverse((o) => {
    if ((o as unknown as { isLight?: boolean }).isLight) return; // which lights are on is part of every program
    before.push([o, o.visible, o.frustumCulled]);
    o.visible = show.has(o) || (o.visible && !(o as Drawable).material);
    o.frustumCulled = false;
  });
  // compileAsync lists what to build before it first waits, so everything can go back straight away.
  const done = renderer.compileAsync(scene, camera);
  for (const [o, visible, culled] of before) {
    o.visible = visible;
    o.frustumCulled = culled;
  }
  return done;
}

/** Programs kept at most: past this, three.js goes back to throwing away the ones nothing uses. */
const KEEP_PROGRAMS = 600;

interface PipelinesLike { caches: Map<string, unknown>; _releasePipeline(p: unknown): void; _releaseProgram(p: unknown): void }

/**
 * Keep the drawing programs of things that are gone. Otherwise three.js throws a program away with the last object that used it, and builds it again,
 * with a freeze, when the next airfield, town or explosion of that kind turns up.
 */
export function keepPrograms(renderer: WebGPURenderer): void {
  const pipelines = (renderer as unknown as { _pipelines?: PipelinesLike })._pipelines;
  if (!pipelines?._releasePipeline || !pipelines._releaseProgram) return;
  for (const name of ['_releasePipeline', '_releaseProgram'] as const) {
    const release = pipelines[name].bind(pipelines);
    pipelines[name] = (p) => { if (pipelines.caches.size > KEEP_PROGRAMS) release(p); };
  }
}
