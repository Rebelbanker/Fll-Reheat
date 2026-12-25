import { cleanPath, type ModFile } from './modFiles';

// Reads a .zip (what most mods are shared as) without any library: the list of files at its end, and the browser's own decompressor.

const MAX_FILES = 20_000;
const MAX_UNPACKED_BYTES = 2 * 1024 * 1024 * 1024;

async function inflateRaw(bytes: Uint8Array, expected: number, name: string): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const out = new Uint8Array(expected);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > expected) {
      void reader.cancel();
      throw new Error(`"${name}" in the zip is bigger than the zip says.`);
    }
    out.set(value, at);
    at += value.length;
  }
  if (at !== expected) throw new Error(`"${name}" in the zip is damaged.`);
  return out;
}

export function readZip(zip: Uint8Array): ModFile[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('This is not a zip file, or it is damaged.');
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) throw new Error('This zip is too big to read here. Unpack it into the mods folder instead.');
  if (count > MAX_FILES) throw new Error('This zip holds too many files.');
  const files: ModFile[] = [];
  let total = 0;
  try {
    for (let i = 0; i < count; i++) {
      if (v.getUint32(at, true) !== 0x02014b50) throw new RangeError();
      const flags = v.getUint16(at + 8, true);
      const method = v.getUint16(at + 10, true);
      const packed = v.getUint32(at + 20, true);
      const size = v.getUint32(at + 24, true);
      const nameLen = v.getUint16(at + 28, true);
      const skip = v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
      const local = v.getUint32(at + 42, true);
      const nameBytes = zip.subarray(at + 46, at + 46 + nameLen);
      const raw = new TextDecoder(flags & 0x800 ? 'utf-8' : 'windows-1252').decode(nameBytes);
      at += 46 + nameLen + skip;
      const path = cleanPath(raw);
      if (!path || raw.endsWith('/') || raw.endsWith('\\')) continue;
      total += size;
      if (total > MAX_UNPACKED_BYTES) throw new Error('This zip is too big once unpacked.');
      files.push({
        path,
        size,
        read: async () => {
          if (flags & 1) throw new Error(`"${path}" is locked with a password.`);
          const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
          const body = zip.subarray(start, start + packed);
          if (method === 0) return body.slice();
          if (method === 8) return inflateRaw(body, size, path);
          throw new Error(`"${path}" is packed in a way the game cannot read. Unpack the zip into the mods folder instead.`);
        },
      });
    }
  } catch (e) {
    if (e instanceof RangeError) throw new Error('This zip is damaged.');
    throw e;
  }
  return files;
}
