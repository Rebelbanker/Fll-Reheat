// Every world data file is a small .js file that calls __sf2w("key", "base64"). A <script> tag can load such a file from disk
// when the game page is opened by double-click (file://), where fetch() of a data file is blocked by the browser. The same
// loader also works from a web server, so there is one code path. Missing files (open-sea tiles) simply load as null.

export interface BlobSource {
  /** Bytes of a world file, e.g. "h/h_7_24.js", or null if there is no such file. */
  fetchBlob(path: string): Promise<Uint8Array | null>;
}

declare global {
  // eslint-disable-next-line no-var
  var __sf2w: ((key: string, base64: string) => void) | undefined;
}

export function base64ToBytes(b64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (native) return native.call(Uint8Array, b64);
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Inflate a zlib stream (what Python's zlib.compress writes) with the browser's, or Node's, built-in decompressor. */
export async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser is too old to unpack the world files (no DecompressionStream). Use a current Chrome, Edge, Safari or Firefox.');
  }
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Gives a buffer's memory back at once. Without this Chrome keeps hundreds of MB of used-up loading buffers until it next tidies up, minutes later. */
export function freeBytes(bytes: Uint8Array): void {
  (bytes.buffer as ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }).transfer?.(0);
}

/**
 * Inflates straight into `out`, piece by piece, so a big file never sits in memory twice. False when the size does not match; `out` is then partly written.
 */
export async function inflateInto(bytes: Uint8Array, out: Uint8Array): Promise<boolean> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return at === out.length;
    if (at + value.length > out.length) {
      await reader.cancel();
      return false;
    }
    out.set(value, at);
    at += value.length;
    freeBytes(value);
  }
}

/** Loads world files by injecting <script> tags. `base` is the folder that holds index.js, e.g. "./world/". */
export class ScriptBlobSource implements BlobSource {
  private pending = new Map<string, Array<(b64: string | null) => void>>();
  private inFlight = new Map<string, Promise<Uint8Array | null>>();

  constructor(private base: string) {
    if (!globalThis.__sf2w) {
      globalThis.__sf2w = (key, b64) => this.deliver(key, b64);
    } else {
      const previous = globalThis.__sf2w;
      globalThis.__sf2w = (key, b64) => {
        this.deliver(key, b64);
        previous(key, b64);
      };
    }
  }

  private deliver(key: string, b64: string | null): void {
    const waiting = this.pending.get(key);
    if (!waiting) return;
    this.pending.delete(key);
    for (const f of waiting) f(b64);
  }

  fetchBlob(path: string): Promise<Uint8Array | null> {
    const existing = this.inFlight.get(path);
    if (existing) return existing;
    const key = path.slice(path.lastIndexOf('/') + 1).replace(/\.js$/, '');
    const promise = new Promise<Uint8Array | null>((resolve) => {
      const waiting = this.pending.get(key) ?? [];
      waiting.push((b64) => resolve(b64 === null ? null : base64ToBytes(b64)));
      this.pending.set(key, waiting);
      const script = document.createElement('script');
      script.async = true;
      script.src = this.base + path;
      script.onload = () => {
        script.remove();
        this.deliver(key, null); // the file ran but never called __sf2w
      };
      script.onerror = () => {
        script.remove();
        this.deliver(key, null);
      };
      document.head.appendChild(script);
    }).finally(() => this.inFlight.delete(path));
    this.inFlight.set(path, promise);
    return promise;
  }
}

/** Reads the same files straight from a folder on disk. Used by tests and tools running in Node. */
export class FileBlobSource implements BlobSource {
  constructor(private dir: string) {}

  async fetchBlob(path: string): Promise<Uint8Array | null> {
    const { readFile } = await import('node:fs/promises');
    let text: string;
    try {
      text = await readFile(`${this.dir}/${path}`, 'utf8');
    } catch {
      return null;
    }
    const start = text.indexOf('","') + 3;
    return base64ToBytes(text.slice(start, text.lastIndexOf('"')));
  }
}
