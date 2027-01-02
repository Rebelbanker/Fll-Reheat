import type { DifficultyId } from './theater';
import {
  alignColumnAlongRoute, computeNatoAirSuperiorityPct, ensureCampaignAccounting, ensureSovietSupplyConvoys, formatCampaignClock, newCampaign, withoutRoutePoints,
  offloadAmphibiousWave, spawnCapturedAirfieldFacilities, stageAirheadAircraft,
} from './state';
import { landAirheadSams } from './samSites';
import { resolveCampaignTurn } from './turnResolver';
import {
  LANDING_SHIP_IDS,
  type CampaignState, type DevCampaignStageId, type DevCampaignStagePreset, type TheaterPackId,
} from './types';
import { refreshCampaignWeather } from './campaignWeather';
import { campaignIdOf, packStorageKey, theaterPackById } from './theaterPacks';

// Developer campaign stage presets and localStorage save/load persistence.

export const DEV_CAMPAIGN_STAGES: readonly DevCampaignStagePreset[] = [
  { id: 'stage-1-200nm', label: 'Stage 1 · 200 NM Shadowing', blurb: 'Peacetime Weapons Hold fleet 200 NM east — TSR-2 recon.' },
  { id: 'stage-2-hot-bieg', label: 'Stage 2 · 12 NM Breach & BIEG Taken (HOT!)', blurb: 'Anchored SAM ships + Kiev carrier air support, BIEG seized (VTA airlift), Anti-Ship unlocked.' },
  { id: 'stage-3-beachhead', label: 'Stage 3 · Höfn Landing & Fighter Airhead', blurb: 'Landing craft offloading troops/armour at Hornafjörður, BIEG at fighter-ops (MiG-31/Su-27), 0 NATO ground forces.' },
  { id: 'stage-4-akureyri', label: 'Stage 4 · Akureyri Fallen & Ring Road Crisis', blurb: 'BIEG/BIHN/BIAR Soviet-held (divert limited to BIKF/BIRK/BIIS), columns closing on Selfoss & Borgarnes.' },
  { id: 'stage-5-last-stand', label: 'Stage 5 · Last Stand at Hellisheiði Pass', blurb: 'Soviet spearhead at 90% (~22 km from Reykjavík) — one decisive sortie saves or loses the city.' },
  { id: 'stage-6-evac', label: 'Stage 6 · Reykjavík Fallen (Evac to Greenland)', blurb: 'Final playable failure mission: Keflavík runway takeoff, turn West out to sea toward Greenland.' },
  { id: 'stage-7-victory', label: 'Stage 7 · NATO Victory Epilogue', blurb: 'Invasion shattered and Northern Fleet withdrawing — preview victory state.' },
];

/** Construct a ready-to-fly CampaignState at any developer stage preset. */
export function createCampaignAtStage(
  stageId: DevCampaignStageId,
  difficulty: DifficultyId = 'normal',
  seed = 1986,
): CampaignState {
  let c = newCampaign(difficulty, seed);
  if (stageId === 'stage-1-200nm') return c;

  // Stage 2: Resolve Turn 1 -> 12 NM breached + Egilsstaðir seized -> HOT!
  c = resolveCampaignTurn(c, {
    missionId: 't1-recon-shadow',
    kind: 'RECON',
    destroyedUids: [],
    reconConfirmed: true,
    playerCrashed: false,
    landedAtAirfield: 'BIKF',
    airKills: 0,
  });
  if (stageId === 'stage-2-hot-bieg') return c;

  // Stage 3: Hornafjörður beachhead offloaded + BIEG staged to fighter-ops (MiG-31/Su-27 airborne)
  c.turn = 4;
  c.elapsedHours = 21;
  const clk3 = formatCampaignClock(c.elapsedHours);
  c.day = clk3.day;
  c.timeOfDay = clk3.timeOfDay;
  refreshCampaignWeather(c);
  c.phase = 2;
  const bieg = c.airfields.find((a) => a.id === 'BIEG')!;
  bieg.airheadStage = 'fighter-ops';
  bieg.stageNextHour = null;
  stageAirheadAircraft(c, 'BIEG', 'supplying');
  stageAirheadAircraft(c, 'BIEG', 'fighter-ops');
  landAirheadSams(c);
  c.batteriesFlown = 1;
  const deso = c.taskForces.find((t) => t.id === 'tf-deso')!;
  deso.x = deso.destX; deso.y = deso.destY; deso.anchored = true;
  offloadAmphibiousWave(c, deso);
  const north = c.fronts.find((f) => f.id === 'north')!;
  north.progressPct = 22;
  const vdvCol = c.formations.find((f) => f.id === 'vdv-bieg-armour');
  if (vdvCol) alignColumnAlongRoute(vdvCol, north.route, north.progressPct, 1, 46);
  const ampCol = c.formations.find((f) => f.id === 'amp-south-armour');
  const south3 = c.fronts.find((f) => f.id === 'south')!;
  if (ampCol) alignColumnAlongRoute(ampCol, south3.route, south3.progressPct, 1, 46);
  ensureSovietSupplyConvoys(c);
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  c.history.unshift(`${clk3.dateLabel} ${clk3.zuluTime} — [DEV STAGE 3] 61st Naval Infantry landed at Hornafjörður (BIHN); BIEG now at FIGHTER-OPS (MiG-31/Su-27S). Zero NATO ground forces.`);
  if (stageId === 'stage-3-beachhead') return c;

  // Stage 4: Akureyri (BIAR) captured, columns at Selfoss / Borgarnes
  c.turn = 8;
  c.elapsedHours = 33;
  const clk4 = formatCampaignClock(c.elapsedHours);
  c.day = clk4.day;
  c.timeOfDay = clk4.timeOfDay;
  refreshCampaignWeather(c);
  c.phase = 3;
  const biar = c.airfields.find((a) => a.id === 'BIAR')!;
  spawnCapturedAirfieldFacilities(c, biar, 'north', 'supplying');
  stageAirheadAircraft(c, 'BIAR', 'supplying');
  const bihn = c.airfields.find((a) => a.id === 'BIHN')!;
  bihn.airheadStage = 'fighter-ops'; bihn.stageNextHour = null;
  stageAirheadAircraft(c, 'BIHN', 'fighter-ops');
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  north.progressPct = 68;
  const south = c.fronts.find((f) => f.id === 'south')!;
  south.progressPct = 74;
  for (const fr of [north, south]) {
    for (const fm of c.formations) if (fm.frontId === fr.id && fm.kind === 'armour-column') alignColumnAlongRoute(fm, fr.route, fr.progressPct, 1, 46);
  }
  ensureSovietSupplyConvoys(c);
  c.history.unshift(`${clk4.dateLabel} ${clk4.zuluTime} — [DEV STAGE 4] Akureyri (BIAR) fell to Soviets! Friendly diverts now restricted to BIKF, BIRK & BIIS.`);
  if (stageId === 'stage-4-akureyri') return c;

  // Stage 5: Last Stand at Hellisheiði Pass (90% to Reykjavík!)
  c.turn = 11;
  c.elapsedHours = 42;
  const clk5 = formatCampaignClock(c.elapsedHours);
  c.day = clk5.day;
  c.timeOfDay = clk5.timeOfDay;
  refreshCampaignWeather(c);
  c.phase = 4;
  north.progressPct = 84;
  south.progressPct = 90;
  for (const fr of [north, south]) {
    for (const fm of c.formations) if (fm.frontId === fr.id && fm.kind === 'armour-column') alignColumnAlongRoute(fm, fr.route, fr.progressPct, 1, 46);
  }
  ensureSovietSupplyConvoys(c);
  c.history.unshift(`${clk5.dateLabel} ${clk5.zuluTime} — [DEV STAGE 5] CRITICAL: Soviet spearhead at Hellisheiði Pass (~22 km from Reykjavík)!`);
  if (stageId === 'stage-5-last-stand') return c;

  // Stage 6: Reykjavík Captured -> Evacuation West to Greenland!
  if (stageId === 'stage-6-evac') {
    south.progressPct = 100;
    const birk = c.airfields.find((a) => a.id === 'BIRK')!;
    birk.owner = 'soviet'; birk.operational = false;
    c.status = 'defeat';
    c.statusReason = 'Soviet troops and armour captured Reykjavík (BIRK). Operation Last Watch ordered — take off from Keflavík and head West to Greenland!';
    c.history.unshift(`${clk5.dateLabel} ${clk5.zuluTime} — [DEV STAGE 6] REYKJAVÍK CAPTURED! Fly final Operation Last Watch evacuation West to Greenland.`);
    return c;
  }

  // Stage 7: NATO Victory Epilogue
  for (const tf of c.taskForces) {
    for (const s of tf.ships) if (LANDING_SHIP_IDS.has(s.typeId)) s.destroyed = true;
  }
  for (const fm of c.formations) {
    if (fm.kind !== 'airfield') for (const u of fm.units) u.destroyed = true;
  }
  c.score.shipsSunk = 9;
  c.score.vehiclesDestroyed = 24;
  c.score.airfieldsDisabled = 2;
  c.status = 'victory';
  c.statusReason = 'NATO VICTORY! High-tempo TSR-2 sorties shattered the Soviet landing craft and ground columns before they could reach Reykjavík. Surviving Northern Fleet warships have withdrawn northeast.';
  c.history.unshift(`${clk5.dateLabel} ${clk5.zuluTime} — [DEV STAGE 7] NATO VICTORY! Reykjavík saved and Northern Fleet withdrawing.`);
  return c;
}

export function loadSavedCampaign(packId: TheaterPackId = 'iceland-1986'): CampaignState | null {
  try {
    const raw = localStorage.getItem(packStorageKey(packId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CampaignState;
    if (!parsed || parsed.version !== 4) return null;
    if (campaignIdOf(parsed.packId) !== campaignIdOf(packId) && packId !== 'iceland-1986') return null;
    const c = ensureCampaignAccounting(parsed);
    refreshCampaignWeather(c);
    return c;
  } catch {
    return null;
  }
}

/** The player's own war in the campaign that this one carries on from: its crews come along. */
export function campaignBefore(packId: TheaterPackId): CampaignState | null {
  const before = theaterPackById(packId).follows?.campaign;
  return before ? loadSavedCampaign(before) : null;
}

export function saveCampaign(c: CampaignState): void {
  try {
    localStorage.setItem(packStorageKey(c.packId), JSON.stringify(withoutRoutePoints(c)));
  } catch {
    /* ignore storage errors in private windows */
  }
}
