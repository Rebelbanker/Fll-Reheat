/**
 * Draw targets that are being replaced (a resolution change, bloom or AO switched on or off) are not destroyed on the spot.
 * A bind group the GPU has not finished with can still point at the old picture, and destroying it makes the next submit fail
 * ("Buffer used in submit while destroyed"), which in flight showed up as the whole game freezing when a setting was changed.
 * They are handed in here instead and destroyed a few frames later, once nothing can be using them any more.
 */
interface Disposable {
  dispose(): void;
}

/** Frames to wait before destroying a replaced target (the GPU runs up to two or three frames behind the page). */
export const RETIRE_FRAMES = 4;

const waiting: { item: Disposable; frames: number }[] = [];

/** Keep `item` alive for a few more frames, then dispose it. */
export function retireTarget(item: Disposable | null | undefined): void {
  if (item) waiting.push({ item, frames: RETIRE_FRAMES });
}

/** Call once per frame: counts down and destroys what has waited long enough. */
export function flushRetired(): void {
  for (let i = waiting.length - 1; i >= 0; i--) {
    const w = waiting[i]!;
    if (--w.frames > 0) continue;
    waiting.splice(i, 1);
    w.item.dispose();
  }
}

/** Targets still waiting to be destroyed (for the tests). */
export function retiredCount(): number {
  return waiting.length;
}
