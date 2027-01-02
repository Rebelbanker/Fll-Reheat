import { BufferAttribute, BufferGeometry, ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, Mesh, SRGBColorSpace, Texture } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { float, mix, normalLocal, positionLocal, smoothstep, texture, uv, varying, vec3 } from 'three/tsl';
import { buildApronMesh, type Apron } from '../world/apron';
import type { WorldGrid } from '../world/grid';
import { dropAfterFirstDraw } from './gpuOnly';
import { desertTone } from './groundDetail';
import { applyPlanetCurvatureLocalNode } from './tsl/atmosphereNodes';
import type { TslVal } from './tsl/noiseNodes';
import { SNOW_SUN_GAIN } from './tsl/snowLight';

/** The land beyond the edge of a desert map, out to the horizon: one mesh, one picture, one draw (src/world/apron.ts). */
export async function makeApron(a: Apron, grid: WorldGrid, map: (x: number, y: number) => number, snowline: TslVal): Promise<Mesh> {
  const hole = { west: grid.x0, east: grid.x0 + grid.nx * grid.tileM, north: grid.y1, south: grid.y1 - grid.ny * grid.tileM };
  const m = buildApronMesh(a, hole, map);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new BufferAttribute(m.normals, 3));
  g.setAttribute('uv', new BufferAttribute(m.uvs, 2));
  g.setIndex(new BufferAttribute(m.index, 1));
  const tex = new Texture(await createImageBitmap(new Blob([a.image as BlobPart], { type: 'image/webp' }), { imageOrientation: 'flipY' }));
  tex.flipY = false;
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  const mat = new MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
  const height = varying(positionLocal.y, 'vApronH') as unknown as TslVal;
  const snow = smoothstep(snowline.sub(175.0), snowline.add(175.0), height).mul(float(1.0).sub(smoothstep(0.3, 0.6, float(1.0).sub(normalLocal.y)))).mul(0.9);
  mat.colorNode = mix(desertTone(texture(tex, uv()).rgb as unknown as TslVal), vec3(0.815, 0.87, 0.94).mul(SNOW_SUN_GAIN), snow);
  mat.positionNode = applyPlanetCurvatureLocalNode(positionLocal as unknown as TslVal);
  const mesh = new Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.name = 'apron';
  dropAfterFirstDraw(mesh, ['position', 'normal', 'uv']);
  return mesh;
}
