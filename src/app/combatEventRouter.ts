import { PLAYER, length, sub, type CombatEvent, type Engagement, type RadioChatterDirector, type SimState } from '../sim';
import type { SortieLog } from '../mission/debrief';
import type { TacviewFlash } from '../mission/tacviewTape';

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const compass8 = (deg: number): string => COMPASS_8[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;

// Typed CombatEvent router extracted from src/main.ts.
// Routes every simulation CombatEvent cleanly to audio, HUD flashes, crew/WSO radio comms, sortie logs, and crash triggers.

export interface CombatEventRouterContext {
  nowMs: number;
  simState: SimState;
  eng: Engagement;
  wsoCallsign: string;
  groundOrSea: (eastM: number, northM: number) => number;
  sound: {
    clunk(): void;
    boom(distM: number): void;
    launch(): void;
    pop(): void;
    cannon(distM: number, durS: number): void;
    thump(strength: number): void;
  };
  hud: {
    flash(text: string, nowMs: number, durationMs?: number): void;
  };
  crewComms: {
    emit(msg: { callsign: string; text: string; spoken: string; priority: 'normal' | 'urgent' }, nowMs: number): void;
  };
  radioChatter: Pick<RadioChatterDirector, 'notifyNatoSamLaunch' | 'notifyNatoSamHit'>;
  sortieLog: SortieLog;
  onTacviewFlash?: (flash: TacviewFlash) => void;
  addCockpitImpulse: (strength: number) => void;
  onPlayerAirKill: () => void;
  onPlayerMidAirBreakup: (reason: string) => void;
  getGunWarned: () => boolean;
  setGunWarned: () => void;
}

/** Summarize a missile proximity/direct burst event into a single readable HUD/log sentence. */
export function formatBurstWords(e: Extract<CombatEvent, { kind: 'burst' }>): string {
  const name = e.targetName ?? 'the target';
  const where = e.direct ? `Direct hit on the ${name}` : `Hit: burst ${Math.max(1, Math.round(e.missM))} m from the ${name}`;
  const gone = e.hits.filter((h) => h.destroyedNow).map((h) => `${h.name} destroyed${h.fireNow ? ' (fire)' : ''}`);
  const hurt = e.hits.filter((h) => !h.destroyedNow && h.points > 20).slice(0, 2).map((h) => `${h.name} damaged`);
  const what = [...gone, ...hurt].slice(0, 4).join(', ');
  return `${where}${what ? ': ' + what : ''}${e.killed ? `. ${name} going down (${e.cause})` : ''}`;
}

/** Route a single CombatEvent to audio, HUD, WSO/radio comms, sortie telemetry, and crash triggers. */
export function routeCombatEvent(e: CombatEvent, ctx: CombatEventRouterContext): void {
  const { nowMs: now, simState, eng, sound, hud, crewComms, radioChatter, sortieLog } = ctx;
  const distTo = (p: { x: number; y: number; z: number }) => length(sub(p, simState.pos));

  switch (e.kind) {
    case 'bombRelease':
      sound.clunk();
      ctx.addCockpitImpulse(0.35);
      sortieLog.recordBombReleased(simState.time, e.weapon, 1);
      return;

    case 'bombBurst': {
      sound.boom(distTo(e.pos));
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: 'explosion', label: e.hits.length > 0 ? 'HIT' : undefined });
      const parts: string[] = [];
      if (e.score) {
        parts.push(e.score.distM < 4 ? `Direct on the ${e.score.targetName}` : `${Math.round(e.score.distM)} m ${compass8(e.score.bearingDeg)} of the ${e.score.targetName}`);
      }
      for (const h of e.hits) if (!h.destroyedNow && h.damage > 0.2) parts.push(`${h.name} damaged`);
      if (e.hits.length > 0) sortieLog.recordWeaponHit(simState.time, parts.join(' · ') || 'Ordnance impact on target');
      hud.flash(parts.length ? parts.join(' · ') : `Bomb burst${e.buried ? ' (delay fuze)' : ''}: nothing hit`, now, 5000);
      return;
    }

    case 'bombDud':
      hud.flash(`Dud: ${e.why}`, now, 5000);
      return;

    case 'groundKill': {
      const gt = eng.strike.ground.find((g) => g.uid === e.uid);
      const domain = gt?.type.kind === 'ship' ? 'naval' : 'ground';
      sortieLog.recordPlayerKill(simState.time, domain, e.name, 'Ordnance hit');
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: 'kill', label: `KILL ${e.name.slice(0, 14)}` });
      hud.flash(`${e.name} destroyed${e.burns ? ' and burning' : ''}`, now, 5000);
      return;
    }

    case 'selfHit':
      if (e.destroyed) {
        ctx.onPlayerMidAirBreakup('Blown up by your own bomb');
        sortieLog.recordCrash(simState.time, 'Destroyed by own bomb blast');
        hud.flash(`Your own bomb went off ${Math.round(e.distM)} m from the jet and broke it up. Drop from higher, or use the retarded bombs from low level.`, now, 8000);
      } else {
        sortieLog.recordDamage(simState.time, `Own bomb blast fragments (${Math.round(e.distM)} m)`);
        hud.flash(`Fragments from your own bomb hit the jet (${Math.round(e.distM)} m away)`, now, 5000);
      }
      return;

    case 'launch':
      sound.launch();
      ctx.addCockpitImpulse(0.45);
      sortieLog.recordMissileFired(simState.time, e.weapon);
      return;

    case 'enemyMissileLaunch': {
      // Never alert the player or speak WSO warnings for distant AI-vs-AI shots aimed at someone else!
      if (e.targetId && e.targetId !== PLAYER) return;
      const distM = distTo(e.pos);
      const isSarh = /R-24R|R-27R|R-33|Apex|Alamo|Amos/i.test(e.weapon);
      // 1986 TSR-2 / F-4J has RWR for SARH illumination, but NO MAWS for distant IR launches beyond visual plume range (~12 km)
      if (!isSarh && distM > 12_000) return;
      if (distM < 8_000) sound.launch();
      const fox = isSarh ? 'FOX ONE' : 'FOX TWO';
      const counter = isSarh ? 'NOTCH, CHAFF (C) & ECM!' : 'CUT REHEAT, BREAK & POP FLARES (X)!';
      const rngNm = Math.max(1, Math.round(distM / 1852));
      sortieLog.recordSamThreat(simState.time, `${fox}! ${e.shooterName} (${rngNm} NM) fired ${e.weapon}`);
      hud.flash(`MISSILE LAUNCH! ${e.shooterName} (${rngNm} NM) fired ${e.weapon} — ${counter}`, now, 6500);
      eng.wso.markMissileWarned(e.missileId);
      crewComms.emit({
        callsign: ctx.wsoCallsign,
        text: `MISSILE LAUNCH! ${e.shooterName} ${fox} (${e.weapon}, ${rngNm} NM) — ${counter}`,
        spoken: isSarh ? `Missile launch! Hostile fox one, ${rngNm} miles! Notch and chaff!` : `Missile launch! Hostile fox two, ${rngNm} miles! Break and pop flares!`,
        priority: 'urgent',
      }, now);
      return;
    }

    case 'escortCallout': {
      const cs = e.shooterName.split(' (')[0] ?? 'LIGHTNING';
      hud.flash(`${cs}: ${e.text}`, now, 4500);
      crewComms.emit({ callsign: cs, text: e.text, spoken: `${cs}, ${e.text}`, priority: 'normal' }, now);
      return;
    }

    case 'dispense':
      if (e.ownerId === PLAYER) sound.pop();
      return;

    case 'crewSaw':
      hud.flash(`The ${e.targetName}'s crew has seen your missile: flares and chaff`, now, 4500);
      return;

    case 'burst': {
      const distM = distTo(e.pos);
      if (e.byPlayer !== false || e.targetId === PLAYER) {
        const words = formatBurstWords(e);
        hud.flash(words, now, 6000);
        if (e.byPlayer !== false && e.hits.length > 0 && !e.killed) sortieLog.recordWeaponHit(simState.time, words);
      }
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: e.killed ? 'kill' : 'explosion', label: e.killed ? `SPLASH ${e.targetName ?? ''}`.trim() : 'BURST' });
      if (distM < 12_000) sound.boom(distM);
      return;
    }

    case 'miss': {
      if (e.byPlayer === false) return;
      const fooled = e.fooledBy === 'flare' ? 'went for a flare, then ' : e.fooledBy === 'chaff' ? 'went for the chaff, then ' : e.fooledBy === 'sun' ? 'went for the sun, then ' : '';
      hud.flash(`Missed: the missile ${fooled}${e.reason}${Number.isFinite(e.closestM) ? ` (closest ${Math.round(e.closestM)} m)` : ''}`, now, 4500);
      if (e.reason !== 'hit the ground' && e.reason !== 'lost its target') sound.boom(distTo(e.pos));
      return;
    }

    case 'kill':
      if (e.targetId === PLAYER) {
        ctx.onPlayerMidAirBreakup(`Shot down: ${e.cause}`);
        sortieLog.recordCrash(simState.time, `Shot down (${e.cause})`);
        hud.flash(`You are hit: ${e.cause} — Press Shift+X to Eject!`, now, 8000);
        sound.boom(0);
      } else {
        const killedTgt = eng.targets.find((t) => t.id === e.targetId);
        if (killedTgt?.team === 'blue') {
          hud.flash(`NATO ESCORT LOST: ${e.targetName} shot down (${e.cause})`, now, 6500);
        } else if (e.byPlayer !== false) {
          ctx.onPlayerAirKill();
          sortieLog.recordPlayerKill(simState.time, 'air', e.targetName, e.cause);
          hud.flash(`${e.targetName} destroyed: ${e.cause}`, now, 6000);
        }
      }
      return;

    case 'samLaunch': {
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: 'sam', label: e.systemName });
      const aimedAtPlayer = !e.targetId || e.targetId === PLAYER;
      if (aimedAtPlayer) {
        const brg = Math.round(((e.relBearingDeg % 360) + 360) % 360);
        sortieLog.recordSamThreat(simState.time, `SAM launch: ${e.systemName} (brg ${String(brg).padStart(3, '0')}°)`);
        hud.flash(`SAM LAUNCH! ${e.systemName} bearing ${String(brg).padStart(3, '0')}° — drop low, chaff (C) & ECM (Z)!`, now, 6500);
        sound.launch();
      } else if (distTo(e.pos) < 45_000) {
        const victimName = eng.targets.find((t) => t.id === e.targetId)?.data.name ?? 'Allied flight';
        hud.flash(`${victimName} defending ${e.systemName} SAM launch!`, now, 4000);
      }
      return;
    }

    case 'samHit': {
      const hitPlayer = !e.targetId || e.targetId === PLAYER;
      if (hitPlayer) {
        sortieLog.recordDamage(simState.time, `SAM impact: ${e.systemName} (${Math.round(e.damage)} dmg)`);
        hud.flash(`SAM IMPACT! ${e.systemName} proximity burst (${Math.round(e.damage)} dmg)`, now, 6500);
        sound.boom(0);
        ctx.addCockpitImpulse(1.0);
      } else {
        const victimName = eng.targets.find((t) => t.id === e.targetId)?.data.name ?? 'Allied flight';
        if (distTo(e.pos) < 35_000) hud.flash(`${victimName} hit by ${e.systemName}!`, now, 4000);
        sound.boom(distTo(e.pos));
      }
      return;
    }

    case 'natoSamLaunch':
      radioChatter.notifyNatoSamLaunch(simState.time, e.systemName);
      return;

    case 'natoSamHit': {
      const victim = eng.targets.find((t) => t.id === e.targetId);
      radioChatter.notifyNatoSamHit(e.systemName, victim?.data.name ?? 'Bandit');
      return;
    }

    case 'samMiss':
      if (!e.targetId || e.targetId === PLAYER) {
        hud.flash(`SAM defeated: ${e.systemName} (${e.reason})`, now, 4500);
      }
      return;

    case 'gunBurst': {
      const distM = distTo(e.pos);
      if (distM < 6_000) sound.cannon(distM, e.durS);
      // Only warn the player when the shooter is actually firing at the player (never for distant AI-vs-AI dogfights!)
      const aimedAtPlayer = e.targetId === undefined || e.targetId === PLAYER;
      if (aimedAtPlayer && distM < 3_500 && !ctx.getGunWarned()) {
        ctx.setGunWarned();
        if (e.isTailGun !== false) {
          hud.flash(`The ${e.shooterName}'s tail gunner is firing at you: get out of its cone, behind the tail`, now, 6000);
        } else {
          hud.flash(`GUNS! ${e.shooterName} firing nose cannon at you — break hard!`, now, 5500);
        }
      }
      return;
    }

    case 'hit':
      if (e.targetId === PLAYER) {
        sortieLog.recordDamage(simState.time, `Airframe hit: ${e.partName}${e.destroyedNow ? ' destroyed' : ''}${e.fireNow ? ' (FIRE)' : ''}`);
        hud.flash(`Hit: ${e.partName}${e.destroyedNow ? ' destroyed' : ''}${e.fireNow ? ', FIRE' : ''}`, now, 4000);
        sound.thump(e.points / 60);
        ctx.addCockpitImpulse(Math.min(1.0, 0.35 + e.points / 70));
      }
      return;

    case 'crash':
      hud.flash(`The ${e.targetName} has hit the ${ctx.groundOrSea(e.pos.x, e.pos.y) > 0 ? 'ground' : 'sea'}`, now, 5000);
      sound.boom(distTo(e.pos));
      return;
  }
}
