import type { GeneratedMission } from '../campaign/engine';
import { calculateLegFuelBurnKg, type CustomStoreList } from '../campaign/fuelPlan';
import type { KeyEvent } from '../input/keyboard';
import type { FriendlyAirfieldRef } from '../mission/landing';
import type { RealismSettings } from '../mission/realism';
import { arrivalMinM, chooseSkipArrival, LOW_ARRIVAL_FT, LOW_ARRIVAL_MS, lowArrivalAltitudeM, missileReach, type ReachCircle } from '../mission/skipArrival';
import { sweepBandits } from '../mission/waypoints';
import {
  TFR_CLEARANCES_FT, length, neutralInput, rippleWords, startAirborne, sub, trimThrottle,
  type AircraftSpec, type CruiseAutopilot, type Engagement, type Simulation, type TerrainFollower,
  type WeaponSpec, type WingmanDirector, type World, type WsoOrder,
} from '../sim';

// Extracted from src/main.ts: handles all bomber, avionics (Blue Vixen radar / Sky Shadow ECM / TFR),
// WSO orders, and unrefueled IP/RTB autopilot-skip commands.

export interface BomberCommandContext {
  eng: Engagement;
  tfr: TerrainFollower;
  autopilot: CruiseAutopilot;
  spec: AircraftSpec;
  world: World;
  weapons: ReadonlyMap<string, WeaponSpec>;
  loadoutId: string;
  customStores?: CustomStoreList;
  missionCapKg: number;
  realism: RealismSettings;
  allowAssist: boolean;
  activeMission: GeneratedMission | null;
  homeAirfield: FriendlyAirfieldRef;
  friendlyLandingFields: ReadonlyArray<FriendlyAirfieldRef>;
  groundAt: (x: number, y: number) => number;
  getSim: () => Simulation;
  setSim: (next: Simulation) => void;
  getDemoActive: () => boolean;
  setDemoActive: (v: boolean) => void;
  getReconConfirmed: () => boolean;
  getWingman: () => WingmanDirector | null;
  adoptControls: (input: ReturnType<typeof neutralInput>) => void;
  markAirborne: () => void;
  captureAndSnapPose: () => void;
  preloadWorldAt: (x: number, y: number) => void;
  /** Fetches the real ground heights round a place far away. False when they did not come in time (the rough grid is all there is). */
  loadGroundAt: (x: number, y: number) => Promise<boolean>;
  toggleRadioMenu: () => void;
  toggleTheaterMap: () => void;
  runWsoOrder: (order: WsoOrder, now: number) => void;
  onExtinguishFire?: (discharged: boolean) => void;
  flash: (text: string, now: number, durationMs?: number) => void;
}

/** Build the concise HUD readout for the currently selected air-to-ground weapon or bomb ripple. */
export function formatBomberSelectionWords(eng: Engagement): string {
  const st = eng.strike;
  if (eng.selectedAgMissile) {
    const m = eng.agMissilesOnBoard().find((x) => x.id === eng.selectedAgMissile);
    if (m) {
      const cue = eng.wso.status.weaponLock.cueText;
      return `${m.name} selected (${m.count} left)${cue ? ` · ${cue}` : ''}`;
    }
  }
  const b = st.bombsOnBoard().find((x) => x.id === st.selectedId);
  if (!b) return st.bombsOnBoard().length || eng.agMissilesOnBoard().length ? 'Air-to-ground weapons off' : 'No air-to-ground weapons on board';
  return `${b.name} selected (${b.count} left${b.inBay ? `, ${b.inBay} in the bay` : ''}) · ${st.fuze} fuze · ripple ${rippleWords(st.rippleCount)}${st.rippleCount > 1 ? ` at ${st.rippleIntervalS} s` : ''}`;
}

const FIGHTER_REACH_M = 40_000;
/** The flight that is waiting for the ground at its arrival point, so a second press does nothing. */
let skipWaiting: Simulation | null = null;

/** What could shoot at the jet where it comes out of a skip. */
function hostileReach(eng: Engagement): { missiles: ReachCircle[]; fighters: ReachCircle[] } {
  if (!eng.samDefense.enabled || eng.samDefense.holdFire) return { missiles: [], fighters: [] };
  return {
    missiles: missileReach(eng.strike.ground),
    fighters: eng.targets
      .filter((t) => t.team === 'red' && Boolean(t.fighterAi) && !t.calledDead && !t.down && !t.fall && !t.landed)
      .map((t) => ({ x: t.entity.pos.x, y: t.entity.pos.y, radiusM: FIGHTER_REACH_M })),
  };
}

/** Shift+N on the way out: over the dull part of the leg with the fuel really burned (no tankers), to a point short of the target and out of missile reach. */
function skipOutbound(mission: GeneratedMission, now: number, ctx: BomberCommandContext): void {
  const { eng, tfr, flash } = ctx;
  const sim = ctx.getSim();
  if (skipWaiting === sim) return;
  const low = Boolean(ctx.spec.role?.lowLevelStrike);
  const target = { x: mission.targetX, y: mission.targetY };
  const arrival = chooseSkipArrival({
    from: { x: sim.state.pos.x, y: sim.state.pos.y },
    target,
    ip: { x: mission.ipX, y: mission.ipY },
    minM: arrivalMinM(low, { x: mission.ipX, y: mission.ipY }, target),
    ...hostileReach(eng),
    groundAt: ctx.groundAt,
  });
  if (!arrival) {
    const nm = Math.round(Math.hypot(sim.state.pos.x - target.x, sim.state.pos.y - target.y) / 1852);
    flash(`No skip from here: the target is ${nm} NM ahead, fly the rest`, now, 5000);
    return;
  }
  skipWaiting = sim;
  // At 200 ft the rough ground heights of a distant place are not good enough: wait for the real ones (a moment), then go.
  void ctx.loadGroundAt(arrival.x, arrival.y).catch(() => false).then((groundKnown) => {
    skipWaiting = null;
    // Flown again, crashed or shot down in the meantime.
    if (ctx.getSim() !== sim || sim.state.crashed) return;
    const legM = Math.hypot(arrival.x - sim.state.pos.x, arrival.y - sim.state.pos.y);
    const legBurnKg = calculateLegFuelBurnKg(ctx.spec, ctx.loadoutId, ctx.weapons, legM, false, ctx.customStores);
    const nextFuelKg = Math.max(180, sim.state.fuelKg - legBurnKg);
    const burnedKg = Math.max(0, Math.round(sim.state.fuelKg - nextFuelKg));
    const useTfr = low && ctx.allowAssist;
    const altM = low
      ? lowArrivalAltitudeM(ctx.groundAt, arrival, arrival.headingRad, useTfr) + (groundKnown ? 0 : 200)
      : Math.max(
          Math.max(0, ctx.groundAt(arrival.x, arrival.y)) + 900,
          mission.kind === 'FIGHTER-SWEEP' ? 7600 : mission.kind === 'RECON' || mission.kind === 'ANTI-SHIP' ? 3200 : 1400,
        );
    const opts = { x: arrival.x, y: arrival.y, altitudeMslM: altM, headingRad: arrival.headingRad, speedMs: low ? LOW_ARRIVAL_MS : 225, fuelKg: nextFuelKg, stores: sim.stores };
    const thr = trimThrottle(ctx.spec, ctx.world, opts);
    const nextSim = startAirborne(ctx.spec, ctx.world, { ...opts, throttle: thr });
    ctx.setSim(nextSim);
    ctx.adoptControls({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, parkingBrake: false, assist: ctx.allowAssist });
    ctx.markAirborne();
    ctx.autopilot.reset();
    const wm = ctx.getWingman();
    if (wm) {
      wm.skipAlong(nextSim.state, eng, false);
    }
    eng.forgetMissilesAtFlight();
    eng.advancePackageForSkip(arrival, target);
    ctx.setDemoActive(false);
    tfr.setSwitch(false);
    tfr.reset();
    if (useTfr) {
      tfr.clearanceIdx = TFR_CLEARANCES_FT.indexOf(LOW_ARRIVAL_FT);
      tfr.setSwitch(true, true);
    }
    eng.syncPlayer(nextSim.state, nextSim.stores.rcsM2, nextSim.stores.rcsProfile);
    ctx.captureAndSnapPose();
    ctx.preloadWorldAt(arrival.x, arrival.y);
    const how = useTfr ? `Terrain following ON at ${LOW_ARRIVAL_FT} ft. ` : '';
    const bingoWarn = nextFuelKg < ctx.missionCapKg * 0.30 ? ' ⚠ LOW FUEL — CONSIDER NATO DIVERT (W)!' : '';
    flash(`SKIPPED ${Math.round(legM / 1852)} NM. ${how}Target ${Math.round(arrival.targetM / 1852)} NM ahead. Burned ${burnedKg} kg, ${Math.round(nextFuelKg)} kg left.${bingoWarn}`, performance.now(), 8500);
  });
}

/** Dispatch one bomber, avionics, WSO, or autopilot-skip key event. Returns true if handled. */
export function dispatchBomberCommand(ev: KeyEvent | string, now: number, ctx: BomberCommandContext): boolean {
  const { eng, tfr, realism, flash } = ctx;
  const st = eng.strike;
  const sim = ctx.getSim();

  switch (ev) {
    case 'tfrToggle':
      if (ctx.getDemoActive()) flash('The demo pilot has the controls', now);
      else flash(tfr.toggle(), now);
      return true;
    case 'tfrClearance': flash(tfr.cycleClearance(), now); return true;
    case 'tfrRide': flash(tfr.cycleRide(), now); return true;
    case 'bayDoors': flash(st.toggleBay().message, now); return true;
    case 'masterArm': flash(st.toggleMaster() ? 'MASTER ARM: ARMED' : 'MASTER ARM: SAFE', now); return true;
    case 'fuzeToggle':
      flash(`Fuze: ${st.toggleFuze() === 'delay' ? 'DELAY (0.15 s: good against bunkers and runways)' : 'INSTANT (best against soft targets)'}`, now);
      return true;
    case 'weaponAgNext':
    case 'weaponAgPrev':
      eng.selectAgNext(ev === 'weaponAgPrev' ? -1 : 1);
      eng.trigger = 'ground';
      flash(formatBomberSelectionWords(eng), now, 4000);
      return true;
    case 'rippleNext':
    case 'ripplePrev': {
      const n = st.cycleRipple(ev === 'ripplePrev' ? -1 : 1);
      flash(`Ripple: ${rippleWords(n)} ${n === 1 ? 'bomb' : 'bombs'} per press of Enter`, now);
      return true;
    }
    case 'rippleIntervalNext':
    case 'rippleIntervalPrev':
      flash(`Ripple interval ${st.cycleInterval(ev === 'rippleIntervalPrev' ? -1 : 1)} s`, now);
      return true;
    case 'triggerToggle':
      if (eng.trigger === 'ground') {
        eng.setMasterMode('aa');
        flash('MASTER MODE: A-A (Enter fires A/A missile, Backspace cycles)', now);
      } else {
        eng.setMasterMode('ag');
        flash(formatBomberSelectionWords(eng), now, 4000);
      }
      return true;
    case 'jettisonStores': flash(st.jettison(eng.strikePlayer()).message, now, 4000); return true;
    case 'jettisonTanks': flash('No drop tanks are carried (TSR-2 flies on internal fuel)', now); return true;
    case 'targetGroundNext':
    case 'targetGroundPrev':
    case 'targetGroundClosest': {
      if (realism.targeting === 'radar-only') {
        const detected = new Set<string>([
          ...eng.radar.contacts.filter((c) => c.kind !== 'air').map((c) => c.id),
          ...eng.rwr.threats.map((th) => th.id),
        ]);
        const pool = st.ground.filter((g) => !g.destroyed && !g.type.scoring && detected.has(g.uid));
        if (pool.length === 0) {
          flash('Radar-Only Targeting: no ground/sea contacts on radar or RWR (use SEA/GMTI mode or WSO)', now, 4000);
          return true;
        }
        let picked = pool[0]!;
        if (ev === 'targetGroundClosest') {
          picked = pool.reduce((a, b) => (length(sub(a.pos, sim.state.pos)) <= length(sub(b.pos, sim.state.pos)) ? a : b));
        } else {
          const idx = pool.findIndex((g) => g.uid === st.designatedUid);
          const step = ev === 'targetGroundPrev' ? -1 : 1;
          picked = pool[(idx + step + pool.length) % pool.length]!;
        }
        st.designatedUid = picked.uid;
        flash(`Sensor ground target: ${picked.type.name}, ${(Math.hypot(picked.pos.x - sim.state.pos.x, picked.pos.y - sim.state.pos.y) / 1000).toFixed(1)} km`, now);
        return true;
      }
      const t = st.designate(ev === 'targetGroundNext' ? 'next' : ev === 'targetGroundPrev' ? 'prev' : 'closest', sim.state.pos);
      flash(
        t
          ? `Ground target: ${t.type.name}, ${(Math.hypot(t.pos.x - sim.state.pos.x, t.pos.y - sim.state.pos.y) / 1000).toFixed(1)} km, bearing ${Math.round((Math.atan2(t.pos.x - sim.state.pos.x, t.pos.y - sim.state.pos.y) * 180 / Math.PI + 360) % 360)}°`
          : 'No ground targets left',
        now,
      );
      return true;
    }
    case 'radioMenu':
      ctx.toggleRadioMenu();
      return true;
    case 'theaterMap':
      ctx.toggleTheaterMap();
      return true;
    case 'ecmJammer':
      flash(eng.rwr.toggleEcm(eng.stores).message, now, 4000);
      return true;
    case 'radarOff':
      eng.radar.setMode('OFF');
      flash(`${eng.radar.profile.name} radar: OFF`, now);
      return true;
    case 'radarModeNext':
    case 'radarModePrev': {
      const m = eng.radar.cycleMode(ev === 'radarModePrev' ? -1 : 1);
      flash(`${eng.radar.profile.name} radar: ${m} (${eng.radar.rangeNm} NM)`, now);
      return true;
    }
    case 'radarRangeNext':
    case 'radarRangePrev': {
      const r = eng.radar.cycleRange(ev === 'radarRangePrev' ? -1 : 1);
      flash(`${eng.radar.profile.name} range: ${r} NM`, now);
      return true;
    }
    case 'radarTargetNext':
    case 'radarTargetPrev': {
      const c = eng.radar.selectNext(ev === 'radarTargetPrev' ? -1 : 1);
      flash(c ? `Radar contact: ${c.name} (${(c.rangeM / 1852).toFixed(1)} NM)` : 'No radar contacts', now);
      return true;
    }
    case 'radarLock': {
      const c = eng.radar.lockSelected();
      if (c && c.kind === 'air') eng.designatedId = c.id;
      else if (c) eng.strike.designatedUid = c.id;
      flash(c ? `${eng.radar.profile.name} LOCK: ${c.name} (${(c.rangeM / 1852).toFixed(1)} NM)` : 'No radar contact to lock', now);
      return true;
    }
    case 'radarDeselect':
      eng.radar.unlock();
      flash(`${eng.radar.profile.name} radar unlocked`, now);
      return true;
    case 'wsoToggleAutoLase':
      ctx.runWsoOrder('toggleAutoLase', now);
      return true;
    case 'wsoAcquireThreat':
      ctx.runWsoOrder('acquireThreat', now);
      return true;
    case 'masterModeNav':
      flash(eng.setMasterMode('nav'), now, 3000);
      return true;
    case 'masterModeAa':
      flash(eng.setMasterMode('aa'), now, 3000);
      return true;
    case 'masterModeAg':
      flash(eng.setMasterMode('ag'), now, 3000);
      return true;
    case 'masterModeCycle':
      flash(eng.cycleMasterMode(), now, 3000);
      return true;
    case 'extinguishFire': {
      const res = eng.extinguishPlayerFire();
      ctx.onExtinguishFire?.(res.ok);
      flash(res.message, now, 4200);
      return true;
    }
    case 'cueWso': {
      const res = eng.cueWsoNearBoresight();
      flash(res.message, now, 3800);
      return true;
    }
    case 'skipEncounter': {
      const activeMission = ctx.activeMission;
      if (!activeMission) {
        flash('Autopilot Skip (Shift+N) is used on Campaign sorties — press Shift+M for Theater Map', now, 4500);
        return true;
      }
      if (activeMission.kind === 'EVACUATION') {
        flash('EVACUATION: Take off and turn West — the sortie ends by itself once you are clear!', now, 5500);
        return true;
      }
      if (sim.state.crashed) return true;
      const distToTgt = Math.hypot(sim.state.pos.x - activeMission.targetX, sim.state.pos.y - activeMission.targetY);
      const anyKills = eng.strike.ground.some((g) => g.destroyed && (!g.bridge || Boolean(g.killedBy)));
      const sweepDone = activeMission.kind === 'FIGHTER-SWEEP'
        && sweepBandits(activeMission, { airTargets: eng.targets, playerPos: sim.state.pos, designatedAirId: eng.designatedId }).length === 0
        && eng.targets.some((t) => t.team === 'red' && Boolean(t.fighterAi) && (Boolean(t.calledDead) || t.down || Boolean(t.fall)));
      if (!ctx.getReconConfirmed() && !anyKills && !sweepDone && distToTgt > 65_000) {
        skipOutbound(activeMission, now, ctx);
      } else {
        // Honest unrefueled RTB skip to nearest friendly NATO airfield (prefers BIKF if fuel allows, else nearest NATO divert!)
        const rtbDistBikf = Math.hypot(sim.state.pos.x - (-22_000), sim.state.pos.y);
        const bikfBurn = calculateLegFuelBurnKg(ctx.spec, ctx.loadoutId, ctx.weapons, rtbDistBikf, false, ctx.customStores);
        let destAf: FriendlyAirfieldRef = ctx.homeAirfield;
        if (sim.state.fuelKg - bikfBurn < 450 && ctx.friendlyLandingFields.length > 1) {
          let bestDist = Infinity;
          for (const f of ctx.friendlyLandingFields) {
            const d = Math.hypot(sim.state.pos.x - f.x, sim.state.pos.y - f.y);
            if (d < bestDist) { bestDist = d; destAf = f; }
          }
        }
        const rtbX = destAf.x - 18_000;
        const rtbY = destAf.y;
        const legM = Math.hypot(sim.state.pos.x - rtbX, sim.state.pos.y - rtbY);
        const burnedKg = calculateLegFuelBurnKg(ctx.spec, ctx.loadoutId, ctx.weapons, legM, false, ctx.customStores);
        const nextFuelKg = Math.max(150, sim.state.fuelKg - burnedKg);
        const gRtb = Math.max(0, ctx.groundAt(rtbX, rtbY));
        const hdg = Math.atan2(destAf.x - rtbX, destAf.y - rtbY);
        const opts = { x: rtbX, y: rtbY, altitudeMslM: Math.max(gRtb + 900, 1100), headingRad: hdg, speedMs: 175, fuelKg: nextFuelKg, stores: sim.stores };
        const thr = trimThrottle(ctx.spec, ctx.world, opts);
        const nextSim = startAirborne(ctx.spec, ctx.world, { ...opts, throttle: thr });
        ctx.setSim(nextSim);
        ctx.adoptControls({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, parkingBrake: false, assist: ctx.allowAssist });
        ctx.markAirborne();
        ctx.autopilot.reset();
        const wm = ctx.getWingman();
        if (wm) {
          wm.skipAlong(nextSim.state, eng, true);
        }
        ctx.setDemoActive(false);
        tfr.setSwitch(false);
        tfr.reset();
        eng.syncPlayer(nextSim.state, nextSim.stores.rcsM2, nextSim.stores.rcsProfile);
        ctx.captureAndSnapPose();
        ctx.preloadWorldAt(rtbX, rtbY);
        const fuelNote = nextFuelKg <= 250 ? '⚠ FUMES — DEAD-STICK APPROACH!' : `${Math.round(nextFuelKg)} kg left`;
        flash(`UNREFUELED SKIP → ${destAf.id === 'BIKF' ? 'RTB' : 'DIVERT'} ${destAf.name} (${destAf.id}, 10 NM final, burned ${burnedKg} kg, ${fuelNote}). Land to complete sortie!`, now, 8500);
      }
      return true;
    }
    default:
      return false;
  }
}
