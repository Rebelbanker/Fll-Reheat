// The whole-Iceland scenery (about 1.6 GB) is too big for the installer, so the app fetches it once, in parts listed in scenery.json.
// A part is checked against its SHA-256 before it is unpacked, and finished parts are remembered, so a broken download carries on
// where it stopped. The folder only counts as ready when every part is in place.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

class Scenery {
  /** @param {{dir: string, manifest: {version: string, base: string, parts: Array<{file: string, size: number, sha256: string}>}, fetch: typeof fetch, extract: (o: {file: string, cwd: string}) => Promise<void>}} o */
  constructor(o) {
    Object.assign(this, o);
    this.doneFile = path.join(this.dir, 'done.json');
    this.total = this.manifest.parts.reduce((n, p) => n + p.size, 0);
    this.running = null;
    this.abort = null;
  }

  done() {
    try {
      const d = JSON.parse(fs.readFileSync(this.doneFile, 'utf8'));
      return new Set(d.version === this.manifest.version ? d.parts : []);
    } catch { return new Set(); }
  }

  ready() {
    if (this.isReady) return true; // asked for every scenery tile, so the file is only read until the answer is yes
    const done = this.done();
    this.isReady = this.manifest.parts.every((p) => done.has(p.file));
    return this.isReady;
  }

  partPath(part) { return path.join(this.dir, `${part.file}.part`); }

  /** Bytes on disk already, for the progress bar. */
  have() {
    const done = this.done();
    let n = 0;
    for (const p of this.manifest.parts) {
      if (done.has(p.file)) n += p.size;
      else { try { n += Math.min(p.size, fs.statSync(this.partPath(p)).size); } catch { /* not begun */ } }
    }
    return n;
  }

  /** Fetches what is missing. Resolves when the scenery is ready; rejects when it stops, and can be called again to carry on. */
  start(onProgress = () => {}) {
    if (this.running) return this.running;
    this.abort = new AbortController();
    this.running = this.#run(onProgress, this.abort.signal).finally(() => { this.running = null; });
    return this.running;
  }

  stop() { this.abort?.abort(); }

  async #run(onProgress, signal) {
    fs.mkdirSync(this.dir, { recursive: true });
    await this.#checkSpace();
    for (const part of this.manifest.parts) {
      if (this.done().has(part.file)) continue;
      let failures = 0;
      for (;;) {
        try {
          await this.#fetchPart(part, onProgress, signal);
          break;
        } catch (e) {
          if (signal.aborted || e.fatal || ++failures >= 5) throw e;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** failures));
        }
      }
      await this.extract({ file: this.partPath(part), cwd: this.dir });
      const done = [...this.done(), part.file];
      fs.writeFileSync(`${this.doneFile}.tmp`, JSON.stringify({ version: this.manifest.version, parts: done }));
      fs.renameSync(`${this.doneFile}.tmp`, this.doneFile);
      fs.rmSync(this.partPath(part), { force: true });
      onProgress(this.have(), this.total);
    }
  }

  async #checkSpace() {
    const s = await fs.promises.statfs(this.dir);
    // Unpacked files are about a third larger than the download, and one part is on disk twice while it unpacks.
    const need = (this.total - this.have()) * 1.4 + 3e8;
    if (s.bavail * s.bsize < need) {
      throw Object.assign(new Error(`There is not enough free disk space. The scenery needs about ${(need / 1e9).toFixed(1)} GB.`), { fatal: true });
    }
  }

  async #fetchPart(part, onProgress, signal) {
    const file = this.partPath(part);
    let at = 0;
    try { at = fs.statSync(file).size; } catch { /* new */ }
    if (at > part.size) { fs.rmSync(file); at = 0; }
    if (at < part.size) {
      const res = await this.fetch(this.manifest.base + part.file, { headers: at ? { Range: `bytes=${at}-` } : {}, signal });
      if (!res.ok) throw new Error(`The download server answered ${res.status}.`);
      if (at && res.status !== 206) at = 0; // it sent the whole file again
      const out = fs.createWriteStream(file, { flags: at ? 'a' : 'w' });
      const failed = once(out, 'error').then(([e]) => { throw e; });
      failed.catch(() => {});
      try {
        let last = 0;
        const reader = res.body.getReader();
        // A connection that goes quiet for a minute is given up and tried again.
        const read = () => {
          let t;
          const quiet = new Promise((_, no) => { t = setTimeout(() => no(new Error('The download stopped answering.')), 60_000); });
          return Promise.race([reader.read(), quiet, failed]).finally(() => clearTimeout(t));
        };
        for (;;) {
          const { done, value } = await read().catch((e) => { reader.cancel().catch(() => {}); throw e; });
          if (done) break;
          if (!out.write(value)) await Promise.race([once(out, 'drain'), failed]);
          if (Date.now() - last > 250) { last = Date.now(); onProgress(this.have(), this.total); }
        }
      } finally {
        await new Promise((r) => { if (out.destroyed) r(); else out.end(r); });
      }
      if (fs.statSync(file).size < part.size) throw new Error('The download was cut off.');
    }
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (hash.digest('hex') !== part.sha256) {
      fs.rmSync(file);
      throw new Error('A downloaded file was damaged.');
    }
  }
}

module.exports = { Scenery };
