import { BufferAttribute, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, Vector3, type PerspectiveCamera, type Scene } from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  attribute, cameraProjectionMatrix, cameraViewMatrix, clamp, Discard, dot, exp, float, Fn, length, max, mix, normalize, positionLocal, pow, select,
  smoothstep, sqrt, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { AircraftSpec, SimState, SurfaceKind } from '../sim';
import { spinUp, tyreSmokeAmount, wheelThrow, type RollingSurface, type ThrownUp } from '../sim/airEffects';
import type { SmokeWind } from './smokeWind';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { vnoise2Node, type TslVal } from './tsl/noiseNodes';

// What wheels leave in the air (ADR-108): smoke where a stopped tyre meets the runway or is dragged sideways over it, spray and slush from a wet
// runway, blown snow from a frozen one, dust and mud beside it. How much of what is decided in sim/airEffects.ts.
//
// Every puff is written once, when it leaves the wheel; the graphics chip works out where it has got to (thrown, slowed by the air, pulled down,
// blown along by the wind). All puffs of all aircraft are one draw call, and nothing is sent or worked out while no wheel is rolling.

interface Look {
  /** Metres across, when it leaves the wheel and at the end of its life. */
  from: number;
  to: number;
  lifeS: number;
  alpha: number;
  /** How fast the air stops it (1/s), and how hard it falls (m/s2; smoke rises a little). */
  drag: number;
  fall: number;
  /** Shares of the wheel's speed: forwards, out to the side, upwards. */
  along: number;
  side: number;
  up: number;
  /** Puffs a second from one leg at full strength. */
  rate: number;
}
const LOOKS: Record<ThrownUp, Look> = {
  smoke: { from: 0.8, to: 5.6, lifeS: 2.8, alpha: 0.5, drag: 3.2, fall: -0.35, along: 0.34, side: 0.05, up: 0.035, rate: 330 },
  spray: { from: 0.5, to: 3.9, lifeS: 1.35, alpha: 0.35, drag: 2.3, fall: 7, along: 0.38, side: 0.2, up: 0.135, rate: 130 },
  slush: { from: 0.5, to: 3.4, lifeS: 1.1, alpha: 0.42, drag: 1.9, fall: 9, along: 0.34, side: 0.24, up: 0.13, rate: 190 },
  snow: { from: 0.6, to: 6.4, lifeS: 2.8, alpha: 0.3, drag: 2.6, fall: 0.7, along: 0.34, side: 0.15, up: 0.1, rate: 85 },
  dust: { from: 0.8, to: 6.6, lifeS: 3.2, alpha: 0.3, drag: 2.8, fall: 0.3, along: 0.26, side: 0.11, up: 0.08, rate: 70 },
  mud: { from: 0.35, to: 1.9, lifeS: 0.9, alpha: 0.45, drag: 1.5, fall: 9.8, along: 0.3, side: 0.16, up: 0.13, rate: 80 },
};
const KINDS = Object.keys(LOOKS) as ThrownUp[];
/** Colour of each, as the share of light it sends back; and how much it glows with the sun behind it. */
const COLOURS: Record<ThrownUp, [number, number, number, number]> = {
  smoke: [0.5, 0.52, 0.56, 0.3], spray: [0.94, 0.96, 0.98, 0.9], slush: [0.88, 0.9, 0.92, 0.45],
  snow: [0.9, 0.93, 0.97, 0.6], dust: [0.42, 0.36, 0.29, 0.2], mud: [0.2, 0.17, 0.14, 0],
};

/** Another aircraft on its wheels: only its place and speed are known, so its legs stand where a jet of this size has them. */
export interface RollingGuest { id: string; pos: { x: number; y: number; z: number }; vel: { x: number; y: number; z: number }; groundZ: number; rolling: boolean }

export interface WheelFrame {
  /** Seconds of the game since the last picture (0 when paused). */
  dt: number;
  camera: PerspectiveCamera;
  /** Where the player's aircraft is drawn. */
  body: Matrix4;
  /** Pixels across one metre at one metre from the eye. */
  pxScale: number;
  /** The height a runway is drawn at, which can be above the simulation's ground; null off the runways. */
  runwayTop: (x: number, y: number) => number | null;
  state: SimState;
  guests: Iterable<RollingGuest>;
  surfaceAt: (x: number, y: number) => SurfaceKind;
  runway: Omit<RollingSurface, 'kind' | 'heightM'>;
}

interface Leg { last: Vector3; seen: boolean; spinMs: number; owed: number; side: number }
const newLeg = (): Leg => ({ last: new Vector3(), seen: false, spinMs: -1, owed: 0, side: 1 });

/** Beyond this distance from the eye nothing is thrown up: it would be a pixel or two. */
const SEEN_M = 2500;
const GUEST_LEGS: ReadonlyArray<readonly [number, number]> = [[6.5, 0], [-1.5, -2], [-1.5, 2]];
const FLOATS = 16;
/** More than the pull of the runways and their paint (airfield.ts, airfieldGround.ts), in pixels of ground. */
const PULL_PX = 12;

/** The nose wheel throws less. On snow nothing: its cloud drifts over the main wheels and hides them, and theirs makes the trail. */
const noseShare = (on: RollingSurface): number => (on.frozen ? 0 : 0.6);

export class WheelEffects {
  readonly mesh: Mesh;
  wind: SmokeWind | null = null;
  /** For tools: puffs in the air now, what the player's wheels throw up, and how much (0..1). */
  readonly shown = { alive: 0, kind: 'none' as ThrownUp | 'none', amount: 0 };
  /** For tools: the wheels behave as if the aircraft did this. */
  debug: Partial<RollingSurface> | null = null;
  private readonly max: number;
  private readonly share: number;
  /** Low draws fewer and larger puffs. */
  private readonly larger: number;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly data: Float32Array[];
  private readonly attrs: InstancedBufferAttribute[];
  private readonly dies: Float32Array;
  private readonly legs = new Map<string, Leg[]>();
  private next = 0;
  private top = 0;
  private clock = 0;
  private lastDeath = 0;
  private dirty = false;
  /** Puffs are stored from here, so that they stay steady far from the middle of the map. */
  private readonly anchor = new Vector3();
  private readonly uNow = uniform(0);
  private readonly uAnchor = uniform(new Vector3());
  private readonly uPxScale = uniform(900);
  private readonly at = new Vector3();
  private readonly p = new Vector3();
  private readonly v = new Vector3();
  private seed = 1986;

  constructor(scene: Scene, low: boolean) {
    this.max = low ? 320 : 900;
    this.share = low ? 0.45 : 1;
    this.larger = low ? 1.35 : 1;
    this.dies = new Float32Array(this.max);
    const g = this.geometry;
    g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.instanceCount = 1; // one square of no size: the shader is ready before the first landing
    this.data = [0, 1, 2, 3].map(() => new Float32Array((this.max * FLOATS) / 4));
    this.attrs = this.data.map((d) => new InstancedBufferAttribute(d, 4).setUsage(DynamicDrawUsage));
    ['aPlace', 'aThrow', 'aLook', 'aRest'].forEach((name, i) => g.setAttribute(name, this.attrs[i]!));

    const aPlace = attribute('aPlace', 'vec4') as unknown as TslVal; // where it left the wheel, and when
    const aThrow = attribute('aThrow', 'vec4') as unknown as TslVal; // its speed then, and the drag
    const aLook = attribute('aLook', 'vec4') as unknown as TslVal; // size from, size to, strength, kind
    const aRest = attribute('aRest', 'vec4') as unknown as TslVal; // wind x and z, life, fall

    const vQ = varying(vec4(0), 'vWheelQ'); // corner, height over the ground in puff sizes, strength
    const vTone = varying(vec4(0), 'vWheelTone');
    const vSun = varying(vec4(0), 'vWheelSun'); // the sun seen from the square, and the share of the puff's life gone
    const vMisc = varying(vec3(0), 'vWheelMisc'); // seed, distance, how grainy

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    mat.vertexNode = Fn(() => {
      const age = this.uNow.sub(aPlace.w).toVar();
      const k = clamp(age.div(max(aRest.z, 0.01)), 0.0, 1.0).toVar();
      const alive = age.greaterThanEqual(0.0).and(age.lessThan(aRest.z));
      const drag = aThrow.w;
      const slowed = float(1.0).sub(exp(drag.mul(age).negate())).div(drag).toVar(); // how long it would have flown without air
      const blown = age.sub(slowed);
      const size = mix(aLook.x, aLook.y, sqrt(k)).toVar();
      const rise = aThrow.y.mul(slowed).sub(aRest.w.mul(blown).div(drag)); // falls ever slower through the air, to an even speed
      const height = max(rise, size.mul(0.3)).toVar();
      const rel = vec3(aThrow.x.mul(slowed).add(aRest.x.mul(blown)), height, aThrow.z.mul(slowed).add(aRest.y.mul(blown)));
      const eye = aPlace.xyz.add(rel).add(this.uAnchor).toVar(); // from the camera, in world directions
      const mid = cameraViewMatrix.mul(vec4(eye, 0.0)).xyz.toVar();
      // Drops in flight are drawn long, the way they move.
      const going = exp(drag.mul(age).negate());
      const move = cameraViewMatrix.mul(vec4(aThrow.x.mul(going), aThrow.y.mul(going).sub(aRest.w.mul(slowed)), aThrow.z.mul(going), 0.0)).xy.toVar();
      const speed = length(move).toVar();
      const ax = select(speed.greaterThan(0.5), move.div(max(speed, 0.01)), vec2(1.0, 0.0)).toVar();
      const ay = vec2(ax.y.negate(), ax.x);
      const long = float(1.0).add(clamp(speed.mul(0.035), 0.0, 1.1));
      const q = positionLocal.xy;
      const half = select(alive, size.mul(0.5), float(0.0));
      const off = ax.mul(q.x.mul(half).mul(long)).add(ay.mul(q.y.mul(half))).toVar();
      const kind = aLook.w;
      const dist = length(mid).toVar();
      // How high this corner stands over the ground: the row of the view matrix that belongs to straight up.
      const upView = cameraViewMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).xyz;
      const over = height.add(dot(upView.xy, off)).div(max(size, 0.01));
      const fade = smoothstep(0.0, 0.05, k).mul(pow(float(1.0).sub(k), 1.25)).mul(smoothstep(1.5, 7.0, dist)).mul(aLook.z);
      vQ.assign(vec4(q, over, fade));
      let tone: TslVal = vec4(...COLOURS.smoke);
      KINDS.forEach((name, i) => { if (i > 0) tone = mix(tone, vec4(...COLOURS[name]), float(kind.greaterThan(i - 0.5))); });
      vTone.assign(tone);
      const sun = cameraViewMatrix.mul(vec4(atmoUniforms.sunDir, 0.0)).xyz;
      vSun.assign(vec4(dot(sun.xy, ax), dot(sun.xy, ay), dot(sun, normalize(mid).negate()), k));
      const grainy = float(kind.greaterThan(0.5).and(kind.lessThan(2.5)).or(kind.greaterThan(4.5)));
      vMisc.assign(vec3(aPlace.w.mul(13.7).add(aPlace.x).fract().mul(50.0), dist, grainy));
      // Runways are drawn pulled towards the eye (polygonOffset, by a few pixels' worth of ground), which would cut the foot off every puff in a
      // straight line. The low corners are pulled a little further, by what those pixels cover on the ground at this distance.
      const eyeUp = max(aPlace.y.add(this.uAnchor.y).negate(), 0.4);
      const low = float(1.0).sub(smoothstep(0.3, 1.1, over));
      const pull = dist.mul(dist).div(eyeUp.mul(this.uPxScale)).mul(PULL_PX).add(0.3).min(dist.mul(0.3)).mul(low);
      const drawn = cameraProjectionMatrix.mul(vec4(mid.xy.add(off), mid.z, 1.0)).toVar();
      const nearer = cameraProjectionMatrix.mul(vec4(0.0, 0.0, mid.z.add(pull).min(-0.6), 1.0)).toVar();
      return vec4(drawn.xy, nearer.z.div(nearer.w).mul(drawn.w), drawn.w);
    })();
    mat.fragmentNode = Fn(() => {
      const q = vQ.xy;
      const r2 = dot(q, q);
      Discard(r2.greaterThan(1.0).or(vQ.w.lessThan(0.004)));
      const k = vSun.w;
      const seed = vMisc.x;
      // Curls that grow with the puff; spray has finer ones, drawn out the way it flies.
      const grain = mix(vec2(1.7, 1.7), vec2(2.2, 5.0), vMisc.z);
      const n1 = vnoise2Node(q.mul(grain).add(vec2(seed, seed.mul(0.37))));
      const n2 = vnoise2Node(q.mul(grain).mul(2.6).add(vec2(seed.mul(0.61), seed).add(k.mul(1.5))));
      const curl = n1.mul(0.62).add(n2.mul(0.38)).toVar();
      const round = float(1.0).sub(r2);
      // Thickest in the middle and gone well before the edge, so that neighbours run into one another; it frays as it thins out.
      const ragged = mix(0.7, 1.3, k).add(vMisc.z.mul(0.12));
      const body = clamp(round.mul(round).mul(float(1.0).add(curl.sub(0.55).mul(ragged.mul(2.0)))), 0.0, 1.0);
      const foot = smoothstep(0.0, 0.22, vQ.z);
      const a = vQ.w.mul(smoothstep(0.0, 0.7, body)).mul(foot).toVar();
      Discard(a.lessThan(0.003));
      const day = smoothstep(-0.06, 0.12, atmoUniforms.sunDir.y).mul(float(1.0).sub(atmoUniforms.overcast.mul(0.85)));
      // A soft ball: lit on the side of the sun, and glowing where the sun shines through it from behind.
      const facing = dot(vec3(q, sqrt(max(round, 0.0))), vSun.xyz);
      const lit = clamp(facing.mul(0.42).add(0.5), 0.0, 1.0).mul(mix(0.72, 1.12, curl));
      const through = pow(clamp(vSun.z.negate(), 0.0, 1.0), 3.0).mul(vTone.w).mul(float(1.1).sub(body.mul(0.6)));
      const sky = mix(atmoUniforms.horizon, atmoUniforms.zenith, 0.35).mul(mix(0.68, 0.98, curl));
      const col = vTone.xyz.mul(atmoUniforms.sunTint.mul(lit.mul(0.95).add(through)).mul(day).add(sky));
      const haze = float(1.0).sub(exp(vMisc.y.mul(-0.000042))).mul(0.76);
      return vec4(mix(col, atmoUniforms.horizon, haze), a);
    })();
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11.4;
    scene.add(this.mesh);
  }

  private rand(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  private puff(kind: ThrownUp, at: Vector3, vel: Vector3, side: number, strength: number, bornS: number): void {
    if (this.clock >= this.lastDeath || this.anchor.distanceToSquared(at) > 4e7) { // nothing in the air, or the aircraft has been put elsewhere
      this.anchor.copy(at);
      this.dies.fill(0);
      this.data[3]!.fill(0);
      this.next = this.top = 0;
    }
    const l = LOOKS[kind];
    const speed = Math.hypot(vel.x, vel.z);
    const fx = vel.x / Math.max(speed, 0.1);
    const fz = vel.z / Math.max(speed, 0.1);
    const out = side * speed * l.side * (0.35 + 0.95 * this.rand());
    const along = speed * l.along * (0.65 + 0.7 * this.rand());
    const big = (0.75 + 0.5 * this.rand()) * this.larger;
    const life = l.lifeS * (0.7 + 0.6 * this.rand());
    const w = this.wind?.at(at.x, -at.z, at.y + 2);
    const i = this.next;
    this.next = (i + 1) % this.max;
    this.top = Math.max(this.top, i + 1);
    const [place, thrown, look, rest] = this.data as [Float32Array, Float32Array, Float32Array, Float32Array];
    const o = i * 4;
    place[o] = at.x - this.anchor.x + (this.rand() - 0.5) * 0.3;
    place[o + 1] = at.y - this.anchor.y;
    place[o + 2] = at.z - this.anchor.z + (this.rand() - 0.5) * 0.3;
    place[o + 3] = bornS;
    thrown[o] = fx * along - fz * out;
    thrown[o + 1] = speed * l.up * (0.4 + 0.9 * this.rand());
    thrown[o + 2] = fz * along + fx * out;
    thrown[o + 3] = l.drag;
    look[o] = l.from * big;
    look[o + 1] = l.to * big * (0.55 + 0.45 * strength);
    look[o + 2] = l.alpha * (0.35 + 0.65 * strength) * (0.8 + 0.4 * this.rand());
    look[o + 3] = KINDS.indexOf(kind);
    rest[o] = w?.x ?? 0;
    rest[o + 1] = -(w?.y ?? 0);
    rest[o + 2] = life;
    rest[o + 3] = l.fall;
    this.dies[i] = bornS + life;
    this.lastDeath = Math.max(this.lastDeath, bornS + life);
    this.dirty = true;
  }

  /** One leg, one picture: `at` is where its tyres stand (three.js axes), `slipMs` how fast they are dragged sideways. */
  private roll(leg: Leg, at: Vector3, vel: Vector3, contact: boolean, sinkMs: number, slipMs: number, size: number, on: RollingSurface, dt: number): { kind: ThrownUp; amount: number } | null {
    const speed = Math.hypot(vel.x, vel.z);
    const fresh = !leg.seen || leg.last.distanceToSquared(at) > 300 * 300;
    if (fresh) leg.last.copy(at);
    // An aircraft met while it is already rolling has its wheels turning.
    if (leg.spinMs < 0) leg.spinMs = contact ? speed : 0;
    leg.seen = true;
    let made: { kind: ThrownUp; amount: number } | null = null;
    if (contact && dt > 0 && !fresh) {
      const thrown = wheelThrow(speed, on);
      const paved = on.kind === 'asphalt';
      const smoke = paved ? tyreSmokeAmount(Math.max(speed - leg.spinMs, slipMs * 3), sinkMs, on.frozen || on.slushy ? Math.max(on.wet, 0.8) : on.wet) : 0;
      made = smoke > 0.05 && smoke > (thrown?.amount ?? 0) ? { kind: 'smoke', amount: smoke } : thrown;
      if (made) {
        leg.owed = Math.min(leg.owed + LOOKS[made.kind].rate * this.share * size * (0.4 + 0.6 * made.amount) * dt, 24);
        const n = Math.floor(leg.owed);
        leg.owed -= n;
        for (let i = 0; i < n; i++) {
          const t = (i + this.rand()) / n;
          this.p.lerpVectors(leg.last, at, t);
          leg.side = -leg.side;
          this.puff(made.kind, this.p, vel, leg.side * size, made.amount, this.clock - (1 - t) * dt);
        }
      }
    }
    leg.spinMs = spinUp(leg.spinMs, speed, contact, dt);
    leg.last.copy(at);
    return made;
  }

  private legsOf(id: string, n: number): Leg[] {
    let l = this.legs.get(id);
    if (!l) this.legs.set(id, l = Array.from({ length: n }, newLeg));
    return l;
  }

  update(spec: AircraftSpec, f: WheelFrame): void {
    this.clock += f.dt;
    const eye = f.camera.position;
    this.shown.kind = 'none';
    this.shown.amount = 0;
    const s = f.state;
    this.v.set(s.vel.x, s.vel.z, -s.vel.y);
    const units = spec.gear.units.filter((u) => u.kind === 'wheel');
    const legs = this.legsOf('player', units.length);
    this.at.setFromMatrixPosition(f.body);
    // High up nothing is worked out; the wheels stop turning in the bay.
    if (s.data.altitudeAgl < 60 && this.at.distanceToSquared(eye) < SEEN_M ** 2) {
      const kindAt = f.surfaceAt(s.pos.x, s.pos.y);
      const top = f.runwayTop(s.pos.x, s.pos.y) ?? -Infinity;
      const e = f.body.elements;
      const slip = Math.abs(this.v.x * e[0]! + this.v.y * e[1]! + this.v.z * e[2]!);
      units.forEach((u, i) => {
        const g = s.gear.find((x) => x.name === u.name);
        const leg = legs[i]!;
        this.at.set(u.attachM[1], -(u.attachM[2] + u.freeLengthM - (g?.compression ?? 0)), -u.attachM[0]).applyMatrix4(f.body);
        // It leaves the ground behind the wheels, clear of the rear pair of a bogie.
        this.at.addScaledVector(this.v, -(u.steer ? 0.5 : 1.7) / Math.max(this.v.length(), 1));
        this.at.y = Math.max(this.at.y, top);
        if (s.gearPos < 0.5) leg.spinMs = 0;
        const on: RollingSurface = { ...f.runway, kind: kindAt, heightM: s.pos.z, ...this.debug };
        const made = this.roll(leg, this.at, this.v, !!g?.contact, g?.touchdownSink ?? 1, slip, u.steer ? noseShare(on) : 1, on, f.dt);
        if (made && made.amount > this.shown.amount) Object.assign(this.shown, made);
      });
    } else for (const l of legs) Object.assign(l, { seen: false, spinMs: 0, owed: 0 });

    for (const o of f.guests) {
      this.at.set(o.pos.x, o.groundZ, -o.pos.y);
      if (this.at.distanceToSquared(eye) > SEEN_M ** 2) continue;
      const groundZ = Math.max(o.groundZ, f.runwayTop(o.pos.x, o.pos.y) ?? -Infinity);
      this.v.set(o.vel.x, 0, -o.vel.y);
      const speed = Math.max(Math.hypot(o.vel.x, o.vel.y), 0.1);
      const fx = o.vel.x / speed;
      const fy = o.vel.y / speed;
      const on: RollingSurface = { ...f.runway, kind: f.surfaceAt(o.pos.x, o.pos.y), heightM: o.groundZ, ...this.debug };
      const legsHere = this.legsOf(o.id, GUEST_LEGS.length);
      GUEST_LEGS.forEach(([ahead, right], i) => {
        this.at.set(o.pos.x + fx * ahead + fy * right, groundZ, -(o.pos.y + fy * ahead - fx * right));
        this.roll(legsHere[i]!, this.at, this.v, o.rolling, 1, 0, i === 0 ? noseShare(on) : 1, on, f.dt);
      });
    }

    this.uNow.value = this.clock;
    this.uPxScale.value = f.pxScale;
    this.uAnchor.value.copy(this.anchor).sub(eye);
    const live = this.clock < this.lastDeath;
    this.shown.alive = live ? this.dies.reduce((n, d) => n + (d > this.clock ? 1 : 0), 0) : 0;
    this.geometry.instanceCount = live ? this.top : 1;
    if (this.dirty) for (const a of this.attrs) a.needsUpdate = true;
    this.dirty = false;
  }
}
