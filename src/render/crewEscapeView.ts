import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Line, LineSegments, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3,
  type DirectionalLight, type PerspectiveCamera,
} from 'three';
import { attribute, clamp, dot, float, fwidth, max, min, normalWorld, positionView, smoothstep, uniform, uv, type vec4 } from 'three/tsl';
import { LineBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import modelUrl from '../../content/crew/ejection.glb?url';
import { loadBinary } from '../data/binary';
import { CHUTE_RUNOUT_S, type CanopyKind, type Jumper, type KitKind } from '../sim';
import { CREW_KITS, CREW_PARTS } from './crewKits';
import { modelOrientation, toThree } from './frames';
import type { EffectSink } from './strikeView';

// Ejected flyers: seat, drogue, parachute, survival pack, raft. Models: tools/crew (Blender) -> content/crew/ejection.glb; how they move:
// sim/crewEscape.ts. The parachute has four shapes (streaming, filling, full, fallen) that are blended, so it is two draw calls at most.

/** Beyond these distances (m) the coarse body is drawn, then no body, no lines, no parachute. */
const NEAR_M = 70;
const BODY_M = 2500;
const LINES_M = 900;
const CANOPY_M = 14_000;
const PACK_LINE_M = 4.5;
/** See-through things are drawn after the clouds (10), or the clouds paint over them. */
const CORD_ORDER = 12;
const RAFT_S = 3.5;
const ABOARD_S = 7;

const ease = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const UP = new Vector3(0, 1, 0);

interface Drawn {
  root: Group;
  /** Body and what he sits in. */
  body: Group;
  poses: Record<'hang' | 'seated' | 'sit', { near: Mesh; far: Mesh }>;
  seat: Mesh;
  seatRoot: Group;
  chute: Group;
  canopy: Mesh;
  lines: LineSegments;
  drogue: Group;
  pack: Mesh;
  packLine: Line;
  raft: Mesh;
  landedQ: Quaternion;
  smokeAt: number;
}

export class CrewEscapeView {
  readonly group = new Group();
  private geo: Map<string, BufferGeometry> | null = null;
  private loading = false;
  private readonly painted = new Map<string, BufferGeometry>();
  private readonly drawn = new Map<string, Drawn>();
  private readonly solid = new MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 });
  private readonly cloth = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: 0.75, metalness: 0 });
  /** A cord is thinner than a pixel nearly always, so it gets fainter with distance. It leaves no depth, or the passes that read depth make specks of it. */
  private readonly cord = new LineBasicNodeMaterial({ color: '#b9b5a6', transparent: true, depthWrite: false });
  private readonly drogueCloth = new MeshStandardMaterial({ color: '#b8b39f', side: DoubleSide, roughness: 0.9 });
  private readonly uSunDir = uniform(new Vector3(0, 1, 0));
  private readonly uSun = uniform(new Color(0, 0, 0));
  private readonly cordGeo = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 0, -1, 0]), 3));
  private readonly p = new Vector3();
  private readonly up = new Vector3();
  private readonly fwd = new Vector3();
  private readonly right = new Vector3();
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly q2 = new Quaternion();

  constructor(private readonly fx: EffectSink) {
    this.group.name = 'crew-escape';
    // Nylon: dark tapes along the seams and across the panels, and the sun shines through from the other side.
    this.cord.opacityNode = clamp(float(7).div(positionView.z.negate().max(1)), 0.1, 0.8);
    const colour = (attribute('color', 'vec4') as unknown as ReturnType<typeof vec4>).rgb;
    const gore = uv().x.fract();
    const panel = uv().y.mul(5).fract();
    const edge = min(gore, gore.oneMinus());
    const wide = fwidth(uv().x).mul(1.5);
    const tape = smoothstep(wide.mul(0.3).add(0.012), wide.add(0.02), edge).oneMinus().mul(smoothstep(0.15, 0.6, wide).oneMinus());
    const across = smoothstep(0.012, 0.03, min(panel, panel.oneMinus())).oneMinus().mul(smoothstep(0.1, 0.5, wide).oneMinus()).mul(0.6);
    const c = colour.mul(max(tape, across).mul(0.32).oneMinus());
    this.cloth.colorNode = c;
    this.cloth.emissiveNode = c.mul(this.uSun).mul(max(dot(normalWorld, this.uSunDir).negate(), 0)).mul(0.38);
  }

  /** Reads the models the first time somebody is in the air, so that a flight without an ejection costs nothing. */
  private async load(): Promise<void> {
    this.loading = true;
    try {
      const gltf = await new GLTFLoader().parseAsync(await loadBinary(modelUrl, 'aircrew models'), '');
      const geo = new Map<string, BufferGeometry>();
      gltf.scene.traverse((o) => { const g = (o as Mesh).geometry; if (g) geo.set(o.name, g); });
      this.geo = geo;
    } catch (e) { console.warn('Aircrew models did not load:', e); }
  }

  /** The model in the colours of one kit; the shape itself is shared. */
  private paint(name: string, kit: KitKind): BufferGeometry {
    const key = `${name}:${kit}`;
    let g = this.painted.get(key);
    if (g) return g;
    const src = this.geo!.get(name)!;
    g = new BufferGeometry();
    g.setIndex(src.index);
    g.setAttribute('position', src.attributes.position!);
    g.setAttribute('normal', src.attributes.normal!);
    const part = src.attributes._part!;
    const shade = src.attributes._shade!;
    const col = new Float32Array(part.count * 3);
    const pal = CREW_PARTS.map((p) => new Color(CREW_KITS[kit][p]));
    for (let i = 0; i < part.count; i++) {
      const c = pal[Math.round(part.getX(i))]!;
      const s = 0.3 + 0.7 * shade.getX(i);
      col[i * 3] = c.r * s; col[i * 3 + 1] = c.g * s; col[i * 3 + 2] = c.b * s;
    }
    g.setAttribute('color', new BufferAttribute(col, 3));
    g.boundingSphere = src.boundingSphere;
    this.painted.set(key, g);
    return g;
  }

  private canopyMesh(kind: CanopyKind): [Mesh, LineSegments] {
    const mesh = new Mesh(this.geo!.get(`canopy_${kind}`)!, this.cloth);
    const lines = new LineSegments(this.geo!.get(`lines_${kind}`)!, this.cord);
    lines.renderOrder = CORD_ORDER;
    mesh.frustumCulled = lines.frustumCulled = false;                       // its blended shapes leave the box of the full one
    return [mesh, lines];
  }

  private make(j: Jumper): Drawn {
    const kit = j.fit.kit;
    const solid = (name: string): Mesh => { const x = new Mesh(this.paint(name, kit), this.solid); x.castShadow = x.receiveShadow = true; return x; };
    const pose = (n: string) => ({ near: solid(`flyer_${n}_near`), far: solid(`flyer_${n}_far`) });
    const poses = { hang: pose('hang'), seated: pose('seated'), sit: pose('sit') };
    const body = new Group();
    for (const p of Object.values(poses)) body.add(p.near, p.far);
    const seat = solid(`seat_${j.fit.seat}`);
    const seatRoot = new Group();
    seatRoot.add(seat);
    const [canopy, lines] = this.canopyMesh(j.fit.canopy);
    const chute = new Group();
    chute.add(canopy, lines);
    // The drogue of a western seat is the same cloth made small, on long lines; the Soviet one has its own on two booms.
    const drogue = new Group();
    if (j.fit.seat === 'mb') {
      const g = this.geo!.get('canopy_gq')!;
      if (!g.boundingBox) g.computeBoundingBox();
      const small = new Mesh(g, this.drogueCloth);
      const cords = new LineSegments(this.geo!.get('lines_gq')!, this.cord);
      small.morphTargetInfluences = [0, 0, 0]; cords.morphTargetInfluences = [0, 0, 0];
      cords.renderOrder = CORD_ORDER;
      small.scale.setScalar(0.28);
      small.position.y = 6.2 * (0.75 - 0.28);
      cords.scale.set(0.28, 0.75, 0.28);
      drogue.add(small, cords);
    }
    const pack = solid('survival_pack');
    const packLine = new Line(this.cordGeo, this.cord);
    packLine.frustumCulled = false;
    packLine.renderOrder = CORD_ORDER;
    const raft = solid('raft');
    const root = new Group();
    root.add(body, seatRoot, chute, drogue, pack, packLine, raft);
    this.group.add(root);
    return { root, body, poses, seat, seatRoot, chute, canopy, lines, drogue, pack, packLine, raft, landedQ: new Quaternion(), smokeAt: -1 };
  }

  /** Turns (x right, y up, -z ahead) so that it stands along `up` and looks towards `yaw` (clockwise from north). */
  private frame(up: Vector3, yaw: number, out: Quaternion): Quaternion {
    this.fwd.set(Math.sin(yaw), 0, -Math.cos(yaw));
    this.right.crossVectors(this.fwd, up).normalize();
    this.fwd.crossVectors(up, this.right);
    this.m.makeBasis(this.right, up, this.fwd.negate());
    return out.setFromRotationMatrix(this.m);
  }

  update(jumpers: ReadonlyArray<Jumper>, camera: PerspectiveCamera, nowS: number, sun: DirectionalLight | null, groundAt: (x: number, y: number) => number, curve: (p: Vector3) => Vector3): void {
    this.group.visible = jumpers.length > 0;
    if (this.drawn.size > 0) {
      for (const [id, d] of this.drawn) if (!jumpers.some((j) => j.id === id)) { this.group.remove(d.root); this.drawn.delete(id); }
    }
    if (!jumpers.length) return;
    if (!this.geo) { if (!this.loading) void this.load(); return; }
    if (sun) {
      this.uSunDir.value.copy(sun.position).normalize();
      this.uSun.value.copy(sun.color).multiplyScalar(sun.intensity / Math.PI);
    }
    for (const j of jumpers) {
      let d = this.drawn.get(j.id);
      if (!d) { d = this.make(j); this.drawn.set(j.id, d); }
      this.draw(j, d, camera, nowS, groundAt, curve);
    }
  }

  private draw(j: Jumper, d: Drawn, camera: PerspectiveCamera, nowS: number, groundAt: (x: number, y: number) => number, curve: (p: Vector3) => Vector3): void {
    const down = j.phase === 'down';
    const at = d.root.position;
    toThree(j.pos, at);
    if (down && !j.wet) at.y = groundAt(j.pos.x, j.pos.y) + 1;
    if (down && j.wet) at.y += 0.12 * Math.sin(nowS * 1.3 + j.swingPhase);
    curve(at);
    const dist = at.distanceTo(camera.position);
    d.root.visible = dist < CANOPY_M;
    if (!d.root.visible) return;
    const near = dist < NEAR_M;
    const bodySeen = dist < BODY_M;

    // Which way is up for him: against the wind he falls through, and the swing on top of it.
    this.up.set(-(j.vel.x - j.wind.x), -(j.vel.z - j.wind.z), j.vel.y - j.wind.y);
    if (down || this.up.lengthSq() < 1) this.up.copy(UP);
    this.up.normalize();

    const aboard = down && j.wet && j.alive && j.downS > ABOARD_S;
    const pose = j.phase === 'seat' ? 'seated' : aboard || (down && !j.wet && j.alive && j.downS > 2.2) ? 'sit' : 'hang';
    for (const k of ['hang', 'seated', 'sit'] as const) {
      d.poses[k].near.visible = bodySeen && near && k === pose;
      d.poses[k].far.visible = bodySeen && !near && k === pose;
    }
    d.body.position.set(0, 0, 0);
    d.seatRoot.position.set(0, 0, 0);
    d.raft.visible = down && j.wet && j.downS > RAFT_S && bodySeen;
    d.drogue.visible = false;
    d.pack.visible = d.packLine.visible = false;
    d.chute.visible = j.phase !== 'seat';

    if (j.phase === 'seat') {
      modelOrientation(j.q, d.body.quaternion);
      const turn = ease(0.5, 1.6, j.ageS);
      if (turn > 0) d.body.quaternion.slerp(this.frame(this.up, j.yawRad, this.q), turn);
      d.seatRoot.quaternion.copy(d.body.quaternion);
      d.seatRoot.visible = bodySeen;
      if (j.fit.seat === 'mb' && j.ageS > 0.5) {
        d.drogue.visible = dist < LINES_M * 2;
        d.drogue.quaternion.copy(this.frame(this.up, j.yawRad, this.q));
        d.drogue.scale.setScalar(ease(0.5, 0.9, j.ageS));
      }
      if (j.ageS < 0.45 && nowS - d.smokeAt > 0.02) {
        d.smokeAt = nowS;
        this.p.set(0, -0.6, 0.2).applyQuaternion(d.body.quaternion).add(at);
        this.fx.glow(this.p, nowS, 0.12, 2.6, 1.2);
        this.fx.smoke(this.p, nowS, 2.6, 2.2, 0.85);
      }
      return;
    }

    // The empty seat falls away.
    d.seatRoot.visible = bodySeen && j.seatPos !== null;
    if (j.seatPos) {
      toThree(j.seatPos, d.seatRoot.position).sub(toThree(j.pos, this.p));
      d.seatRoot.rotation.set(j.spinRad, j.yawRad, j.spinRad * 0.6);
    }

    d.lines.visible = dist < LINES_M;
    const inf = d.canopy.morphTargetInfluences!;                              // streamer, bulb, ground
    if (!down) {
      // Streams out of its pack, bulges at the top, fills.
      const out = Math.min(1, j.chuteS / CHUTE_RUNOUT_S);
      const f = j.open;
      inf[0] = 1 - ease(0, 0.45, f);
      inf[1] = ease(0, 0.45, f) * (1 - ease(0.4, 1, f)) + 0.018 * f * Math.sin(nowS * 2.6 + j.swingPhase);
      inf[2] = 0;
      d.chute.scale.set(1, 0.1 + 0.9 * out, 1);
      this.q2.setFromAxisAngle(this.p.set(0, 0, 1), j.swingX);
      this.up.applyQuaternion(this.q2);
      this.q2.setFromAxisAngle(this.p.set(1, 0, 0), j.swingY);
      this.up.applyQuaternion(this.q2);
      this.frame(this.up, j.yawRad, d.chute.quaternion);
      // He swings under the parachute more than it swings over him.
      this.p.copy(this.up).sub(UP).multiplyScalar(-3.5 * f);
      d.chute.position.copy(this.p);
      d.body.position.copy(this.p);
      d.body.quaternion.copy(d.chute.quaternion);
      d.landedQ.copy(d.chute.quaternion);
      if (near || dist < 400) {
        const drop = ease(4, 6, j.chuteS);
        d.pack.visible = d.packLine.visible = drop > 0 && j.open >= 1;
        d.packLine.position.copy(this.p);
        d.packLine.position.y -= 0.1;
        d.packLine.scale.set(1, PACK_LINE_M * drop, 1);
        d.packLine.quaternion.setFromAxisAngle(this.right.set(0, 0, 1), 0.05 * Math.sin(nowS * 1.5));
        d.pack.position.set(0, -PACK_LINE_M * drop, 0).applyQuaternion(d.packLine.quaternion).add(d.packLine.position);
        d.pack.rotation.set(0.1, nowS * 0.4, 0.1);
      }
    } else {
      // The parachute falls over downwind (+x of the model) and lies on the slope.
      const fall = ease(0, 3.2, j.downS);
      inf[0] = inf[1] = 0;
      inf[2] = fall;
      d.chute.scale.set(1, 1, 1);
      d.chute.position.set(0, j.wet ? 0.02 : -1.1 * ease(0.05, 0.7, j.downS) * (1 - fall), 0);
      this.up.set(-j.slopeE, 1, j.slopeN).normalize();
      this.frame(this.up, j.leeRad - Math.PI / 2, this.q);
      d.chute.quaternion.copy(d.landedQ).slerp(this.q, ease(0, 1.4, j.downS));
      if (j.wet) {
        const inRaft = aboard ? 1 : 0;
        d.body.quaternion.copy(this.frame(UP, j.yawRad, this.q2));
        if (d.raft.visible) {
          const s = ease(RAFT_S, RAFT_S + 1.6, j.downS);
          d.raft.scale.set(s, 0.3 + 0.7 * s, s);
          d.raft.quaternion.copy(this.q2);
          d.raft.rotation.z += 0.04 * Math.sin(nowS * 1.1);
          d.raft.position.set(1 - inRaft, 0, 0).applyQuaternion(this.q2);
          d.raft.position.y = -1.04;
        }
        d.body.position.y = inRaft ? -0.76 : -1.32 - (j.alive ? 0 : 0.25);
      } else if (pose === 'sit') {
        this.frame(this.up, j.leeRad + 0.6, d.body.quaternion);
        d.body.position.y = -0.97;                                            // pressed a little into snow or moss
      } else {
        // Feet, hip, shoulder: he rolls over sideways, the way the parachute pulls.
        const roll = ease(0.05, 0.7, j.downS);
        this.q2.setFromAxisAngle(this.p.set(0, 0, 1), -1.45 * roll);
        d.body.quaternion.copy(this.q).multiply(this.q2);
        d.body.position.set(0, -0.84 * roll, 0);
      }
      if (!j.wet && near) {
        d.pack.visible = true;
        d.pack.position.set(-1.1, -0.9, 0.6);
        d.pack.rotation.set(0, 0.5, 0.05);
      }
    }
    const ln = d.lines.morphTargetInfluences!;
    for (let i = 0; i < 3; i++) ln[i] = inf[i]!;
    d.canopy.castShadow = dist < 600;
  }
}
