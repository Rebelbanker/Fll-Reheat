"""Every weapon, pod and launcher of the game: python3 weapons.py [ids] --out DIR. Sizes from content/weapons/*/weapon.json; shapes from published dimensions and photographs (see SOURCES.md).
Model axes: nose forward, origin at the middle of the length on the body's centre line. Markers: at_hang, at_motor_1; launchers: at_mount, at_slot_n."""
import argparse, re
from fr_aircraft import *
ap = argparse.ArgumentParser(); ap.add_argument('ids', nargs='*'); ap.add_argument('--out', default='/home/claude/work/out/weapons'); ap.add_argument('--size', type=int, default=512); A = ap.parse_args()

class Store:
    """d = metres aft of the nose."""
    def __init__(self, id, L): self.id, self.L, self.parts, self.M, self.ink = id, L, [], [], []
    def y(self, d): return self.L / 2 - d
    def add(self, *p): self.parts.extend(p); return p[0]
    def turn(self, prof, name='body', n=20, at=(0, 0), **kw): return self.add(turn(name, [(d, max(r, 1e-4)) for d, r in prof], (at[0], self.y(0), at[1]), (0, -1, 0), n, hidden_ok=True, sharp=32, **kw))
    def fins(self, pts, n=4, roll=45, t=.008, name='fin', r0=0., node=None):
        """One fin as (d, radius) outline points from root front to root rear; copies round the body."""
        m = len(pts)
        for k in range(n):
            a = math.radians(roll + k * 360 / n); u, v = np.array([math.cos(a), 0, math.sin(a)]), np.array([-math.sin(a), 0, math.cos(a)]); c = sum(d for d, _ in pts) / m; q = sum(r for _, r in pts) / m; V = []
            for s in (1, -1):
                V += [u * r + np.array([0, self.y(d), 0]) + v * s * t * .12 for d, r in pts]
            for s in (1, -1): V.append(u * q + np.array([0, self.y(c), 0]) + v * s * t * .5)
            V = np.array(V); F, uv = [], []
            for s in (0, 1):
                for i in range(m):
                    j = (i + 1) % m; f = (i + s * m, j + s * m, 2 * m + s); f = f if s == 0 else f[::-1]; F.append(f); uv.append([((V[g] @ u), V[g][1]) if s == 0 else (V[g] @ u + 5, V[g][1]) for g in f])
            for i in range(m): j = (i + 1) % m; F.append((i, i + m, j + m, j)); uv.append([(10 + i, 0), (10 + i, .01), (10.2 + i, .01), (10.2 + i, 0)])
            p = Part(name, V, F, uv, [[(0, 0)] * len(f) for f in F], hidden_ok=True, sharp=20, node=node, hinge=((0, 0, 0), (1, 0, 0)) if node else None).outward(); self.add(p)
    def box(self, lo, hi, name='body', **kw): return self.add(box(name, (lo[0], self.y(hi[1]), lo[2]), (hi[0], self.y(lo[1]), hi[2]), hidden_ok=True, **kw))
    def hang(self, r, d=None): self.M.append(('at_hang', (0, self.y(self.L / 2 if d is None else d), r), None))
    def motor(self, d=None, r=.05): self.M.append(('at_motor_1', (0, self.y(self.L if d is None else d), 0), dict(radius=round(r, 3)))); self.turn([(self.L - .002 if d is None else d, r), ((self.L if d is None else d) - .06, r * .6), ((self.L if d is None else d) - .14, 1e-4)], 'hole', 14)
    def save(self, cols, bands=(), label=None, lods=(260, 60), dirt=.10):
        """cols = {part name: (colour, roughness, metal)}; bands = [(d0, d1, colour)] on the body; label = (text, d, colour, height)."""
        ps = [p for p in self.parts if p.F]; px = lay_out(ps, A.size); cv = Canvas(ps, A.size); ao = bake_shade(ps, 512, 8, dist=.4); pt = Paint(cv, px); D = self.y(0) - cv.pos[..., 1]
        pt.flat(cv.mask, '#8d9293', .5); pt.flat(pt.where('hole'), '#141312', .9); pt.flat(pt.where('glass'), '#12171a', .06); pt.flat(pt.where('steel'), '#8b8d8c', .32, .85); pt.flat(pt.where('black'), '#1a1b1c', .6)
        for k, c in cols.items(): pt.flat(pt.where(k), *c)
        for a, b, c in bands: m = pt.where('body') & (D >= a) & (D < b); pt.flat(m, c, .5)
        for s in self.ink: pt.groove(pt.where('body'), D - s, width=.006, dark=.5)
        if label: t, d, c, h = label; im = text(t, c); w = h * im.width / im.height; [pt.decal(im, ('body',), v, (self.y(d), 0), (w, h)) for v in 'LR']
        weather(pt, tuple({p.paint for p in ps} - {'glass', 'hole'}), tone=.05, grime=dirt); pics = pt.finish(ao, ao_dark=.4); [setattr(p, 'keep', p.paint == 'hole' or p.node == 'deployed') for p in ps]; kind = 'sams' if re.match(r'sa-|ihawk|rapier', self.id) else 'launchers' if self.id.startswith(('rail', 'rack', 'ejector')) else 'weapons'; o = f'{A.out}/{kind}/{self.id}'; os.makedirs(o, exist_ok=True); export(f'{o}/{self.id}.glb', ps, pics, lods, self.M)

ogive = lambda L, R, n=8, tip=0.: [(L * (1 - math.cos(a)) if 0 else L * i / n, tip + (R - tip) * math.sqrt(max(0, 1 - (1 - i / n) ** 2)) ** 1.15) for i, a in enumerate(np.linspace(0, math.pi / 2, n + 1))]
dome = lambda R, d=0., n=5: [(d + R * (1 - math.cos(a)), R * math.sin(a)) for a in np.linspace(0, math.pi / 2, n)]
GREY, WHITE, GREEN = ('#9a9f9f', .45), ('#d3d5d1', .42), ('#3d4733', .6)
B = {}
def weapon(f): B[f.__name__.replace('_', '-')] = f; return f

def sidewinder(id, all_aspect):
    s = Store(id, 2.87); r = .0635; s.turn([(d, q) for d, q in dome(.034, .0)], 'glass', 14); s.turn([(.03, .034), (.05, .040), (.16, .0555), (.28, r), (.63, r)], 'seeker', 18); s.turn([(.63, r), (1.03, r), (2.80, r), (2.87, .060)], 'body', 18); s.ink = [.86, 1.03, 2.78]
    if all_aspect: s.fins([(.33, .06), (.43, .17), (.45, .279), (.50, .279), (.475, .17), (.53, .06)], t=.014, name='canard')
    else: s.fins([(.33, .06), (.50, .25), (.54, .25), (.54, .06)], t=.014, name='canard')
    s.fins([(2.17, .06), (2.50, .315), (2.84, .315), (2.84, .06)], t=.014)
    for k in range(4): a = math.radians(45 + 90 * k); c = np.array([math.cos(a), 0, math.sin(a)]) * .29; s.add(turn('steel', [(0, 1e-4), (0, .035), (.016, .035), (.016, 1e-4)], (c[0], s.y(2.80), c[2]), (-math.sin(a), 0, math.cos(a)), 10, hidden_ok=True))
    s.motor(r=.045); s.hang(r, 1.57)
    s.save(dict(seeker=('#6b7072', .4, .4), canard=('#55595a', .45, .5), fin=('#c9ccca', .45), body=('#c9ccca', .42)), [(.86, .90, '#c9a227'), (1.06, 1.10, '#6b4427')], ('AIM-9L' if all_aspect else 'AIM-9 TEST', 1.45, '#25282a', .035))
B['aim-9l'] = lambda: sidewinder('aim-9l', True); B['aim-9-rear-test'] = lambda: sidewinder('aim-9-rear-test', False)
def sparrow(id, L, lab, col, radome):
    s = Store(id, L); r = .1015; s.turn(ogive(.55, r), 'radome', 22); s.turn([(.55, r), (L - .04, r), (L, .09)], 'body', 22); s.ink = [.62, 1.2, 1.62, 2.15]
    s.fins([(1.28, .1), (1.72, .51), (1.78, .51), (1.84, .1)], t=.03, name='wing'); s.fins([(L - .45, .1), (L - .08, .405), (L - .02, .405), (L - .02, .1)], t=.02); s.box((-.02, .9, .09), (.02, 2.9, .115)); s.motor(r=.07); s.hang(r)
    s.save(dict(radome=radome, body=col, wing=col, fin=col), [(1.95, 2.0, '#c9a227'), (2.3, 2.35, '#6b4427')], (lab, 2.55, '#25282a', .05))
B['aim-7m'] = lambda: sparrow('aim-7m', 3.66, 'AIM-7M', ('#c3c7c6', .45), ('#dad9d0', .5)); B['skyflash'] = lambda: sparrow('skyflash', 3.68, 'SKY FLASH', ('#8f979a', .45), ('#c8c5b6', .5))
@weapon
def red_top():
    s = Store('red-top', 3.27); r = .1125; s.turn(dome(.095, 0, 5), 'glass', 10); s.turn([(.095, .095), (.10, .10), (.30, r), (.55, r)], 'seeker', 20); s.turn([(.55, r), (3.1, r), (3.27, .10)], 'body', 20); s.ink = [.55, 1.05, 1.5, 2.5]
    s.fins([(1.35, .11), (1.78, .454), (2.25, .454), (2.25, .11)], t=.025, name='wing'); s.fins([(2.66, .11), (2.84, .34), (3.08, .34), (3.08, .11)], t=.022); s.motor(r=.075); s.hang(r); s.save(dict(seeker=('#585c5d', .4, .4), body=('#cfd1cc', .4), wing=('#cfd1cc', .4), fin=('#b9322c', .45)), [(.72, .78, '#b9322c'), (1.1, 1.14, '#c9a227')], ('RED TOP', 1.9 - .6, '#25282a', .05))
@weapon
def r_60m():
    s = Store('r-60m', 2.09); r = .06; s.turn(dome(.03), 'glass', 12); s.turn([(.03, .03), (.10, .045), (.22, r), (.40, r)], 'seeker', 16); s.turn([(.40, r), (2.06, r), (2.09, .056)], 'body', 16); s.ink = [.4, .66, 1.1]
    s.fins([(.12, .045), (.14, .10), (.19, .10), (.19, .055)], t=.006, name='canard'); s.fins([(.42, .058), (.53, .145), (.63, .145), (.60, .058)], t=.010, name='canard'); s.fins([(1.12, .058), (1.80, .195), (2.05, .195), (2.05, .058)], t=.012); s.motor(r=.04); s.hang(r, 1.15)
    s.save(dict(seeker=('#8a8e8e', .4, .3), body=('#d6d8d4', .42), fin=('#d6d8d4', .42), canard=('#8a8e8e', .4, .4)), [(.70, .73, '#b3272b'), (1.0, 1.03, '#2b2d2e')], ('Р-60М', .88, '#25282a', .035))
@weapon
def r_73():
    s = Store('r-73', 2.9); r = .085; s.turn(dome(.045), 'glass', 12); s.turn([(.045, .045), (.14, .064), (.34, r), (.55, r)], 'seeker', 18); s.turn([(.55, r), (2.9, r)], 'body', 18); s.ink = [.55, .95, 1.4, 2.5]
    s.fins([(.20, .07), (.22, .13), (.25, .13), (.25, .075)], t=.006, name='canard'); s.fins([(.40, .08), (.52, .19), (.60, .19), (.64, .08)], t=.014, name='canard'); s.fins([(.70, .08), (.76, .19), (.90, .19), (.92, .08)], t=.014, name='canard')
    s.fins([(2.18, .08), (2.50, .255), (2.86, .255), (2.86, .08)], t=.018); s.motor(r=.06); s.hang(r); s.save(dict(seeker=('#82888a', .4, .3), body=('#d2d5d2', .42), fin=('#d2d5d2', .42), canard=('#7e8486', .4, .4)), [(1.0, 1.04, '#c9a227'), (1.45, 1.49, '#6b4427')], ('Р-73', 1.25, '#25282a', .045))
@weapon
def r_24r():
    s = Store('r-24r', 4.46); r = .1; s.turn(ogive(.72, r), 'radome', 22); s.turn([(.72, r), (1.5, r), (1.6, .112), (4.3, .112), (4.46, .10)], 'body', 22); s.ink = [.8, 1.2, 1.55, 3.0]
    s.fins([(.95, .1), (1.06, .19), (1.16, .19), (1.16, .1)], t=.012, name='canard'); s.fins([(2.05, .11), (2.45, .65), (2.72, .65), (2.95, .11)], t=.03, name='wing'); s.fins([(3.95, .11), (4.15, .38), (4.38, .38), (4.38, .11)], t=.022); s.motor(r=.075); s.hang(.112)
    s.save(dict(radome=('#c9c4b2', .5), body=('#c2c7c6', .44), wing=('#c2c7c6', .44), fin=('#c2c7c6', .44), canard=('#8a9091', .44)), [(1.3, 1.34, '#c9a227'), (3.1, 3.14, '#6b4427')], ('Р-24Р', 1.8, '#25282a', .055))
@weapon
def r_27r():
    s = Store('r-27r', 4.08); r = .115; s.turn(ogive(.85, r), 'radome', 22); s.turn([(.85, r), (4.08, r)], 'body', 22); s.ink = [.95, 1.45, 1.95, 2.9]
    s.fins([(1.02, .11), (1.12, .21), (1.24, .21), (1.24, .11)], t=.012, name='canard'); s.fins([(1.66, .11), (1.56, .486), (2.0, .486), (1.90, .24), (1.80, .11)], t=.024, name='wing'); s.fins([(3.30, .11), (3.56, .386), (3.95, .386), (3.95, .11)], t=.024); s.motor(r=.08); s.hang(r)
    s.save(dict(radome=('#cfcaba', .5), body=('#c6cac9', .44), wing=('#8d9394', .4, .3), fin=('#c6cac9', .44), canard=('#8a9091', .44)), [(1.5, 1.54, '#c9a227'), (2.95, 2.99, '#6b4427')], ('Р-27Р', 2.4, '#25282a', .055))
@weapon
def r_33():
    s = Store('r-33', 4.15); r = .19; s.turn(ogive(1.15, r, 10), 'radome', 26); s.turn([(1.15, r), (3.95, r), (4.15, .155)], 'body', 26); s.ink = [1.2, 1.7, 2.3, 3.4]
    s.fins([(1.95, .185), (2.55, .45), (3.25, .45), (3.25, .185)], t=.028, name='wing'); s.fins([(3.55, .185), (3.76, .59), (4.06, .59), (4.02, .185)], t=.03); s.motor(r=.12); s.hang(r)
    s.save(dict(radome=('#d2cebf', .5), body=('#cdd0ce', .44), wing=('#cdd0ce', .44), fin=('#cdd0ce', .44)), [(1.75, 1.8, '#c9a227'), (3.35, 3.4, '#6b4427')], ('Р-33', 2.05 - .1, '#25282a', .08))
@weapon
def agm_65d():
    s = Store('agm-65d', 2.49); r = .1525; s.turn(dome(.10, 0, 6), 'glass', 18); s.turn([(.10, .10), (.101, .125), (.30, r), (.50, r)], 'seeker', 24); s.turn([(.50, r), (2.42, r), (2.49, .14)], 'body', 24); s.ink = [.5, 1.05, 1.95]
    s.fins([(.98, .15), (2.06, .36), (2.14, .36), (2.14, .15)], t=.018, name='wing'); s.fins([(2.19, .15), (2.23, .35), (2.43, .35), (2.43, .15)], t=.022); s.motor(r=.09); s.hang(r)
    s.save(dict(seeker=('#4a5140', .55), body=('#4f5743', .55), wing=('#4f5743', .55), fin=('#4f5743', .55)), [(.56, .60, '#c9a227'), (1.5, 1.54, '#6b4427')], ('AGM-65D', .80, '#c9ccc0', .06))
@weapon
def alarm():
    s = Store('alarm', 4.24); r = .115; s.turn(ogive(.62, r), 'radome', 22); s.turn([(.62, r), (4.2, r), (4.24, .11)], 'body', 22); s.ink = [.7, 1.3, 2.4, 3.6]; s.fins([(1.75, .11), (2.05, .255), (2.95, .255), (2.95, .11)], t=.018, name='wing'); s.fins([(3.78, .11), (3.98, .365), (4.16, .365), (4.16, .11)], t=.02); s.motor(r=.08); s.hang(r)
    s.save(dict(radome=('#d8d8d2', .5), body=WHITE, wing=WHITE, fin=WHITE), [(1.35, 1.40, '#c9a227'), (2.45, 2.50, '#6b4427')], ('ALARM', 1.55, '#25282a', .06))
@weapon
def sea_eagle():
    s = Store('sea-eagle', 4.14); r = .2; s.turn(ogive(.72, r, 9, .02), 'radome', 26); s.turn([(.72, r), (3.7, r), (4.14, .15)], 'body', 26); s.ink = [.8, 1.5, 2.1, 3.3]; s.fins([(1.62, .19), (2.20, .6), (2.42, .6), (2.62, .19)], t=.035, name='wing'); s.fins([(3.50, .17), (3.80, .48), (4.0, .48), (4.0, .15)], t=.028)
    p = s.box((-.11, 2.45, -.315), (.11, 3.25, -.16), 'intake'); s.box((-.09, 2.445, -.30), (.09, 2.455, -.21), 'hole'); s.motor(r=.1); s.hang(r)
    s.save(dict(radome=('#3a3e40', .5), body=('#7f888c', .5), wing=('#7f888c', .5), fin=('#7f888c', .5), intake=('#7f888c', .5)), [(.86, .91, '#c9a227')], ('SEA EAGLE', 1.28, '#25282a', .07))

def mc(id, ret):
    L = 2.3 if ret else 2.2; s = Store(id, L); r = .215; s.turn([(0, .045), (.005, .05)] + [(.02 + d, .05 + (r - .05) * math.sin(math.pi / 2 * d / .55) ** .9) for d in np.linspace(.02, .55, 7)] + [(1.35, r), (1.50, .20)], 'body', 24); s.turn([(.0, .045), (.0, 1e-4)], 'steel', 12)
    if not ret: s.turn([(1.46, .205), (1.55, .195), (2.0, .125), (2.2, .10), (2.2, 1e-4)], 'tail', 22); s.fins([(1.66, .16), (1.88, .30), (2.18, .30), (2.18, .10)], t=.012)
    else:
        s.turn([(1.46, .2), (1.56, .185), (1.62, .175), (2.26, .165), (2.3, .15), (2.3, 1e-4)], 'tail', 20); s.fins([(1.62, .17), (1.72, .29), (1.80, .29), (1.84, .17)], t=.014)
        for k in range(4):   # brake plates: folded along the tail, or swung out
            a = math.radians(45 + 90 * k); c, w = np.array([math.cos(a), 0, math.sin(a)]), np.array([-math.sin(a), 0, math.cos(a)])
            for node, tilt in (('stowed', 3), ('deployed', 62)):
                t = math.radians(tilt); d = np.array([0, -math.cos(t), 0]) + c * math.sin(t); o = c * .185 + np.array([0, s.y(1.86), 0]); m = np.cross(d, w); P = [[o + w * x + d * q for x in (-.12, .12)] for q in (0, .42)]; V = np.array([v + m * e for e in (.006, -.006) for v in (P[0][0], P[0][1], P[1][1], P[1][0])]); F = [(0, 1, 2, 3), (7, 6, 5, 4)] + [(i, i + 4, (i + 1) % 4 + 4, (i + 1) % 4) for i in range(4)]
                s.add(Part('brake', V, F, [[(0, 0), (.24, 0), (.24, .42), (0, .42)], [(1, .42), (1.24, .42), (1.24, 0), (1, 0)]] + [[(2, 0), (2, .012), (2.3, .012), (2.3, 0)]] * 4, [[(0, 0)] * 4] * 6, hidden_ok=True, node=node, hinge=((0, 0, 0), (1, 0, 0))).outward())
    for d in (.72, 1.08): s.box((-.012, d - .03, .205), (.012, d + .03, .245), 'steel')
    s.ink = [.58, 1.35]; s.hang(r, .9); s.save(dict(body=('#3f4a33', .6), tail=('#3b452f', .6), fin=('#3b452f', .6), brake=('#7a7f78', .45, .5)), [(.50, .535, '#c9a227')], ('1000 LB MC', .85, '#c9b23a', .05), dirt=.2)
B['mc-1000'] = lambda: mc('mc-1000', False); B['mc-1000-ret'] = lambda: mc('mc-1000-ret', True)
@weapon
def paveway_ii_1000():
    s = Store('paveway-ii-1000', 3.4); r = .215; s.turn(dome(.045, 0), 'glass', 12); s.turn([(.045, .045), (.05, .062), (.20, .062), (.24, .03), (.34, .03), (.36, .07), (.40, .075), (.74, .078), (.86, .10), (1.0, .15)], 'guide', 18); s.turn([(.13, .115), (.13, .122), (.25, .122), (.25, .115), (.13, .115)], 'guide', 18); s.fins([(.14, .06), (.14, .116), (.24, .116), (.24, .06)], t=.008, name='guide')
    s.fins([(.56, .075), (.66, .30), (.80, .30), (.80, .075)], t=.016, name='canard'); s.turn([(1.0, .15)] + [(1.0 + d, .15 + (r - .15) * math.sin(math.pi / 2 * d / .3)) for d in np.linspace(.03, .3, 5)] + [(2.25, r), (2.42, .19)], 'body', 24); s.turn([(2.40, .195), (2.46, .2), (3.3, .2), (3.4, .17), (3.4, 1e-4)], 'tail', 22)
    s.fins([(2.55, .2), (3.0, .85), (3.24, .85), (3.24, .2)], t=.014, node='deployed'); s.fins([(2.55, .2), (2.62, .33), (3.34, .33), (3.34, .2)], t=.02, node='stowed')
    for d in (1.5, 1.86): s.box((-.012, d - .03, .205), (.012, d + .03, .245), 'steel')
    s.ink = [1.32, 2.22]; s.hang(r, 1.68); s.save(dict(guide=('#4b5340', .55), canard=('#4b5340', .55), body=('#3f4a33', .6), tail=('#4b5340', .55), fin=('#4b5340', .55)), [(1.24, 1.275, '#c9a227')], ('1000 LB LGB', 1.68, '#c9b23a', .05), dirt=.2)
@weapon
def bl755():
    s = Store('bl755', 2.45); r = .21; s.turn([(0, 1e-4), (0, .05), (.06, .055), (.10, .09), (.42, r), (1.78, r), (1.95, .19), (2.40, .13), (2.45, .12), (2.45, 1e-4)], 'body', 24); s.fins([(-.0, .05), (.0, .14), (.03, .14), (.03, .05)], 2, 0, .01, 'steel'); s.fins([(1.95, .18), (2.1, .285), (2.42, .285), (2.42, .12)], t=.012); s.ink = [.44, .62, 1.1, 1.58, 1.78]
    for d in (.92, 1.28): s.box((-.012, d - .03, .2), (.012, d + .03, .24), 'steel')
    s.hang(r, 1.1); s.save(dict(body=('#56604a', .6), fin=('#56604a', .6)), [(.50, .53, '#c9a227')], ('BL755 No 1', .86, '#1d1f1c', .05), dirt=.2)
@weapon
def jp233():
    s = Store('jp233', 2.1); h = Loft_box(s, .30, .30, 2.1); s.hang(.3, 1.05); s.ink = [.12, .7, 1.4, 1.98]
    for i in range(5):
        for x in (-.15, .15): s.add(turn('hole', [(0, .085), (.03, .085), (.03, 1e-4)], (x, s.y(.34 + .36 * i), -.301), (0, 0, 1), 14, hidden_ok=True).flip()); s.add(turn('steel', [(0, .085), (-.012, .1), (.0, .105)], (x, s.y(.34 + .36 * i), -.298), (0, 0, 1), 14, hidden_ok=True).flip())
    s.save(dict(body=('#4c5644', .6)), [], ('JP233', .9, '#c9b23a', .09), dirt=.2)
def Loft_box(s, w, h, L):
    """Rounded box body with tapered ends."""
    st = {0: [(0, h * .55), (w * .6, h * .55, .05), (w * .6, -h * .8, .05), (0, -h * .8)], .25: [(0, h), (w, h, .1), (w, -h, .07), (0, -h)], L - .2: [(0, h), (w, h, .1), (w, -h, .07), (0, -h)], L: [(0, h * .7), (w * .75, h * .7, .05), (w * .75, -h * .85, .05), (0, -h * .85)]}
    H = Hull(L / 2, st, q=4, sub=2); p = H.part('body', step=.3, sharp=30); p.keep = True; s.add(p)
    for d, f in ((0, 1), (L, -1)):
        r, _ = H.ring(d); c = cap('body', [(x, L / 2 - d, z) for x, z in np.vstack([r, (r * [-1, 1])[::-1][1:-1]])], hidden_ok=True); q = c.V[list(c.F[0])]; (np.cross(q[1] - q[0], q[2] - q[0])[1] * f < 0) and c.flip(); s.add(c)
    return H
@weapon
def pave_spike():
    s = Store('pave-spike', 3.7); r = .125; s.turn(dome(.118, 0, 7), 'ball', 22); s.turn([(.118, .118), (.16, .118), (.17, r), (3.5, r), (3.7, .07), (3.7, 1e-4)], 'body', 22); s.add(turn('glass', [(-.012, 1e-4), (-.012, .055), (0, .06)], (0, s.y(.035), -.075), (0, -.75, .66), 14, hidden_ok=True).flip()); s.box((-.10, 1.5, -.16), (.10, 2.4, -.1)); s.ink = [.17, .62, 1.3, 2.6, 3.45]; s.hang(r)
    s.save(dict(ball=('#26292a', .3), body=('#47503e', .55)), [], ('AVQ-23E', 1.0, '#c9ccc0', .05))
@weapon
def tiald():
    s = Store('tiald', 2.9); r = .1525; s.turn(dome(r, 0, 8), 'ball', 24); s.turn([(r, r), (.45, r), (.455, .145), (.47, .145), (.475, r), (2.7, r), (2.9, .12), (2.9, 1e-4)], 'body', 24); s.add(turn('glass', [(-.014, 1e-4), (-.014, .075), (0, .08)], (0, s.y(.055), -.085), (0, -.77, .64), 16, hidden_ok=True).flip()); s.box((.14, .9, -.06), (.185, 1.5, .06)); s.ink = [.3, .8, 1.6, 2.3]; s.hang(r); s.save(dict(ball=('#2d3132', .3), body=('#6d7677', .5)), [], ('TIALD', 1.2, '#1f2223', .06))
@weapon
def sky_shadow():
    s = Store('sky-shadow', 3.35); r = .19; s.turn(ogive(.55, r, 8, .03), 'radome', 24); s.turn([(.55, r), (2.85, r)], 'body', 24); s.turn([(3.35 - d, q) for d, q in ogive(.5, r, 7, .05)][::-1], 'radome', 24); s.box((-.07, 1.0, -.26), (.07, 2.2, -.16), 'body'); s.box((-.055, .99, -.25), (.055, 1.0, -.18), 'hole'); s.ink = [.6, 1.1, 1.9, 2.7]; s.hang(r); s.save(dict(radome=('#2a2d2e', .5), body=('#4a5440', .58)), [], ('SKY SHADOW', 1.5, '#c9ccc0', .06))

# ---- launchers: origin where they meet the aircraft
def launcher(id, L, slots, mount, build, col=('#8f9698', .5)):
    s = Store(id, L); build(s); s.M = [('at_mount', mount, None)] + [(f'at_slot_{i + 1}', p, None) for i, p in enumerate(slots)]; s.save(dict(body=col, fin=col), lods=(160, 40))
def rail(s, top=0., h=.075, w=.07): s.box((-w / 2, 0, top - h), (w / 2, s.L, top)); s.box((-.028, .12, top - h - .022), (.028, s.L - .1, top - h), 'steel'); [s.box((-.02, d - .05, top - h - .028), (.02, d + .05, top - h - .02), 'black') for d in (.55, s.L - .5)]; s.fins([(0, .0), (-.16, .0), (0, .02)], 1, -90, .05)
B['rail-missile'] = lambda: launcher('rail-missile', 2.2, [(0, -.05, -.10)], (0, 0, 0), rail)
B['rail-wingtip'] = lambda: launcher('rail-wingtip', 2.4, [(.10, 0, 0)], (0, 0, 0), lambda s: (s.box((0, .1, -.05), (.07, 2.3, .05)), s.box((.07, .25, -.028), (.10, 2.1, .028), 'steel'), s.turn([(-.12, 1e-4), (0, .04), (.15, .05)], at=(.035, 0)), s.turn([(2.25, .05), (2.45, 1e-4)], at=(.035, 0))))
def pyl(s):
    P = np.array([(0, .0), (.25, .55), (.6, 1.), (1.8, 1.), (2.3, .55), (2.5, 0)]); G_ = [[(x * .065 * sg, s.y(d + (f - 1) * .25 * (f < 1)), -f * .34) for d, x in P for sg in (1,)] + [(-x * .065, s.y(d), -f * .34) for d, x in P[::-1]] for f in (0., 1.)]
    p = grid_part('body', G_, [[(i, j) for j in range(12)] for i in range(2)], hidden_ok=True, sharp=30); v = p.V[list(p.F[1])]; np.cross(v[1] - v[0], v[2] - v[0])[0] < 0 and p.flip(); s.add(p); c = cap('body', G_[1], hidden_ok=True); v = c.V[list(c.F[0])]; np.cross(v[1] - v[0], v[2] - v[0])[2] > 0 and c.flip(); s.add(c); s.box((-.055, .75, -.385), (.055, 1.75, -.33), 'steel'); [s.box((-.16, d - .03, -.40), (.16, d + .03, -.36), 'black') for d in (.85, 1.65)]
B['ejector-pylon'] = lambda: launcher('ejector-pylon', 2.5, [(0, 0, -.40)], (0, 0, 0), pyl)
def beam(s, arms):
    s.box((-.09, .15, -.17), (.09, s.L - .15, 0)); s.turn([(0, 1e-4), (.15, .085)], at=(0, -.085)); s.turn([(s.L - .15, .085), (s.L, 1e-4)], at=(0, -.085))
    for d in (s.L / 2 - .3, s.L / 2 + .3): [s.add(tube('steel', (0, s.y(d), -.09), (x * .9, s.y(d), z), .045, .035, 8, hidden_ok=True)) for x, z in arms]; [s.add(box('black', (x - .09, s.y(d) - .03, z - .02), (x + .09, s.y(d) + .03, z + .03), hidden_ok=True)) for x, z in arms]
B['rack-twin'] = lambda: launcher('rack-twin', 2.2, [(-.27, 0, -.16), (.27, 0, -.16)], (0, 0, 0), lambda s: beam(s, [(-.27, -.14), (.27, -.14)]))
B['rack-triple'] = lambda: launcher('rack-triple', 2.3, [(0, 0, -.20), (-.30, 0, -.10), (.30, 0, -.10)], (0, 0, 0), lambda s: beam(s, [(0, -.18), (-.30, -.08), (.30, -.08)]))
B['rack-six'] = lambda: launcher('rack-six', 3.85, [(x, y, z) for y in (1.3, -1.3) for x, z in ((0, -.20), (-.30, -.10), (.30, -.10))], (0, 0, 0), six)
def six(s):
    s.box((-.09, .2, -.19), (.09, s.L - .2, 0)); s.turn([(0, 1e-4), (.2, .095)], at=(0, -.095)); s.turn([(s.L - .2, .095), (s.L, 1e-4)], at=(0, -.095)); s.box((-.11, s.L / 2 - .5, -.02), (.11, s.L / 2 + .5, .05), 'steel')
    for c in (s.L / 2 - 1.3, s.L / 2 + 1.3):
        for d in (c - .3, c + .3): [s.add(tube('steel', (0, s.y(d), -.09), (x * .9, s.y(d), z), .045, .035, 8, hidden_ok=True)) for x, z in ((0, -.18), (-.30, -.08), (.30, -.08))]; [s.add(box('black', (x - .09, s.y(d) - .03, z - .02), (x + .09, s.y(d) + .03, z + .03), hidden_ok=True)) for x, z in ((0, -.18), (-.30, -.08), (.30, -.08))]
# ---- missiles fired from the ground and from ships: seen for seconds, mostly from far off
def sam(id, L, D, nose, prof, fins, col=('#c9ccc8', .45), tip=('#d8d5c6', .5), bands=(), label=None, extra=None):
    s = Store(id, L); r = D / 2; s.turn(ogive(nose[0], nose[1], 8, .01), 'radome', 20); s.turn(prof, 'body', 20); [s.fins(p, t=t, name='fin', roll=ro) for p, t, ro in fins]; extra and extra(s); s.motor(r=prof[-1][1] * .75); s.hang(r); s.save(dict(radome=tip, body=col, fin=col, duct=col), [(a, b, c) for a, b, c in bands], label, lods=(200, 50))
B['sa-10'] = lambda: sam('sa-10', 7.25, .51, (1.35, .255), [(1.35, .255), (7.2, .255), (7.25, .24)], [([(6.55, .25), (6.72, .56), (7.05, .56), (7.15, .25)], .03, 45)], ('#c4c8bf', .5), bands=[(2.1, 2.16, '#2b2d2e'), (4.6, 4.66, '#6b4427')])
B['sa-11'] = lambda: sam('sa-11', 5.55, .40, (1.15, .165), [(1.15, .165), (1.7, .165), (1.95, .20), (5.5, .20), (5.55, .18)], [([(2.45, .19), (3.0, .35), (4.5, .35), (4.5, .19)], .025, 45), ([(4.95, .19), (5.15, .43), (5.4, .43), (5.45, .19)], .025, 45)], bands=[(1.8, 1.85, '#b3272b'), (3.2, 3.25, '#2b2d2e')])
def intakes(s):
    for k in range(4): a = math.radians(90 * k); c = (math.cos(a) * .215, math.sin(a) * .215); s.turn([(2.45, .062), (2.5, .072), (5.1, .072), (5.3, .03), (5.3, 1e-4)], 'duct', 12, at=c); s.turn([(2.9, 1e-4), (2.46, .06)], 'hole', 12, at=c)
B['sa-6'] = lambda: sam('sa-6', 5.8, .335, (1.0, .1675), [(1.0, .1675), (5.75, .1675), (5.8, .15)], [([(2.55, .16), (2.85, .622), (3.1, .622), (3.2, .16)], .03, 45), ([(5.05, .16), (5.35, .622), (5.65, .622), (5.7, .16)], .03, 45)], bands=[(1.3, 1.35, '#b3272b')], extra=intakes)
B['sa-8'] = lambda: sam('sa-8', 3.16, .21, (.35, .07), [(.35, .07), (.75, .075), (.95, .105), (3.12, .105), (3.16, .095)], [([(.30, .06), (.42, .20), (.55, .20), (.56, .07)], .012, 45), ([(2.72, .10), (2.90, .325), (3.10, .325), (3.12, .10)], .014, 45)], bands=[(1.2, 1.23, '#b3272b')])
B['sa-13'] = lambda: sam('sa-13', 2.23, .12, (.10, .05), [(.10, .05), (.25, .06), (2.2, .06), (2.23, .055)], [([(.34, .055), (.40, .14), (.50, .14), (.50, .055)], .008, 45), ([(1.75, .055), (1.95, .18), (2.15, .18), (2.15, .055)], .010, 45)], ('#4c5543', .55), ('#22282a', .15))
B['sa-n-1'] = lambda: sam('sa-n-1', 5.9, .42, (1.0, .15), [(1.0, .15), (1.3, .1875), (3.75, .1875), (3.85, .21), (5.8, .21), (5.9, .17)], [([(.95, .14), (1.15, .32), (1.3, .32), (1.3, .17)], .015, 45), ([(2.55, .18), (3.05, .58), (3.5, .58), (3.5, .18)], .025, 45), ([(4.9, .2), (4.9, .72), (5.7, .72), (5.7, .2)], .03, 45)], bands=[(3.78, 3.84, '#2b2d2e')])
B['sa-n-3'] = lambda: sam('sa-n-3', 6.1, .60, (1.5, .29), [(1.5, .29), (2.0, .30), (6.0, .30), (6.1, .26)], [([(2.3, .29), (3.5, .70), (4.5, .70), (4.5, .29)], .035, 45), ([(5.2, .29), (5.5, .70), (5.9, .70), (5.95, .29)], .035, 45)], bands=[(2.1, 2.16, '#b3272b')])
B['ihawk'] = lambda: sam('ihawk', 5.08, .37, (1.25, .185), [(1.25, .185), (5.0, .185), (5.08, .17)], [([(2.0, .18), (4.25, .60), (4.72, .60), (4.72, .18)], .03, 45), ([(4.75, .18), (4.75, .60), (4.98, .60), (4.98, .18)], .02, 45)], ('#dcddd8', .42), ('#e3dfcf', .5), bands=[(1.5, 1.56, '#c9a227'), (2.9, 2.96, '#6b4427')])
B['rapier'] = lambda: sam('rapier', 2.24, .133, (.40, .0665), [(.40, .0665), (2.2, .0665), (2.24, .06)], [([(1.0, .06), (1.18, .19), (1.34, .19), (1.36, .06)], .010, 45), ([(1.95, .06), (2.03, .16), (2.16, .16), (2.18, .06)], .010, 45)], ('#47503c', .55), ('#9a9a8e', .4), bands=[(.62, .65, '#c9a227')])
for i in A.ids or B: B[i]()
