import { joinParts } from './joinParts';
import { plumePath, type PlumePoint, type SmokeWind } from './smokeWind';
import {
  BoxGeometry, CircleGeometry, ConeGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Quaternion, SphereGeometry, Vector3, type Material, type Object3D,
} from 'three';
import type { AirbaseAtmosphere, BasePropPlacement, CampaignAtmospherePlan, ParkedAircraftPlacement } from '../campaign/atmospherePlan';
import { registeredAircraftSpec, type AmbientBurst, type AmbientTracer, type BattleZone } from '../sim';
import { toThree } from './frames';
import { buildSimpleAircraftMesh } from './models/aircraftMeshes';
import { standingAircraft } from './unitModels';
import type { EffectSink } from './strikeView';
import { offsetUnits } from './depthDir';

// 3D Renderer for the Living Ground War & Stage-Appropriate Airbase Atmosphere.
//
// Lazily constructs and distance-culls each airbase's apron life (parked NATO/Soviet aircraft on
// landing-gear struts, concrete HAS shelters & earthen revetments, rotating search radar dishes,
// rotating airfield beacons, flashing QRA alert strobes, fuel bowsers, ammo stacks, air-defense
// pickets, and bomb craters on cratered Soviet strips) plus live battlefield tracers, artillery/
// shore-bombardment impacts, and persistent stage smoke columns (e.g. burning Reykjavík visible
// across Faxaflói Bay during the Greenland Evacuation takeoff).

const AIRBASE_BUILD_RANGE_M = 30_000;
const AIRBASE_SHOW_RANGE_M = 36_000;
const ANIM_RANGE_M = 14_000;

const pbr = (color: string, roughness = 0.78, metalness = 0.14) =>
  new MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: 0.7 });

const MAT = {
  concrete: pbr('#868a88', 0.90, 0.04),
  concreteDark: pbr('#5d6160', 0.92, 0.04),
  earth: pbr('#5b5441', 0.95, 0.02),
  natoOlive: pbr('#4f573d', 0.72, 0.18),
  natoDark: pbr('#353b29', 0.68, 0.22),
  sovietGreen: pbr('#465236', 0.70, 0.20),
  sovietDark: pbr('#2f3825', 0.66, 0.24),
  fuelTank: pbr('#b9c0c4', 0.45, 0.48),
  yellow: pbr('#d4a72c', 0.55, 0.2),
  steel: pbr('#5a6168', 0.45, 0.55),
  dark: pbr('#1c1f22', 0.75, 0.3),
  char: pbr('#191817', 0.95, 0.05),
  crater: new MeshBasicMaterial({
    color: '#201c17',
    transparent: true,
    opacity: 0.88,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: offsetUnits(-2),
  }),
  beaconGreen: new MeshBasicMaterial({ color: '#45ff98', toneMapped: false }),
  beaconWhite: new MeshBasicMaterial({ color: '#f5fbff', toneMapped: false }),
  beaconAmber: new MeshBasicMaterial({ color: '#ffb833', toneMapped: false }),
  beaconRed: new MeshBasicMaterial({ color: '#ff3b30', toneMapped: false }),
  beaconOff: pbr('#2b3035', 0.6, 0.2),
  tracerSoviet: new MeshBasicMaterial({ color: '#ff5232', toneMapped: false }),
  tracerNato: new MeshBasicMaterial({ color: '#ffe07a', toneMapped: false }),
  flareGreen: new MeshBasicMaterial({ color: '#58ff8a', toneMapped: false }),
  flareRed: new MeshBasicMaterial({ color: '#ff4848', toneMapped: false }),
};

const TRACER_GEO = new BoxGeometry(0.45, 0.45, 16);
const FLARE_GEO = new SphereGeometry(1.05, 8, 6);

const box = (w: number, h: number, l: number, m: Material, x = 0, y = 0, z = 0): Mesh => {
  const b = new Mesh(new BoxGeometry(w, h, l), m);
  b.position.set(x, y, z);
  return b;
};

/** Estimate parking elevation above ground so procedural aircraft meshes sit naturally on landing gear struts. */
function parkedGearHeightM(aircraftId: string): number {
  return registeredAircraftSpec(aircraftId)?.role?.parkedGearHeightM ?? 2.0;
}

/** Simple tricycle landing gear, struts and tyres, under a parked jet whose middle stands `gearH` above the ramp. */
export function addParkedGear(root: Group, gearH: number): void {
  const nose = new Mesh(new CylinderGeometry(0.11, 0.11, gearH, 6), MAT.steel);
  nose.position.set(0, gearH * 0.5, -4.0);
  root.add(nose);
  for (const sx of [-1.8, 1.8]) {
    const main = new Mesh(new CylinderGeometry(0.14, 0.14, gearH, 6), MAT.steel);
    main.position.set(sx, gearH * 0.5, 1.4);
    root.add(main);
    const wheel = new Mesh(new CylinderGeometry(0.45, 0.45, 0.3, 8).rotateZ(Math.PI / 2), MAT.dark);
    wheel.position.set(sx, 0.45, 1.4);
    root.add(wheel);
  }
}

function buildParkedAircraft(p: ParkedAircraftPlacement): Group | null {
  const root = p.damaged ? buildPlainParked(p) : standingAircraft(p.aircraftId, true, () => buildPlainParked(p));
  if (root) root.rotation.y = -(p.headingDeg * Math.PI) / 180;
  return root;
}

function buildPlainParked(p: ParkedAircraftPlacement): Group | null {
  const built = buildSimpleAircraftMesh(p.aircraftId);
  if (!built) return null;
  const root = new Group();
  const gearH = p.damaged ? 0.85 : parkedGearHeightM(p.aircraftId);
  built.group.position.y = gearH;
  if (p.damaged) {
    built.group.rotation.z = 0.16;
    built.group.rotation.x = -0.07;
    built.group.traverse((o) => {
      if ((o as Mesh).isMesh) (o as Mesh).material = MAT.char;
    });
  } else {
    addParkedGear(root, gearH);
  }
  root.add(built.group);
  joinParts(root);
  return root;
}

interface AnimatedBeacon {
  rotor: Object3D;
  speedRadS: number;
}

interface AnimatedStrobe {
  lamp: Mesh;
  phase: number;
  freqHz: number;
}

function buildProp(
  p: BasePropPlacement,
  beaconMode: AirbaseAtmosphere['beaconMode'],
  radars: Object3D[],
  beacons: AnimatedBeacon[],
  strobes: AnimatedStrobe[],
): Group {
  const g = new Group();
  g.rotation.y = -(p.headingDeg * Math.PI) / 180;

  switch (p.kind) {
    case 'has-shelter': {
      // Cold War NATO Hardened Aircraft Shelter (arched concrete bunker + blast doors + taxi apron slab)
      const geo = new CylinderGeometry(13.5, 13.5, 32, 16, 1, false, -Math.PI / 2, Math.PI);
      geo.rotateX(Math.PI / 2);
      const arch = new Mesh(geo, MAT.concrete);
      arch.scale.set(1, 0.62, 1);
      g.add(arch);
      g.add(box(24, 6.2, 0.7, MAT.concreteDark, 0, 3.1, -15.9));
      g.add(box(27.5, 0.35, 36, MAT.concreteDark, 0, 0.18, 0));
      break;
    }
    case 'revetment': {
      // Soviet forward airhead U-shaped earthen blast berm
      g.add(box(2.8, 3.2, 24, MAT.earth, -11.5, 1.6, 0));
      g.add(box(2.8, 3.2, 24, MAT.earth, 11.5, 1.6, 0));
      g.add(box(25.8, 3.2, 2.8, MAT.earth, 0, 1.6, 11.5));
      break;
    }
    case 'radar-tower': {
      // Airfield surveillance radar mast + continuously rotating lattice dish
      g.add(box(4.2, 8.5, 4.2, MAT.concrete, 0, 4.25, 0));
      const mast = new Mesh(new CylinderGeometry(0.45, 0.65, 3.8, 8), MAT.steel);
      mast.position.y = 10.4;
      g.add(mast);
      const rotor = new Group();
      rotor.position.y = 12.6;
      const dish = box(6.4, 2.4, 0.45, MAT.fuelTank, 0, 0, 0);
      dish.rotation.x = -0.18;
      rotor.add(dish);
      rotor.add(box(1.4, 0.9, 1.6, MAT.steel, 0, -0.5, 0.8));
      g.add(rotor);
      radars.push(rotor);
      break;
    }
    case 'beacon-tower': {
      // Airport control mast with rotating green/white (NATO peacetime) or amber/red (surge/evac) beacon
      g.add(box(2.4, 15.0, 2.4, MAT.steel, 0, 7.5, 0));
      g.add(box(3.4, 1.2, 3.4, MAT.concreteDark, 0, 15.4, 0));
      const rotor = new Group();
      rotor.position.y = 16.5;
      const isOff = beaconMode === 'cratered-blackout';
      const matA = isOff
        ? MAT.beaconOff
        : beaconMode === 'evacuation'
          ? MAT.beaconRed
          : beaconMode === 'crisis-alert'
            ? MAT.beaconAmber
            : MAT.beaconGreen;
      const matB = isOff
        ? MAT.beaconOff
        : beaconMode === 'evacuation' || beaconMode === 'crisis-alert'
          ? MAT.beaconRed
          : MAT.beaconWhite;
      const lensA = new Mesh(new SphereGeometry(0.75, 10, 8), matA);
      lensA.position.z = -0.9;
      const lensB = new Mesh(new SphereGeometry(0.75, 10, 8), matB);
      lensB.position.z = 0.9;
      rotor.add(lensA, lensB);
      g.add(rotor);
      if (!isOff) beacons.push({ rotor, speedRadS: beaconMode === 'evacuation' || beaconMode === 'crisis-alert' ? 3.2 : 1.4 });
      break;
    }
    case 'alert-strobe': {
      // Flashing QRA scramble / evacuation apron warning strobe pole
      const pole = new Mesh(new CylinderGeometry(0.14, 0.18, 4.8, 6), MAT.steel);
      pole.position.y = 2.4;
      g.add(pole);
      const lampMat = p.color === 'red' ? MAT.beaconRed : p.color === 'green' ? MAT.beaconGreen : MAT.beaconAmber;
      const lamp = new Mesh(new SphereGeometry(0.82, 10, 8), lampMat);
      lamp.position.y = 5.1;
      g.add(lamp);
      strobes.push({ lamp, phase: (p.x * 0.017 + p.y * 0.023) % (Math.PI * 2), freqHz: p.color === 'red' ? 2.4 : 1.5 });
      break;
    }
    case 'fuel-truck': {
      // Aviation fuel bowser truck
      g.add(box(2.7, 1.4, 8.6, MAT.yellow, 0, 1.15, 0));
      g.add(box(2.6, 1.8, 2.3, MAT.yellow, 0, 1.6, -3.2));
      const tank = new Mesh(new CylinderGeometry(1.15, 1.15, 5.8, 12).rotateX(Math.PI / 2), MAT.fuelTank);
      tank.position.set(0, 2.25, 1.0);
      g.add(tank);
      break;
    }
    case 'ammo-stack': {
      // Palletized wartime ordnance revetment / missile cradles
      g.add(box(7.5, 1.2, 5.0, MAT.earth, 0, 0.6, 0));
      for (const sx of [-2.0, 0, 2.0]) {
        g.add(box(1.3, 1.1, 3.8, MAT.natoOlive, sx, 1.55, 0));
      }
      break;
    }
    case 'repair-truck': {
      // Soviet BAO runway-engineering dump truck / grader near bomb craters
      g.add(box(2.8, 1.5, 7.6, MAT.sovietGreen, 0, 1.2, 0));
      g.add(box(2.7, 1.7, 2.1, MAT.sovietDark, 0, 1.65, -2.6));
      g.add(box(3.4, 0.9, 0.5, MAT.yellow, 0, 0.7, -4.1));
      break;
    }
    case 'nato-sam': {
      // NATO MIM-23 Hawk / Rapier base air-defense launcher + radar pallet
      g.add(box(3.4, 1.2, 6.2, MAT.natoOlive, 0, 0.9, 0));
      for (const sx of [-0.85, 0, 0.85]) {
        const m = new Mesh(new ConeGeometry(0.24, 4.4, 8).rotateX(-0.95), MAT.fuelTank);
        m.position.set(sx, 2.45, -0.3);
        g.add(m);
      }
      break;
    }
    case 'nato-vehicle': {
      // NATO Marine / USAF staging truck / armored car
      g.add(box(2.6, 1.6, 6.8, MAT.natoOlive, 0, 1.25, 0));
      g.add(box(2.5, 1.2, 2.2, MAT.natoDark, 0, 1.9, -2.1));
      break;
    }
    case 'soviet-vehicle': {
      // Soviet occupation BMP / BTR / KamAZ picket on captured apron
      g.add(box(2.9, 1.35, 6.8, MAT.sovietGreen, 0, 1.05, 0));
      g.add(box(1.7, 0.75, 1.9, MAT.sovietDark, 0, 2.0, -0.2));
      break;
    }
    case 'runway-crater': {
      // Dark blasted bomb crater on a cratered Soviet airhead runway
      const sc = p.scale ?? 1.0;
      const outer = new Mesh(new CircleGeometry(9.5 * sc, 20).rotateX(-Math.PI / 2), MAT.crater);
      outer.position.y = 0.36;
      const rim = new Mesh(new CylinderGeometry(6.2 * sc, 9.0 * sc, 0.55, 16), MAT.earth);
      rim.position.y = 0.25;
      g.add(outer, rim);
      break;
    }
  }

  return g;
}

interface BuiltAirbase {
  plan: AirbaseAtmosphere;
  group: Group | null;
  radars: Object3D[];
  beacons: AnimatedBeacon[];
  strobes: AnimatedStrobe[];
}

export class TheaterAtmosphereView {
  readonly group = new Group();
  private airbases: BuiltAirbase[] = [];
  private zones: BattleZone[] = [];
  private readonly lines = new Map<string, { line: PlumePoint[]; at: number }>();
  private readonly zoneNextEmit = new Map<string, number>();
  private readonly tracerMeshes = new Map<number, Mesh>();
  private readonly seenBursts = new Set<number>();
  private readonly tmp = new Vector3();
  private readonly dir = new Vector3();
  private readonly q = new Quaternion();
  private readonly fwd = new Vector3(0, 0, -1);

  constructor(
    private readonly fx: EffectSink,
    private readonly groundAt: (x: number, y: number) => number,
    private readonly wind: SmokeWind,
  ) {}

  /** Load a new stage-specific CampaignAtmospherePlan (replaces any previous base props & zones). */
  setPlan(plan: CampaignAtmospherePlan): void {
    for (const ab of this.airbases) {
      if (ab.group) this.group.remove(ab.group);
    }
    this.airbases = plan.airbases.map((ab) => ({
      plan: ab,
      group: null,
      radars: [],
      beacons: [],
      strobes: [],
    }));
    this.zones = plan.battleZones;
    this.zoneNextEmit.clear();
    this.lines.clear();
    for (const m of this.tracerMeshes.values()) this.group.remove(m);
    this.tracerMeshes.clear();
    this.seenBursts.clear();
  }

  /** The way the smoke of a burning town or battlefield goes, worked out again as the wind changes. */
  private lineOf(z: BattleZone, nowS: number): PlumePoint[] {
    const old = this.lines.get(z.id);
    if (old && nowS >= old.at && nowS - old.at < 20) return old.line;
    const g = Math.max(0, this.groundAt(z.x, z.y));
    // The puffs drift on by themselves once made, so the line is only as long as the first part of the way.
    const line = plumePath(z.kind === 'burning-city' ? 900 : 120, z.plumeHeightM, 50, 12, (up) => this.wind.at(z.x, z.y, g + up));
    this.lines.set(z.id, { line, at: nowS });
    return line;
  }

  private buildAirbase(entry: BuiltAirbase): void {
    const g = new Group();
    const ab = entry.plan;

    for (const ac of ab.aircraft) {
      const m = buildParkedAircraft(ac);
      if (!m) continue;
      const gz = Math.max(0, this.groundAt(ac.x, ac.y));
      m.position.set(ac.x, gz, -ac.y);
      g.add(m);
    }

    for (const pr of ab.props) {
      const m = buildProp(pr, ab.beaconMode, entry.radars, entry.beacons, entry.strobes);
      const gz = Math.max(0, this.groundAt(pr.x, pr.y));
      m.position.set(pr.x, gz, -pr.y);
      g.add(m);
    }

    entry.group = g;
    this.group.add(g);
  }

  /** Eagerly build any airbases already close to `(x, y)` so Keflavík apron life is visible on frame 1. */
  prime(x: number, y: number, rangeM = 18_000): void {
    for (const ab of this.airbases) {
      if (!ab.group && Math.hypot(ab.plan.x - x, ab.plan.y - y) <= rangeM) {
        this.buildAirbase(ab);
      }
    }
  }

  /** Update distance-culled airbase props, animated beacons/radars, persistent stage smoke columns, and ambient firefights. */
  update(
    cameraX: number,
    cameraY: number,
    dt: number,
    nowS: number,
    tracers: ReadonlyArray<AmbientTracer>,
    bursts: ReadonlyArray<AmbientBurst>,
  ): void {
    // 1. Stream & animate airbase atmosphere groups by distance
    let builtOne = false;
    for (const ab of this.airbases) {
      const d = Math.hypot(ab.plan.x - cameraX, ab.plan.y - cameraY);
      if (!ab.group) {
        if (!builtOne && d < AIRBASE_BUILD_RANGE_M) {
          this.buildAirbase(ab);
          builtOne = true;
        }
        continue;
      }
      ab.group.visible = d < (ab.group.visible ? AIRBASE_SHOW_RANGE_M : AIRBASE_BUILD_RANGE_M);
      if (!ab.group.visible || d > ANIM_RANGE_M) continue;

      for (const r of ab.radars) r.rotation.y += dt * 1.15;
      for (const b of ab.beacons) b.rotor.rotation.y += dt * b.speedRadS;
      for (const s of ab.strobes) {
        const pulse = Math.sin(nowS * Math.PI * 2 * s.freqHz + s.phase);
        s.lamp.visible = pulse > 0.25;
      }
    }

    // 2. Persistent stage smoke plumes & burning ground fires (distance-culled per zone!)
    for (const z of this.zones) {
      if (z.smokeIntensity <= 0 && z.fireIntensity <= 0) continue;
      const d = Math.hypot(z.x - cameraX, z.y - cameraY);
      if (d > z.visibleRangeM) continue;

      const nextAt = this.zoneNextEmit.get(z.id) ?? 0;
      if (nowS < nextAt) continue;
      // Scale emission cadence by distance so distant burning cities stay crisp while keeping particle budget light
      const baseInterval = z.kind === 'burning-city' ? 0.42 : 0.65;
      const distSlowdown = d > 18_000 ? 1.45 : 1.0;
      this.zoneNextEmit.set(z.id, nowS + (baseInterval + Math.random() * 0.25) * distSlowdown);

      const ang = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * Math.min(z.radiusM * 0.35, 160);
      const sx = z.x + Math.cos(ang) * r;
      const sy = z.y + Math.sin(ang) * r;
      const sz = Math.max(0, this.groundAt(sx, sy));

      // Stacked smoke column puffs rising into the North Atlantic breeze
      const isCity = z.kind === 'burning-city';
      const isAftermath = z.kind === 'aftermath';
      const puffs = isCity ? 3 : 2;
      const line = this.lineOf(z, nowS);
      for (let k = 0; k < puffs; k++) {
        const frac = (k + Math.random()) / puffs;
        // Along the line the wind carries this fire's smoke.
        const at = frac * (line.length - 1.001);
        const a = line[Math.floor(at)]!;
        const b = line[Math.floor(at) + 1]!;
        const part = at - Math.floor(at);
        const h = 10 + a.up + (b.up - a.up) * part;
        const driftX = a.e + (b.e - a.e) * part + (Math.random() - 0.5) * (18 + frac * 55);
        const driftZ = -(a.n + (b.n - a.n) * part) + (Math.random() - 0.5) * (18 + frac * 55);
        const size = (isCity ? 34 : 14) + frac * (isCity ? 82 : 28) * z.smokeIntensity;
        const shade = isAftermath
          ? 0.48 + Math.random() * 0.16
          : isCity
            ? 0.08 + frac * 0.10
            : 0.14 + frac * 0.16;
        const life = isCity ? 18 + Math.random() * 8 : 11 + Math.random() * 5;
        this.fx.smoke(this.tmp.set(sx + driftX, sz + h, -sy + driftZ), nowS, life, size, shade);
      }

      // Warm flickering fire glow at the base of active conflagrations / cratered fuel farms
      if (z.fireIntensity > 0 && Math.random() < z.fireIntensity) {
        const glowSize = (isCity ? 38 : 14) * (0.75 + Math.random() * 0.5);
        this.fx.glow(this.tmp.set(sx, sz + (isCity ? 14 : 4), -sy), nowS, 1.1, glowSize, 0.55 + Math.random() * 0.35);
      }
    }

    // 3. Ambient battlefield tracers & signal flares
    const liveIds = new Set<number>();
    for (const tr of tracers) {
      liveIds.add(tr.id);
      let mesh = this.tracerMeshes.get(tr.id);
      const isFlare = tr.faction === 'flare-green' || tr.faction === 'flare-red';
      if (!mesh) {
        const mat = tr.faction === 'soviet'
          ? MAT.tracerSoviet
          : tr.faction === 'nato'
            ? MAT.tracerNato
            : tr.faction === 'flare-green'
              ? MAT.flareGreen
              : MAT.flareRed;
        mesh = new Mesh(isFlare ? FLARE_GEO : TRACER_GEO, mat);
        this.group.add(mesh);
        this.tracerMeshes.set(tr.id, mesh);
      }
      toThree(tr.pos, mesh.position);
      if (isFlare) {
        if (Math.random() < 0.35) {
          this.fx.smoke(mesh.position, nowS, 3.2, 3.2, 0.85);
        }
      } else {
        const sp = Math.hypot(tr.vel.x, tr.vel.y, tr.vel.z);
        if (sp > 1) {
          this.dir.set(tr.vel.x / sp, tr.vel.z / sp, -tr.vel.y / sp);
          this.q.setFromUnitVectors(this.fwd, this.dir);
          mesh.quaternion.copy(this.q);
        }
      }
    }
    for (const [id, mesh] of this.tracerMeshes) {
      if (!liveIds.has(id)) {
        this.group.remove(mesh);
        this.tracerMeshes.delete(id);
      }
    }

    // 4. Artillery, naval shore-bombardment, muzzle flashes & secondary battleground bursts
    for (const b of bursts) {
      if (this.seenBursts.has(b.id)) continue;
      this.seenBursts.add(b.id);
      toThree(b.pos, this.tmp);
      const sc = b.scale;
      if (b.kind === 'muzzle-flash') {
        this.fx.glow(this.tmp, nowS, 0.22, 8 * sc, 1.0);
        this.fx.smoke(
          new Vector3(this.tmp.x, this.tmp.y + 1.5, this.tmp.z),
          nowS,
          2.2,
          3.8 * sc,
          0.62,
        );
        continue;
      }
      this.fx.glow(this.tmp, nowS, 0.65, 22 * sc, 1.15);
      const puffs = b.kind === 'naval-shell' ? 6 : b.kind === 'secondary' ? 3 : 4;
      for (let k = 0; k < puffs; k++) {
        this.fx.smoke(
          new Vector3(
            this.tmp.x + (Math.random() - 0.5) * 18 * sc,
            this.tmp.y + 4 + k * 9 * sc,
            this.tmp.z + (Math.random() - 0.5) * 18 * sc,
          ),
          nowS + k * 0.04,
          b.maxAgeS,
          (11 + Math.random() * 7) * sc,
          0.22 + Math.random() * 0.16,
        );
      }
    }
    if (this.seenBursts.size > 300) {
      this.seenBursts.clear();
      for (const b of bursts) this.seenBursts.add(b.id);
    }
  }
}
