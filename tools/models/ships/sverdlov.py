"""Project 68bis cruiser. Places and heights read off a side and top drawing made from the yard's documents (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-sverdlov', 210.0, 7.2
HULL_NUMBER = '858'

def build(s):
    Y = s.bow; M = (1, -1); D = 6.8
    s.hull(deck=[(0, 7.3), (20, 7.0), (45, 6.6), (80, 6.6), (147, 6.7), (147, 4.6), (180, 4.5), (210, 4.9)],
           half_deck=[(0, .4), (.035, 3.3), (.07, 4.4), (.14, 6.3), (.2, 7.6), (.27, 8.9), (.35, 10.0), (.5, 10.8), (.65, 10.7), (.78, 9.6), (.87, 7.9), (.95, 5.5), (1, 3.6)],
           half_wl=[(0, .02), (.06, 2.2), (.14, 4.7), (.25, 7.8), (.38, 10.0), (.52, 10.7), (.68, 10.2), (.82, 7.6), (.93, 4.0), (1, 1.5)], draught=DRAUGHT, rake=3.4, transom=5.0, flare=1.3)
    z = s.zd; forecastle(s, (12, 27, 60, 160, 185), (10, 21))
    for m in M:
        pts = [(0, 30.5), (2.5, 31), (4.6, 32.4), (7.2, 35)]                                            # curved breakwater
        for p, q in zip(pts, pts[1:]):
            A, B = (m * p[0], Y(p[1])), (m * q[0], Y(q[1])); a, b = (A, B) if m < 0 else (B, A); s.quad((*b, 6.6), (*a, 6.6), (*a, 7.7), (*b, 7.7), 'grey'); s.quad((*a, 6.6), (*b, 6.6), (*b, 7.7), (*a, 7.7), 'grey')
    for k, h, yaw in ((39, 6.9, 0), (51.5, 9.0, 0), (155, 7.4, 180), (168, 4.9, 180)):
        if h > 7.2: s.cyl(3.5, 3.5, (0, Y(k), 4.5 if k > 100 else 6.5), (0, Y(k), h), 'grey', 28)
        with s.at(0, Y(k), h, yaw=yaw): mk5bis(s)
        if h > 7.2: s.ball(.75, 0, Y(k), h + 3.0, 'grey')
    # bridge: stepped, with a round tower and the director on top
    s.house(9.0, Y(83), Y(57), 6.6, 9.4, cut=2.6); s.house(6.6, Y(66), Y(57.3), 9.4, 12.0, cut=1.6)
    for m in M:
        with s.at(m * 1.9, Y(60), 12.0): v11(s)
    s.house(10.4, Y(83), Y(64), 9.4, 12.0, cut=2.0); s.house(9.0, Y(82), Y(62.6), 12.0, 14.6, cut=2.4); s.house(9.6, Y(82.5), Y(62.3), 14.6, 16.2, cut=3.2, windows=.35, wrap=5, fit=False); s.house(7.4, Y(82), Y(65), 16.2, 18.4, cut=2); s.cyl(2.5, 2.2, (0, Y(70), 18.4), (0, Y(70), 21.6), 'grey', 20); s.cyl(3.0, 3.0, (0, Y(70), 21.6), (0, Y(70), 24.0), 'grey', 22); s.cyl(3.6, 3.6, (0, Y(69.8), 24.0), (0, Y(69.8), 25.3), 'grey', 22); s.cyl(1.3, 1.2, (0, Y(70), 25.3), (0, Y(70), 27), 'grey', 14)
    with s.at(0, Y(70), 26.8): s.box(3.0, 3.4, 2.0, 0, 0, 0, 'grey', slope=.2, front=.3); s.cyl(.3, .3, (-3.4, 0, 1.1), (3.4, 0, 1.1), 'grey', 10); s.at(0, 1.4, 2.4); dish(s, .8); s.__exit__()
    for h in (12, 14.6, 18.4):
        for m in M: s.box(2.0, 5, .15, m * 5.2, Y(70), h, 'grey', floor=True); s.rail([(m * 6.1, Y(72.4), h + .15), (m * 6.1, Y(67.6), h + .15)])
    def mast(k, base, top, w):
        for a, b in ((0, .2), (-2.6, 2.4), (2.6, 2.4)): s.cyl(.42, .32, (a, Y(k + b), base), (a * .12, Y(k + b * .15), base + (top - base) * .62), 'grey', 10)
        s.cyl(.34, .24, (0, Y(k), base + (top - base) * .6), (0, Y(k), top), 'grey', 10)
        for f, W in ((.45, w), (.62, w * .9), (.75, w * .8), (.97, w * .5)): h = base + (top - base) * f; s.box(W, 2.4, .2, 0, Y(k - .6), h, 'grey', floor=True); s.rail([(-W / 2, Y(k + .6), h + .2), (W / 2, Y(k + .6), h + .2), (W / 2, Y(k - 1.8), h + .2), (-W / 2, Y(k - 1.8), h + .2)], True)
    mast(75.5, 14, 42, 4.6); mast(112, 7, 39.5, 4.4)
    with s.at(0, Y(74.5), 35.3): headnet(s)
    with s.at(0, Y(73.5), 31): palm(s, 3)
    with s.at(0, Y(110.5), 31.2): bignet(s)
    spar(s, Y(75.5), 30.5, 7.0, 1.6); spar(s, Y(112), 27.8, 7.0, 1.6)
    for m in M: cable(s, (m * 5, Y(76), 35.4), (m * 5, Y(112), 28)); cable(s, (m * .5, Y(112.5), 22), (m * 1, Y(96), 12))
    # funnels with their sloped caps
    s.house(10.8, Y(91), Y(80), 6.6, 10.5, cut=1); s.house(9.8, Y(91), Y(79), 10.5, 15.4, cut=1.4, fit=True)
    def stack(k, lo, hi, a, b):
        n = 20 if s.d == 2 else 10 if s.d else 6 if not s.far else 4; R = lambda f, h: [(a * f * math.cos(2 * math.pi * i / n), Y(k) + b * f * math.sin(2 * math.pi * i / n), h if not callable(h) else h(math.sin(2 * math.pi * i / n))) for i in range(n)]
        L = [(R(1, lo), R(.97, hi), 'grey', 'wall'), (R(1.05, hi - .1), R(1.05, hi + .35), 'dark', 'plain'), (R(1.0, hi + .3), R(.62, lambda q: hi + 1.3 + .8 * q), 'dark', 'plain')]
        for p, q, c, row in L: [s.quad(p[i], p[(i + 1) % n], q[(i + 1) % n], q[i], c, row, smooth=True, cell=6) for i in range(n)]
        s.cap(L[2][1], 'black', 'grille'); s.mark('funnel', 0, Y(k), hi + 2)
        for m in M: s.cyl(.25, .22, (m * (a + .25), Y(k) + b * .3, lo), (m * (a + .2), Y(k) + b * .3, hi + .4), 'grey', 8)
    stack(85.2, 15, 21.3, 1.95, 3.8); stack(117.2, 6.6, 18.9, 1.95, 3.6)
    # midships: boats on the centre, directors, heavy flak
    s.house(7.5, Y(109), Y(95.5), 6.7, 8.6); s.cyl(2.0, 2.0, (0, Y(0) * 0 - 999, 0), (0, -999, .01), 'grey') if False else None
    for x, k, L in ((0, 101.5, 11), (3.4, 101.5, 11.5), (-3.4, 101.5, 11.5), (0, 94, 0)):
        if L:
            with s.at(x, Y(k), 8.6): boat(s, L, 'grey')
    with s.at(0, Y(94.1), 8.6, yaw=90): boat(s, 10, 'grey')
    for m in M:
        s.cyl(1.5, 1.4, (m * 9.4, Y(92.7), 6.6), (m * 9.4, Y(92.7), 10.2), 'grey', 16)
        with s.at(m * 9.4, Y(92.7), 10.2), s.at(0, 0, .2): s.ball(1.75, 0, 0, 1.0, 'grey', 1, -40, 18); s.cyl(.22, .22, (-2.2, 0, 1.2), (2.2, 0, 1.2), 'grey', 8)
        for k, a in ((72, 0), (110, 180), (126, 180)):
            with s.at(m * 8.5, Y(k), z(k) + .1, yaw=a): sm5(s)
        for k, x, h in ((87.5, 8.6, 9), (83.7, 8.6, 9), (123.5, 3.6, 10.3), (134, 4.4, 10.3), (137.8, 3.1, 10.3), (141.8, 1.9, 10.3)):
            s.cyl(1.55, 1.55, (m * x, Y(k), h - .2), (m * x, Y(k), h + .9), 'grey', 18, caps=False)
            with s.at(m * x, Y(k), h, yaw=0 if k < 100 else 180): v11(s)
        s.house(5.0, Y(90.5), Y(80), 6.6, 9.0, x=m * 8.2, fit=True, slope=.05)
        for k in (57, 63, 96, 100, 104, 144, 149):
            with s.at(m * (s.hb(k) - 1.3), Y(k), z(k)): raft(s, 2)
        s.cyl(.12, .1, (m * (s.hb(55) - .6), Y(55), z(55)), (m * (s.hb(66) - .2), Y(66), z(55) - 1), 'steel', 6)
    # after block
    s.house(10.6, Y(141), Y(119.5), 6.7, 10.3, cut=2.2); s.house(5.6, Y(148), Y(140), 6.7, 10.3, cut=1); s.cyl(1.6, 1.5, (0, Y(130), 10.3), (0, Y(130), 11.9), 'grey', 16); s.box(4.6, 7.5, .2, 0, Y(128.5), 11.9, 'grey', floor=True); s.rail([(-2.3, Y(132.2), 12.1), (2.3, Y(132.2), 12.1), (2.3, Y(124.8), 12.1), (-2.3, Y(124.8), 12.1)], True)
    with s.at(0, Y(130.5), 12.1, yaw=180): s.box(2.8, 3.2, 2.2, 0, 0, 0, 'grey', slope=.2, front=.3); s.cyl(.28, .28, (-3.1, 0, 1.2), (3.1, 0, 1.2), 'grey', 10); s.ball(.6, 0, 0, 2.4, 'grey')
    for m in M:
        antenna(s, (m * 3, Y(127.5), 10.3), 10); ladder(s, (m * 7.5, Y(151), 4.7), (m * 7.5, Y(147.6), 6.7)); s.box(2.0, 4.5, 1.4, m * 6.6, Y(178), 4.5, 'canvas', slope=.3)
        for a, b in ((158, 205), ): stripe(s, (m * 6.3, Y(158)), (m * 3.0, Y(203)), 4.75, .2, 'steel')
    for k in (188,):
        for m in M: drum(s, .6, .6, .5, 'dark', 12, 4.5, Y(k), m * .8)
    scatter(s, 14, 34, n=6, edge=1.2); scatter(s, 56, 146, n=18, edge=.8); scatter(s, 152, 205, n=12, edge=1)
    if s.d: [s.text(HULL_NUMBER, 3.6, s._side, Y(48), 1.7, m) for m in M]
    for m, h in ((70, 16), (100, 9), (132, 10)): s.mark('fire', 0, Y(m), h)
