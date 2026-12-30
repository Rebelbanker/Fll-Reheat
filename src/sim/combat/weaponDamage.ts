import type { Rng } from '../battle/rng';
import { clamp, length, sub, type Vec3 } from '../vec';
import type { CarriedStore } from '../weapons';
import { capability, partHealth, type DamagePart, type DamageSpec, type DamageState, type PartHit } from './damage';

// Pure deterministic weapon-system damage subsystem (station pylons/rails, bomb bay, cannon, fire-control bus).
// Zero Three.js or DOM imports.

export interface WeaponDamageEvaluation {
  newInopStations: string[];
  bayJammedNow: boolean;
  gunInopNow: boolean;
  fireControlInopNow: boolean;
}

export interface AiWeaponAvailability {
  irAvailableFrac: number;
  bvrAvailableFrac: number;
  irOperable: boolean;
  bvrOperable: boolean;
  gunOperable: boolean;
  radarOperable: boolean;
}

/** True when `stationId` has not been knocked out by battle damage. */
export function isStationOperable(state: DamageState | null | undefined, stationId: string): boolean {
  if (!state?.inopStations || state.inopStations.length === 0) return true;
  return !state.inopStations.includes(stationId);
}

function findHostPart(spec: DamageSpec, station: CarriedStore['station']): DamagePart | undefined {
  const parts = spec.parts;
  const byId = (id: string) => parts.find((p) => p.id === id);
  if (station.kind === 'bay') {
    return byId('fuselage-mid') ?? byId('fuselage-fwd') ?? byId('fuselage-aft');
  }
  const [x, y] = station.posM;
  if (y < -1.0) {
    if (Math.abs(y) > 3.2) {
      return byId('wing-l-outer') ?? byId('wing-l-mid') ?? byId('wing-l');
    }
    return byId('wing-l-inner') ?? byId('wing-l');
  }
  if (y > 1.0) {
    if (Math.abs(y) > 3.2) {
      return byId('wing-r-outer') ?? byId('wing-r-mid') ?? byId('wing-r');
    }
    return byId('wing-r-inner') ?? byId('wing-r');
  }
  if (x >= 0.5) return byId('fuselage-fwd') ?? byId('fuselage-mid');
  if (x <= -4.5) return byId('fuselage-aft') ?? byId('fuselage-mid');
  return byId('fuselage-mid') ?? byId('fuselage-fwd') ?? byId('fuselage-aft');
}

function weightedAvionicsCap(spec: DamageSpec, st: DamageState): number | null {
  let w = 0;
  let c = 0;
  for (const p of spec.parts) {
    const avi = (p.effects ?? []).filter((e) => e.kind === 'avionics');
    if (avi.length === 0 && p.kind !== 'avionics') continue;
    const share = avi.length > 0 ? avi.reduce((a, e) => a + (e.share ?? 1), 0) : 1;
    w += share;
    c += share * capability(partHealth(st, p.id));
  }
  return w > 0 ? c / w : null;
}

function hydraulicsCap(spec: DamageSpec, st: DamageState): number | null {
  let w = 0;
  let c = 0;
  for (const p of spec.parts) {
    const hyd = (p.effects ?? []).filter((e) => e.kind === 'hydraulics');
    if (hyd.length === 0 && p.kind !== 'hydraulic') continue;
    const share = hyd.length > 0 ? hyd.reduce((a, e) => a + (e.share ?? 1), 0) : 1;
    w += share;
    c += share * capability(partHealth(st, p.id));
  }
  return w > 0 ? c / w : null;
}

/**
 * Evaluate station, bomb bay, cannon, and fire-control weapon failures after damage is applied.
 */
export function evaluateWeaponDamage(opts: {
  spec: DamageSpec;
  state: DamageState;
  stores?: readonly CarriedStore[];
  hitLocalPos?: Vec3;
  hitRadiusM?: number;
  hitPoints?: number;
  struckParts?: readonly PartHit[];
  rng: Rng;
}): WeaponDamageEvaluation {
  const { spec, state, stores, hitLocalPos, hitRadiusM, hitPoints, struckParts, rng } = opts;
  if (!state.inopStations) state.inopStations = [];
  const struckSet = new Set((struckParts ?? []).map((h) => h.partId));
  const struckPoints = new Map<string, number>();
  for (const h of struckParts ?? []) {
    struckPoints.set(h.partId, (struckPoints.get(h.partId) ?? 0) + h.points);
  }

  const newInopStations: string[] = [];
  const markStationInop = (id: string) => {
    if (!state.inopStations!.includes(id)) {
      state.inopStations!.push(id);
      newInopStations.push(id);
    }
  };

  let bayJammedNow = false;
  let gunInopNow = false;
  let fireControlInopNow = false;

  // 1. Check bomb bay jamming (mid-fuselage structural failure or severe hydraulic loss)
  if (!state.bayJammed) {
    const midPart = spec.parts.find((p) => p.id === 'fuselage-mid');
    const midHealth = midPart ? partHealth(state, midPart.id) : 1;
    const hydCap = hydraulicsCap(spec, state);
    const hydParts = spec.parts.filter((p) => p.kind === 'hydraulic');
    const allHydDead = hydParts.length > 0 && hydParts.every((p) => state.parts[p.id]?.destroyed);
    const jamFromMid = Boolean(midPart && (state.parts[midPart.id]?.destroyed || (struckSet.has(midPart.id) && midHealth < 0.35)));
    const jamFromHyd = allHydDead || (hydCap !== null && hydCap < 0.2);
    if (jamFromMid || jamFromHyd) {
      state.bayJammed = true;
      bayJammedNow = true;
    }
  }

  // 2. Map carried weapon stations to direct proximity hits & host airframe damage
  if (stores && stores.length > 0) {
    const seenStations = new Map<string, CarriedStore['station']>();
    for (const s of stores) {
      if (!seenStations.has(s.station.id)) seenStations.set(s.station.id, s.station);
    }
    const checkRadius = Math.max(1.35, hitRadiusM ?? 1.35);
    for (const st of seenStations.values()) {
      if (state.inopStations.includes(st.id)) continue;

      if (hitLocalPos) {
        const stVec: Vec3 = { x: st.posM[0], y: st.posM[1], z: st.posM[2] };
        const d = length(sub(hitLocalPos, stVec));
        if (d <= checkRadius) {
          const directNear = d <= 0.95 && ((hitPoints ?? 0) >= 15 || struckSet.size > 0);
          const proxProb = clamp(1 - d / (checkRadius * 1.15), 0.35, 0.95);
          if (directNear || rng.chance(proxProb)) {
            markStationInop(st.id);
            continue;
          }
        }
      }

      const host = findHostPart(spec, st);
      if (host) {
        const hostState = state.parts[host.id];
        if (hostState?.destroyed) {
          markStationInop(st.id);
          continue;
        }
        const h = partHealth(state, host.id);
        const thresh = Math.abs(st.posM[1]) > 1.0 ? 0.45 : 0.35;
        const failProb = Math.abs(st.posM[1]) > 1.0 ? 0.55 : 0.45;
        if (struckSet.has(host.id) && h < thresh && rng.chance(failProb)) {
          markStationInop(st.id);
        }
      }
    }
  }

  // 3. Gun / cannon inoperability (forward fuselage or gun-pod/nose zone hits)
  if (!state.gunInop) {
    const fwdPart = spec.parts.find((p) => p.id === 'fuselage-fwd');
    const fwdDead = Boolean(fwdPart && state.parts[fwdPart.id]?.destroyed);
    const fwdLowHit = Boolean(fwdPart && struckSet.has(fwdPart.id) && partHealth(state, fwdPart.id) < 0.35 && rng.chance(0.65));
    const gunZoneHit = Boolean(
      hitLocalPos
      && hitLocalPos.x >= 1.2 && hitLocalPos.x <= 6.2
      && Math.abs(hitLocalPos.y) <= 0.85
      && hitLocalPos.z >= 0.25 && hitLocalPos.z <= 1.6
      && (((hitPoints ?? 0) >= 15) || rng.chance(0.55)),
    );
    if (fwdDead || fwdLowHit || gunZoneHit) {
      state.gunInop = true;
      gunInopNow = true;
    }
  }

  // 4. Fire-control / weapon bus inoperability (avionics bay or radar/nose failure)
  if (!state.fireControlInop) {
    const aviBay = spec.parts.find((p) => p.id === 'avionics-bay');
    const aviCap = weightedAvionicsCap(spec, state);
    if ((aviBay && state.parts[aviBay.id]?.destroyed) || (aviCap !== null && aviCap < 0.25)) {
      state.fireControlInop = true;
      fireControlInopNow = true;
    }
  }

  return { newInopStations, bayJammedNow, gunInopNow, fireControlInopNow };
}

function sideWingHealth(spec: DamageSpec, state: DamageState, side: -1 | 1): number {
  const prefix = side === -1 ? 'wing-l' : 'wing-r';
  const matches = spec.parts.filter((p) => p.id === prefix || p.id.startsWith(`${prefix}-`));
  if (matches.length === 0) return 1;
  let sum = 0;
  for (const p of matches) sum += partHealth(state, p.id);
  return sum / matches.length;
}

/**
 * Compute AI fighter/aircraft weapon availability from its current airframe & avionics damage.
 */
export function aiWeaponAvailability(
  spec: DamageSpec | null | undefined,
  state: DamageState | null | undefined,
): AiWeaponAvailability {
  if (!spec || !state) {
    return { irAvailableFrac: 1, bvrAvailableFrac: 1, gunOperable: true, radarOperable: true, irOperable: true, bvrOperable: true };
  }
  const hLeft = sideWingHealth(spec, state, -1);
  const hRight = sideWingHealth(spec, state, 1);

  const sideAvail = (h: number): number => (h <= 0.05 ? 0 : h < 0.45 ? h / 0.45 * 0.5 : 1) * 0.5;
  const wingFrac = clamp(sideAvail(hLeft) + sideAvail(hRight), 0, 1);

  const radome = spec.parts.find((p) => p.id === 'radome');
  const aviBay = spec.parts.find((p) => p.id === 'avionics-bay');
  const fwdFus = spec.parts.find((p) => p.id === 'fuselage-fwd');
  const radomeOut = Boolean(radome && state.parts[radome.id]?.destroyed);
  const aviOut = Boolean(aviBay && state.parts[aviBay.id]?.destroyed);
  const noseRuined = Boolean(!radome && !aviBay && fwdFus && partHealth(state, fwdFus.id) < 0.3);
  const radarOperable = !state.fireControlInop && !radomeOut && !aviOut && !noseRuined;

  const gunOperable = !state.gunInop && !(fwdFus && partHealth(state, fwdFus.id) < 0.35);
  const irAvailableFrac = state.fireControlInop ? 0 : wingFrac;
  const bvrAvailableFrac = radarOperable ? wingFrac : 0;

  return {
    irAvailableFrac,
    bvrAvailableFrac,
    irOperable: irAvailableFrac > 0.05,
    bvrOperable: bvrAvailableFrac > 0.05 && radarOperable,
    gunOperable,
    radarOperable,
  };
}
