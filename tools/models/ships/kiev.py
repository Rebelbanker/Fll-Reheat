"""Project 1143, Kiev in 1986. Places and heights read off a 1:1000 side and top drawing (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-kiev', 273.0, 9.5
E0 = [(271.3, 12.6), (250.5, 14.0), (248, 19.3), (239, 21.0), (221, 21.6), (200, 24.5), (170, 26.8), (140, 29.6), (110, 30.6), (91, 31.6), (87.5, 29)]   # port edge of the flight deck

def build(s):
    Y = s.bow; M = (1, -1); D = 14.0
    s.hull(deck=[(0, 17.0), (15, 16.2), (40, 15.0), (70, 14.1), (88, D), (273, D)],
           half_deck=[(0, .25), (.004, 2.0), (.012, 4.0), (.03, 6.5), (.06, 8.4), (.12, 10.8), (.2, 13.6), (.3, 17.2), (.36, 19.2), (.5, 20.6), (.8, 20.4), (.908, 19.4), (.92, 13.4), (1, 12.6)],
           half_wl=[(0, .1), (.06, 2.2), (.14, 6.0), (.25, 10.8), (.38, 14.6), (.52, 16.2), (.68, 16.0), (.85, 14.0), (1, 10.5)], draught=DRAUGHT, rake=19.5, transom=2.6, flare=1.5, boot=.9, rails=87)
    z = s.zd
    # flight deck: one slab over the whole width, angled side on sloping brackets
    port = [(-x, Y(m)) for m, x in E0]; stb = [(19.0, Y(87.5)), (20.6, Y(110)), (21.2, Y(180)), (21.0, Y(221)), (19.6, Y(248)), (14.0, Y(251)), (12.8, Y(270))]
    P = port[:1] + stb[::-1] + port[:0:-1]; s.prism(P, P, D - .9, D + .15, 'grey', 'plain', None, floor=True); T = D + .15
    ys = [Y(m) for m in (270, 250.5, 248, 239, 221, 200, 170, 140, 110, 91, 88)]; e = lambda m: float(np_interp(m, E0)); f = lambda m: -6.0 + (270 - m) * .0655   # inner edge of the landing strip (drawn 5 degrees off the axis)
    ms = [271, 260, 251, 250.5, 248, 239, 221, 200, 185, 170, 155, 140, 125, 110, 91, 88]
    for a, b in zip(ms, ms[1:]):
        xa, xb = -e(a), -e(b); ia, ib = -f(a) + 3, -f(b) + 3; sa, sb = (np_interp(a, STB), np_interp(b, STB))
        s.quad((xa, Y(a), T), (ia, Y(a), T), (ib, Y(b), T), (xb, Y(b), T), 'pad', 'deck', cell=14); s.quad((ia, Y(a), T), (sa, Y(a), T), (sb, Y(b), T), (ib, Y(b), T), 'deck', 'deck', cell=14)
    for a, b in zip(ms[3:], ms[4:]):
        h = 7.6; s.quad((-s._side(Y(b), h), Y(b), h), (-s._side(Y(a), h), Y(a), h), (-e(a) + .3, Y(a), D - .9), (-e(b) + .3, Y(b), D - .9), 'grey', 'wall') if False else s.quad((-s._side(Y(b), h), Y(b), h), (-s._side(Y(a), h), Y(a), h), (-e(a) + .3, Y(a), D - .8), (-e(b) + .3, Y(b), D - .8), 'grey', 'wall', cell=12)
    h = 7.6; a = s._side(Y(88), h); s.face([(-a, Y(88), h), (-29, Y(88), D - .8), (-s.hb(88) + .2, Y(88), D - .8)], [(0, .2), (.1, .2), (.1, .25)], 'grey'); s.face([(-a, Y(88), h), (-s.hb(88) + .2, Y(88), D - .8), (-29, Y(88), D - .8)], [(0, .2), (.1, .25), (.1, .2)], 'grey')
    # strip markings
    ax = lambda m: -(7.3 + (262 - m) * .0655); stripe(s, (ax(262), Y(262)), (ax(122), Y(122)), T + .03, .9)
    for side, w in ((-1, .8), (1, 1.0)):
        q = lambda m: ax(m) + side * 9.7
        for k in range(23): a = 268 - k * 7.7; stripe(s, (q(a), Y(a)), (q(a - 6.6), Y(a - 6.6)), T + .03, w)
    for k in (241.5, 217, 193, 169.5, 146, 122): stripe(s, (ax(k) - 9.5, Y(k)), (ax(k) + 9.5, Y(k)), T + .03, .7)
    for i, k in enumerate((246, 222, 198, 174, 151, 127, 103)):
        if s.d == 2: s.disc(6.6, ax(k), Y(k), T + .012, 'scorch2', 20); s.disc(3.6, ax(k) + .4, Y(k) - .6, T + .02, 'scorch', 16)
        s.sign(str(7 - i), 3.4, ax(k) + 7.2, Y(k), T + .03)
    for k in (246, 222, 198, 174, 151, 127, 103): ring(s, 4.6, Y(k), T + .035, .45, ax(k))
    for a, b, c, d in ((183, 202, 5.5, 10.6), (91, 98.5, -1, -8.5)):                                       # lifts
        for p, q in (((c, a), (d, a)), ((d, a), (d, b)), ((d, b), (c, b)), ((c, b), (c, a))): stripe(s, (p[0], Y(p[1])), (q[0], Y(q[1])), T + .03, .3, 'dark')
    if s.d == 2:                                                                                         # nets and catwalks at the deck edge
        for a, b in zip(port[2:], port[3:-1]): A, B = Vector((*a, D - .7)), Vector((*b, D - .7)); u = Vector((-1.5, 0, .25)); s.quad(A, B, B + u, A + u, 'lattice', 'lattice'); s.quad(B, A, A + u, B + u, 'lattice', 'lattice')
        for a, b in zip(stb[1:4], stb[2:5]): A, B = Vector((*a, D - .7)), Vector((*b, D - .7)); u = Vector((1.3, 0, .25)); s.quad(B, A, A + u, B + u, 'lattice', 'lattice'); s.quad(A, B, B + u, A + u, 'lattice', 'lattice')
    # openings in the hull side
    for m in M:
        for k in (224, 237): x = s._side(Y(k), 7); s.box(.5, 11.5, 4.9, m * (x + .02), Y(k), 4.8, 'dark'); s.at(m * (x - .5), Y(k), 5.6); boat(s, 8.5, 'grey'); s.__exit__()
        for k in range(95, 220, 7): x = s._side(Y(k), 10.4); s.box(.2, 2.4, 1.1, m * (x + .05), Y(k), 9.9, 'dark')
        # gun sponsons at the stern
        s.prism(*[[(m * 12.0, Y(269.5)), (m * 18.6, Y(268)), (m * 18.9, Y(252)), (m * 12.0, Y(249))][::m]] * 2, 7.5, 9.6, 'grey', 'wall', 'deck', floor=True); s.rail([(m * 18.5, Y(268), 9.6), (m * 18.8, Y(252), 9.6)])
        for k, x in ((266.8, 14.6), (264, 17.2)):
            with s.at(m * x, Y(k), 9.6, yaw=-m * 120): ak630(s)
        with s.at(m * 17, Y(259.5), 9.6, yaw=-m * 90): vympel(s)
        with s.at(m * 16.8, Y(254), 9.6): s.box(1.5, 1.5, 1.6, 0, 0, 0, 'grey'); s.box(1.2, 2, .7, 0, 0, 1.6, 'dark')
    s.prism([(-15, Y(90)), (-15, Y(74)), (-19, Y(74)), (-22.3, Y(80)), (-22.3, Y(90))], [(-15, Y(90)), (-15, Y(74)), (-19, Y(74)), (-22.3, Y(80)), (-22.3, Y(90))], 9.6, 11.4, 'grey', 'wall', 'deck', floor=True)
    for k, x in ((81, 20.6), (76, 17.6)):
        with s.at(-x, Y(k), 11.4, yaw=45): ak630(s)
    with s.at(-17.8, Y(84), 11.4, yaw=60): vympel(s)
    # foredeck
    for m in M: capstan(s, m * 1.6, Y(23), z(23)); chain(s, m * 1.6, Y(22), Y(12), z(17)); [bollards(s, s.hb(k) - .8, Y(k), z(k)) for k in (9, 17, 25, 60)]
    breakwater(s, 11, 4, 1, sweep=4); s.box(2.6, 6, .7, 0, Y(7), z(7), 'grey'); antenna(s, (0, Y(1), z(1)), 9)
    for m in M:
        antenna(s, (m * (s.hb(17) - .5), Y(17), z(17)), 11); antenna(s, (m * (s.hb(25) - .5), Y(25), z(25)), 11); a, b = (m * 5.1, Y(34.5)), (m * 9.8, Y(39.3)); p, q = (a, b) if m < 0 else (b, a)
        s.quad((*p, 15.0), (*q, 15.0), (*q, 16.3), (*p, 16.3), 'grey'); s.quad((*q, 15.0), (*p, 15.0), (*p, 16.3), (*q, 16.3), 'grey')
    for k, x in ((28, 0), (15.5, 0)):
        with s.at(x, Y(k), z(k)): rbu6000(s)
    with s.at(0, Y(35.5), z(35.5)):                                                                       # RPK-1 launcher
        drum(s, 1.4, 1.2, 1.6, n=16)
        with s.part('launcher', axis=[0, 1, 0], min=-3, max=3): s.box(1.8, 1.8, 1.5, 0, 0, 1.6, 'grey', slope=.2); s.box(.7, 6.4, .5, 0, .4, 3.1, 'grey')
    s.house(5.2, Y(57), Y(42.5), 14.4, 17.3, cut=1.2); s.cyl(.25, .2, (0, Y(56.3), 17.3), (0, Y(56.3), 21.3), 'grey', 8); s.ball(.9, 0, Y(56.3), 22, 'radome')
    with s.at(0, Y(49), 17.2): ak726(s)
    s.house(9.4, Y(81.5), Y(70.5), 14.0, 17.2, cut=.6); s.box(9.4, 2.2, 1.4, 0, Y(80.3), 17.2, 'grey', slope=.1)
    with s.at(0, Y(74), 17.2): shtorm(s)
    for m in M:
        for k, x in ((50.3, 5.5), (76.3, 7.4)):                                                            # Bazalt in pairs, lying nearly flat
            with s.at(m * x, Y(k), z(k) - .1):
                s.box(4.4, 3.6, 1.6, 0, 3.6, 0, 'grey', front=.5)
                for i in (-1.07, 1.07): s.box(1.9, 12.0, 1.75, i, 0, .5, 'grey', 'wall', slope=.25); s.cyl(.95, .95, (i, 5.6, 1.4), (i, 6.25, 1.4), 'grey', 16); s.cyl(.8, .8, (i, 6.2, 1.4), (i, 6.3, 1.4), 'dark', 14); s.box(2.05, .3, 1.9, i, 2.2, .45, 'grey'); s.box(2.05, .3, 1.9, i, -3, .45, 'grey')
                s.mark('launcher', 0, 6.3, 1.4)
        for k in (59.5, 62, 64, 66): stripe(s, (m * .5, Y(k)), (m * 9.5, Y(k)), z(k) + .06, .3, 'dark')
    with s.at(13.2, Y(63), 14.2, yaw=-8): torpedo(s, 5)
    # ------------- island
    X = 9.6; s.at(X, 0, 0)
    s.house(13.0, Y(175), Y(93), T, 18.4, cut=1.0, slope=.05); s.house(8.0, Y(97), Y(85.5), T, 17.1, cut=2.0); s.house(9.0, Y(183.5), Y(174), T, 16.6, cut=1.5)
    with s.at(0, Y(179), 16.6, yaw=180): ak726(s)
    s.house(10.5, Y(175), Y(163), 18.4, 19.4, fit=False)
    with s.at(0, Y(167), 19.4, yaw=180): shtorm(s)
    s.house(11.0, Y(162), Y(94), 18.4, 20.9, cut=1.2); s.house(9.6, Y(160), Y(101.5), 20.9, 25.0, cut=1.5); s.house(8.6, Y(156.5), Y(103), 25, 28.9, cut=1.2); s.house(10.4, Y(151), Y(109), 20.9, 25.0, fit=False, slope=.3)
    s.prism([(-4.6, Y(145)), (4.6, Y(145)), (4.6, Y(113)), (3, Y(111)), (-3, Y(111)), (-4.6, Y(113))], [(-3.7, Y(147.5)), (3.7, Y(147.5)), (3.7, Y(119.5)), (2.4, Y(118.5)), (-2.4, Y(118.5)), (-3.7, Y(119.5))], 28.9, 36.2, 'grey', 'wall', 'deck'); s.rail([(-3.7, Y(147), 36.2), (3.7, Y(147), 36.2), (3.7, Y(119), 36.2), (-3.7, Y(119), 36.2)], True)
    s.house(10.4, Y(122), Y(110.5), 28.9, 31.2, cut=2.4, windows=.9, wrap=8, fit=False); s.house(7.0, Y(112), Y(103.5), 18.4, 23.5, cut=2, windows=3.6, wrap=5, fit=False)   # bridges
    for m in M:
        for i in range(4):
            for j in range(2): a, b = Y(141.6 - i * 3.3), Y(138.6 - i * 3.3); x = m * (5.22 - .02); c = 21.3 + j * 1.75; P = [(x, a, c), (x, b, c), (x - m * .12, b, c + 1.55), (x - m * .12, a, c + 1.55)]; s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), 'dark', 'grille')
        for k in range(133, 146, 3): x = m * 5.53; s.box(.1, 2.0, 1.4, x, Y(k), 19.0, 'dark')
    o = [(-3.4, Y(145)), (-1.6, Y(146.8)), (1.6, Y(146.8)), (3.4, Y(145)), (3.4, Y(139)), (1.6, Y(137.2)), (-1.6, Y(137.2)), (-3.4, Y(139))]; s.prism(o, o, 36.1, 37.1, 'dark', 'plain', 'black', 'grille'); s.mark('funnel', 0, Y(142), 37.5)
    with s.at(0, Y(154), 28.9, yaw=180): grom(s)
    with s.at(0, Y(105), 28.9): grom(s)
    for m in M:
        for k in (150.5, 110):
            s.cyl(1.6, 1.4, (m * 5.6, Y(k), 25), (m * 5.6, Y(k), 26), 'grey', 16)
            with s.at(m * 5.6, Y(k), 26, yaw=180 if k > 130 else 0): popgroup(s) if False else vympel(s)
        for zz in (23.8, 27): 
            with s.at(m * 5.0, Y(126.3), zz): s.ball(1.1, 0, 0, 0, 'radome'); s.ball(1.1, 0, 0, 2.3, 'radome') if zz < 25 else None
        with s.at(m * 4.9, Y(126.3), 30): sideglobe(s, 3, 2.3, 1.05)
        s.box(1.0, 2.4, 13, m * 4.2, Y(126.3), 23, 'grey')
    with s.at(0, Y(161.5), 25): satcom(s, 1.0)
    with s.at(0, Y(97), 20.9): owl(s)
    for k, x in ((92.5, 2.6), (88.5, 2.2)):
        with s.at(x, Y(k), 18.4 if False else (20.9 if k > 94 else 17.1)): ak630(s)
    with s.at(-3.2, Y(95.5), 20.9): ak630(s)
    s.lattice(4.2, 2.4, 36.2, 47.5, 0, Y(126.3), 5, .14, 0); s.cyl(.9, .8, (0, Y(126.3), 36.2), (0, Y(126.3), 48), 'grey', 12); s.box(5.2, 5.2, .3, 0, Y(126.3), 47.6, 'grey', floor=True); s.rail([(-2.6, Y(128.9), 47.9), (2.6, Y(128.9), 47.9), (2.6, Y(123.7), 47.9), (-2.6, Y(123.7), 47.9)], True); s.ball(2.35, 0, Y(126.3), 50.6, 'radome', 1, -90, 22)
    spar(s, Y(126.3), 46.5, 5.6, 1.8); spar(s, Y(126.3), 42.2, 4.6); [s.bar((0, Y(126.3), 44), (0, Y(126.3) + k * 5, 47.3), .1) for k in M]
    s.cyl(1.5, 1.1, (0, Y(118 + 2.5), 36.2), (0, Y(118 + 2.5), 41), 'grey', 14); s.cyl(1.0, .7, (0, Y(133.2), 36.2), (0, Y(133.2), 39.5), 'grey', 12)
    with s.at(0, Y(120.5), 40.6): topsail(s, 8.8, 7.4)
    with s.at(0, Y(133.2), 39.3): fregat(s)
    for m in M: cable(s, (m * 2, Y(126), 47), (m * 3, Y(146), 36.5)); antenna(s, (m * 3.5, Y(147), 36.2), 7); antenna(s, (m * 3.4, Y(160), 25), 7); antenna(s, (m * 4, Y(95), 20.9), 9); s.bar((m * .4, Y(125), 46), (m * 2.2, Y(114), 31), .2)
    s.__exit__()
    for k in (136, 121):                                                                                   # boats at the island's outer side
        with s.at(18.3, Y(k), T): boat(s, 9.5, 'grey')
        for j in (-3, 3): s.bar((17.0, Y(k) + j, T), (17.2, Y(k) + j, T + 3.4), .15); s.bar((17.2, Y(k) + j, T + 3.4), (18.9, Y(k) + j, T + 3.5), .13)
    with s.at(18.0, Y(168), T): crane(s, 9)
    for k, x, a in ((244, 12.5, -48), (233, 12.5, -48), (222, 12.5, -48), (211, 12.5, -48)):                 # Yak-38 parked on the starboard quarter, a Kamov on the strip
        with s.at(x, Y(k), T, yaw=-a): yak38(s, str(int(21 + (244 - k) / 11 * 4)))
    with s.at(ax(246), Y(247), T, yaw=-3): ka27(s)
    scatter(s, 20, 70, n=16); scatter(s, 100, 160, T, 10, edge=.9) if False else None
    if s.d == 2:                                                                                           # what a camera low over the deck sees
        for x, k, a in ((6.5, 216, 20), (11.5, 203.5, 95), (14.6, 189, 0)):
            with s.at(x, Y(k), T, yaw=a): tug(s)
        for x, k in ((5.2, 228), (6.0, 226.6), (3.6, 239), (8.5, 206), (9.3, 205.2), (12.3, 187), (4.4, 207.5), (-1, 252), (2.5, 250), (17, 199)):
            with s.at(x, Y(k), T, yaw=x * 70): man(s, 'orange' if k % 2 > 1 else 'navyblue', 'white' if k > 210 else 'red')
        for x, k, a in ((9.5, 199.5, 10), (11.2, 199.2, 12), (16.5, 186, 90)):
            with s.at(x, Y(k), T, yaw=a): trolley(s)
        for k in range(96, 172, 6):                                                                        # fire gear, hoses and lockers along the foot of the island
            x = X - 6.5; s.box(.5, 1.1, 1.2, x - .3, Y(k), T, 'red' if k % 18 == 0 else 'grey'); s.cyl(.35, .35, (x - .05, Y(k + 2.4), T + 1.2), (x - .3, Y(k + 2.4), T + 1.2), 'canvas', 10)
        for k in range(100, 166, 9): s.cyl(.07, .07, (X - 6.55, Y(k), T), (X - 6.5, Y(k), 18.4), 'grey', 6); s.cyl(.07, .07, (X - 6.55, Y(k + .35), T), (X - 6.5, Y(k + .35), 18.4), 'grey', 6)
        for a, b in (((X - 6.3, Y(168), T), (X - 6.3, Y(163.5), 18.4)), ((X - 5.4, Y(104), 18.4), (X - 5.4, Y(101.2), 20.9)), ((X - 4.7, Y(154), 20.9), (X - 4.7, Y(149.5), 25)), ((X + 4.9, Y(154), 20.9), (X + 4.9, Y(149.5), 25)), ((X + 4.1, Y(107), 25), (X + 4.1, Y(103), 28.9))): ladder(s, a, b)
        for zz in np_arange(29.6, 36, .45): s.ribbon(Vector((X - 4.75 + (zz - 28.9) * .125, Y(140.3), zz)), Vector((X - 4.75 + (zz - 28.9) * .125, Y(139.8), zz)), .05)   # rungs up the funnel
        for m in M:
            for k in (152, 146, 117, 108): s.cyl(.3, .36, (X + m * 4.5, Y(k), 29.3), (X + m * 4.9, Y(k), 29.45), 'grey', 10)   # searchlights
            for k in range(104, 158, 4): s.cyl(.3, .3, (X + m * 5.2, Y(k) - .6, 21.35), (X + m * 5.2, Y(k) + .6, 21.35), 'white', 8)   # life rafts
        for (x0, y0), (x1, y1) in zip(port[2:], port[3:-1]):                                                # brackets under the overhang, lamps along the edge
            n = max(1, int((y1 - y0) / 7))
            for i in range(n):
                y = y0 + (y1 - y0) * (i + .5) / n; x = x0 + (x1 - x0) * (i + .5) / n; w = s._side(y, 7.6)
                for q in (1, -1): s.quad(*[(-w, y + q * .08, 7.0), (-w - .3, y + q * .08, 7.5), (x + .6, y + q * .08, D - .8), (x + .6, y + q * .08, D - 1.5)][::q], 'grey', cell=99)
                s.box(.2, .2, .12, x + .3, y, T, 'radome')
    for m in M: s.text('051', 5.2, s._side, Y(52), 5.6, m)
    # stern: towed sonar door, mooring deck openings, name, staff and ensign
    e_ = s.bow(273) + .0; yy = lambda zz: e_ + 2.6 * (1 - min(1, zz / D)) - .06
    s.box(7.0, .5, 6.6, 0, yy(4) - .1, 1.6, 'grey', 'wall'); s.box(5.8, .3, 5.4, 0, yy(4) - .42, 2.1, 'dark', 'grille')
    for m in M:
        for x in (6.0, 9.2): s.box(2.3, .4, 1.7, m * x, yy(8.7) - .05, 8.0, 'black'); s.box(2.7, .5, .18, m * x, yy(8.7) - .1, 9.75, 'grey')
        s.box(.3, .6, 9, m * 4.1, yy(6) - .1, 1.4, 'grey')
    s.at(0, yy(11.2) + .3, 11.2, pitch=10.5); s.sign('КИЕВ', 2.0, 0, -.04, 0, 'yellow', up=True); s.__exit__()
    s.cyl(.07, .05, (0, Y(271.8), T), (0, Y(273.2), T + 6), 'grey', 6)
    if s.d == 2:
        for q in (1, -1): P = [(q * .02, Y(273.1), T + 3.8), (q * .02, Y(276.2), T + 3.5), (q * .02, Y(276.3), T + 5.5), (q * .02, Y(273.2), T + 5.8)]; L = [(a[0], a[1] + 0, a[2]) for a in P]; s.quad(*L[::-q], 'white', cell=99); B = [(q * .03, Y(273.1), T + 3.8), (q * .03, Y(276.2), T + 3.5), (q * .03, Y(276.2), T + 3.85), (q * .03, Y(273.1), T + 4.15)]; s.quad(*B[::-q], 'blue', cell=99); s.face([(q * .035, Y(274.1) + .5 * (1 if i % 2 == 0 else .4) * math.sin(math.pi * i / 5) * q, T + 4.85 + .5 * (1 if i % 2 == 0 else .4) * math.cos(math.pi * i / 5)) for i in range(10)], [(.95, .03)] * 10, 'red')
    for k in (250, 222, 198, 174, 151, 127, 103): s.mark('deck', ax(k) - 9.7, Y(k), T + .2); s.mark('deck', ax(k) + 9.7, Y(k), T + .2)
    for m, h in ((126, 30), (74, 17), (210, T)): s.mark('fire', X if h > 20 else 0, Y(m), h)
def np_arange(a, b, c): return [a + i * c for i in range(int((b - a) / c))]
STB = [(271.3, 12.8), (251, 14.0), (248, 19.6), (221, 21.0), (180, 21.2), (110, 20.6), (87.5, 19.0)]
def np_interp(m, tab):
    t = sorted(tab); 
    for (a, x), (b, y) in zip(t, t[1:]):
        if m <= b: return x + (y - x) * max(0, (m - a)) / (b - a)
    return t[-1][1]
