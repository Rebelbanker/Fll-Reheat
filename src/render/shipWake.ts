import {
  BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, PlaneGeometry,
} from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  abs, cameraPosition, clamp, cos, Discard, dot, exp, float, Fn, max, min, mix, modelWorldMatrix, normalWorld, normalize,
  positionLocal, positionWorld, pow, select, sin, smoothstep, sqrt, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { vnoise2Node, type TslVal } from './tsl/noiseNodes';
import { offsetUnits } from './depthDir';

export const KELVIN_TAN = Math.tan(Math.asin(1 / 3));

export const uWakeTime = uniform(0);

export function updateShipWakes(nowS: number): void {
  uWakeTime.value = nowS % 3600;
}

export function shipUnderwaySpeedMs(shipId: string): number {
  if (shipId === 'ship-kirov' || shipId === 'ship-slava' || shipId === 'ship-sovremenny' || shipId === 'ship-udaloy' || shipId === 'ship-kashin' || shipId === 'ship-krivak') return 12.0;
  if (shipId === 'ship-kiev' || shipId === 'ship-kresta2' || shipId === 'ship-sverdlov') return 10.5;
  if (shipId === 'ship-alligator' || shipId === 'ship-ropucha') return 8.8;
  if (shipId === 'civ-trawler') return 3.0;
  if (shipId === 'civ-coaster') return 5.7;
  return 7.8;
}

const wakeFbm3Node = Fn(([pIn]: [TslVal]) => {
  const p = pIn.toVar();
  const rot = (v: TslVal) => vec2(v.x.mul(0.8).add(v.y.mul(0.6)), v.x.mul(-0.6).add(v.y.mul(0.8)));
  const v = vnoise2Node(p).mul(0.52).toVar();
  p.assign(rot(p).mul(2.07).add(vec2(13.1, 7.7)));
  v.addAssign(vnoise2Node(p).mul(0.26));
  p.assign(rot(p).mul(2.07).add(vec2(13.1, 7.7)));
  v.addAssign(vnoise2Node(p).mul(0.13));
  return v;
});

const hullHalfBeamNode = Fn(([s, L, W]: [TslVal, TslVal, TslVal]) => {
  const t = clamp(s.div(L), 0.0, 1.0);
  const bowFlare = pow(smoothstep(0.0, 0.24, t), 0.68);
  const sternTaper = float(1.0).sub(smoothstep(0.80, 1.0, t).mul(0.18));
  return W.mul(0.47).mul(bowFlare).mul(sternTaper);
});

export function buildBowWaveGeometry(L: number, W: number, peakHeightM: number, side: -1 | 1): BufferGeometry {
  const segU = 18;
  const segV = 5;
  const cols = segU + 1;
  const rows = segV + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices: number[] = [];

  const zStart = -L * 0.502; // from the stem itself: further ahead the two sides leave a gap
  const zSpan = L * 0.35;

  for (let iu = 0; iu <= segU; iu++) {
    const u = iu / segU;
    const zBase = zStart + u * zSpan;
    const bowFlare = Math.pow(Math.min(1, u / 0.72), 0.72);
    const xBase = side * (W * 0.01 + W * 0.46 * bowFlare + u * W * 0.20);
    const hProfile = Math.sin(Math.pow(u, 0.72) * Math.PI) * peakHeightM;

    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      const idx = iu * rows + iv;
      const y = 0.04 + hProfile * Math.sin(v * Math.PI * 0.68);
      const curlOut = side * (v * v * (0.9 + W * 0.16 * (0.35 + u)));
      const curlAft = v * v * (1.2 + u * 2.4);

      positions[idx * 3] = xBase + curlOut;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = zBase + curlAft;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let iu = 0; iu < segU; iu++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iu * rows + iv;
      const b = (iu + 1) * rows + iv;
      const c = (iu + 1) * rows + (iv + 1);
      const d = iu * rows + (iv + 1);
      if (side > 0) indices.push(a, b, c, a, c, d);
      else indices.push(a, c, b, a, d, c);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function buildShipWaterInteraction(shipId: string, L: number, W: number, freeboard: number): Group {
  const wakeGroup = new Group();
  wakeGroup.name = 'ship-wake';
  wakeGroup.userData.isWake = true;

  const speedMs = shipUnderwaySpeedMs(shipId);
  const phase = (L * 0.17 + W * 0.53) % 10;

  const wakeLength = L * 6.55;
  const wakeWidth = Math.max(W * 6.0, L * 4.9);
  const wakeGeo = new PlaneGeometry(wakeWidth, wakeLength, 1, 1);
  wakeGeo.rotateX(-Math.PI / 2);
  wakeGeo.translate(0, 0.22, L * 2.625);

  const uLength = uniform(L);
  const uBeam = uniform(W);
  const uSpeed = uniform(speedMs);
  const uPhase = uniform(phase);

  const vLocal = positionLocal.xz.toVarying('vWakeLocal');
  const vShipFwd = normalize(modelWorldMatrix.mul(vec4(0.0, 0.0, -1.0, 0.0)).xyz).toVarying('vWakeFwd');
  const vShipRight = normalize(modelWorldMatrix.mul(vec4(1.0, 0.0, 0.0, 0.0)).xyz).toVarying('vWakeRight');

  const evalWake = Fn(() => {
    const Lf = uLength;
    const Wf = uBeam;
    const s = vLocal.y.add(Lf.mul(0.5));
    const ax = abs(vLocal.x);
    const sideSign = select(vLocal.x.greaterThanEqual(0.0), float(1.0), float(-1.0));
    Discard(s.lessThan(-6.0).or(s.greaterThan(Lf.mul(6.1))));

    const hBeam = hullHalfBeamNode(s, Lf, Wf);
    const insideHull = smoothstep(Lf.mul(0.02), Lf.mul(0.07), s)
      .mul(float(1.0).sub(smoothstep(Lf.mul(0.94), Lf.mul(0.99), s)))
      .mul(float(1.0).sub(smoothstep(hBeam.mul(0.72), hBeam.mul(0.92), ax)));
    const hullMask = float(1.0).sub(insideHull);
    Discard(hullMask.lessThan(0.01));

    const flow = uWakeTime.mul(uSpeed);
    const sFlow = s.sub(flow);
    const nCoarse = wakeFbm3Node(vec2(vLocal.x.mul(0.095).add(uPhase), sFlow.mul(0.032)));
    const nMid = wakeFbm3Node(vec2(vLocal.x.mul(0.24).sub(uPhase.mul(0.7)), sFlow.mul(0.105)));
    const nFine = vnoise2Node(vec2(vLocal.x.mul(0.62), sFlow.mul(0.34)));
    const foamTex = clamp(nCoarse.mul(0.45).add(nMid.mul(0.38)).add(nFine.mul(0.17)), 0.0, 1.0);

    // 1. Bow mustache
    const bowEnv = smoothstep(-2.8, 1.5, s).mul(float(1.0).sub(smoothstep(Lf.mul(0.18), Lf.mul(0.52), s)));
    const bowLine = hBeam.add(max(s, 0.0).mul(0.24));
    const bowDist = ax.sub(bowLine);
    const bowBand = exp(pow(max(bowDist, 0.0).div(max(3.2, Wf.mul(0.28).add(s.mul(0.08)))), 1.65).negate())
      .mul(smoothstep(Wf.mul(-0.18), 0.8, bowDist.add(1.4)));
    const bowCrest = exp(pow(bowDist.sub(0.6).div(max(1.6, Wf.mul(0.10))), 2.0).negate())
      .mul(float(1.0).sub(smoothstep(Lf.mul(0.05), Lf.mul(0.26), s)));
    const stemSplash = exp(
      pow(s.sub(1.0), 2.0).div(max(14.0, Wf.mul(Wf).mul(0.12))).negate()
        .sub(ax.mul(ax).div(max(10.0, Wf.mul(Wf).mul(0.10)))),
    ).mul(float(0.7).add(nFine.mul(0.3))).mul(smoothstep(-6.0, -0.5, s)); // gone where the drawing ends, or a wide ship shows a straight edge
    const bowFoam = clamp(bowEnv.mul(bowBand.mul(float(0.48).add(nMid.mul(0.65))).add(bowCrest.mul(0.72))).add(stemSplash.mul(0.85)), 0.0, 1.0);

    // 2. Hull wash collar
    const alongHull = smoothstep(0.0, Lf.mul(0.06), s).mul(float(1.0).sub(smoothstep(Lf.mul(0.95), Lf.mul(1.08), s)));
    const dSide = ax.sub(hBeam);
    const collar = alongHull.mul(exp(pow(max(dSide, 0.0).div(max(3.0, Wf.mul(0.20))), 1.4).negate())).mul(smoothstep(-2.0, 0.4, dSide));
    const hullFoam = collar.mul(float(0.34).add(foamTex.mul(0.58)));

    // 3. Stern boil
    const sStern = max(0.0, s.sub(Lf.mul(0.94)));
    const aftStart = smoothstep(Lf.mul(0.88), Lf.mul(1.02), s);
    const aftDecay = exp(sStern.div(Lf.mul(2.15)).negate()).mul(float(1.0).sub(smoothstep(Lf.mul(4.4), Lf.mul(5.8), s)));
    const scarHalfW = Wf.mul(0.36).add(sqrt(sStern.add(1.0)).mul(0.55));
    const xNorm = ax.div(max(scarHalfW, 1.0));
    const twinLanes = float(0.76).add(exp(pow(ax.sub(Wf.mul(0.17)).div(max(2.2, Wf.mul(0.13))), 2.0).negate()).mul(exp(sStern.div(Lf.mul(0.75)).negate())).mul(0.28));
    const coreShape = exp(pow(xNorm, 2.2).negate()).mul(twinLanes);
    const nearBoil = exp(sStern.div(Lf.mul(0.72)).negate());
    const lacy = smoothstep(float(0.28).add(float(1.0).sub(nearBoil).mul(0.26)), 0.78, foamTex.add(nearBoil.mul(0.28)));
    const sternFoam = aftStart.mul(aftDecay).mul(coreShape).mul(nearBoil.mul(0.28).add(lacy.mul(0.88)));
    const turquoise = aftStart.mul(exp(sStern.div(Lf.mul(1.9)).negate()))
      .mul(exp(pow(ax.div(max(scarHalfW.mul(1.32), 1.0)), 2.0).negate()))
      .mul(float(0.45).add(nCoarse.mul(0.55)));

    // 4. Kelvin 19.47 deg V-wake
    const sKel = max(0.0, s.sub(Lf.mul(0.03)));
    const swellWarp = nCoarse.sub(0.5).mul(float(4.0).add(sKel.mul(0.028)));
    const xCusp = hBeam.mul(0.48).add(sKel.mul(KELVIN_TAN)).add(swellWarp);
    const kelvinFade = smoothstep(Lf.mul(0.02), Lf.mul(0.20), s)
      .mul(exp(sKel.div(Lf.mul(2.55)).negate()))
      .mul(float(1.0).sub(smoothstep(Lf.mul(4.3), Lf.mul(5.8), s)));
    const cuspWidth = max(7.5, Wf.mul(0.42).add(sKel.mul(0.095)));
    const distFromCusp = ax.sub(xCusp);
    const outerCut = exp(pow(max(distFromCusp, 0.0).div(max(5.0, cuspWidth.mul(0.52))), 2.0).negate());
    const innerFill = exp(pow(min(distFromCusp, 0.0).div(max(12.0, cuspWidth.mul(1.45))), 1.8).negate());
    const wedgeEnv = outerCut.mul(innerFill).mul(smoothstep(hBeam.mul(0.65), hBeam.mul(1.15).add(6.0), ax));

    const kDiv = float(6.28318).div(max(14.0, Wf.mul(0.72)));
    const divPhase = kDiv.mul(sKel.mul(0.76).sub(ax.mul(1.24)).sub(flow.mul(0.78)).add(swellWarp.mul(0.65))).add(uPhase.mul(3.0));
    const divWave = sin(divPhase);
    const divCrest = pow(max(0.0, divWave), 2.6);
    const divChop = pow(max(0.0, sin(divPhase.mul(1.85).add(nMid.mul(2.4)))), 3.0);
    const cuspPeak = exp(pow(distFromCusp.div(max(5.5, cuspWidth.mul(0.55))), 2.0).negate());
    const foamDecay = exp(sKel.div(Lf.mul(1.55)).negate());
    const kelvinFoam = kelvinFade.mul(foamDecay).mul(wedgeEnv)
      .mul(divCrest.mul(0.68).add(divChop.mul(0.34)).mul(float(0.45).add(cuspPeak.mul(0.55))))
      .mul(smoothstep(0.26, 0.76, nMid.mul(0.72).add(nFine.mul(0.28)).add(cuspPeak.mul(0.14))));

    const insideV = float(1.0).sub(smoothstep(xCusp.mul(0.76), xCusp.mul(1.04), ax));
    const transEnv = smoothstep(Lf.mul(0.90), Lf.mul(1.25), s).mul(insideV)
      .mul(exp(sStern.div(Lf.mul(2.1)).negate()))
      .mul(float(1.0).sub(smoothstep(Lf.mul(4.0), Lf.mul(5.5), s)));
    const kTrans = float(6.28318).div(max(22.0, Lf.mul(0.20)));
    const sCurved = sStern.add(ax.mul(ax).div(max(sKel.mul(2.6), 55.0))).add(swellWarp.mul(0.5));
    const transWave = sin(kTrans.mul(sCurved.sub(flow.mul(0.65))).add(uPhase));

    const slopeRight = sideSign.mul(wedgeEnv).mul(kelvinFade).mul(cos(divPhase)).mul(0.52);
    const slopeFwd = transEnv.mul(cos(kTrans.mul(sCurved.sub(flow.mul(0.65))).add(uPhase))).mul(0.28)
      .sub(wedgeEnv.mul(kelvinFade).mul(cos(divPhase)).mul(0.28));
    const N = normalize(vec3(0.0, 1.0, 0.0).add(vShipRight.mul(slopeRight)).add(vShipFwd.mul(slopeFwd)));
    const V = normalize(cameraPosition.sub(positionWorld));
    const Ldir = normalize(atmoUniforms.sunDir);
    const NdotL = clamp(dot(N, Ldir), 0.0, 1.0);
    const H = normalize(Ldir.add(V));
    const day = atmoUniforms.skyLight.x;
    const spec = pow(max(dot(N, H), 0.0), 48.0).mul(float(0.35).add(day.mul(0.65)));

    const waveRelief = clamp(wedgeEnv.mul(kelvinFade).mul(0.95).add(transEnv.mul(0.50)), 0.0, 1.0);
    const ridgeHighlight = divWave.mul(wedgeEnv).mul(kelvinFade).add(transWave.mul(transEnv).mul(0.55));
    const totalFoam = clamp(bowFoam.mul(1.05).add(hullFoam.mul(0.90)).add(sternFoam.mul(1.05)).add(kelvinFoam.mul(0.78)), 0.0, 1.0);

    const dayLit = mix(0.14, 1.0, day);
    const sunCol = mix(atmoUniforms.horizon, atmoUniforms.sunTint, 0.55).mul(float(0.55).add(NdotL.mul(0.65)));
    const foamCol = vec3(0.86, 0.91, 0.94).mul(dayLit).mul(float(0.48).add(sunCol.mul(0.52))).add(atmoUniforms.sunTint.mul(spec.mul(0.22)));
    const turqCol = mix(vec3(0.10, 0.26, 0.32), vec3(0.22, 0.55, 0.60), day).mul(float(0.55).add(NdotL.mul(0.45)));
    const waterCrestCol = mix(vec3(0.03, 0.09, 0.15), atmoUniforms.horizon.mul(0.56), float(0.45).add(clamp(ridgeHighlight, -1.0, 1.0).mul(0.50)))
      .mul(dayLit).add(atmoUniforms.sunTint.mul(spec.mul(0.65).mul(waveRelief)));

    const turqWeight = clamp(turquoise.mul(0.72), 0.0, 0.76);
    const reliefAlpha = waveRelief.mul(float(0.06).add(abs(ridgeHighlight).mul(0.32)));
    const edgeX = float(1.0).sub(smoothstep(Lf.mul(2.1), Lf.mul(2.45), ax));
    const alpha = clamp(max(max(totalFoam.mul(0.92), turqWeight.mul(0.76)), reliefAlpha), 0.0, 0.95).mul(hullMask).mul(edgeX);
    Discard(alpha.lessThan(0.01));

    const col = mix(waterCrestCol, turqCol, smoothstep(0.04, 0.55, turqWeight)).toVar();
    col.assign(mix(col, foamCol, smoothstep(0.08, 0.72, totalFoam)));
    return vec4(col, alpha);
  });

  const wakeMat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: offsetUnits(-3),
  });
  wakeMat.colorNode = evalWake().rgb;
  wakeMat.opacityNode = evalWake().a;

  const wakeMesh = new Mesh(wakeGeo, wakeMat);
  wakeMesh.userData.isWake = true;
  wakeMesh.renderOrder = 2;
  wakeMesh.frustumCulled = false;
  wakeGroup.add(wakeMesh);

  const peakH = Math.min(3.3, Math.max(1.3, freeboard * 0.34 * (speedMs / 10.5)));
  const evalBow = Fn(() => {
    const u = uv().x;
    const v = uv().y;
    const tFlow = uWakeTime.mul(float(0.28).add(uSpeed.mul(0.045)));
    const n1 = wakeFbm3Node(vec2(u.mul(5.5).sub(tFlow.mul(1.4)).add(uPhase), v.mul(3.8).sub(tFlow.mul(0.65))));
    const n2 = vnoise2Node(vec2(u.mul(13.0).sub(tFlow.mul(2.6)), v.mul(9.0).sub(tFlow.mul(1.1))));
    const froth = n1.mul(0.65).add(n2.mul(0.35));
    const alongMask = smoothstep(0.0, 0.08, u).mul(float(1.0).sub(smoothstep(0.55, 1.0, u)));
    const crestEdge = float(1.0).sub(smoothstep(float(0.45).add(froth.mul(0.35)), 0.98, v));
    const baseBlend = smoothstep(0.0, 0.14, v);
    const alpha = alongMask.mul(crestEdge).mul(float(0.35).add(baseBlend.mul(0.65))).mul(float(0.48).add(froth.mul(0.68))).mul(0.82);
    Discard(alpha.lessThan(0.015));

    const ndl = clamp(dot(normalize(normalWorld), normalize(atmoUniforms.sunDir)).mul(0.5).add(0.5), 0.0, 1.0);
    const dayLit = mix(0.15, 1.0, atmoUniforms.skyLight.x);
    const baseCol = mix(vec3(0.48, 0.69, 0.74), vec3(0.92, 0.96, 0.98), smoothstep(0.15, 0.62, v.add(froth.mul(0.25))));
    const lit = baseCol.mul(dayLit).mul(float(0.55).add(mix(atmoUniforms.horizon, atmoUniforms.sunTint, 0.45).mul(float(0.65).add(ndl.mul(0.45))).mul(0.45)));
    return vec4(lit, clamp(alpha, 0.0, 0.88));
  });

  const bowMat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    side: DoubleSide,
  });
  bowMat.colorNode = evalBow().rgb;
  bowMat.opacityNode = evalBow().a;

  for (const side of [-1, 1] as const) {
    const bowMesh = new Mesh(buildBowWaveGeometry(L, W, peakH, side), bowMat);
    bowMesh.userData.isWake = true;
    bowMesh.renderOrder = 3;
    wakeGroup.add(bowMesh);
  }

  return wakeGroup;
}
