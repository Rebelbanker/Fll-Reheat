import { isBridgeDown, campaignBridges } from './bridges';
import { aboutCount } from './intel';
import { formatCampaignClockForState, frontPosition, isNatoInContactWithFront, liveCount } from './state';
import { columnLoads, convoyTransports } from './supply';
import { frontDef, theaterPackById } from './theaterPacks';
import type { CampaignState, WarNews } from './types';

// What NATO hears of the war as it goes on (ADR-066): from radar, from people along the road, from its own side. One list serves the radio
// in flight, the ops room and the times in the debrief. It is worked out by comparing the war before and after a step, so nothing can be
// reported that did not happen. What NATO could not know is left out.

interface FrontNow { active: boolean; sector: string; x: number; y: number; vehicles: number; contact: boolean; dry: boolean }

export interface WarDigest {
  hot: boolean;
  status: CampaignState['status'];
  fields: Record<string, string>;
  fronts: Record<string, FrontNow>;
  groups: Record<string, { ships: number; waves: number; anchored: boolean }>;
  convoys: Record<string, { transports: number; landed: boolean }>;
  relief: boolean;
  down: string[];
  batteries: string[];
  /** NATO columns behind a river, or on the way to one. */
  rivers: Record<string, string>;
  jets: number;
  polarLows: number;
}

export function warDigest(c: CampaignState): WarDigest {
  const fronts: WarDigest['fronts'] = {};
  for (const f of c.fronts) {
    const vehicles = c.formations.reduce((n, x) => n + (x.faction === 'soviet' && x.kind === 'armour-column' && x.frontId === f.id ? liveCount(x.units) : 0), 0);
    const p = frontPosition(f);
    fronts[f.id] = {
      active: f.active, sector: p.sectorName, x: p.x, y: p.y, vehicles,
      contact: f.active && vehicles > 0 && f.natoStrength > 0 && isNatoInContactWithFront(c, f).inContact,
      dry: columnLoads(c, f.id) <= 0,
    };
  }
  return {
    hot: c.hostilitiesOpen,
    status: c.status,
    fields: Object.fromEntries(c.airfields.map((a) => [a.id, `${a.owner}/${a.owner === 'soviet' ? a.airheadStage : ''}`])),
    fronts,
    groups: Object.fromEntries(c.taskForces.map((t) => [t.id, { ships: liveCount(t.ships), waves: t.offloadWaves, anchored: t.anchored }])),
    convoys: Object.fromEntries((c.natoConvoys ?? []).map((v) => [v.id, { transports: convoyTransports(v).length, landed: v.landed }])),
    relief: c.natoReliefArrived,
    down: campaignBridges(c).filter((b) => isBridgeDown(c, b.id)).map((b) => b.id),
    batteries: c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'sam-battery' && liveCount(f.units) > 0).map((f) => f.id),
    rivers: Object.fromEntries(c.formations.flatMap((f) => (f.riverLine ? [[f.frontId, `${f.riverLine.bridgeId}/${f.riverLine.reached ? 'held' : 'making for'}`]] : []))),
    jets: c.squadron.airframesAvailable,
    polarLows: c.polarLowHours?.length ?? 0,
  };
}

const plain = (name: string): string => name.replace(/\s*\([^)]*\)/g, '').trim();

/** The news between `was` and the state now. */
export function newsSince(was: WarDigest, c: CampaignState): WarNews[] {
  const now = warDigest(c);
  const side = (id: string): string => frontDef(c, id).long.toLowerCase();
  const out: WarNews[] = [];
  const pack = theaterPackById(c.packId);
  const say = (text: string, big = false, at?: { x: number; y: number }): void => {
    out.push({ hour: c.elapsedHours, text, ...(big ? { big } : {}), ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) });
  };
  if (now.hot && !was.hot) {
    say(`The Soviet fleet has crossed the 12-mile line. Paratroops are down at ${plain(c.airfields.find((a) => a.id === pack.airheadBase)?.name ?? pack.airheadBase)}.`, true);
    return out;
  }
  for (const af of c.airfields) {
    const a = was.fields[af.id];
    const b = now.fields[af.id];
    if (a === b) continue;
    const name = plain(af.name);
    if (b === 'soviet/fighter-ops') say(`Radar shows Soviet fighters flying from ${name}.`, true, af);
    else if (b === 'soviet/supplying' && a === 'soviet/cratered') say(`Transports are landing at ${name} again.`, true, af);
    else if (b === 'soviet/supplying') say(`Radar shows Soviet transports going into ${name}.`, false, af);
    else if (af.owner === 'soviet' && !a?.startsWith('soviet')) say(`Locals say Soviet troops hold ${name}.`, true, af);
    else if (af.owner === 'contested') say(`There is fighting at ${name}.`, true, af);
    else if (af.owner === 'nato') say(`${name} is in NATO hands again.`, true, af);
  }
  for (const [id, f] of Object.entries(now.fronts)) {
    const old = was.fronts[id];
    if (!old || !f.active) continue;
    if (old.active && old.vehicles > 0 && f.vehicles === 0) { say(`Nothing is moving on the ${side(id)} road any more.`, true, f); continue; }
    if (f.vehicles === 0) continue;
    if (!old.active) say(`Soviet vehicles are on the ${side(id)} road near ${f.sector}.`, true, f);
    else if (f.contact && !old.contact) say(`NATO troops are fighting the ${side(id)} column near ${f.sector}.`, true, f);
    else if (f.sector !== old.sector) say(`Locals see the ${side(id)} column near ${f.sector}, ${aboutCount(f.vehicles)} vehicles.`, false, f);
    if (f.dry && !old.dry) say(`The ${side(id)} column has stopped near ${f.sector}. It looks out of fuel.`, true, f);
  }
  for (const tf of c.taskForces) {
    const old = was.groups[tf.id];
    const g = now.groups[tf.id]!;
    if (!old) { if (g.ships > 0) say(`Radar shows ${g.ships} more ships coming in: ${plain(tf.name)}.`, true, tf); continue; }
    if (g.waves > old.waves) say(`Landing craft are going ashore at ${plain(c.airfields.find((a) => a.id === pack.beachheadBase)?.name ?? pack.beachheadBase)}.`, true, tf);
    if (g.anchored && !old.anchored && tf.role === 'supply') say('The Soviet supply ships are off the beach.', false, tf);
    if (g.ships < old.ships) say(`${g.ships === 0 ? 'Nothing is left of the' : 'One ship fewer on radar in the'} ${plain(tf.name)}.`, false, tf);
  }
  for (const v of c.natoConvoys ?? []) {
    const old = was.convoys[v.id];
    const g = now.convoys[v.id]!;
    if (!old) continue;
    if (g.transports < old.transports) say(`The ${v.name} has been hit by a submarine. ${g.transports} transports are still coming.`, true);
    if (g.landed && !old.landed && g.transports > 0) say(`The ${v.name} is in ${pack.capitalName}. Troops and vehicles are coming ashore.`, true);
  }
  if (now.relief && !was.relief && !(c.natoConvoys ?? []).length) say('The first NATO relief has landed.', true);
  for (const fm of c.formations) {
    if (!fm.riverLine || now.rivers[fm.frontId] === was.rivers[fm.frontId]) continue;
    const river = campaignBridges(c).find((b) => b.id === fm.riverLine!.bridgeId)?.river ?? 'next river';
    say(fm.riverLine.reached
      ? `NATO troops on the ${side(fm.frontId)} road hold the far bank of the ${river}. They have blown the bridge.`
      : `NATO troops on the ${side(fm.frontId)} road are falling back to the ${river}.`, true, fm);
  }
  for (const b of campaignBridges(c)) {
    if (was.down.includes(b.id) && !now.down.includes(b.id)) say(`Locals say engineers have opened the ${b.river} bridge.`, true);
  }
  if (now.batteries.some((b) => !was.batteries.includes(b))) say('Locals report missile launchers being set up. The place is not certain.');
  if (now.jets > was.jets) say(`One more jet is ready: ${now.jets} now.`);
  if (now.polarLows > was.polarLows) say('The met office warns of a storm coming in.');
  if (now.status !== was.status && c.statusReason) say(c.statusReason, true);
  return out;
}

export const newsTime = (c: CampaignState, n: WarNews): string => formatCampaignClockForState({ elapsedHours: n.hour, packId: c.packId }).zuluTime;
