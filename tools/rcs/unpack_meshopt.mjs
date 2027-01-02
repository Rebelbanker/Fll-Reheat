// Decompress a gzip + EXT_meshopt_compression .glb into a plain uncompressed standard .glb on stdout (or <out.glb>).
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

await MeshoptDecoder.ready;

const inPath = process.argv[2];
if (!inPath) {
  console.error('Usage: node tools/rcs/unpack_meshopt.mjs <in.glb> [out.glb]');
  process.exit(1);
}

let raw = readFileSync(inPath);
if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);

const magic = raw.readUInt32LE(0);
if (magic !== 0x46546c67) throw new Error(`${inPath}: not a GLB file`);
const jlen = raw.readUInt32LE(12);
const j = JSON.parse(raw.subarray(20, 20 + jlen).toString('utf8'));
const bin = raw.subarray(28 + jlen);

const chunks = [];
let offset = 0;
const views = [];

for (const bv of j.bufferViews ?? []) {
  while (offset % 4) {
    chunks.push(Buffer.alloc(1));
    offset++;
  }
  const mc = bv.extensions?.EXT_meshopt_compression;
  let bytes;
  if (mc) {
    const srcStart = mc.byteOffset ?? 0;
    const src = new Uint8Array(bin.buffer, bin.byteOffset + srcStart, mc.byteLength);
    bytes = new Uint8Array(mc.count * mc.byteStride);
    MeshoptDecoder.decodeGltfBuffer(bytes, mc.count, mc.byteStride, src, mc.mode, mc.filter ?? 'NONE');
  } else {
    const srcStart = bv.byteOffset ?? 0;
    bytes = bin.subarray(srcStart, srcStart + bv.byteLength);
  }
  const nextBv = {
    buffer: 0,
    byteOffset: offset,
    byteLength: bytes.byteLength,
    ...(bv.target !== undefined ? { target: bv.target } : {}),
    ...(mc?.byteStride !== undefined && bv.byteStride === undefined ? {} : {}),
  };
  if (bv.byteStride !== undefined) nextBv.byteStride = bv.byteStride;
  views.push(nextBv);
  chunks.push(Buffer.from(bytes));
  offset += bytes.byteLength;
}

while (offset % 4) {
  chunks.push(Buffer.alloc(1));
  offset++;
}

j.bufferViews = views;
j.buffers = [{ byteLength: offset }];
for (const k of ['extensionsUsed', 'extensionsRequired']) {
  if (Array.isArray(j[k])) {
    j[k] = j[k].filter((x) => x !== 'EXT_meshopt_compression');
    if (j[k].length === 0) delete j[k];
  }
}

let jsonStr = JSON.stringify(j);
while (Buffer.byteLength(jsonStr) % 4) jsonStr += ' ';
const jsBuf = Buffer.from(jsonStr, 'utf8');
const header = Buffer.alloc(20);
const binHdr = Buffer.alloc(8);
header.write('glTF', 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(28 + jsBuf.length + offset, 8);
header.writeUInt32LE(jsBuf.length, 12);
header.write('JSON', 16);
binHdr.writeUInt32LE(offset, 0);
binHdr.write('BIN\0', 4);

const out = Buffer.concat([header, jsBuf, binHdr, ...chunks]);
const outPath = process.argv[3];
if (outPath) writeFileSync(outPath, out);
else process.stdout.write(out);
