import { PLAYER, WINGMAN, footprintDistance, isCivilShip, length, sub, type CombatEvent, type Engagement, type RadioChatterDirector, type SimState, type Vec3 } from '../sim';
import { sf2Keymap } from '../input/sf2Keymap';
import type { SortieLog } from '../mission/debrief';
import type { TacviewFlash } from '../mission/tacviewTape';

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const compass8 = (deg: number): string => COMPASS_8[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;

/** A burst this close to something already destroyed is reported as a hit on it (m). */
const WRECK_HIT_M = 15;

/** How strong the bangs are, kg of TNT: a 1,000 lb bomb, an air-to-air warhead, a SAM's, and a jet with its fuel going up. */
const BOMB_KG = 200;
const MISSILE_KG = 10;
const SAM_KG = 50;
const CRASH_KG = 120;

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
    /** Heard late and faint, or never, as the distance and the jet's speed have it. */
    explosion(pos: Vec3, kg: number): void;
    explosionHere(): void;
    motor(pos: Vec3, big: boolean): void;
    launch(): void;
    pop(): void;
    cannon(pos: Vec3, durS: number): void;
    thump(strength: number): void;
  };
  hud: {
    flash(text: string, nowMs: number, durationMs?: number): void;
  };
  crewComms: {
    emit(msg: { callsign: string; text: string; spoken: string; priority: 'normal' | 'urgent'; category?: 'chatter'; breaksSilence?: boolean; casualty?: boolean }, nowMs: number): void;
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
  const ours = e.targetId === PLAYER;
  const it = ours ? 'your aircraft' : `the ${name}`;
  const where = e.direct ? `Direct hit on ${it}` : `Hit: burst ${Math.max(1, Math.round(e.missM))} m from ${it}`;
  const gone = e.hits.filter((h) => h.destroyedNow).map((h) => `${h.name} destroyed${h.fireNow ? ' (fire)' : ''}`);
  const hurt = e.hits.filter((h) => !h.destroyedNow && h.points > 20).slice(0, 2).map((h) => `${h.name} damaged`);
  const what = [...gone, ...hurt].slice(0, 4).join(', ');
  return `${where}${what ? ': ' + what : ''}${e.killed ? `. ${ours ? 'We are' : name} going down (${e.cause})` : ''}`;
}

/** Route a single CombatEvent to audio, HUD, WSO/radio comms, sortie telemetry, and crash triggers. */
export function routeCombatEvent(e: CombatEvent, ctx: CombatEventRouterContext): void {
  const { nowMs: now, simState, eng, sound, hud, crewComms, radioChatter, sortieLog } = ctx;
  const distTo = (p: { x: number; y: number; z: number }) => length(sub(p, simState.pos));

  // An exercise: nothing really hits anybody. Range control and the crew say what there is to say (sim/exercise.ts).
  if (eng.exercise) {
    if ((e.kind === 'hit' || e.kind === 'crippled' || e.kind === 'samHit') && 'targetId' in e && (e.targetId ?? PLAYER) === PLAYER) return;
    if (e.kind === 'calledDead') {
      sortieLog.recordDamage(simState.time, `Shot down, on paper: ${e.by}`);
      return;
    }
    if (e.kind === 'kill' && e.onPaper) {
      const name = e.targetName.split(' (')[0]!;
      const team = eng.targets.find((t) => t.id === e.targetId)?.team;
      if (e.byPlayer !== false && team !== 'blue') {
        ctx.onPlayerAirKill();
        sortieLog.recordPlayerKill(simState.time, 'air', e.targetName, e.cause);
        hud.flash(`RANGE CONTROL: good kill, ${name}`, now, 6000);
      } else if (e.byId === WINGMAN && team !== 'blue') sortieLog.recordWingmanKill(simState.time, ctx.wingmanCallsign ?? 'Wingman', e.targetName, true);
      else if (team === 'blue') hud.flash(`RANGE CONTROL: ${name} is dead and goes home`, now, 5000);
      return;
    }
  }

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
      sound.explosion(e.pos, e.bomblet ? 1 : BOMB_KG);
      if (e.bomblet) return;
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: 'explosion', label: e.hits.length > 0 ? 'HIT' : undefined });
      // Somebody else's bomb or missile (the wingman's): he reports it himself, and it is not the player's hit.
      if (e.byId) {
        const hurt = e.byId === WINGMAN ? e.hits.find((h) => !h.destroyedNow && h.damage > 0.2) : undefined;
        if (hurt) sortieLog.recordWingmanDamage(simState.time, ctx.wingmanCallsign ?? 'Wingman', hurt.name);
        return;
      }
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
        if (!e.physicalOrdnance) sound.explosion(e.impactPos, BOMB_KG);
        if (e.team === 'blue') {
          const msg = e.physicalOrdnance
            ? `Bombs away (${e.weaponLabel}) on ${e.targetName}!`
            : `Rolling in hot (${e.weaponLabel}) on ${e.targetName}${e.destroyedNow ? ' — shack!' : '!'}`;
          crewComms.emit({ callsign: cs, text: msg, spoken: `${cs}, ${msg}`, priority: 'normal', category: 'chatter' }, now);
        } else {
          const msg = `Bandit CAS (${cs}) striking ${e.targetName}!`;
          crewComms.emit({ callsign: 'MAGIC 01', text: msg, spoken: `Magic zero one, ${msg}`, priority: 'normal', category: 'chatter' }, now);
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
      sound.motor(e.pos, false);
      // For the debrief only. Nothing is said in the air until the crew would know of it ('crewWarned').
      if (e.targetId && e.targetId !== PLAYER) return;
      const rngNm = Math.max(1, Math.round(distTo(e.pos) / 1852));
      sortieLog.recordSamThreat(simState.time, `${e.shooterName} (${rngNm} NM) fired ${e.weapon}`);
      return;
    }

    case 'crewWarned': {
      const rngNm = Math.max(1, Math.round(distTo(e.pos) / 1852));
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
      // A fight far away is other people's business; a bandit on us is ours.
      const shooter = eng.targets.find((t) => t.id === e.shooterId);
      const forUs = e.text.startsWith('Bandit on you');
      const far = !forUs && shooter !== undefined && !(e.casualty && shooter.fighterAi?.escortPlayer) && distTo(shooter.entity.pos) > 40_000;
      const casualty = Boolean(e.casualty) && !far;
      if (casualty) sortieLog.add(simState.time, 'WINGMAN', `${cs}: ${e.text}`);
      crewComms.emit({ callsign: cs, text: e.text, spoken: `${cs}, ${e.text}`, priority: forUs || casualty ? 'urgent' : 'normal', breaksSilence: forUs || casualty, ...(casualty ? { casualty } : {}), ...(far ? { category: 'chatter' as const } : {}) }, now);
      return;
    }

    case 'dispense':
      if (e.ownerId === PLAYER) sound.pop();
      return;

    case 'crewSaw':
      if (e.shooterId === PLAYER) hud.flash(`The ${e.targetName}'s crew has seen your missile: flares and chaff`, now, 4500);
      return;

    case 'burst': {
      if (e.byPlayer !== false || e.targetId === PLAYER) {
        const words = formatBurstWords(e);
        hud.flash(words, now, 6000);
        if (e.byPlayer !== false && e.hits.length > 0 && !e.killed) sortieLog.recordWeaponHit(simState.time, words);
      }
      ctx.onTacviewFlash?.({ t: simState.time, x: e.pos.x, y: e.pos.y, kind: e.killed ? 'kill' : 'explosion', label: e.killed ? `SPLASH ${e.targetName ?? ''}`.trim() : 'BURST' });
      sound.explosion(e.pos, MISSILE_KG);
      return;
    }

    case 'miss': {
      if (e.byPlayer === false) return;
      const fooled = e.fooledBy === 'flare' ? 'went for a flare, then ' : e.fooledBy === 'chaff' ? 'went for the chaff, then ' : e.fooledBy === 'sun' ? 'went for the sun, then ' : '';
      hud.flash(`Missed: the missile ${fooled}${e.reason}${Number.isFinite(e.closestM) ? ` (closest ${Math.round(e.closestM)} m)` : ''}`, now, 4500);
      if (e.reason !== 'hit the ground' && e.reason !== 'lost its target') sound.explosion(e.pos, MISSILE_KG);
      return;
    }

    case 'kill':
      if (e.targetId === PLAYER) {
        ctx.onPlayerMidAirBreakup(`Shot down: ${e.cause}`);
        sortieLog.recordCrash(simState.time, `Shot down (${e.cause})`);
        hud.flash(`You are hit: ${e.cause} — press ${sf2Keymap.labelFor('eject')} to eject!`, now, 8000);
        sound.explosionHere();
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
      sound.motor(e.pos, true);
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
        sound.thump(1);
        sound.explosion(e.pos, SAM_KG);
        ctx.addCockpitImpulse(1.0);
      } else {
        const victimName = eng.targets.find((t) => t.id === e.targetId)?.data.name ?? 'Allied flight';
        if (distTo(e.pos) < 35_000) hud.flash(`${victimName} hit by ${e.systemName}!`, now, 4000);
        sound.explosion(e.pos, SAM_KG);
      }
      return;
    }

    case 'natoSamLaunch':
      sound.motor(e.pos, true);
      radioChatter.notifyNatoSamLaunch(simState.time, e.systemName);
      return;

    case 'natoSamHit': {
      sound.explosion(e.pos, SAM_KG);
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
      sound.cannon(e.pos, e.durS);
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
        hud.flash(`MORTALLY DAMAGED: ${e.cause}. She will not last. ${sf2Keymap.labelFor('eject')} to eject.`, now, 10000);
      } else if (e.byPlayer) {
        hud.flash(`${e.targetName.split(' (')[0]} is badly hit and going home`, now, 5000);
      }
      return;

    case 'qraScramble': {
      const text = e.team === 'blue'
        ? `${e.callsign} (${e.count}x ${e.aircraftId.toUpperCase()}) scrambling off ${e.airfieldId}!`
        : `MAGIC 01: Bandit scramble — ${e.count}x ${e.aircraftId.toUpperCase()} (${e.callsign}) lifting off ${e.airfieldId}!`;
      crewComms.emit({ callsign: 'MAGIC 01', text, spoken: text, priority: 'normal', ...(e.team === 'blue' ? { category: 'chatter' as const } : {}) }, now);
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
      sound.explosion(e.pos, CRASH_KG);
      return;
  }
}
