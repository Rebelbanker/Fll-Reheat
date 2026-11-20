import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType, Vector2, Vector3, Vector4, type IUniform } from 'three';
import { CLOUD_LAYERS, CLOUD_TEX_SIZE, type WeatherSystem } from '../sim';

// The uniform values the weather shaders read (cloud layers, the cloud picture, the sun's direction, how much light is left in shade).
// One object, shared by the cloud mesh, the sea and the terrain, so a single update per frame moves every cloud and shadow together.

export interface WeatherUniforms extends Record<string, IUniform> {
  uWxNoise: IUniform<DataTexture>;
  uWxL: IUniform<Vector4[]>;
  uWxM: IUniform<Vector4[]>;
  uWxD: IUniform<Vector4[]>;
  uWxSun: IUniform<Vector3>;
  uWxCam: IUniform<Vector2>;
  uWxLight: IUniform<Vector4>;
  uWxGrade: IUniform<Color>;
  uWxTint: IUniform<Color>;
  uWxAmb: IUniform<Color>;
  uWxHaze: IUniform<Color>;
  uWxView: IUniform<Vector4>;
}

/** The cloud picture as a texture: the same bytes the simulation reads, so the clouds seen and the cloud the aircraft flies in are one. */
export function cloudNoiseTexture(data: Uint8Array): DataTexture {
  const tex = new DataTexture(data, CLOUD_TEX_SIZE, CLOUD_TEX_SIZE, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function makeWeatherUniforms(noise: Uint8Array): WeatherUniforms {
  const layers = () => Array.from({ length: CLOUD_LAYERS }, () => new Vector4());
  return {
    uWxNoise: { value: cloudNoiseTexture(noise) },
    uWxL: { value: layers() },
    uWxM: { value: layers() },
    uWxD: { value: layers() },
    uWxSun: { value: new Vector3(0, 0, 1) },
    uWxCam: { value: new Vector2() },
    uWxLight: { value: new Vector4(0.6, 1, 0.3, 0) },
    uWxGrade: { value: new Color(1, 1, 1) },
    uWxTint: { value: new Color(1, 0.86, 0.62) },
    uWxAmb: { value: new Color(0.7, 0.78, 0.9) },
    uWxHaze: { value: new Color('#b8c6d6') },
    uWxView: { value: new Vector4(0.00002, 0.001, 12, 1) },
  };
}

/**
 * Copies the weather's current layers into the uniforms. `sunEnu`: direction to the sun in east, north, up. `cam`: the camera's position in
 * east, north (metres). Doubles are used right up to this point; the shader only ever sees the float versions.
 */
export function setCloudLayers(u: WeatherUniforms, system: WeatherSystem, sunEnu: Vector3, camEast: number, camNorth: number): void {
  system.state.layers.forEach((l, i) => {
    u.uWxL.value[i]!.set(l.baseM, l.thicknessM, l.cover, l.puff);
    u.uWxM.value[i]!.set(l.cellM, l.density, l.streak, l.precip);
    const d = system.drift[i]!;
    u.uWxD.value[i]!.set(d[0], d[1], Math.cos(l.alignRad), Math.sin(l.alignRad));
  });
  u.uWxSun.value.copy(sunEnu);
  u.uWxCam.value.set(camEast, camNorth);
}
