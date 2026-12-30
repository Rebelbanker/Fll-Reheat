import type { CampaignState, GroundFormation, SovietCapZone } from './types';
import { createOsloNatoSamFormations } from './osloTheater';
import { frontPosition } from './state';
import { kievJetsUp } from './sovietReaction';
import { theaterPackById } from './theaterPacks';

// Western NATO airfield SAM belt definitions and progressive Soviet CAP ring geometry.

/**
 * Build the authentic 1986 Western Iceland NATO Air Defence SAM belt:
 *  - Keflavík (BIKF): AN/MPQ-50 + 2× MIM-23B I-HAWK (40 km), 2× RAF Regiment Rapier FS.B2, M163 VADS, H-1 Radome
 *  - Reykjavík (BIRK): AN/MPQ-50 + 2× MIM-23B I-HAWK, Rapier, M163 VADS
 *  - Ísafjörður (BIIS, Westfjords): AN/MPQ-50 + MIM-23B I-HAWK, Rapier, M163 VADS
 *  - Akureyri (BIAR, North): Rapier + M163 VADS detachment (overrun if Soviet Northern column takes BIAR)
 */
export function createWesternNatoSamFormations(): GroundFormation[] {
  return [
    {
      id: 'nato-sam-bikf',
      name: 'Keflavík (BIKF) MIM-23 I-HAWK & Rapier Belt',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'south',
      airfieldId: 'BIKF',
      x: 4_500,
      y: -5_500,
      units: [
        { uid: 'nato-bikf-hawk-rdr', typeId: 'ihawk-radar', hullName: 'BIKF AN/MPQ-50 I-HAWK Radar', dx: 0, dy: 0, headingDeg: 85, destroyed: false },
        { uid: 'nato-bikf-hawk-1', typeId: 'ihawk-launcher', hullName: 'BIKF MIM-23B I-HAWK Alpha', dx: 110, dy: 95, headingDeg: 80, destroyed: false },
        { uid: 'nato-bikf-hawk-2', typeId: 'ihawk-launcher', hullName: 'BIKF MIM-23B I-HAWK Bravo', dx: 120, dy: -90, headingDeg: 95, destroyed: false },
        { uid: 'nato-bikf-rapier-1', typeId: 'rapier-launcher', hullName: 'BIKF RAF Regiment Rapier North', dx: -160, dy: 140, headingDeg: 65, destroyed: false },
        { uid: 'nato-bikf-rapier-2', typeId: 'rapier-launcher', hullName: 'BIKF RAF Regiment Rapier South', dx: -150, dy: -135, headingDeg: 110, destroyed: false },
        { uid: 'nato-bikf-vads-1', typeId: 'm163-vads', hullName: 'BIKF M163 VADS Perimeter', dx: -95, dy: 25, headingDeg: 90, destroyed: false },
        { uid: 'nato-bikf-radome', typeId: 'nato-radome', hullName: 'Rockville H-1 Iceland IADS Dome', dx: -240, dy: 60, headingDeg: 0, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-birk',
      name: 'Reykjavík (BIRK) MIM-23 I-HAWK & Rapier Battery',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'south',
      airfieldId: 'BIRK',
      x: 38_900,
      y: 20_700,
      units: [
        { uid: 'nato-birk-hawk-rdr', typeId: 'ihawk-radar', hullName: 'BIRK AN/MPQ-50 I-HAWK Radar', dx: 0, dy: 0, headingDeg: 85, destroyed: false },
        { uid: 'nato-birk-hawk-1', typeId: 'ihawk-launcher', hullName: 'BIRK MIM-23B I-HAWK 1', dx: 105, dy: 80, headingDeg: 75, destroyed: false },
        { uid: 'nato-birk-hawk-2', typeId: 'ihawk-launcher', hullName: 'BIRK MIM-23B I-HAWK 2', dx: 105, dy: -85, headingDeg: 100, destroyed: false },
        { uid: 'nato-birk-rapier-1', typeId: 'rapier-launcher', hullName: 'BIRK Rapier Point-Defence', dx: -130, dy: 90, headingDeg: 90, destroyed: false },
        { uid: 'nato-birk-vads-1', typeId: 'm163-vads', hullName: 'BIRK M163 VADS', dx: -120, dy: -85, headingDeg: 90, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-biis',
      name: 'Ísafjörður (BIIS) Westfjords I-HAWK & Rapier Site',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'north',
      airfieldId: 'BIIS',
      x: -18_500,
      y: 226_000,
      units: [
        { uid: 'nato-biis-hawk-rdr', typeId: 'ihawk-radar', hullName: 'BIIS AN/MPQ-50 I-HAWK Radar', dx: 0, dy: 0, headingDeg: 95, destroyed: false },
        { uid: 'nato-biis-hawk-1', typeId: 'ihawk-launcher', hullName: 'BIIS MIM-23B I-HAWK', dx: 95, dy: 65, headingDeg: 95, destroyed: false },
        { uid: 'nato-biis-rapier-1', typeId: 'rapier-launcher', hullName: 'BIIS Rapier Point-Defence', dx: -115, dy: -60, headingDeg: 90, destroyed: false },
        { uid: 'nato-biis-vads-1', typeId: 'm163-vads', hullName: 'BIIS M163 VADS', dx: -75, dy: 80, headingDeg: 90, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-biar',
      name: 'Akureyri (BIAR) Rapier & VADS Detachment',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'north',
      airfieldId: 'BIAR',
      x: 209_964,
      y: 189_814,
      units: [
        { uid: 'nato-biar-rapier-1', typeId: 'rapier-launcher', hullName: 'BIAR RAF Regiment Rapier', dx: 0, dy: 0, headingDeg: 90, destroyed: false },
        { uid: 'nato-biar-vads-1', typeId: 'm163-vads', hullName: 'BIAR M163 VADS', dx: -90, dy: 70, headingDeg: 90, destroyed: false },
      ],
    },
    {
      id: 'nato-sam-bihn',
      name: 'Stokksnes (BIHN H-3) Iceland IADS Dome',
      faction: 'nato',
      kind: 'sam-battery',
      frontId: 'south',
      airfieldId: 'BIHN',
      x: 368_500,
      y: 50_500,
      units: [
        { uid: 'nato-bihn-radome-h3', typeId: 'nato-radome', hullName: 'Stokksnes H-3 Iceland IADS Dome', dx: 0, dy: 0, headingDeg: 0, destroyed: false },
      ],
    },
  ];
}

/** Ensure Western NATO airfield SAM batteries exist on both fresh and legacy saved campaigns. */
export function ensureWesternNatoSamDefenses(c: CampaignState): void {
  const pack = theaterPackById(c.packId);
  const existingIds = new Set(c.formations.map((f) => f.id));
  const defaults = pack.id === 'oslo-1986' ? createOsloNatoSamFormations() : createWesternNatoSamFormations();
  for (const fm of defaults) {
    if (existingIds.has(fm.id)) continue;
    // Don't spawn siege/beachhead NATO detachments if Soviets have already captured that airfield
    if ((fm.airfieldId === pack.siegeBase || fm.airfieldId === pack.beachheadBase) && c.airfields.find((a) => a.id === fm.airfieldId)?.owner === 'soviet') continue;
    c.formations.push(fm);
  }
}

/**
 * Compute live Soviet CAP rings as the campaign progresses:
 *  - Start (offshore / pre-airhead): ONLY tight Yak-38M Forger CAP directly over carrier Kiev & the naval task force (~15–18 NM).
 *  - Supplying Eastern airhead: MiG-23MLD forward CAP (~36 NM), in theaters that have them.
 *  - Operational fighter airhead ('fighter-ops'): fighter CAP expands & shifts westward ONLY as Soviet ground fronts
 *    advance and air space becomes safe — always staying clear of live NATO Western MIM-23 I-HAWK SAM rings!
 *  - Captured Akureyri (BIAR 'fighter-ops'): adds MiG-31 Foxhound Northern high-altitude barrier CAP.
 *  - Sinking Kiev or cratering airheads immediately shrinks/removes the corresponding CAP rings!
 */
export function computeSovietCapZones(c: CampaignState): SovietCapZone[] {
  const zones: SovietCapZone[] = [];

  // Collect live NATO MIM-23 I-HAWK SAM centers so Soviet CAP orbits never station themselves suicidally inside Hawk coverage!
  const liveNatoHawks: Array<{ x: number; y: number; safeClearM: number }> = [];
  for (const fm of c.formations) {
    if (fm.faction !== 'nato' || fm.kind !== 'sam-battery') continue;
    const hasRadar = fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-radar');
    const hasLauncher = fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-launcher');
    if (hasRadar && hasLauncher) {
      liveNatoHawks.push({ x: fm.x, y: fm.y, safeClearM: 62_000 }); // 40 km Hawk envelope + 22 km standoff margin
    }
  }

  const clampSafeFromNatoSams = (x: number, y: number): { x: number; y: number } => {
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

  if (!c.hostilitiesOpen) return zones;

  const pack = theaterPackById(c.packId);

  // 2. Forward Land-Based Soviet CAP — ONLY when an Eastern airhead is operational at 'supplying' or 'fighter-ops'
  const eastOpsAfs = c.airfields.filter(
    (a) => a.owner === 'soviet' && a.operational && a.id !== pack.siegeBase && (a.airheadStage === 'supplying' || a.airheadStage === 'fighter-ops'),
  );
  const bestEast = eastOpsAfs.find((a) => a.airheadStage === 'fighter-ops') ?? eastOpsAfs[0] ?? null;

  if (bestEast) {
    const isFullOps = bestEast.airheadStage === 'fighter-ops';
    const fighters = pack.airheadAir.fighterOps.filter(([id]) => !c.sovietAir || (c.sovietAir[id]?.available ?? 0) > 0).map(([id]) => c.sovietAir?.[id]?.label.split(' ')[0] ?? id);
    const hasFloggers = !c.sovietAir || (c.sovietAir['mig-23mld']?.available ?? 0) > 0;

    // Advance CAP center west ONLY as far as Soviet ground fronts have safely pushed & air superiority permits!
    const activeFronts = c.fronts.filter((f) => f.active);
    const maxProgress = activeFronts.reduce((acc, f) => Math.max(acc, f.progressPct), 0);
    const leadFront = activeFronts.sort((a, b) => b.progressPct - a.progressPct)[0] ?? null;
    const leadPos = leadFront ? frontPosition(leadFront) : null;

    // Safety factor: higher NATO air superiority keeps Soviet CAP hugged closer to their SAM-protected airhead
    const airSafety = Math.max(0.25, Math.min(1.0, (82 - c.natoAirSuperiorityPct) / 55));

    if (isFullOps && fighters.length > 0) {
      // Moves progressively westward as front advances safely (30%..65% from airhead toward leading front)
      const shiftFrac = Math.min(0.65, (0.20 + (maxProgress / 100) * 0.55) * airSafety);
      const rawX = leadPos ? bestEast.x + (leadPos.x - bestEast.x) * shiftFrac : bestEast.x - 28_000;
      const rawY = leadPos ? bestEast.y + (leadPos.y - bestEast.y) * shiftFrac : bestEast.y;
      const safe = clampSafeFromNatoSams(rawX, rawY);
      const radiusM = Math.round(88_000 + Math.min(32_000, maxProgress * 450 * airSafety));
      zones.push({
        id: `cap-forward-${bestEast.id.toLowerCase()}`,
        label: `${fighters.join(' / ').toUpperCase()} CAP`,
        aircraftLabel: fighters.join(' / '),
        x: safe.x,
        y: safe.y,
        radiusM,
        tier: 'forward',
      });
    } else if (hasFloggers) {
      // Early 'supplying' stage: modest MiG-23MLD umbrella right over the East airhead & beachhead
      const shiftFrac = Math.min(0.28, (0.12 + (maxProgress / 100) * 0.25) * airSafety);
      const rawX = leadPos ? bestEast.x + (leadPos.x - bestEast.x) * shiftFrac : bestEast.x - 16_000;
      const rawY = leadPos ? bestEast.y + (leadPos.y - bestEast.y) * shiftFrac : bestEast.y + 6_000;
      const safe = clampSafeFromNatoSams(rawX, rawY);
      zones.push({
        id: `cap-ferry-${bestEast.id.toLowerCase()}`,
        label: 'MIG-23MLD FERRY CAP',
        aircraftLabel: 'MiG-23MLD Flogger',
        x: safe.x,
        y: safe.y,
        radiusM: 64_000,
        tier: 'ferry',
      });
    }
  }

  // 3. Northern/Approach High-Altitude MiG-31 Barrier CAP — ONLY once siege base (BIAR / ENKJ) is Soviet 'fighter-ops'
  const siegeAf = c.airfields.find((a) => a.id === pack.siegeBase && a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops');
  const foxhoundsLeft = !c.sovietAir || (c.sovietAir['mig-31']?.available ?? 0) > 0;
  if (siegeAf && foxhoundsLeft) {
    const northFront = c.fronts.find((f) => f.id === 'north' && f.active);
    const northPos = northFront ? frontPosition(northFront) : null;
    const rawX = northPos ? siegeAf.x * 0.6 + northPos.x * 0.4 - 18_000 : siegeAf.x - 24_000;
    const rawY = northPos ? siegeAf.y * 0.6 + northPos.y * 0.4 - 10_000 : siegeAf.y - 16_000;
    const safe = clampSafeFromNatoSams(rawX, rawY);
    zones.push({
      id: `cap-barrier-${pack.siegeBase.toLowerCase()}`,
      label: 'MIG-31 BARRIER CAP',
      aircraftLabel: 'MiG-31 Foxhound',
      x: safe.x,
      y: safe.y,
      radiusM: pack.isIceland ? 120_000 : 75_000,
      tier: 'barrier',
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
  const sovietAlive = (c.phase >= 2 || siegeFighterOps) && (c.sovietAir?.['a-50']?.available ?? 1) > 0;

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
