// Makes Blender models (.glb) smaller with EXT_meshopt_compression, then gzip. Everything stays plain 32-bit floats once read, so the loader only needs the decoder and the unzip.
// node tools/pack-models.mjs <in folder> <out folder>    (every .glb below the first folder, same names in the second)
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { MeshoptEncoder as E } from 'meshoptimizer';
await E.ready;
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
// Bits kept: places to about a millimetre on a vehicle (a 16th of that share on a ship), directions to half a degree, picture places to a quarter pixel.
const BITS = { POSITION: 15, NORMAL: 8, TEXCOORD_0: 13 };
export function packGlb(d) {
  const n = d.readUInt32LE(12), j = JSON.parse(d.subarray(20, 20 + n).toString()), bin = d.subarray(28 + n);
  const views = [], out = []; let at = 0, plain = 0;
  const bytes = (a) => { const v = j.bufferViews[a.bufferView], s = (v.byteOffset ?? 0) + (a.byteOffset ?? 0); return bin.subarray(s, s + v.byteLength); };
  const add = (raw, rest) => { while (at % 4) { out.push(Buffer.alloc(1)); at++; } out.push(Buffer.from(raw)); views.push(rest(at, raw.length)); at += raw.length; return views.length - 1; };
  const coded = (raw, count, stride, mode, target, filter = 'NONE') => add(E.encodeGltfBuffer(raw, count, stride, mode), (o, len) => {
    const v = { buffer: 1, byteOffset: plain, byteLength: count * stride, target, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: o, byteLength: len, byteStride: stride, count, mode, ...(filter !== 'NONE' ? { filter } : {}) } } };
    plain += Math.ceil((count * stride) / 4) * 4; return v; });
  for (const i of j.images ?? []) { const v = j.bufferViews[i.bufferView]; i.bufferView = add(bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength), (o, len) => ({ buffer: 0, byteOffset: o, byteLength: len })); }
  for (const m of j.meshes) for (const p of m.primitives) {
    const ia = j.accessors[p.indices], ib = Buffer.from(bytes(ia)), old = ia.componentType === 5123 ? new Uint16Array(ib.buffer, ib.byteOffset, ia.count) : new Uint32Array(ib.buffer, ib.byteOffset, ia.count);
    const ix = Uint32Array.from(old), [remap, count] = E.reorderMesh(ix, true, true);
    const wide = count > 65535, ni = wide ? ix : Uint16Array.from(ix);
    ia.componentType = wide ? 5125 : 5123; ia.bufferView = coded(new Uint8Array(ni.buffer), ix.length, wide ? 4 : 2, 'TRIANGLES', 34963);
    for (const [name, k] of Object.entries(p.attributes)) {
      const a = j.accessors[k], stride = SIZE[a.type] * (a.componentType === 5126 ? 4 : a.componentType === 5123 ? 2 : 1), src = bytes(a), dst = new Uint8Array(count * stride);
      for (let i = 0; i < a.count; i++) if (remap[i] !== 0xffffffff) dst.set(src.subarray(i * stride, (i + 1) * stride), remap[i] * stride);
      const exp = a.componentType === 5126;
      a.count = count; a.bufferView = coded(exp ? E.encodeFilterExp(new Float32Array(dst.buffer), count, stride, BITS[name] ?? 12, name === 'TEXCOORD_0' ? 'SharedComponent' : 'SharedVector') : dst, count, stride, 'ATTRIBUTES', 34962, exp ? 'EXPONENTIAL' : 'NONE');
    }
  }
  j.bufferViews = views; while (at % 4) { out.push(Buffer.alloc(1)); at++; }
  j.buffers = [{ byteLength: at }, { byteLength: plain, extensions: { EXT_meshopt_compression: { fallback: true } } }];
  for (const k of ['extensionsUsed', 'extensionsRequired']) j[k] = [...new Set([...(j[k] ?? []), 'EXT_meshopt_compression'])];
  let s = JSON.stringify(j); while (Buffer.byteLength(s) % 4) s += ' '; const js = Buffer.from(s), h = Buffer.alloc(20), b = Buffer.alloc(8);
  h.write('glTF'); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + js.length + at, 8); h.writeUInt32LE(js.length, 12); h.write('JSON', 16); b.writeUInt32LE(at, 0); b.write('BIN\0', 4);
  return Buffer.concat([h, js, b, ...out]);
}
if (process.argv[3]) {
  const [from, to] = process.argv.slice(2); let a = 0, b = 0, k = 0;
  for (const f of readdirSync(from, { recursive: true }).filter((x) => String(x).endsWith('.glb'))) { const d = readFileSync(join(from, f)), r = gzipSync(packGlb(d), { level: 9 }); mkdirSync(dirname(join(to, f)), { recursive: true }); writeFileSync(join(to, f), r); a += d.length; b += r.length; k++; }
  console.log(`${k} models: ${(a / 1e6).toFixed(1)} MB to ${(b / 1e6).toFixed(1)} MB`);
}
