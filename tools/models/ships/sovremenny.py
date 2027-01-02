"""Project 956, Sovremenny as in service in 1986. Places and heights read off a side and top drawing (SOURCES.md), about 0.2 m exact."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-sovremenny', 156.5, 5.96

def build(s):
    Y = s.bow
    s.hull(deck=[(0, 9.9), (13, 9.3), (26, 8.4), (35, 7.9), (52, 7.5), (62, 7.3), (62, 5.35), (100, 5.35), (156.5, 5.5)],
           half_deck=[(0, .05), (.03, 1.7), (.075, 3.8), (.142, 5.9), (.21, 7.2), (.275, 8.0), (.345, 8.4), (.48, 8.6), (.77, 8.4), (.97, 7.9), (1, 7.5)],
           half_wl=[(0, .02), (.06, 1.25), (.14, 3.3), (.25, 5.8), (.38, 7.8), (.52, 8.4), (.68, 8.3), (.85, 7.5), (1, 6.4)],
           draught=DRAUGHT, rake=9.6, transom=3.4)
    z = s.zd; M = (1, -1)
    # forecastle
    for m in M: capstan(s, m * 1.2, Y(19), z(19)); chain(s, m * 1.2, Y(18.5), Y(7), z(12.5)); bollards(s, s.hb(9) - .7, Y(9), z(9)); bollards(s, s.hb(21) - .8, Y(21), z(21))
    for m in M: s.quad(*([(m * 2.2, Y(24), z(24)), (m * 5.0, Y(27.5), z(27)), (m * 5.0, Y(27.5), z(27) + .8), (m * 2.2, Y(24), z(24) + .8)][::m]), 'grey')
    with s.at(0, Y(30), z(30)): ak130(s)
    for i in range(20 if s.d == 2 else 0):                                     # the curved screen round the gun
        a, b = (math.radians(38 + 284 * k / 20) for k in (i, i + 1)); q = lambda t: (4.3 * math.sin(t), Y(30) + 4.3 * math.cos(t)); s.quad((*q(b), z(33) - .1), (*q(a), z(33) - .1), (*q(a), z(33) + 1.0), (*q(b), z(33) + 1.0), 'grey', cell=9); s.quad((*q(a), z(33) - .1), (*q(b), z(33) - .1), (*q(b), z(33) + 1.0), (*q(a), z(33) + 1.0), 'grey', cell=9)
    # forward Uragan house, then the step up to the bridge
    h1 = 10.05; a, b, c, d = Y(54), Y(39.8), Y(35), 4.35
    s.prism([(-d, a), (d, a), (d, b), (2.6, c), (-2.6, c), (-d, b)], [(-d + .1, a), (d - .1, a), (d - .1, b), (2.5, c - .2), (-2.5, c - .2), (-d + .1, b)], 7.3, h1, 'grey', 'wall', 'deck'); s.rail([(d - .1, a + 6, h1), (d - .1, b, h1), (2.5, c - .2, h1), (-2.5, c - .2, h1), (-d + .1, b, h1), (-d + .1, a + 6, h1)])
    with s.at(0, Y(43.5), h1): uragan(s)
    h2 = 12.6; s.house(5.6, Y(58), Y(47.9), h1, h2, cut=.8)
    with s.at(0, Y(51), h2): s.cyl(.9, .8, (0, 0, 0), (0, 0, .5), 'grey', 14); s.cyl(.5, .4, (0, 0, .5), (0, 0, 1.0), 'grey', 12)
    for m in M:
        with s.at(m * 2.6, Y(39.2), h1): s.cyl(.3, .25, (0, 0, 0), (0, 0, .8), 'grey', 8); s.bar((0, -.7, .8), (0, .9, 1.4), .13, 'dark')
        with s.at(m * 6.75, Y(57.2), 5.6): moskit(s, m)
        s.cyl(1.9, 1.9, (m * 4.1, Y(56.8), 10.6), (m * 4.1, Y(56.8), 11.0), 'grey', 20); s.cyl(.5, .5, (m * 4.1, Y(56.8), 9.6), (m * 4.1, Y(56.8), 10.7), 'grey', 10)
        with s.at(m * 4.1, Y(56.8), 11.0): orekh(s)
    # bridge block
    s.house(16.5, Y(73.5), Y(62.1), 5.3, 8.3, front=.1, slope=.1); s.house(12.2, Y(77), Y(63.5), 8.3, 12.6, front=.1); s.house(9.2, Y(66), Y(58.5), 7.3, 12.6, cut=1.4, front=.15)
    s.house(9.4, Y(77), Y(58.4), 12.6, 15.05, cut=1.6, slope=.05, front=.1, windows=.95, wrap=7); top = 15.05
    s.house(3.9, Y(76.2), Y(62.5), top, 17.45, slope=.1, front=.1); t2 = 17.45
    for m in M:
        s.box(2.0, 3.0, .15, m * 5.6, Y(61), 12.5, 'grey', floor=True); s.rail([(m * 6.6, Y(59.6), 12.65), (m * 6.6, Y(62.4), 12.65)])
        with s.at(m * 6.9, Y(70.7), 8.3): ak630(s)
        with s.at(m * 5.1, Y(74.5), 12.6): vympel(s)
        s.cyl(1.0, 1.0, (m * 2.9, Y(73), top), (m * 2.9, Y(73), top + .35), 'dark', 16)
        with s.at(m * 3.0, Y(66.5), top): ecm(s, m)
    s.cyl(1.65, 1.65, (0, Y(60.3), top), (0, Y(60.3), top + 1.8), 'radome', 22); s.ball(1.65, 0, Y(60.3), top + 1.8, 'radome', 1.1, 0, 22)                          # Mineral (Band Stand)
    s.box(2.6, 3.0, .8, 0, Y(64), t2, 'grey', slope=.15)
    with s.at(0, Y(64), t2 + .8): lev(s)
    # foremast: a solid trunk, a raked leg, the big radar on top
    s.prism([(-1.9, Y(77)), (1.9, Y(77)), (1.9, Y(74)), (-1.9, Y(74))], [(-.9, Y(77)), (.9, Y(77)), (.9, Y(75)), (-.9, Y(75))], t2 - 2.4, 21.9, 'grey', 'wall'); s.box(5.0, 4.4, .2, 0, Y(75.6), 21.8, 'grey', floor=True); s.rail([(-2.5, Y(77.8), 22), (2.5, Y(77.8), 22), (2.5, Y(73.4), 22), (-2.5, Y(73.4), 22)], True)
    for m in M:
        s.bar((m * 1.4, Y(72), t2), (m * .4, Y(75.2), 24.6), .16); s.bar((m * 1.0, Y(77), 21.9), (m * .35, Y(75.9), 25.2), .14); s.bar((0, Y(75.5), 21.95), (m * 6.0, Y(76), 22.1), .12); s.cyl(.12, .1, (m * 5.9, Y(76), 22), (m * 5.9, Y(76), 23.4), 'radome', 8)
        with s.at(m * 1.9, Y(77), 18.6): ecm(s, m)
        if s.d == 2: s.bar((m * 5.6, Y(76), 22), (m * 7.0, Y(88), 10), .018, 'black')
    s.prism([(-.6, Y(76.2)), (.6, Y(76.2)), (.6, Y(74.9)), (-.6, Y(74.9))], [(-.4, Y(75.9)), (.4, Y(75.9)), (.4, Y(75.1)), (-.4, Y(75.1))], 21.9, 25.3, 'grey', 'plain')
    with s.at(0, Y(75.5), 25.3): fregat(s)
    with s.at(0, Y(71.2), t2): palm(s, 2.6)
    with s.at(0, Y(72.8), 22): palm(s, 1.8)
    # boat deck between bridge and funnel
    s.house(13.6, Y(86.5), Y(76.5), 5.3, 7.7, front=.1); s.house(8.4, Y(86.2), Y(78.5), 7.7, 9.7, front=.1)
    with s.at(0, Y(83), 9.6): boat(s, 7.5, 'orange')
    for m in M:
        with s.at(m * 6.9, Y(83), 5.35): torpedo2(s)
        with s.at(m * 5.0, Y(79.5), 7.7): s.cyl(.5, .45, (0, 0, 0), (0, 0, 2.6), 'grey', 10); s.ball(.6, 0, 0, 3.0, 'radome')
        with s.at(m * 5.2, Y(86), 7.7): raft(s, 2)
    # funnel block with the hangar let into its after end
    s.house(12.0, Y(100), Y(86), 5.3, 9.8, front=.2); s.house(8.8, Y(98.3), Y(86), 9.8, 12.3, front=.1)
    s.prism([(-3.3, Y(98.2)), (3.3, Y(98.2)), (3.3, Y(87.5)), (2.5, Y(86)), (-2.5, Y(86)), (-3.3, Y(87.5))], [(-3.0, Y(98.2)), (3.0, Y(98.2)), (3.0, Y(87.7)), (2.3, Y(86.4)), (-2.3, Y(86.4)), (-3.0, Y(87.7))], 12.3, 17.4, 'grey', 'wall', 'grey')
    s.prism([(-2.9, Y(91.4)), (2.9, Y(91.4)), (2.9, Y(87.8)), (2.2, Y(86.4)), (-2.2, Y(86.4)), (-2.9, Y(87.8))], [(-2.7, Y(91.6)), (2.7, Y(91.6)), (2.7, Y(88)), (2.0, Y(86.8)), (-2.0, Y(86.8)), (-2.7, Y(88))], 17.3, 19.2, 'dark', 'plain', 'black', 'grille')
    for x in (-1.3, 1.3):
        for y in (88.4, 90.4): s.cyl(.6, .6, (x, Y(y), 18.7), (x, Y(y + .5), 19.7), 'black', 12)
    s.mark('funnel', 0, Y(89.4), 19.7)
    for m in M:
        s.box(2.9, 4.7, 4.6, m * 4.5, Y(95), 9.8, 'grey', 'wall', 'deck')
        with s.at(m * 5.2, Y(95.8), 14.4): orekh(s)
        s.box(1.8, 1.8, .15, m * 4.3, Y(90.4), 15.4, 'grey', floor=True); s.bar((m * 3.2, Y(90.4), 14.2), (m * 4.8, Y(90.4), 15.4), .1)
        with s.at(m * 4.5, Y(90.4), 15.55): orekh(s)
        y0, y1 = Y(91), Y(87.6); P = [(m * 3.34, y0, 12.8), (m * 3.34, y1, 12.8), (m * 3.24, y1, 14.4), (m * 3.24, y0, 14.4)]; s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), 'grey', 'grille')
        s.bar((m * 2.9, Y(86.2), 13), (m * 3.4, Y(84), 16.4), .16)
    s.house(6.4, Y(100.1), Y(97.6), 9.8, 16.6, front=.0); s.box(5.4, .12, 5.6, 0, Y(100.15), 10.2, 'grey', 'grille')
    # mainmast: open steelwork straddling the funnel block
    s.lattice(11.0, 2.0, 14.3, 23.5, 0, Y(95.5), 4, .12, 0, d0=3.4, d1=1.5); s.lattice(2.0, .8, 23.5, 31.4, 0, Y(95.5), 5, .08, 0, d0=1.5)
    for h, w in ((24, 4.2), (30.2, 3.2)):
        for m in M: s.bar((0, Y(95.5), h), (m * w, Y(95.5), h + .1), .1); s.cyl(.12, .1, (m * w, Y(95.5), h), (m * w, Y(95.5), h + 1.3), 'radome', 8)
    for m in M: s.bar((0, Y(95.5), 31.2), (0, Y(95.5) + m * 2.4, 31.8), .1); s.bar((0, Y(95.5) + m * 2.4, 31.8), (0, Y(95.5) + m * 2.5, 33), .06)
    # after deckhouse and landing pad
    lo, hi = 7.9, 10.0; w = 7.7
    s.prism([(-w, Y(100)), (-w, Y(114)), (-2.4, Y(127)), (2.4, Y(127)), (w, Y(114)), (w, Y(100))], [(-w, Y(100)), (-w, Y(114)), (-2.3, Y(126.6)), (2.3, Y(126.6)), (w, Y(114)), (w, Y(100))], 5.3, lo, 'grey', 'wall', 'deck'); s.rail([(w - .1, Y(101), lo), (w - .1, Y(114), lo), (2.3, Y(126.6), lo), (-2.3, Y(126.6), lo), (-w + .1, Y(114), lo), (-w + .1, Y(101), lo)])
    o = [(-5.3, Y(103.6)), (-5.3, Y(112.5)), (-3.5, Y(117.4)), (3.5, Y(117.4)), (5.3, Y(112.5)), (5.3, Y(103.6))]; s.prism(o, o, lo, hi, 'grey', 'wall', 'pad')
    ring(s, 4.45, Y(110.3), hi + .03); ring(s, 1.5, Y(110.3), hi + .03)
    if s.d:
        for a, b in (((0, 110.3), (5.0, 104.2)), ((0, 110.3), (-5.0, 104.2)), ((0, 106), (0, 101))):
            d = Vector((b[0] - a[0], a[1] - b[1], 0)).normalized(); u = Vector((-d.y, d.x, 0)) * .11; A, B = Vector((a[0], Y(a[1]), hi + .03)), Vector((b[0], Y(b[1]), hi + .03)); s.quad(A - u, B - u, B + u, A + u, 'white', cell=99)
    if s.d == 2:
        for (x0, y0), (x1, y1) in zip(o, o[1:]): s.quad((x1 * 1.0, y1, hi - .05), (x0, y0, hi - .05), (x0 * 1.18, y0, hi + .25), (x1 * 1.18, y1, hi + .25), 'lattice', 'lattice'); s.quad((x0, y0, hi - .07), (x1, y1, hi - .07), (x1 * 1.18, y1, hi + .23), (x0 * 1.18, y0, hi + .23), 'lattice', 'lattice')
    for m in M:
        s.cyl(1.0, 1.0, (m * 7.2, Y(102.8), lo), (m * 7.2, Y(102.8), lo + .8), 'grey', 14)
        with s.at(m * 7.2, Y(102.8), lo + .8, yaw=180): ak630(s)
        with s.at(m * 6.0, Y(115.6), lo, yaw=180): rbu1000(s)
        with s.at(m * 2.6, Y(119), lo, yaw=m * 30): s.box(.9, 2.2, .7, 0, 0, 0, 'grey')
    with s.at(0, Y(122.8), lo, yaw=180): uragan(s)
    with s.at(0, Y(135.4), z(135), yaw=180): ak130(s)
    for k in (141, 149, 153.5): bollards(s, s.hb(k) - .9, Y(k), z(k))
    for m in M: capstan(s, m * 2.5, Y(150), z(150))
    for a, b, h in ((155.9, 156.4, 3.6), (1.0, .4, 2.8)): s.cyl(.05, .04, (0, Y(a), z(a)), (0, Y(b), z(a) + h), 'grey', 6)
    r = s.r; clutter(s, [(r.choice(M) * r.uniform(1.5, max(1.6, s.hb(m) - 1.3)), Y(m), z(m)) for m in (16, 23, 129, 130.5, 142, 144, 145.5, 147, 151, 152)] + [(x * (s.hb(m) - .5), Y(m), z(m)) for m in range(38, 51, 3) for x in M] + [(r.uniform(-4, 4), Y(m), lo) for m in (118.6, 120.3, 125)] + [(x * r.uniform(4.9, 5.7), Y(m), 8.3) for m in (64.5, 66.5, 68.5) for x in M])
    for m in M: ladder(s, (m * 3.2, Y(127.6), z(127)), (m * 3.0, Y(125), lo)); ladder(s, (m * 6.6, Y(63), 7.3) if False else (m * 4.9, Y(47), z(47)), (m * 4.2, Y(44.5), h1) if False else (m * 4.5, Y(44), h1))
    if s.d:
        for m in M: s.text('431', 4.2, s._side, Y(45), 2.0, m)
    for m, h in ((66, 12.6), (92, 12), (120, lo)): s.mark('fire', 0, Y(m), h)
