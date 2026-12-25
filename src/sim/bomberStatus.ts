import type { Engagement, MasterMode } from './combat/engagement';
import { rippleWords, type TossCue } from './combat/strike';
import type { TerrainFollower, TfrMode, TfrRide } from './tfr';
import { dot, length, sub, type Vec3 } from './vec';

// A plain snapshot of the bomber's switches and sights, built once a frame for everything that shows them (the head-up display, the
// overlay on the outside views, the displays and the console in the cockpit), so they all say the same thing.

export interface StoreSummaryEntry {
  id: string;
  shortTag: string;
  count: number;
  inBay: number;
  selected: boolean;
  kind: 'agm' | 'bomb' | 'aam' | 'pod';
}

export interface MerPylonSummary {
  pylonId: string;
  label: string;
  weaponTag: string;
  count: number;
  maxCount: number;
}

export interface AaHudTarget {
  name: string;
  pos: Vec3;
  rangeM: number;
  closingMs: number;
  locked: boolean;
  inRange: boolean;
  weaponName: string | null;
  weaponCount: number;
}

export interface BomberStatus {
  tfr: { switchOn: boolean; mode: TfrMode; reason: string; clearanceFt: number; clearanceIdx: number; ride: TfrRide; gammaCmdDeg: number };
  /** Unified 3-way TSR.2 GR.4 Master Mode (NAV / A-A / A-G). */
  masterMode: MasterMode;
  /** Master arm armed (true) or safe. */
  armed: boolean;
  /** Which kind of weapon Enter fires. */
  trigger: 'air' | 'ground';
  /** Remaining cockpit Halon fire extinguisher bottles (0..2). */
  extinguisherCharges: number;
  /** True when any engine or fuel part on the player aircraft is actively burning. */
  anyFire: boolean;
  /** Selected air-to-air target + missile lock cue for A-A HUD & Left CRT. */
  aaTarget: AaHudTarget | null;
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
  /** Toss bombing: switched on, and the steering for it once there is a bomb, a target and speed. */
  tossOn: boolean;
  toss: TossCue | null;
  bombsTotal: number;
  /** Grouped live ordnance & pod inventory for the Right CRT Stores Strip. */
  storesSummary: StoreSummaryEntry[];
  /** Per-pylon MER/TER rack counts (e.g. L-OUT 6 | L-IN 6 | R-IN 6 | R-OUT 6) when multi-racks are carried. */
  merPylons: MerPylonSummary[];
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

function shortStoreTag(id: string, name: string): string {
  if (id === 'agm-65d') return 'MAV-D';
  if (id === 'sea-eagle') return 'SEA EAG';
  if (id === 'alarm') return 'ALARM';
  if (id === 'paveway-ii-1000') return 'GBU-16';
  if (id === 'bl755') return 'BL755';
  if (id === 'jp233') return 'JP233';
  if (id === 'mc-1000') return '1000LB';
  if (id === 'mc-1000-ret') return '1000R';
  if (id === 'aim-9l') return 'AIM-9L';
  if (id === 'skyflash') return 'SKYFL';
  if (id === 'red-top') return 'REDTOP';
  if (id === 'tiald') return 'TIALD';
  if (id === 'sky-shadow') return 'ECM';
  if (id === 'pave-spike') return 'SPIKE';
  return name.slice(0, 7).toUpperCase();
}

function pylonShortLabel(pylonId: string): string {
  if (pylonId === 'pylon-lo') return 'L-OUT';
  if (pylonId === 'pylon-li') return 'L-IN';
  if (pylonId === 'pylon-ri') return 'R-IN';
  if (pylonId === 'pylon-ro') return 'R-OUT';
  return pylonId.slice(0, 6).toUpperCase();
}

export function bomberStatus(tfr: TerrainFollower, eng: Engagement | null): BomberStatus {
  const base = {
    tfr: { switchOn: tfr.switchOn, mode: tfr.mode, reason: tfr.reason, clearanceFt: tfr.clearanceFt, clearanceIdx: tfr.clearanceIdx, ride: tfr.ride, gammaCmdDeg: (tfr.gammaCmd * 180) / Math.PI },
  };
  if (!eng) {
    return {
      ...base, masterMode: 'nav', armed: true, trigger: 'air', extinguisherCharges: 2, anyFire: false,
      aaTarget: null, bomb: null, agMissile: null, tossOn: false, toss: null, bombsTotal: 0, storesSummary: [], merPylons: [],
      bayDoor: 0, bayCommand: 'closed', fuze: 'instant', ripple: 1, rippleWords: '1', rippleIntervalS: 0.2, queued: 0, pipper: null, target: null, inFlight: 0,
    };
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

  // Build air-to-air target snapshot for A-A HUD TD box & SHOOT cue
  const aaList = eng.airToAir();
  const selAa = eng.selected ? aaList.find((w) => w.id === eng.selected) ?? null : aaList[0] ?? null;
  const aaTgtObj = eng.designatedId
    ? eng.targets.find((t) => t.id === eng.designatedId && !t.down && !t.fall) ?? null
    : null;
  let aaTarget: AaHudTarget | null = null;
  if (aaTgtObj) {
    const to = sub(aaTgtObj.entity.pos, me);
    const rangeM = Math.max(1, length(to));
    const relV = sub(p.vel, aaTgtObj.entity.vel);
    const closingMs = dot(relV, to) / rangeM;
    const irLocked = Boolean(eng.rail && eng.rail.state.mode === 'tracking');
    const sttLocked = Boolean(eng.radar.mode === 'STT' && eng.radar.lockedId === aaTgtObj.id);
    const isSarh = selAa?.id === 'skyflash';
    const maxR = isSarh ? 38_000 : 12_500;
    const locked = isSarh ? sttLocked : (irLocked || sttLocked);
    aaTarget = {
      name: aaTgtObj.data.name,
      pos: { ...aaTgtObj.entity.pos },
      rangeM,
      closingMs,
      locked,
      inRange: rangeM <= maxR && rangeM >= 450,
      weaponName: selAa ? shortStoreTag(selAa.id, selAa.name) : null,
      weaponCount: selAa?.count ?? 0,
    };
  }

  // Group live stores + MER pylon breakdown for Right CRT Stores Strip
  const summaryMap = new Map<string, StoreSummaryEntry>();
  const merMap = new Map<string, MerPylonSummary>();
  for (const c of eng.stores) {
    const wid = c.weapon.id;
    const cls = c.weapon.class;
    const kind: StoreSummaryEntry['kind'] = cls === 'pod'
      ? 'pod'
      : cls === 'aam-ir' || cls === 'aam-sarh'
        ? 'aam'
        : cls === 'ashm' || cls === 'agm-arm' || cls === 'agm-tv'
          ? 'agm'
          : 'bomb';
    const selected = (eng.trigger === 'ground' && (wid === eng.selectedAgMissile || wid === st.selectedId))
      || (eng.trigger === 'air' && wid === eng.selected);
    const prev = summaryMap.get(wid);
    if (prev) {
      prev.count++;
      if (c.station.kind === 'bay') prev.inBay++;
      if (selected) prev.selected = true;
    } else {
      summaryMap.set(wid, {
        id: wid,
        shortTag: shortStoreTag(wid, c.weapon.name),
        count: 1,
        inBay: c.station.kind === 'bay' ? 1 : 0,
        selected,
        kind,
      });
    }
    if (c.rackGroupId && c.rackSize && c.rackSize > 1) {
      const mp = merMap.get(c.rackGroupId);
      if (mp) {
        mp.count++;
      } else {
        merMap.set(c.rackGroupId, {
          pylonId: c.rackGroupId,
          label: pylonShortLabel(c.rackGroupId),
          weaponTag: shortStoreTag(wid, c.weapon.name),
          count: 1,
          maxCount: c.rackSize,
        });
      }
    }
  }
  const kindRank: Record<StoreSummaryEntry['kind'], number> = { agm: 0, bomb: 1, aam: 2, pod: 3 };
  const storesSummary = [...summaryMap.values()].sort((a, b) => kindRank[a.kind] - kindRank[b.kind] || a.shortTag.localeCompare(b.shortTag));
  const pylonOrder = ['pylon-lo', 'pylon-li', 'pylon-ri', 'pylon-ro'];
  const merPylons = [...merMap.values()].sort((a, b) => pylonOrder.indexOf(a.pylonId) - pylonOrder.indexOf(b.pylonId));

  const anyFire = eng.playerDamage ? Object.values(eng.playerDamage.parts).some((pt) => pt.burning) : false;
  const extinguisherCharges = eng.playerDamage?.extinguisherCharges ?? 2;

  return {
    ...base,
    masterMode: eng.masterMode,
    armed: st.masterArm,
    trigger: eng.trigger,
    extinguisherCharges,
    anyFire,
    aaTarget,
    bomb,
    agMissile,
    tossOn: st.tossOn, toss: st.toss, bombsTotal: onBoard.reduce((n, b) => n + b.count, 0),
    storesSummary,
    merPylons,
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

