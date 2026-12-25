import type { AirframeFx } from './combat/airframeFx';
import type { DamageSpec, DamageState } from './combat/damage';
import type { Simulation } from './sim';
import type { WsoCallout } from './avionics/wso';

// The player's aircraft systems, kept simple on purpose (Alex, 2026-12-22: easy and arcade, not a study simulator). Nothing here fails by itself or from
// a switch in the wrong place; only battle damage breaks things:
//  - a hit on the electronics darkens a display. The navigator brings it back after a while, unless the damage is bad;
//  - lost hydraulic pressure makes the controls heavy (airframeFx.ts) and jams the landing gear, which the emergency handle still lowers;
//  - a holed tank leaks. The navigator shuts it off, all of it if the tank is only damaged, most of it if the tank is gone;
//  - a fire goes on until a bottle is used. If the pilot does nothing, the navigator uses one.
// It also holds the brake parachute, and the ice protection, which the navigator works unless the pilot has just switched it off.
// Pure: no clock, no random numbers.

export type ScreenId = 'L' | 'C' | 'R';

/** Electronics left (0 to 1) below which each display goes dark, in the order they go. */
const SCREEN_LIMITS: ReadonlyArray<readonly [ScreenId, number]> = [['R', 0.88], ['L', 0.7], ['C', 0.45]];
/** With less than this left, a dark display stays dark. */
const SCREEN_REPAIR_ABOVE = 0.4;
const SCREEN_REPAIR_S = 20;
/** The gear jams when the hydraulics have less than this left (one of the two systems gone). */
const GEAR_JAM_BELOW = 0.55;
/** How long the navigator needs to shut off a leak, and how much of it can be stopped when the tank itself is gone. */
const LEAK_FIX_S = 15;
const LEAK_FIX_GONE = 0.65;
const LEAK_NOTICE_KGS = 0.2;
/** The navigator reminds the pilot of a fire, and later uses a bottle. */
const FIRE_REMIND_S = 5;
const FIRE_ACT_S = 12;
/** Ice: the navigator switches the protection on at this much, and off once there is none and the air has been clear for a while. */
const ICE_ON_AT = 0.06;
const ICE_CLEAR_S = 45;
/** Brake parachute: drag area, the speeds it may be used between, how long it takes to open. */
export const CHUTE_DRAG_M2 = 24;
const CHUTE_MAX_KT = 200;
const CHUTE_DROP_KT = 15;
const CHUTE_OPEN_S = 1.1;
const KT = 0.514444;

export type ChuteState = 'packed' | 'open' | 'gone';

export interface SystemsInput {
  sim: Simulation;
  spec: DamageSpec | null;
  damage: DamageState | null;
  fx: AirframeFx;
}

export class AircraftSystems {
  readonly screens: Record<ScreenId, boolean> = { L: true, C: true, R: true };
  gearJammed = false;
  emergencyGear = false;
  chute: ChuteState = 'packed';
  /** 0 packed, 1 full. */
  chuteOpen = 0;
  /** True while the navigator is the one who switched the ice protection on. */
  private iceByNavigator = false;
  /** The pilot switched it off in ice: leave it alone until the ice is gone. */
  private iceLeaveOff = false;
  private iceClearS = 0;
  private readonly repairS: Record<ScreenId, number> = { L: 0, C: 0, R: 0 };
  /** The electronics as they were a step ago: a display goes dark when a hit takes them down past its limit, or further down once past it. */
  private lastElectronics = 1;
  private leakS = 0;
  private leakSealedKgS = 0;
  private leakSaid = false;
  private fireS = 0;
  private fireReminded = false;
  private heavySaid = false;
  private callouts: WsoCallout[] = [];
  private bottleWanted = false;

  constructor(private readonly callsign: () => string) {}

  /** Fuel still being lost, kg/s. */
  leakKgS(fx: AirframeFx): number { return Math.max(0, fx.fuelLeakKgS - this.leakSealedKgS); }

  drainCallouts(): WsoCallout[] { return this.callouts.splice(0); }

  /** True once when the navigator has decided to use a fire bottle; the caller then does it. */
  takeBottleRequest(): boolean {
    const w = this.bottleWanted;
    this.bottleWanted = false;
    return w;
  }

  private say(text: string, urgent = false): void {
    this.callouts.push({ callsign: this.callsign(), text, spoken: text, priority: urgent ? 'urgent' : 'normal', category: 'critical' });
  }

  /** The emergency handle blows the gear down, jammed or not. It cannot be raised again. */
  pullEmergencyGear(): string {
    if (this.emergencyGear) return 'The emergency gear handle is already pulled';
    this.emergencyGear = true;
    return 'EMERGENCY GEAR: wheels coming down, and they stay down';
  }

  /** Stream the parachute on the runway, or drop it once it is out. */
  pullChute(sim: Simulation): string {
    if (this.chute === 'open') {
      this.chute = 'gone';
      return 'Brake parachute dropped';
    }
    if (this.chute === 'gone') return 'The brake parachute has been used';
    if (!sim.state.data.weightOnWheels) return 'The brake parachute opens on the runway only';
    if (sim.state.data.cas > CHUTE_MAX_KT * KT) return `Too fast for the brake parachute: below ${CHUTE_MAX_KT} kt`;
    this.chute = 'open';
    this.chuteOpen = 0;
    return 'BRAKE PARACHUTE';
  }

  toggleIce(sim: Simulation): string {
    const on = sim.toggleAntiIce();
    this.iceByNavigator = false;
    this.iceLeaveOff = !on && sim.state.icing.severity > 0;
    return on ? 'Ice protection ON' : 'Ice protection OFF';
  }

  step(dt: number, c: SystemsInput): void {
    const { sim, fx } = c;
    const s = sim.state;
    if (s.crashed) return;
    this.stepScreens(dt, fx.avionics);
    this.stepHydraulics(fx);
    this.stepLeak(dt, c);
    this.stepFire(dt, c);
    this.stepIce(dt, sim);
    if (this.chute === 'open') {
      this.chuteOpen = Math.min(1, this.chuteOpen + dt / CHUTE_OPEN_S);
      if (s.data.groundSpeed < CHUTE_DROP_KT * KT || s.data.altitudeAgl > 15) this.chute = 'gone';
    }
    if (this.chute !== 'open') this.chuteOpen = 0;
    sim.sys = {
      gearJammed: this.gearJammed && !this.emergencyGear,
      emergencyGear: this.emergencyGear,
      leakSealedKgS: this.leakSealedKgS,
      // Slow at first, then all at once, as a canopy fills.
      chuteDragM2: CHUTE_DRAG_M2 * this.chuteOpen * this.chuteOpen,
    };
  }

  private stepScreens(dt: number, electronics: number): void {
    for (const [id, limit] of SCREEN_LIMITS) {
      if (electronics < limit && electronics < this.lastElectronics - 0.005 && this.screens[id]) {
        this.screens[id] = false;
        this.repairS[id] = 0;
        const name = id === 'L' ? 'left' : id === 'R' ? 'right' : 'centre';
        this.say(electronics > SCREEN_REPAIR_ABOVE ? `We've lost the ${name} display. I'll try to bring it back` : `The ${name} display is gone`);
      }
      if (!this.screens[id] && electronics > SCREEN_REPAIR_ABOVE) {
        this.repairS[id] += dt;
        if (this.repairS[id] >= SCREEN_REPAIR_S) {
          this.screens[id] = true;
          this.say('Display is back');
        }
      }
    }
    this.lastElectronics = electronics;
  }

  private stepHydraulics(fx: AirframeFx): void {
    if (fx.controlRate < 0.75 && !this.heavySaid) {
      this.heavySaid = true;
      if (fx.controlRate >= GEAR_JAM_BELOW) this.say('We are losing hydraulic pressure. The controls will be heavy');
    }
    if (!this.gearJammed && fx.controlRate < GEAR_JAM_BELOW) {
      this.gearJammed = true;
      this.say('Hydraulics are failing. Controls are heavy and the gear is jammed. For landing, press G, then G again for the emergency handle', true);
    }
  }

  private stepLeak(dt: number, c: SystemsInput): void {
    if (this.leakKgS(c.fx) <= LEAK_NOTICE_KGS) {
      this.leakS = 0;
      return;
    }
    if (this.leakS === 0 && !this.leakSaid) {
      this.leakSaid = true;
      this.say('We are losing fuel. Shutting off the tank');
    }
    this.leakS += dt;
    if (this.leakS < LEAK_FIX_S) return;
    this.leakS = 0;
    this.leakSaid = false;
    const gone = Boolean(c.spec?.parts.some((p) => p.kind === 'fuel' && c.damage?.parts[p.id]?.destroyed));
    const share = gone ? LEAK_FIX_GONE : 1;
    if (this.leakSealedKgS >= c.fx.fuelLeakKgS * share - 1e-6) return; // nothing more to be done
    this.leakSealedKgS = c.fx.fuelLeakKgS * share;
    this.say(gone ? "I've slowed the fuel leak, but I can't stop it. Think about heading home" : 'Fuel leak stopped');
  }

  private stepFire(dt: number, c: SystemsInput): void {
    const burning = Boolean(c.damage && Object.values(c.damage.parts).some((p) => p.burning));
    if (!burning) {
      this.fireS = 0;
      this.fireReminded = false;
      return;
    }
    this.fireS += dt;
    const bottles = c.damage?.extinguisherCharges ?? 0;
    if (bottles <= 0) return;
    if (this.fireS > FIRE_REMIND_S && !this.fireReminded) {
      this.fireReminded = true;
      this.say('We are on fire. Use the extinguisher', true);
    }
    if (this.fireS > FIRE_ACT_S) {
      this.fireS = 0;
      this.bottleWanted = true;
      this.say('Firing the extinguisher', true);
    }
  }

  private stepIce(dt: number, sim: Simulation): void {
    const ice = sim.state.icing;
    const building = ice.accretionRateKgS > 0;
    if (ice.severity <= 0 && !building) this.iceLeaveOff = false;
    if (!sim.state.antiIceOn) {
      this.iceClearS = 0;
      if (ice.severity > ICE_ON_AT && !this.iceLeaveOff) {
        sim.setAntiIce(true);
        this.iceByNavigator = true;
        this.say('Ice on the wings. Ice protection is on. Speed up, it melts faster');
      }
      return;
    }
    if (!this.iceByNavigator) return;
    this.iceClearS = ice.severity <= 0 ? this.iceClearS + dt : 0;
    if (this.iceClearS > ICE_CLEAR_S) {
      sim.setAntiIce(false);
      this.iceByNavigator = false;
    }
  }
}
