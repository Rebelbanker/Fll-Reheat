import { Rng } from '../sim';
import { difficultyById } from './theater';
import { buildTheaterAto, resolveOffscreenAtoTurn } from './ato';
import { evaluateStoryEvents } from './storyEvents';
import {
  activeSovietAirhead, activeSovietFighterAirhead, computeFrontAdvanceRate, computeNatoAirSuperiorityPct,
  createInitialPilotRoster, deductSovietAircraft, ensureCampaignAccounting, ensureSovietSupplyConvoys, formatCampaignClock,
  frontDistanceToReykjavikKm, frontPosition, isKievAlive, liveCount, offloadAmphibiousWave, rollIcelandWeather,
  routeProgressPctNear, spawnCapturedAirfieldFacilities, spawnNatoReliefFormations, spawnVdvAirhead, squadronCanFlyWingman, stageAirheadAircraft,
} from './state';
import {
  EAST_COAST_X_M, LANDING_SHIP_IDS, TERRITORIAL_12NM_M,
  NATO_TRANSPORT_IDS,
  type CampaignState, type NatoAirEntry, type OrdnanceDepot, type PersistentUnit, type SortieReport, type SovietAirTypeId, type TurnDebrief,
} from './types';

// Campaign turn adjudication: persistent kills, amphibious landings, airhead staging, ground advance & victory/defeat.

/** The fraction of the airlift still flying, by number of transports. */
export function airliftShare(c: CampaignState): number {
  const inv = c.natoAir;
  if (!inv) return 1;
  const left = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].available, 0);
  const initial = NATO_TRANSPORT_IDS.reduce((n, id) => n + inv[id].initial, 0);
  return initial > 0 ? left / initial : 0;
}

/** Aircrews the squadron keeps besides the player's own. */
const CREWS_WANTED = 5;
const CREW_REPLACEMENT_HOURS = 24;
const REPLACEMENT_NAMES = ['P. Whitworth', 'J. Okafor', 'S. Brennan', 'T. Ashcroft', 'L. Fraser', 'N. Hollis', 'E. Marwood', 'K. Doyle', 'W. Sethi', 'B. Lockyer'];

/** While the squadron is short of crews, a new one arrives from the UK every day that Keflavík is open. */
function replaceCrews(c: CampaignState, events: string[]): void {
  const roster = c.squadron.roster;
  if (!roster) return;
  const active = roster.filter((p) => !p.isPlayer && p.status === 'active').length;
  if (active >= CREWS_WANTED) {
    c.squadron.nextCrewHour = null;
    return;
  }
  if (c.squadron.nextCrewHour === undefined || c.squadron.nextCrewHour === null) {
    c.squadron.nextCrewHour = c.elapsedHours + CREW_REPLACEMENT_HOURS;
    return;
  }
  const open = c.airfields.some((a) => a.id === 'BIKF' && a.owner === 'nato' && a.operational);
  if (!open || c.elapsedHours < c.squadron.nextCrewHour) return;
  const n = roster.length + 1;
  // The roster starts with six, so the first replacement is number seven.
  const name = REPLACEMENT_NAMES[Math.max(0, n - 7) % REPLACEMENT_NAMES.length]!;
  roster.push({ id: `p-${n}`, callsign: `VULCAN ${n}`, rank: 'Fg Off', name, status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] });
  events.push(`REPLACEMENT CREW: Fg Off ${name} and navigator have joined the detachment from the UK.`);
  c.squadron.nextCrewHour = active + 1 < CREWS_WANTED ? c.elapsedHours + CREW_REPLACEMENT_HOURS : null;
}

/**
 * Resolve one completed campaign sortie and advance the continuous campaign clock & state-driven milestones.
 */
export function resolveCampaignTurn(prev: CampaignState, report: SortieReport): CampaignState {
  return resolveCampaignInternal(prev, report, false);
}

/**
 * Stand down the squadron for 1 surge cycle (+3h) while advancing weather, repairs, resupply,
 * amphibious offloads, and Soviet ground movement without counting a sortie or failure.
 */
export function advanceCampaignStandDown(prev: CampaignState): CampaignState {
  return advanceCampaignRest(prev, 3);
}

/**
 * Rest / Sleep the player's aircrew for 3, 6, or 9 hours (1–3 surge cycles).
 * While you sleep, other squadron crews and NATO ATO flights still fly scheduled missions and
 * the theater clock advances realistically.
 */
export function advanceCampaignRest(prev: CampaignState, hours: 3 | 6 | 9): CampaignState {
  if (prev.status !== 'active' || !prev.hostilitiesOpen) {
    return ensureCampaignAccounting(JSON.parse(JSON.stringify(prev)));
  }
  const cycles = Math.max(1, Math.round(hours / 3));
  let cur: CampaignState = prev;
  const allEvents: string[] = [];
  const allImpacts: string[] = [];
  for (let i = 0; i < cycles; i++) {
    if (cur.status !== 'active') break;
    cur = resolveCampaignInternal(
      cur,
      {
        missionId: `t${cur.turn}-rest-${hours}h`,
        kind: 'RECON',
        destroyedUids: [],
        reconConfirmed: false,
        playerCrashed: false,
        landedAtAirfield: 'BIKF',
        airKills: 0,
        wingmanKills: 0,
        wingmanLost: false,
      },
      true,
    );
    if (cur.lastDebrief?.theaterEvents) allEvents.push(...cur.lastDebrief.theaterEvents);
    if (cur.lastDebrief?.strategicImpacts) allImpacts.push(...cur.lastDebrief.strategicImpacts);
  }
  const prevFatigue = cur.squadron.fatiguePct ?? 0;
  cur.squadron.fatiguePct = hours >= 9 ? 0 : Math.max(0, prevFatigue - (hours === 6 ? 65 : 28));
  if (hours >= 6) cur.squadron.consecutiveSorties = 0;
  if (cur.lastDebrief) {
    const restLabel = hours >= 9 ? 'FULL CREW REST (+9h)' : hours >= 6 ? 'CREW SLEEP (+6h)' : 'SQUADRON STAND-DOWN (+3h)';
    cur.lastDebrief = {
      ...cur.lastDebrief,
      playerSummary: `${restLabel}: crew fatigue recovered to ${cur.squadron.fatiguePct}% while NATO ATO flights & theater clocks advanced ${hours}h.`,
      narrativeDispatch: `${restLabel}. While VULCAN 1-2 stood down for rest and jet turnaround, relief squadron crews and Keflavík maintainers kept the defense running.`,
      theaterEvents: allEvents.slice(0, 14),
      strategicImpacts: allImpacts.slice(0, 8),
    };
  }
  return cur;
}

function resolveCampaignInternal(prev: CampaignState, report: SortieReport, standDown: boolean): CampaignState {
  const c: CampaignState = ensureCampaignAccounting(JSON.parse(JSON.stringify(prev)));
  const diff = difficultyById(c.difficulty);
  const rng = new Rng(c.seed + c.turn * 97);
  const killedSet = new Set(report.destroyedUids);
  const aiKilledSet = new Set(report.aiDestroyedUids ?? []);
  const events: string[] = [];
  const strategicImpacts: string[] = [];
  const prevClock = formatCampaignClock(c.elapsedHours);
  const prevAirSup = c.natoAirSuperiorityPct;
  const adjustReliefEta = (deltaHours: number) => {
    c.natoReliefEtaHour = Math.max(30, Math.min(60, c.natoReliefEtaHour + deltaHours));
  };

  // Special case: Final Greenland Evacuation sortie after defeat!
  if (report.kind === 'EVACUATION' || c.status === 'defeat') {
    c.score.sortiesFlown++;
    c.evacuationFlown = Boolean(report.evacuationCompleted && !report.playerCrashed);
    const debrief: TurnDebrief = {
      turnCompleted: c.turn,
      day: c.day,
      clockLabel: prevClock.full,
      missionTitle: 'Operation Last Watch — Evacuation West to Greenland',
      outcome: c.evacuationFlown ? 'SUCCESS' : 'FAILED',
      playerSummary: report.playerCrashed
        ? 'Your aircraft was lost during the final Keflavík evacuation departure.'
        : c.evacuationFlown
          ? 'Cleared Keflavík runway and turned West out to sea — course set for Greenland. Aircrew escaped safely as Iceland fell.'
          : 'Evacuation sortie ended before clearing Icelandic airspace westbound.',
      narrativeDispatch: c.evacuationFlown
        ? 'FEET WET WESTBOUND — GOODBYE ICELAND. Behind you, low cloud swallows Reykjanes and burning Reykjavík. Your airframe climbs out across the Denmark Strait toward Greenland to fight another day.'
        : 'EVACUATION OF ICELAND. With Reykjavík in Soviet hands, NATO operations on Iceland have ceased.',
      luckEvent: null,
      destroyedCount: 0,
      theaterEvents: [
        c.evacuationFlown
          ? 'Last RAF No. 617 Sqn detachment jet cleared BIKF westbound over the Denmark Strait toward Greenland.'
          : 'Keflavík evacuation concluded.',
      ],
    };
    c.lastDebrief = debrief;
    return c;
  }

  // 1. Apply permanent player kills & crippled burning warship withdrawals across ships, airheads, ground units & enemy aircraft
  let shipsKilled = 0;
  let alliedShipKills = 0;
  let shipsCrippled = 0;
  let samsKilled = 0;
  let vehiclesKilled = 0;
  let alliedGroundKills = 0;
  let airfieldsDisabledNow = 0;
  const frontKillsThisTurn: Record<'north' | 'south', number> = { north: 0, south: 0 };
  const damagedMap = new Map((report.damagedUnits ?? []).map((d) => [d.uid, d]));
  const CAPITAL_SHIP_IDS = new Set(['ship-kiev', 'ship-kirov', 'ship-slava', 'ship-kresta2', 'ship-sverdlov', 'ship-sovremenny', 'ship-udaloy']);

  for (const tf of c.taskForces) {
    let tfHit = false;
    for (const s of tf.ships) {
      if (!s.destroyed && killedSet.has(s.uid)) {
        tfHit = true;
        s.destroyed = true;
        s.burning = false;
        s.withdrawing = false;
        if (aiKilledSet.has(s.uid)) alliedShipKills++;
        else shipsKilled++;
        if (s.embarkedUnits && s.embarkedUnits.length > 0) {
          const lostCargo = s.embarkedUnits;
          const counts = new Map<string, number>();
          for (const u of lostCargo) counts.set(u.typeId.toUpperCase(), (counts.get(u.typeId.toUpperCase()) ?? 0) + 1);
          const manifestStr = [...counts.entries()].map(([k, n]) => `${n}× ${k}`).join(', ');
          events.push(`EMBARKED CARGO LOST: ${s.hullName ?? s.typeId} went down with ${lostCargo.length} units aboard (${manifestStr})!`);
          strategicImpacts.push(`${s.hullName ?? s.typeId} sunk with manifest → ${lostCargo.length} Soviet units (${manifestStr}) lost at sea!`);
          s.embarkedUnits = [];
        }
        if (s.typeId === 'ship-chilikin') {
          events.push('Fleet oiler Genrikh Gasanov SUNK! Soviet naval/amphibious logistics slowed (-35% tempo, 9h offload cycle).');
          strategicImpacts.push('Fleet Oiler sunk → Soviet offload cycle slowed 6h→9h & Southern Front supply -15%.');
        }
        if (s.typeId === 'ship-sverdlov') {
          events.push('Gun cruiser Murmansk SUNK! Beachhead loses heavy 152mm naval gunfire support.');
          strategicImpacts.push('Gun Cruiser Murmansk sunk → Hornafjörður shore bombardment permanently silenced & Southern advance -18%.');
        }
        if (s.typeId === 'ship-kiev') {
          const yaksLost = c.sovietAir['yak-38'].available;
          const helosLost = c.sovietAir['ka-27'].available;
          c.sovietAir['yak-38'].lost += yaksLost;
          c.sovietAir['yak-38'].available = 0;
          c.sovietAir['yak-38'].base = 'TAKR Kiev (SUNK)';
          c.sovietAir['ka-27'].lost += helosLost;
          c.sovietAir['ka-27'].available = 0;
          c.sovietAir['ka-27'].base = 'TAKR Kiev (SUNK)';
          adjustReliefEta(-4);
          events.push(`CARRIER KIEV SUNK! ${yaksLost}× Yak-38M Forgers & ${helosLost}× Ka-27PL Helixes lost with the hull — Soviet carrier air support permanently eliminated!`);
          strategicImpacts.push(`Carrier Kiev sunk → ${yaksLost}× Yak-38M & ${helosLost}× Ka-27 permanently removed from campaign; NATO Relief ETA -4h!`);
        }
        if (s.typeId === 'ship-roro') {
          events.push('MMP Arctic Ro-Ro Inzhener Machulskiy SUNK! Heavy 2nd-echelon T-72B reinforcements lost at sea.');
          strategicImpacts.push('Arctic Ro-Ro sunk → Heavy T-72B 2nd-echelon tanks permanently lost at sea.');
        }
        if (s.typeId === 'ship-kirov') {
          adjustReliefEta(-3);
          events.push('Battlecruiser Kirov SUNK! Massive gap torn in the anchored S-300F naval air-cover umbrella!');
          strategicImpacts.push('Battlecruiser Kirov sunk → Anchored S-300F air cover shattered, NATO Air Superiority surged & Relief ETA -3h!');
        }
        if (s.typeId === 'ship-slava') {
          adjustReliefEta(-2);
          events.push('Missile cruiser Marshal Ustinov SUNK! Anchored SA-N-6 Grumble naval SAM screen crippled!');
          strategicImpacts.push('Cruiser Marshal Ustinov sunk → Naval SAM screen weakened & NATO Relief ETA -2h.');
        }
        if (s.typeId === 'ship-balzam') {
          events.push('Balzam SIGINT vessel Lira SUNK! Soviet interception of Keflavík scramble nets permanently ended!');
          strategicImpacts.push('SIGINT ship Lira sunk → Soviet scramble-leak intelligence advantage eliminated.');
        }
        if (LANDING_SHIP_IDS.has(s.typeId)) {
          const left = tf.ships.filter((x) => !x.destroyed && LANDING_SHIP_IDS.has(x.typeId)).length;
          strategicImpacts.push(`${s.hullName ?? s.typeId} sunk → ${left === 0 ? 'ALL Soviet landing craft eliminated — amphibious offloads permanently halted!' : `only ${left} landing craft left for future beach waves.`}`);
        }
      } else if (!s.destroyed && damagedMap.has(s.uid)) {
        const dm = damagedMap.get(s.uid)!;
        const prevDmg = s.damage ?? 0;
        const nextDmg = Math.min(0.96, Math.max(prevDmg, dm.damage));
        const newlyHit = nextDmg > prevDmg + 0.05;
        s.damage = nextDmg;
        if (newlyHit) tfHit = true;
        if ((dm.burning || nextDmg >= 0.22) && CAPITAL_SHIP_IDS.has(s.typeId)) {
          const newlyWithdrawing = !s.withdrawing;
          s.burning = true;
          s.withdrawing = true;
          s.headingDeg = 48; // NE course toward Kola / Murmansk
          if (s.worldX === undefined) s.worldX = tf.x + s.dx;
          if (s.worldY === undefined) s.worldY = tf.y + s.dy;
          if (s.withdrawTurnsLeft === undefined) s.withdrawTurnsLeft = 4;
          if (newlyWithdrawing || newlyHit) {
            shipsCrippled++;
            const hull = s.hullName ?? s.typeId;
            const pct = Math.round(nextDmg * 100);
            if (s.typeId === 'ship-kiev') {
              c.sovietAir['yak-38'].base = 'TAKR Kiev (BURNING · WITHDRAWING)';
              c.sovietAir['ka-27'].base = 'TAKR Kiev (BURNING · WITHDRAWING)';
              if (newlyWithdrawing) adjustReliefEta(-2);
              events.push(`${prevClock.zuluTime} — CARRIER KIEV HIT & ON FIRE (${pct}% damage)! Flight deck knocked out — burning hull withdrawing NE toward Kola (${s.withdrawTurnsLeft} turns to clear theater)!`);
              strategicImpacts.push(`Carrier Kiev burning & withdrawing NE → Yak-38M Forger sorties halted; NATO Relief ETA -2h (can be finished on follow-up strike!).`);
            } else if (s.typeId === 'ship-kirov' || s.typeId === 'ship-slava') {
              if (newlyWithdrawing) adjustReliefEta(-1);
              events.push(`${prevClock.zuluTime} — ${hull} HIT & ON FIRE (${pct}% damage)! Main S-300F/air-search radars knocked offline — burning cruiser withdrawing NE toward Kola (${s.withdrawTurnsLeft} turns to clear theater)!`);
              strategicImpacts.push(`${hull} burning & withdrawing NE → Naval SAM umbrella degraded & NATO Air Superiority boosted.`);
            } else {
              events.push(`${prevClock.zuluTime} — ${hull} HIT & ON FIRE (${pct}% damage)! Breaking off combat and withdrawing NE toward Kola (${s.withdrawTurnsLeft} turns to clear theater).`);
              strategicImpacts.push(`${hull} crippled & burning NE → Removed from active Icelandic waters.`);
            }
          }
        }
      }
    }
    if (report.reconConfirmed) tf.spotted = true;
    if (report.secondaryTargetFocusId && report.secondaryTargetFocusId === tf.id && tfHit) {
      strategicImpacts.push(`Secondary Target struck: ${tf.name} took battle losses during the sortie.`);
    }
  }

  for (const fm of c.formations) {
    const prevFmLive = liveCount(fm.units);
    let fmStruck = false;
    let natoLostNow = 0;
    for (const u of fm.units) {
      if (!u.destroyed && killedSet.has(u.uid)) {
        u.destroyed = true;
        fmStruck = true;
        const isAiKill = aiKilledSet.has(u.uid);
        if (fm.faction === 'soviet') {
          if (isAiKill) {
            alliedGroundKills++;
          } else {
            if (u.typeId.startsWith('sa-') || u.typeId.startsWith('ewr-') || u.typeId === 'zsu-23-4') samsKilled++;
            else vehiclesKilled++;
          }
          if (fm.kind === 'armour-column') {
            frontKillsThisTurn[fm.frontId]++;
            if (u.typeId === 'kamaz-fuel') {
              strategicImpacts.push(`${fm.name} fuel convoy destroyed → Soviet column speed cut -25% due to fuel shortage!`);
            }
          }
        } else {
          natoLostNow++;
        }
      } else if (!u.destroyed && damagedMap.has(u.uid)) {
        const dm = damagedMap.get(u.uid)!;
        const prevDmg = u.damage ?? 0;
        const nextDmg = Math.min(0.95, Math.max(prevDmg, dm.damage));
        if (nextDmg > prevDmg + 0.05) fmStruck = true;
        u.damage = nextDmg;
      }
    }
    if (report.secondaryTargetFocusId && report.secondaryTargetFocusId === fm.id && fmStruck) {
      strategicImpacts.push(`Secondary Target struck: ${fm.name} degraded during the sortie.`);
    }
    const nowFmLive = liveCount(fm.units);
    if (fm.faction === 'nato' && fm.kind === 'armour-column' && natoLostNow > 0) {
      const f = c.fronts.find((fr) => fr.id === fm.frontId);
      if (f && f.natoStrength > 0) {
        f.natoStrength = Math.max(0, Math.round(f.natoStrength * (nowFmLive / Math.max(1, prevFmLive))));
      }
      events.push(`GROUND COMBAT ATTRITION: ${fm.name} lost ${natoLostNow}× vehicle${natoLostNow > 1 ? 's' : ''} holding Route 1 (${nowFmLive} combat-capable).`);
    }
    if (fm.faction === 'soviet' && fm.kind === 'logistics' && prevFmLive > 0 && nowFmLive === 0) {
      const stepH = !c.hostilitiesOpen ? 12 : 3;
      fm.reconstituteAtHour = c.elapsedHours + stepH + 6;
      events.push(`LOGISTICS INTERDICTED: ${fm.name} wiped out on Route 1! Soviet column speed slowed -20% for 6h.`);
      strategicImpacts.push(`${fm.name} destroyed → Soviet rear-area resupply disrupted (-20% advance speed for 6h).`);
    }
    if (fm.faction === 'soviet' && fm.kind === 'sam-battery' && prevFmLive > 0 && nowFmLive === 0) {
      adjustReliefEta(-2);
      events.push(`SAM BATTERY DESTROYED: ${fm.name} completely silenced — NATO air corridor opened!`);
      strategicImpacts.push(`${fm.name} wiped out → NATO Air Superiority boosted & Relief ETA -2h.`);
    }
    if (fm.kind === 'airfield' && fm.airfieldId) {
      const af = c.airfields.find((a) => a.id === fm.airfieldId);
      if (af && af.owner === 'soviet' && af.operational) {
        const runwayDead = fm.units.some((u) => u.typeId === 'runway' && u.destroyed);
        const infraDead = fm.units.filter((u) => u.typeId !== 'zsu-23-4' && u.destroyed).length;
        if (runwayDead || infraDead >= 2) {
          const prevStage = af.airheadStage;
          af.operational = false;
          af.airheadStage = 'cratered';
          af.stageNextHour = null;
          const vtaAlive = c.sovietAir['il-76md'].available + c.sovietAir['an-22'].available + c.sovietAir['an-12'].available;
          const repairHours = (infraDead >= 2 ? 15 : 9) + (vtaAlive <= 4 ? 3 : 0);
          af.repairCompleteHour = c.elapsedHours + repairHours;
          airfieldsDisabledNow++;
          c.score.airfieldsDisabled++;
          adjustReliefEta(-3);
          // Destroy parked Soviet aircraft caught on the ramp during the OCA strike (avoiding double-count with explicit ramp target kills)
          const rampDestroyed: string[] = [];
          const explicitAirSet = new Set(report.destroyedAirIds ?? []);
          if (prevStage === 'fighter-ops') {
            if (!explicitAirSet.has('su-27s') && deductSovietAircraft(c, 'su-27s', 1)) rampDestroyed.push('1× Su-27S');
            if (!explicitAirSet.has('mig-29') && deductSovietAircraft(c, 'mig-29', 2)) rampDestroyed.push('2× MiG-29');
            if (af.id === 'BIAR' && !explicitAirSet.has('mig-31') && deductSovietAircraft(c, 'mig-31', 1)) rampDestroyed.push('1× MiG-31');
          } else if (prevStage === 'supplying') {
            if (!explicitAirSet.has('su-25') && deductSovietAircraft(c, 'su-25', 1)) rampDestroyed.push('1× Su-25');
            if (!explicitAirSet.has('mig-23mld') && deductSovietAircraft(c, 'mig-23mld', 1)) rampDestroyed.push('1× MiG-23MLD');
            if (!explicitAirSet.has('mi-24v') && deductSovietAircraft(c, 'mi-24v', 1)) rampDestroyed.push('1× Mi-24V');
          }
          const rampNote = rampDestroyed.length > 0 ? ` Destroyed on ramp: ${rampDestroyed.join(', ')}.` : '';
          events.push(`AIRFIELD CRATERED: ${af.name} (${af.id}) knocked offline!${rampNote} VTA supply halted & staged fighters grounded (repair est. ~${repairHours}h).`);
          strategicImpacts.push(`${af.id} cratered → VTA airlift halted, forward fighters grounded for ~${repairHours}h${rampNote} NATO Relief ETA -3h!`);
        }
      }
    }
  }

  // Account for exact Soviet aircraft shot down in air-to-air combat during the sortie
  const airKillTypes = report.destroyedAirIds ?? [];
  let vtaDowned = 0;
  let bombersDowned = 0;
  let a50Downed = 0;
  for (const acId of airKillTypes) {
    if (deductSovietAircraft(c, acId, 1) > 0) {
      if (acId === 'il-76md' || acId === 'an-22' || acId === 'an-12') vtaDowned++;
      if (acId === 'tu-22m3' || acId === 'tu-16k' || acId === 'tu-95') bombersDowned++;
      if (acId === 'a-50') a50Downed++;
    }
  }
  if (vtaDowned > 0) {
    // Shooting down VTA airlifters delays active Soviet airhead staging!
    for (const af of c.airfields) {
      if (af.owner === 'soviet' && af.operational && af.stageNextHour !== null) {
        af.stageNextHour += vtaDowned * 3;
      }
    }
    strategicImpacts.push(`${vtaDowned}× Soviet VTA airlifter${vtaDowned > 1 ? 's' : ''} shot down → Soviet airhead staging delayed +${vtaDowned * 3}h!`);
  }
  if (bombersDowned > 0) {
    adjustReliefEta(-Math.min(4, bombersDowned * 2));
    strategicImpacts.push(`${bombersDowned}× Kola long-range bomber/recon downed → NATO Keflavík airbridge safer (Relief ETA -${Math.min(4, bombersDowned * 2)}h).`);
  }
  if (a50Downed > 0) {
    events.push(`Major PVO loss: ${a50Downed}× Soviet A-50 Mainstay AEW radar aircraft downed over the GIUK Gap!`);
    strategicImpacts.push(`${a50Downed}× 144th ODRLO A-50 Mainstay AEW destroyed → Soviet long-range look-down AEW coverage degraded (+${a50Downed * 4}% Air Superiority).`);
  }

  const totalDestroyed = shipsKilled + samsKilled + vehiclesKilled;
  if (!standDown) {
    c.score.sortiesFlown++;
    if (report.kind === 'RECON' && report.reconConfirmed) c.score.reconMissions++;
    c.squadron.fatiguePct = Math.min(100, (c.squadron.fatiguePct ?? 0) + (prev.hostilitiesOpen ? 25 : 22));
    c.squadron.consecutiveSorties = (c.squadron.consecutiveSorties ?? 0) + 1;
  }
  c.score.shipsSunk += shipsKilled;
  c.score.samsDestroyed += samsKilled;
  c.score.vehiclesDestroyed += vehiclesKilled;
  c.score.airKills += Math.max(report.airKills ?? 0, airKillTypes.length);

  // Squadron airframe losses (crash OR landing at a Soviet-captured strip!) and battle-damage maintenance queue
  const airframeLost = !standDown && (report.playerCrashed || Boolean(report.capturedAtAirfield));
  if (airframeLost) {
    c.squadron.airframesLost++;
    c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - 1);
    adjustReliefEta(+2);
    events.push(
      report.capturedAtAirfield
        ? `AIRFRAME CAPTURED at Soviet-held ${report.capturedAtAirfield}! Squadron down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes.`
        : `AIRFRAME LOST on sortie! RAF No. 617 Sqn Det. down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} flyable jets.`,
    );
    strategicImpacts.push('Airframe lost → Keflavík sortie rate degraded & NATO Relief ETA +2h.');
  } else if (!standDown && (report.playerDamagePct ?? 0) >= 35) {
    const dmgPct = Math.round(report.playerDamagePct!);
    const maintQ = c.squadron.maintenanceQueue ?? (c.squadron.maintenanceQueue = []);
    const stepH = !c.hostilitiesOpen ? 12 : 3;
    const readyAtHour = c.elapsedHours + stepH + 6;
    const tag = `VULCAN-${((c.turn - 1) % 6) + 1}`;
    maintQ.push({
      id: `maint-t${c.turn}`,
      callsign: tag,
      readyAtHour,
      reason: `${dmgPct}% battle damage — HAS structural repair`,
    });
    c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - 1);
    events.push(`BATTLE DAMAGE MAINTENANCE: ${tag} recovered with ${dmgPct}% damage and entered HAS repair (ready in ~6h; ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} jets flyable).`);
    strategicImpacts.push(`Recovered jet (${dmgPct}% damage) entered 6h HAS repair — squadron readiness ${c.squadron.airframesAvailable}/${c.squadron.airframesMax}.`);
  } else if (!standDown && report.landedAtAirfield && report.landedAtAirfield !== 'BIKF') {
    events.push(`SAFE DIVERSION: Aircraft recovered intact at friendly NATO airfield ${report.landedAtAirfield} and ferried back to Keflavík.`);
  }

  // Deduct expended sortie ordnance from Keflavík NAS Ordnance Supply Depot
  if (c.ordnanceDepot && report.expendedWeapons) {
    const dep = c.ordnanceDepot;
    const dec = (k: keyof OrdnanceDepot, n: number) => {
      dep[k] = Math.max(0, dep[k] - Math.max(0, Math.round(n)));
    };
    for (const [wid, count] of Object.entries(report.expendedWeapons)) {
      if (count <= 0) continue;
      if (wid === 'sea-eagle') dec('seaEagle', count);
      else if (wid === 'alarm') dec('alarm', count);
      else if (wid === 'paveway-ii-1000') dec('paveway', count);
      else if (wid === 'agm-65d') dec('maverick', count);
      else if (wid === 'bl755') dec('bl755', count);
      else if (wid === 'mc-1000' || wid === 'mc-1000-ret') dec('mc1000', count);
      else if (wid === 'skyflash') dec('skyflash', count);
      else if (wid === 'aim-9l') dec('aim9l', count);
      else if (wid === 'red-top') dec('redTop', count);
    }
  }

  // Friendly aircraft shot down or crashed are gone for the rest of the campaign.
  const blueLost = report.destroyedBlueAirIds ?? [];
  const nato = c.natoAir!;
  const lostByType = new Map<string, number>();
  for (const id of blueLost) lostByType.set(id, (lostByType.get(id) ?? 0) + 1);
  for (const [id, n] of lostByType) {
    const entry = (nato as Partial<Record<string, NatoAirEntry>>)[id];
    if (entry) {
      const gone = Math.min(n, entry.available);
      entry.available -= gone;
      entry.lost += gone;
      events.push(`NATO LOSS: ${n}× ${entry.name} lost over Iceland (${entry.available} of ${entry.initial} left).`);
      if (id === 'lightning-f6' && entry.available === 0) strategicImpacts.push('No Lightnings left → no fighter escort and no Bear intercept.');
      if (id === 'e-3a' && entry.available === 0) strategicImpacts.push('The AWACS is lost → ground radar only from now on.');
    } else if (id === 'tsr2') {
      c.squadron.airframesLost += n;
      c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - n);
      events.push(`SQUADRON LOSS: ${n}× package TSR-2 lost (${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes left).`);
    } else {
      const ALLIED_LABELS: Record<string, string> = {
        'tornado-gr1': 'RAF Tornado GR.1',
        'f-15c': 'USAF F-15C Eagle',
        'p-3c': 'USN P-3C Orion',
        'hh-3e': 'USAF HH-3E Jolly Green',
      };
      events.push(`NATO LOSS: ${n}× ${ALLIED_LABELS[id] ?? id.toUpperCase()} lost over Iceland.`);
    }
  }

  if (shipsKilled > 0) events.push(`Anti-ship strike sank ${shipsKilled} Soviet vessel${shipsKilled > 1 ? 's' : ''}.`);
  if (samsKilled > 0) events.push(`SEAD strike destroyed ${samsKilled} Soviet SAM / radar unit${samsKilled > 1 ? 's' : ''}.`);
  if (vehiclesKilled > 0 && airfieldsDisabledNow === 0) events.push(`Interdiction destroyed ${vehiclesKilled} Soviet ground / troop target${vehiclesKilled > 1 ? 's' : ''}.`);
  if (alliedGroundKills > 0 || alliedShipKills > 0) {
    const parts: string[] = [];
    if (alliedGroundKills > 0) parts.push(`${alliedGroundKills} Soviet ground unit${alliedGroundKills > 1 ? 's' : ''}`);
    if (alliedShipKills > 0) parts.push(`${alliedShipKills} Soviet vessel${alliedShipKills > 1 ? 's' : ''}`);
    events.push(`ALLIED GROUND / CAS BDA: NATO blocking forces & CAS destroyed ${parts.join(' and ')}.`);
  }
  if (Math.max(report.airKills ?? 0, airKillTypes.length) > 0) {
    const count = Math.max(report.airKills ?? 0, airKillTypes.length);
    const typesNote = airKillTypes.length > 0 ? ` (${airKillTypes.map((id) => id.toUpperCase()).join(', ')})` : '';
    events.push(`Air-to-air combat permanently removed ${count} hostile Soviet aircraft${typesNote} from the theater OOB.`);
  }

  // Update persistent RAF Squadron Pilot Roster (sorties, kill tallies & decorations!)
  // The wingman's aeroplane comes out of the squadron too (his crew is dealt with below).
  if (!standDown && report.wingmanLost) {
    c.squadron.airframesLost++;
    c.squadron.airframesAvailable = Math.max(1, c.squadron.airframesAvailable - 1);
    events.push(`WINGMAN LOST: squadron down to ${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes.`);
    strategicImpacts.push('Wingman shot down → one airframe and one crew fewer.');
  }

  const roster = c.squadron.roster ?? (c.squadron.roster = createInitialPilotRoster());
  const lead = roster.find((p) => p.isPlayer) ?? roster[0];
  const wing = roster.find((p) => !p.isPlayer && p.status === 'active');
  if (!standDown && lead) {
    lead.sorties += 1;
    lead.airKills += report.airKills ?? 0;
    lead.navalKills += shipsKilled;
    lead.groundKills += samsKilled + vehiclesKilled;
    const totalKills = lead.airKills + lead.navalKills + lead.groundKills;
    if (totalKills >= 3 && !lead.medals.includes('DFC')) {
      lead.medals.push('DFC');
      strategicImpacts.push(`DECORATION: ${lead.rank} ${lead.name} awarded the Distinguished Flying Cross (DFC)!`);
    }
    if (totalKills >= 8 && !lead.medals.includes('Bar to DFC')) {
      lead.medals.push('Bar to DFC');
      strategicImpacts.push(`DECORATION: ${lead.rank} ${lead.name} awarded a Bar to the DFC!`);
    }
    if ((lead.navalKills >= 3 || totalKills >= 14) && !lead.medals.includes('DSO')) {
      lead.medals.push('DSO');
      strategicImpacts.push(`DECORATION: ${lead.rank} ${lead.name} awarded the Distinguished Service Order (DSO)!`);
    }
  }
  if (!standDown && wing && report.wingmanFlew !== false) {
    wing.sorties += 1;
    const wingAir = Math.max(0, Math.round(report.wingmanAirKills ?? 0));
    const wingSurface = report.wingmanGroundKills !== undefined
      ? Math.max(0, Math.round(report.wingmanGroundKills))
      : Math.max(0, Math.round(report.wingmanKills ?? 0) - wingAir);
    const wingKills = wingAir + wingSurface;
    if (wingKills > 0) {
      wing.airKills += wingAir;
      if (report.kind === 'ANTI-SHIP') wing.navalKills += wingSurface;
      else wing.groundKills += wingSurface;
      const wTotal = wing.airKills + wing.navalKills + wing.groundKills;
      if (wTotal >= 3 && !wing.medals.includes('DFC')) {
        wing.medals.push('DFC');
        strategicImpacts.push(`DECORATION: ${wing.rank} ${wing.name} (${wing.callsign}) awarded the Distinguished Flying Cross (DFC)!`);
      }
    }
    // Only a wingman who actually flew and was brought down is missing; there is no dice roll.
    if (report.wingmanLost) {
      wing.status = 'mia';
      events.push(`SQUADRON CASUALTY: ${wing.rank} ${wing.name} (${wing.callsign}) listed missing.`);
      if (!squadronCanFlyWingman(c)) events.push('No second aircraft or crew is available: you fly without a wingman until replacements arrive.');
    }
  }

  // 2. ADVANCE CAMPAIGN GAME CLOCK (+12h Turn 1->2 fleet steam; +3h high-tempo surge turns thereafter!)
  const stepHours = !c.hostilitiesOpen ? 12 : 3;
  const completedTurn = c.turn;
  const completedDay = c.day;
  c.elapsedHours += stepHours;
  const nextClock = formatCampaignClock(c.elapsedHours);
  c.turn++;
  c.day = nextClock.day;
  c.timeOfDay = nextClock.timeOfDay;
  c.weather = rollIcelandWeather(rng);
  replaceCrews(c, events);

  // 3. TURN 1 → TURN 2 FLASHPOINT: FLEET IGNORES 12 NM LINE & SOVIETS SEIZE EGILSSTAÐIR → SCENARIO TURNS HOT!
  let luckEvent: string | null = null;
  if (!c.hostilitiesOpen) {
    c.hostilitiesOpen = true;
    c.territorialWatersBreached = true;
    c.squadron.sortieTempo = 'surge';

    // Move Soviet fleet from 200 NM offshore across the 12 NM territorial waters line off East/SE Iceland!
    const deso = c.taskForces.find((t) => t.id === 'tf-deso')!;
    const kug = c.taskForces.find((t) => t.id === 'tf-kug')!;
    const kpug = c.taskForces.find((t) => t.id === 'tf-kpug')!;
    for (const tf of c.taskForces) tf.spotted = true;

    // Anchored air-cover cruisers inside 12 NM; landing ships closing on Hornafjörður beachhead; carrier Kiev in offshore air-support box
    kug.x = 382_000; kug.y = 36_000; kug.anchored = true;
    deso.x = 376_000; deso.y = 48_000; deso.anchored = true;
    deso.nextOffloadHour = c.elapsedHours + (report.reconConfirmed && !airframeLost ? 6 : 3);
    kpug.x = 412_000; kpug.y = 18_000; kpug.anchored = false;

    // Soviet 76th Guards VDV seize Egilsstaðir (BIEG) — THIS TURNS THE SCENARIO HOT!
    spawnVdvAirhead(c, 'seized');

    if (report.reconConfirmed && !airframeLost) {
      luckEvent = 'Early Turn 1 overflight imagery warned SACLANT of loaded LST decks — high-tempo TSR-2 Sea Eagle scramble ready immediately, delaying the first beach offload wave by 3 hours!';
    } else {
      luckEvent = 'Without confirmed Turn 1 deck imagery, NATO was caught on the back foot as the Northern Fleet crossed 12 NM and seized Egilsstaðir (BIEG) — Soviet beach landing craft are already forming up for offload!';
    }
    events.unshift(
      'SCENARIO HOT — 12 NM BREACHED & EGILSSTAÐIR TAKEN! The Soviet Northern Fleet did NOT turn around at 12 NM and entered Icelandic waters while VDV troops seized Egilsstaðir (BIEG)! NATO scrambles What-if 1986 TSR-2s on 3-hour high-tempo surge — ANTI-SHIP STRIKES AUTHORIZED! Anchored Soviet warships are projecting naval air cover and carrier Kiev is launching Yak-38M air support. NATO has ZERO ground forces on Iceland!',
    );
  } else {
    // 3b. CLOCK-DRIVEN TIMED MILESTONES (Runway Repair, Airhead Fighter Staging, Offload Waves, UK Replacements, Late Relief)

    // (a) Plausible Soviet Airfield Repair & Staged Fighter Deployment Clock
    for (const af of c.airfields) {
      if (af.owner !== 'soviet') continue;
      if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null && c.elapsedHours >= af.repairCompleteHour) {
        const frontId: 'north' | 'south' = af.id === 'BIHN' ? 'south' : 'north';
        spawnCapturedAirfieldFacilities(c, af, frontId, 'supplying');
        events.push(`RUNWAY REPAIRED (${nextClock.zuluTime}): Soviet BAO engineers patched ${af.name} (${af.id})! VTA airlift & Su-25/MiG-23MLD ops resumed — re-strike to crater again!`);
      } else if (af.operational && af.stageNextHour !== null && c.elapsedHours >= af.stageNextHour) {
        if (af.airheadStage === 'seized') {
          af.airheadStage = 'supplying';
          af.stageNextHour = c.elapsedHours + 6;
          stageAirheadAircraft(c, af.id, 'supplying');
          events.push(`SOVIET AIRHEAD STAGING (${af.id}): An-22 & Il-76MD airlift delivered fuel & ground crews — Su-25 Frogfoot, Mi-24V Hind & ferried MiG-23MLDs are now flying from ${af.id}!`);
        } else if (af.airheadStage === 'supplying') {
          af.airheadStage = 'fighter-ops';
          af.stageNextHour = null;
          stageAirheadAircraft(c, af.id, 'fighter-ops');
          events.push(`SOVIET FIGHTER BASE ACTIVE (${af.id}): One-way Kola ferry flights completed — Su-27S Flankers & MiG-29 Fulcrums${af.id === 'BIAR' ? ' (+ MiG-31 Foxhounds)' : ''} now contesting Icelandic skies from ${af.id}!`);
        }
      }
    }

    // (b) Soviet Naval Positioning, Burning Withdrawing Hulls (Zulu-time retreat NE toward Kola) & Offload Waves
    for (const tf of c.taskForces) {
      // Advance any crippled, burning ships withdrawing NE across the Norwegian Sea at ~10 kt
      const withdrawDistM = 10 * 1852 * stepHours;
      const withdrawSin = Math.sin((48 * Math.PI) / 180);
      const withdrawCos = Math.cos((48 * Math.PI) / 180);
      for (const s of tf.ships) {
        if (s.destroyed || !s.withdrawing) continue;
        // Skip advancing on the very turn she was first hit (she just turned NE at the end of this sortie)
        if (damagedMap.has(s.uid) && (s.withdrawTurnsLeft ?? 0) === 4) continue;
        s.worldX = Math.round((s.worldX ?? (tf.x + s.dx)) + withdrawDistM * withdrawSin);
        s.worldY = Math.round((s.worldY ?? (tf.y + s.dy)) + withdrawDistM * withdrawCos);
        s.headingDeg = 48;
        s.burning = true;
        s.damage = Math.min(1, (s.damage ?? 0.3) + 0.07);
        const hull = s.hullName ?? s.typeId;
        if (s.damage >= 1) {
          s.destroyed = true;
          s.burning = false;
          s.withdrawing = false;
          if (s.typeId === 'ship-kiev') {
            const yaksLost = c.sovietAir['yak-38'].available;
            const helosLost = c.sovietAir['ka-27'].available;
            c.sovietAir['yak-38'].lost += yaksLost;
            c.sovietAir['yak-38'].available = 0;
            c.sovietAir['yak-38'].base = 'TAKR Kiev (SUNK AT SEA)';
            c.sovietAir['ka-27'].lost += helosLost;
            c.sovietAir['ka-27'].available = 0;
            c.sovietAir['ka-27'].base = 'TAKR Kiev (SUNK AT SEA)';
          }
          events.push(`${nextClock.zuluTime} — BURNING ${hull.toUpperCase()} CAPSIZED & SANK while withdrawing NE toward Kola!`);
          strategicImpacts.push(`${hull} succumbed to onboard fires while retreating — total hull loss!`);
        } else {
          s.withdrawTurnsLeft = Math.max(0, (s.withdrawTurnsLeft ?? 1) - 1);
          if (s.withdrawTurnsLeft <= 0) {
            s.destroyed = true;
            s.withdrawing = false;
            events.push(`${nextClock.zuluTime} — Burning ${hull} cleared the Iceland theater NE toward Murmansk — permanently out of the battle!`);
          } else {
            events.push(`${nextClock.zuluTime} — Satellite/P-3C track: ${hull} still burning (${Math.round(s.damage * 100)}% dmg) and limping NE toward Kola (${s.withdrawTurnsLeft} turns to clear AO).`);
          }
        }
      }

      if (liveCount(tf.ships) === 0) continue;
      // Steam underway task force realistic distance along vector to its destination (~16-18 kt × stepHours)
      const dx = tf.destX - tf.x;
      const dy = tf.destY - tf.y;
      const remDist = Math.hypot(dx, dy);
      if (remDist > 50) {
        const steamDist = (tf.speedKt ?? (tf.role === 'amphibious' ? 16 : 18)) * 1852 * stepHours;
        const moveFrac = Math.min(1, steamDist / remDist);
        tf.x = Math.round(tf.x + dx * moveFrac);
        tf.y = Math.round(tf.y + dy * moveFrac);
      }
      if (tf.role !== 'carrier' && Math.hypot(tf.destX - tf.x, tf.destY - tf.y) <= 12_000) tf.anchored = true;

      if (tf.role === 'amphibious' && tf.nextOffloadHour !== null && c.elapsedHours >= tf.nextOffloadHour) {
        const res = offloadAmphibiousWave(c, tf);
        if (res.landingCraftLeft > 0) {
          events.push(
            tf.offloadWaves === 1
              ? `AMPHIBIOUS LANDING AT HORNAFJÖRÐUR (BIHN): ${res.landingCraftLeft} Alligator/Ropucha/Aist/Ondatra craft put the 61st Naval Infantry Brigade (${res.unitsAdded} troop & vehicle units) ashore! Zero NATO ground forces oppose their push toward Reykjavík!`
              : `FOLLOW-ON LANDING WAVE #${tf.offloadWaves}: Surviving landing craft (${res.landingCraftLeft} afloat) offloaded +${res.unitsAdded} fresh Naval Infantry & armour units at Hornafjörður!`,
          );
        } else {
          events.push('Soviet amphibious offload HALTED — all 37th Division landing ships & craft were sunk offshore!');
        }
      }
    }

    // (c) Transatlantic Ordnance Resupply, UK Airframe Replacement & HAS Battle-Damage Repairs
    if (c.squadron.maintenanceQueue && c.squadron.maintenanceQueue.length > 0) {
      const stillInMaint = [];
      for (const mq of c.squadron.maintenanceQueue) {
        if (c.elapsedHours >= mq.readyAtHour) {
          c.squadron.airframesAvailable = Math.min(c.squadron.airframesMax, c.squadron.airframesAvailable + 1);
          events.push(`MAINTENANCE COMPLETE: ${mq.callsign} repaired and returned to Keflavík flight line (${c.squadron.airframesAvailable}/${c.squadron.airframesMax} ready).`);
        } else {
          stillInMaint.push(mq);
        }
      }
      c.squadron.maintenanceQueue = stillInMaint;
    }
    const maintCap = Math.max(1, c.squadron.airframesMax - (c.squadron.maintenanceQueue?.length ?? 0));
    if (c.elapsedHours >= c.squadron.nextReplacementHour) {
      c.squadron.nextReplacementHour = c.elapsedHours + 12;
      const bikfOpen = c.airfields.some((a) => a.id === 'BIKF' && a.owner === 'nato' && a.operational);
      if (bikfOpen) {
        if (c.ordnanceDepot) {
          const d = c.ordnanceDepot;
          const before = { ...d };
          d.seaEagle = Math.min(32, d.seaEagle + 6);
          d.alarm = Math.min(32, d.alarm + 8);
          d.paveway = Math.min(32, d.paveway + 8);
          d.maverick = Math.min(56, d.maverick + 16);
          d.bl755 = Math.min(64, d.bl755 + 16);
          d.mc1000 = Math.min(80, d.mc1000 + 20);
          d.skyflash = Math.min(32, d.skyflash + 8);
          d.aim9l = Math.min(48, d.aim9l + 12);
          d.redTop = Math.min(24, d.redTop + 6);
          // With transports lost, less gets through.
          const share = airliftShare(c);
          if (share < 1) {
            for (const k of Object.keys(d) as Array<keyof OrdnanceDepot>) d[k] = Math.round(before[k] + (d[k] - before[k]) * share);
          }
          events.push(
            share > 0
              ? `TRANSATLANTIC AIRLIFT (C-141B / VC10)${share < 1 ? `, at ${Math.round(share * 100)}% strength` : ''}: Keflavík Ordnance Depot restocked (${d.seaEagle} Sea Eagle, ${d.alarm} ALARM, ${d.paveway} Paveway II, ${d.aim9l} AIM-9L).`
              : 'NO TRANSATLANTIC AIRLIFT: every transport has been lost. Nothing reached Keflavík.',
          );
        }
        if (c.squadron.airframesAvailable < maintCap) {
          c.squadron.airframesAvailable++;
          events.push(`UK FERRY REPLACEMENT: +1 BAC TSR-2 arrived at Keflavík from RAF Coningsby (${c.squadron.airframesAvailable}/${c.squadron.airframesMax} airframes ready).`);
        }
      }
    }

    // (d) Dynamic NATO Emergency Ground Relief Milestone (starts strictly at 0 ground forces; ETA responds to player strikes!)
    c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
    if (!c.natoReliefArrived && c.elapsedHours >= c.natoReliefEtaHour && c.status === 'active') {
      c.natoReliefArrived = true;
      events.push('USAF 57th FIS F-15C Eagles have flown in to Keflavík and take over the air patrol.');
      const reliefStrength = c.natoAirSuperiorityPct >= 65 ? 38 : c.natoAirSuperiorityPct >= 48 ? 28 : 20;
      for (const f of c.fronts) f.natoStrength = reliefStrength;
      spawnNatoReliefFormations(c, false);
      events.push(`T+${c.elapsedHours}h MILESTONE — EMERGENCY NATO AIRLIFT: UK Royal Marine & USMC anti-tank companies landed at Keflavík via C-141B/VC10 (NATO Ground Strength: ${reliefStrength}% — boosted by ${c.natoAirSuperiorityPct}% NATO air superiority)!`);
      strategicImpacts.push(`NATO Marine Relief arrived at T+${c.elapsedHours}h with ${reliefStrength}% blocking strength!`);
    } else if (c.natoReliefArrived && c.elapsedHours >= c.natoReliefEtaHour + 24 && c.elapsedHours < c.natoReliefEtaHour + 27) {
      const addStr = c.natoAirSuperiorityPct >= 60 ? 30 : 20;
      for (const f of c.fronts) f.natoStrength = Math.min(70, f.natoStrength + addStr);
      spawnNatoReliefFormations(c, true);
      events.push(`T+${c.elapsedHours}h MILESTONE — NATO BRIGADE AIRLIFT: Second wave of NATO mechanized reinforcements deployed outside Reykjavík (+${addStr}% ground strength)!`);
    }

    // (e) Allied NATO Counter-Strikes (unlocked by player smashing Soviet SAM/air threats!) & Wartime Friction
    const liraAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-balzam' && !s.destroyed));
    // Allied strike jets only come once the relief has.
    if (c.natoReliefArrived && c.natoAirSuperiorityPct >= 55 && c.status === 'active') {
      // Because the player broke the Soviet air/SAM umbrella, allied strike jets can safely hit exposed targets.
      const exposedCol = c.formations.find((fm) => fm.faction === 'soviet' && fm.kind === 'armour-column' && liveCount(fm.units) > 0);
      if (exposedCol && rng.chance(0.45 * diff.alliedSkill)) {
        const victim = exposedCol.units.find((u) => !u.destroyed);
        if (victim) {
          victim.destroyed = true;
          events.push(`ALLIED NATO SUPPORT (${c.natoAirSuperiorityPct}% Air Sup.): With Soviet SAM/carrier cover degraded, RAF Buccaneers struck ${exposedCol.name}, destroying 1× ${victim.typeId.toUpperCase()}!`);
        }
      }
    }
    const roll = rng.next();
    if (liraAlive && roll < 0.20 * diff.lethalityScale) {
      const activeF = c.fronts.find((f) => f.active);
      if (activeF) activeF.progressPct = Math.min(97, activeF.progressPct + 3);
      luckEvent = 'BAD LUCK / SIGINT LEAK: Balzam AGI Lira intercepted NATO Keflavík scramble nets, letting Soviet columns push ahead through low cloud (+3% advance).';
      events.push(luckEvent);
    } else if (roll < 0.38) {
      const escortTarget = c.taskForces
        .flatMap((tf) => tf.ships)
        .find((s) => !s.destroyed && (s.typeId === 'ship-krivak' || s.typeId === 'ship-kashin' || s.typeId === 'ship-ondatra'));
      if (escortTarget && rng.chance((c.natoAirSuperiorityPct >= 55 ? 0.6 : 0.4) * diff.alliedSkill)) {
        escortTarget.destroyed = true;
        luckEvent = `FORTUNE OF WAR: Royal Navy submarine HMS Trafalgar penetrated the outer screen and torpedoed ${escortTarget.hullName ?? escortTarget.typeId}!`;
        events.push(luckEvent);
      }
    } else if (roll > 0.80) {
      luckEvent = 'BAD LUCK: Heavy North Atlantic squalls slowed Keflavík turnaround crews while Soviet engineers cleared roadblocks ahead of their spearhead.';
      events.push(luckEvent);
    }
  }
  c.lastLuckNote = luckEvent;

  // 4. ADVANCE SOVIET GROUND FRONTS & RESOLVE CONTESTED AIRFIELD SIEGES!
  const fighterAirhead = activeSovietFighterAirhead(c);
  const kievAlive = isKievAlive(c);

  // 4a. Advance any active contested airfield sieges (Akureyri BIAR etc.) before road movement
  for (const af of c.airfields) {
    if (af.owner !== 'contested') continue;
    const frontId = af.siegeAttackerFront ?? 'north';
    const attCols = c.formations.filter((f) => f.faction === 'soviet' && f.frontId === frontId && f.kind === 'armour-column');
    const attLive = attCols.reduce((acc, f) => acc + liveCount(f.units), 0);
    if (attLive === 0) {
      af.owner = 'nato';
      af.siegeHoursLeft = null;
      af.siegeAttackerFront = null;
      events.push(`SIEGE LIFTED AT ${af.id}: Soviet spearhead shattered — NATO garrison retains ${af.name}!`);
      continue;
    }
    af.siegeHoursLeft = Math.max(0, (af.siegeHoursLeft ?? 0) - stepHours);
    if (af.siegeHoursLeft <= 0) {
      af.siegeHoursLeft = null;
      af.siegeAttackerFront = null;
      const defFm = c.formations.find((f) => f.id === `nato-sam-${af.id.toLowerCase()}`);
      if (defFm) for (const u of defFm.units) u.destroyed = true;
      spawnCapturedAirfieldFacilities(c, af, frontId, 'seized');
      af.stageNextHour = c.elapsedHours + 6; // Realistic 6h airhead prep before tactical ops
      events.push(`${af.name.toUpperCase()} (${af.id}) CAPTURED! Soviet column cleared NATO defenders after siege — ${af.id} is NO LONGER a friendly diversion airfield (VTA airhead staging in ~6h)!`);
      strategicImpacts.push(`${af.id} fell to Soviet forces after siege — diversion closed & forward Soviet staging underway.`);
    }
  }

  for (const front of c.fronts) {
    if (!front.active) continue;
    const columns = c.formations.filter((f) => f.faction === 'soviet' && f.frontId === front.id && f.kind === 'armour-column');
    const rate = computeFrontAdvanceRate(c, front, frontKillsThisTurn[front.id]);
    const spearheadUnits = rate.spearheadUnits;
    if (spearheadUnits > 0) {
      const push = rate.pushPct;
      front.progressPct = Math.min(100, front.progressPct + push);
      if (front.natoStrength > 0) {
        const artyFactor = rate.artilleryCount > 0 ? 0.28 : 0.14;
        front.natoStrength = Math.max(0, front.natoStrength - Math.round(spearheadUnits * artyFactor));
      }
      // Dynamic Airfield Siege & Capture along Northern Route: Akureyri (BIAR)
      if (front.id === 'north') {
        const biar = c.airfields.find((a) => a.id === 'BIAR');
        if (biar && biar.owner === 'nato') {
          const biarPct = routeProgressPctNear(front.route, biar.x, biar.y);
          if (front.progressPct >= biarPct) {
            front.progressPct = biarPct;
            const biarDef = c.formations.find((f) => f.id === 'nato-sam-biar');
            const defLive = biarDef ? liveCount(biarDef.units) : 0;
            if (defLive > 0 || front.natoStrength > 0) {
              biar.owner = 'contested';
              biar.siegeHoursLeft = 3;
              biar.siegeAttackerFront = 'north';
              events.push('AKUREYRI (BIAR) UNDER SIEGE! NATO Rapier/VADS garrison is delaying the Soviet Northern spearhead at the perimeter (~3h siege)!');
            } else {
              spawnCapturedAirfieldFacilities(c, biar, 'north', 'seized');
              biar.stageNextHour = c.elapsedHours + 6;
              events.push('AKUREYRI (BIAR) CAPTURED! Unopposed Soviet Northern column overran BIAR — Akureyri is NO LONGER a friendly diversion airfield!');
            }
          }
        }
      }
      const pos = frontPosition(front);
      for (const fm of columns) {
        fm.x = pos.x;
        fm.y = pos.y;
      }
      const distRvk = frontDistanceToReykjavikKm(front);
      const factorNote = rate.factors.length > 0 ? ` [${rate.factors.join(', ')}]` : '';
      events.push(
        `${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet spearhead (${spearheadUnits} units${factorNote}) ${push === 0 ? (rate.factors.includes('airfield-siege') ? 'PINNED IN SIEGE' : 'HELD by NATO Marines') : `advanced +${push}%`} near ${pos.sectorName} (${front.progressPct}% to Reykjavík, ${distRvk} km from city${front.natoStrength <= 0 ? ' — NO NATO ground opposition!' : ''}).`,
      );
    } else if (front.natoStrength > 0) {
      front.progressPct = Math.max(0, front.progressPct - 6);
      events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet spearhead DESTROYED — NATO Marines counter-advancing along highway!`);
    } else {
      events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet spearhead SHATTERED from the air — advance completely halted!`);
    }
  }

  // 4c. Advance or spawn Soviet rear-area Route 1 supply shuttles & align persistent NATO Marine blocking positions
  ensureSovietSupplyConvoys(c);
  if (c.natoReliefArrived) spawnNatoReliefFormations(c, false);

  // 5. Parallel AI Airspace & Off-Screen ATO Resolution (strictly accounted against persistent Soviet Air OOB!)
  if (standDown) {
    resolveOffscreenAtoTurn(c, buildTheaterAto(c), rng, events, strategicImpacts);
  } else {
    const bearAvail = c.sovietAir['tu-95'].available;
    const haveInterceptors = c.natoReliefArrived || c.natoAir!['lightning-f6'].available > 0;
    const bearKills = c.hostilitiesOpen && bearAvail > 0 && haveInterceptors && rng.chance(0.45 * diff.alliedSkill) ? deductSovietAircraft(c, 'tu-95', 1) : 0;
    if (bearKills > 0) {
      const who = !c.natoReliefArrived ? 'RAF BAC Lightning F.6 QRA' : c.natoAir!['lightning-f6'].available > 0 ? 'RAF BAC Lightning F.6 QRA & USAF 57th FIS F-15Cs' : 'USAF 57th FIS F-15Cs';
      events.push(`${who} intercepted and downed 1× Soviet Tu-95RTs Bear-D (${c.sovietAir['tu-95'].available} remaining in Kola AV-MF detachment).`);
    }
  }
  if (fighterAirhead) {
    events.push(`WARNING: Soviet ${fighterAirhead.id} airhead (${fighterAirhead.airheadStage.toUpperCase()}) is launching forward-staged tactical aircraft over Iceland!`);
  } else if (c.hostilitiesOpen) {
    const vtaAf = activeSovietAirhead(c);
    if (vtaAf) {
      events.push(`Soviet VTA Il-76MD & An-22 transports are flying supplies into ${vtaAf.id} — crater it before Kola fighters finish ferrying in!`);
    } else if (kievAlive) {
      events.push('All Soviet Icelandic airheads are cratered — only Kiev shipborne Yak-38Ms and Kola long-range bombers can reach Iceland!');
    } else {
      events.push('SOVIET ICELAND AIR POWER BROKEN: Carrier Kiev is SUNK and all Soviet airheads are offline — only distant Kola long-range bombers remain!');
    }
  }

  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  if (c.natoAirSuperiorityPct - prevAirSup >= 6) {
    strategicImpacts.push(`NATO Air Superiority rose ${prevAirSup}% → ${c.natoAirSuperiorityPct}%${c.natoAirSuperiorityPct >= 55 && c.natoReliefArrived ? ' (Allied NATO counter-strikes now active!)' : ''}.`);
  }

  // 6. Phase & Victory / Reykjavík Captured Check
  c.phase = c.turn <= 2 ? 1 : c.turn <= 5 ? 2 : c.turn <= 9 ? 3 : 4;

  const sovietShipsLeft = c.taskForces.reduce((a, tf) => a + liveCount(tf.ships), 0);
  const sovietCombatGroundLeft = c.formations
    .filter((f) => f.faction === 'soviet' && f.kind !== 'airfield')
    .reduce((a, f) => a + liveCount(f.units), 0);
  const landingCraftLeft = c.taskForces.find((t) => t.id === 'tf-deso')?.ships
    .filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length ?? 0;

  if (c.fronts.some((f) => f.progressPct >= 100)) {
    c.status = 'defeat';
    const birk = c.airfields.find((a) => a.id === 'BIRK');
    if (birk) { birk.owner = 'soviet'; birk.operational = false; }
    c.statusReason = 'Soviet troops and armour captured Reykjavík (BIRK). Operation Last Watch ordered — take off from Keflavík and head West to Greenland!';
  } else if ((c.turn >= 4 && landingCraftLeft === 0 && sovietCombatGroundLeft === 0) || (sovietShipsLeft === 0 && sovietCombatGroundLeft === 0)) {
    c.status = 'victory';
    c.statusReason = 'NATO VICTORY! High-tempo TSR-2 sorties shattered the Soviet landing craft and ground columns before they could reach Reykjavík. Surviving Northern Fleet warships have withdrawn northeast.';
  }

  const outcome: TurnDebrief['outcome'] = standDown
    ? 'PARTIAL'
    : airframeLost
      ? 'FAILED'
      : (report.kind === 'RECON' && report.reconConfirmed) || airfieldsDisabledNow > 0 || totalDestroyed + shipsCrippled >= 2
        ? 'SUCCESS'
        : totalDestroyed >= 1 || shipsCrippled >= 1 || report.reconConfirmed
          ? 'PARTIAL'
          : 'FAILED';

  if (!standDown) {
    c.consecutiveFailures = outcome === 'FAILED' ? (c.consecutiveFailures ?? 0) + 1 : 0;
  }

  const storyRes = evaluateStoryEvents(c, report, outcome, rng);
  if (storyRes.theaterEvents.length > 0) events.push(...storyRes.theaterEvents);
  if (storyRes.strategicImpacts.length > 0) strategicImpacts.push(...storyRes.strategicImpacts);

  const maxFront = Math.max(...c.fronts.map((f) => f.progressPct));
  const defaultNarrativeDispatch = c.status === 'victory'
    ? 'REYKJAVÍK SAVED — THE GIUK LINE HELD. With Soviet landing craft sunk and every mechanized column broken from the air, Moscow called off the invasion and recalled the Northern Fleet.'
    : c.status === 'defeat'
      ? 'REYKJAVÍK HAS FALLEN — EVACUATE WEST TO GREENLAND. Soviet tanks have entered Reykjavík. Operation Last Watch is in effect: launch from Keflavík runway and head West out to sea toward Greenland.'
      : standDown
        ? 'SQUADRON STAND-DOWN (+3h). Keflavík ground crews turned aircraft and completed repairs while transatlantic airlift and Soviet theater clocks advanced.'
        : completedTurn === 1
          ? 'SCENARIO HOT — THEY DID NOT TURN AROUND AT 12 NM! Soviet VDV have seized Egilsstaðir (BIEG) and Northern Fleet cruisers are anchoring inside Icelandic waters. What-if 1986 TSR-2 Anti-Ship strikes are authorized immediately!'
          : maxFront >= 75
            ? 'REYKJAVÍK IN MORTAL DANGER. Soviet armour is closing on Selfoss, Borgarnes, and the mountain passes guarding Reykjavík. Every 3-hour TSR-2 surge sortie now decides the capital.'
            : outcome === 'FAILED'
              ? 'THE ADVANCE CONTINUES UNOPPOSED. With no NATO army on the ground, our last sortie coming up short let Soviet forces push closer to Reykjavík.'
              : airfieldsDisabledNow > 0
                ? 'SOVIET AIRHEAD CRATERED. VTA supply airlifts are halted and forward-staged MiGs/Su-27s are grounded for hours while Soviet engineers scramble to patch the runway.'
                : 'HIGH-TEMPO DEFENSE HOLDING. Every sunken landing craft and shattered armoured vehicle buys Reykjavík precious hours.';
  const narrativeDispatch = c.status === 'active' && storyRes.narrativeOverride
    ? storyRes.narrativeOverride
    : defaultNarrativeDispatch;

  const debrief: TurnDebrief = {
    turnCompleted: completedTurn,
    day: completedDay,
    clockLabel: prevClock.full,
    missionTitle: report.missionId,
    outcome,
    playerSummary: standDown
      ? 'Squadron stood down +3h for weather / turnaround; theater clock, repairs, and logistics advanced.'
      : report.capturedAtAirfield
        ? `Aircraft landed at Soviet-captured ${report.capturedAtAirfield} and was lost. Reserve airframe assigned.`
        : report.playerCrashed
          ? 'Your aircraft was lost on sortie. Reserve airframe assigned for next turn.'
          : report.kind === 'RECON' && report.reconConfirmed
            ? `200 NM shadowing overflight complete${report.landedAtAirfield ? ` (recovered at ${report.landedAtAirfield})` : ''}! Loaded LST decks confirmed — and the fleet did NOT turn around at 12 NM!`
            : `Sortie complete${report.landedAtAirfield ? ` (recovered at ${report.landedAtAirfield})` : ''}: ${shipsKilled} ships sunk${shipsCrippled > 0 ? `, ${shipsCrippled} capital ship${shipsCrippled > 1 ? 's' : ''} burning & withdrawing` : ''}, ${samsKilled} SAM/radars, ${vehiclesKilled} ground/airfield targets destroyed.`,
    narrativeDispatch,
    luckEvent,
    destroyedCount: totalDestroyed,
    theaterEvents: events,
    strategicImpacts,
    ...(storyRes.triggered.length > 0 ? { storyEventsTriggered: storyRes.triggered } : {}),
  };
  c.lastDebrief = debrief;
  const histEntries = standDown
    ? [`${nextClock.dateLabel} ${nextClock.zuluTime}: STAND-DOWN (+3h) — ${events[0] ?? 'Theater clock advanced 3 hours.'}`]
    : (events.length > 0
        ? events.slice(0, 3).map((ev) => `${nextClock.dateLabel} ${nextClock.zuluTime}: ${ev}`)
        : [`${nextClock.dateLabel} ${nextClock.zuluTime}: ${debrief.playerSummary}`]);
  c.history = [...histEntries, ...c.history].slice(0, 32);
  return c;
}
