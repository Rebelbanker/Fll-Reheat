"""BAC TSR-2. Datum: tip of the nose probe (station 0); centre of gravity 16.2 m aft of it (30 % of the mean chord; the game's wheels then fall where the drawing has them). Sources: SOURCES.md."""
import argparse
from fr_aircraft import *
ap = argparse.ArgumentParser(); ap.add_argument('--out', default='/tmp/tsr2'); ap.add_argument('--size', type=int, default=2048); ap.add_argument('--scheme', default='white'); ap.add_argument('--samples', type=int, default=16); A = ap.parse_args()
Y0 = 16.2; Y = lambda s: Y0 - s; parts = []; add = lambda *p: parts.extend(p)

# ---- forward and centre body: top centre, shoulder, side low, keel edge, keel centre
def st(zt, w, zl, b, zb, r=None, wt=None): return [(0, zt), (w if wt is None else wt, zt, r or w), (w, zl, .22), (b, zb, .12), (0, zb)]
body_ = Hull(Y0, {
    1.70: st(-1.28, .035, -1.33, .02, -1.36), 2.2: st(-1.12, .20, -1.34, .11, -1.45), 3.0: st(-.86, .385, -1.38, .22, -1.585), 3.75: st(-.60, .50, -1.42, .29, -1.69), 4.3: st(-.33, .565, -1.46, .34, -1.765, .40, .40), 4.85: st(-.075, .615, -1.50, .38, -1.825, .42, .45),
    5.3: st(.0, .65, -1.53, .41, -1.86, .44, .50), 6.1: st(.04, .69, -1.57, .44, -1.905, .48, .58), 7.1: st(.08, .735, -1.61, .47, -1.95, .52, .68), 8.5: st(.12, .785, -1.65, .50, -2.0, .56), 10.5: st(.16, .82, -1.68, .53, -2.045, .58), 12.: st(.17, .82, -1.69, .54, -2.065, .58),
    13.2: st(.15, .80, -1.69, .54, -2.07, .5), 16.: st(.12, .78, -1.69, .54, -2.07, .4), 18.5: st(.10, .76, -1.69, .5, -2.02, .4), 20.: st(.10, .7, -1.68, .42, -1.94, .4), 21.3: st(.10, .6, -1.66, .34, -1.80, .4)}, q=6)
W0, W1 = 3.82, 5.60                                                      # glass from the windscreen's foot to the rear arch
sill = lambda s: np.interp(s, [3.82, 4.75, 5.60], [-.60, -.50, -.40]); glass = lambda x, z: False
over = lambda V: V[:, 2] - sill(Y0 - V[:, 1]); bay = (10.4, 16.8, lambda x, z: z < -1.83); lines = [(W0, W1, over), (10.4, 16.8, lambda V: V[:, 2] + 1.83)]
def skin(name, only, **kw):  # the body splits along the sill line
    p = body_.part(name, lines=lines, cut=[bay], extra=(W0, W1, 10.4, 16.8), **kw) if not only else body_.part(name, W0, W1, lines=lines[:1], **kw)
    c = [p.V[list(f)].mean(0) for f in p.F]; k = [(W0 < Y0 - q[1] < W1 and q[2] > sill(Y0 - q[1])) == only for q in c]; p.F, p.uv, p.par = ([x for x, y in zip(l, k) if y] for l in (p.F, p.uv, p.par)); p.closed = False; return p
add(skin('body', False, step=.3, sharp=32)); can = skin('canopy', True, step=.13, mat='canopy', sharp=40, density=1.15); add(can)
solid = body_.part('solid'); solid.closed = True                         # only to find what is hidden inside
# bomb bay: trough and two doors
door = thicken(body_.half('door', s0=bay[0], s1=bay[1], lines=lines[1:], cut=[bay], only=True), .03); hx = float(door.V[:, 0].max()); hz = float(door.V[door.V[:, 0] > hx - .01][:, 2].mean())
door.node, door.hinge = 'sf2_ctrl_bay_r', ((hx, Y(13.6), hz), (0, -1, 0)); add(door, door.copy_mirror('door', 'sf2_ctrl_bay_l')); parts[-1].hinge = ((-hx, Y(13.6), hz), (0, -1, 0))
for lo, hi in (((-.62, Y(16.8), -1.30), (.62, Y(10.4), -1.28)), ((-.66, Y(16.8), -1.84), (-.62, Y(10.4), -1.28)), ((.62, Y(16.8), -1.84), (.66, Y(10.4), -1.28)), ((-.64, Y(10.4), -1.95), (.64, Y(10.38), -1.28)), ((-.64, Y(16.82), -1.95), (.64, Y(16.8), -1.28))): add(box('bay', lo, hi, paint='bay', density=.3, hidden_ok=True))
for s in np.arange(10.9, 16.8, .65): add(box('bay', (-.62, Y(s) - .03, -1.36), (.62, Y(s) + .03, -1.28), paint='bay', density=.3, hidden_ok=True))

fw = lambda s: s - np.interp(s, [13.5, 15, 20, 24], [1.3, 1., 1., 0.])                         # the drawing has intakes and wing a metre further forward than the stand-in
# ---- intakes and engine body: one shell across the aircraft, the centre body runs through it
def nb(zt, wt, w, zm, wb, zb, r1, r2, r3): return [(0, zt), (wt, zt, r1), (w, zm, r2), (wb, zb, r3), (0, zb)]
shell = Hull(Y0, {fw(k): v for k, v in {
    13.46: nb(.06, 1.24, 1.47, -.95, 1.12, -1.90, .62, .7, .5), 14.: nb(.10, 1.28, 1.50, -.97, 1.15, -1.91, .6, .7, .46), 15.5: nb(.14, 1.38, 1.56, -1., 1.25, -1.93, .5, .6, .4), 17.: nb(.16, 1.55, 1.68, -1., 1.42, -1.94, .4, .5, .26), 18.5: nb(.17, 1.74, 1.85, -1., 1.6, -1.95, .3, .5, .12),
    20.: nb(.18, 1.78, 1.89, -1., 1.62, -1.96, .25, .5, .09), 21.5: nb(.20, 1.74, 1.89, -.95, 1.55, -1.91, .3, .5, .08), 22.6: nb(.18, 1.62, 1.83, -.90, 1.46, -1.84, .4, .5, .08), 23.8: nb(.13, 1.5, 1.72, -.85, 1.42, -1.76, .45, .5, .1), 24.5: nb(.07, 1.36, 1.5, -.8, 1.3, -1.62, .55, .5, .2), 24.95: nb(-.0, 1.2, 1.36, -.75, 1.2, -1.50, .6, .5, .4)}.items()}, q=6)
brake = [(21.6, 23.3, lambda x, z: x > 1.25 and -.75 < z < -.02), (21.6, 23.3, lambda x, z: x > 1.25 and -1.68 < z < -1.2)]
blines = [(21.6, 23.3, lambda V, c=c: V[:, 2] - c) for c in (-.02, -.75, -1.2, -1.68)]
sh = shell.part('shell', step=.3, lines=blines, cut=brake, extra=(21.6, 23.3), sharp=32); add(sh); wall = shell.part('solid'); wall.closed = True
inner = shell.part('duct', 12.16, 15.4, step=.5, inset=.05, paint='intake-in', density=.5, hidden_ok=True).flip(); inner.closed = False; add(inner, shell.rim('lip', 12.16, .05, paint='lip', hidden_ok=True))
r_, _ = shell.ring(15.4); r_ = r_ * .97 + [0, -.03]; add(cap('face', [(x, Y(15.4), z) for x, z in np.vstack([r_, (r_ * [-1, 1])[::-1][1:-1]])], paint='engine-face', density=.2, hidden_ok=True)); parts[-1].F[0] and (parts[-1].flip() if np.cross(*(parts[-1].V[list(parts[-1].F[0])][1:] - parts[-1].V[parts[-1].F[0][0]]))[1] < 0 else None)
q_ = parts[[p.paint for p in parts].index('engine-face')]; r0, _ = shell.ring(15.4); r0 = r0 * .97 + [0, -.03]; r1, _ = shell.ring(12.3); r1 = r1 * .97 + [0, -.03]   # the two rings differ in their number of points
along = lambda r: np.r_[0, np.cumsum(np.hypot(*np.diff(r, axis=0).T))] / np.hypot(*np.diff(r, axis=0).T).sum()
r1 = np.stack([np.interp(along(r0), along(r1), r1[:, k]) for k in (0, 1)], 1); q_.far = np.array([(x, Y(12.3), z) for x, z in np.vstack([r1, (r1 * [-1, 1])[::-1][1:-1]])]); q_.far = np.vstack([q_.far, q_.far.mean(0)]); assert len(q_.far) == len(q_.V)
def wedge(s):  # half cone in front of each intake
    p = turn('cone', [(0, 1e-4), (1.25, .40), (1.9, .46), (3.2, .44), (4.2, .1)], (s * .74, Y(10.8), -.98), (0, -1, 0), 28, (1, 1.55), paint='cone'); return p
add(wedge(1), wedge(-1))
r_, _ = shell.ring(24.9); r_ = r_ * .985; add(cap('rear', [(x, Y(24.9), z) for x, z in np.vstack([r_, (r_ * [-1, 1])[::-1][1:-1]])], paint='burner', density=.3, hidden_ok=True)); q_ = parts[-1]; f_ = q_.V[list(q_.F[0])]; np.cross(f_[1] - f_[0], f_[2] - f_[0])[1] > 0 and q_.flip()
# airbrakes: four plates cut from the skin, hinged at the front
for k, (tag, c) in enumerate(zip('ul', brake)):
    p = thicken(shell.half('brake', s0=21.6, s1=23.3, lines=blines, cut=[c], only=True), .03); e = p.V[p.V[:, 1] > Y(21.6) - .01]; h = e.mean(0)
    p.node, p.hinge = f'sf2_ctrl_airbrake_{tag}r', (h, (1, 0, 0)); add(p); add(p.copy_mirror('brake', f'sf2_ctrl_airbrake_{tag}l')); parts[-1].hinge = (h * [-1, 1, 1], (1, 0, 0))
    add(shell.part('well', s0=21.6, s1=23.3, lines=blines, cut=[c], only=True, inset=.06, paint='bay', density=.3, hidden_ok=True))
# nozzles, tail fairing with the brake parachute
for s in (-1, 1): add(*nozzle('nozzle', (s * .6, Y(25.28), -.745), .655, .66, .55, depth=1.3))
add(turn('fair', [(0, .30), (.5, .25), (.75, .12), (.8, 1e-5)], (0, Y(24.7), -.06), (0, -1, 0), 20, (1, .6), paint='shell'))

# ---- wing
w = Wing([(.0, Y(12.2), Y(21.05), .16, .030), (1.25, Y(12.85), Y(21.1), .17, .036), (1.74, Y(13.67), Y(21.12), .17, .036), (4.50, Y(18.29), Y(21.15), .15, .036), (5.52, Y(20.0), Y(21.15), -.40, .030), (5.665, Y(20.5), Y(21.13), -.475, .02)], 'naca')
u0, u1 = w.span_u(1.9), w.span_u(4.46); cf = lambda u: 1 - .62 / w.chord(u)
wing_r = join('wing', [w.piece('wing', 0, u0, caps=(False, False), m=18), w.piece('wing', u0, u1, 0, cf, caps=(True, True), m=18), w.piece('wing', u1, 1, caps=(True, True), m=18)], sharp=30); wing_r.closed = False
flap = w.piece('flap', u0 + .001, u1 - .001, lambda u: cf(u) + .004 / w.chord(u), 1., nose=True, m=6); flap.node = 'sf2_ctrl_flap_r'; flap.hinge = w.hinge(u0, u1, cf((u0 + u1) / 2))
flap.hinge = (flap.hinge[0], (1, 0, 0)); add(wing_r, flap, wing_r.copy_mirror('wing'), flap.copy_mirror('flap', 'sf2_ctrl_flap_l')); parts[-1].hinge = (flap.hinge[0] * [-1, 1, 1], (1, 0, 0))
for s in (-1, 1): add(box('fence', (s * 2.9 - .012, Y(20.9), .2), (s * 2.9 + .012, Y(19.9), .30), paint='wing', density=.6))
# ---- taileron, all moving
t = Wing([(1.45, Y(21.9), Y(25.35), -1.12, .045), (2.1, Y(22.75), Y(25.5), -1.12, .042), (3.62, Y(25.0), Y(25.95), -1.12, .032), (3.75, Y(25.35), Y(26.0), -1.12, .02)], 'naca')
tp = t.piece('tail', 0, 1, m=14, hidden_ok=True); pv = turn('tail', [(0, .02), (.35, .15), (1., .21), (1.9, .17), (2.6, .02)], (1.95, Y(22.95), -1.12), (0, -1, 0), 16, (1, .95), paint='tail', hidden_ok=True)
for p in (tp, pv): p.node, p.hinge = 'sf2_ctrl_elev_r', ((1.7, Y(24.55), -1.12), (1, 0, 0)); add(p); add(p.copy_mirror('tail', 'sf2_ctrl_elev_l')); parts[-1].hinge = ((-1.7, Y(24.55), -1.12), (1, 0, 0))
# ---- fin, all moving, on a fixed root
f = Wing([(.20, Y(21.75), Y(25.35), 0, .050), (.9, Y(22.72), Y(25.62), 0, .046), (3.5, Y(26.02), Y(27.07), 0, .036), (3.6, Y(26.2), Y(27.13), 0, .02)], 'naca')
fp = fin_up(f.piece('fin', 0, 1, m=14, hidden_ok=True)); fp.node, fp.hinge = 'sf2_ctrl_rudder', ((0, Y(24.45), .25), (0, 0, 1)); add(fp)
sp = lambda h, w: [(0, h), (w * .55, h, w * .5), (w, .16, .03), (w, .02), (0, .02)]
add(Hull(Y0, {10.6: sp(.165, .05), 12.: sp(.235, .22), 13.5: sp(.31, .34), 16.: sp(.36, .38), 19.: sp(.35, .34), 21.5: sp(.32, .24), 23.5: sp(.27, .2), 24.9: sp(.16, .13)}, q=4).part('dorsal', step=.35, paint='shell'))

# ---- nose probe, aerials, lamps, cockpit
add(tube('probe', (0, Y(1.85), -1.325), (0, Y(.9), -1.33), .04, .022, 10), tube('probe', (0, Y(.9), -1.33), (0, Y(0), -1.33), .016, .008, 8))
for s, z in ((4.3, -1.76), (9.3, -2.02)): add(box('blade', (-.012, Y(s + .28), z - .24), (.012, Y(s), z + .05), paint='body', density=.5))
E1, E2 = (0, Y(5.26), -.34), (0, Y(6.72), -.34)
# all that the 3D cockpit replaces is one node, `inside`: the game hides it and the glass while the pilot looks out
IN = [*tub('tub', body_, 3.95, 7.5, -.80, -1.55), *crew(E1, 16), *crew(E2, 16), box('coaming', (-.36, Y(4.78), -1.05), (.36, Y(4.5), -.58), paint='black', density=.4, hidden_ok=True), box('bulk', (-.52, Y(6.0), -1.5), (.52, Y(5.9), -.25), paint='tub', density=.4, hidden_ok=True), box('coaming', (-.5, Y(6.45), -1.0), (.5, Y(6.1), -.6), paint='black', density=.4, hidden_ok=True)]
for p in IN: p.node, p.hinge = 'inside', ((0, 0, 0), (1, 0, 0))
add(*IN)

# ---- landing gear: the game moves it (makeGear); places are aircraft.json's gear units, forward of the centre of gravity
import gear
add(*gear.unit('nose', (0, 6.7, -1.2), (0, 6.7, -3.44), .36, .24, .105, twin=True, brace=(0, -.95, .0), lamp=True))
for tag, s in (('left', -1), ('right', 1)): add(*gear.unit(f'main-{tag}', (s * 1.2, -1.95, -.4), (s * 2.055, -1.95, -2.9), .46, .30, .155, axles=2, gap=1.25, brace=(-s * .15, 1.0, -1.25), door=(.75, 1.62, .33)))
# doors: thin plates hinged along the edge of each bay, drawn open; the game turns them shut by `min` degrees and then hides them
def gdoor(node, a, b, drop, lean, shut, paint='gear-door'):
    """a, b = hinge line (x, s, z); drop = depth; lean = degrees outwards from hanging straight down."""
    P0, P1 = np.array([a[0], Y(a[1]), a[2]]), np.array([b[0], Y(b[1]), b[2]]); sg = np.sign(a[0]); d = np.array([sg * math.sin(math.radians(lean)), 0, -math.cos(math.radians(lean))]) * drop; r = .10; u = (P1 - P0) / np.linalg.norm(P1 - P0)
    rows = [[P0, P0 + u * r, P1 - u * r, P1], [P0 + d * .33, P0 + u * r + d * .33, P1 - u * r + d * .33, P1 + d * .33], [P0 + d * .7 + u * .03, P0 + u * r + d * .7, P1 - u * r + d * .7, P1 + d * .7 - u * .03], [P0 + d + u * .14, P0 + u * .24 + d, P1 - u * .24 + d, P1 + d - u * .14]]; bow = np.array([sg, 0, 0]) * .07
    rows = [[q + bow * math.sin(math.pi * i / 3) for q in row] for i, row in enumerate(rows)]; p = grid_part(paint, rows, [[(i / 3, j / 3) for j in range(4)] for i in range(4)], sharp=40, density=.9); n = np.cross(p.V[p.F[0][1]] - p.V[p.F[0][0]], p.V[p.F[0][2]] - p.V[p.F[0][0]]); n[0] * sg < 0 and p.flip(); p = thicken(p, .028); p.keep = True
    p.node, p.hinge, p.limits = node, (tuple((P0 + P1) / 2), (0, float(-sg), 0)), (shut, 0); add(p)
    for q in np.linspace(.15, .85, 4): h = P0 + (P1 - P0) * q; add(box('steel', (h[0] - .03, h[1] - .05, h[2] - .05), (h[0] + .03, h[1] + .05, h[2] + .03), node=node, hinge=p.hinge, limits=p.limits, density=.4, hidden_ok=True))
for s, tag in ((-1, 'left'), (1, 'right')):
    gdoor(f'gear_main-{tag}_door', (s * 1.36, 14.9, -1.90), (s * 1.52, 17.75, -1.92), .86, 12, -78); gdoor(f'gear_nose_door_{tag[0]}', (s * .47, 9.25, -2.0), (s * .49, 10.3, -2.03), .52, 8, -82)
# dark wells just under the open doors, skin-tight; the game draws them only while the wheels are out
for nm, hull, a, b, test in (('main', shell, 14.95, 18.45, lambda x, z: .62 < x < 1.9 and z < -1.35), ('nose', body_, 9.3, 10.36, lambda x, z: z < -1.84)):
    for p in ([hull.half('well', s0=a, s1=b, cut=[(a, b, test)], only=True, inset=-.006, hidden_ok=True)] if nm == 'main' else [hull.part('well', s0=a, s1=b, cut=[(a, b, test)], only=True, inset=-.006, hidden_ok=True)]):
        p.node = f'gear_{nm}_well'; p.hinge = ((0, 0, 0), (1, 0, 0)); p.paint = 'bay-dark'; add(p); nm == 'main' and add(p.copy_mirror('well', 'gear_main_well'))
# ---- pylons, drawn only where something hangs; markers give the hanging points
def tpylon(tag, x, s0, s1, zt, h, t=.06):
    c = np.array([(0, .0), (.015, .35), (.05, .7), (.14, 1), (.72, 1), (.9, .55), (1, .04)]); q = np.vstack([c, (c * [1, -1])[::-1][1:-1]]); q = np.vstack([q, q[:1]]); L = s1 - s0; rows = [[(x + b * t, Y(s0 + a * L + (1 - f) * .34 * h / .36 * (1 - a) * -1 * .0 + f * .22 * (1 - a) + f * -.10 * a), zt + .07 - f * (h + .07)) for a, b in q] for f in (0, .5, 1)]
    p = grid_part('pylon', rows, [[(i / 2, j / (len(q) - 1)) for j in range(len(q))] for i in range(3)], sharp=35); v = p.V[list(p.F[1])]; np.cross(v[1] - v[0], v[2] - v[0])[0] < 0 and p.flip(); b_ = cap('pylon', np.array(rows[-1])[:-1]); v = b_.V[list(b_.F[0])]; np.cross(v[1] - v[0], v[2] - v[0])[2] > 0 and b_.flip()
    K = dict(node=f'pylon_{tag}', hinge=((0, 0, 0), (1, 0, 0)), hidden_ok=True); m = (s0 + s1) / 2; o = [join('pylon', [p, b_], sharp=35), box('steel', (x - .05, Y(m + .55), zt - h - .035), (x + .05, Y(m - .55), zt - h + .02), density=.6, hidden_ok=True)] + [box('black', (x - .13, Y(m + d + .03), zt - h - .05), (x + .13, Y(m + d - .03), zt - h - .01), density=.5, hidden_ok=True) for d in (-.42, .42)]
    for r in o: r.node, r.hinge = K['node'], K['hinge']; r.keep = True
    add(*o); ST.append((f'at_station_{tag}', (x, Y(m), zt - h - .05), None))
ST = []
for s, d in ((-1, 'l'), (1, 'r')):
    tpylon(f'pylon-{d}i', s * 2.6, 16.15, 19.05, .0, .40); tpylon(f'pylon-{d}o', s * 4.1, 17.1, 19.6, .0, .36, .05)
    c = f'pylon_cheek-{d}'; q = [box('pylon', (min(s * .55, s * 1.0), Y(11.0), -1.98), (max(s * .55, s * 1.0), Y(9.7), -1.86), density=.7, hidden_ok=True), box('steel', (s * .93 - .05, Y(10.85), -2.03), (s * .93 + .05, Y(9.85), -1.97), density=.5, hidden_ok=True)]
    for r in q: r.node, r.hinge = c, ((0, 0, 0), (1, 0, 0))
    add(*q); ST.append((f'at_station_cheek-{d}', (s * .93, Y(10.35), -2.03), None)); ST.append((f'at_station_tip-{d}', (s * 5.70, Y(20.6), -.475), None))
for i, (x, s) in enumerate(((-.30, 11.6), (.30, 11.6), (-.33, 13.6), (.33, 13.6), (-.30, 15.6), (.30, 15.6))): ST.append((f'at_station_bay-{i + 1}', (x, Y(s), -1.36), None))

parts += [solid, wall]; drop_hidden(parts); parts = [p for p in parts if p.name != 'solid' and p.F]
px = lay_out(parts, A.size); cv = Canvas(parts, A.size); ao = bake_shade(parts, 1024, A.samples); pt = Paint(cv, px); P, N = cv.pos, cv.nrm; say('painting')

# ================================================================== paint
OUT = ('body', 'canopy', 'door', 'shell', 'brake', 'wing', 'flap', 'tail', 'fin', 'cone', 'lip', 'probe', 'gear-door', 'pylon'); allm = pt.where(*OUT); S = Y0 - P[..., 1]; X = np.abs(P[..., 0])
common(pt); pt.flat(pt.where('bay'), '#cdd2c4', .6); pt.flat(pt.where('bay-dark'), '#1b1c1a', .95); pt.flat(pt.where('tyre'), '#1a1a1a', .92); pt.flat(pt.where('hub'), '#a5a9aa', .42, .5); pt.flat(pt.where('leg'), '#c3c7c6', .38, .25); pt.flat(pt.where('chrome'), '#d5d7d8', .12, 1.); pt.flat(pt.where('steel'), '#6d7072', .4, .85); pt.flat(pt.where('hose'), '#202122', .6); pt.flat(pt.where('lamp'), '#e8edf0', .08, .3); pt.flat(pt.where('coaming'), '#121314', .85)
if A.scheme == 'white':
    pt.flat(allm, '#dfe1dd', .34); red, blue, ink = '#d99c98', '#8fa6cb', '#7f93b4'
else:
    pt.flat(allm, '#5d6467', .62); g = noise(P * [1, .62, .8], 3.5, 21, 2); k = ramp(g, .500, .508); pt.col[allm] = mix(pt.col, lin('#3b4636'), k)[allm]; red, blue, ink = '#8e2f2b', '#2b3a5c', '#15171a'
nose = pt.where('body') & (S < 3.25); pt.flat(nose, '#e6e4da' if A.scheme == 'white' else '#26292a', .42); pt.groove(pt.where('body'), S - 3.25, width=.008)
if A.scheme != 'white': ag = pt.where('body', 'canopy') & (S > 3.25) & (S < 4.8) & (P[..., 2] > -1.15) & (X < .36); pt.flat(ag, '#17191a', .85)
panels(pt, ('body',), (.7, 1.3), (.30, .62, .80)); panels(pt, ('shell',), (.6, 1.2), (.34, .55, .74), seed=8); wing_panels(pt, ('wing', 'flap'), w, [w.span_u(x) for x in (1.9, 2.7, 3.6, 4.46, 5.0)], (.10, .32, .55, .74))
wing_panels(pt, ('tail',), t, (.25, .6), (.3, .6)); wing_panels(pt, ('fin',), f, (.2, .45, .7), (.12, .4, .72))
pt.groove(pt.where('wing'), (pt.cv.par[..., 0] - w.span_u(4.50)) * w.semi, width=.012)
for s, z, a, b in ((8.9, -1.25, .9, .6), (10., -1.55, .8, .35), (4.0, -1.5, .6, .4), (12.2, -1.6, .7, .35), (6.9, -1.75, 1.4, .3)): [hatch(pt, ('body',), d, (Y(s), z), (a, b)) for d in 'LR']
for s, z, a, b in ((15.2, -.7, 1.0, .5), (16.8, -1.3, 1.5, .55), (18.8, -.75, .7, .7), (20.4, -1.4, 1.1, .5)): [hatch(pt, ('shell',), d, (Y(s), z), (a, b)) for d in 'LR']
for s in (16.8, 19.4, 22.4, 23.9): hatch(pt, ('shell',), 'B', (.8, Y(s)), (.9, 1.1)); hatch(pt, ('shell',), 'B', (-.8, Y(s)), (.9, 1.1))
# glazing: windscreen, pilot's panes, navigator's side panes; the rest of that region is frame
c = pt.where('canopy'); z = P[..., 2]; rise = z - sill(S); bd = pt.where('body')
g1 = c & (S > 3.9) & (S < 4.68 - .14 * z) & (rise > .025); g2 = c & (S > 4.78 - .14 * z) & (S < 5.50) & (rise > .025)
ctr = (X > .30) | (S > 4.45) | (X < .26); gl = (g1 & ctr) | g2
g3 = bd & (S > 6.18 + .07 * (-.04 - z) / .33) & (S < 6.76) & (z > -.38) & (z < -.03) & (X > .26)
pt.flat(g3, '#0e1315', .05)
pt.flat(c & ~gl, '#dfe1dd' if A.scheme == 'white' else '#2d3133', .4); pt.flat(gl, '#161d1f', .05); pt.alpha[gl] = .34
for a in (4.73, 5.57): pt.groove(c | bd, np.where(z > -.42, S - a, 9), width=.01)
pt.groove(bd, np.where((S > 6.03) & (S < 6.92) & (z > -.50), np.minimum(np.abs(S - 6.06), np.minimum(np.abs(S - 6.89), np.abs(z + .47))), 9), width=.01)
# markings
rd = disc([(1, blue), (.72, '#e7e8e4'), (.40, red)]) if A.scheme == 'white' else disc([(1, blue), (.5, red)])
for s in (-1, 1): pt.decal(rd, ('wing',), 'T', (s * 3.35, Y(19.1)), (1.2, 1.2)); pt.decal(rd, ('wing',), 'B', (s * 3.35, Y(19.1)), (1.2, 1.2)) if A.scheme == 'white' else None
for d in 'LR':
    pt.decal(rd, ('body',), d, (Y(9.1), -.92), (.92, .92)); fl = [(1, red), (1, '#e7e8e4'), (1, blue)] if A.scheme == 'white' else [(1, red), (1, blue)]
    pt.decal(bands(fl if d == 'R' else fl[::-1]), ('fin',), d, (Y(24.75), 1.15), (.66, .6)); pt.decal(text('XS664', ink), ('shell',), d, (Y(18.9), -.62), (1.55, .36)); pt.decal(text('F', ink), ('fin',), d, (Y(25.85), 2.35), (.24, .34))
    pt.decal(text('DANGER EJECTION SEAT', '#a3302a', px=60), ('body',), d, (Y(5.5), -1.0), (.42, .04)); pt.decal(text('NO STEP', ink, px=60), ('wing',), 'T', ((1 if d == 'R' else -1) * 3.2, Y(20.4)), (.34, .05))
    tri = Image.new('RGBA', (200, 180)); ImageDraw.Draw(tri).polygon([(0, 0), (199, 0), (100, 179)], outline='#a3302a', width=26); [pt.decal(tri, ('body',), d, (Y(s), -.98), (.16, .14)) for s in (4.95, 6.8)]
K = A.scheme == 'white'; rb = pt.where('leg', 'hub', 'tyre', 'steel'); k_ = noise(P, .12, 9); pt.col[rb] *= (.78 + .34 * k_[rb])[:, None]; weather(pt, OUT, tone=.035 if K else .07, grime=.10 if K else .2, soot=[((0, Y(25.2), -.75), (2.0, 1.5, 1.2), .6), ((0, Y(17), -2.4), (.5, 5, .3), .12 if K else .25)])
hotm = pt.where('shell') & (S > 24.45); pt.col[hotm] = mix(pt.col, lin('#6e675f'), ramp(S, 24.4, 24.75))[hotm]; pt.metal[hotm] = .75; pt.rough[hotm] = .42
pt.flat(pt.where('probe') , '#9a9da0', .35, .7); lip = pt.where('lip'); pt.flat(lip, '#a8abac', .3, .8)
pics = pt.finish(ao); os.makedirs(A.out, exist_ok=True); [p.save(f'{A.out}/{n}.png') for p, n in zip(pics, ('base', 'normal', 'orm'))]; say('painted')
M = [(f'at_nozzle_{i}', (s * .6, Y(25.28), -.745), dict(radius=.66)) for i, s in ((1, -1), (2, 1))] + [('at_seat_1', E1, None), ('at_seat_2', E2, None)] + ST + [(f'at_wingtip_{i}', (s * 5.66, Y(20.9), -.47), None) for i, s in ((1, -1), (2, 1))]
export(f'{A.out}/tsr2.glb', parts, pics, (8000, 1000, 200), M)
