import type { AircraftSpec } from './aircraft';
import type { RadarBand, RadarShapingSpec, RadarSignature, RcsTable, StoresRcsProfile } from './signatures';
import { clamp, DEG } from './vec';
import type { StationSpec, WeaponSpec } from './weapons';

// Pure deterministic Radar Cross Section synthesizer for aircraft airframes & external weapon classes.
// Models 6 physical scattering centers (intake cavity, wing leading-edge sweep, canopy, radome, fuselage/fin dihedrals,
// tailpipes/rotors) and weapon-class/station/MER corner-reflector scatter without Three.js or DOM dependencies.

export const RCS_TABLE_AZ_DEG = [0, 30, 60, 90, 120, 150, 180] as const;
export const RCS_TABLE_EL_DEG = [-55, 0, 55] as const;

export interface StoresRcsAccumulator {
  frontalM2: number;
  beamM2: number;
  tailM2: number;
  cornerM2: number;
  underwingWeightM2: number;
  totalWeightM2: number;
  vhfWeightedSum: number;
}

export function createStoresRcsAccumulator(): StoresRcsAccumulator {
  return {
    frontalM2: 0,
    beamM2: 0,
    tailM2: 0,
    cornerM2: 0,
    underwingWeightM2: 0,
    totalWeightM2: 0,
    vhfWeightedSum: 0,
  };
}

function baseWeaponScatter(weapon: WeaponSpec): {
  frontal: number;
  beam: number;
  tail: number;
  corner: number;
  vhfScale: number;
} {
  const { lengthM: L, diameterM: D, spanM: S, rcsM2: r } = weapon.physical;
  const projSide = L * D;
  switch (weapon.class) {
    case 'aam-ir':
      return { frontal: Math.max(r * 0.9, 0.03), beam: Math.max(projSide * 0.65 + S * 0.14, 0.22), tail: Math.max(r * 0.85, 0.04), corner: 0.05, vhfScale: 0.22 };
    case 'aam-sarh':
      return { frontal: Math.max(r * 1.15 + S * 0.07, 0.14), beam: Math.max(projSide * 0.88 + S * 0.42, 0.85), tail: Math.max(r * 1.1, 0.14), corner: 0.24, vhfScale: 0.35 };
    case 'agm-tv':
      return { frontal: Math.max(r * 1.4, 0.34), beam: Math.max(projSide * 1.15 + S * 0.55, 1.15), tail: 0.28, corner: 0.40, vhfScale: 0.32 };
    case 'agm-arm':
      return { frontal: Math.max(r * 1.15, 0.16), beam: Math.max(projSide * 0.95 + S * 0.35, 1.05), tail: 0.18, corner: 0.22, vhfScale: 0.35 };
    case 'ashm':
      // Sea Eagle has a prominent ventral turbojet intake + compressor cavity & sweeping wings
      return { frontal: Math.max(r * 2.4, 0.85), beam: Math.max(projSide * 1.35 + S * 0.72, 2.45), tail: 0.46, corner: 0.58, vhfScale: 0.62 };
    case 'bomb':
      return { frontal: Math.max(r * 0.7, 0.22), beam: Math.max(projSide * 1.05, 0.95), tail: Math.max(r * 0.65, 0.22), corner: 0.20, vhfScale: 0.30 };
    case 'bomb-retarded':
      return { frontal: Math.max(r * 0.85, 0.26), beam: Math.max(projSide * 1.2, 1.15), tail: Math.max(r * 1.55, 0.62), corner: 0.28, vhfScale: 0.32 };
    case 'cluster': {
      const heavyDispenser = D >= 0.52;
      return {
        frontal: heavyDispenser ? Math.max(r * 2.6, 1.35) : Math.max(r * 1.1, 0.34),
        beam: heavyDispenser ? Math.max(projSide * 2.4, 2.8) : Math.max(projSide * 1.35, 1.35),
        tail: heavyDispenser ? 1.15 : Math.max(r * 1.1, 0.36),
        corner: heavyDispenser ? 0.85 : 0.36,
        vhfScale: heavyDispenser ? 0.55 : 0.34,
      };
    }
    case 'lgb':
      // Paveway II gimballed birdcage nose + 1.7 m folding tail cruciform fins
      return { frontal: Math.max(r * 1.3, 0.58), beam: Math.max(projSide * 1.25 + S * 0.45, 2.15), tail: 0.42, corner: 0.44, vhfScale: 0.40 };
    case 'rocket':
      return { frontal: Math.max(r * 0.9, 0.14), beam: Math.max(projSide * 1.1, 0.72), tail: Math.max(r * 0.9, 0.14), corner: 0.14, vhfScale: 0.30 };
    case 'pod':
      return { frontal: Math.max(r * 1.15, 0.18), beam: Math.max(projSide * 1.15, 1.15), tail: Math.max(r * 0.9, 0.18), corner: 0.16, vhfScale: 0.38 };
  }
}

/** Add one mounted weapon (and its slot-0 pylon / BRU-3/A MER rack if applicable) into `acc`. */
export function addStoreRcs(
  acc: StoresRcsAccumulator,
  weapon: WeaponSpec,
  station: StationSpec,
  rackSize = 1,
  rackIndex = 0,
): void {
  if (station.kind === 'bay') return;
  const w = baseWeaponScatter(weapon);

  let frontal = w.frontal;
  let beam = w.beam;
  let tail = w.tail;
  let corner = w.corner;
  let vhfScale = w.vhfScale;
  const underwing = station.kind === 'pylon';

  if (station.kind === 'wingtip') {
    corner *= 0.25;
  } else if (station.kind === 'cheek') {
    frontal *= 0.72;
    beam *= 0.78;
    corner *= 0.45;
  } else {
    // Semi-recessed fuselage tunnel / low-drag shoulder rail (MiG-31 R-33 recesses, Su-27 tunnel)
    const semiRecessed = Math.abs(station.posM[1]) < 1.25 && station.pylonDragAreaM2 <= 0.016 && rackSize <= 1;
    if (semiRecessed) {
      frontal *= 0.55;
      beam *= 0.65;
      corner *= 0.40;
    } else if (rackSize > 1) {
      // Dihedral/trihedral corner-cavity amplification between adjacent missiles/bombs, MER braces, and wing underside
      const clusterMult = rackSize >= 4 ? 1.50 : 1.28;
      const cornerMult = rackSize >= 4 ? 1.80 : 1.40;
      frontal *= clusterMult;
      tail *= 1.25;
      corner *= cornerMult;
      vhfScale = Math.min(vhfScale, 0.28);
    }
    if (rackIndex === 0 && !semiRecessed) {
      if (station.pylonMassKg > 0 || station.pylonDragAreaM2 > 0) {
        frontal += 0.18;
        beam += 0.55;
        tail += 0.15;
        corner += 0.28;
      }
      if (rackSize > 1) {
        frontal += rackSize >= 4 ? 0.55 : 0.30;
        beam += rackSize >= 4 ? 1.10 : 0.65;
        tail += rackSize >= 4 ? 0.45 : 0.25;
        corner += rackSize >= 4 ? 0.90 : 0.52;
      }
    }
  }

  acc.frontalM2 += frontal;
  acc.beamM2 += beam;
  acc.tailM2 += tail;
  acc.cornerM2 += corner;
  const weight = frontal + corner + 0.3 * beam;
  acc.totalWeightM2 += weight;
  if (underwing) acc.underwingWeightM2 += weight;
  acc.vhfWeightedSum += weight * vhfScale;
}

/** Residual RCS of a fitted external pylon whose ordnance has been expended. */
export function addEmptyPylonRcs(acc: StoresRcsAccumulator, station: StationSpec): void {
  if (station.kind === 'bay' || (station.pylonMassKg <= 0 && station.pylonDragAreaM2 <= 0)) return;
  const frontal = station.kind === 'cheek' ? 0.12 : 0.18;
  const beam = station.kind === 'cheek' ? 0.35 : 0.55;
  const tail = 0.14;
  const corner = station.kind === 'pylon' ? 0.24 : 0.08;
  acc.frontalM2 += frontal;
  acc.beamM2 += beam;
  acc.tailM2 += tail;
  acc.cornerM2 += corner;
  const weight = frontal + corner + 0.3 * beam;
  acc.totalWeightM2 += weight;
  if (station.kind === 'pylon') acc.underwingWeightM2 += weight;
  acc.vhfWeightedSum += weight * 0.28;
}

export function finalizeStoresRcsProfile(acc: StoresRcsAccumulator): StoresRcsProfile {
  if (acc.totalWeightM2 <= 1e-6) {
    return { frontalM2: 0, beamM2: 0, tailM2: 0, cornerM2: 0, underwingFrac: 0, vhfScale: 0.35 };
  }
  const r2 = (v: number) => Math.round(v * 1000) / 1000;
  return {
    frontalM2: r2(acc.frontalM2),
    beamM2: r2(acc.beamM2),
    tailM2: r2(acc.tailM2),
    cornerM2: r2(acc.cornerM2),
    underwingFrac: r2(acc.underwingWeightM2 / acc.totalWeightM2),
    vhfScale: r2(clamp(acc.vhfWeightedSum / acc.totalWeightM2, 0.2, 0.75)),
  };
}

function bandFactors(band: RadarBand, shaping: RadarShapingSpec): {
  intake: number;
  edge: number;
  canopy: number;
  body: number;
  fin: number;
  tail: number;
  rotor: number;
} {
  const ram = shaping.skin === 'ram-edges' ? 0.75 : shaping.skin === 'composite-partial' ? 0.88 : 1.0;
  if (band === 'x') return { intake: 1.0, edge: ram, canopy: 1.0, body: 1.0, fin: 1.0, tail: 1.0, rotor: 1.0 };
  if (band === 's') return { intake: 0.85, edge: 0.92 * ram, canopy: 0.88, body: 1.05, fin: 1.05, tail: 0.95, rotor: 1.15 };
  // VHF (~150 MHz, lambda ~ 2 m): ducts & RAM lose sensitivity, whole-airframe wing/tail lengths resonate slightly
  return { intake: 0.32, edge: 1.25, canopy: 0.45, body: 1.38, fin: 1.45, tail: 0.70, rotor: 1.65 };
}

/**
 * Synthesize physically grounded X / S / VHF band aspect tables from airframe geometry & `RadarShapingSpec`.
 * When `poHullM2` (physical-optics hull-only matrix from `tools/rcs/rcs_po.py`) is supplied, its skin return
 * is fused cleanly with cavity, intake, canopy, dihedral, and rotor scatterers.
 */
export function synthesizeRadarSignature(
  spec: Pick<AircraftSpec, 'geometry' | 'propulsion' | 'role' | 'signatures' | 'visual'>,
  shaping: RadarShapingSpec,
  poHullM2?: number[][],
): RadarSignature {
  const { wingAreaM2: S, lengthM: L, spanM: B, heightM: H } = spec.geometry;
  const nEng = Math.max(1, spec.propulsion.engineCount);
  const nozR = spec.visual?.exhaustRadiusM ?? 0.52;
  const ramSkin = shaping.skin === 'ram-edges' ? 0.76 : shaping.skin === 'composite-partial' ? 0.90 : 1.0;

  const intakeBasePerEng =
    shaping.intake === 's-duct-hidden' ? 0.16
      : shaping.intake === 'curved-duct' ? 0.75
        : shaping.intake === 'shock-cone' ? 1.35
          : shaping.intake === 'straight-duct' ? 3.4
            : 0.55; // turboprop / turboshaft
  const canopyBase = shaping.canopy === 'coated' ? 0.20 : shaping.canopy === 'standard' ? 0.95 : 2.3;
  const radomeBase = S >= 80 ? 1.15 : S >= 40 ? 0.55 : 0.38;
  const sweepPeakAz = clamp(90 - shaping.leadingEdgeSweepDeg, 12, 85);
  const edgeStrength = 0.085 * B * Math.cos(shaping.leadingEdgeSweepDeg * DEG * 0.45);
  const fuseSideBase = 0.22 * L * H * ramSkin;
  const finDihedral =
    shaping.fins === 'twin-upright' ? 0.95 * H * H
      : shaping.fins === 'twin-canted' ? 0.42 * H * H
        : 0.48 * H * H;
  const exhaustBase = nEng * (1.25 + 2.8 * nozR * nozR);
  const rotorAllAspect =
    shaping.rotors === 'contra-prop' ? 18.0
      : shaping.rotors === 'prop' ? 7.0
        : shaping.rotors === 'helo-rotor' ? 5.5
          : 0;
  const planformBase = 0.21 * S * ramSkin;
  const awacsDomeBoost = spec.role?.category === 'awacs' ? 14.0 : 0;

  const evalCell = (band: RadarBand, ei: number, ai: number): number => {
    const az = RCS_TABLE_AZ_DEG[ai]!;
    const el = RCS_TABLE_EL_DEG[ei]!;
    const f = bandFactors(band, shaping);
    const cosAz = Math.cos(az * DEG);
    const sinAz = Math.sin(az * DEG);
    const absEl = Math.abs(el);

    const poVal = poHullM2?.[ei]?.[ai];
    const hullSkin = poVal !== undefined ? poVal * (band === 'vhf' ? 1.35 : band === 's' ? 1.02 : 1.0) : 0;

    // Intake forward cavity: strongest within +-45 deg of nose and level/slightly below nose
    const intakeCone = Math.pow(Math.max(0, cosAz), 2.2) * (1 - 0.35 * (absEl / 55));
    const intakeTerm = nEng * intakeBasePerEng * f.intake * intakeCone;

    // Canopy cavity (shaded from below fuselage) & radome bulkhead
    const canopyCone = Math.pow(Math.max(0, cosAz), 1.6) * (el >= 0 ? 1.0 : 0.25);
    const canopyTerm = canopyBase * f.canopy * canopyCone;
    const radomeTerm = radomeBase * Math.pow(Math.max(0, cosAz), 3.0) * (1 - 0.3 * (absEl / 55));

    // Wing leading-edge specular flash near normal to LE sweep
    const dSweep = (az - sweepPeakAz) / 18;
    const edgeTerm = edgeStrength * f.edge * Math.exp(-0.5 * dSweep * dSweep) * (el === 0 ? 1.0 : 0.45);

    // Broadside fuselage + wing-root/vertical-fin dihedrals (peaking horizon at az=90)
    const beamCone = Math.pow(sinAz, 3.0) * (el === 0 ? 1.0 : 0.42);
    const sideTerm = poVal !== undefined
      ? (finDihedral * f.fin * 0.65 * Math.pow(sinAz, 4.0) * (el === 0 ? 1.0 : 0.25))
      : (fuseSideBase * f.body + finDihedral * f.fin) * beamCone;

    // Aft tailpipes / turbine face return (az > 105)
    const aftCone = Math.pow(Math.max(0, -cosAz), 2.0) * (1 - 0.25 * (absEl / 55));
    const tailTerm = exhaustBase * f.tail * aftCone;

    // Steep look-down / look-up planform wing & fuselage deck scattering
    const elSin = Math.sin(absEl * DEG);
    const planformTerm = poVal !== undefined
      ? 0
      : planformBase * f.body * elSin * elSin * (0.75 + 0.25 * sinAz);

    // All-aspect nose/side/belly rounding + propellers/rotors/AWACS rotodome
    const ambientSkin = poVal !== undefined ? 0 : 0.015 * S * f.body;
    const total =
      hullSkin +
      intakeTerm +
      canopyTerm +
      radomeTerm +
      edgeTerm +
      sideTerm +
      tailTerm +
      planformTerm +
      ambientSkin +
      rotorAllAspect * f.rotor +
      awacsDomeBoost;

    const round = (x: number) => (x >= 10 ? Math.round(x * 10) / 10 : Math.round(x * 100) / 100);
    return Math.max(0.25, round(total));
  };

  const buildTable = (band: RadarBand): RcsTable => ({
    band,
    azDeg: [...RCS_TABLE_AZ_DEG],
    elDeg: [...RCS_TABLE_EL_DEG],
    m2: RCS_TABLE_EL_DEG.map((_, ei) => RCS_TABLE_AZ_DEG.map((__, ai) => evalCell(band, ei, ai))),
  });

  const existing = spec.signatures?.radar;
  return {
    tables: [buildTable('x'), buildTable('s'), buildTable('vhf')],
    gearDownM2: existing?.gearDownM2 ?? Math.max(0.8, Math.round((0.03 * S + 0.4) * 10) / 10),
    bayOpenM2: existing?.bayOpenM2 ?? 0,
    flickerCorrelationDeg: existing?.flickerCorrelationDeg ?? 3,
    shaping,
  };
}
