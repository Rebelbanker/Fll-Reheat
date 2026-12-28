import { PLAYER, WINGMAN, footprintDistance, isCivilShip, length, sub, type CombatEvent, type Engagement, type RadioChatterDirector, type SimState } from '../sim';
import type { SortieLog } from '../mission/debrief';
import type { TacviewFlash } from '../mission/tacviewTape';

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const compass8 = (deg: number): string => COMPASS_8[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;

/** A burst this close to something already destroyed is reported as a hit on it (m). */
const WRECK_HIT_M = 15;

// Typed CombatEvent router extracted from src/main.ts.
// Routes every simulation CombatEvent cleanly to audio, HUD flashes, crew/WSO radio comms, sortie logs, and crash triggers.

export interface CombatEventRouterContext {
  nowMs: number;
  simState: SimState;
  eng: Engagement;
  wsoCallsign: string;
  wingmanCallsign?: string;
  groundOrSea: (eastM: number, northM: number) => number;
  sound: {
    clunk(): void;
    boom(distM: number, pan?: number): void;
    launch(): void;
    pop(): void;
    cannon(distM: number, durS: number, pan?: number): void;
    thump(strength: number): void;
  };
  panTo?: (pos: { x: number; y: number; z: number }) => number;
  hud: {
    flash(text: string, nowMs: number, durationMs?: number): void;
  };
  crewComms: {
    emit(msg: { callsign: string; text: string; spoken: string; priority: 'normal' | 'urgent' }, nowMs: number): void;
  };
  radioChatter: Pick<RadioChatterDirector, 'notifyNatoSamLaunch' | 'notifyNatoSamHit'>
    & Partial<Pick<RadioChatterDirector, 'notifyAiTakeoff' | 'notifyAiApproach' | 'notifyAiLanded'>>;
  sortieLog: SortieLog;
  onTacviewFlash?: (flash: TacviewFlash) => void;
  /** Somebody's missile battery gave itself away. */
  onSamLaunch?: (shooterUid: string, targetId: string | undefined) => void;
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

    case 'runwayState': {
      if (e.byId && e.byId !== WINGMAN) return;
      const words = e.holes === 0
        ? `${e.name}: only scarred. Bombs must fall steeply with a delay fuze to go through`
        : e.cut ? `${e.name} is cut: ${e.holes} hole${e.holes > 1 ? 's' : ''}, ${e.clearM} m clear, they need ${e.needM}` : `${e.name} still usable: ${e.clearM} m clear, they need ${e.needM}`;
      sortieLog.add(simState.time, 'HIT', words);
      hud.flash(words, now, 7000);
      return;
    }

    case 'bombBurst': {
      sound.boom(distTo(e.pos), ctx.panTo?.(e.pos));
      if (e.bomblet) return;
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: 'explosion', label: e.hits.length > 0 ? 'HIT' : undefined });
      // Somebody else's bomb or missile (the wingman's): he reports it himself, and it is not the player's hit.
      if (e.byId) return;
      const parts: string[] = [];
      if (e.score) {
        parts.push(e.score.distM < 4 ? `Direct on the ${e.score.targetName}` : `${Math.round(e.score.distM)} m ${compass8(e.score.bearingDeg)} of the ${e.score.targetName}`);
      }
      for (const h of e.hits) if (!h.destroyedNow && h.damage > 0.2) parts.push(`${h.name} damaged`);
      // What it destroyed was reported (and counted as a hit) by the 'groundKill' just before this event: say nothing over that message.
      const killed = e.hits.filter((h) => h.destroyedNow);
      if (killed.length > 0) {
        if (parts.length > 0) hud.flash([...killed.map((h) => `${h.name} destroyed`), ...parts].join(' · '), now, 5000);
        return;
      }
      if (e.hits.length > 0) {
        const words = parts.join(' · ') || `${e.hits[0]!.name} lightly damaged`;
        sortieLog.recordWeaponHit(simState.time, words);
        hud.flash(words, now, 5000);
        return;
      }
      // The next round of a salvo often arrives after the first has already sunk the ship.
      const wreck = parts.length > 0 ? undefined : eng.strike.ground.find((g) => g.destroyed && !g.type.scoring && footprintDistance(g, e.pos.x, e.pos.y) <= WRECK_HIT_M);
      if (wreck) parts.push(`${e.weapon} hit the ${wreck.type.name}, already ${wreck.type.kind === 'ship' ? 'sunk' : 'destroyed'}`);
      hud.flash(parts.length ? parts.join(' · ') : `${e.weapon} burst${e.buried ? ' (delay fuze)' : ''}: nothing hit`, now, 5000);
      return;
    }

    case 'bombDud':
      if (e.byId) return;
      hud.flash(`Dud: ${e.why}`, now, 5000);
      return;

    case 'groundKill': {
      const gt = eng.strike.ground.find((g) => g.uid === e.uid);
      if (gt && isCivilShip(gt)) {
        // No kill to anybody's name; the navigator says whose ship it was.
        if (!e.byId) sortieLog.add(simState.time, 'HIT', 'Civilian ship sunk');
        hud.flash('Civilian ship sunk', now, 6000);
        return;
      }
      const domain = gt?.type.kind === 'ship' ? 'naval' : 'ground';
      if (!e.byId) sortieLog.recordPlayerKill(simState.time, domain, e.name, 'Ordnance hit');
      else if (e.byId === WINGMAN) sortieLog.recordWingmanKill(simState.time, ctx.wingmanCallsign ?? 'Wingman', e.name, false);
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: 'kill', label: `KILL ${e.name.slice(0, 14)}` });
      if (!e.byId || e.byId === WINGMAN || distTo(e.pos) <= 25_000) {
        hud.flash(gt?.bridge ? `${e.name} is down` : gt?.runway ? `${e.name} is cut` : `${e.name} destroyed${e.burns ? ' and burning' : ''}`, now, 5000);
      }
      return;
    }

    case 'aiCasAttack': {
      const cs = e.attackerName.split(' (')[0] ?? e.attackerName;
      if (!e.physicalOrdnance) {
        ctx.onTacviewFlash?.({
          t: simState.time,
          x: e.impactPos.x,
          y: e.impactPos.y,
          kind: e.destroyedNow ? 'kill' : 'explosion',
          label: e.team === 'blue' ? `CAS ${cs}` : `RED CAS ${cs}`,
        });
      }
      if (distTo(e.impactPos) <= 25_000) {
        if (!e.physicalOrdnance) sound.boom(distTo(e.impactPos), ctx.panTo?.(e.impactPos));
        if (e.team === 'blue') {
          const msg = e.physicalOrdnance
            ? `Bombs away (${e.weaponLabel}) on ${e.targetName}!`
            : `Rolling in hot (${e.weaponLabel}) on ${e.targetName}${e.destroyedNow ? ' — shack!' : '!'}`;
          crewComms.emit({ callsign: cs, text: msg, spoken: `${cs}, ${msg}`, priority: 'normal' }, now);
        } else {
          const msg = `Bandit CAS (${cs}) striking ${e.targetName}!`;
          crewComms.emit({ callsign: 'MAGIC 01', text: msg, spoken: `Magic zero one, ${msg}`, priority: 'normal' }, now);
        }
      }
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
      // For the debrief only. Nothing is said in the air until the crew would know of it ('crewWarned').
      if (e.targetId && e.targetId !== PLAYER) return;
      const rngNm = Math.max(1, Math.round(distTo(e.pos) / 1852));
      sortieLog.recordSamThreat(simState.time, `${e.shooterName} (${rngNm} NM) fired ${e.weapon}`);
      return;
    }

    case 'crewWarned': {
      const distM = distTo(e.pos);
      const rngNm = Math.max(1, Math.round(distM / 1852));
      sound.launch();
      if (e.source === 'sam') {
        const counter = e.guidance === 'ir' ? 'break and flares (X)!' : 'drop low, chaff (C) & ECM (Z)!';
        hud.flash(`SAM! ${e.weapon}, ${rngNm} NM — ${counter}`, now, 6500);
        return;
      }
      const isSarh = e.guidance === 'radar';
      const fox = isSarh ? 'FOX ONE' : 'FOX TWO';
      const counter = isSarh ? 'NOTCH, CHAFF (C) & ECM!' : 'CUT REHEAT, BREAK & POP FLARES (X)!';
      hud.flash(`MISSILE! ${fox}${e.shooterName ? ` from ${e.shooterName}` : ''} (${e.weapon}, ${rngNm} NM) — ${counter}`, now, 6500);
      return;
    }

    case 'escortCallout': {
      const cs = e.shooterName.split(' (')[0] ?? 'LIGHTNING';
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
      if (distM < 12_000) sound.boom(distM, ctx.panTo?.(e.pos));
      return;
    }

    case 'miss': {
      if (e.byPlayer === false) return;
      const fooled = e.fooledBy === 'flare' ? 'went for a flare, then ' : e.fooledBy === 'chaff' ? 'went for the chaff, then ' : e.fooledBy === 'sun' ? 'went for the sun, then ' : '';
      hud.flash(`Missed: the missile ${fooled}${e.reason}${Number.isFinite(e.closestM) ? ` (closest ${Math.round(e.closestM)} m)` : ''}`, now, 4500);
      if (e.reason !== 'hit the ground' && e.reason !== 'lost its target') sound.boom(distTo(e.pos), ctx.panTo?.(e.pos));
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
        if (e.targetId === WINGMAN) {
          const who = ctx.wingmanCallsign ?? 'Your wingman';
          sortieLog.add(simState.time, 'WINGMAN', `${who} lost (${e.cause})`);
          hud.flash(`${who} IS DOWN: ${e.cause}`, now, 7000);
        } else if (killedTgt?.team === 'blue') {
          hud.flash(`NATO ESCORT LOST: ${e.targetName} shot down (${e.cause})`, now, 6500);
        } else if (e.byPlayer !== false) {
          ctx.onPlayerAirKill();
          sortieLog.recordPlayerKill(simState.time, 'air', e.targetName, e.cause);
          hud.flash(`${e.targetName} destroyed: ${e.cause}`, now, 6000);
        } else if (e.byId === WINGMAN) {
          sortieLog.recordWingmanKill(simState.time, ctx.wingmanCallsign ?? 'Wingman', e.targetName, true);
        }
      }
      return;

    case 'samLaunch': {
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: 'sam', label: e.systemName });
      ctx.onSamLaunch?.(e.shooterUid, e.targetId);
      const aimedAtPlayer = !e.targetId || e.targetId === PLAYER;
      if (aimedAtPlayer) {
        const brg = Math.round(((e.relBearingDeg % 360) + 360) % 360);
        sortieLog.recordSamThreat(simState.time, `SAM launch: ${e.systemName} (brg ${String(brg).padStart(3, '0')}°)`);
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
        sound.boom(distTo(e.pos), ctx.panTo?.(e.pos));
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
      if (distM < 6_000) sound.cannon(distM, e.durS, ctx.panTo?.(e.pos));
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

    case 'crippled':
      if (e.targetId === PLAYER) {
        sortieLog.recordDamage(simState.time, `Mortally damaged: ${e.cause}`);
        hud.flash(`MORTALLY DAMAGED: ${e.cause}. She will not last. Shift+X to eject.`, now, 10000);
      } else if (e.byPlayer) {
        hud.flash(`${e.targetName.split(' (')[0]} is badly hit and going home`, now, 5000);
      }
      return;

    case 'qraScramble': {
      const text = e.team === 'blue'
        ? `${e.callsign} (${e.count}x ${e.aircraftId.toUpperCase()}) scrambling off ${e.airfieldId}!`
        : `MAGIC 01: Bandit scramble — ${e.count}x ${e.aircraftId.toUpperCase()} (${e.callsign}) lifting off ${e.airfieldId}!`;
      crewComms.emit({ callsign: 'MAGIC 01', text, spoken: text, priority: 'urgent' }, now);
      sortieLog.add(simState.time, e.team === 'red' ? 'THREAT' : 'NAV', text);
      return;
    }

    case 'aiTakeoff': {
      const actor = eng.targets.find((t) => t.id === e.targetId);
      const distToPlayerM = actor ? distTo(actor.entity.pos) : undefined;
      radioChatter.notifyAiTakeoff?.(simState.time, {
        name: e.name,
        team: e.team,
        airfieldId: e.airfieldId,
        airfieldName: e.airfieldName,
        runwayId: e.runwayId,
        isQra: e.isQra,
        distToPlayerM,
      });
      if (e.team === 'blue' || (distToPlayerM !== undefined && distToPlayerM < 30_000)) {
        sortieLog.add(simState.time, 'NAV', `${e.name} cleared takeoff Runway ${e.runwayId} at ${e.airfieldId}`);
      }
      return;
    }

    case 'aiApproach': {
      const actor = eng.targets.find((t) => t.id === e.targetId);
      const distToPlayerM = actor ? distTo(actor.entity.pos) : undefined;
      radioChatter.notifyAiApproach?.(simState.time, {
        name: e.name,
        team: e.team,
        airfieldId: e.airfieldId,
        airfieldName: e.airfieldName,
        runwayId: e.runwayId,
        phase: e.phase,
        distToPlayerM,
      });
      return;
    }

    case 'aiLanded': {
      const actor = eng.targets.find((t) => t.id === e.targetId);
      const distToPlayerM = actor ? distTo(actor.entity.pos) : undefined;
      if (radioChatter.notifyAiLanded) {
        radioChatter.notifyAiLanded(simState.time, {
          name: e.name,
          team: e.team,
          airfieldId: e.airfieldId,
          distToPlayerM,
        });
      } else if (e.team === 'blue') {
        const msg = `${e.name}, clear of the active at ${e.airfieldId}, safe on deck.`;
        crewComms.emit({ callsign: `${e.airfieldId} TWR`, text: msg, spoken: msg, priority: 'normal' }, now);
      }
      if (e.team === 'blue') {
        sortieLog.add(simState.time, 'LANDING', `${e.name} recovered safely at ${e.airfieldId}`);
      }
      return;
    }

    case 'crash':
      hud.flash(`The ${e.targetName} has hit the ${ctx.groundOrSea(e.pos.x, e.pos.y) > 0 ? 'ground' : 'sea'}`, now, 5000);
      sound.boom(distTo(e.pos), ctx.panTo?.(e.pos));
      return;
  }
}
