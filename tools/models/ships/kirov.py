"""Project 1144, Kirov in 1986. Side read off a numbered profile drawing, breadths off a US Navy picture from above of her sister (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-kirov', 252.0, 9.1

def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 14.9), (20, 13.3), (32, 12.4), (50, 11.4), (50, 9.4), (75, 9.1), (100, 8.9), (209, 8.9), (209, 6.8), (252, 6.8)],
           half_deck=[(0, .4), (.03, 3.2), (.08, 6.0), (.15, 8.8), (.2, 10.3), (.3, 12.6), (.4, 13.8), (.5, 14.2), (.8, 14.1), (.9, 13.3), (1, 11.4)],
           half_wl=[(0, .02), (.06, 1.9), (.14, 5.2), (.25, 9.0), (.38, 11.8), (.52, 12.9), (.68, 12.7), (.85, 11.6), (1, 9.2)], draught=DRAUGHT, rake=15.8, transom=5.0, boot=.9)
    z = s.zd; forecastle(s, (8, 16, 30, 62), (6, 17)); breakwater(s, 36, 8.5, 1, sweep=8)
    with s.at(0, Y(24), z(24) + .1): drum(s, 1.3, 1.2, 1.4); s.at(0, 0, 1.2); rbu6000(s); s.__exit__()
    # twin launcher for the anti-submarine missiles and its reload house
    s.house(4.4, Y(49.5), Y(33), 11.2, 13.0, front=.4, fit=False, cut=.6)
    with s.at(0, Y(29.8), z(30)): drum(s, 1.7, 1.5, 1.0, n=18); s.box(3.4, 7.6, .9, 0, .2, 1.0, 'grey'); [s.cyl(.42, .42, (x, -3.6, 2.2), (x, 4.0, 2.2), 'grey', 12) for x in (-.95, .95)]; s.mark('launcher', 0, 4, 2.2)
    # S-300F revolvers, then the twenty hatches of the Granit
    for j, k in enumerate((56, 60.9, 65.8, 70.7)):
        for x in (-4.9, 0, 4.9):
            with s.at(x, Y(k), z(k)): s300drum(s, 2.1)
    s.box(15.6, 18.5, .7, 0, Y(83.2), 8.9, 'grey', roof='deck', slope=.1, front=.3)
    for i in range(4):
        for j in range(5):
            x, y = (i - 1.5) * 3.7, Y(76.2 + j * 3.5); s.box(3.1, 2.9, .45, x, y, 9.55, 'grey', slope=.15, front=.15, back=.15)
            if s.d == 2: s.box(.2, 2.6, .12, x, y, 10.0, 'steel')
            s.mark('launcher', x, y, 10)
    for m in M:
        s.house(4.2, Y(90.5), Y(80), 8.8, 10.6, x=m * 10.8, cut=.8, fit=False); s.house(3.2, Y(89.5), Y(86), 10.6, 12.8, x=m * 10.8, fit=False)
        with s.at(m * 10.8, Y(87.6), 12.8): ak630(s)
        with s.at(m * 10.8, Y(82.4), 10.6): ak630(s)
    # forward control house
    s.house(18.4, Y(107), Y(92.5), 8.8, 12, cut=3.0); s.house(10.4, Y(106.5), Y(93.5), 12, 17, cut=1.8, front=-.6, slope=.1); s.box(6, 6, 1.6, 0, Y(98.5), 17, 'grey', slope=.3, front=.5)
    s.cyl(.25, .2, (0, Y(101), 18.5), (0, Y(101), 20.4), 'grey', 8); s.ball(.95, 0, Y(101), 21.0, 'radome')
    for m in M:
        with s.at(m * 6.9, Y(97.5), 12): popgroup(s)
        with s.at(m * 3.4, Y(94.6), 17): orekh(s) if False else vympel(s)
        drum(s, 1.5, 1.45, .7, x=m * 8.4, y=Y(103.6), z=12, n=20); s.mark('launcher', m * 8.4, Y(103.6), 13); antenna(s, (m * 4, Y(99), 17), 8)
    # bridge tower
    s.house(20.6, Y(152), Y(106.5), 8.8, 11.6, cut=1.5); s.house(15.0, Y(131), Y(107), 11.6, 15.2, cut=2.2); s.house(13.2, Y(130), Y(107.6), 15.2, 19.4, cut=2.4); s.house(13.6, Y(124), Y(108), 19.4, 22.4, cut=2.8, windows=1.2, wrap=8, front=-.2, slope=.05)
    s.house(7.4, Y(131), Y(122.5), 19.4, 24.2, cut=1); t = 22.4
    with s.at(0, Y(119), t): volna3r41(s)
    with s.at(0, Y(110.3), t): palm(s, 3.2)
    for m in M:
        s.box(2.8, 4.0, .2, m * 7.9, Y(110), 19.2, 'grey', floor=True); s.rail([(m * 9.2, Y(112), 19.4), (m * 9.2, Y(108), 19.4)])
        with s.at(m * 8.0, Y(115.5), 15.2): bell(s, 2, .7)
        with s.at(m * 5.2, Y(111), t): ecm(s, m)
        with s.at(m * 6.9, Y(121), 19.4): vympel(s)
        with s.at(m * 9.4, Y(119.5), 11.6): boat(s, 8.5)
        with s.at(m * 11.6, Y(128), 8.9): raft(s, 4)
        antenna(s, (m * 5, Y(116), t), 8); antenna(s, (m * 3, Y(125), 24.2), 7)
    # mack: the boiler uptakes and the big radar share one tower
    s.prism([(-5.2, Y(143)), (5.2, Y(143)), (5.2, Y(130)), (-5.2, Y(130))], [(-2.9, Y(140.5)), (2.9, Y(140.5)), (2.9, Y(132.2)), (-2.9, Y(132.2))], 11.6, 30.6, 'grey', 'wall'); s.box(8.0, 12.5, .3, 0, Y(136.4), 30.6, 'grey', floor=True); s.rail([(-4, Y(142.5), 30.9), (4, Y(142.5), 30.9), (4, Y(130.2), 30.9), (-4, Y(130.2), 30.9)], True)
    s.prism([(-2.6, Y(138.5)), (2.6, Y(138.5)), (2.6, Y(132.6)), (-2.6, Y(132.6))], [(-1.5, Y(137)), (1.5, Y(137)), (1.5, Y(134)), (-1.5, Y(134))], 30.9, 35.4, 'grey', 'wall'); s.box(6.6, 9.5, .25, 0, Y(135), 35.4, 'grey', floor=True); s.rail([(-3.3, Y(139.6), 35.6), (3.3, Y(139.6), 35.6), (3.3, Y(130.4), 35.6), (-3.3, Y(130.4), 35.6)], True)
    s.cyl(1.5, 1.1, (0, Y(135), 35.6), (0, Y(135), 40.3), 'grey', 14)
    with s.at(0, Y(135), 40): toppair(s)
    s.prism([(-2.4, Y(143.4)), (2.4, Y(143.4)), (2.4, Y(139)), (-2.4, Y(139))], [(-2.2, Y(145)), (2.2, Y(145)), (2.2, Y(140.5)), (-2.2, Y(140.5))], 20, 34.5, 'grey', 'wall', 'black', 'grille'); s.box(4.5, 4.5, 1.2, 0, Y(142.7), 34.4, 'dark', roof='black'); s.mark('funnel', 0, Y(142.7), 36)
    for m in M:
        with s.at(m * 4.9, Y(134), 20.5): sideglobe(s, 4, 2.8, 1.15)
        s.box(1.0, 3, 10.5, m * 3.9, Y(134), 19.5, 'grey')
        for k in (131, 140.5):
            with s.at(m * 2.7, Y(k), 35.6): bell(s, 1, .6)
        s.cyl(1.2, 1.2, (m * 6.9, Y(133), 11.6), (m * 6.9, Y(133), 16.6), 'radome', 16); s.ball(1.2, m * 6.9, Y(133), 16.6, 'radome', 1, 0, 16)
        with s.at(m * 9.0, Y(144), 11.6): boat(s, 11)
        for k in (140, 148): s.bar((m * 7.3, Y(k), 11.6), (m * 7.6, Y(k), 15), .15); s.bar((m * 7.6, Y(k), 15), (m * 9.8, Y(k), 15.2), .13)
    spar(s, Y(134), 33.4, 6.6, 1.6); spar(s, Y(134), 37.6, 3.6)
    s.house(9.4, Y(153.5), Y(143), 11.6, 14.4, cut=1)
    # after superstructure, mast and second Top Dome
    s.house(17.0, Y(186.5), Y(153), 8.8, 12.0, cut=1.0); s.house(13.0, Y(184.5), Y(153.5), 12, 16.8, cut=1.6, front=2.2); t = 16.8
    s.prism([(-3.2, Y(166)), (3.2, Y(166)), (3.2, Y(156.5)), (-3.2, Y(156.5))], [(-1.5, Y(163.5)), (1.5, Y(163.5)), (1.5, Y(160)), (-1.5, Y(160))], t, 28, 'grey', 'wall'); s.box(5.4, 13, .3, 0, Y(161.3), 28, 'grey', floor=True); s.rail([(-2.7, Y(167.6), 28.3), (2.7, Y(167.6), 28.3), (2.7, Y(155), 28.3), (-2.7, Y(155), 28.3)], True)
    drum(s, .8, .6, 3.0, y=Y(161.5), z=28.3)
    with s.at(0, Y(161.5), 31): fregat(s)
    s.bar((0, Y(158), 20), (0, Y(155.3), 28), .3); s.lattice(1.0, .6, 28.3, 36, 0, Y(155.6), 5, .07); s.box(4.6, 5.0, .3, 0, Y(155.2), 36, 'grey', floor=True)
    spar(s, Y(162), 24.5, 5.4, 1.5); spar(s, Y(162), 28.3, 5.0, 1.5)
    s.house(7.6, Y(176), Y(167.5), t, 20.2, cut=1, fit=False)
    with s.at(0, Y(172), 20.2, yaw=180): volna3r41(s)
    with s.at(0, Y(179.6), t, yaw=180): s.box(2.6, 2.8, 1.2, 0, 0, 0, 'grey'); s.at(0, 0, 1.2); lev(s); s.__exit__()
    for m in M:
        with s.at(m * 5.3, Y(180), t, yaw=180): vympel(s)
        with s.at(m * 5.2, Y(169), t): bell(s, 2, .6)
        antenna(s, (m * 5.6, Y(177), t), 9); antenna(s, (m * 6.4, Y(187), 12), 10)
        with s.at(m * 10.8, Y(165), 8.9): crane(s, 11)
        for k in (157, 172, 180):
            with s.at(m * 11.2, Y(k), 8.9): raft(s, 3)
        with s.at(m * 11.6, Y(149), 8.9): raft(s, 3)
    s.house(7.2, Y(196), Y(184), 8.8, 11.8, cut=1.0)
    with s.at(0, Y(189.5), 11.8, yaw=180): ak100(s)
    with s.at(0, Y(202), 9.2, yaw=180): drum(s, 2.9, 2.8, .8, n=24, z=-.4); s.at(0, 0, .4); ak100(s); s.__exit__()
    # quarterdeck: guns in pairs at the sides, pad and helicopter
    for m in M:
        s.box(3.0, 12.5, 1.1, m * 11.2, Y(217), 6.8, 'grey', roof='deck'); s.box(2.3, 2.4, 1.0, m * 11.2, Y(214.2), 7.9, 'grey')
        with s.at(m * 11.2, Y(218.6), 7.9, yaw=180): ak630(s)
        with s.at(m * 11.2, Y(222), 7.9, yaw=180): ak630(s)
        with s.at(m * 11.2, Y(214.2), 8.9, yaw=180): vympel(s)
        ladder(s, (m * 9, Y(210.5), 6.9), (m * 9, Y(208.6), 9.0))
    o = [(x, Y(k)) for x, k in ((-9.5, 250), (9.5, 250), (10, 247), (10, 227), (-10, 227), (-10, 247))]; s.prism(o, o, 6.7, 6.95, 'dark', 'plain', 'pad'); zz = 6.99; ring(s, 5.0, Y(236.5), zz, .5); ring(s, 2.2, Y(236.5), zz, .3)
    for k in range(8): a = math.pi * k / 4; stripe(s, (6.2 * math.cos(a), Y(236.5) + 6.2 * math.sin(a)), (9.4 * math.cos(a), Y(236.5) + 9.4 * math.sin(a)), zz, .6)
    with s.at(0, Y(235), 6.95): ka27(s)
    s.box(6, 7, .15, 0, Y(219), 6.8, 'dark'); scatter(s, 20, 48, n=10); scatter(s, 54, 78, n=8); scatter(s, 108, 206, n=22); scatter(s, 212, 250, n=6, edge=.8); [bollards(s, s.hb(k) - .7, Y(k), z(k)) for k in (100, 206, 228, 246)]
    if s.d: [s.text('092', 5.2, s._side, Y(66), 2.3, m) for m in M]
    for m, h in ((118, 20), (137, 18), (170, 15)): s.mark('fire', 0, Y(m), h)
