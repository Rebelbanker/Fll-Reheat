// Lab helper: TWEAK='{"ship-kirov":{"multipathNoiseDeg":4}}' overrides radar figures of a SAM for one run.
import { SAM_CATALOG } from '../src/sim';
for (const [id, v] of Object.entries(JSON.parse(process.env.TWEAK ?? '{}'))) Object.assign((SAM_CATALOG as any)[id].radar.radar, v);
