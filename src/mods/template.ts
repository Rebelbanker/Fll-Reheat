import type { AircraftSpec, Vec3Tuple } from '../sim/aircraft';
import type { DamagePart } from '../sim/combat/damage';

// Scales one of our own aircraft to another size, to fill in what a mod's files do not say: wheels, places that hit the ground, where it can
// be hurt, how it looks to radar and heat-seekers.

export interface Dimensions {
  lengthM: number;
  spanM: number;
  heightM: number;
  /** Empty weight plus a normal load of fuel. */
  massKg: number;
  engineCount: number;
}

const r2 = (v: number): number => Math.round(v * 100) / 100;

export function scaledTemplate(base: AircraftSpec, d: Dimensions): AircraftSpec {
  const t = structuredClone(base);
  const sx = d.lengthM / base.geometry.lengthM;
  const sy = d.spanM / base.geometry.spanM;
  const sz = d.heightM / base.geometry.heightM;
  const sm = d.massKg / base.mass.referenceMassKg;
  const at = (p: Vec3Tuple): Vec3Tuple => [r2(p[0] * sx), r2(p[1] * sy), r2(p[2] * sz)];

  for (const u of t.gear.units) {
    u.attachM = at(u.attachM);
    u.freeLengthM = r2(u.freeLengthM * sz);
    u.strokeM = r2(Math.max(0.2, u.strokeM * sz));
    u.springNPerM = Math.round(u.springNPerM * sm);
    u.dampCompressNsPerM = Math.round(u.dampCompressNsPerM * sm);
    u.dampReboundNsPerM = Math.round(u.dampReboundNsPerM * sm);
    if (u.drawing) {
      u.drawing.rootM = at(u.drawing.rootM);
      u.drawing.wheelRadiusM = r2(u.drawing.wheelRadiusM * Math.cbrt(sm));
      u.drawing.wheelWidthM = r2(u.drawing.wheelWidthM * Math.cbrt(sm));
    }
  }
  for (const c of t.gear.crashPoints) c.posM = at(c.posM);

  if (t.damage) {
    const engine = t.damage.parts.find((p) => p.kind === 'engine')!;
    const others: DamagePart[] = t.damage.parts.filter((p) => p.kind !== 'engine').map((p) => ({ ...p, box: [at(p.box[0]), at(p.box[1])] }));
    const [a, b] = [at(engine.box[0]), at(engine.box[1])];
    const n = d.engineCount;
    const wide = 1.3;
    for (let i = 0; i < n; i++) {
      const mid = (i - (n - 1) / 2) * (wide + 0.1);
      others.push({ ...engine, id: `engine-${i + 1}`, name: n === 1 ? 'engine' : `engine ${i + 1}`, box: [[a[0], r2(mid - wide / 2), a[2]], [b[0], r2(mid + wide / 2), b[2]]], engine: i });
    }
    t.damage.parts = others;
  }
  for (const disp of t.countermeasures?.dispensers ?? []) disp.posM = at(disp.posM);
  if (t.signatures) {
    const area = sx * sz;
    for (const table of t.signatures.radar.tables) table.m2 = table.m2.map((row) => row.map((v) => r2(v * area)));
    const look = t.signatures.visual?.presentedAreaM2;
    if (look) { look.front = r2(look.front * sy * sz); look.side = r2(look.side * sx * sz); look.top = r2(look.top * sx * sy); }
  }
  return t;
}
