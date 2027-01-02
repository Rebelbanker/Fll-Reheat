import type { AirfieldStatus, CampaignState, CoreSovietAirId, SovietAirTypeId } from './types';

// Which Soviet-held airfield each Soviet jet and helicopter in Iceland belongs to (ADR-081). The campaign only counts them by type; here the count is
// shared out over the fields, so that every one of them is somewhere: in the air, on alert, or parked where it can be bombed. A field with a cut
// runway keeps its aircraft: they cannot leave.

/** Types that live on the captured airfields. The transports only visit; the rest fly from the Kola or from Kiev. */
export const AIRHEAD_TYPES: readonly SovietAirTypeId[] = ['mig-31', 'su-27s', 'mig-29', 'mig-23mld', 'su-25', 'mi-24v'];
export const TRANSPORT_TYPES: readonly SovietAirTypeId[] = ['il-76md', 'an-22', 'an-12'];
/** The types that every campaign counts. Any other is a guest: a fighter that one campaign puts on the enemy's side, such as an F-5E. */
const CORE: ReadonlySet<string> = new Set<CoreSovietAirId>([
  'yak-38', 'ka-27', 'tu-95', 'tu-22m3', 'tu-16k', 'a-50', 'il-76md', 'an-22', 'an-12', 'su-25', 'mi-24v', 'mig-23mld', 'mig-29', 'su-27s', 'mig-31',
]);
export const isGuest = (id: string): boolean => !CORE.has(id);
export const guestTypes = (c: Pick<CampaignState, 'sovietAir'>): SovietAirTypeId[] => Object.keys(c.sovietAir ?? {}).filter(isGuest);
/** Everything that lives on the enemy's airfields in this campaign. */
export const airheadTypes = (c: Pick<CampaignState, 'sovietAir'>): readonly SovietAirTypeId[] => [...AIRHEAD_TYPES, ...guestTypes(c)];
const FIGHTERS: ReadonlySet<SovietAirTypeId> = new Set(['mig-31', 'su-27s', 'mig-29']);

/** Aircraft per airfield and type. */
export type StationedAircraft = Map<string, Partial<Record<SovietAirTypeId, number>>>;

function fieldsFor(c: CampaignState, id: SovietAirTypeId): AirfieldStatus[] {
  const held = c.airfields.filter((a) => a.owner === 'soviet');
  const shut = (a: AirfieldStatus): boolean => a.airheadStage === 'cratered';
  const best = held.filter((a) => a.airheadStage === 'fighter-ops' || (shut(a) && c.elapsedHours >= (a.fightersDueHour ?? 0)));
  const first = held.filter((a) => a.airheadStage === 'supplying' || a.airheadStage === 'fighter-ops' || shut(a));
  if ((FIGHTERS.has(id) || isGuest(id)) && best.length > 0) return best;
  return first.length > 0 ? first : held;
}

/** Shares out what is left of every type. Nothing is left over as long as the Soviets hold an airfield. */
export function stationAircraft(c: CampaignState): StationedAircraft {
  const out: StationedAircraft = new Map();
  for (const id of airheadTypes(c)) {
    const fields = fieldsFor(c, id);
    const n = Math.max(0, Math.floor(c.sovietAir[id]?.available ?? 0));
    for (let i = 0; i < n && fields.length > 0; i++) {
      const at = fields[i % fields.length]!.id;
      const here = out.get(at) ?? {};
      here[id] = (here[id] ?? 0) + 1;
      out.set(at, here);
    }
  }
  return out;
}
