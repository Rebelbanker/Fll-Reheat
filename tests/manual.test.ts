import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// tsr2manual.html is made by `npm run manual`. When this fails, a key, a switch or the manual's words changed: run that and look at the page.

describe('the aircrew manual', () => {
  it('explains every key and switch that works, and is up to date', () => {
    const made = join(mkdtempSync(join(tmpdir(), 'manual-')), 'manual.html');
    execFileSync(process.execPath, ['tools/manual/build-manual.mjs', made]);
    expect(readFileSync('tsr2manual.html', 'utf8') === readFileSync(made, 'utf8'), 'tsr2manual.html is out of date: npm run manual').toBe(true);
  });
});
