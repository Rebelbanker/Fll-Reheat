import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, CylinderGeometry, DoubleSide, Group, LinearMipmapLinearFilter, Mesh,
  MeshLambertMaterial, Points, SRGBColorSpace, type WebGLRenderer,
} from 'three';
import { runwayFrame, runwayPlaneHeight, runwayPlaneStations, type RunwaySpec, type RunwaySurface, type World } from '../sim';
import { fbm } from './noise';
import { LIGHT_COLOURS, runwayLightMaterial } from './runwayLights';

// The runway surface with its markings, runway lights, and a few placeholder buildings so there is something to judge speed and scale by.
// The buildings are plain boxes in roughly the right place; real present-day buildings come later from open map data.

const PX_PER_M_ALONG = 1.25;
const PX_PER_M_ACROSS = 2.4;

/** Whether a runway has lights: hard runways do unless the file says otherwise, gravel and grass strips do not unless it says so. */
export function runwayIsLit(spec: RunwaySpec): boolean {
  return spec.lit ?? (spec.surface ?? 'asphalt') === 'asphalt';
}

/** The look of a gravel or grass strip: no paint, a worn or mown strip in the middle, and white markers along the edges and across the ends. */
function looseTexture(spec: RunwaySpec, lengthM: number, maxAniso: number, kind: Exclude<RunwaySurface, 'asphalt'>): CanvasTexture {
  const w = Math.min(Math.round(lengthM * 0.9), 2048);
  const h = Math.max(16, Math.round(spec.widthM * 1.8));
  const sx = w / lengthM;
  const sy = h / spec.widthM;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const seed = kind === 'gravel' ? 21 : 33;
  for (let j = 0; j < h; j++) {
    const across = Math.abs((j + 0.5) / h - 0.5) * 2; // 0 on the centreline, 1 at the edge
    for (let i = 0; i < w; i++) {
      const n = fbm(i / 40, j / 9, 3, seed);
      const speck = fbm(i / 2.5, j / 2.5, 2, seed + 7);
      // Worn or mown in the middle, a little rougher towards the edges.
      const wear = 1 - across * across;
      const k = (j * w + i) * 4;
      if (kind === 'gravel') {
        const v = 92 + n * 22 + speck * 16 + wear * 14;
        img.data[k] = v + 6;
        img.data[k + 1] = v;
        img.data[k + 2] = v - 10;
      } else {
        const v = n * 22 + speck * 14;
        img.data[k] = 82 + v + wear * 14;
        img.data[k + 1] = 104 + v + wear * 12;
        img.data[k + 2] = 58 + v * 0.6 + wear * 4;
      }
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // Two faint wheel tracks down the middle.
  ctx.fillStyle = kind === 'gravel' ? 'rgba(60,56,50,0.22)' : 'rgba(70,84,44,0.25)';
  for (const side of [-1, 1]) ctx.fillRect(0, h / 2 + side * 3.2 * sy - 0.9 * sy, w, 1.8 * sy);
  // Edge markers: a white block every 60 m along each side, and a row across each end.
  ctx.fillStyle = 'rgba(236,236,228,0.92)';
  for (let a = 0; a <= lengthM; a += 60) for (const side of [0, 1]) ctx.fillRect(a * sx - 0.6 * sx, side === 0 ? 0 : h - 1.3 * sy, 1.2 * sx, 1.3 * sy);
  for (const e of [0, 1]) for (let c = -spec.widthM / 2; c <= spec.widthM / 2; c += 3) ctx.fillRect(e === 0 ? 2.5 * sx : w - 4.5 * sx, h / 2 + c * sy - 0.4 * sy, 2 * sx, 0.8 * sy);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = maxAniso;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  return t;
}

function runwayTexture(spec: RunwaySpec, lengthM: number, maxAniso: number): CanvasTexture {
  if (spec.surface === 'gravel' || spec.surface === 'grass') return looseTexture(spec, lengthM, maxAniso, spec.surface);
  const big = lengthM >= 1800; // the long runways get the full set of painted markings; short paved strips get threshold, centreline and numbers
  const w = Math.min(Math.round(lengthM * PX_PER_M_ALONG), 4096);
  const h = Math.round(spec.widthM * PX_PER_M_ACROSS);
  const sx = w / lengthM;
  const sy = h / spec.widthM;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Asphalt with mottling.
  const img = ctx.createImageData(w, h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const n = fbm(i / 55, j / 12, 3, 5);
      const speck = fbm(i / 3, j / 3, 2, 9);
      const v = 52 + n * 20 + speck * 12;
      const k = (j * w + i) * 4;
      img.data[k] = v;
      img.data[k + 1] = v;
      img.data[k + 2] = v + 2;
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Rubber at the touchdown zones.
  ctx.fillStyle = 'rgba(15,15,15,0.28)';
  for (const end of big ? [0, 1] : []) {
    for (let k = 0; k < 9; k++) {
      const at = end === 0 ? 280 + k * 38 : lengthM - 280 - k * 38;
      const cx = at * sx;
      const cy = h / 2 + (k % 2 === 0 ? -1 : 1) * 3.2 * sy;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 18 * sx, 1.6 * sy, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const white = 'rgba(232,232,224,0.93)';
  ctx.fillStyle = white;
  const rect = (alongFrom: number, alongTo: number, acrossFrom: number, acrossTo: number) => {
    // `across` is measured from the centreline, positive to the left (top of the picture).
    ctx.fillRect(alongFrom * sx, h / 2 - acrossTo * sy, (alongTo - alongFrom) * sx, (acrossTo - acrossFrom) * sy);
  };

  // Edge lines.
  const half = spec.widthM / 2;
  rect(0, lengthM, half - 1.6, half - 0.7);
  rect(0, lengthM, -half + 0.7, -half + 1.6);

  // Centreline dashes: 30 m long, 20 m gaps.
  for (let a = 40; a < lengthM - 70; a += 50) rect(a, a + 30, -0.45, 0.45);

  // Threshold stripes and the aiming-point and touchdown-zone bars at both ends.
  for (const end of [0, 1]) {
    const flip = (a: number) => (end === 0 ? a : lengthM - a);
    const bar = (a0: number, a1: number, c0: number, c1: number) => {
      const p = flip(a0);
      const q = flip(a1);
      rect(Math.min(p, q), Math.max(p, q), c0, c1);
    };
    for (let k = -6; k <= 6; k++) {
      if (k === 0) continue;
      const c = k * 3.4 - Math.sign(k) * 1.7;
      bar(6, 36, c - 0.9, c + 0.9);
    }
    if (lengthM >= 1000) {
      bar(300, 345, 5.5, 8.8);
      bar(300, 345, -8.8, -5.5);
    }
    for (const at of big ? [150, 450, 600] : []) {
      bar(at, at + 22, 5.5, 7.4);
      bar(at, at + 22, 8.4, 10.3);
      bar(at, at + 22, -7.4, -5.5);
      bar(at, at + 22, -10.3, -8.4);
    }
  }

  // Runway numbers. Readable by a pilot landing towards the far end.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const [e0, e1] = spec.ends;
  const label = (text: string, along: number, towardsFar: boolean) => {
    ctx.save();
    ctx.translate(along * sx, h / 2);
    ctx.rotate(towardsFar ? Math.PI / 2 : -Math.PI / 2);
    ctx.scale(sy / sx, 1);
    ctx.fillStyle = white;
    ctx.font = `bold ${Math.round(12 * sx)}px Helvetica, Arial, sans-serif`;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  };
  label(e0.id, 62, true);
  label(e1.id, lengthM - 62, false);

  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = maxAniso;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  return t;
}

/**
 * One airfield: the surface of each of its runways with markings, and one set of runway lights for all the lit ones. `placeholders` adds the stand-in
 * terminal and hangars (only for the built-in Keflavik terrain; with the whole-country world loaded the real buildings are there).
 */
export function buildAirfield(specs: RunwaySpec | readonly RunwaySpec[], world: World, renderer: WebGLRenderer, placeholders = true): Group {
  const list: readonly RunwaySpec[] = Array.isArray(specs) ? (specs as readonly RunwaySpec[]) : [specs as RunwaySpec];
  const group = new Group();
  const pts: number[] = [];
  const cols: number[] = [];
  list.forEach((spec, k) => {
    group.add(runwaySurface(spec, k, renderer));
    if (runwayIsLit(spec)) addRunwayLights(spec, pts, cols);
  });
  if (pts.length > 0) {
    const lightGeom = new BufferGeometry();
    lightGeom.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
    lightGeom.setAttribute('color', new BufferAttribute(new Float32Array(cols), 3));
    const lights = new Points(lightGeom, runwayLightMaterial());
    lights.frustumCulled = false;
    group.add(lights);
  }
  // With the whole-country world loaded, the real buildings replace these stand-ins.
  if (placeholders) group.add(placeholderBuildings(list[0]!, world));
  return group;
}

const SURFACE_LIFT_M = 0.12;
const SURFACE_OVER_M = 60;

/** The surface of one runway from 60 m before end 0 to 60 m past end 1 (matching where the physics treats the ground as paved). `order` stacks crossing runways. */
function runwaySurface(spec: RunwaySpec, order: number, renderer: WebGLRenderer): Mesh {
  const rw = runwayFrame(spec);
  const lift = SURFACE_LIFT_M;
  const over = SURFACE_OVER_M;
  const total = rw.length + over * 2;
  const lx = -rw.uy;
  const ly = rw.ux;
  const hw = spec.widthM / 2;
  // The surface is built in three straight sections, cut where the flat plane changes slope (at each end of the runway proper).
  // One quad from the first overrun to the last cannot do this: the terrain under it is level in the overruns and sloping between,
  // so a single sheet drifted up to 0.34 m below the ground, and the paving vanished close to the camera on the take-off run.
  const stations = runwayPlaneStations(rw, over);
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  stations.forEach((s, i) => {
    for (const side of [1, -1]) {
      positions.push(rw.x0 + rw.ux * s.along + lx * side * hw, s.z + lift, -(rw.y0 + rw.uy * s.along + ly * side * hw));
      uvs.push((s.along + over) / total, side > 0 ? 1 : 0);
    }
    if (i > 0) {
      const l0 = (i - 1) * 2;
      const l1 = i * 2;
      index.push(l0, l0 + 1, l1, l1, l0 + 1, l1 + 1);
    }
  });
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  geom.setIndex(index);
  geom.computeVertexNormals();
  const tex = runwayTexture(spec, total, renderer.capabilities.getMaxAnisotropy());
  // Where a runway crosses another, the later one is drawn a hair higher so the two sheets do not fight.
  const factor = -4 - order;
  const mesh = new Mesh(geom, new MeshLambertMaterial({ map: tex, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: factor, polygonOffsetUnits: factor }));
  mesh.renderOrder = 1 + order;
  return mesh;
}

/** Edge lights: white points every 60 m, threshold lights green and red (appended to `pts` and `cols`, in three.js axes). */
function addRunwayLights(spec: RunwaySpec, pts: number[], cols: number[]): void {
  const rw = runwayFrame(spec);
  const lx = -rw.uy;
  const ly = rw.ux;
  const hw = spec.widthM / 2;
  const corner = (along: number, across: number): [number, number, number] => {
    const x = rw.x0 + rw.ux * along + lx * across;
    const y = rw.y0 + rw.uy * along + ly * across;
    return [x, runwayPlaneHeight(rw, along) + SURFACE_LIFT_M, -y];
  };
  const { edge, green, red } = LIGHT_COLOURS;
  for (let along = 0; along <= rw.length; along += 60) {
    for (const side of [1, -1]) {
      const [x, y, z] = corner(along, side * (hw + 1.5));
      pts.push(x, y + 0.35, z);
      cols.push(edge.r, edge.g, edge.b);
    }
  }
  for (let across = -hw; across <= hw; across += 3) {
    const [x1, y1, z1] = corner(-1, across);
    pts.push(x1, y1 + 0.3, z1);
    cols.push(green.r, green.g, green.b);
    const [x2, y2, z2] = corner(rw.length + 1, across);
    pts.push(x2, y2 + 0.3, z2);
    cols.push(red.r, red.g, red.b);
  }
}

/** A handful of boxes standing in for the terminal, hangars and control tower. */
function placeholderBuildings(spec: RunwaySpec, world: World): Group {
  const g = new Group();
  const rw = runwayFrame(spec);
  const concrete = new MeshLambertMaterial({ color: '#8d8f90' });
  const roof = new MeshLambertMaterial({ color: '#5f6b73' });
  const glass = new MeshLambertMaterial({ color: '#33424d' });
  const place = (along: number, across: number, len: number, wid: number, hei: number, mat = concrete, yaw = 0) => {
    const x = rw.x0 + rw.ux * along + -rw.uy * across;
    const y = rw.y0 + rw.uy * along + rw.ux * across;
    const base = Math.min(world.groundHeight(x, y), world.groundHeight(x + 20, y), world.groundHeight(x - 20, y), world.groundHeight(x, y + 20), world.groundHeight(x, y - 20));
    const mesh = new Mesh(new BoxGeometry(len, hei, wid), mat);
    // Box axes: x along the runway, z across it. Runway direction in three axes is (ux, 0, -uy).
    mesh.rotation.y = Math.atan2(rw.uy, rw.ux) + yaw;
    mesh.position.set(x, base + hei / 2 - 0.3, -y);
    g.add(mesh);
    return mesh;
  };
  // Terminal and hangars on the south side, set well back from the runway.
  place(1100, -260, 220, 55, 14);
  place(1500, -300, 90, 70, 12, roof);
  place(560, -320, 120, 80, 16, roof);
  place(-300, -330, 140, 90, 18, roof);
  place(-760, -300, 110, 60, 12);
  place(2150, -280, 160, 60, 11, roof);
  // Control tower.
  place(980, -190, 12, 12, 20, concrete);
  const cab = place(980, -190, 16, 16, 4, glass);
  cab.position.y += 20; // sits on top of the 20 m shaft
  // Fuel tanks to the north.
  for (let k = 0; k < 4; k++) {
    const x = rw.x0 + rw.ux * (300 + k * 45) + -rw.uy * 380;
    const y = rw.y0 + rw.uy * (300 + k * 45) + rw.ux * 380;
    const tank = new Mesh(new CylinderGeometry(16, 16, 14, 20), concrete);
    tank.position.set(x, world.groundHeight(x, y) + 6, -y);
    g.add(tank);
  }
  return g;
}

