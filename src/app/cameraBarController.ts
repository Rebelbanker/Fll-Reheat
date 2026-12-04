import type { CameraRig, CameraSubject } from '../render/cameras';
import type { CameraBarAction } from '../ui/cameraBar';
import type { ExternalSubjectInfo } from './cameraSubjects';

// External camera-bar action controller extracted from src/main.ts.

export interface CameraBarControllerContext {
  nowMs: number;
  cockpitLocked: boolean;
  hasCockpit: boolean;
  rig: CameraRig;
  hud: { flash(msg: string, nowMs: number, durMs?: number): void };
  clearWeaponCam: () => void;
  clearPadlock: () => void;
  enterCockpit: (preset: 'front', nowMs: number) => void;
  toggleWeaponCamera: (look: 'weapon' | 'los', nowMs: number) => void;
  nearestAirfieldTower: () => { name: string };
  resolveDesignatedSubject: () => CameraSubject | null;
  listExternalAircraft: () => ExternalSubjectInfo[];
  listExternalGround: () => ExternalSubjectInfo[];
  setActionEnlarged: (v: boolean) => void;
  getExtAircraftIndex: () => number;
  setExtAircraftIndex: (v: number) => void;
  getExtGroundIndex: () => number;
  setExtGroundIndex: (v: number) => void;
}

/** Dispatch any CameraHudBar button click to the active CameraRig and HUD status flash. */
export function handleCameraBarAction(action: CameraBarAction, ctx: CameraBarControllerContext): void {
  const { nowMs: now, rig, hud } = ctx;
  if (ctx.cockpitLocked && ctx.hasCockpit && action !== 'cockpit') {
    hud.flash('External views disabled (Cockpit Only realism)', now);
    return;
  }
  if (action === 'cockpit') {
    ctx.clearWeaponCam();
    ctx.clearPadlock();
    ctx.enterCockpit('front', now);
    return;
  }
  if (action === 'weapon') {
    ctx.toggleWeaponCamera('weapon', now);
    return;
  }
  ctx.clearWeaponCam();
  if (action === 'chase') { rig.setMode('chase'); hud.flash('CHASE VIEW', now, 1600); }
  else if (action === 'rear') { rig.setMode('rear'); hud.flash('EXTERNAL REAR VIEW', now, 1600); }
  else if (action === 'orbit') { rig.setMode('orbit'); hud.flash('ORBIT VIEW (drag to look)', now, 1600); }
  else if (action === 'flyby') { rig.setMode('flyby'); rig.replantFlyby(); hud.flash('FLY-BY CAMERA', now, 1600); }
  else if (action === 'tower') { rig.setMode('tower'); hud.flash(`TOWER VIEW · ${ctx.nearestAirfieldTower().name}`, now, 2000); }
  else if (action === 'action' || action === 'enlarged') {
    const tgt = ctx.resolveDesignatedSubject();
    if (!tgt) { hud.flash('No target available for Action / Target camera', now); return; }
    ctx.setActionEnlarged(action === 'enlarged');
    rig.setMode('action');
    hud.flash(action === 'enlarged' ? `TARGET ZOOM · ${tgt.label}` : `LINE-OF-SIGHT · ${tgt.label}`, now, 2200);
  } else if (action === 'aircraftNext' || action === 'aircraftPrev') {
    const list = ctx.listExternalAircraft();
    if (list.length === 0) {
      rig.setMode('orbit');
      hud.flash('No other aircraft airborne — orbiting own jet', now, 2000);
      return;
    }
    const nextIdx = rig.mode === 'aircraft'
      ? (ctx.getExtAircraftIndex() + (action === 'aircraftPrev' ? -1 : 1) + list.length) % list.length
      : 0;
    ctx.setExtAircraftIndex(nextIdx);
    rig.setMode('aircraft');
    hud.flash(`AIRCRAFT VIEW · ${list[nextIdx]!.label}`, now, 2200);
  } else if (action === 'groundNext' || action === 'groundPrev') {
    const list = ctx.listExternalGround();
    if (list.length === 0) {
      hud.flash('No naval ships or ground targets in theater', now, 2000);
      return;
    }
    const nextIdx = rig.mode === 'ground'
      ? (ctx.getExtGroundIndex() + (action === 'groundPrev' ? -1 : 1) + list.length) % list.length
      : 0;
    ctx.setExtGroundIndex(nextIdx);
    rig.setMode('ground');
    hud.flash(`SURFACE VIEW · ${list[nextIdx]!.label}`, now, 2200);
  }
}
