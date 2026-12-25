import { ClampToEdgeWrapping, Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType, Vector2, Vector3, Vector4, type IUniform } from 'three';
import { CLOUD_LAYERS, CLOUD_TEX_SIZE, ORG_SCALE, lumpSpacingM, type WeatherMap, type WeatherSystem } from '../sim';
import { getCloudVolumeTextures, type Cloud3DTexture } from './cloudVolumes';

// The uniform values the weather shaders read (cloud layers, macro noise, 2D synoptic WeatherMap,
// 3D volumetric shapes, isotropic blue noise, sun direction, and shade lighting).
// One shared object across cloud mesh, ocean, and terrain so clouds, approaching fronts, and ground shadows stay in sync.

export interface WeatherUniforms extends Record<string, IUniform> {
  uWxNoise: IUniform<DataTexture>;
  uWxMap: IUniform<DataTexture>;
  uWxMapBounds: IUniform<Vector4>;
  uWxMapDrift: IUniform<Vector2>;
  uWxMapOn: IUniform<number>;
  uWxShape3D: IUniform<Cloud3DTexture>;
  uWxDetail3D: IUniform<Cloud3DTexture>;
  uWxBlueNoise: IUniform<DataTexture>;
  uWxL: IUniform<Vector4[]>;
  uWxM: IUniform<Vector4[]>;
  uWxD: IUniform<Vector4[]>;
  /** Camera-relative wrapped macro cloud UV origin per layer, computed in JS float64 so clouds stay crisp 800+ km offshore. */
  uWxUv0: IUniform<Vector2[]>;
  /** Camera-relative wrapped 3D base-shape UV origin per layer (float64 exact). */
  uWxShape0: IUniform<Vector2[]>;
  /** Camera-relative wrapped 3D detail-erosion / cirrus UV origin per layer (float64 exact). */
  uWxDetail0: IUniform<Vector2[]>;
  uWxSun: IUniform<Vector3>;
  uWxCam: IUniform<Vector2>;
  /** x: shade floor, y: global light dimming, z: shade desat, w: smoothed surface wetness (0..1) for wet ground & runway puddles. */
  uWxLight: IUniform<Vector4>;
  uWxGrade: IUniform<Color>;
  uWxTint: IUniform<Color>;
  uWxAmb: IUniform<Color>;
  uWxHaze: IUniform<Color>;
  uWxZenith: IUniform<Color>;
  uWxView: IUniform<Vector4>;
  uWxTime: IUniform<number>;
  uWxFrame: IUniform<number>;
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

/** Uploads the 2D synoptic weather map (or a 1x1 neutral placeholder when disabled) as a hardware-bilinear DataTexture. */
export function weatherMapTexture(map: WeatherMap | null): DataTexture {
  const tex = map
    ? new DataTexture(map.data, map.width, map.height, RGBAFormat, UnsignedByteType)
    : new DataTexture(new Uint8Array([128, 0, 128, 64]), 1, 1, RGBAFormat, UnsignedByteType);
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function makeWeatherUniforms(noise: Uint8Array, weatherMap: WeatherMap | null = null): WeatherUniforms {
  const layers = () => Array.from({ length: CLOUD_LAYERS }, () => new Vector4());
  const uvLayers = () => Array.from({ length: CLOUD_LAYERS }, () => new Vector2());
  const vols = getCloudVolumeTextures();
  const bounds = weatherMap
    ? new Vector4(weatherMap.minEastM, weatherMap.minNorthM, 1 / weatherMap.spanEastM, 1 / weatherMap.spanNorthM)
    : new Vector4(0, 0, 1, 1);
  return {
    uWxNoise: { value: cloudNoiseTexture(noise) },
    uWxMap: { value: weatherMapTexture(weatherMap) },
    uWxMapBounds: { value: bounds },
    uWxMapDrift: { value: new Vector2(0, 0) },
    uWxMapOn: { value: weatherMap ? 1 : 0 },
    uWxShape3D: { value: vols.shape },
    uWxDetail3D: { value: vols.detail },
    uWxBlueNoise: { value: vols.blueNoise },
    uWxL: { value: layers() },
    uWxM: { value: layers() },
    uWxD: { value: layers() },
    uWxUv0: { value: uvLayers() },
    uWxShape0: { value: uvLayers() },
    uWxDetail0: { value: uvLayers() },
    uWxSun: { value: new Vector3(0, 0, 1) },
    uWxCam: { value: new Vector2() },
    uWxLight: { value: new Vector4(0.6, 1, 0.3, 0) },
    uWxGrade: { value: new Color(1, 1, 1) },
    uWxTint: { value: new Color(1, 0.86, 0.62) },
    uWxAmb: { value: new Color(0.7, 0.78, 0.9) },
    uWxHaze: { value: new Color('#b8c6d6') },
    uWxZenith: { value: new Color('#4d7cb8') },
    uWxView: { value: new Vector4(0.00002, 0.001, 56, 1) },
    uWxTime: { value: 0 },
    uWxFrame: { value: 0 },
  };
}

/** Cirrus is drawn this much longer along the wind than across it (cloudShader.ts reads the same number). */
export const CIRRUS_STRETCH = 0.2;

const wrap01 = (v: number): number => ((v % 1) + 1) % 1;

/**
 * Copies the weather's current layers & synoptic map drift into the uniforms.
 * Doubles are used right up to every wrapped UV origin so macro and 3D volumetric clouds never jitter 800+ km offshore.
 */
export function setCloudLayers(u: WeatherUniforms, system: WeatherSystem, sunEnu: Vector3, camEast: number, camNorth: number): void {
  system.state.layers.forEach((l, i) => {
    u.uWxL.value[i]!.set(l.baseM, l.thicknessM, l.cover, l.puff);
    u.uWxM.value[i]!.set(l.cellM, l.density, l.streak, l.precip);
    const d = system.drift[i]!;
    const cs = Math.cos(l.alignRad);
    const sn = Math.sin(l.alignRad);
    const qx = camEast - d[0];
    const qy = camNorth - d[1];
    const cell = Math.max(l.cellM, 1);
    const u0 = wrap01(((cs * qx + sn * qy) / (1 + 5 * l.streak)) / cell);
    const v0 = wrap01((-sn * qx + cs * qy) / cell);
    u.uWxUv0.value[i]!.set(u0, v0);
    // x, y: the same for the picture that arranges heaped cloud into streets and cells; z, w: the wind's direction at the layer.
    u.uWxD.value[i]!.set(wrap01((cs * qx + sn * qy) / (cell * ORG_SCALE)), wrap01((-sn * qx + cs * qy) / (cell * ORG_SCALE)), cs, sn);

    // 3D volumetric shape & detail wrapped UV origins (must match wxShapeScale & wxCirrus in cloudShader.ts).
    const shapeScale = lumpSpacingM(cell, l.thicknessM);
    const detScale = shapeScale * 0.25;
    u.uWxShape0.value[i]!.set(wrap01(qx / shapeScale), wrap01(qy / shapeScale));
    if (l.streak > 0.3) {
      u.uWxDetail0.value[i]!.set(wrap01(((cs * qx + sn * qy) * CIRRUS_STRETCH) / 13500), wrap01((-sn * qx + cs * qy) / 13500));
    } else {
      u.uWxDetail0.value[i]!.set(wrap01(qx / detScale), wrap01(qy / detScale));
    }
  });
  u.uWxMapOn.value = system.weatherMap ? 1 : 0;
  if (system.weatherMap) {
    u.uWxMapBounds.value.set(
      system.weatherMap.minEastM,
      system.weatherMap.minNorthM,
      1 / system.weatherMap.spanEastM,
      1 / system.weatherMap.spanNorthM,
    );
    u.uWxMapDrift.value.set(system.mapDrift[0], system.mapDrift[1]);
  }
  u.uWxSun.value.copy(sunEnu);
  u.uWxCam.value.set(camEast, camNorth);
}
