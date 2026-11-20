import { parseTarget, type TargetSpec } from './targetLoader';

// Every practice target in content/targets/<id>/target.json, checked when the app starts, and the web address of each one's 3D model.

const files = import.meta.glob('../../content/targets/*/target.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const models = import.meta.glob('../../content/targets/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

let library: Map<string, TargetSpec> | null = null;

export function targetLibrary(): Map<string, TargetSpec> {
  if (library) return library;
  const out = new Map<string, TargetSpec>();
  for (const [path, raw] of Object.entries(files)) {
    const folder = path.split('/').slice(-2, -1)[0]!;
    const t = parseTarget(raw, `The target file content/targets/${folder}/target.json`);
    if (t.id !== folder) throw new Error(`The target file in content/targets/${folder}/ has the id "${t.id}"; the id must match the folder name.`);
    out.set(t.id, t);
  }
  library = out;
  return out;
}

/** Web address of a target's 3D model, or null if it has none. */
export function targetModelUrl(t: TargetSpec): string | null {
  if (!t.visual) return null;
  const hit = Object.entries(models).find(([p]) => p.endsWith(`/targets/${t.id}/${t.visual!.model}`));
  return hit ? hit[1] : null;
}
