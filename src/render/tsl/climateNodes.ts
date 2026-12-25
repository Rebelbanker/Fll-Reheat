import { Color } from 'three';
import { uniform } from 'three/tsl';
import type { ClimatePreset } from '../../sim';

// Shared TSL Theater Climate & Winter PBR Uniforms.
// Driven dynamically by the active ClimatePreset (`src/sim/season.ts`) so terrains, lakes, roads,
// airfields, and buildings adapt automatically across expansion packs with zero hardcoded theater logic.

export const climateTslUniforms = {
  /** 0..1 wind-glazed ice crust & sunlit snow-crystal sparkle intensity. */
  winterCrust: uniform(0),
  /** 0..1 inland lake ice glaze & freeze cover fraction. */
  lakeFreeze: uniform(0),
  /** 0..1 snow dusting on building roofs. */
  roofSnow: uniform(0),
  /** 0..1 plowed snow & slush berms along road & runway shoulders. */
  roadSnow: uniform(0),
  /** 0..1 summer glacier meltwater channel intensity (muted near 0 in winter/spring). */
  glacierMelt: uniform(1),
  /** 0..1 high-albedo ground bounce strength for indirect shadow fill. */
  snowBounce: uniform(0),
};

/** Push all visual PBR parameters from a ClimatePreset into shared TSL GPU uniforms. */
export function applyClimateTslUniforms(preset: ClimatePreset): void {
  climateTslUniforms.winterCrust.value = preset.winterCrust;
  climateTslUniforms.lakeFreeze.value = preset.lakeFreeze;
  climateTslUniforms.roofSnow.value = preset.roofSnow;
  climateTslUniforms.roadSnow.value = preset.roadSnowShoulder;
  climateTslUniforms.glacierMelt.value = preset.glacierMeltwater;
  const avgBounce = (preset.groundBounceColor[0] + preset.groundBounceColor[1] + preset.groundBounceColor[2]) / 3;
  climateTslUniforms.snowBounce.value = Math.max(0, Math.min(1, (avgBounce - 0.32) / 0.42));
}

/** Convert a ClimatePreset's RGB ground-bounce tuple into a Three.js Color. */
export function climateBounceThreeColor(preset: ClimatePreset, out = new Color()): Color {
  return out.setRGB(preset.groundBounceColor[0], preset.groundBounceColor[1], preset.groundBounceColor[2]);
}
