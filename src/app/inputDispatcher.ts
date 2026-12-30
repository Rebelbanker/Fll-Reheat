import type { KeyEvent, KeyboardControls } from '../input/keyboard';
import type { RealismSettings } from '../mission/realism';
import type { CameraRig } from '../render/cameras';
import type { CockpitPreset, CockpitView } from '../render/cockpit/cockpitView';
import { WINGMAN, type CruiseAutopilot, type Engagement, type Simulation } from '../sim';

// Extracted from src/main.ts: unified keyboard + HOTAS/gamepad event dispatcher.
// Keeps src/main.ts focused on composition while making every flight/camera/weapon command easy to read & unit-test.

const WARP_STEPS = [1, 2, 4, 8];

export interface InputDispatcherContext {
  eng: Engagement;
  keys: KeyboardControls;
  rig: CameraRig;
  cockpit: CockpitView | null;
  autopilot: CruiseAutopilot;
  realism: RealismSettings;
  cockpitLocked: boolean;
  allowAssist: boolean;
  maxFlap: number;
  showScreen: boolean;
  getSim: () => Simulation;
  inCockpit: () => boolean;
  enterCockpit: (preset: CockpitPreset, now: number) => void;
  clearWeaponCam: () => void;
  toggleWeaponCamera: (kind: 'weapon' | 'los', now: number) => void;
  getPadlock: () => boolean;
  setPadlock: (v: boolean) => void;
  nearestAirfieldTower: () => { name: string };
  listExternalAircraft: () => ReadonlyArray<{ label: string }>;
  listExternalGround: () => ReadonlyArray<{ label: string }>;
  resolveDesignatedSubject: () => { label: string } | null;
  getExtAircraftIndex: () => number;
  setExtAircraftIndex: (v: number) => void;
  getExtGroundIndex: () => number;
  setExtGroundIndex: (v: number) => void;
  setActionEnlarged: (v: boolean) => void;
  cycleNavLights: (now: number) => void;
  triggerEjection: (now: number) => void;
  cycleWaypoint: (dir: 1 | -1, now: number) => void;
  getPaused: () => boolean;
  setPaused: (v: boolean) => void;
  getHelpSavedPaused: () => boolean | null;
  setHelpSavedPaused: (v: boolean | null) => void;
  getWarp: () => number;
  setWarp: (v: number) => void;
  requestEndMission: (now: number) => void;
  toggleHelp: () => boolean;
  toggleSensorCheck: (now: number) => void;
  getHitsOn: () => boolean;
  setHitsOn: (v: boolean) => void;
  toggleHudFlir: (now: number) => void;
  toggleCockpitNvis: (now: number) => void;
  toggleKneeboard?: () => void;
  dispatchBomber: (ev: KeyEvent, now: number) => boolean;
  getDemoActive: () => boolean;
  getLastWaypointHeadingRad: () => number | undefined;
  getLastWaypointLabel: () => string | undefined;
  playGearClunk: () => void;
  flash: (text: string, now: number, durationMs?: number) => void;
}

/** Route one keyboard/gamepad KeyEvent across views, targeting, weapons, sensors, and aircraft systems. */
export function dispatchKeyEvent(ev: KeyEvent, now: number, ctx: InputDispatcherContext): void {
  const { eng, keys, rig, cockpit, realism, flash } = ctx;
  const sim = ctx.getSim();
  const onGround = sim.state.data.weightOnWheels;

  if (ev === 'viewCockpit') { ctx.clearWeaponCam(); ctx.setPadlock(false); ctx.enterCockpit('front', now); return; }
  if (ev === 'viewCockpitWide') { ctx.clearWeaponCam(); ctx.setPadlock(false); ctx.enterCockpit('wide', now); return; }
  if (ev === 'viewCockpitNarrow') { ctx.clearWeaponCam(); ctx.setPadlock(false); ctx.enterCockpit('narrow', now); return; }
  if (ev === 'viewCockpitTilted') { ctx.clearWeaponCam(); ctx.setPadlock(false); ctx.enterCockpit('tilted', now); return; }

  if (ev === 'padlock') {
    if (!ctx.inCockpit() && cockpit) ctx.enterCockpit('front', now);
    const next = !ctx.getPadlock();
    ctx.setPadlock(next);
    flash(next ? 'PADLOCK ON — tracking designated target' : 'PADLOCK OFF', now);
    return;
  }

  if (ev === 'cockpitArt') {
    if (ctx.cockpitLocked) {
      flash('Cockpit frame locked ON (Cockpit Only realism)', now);
    } else if (ctx.inCockpit() && cockpit) {
      cockpit.artVisible = !cockpit.artVisible;
      flash(cockpit.artVisible ? 'Cockpit shown' : 'HUD only', now);
    }
    return;
  }

  if (
    ev === 'viewChase' || ev === 'viewRear' || ev === 'viewOrbit' || ev === 'viewAircraftPrev'
    || ev === 'viewGroundNext' || ev === 'viewGroundPrev' || ev === 'viewTargetEnlarged'
    || ev === 'viewLosTarget' || ev === 'viewFlyby' || ev === 'viewTower'
  ) {
    if (ctx.cockpitLocked && cockpit) {
      flash('External views disabled (Cockpit Only realism)', now);
      return;
    }
    ctx.clearWeaponCam();
    if (ev === 'viewChase') { rig.setMode('chase'); flash('CHASE VIEW', now, 1600); return; }
    if (ev === 'viewRear') { rig.setMode('rear'); flash('EXTERNAL REAR VIEW', now, 1600); return; }
    if (ev === 'viewFlyby') { rig.setMode('flyby'); rig.replantFlyby(); flash('FLY-BY CAMERA', now, 1600); return; }
    if (ev === 'viewTower') { rig.setMode('tower'); flash(`TOWER VIEW · ${ctx.nearestAirfieldTower().name}`, now, 2000); return; }
    if (ev === 'viewOrbit') {
      const others = ctx.listExternalAircraft();
      if (rig.mode !== 'orbit' && rig.mode !== 'aircraft') {
        rig.setMode('orbit');
        flash('ORBIT VIEW (press 5 / F6 again to cycle aircraft)', now, 2000);
      } else if (others.length > 0) {
        if (rig.mode === 'orbit') {
          ctx.setExtAircraftIndex(0);
          rig.setMode('aircraft');
        } else {
          const nextIdx = ctx.getExtAircraftIndex() + 1;
          ctx.setExtAircraftIndex(nextIdx);
          if (nextIdx >= others.length) {
            rig.setMode('orbit');
            flash('ORBIT VIEW · OWN AIRCRAFT', now, 1800);
            return;
          }
        }
        flash(`AIRCRAFT VIEW · ${others[ctx.getExtAircraftIndex()]!.label}`, now, 2200);
      } else {
        rig.setMode('orbit');
      }
      return;
    }
    if (ev === 'viewAircraftPrev') {
      const others = ctx.listExternalAircraft();
      if (others.length === 0) {
        rig.setMode('orbit');
        flash('No other aircraft airborne — orbiting own jet', now, 1800);
      } else {
        const nextIdx = rig.mode === 'aircraft' ? (ctx.getExtAircraftIndex() - 1 + others.length) % others.length : others.length - 1;
        ctx.setExtAircraftIndex(nextIdx);
        rig.setMode('aircraft');
        flash(`AIRCRAFT VIEW · ${others[nextIdx]!.label}`, now, 2200);
      }
      return;
    }
    if (ev === 'viewGroundNext' || ev === 'viewGroundPrev') {
      const list = ctx.listExternalGround();
      if (list.length === 0) {
        flash('No naval ships or ground targets in theater', now, 2000);
      } else {
        let nextIdx = ctx.getExtGroundIndex();
        if (rig.mode === 'ground') {
          nextIdx = (nextIdx + (ev === 'viewGroundPrev' ? -1 : 1) + list.length) % list.length;
        } else {
          nextIdx = ev === 'viewGroundPrev' ? list.length - 1 : 0;
          rig.setMode('ground');
        }
        ctx.setExtGroundIndex(nextIdx);
        flash(`SURFACE VIEW · ${list[nextIdx]!.label}`, now, 2200);
      }
      return;
    }
    if (ev === 'viewTargetEnlarged' || ev === 'viewLosTarget') {
      const tgt = ctx.resolveDesignatedSubject();
      if (!tgt) {
        flash('No target available for Action / Target camera', now, 2000);
      } else {
        const enlarged = ev === 'viewTargetEnlarged';
        ctx.setActionEnlarged(enlarged);
        rig.setMode('action');
        flash(enlarged ? `TARGET ZOOM · ${tgt.label}` : `LINE-OF-SIGHT · ${tgt.label}`, now, 2200);
      }
      return;
    }
    return;
  }

  if (ev === 'navLights') { ctx.cycleNavLights(now); return; }
  if (ev === 'eject') { ctx.triggerEjection(now); return; }
  if (ev === 'waypointNext' || ev === 'waypointPrev') { ctx.cycleWaypoint(ev === 'waypointPrev' ? -1 : 1, now); return; }

  if (ev === 'pause') {
    ctx.setPaused(!ctx.getPaused());
    ctx.setHelpSavedPaused(null);
    return;
  }
  if (ev === 'timeCompression') {
    const nextW = WARP_STEPS.find((w) => w > ctx.getWarp() + 1e-6) ?? 1;
    ctx.setWarp(nextW);
    flash(`Time compression x${nextW}`, now);
    return;
  }
  if (ev === 'timeNormal') {
    ctx.setWarp(1);
    flash('Time compression x1', now);
    return;
  }
  if (ev === 'endMission') {
    if (!ctx.showScreen) flash('The quick-start screen is switched off (menu=0 in the address)', now, 3500);
    else ctx.requestEndMission(now);
    return;
  }
  if (ev === 'help') {
    const helpOpen = ctx.toggleHelp();
    if (helpOpen) {
      ctx.setHelpSavedPaused(ctx.getPaused());
      ctx.setPaused(true);
    } else if (ctx.getHelpSavedPaused() !== null) {
      ctx.setPaused(ctx.getHelpSavedPaused()!);
      ctx.setHelpSavedPaused(null);
    }
    return;
  }
  if (ev === 'weaponAaNext' || ev === 'weaponAaPrev') {
    eng.trigger = 'air';
    const id = eng.selectNext();
    const w = eng.airToAir().find((x) => x.id === id);
    flash(w ? `${w.name} selected (${w.count} left)${eng.designatedId ? '' : eng.targets.length ? ' · T picks a target' : ''}` : eng.airToAir().length ? 'Missiles off' : 'No air-to-air missiles on board', now);
    return;
  }
  if (ev === 'fireWeapon') {
    const r = eng.fireCurrent();
    flash(r.message, now, r.ok ? 3000 : 4000);
    return;
  }
  if (ev === 'dropFlare' || ev === 'dropChaff') {
    const r = eng.drop(ev === 'dropFlare' ? 'flare' : 'chaff');
    if (!r.ok) flash(r.message, now);
    return;
  }
  if (ev === 'targetAirNext' || ev === 'targetAirPrev' || ev === 'targetAirClosest') {
    if (realism.targeting === 'radar-only') {
      const airIds = eng.radar.contacts.filter((c) => c.kind === 'air').map((c) => c.id);
      // Your own wingman is on your wing, not a target to be stepped through.
      const pool = eng.targets.filter((t) => !t.down && t.id !== WINGMAN && airIds.includes(t.id));
      if (pool.length === 0) {
        flash(`Radar-Only Targeting: no air contacts on ${eng.radar.profile.name} radar (PageUp for A/A mode)`, now, 4000);
      } else {
        const picked = ev === 'targetAirClosest'
          ? pool.reduce((a, b) => (eng.b.range('me', a.id) <= eng.b.range('me', b.id) ? a : b))
          : pool[(pool.findIndex((x) => x.id === eng.designatedId) + (ev === 'targetAirPrev' ? -1 : 1) + pool.length) % pool.length]!;
        eng.designatedId = picked.id;
        flash(`Radar target: ${picked.data.name}, ${(eng.b.range('me', picked.id) / 1000).toFixed(0)} km`, now);
      }
    } else {
      const t = eng.designateNext(ev === 'targetAirClosest');
      flash(t ? `Target: ${t.data.name}, ${(eng.b.range('me', t.id) / 1000).toFixed(0)} km` : 'No targets', now);
    }
    return;
  }
  if (ev === 'viewWeapon' || ev === 'viewLosWeapon') {
    ctx.toggleWeaponCamera(ev === 'viewWeapon' ? 'weapon' : 'los', now);
    return;
  }
  if (ev === 'sensorCheck') {
    ctx.toggleSensorCheck(now);
    return;
  }
  if (ev === 'hitsToggle') {
    if (realism.hud === 'instruments-only') {
      flash('Highway in the sky disabled (Instruments Only realism)', now);
    } else {
      const next = !ctx.getHitsOn();
      ctx.setHitsOn(next);
      flash(next ? 'Highway in the sky: ON (head-up display, lined up on a runway)' : 'Highway in the sky: OFF', now);
    }
    return;
  }
  if (ev === 'hudFlirToggle') {
    ctx.toggleHudFlir(now);
    return;
  }
  if (ev === 'cockpitNvisToggle') {
    ctx.toggleCockpitNvis(now);
    return;
  }
  if (ev === 'kneeboardToggle') {
    ctx.toggleKneeboard?.();
    return;
  }
  if (ctx.dispatchBomber(ev, now)) return;

  if (!ctx.getDemoActive()) {
    if (ev === 'gearToggle' && (!onGround || !keys.gearDown)) {
      keys.gearDown = !keys.gearDown;
      ctx.playGearClunk();
    } else if (ev === 'parkingBrake') {
      keys.parkingBrake = !keys.parkingBrake;
    } else if (ev === 'flapsRetract') {
      if (keys.flapSetting > 0) ctx.playGearClunk();
      keys.flapSetting = Math.max(0, keys.flapSetting - 1);
    } else if (ev === 'flapsExtend') {
      if (keys.flapSetting < ctx.maxFlap) ctx.playGearClunk();
      keys.flapSetting = Math.min(ctx.maxFlap, keys.flapSetting + 1);
    } else if (ev === 'speedBrake') {
      keys.speedBrake = !keys.speedBrake;
      flash(keys.speedBrake ? 'AIRBRAKES EXTENDED' : 'AIRBRAKES RETRACTED', now);
    } else if (ev === 'autopilot') {
      flash(ctx.autopilot.toggleCruise(sim.state, ctx.getLastWaypointHeadingRad(), ctx.getLastWaypointLabel()), now, 3500);
    } else if (ev === 'wingLeveler') {
      flash(ctx.autopilot.toggleWingLeveler(sim.state), now, 3000);
    } else if (ev === 'stabilityAssist') {
      if (!ctx.allowAssist) flash('Stability Assist locked OFF (Raw Airframe realism)', now);
      else keys.assist = !keys.assist;
    }
  }
}
