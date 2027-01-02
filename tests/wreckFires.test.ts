import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';

// A damaged file would go unnoticed: the game would quietly draw the older glowing puffs.
it('has a whole set of fire pictures', () => {
  let bytes = 0;
  for (let size = 2048; size >= 64; size /= 2) bytes += size * size * 2;
  expect(inflateSync(readFileSync('content/fx/fires.bin')).length).toBe(bytes);
});
