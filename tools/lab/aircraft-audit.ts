import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aircraftLibrary, aircraftModelUrl } from '../../src/data/aircraft';
import { expansionFighterById } from '../../src/data/expansionCatalog';
import { weaponLibrary } from '../../src/data/weapons';
import { fighterAiSpecFor, rcsAt, resolveLoadout, storesEffect, ZERO_STORES_RCS } from '../../src/sim';
import { summarise, sustainedTurn } from './perf';

// Modular aircraft & flight-model audit script.
// Usage:
//   npx vite-node tools/lab/aircraft-audit.ts          # audit all 30 aircraft
//   npx vite-node tools/lab/aircraft-audit.ts f-14a    # audit specific aircraft id(s)

const ROOT = process.cwd();
const AC_ROOT = join(ROOT, 'content/aircraft');

const NATO_DECOYS = new Set(['mju-7', 'rr-170']);
const SOVIET_DECOYS = new Set(['app-50-flare', 'app-50-chaff']);
const COMBAT_CATS = new Set(['fighter', 'strike']);

function filePresent(id: string, name: string): boolean {
  return existsSync(join(AC_ROOT, id, name));
}

function main(): void {
  const lib = aircraftLibrary();
  const weapons = weaponLibrary();
  const filter = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const diskIds = readdirSync(AC_ROOT)
    .filter((d) => existsSync(join(AC_ROOT, d, 'aircraft.json')))
    .sort();
  const targetIds = filter.length > 0 ? filter : diskIds;

  let failures = 0;
  console.log('=== Full Reheat Modular Aircraft Audit ===\n');
  console.log('| ID | Category | Branch | Files (Av/Lo/Ai/Ck) | Stage-1 AI | Stage-2 Flyable (ADR-107) | Issues |');
  console.log('|---|---|---|---|---|---|---|');

  for (const id of targetIds) {
    const spec = lib.get(id);
    if (!spec) {
      console.log(`| ${id} | MISSING | - | - | FAIL | FAIL | Not loaded in aircraftLibrary() |`);
      failures++;
      continue;
    }
    const rawAc = JSON.parse(readFileSync(join(AC_ROOT, id, 'aircraft.json'), 'utf8')) as {
      flyable?: boolean;
      modules?: Record<string, string>;
    };

    const hasAv = filePresent(id, 'avionics.json') || Boolean(rawAc.modules?.avionics);
    const hasLo = filePresent(id, 'loadouts.json') || Boolean(rawAc.modules?.loadouts);
    const hasAi = filePresent(id, 'ai.json') || Boolean(rawAc.modules?.ai);
    const hasCk = filePresent(id, 'cockpit.json') || Boolean(rawAc.modules?.cockpit);
    const hasGlb = Boolean(aircraftModelUrl(spec));
    const cat = spec.role?.category ?? 'MISSING';
    const branch = spec.role?.commandBranch ?? '-';
    const isFighter = cat === 'fighter';
    const isCombat = COMBAT_CATS.has(cat);

    const issues: string[] = [];

    // Core Stage-1 checks
    if (!spec.role) issues.push('missing role.*');
    if (!hasAv) issues.push('missing avionics.json');
    if (!spec.visual?.procedural && !hasGlb) issues.push('missing visual.procedural or .glb');
    if (!spec.signatures) issues.push('missing signatures');
    if (!spec.signatures?.radar?.shaping) issues.push('missing signatures.radar.shaping');
    if (!spec.damage) issues.push('missing damage');
    if (isCombat && (!hasLo || (spec.loadouts?.length ?? 0) === 0 || (spec.stations?.length ?? 0) === 0)) {
      issues.push('missing loadouts.json/stations');
    }
    if (isFighter && (!hasAi || !fighterAiSpecFor(id))) {
      issues.push('missing ai.json');
    }

    // ADR-004 countermeasure faction check
    const isNato = branch === 'raf' || branch === 'usaf' || branch === 'usn' || branch === 'usmc' || branch === 'nato';
    const isSoviet = branch === 'pvo' || branch === 'vmf' || branch === 'vvs' || branch === 'army';
    for (const d of spec.countermeasures?.dispensers ?? []) {
      const cid = d.cartridge;
      if (isSoviet && NATO_DECOYS.has(cid)) issues.push(`ADR-004 Soviet jet uses NATO decoy ${cid}`);
      if (isNato && SOVIET_DECOYS.has(cid)) issues.push(`ADR-004 NATO jet uses Soviet decoy ${cid}`);
    }

    // Verify loadout weapon ids exist
    for (const lo of spec.loadouts ?? []) {
      for (const st of lo.stores) {
        if (!weapons.has(st.weapon)) issues.push(`missing weapon "${st.weapon}" in ${lo.id}`);
      }
    }

    // Stage-2 Flyable readiness checks (ADR-107)
    const stage2Gaps: string[] = [];
    if (!hasCk || !spec.cockpit?.layoutId) stage2Gaps.push('cockpit.json');
    if (!spec.visual?.cockpitEyeM) stage2Gaps.push('cockpitEyeM');
    if (!spec.role?.blurb) stage2Gaps.push('role.blurb');
    if (spec.avionics?.radar && !spec.avionics.radar.player) stage2Gaps.push('radar.player');
    if (rawAc.flyable && stage2Gaps.length > 0) {
      issues.push(`ADR-107 flyable:true incomplete (${stage2Gaps.join(', ')})`);
    }
    if (rawAc.flyable && id !== 'tsr2') {
      issues.push('ADR-107 flyable:true set without TSR-2 exception');
    }

    const stage1 = issues.length === 0 ? 'READY' : 'FAIL';
    const stage2 = rawAc.flyable && stage2Gaps.length === 0
      ? 'FLYABLE'
      : stage2Gaps.length === 0
        ? 'POLISHED (off)'
        : `AI-ONLY (needs ${stage2Gaps.join(', ')})`;

    if (issues.length > 0) failures++;
    console.log(
      `| ${id} | ${cat} | ${branch} | ${hasAv ? 'Y' : '-'}/${hasLo ? 'Y' : '-'}/${hasAi ? 'Y' : '-'}/${hasCk ? 'Y' : '-'} | ${stage1} | ${stage2} | ${issues.length > 0 ? issues.join('; ') : 'ok'} |`,
    );
  }

  // Performance summary vs reference benchmarks for combat/fighter types
  const perfIds = targetIds.filter((id) => {
    const s = lib.get(id);
    return s && COMBAT_CATS.has(s.role?.category ?? '');
  });
  if (perfIds.length > 0) {
    console.log('\n### Flight Performance vs `content/reference/expansion-fighters.json` Benchmarks (50% Internal Fuel, Clean)\n');
    console.log('| ID | SL Max (kt/M) | SL Dry (kt) | High M (Sim / Ref) | Climb SL (m/s) | STR SL (Sim / Ref °/s) | STR 15k ft (Sim / Ref °/s) | Range Hi (km) |');
    console.log('|---|---|---|---|---|---|---|---|');
    for (const id of perfIds) {
      const spec = lib.get(id);
      if (!spec) continue;
      const ai = fighterAiSpecFor(id);
      const load = { fuelKg: spec.mass.fuelCapacityKg * 0.5, storesKg: 0, dragAreaM2: 0 };
      const sum = summarise(
        spec,
        load,
        { altM: ai?.patrolAltM ?? 6000, mach: ai?.patrolMach ?? 0.78 },
        ai?.interceptMach?.[0] ?? 0.9,
      );
      const strMid = sustainedTurn(spec, load, 4572);
      const ref = expansionFighterById(id);
      const refM = ref?.maxMach !== undefined ? ref.maxMach.toFixed(2) : '-';
      const refStrSl = ref?.sustainedTurnDegS?.sl_or_1km !== undefined ? ref.sustainedTurnDegS.sl_or_1km.toFixed(1) : '-';
      const refStrMid = ref?.sustainedTurnDegS?.mid_15kft !== undefined ? ref.sustainedTurnDegS.mid_15kft.toFixed(1) : '-';
      console.log(
        `| ${id} | ${Math.round(sum.lowMaxKt)} / ${sum.lowMaxMach.toFixed(2)} | ${Math.round(sum.lowDryKt)} | ${sum.highMaxMach.toFixed(2)} / ${refM} | ${Math.round(sum.climbMs)} | ${sum.sustainedDegS.toFixed(1)} / ${refStrSl} | ${strMid.degS.toFixed(1)} / ${refStrMid} | ${Math.round(sum.rangeHighKm)} |`,
      );
    }
  }

  // RCS & Loadout Signature summary
  console.log('\n### 3D Multi-Band Radar Cross Section (X / VHF Band, Clean vs Heaviest Loadout)\n');
  console.log('| ID | Shaping | Clean Nose X | Beam X | VHF Nose | Heaviest Loadout | Loaded Nose | Ventral SAM | ×Det |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  const dirNose = { x: 1, y: 0, z: 0 };
  const dirVentral = { x: 0.707, y: 0.383, z: 0.591 };
  const dirBeam = { x: 0, y: 1, z: 0 };
  for (const id of targetIds) {
    const spec = lib.get(id);
    if (!spec?.signatures?.radar) continue;
    const rad = spec.signatures.radar;
    const sh = rad.shaping;
    const cleanNose = rcsAt(rad, 'x', dirNose, { gearDown: 0, bayOpen: 0, storesM2: 0, storesProfile: ZERO_STORES_RCS });
    const cleanBeam = rcsAt(rad, 'x', dirBeam, { gearDown: 0, bayOpen: 0, storesM2: 0, storesProfile: ZERO_STORES_RCS });
    const cleanVhf = rcsAt(rad, 'vhf', dirNose, { gearDown: 0, bayOpen: 0, storesM2: 0, storesProfile: ZERO_STORES_RCS });

    let worstName = '-';
    let worstNose = cleanNose;
    let worstSam = rcsAt(rad, 'x', dirVentral, { gearDown: 0, bayOpen: 0, storesM2: 0, storesProfile: ZERO_STORES_RCS });
    if (spec.stations && spec.loadouts) {
      for (const lo of spec.loadouts) {
        const carried = resolveLoadout(lo, spec.stations, weapons);
        const eff = storesEffect(carried, 0);
        const nose = rcsAt(rad, 'x', dirNose, { gearDown: 0, bayOpen: 0, storesM2: eff.rcsM2, storesProfile: eff.rcsProfile });
        if (nose > worstNose) {
          worstNose = nose;
          worstName = lo.id;
          worstSam = rcsAt(rad, 'x', dirVentral, { gearDown: 0, bayOpen: 0, storesM2: eff.rcsM2, storesProfile: eff.rcsProfile });
        }
      }
    }
    const detFactor = cleanNose > 0 ? Math.pow(worstNose / cleanNose, 0.25) : 1;
    const shapingLabel = sh ? `${sh.intake} / ${sh.leadingEdgeSweepDeg}°` : 'MISSING';
    console.log(
      `| ${id} | ${shapingLabel} | ${cleanNose.toFixed(2)} m² | ${cleanBeam.toFixed(1)} m² | ${cleanVhf.toFixed(2)} m² | ${worstName} | ${worstNose.toFixed(2)} m² | ${worstSam.toFixed(2)} m² | ×${detFactor.toFixed(2)} |`,
    );
  }

  console.log(`\nAudit complete: ${targetIds.length} checked, ${failures} with issues.`);
  if (failures > 0) process.exit(1);
}

main();
