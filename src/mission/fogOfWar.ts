import { ICELAND_GCI_SITES, K_OPTICAL, lineOfSight, type LosTerrain } from '../sim';

// Pure TypeScript 1986 NATO Tactical Fog-of-War & Sensor Picture Tracker (zero DOM / Three.js).
// Tracks three classic tactical visibility tiers across the Iceland / GIUK Gap theater:
//   1. LIVE SENSOR COVERAGE: Player visual + active Blue Vixen / AWG-10 radar cone, NATO GCI sites,
//      friendly AWACS / package aircraft, and friendly NATO airfields.
//   2. EXPLORED / RECON MEMORY: Softly revealed flight corridor where the player has flown/swept.
//   3. UNEXPLORED FOG: Unspotted Soviet ships, SAMs, and aircraft remain hidden unless actively
//      emitting on RWR or previously spotted (shown as fading Last-Known-Position "LKP" ghosts).

export interface SensorCircle {
  x: number;
  y: number;
  radiusM: number;
  kind: 'gci' | 'awacs' | 'friendly-air' | 'player-visual' | 'airfield';
  label?: string;
}

export interface RadarCone {
  x: number;
  y: number;
  /** Heading in radians (0 = North, +pi/2 = East, matching sim ENU convention). */
  headingRad: number;
  /** Half-angle azimuth sweep in radians (e.g. 60 deg = pi/3). */
  halfAngleRad: number;
  rangeM: number;
}

export interface ExploredStamp {
  x: number;
  y: number;
  radiusM: number;
}

export interface FogContactInput {
  id: string;
  kind: 'ship' | 'sam' | 'radar' | 'ground' | 'air';
  name: string;
  x: number;
  y: number;
  z?: number;
  headingRad?: number;
  team: 'blue' | 'red';
  /** Optional SAM threat ring radius (m) if known/applicable. */
  samRangeM?: number;
}

export interface FogContactState {
  id: string;
  kind: FogContactInput['kind'];
  name: string;
  x: number;
  y: number;
  headingRad?: number;
  team: 'blue' | 'red';
  samRangeM?: number;
  /** 'live' = currently seen by radar/visual/GCI/AWACS/RWR; 'lkp' = stale Last Known Position ghost. */
  visibility: 'live' | 'lkp';
  /** How the contact is currently held ('radar' | 'rwr' | 'gci' | 'visual' | 'friendly' | 'lkp'). */
  source: 'radar' | 'rwr' | 'gci' | 'visual' | 'friendly' | 'lkp';
  /** Seconds since last confirmed detection (0 for live contacts). */
  ageS: number;
  /** Opacity multiplier [0..1] for stale LKP ghosts. */
  alpha: number;
}

export interface FogSnapshotInput {
  simTimeS: number;
  playerX: number;
  playerY: number;
  playerHeadingRad: number;
  /** Player active radar range in metres (0 when radar is OFF). */
  playerRadarRangeM: number;
  /** Player active radar mode ('OFF' | 'AA' | 'SEA' | 'GMTI' | ...). */
  playerRadarMode: string;
  /** Contact IDs currently held on the player's airborne radar. */
  radarContactIds: ReadonlySet<string>;
  /** Emitter IDs currently detected by the player's RWR. */
  rwrThreatIds: ReadonlySet<string>;
  /** Friendly blue aircraft providing sensor sharing (AWACS gets long-range bubble; escorts get tactical bubble). */
  friendlyAircraft: ReadonlyArray<{ id: string; name: string; x: number; y: number; z?: number; isAwacs?: boolean }>;
  /** Friendly NATO airfields (local visual/ATC coverage). */
  friendlyAirfields: ReadonlyArray<{ id: string; x: number; y: number }>;
  /** Optional subset of GCI site IDs that are still NATO-controlled (defaults to all western/active sites). */
  activeGciIds?: ReadonlySet<string>;
  /** All live world ground/naval/air contacts to filter through Fog of War. */
  contacts: ReadonlyArray<FogContactInput>;
  /** When true, require actual `radarContactIds`/`rwrThreatIds`/`iadsAirIds` & LOS/daylight visual rather than geometric X-ray circles. */
  authoritativeSensors?: boolean;
  /** Hostile air contact IDs confirmed by live `NatoIads` or `AwacsController`. */
  iadsAirIds?: ReadonlySet<string>;
  /** Hostile aircraft given away by their condensation trails to the player or another NATO crew. */
  trailAirIds?: ReadonlySet<string>;
  /** Effective player daylight/weather visual pickup radius (m). */
  playerVisualRadiusM?: number;
  /** Optional terrain height lookup / pyramid for mountain line-of-sight masking on visual checks. */
  envLos?: LosTerrain | { heightAt(x: number, y: number): number } | null;
  /** Player altitude MSL (m) for terrain LOS checks. */
  playerZ?: number;
}

export interface FogSnapshot {
  circles: SensorCircle[];
  radarCone: RadarCone | null;
  explored: ReadonlyArray<ExploredStamp>;
  visibleContacts: FogContactState[];
  liveHostileCount: number;
  lkpHostileCount: number;
  hiddenHostileCount: number;
}

const PLAYER_VISUAL_RADIUS_M = 24_000;
const FRIENDLY_AIR_RADIUS_M = 48_000;
const AWACS_AIR_RADIUS_M = 230_000;
const AWACS_SURFACE_RADIUS_M = 125_000;
const AIRFIELD_RADIUS_M = 24_000;
const GCI_AIR_RADIUS_M = 135_000;
const GCI_SURFACE_RADIUS_M = 65_000;
const RADAR_HALF_ANGLE_RAD = (58 * Math.PI) / 180;
const EXPLORE_STAMP_MIN_SPACING_M = 16_000;
const EXPLORE_MAX_STAMPS = 180;
const LKP_MAX_AGE_AIR_S = 120;
const LKP_MAX_AGE_SURFACE_S = 420;

/** Shortest signed angle difference in [-pi, pi]. */
function wrapAngleRad(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

/** True if world point `(px, py)` falls inside the active airborne radar cone. */
export function isPointInRadarCone(px: number, py: number, cone: RadarCone): boolean {
  if (cone.rangeM <= 0) return false;
  const dx = px - cone.x;
  const dy = py - cone.y;
  const distSq = dx * dx + dy * dy;
  if (distSq > cone.rangeM * cone.rangeM) return false;
  if (distSq < 1) return true;
  const bearing = Math.atan2(dx, dy); // ENU: 0 = North (+y), +pi/2 = East (+x)
  return Math.abs(wrapAngleRad(bearing - cone.headingRad)) <= cone.halfAngleRad;
}

/**
 * Stateful per-sortie Fog-of-War & Last-Known-Position (LKP) tracker.
 * Remembers where the player has flown/reconnoitered and holds fading LKP markers for hostiles
 * that drop out of radar, GCI, AWACS, or RWR coverage.
 */
export class FogOfWarTracker {
  private readonly exploredStamps: ExploredStamp[] = [];
  private readonly lkpById = new Map<string, {
    contact: FogContactInput;
    lastSeenS: number;
  }>();

  reset(): void {
    this.exploredStamps.length = 0;
    this.lkpById.clear();
  }

  /** Record a recon/overflight exploration stamp if the player has moved far enough from previous stamps. */
  private recordExplored(x: number, y: number, radiusM: number): void {
    const last = this.exploredStamps[this.exploredStamps.length - 1];
    if (last && Math.hypot(x - last.x, y - last.y) < EXPLORE_STAMP_MIN_SPACING_M) {
      if (radiusM > last.radiusM) last.radiusM = radiusM;
      return;
    }
    this.exploredStamps.push({ x, y, radiusM });
    if (this.exploredStamps.length > EXPLORE_MAX_STAMPS) {
      this.exploredStamps.shift();
    }
  }

  /** Evaluate live sensor coverage, update exploration memory, and return visible + LKP contacts. */
  update(input: FogSnapshotInput): FogSnapshot {
    const circles: SensorCircle[] = [];

    // 1. NATO Iceland GCI radar stations (Keflavik / West / North / South stations)
    for (const site of ICELAND_GCI_SITES) {
      if (input.activeGciIds && !input.activeGciIds.has(site.id)) continue;
      circles.push({
        x: site.pos.x,
        y: site.pos.y,
        radiusM: Math.min(GCI_AIR_RADIUS_M, site.maxRangeM),
        kind: 'gci',
        label: site.name,
      });
    }

    // 2. Friendly NATO airfields
    for (const af of input.friendlyAirfields) {
      circles.push({
        x: af.x,
        y: af.y,
        radiusM: AIRFIELD_RADIUS_M,
        kind: 'airfield',
        label: af.id,
      });
    }

    // 3. Friendly aircraft (AWACS MAGIC 01 + wingman / SEAD / Escort package)
    for (const fr of input.friendlyAircraft) {
      const awacs = Boolean(fr.isAwacs) || /e-3|awacs|magic/i.test(fr.name);
      circles.push({
        x: fr.x,
        y: fr.y,
        radiusM: awacs ? AWACS_AIR_RADIUS_M : FRIENDLY_AIR_RADIUS_M,
        kind: awacs ? 'awacs' : 'friendly-air',
        label: fr.name,
      });
    }

    // 4. Player ownship visual bubble + active radar cone
    circles.push({
      x: input.playerX,
      y: input.playerY,
      radiusM: input.authoritativeSensors ? (input.playerVisualRadiusM ?? 12_000) : PLAYER_VISUAL_RADIUS_M,
      kind: 'player-visual',
    });

    const radarOn = input.playerRadarMode !== 'OFF' && input.playerRadarRangeM > 0;
    const radarCone: RadarCone | null = radarOn
      ? {
          x: input.playerX,
          y: input.playerY,
          headingRad: input.playerHeadingRad,
          halfAngleRad: RADAR_HALF_ANGLE_RAD,
          rangeM: input.playerRadarRangeM,
        }
      : null;

    // 5. Record explored flight corridor around the player jet (wider when radar is sweeping)
    const visBubble = input.authoritativeSensors ? (input.playerVisualRadiusM ?? 12_000) : PLAYER_VISUAL_RADIUS_M;
    const exploreR = radarOn
      ? Math.min(75_000, Math.max(visBubble + 12_000, input.playerRadarRangeM * 0.55))
      : visBubble + 8_000;
    this.recordExplored(input.playerX, input.playerY, exploreR);

    // 6. Classify every world contact: live detected vs. stale LKP ghost vs. hidden under fog
    const liveIds = new Set<string>();
    const visibleContacts: FogContactState[] = [];
    let liveHostileCount = 0;
    let lkpHostileCount = 0;
    let hiddenHostileCount = 0;

    for (const c of input.contacts) {
      liveIds.add(c.id);
      if (c.team === 'blue') {
        visibleContacts.push({
          ...c,
          visibility: 'live',
          source: 'friendly',
          ageS: 0,
          alpha: 1,
        });
        continue;
      }

      const detectedSource = this.detectHostileSource(c, input, circles, radarCone);
      if (detectedSource) {
        liveHostileCount++;
        this.lkpById.set(c.id, { contact: { ...c }, lastSeenS: input.simTimeS });
        visibleContacts.push({
          ...c,
          visibility: 'live',
          source: detectedSource,
          ageS: 0,
          alpha: 1,
        });
      } else {
        const prev = this.lkpById.get(c.id);
        const maxAge = c.kind === 'air' ? LKP_MAX_AGE_AIR_S : LKP_MAX_AGE_SURFACE_S;
        if (prev && input.simTimeS >= prev.lastSeenS) {
          const ageS = input.simTimeS - prev.lastSeenS;
          if (ageS <= maxAge) {
            lkpHostileCount++;
            const alpha = Math.max(0.24, 1 - (ageS / maxAge) * 0.76);
            visibleContacts.push({
              ...prev.contact,
              visibility: 'lkp',
              source: 'lkp',
              ageS,
              alpha,
            });
            continue;
          }
          this.lkpById.delete(c.id);
        }
        hiddenHostileCount++;
      }
    }

    // Prune destroyed/despawned contacts from LKP memory
    for (const id of this.lkpById.keys()) {
      if (!liveIds.has(id)) this.lkpById.delete(id);
    }

    return {
      circles,
      radarCone,
      explored: this.exploredStamps,
      visibleContacts,
      liveHostileCount,
      lkpHostileCount,
      hiddenHostileCount,
    };
  }

  /** Determine if a world coordinate is currently inside live NATO coverage, previously explored, or unexplored fog. */
  classifyPoint(
    x: number,
    y: number,
    circles: ReadonlyArray<SensorCircle>,
    radarCone: RadarCone | null,
  ): 'live' | 'explored' | 'fog' {
    if (radarCone && isPointInRadarCone(x, y, radarCone)) return 'live';
    for (const c of circles) {
      const dx = x - c.x;
      const dy = y - c.y;
      if (dx * dx + dy * dy <= c.radiusM * c.radiusM) return 'live';
    }
    for (const e of this.exploredStamps) {
      const dx = x - e.x;
      const dy = y - e.y;
      if (dx * dx + dy * dy <= e.radiusM * e.radiusM) return 'explored';
    }
    return 'fog';
  }

  private hasSimpleVisualLos(
    fromX: number,
    fromY: number,
    fromZ: number,
    c: FogContactInput,
    input: FogSnapshotInput,
  ): boolean {
    if (!input.envLos) return true;
    const z1 = c.z ?? (Math.max(0, input.envLos.heightAt(c.x, c.y)) + 8);
    const hasPyramid = 'pyramid' in input.envLos && Boolean(input.envLos.pyramid);
    return lineOfSight(
      input.envLos,
      { x: fromX, y: fromY, z: fromZ },
      { x: c.x, y: c.y, z: z1 },
      hasPyramid ? { k: K_OPTICAL } : { k: K_OPTICAL, stepM: 120 },
    ).clear;
  }

  private detectHostileSource(
    c: FogContactInput,
    input: FogSnapshotInput,
    circles: ReadonlyArray<SensorCircle>,
    radarCone: RadarCone | null,
  ): 'radar' | 'rwr' | 'gci' | 'visual' | null {
    // 1. Direct player airborne radar track or RWR emission
    if (input.radarContactIds.has(c.id)) return 'radar';
    if (input.rwrThreatIds.has(c.id)) return 'rwr';

    // 2. Player local visual check (no geometric radarCone X-ray when authoritativeSensors is true)
    const dPlayer = Math.hypot(c.x - input.playerX, c.y - input.playerY);
    const playerVisR = input.authoritativeSensors ? (input.playerVisualRadiusM ?? 12_000) : PLAYER_VISUAL_RADIUS_M;
    if (dPlayer <= playerVisR && (!input.authoritativeSensors || this.hasSimpleVisualLos(input.playerX, input.playerY, input.playerZ ?? 500, c, input))) {
      return 'visual';
    }
    if (input.authoritativeSensors) {
      if (c.kind === 'air') {
        if (input.iadsAirIds?.has(c.id)) return 'gci';
        if (input.trailAirIds?.has(c.id)) return 'visual';
        const friendlyVisR = Math.min(8_000, input.playerVisualRadiusM ?? 8_000);
        for (const fa of input.friendlyAircraft) {
          if (Math.hypot(c.x - fa.x, c.y - fa.y) <= friendlyVisR
            && this.hasSimpleVisualLos(fa.x, fa.y, fa.z ?? 3_000, c, input)) {
            return 'visual';
          }
        }
        return null;
      }
      // In authoritativeSensors mode, friendly aircraft cannot X-ray hidden ground/ship/SAM targets
      return null;
    }

    if (radarCone && isPointInRadarCone(c.x, c.y, radarCone)) {
      const modeMatches = c.kind === 'air'
        ? input.playerRadarMode === 'AA' || input.playerRadarMode === 'ACM' || input.playerRadarMode === 'TWS'
        : input.playerRadarMode === 'SEA' || input.playerRadarMode === 'GMTI' || input.playerRadarMode === 'AG';
      if (modeMatches) return 'radar';
    }

    // 3. Friendly GCI / AWACS / blue air picture (legacy permissive test fallback)
    const isAir = c.kind === 'air';
    for (const cir of circles) {
      if (cir.kind === 'player-visual') continue;
      let effR = cir.radiusM;
      if (!isAir) {
        if (cir.kind === 'gci') effR = GCI_SURFACE_RADIUS_M;
        else if (cir.kind === 'awacs') effR = AWACS_SURFACE_RADIUS_M;
        else if (cir.kind === 'friendly-air') effR = 32_000;
      }
      if (Math.hypot(c.x - cir.x, c.y - cir.y) <= effR) {
        return cir.kind === 'gci' || cir.kind === 'awacs' ? 'gci' : 'visual';
      }
    }

    return null;
  }
}
