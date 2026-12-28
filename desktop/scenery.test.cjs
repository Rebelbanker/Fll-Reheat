// The scenery download: a cut connection carries on where it stopped, and a damaged file never counts as ready.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Scenery } = require('./scenery.cjs');

const bytes = Buffer.alloc(300_000, 'reheat');
const sha256 = createHash('sha256').update(bytes).digest('hex');

async function withServer(handler, run) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scenery-'));
  const unpacked = [];
  const scenery = new Scenery({
    dir, fetch, extract: async ({ file }) => { unpacked.push(fs.readFileSync(file)); },
    manifest: { version: '1', base: `http://127.0.0.1:${server.address().port}/`, parts: [{ file: 'a.tgz', size: bytes.length, sha256 }] },
  });
  try { await run(scenery, unpacked); } finally { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true }); }
}

test('a cut download carries on from where it stopped', async () => {
  const ranges = [];
  await withServer((req, res) => {
    ranges.push(req.headers.range);
    const at = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
    res.writeHead(at ? 206 : 200);
    if (ranges.length === 1) { res.write(bytes.subarray(0, 100_000)); setTimeout(() => res.destroy(), 200); } else res.end(bytes.subarray(at));
  }, async (scenery, unpacked) => {
    assert.equal(scenery.ready(), false);
    await scenery.start();
    assert.equal(ranges[1], 'bytes=100000-');
    assert.ok(unpacked[0].equals(bytes));
    assert.equal(scenery.ready(), true);
  });
});

test('a damaged file is never unpacked, and stopping leaves it not ready', async () => {
  await withServer((_req, res) => { res.writeHead(200); res.end(Buffer.alloc(bytes.length, 'x')); }, async (scenery, unpacked) => {
    const run = scenery.start();
    setTimeout(() => scenery.stop(), 500);
    await assert.rejects(run);
    assert.equal(unpacked.length, 0);
    assert.equal(scenery.ready(), false);
  });
});
