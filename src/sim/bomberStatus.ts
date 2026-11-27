import type { Engagement } from './combat/engagement';
import { rippleWords } from './combat/strike';
import type { TerrainFollower, TfrMode, TfrRide } from './tfr';
import type { Vec3 } from './vec';

// A plain snapshot of the bomber's switches and sights, built once a frame for everything that shows them (the head-up display, the
// overlay on the outside views, the displays and the console in the cockpit), so they all say the same thing.

export interface BomberStatus {
  tfr: { switchOn: boolean; mode: TfrMode; reason: string; clearanceFt: number; clearanceIdx: number; ride: TfrRide; gammaCmdDeg: number };
  /** Master arm armed (true) or safe. */
  armed: boolean;
  /** Which kind of weapon Enter fires. */
  trigger: 'air' | 'ground';
  /** The bomb type picked (null: none), how many of it are left, and how many of those are in the bay. */
  bomb: { id: string; name: string; count: number; inBay: number } | null;
  /** The standoff A/G missile picked (Sea Eagle, ALARM, Maverick), if any, with live WSO lock state. */
  agMissile: {
    id: string;
    name: string;
    count: number;
    inBay: number;
    weaponClass: string;
    locked: boolean;
    targetUid: string | null;
    targetName: string | null;
    targetPos: Vec3 | null;
    rangeM: number;
    cueText: string;
  } | null;
  bombsTotal: number;
  /** 0 shut .. 1 fully open, and what the doors have been told to do. */
  bayDoor: number;
  bayCommand: 'closed' | 'open';
  fuze: 'instant' | 'delay';
  ripple: number;
  rippleWords: string;
  rippleIntervalS: number;
  /** Bombs waiting to leave in the present ripple. */
  queued: number;
  /** Where the picked bomb would land if released now. */
  pipper: { pos: Vec3; timeS: number } | null;
  /** The ground target picked with E. */
  target: { uid: string; name: string; pos: Vec3; rangeM: number; destroyed: boolean } | null;
  /** Bombs fallen but not yet burst. */
  inFlight: number;
}

export function bomberStatus(tfr: TerrainFollower, eng: Engagement | null): BomberStatus {
  const base = {
    tfr: { switchOn: tfr.switchOn, mode: tfr.mode, reason: tfr.reason, clearanceFt: tfr.clearanceFt, clearanceIdx: tfr.clearanceIdx, ride: tfr.ride, gammaCmdDeg: (tfr.gammaCmd * 180) / Math.PI },
  };
  if (!eng) {
    return { ...base, armed: true, trigger: 'air', bomb: null, agMissile: null, bombsTotal: 0, bayDoor: 0, bayCommand: 'closed', fuze: 'instant', ripple: 1, rippleWords: '1', rippleIntervalS: 0.2, queued: 0, pipper: null, target: null, inFlight: 0 };
  }
  const st = eng.strike;
  const onBoard = st.bombsOnBoard();
  const bomb = onBoard.find((b) => b.id === st.selectedId) ?? null;
  const agmEntry = eng.selectedAgMissile ? eng.agMissilesOnBoard().find((m) => m.id === eng.selectedAgMissile) ?? null : null;
  const lock = eng.wso.status.weaponLock;
  const p = eng.strikePlayer();
  const pip = bomb ? st.ccip(p) : null;
  const d = st.designated();
  const me = p.pos;
  const lockTgt = lock.targetUid ? st.ground.find((g) => g.uid === lock.targetUid && !g.destroyed) ?? null : null;
  const agmTgt = lockTgt ?? d;
  const agMissile = agmEntry
    ? {
        id: agmEntry.id,
        name: agmEntry.name,
        count: agmEntry.count,
        inBay: agmEntry.inBay,
        weaponClass: agmEntry.weapon.class,
        locked: lock.locked,
        targetUid: lock.targetUid ?? agmTgt?.uid ?? null,
        targetName: lock.targetName ?? agmTgt?.type.name ?? null,
        targetPos: agmTgt ? { ...agmTgt.pos } : null,
        rangeM: agmTgt ? Math.hypot(agmTgt.pos.x - me.x, agmTgt.pos.y - me.y, agmTgt.pos.z - me.z) : 0,
        cueText: lock.cueText,
      }
    : null;
  return {
    ...base,
    armed: st.masterArm,
    trigger: eng.trigger,
    bomb,
    agMissile,
    bombsTotal: onBoard.reduce((n, b) => n + b.count, 0),
    bayDoor: st.bayDoor,
    bayCommand: st.bayCommand,
    fuze: st.fuze,
    ripple: st.rippleCount,
    rippleWords: rippleWords(st.rippleCount),
    rippleIntervalS: st.rippleIntervalS,
    queued: st.queued + eng.pendingAgCount,
    pipper: pip ? { pos: pip.pos, timeS: pip.timeS } : null,
    target: d ? { uid: d.uid, name: d.type.name, pos: d.pos, rangeM: Math.hypot(d.pos.x - me.x, d.pos.y - me.y, d.pos.z - me.z), destroyed: d.destroyed } : null,
    inFlight: st.bombs.length,
  };
}

