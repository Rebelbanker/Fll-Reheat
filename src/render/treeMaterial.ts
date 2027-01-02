import { DoubleSide, FrontSide, Vector4, type IUniform } from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  attribute, cameraPosition, cameraViewMatrix, clamp, Discard, distance, dot, float, Fn, max, length, mix, normalGeometry, normalize, positionGeometry,
  positionLocal, positionWorld, pow, sin, smoothstep, sqrt, step, texture, uniform, uv, varyingProperty, vec2, vec3, vec4,
  vertexColor, viewportCoordinate,
} from 'three/tsl';
import { treeFadeRange } from '../world/scenery';
import { getFloraAtlas } from './floraAtlas';
import { getEnvTexture } from './textureLoader';
import { applyPlanetCurvatureInstancedNode, atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { coverageAlpha, coverageCutoffThreshold, ignNode, type TslVal } from './tsl/noiseNodes';
import { wxCloudShadowTintNode, wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import { offsetUnits } from './depthDir';

export const [TREE_FADE_FROM_M, TREE_FADE_TO_M, TREE_END_FROM_M, TREE_END_TO_M] = treeFadeRange(800, 3000);

export type TreeRange = IUniform<Vector4>;
export const newTreeRange = (nearM = 800, farM = 3000): TreeRange => ({ value: new Vector4(...treeFadeRange(nearM, farM)) });

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function treePresence(level: 0 | 1, distM: number, range: readonly [number, number, number, number] = [TREE_FADE_FROM_M, TREE_FADE_TO_M, TREE_END_FROM_M, TREE_END_TO_M]): number {
  const s = smooth(range[0], range[1], distM);
  if (level === 0) return 1 - s;
  return s * (1 - smooth(range[2], range[3], distM));
}

export function swayStrength(windMs: number): number {
  return Math.min(1, Math.max(0, windMs / 18));
}

export function swayMetres(heightM: number, strength: number): { lean: number; swing: number } {
  return { lean: 0.045 * heightM * strength, swing: 0.03 * heightM * strength };
}

export type TreeSway = IUniform<Vector4>;
export const newTreeSway = (): TreeSway => ({ value: new Vector4(0, 1, 0, 0) });

/**
 * Where the three close levels hand over: full trees fade out from x to y metres, the lighter ones from z to w. Shared by their materials.
 * `height` is the camera over the ground, so that a hovering aircraft and one flying low past the same tree see it by its true distance.
 */
/** `snowy` = the woods are dressed for winter: only then do the evergreens hold snow. */
export interface TreeHandover { snowy: boolean; range: IUniform<Vector4>; height: IUniform<number> }
export const newTreeHandover = (closeM: number, midM: number, snowy: boolean): TreeHandover => ({ snowy, range: { value: new Vector4(closeM * 0.8, closeM, midM * 0.85, midM) }, height: { value: 0 } });
/** Which of them a material is for: `near` takes over from `mid` and carries on to the end of the near level. */
export type TreeRung = 'close' | 'mid' | 'near';

/**
 * TSL PBR material for instanced trees (MeshStandardNodeMaterial) with wind sway,
 * screen-door distance dissolution, crown AO, and sunlit foliage tip highlights.
 *
 * With a `handover` it is for the grown trees of closeTrees.ts. Those are plain meshes that carry each tree's matrix (aM0 to aM3) and colour
 * (aTint) as attributes, not InstancedMesh: three.js writes a new shader for every InstancedMesh, which held the game up in flight.
 * `depthOnly` makes the twin that draws the same tree into the depth buffer first and nothing else, so that of a dozen overlapping
 * sprays only the front one is ever lit.
 */
export function treeMaterial(level: 0 | 1, sway: TreeSway, range: TreeRange = newTreeRange(), windy = true, handover: TreeHandover | null = null, rung: TreeRung = 'near', depthOnly = false): MeshStandardNodeMaterial {
  const uSway = uniform(sway.value);
  const uTreeRange = uniform(range.value);

  const m = depthOnly ? (new MeshBasicNodeMaterial({ side: DoubleSide, colorWrite: false, fog: false }) as unknown as MeshStandardNodeMaterial) : new MeshStandardNodeMaterial({
    roughness: 0.86,
    metalness: 0.02,
    envMapIntensity: 0.45,
    side: level === 0 ? DoubleSide : FrontSide,
  });
  m.userData.uSway = uSway;
  m.userData.uTreeRange = uTreeRange;

  // Keep external mutations to sway.value / range.value synced automatically on render
  m.onBeforeRender = () => {
    uSway.value.copy(sway.value);
    uTreeRange.value.copy(range.value);
  };

  const vColor = vertexColor();
  const vTreeUp = clamp(positionGeometry.y, 0.0, 1.0).toVarying('vTreeUp');
  const vTreeFoliage = vColor.a.toVarying('vTreeFoliage');
  const vTreeUv = uv().toVarying('vTreeUv');
  // The models grown with EZ-Tree have their own picture, bark included, and no second one: their shading is in the vertex colours.
  const grown = level === 0 && handover ? getEnvTexture('tree-atlas') : null;
  const atlas = level === 0 && !grown ? getFloraAtlas() : null;

  const aTreeInst = attribute('aTreeInst', 'vec3'); // worldX, -worldY, heightScale
  const orgXZ = aTreeInst.xy;
  const uHand = handover ? uniform(handover.range.value) : null;
  const uHeight = handover ? uniform(0) : null;
  if (uHeight) uHeight.onRenderUpdate(() => handover!.height.value);
  const treeDist = uHeight ? length(vec3(cameraPosition.xz.sub(orgXZ), uHeight)) : float(0);
  const vTreeDist = treeDist.toVarying('vTreeDist');
  // A tree that another level draws in full is folded up to nothing here, so that it costs no pixels.
  const shown = !uHand ? float(1)
    : rung === 'close' ? step(treeDist, uHand.y)
      : rung === 'mid' ? step(uHand.x, treeDist).mul(step(treeDist, uHand.w))
        : step(uHand.z, treeDist);
  const flatDist = distance(cameraPosition.xz, orgXZ);
  const inLevel = level === 1 ? step(uTreeRange.x.sub(30.0), flatDist) : step(flatDist, uTreeRange.y.add(30.0));
  const folded = (p: TslVal): TslVal => p.mul(shown.mul(inLevel)) as TslVal;
  const own = handover ? { x: attribute('aM0', 'vec4').xyz, y: attribute('aM1', 'vec4').xyz, z: attribute('aM2', 'vec4').xyz, at: attribute('aM3', 'vec4').xyz } : null;
  /** The corner in metres, before wind, and the last step after it: the drop of the round earth, and folding away. */
  const placed = own ? own.x.mul(positionGeometry.x).add(own.y.mul(positionGeometry.y)).add(own.z.mul(positionGeometry.z)).add(own.at) : positionLocal;
  const finished = (p: TslVal): TslVal => (own ? folded(vec3(p.x, p.y.sub(planetCurvatureDropNode(orgXZ)), p.z) as TslVal) : folded(applyPlanetCurvatureInstancedNode(p, orgXZ, aTreeInst.z)));
  if (own) {
    // Lit from the way the crown faces, on both sides of a spray: turned round on the back, it would shine pale in the shade.
    const n = normalGeometry.div(max(vec3(dot(own.x, own.x), dot(own.y, own.y), dot(own.z, own.z)), vec3(1e-6)));
    m.normalNode = cameraViewMatrix.transformDirection(own.x.mul(n.x).add(own.y.mul(n.y)).add(own.z.mul(n.z))).toVarying('vTreeNormal').normalize();
  }

  if (level === 0 && windy) {
    m.positionNode = Fn(() => {
      const p = placed.toVar();
      const up = clamp(positionGeometry.y, 0.0, 1.0);
      const strength = uSway.z;
      const t = uSway.w;
      const gust = float(0.5).add(sin(t.mul(0.45).sub(dot(orgXZ, uSway.xy).mul(0.012)).add(orgXZ.x.mul(0.002))).mul(0.5));
      const swell = float(0.35).add(gust.mul(0.65));
      const treeH = float(8.0);
      const freq = float(6.2).div(sqrt(max(treeH, 2.0)));
      const phase = orgXZ.x.mul(0.37).add(orgXZ.y.mul(0.53));
      const swing = sin(t.mul(freq).add(phase)).mul(0.6).add(sin(t.mul(freq.mul(2.3)).add(phase.mul(1.7))).mul(0.25));
      const bend = up.mul(up);
      const along = strength.mul(0.045).mul(swell).add(strength.mul(0.03).mul(swell).mul(swing)).mul(treeH).mul(bend);
      const across = strength.mul(0.012).mul(swell).mul(sin(t.mul(freq.mul(1.4)).add(phase.mul(2.1)))).mul(treeH).mul(bend);
      p.x.addAssign(uSway.x.mul(along).sub(uSway.y.mul(across)));
      p.z.addAssign(uSway.y.mul(along).add(uSway.x.mul(across)));
      return finished(p);
    })();
  } else {
    m.positionNode = finished(placed as TslVal);
  }

  /** 1, or the pixel is dropped: levels dissolve into each other in a fine pattern. */
  const presence = () => Fn(() => {
    const dd = distance(cameraPosition.xz, positionWorld.xz);
    const s = smoothstep(uTreeRange.x, uTreeRange.y, dd);
    const pres = level === 1
      ? s.mul(float(1.0).sub(smoothstep(uTreeRange.z, uTreeRange.w, dd)))
      : float(1.0).sub(s);
    const ignRaw = ignNode(viewportCoordinate.xy);
    const ign = level === 1 ? float(1.0).sub(ignRaw) : ignRaw;
    Discard(pres.lessThanEqual(ign));
    if (uHand) {
      // Two levels that hand over keep opposite pixels, so that together they always make one whole tree.
      if (rung !== 'close') Discard((rung === 'mid' ? smoothstep(uHand.x, uHand.y, vTreeDist) : smoothstep(uHand.z, uHand.w, vTreeDist)).lessThanEqual(float(1.0).sub(ignRaw)));
      if (rung !== 'near') Discard(float(1.0).sub(rung === 'close' ? smoothstep(uHand.x, uHand.y, vTreeDist) : smoothstep(uHand.z, uHand.w, vTreeDist)).lessThanEqual(ignRaw));
    }
    return float(1.0);
  })();

  /** How much of this pixel the spray covers. Where that is nothing, the pixel is dropped here. */
  const grownCover = (pic: TslVal): TslVal => {
    // Shrunk pictures lose their thin needles: count more of the spray as leaf the farther off it is.
    const fuller = mix(float(1.0), float(rung === 'near' ? 1.7 : 1.35), smoothstep(30.0, rung === 'near' ? 700.0 : 240.0, distance(cameraPosition, positionWorld)));
    const cover = coverageAlpha(mix(float(1.0), clamp(pic.a.mul(fuller), 0.0, 1.0), stepFoliage(vTreeFoliage)), 0.42).toVar();
    Discard(cover.lessThan(coverageCutoffThreshold(viewportCoordinate.xy)));
    return cover as TslVal;
  };
  // Soft leaf edges: the 4x MSAA turns the coverage ramp into a smooth edge instead of a crawling hard cut.
  m.alphaToCoverage = Boolean(atlas ?? grown);
  m.opacityNode = presence();
  if (depthOnly && grown) {
    m.colorNode = Fn(() => vec4(0.0, 0.0, 0.0, grownCover(texture(grown, vTreeUv).toVar() as TslVal)))();
    // A hair farther off than the tree itself: the two shaders may round a corner differently.
    m.polygonOffset = true;
    m.polygonOffsetFactor = 1;
    m.polygonOffsetUnits = offsetUnits(2);
    return m;
  }

  const trOcRel = positionWorld.sub(cameraPosition);
  const trTrueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const cloudVis = wxGroundSunVisNode(vec2(trOcRel.x, trOcRel.z.negate()), trTrueY).toVar();
  m.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, cloudVis))) as never;

  m.colorNode = Fn(() => {
    const leafCover = float(1.0).toVar();
    // NodeMaterial multiplies colorNode by vInstanceColor when InstancedMesh has instanceColor;
    // divide out vInstanceColor on bark (vTreeFoliage == 0) so birch/pine bark keeps its natural colour.
    const instCol = own ? attribute('aTint', 'vec3') : varyingProperty('vec3', 'vInstanceColor');
    const barkUndo = mix(vec3(1.0).div(max(instCol, vec3(0.01))), vec3(1.0), vTreeFoliage).toVar();
    const baseRgb = vColor.rgb.mul(barkUndo).mul(wxCloudShadowTintNode(cloudVis)).toVar();
    const crownAo = mix(0.58, 1.15, smoothstep(0.08, 0.92, vTreeUp)).toVar();
    baseRgb.mulAssign(mix(1.0, crownAo, vTreeFoliage));

    if (grown) {
      const pic = texture(grown, vTreeUv).toVar();
      const leaf = stepFoliage(vTreeFoliage).toVar();
      leafCover.assign(grownCover(pic as TslVal));
      baseRgb.mulAssign(mix(pic.rgb, vec3(1.0), step(vTreeUv.x, -0.5))); // twigs have a plain colour and no picture
      const viewDir = normalize(cameraPosition.sub(positionWorld)).toVar();
      const through = pow(clamp(dot(viewDir.negate(), atmoUniforms.sunDir), 0.0, 1.0), 3.0).mul(clamp(wxTslUniforms.light.y, 0.0, 1.0)).mul(cloudVis).mul(leaf).mul(0.25);
      baseRgb.addAssign(baseRgb.mul(vec3(0.68, 0.85, 0.24)).mul(through));
    } else if (atlas) {
      const leafTex = texture(atlas.colorTex, vTreeUv).toVar();
      const camDistTree = distance(cameraPosition.xz, positionWorld.xz);
      const distAlphaBoost = mix(float(1.0), float(1.48), smoothstep(80.0, 650.0, camDistTree));
      const foliageAlpha = mix(float(1.0), clamp(leafTex.a.mul(distAlphaBoost), 0.0, 1.0), stepFoliage(vTreeFoliage));
      leafCover.assign(coverageAlpha(foliageAlpha, 0.18));
      Discard(leafCover.lessThan(coverageCutoffThreshold(viewportCoordinate.xy)));
      const leafDetail = texture(atlas.detailTex, vTreeUv).toVar();
      // Preserve bark colour cleanly while multiplying foliage fronds by high-detail needle/leaf shading
      baseRgb.mulAssign(mix(vec3(1.0), leafTex.rgb.mul(leafDetail.b).mul(1.45), vTreeFoliage));

      // Backlit sun translucency through outer pine/birch foliage tips
      const viewDir = normalize(cameraPosition.sub(positionWorld)).toVar();
      const sssAmt = pow(clamp(dot(viewDir.negate(), atmoUniforms.sunDir), 0.0, 1.0), 3.0)
        .mul(leafDetail.a)
        .mul(clamp(wxTslUniforms.light.y, 0.0, 1.0))
        .mul(cloudVis)
        .mul(vTreeFoliage)
        .mul(0.38);
      baseRgb.addAssign(baseRgb.mul(vec3(0.68, 0.85, 0.24)).mul(sssAmt));
    }

    baseRgb.addAssign(baseRgb.mul(vec3(0.18, 0.24, 0.05)).mul(smoothstep(0.55, 1.0, vTreeUp)).mul(vTreeFoliage));
    // Snow held on the boughs of the evergreens, most on the ones that face the sky.
    // On the grown models it lies on the outer sprays, and more on the needles that catch the light than between them.
    const lies = grown ? smoothstep(0.62, 1.0, vColor.r).mul(smoothstep(0.12, 0.42, texture(grown, vTreeUv).g)).mul(handover!.snowy ? 0.6 : 0) : smoothstep(0.45, 0.95, normalGeometry.y);
    const held = climateTslUniforms.roofSnow.mul(0.55).mul(vTreeFoliage).mul(lies).mul(smoothstep(0.1, 0.7, vTreeUp));
    baseRgb.assign(mix(baseRgb, (grown ? vec3(0.86, 0.87, 0.88) : vec3(0.80, 0.85, 0.92)).div(max(instCol, vec3(0.02))), held));
    return vec4(own ? baseRgb.mul(instCol) : baseRgb, leafCover);
  })();
  return m;
}

function stepFoliage(v: ReturnType<typeof float>) {
  return smoothstep(0.25, 0.75, v);
}
