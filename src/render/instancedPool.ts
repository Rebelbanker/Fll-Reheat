// One instanced draw that grows with what is near the aircraft (fences, wires, the shade under rocks).
import { BufferGeometry, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, type Material } from 'three';

/** A growing instanced draw: `floats` numbers per item, in vec4 attributes a0, a1, ... */
export class InstancedPool {
  readonly mesh: Mesh;
  private geo!: InstancedBufferGeometry;
  private cap = 0;
  constructor(private shape: BufferGeometry, material: Material, private floats: number, cap: number) {
    this.mesh = new Mesh(shape, material);
    this.mesh.frustumCulled = false;
    this.grow(cap);
  }

  private grow(cap: number): void {
    this.geo?.dispose();
    this.cap = cap;
    this.geo = new InstancedBufferGeometry();
    this.geo.setIndex(this.shape.getIndex());
    for (const name of ['position', 'normal', 'color']) if (this.shape.hasAttribute(name)) this.geo.setAttribute(name, this.shape.getAttribute(name));
    for (let k = 0; k < this.floats / 4; k++) this.geo.setAttribute(`a${k}`, new InstancedBufferAttribute(new Float32Array(cap * 4), 4));
    this.geo.instanceCount = 0;
    this.mesh.geometry = this.geo;
  }

  /** Items hold world positions; `ox`, `oz` is the middle they are moved to, and `move` lists which floats are x and z. */
  set(parts: readonly Float32Array[], ox: number, oz: number, move: ReadonlyArray<readonly [number, number]>): void {
    const n = parts.reduce((sum, p) => sum + p.length, 0) / this.floats;
    if (n > this.cap) this.grow(Math.max(this.cap * 2, n));
    const attrs = Array.from({ length: this.floats / 4 }, (_, k) => this.geo.getAttribute(`a${k}`) as InstancedBufferAttribute);
    let i = 0;
    for (const p of parts) {
      for (let o = 0; o < p.length; o += this.floats, i++) {
        for (let k = 0; k < attrs.length; k++) for (let q = 0; q < 4; q++) attrs[k]!.array[i * 4 + q] = p[o + k * 4 + q]!;
        for (const [x, z] of move) {
          attrs[x >> 2]!.array[i * 4 + (x & 3)]! -= ox;
          attrs[z >> 2]!.array[i * 4 + (z & 3)]! -= oz;
        }
      }
    }
    for (const a of attrs) {
      a.clearUpdateRanges();
      if (n > 0) a.addUpdateRange(0, n * 4);
      a.needsUpdate = true;
    }
    this.geo.instanceCount = n;
    this.mesh.position.set(ox, 0, oz);
    this.mesh.visible = n > 0;
  }

  get count(): number {
    return this.mesh.visible ? this.geo.instanceCount : 0;
  }
}
