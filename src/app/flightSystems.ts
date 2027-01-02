import {
  AircraftSystems, NavigatorCalls, PLAYER, dryCruiseKgPerM, partLevel, type NavigatorView, type AircraftSpec, type CarriedStore, type CruiseAutopilot, type DecoyKind, type Engagement, type Simulation, type TerrainFollower, type WsoCallout, trailOutlook,
} from '../sim';
import { HomeSteering, type HomeSteer } from '../cockpit/homeSteer';
import type { HitsRunway } from '../cockpit/hits';
import { ThreatMap, type ThreatRing } from '../cockpit/threatRings';
import { VoiceWarnings } from '../cockpit/voiceWarnings';

// The cockpit's systems, put together for the main loop: what a key or a clicked switch does (command), what happens as time passes (step), and
// where the switches stand (cockpit). The systems themselves are in sim/aircraftSystems.ts, sim/autopilot.ts, sim/combat/strike.ts, cockpit/homeSteer.ts,
// cockpit/threatRings.ts and cockpit/voiceWarnings.ts; this file only connects them. No drawing here.

/** Everything the cockpit shows of the systems. */
export interface CockpitSystems {
  /** Where the switches that work a system stand: control id and position, from 0. */
  positions: Readonly<Record<string, number>>;
  /** Which displays work. */
  screens: Readonly<Record<'L' | 'C' | 'R', boolean>>;
  /** What the warning panel should light: hyd_1, hyd_2, eng_l, eng_r, leak, gear_jam, display. */
  faults: ReadonlySet<string>;
  steer: HomeSteer | null;
  threats: readonly ThreatRing[];
  iceProtection: boolean;
}

/** The four pylons and "all", as the PYLON knob has them, left to right. */
const PYLONS = [
  { id: 'pylon-lo', name: 'left outer pylon' }, { id: 'pylon-li', name: 'left inner pylon' }, { id: null, name: 'all stores' },
  { id: 'pylon-ri', name: 'right inner pylon' }, { id: 'pylon-ro', name: 'right outer pylon' },
] as const;
const LANDING_LAMP = ['off', 'taxi', 'landing'] as const;
export type LandingLamp = (typeof LANDING_LAMP)[number];
/** Time between cartridges of one press. */
const CARTRIDGE_GAP_S = 0.15;
const FLARE_JETTISON = 6;
/** Commands that fly the aircraft: not while the demonstration pilot has it. */
const FLYING = new Set(['autopilot', 'wingLeveler', 'apHeading', 'apAltitude', 'apSpeed', 'apTrack', 'headingLeft', 'headingRight', 'brakeChute', 'emergencyGear', 'tossToggle', 'jettisonPylon']);

export interface FlightSystemsDeps {
  /** A missile site NATO has not located, which must not show on the moving map until it is found. */
  hidden?: (uid: string) => boolean;
  spec: AircraftSpec;
  autopilot: CruiseAutopilot;
  tfr: TerrainFollower;
  groundAt: (x: number, y: number) => number;
  getSim: () => Simulation;
  getEng: () => Engagement;
  getStores: () => ReadonlyArray<CarriedStore>;
  getDemoActive: () => boolean;
  getWaypoint: () => { headingRad: number | undefined; label: string | undefined };
  /** The same waypoint as the navigator needs it, and a way for him to go on to the next one at a corner of the route. */
  getSteer: () => NavigatorView['steer'];
  nextWaypoint: () => void;
  friendlyFields: () => ReadonlyArray<{ x: number; y: number; name: string }>;
  hostilitiesOpen: () => boolean;
  /** The first flight is talked through by the tutorial. */
  getTutorialOn: () => boolean;
  /** The airfield to go home to, and its runways' approaches. */
  home: () => { x: number; y: number; ident: string; name: string; ends: readonly HitsRunway[] };
  setGearDown: (down: boolean) => void;
  extinguish: () => void;
  gearClunk: () => void;
  brakeChute?: () => void;
  flash: (text: string, now: number, durationMs?: number) => void;
}

export class FlightSystems {
  systems: AircraftSystems;
  readonly steering = new HomeSteering();
  steer: HomeSteer | null = null;
  landingLamp: LandingLamp = 'landing';
  private voice = new VoiceWarnings();
  private navigator: NavigatorCalls | null = null;
  private threatMap = new ThreatMap();
  private threats: ThreatRing[] = [];
  private pylon = 2;
  private cartridges = 0;
  private queue: DecoyKind[] = [];
  private nextCartridgeS = 0;
  private slowAt = -1;
  private hadSpeedHold = false;
  private gearWarned = false;
  private callouts: WsoCallout[] = [];
  private trailsAtS = -Infinity;
  private trailsNow: Pick<NavigatorView, 'trail' | 'trailsSeen'> = {};

  constructor(private readonly d: FlightSystemsDeps) {
    this.systems = this.newSystems();
  }

  private newSystems(): AircraftSystems { return new AircraftSystems(() => this.d.getEng().wso.profile.callsign); }

  /** A new flight: a whole aircraft again. */
  reset(): void {
    this.systems = this.newSystems();
    this.voice = new VoiceWarnings();
    this.navigator = null;
    this.threatMap = new ThreatMap();
    this.threats = [];
    this.steering.set('off');
    this.steer = null;
    this.queue = [];
    this.nextCartridgeS = 0;
    this.slowAt = -1;
    this.hadSpeedHold = false;
    this.gearWarned = false;
    this.callouts = [];
    this.trailsAtS = -Infinity;
    this.trailsNow = {};
  }

  /** What the autopilot's route hold follows: the way home when that is on, otherwise the waypoint. */
  autopilotTarget(): { waypointHeadingRad: number | undefined; approachGammaRad?: number; landing?: boolean } {
    const s = this.steer;
    if (s) return { waypointHeadingRad: s.heading, approachGammaRad: s.gamma, landing: s.mode === 'runway' };
    return { waypointHeadingRad: this.d.getWaypoint().headingRad };
  }

  /** Once per simulation step. */
  step(dt: number): void {
    const sim = this.d.getSim();
    const eng = this.d.getEng();
    const s = sim.state;
    this.systems.step(dt, { sim, spec: eng.playerSpec, damage: eng.playerDamage, fx: eng.playerFx });
    if (this.systems.takeBottleRequest()) this.d.extinguish();
    if (this.queue.length > 0 && s.time >= this.nextCartridgeS) {
      this.nextCartridgeS = s.time + CARTRIDGE_GAP_S;
      eng.dispense(PLAYER, this.queue.shift()!);
    }
    const home = this.d.home();
    this.steer = s.crashed ? null : this.steering.update(s.pos, this.d.groundAt(s.pos.x, s.pos.y), s.data.weightOnWheels, home, home.ends);
    if (s.time >= this.slowAt) {
      this.slowAt = s.time + 0.25;
      this.threats = this.threatMap.update(
        eng.strike.ground,
        eng.rwr.threats,
        s.pos,
        s.data.altitudeAgl,
        this.d.hidden,
        { ecmDb: eng.rwr.activeEcmDb(eng.stores), vel: s.vel },
        {
          pos: s.pos,
          q: s.q,
          signatures: this.d.spec.signatures ?? null,
          gearDown: s.gearPos,
          bayOpen: eng.strike.bayDoor,
          storesRcsM2: sim.stores.rcsM2,
          storesRcs: sim.stores.rcsProfile,
          mach: s.data.mach,
        },
      );
      this.voice.step(s.time, {
        s, spec: this.d.spec, damage: eng.playerDamage,
        missile: eng.rwr.threats.some((t) => t.level === 'launch'),
        terrainFollowing: this.d.tfr.mode === 'on' || this.d.tfr.mode === 'flyup',
      });
      this.stepNavigator(home);
    }
    this.callouts.push(...this.systems.drainCallouts(), ...this.voice.drainCallouts());
  }

  /** Route, sites ahead, fuel and stores, from the man in the back. The Lightning has nobody there. */
  private stepNavigator(home: { x: number; y: number; name: string }): void {
    const eng = this.d.getEng();
    const sim = this.d.getSim();
    const s = sim.state;
    const callsign = eng.wso.profile.callsign;
    if (callsign === 'GCI' || s.crashed) return;
    const nav = (this.navigator ??= new NavigatorCalls(callsign));
    const spec = this.d.spec;
    const far = (f: { x: number; y: number }): number => Math.hypot(f.x - s.pos.x, f.y - s.pos.y);
    const names = new Map(eng.strike.ground.map((g) => [g.uid, g.type.name]));
    nav.step({
      timeS: s.time, onGround: s.data.weightOnWheels, casMs: s.data.cas, aglM: s.data.altitudeAgl, altM: s.pos.z, pos: s.pos, vel: s.vel, gearDown: s.gearPos > 0.99,
      steer: this.d.getSteer(), home, nearest: this.d.friendlyFields().reduce((a, b) => (far(b) < far(a) ? b : a), home),
      fuelKg: s.fuelKg, fuelCapacityKg: spec.mass.fuelCapacityKg,
      cruiseKgPerM: dryCruiseKgPerM(spec, spec.mass.emptyKg + spec.mass.crewKg + s.fuelKg, sim.stores.dragAreaM2),
      decoys: eng.countermeasuresLeft(), weaponsLeft: this.d.getStores().filter((c) => c.weapon.class !== 'pod').length,
      sites: this.d.hostilitiesOpen() ? this.threats.map((t) => ({ uid: t.uid, name: names.get(t.uid) ?? '', x: t.x, y: t.y, reachM: t.reachM, inside: t.inside })) : [],
      overSea: this.d.groundAt(s.pos.x, s.pos.y) <= 0.5, busy: eng.wso.underThreat || eng.wso.talking, quiet: this.d.getTutorialOn(),
      ...(this.d.hostilitiesOpen() ? { ...this.trails(s), trailsCalled: eng.trailsCalled } : {}),
    });
    if (nav.takeAdvance()) this.d.nextWaypoint();
    this.callouts.push(...nav.drain());
  }

  /** Our own trail and the enemy's, for the navigator's eyes. Looked at every two seconds. */
  private trails(s: Simulation['state']): Pick<NavigatorView, 'trail' | 'trailsSeen'> {
    if (Math.abs(s.time - this.trailsAtS) < 2) return this.trailsNow;
    this.trailsAtS = s.time;
    const eng = this.d.getEng();
    const me = eng.b.entity(PLAYER);
    const show = me ? eng.trailOf(me) : 0;
    let belowFt: number | null = null;
    if (show >= 0.5) {
      let z = s.pos.z;
      while (z > 4000 && trailOutlook(eng.trailAir(s.pos.x, s.pos.y, z), 0.8).strength > 0.1) z -= 150;
      // Worth telling only when it is not a dive to the ground.
      if (s.pos.z - z < 4000) belowFt = z / 0.3048;
    }
    const trailsSeen = eng.targets.filter((t) => t.team === 'red' && !t.down && !t.fall && !t.landed
      && Math.hypot(t.entity.pos.x - s.pos.x, t.entity.pos.y - s.pos.y) > 5_000 && eng.seesTrail(s.pos, t.entity),
    ).map((t) => ({ id: t.id, x: t.entity.pos.x, y: t.entity.pos.y, high: t.entity.pos.z > s.pos.z + 1500 }));
    this.trailsNow = { trail: { show, belowFt }, trailsSeen };
    return this.trailsNow;
  }

  /** The pilot asks the navigator for the heading and speed. */
  askLeg(): void { this.navigator?.askLeg(); }

  /** Inside the reach of a missile site we know of. */
  get inMissileReach(): boolean { return this.d.hostilitiesOpen() && this.threats.some((t) => t.inside); }

  drainCallouts(): WsoCallout[] { return this.callouts.splice(0); }

  /** After the steps of a frame: messages from the autopilot, and the throttle to leave the lever at when the speed hold lets go (null: leave it alone). */
  afterSteps(now: number): number | null {
    const ap = this.d.autopilot;
    for (let n = ap.takeNotice(); n; n = ap.takeNotice()) this.d.flash(n, now, 3500);
    const released = this.hadSpeedHold && !ap.speedHold;
    this.hadSpeedHold = ap.speedHold;
    return released ? ap.throttle : null;
  }

  cockpit(): CockpitSystems {
    const eng = this.d.getEng();
    const sys = this.systems;
    const fx = eng.playerFx;
    const faults = new Set<string>();
    fx.thrust.forEach((t, i) => { if (t < 0.7) faults.add(i === 0 ? 'eng_l' : 'eng_r'); });
    for (const p of eng.playerSpec?.parts ?? []) {
      const level = p.kind === 'hydraulic' && eng.playerDamage ? partLevel(eng.playerDamage, p.id) : null;
      if (level === 'heavy' || level === 'destroyed') faults.add(p.id.endsWith('2') ? 'hyd_2' : 'hyd_1');
    }
    if (sys.leakKgS(fx) > 0.2) faults.add('leak');
    if (sys.gearJammed) faults.add('gear_jam');
    if (!sys.screens.L || !sys.screens.C || !sys.screens.R) faults.add('display');
    const antiIce = this.d.getSim().state.antiIceOn;
    return {
      positions: {
        ldg_lamp: LANDING_LAMP.indexOf(this.landingLamp),
        brake_chute: sys.chute === 'packed' ? 0 : 1,
        emerg_gear: sys.emergencyGear ? 1 : 0,
        anti_ice: antiIce ? 1 : 0,
        toss: eng.strike.tossOn ? 1 : 0,
        jammer: eng.rwr.ecmOn ? 2 : eng.wso.autoJam ? 1 : 0,
        cm_auto: eng.wso.autoDefend ? 1 : 0,
        cm_prog: this.cartridges,
        pylon_sel: this.pylon,
      },
      screens: sys.screens, faults, steer: this.steer, threats: this.threats, iceProtection: antiIce,
    };
  }

  /** Throw out what one press of X or C gives: 1 to 4 cartridges, as the PROG knob has it. */
  private decoys(kind: DecoyKind, n: number, now: number): void {
    const eng = this.d.getEng();
    const left = eng.countermeasuresLeft()[kind];
    const word = kind === 'flare' ? 'flare' : 'chaff';
    if (!eng.carries(PLAYER, kind)) { this.d.flash(`No ${word} dispensers on this aircraft`, now); return; }
    if (left <= 0) { this.d.flash(kind === 'flare' ? 'Out of flares' : 'Out of chaff', now); return; }
    const out = Math.min(n, left);
    eng.dispense(PLAYER, kind);
    for (let i = 1; i < out; i++) this.queue.push(kind);
    this.nextCartridgeS = this.d.getSim().state.time + CARTRIDGE_GAP_S;
    this.d.flash(`${kind === 'flare' ? 'Flare' : 'Chaff'}${out > 1 ? ` x${out}` : ''} out (${left - out} left)`, now, 1800);
  }

  /** A key press or a clicked switch. Returns true when it was one of these systems'. */
  command(ev: string, now: number): boolean {
    const { d } = this;
    const sim = d.getSim();
    const eng = d.getEng();
    const s = sim.state;
    const say = (text: string, ms = 3500): true => { d.flash(text, now, ms); return true; };
    if (FLYING.has(ev) && d.getDemoActive()) return say('The demo pilot has the controls');
    switch (ev) {
      // ---- autopilot ----
      case 'autopilot': {
        const wp = d.getWaypoint();
        return this.steer
          ? say(d.autopilot.toggleCruise(s, this.steer.heading, this.steerName()))
          : say(d.autopilot.toggleCruise(s, wp.headingRad, wp.label));
      }
      case 'apHeading': return say(d.autopilot.toggleHeading(s));
      case 'apAltitude': return say(d.autopilot.toggleAltitude(s));
      case 'apSpeed': return say(d.autopilot.toggleSpeed(s));
      case 'apTrack': {
        const wp = d.getWaypoint();
        return say(this.steer ? d.autopilot.toggleRoute(s, this.steer.heading, this.steerName()) : d.autopilot.toggleRoute(s, wp.headingRad, wp.label));
      }
      case 'headingLeft':
      case 'headingRight': return say(d.autopilot.turnHeading(s, ev === 'headingLeft' ? -1 : 1));
      // ---- the way home ----
      case 'steerCycle': return say(s.data.weightOnWheels ? 'Steering home works in the air' : this.steering.cycle(), 4000);
      case 'steerHome':
      case 'steerRunway': {
        const want = ev === 'steerHome' ? 'home' : 'runway';
        if (s.data.weightOnWheels) return say('Steering home works in the air');
        return say(this.steering.set(this.steering.mode === want ? 'off' : want), 4000);
      }
      // ---- landing ----
      case 'brakeChute': {
        const text = this.systems.pullChute(sim);
        if (this.systems.chute === 'open') (d.brakeChute ?? d.gearClunk)();
        return say(text);
      }
      case 'emergencyGear': {
        const text = this.systems.pullEmergencyGear();
        d.setGearDown(true);
        d.gearClunk();
        return say(text);
      }
      case 'gearToggle': {
        if (this.systems.emergencyGear) return say('The emergency gear handle is pulled: the wheels stay down');
        if (!this.systems.gearJammed || d.getDemoActive() || s.data.weightOnWheels) return false;
        if (s.gearPos > 0.99) return say('The gear is jammed down');
        if (!this.gearWarned) {
          this.gearWarned = true;
          return say('GEAR JAMMED. Press G again to pull the emergency handle', 5000);
        }
        this.gearWarned = false;
        return this.command('emergencyGear', now);
      }
      case 'landingLamp':
        this.landingLamp = LANDING_LAMP[(LANDING_LAMP.indexOf(this.landingLamp) + 1) % LANDING_LAMP.length]!;
        return say(`Landing lamp: ${this.landingLamp.toUpperCase()}${this.landingLamp === 'off' ? '' : ' (lit when the wheels are down)'}`);
      case 'antiIce': return say(this.systems.toggleIce(sim));
      // ---- self-defence ----
      case 'jammerSwitch': {
        if (eng.rwr.ecmOn) {
          eng.rwr.toggleEcm(d.getStores());
          eng.wso.autoJam = false;
          return say('Jammer: OFF');
        }
        if (!eng.wso.autoJam) {
          eng.wso.autoJam = true;
          return say('Jammer: STANDBY. The navigator switches it on when a radar locks on to you');
        }
        const r = eng.rwr.toggleEcm(d.getStores());
        if (!r.ok) eng.wso.autoJam = false;
        return say(r.ok ? 'Jammer: ON' : `${r.message}. Jammer: OFF`);
      }
      case 'cmAuto':
        eng.wso.autoDefend = !eng.wso.autoDefend;
        eng.wso.status.autoDefend = eng.wso.autoDefend;
        return say(eng.wso.autoDefend ? 'Chaff and flares: AUTO. The navigator drops them for you' : 'Chaff and flares: MANUAL. You drop them with C and X');
      case 'cmProgram':
        this.cartridges = (this.cartridges + 1) % 4;
        return say(`Chaff and flares: ${this.cartridges + 1} per press`);
      case 'flareJettison': this.decoys('flare', FLARE_JETTISON, now); return true;
      case 'dropFlare':
      case 'dispenseFlare': this.decoys('flare', this.cartridges + 1, now); return true;
      case 'dropChaff':
      case 'dispenseChaff': this.decoys('chaff', this.cartridges + 1, now); return true;
      // ---- weapons ----
      case 'tossToggle': return say(eng.strike.toggleToss().message, 5000);
      case 'pylonSelect':
        this.pylon = (this.pylon + 1) % PYLONS.length;
        return say(`Jettison: ${PYLONS[this.pylon]!.name}`);
      case 'jettisonPylon': {
        const p = PYLONS[this.pylon]!;
        const r = eng.strike.jettison(eng.strikePlayer(), p.id);
        return say(r.ok ? `JETTISON: ${p.name}` : r.message, 4000);
      }
      default: return false;
    }
  }

  private steerName(): string {
    const s = this.steer!;
    return s.mode === 'runway' && s.runway ? `${s.ident} runway ${s.runway.id}` : s.ident;
  }
}
