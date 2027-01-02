import type { GeneratedMission } from '../campaign/engine';
import { isIdleBridge } from '../sim';
import type { CombatTarget, GroundTarget, NavigatorView, Vec3 } from '../sim';
import type { PlannedWaypoint } from './routePlan';

// Pure Strike Fighters 2–style Next-Waypoint resolver for Easy / Arcade 3D waypoint markers.
// Always produces a single clear active waypoint (Target / Soviet Flagship -> Home Airfield RTB)
// so the on-screen diamond, edge arrow, and nav cue automatically advance the moment the mission
// objective is accomplished.

export interface NextWaypoint {
  kind: 'flagship' | 'target' | 'range' | 'home';
  label: string;
  pos: Vec3;
  color: string;
  /** True once the sortie's primary objective is accomplished and the waypoint has advanced to RTB. */
  objectiveComplete: boolean;
}

export interface WaypointQuery {
  playerPos: Vec3;
  homeAirfield: { id: string; name: string; x: number; y: number };
  groundAt: (x: number, y: number) => number;
  mission: GeneratedMission | null;
  hostilitiesOpen: boolean;
  reconConfirmed: boolean;
  groundTargets: ReadonlyArray<GroundTarget>;
  airTargets: ReadonlyArray<CombatTarget>;
  designatedAirId: string | null;
  hasAgOrdnance: boolean;
  rangeEnabled: boolean;
  /** Units NATO has not located: steering leads to the reported area until one of them is found. */
  hidden?: (uid: string) => boolean;
  /** Optional pilot-edited flight plan waypoints from the Mission Briefing interactive map. */
  customWaypoints?: ReadonlyArray<PlannedWaypoint>;
  /** NATO troops who have asked for help, last on the list. */
  help?: { x: number; y: number; label: string } | null;
  /** Where the crew has been sent, before anything on the route: a place, or home. */
  sent?: { x: number; y: number; name: string } | 'home' | null;
}

/** Priority order for identifying the Soviet flagship / highest-value ship in a naval task force. */
const FLAGSHIP_PRIORITY: ReadonlyArray<string> = [
  'okp-murmansk',
  'kug-kirov',
  'kpug-kiev',
  'kug-ustinov',
  'deso-tortsev',
];

/** Fighter sweep: Soviet fighters this far from the patrol area still count as the patrol to be cleared. */
export const SWEEP_AREA_RADIUS_M = 110_000;
/** A fighter that has followed the player out of the area is still part of the fight. */
const SWEEP_PURSUIT_RADIUS_M = 60_000;

/**
 * The live Soviet fighters of a sweep's patrol, nearest to the player first, with the radar-designated one always leading.
 * Transports and bombers are not part of the patrol: only aircraft that fight (have fighter AI) count.
 */
export function sweepBandits(m: GeneratedMission, q: Pick<WaypointQuery, 'airTargets' | 'playerPos' | 'designatedAirId'>): CombatTarget[] {
  const range = (t: CombatTarget): number => Math.hypot(t.entity.pos.x - q.playerPos.x, t.entity.pos.y - q.playerPos.y);
  const out = q.airTargets.filter(
    (t) => t.team === 'red' && !t.calledDead && !t.down && !t.fall && Boolean(t.fighterAi)
      && (Math.hypot(t.entity.pos.x - m.targetX, t.entity.pos.y - m.targetY) <= SWEEP_AREA_RADIUS_M || range(t) <= SWEEP_PURSUIT_RADIUS_M),
  );
  return out.sort((a, b) => Number(b.id === q.designatedAirId) - Number(a.id === q.designatedAirId) || range(a) - range(b));
}

const GOLD = '#ffd24a';
const GREEN = '#7dff8a';
const RED_ORANGE = '#ff8a5b';

const shortName = (name: string): string => name.split(' — ')[0]!.replace(/\s*\([^)]*\)$/, '').trim();

/** The target has only been reported, and nobody has found it yet. */
const stillSearching = (m: GeneratedMission, ground: ReadonlyArray<GroundTarget>, hidden?: (uid: string) => boolean): boolean =>
  Boolean(m.approximate && hidden && ground.some((g) => !g.destroyed && hidden(g.uid) && Math.hypot(g.pos.x - m.targetX, g.pos.y - m.targetY) <= 28_000));

/** Find the live Soviet flagship (or primary objective ground target) closest to a campaign mission objective. */
export function findPrimaryObjectiveTarget(
  mission: GeneratedMission,
  groundTargets: ReadonlyArray<GroundTarget>,
  hidden?: (uid: string) => boolean,
): GroundTarget | null {
  if (mission.dmpiUid) {
    const exactDmpi = groundTargets.find((g) => !g.destroyed && !g.type.scoring && g.uid === mission.dmpiUid);
    if (exactDmpi) return exactDmpi;
  }
  const maxDistM = 28_000;
  const inArea = groundTargets.filter(
    (g) => !g.destroyed && !g.type.scoring && !isIdleBridge(g) && Math.hypot(g.pos.x - mission.targetX, g.pos.y - mission.targetY) <= maxDistM,
  );
  if (inArea.length === 0 || stillSearching(mission, inArea, hidden)) return null;

  // 1. Naval missions (Turn 1 RECON overflight & ANTI-SHIP): lock onto the task force's Soviet flagship!
  //    Prefer ships belonging to the mission's assigned task force (`focusId`: tf-kug -> kug-*, tf-kpug -> kpug-*, tf-deso -> deso-/okp-).
  if (mission.kind === 'RECON' || mission.kind === 'ANTI-SHIP') {
    const tfMatches = inArea.filter((g) => {
      if (mission.focusId === 'tf-kug') return g.uid.startsWith('kug-');
      if (mission.focusId === 'tf-kpug') return g.uid.startsWith('kpug-');
      if (mission.focusId === 'tf-deso') return g.uid.startsWith('deso-') || g.uid.startsWith('okp-');
      return true;
    });
    const pool = tfMatches.length > 0 ? tfMatches : inArea;
    for (const uid of FLAGSHIP_PRIORITY) {
      const hit = pool.find((g) => g.uid === uid);
      if (hit) return hit;
    }
    const cruiserOrCarrier = pool.find((g) =>
      g.type.id === 'ship-kirov' || g.type.id === 'ship-kiev' || g.type.id === 'ship-slava' || g.type.id === 'ship-sverdlov',
    );
    if (cruiserOrCarrier) return cruiserOrCarrier;
  }

  // 2. Airfield Strike (OCA): prioritize runway then fuel depot.
  if (mission.kind === 'AIRFIELD-STRIKE') {
    const rwy = inArea.find((g) => g.uid.endsWith('-rwy') || g.type.kind === 'runway');
    if (rwy) return rwy;
    const pol = inArea.find((g) => g.uid.endsWith('-pol'));
    if (pol) return pol;
  }

  // 3. SEAD: prioritize live SAM launchers and radar emitters.
  if (mission.kind === 'SEAD') {
    const sam = inArea.find((g) => g.type.kind === 'sam' || g.type.kind === 'radar');
    if (sam) return sam;
  }

  // Fallback: closest live target to the objective center.
  return inArea.reduce((a, b) =>
    Math.hypot(a.pos.x - mission.targetX, a.pos.y - mission.targetY) <=
    Math.hypot(b.pos.x - mission.targetX, b.pos.y - mission.targetY)
      ? a
      : b,
  );
}

/** Required horizontal distance (m) to confirm a RECON overflight. Turn 1 peacetime shadowing requires an actual flagship overflight! */
export function reconOverflightRadiusM(hostilitiesOpen: boolean, radarMode: string): { visualM: number; radarM: number } {
  if (!hostilitiesOpen) {
    // Turn 1 peacetime photo overflight: fly right over the Soviet flagship (~2.2 NM) so the mission completes on overflight!
    return { visualM: 4_000, radarM: 4_000 };
  }
  return { visualM: 18_000, radarM: radarMode === 'SEA' ? 28_000 : 18_000 };
}

/**
 * Resolve the single active SF2-style Next Waypoint:
 *  - Campaign Turn 1 RECON: points to the Soviet Flagship (Murmansk) until overflown & confirmed, then points to Home Airfield (BIKF).
 *  - Campaign Strike / Anti-Ship / SEAD / OCA: points to the live primary objective target until destroyed (or hits scored & ordnance expended), then Home Airfield.
 *  - Free Flight: points to active hostile air target (if any), else Weapons Range (while carrying A/G ordnance), else Home Airfield.
 */
export function resolveNextWaypoint(q: WaypointQuery): NextWaypoint {
  const homeZ = Math.max(0, q.groundAt(q.homeAirfield.x, q.homeAirfield.y)) + 80;
  const homeWp = (objectiveComplete: boolean): NextWaypoint => ({
    kind: 'home',
    label: `RTB ${q.homeAirfield.id} (${q.homeAirfield.name})`,
    pos: { x: q.homeAirfield.x, y: q.homeAirfield.y, z: homeZ },
    color: GREEN,
    objectiveComplete,
  });

  if (q.mission) {
    const m = q.mission;
    if (m.kind === 'EVACUATION') {
      return {
        kind: 'target',
        label: 'EVAC WEST → GREENLAND (DENMARK STRAIT)',
        pos: { x: m.targetX, y: m.targetY, z: 1800 },
        color: GREEN,
        objectiveComplete: false,
      };
    }
    if (m.kind === 'FIGHTER-SWEEP') {
      const bandit = sweepBandits(m, q)[0];
      // Complete once the patrol area holds no live fighter and at least one Soviet fighter has gone down.
      if (!bandit && q.airTargets.some((t) => t.team === 'red' && Boolean(t.fighterAi) && (Boolean(t.calledDead) || t.down || Boolean(t.fall)))) return homeWp(true);
      return {
        kind: 'target',
        label: bandit ? `SWEEP · ${bandit.data.name}` : `SWEEP · ${m.targetName}`,
        pos: bandit ? { ...bandit.entity.pos } : { x: m.targetX, y: m.targetY, z: 7600 },
        color: RED_ORANGE,
        objectiveComplete: false,
      };
    }
    const primary = findPrimaryObjectiveTarget(m, q.groundTargets, q.hidden);

    if (m.kind === 'RECON') {
      if (q.reconConfirmed) return homeWp(true);
      if (primary) {
        const isFlagship = FLAGSHIP_PRIORITY.includes(primary.uid) || primary.type.kind === 'ship';
        const nm = shortName(primary.type.name);
        return {
          kind: isFlagship ? 'flagship' : 'target',
          label: isFlagship ? `SOVIET FLAGSHIP (${nm})` : `RECON · ${nm}`,
          pos: { x: primary.pos.x, y: primary.pos.y, z: primary.pos.z + 45 },
          color: GOLD,
          objectiveComplete: false,
        };
      }
      return {
        kind: 'flagship',
        label: `RECON · ${m.targetName}`,
        pos: { x: m.targetX, y: m.targetY, z: Math.max(0, q.groundAt(m.targetX, m.targetY)) + 120 },
        color: GOLD,
        objectiveComplete: false,
      };
    }

    // Combat strike missions: complete when no objective targets survive, or kills were scored and A/G weapons are Winchester.
    const destroyedInArea = q.groundTargets.some(
      (g) => g.destroyed && !g.type.scoring && !isIdleBridge(g) && Math.hypot(g.pos.x - m.targetX, g.pos.y - m.targetY) <= 28_000,
    );
    if (!primary && stillSearching(m, q.groundTargets, q.hidden)) {
      return {
        kind: 'target',
        label: `SEARCH · ${m.targetName}`,
        pos: { x: m.targetX, y: m.targetY, z: Math.max(0, q.groundAt(m.targetX, m.targetY)) + 120 },
        color: RED_ORANGE,
        objectiveComplete: false,
      };
    }
    const objectiveComplete = !primary || (destroyedInArea && !q.hasAgOrdnance);
    if (objectiveComplete) return homeWp(true);

    const isShip = primary.type.kind === 'ship';
    const nm = shortName(primary.type.name);
    return {
      kind: isShip && FLAGSHIP_PRIORITY.includes(primary.uid) ? 'flagship' : 'target',
      label: isShip && FLAGSHIP_PRIORITY.includes(primary.uid)
        ? `SOVIET FLAGSHIP (${nm})`
        : `${m.kind} · ${nm}`,
      pos: { x: primary.pos.x, y: primary.pos.y, z: primary.pos.z + 35 },
      color: RED_ORANGE,
      objectiveComplete: false,
    };
  }

  // Free Flight: hostile air target -> Weapons Range (if armed A/G) -> Home Airfield.
  const hostiles = q.airTargets.filter((t) => !t.down && !t.fall && t.team !== 'blue');
  if (hostiles.length > 0) {
    const picked = hostiles.find((t) => t.id === q.designatedAirId) ?? hostiles[0]!;
    return {
      kind: 'target',
      label: `INTERCEPT · ${picked.data.name}`,
      pos: { ...picked.entity.pos },
      color: RED_ORANGE,
      objectiveComplete: false,
    };
  }

  if (q.rangeEnabled && q.hasAgOrdnance) {
    const rangeLive = q.groundTargets.some((g) => !g.destroyed && !g.type.scoring && !isIdleBridge(g));
    if (rangeLive) {
      return {
        kind: 'range',
        label: 'WEAPONS RANGE',
        pos: { x: 1000, y: -9000, z: Math.max(0, q.groundAt(1000, -9000)) + 60 },
        color: GOLD,
        objectiveComplete: false,
      };
    }
  }

  return homeWp(true);
}

export interface RouteWaypoint extends NextWaypoint {
  /** 1-based steerpoint number in the flight route (WP 1, WP 2, ...). */
  index: number;
  total: number;
  code: string;
}

export interface DiversionAirfield {
  id: string;
  name: string;
  x: number;
  y: number;
}

/**
 * Build the full ordered steerpoint list for manual waypoint cycling (`W` / `Shift+W`).
 * Keeps live ship/bandit coordinates fresh on every query so cycling back to a moving target
 * always tracks its current position.
 */
export function buildWaypointRoute(
  q: WaypointQuery,
  alternates: ReadonlyArray<DiversionAirfield> = [],
): RouteWaypoint[] {
  const CYAN = '#7cc4ff';
  const raw: Array<NextWaypoint & { code: string }> = [];
  const homeZ = Math.max(0, q.groundAt(q.homeAirfield.x, q.homeAirfield.y)) + 80;
  const homeEntry = (complete: boolean): NextWaypoint & { code: string } => ({
    kind: 'home',
    code: 'RTB',
    label: `RTB ${q.homeAirfield.id} (${q.homeAirfield.name})`,
    pos: { x: q.homeAirfield.x, y: q.homeAirfield.y, z: homeZ },
    color: GREEN,
    objectiveComplete: complete,
  });

  if (q.mission) {
    const m = q.mission;
    if (m.kind === 'EVACUATION') {
      raw.push({
        kind: 'target',
        code: 'EVAC',
        label: 'EVAC WEST → GREENLAND (DENMARK STRAIT)',
        pos: { x: m.targetX, y: m.targetY, z: 1800 },
        color: GREEN,
        objectiveComplete: false,
      });
      raw.push(homeEntry(false));
      const total = raw.length;
      return raw.map((wp, idx) => ({ ...wp, index: idx + 1, total }));
    }
    // A fighter sweep is aimed at aircraft: its target steerpoint follows the nearest live patrol fighter and ignores what is on the ground.
    const isSweep = m.kind === 'FIGHTER-SWEEP';
    const bandit = isSweep ? sweepBandits(m, q)[0] : undefined;
    const primary = isSweep ? null : findPrimaryObjectiveTarget(m, q.groundTargets, q.hidden);
    const tgtPos: Vec3 = bandit
      ? { ...bandit.entity.pos }
      : primary
        ? { x: primary.pos.x, y: primary.pos.y, z: primary.pos.z + 40 }
        : { x: m.targetX, y: m.targetY, z: isSweep ? 7600 : Math.max(0, q.groundAt(m.targetX, m.targetY)) + 120 };
    const isFlagship = primary ? (FLAGSHIP_PRIORITY.includes(primary.uid) || (primary.type.kind === 'ship' && m.kind === 'RECON')) : m.kind === 'RECON';
    const tgtLabel = bandit
      ? `SWEEP · ${bandit.data.name}`
      : primary
        ? (isFlagship ? `SOVIET FLAGSHIP (${shortName(primary.type.name)})` : `${m.kind} · ${shortName(primary.type.name)}`)
        : `${m.kind} · ${m.targetName}`;

    if (q.customWaypoints && q.customWaypoints.length >= 2) {
      // Honor the pilot's customized briefing route (skipping initial departure point so WP 1 is the first en-route steerpoint).
      for (const cw of q.customWaypoints) {
        if (cw.kind === 'home') continue;
        if (cw.kind === 'target') {
          raw.push({
            kind: isFlagship ? 'flagship' : 'target',
            code: 'TGT',
            label: tgtLabel,
            pos: tgtPos,
            color: m.kind === 'RECON' ? GOLD : RED_ORANGE,
            objectiveComplete: false,
          });
        } else if (cw.kind === 'rtb') {
          const rtbZ = Math.max(0, q.groundAt(cw.x, cw.y)) + 80;
          raw.push({
            kind: 'home',
            code: 'RTB',
            label: `RTB ${cw.label}`,
            pos: { x: cw.x, y: cw.y, z: rtbZ },
            color: GREEN,
            objectiveComplete: true,
          });
        } else {
          const groundZ = Math.max(0, q.groundAt(cw.x, cw.y));
          const altM = cw.altitudeFt * 0.3048;
          const zM = cw.altitudeFt <= 2500 ? groundZ + altM : Math.max(groundZ + 300, altM);
          raw.push({
            kind: 'target',
            code: cw.code,
            label: `${cw.label} (${cw.altitudeFt >= 1000 ? `${Math.round(cw.altitudeFt / 1000)}k ft` : `${cw.altitudeFt} ft`})`,
            pos: { x: cw.x, y: cw.y, z: zM },
            color: cw.kind === 'ip' ? GOLD : CYAN,
            objectiveComplete: cw.kind === 'egress',
          });
        }
      }
    } else {
      // Default automatic route: IP -> Primary Objective -> RTB
      // The sweep's IP stays put (anchored on the patrol area) while the bandits move.
      const anchorX = isSweep ? m.targetX : tgtPos.x;
      const anchorY = isSweep ? m.targetY : tgtPos.y;
      const dx = q.homeAirfield.x - anchorX;
      const dy = q.homeAirfield.y - anchorY;
      const dist = Math.hypot(dx, dy);
      if (dist > 32_000) {
        const ipDist = 27_780; // 15 NM
        const ipX = anchorX + (dx / dist) * ipDist;
        const ipY = anchorY + (dy / dist) * ipDist;
        raw.push({
          kind: 'target',
          code: 'IP',
          label: `IP · 15 NM TO ${m.targetName.toUpperCase()}`,
          pos: { x: ipX, y: ipY, z: isSweep ? 7600 : Math.max(0, q.groundAt(ipX, ipY)) + 1200 },
          color: CYAN,
          objectiveComplete: false,
        });
      }

      raw.push({
        kind: isFlagship ? 'flagship' : 'target',
        code: 'TGT',
        label: tgtLabel,
        pos: tgtPos,
        color: m.kind === 'RECON' ? GOLD : RED_ORANGE,
        objectiveComplete: false,
      });

      raw.push(homeEntry(true));
    }

    // Add cycleable Secondary Target steerpoint (`W` in flight) when mission has a secondaryTarget
    const sec = m.secondaryTarget;
    const alreadyInCustom = Boolean(sec && q.customWaypoints?.some((cw) => Math.hypot(cw.x - sec.x, cw.y - sec.y) <= 3_000));
    if (sec && !alreadyInCustom) {
      const liveNearSec = q.groundTargets.find(
        (g) => !g.destroyed && !g.type.scoring && !isIdleBridge(g) && Math.hypot(g.pos.x - sec.x, g.pos.y - sec.y) <= 28_000,
      );
      const secPos: Vec3 = liveNearSec
        ? { x: liveNearSec.pos.x, y: liveNearSec.pos.y, z: liveNearSec.pos.z + 40 }
        : { x: sec.x, y: sec.y, z: Math.max(0, q.groundAt(sec.x, sec.y)) + 80 };
      raw.push({
        kind: 'target',
        code: '2ND',
        label: `2ND TGT · ${sec.name}`,
        pos: secPos,
        color: '#ffb84d',
        objectiveComplete: false,
      });
    }
  } else {
    // Free Flight route: Bandit (if any) -> Weapons Range (if active) -> Home Airfield
    const hostiles = q.airTargets.filter((t) => !t.down && !t.fall && t.team !== 'blue');
    if (hostiles.length > 0) {
      const picked = hostiles.find((t) => t.id === q.designatedAirId) ?? hostiles[0]!;
      raw.push({
        kind: 'target',
        code: 'CAP',
        label: `INTERCEPT · ${picked.data.name}`,
        pos: { ...picked.entity.pos },
        color: RED_ORANGE,
        objectiveComplete: false,
      });
    }
    if (q.rangeEnabled) {
      raw.push({
        kind: 'range',
        code: 'RNG',
        label: 'WEAPONS RANGE',
        pos: { x: 1000, y: -9000, z: Math.max(0, q.groundAt(1000, -9000)) + 60 },
        color: GOLD,
        objectiveComplete: false,
      });
    }
    raw.push(homeEntry(true));
  }

  // Add up to 2 friendly diversion airfields so pilots can steer to Reykjavík / Akureyri if low on fuel or damaged
  for (const alt of alternates) {
    if (alt.id === q.homeAirfield.id) continue;
    raw.push({
      kind: 'home',
      code: 'ALT',
      label: `DIVERT ${alt.id} (${alt.name})`,
      pos: { x: alt.x, y: alt.y, z: Math.max(0, q.groundAt(alt.x, alt.y)) + 80 },
      color: CYAN,
      objectiveComplete: true,
    });
    if (raw.length >= 7) break;
  }
  if (q.help) {
    raw.push({
      kind: 'target', code: 'HELP', label: q.help.label, color: GOLD, objectiveComplete: false,
      pos: { x: q.help.x, y: q.help.y, z: Math.max(0, q.groundAt(q.help.x, q.help.y)) + 60 },
    });
  }

  const total = raw.length;
  return raw.map((wp, idx) => ({ ...wp, index: idx + 1, total }));
}

/**
 * Resolve the active steerpoint, honoring a manual `selectedIndex` (0-based into `buildWaypointRoute`)
 * when the pilot has cycled waypoints with `W` / `Shift+W`, or falling back to automatic tactical progression
 * (`resolveNextWaypoint`) when `selectedIndex === null`.
 */
export function resolveActiveWaypoint(
  q: WaypointQuery,
  selectedIndex: number | null,
  alternates: ReadonlyArray<DiversionAirfield> = [],
): RouteWaypoint {
  const route = buildWaypointRoute(q, alternates);
  if (q.sent) {
    const home = route.find((wp) => wp.code === 'RTB');
    if (q.sent !== 'home') {
      const { x, y, name } = q.sent;
      return { kind: 'target', code: 'BACK', label: name.toUpperCase(), color: GOLD, objectiveComplete: false, index: 1, total: Math.max(1, route.length), pos: { x, y, z: Math.max(0, q.groundAt(x, y)) + 6_000 } };
    }
    if (home) return home;
  }
  if (selectedIndex !== null && route.length > 0) {
    const idx = ((selectedIndex % route.length) + route.length) % route.length;
    return route[idx]!;
  }
  const auto = resolveNextWaypoint(q);
  // Match the automatic waypoint into the route list so we get a clean "WP X/N" index
  const matchIdx = route.findIndex((wp) =>
    (auto.kind === 'home' && wp.code === 'RTB')
    || (auto.kind !== 'home' && (wp.code === 'TGT' || wp.code === 'CAP' || wp.code === 'RNG')),
  );
  if (matchIdx >= 0) {
    return { ...route[matchIdx]!, ...auto, index: matchIdx + 1, total: route.length };
  }
  return { ...auto, index: 1, total: Math.max(1, route.length), code: auto.kind === 'home' ? 'RTB' : 'TGT' };
}

/** Where the crew is on the briefed route while nobody picks points by hand: the corners before `leg` are behind them. */
export interface RouteProgress { leg: number }

/**
 * The point to fly to when the pilot leaves the route to the navigator: the corners of the briefed flight plan one after the other, the target, and
 * after the attack the way out and home. Corners that have been passed, skipped with Shift+N or flown wide of are left out.
 */
export function followRoute(q: WaypointQuery, progress: RouteProgress, alternates: ReadonlyArray<DiversionAirfield> = []): RouteWaypoint {
  const auto = resolveActiveWaypoint(q, null, alternates);
  const m = q.mission;
  if (q.sent) return auto;
  if (!m || m.kind === 'EVACUATION' || !q.customWaypoints || q.customWaypoints.length < 2) return auto;
  // Fighters near enough to fight are the next point, wherever the plan goes.
  if (m.kind === 'FIGHTER-SWEEP' && !auto.objectiveComplete) {
    const bandit = sweepBandits(m, q)[0];
    if (bandit && Math.hypot(bandit.entity.pos.x - q.playerPos.x, bandit.entity.pos.y - q.playerPos.y) < SWEEP_PURSUIT_RADIUS_M) return auto;
  }
  const route = buildWaypointRoute(q, alternates);
  const target = route.findIndex((w) => w.code === 'TGT');
  const home = route.findIndex((w) => w.code === 'RTB');
  if (target < 0) return auto;
  const out = !auto.objectiveComplete;
  const end = out ? target : home;
  const first = out ? 0 : target + 1;
  const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
  const me = q.playerPos;
  let leg = Math.max(progress.leg, first);
  if (out && target > 0 && dist(me, route[target]!.pos) <= dist(route[target - 1]!.pos, route[target]!.pos)) leg = target;
  for (; leg < end; leg++) {
    const at = route[leg]!.pos;
    const from = leg === 0 ? q.homeAirfield : route[leg - 1]!.pos;
    const past = (me.x - at.x) * (at.x - from.x) + (me.y - at.y) * (at.y - from.y) > 0;
    if (!past && dist(me, at) > 1_000) break;
  }
  progress.leg = Math.min(leg, end);
  return leg < end ? route[leg]! : auto;
}

/** Ground speed the crew will fly on a leg, and how far off the plan they may go to be on time, knots. */
const LEG_SPEED_KT = { min: 380, max: 600, attackExtra: 60 };
const KT = 0.514444;

/**
 * The speed for the leg to `wp`, m/s over the ground, and how late the target would be reached at the present speed (null: no time to keep).
 * `leftS`: time left until the time on target.
 */
export function legSpeed(route: readonly RouteWaypoint[], wp: RouteWaypoint, pos: { x: number; y: number }, groundSpeedMs: number, cruiseKt: number, leftS: number | null): { speedMs: number; lateS: number | null } {
  const target = route.findIndex((w) => w.code === 'TGT');
  const at = wp.index - 1;
  if (target < 0 || at > target) return { speedMs: cruiseKt * KT, lateS: null };
  const plan = (cruiseKt + (at === target ? LEG_SPEED_KT.attackExtra : 0)) * KT;
  if (leftS === null || leftS < 30) return { speedMs: plan, lateS: null };
  let left = Math.hypot(wp.pos.x - pos.x, wp.pos.y - pos.y);
  for (let i = at; i < target; i++) left += Math.hypot(route[i + 1]!.pos.x - route[i]!.pos.x, route[i + 1]!.pos.y - route[i]!.pos.y);
  return {
    // Early or not, nobody dawdles on the way from the IP to the target.
    speedMs: Math.max((at === target ? cruiseKt : LEG_SPEED_KT.min) * KT, Math.min(LEG_SPEED_KT.max * KT, left / leftS)),
    lateS: left / Math.max(groundSpeedMs, 100) - leftS,
  };
}

/** The active waypoint as the navigator talks about it. `after` is the next one of the route, when it is flown point by point. */
export function steerForNavigator(wp: RouteWaypoint, after?: RouteWaypoint): NavigatorView['steer'] {
  const at = { name: wp.label, x: wp.pos.x, y: wp.pos.y, done: wp.objectiveComplete };
  if (wp.code === 'RTB') return { ...at, kind: 'home' };
  if (wp.code === 'TGT' || wp.code === 'CAP' || wp.code === '2ND' || wp.code === 'HELP') return { ...at, kind: 'target' };
  return wp.code !== 'ALT' && wp.code !== 'RNG' && after ? { ...at, kind: 'turn', next: { x: after.pos.x, y: after.pos.y } } : { ...at, kind: 'other' };
}
