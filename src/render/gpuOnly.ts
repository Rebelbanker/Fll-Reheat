// Data the processor no longer needs once the graphics chip has it. Three.js keeps its copy for as long as the texture or geometry lives.
import type { BufferAttribute, BufferGeometry, DataTexture, Mesh } from 'three';

/** Lets go of a picture's bytes after the upload. Only for pictures that nothing reads, changes or clones afterwards. */
export function dropAfterUpload(tex: DataTexture): void {
  tex.onUpdate = () => {
    (tex.image as { data: unknown }).data = null;
    tex.onUpdate = null;
  };
}

/** Lets go of these attributes' arrays once the mesh has been drawn. Only for meshes that stay as they are and that nothing else reads (ray tests, draping). */
export function dropAfterFirstDraw(mesh: Mesh, names: readonly string[]): void {
  const own = mesh.onAfterRender;
  mesh.onAfterRender = () => {
    for (const name of names) {
      const a = (mesh.geometry as BufferGeometry).getAttribute(name) as BufferAttribute;
      a.array = new (a.array.constructor as Float32ArrayConstructor)(0); // `count` is kept apart from the array
    }
    mesh.onAfterRender = own;
  };
}
