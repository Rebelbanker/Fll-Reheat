import { Vector2 } from 'three';
import { uniform } from 'three/tsl';

/**
 * Shared by every ground shader: how much finer than its own pixels the world must read its textures. 1 when the world is drawn at the
 * screen's size. When it is drawn smaller and rebuilt to full size over several frames (TemporalAA upscaling), textures are read as if the
 * pixels were already the small final ones; otherwise the rebuilt picture could never be sharper than the small one.
 */
export const renderScaleUniforms = {
  mip: uniform(1),
  /** How far temporal anti-aliasing has nudged this frame's world picture, as a share of its size (x right, y down). Ready-made pictures laid into the world must be moved by it too. */
  nudge: uniform(new Vector2()),
};

