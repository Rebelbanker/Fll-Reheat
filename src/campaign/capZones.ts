import type { CampaignState, SovietCapZone } from './types';
import { natoSamsOf } from './startForces';
import { frontPosition } from './state';
import { fighterProgramme } from './fighterTasking';
import { kievJetsUp } from './sovietReaction';
import { theaterPackById } from './theaterPacks';

// Western NATO airfield SAM belt definitions and progressive Soviet CAP ring geometry.

/** Make sure that the NATO airfields' SAM batteries exist on both fresh and legacy saved campaigns. */
export function ensureWesternNatoSamDefenses(c: CampaignState): void {
  const pack = theaterPackById(c.packId);
  const existingIds = new Set(c.formations.map((f) => f.id));
  for (const fm of natoSamsOf(pack)) {
    if (existingIds.has(fm.id)) continue;
    // Don't spawn siege/beachhead NATO detachments if Soviets have already captured that airfield
    if ((fm.airfieldId === pack.siegeBase || fm.airfieldId === pack.beachheadBase) && c.airfields.find((a) => a.id === fm.airfieldId)?.owner === 'soviet') continue;
    c.formations.push(fm);
  }
}

/** Moves a place out of reach of the live NATO Hawk batteries, so that no Soviet patrol waits inside it. */
export function clearOfHawks(c: CampaignState): (x: number, y: number) => { x: number; y: number } {
  const liveNatoHawks: Array<{ x: number; y: number; safeClearM: number }> = [];
  for (const fm of c.formations) {
    if (fm.faction !== 'nato' || fm.kind !== 'sam-battery') continue;
    const hasRadar = fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-radar');
    const hasLauncher = fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-launcher');
    if (hasRadar && hasLauncher) {
      liveNatoHawks.push({ x: fm.x, y: fm.y, safeClearM: 62_000 }); // 40 km Hawk envelope + 22 km standoff margin
    }
  }

  return (x: number, y: number): { x: number; y: number } => {
    let cx = x;
    let cy = y;
    for (const h of liveNatoHawks) {
      const dx = cx - h.x;
      const dy = cy - h.y;
      const d = Math.hypot(dx, dy);
      if (d < h.safeClearM) {
        if (d > 1) {
          const push = h.safeClearM / d;
          cx = h.x + dx * push;
          cy = h.y + dy * push;
        } else {
          cx = h.x + h.safeClearM;
        }
      }
    }
    return { x: cx, y: cy };
  };
}

/** How far around its station a pair goes for somebody. */
const PATROL_RADIUS_M = 70_000;

/**
 * Where Soviet fighters are in the air now: Kiev's over the ship and the fleet beside it, and the pairs from the captured airfields over
 * whatever they have been sent to cover (fighterTasking.ts). A job that ends, a shut runway or a sunken Kiev takes its ring off the map.
 */
export function computeSovietCapZones(c: CampaignState): SovietCapZone[] {
  const zones: SovietCapZone[] = [];

  // 1. Shipborne Yak-38M Forger-A CAP — tight right over carrier Kiev & the naval task force!
  const kpug = c.taskForces.find((t) => t.role === 'carrier' && t.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed && !s.withdrawing));
  const yaksLeft = c.sovietAir ? (c.sovietAir['yak-38']?.available ?? 0) : 12;
  if (kpug && yaksLeft > 0 && kievJetsUp(c) > 0) {
    const kug = c.taskForces.find((t) => t.role === 'kug' && t.ships.some((s) => !s.destroyed));
    const deso = c.taskForces.find((t) => t.role === 'amphibious' && t.ships.some((s) => !s.destroyed));
    // Pre-hostilities: centered tightly on Kiev (~15 NM). Hot amphibious phase: covers Kiev & adjacent task force (~18 NM).
    let cx = kpug.x - 2_000;
    let cy = kpug.y;
    let radiusM = 28_000;
    if (c.hostilitiesOpen) {
      const mate = kug ?? deso;
      if (mate && Math.hypot(mate.x - kpug.x, mate.y - kpug.y) < 75_000) {
        cx = kpug.x * 0.62 + mate.x * 0.38;
        cy = kpug.y * 0.62 + mate.y * 0.38;
      }
      radiusM = 34_000; // ~18 NM tight carrier & task-force umbrella
    }
    zones.push({
      id: 'cap-carrier-yak38',
      label: c.hostilitiesOpen ? 'YAK-38M FLEET CAP' : 'YAK-38M CARRIER CAP',
      aircraftLabel: 'Yak-38M Forger',
      x: cx,
      y: cy,
      radiusM,
      tier: 'carrier',
    });
  }

  // 2. The pairs from the captured airfields, over what they are covering now.
  const pack = theaterPackById(c.packId);
  for (const p of fighterProgramme(c).patrols) {
    const field = c.airfields.find((a) => a.id === p.airfieldId);
    const name = c.sovietAir[p.aircraftId]!.label;
    zones.push({
      id: `cap-${p.job}-${p.airfieldId.toLowerCase()}-${zones.length}`,
      label: `${name.split(' ')[0]!.toUpperCase()} CAP`,
      aircraftLabel: name,
      x: p.x,
      y: p.y,
      radiusM: PATROL_RADIUS_M,
      tier: p.airfieldId === pack.siegeBase ? 'barrier' : field?.airheadStage === 'fighter-ops' ? 'forward' : 'ferry',
    });
  }

  return zones;
}

export interface AwacsOrbitPlan {
  label: string;
  x: number;
  y: number;
  headingDeg: number;
  legM: number;
  altM: number;
  /** Safe radar orbit radius around anchor (m) for Tactical Map visualization. */
  radiusM: number;
}

/**
 * Compute dynamic E-3A Sentry and A-50 Mainstay AEW orbit stations directly from the live campaign frontline,
 * airhead status, and surviving air inventory (Stage 2a): as Soviet columns push west (or fall back east),
 * both AWACS stations shift dynamically to stay safely outside hostile SAM/CAP envelopes.
 */
export function computeAwacsOrbits(c: CampaignState): { nato: AwacsOrbitPlan | null; soviet: AwacsOrbitPlan | null } {
  const pack = theaterPackById(c.packId);
  const activeFronts = c.fronts.filter((f) => f.active);
  const frontXs = activeFronts.map((f) => frontPosition(f).x);
  const westFrontX = frontXs.length > 0 ? Math.min(...frontXs) : 340_000;
  const eastFrontX = frontXs.length > 0 ? Math.max(...frontXs) : 340_000;

  const sovietAh = c.airfields.find(
    (a) => a.owner === 'soviet' && a.operational && (a.airheadStage === 'supplying' || a.airheadStage === 'fighter-ops'),
  );
  const siegeFighterOps = c.airfields.some(
    (a) => a.id === pack.siegeBase && a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops',
  );

  const natoAlive = (c.natoAir?.['e-3a']?.available ?? 1) > 0;
  const sovietAlive = (c.phase >= 2 || siegeFighterOps) && (c.sovietAir?.['a-50']?.available ?? 0) > 0;

  if (!pack.war.landing || (pack.mapId !== 'iceland' && pack.mapId !== 'oslo')) return orbitsBehind(c, natoAlive, sovietAlive);
  if (!pack.isIceland) {
    return {
      nato: natoAlive
        ? { label: 'MAGIC 01 (E-3A)', x: -78_000, y: 18_000, headingDeg: 10, legM: 55_000, altM: 9_200, radiusM: 32_000 }
        : null,
      soviet: sovietAlive
        ? { label: 'MAINSTAY 1 (A-50)', x: 88_000, y: -96_000, headingDeg: 25, legM: 55_000, altM: 9_400, radiusM: 40_000 }
        : null,
    };
  }

  const natoX = Math.max(-85_000, Math.min(72_000, westFrontX - 185_000));
  const nato: AwacsOrbitPlan | null = natoAlive
    ? { label: 'MAGIC 01 (E-3A)', x: Math.round(natoX), y: 112_000, headingDeg: 15, legM: 70_000, altM: 9_200, radiusM: 35_000 }
    : null;

  const kpug = c.taskForces.find((t) => t.role === 'carrier' && t.ships.some((s) => !s.destroyed && !s.withdrawing));
  const ahAnchorX = sovietAh ? sovietAh.x + 65_000 : kpug ? kpug.x + 55_000 : 410_000;
  const sovietX = Math.max(270_000, Math.min(540_000, Math.max(eastFrontX + 150_000, ahAnchorX)));
  const sovietY = siegeFighterOps ? 155_000 : 128_000;
  const soviet: AwacsOrbitPlan | null = sovietAlive
    ? { label: 'MAINSTAY 1 (A-50)', x: Math.round(sovietX), y: sovietY, headingDeg: 215, legM: 95_000, altM: 9_400, radiusM: 47_500 }
    : null;

  return { nato, soviet };
}

/** On any other ground: each side's radar aircraft on the far side of its own airfields, seen from the enemy. */
function orbitsBehind(c: CampaignState, natoAlive: boolean, sovietAlive: boolean): { nato: AwacsOrbitPlan | null; soviet: AwacsOrbitPlan | null } {
  const pack = theaterPackById(c.packId);
  const mean = (list: ReadonlyArray<{ x: number; y: number }>): { x: number; y: number } | null =>
    (list.length === 0 ? null : { x: list.reduce((n, p) => n + p.x, 0) / list.length, y: list.reduce((n, p) => n + p.y, 0) / list.length });
  const home = c.airfields.find((a) => a.id === pack.homeBase) ?? { x: 0, y: 0 };
  const red = mean(c.airfields.filter((a) => a.owner === 'soviet')) ?? mean(c.taskForces) ?? mean(c.formations.filter((f) => f.faction === 'soviet')) ?? { x: home.x + 200_000, y: home.y };
  const d = Math.max(1, Math.hypot(red.x - home.x, red.y - home.y));
  const ux = (red.x - home.x) / d;
  const uy = (red.y - home.y) / d;
  const across = ((Math.atan2(-uy, ux) * 180) / Math.PI + 360) % 360;
  const orbit = (label: string, from: { x: number; y: number }, m: number): AwacsOrbitPlan => (
    { label, x: Math.round(from.x + ux * m), y: Math.round(from.y + uy * m), headingDeg: Math.round(across), legM: 55_000, altM: 9_200, radiusM: 35_000 });
  return { nato: natoAlive ? orbit('MAGIC 01 (E-3A)', home, -45_000) : null, soviet: sovietAlive ? orbit('MAINSTAY 1 (A-50)', red, 60_000) : null };
}
