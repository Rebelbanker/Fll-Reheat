"""Type 21 frigate (HMS Alacrity, HMS Avenger) for the NATO escort. Places and heights read off a small side and top colour drawing (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-nato-frigate', 117.0, 4.2

def mk8(s):
    """4.5 inch Mark 8 with its round shield."""
    s.cyl(2.4, 2.4, (0, 0, -.4), (0, 0, .3), 'grey', 22); s.cyl(1.9, 1.9, (0, 0, .3), (0, 0, 1.3), 'grey', 20, smooth=True); s.ball(1.9, 0, 0, 1.3, 'grey', .95, 0, 20); s.cyl(.3, .25, (0, 1.6, 1.7), (0, 3.0, 1.75), 'dark', 10); s.cyl(.12, .1, (0, 3.0, 1.75), (0, 7.2, 1.9), 'steel', 8); s.mark('gun', 0, 7.2, 1.9)
def build(s):
    s.pal = {'grey': 'rngrey', 'deck': 'rndeck', 'bottom': 'hullred', 'canvas': 'steel'}
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 8.0), (10, 7.1), (20, 6.4), (29.5, 6.0), (29.5, 8.3), (45, 7.7), (60, 7.2), (80, 6.9), (93.7, 6.9), (93.7, 4.3), (112.5, 4.3), (112.5, 3.2), (117, 3.2)],
           half_deck=[(0, .25), (.03, 1.8), (.085, 3.5), (.17, 4.9), (.25, 5.8), (.38, 6.25), (.8, 6.2), (1, 5.9)],
           half_wl=[(0, .02), (.06, .9), (.14, 2.4), (.25, 4.2), (.38, 5.5), (.52, 5.95), (.68, 5.9), (.85, 5.4), (1, 4.7)], draught=DRAUGHT, rake=7.0, transom=1.2, boot=1.2)
    z = s.zd; forecastle(s, (8, 12, 19, 88, 114), (9, 15)); breakwater(s, 16.8, 3.8, 1, .9, sweep=3.2)
    with s.at(0, Y(23.2), z(23) + .2): mk8(s)
    for m in M:
        with s.at(m * 3.8, Y(27.6), z(27.6), yaw=-m * 35): s.box(1.0, 1.0, .8, 0, 0, 0, 'grey'); s.at(0, 0, 1.2, pitch=35); [s.cyl(.09, .09, (x, -.5, 0), (x, .9, 0), 'dark', 6) for x in (-.4, -.15, .15, .4)]; s.__exit__()
        for i, x in enumerate((1.3, 3.1)):                                                                    # Exocet in four boxes, crossed
            with s.at(m * x, Y(31.8), 8.4, yaw=m * 25, pitch=14): s.box(1.1, 5.2, 1.1, 0, 0, .3, 'grey', floor=True); s.mark('launcher', 0, 2.7, .9)
    # bridge
    s.house(11.6, Y(49), Y(34.2), 7.6, 10.4, cut=2.6, front=.0, slope=.05); s.house(9.4, Y(45.5), Y(34), 10.4, 13.1, cut=2.4, windows=1.3, wrap=5, front=-.1, slope=.05); t = 13.1
    s.house(4.4, Y(47.6), Y(44.4), 10.4, 14, fit=False)
    with s.at(0, Y(46), 14): drum(s, .7, .6, .5); s.box(1.5, 1.4, 1.2, 0, 0, .5, 'grey', slope=.1); s.at(0, .6, 1.3); dish(s, .95); s.__exit__()
    s.box(5.2, 1.1, .5, 0, Y(42.3), t, 'grey')
    for m in M:
        antenna(s, (m * 3.9, Y(41.2), t), 8); antenna(s, (m * 3.9, Y(36), t), 5); s.cyl(.1, .1, (m * 1.5, Y(38), t), (m * 1.5, Y(38), t + 1.3), 'grey', 6); s.box(1.5, 2.6, .15, m * 5.3, Y(36.5), 10.4, 'grey', floor=True)
        with s.at(m * 5.1, Y(47.2), 10.4): s.cyl(.3, .25, (0, 0, 0), (0, 0, .8), 'grey', 8); s.bar((0, -.6, .9), (0, 1.9, 1.15), .07, 'dark'); s.box(.9, .1, .9, 0, .3, .6, 'grey')
    # plated foremast
    s.prism([(-1.5, Y(50.4)), (1.5, Y(50.4)), (1.5, Y(47.4)), (-1.5, Y(47.4))], [(-1.05, Y(50.1)), (1.05, Y(50.1)), (1.05, Y(47.9)), (-1.05, Y(47.9))], 8.5, 23, 'grey', 'wall'); s.box(4.2, 3.0, .2, 0, Y(48.9), 23, 'grey', floor=True); s.rail([(-2.1, Y(50.3), 23.2), (2.1, Y(50.3), 23.2), (2.1, Y(47.5), 23.2), (-2.1, Y(47.5), 23.2)], True); s.cyl(.5, .4, (0, Y(48.9), 23), (0, Y(48.9), 25.4), 'grey', 10); s.box(1.8, 3.6, .7, 0, Y(49), 25.2, 'grey')
    with s.at(0, Y(48.2), 25.9), s.part('radar', axis=[0, 1, 0], spin=True, rate=1.6): drum(s, .25, .2, 1.1); s.box(6.4, .5, .55, 0, .1, 1.1, 'grey')
    with s.at(0, Y(50.3), 25.9): palm(s, 2.4)
    with s.at(0, Y(46.2), 18): s.box(.4, 2.8, .3, 0, -.6, -.3, 'grey'); palm(s, 2.0)
    spar(s, Y(49), 19.2, 4.4, 1.2); spar(s, Y(49), 22.4, 3.2, 1.0); s.ball(.5, 1.6, Y(49), 16, 'radome'); s.ball(.5, -1.6, Y(49), 16, 'radome')
    # midships house, air intakes, funnel with its sloping black top, mainmast
    s.house(9.6, Y(66), Y(49), 7.2, 9.6); s.house(7.6, Y(93.6), Y(66), 6.9, 9.4, back=.05)
    s.house(9.4, Y(65.8), Y(61), 7.1, 12.6, fit=False, slope=.1)
    for m in M:
        for h in (7.7, 10.2): x = m * (4.72 - (h - 7) * .018); P = [(x, Y(65.5), h), (x, Y(62.8), h), (x - m * .04, Y(62.8), h + 1.8), (x - m * .04, Y(65.5), h + 1.8)]; s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), 'dark', 'grille')
    with s.at(0, Y(60.2), 12.6): satcom(s, .8)
    for m in M:
        with s.at(m * 3.9, Y(62.6), 12.6): satcom(s, .7)
    n = 16 if s.d == 2 else 8 if s.d else 6 if not s.far else 4
    R = lambda k0, k1, w, h0, h1, f=1: [(w * f * math.cos(2 * math.pi * i / n), Y((k0 + k1) / 2) + (k1 - k0) / 2 * f * math.sin(2 * math.pi * i / n) * -1 * -1 * -1, h0 + (h1 - h0) * (.5 - .5 * math.sin(2 * math.pi * i / n) * -1)) for i in range(n)]
    a, b, c = (r[::-1] for r in (R(66.5, 81, 2.9, 9.3, 9.3), R(68.6, 77.6, 2.75, 13.4, 15.0), R(69.0, 77, 2.45, 14.2, 15.9)))      # anticlockwise from above
    for p, q, col in ((a, b, 'grey'), (b, c, 'hullblack')): [s.quad(p[i], p[(i + 1) % n], q[(i + 1) % n], q[i], col, 'plain', cell=6, smooth=True) for i in range(n)]
    s.cap(c, 'black', 'grille'); s.mark('funnel', 0, Y(73), 16); s.house(4.6, Y(85.6), Y(78), 9.4, 11.6, cut=1.4, fit=False)
    s.prism([(-.9, Y(69.2)), (.9, Y(69.2)), (.9, Y(67)), (-.9, Y(67))], [(-.55, Y(68.9)), (.55, Y(68.9)), (.55, Y(67.3)), (-.55, Y(67.3))], 9.4, 18.2, 'hullblack', 'plain'); s.cyl(.25, .1, (0, Y(68.1), 18.2), (0, Y(68.1), 29.5), 'hullblack', 8); spar(s, Y(68.1), 27.3, .9, .5)
    with s.at(0, Y(81), 11.6, yaw=180): drum(s, .7, .6, .5); s.box(1.5, 1.4, 1.2, 0, 0, .5, 'grey', slope=.1); s.at(0, .6, 1.3); dish(s, .95); s.__exit__()
    with s.at(0, Y(89.8), 9.4, yaw=180): drum(s, .9, .8, .7); s.box(1.2, 1.0, 1.0, 0, 0, .7, 'grey'); [s.cyl(.1, .1, (x, -.7, h), (x, .9, h + .2), 'white', 6) for x in (-.8, .8) for h in (1.0, 1.5)]; s.mark('launcher', 0, 1, 1.5)
    with s.at(-5.0, Y(75.2), 7.0): boat(s, 7.6, 'grey')
    with s.at(5.0, Y(75.2), 7.0): boat(s, 5.5, 'black')
    for m in M:
        for k in (80, 82.4, 53, 55.5):
            with s.at(m * 5.2, Y(k), z(k)): raft(s, 1)
        with s.at(m * 5.0, Y(67.5), z(68), yaw=m * -20): [s.cyl(.2, .2, (x, -1.7, h), (x, 1.7, h), 'grey', 8) for x, h in ((-.25, .6), (.25, .6), (0, 1.0))]
        antenna(s, (m * 4.3, Y(63), 12.6), 8); antenna(s, (m * 3.4, Y(93), 9.4), 8)
    s.quad((3.1, Y(93.72), 4.5), (-3.1, Y(93.72), 4.5), (-3.1, Y(93.72), 8.7), (3.1, Y(93.72), 8.7), 'grey', 'grille'); s.box(6.0, .2, 4.6, 0, Y(93.66), 4.3, 'grey', 'wall')
    ring(s, 3.1, Y(103.7), 4.34, .22); ring(s, 2.1, Y(103.7), 4.34, .18); stripe(s, (0, Y(93.9)), (0, Y(109)), 4.34, .2); stripe(s, (-5.6, Y(100.5)), (5.6, Y(100.5)), 4.34, .2)
    if s.d == 2:
        for m in M: A, B = Vector((m * 6.1, Y(112), 4.25)), Vector((m * 6.1, Y(94), 4.25)); u = Vector((m * .9, 0, .25)); s.quad(A, B, B + u, A + u, 'lattice', 'lattice'); s.quad(B, A, A + u, B + u, 'lattice', 'lattice')
    scatter(s, 50, 92, n=10); scatter(s, 113, 116, n=3)
    if s.d: [s.text('F174', 3.0, s._side, Y(37), 2.5, m, 'hullblack') for m in M]
    for m, h in ((42, 10), (73, 10), (88, 8)): s.mark('fire', 0, Y(m), h)
