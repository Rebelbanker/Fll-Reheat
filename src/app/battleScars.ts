import { compass, leavesNothing, roadside, type SortieReport } from '../campaign/engine';
import { isCivilShip, type BombCrater, type CombatTarget, type GroundTarget, type Vec3 } from '../sim';

// What a flight leaves on the ground for the next one to find (ADR-078): see campaign/scars.ts for how it is kept and render/scarView.ts for how
// it looks.

type Scars = NonNullable<SortieReport['scars']>;

export interface ScarScene {
  ground: ReadonlyArray<GroundTarget>;
  craters: ReadonlyArray<BombCrater>;
  aircraft: ReadonlyArray<CombatTarget>;
  /** Where the player's own jet crashed, if it did. */
  playerCrash: Vec3 | null;
  groundAt: (x: number, y: number) => number;
  /** The airfield whose paving this is, or null. */
  fieldAt: (x: number, y: number) => string | null;
}

/** A ship that goes down this near to land comes to rest on the bottom with her upperworks out of the water; further out she is gone. */
const SHALLOWS_M = 1500;
/** Land, not water. */
const DRY_M = 0.3;

export function collectScars(s: ScarScene): Scars {
  const out: Scars = [];
  const put = (t: string, x: number, y: number, a: number, u?: string): void => {
    const f = s.fieldAt(x, y);
    out.push({ t, x: Math.round(x), y: Math.round(y), a, ...(u ? { u } : {}), ...(f ? { f } : {}) });
  };
  // A runway weapon leaves dozens of small holes: every other one is kept, so that they don't push out the rest.
  let small = 0;
  for (const c of s.craters) {
    if (c.paved && c.r < 3 && small++ % 2) continue;
    put('crater', c.pos.x, c.pos.y, c.r);
    if (c.paved) out[out.length - 1]!.p = true;
  }
  for (const g of s.ground) {
    if (!g.destroyed || g.bridge || g.type.scoring || leavesNothing(g.type.id)) continue;
    const { x, y, z } = g.pos;
    const h = s.groundAt(x, y);
    if (g.type.kind === 'ship') {
      if (!isCivilShip(g) && nearLand(s, x, y)) put(g.type.id, x, y, compass(g.headingRad), g.uid);
      continue;
    }
    if (h < DRY_M || g.swimming || z - h > 1.5) continue;
    const p = g.roadTrack && !g.offroad ? roadside(x, y, g.headingRad, g.uid) : g.pos;
    put(g.type.id, p.x, p.y, compass(g.headingRad), g.uid);
  }
  const falls = s.aircraft.filter((t) => t.down && !t.landed).map((t) => t.entity.pos);
  if (s.playerCrash) falls.push(s.playerCrash);
  for (const p of falls) if (s.groundAt(p.x, p.y) >= DRY_M) put('crash', p.x, p.y, Math.abs(Math.round(p.x * 7 + p.y * 13)) % 360);
  return out;
}

function nearLand(s: ScarScene, x: number, y: number): boolean {
  for (let r = 250; r <= SHALLOWS_M; r += 250) {
    for (let k = 0; k < 16; k++) if (s.groundAt(x + r * Math.sin((k * Math.PI) / 8), y + r * Math.cos((k * Math.PI) / 8)) > DRY_M) return true;
  }
  return false;
}
