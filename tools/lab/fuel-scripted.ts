// Scripted aircraft (helicopters, attack jets, bombers, transports, AWACS) on their own fuel, from the air until home (ADR-133).
// IDS=mi-24v,su-25 SHARE=0.35 npx vite-node tools/lab/fuel-scripted.ts   SEE=1: the player watches the landing. FOES=1: something to
// attack. SHARE=1000: fuel never runs short, as it was before. TRACE=1: every half minute.
import { aircraftById } from '../../src/data/aircraft';
import { airfieldById } from '../../src/data/airfields';
import { groundContent } from '../../src/data/ground';
import { weaponLibrary } from '../../src/data/weapons';
import { Engagement, flatWorld, loadoutEffect, startAirborne, targetDataFromAircraft, type BattleEnvironment } from '../../src/sim';

const JOBS: Record<string, { team: 'blue' | 'red'; kt: number; altM: number; km: number; cas?: 'gunship' | 'fixed-wing'; home?: string }> = {
  'mi-24v': { team: 'red', kt: 120, altM: 450, km: 60, cas: 'gunship', home: 'BIEG' },
  'ka-27': { team: 'red', kt: 110, altM: 650, km: 60, home: 'BIEG' },
  'su-25': { team: 'red', kt: 300, altM: 1200, km: 120, cas: 'fixed-wing', home: 'BIEG' },
  tsr2: { team: 'blue', kt: 360, altM: 950, km: 300, cas: 'fixed-wing', home: 'BIKF' },
  'e-3a': { team: 'blue', kt: 290, altM: 9200, km: 150, home: 'BIKF' },
  'c-130h': { team: 'blue', kt: 220, altM: 1200, km: 150, home: 'BIKF' },
  'p-3c': { team: 'blue', kt: 240, altM: 2800, km: 230, home: 'BIKF' },
  'tu-95': { team: 'red', kt: 210, altM: 5100, km: 200 },
  'tu-22m3': { team: 'red', kt: 380, altM: 7400, km: 200 },
};
const weapons = weaponLibrary();
const FLAT_ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
const tsr2 = aircraftById('tsr2');
for (const id of (process.env.IDS ?? Object.keys(JOBS).join(',')).split(',')) {
  const j = JOBS[id]!;
  const spec = aircraftById(id);
  const field = airfieldById(j.home ?? 'BIKF')!;
  const ref = { airfieldId: field.id, name: field.name, faction: j.team === 'red' ? 'soviet' as const : 'nato' as const, operational: true, runway: field.runways[0]! };
  const mid = { x: (ref.runway.ends[0].xM + ref.runway.ends[1].xM) / 2, y: (ref.runway.ends[0].yM + ref.runway.ends[1].yM) / 2 };
  // The player is far away, or beside the runway to see the landing with SEE=1.
  const at = process.env.SEE ? { x: mid.x + 4000, y: mid.y } : { x: mid.x, y: mid.y - 900_000 };
  const { effect } = loadoutEffect(tsr2, 'clean', weapons);
  const player = startAirborne(tsr2, flatWorld(), { ...at, altitudeMslM: 6000, headingRad: 0, speedMs: 250, fuelKg: 9000, throttle: 0.7, stores: effect });
  const eng = new Engagement({
    env: FLAT_ENV, player: player.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 0, hostilitiesOpen: true, seed: 11, stores: [], groundAt: () => 0,
    playerAircraftId: 'tsr2', runways: [ref], hostileWeapons: weapons,
  });
  const sgn = j.team === 'red' ? -1 : 1;
  const t = eng.addTarget(targetDataFromAircraft(spec, j.kt, id), { px: mid.x + sgn * j.km * 1000, py: mid.y + 8000, headingRad: 1.4, legM: 30_000, turnRadiusM: 4000, z: j.altM, right: true }, 0, j.team, {
    initialFuelFrac: Number(process.env.SHARE ?? 0.35), rtbAirfieldId: j.home, casRole: j.cas,
  });
  if (process.env.FOES) {
    const type = groundContent().types.find((g) => g.id === (j.team === 'red' ? 'lav-25' : 'bmp-2'))!;
    eng.strike.addGround(Array.from({ length: 24 }, (_, i) => ({
      uid: `foe-${i}`, type, pos: { x: t.track.px + (i % 6) * 900, y: t.track.py + Math.floor(i / 6) * 900, z: 0 }, headingRad: 0, damage: 0, destroyed: false,
    })));
  }
  let attacks = 0;
  let turned: string | null = null;
  const dt = 0.05;
  let s = 0;
  for (; s < 4 * 3600 && !t.landed && !t.fall && t.baseTraffic?.phase !== 'turnaround'; s += dt) {
    eng.step(dt);
    for (const ev of eng.events.splice(0)) if (ev.kind === 'aiCasAttack') attacks++;
    if (!turned && t.tanks?.goingHome) turned = `turned for home after ${(s / 60).toFixed(0)} min with ${t.tanks.fuelKg.toFixed(0)} kg (needs ${t.tanks.bingoKg.toFixed(0)})`;
    if (process.env.TRACE && Math.round(s / dt) % (30 / dt) === 0) console.log((s / 60).toFixed(0), 'min', t.entity.pos.z.toFixed(0), 'm', Math.hypot(t.entity.vel.x, t.entity.vel.y).toFixed(0), 'm/s', Math.hypot(t.entity.pos.x - mid.x, t.entity.pos.y - mid.y).toFixed(0), t.tanks?.fuelKg.toFixed(0), t.tanks && (t.tanks.burnKgS * 60).toFixed(0), t.baseTraffic?.phase ?? '', (Math.atan2(t.entity.vel.x, t.entity.vel.y) * 57.3).toFixed(0), (t.entity.pos.x - mid.x).toFixed(0), (t.entity.pos.y - mid.y).toFixed(0));
  }
  const end = t.fall ? 'RAN DRY' : t.landed || t.baseTraffic ? 'home' : 'still up';
  console.log(id.padEnd(9), turned ?? 'never turned', `| ${end} after ${(s / 60).toFixed(0)} min, ${((t.tanks?.fuelKg ?? 0) / spec.mass.fuelCapacityKg * 100).toFixed(0)} % left${process.env.FOES ? `, ${attacks} attacks` : ''}`);
}
