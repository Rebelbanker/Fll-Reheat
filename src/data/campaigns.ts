import type { CampaignFile } from '../campaign/campaignFile';
import { composeCampaign, parseCampaign } from './campaignLoader';
import type { Json } from './mergeData';

// The campaigns that come with the game: every folder in content/campaigns/ whose name does not start with "_", read and checked at startup.

const PREFIX = '../../content/campaigns/';
const files = import.meta.glob(['../../content/campaigns/*/*.json', '!../../content/campaigns/_*/*.json'], { eager: true, import: 'default' }) as Record<string, unknown>;

const raws = new Map<string, Json>();

/** A campaign of the game as it is in its folder, put together but not checked: what "basedOn" starts from. */
export function rawCampaign(id: string): Json | undefined {
  const done = raws.get(id);
  if (done) return done;
  const main = files[`${PREFIX}${id}/campaign.json`];
  if (!main) return undefined;
  const raw = composeCampaign(main as Json, (name) => files[`${PREFIX}${id}/${name}`], rawCampaign);
  raws.set(id, raw);
  return raw;
}

/** All of them, by id. */
export const rawCampaigns = (): ReadonlyMap<string, Json> => new Map(folders().map((id) => [id, rawCampaign(id)!]));

const folders = (): string[] => Object.keys(files).filter((p) => p.endsWith('/campaign.json')).map((p) => p.split('/').at(-2)!);

export function builtInCampaigns(): CampaignFile[] {
  return folders().map((folder) => {
    const file = parseCampaign(rawCampaign(folder)!);
    if (file.id !== folder) throw new Error(`The campaign in content/campaigns/${folder}/ has id "${file.id}"; the id must match the folder name.`);
    return file;
  }).sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.id.localeCompare(b.id));
}
