import { atmosphere } from '../atmosphere';
import { bodyAxes } from '../attitude';
import type { Rng } from '../battle/rng';
import { clamp, dot, length, normalize, scale, sub, type Quat, type Vec3 } from '../vec';
import type { CarriedStore, WeaponClass, WeaponSpec } from '../weapons';
import { DELAY_FUZE_S, forecastImpact, stepBomb, type BombInFlight, type FuzeSetting, type ImpactForecast } from './bombs';
import { blastKpa, poisson } from './damage';
import { alongBridgeM, bridgeGap, bridgeLengthM, isIdleBridge } from './bridges';
import { PIERCE_MS, addCrater, clearStripM, isCut, onRunway, runwayState, stripNeededM } from './runwayCuts';
import { runwayFrame, type RunwaySpec } from '../world';
import { burstOnGround, canDeployTuchaSmoke, insideFootprint, isMobileSamType, scheduleMobileSamScoot, type GroundTarget } from './groundTargets';
import { takeCover } from './takeCover';

// The bomber's side of the fight (build W1): choosing a bomb, the bay doors, the master arm switch, releasing a ripple of bombs, bombs falling,
// fuzes, bursts on the ground, and what they do to ground targets (and, if the pilot is careless, to the jet). The flight of the bomb is in
// bombs.ts and the damage to a target in groundTargets.ts; this file is the switchboard between them. Pure and deterministic.

/** Bombs per press of Enter, as `]` cycles them (SF2's ripple quantity), and the gaps between them (`[`, SF2's ripple interval), in seconds. */
export const RIPPLE_COUNTS = [1, 2, 3, 4, 6, 99] as const;
export const RIPPLE_INTERVALS_S = [0.1, 0.2, 0.3, 0.5, 1.0] as const;
export const rippleWords = (n: number): string => (n >= 99 ? 'ALL' : String(n));

/** The pull-up the toss cue is worked out for: this many g, up to this climb, starting this long after the cue. */
const TOSS_PULL_G = 4;
const TOSS_CLIMB_RAD = (35 * Math.PI) / 180;
const TOSS_REACTION_S = 0.8;

/** Steering for a toss attack, shown on the head-up display. */
export interface TossCue {
  /** Running in; pull up now; climbing towards the release; gone past the target. */
  phase: 'run' | 'pull' | 'release' | 'passed';
  /** Seconds until the pull-up. */
  pullInS: number;
  /** Seconds until the release at the present speed and climb. */
  releaseInS: number;
  /** The target is this far to the right of the track, metres. */
  acrossM: number;
  rangeM: number;
  /** Pointing closely enough at the target for the bombs to go. */
  lined: boolean;
  armed: boolean;
}

/** The bay doors take this long to go from shut to fully open (s), and stay open this long after a bomb run if the release opened them. */
export const BAY_TRAVEL_S = 1.6;
const BAY_CLOSE_DELAY_S = 1.5;
/** Fully open enough to drop through. */
const BAY_OPEN_ENOUGH = 0.95;
/** A release waits this long for the doors before giving up (s). */
const BAY_WAIT_LIMIT_S = 6;

/** Speed the ejector racks push a bomb away from the jet, m/s (estimated). */
const EJECT_BAY_MS = 2.5;
const EJECT_PYLON_MS = 1.0;

/** Own-bomb hazard: the jet's size to a fragment (m2, estimated), the blast that breaks it (kPa), and how many fragment hits bring it down. */
const JET_PRESENTED_M2 = 45;
const JET_KILL_KPA = 35;
const JET_KILL_HITS = 4;
const SELF_REACH_M = 500;

const MAX_BOMB_FLIGHT_S = 240;

/** A JP233 pass empties the bay in this time, whatever the ripple is set to: 1,200 m of runway at 240 m/s. */
export const DISPENSE_S = 5;
/** Bomblets are thrown out to both sides, up to this fast (m/s), which spreads them over some 25 m by the time they land. */
const BOMBLET_SIDE_MS = 6;
/** Their parachutes want a low drop. Above the first height some fail, above the second nearly all do. */
const BOMBLET_LOW_M = 100;
const BOMBLET_HIGH_M = 300;
const BOMBLET_DUDS = 0.1;
/** With a runway picked and this close, Enter arms the dispenser and it starts by itself. */
const AUTO_DISPENSE_FROM_M = 15_000;
const AUTO_DISPENSE_CROSS_M = 60;
/** The crew hears how a runway stands once no bomb has fallen on it for this long. */
const RUNWAY_REPORT_S = 1.2;
const MAX_CRATERS = 200;
/** Whether a store hangs on this pylon, straight or on the pylon's multiple rack. */
const onPylon = (c: CarriedStore, pylonId: string): boolean => c.station.id === pylonId || c.rackGroupId === pylonId;
const isBombClass = (c: WeaponClass): boolean => c === 'bomb' || c === 'bomb-retarded' || c === 'lgb' || c === 'cluster';

export type StrikeEvent =
  | { kind: 'bombRelease'; time: number; weapon: string; stationId: string; left: number }
  | { kind: 'bombBurst'; time: number; pos: Vec3; weapon: string; buried: boolean; water?: boolean; bomblet?: boolean; hits: Array<{ uid: string; name: string; destroyedNow: boolean; damage: number }>; score: { distM: number; bearingDeg: number; targetName: string } | null; byId?: string }
  /** How a runway stands after an attack: the longest clear strip, and what the aircraft there need. */
  | { kind: 'runwayState'; time: number; uid: string; name: string; cut: boolean; holes: number; clearM: number; needM: number; byId?: string }
  | { kind: 'bombDud'; time: number; pos: Vec3; weapon: string; why: string; byId?: string }
  | { kind: 'selfHit'; time: number; kpa: number; fragmentHits: number; destroyed: boolean; distM: number }
  | { kind: 'bay'; time: number; state: 'opening' | 'open' | 'closing' | 'closed' }
  /** `byId` is set when someone other than the player dropped or fired what destroyed it. */
  | { kind: 'groundKill'; time: number; uid: string; name: string; pos: Vec3; burns: boolean; byId?: string };

/** What the strike system needs from the engagement that owns it. */
export interface StrikeHooks {
  stores(): CarriedStore[];
  removeStore(c: CarriedStore): void;
  emit(e: StrikeEvent): void;
  groundAt(x: number, y: number): number;
  windAt(p: Vec3, t: number): Vec3;
  deltaT?: number;
  rng: Rng;
  isStationOperable?: (stationId: string) => boolean;
  isBayJammed?: () => boolean;
  onWarheadBurst?: (pos: Vec3, weaponName: string, w: NonNullable<WeaponSpec['warhead']>, buried: boolean, byId?: string) => void;
}

/** The part of the jet's state the strike system reads. */
export interface StrikePlayer {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  /** Body rates (rad/s): roll, pitch, yaw. */
  omega: Vec3;
  weightOnWheels: boolean;
}

/** `paved`: in a runway, where broken concrete lies round the hole. */
export interface BombCrater { pos: Vec3; r: number; time: number; paved?: boolean }

export class Strike {
  readonly ground: GroundTarget[] = [];
  readonly bombs: BombInFlight[] = [];
  /** Scorch marks left by bursts, for the renderer. */
  readonly craters: BombCrater[] = [];
  /** The bomb picked (weapon id), or null. */
  selectedId: string | null = null;
  masterArm = true;
  fuze: FuzeSetting = 'instant';
  rippleIdx = 0;
  intervalIdx = 1;
  /** 0 shut, 1 fully open. */
  bayDoor = 0;
  bayCommand: 'closed' | 'open' = 'closed';
  /** The ground target picked (E), or null. */
  designatedUid: string | null = null;
  /** Active laser spot painted by the AI WSO's TIALD / Pave Spike pod (world metres), or null. */
  laserSpot: Vec3 | null = null;
  /** Active laser designation spots managed by AI pilots (keyed by ownerId, e.g. 'wingman'). */
  private readonly aiLaserSpots = new Map<string, Vec3 | null>();

  private time = 0;
  private nextBomb = 1;
  private pending = 0;
  private pendingSafe = false;
  private nextAt = 0;
  private waitS = 0;
  /** The release opened the doors, so it closes them again afterwards. */
  private autoDoors = false;
  private closeAt = -1;
  private lastSide = 1;
  private lastBayState: 'opening' | 'open' | 'closing' | 'closed' = 'closed';
  private player: StrikePlayer | null = null;
  private cache: { at: number; id: string | null; value: ImpactForecast | null } = { at: -1, id: null, value: null };

  constructor(private readonly h: StrikeHooks) {}

  get rippleCount(): number { return RIPPLE_COUNTS[this.rippleIdx]!; }
  get rippleIntervalS(): number { return RIPPLE_INTERVALS_S[this.intervalIdx]!; }
  /** Jettison only from this pylon (null: from everywhere). */
  private jettisonPylon: string | null = null;
  /** The runways of the map: a target that lies on one becomes that runway. */
  runways: ReadonlyArray<RunwaySpec> = [];
  /** The runway an armed dispenser waits for. */
  private waitingFor: string | null = null;
  /** Modules that are throwing out their bomblets. */
  private readonly dispensing: Array<{ weapon: WeaponSpec; left: number; every: number; nextAt: number; ownerId?: string; from: () => { pos: Vec3; vel: Vec3 } | null }> = [];
  private readonly runwayHits = new Map<string, { at: number; byId?: string }>();
  /** Toss bombing: with this on, bombs let go by themselves when the picked one would reach the picked target. */
  tossOn = false;
  /** What the head-up display shows while toss bombing is on; null when there is nothing to steer to. */
  toss: TossCue | null = null;
  private tossLongM = 0;
  private tossPullM = 0;
  private tossPullAt = -1;
  /** Bombs still queued to go. */
  get queued(): number { return this.pending; }

  // ---- Choosing ----

  /** Bombs on the jet, by weapon id, with how many are left (bay ones and wing ones together), excluding inoperable stations. */
  bombsOnBoard(): Array<{ id: string; name: string; count: number; inBay: number }> {
    const out = new Map<string, { id: string; name: string; count: number; inBay: number }>();
    for (const c of this.h.stores()) {
      if (!isBombClass(c.weapon.class)) continue;
      if (this.h.isStationOperable && !this.h.isStationOperable(c.station.id)) continue;
      const e = out.get(c.weapon.id) ?? { id: c.weapon.id, name: c.weapon.name, count: 0, inBay: 0 };
      e.count++;
      if (c.station.kind === 'bay') e.inBay++;
      out.set(c.weapon.id, e);
    }
    return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** `\` (or Shift+`\`): the next (or previous) bomb type on the jet, with "none" as one more stop. Returns what is picked. */
  selectNext(dir: 1 | -1 = 1): string | null {
    const slots: Array<string | null> = [null, ...this.bombsOnBoard().map((b) => b.id)];
    const i = Math.max(0, slots.indexOf(this.selectedId));
    this.selectedId = slots[(i + dir + slots.length) % slots.length]!;
    return this.selectedId;
  }

  /** Make sure something sensible is picked when bombs are on board (used when a flight starts). */
  autoSelect(): void {
    if (!this.selectedId) this.selectedId = this.bombsOnBoard()[0]?.id ?? null;
  }

  cycleRipple(dir: 1 | -1 = 1): number {
    this.rippleIdx = (this.rippleIdx + dir + RIPPLE_COUNTS.length) % RIPPLE_COUNTS.length;
    return this.rippleCount;
  }

  cycleInterval(dir: 1 | -1 = 1): number {
    this.intervalIdx = (this.intervalIdx + dir + RIPPLE_INTERVALS_S.length) % RIPPLE_INTERVALS_S.length;
    return this.rippleIntervalS;
  }

  toggleFuze(): FuzeSetting {
    this.fuze = this.fuze === 'instant' ? 'delay' : 'instant';
    return this.fuze;
  }

  toggleMaster(): boolean {
    this.masterArm = !this.masterArm;
    if (!this.masterArm) {
      this.pending = 0;
      this.pendingSafe = false;
    }
    return this.masterArm;
  }

  /** The bay doors switch. Returns what the doors are now told to do, or a refusal. */
  toggleBay(): { ok: boolean; message: string } {
    if (this.h.isBayJammed?.()) return { ok: false, message: 'Bomb bay doors jammed by battle damage' };
    if (this.pending > 0) return { ok: false, message: 'Bombs are still going: the doors stay open until the run is over' };
    this.autoDoors = false;
    this.bayCommand = this.bayCommand === 'open' ? 'closed' : 'open';
    return { ok: true, message: this.bayCommand === 'open' ? 'Bay doors opening' : 'Bay doors closing' };
  }

  // ---- Ground targets ----

  addGround(targets: GroundTarget[]): void {
    for (const g of targets) {
      if (g.type.kind !== 'runway' || g.runway) continue;
      const spec = this.runways.find((r) => onRunway(runwayState(r), g.pos.x, g.pos.y).inside);
      if (!spec) continue;
      const f = runwayFrame(spec);
      g.runway = runwayState(spec);
      g.headingRad = f.heading;
      g.type = { ...g.type, name: `Runway ${spec.id}`, sizeM: [f.length, spec.widthM, 0] };
      g.pos = { x: f.x0 + (f.ux * f.length) / 2, y: f.y0 + (f.uy * f.length) / 2, z: Math.max(0, this.h.groundAt(f.x0 + (f.ux * f.length) / 2, f.y0 + (f.uy * f.length) / 2)) };
    }
    this.ground.push(...targets);
  }

  /** The living, damageable ground targets, nearest first from `from`. */
  private candidates(from: Vec3): GroundTarget[] {
    return this.ground.filter((g) => !g.destroyed && !g.type.scoring && !isIdleBridge(g)).sort((a, b) => Math.hypot(a.pos.x - from.x, a.pos.y - from.y) - Math.hypot(b.pos.x - from.x, b.pos.y - from.y));
  }

  /** E / Shift+E / Ctrl+E: the next, the previous or the closest ground target. */
  designate(mode: 'next' | 'prev' | 'closest', from: Vec3): GroundTarget | null {
    const list = this.candidates(from);
    if (list.length === 0) return (this.designatedUid = null), null;
    if (mode === 'closest') return this.set(list[0]!);
    const i = list.findIndex((g) => g.uid === this.designatedUid);
    const j = mode === 'next' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
    return this.set(list[i < 0 && mode === 'prev' ? list.length - 1 : j]!);
  }

  private set(g: GroundTarget): GroundTarget {
    this.designatedUid = g.uid;
    return g;
  }

  designated(): GroundTarget | null {
    const g = this.ground.find((x) => x.uid === this.designatedUid);
    return g && !g.destroyed ? g : null;
  }

  // ---- Dropping ----

  /** Enter with a bomb picked: start a ripple of the chosen quantity. */
  pickle(p: StrikePlayer): { ok: boolean; message: string } {
    this.player = p;
    if (!this.selectedId) return { ok: false, message: 'No bomb selected (\\ picks one)' };
    if (!this.masterArm) return { ok: false, message: 'Master arm is SAFE (M arms it)' };
    if (p.weightOnWheels) return { ok: false, message: 'Weight on wheels: no release on the ground' };
    if (this.pending > 0 && this.waitingFor) {
      this.pending = 0;
      this.waitingFor = null;
      return { ok: true, message: 'JP233 run called off' };
    }
    if (this.pending > 0) return { ok: false, message: 'Release already running' };
    const allOfType = this.h.stores().filter((c) => c.weapon.id === this.selectedId);
    if (allOfType.length === 0) return { ok: false, message: 'Out of that bomb: \\ picks another' };
    const bayShutJammed = Boolean(this.h.isBayJammed?.() && this.bayDoor < BAY_OPEN_ENOUGH);
    const mine = allOfType.filter((c) => (!this.h.isStationOperable || this.h.isStationOperable(c.station.id)) && (!bayShutJammed || c.station.kind !== 'bay'));
    if (mine.length === 0) {
      if (bayShutJammed && allOfType.some((c) => c.station.kind === 'bay')) {
        return { ok: false, message: 'Bomb bay doors jammed — internal bombs inoperable' };
      }
      return { ok: false, message: 'Weapon station damaged — bomb inoperable' };
    }
    const dispenser = Boolean(mine[0]!.weapon.runwayDispenser);
    const goal = this.designated();
    const n = dispenser ? mine.length : Math.min(this.rippleCount, mine.length);
    // Nobody bombs a runway with an instant fuze.
    if (goal?.runway && !dispenser) this.fuze = 'delay';
    this.waitingFor = dispenser && goal?.runway && this.untilDispense(goal, p, mine[0]!.weapon, n).inS > 0 && Math.hypot(goal.pos.x - p.pos.x, goal.pos.y - p.pos.y) < AUTO_DISPENSE_FROM_M ? goal.uid : null;
    this.pending = n;
    this.pendingSafe = false;
    this.nextAt = this.time;
    this.waitS = 0;
    if (mine.some((c) => c.station.kind === 'bay') && this.bayDoor < BAY_OPEN_ENOUGH) {
      if (this.bayCommand !== 'open') {
        this.bayCommand = 'open';
        this.autoDoors = true;
      }
      if (this.waitingFor) return { ok: true, message: 'JP233 armed: hold her low and straight down the runway' };
      return { ok: true, message: `${mine[0]!.weapon.name}: bay doors opening, ${n} to go` };
    }
    if (this.waitingFor) return { ok: true, message: 'JP233 armed: hold her low and straight down the runway' };
    return { ok: true, message: `${mine[0]!.weapon.name} away${n > 1 && !dispenser ? `: ripple of ${n}` : ''}` };
  }

  /**
   * Let go of bombs, safe (they will not explode): all of them, or with `pylonId` only the ones hanging on that pylon ("pylon-li"). A pylon's bombs
   * hang on it or on its multiple rack.
   */
  jettison(p: StrikePlayer, pylonId: string | null = null): { ok: boolean; message: string } {
    this.player = p;
    if (p.weightOnWheels) return { ok: false, message: 'Weight on wheels: no jettison on the ground' };
    const bombs = this.h.stores().filter((c) => isBombClass(c.weapon.class) && (pylonId === null || onPylon(c, pylonId)));
    if (bombs.length === 0) return { ok: false, message: pylonId === null ? 'No bombs to jettison' : 'No bombs on that pylon' };
    this.jettisonPylon = pylonId;
    this.pending = bombs.length;
    this.pendingSafe = true;
    this.nextAt = this.time;
    this.waitS = 0;
    this.selectedId = null;
    if (bombs.some((c) => c.station.kind === 'bay') && this.bayDoor < BAY_OPEN_ENOUGH && this.bayCommand !== 'open') {
      this.bayCommand = 'open';
      this.autoDoors = true;
    }
    return { ok: true, message: `Jettisoning ${bombs.length} bomb${bombs.length > 1 ? 's' : ''}, safe` };
  }

  /** Which store goes next: the doors decide what can leave; outboard before inboard, alternating sides, then forward before aft. */
  private pickStore(safe: boolean): CarriedStore | null {
    const door = this.bayDoor >= BAY_OPEN_ENOUGH;
    const list = this.h.stores().filter((c) =>
      (safe ? isBombClass(c.weapon.class) && (this.jettisonPylon === null || onPylon(c, this.jettisonPylon)) : c.weapon.id === this.selectedId)
      && (door || c.station.kind !== 'bay')
      && (safe || !this.h.isStationOperable || this.h.isStationOperable(c.station.id)),
    );
    if (list.length === 0) return null;
    const side = -this.lastSide;
    const mine = list.filter((c) => Math.sign(c.station.posM[1] || 1) === side);
    const pool = mine.length > 0 ? mine : list;
    pool.sort((a, b) => Math.abs(b.station.posM[1]) - Math.abs(a.station.posM[1]) || b.station.posM[0] - a.station.posM[0]);
    const c = pool[0]!;
    this.lastSide = Math.sign(c.station.posM[1] || 1);
    return c;
  }

  private release(c: CarriedStore, p: StrikePlayer, safe: boolean): void {
    const ax = bodyAxes(p.q);
    const [bf, br, bd] = c.station.posM;
    const at: Vec3 = {
      x: p.pos.x + ax.f.x * bf + ax.r.x * br + ax.d.x * bd,
      y: p.pos.y + ax.f.y * bf + ax.r.y * br + ax.d.y * bd,
      z: p.pos.z + ax.f.z * bf + ax.r.z * br + ax.d.z * bd,
    };
    // The point's own speed: the jet's, plus the swing of the jet's rotation about its centre of gravity, plus the ejector's push (down in body axes).
    const w = p.omega;
    const sx = w.y * bd - w.z * br;
    const sy = w.z * bf - w.x * bd;
    const sz = w.x * br - w.y * bf;
    const eject = c.station.kind === 'bay' ? EJECT_BAY_MS : EJECT_PYLON_MS;
    const vx = sx;
    const vy = sy;
    const vz = sz + eject;
    const vel: Vec3 = {
      x: p.vel.x + ax.f.x * vx + ax.r.x * vy + ax.d.x * vz,
      y: p.vel.y + ax.f.y * vx + ax.r.y * vy + ax.d.y * vz,
      z: p.vel.z + ax.f.z * vx + ax.r.z * vy + ax.d.z * vz,
    };
    this.h.removeStore(c);
    if (c.weapon.runwayDispenser && !safe) {
      this.dispense(c.weapon, () => ({ pos: this.player!.pos, vel: this.player!.vel }), 0);
      const left = this.h.stores().filter((s) => s.weapon.id === c.weapon.id).length;
      this.h.emit({ kind: 'bombRelease', time: this.time, weapon: c.weapon.name, stationId: c.station.id, left });
      return;
    }
    const id = `bomb-${this.nextBomb++}`;
    this.bombs.push({ id, weapon: c.weapon, st: { pos: at, vel, age: 0 }, fuze: this.fuze, stationId: c.station.id, safe, armed: false, buriedLeftS: null });
    const left = this.h.stores().filter((s) => s.weapon.id === c.weapon.id).length;
    this.h.emit({ kind: 'bombRelease', time: this.time, weapon: c.weapon.name, stationId: c.station.id, left });
    if (left === 0 && this.selectedId === c.weapon.id) {
      // That type is finished: pick whatever bomb is left, if any.
      this.selectedId = this.bombsOnBoard().find((b) => b.id !== c.weapon.id)?.id ?? null;
    }
  }

  /**
   * Set or blank an AI pilot's active laser spot (`null` means designator off/masked so guided bombs go ballistic).
   */
  setAiLaserSpot(ownerId: string, spot: Vec3 | null): void {
    this.aiLaserSpots.set(ownerId, spot ? { ...spot } : null);
  }

  /** Clear managed AI laser state so subsequent drops without a director fall back cleanly to target midpoint. */
  clearAiLaserSpot(ownerId: string): void {
    this.aiLaserSpots.delete(ownerId);
  }

  /**
   * A bomb let go by an AI aircraft (the wingman): the same bomb, flight, fuze and burst as the player's. `aimUid` is what it
   * was meant for; a laser-guided bomb steers for `buddyLase` (player WSO's spot) or the dropping aircraft's designator.
   */
  dropFrom(
    weapon: WeaponSpec,
    pos: Vec3,
    vel: Vec3,
    ownerId: string,
    aimUid: string,
    fuze: FuzeSetting = 'instant',
    buddyLase = false,
  ): void {
    const id = `bomb-${this.nextBomb++}`;
    this.bombs.push({ id, weapon, st: { pos: { ...pos }, vel: { ...vel }, age: 0 }, fuze, stationId: 'ai', safe: false, armed: false, buriedLeftS: null, ownerId, aimUid, buddyLase });
  }

  /** One module of a runway dispenser starts throwing out its bomblets, `inS` from now, from wherever its aircraft is by then. */
  dispense(weapon: WeaponSpec, from: () => { pos: Vec3; vel: Vec3 } | null, inS: number, ownerId?: string): void {
    const n = weapon.runwayDispenser!.bomblets;
    this.dispensing.push({ weapon, left: n, every: DISPENSE_S / 6 / n, nextAt: this.time + inS, from, ...(ownerId ? { ownerId } : {}) });
  }

  private stepDispensers(): void {
    for (let i = this.dispensing.length - 1; i >= 0; i--) {
      const d = this.dispensing[i]!;
      while (d.left > 0 && this.time >= d.nextAt) {
        d.nextAt += d.every;
        d.left--;
        const jet = d.from();
        if (!jet) { d.left = 0; break; } // shot down in the middle of the run
        const { pos, vel } = jet;
        const h = Math.max(1, Math.hypot(vel.x, vel.y));
        const side = (this.h.rng.next() * 2 - 1) * BOMBLET_SIDE_MS;
        const agl = pos.z - Math.max(0, this.h.groundAt(pos.x, pos.y));
        const fails = BOMBLET_DUDS + (1 - BOMBLET_DUDS) * clamp((agl - BOMBLET_LOW_M) / (BOMBLET_HIGH_M - BOMBLET_LOW_M), 0, 0.97);
        this.bombs.push({
          id: `bomb-${this.nextBomb++}`, weapon: d.weapon, fuze: 'instant', stationId: d.ownerId ? 'ai' : 'bay', safe: false, armed: false, buriedLeftS: null,
          st: { pos: { x: pos.x, y: pos.y, z: pos.z - 2 }, vel: { x: vel.x + (vel.y / h) * side, y: vel.y - (vel.x / h) * side, z: vel.z - 3 }, age: 0 },
          bomblet: { dud: this.h.rng.next() < fails }, ...(d.ownerId ? { ownerId: d.ownerId } : {}),
        });
      }
      if (d.left === 0) this.dispensing.splice(i, 1);
    }
  }

  /** Seconds until a dispenser has to start so that its bomblets fall round the middle of the runway, and how far off to the side they would fall. */
  untilDispense(g: GroundTarget, p: { pos: Vec3; vel: Vec3 }, w: WeaponSpec, modules: number): { inS: number; crossM: number } {
    const v = Math.max(1, Math.hypot(p.vel.x, p.vel.y));
    const at = forecastImpact(w, p.pos, p.vel, this.h.groundAt, this.h.windAt, this.time, 0.05, 120, this.h.deltaT ?? 0)?.pos ?? p.pos;
    const dx = g.pos.x - at.x;
    const dy = g.pos.y - at.y;
    return { inS: (dx * p.vel.x + dy * p.vel.y) / (v * v) - (DISPENSE_S * modules) / 12, crossM: Math.abs(dx * p.vel.y - dy * p.vel.x) / v };
  }

  /** What an aircraft needs to know for a pass with a dispenser: seconds until it starts, and how far to the side the bomblets would fall. */
  dispenseCue(uid: string, w: WeaponSpec, p: { pos: Vec3; vel: Vec3 }, modules: number): { inS: number; crossM: number } | null {
    const g = this.ground.find((x) => x.uid === uid);
    return g ? this.untilDispense(g, p, w, modules) : null;
  }

  /** True while an armed dispenser waits for its runway. */
  get dispenserArmed(): boolean { return this.waitingFor !== null; }

  /** Where a bomb let go from there, with that velocity, would land (an AI bomber's release sight). */
  forecastFrom(weapon: WeaponSpec, pos: Vec3, vel: Vec3): ImpactForecast | null {
    return forecastImpact(weapon, pos, vel, this.h.groundAt, this.h.windAt, this.time, 0.05, 120, this.h.deltaT ?? 0);
  }

  // ---- The pipper ----

  /** Where the picked bomb would land if released now (null if nothing is picked, or it would not land). Cached for 50 ms of simulated time. */
  ccip(p: StrikePlayer): ImpactForecast | null {
    const store = this.selectedId ? this.h.stores().find((c) => c.weapon.id === this.selectedId) : undefined;
    if (!store) return null;
    if (this.cache.id === store.weapon.id && Math.abs(this.cache.at - this.time) < 0.05) return this.cache.value;
    const v = forecastImpact(store.weapon, p.pos, p.vel, this.h.groundAt, this.h.windAt, this.time, 0.05, 120, this.h.deltaT ?? 0);
    this.cache = { at: this.time, id: store.weapon.id, value: v };
    return v;
  }

  // ---- Stepping ----

  step(dt: number, p: StrikePlayer): void {
    this.time += dt;
    this.player = p;
    this.stepShips(dt);
    this.stepGroundTactics(dt);
    this.stepDoors(dt);
    this.stepToss(p);
    this.stepRelease(dt, p);
    this.stepDispensers();
    this.stepBombs(dt, p);
    this.reportRunways();
  }

  /** Tick down convoy halt friction, 81mm Tucha smoke durations, and slow mobile SAM shoot-and-scoot movement. */
  private stepGroundTactics(dt: number): void {
    const SAM_SCOOT_SPEED_MS = 6.5;
    for (const gt of this.ground) {
      if (gt.destroyed) continue;
      if (gt.haltedRemainingS !== undefined && gt.haltedRemainingS > 0) {
        gt.haltedRemainingS = Math.max(0, gt.haltedRemainingS - dt);
      }
      if (gt.smokeRemainingS !== undefined && gt.smokeRemainingS > 0) {
        gt.smokeRemainingS = Math.max(0, gt.smokeRemainingS - dt);
      }
      const tr = gt.roadTrack;
      if (tr?.scareMemoryS) {
        tr.scareMemoryS = Math.max(0, tr.scareMemoryS - dt);
        if (tr.scareMemoryS === 0) tr.scares = 0;
      }
      const sc = gt.scoot;
      if (sc && !sc.done) {
        if (sc.delayS > 0) {
          sc.delayS = Math.max(0, sc.delayS - dt);
        } else {
          sc.active = true;
          const dx = sc.destX - gt.pos.x;
          const dy = sc.destY - gt.pos.y;
          const rem = Math.hypot(dx, dy);
          if (rem <= 8) {
            sc.active = false;
            sc.done = true;
            if (!gt.roadTrack) { gt.moving = false; gt.offroad = false; }
            // It has to drive back to the road.
            else if (gt.roadTrack.mode === 'road-march') gt.roadTrack.mode = 'rejoin-road';
          } else {
            const step = Math.min(rem, SAM_SCOOT_SPEED_MS * dt);
            const nx = gt.pos.x + (dx / rem) * step;
            const ny = gt.pos.y + (dy / rem) * step;
            const curGnd = this.h.groundAt(gt.pos.x, gt.pos.y);
            const nextGnd = this.h.groundAt(nx, ny);
            if (curGnd > 0.2 && nextGnd <= 0.25) {
              sc.active = false;
              sc.done = true;
              if (!gt.roadTrack) { gt.moving = false; gt.offroad = false; }
            // It has to drive back to the road.
            else if (gt.roadTrack.mode === 'road-march') gt.roadTrack.mode = 'rejoin-road';
            } else {
              gt.headingRad = Math.atan2(dx, dy);
              gt.pos.x = nx;
              gt.pos.y = ny;
              gt.pos.z = Math.max(0, nextGnd);
              gt.moving = true;
              gt.offroad = true;
            }
          }
        }
      }
    }
  }

  /** React nearby ground units to an airstrike detonation: off-road dispersal, 81mm Tucha smoke, and slow SAM scoot. */
  private reactGroundUnitsToBlast(pos: Vec3, RADIUS_M = 420): void {
    for (const gt of this.ground) {
      if (gt.destroyed) continue;
      const k = gt.type.kind;
      if (k === 'ship' || k === 'runway' || k === 'infrastructure' || k === 'bunker' || k === 'hangar' || k === 'marker' || k === 'aircraft' || k === 'bridge') continue;
      const d = Math.hypot(gt.pos.x - pos.x, gt.pos.y - pos.y);
      if (d > RADIUS_M) continue;
      if (gt.roadTrack) {
        if (this.h.rng.chance(0.85)) takeCover(gt, this.h.rng);
      } else if (gt.type.faction !== 'nato' && gt.mobile && this.h.rng.chance(0.80)) {
        gt.haltedRemainingS = Math.max(gt.haltedRemainingS ?? 0, 14 + this.h.rng.next() * 18);
      }
      if (gt.type.faction === 'nato') continue;
      if (canDeployTuchaSmoke(gt)) {
        if (gt.smokeCharges === undefined) gt.smokeCharges = 1;
        if (gt.smokeCharges > 0 && (gt.smokeRemainingS ?? 0) <= 0 && this.h.rng.chance(0.65)) {
          gt.smokeCharges--;
          gt.smokeRemainingS = 26 + this.h.rng.next() * 14;
        }
      }
      if (isMobileSamType(gt.type.id) && !gt.scoot) {
        scheduleMobileSamScoot(gt, this.ground, this.h.groundAt, this.h.rng, 16, 30);
      }
    }
  }

  /** Cannon shells strike near them. */
  underGunfire(pos: Vec3): void {
    if (this.time < this.nextGunScareS) return;
    this.nextGunScareS = this.time + 0.25;
    this.reactGroundUnitsToBlast(pos, 150);
  }
  private nextGunScareS = 0;

  /** Advance live warships and transports underway along their heading (15–23 kt, slowing when damaged; burning ships turn NE to withdraw). */
  private stepShips(dt: number): void {
    const withdrawHdg = (48 * Math.PI) / 180; // NE toward Murmansk / Kola Peninsula
    for (const gt of this.ground) {
      if (gt.destroyed || gt.type.kind !== 'ship' || gt.anchored) continue;
      if (gt.withdrawing) {
        let dh = withdrawHdg - gt.headingRad;
        while (dh > Math.PI) dh -= Math.PI * 2;
        while (dh < -Math.PI) dh += Math.PI * 2;
        gt.headingRad += clamp(dh, -0.035 * dt, 0.035 * dt);
      }
      const id = gt.type.id;
      const baseSpeed = (id === 'ship-kirov' || id === 'ship-slava' || id === 'ship-sovremenny' || id === 'ship-udaloy' || id === 'ship-kashin' || id === 'ship-krivak')
        ? 12.0
        : (id === 'ship-kiev' || id === 'ship-kresta2' || id === 'ship-sverdlov')
          ? 10.5
          : (id === 'ship-alligator' || id === 'ship-ropucha')
            ? 8.8
            : 7.8;
      const speed = baseSpeed * Math.max(0.32, 1 - gt.damage * 0.55);
      const sx = Math.sin(gt.headingRad);
      const sy = Math.cos(gt.headingRad);
      const nx = gt.pos.x + sx * speed * dt;
      const ny = gt.pos.y + sy * speed * dt;
      // Keep ships in open sea (never run aground onto coastal terrain).
      if (this.h.groundAt(nx + sx * 260, ny + sy * 260) <= 0.1) {
        gt.pos.x = nx;
        gt.pos.y = ny;
        gt.pos.z = 0;
      }
    }
  }

  private doorState(): 'opening' | 'open' | 'closing' | 'closed' {
    if (this.bayDoor >= 0.999 && this.bayCommand === 'open') return 'open';
    if (this.bayDoor <= 0.001 && this.bayCommand === 'closed') return 'closed';
    return this.bayCommand === 'open' ? 'opening' : 'closing';
  }

  private stepDoors(dt: number): void {
    if (this.h.isBayJammed?.()) return;
    const target = this.bayCommand === 'open' ? 1 : 0;
    this.bayDoor = clamp(this.bayDoor + clamp(target - this.bayDoor, -dt / BAY_TRAVEL_S, dt / BAY_TRAVEL_S), 0, 1);
    // Doors the release opened close again a moment after the last bomb.
    if (this.autoDoors && this.pending === 0 && this.bayCommand === 'open') {
      if (this.closeAt < 0) this.closeAt = this.time + BAY_CLOSE_DELAY_S;
      if (this.time >= this.closeAt) {
        this.bayCommand = 'closed';
        this.autoDoors = false;
        this.closeAt = -1;
      }
    } else if (this.pending > 0) this.closeAt = -1;
    const s = this.doorState();
    if (s !== this.lastBayState) {
      this.lastBayState = s;
      this.h.emit({ kind: 'bay', time: this.time, state: s });
    }
  }

  /** Switch toss bombing on or off. */
  toggleToss(): { ok: boolean; message: string } {
    this.tossOn = !this.tossOn;
    this.toss = null;
    this.tossLongM = 0;
    this.tossPullAt = -1;
    if (!this.tossOn) return { ok: true, message: 'Toss bombing OFF' };
    if (!this.selectedId) return { ok: true, message: 'Toss bombing ON: pick a bomb (\\) and a ground target (E)' };
    if (!this.designated()) return { ok: true, message: 'Toss bombing ON: pick a ground target (E)' };
    return { ok: true, message: 'Toss bombing ON: fly at the target and pull up on the cue. The bombs go by themselves' };
  }

  /**
   * Toss bombing. The bomb is let go the moment its fall would carry it as far as the target. Flying level that happens close in; pulling up throws
   * the bomb further, so it happens from further away. The cue says when to start a 4 g pull so that the bombs leave at about 35 degrees nose up.
   */
  private stepToss(p: StrikePlayer): void {
    const target = this.designated();
    const store = this.selectedId ? this.h.stores().find((c) => c.weapon.id === this.selectedId) : undefined;
    if (!this.tossOn || !target || !store || p.weightOnWheels || this.pending > 0) {
      this.toss = null;
      this.tossLongM = 0;
      return;
    }
    const v = Math.hypot(p.vel.x, p.vel.y);
    const pip = this.ccip(p);
    if (v < 60 || !pip) { this.toss = null; return; }
    const ux = p.vel.x / v;
    const uy = p.vel.y / v;
    const dx = target.pos.x - p.pos.x;
    const dy = target.pos.y - p.pos.y;
    const along = dx * ux + dy * uy;
    const across = dx * uy - dy * ux;
    const reach = (pip.pos.x - p.pos.x) * ux + (pip.pos.y - p.pos.y) * uy;
    // Half the length of the ripple lands before the target and half after it.
    const lead = ((Math.min(this.rippleCount, this.onBoardCount(store.weapon.id)) - 1) * this.rippleIntervalS * v) / 2;
    const toGoM = along - reach - lead;
    if (this.time - this.tossPullAt > 0.4 || this.tossPullAt < 0) {
      this.tossPullAt = this.time;
      this.tossPullM = this.tossPullUpRange(store.weapon, p);
    }
    const pullInS = (along - this.tossPullM) / v;
    const climbing = p.vel.z > v * 0.09;
    const lined = Math.abs(across) < Math.max(150, along * 0.12);
    this.toss = {
      phase: along <= 0 ? 'passed' : climbing && toGoM < 6000 ? 'release' : pullInS <= 0 && along > reach ? 'pull' : 'run',
      pullInS, releaseInS: toGoM / v, acrossM: across, rangeM: along, lined, armed: this.masterArm,
    };
    // Open the doors early enough that they are not what the bomb waits for.
    if (this.masterArm && store.station.kind === 'bay' && along > 0 && pullInS < 4 && this.bayCommand !== 'open') {
      this.bayCommand = 'open';
      this.autoDoors = true;
    }
    if (this.tossLongM > 0 && toGoM <= 0 && along > 0 && lined && this.masterArm) {
      if (this.pickle(p).ok) this.tossOn = false; // one attack per switch-on
      this.toss = null;
    }
    this.tossLongM = toGoM;
  }

  private onBoardCount(weaponId: string): number {
    return this.h.stores().reduce((n, c) => n + (c.weapon.id === weaponId ? 1 : 0), 0);
  }

  /** How far from the target to start a 4 g pull from here, so that a bomb let go at about 35 degrees nose up lands on it (metres over the ground). */
  private tossPullUpRange(w: WeaponSpec, p: StrikePlayer): number {
    const v = length(p.vel);
    const h = Math.hypot(p.vel.x, p.vel.y);
    const climb = Math.atan2(p.vel.z, h);
    const turn = Math.max(0, TOSS_CLIMB_RAD - climb);
    const r = (v * v) / (9.81 * (TOSS_PULL_G - 1));
    const run = v * TOSS_REACTION_S + r * Math.sin(turn);
    const up = r * (1 - Math.cos(turn));
    const ux = p.vel.x / Math.max(h, 1);
    const uy = p.vel.y / Math.max(h, 1);
    const from = { x: p.pos.x + ux * run, y: p.pos.y + uy * run, z: p.pos.z + up };
    const vel = { x: ux * v * Math.cos(TOSS_CLIMB_RAD), y: uy * v * Math.cos(TOSS_CLIMB_RAD), z: v * Math.sin(TOSS_CLIMB_RAD) };
    const hit = forecastImpact(w, from, vel, this.h.groundAt, this.h.windAt, this.time, 0.1, 120, this.h.deltaT ?? 0);
    return hit ? run + Math.hypot(hit.pos.x - from.x, hit.pos.y - from.y) : 0;
  }

  private stepRelease(dt: number, p: StrikePlayer): void {
    if (this.pending <= 0) return;
    if (!this.pendingSafe && !this.masterArm) { this.pending = 0; return; }
    if (p.weightOnWheels) { this.pending = 0; return; }
    if (this.time < this.nextAt) return;
    if (this.waitingFor && !this.pendingSafe) {
      const g = this.ground.find((x) => x.uid === this.waitingFor);
      const w = this.h.stores().find((s) => s.weapon.id === this.selectedId)?.weapon;
      const cue = g && w ? this.untilDispense(g, p, w, this.pending) : null;
      if (cue && cue.inS > 0) return;
      this.waitingFor = null;
      if (!cue || cue.crossM > AUTO_DISPENSE_CROSS_M) {
        this.pending = 0;
        this.h.emit({ kind: 'bombDud', time: this.time, pos: { ...p.pos }, weapon: w?.name ?? 'JP233', why: 'not over the runway, so nothing was dropped' });
        return;
      }
    }
    const dispenser = !this.pendingSafe && Boolean(this.h.stores().find((s) => s.weapon.id === this.selectedId)?.weapon.runwayDispenser);
    const c = this.pickStore(this.pendingSafe);
    if (!c) {
      // Nothing can leave yet: the doors are still opening (or nothing is left).
      const more = this.h.stores().some((s) => (
        (this.pendingSafe ? isBombClass(s.weapon.class) && (this.jettisonPylon === null || onPylon(s, this.jettisonPylon)) : s.weapon.id === this.selectedId)
        && (this.pendingSafe || !this.h.isStationOperable || this.h.isStationOperable(s.station.id))
      ));
      this.waitS += dt;
      if (!more || this.waitS > BAY_WAIT_LIMIT_S || (this.h.isBayJammed?.() && this.bayDoor < BAY_OPEN_ENOUGH)) this.pending = 0;
      return;
    }
    this.waitS = 0;
    this.release(c, p, this.pendingSafe);
    this.pending--;
    this.nextAt = this.time + (this.pendingSafe ? 0.15 : dispenser ? DISPENSE_S / 6 : this.rippleIntervalS);
  }

  private stepBombs(dt: number, p: StrikePlayer): void {
    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const b = this.bombs[i]!;
      if (b.buriedLeftS !== null) {
        b.buriedLeftS -= dt;
        if (b.buriedLeftS <= 0) {
          this.burst(b, { x: b.st.pos.x, y: b.st.pos.y, z: b.st.pos.z }, true, p);
          this.bombs.splice(i, 1);
        }
        continue;
      }
      const px = b.st.pos.x;
      const py = b.st.pos.y;
      const pz = b.st.pos.z;
      stepBomb(b.st, b.weapon, dt, this.h.windAt(b.st.pos, this.time), this.h.deltaT ?? 0);
      // Paveway II laser-guided bomb: bang-bang proportional steering onto player WSO spot or AI self-lase spot.
      let spot: Vec3 | null;
      if (!b.ownerId || b.buddyLase) spot = this.laserSpot;
      else if (this.aiLaserSpots.has(b.ownerId)) spot = this.aiLaserSpots.get(b.ownerId) ?? null;
      else spot = this.aimSpot(b.aimUid);
      if (b.weapon.class === 'lgb' && !b.safe && b.st.age >= 1.0 && spot) {
        const toSpot = sub(spot, b.st.pos);
        const dist = length(toSpot);
        const spd = length(b.st.vel);
        if (dist > 5 && spd > 40) {
          const dirTgt = scale(toSpot, 1 / dist);
          const dirVel = scale(b.st.vel, 1 / spd);
          const cosAng = dot(dirVel, dirTgt);
          // Inside seeker ~35° cone: pull laterally towards the laser spot (up to weapon maxG, typically 4 g).
          if (cosAng > 0.82) {
            const perp = sub(dirTgt, scale(dirVel, cosAng));
            const pLen = length(perp);
            if (pLen > 1e-4) {
              const maxA = (b.weapon.aero?.maxG ?? 4) * 9.80665;
              const gain = Math.min(1, pLen / 0.03);
              const dv = scale(normalize(perp), maxA * gain * dt);
              const nv = { x: b.st.vel.x + dv.x, y: b.st.vel.y + dv.y, z: b.st.vel.z + dv.z };
              const ns = length(nv);
              if (ns > 1) {
                b.st.vel = scale(nv, spd / ns);
              }
            }
          }
        }
      }
      b.armed = !b.safe && b.st.age >= (b.weapon.fuze?.armingS ?? 0);
      const g = Math.max(0, this.h.groundAt(b.st.pos.x, b.st.pos.y));
      // A direct hit: the bomb's path crosses the top of a target inside its footprint before it reaches the ground.
      let hitTop: number | null = null;
      let hitX = 0;
      let hitY = 0;
      for (const t of this.ground) {
        if (t.destroyed && t.type.kind !== 'runway') continue;
        const top = t.pos.z + t.type.sizeM[2];
        if (!(pz > top && b.st.pos.z <= top)) continue;
        const k = (pz - top) / Math.max(pz - b.st.pos.z, 1e-6);
        const cx = px + (b.st.pos.x - px) * k;
        const cy = py + (b.st.pos.y - py) * k;
        if (insideFootprint(t, cx, cy) && (hitTop === null || top > hitTop)) { hitTop = top; hitX = cx; hitY = cy; }
      }
      const hitGround = b.st.pos.z <= g;
      if (!hitGround && hitTop === null) {
        if (b.st.age > MAX_BOMB_FLIGHT_S) this.bombs.splice(i, 1);
        continue;
      }
      // Impact point: the top of the target it hit, or the ground (interpolated to the crossing, so the burst is where the bomb really arrived).
      let at: Vec3;
      if (hitTop !== null && (!hitGround || hitTop >= g)) at = { x: hitX, y: hitY, z: hitTop };
      else {
        const f = clamp((pz - g) / Math.max(pz - b.st.pos.z, 1e-6), 0, 1);
        at = { x: px + (b.st.pos.x - px) * f, y: py + (b.st.pos.y - py) * f, z: g };
      }
      if (!b.armed) {
        this.h.emit({ kind: 'bombDud', time: this.time, pos: at, weapon: b.weapon.name, why: b.safe ? 'jettisoned safe' : 'not armed: dropped too low', ...(b.ownerId ? { byId: b.ownerId } : {}) });
        this.bombs.splice(i, 1);
        continue;
      }
      b.impactMs = Math.abs(b.st.vel.z);
      if (b.bomblet?.dud) {
        this.bombs.splice(i, 1);
        continue;
      }
      if (b.fuze === 'delay') {
        // It buries itself, then goes off.
        b.st.pos = { x: at.x, y: at.y, z: at.z - 0.6 };
        b.st.vel = { x: 0, y: 0, z: 0 };
        b.buriedLeftS = DELAY_FUZE_S;
        continue;
      }
      this.burst(b, { x: at.x, y: at.y, z: at.z + 0.3 }, false, p);
      this.bombs.splice(i, 1);
    }
  }

  /** Where an AI aircraft's designator is pointing: the middle of the target it dropped on, while that still stands. */
  private aimSpot(uid: string | undefined): Vec3 | null {
    const g = uid ? this.ground.find((x) => x.uid === uid && !x.destroyed) : undefined;
    return g ? { x: g.pos.x, y: g.pos.y, z: g.pos.z + g.type.sizeM[2] * 0.5 } : null;
  }

  /** For the check tools (and AI cannon kills): destroy one ground target cleanly, crediting `byId`/`byTeam` if set. */
  destroyGround(uid: string, byId?: string, byTeam?: 'blue' | 'red'): boolean {
    const t = this.ground.find((g) => g.uid === uid && !g.destroyed);
    if (!t) return false;
    t.damage = 1;
    t.destroyed = true;
    t.killedBy = !byId ? 'player' : byId === 'wingman' ? 'wingman' : byTeam === 'red' ? 'soviet' : 'allied';
    this.h.emit({ kind: 'groundKill', time: this.time, uid: t.uid, name: t.type.name, pos: { ...t.pos }, burns: t.type.burns, ...(byId ? { byId } : {}) });
    if (t.bridge) this.dropVehiclesOnDeck(t, byId);
    return true;
  }

  /** Vehicles on the span that fell go into the river with it. */
  private dropVehiclesOnDeck(bridge: GroundTarget, byId?: string): void {
    const { site, gapAtM } = bridge.bridge!;
    const [from, to] = bridgeGap(bridgeLengthM(site), gapAtM);
    for (const g of this.ground) {
      if (g.destroyed || !g.roadTrack || g.swimming || !insideFootprint(bridge, g.pos.x, g.pos.y)) continue;
      const along = alongBridgeM(site, g.pos);
      if (along < from || along > to) continue;
      g.damage = 1;
      g.destroyed = true;
      g.burning = false;
      g.killedBy = bridge.killedBy;
      g.pos.z = Math.max(0, this.h.groundAt(g.pos.x, g.pos.y));
      this.h.emit({ kind: 'groundKill', time: this.time, uid: g.uid, name: g.type.name, pos: { ...g.pos }, burns: false, byId });
    }
  }

  /** A bomb goes off at `pos`: damage to the targets near it, to the jet if it is close, and a scorch mark. */
  private burst(b: BombInFlight, pos: Vec3, buried: boolean, p: StrikePlayer): void {
    const w = b.weapon.warhead;
    if (!w) return;
    this.holeRunway(b, pos, buried);
    this.burstWarhead(pos, b.weapon.name, w, buried, p, b.ownerId, Boolean(b.bomblet));
  }

  /** What has gone through the paving before it bursts leaves a hole; when the holes leave no usable strip, the runway is cut. */
  private holeRunway(b: BombInFlight, pos: Vec3, buried: boolean): void {
    for (const g of this.ground) {
      if (!g.runway) continue;
      const at = onRunway(g.runway, pos.x, pos.y);
      if (!at.inside) continue;
      this.runwayHits.set(g.uid, { at: this.time, byId: b.ownerId });
      if (b.bomblet) g.runway.mined ||= b.weapon.runwayDispenser!.mines > 0;
      else if (!buried || (b.impactMs ?? 0) < PIERCE_MS || b.weapon.warhead?.submunitions) return; // it only scars the surface
      addCrater(g.runway, pos.x, pos.y, b.bomblet ? 'bomblet' : 'bomb');
      if (g.destroyed || !isCut(g.runway)) return;
      g.damage = 1;
      g.destroyed = true;
      g.killedBy = !b.ownerId ? 'player' : b.ownerId === 'wingman' ? 'wingman' : 'allied';
      this.h.emit({ kind: 'groundKill', time: this.time, uid: g.uid, name: g.type.name, pos: { ...g.pos }, burns: false, byId: b.ownerId });
      return;
    }
  }

  private reportRunways(): void {
    for (const [uid, hit] of this.runwayHits) {
      if (this.time - hit.at < RUNWAY_REPORT_S) continue;
      this.runwayHits.delete(uid);
      const g = this.ground.find((x) => x.uid === uid)!;
      this.h.emit({
        kind: 'runwayState', time: this.time, uid, name: g.type.name, cut: g.destroyed, holes: g.runway!.craters.length,
        clearM: Math.round(clearStripM(g.runway!)), needM: Math.round(stripNeededM(g.runway!)), byId: hit.byId,
      });
    }
  }

  /** Detonate any air-to-surface warhead (bomb, LGB, cluster, Maverick, ALARM, Sea Eagle, S-8 rocket) at `pos`. */
  burstWarhead(pos: Vec3, weaponName: string, w: NonNullable<WeaponSpec['warhead']>, buried: boolean, p: StrikePlayer, byId?: string, bomblet = false, byTeam?: 'blue' | 'red'): void {
    const rho = atmosphere(pos.z).density;
    const hits: Array<{ uid: string; name: string; destroyedNow: boolean; damage: number }> = [];
    for (const t of this.ground) {
      const r = burstOnGround(t, pos, w, rho, this.h.rng, buried);
      if (!r) continue;
      if (r.damageAdded > 0.01) hits.push({ uid: t.uid, name: r.name, destroyedNow: r.destroyedNow, damage: t.damage });
      if (r.destroyedNow) {
        t.killedBy = !byId ? 'player' : byId === 'wingman' ? 'wingman' : byTeam === 'red' ? 'soviet' : 'allied';
        this.h.emit({ kind: 'groundKill', time: this.time, uid: t.uid, name: t.type.name, pos: { ...t.pos }, burns: t.type.burns, byId });
        if (t.bridge) this.dropVehiclesOnDeck(t, byId);
      }
    }
    // Where it fell, if there is a bombing circle near.
    let score: { distM: number; bearingDeg: number; targetName: string } | null = null;
    for (const t of this.ground) {
      // Only the player's own bombs are scored on the range.
      if (!t.type.scoring || byId) continue;
      const dx = pos.x - t.pos.x;
      const dy = pos.y - t.pos.y;
      const d = Math.hypot(dx, dy);
      if (d < 500 && (!score || d < score.distM)) score = { distM: d, bearingDeg: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360, targetName: t.type.name };
    }
    const water = pos.z <= 0.35 && this.h.groundAt(pos.x, pos.y) <= 0.25;
    if (!water) {
      const paved = this.ground.some((t) => t.runway && onRunway(t.runway, pos.x, pos.y).inside);
      this.craters.push({ pos: { ...pos }, r: bomblet ? 2 : buried ? 5 : 7, time: this.time, ...(paved ? { paved } : {}) });
      if (this.craters.length > MAX_CRATERS) this.craters.shift();
    }
    this.h.emit({ kind: 'bombBurst', time: this.time, pos, weapon: weaponName, buried, water, hits, score, byId, ...(bomblet ? { bomblet } : {}) });
    if (!water) this.reactGroundUnitsToBlast(pos);

    // The jet itself: the blast and the fragments of its own bomb.
    this.h.onWarheadBurst?.(pos, weaponName, w, buried, byId);
    const r = Math.hypot(p.pos.x - pos.x, p.pos.y - pos.y, p.pos.z - pos.z);
    if (r < SELF_REACH_M && !byId) {
      const kpa = blastKpa(Math.max(r, 0.5), w.explosiveKgTnt * 1.8 * (buried ? 0.7 : 1));
      const density = (w.fragments.count * (buried ? 0.15 : 1)) / (2 * Math.PI * r * r);
      const frag = poisson(this.h.rng, density * JET_PRESENTED_M2);
      const destroyed = kpa >= JET_KILL_KPA || frag >= JET_KILL_HITS;
      if (frag > 0 || kpa > 4) this.h.emit({ kind: 'selfHit', time: this.time, kpa, fragmentHits: frag, destroyed, distM: r });
    }
  }
}
