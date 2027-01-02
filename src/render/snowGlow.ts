import { DataTexture, HalfFloatType, DataUtils, NearestFilter, RGBAFormat, Vector4 } from 'three';
import { clamp, float, max, mix, uniformTexture, uniform, vec2, vec3 } from 'three/tsl';
import { groundBrightness, makeGroundBrightnessMap, readGroundBrightness, type GroundBrightnessMap } from '../world/groundBrightness';
import { multiScatterTable } from './skyModel';
import { SKY_VIEW_ALBEDO } from './sky';
import { texBilinearLod0Rect, type TslVal } from './tsl/noiseNodes';

/**
 * Snow throws most of the light that falls on it back up. The base of a cloud over snow is therefore bright and white and over dark sea or lava
 * grey and blue (whalers steered by it: ice blink and water sky), and the walls of houses, the undersides of aircraft and the shaded sides of
 * rocks are lit from below. `SnowGlow` keeps one coarse map of how light the ground is and hands it to the clouds and to the scene's ground light.
 */
const N = 128;
const blank = new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType);
blank.needsUpdate = true;
const mapNode = uniformTexture(blank);
/** xy = the camera's place on the map (0..1), zw = 1 / the map's size in metres. */
const place = uniform(new Vector4(0.5, 0.5, 0, 0));
const on = uniform(0);

/** Tint of the sky and ground light on a cloud's underside for a view ray `d` (east, north, up) from `camAlt`: one look at the ground below the cloud. */
export function cloudUnderlight(d: TslVal, camAlt: TslVal): TslVal {
  const plain = vec3(0.72, 0.80, 0.92);
  // The place where the ray passes 1,200 m, about the height of a North Atlantic cloud base; looking down it does not matter, no base is seen.
  const t = clamp(max(float(1200.0).sub(camAlt), 0.0).div(max(d.z, 0.004)), 0.0, 90000.0);
  const uv = place.xy.add(d.xy.mul(t).mul(place.zw));
  const ground = texBilinearLod0Rect(mapNode, clamp(vec2(uv), 0.0, 1.0), N, N).r;
  return mix(plain, mix(vec3(0.60, 0.68, 0.80), vec3(1.00, 1.02, 1.05), clamp(ground.sub(0.06).div(0.62), 0.0, 1.0)), on);
}

export class SnowGlow {
  private map: GroundBrightnessMap;

  constructor(heightAt: (x: number, north: number) => number, bounds: { west: number; east: number; south: number; north: number }, private snowlineM: number, drab: number) {
    this.map = makeGroundBrightnessMap((x, n) => groundBrightness(heightAt(x, n), snowlineM, drab), bounds, N);
    const half = new Uint16Array(N * N * 4);
    for (let i = 0; i < N * N; i++) half[i * 4] = DataUtils.toHalfFloat(this.map.data[i]!);
    const tex = new DataTexture(half, N, N, RGBAFormat, HalfFloatType);
    tex.minFilter = tex.magFilter = NearestFilter;
    tex.needsUpdate = true;
    mapNode.value = tex;
    on.value = 1;
    // The air itself is lit by the ground too: the low sky is whiter over a white country. One value for the theatre, the light travels far.
    SKY_VIEW_ALBEDO.value = 0.12 + 0.75 * this.map.landMean * this.map.landShare;
    multiScatterTable(SKY_VIEW_ALBEDO.value);
  }

  /** Move the map's origin to the camera. Returns 0 (dark ground all round) to 1 (snow all round) for the scene's light from below. */
  update(x: number, north: number): number {
    const b = this.map.bounds;
    place.value.set((x - b.west) / (b.east - b.west), (north - b.south) / (b.north - b.south), 1 / (b.east - b.west), 1 / (b.north - b.south));
    return Math.min(1, Math.max(0, (readGroundBrightness(this.map, x, north) - 0.06) / 0.62));
  }

  get snowline(): number {
    return this.snowlineM;
  }
}
