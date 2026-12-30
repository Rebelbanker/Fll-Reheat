import { resolveFit, type CountermeasureFit, type CountermeasureFitSpec, type CountermeasureSpec } from '../sim/countermeasures';
import { parseCountermeasure } from './countermeasureLoader';

// Every flare and chaff cartridge in content/countermeasures/<id>/countermeasure.json, checked once. One folder per cartridge, like weapons.

const files = import.meta.glob('../../content/countermeasures/*/countermeasure.json', { eager: true, import: 'default' }) as Record<string, unknown>;

let library: Map<string, CountermeasureSpec> | null = null;

export function countermeasureLibrary(): Map<string, CountermeasureSpec> {
  if (library) return library;
  const out = new Map<string, CountermeasureSpec>();
  for (const [path, raw] of Object.entries(files)) {
    const folder = path.split('/').slice(-2, -1)[0]!;
    const c = parseCountermeasure(raw, `The countermeasure file content/countermeasures/${folder}/countermeasure.json`);
    if (c.id !== folder) throw new Error(`The countermeasure file in content/countermeasures/${folder}/ has the id "${c.id}"; the id must match the folder name.`);
    out.set(c.id, c);
  }
  library = out;
  return out;
}

/** An aircraft's or target's dispensers with their cartridges looked up (undefined if it carries none). */
export function fitFor(fit: CountermeasureFitSpec | undefined, owner: string): CountermeasureFit | undefined {
  return fit ? resolveFit(fit, countermeasureLibrary(), owner) : undefined;
}
