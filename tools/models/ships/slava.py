"""Project 1164, Slava in 1986. Places and heights read off a 1:700 side and top drawing (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-slava', 186.4, 6.3

def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 11.5), (15, 10.4), (28, 9.5), (40, 8.4), (55, 7.6), (75, 7.2), (164, 7.2), (164, 5.15), (186.4, 5.15)],
           half_deck=[(0, .3), (.027, 2.7), (.054, 4.6), (.107, 7.6), (.16, 9.5), (.215, 10.2), (.32, 10.5), (.8, 10.5), (.885, 10.0), (.94, 9.2), (1, 7.9)],
           half_wl=[(0, .02), (.06, 1.5), (.14, 4.0), (.25, 7.0), (.38, 9.2), (.52, 9.9), (.68, 9.8), (.85, 9.0), (1, 7.2)], draught=DRAUGHT, rake=12.2, transom=4.1)
    z = s.zd; forecastle(s, (9, 15, 20, 39), (7, 19)); breakwater(s, 20.3, 6.6, 1, sweep=5.5)
    with s.at(0, Y(30), z(30) + .2): ak130(s)
    # house with the two forward guns
    h = 13.5; s.house(7.6, Y(59), Y(35), 8.3, h, cut=2.2, slope=.2, front=.4); s.house(3.6, Y(48.5), Y(37.5), h, 14.2, front=1.0, fit=False); s.house(3.2, Y(48), Y(42.8), 14.2, 14.9, front=1.2, fit=False)
    with s.at(0, Y(40.2), 14.2): ak630(s)
    with s.at(0, Y(46), 14.9): ak630(s)
    s.cyl(1.2, 1.1, (0, Y(52.3), h), (0, Y(52.3), 15.6), 'grey', 16); s.ball(1.0, 0, Y(52.3), 15.6, 'radome', .6, 0, 14)
    for m in M:
        s.box(1.8, 1.5, 1.9, m * 2.2, Y(52.3), h, 'grey', slope=.1); antenna(s, (m * 2.9, Y(47.2), h), 8); antenna(s, (m * 2.8, Y(54), h), 8)
    s.house(5.0, Y(59.5), Y(55), h, 15.6, fit=False)
    with s.at(0, Y(56.7), 15.6): vympel(s)
    # bridge
    s.house(10.0, Y(82), Y(59), 7.2, 18.2, cut=1.8, front=.3, slope=.1); s.house(9.8, Y(68), Y(61.6), 15.7, 20.6, cut=2.2, slope=-.25, front=-.9, windows=3.0, wrap=6, fit=False)
    s.house(11.4, Y(82.6), Y(67), 18.2, 19.6, fit=False, slope=0, front=0); s.house(10.4, Y(81), Y(66), 19.6, 20.7, fit=False, slope=.1); t = 20.7
    with s.at(0, Y(68), t): lev(s)
    with s.at(0, Y(63.4), 20.6): palm(s, 2.4)
    for m in M:
        s.house(4.0, Y(81), Y(74.8), 14.2, 15.3, x=m * 6.6, fit=False); s.cyl(1.15, 1.15, (m * 6.9, Y(77.7), 15.3), (m * 6.9, Y(77.7), 17.0), 'radome', 16); s.ball(1.15, m * 6.9, Y(77.7), 17.0, 'radome', 1, 0, 16); s.box(1.0, 4.0, 7.0, m * 5.4, Y(78), 7.2, 'grey')
        with s.at(m * 3.9, Y(71), t): ecm(s, m)
        antenna(s, (m * 4.6, Y(70.5), t), 6); antenna(s, (m * 3.5, Y(64), t), 6)
        with s.at(m * 3.3, Y(79), t): popgroup(s) if False else ecm(s, m)
    # foremast: a pyramid with a raked forward face
    s.prism([(-3.2, Y(81)), (3.2, Y(81)), (2.2, Y(73.8)), (-2.2, Y(73.8))], [(-1.5, Y(80.5)), (1.5, Y(80.5)), (1.2, Y(77)), (-1.2, Y(77))], t, 32.2, 'grey', 'wall')
    for h1, w in ((27.0, 4.6), (29.8, 5.4), (32.0, 5.0)): s.box(w, 4.6, .2, 0, Y(79.3), h1, 'grey', floor=True); s.rail([(-w / 2, Y(81.5), h1 + .2), (w / 2, Y(81.5), h1 + .2), (w / 2, Y(77), h1 + .2), (-w / 2, Y(77), h1 + .2)], True)
    spar(s, Y(80.5), 30.5, 6.5); spar(s, Y(81.5), 27, 4.5)
    s.box(.9, 7.0, .5, 0, Y(83.5), 31.3, 'grey'); s.lattice(1.1, .5, 31.8, 40.5, 0, Y(84), 5, .07, 0); s.ball(.6, 0, Y(86), 32.9, 'radome')
    drum(s, .7, .5, 2.2, z=32.2, y=Y(78.4))
    with s.at(0, Y(78.4), 34.2): fregat(s)
    for m in M:
        with s.at(m * 2.3, Y(76), 23.5): bell(s, 2, .5)
        with s.at(m * 2.6, Y(79.5), 23): bell(s, 3, .45)
        s.bar((m * 1.4, Y(75.5), 22), (m * 1.2, Y(73.2), 24), .1); s.ball(.6, m * 1.2, Y(73), 24.6, 'radome')
    s.box(1.0, 3.0, .6, 0, Y(75.6), 26.6, 'grey')                                                       # Argument: the guidance set for the long missiles
    with s.at(0, Y(73.6), 28.3): plate_(s, 2.4, 3.8, .8, 'lattice'); s.box(.8, .8, 1.2, 0, -.5, -1.2, 'grey')
    for m in M:                                                                                          # the braces back to the big radar tower
        s.cyl(.3, .3, (m * .7, Y(81), 29.7), (m * 1.6, Y(93.3), 24.6), 'grey', 8); s.cyl(.3, .3, (m * 1.6, Y(93.3), 24.6), (m * 1.9, Y(104), 20.2), 'grey', 8); s.cyl(.3, .3, (m * 1.6, Y(93.0), 24.6), (m * 2.4, Y(90), 13), 'grey', 8); s.cyl(.3, .3, (m * 1.6, Y(94), 24.4), (m * 2.4, Y(93.8), 15), 'grey', 8); cable(s, (m * 3, Y(82), 19), (m * 3, Y(98), 20))
    # eight pairs of Bazalt
    for m in M:
        for k in (45.4, 57.2, 69, 80.6):
            with s.at(m * 7.9, Y(k), z(k) - .1): bazalt2(s, 11.8, 1.25, 15)
        for k in (51, 63, 74.5, 86): s.box(3.2, 2.6, 1.9, m * 7.6, Y(k), z(k), 'grey', slope=.2)
    # between bridge and funnel
    s.house(19.4, Y(99), Y(88), 7.2, 10, fit=True, cut=1.2); s.house(9.0, Y(105), Y(86.5), 10, 13.3, front=1.5); s.house(8.4, Y(105), Y(92), 13.3, 15.6, fit=False)
    for m in M:
        s.box(2.0, 2.4, 1.8, m * 2.6, Y(93.5), 15.6, 'grey')
        with s.at(m * 3.0, Y(87.8), 13.3): orekh(s)
        for k in (92, 98.8): s.cyl(1.0, .95, (m * 8.6, Y(k), 10), (m * 8.6, Y(k), 10.9), 'grey', 16)
        for k in (95.3, 101.5):
            with s.at(m * 8.6, Y(k), 10 if k < 99 else 7.2): ak630(s)
        for k in (89, 91, 94, 96):
            with s.at(m * 5.9, Y(k), 10): raft(s, 1)
    # tower of the Top Pair radar
    s.prism([(-2.8, Y(104)), (2.8, Y(104)), (2.8, Y(98.4)), (-2.8, Y(98.4))], [(-1.9, Y(103)), (1.9, Y(103)), (1.9, Y(99.4)), (-1.9, Y(99.4))], 10, 22, 'grey', 'wall'); s.box(3.0, 3.0, 5.0, 0, Y(101.2), 22, 'grey', 'wall', slope=.3, front=.3, back=.3)
    with s.at(0, Y(101.2), 27): toppair(s)
    for m in M:
        with s.at(m * 3.9, Y(100), 12.3): sideglobe(s, 4, 2.7, 1.0)
        s.box(1.6, 1.4, 9.2, m * 2.7, Y(100), 11, 'grey')
        s.box(3.0, 3.4, .2, m * 4.2, Y(103.5), 16.5, 'grey', floor=True)
        with s.at(m * 4.4, Y(103.5), 16.7): vympel(s)
    # twin funnels with the crane's jib lying between them
    s.house(15.6, Y(119), Y(104), 7.2, 10, slope=.1)
    for m in M:
        s.prism([(m * 3.4 - 2.1, Y(118.2)), (m * 3.4 + 2.1, Y(118.2)), (m * 3.4 + 2.1, Y(106.5)), (m * 3.4 - 2.1, Y(106.5))], [(m * 3.4 - 1.75, Y(117.2)), (m * 3.4 + 1.75, Y(117.2)), (m * 3.4 + 1.75, Y(107.6)), (m * 3.4 - 1.75, Y(107.6))], 10, 18.6, 'grey', 'wall')
        s.box(3.5, 9.5, .9, m * 3.4, Y(112.4), 18.5, 'dark', slope=.1, front=.1, back=.1, roof='black')
        for k in range(5): s.box(2.4, 1.2, .5, m * 3.4, Y(109 + k * 1.75), 19.3, 'black')
        x = 5.53 * m
        for k in (108.5, 111.5, 114.8): P = [(x, Y(k + 1.35), 10.2), (x, Y(k - 1.35), 10.2), (x - m * .15, Y(k - 1.35), 13.3), (x - m * .15, Y(k + 1.35), 13.3)]; s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), 'grey', 'grille')
        with s.at(m * 8.7, Y(112), 7.4): boat(s, 11.5, 'white' if False else 'grey')
        for k in (108, 116): s.bar((m * 7.0, Y(k), 7.3), (m * 7.3, Y(k), 10.6), .14); s.bar((m * 7.3, Y(k), 10.6), (m * 9.4, Y(k), 10.9), .12)
        antenna(s, (m * 5.3, Y(109), 17), 10)
        s.mark('funnel', m * 3.4, Y(112.4), 20)
    s.house(10.6, Y(125.5), Y(118.5), 7.2, 10); s.cyl(1.4, 1.3, (0, Y(123), 10), (0, Y(123), 11.6), 'grey', 16); s.box(2.6, 3.0, 1.9, 0, Y(123), 11.6, 'grey', slope=.2)
    s.lattice(2.0, 1.0, 13.4, 17.4, 0, Y(124), 2, .1, .6)
    for m in M: s.bar((m * .6, Y(122), 12.6), (m * .4, Y(107.5), 17.6), .16); s.bar((m * .3, Y(124.6), 17.3), (m * .3, Y(108), 17.9), .05)
    if s.d == 2:
        for k in range(10): a, b = k / 10, (k + 1) / 10; f = lambda t, m: (m * (.6 - .2 * t), Y(122 - 14.5 * t), 12.6 + 5 * t); s.bar(f(a, 1), f(b, -1), .06); s.bar(f(a, -1), f(a, 1), .06)
    # eight revolvers of the S-300F
    for m in M:
        for k in (129.2, 133.3, 137.4, 141.6):
            with s.at(m * 3.0, Y(k), 7.2): s300drum(s, 1.95)
        pts = [(165, 6.3), (160, 9.0), (141, 9.0), (136, 7.0), (132, 7.0), (127, 8.8), (120, 8.8)]
        for p, q in zip(pts, pts[1:]): stripe(s, (m * p[1], Y(p[0])), (m * q[1], Y(q[0])), 7.24, .18, 'dark')
        for k in (134, 126.5): s.cyl(.7, .6, (m * 8.7, Y(k), 7.2), (m * 8.7, Y(k), 8.0), 'dark', 12)
    s.box(1.3, 4.5, 1.0, 0, Y(137.2), 7.6, 'grey'); reel_at(s, 0, Y(131.5), 7.2)
    # after house: Top Dome, hangar, landing pad
    s.house(13.4, Y(157.5), Y(145), 7.2, 10.2, cut=.8); s.house(9.0, Y(157), Y(146), 10.2, 12.3)
    with s.at(0, Y(153), 11.6, yaw=180): volna3r41(s)
    with s.at(0, Y(147.3), 12.3): palm(s, 3.2)
    s.prism([(-3.1, Y(168)), (3.1, Y(168)), (3.1, Y(155)), (-3.1, Y(155))], [(-3.0, Y(165.6)), (3.0, Y(165.6)), (3.0, Y(155)), (-3.0, Y(155))], 5.1, 12.1, 'grey', 'wall', 'deck')
    for m in M:
        s.house(4.0, Y(164), Y(157), 7.2, 9.6, x=m * 5.0, fit=True)
        with s.at(m * 6.0, Y(157.5), 10.2, yaw=180): popgroup(s)
        s.cyl(2.3, 2.3, (m * 5.2, Y(165.6), 5.1), (m * 5.2, Y(165.6), 7.5), 'grey', 20)
        with s.at(m * 5.2, Y(165.6), 7.5): osa(s)
        with s.at(m * 8.9, Y(155), 7.2): raft(s, 5)
        with s.at(m * 8.9, Y(146), 7.2): raft(s, 3)
        s.box(.8, 4.4, .9, m * 9.6, Y(182), 5.2, 'grey') if False else None
    o = [(-5.4, Y(184.6)), (-4.2, Y(185.8)), (4.2, Y(185.8)), (5.4, Y(184.6)), (5.4, Y(176)), (3.8, Y(174)), (-3.8, Y(174)), (-5.4, Y(176))]; s.prism(o, o, 5.1, 6.25, 'grey', 'plain', 'pad'); s.box(4.2, 6.5, 1.1, 0, Y(171), 5.1, 'grey', roof='pad')
    ring(s, 4.3, Y(179.8), 6.3); ring(s, 1.6, Y(179.8), 6.3); stripe(s, (0, Y(185.5)), (0, Y(169)), 6.3); stripe(s, (-4.2, Y(179.8)), (4.2, Y(179.8)), 6.3, .2)
    with s.at(0, Y(177), 6.25): ka27(s)
    for k in (172, 181): bollards(s, s.hb(k) - .9, Y(k), z(k))
    scatter(s, 22, 38, n=8); scatter(s, 126, 144, n=8, edge=1.2); scatter(s, 170, 184, n=10); clutter(s, [(s.r.uniform(-4.6, 4.6), Y(k), t) for k in (69.5, 72, 72.6, 65.3)])
    if s.d:
        for m in M: s.text('108', 4.6, s._side, Y(48), 2.0, m)
    for m, h in ((70, 20), (112, 15), (153, 11)): s.mark('fire', 0, Y(m), h)
