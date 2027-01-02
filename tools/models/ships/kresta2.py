"""Project 1134A (Kresta II). Places and heights read off a small side and top drawing (SOURCES.md), about 0.4 m exact."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-kresta2', 158.8, 5.3

def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 9.1), (10, 8.3), (20, 7.1), (30, 6.1), (42, 5.5), (60, 5.1), (80, 4.9), (110, 4.9), (138, 5.3), (145, 5.4), (145, 3.2), (158.8, 3.2)],
           half_deck=[(0, .3), (.03, 1.9), (.063, 3.0), (.126, 4.9), (.19, 6.2), (.25, 7.3), (.32, 8.0), (.45, 8.4), (.65, 8.3), (.78, 7.9), (.88, 7.1), (.95, 6.2), (1, 4.8)],
           half_wl=[(0, .02), (.06, 1.3), (.14, 3.4), (.25, 5.8), (.38, 7.6), (.52, 8.0), (.68, 7.8), (.85, 6.4), (1, 4.0)], draught=DRAUGHT, rake=9.4, transom=2.4)
    z = s.zd; forecastle(s, (9, 14, 26, 56, 142), (6.5, 15.5)); breakwater(s, 20, 4.6, 1, sweep=2)
    for m in M:
        with s.at(m * 2.2, Y(22.6), z(22.6)): rbu6000(s)
    a, b, c = Y(69), Y(33.5), Y(30); o = [(-7.6, a), (7.6, a), (7.0, Y(50)), (5.4, b), (3.8, c), (-3.8, c), (-5.4, b), (-7.0, Y(50))]; s.prism(o, [(x * .985, y) for x, y in o], 5.0, 8.2, 'grey', 'wall', 'deck'); s.rail([(x * .97, y, 8.2) for x, y in (o[2], o[3], o[4], o[5], o[6], o[7])])
    with s.at(0, Y(39.3), 8.2): shtorm(s)
    for m in M:
        drum(s, .7, .6, .8, x=m * 5.4, y=Y(46), z=8.2); A, B = (m * 2.2, Y(47)), (m * 4.9, Y(44.3)); p, q = (A, B) if m < 0 else (B, A); s.quad((*q, 8.2), (*p, 8.2), (*p, 9.3), (*q, 9.3), 'grey'); s.quad((*p, 8.2), (*q, 8.2), (*q, 9.3), (*p, 9.3), 'grey')
    # bridge with the forward Head Lights
    s.house(8.4, Y(69), Y(54), 8.2, 10.7, cut=2, front=.1); s.house(8.8, Y(68.5), Y(54.2), 10.7, 12.9, cut=2.6, windows=.9, wrap=8, front=-.2, slope=0); s.house(3.8, Y(66), Y(61), 12.9, 15, fit=False, cut=.5, slope=.3)
    with s.at(0, Y(63.5), 15): grom(s)
    s.cyl(.35, .3, (0, Y(64.3), 18), (0, Y(64.3), 20.2), 'grey', 8)
    with s.at(0, Y(64.3), 20.2): palm(s, 2.6)
    for m in M:
        with s.at(m * 6.4, Y(62), 8.1): metel22(s, 7.6, 14)
        with s.at(m * 3.2, Y(56), 12.9): ecm(s, m)
        with s.at(m * 3.4, Y(67.4), 12.9): muffcob(s)
        antenna(s, (m * 4, Y(69), 12.9), 6); s.box(1.9, 5.5, .2, m * 5.2, Y(56.8), 10.6, 'grey', floor=True)
    # midships
    s.house(15.6, Y(103), Y(69), 4.9, 7.4, fit=True, slope=.02, cut=.3); s.house(10.6, Y(78), Y(69.5), 7.4, 10, cut=.8); s.house(8.4, Y(96), Y(78), 7.4, 10.2)
    for m in M:
        for k in (72.5, 77.6):
            drum(s, 1.15, 1.1, 1.2, x=m * 6.2, y=Y(k), z=7.4, n=14)
            with s.at(m * 6.2, Y(k), 8.6): ak630(s)
        with s.at(m * 3.9, Y(75), 10): vympel(s)
        with s.at(m * 6.5, Y(84), 7.5): boat(s, 8.2)
        with s.at(m * 6.5, Y(92), 7.5): boat(s, 6.4)
        with s.at(m * 6.5, Y(107), z(107)) if False else s.at(m * 4.9, Y(100), 7.4): torpedo(s, 5, 8.2)
    # tower with the Top Sail radar
    s.prism([(-4.2, Y(85.5)), (4.2, Y(85.5)), (4.2, Y(76.8)), (-4.2, Y(76.8))], [(-1.7, Y(82.4)), (1.7, Y(82.4)), (1.7, Y(78.4)), (-1.7, Y(78.4))], 10, 20.5, 'grey', 'wall'); s.box(4.4, 12.5, .25, 0, Y(78.2), 20.5, 'grey', floor=True); s.rail([(-2.2, Y(84.3), 20.75), (2.2, Y(84.3), 20.75), (2.2, Y(72), 20.75), (-2.2, Y(72), 20.75)], True); s.cyl(1.4, 1.1, (0, Y(80.6), 20.7), (0, Y(80.6), 25.4), 'grey', 14)
    with s.at(0, Y(80.6), 25.2): topsail(s, 8.4, 7.2)
    with s.at(0, Y(73.5), 20.8): drum(s, .3, .25, 1.0); palm(s, 2.2)
    for m in M:
        s.box(.9, 2.2, 8.5, m * 3.3, Y(80.5), 10, 'grey')
        with s.at(m * 3.9, Y(80.5), 12): sideglobe(s, 4, 2.1, .85)
        s.bar((m * 1.4, Y(83), 19), (m * 2.4, Y(90), 13.5), .2); s.bar((m * .8, Y(73), 20.3), (m * 1.8, Y(77), 11), .1)
    spar(s, Y(80.5), 19.6, 5.4, 1.5)
    # funnel carrying the Head Net radar
    s.prism([(-3.0, Y(94.6)), (3.0, Y(94.6)), (3.0, Y(87)), (-3.0, Y(87))], [(-2.5, Y(93.6)), (2.5, Y(93.6)), (2.5, Y(88.4)), (-2.5, Y(88.4))], 10.2, 16.2, 'grey', 'wall', 'grey'); s.box(5.2, 5.4, 1.1, 0, Y(91), 16.2, 'dark', slope=.1, roof='black', back=.2); s.mark('funnel', 0, Y(91), 17.8)
    s.cyl(.9, .7, (0, Y(92), 17), (0, Y(92), 19.3), 'grey', 12); s.box(4.0, 7.0, .2, 0, Y(92.3), 18.3, 'grey', floor=True); s.rail([(-2, Y(95.7), 18.5), (2, Y(95.7), 18.5), (2, Y(88.9), 18.5), (-2, Y(88.9), 18.5)], True); s.lattice(.9, .5, 18.4, 25.2, 0, Y(88.6), 4, .06)
    with s.at(0, Y(92.3), 19.3): headnet(s)
    for m in M:
        x = m * 3.03; P = [(x, Y(93.4), 10.8), (x, Y(88.4), 10.8), (x - m * .2, Y(88.8), 13.2), (x - m * .2, Y(93), 13.2)]; s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), 'grey', 'grille')
        with s.at(m * 3.4, Y(95), 10.2): ecm(s, m)
    # after control tower, 57 mm guns, Shtorm, hangar
    s.house(14.6, Y(112.5), Y(103), 4.9, 7.5, cut=.5); s.house(12.6, Y(126), Y(112), 4.9, 8.0, cut=.8); s.house(5.2, Y(111), Y(103.5), 7.5, 12, cut=1, slope=.4, front=.5, back=.5)
    with s.at(0, Y(106.6), 12, yaw=180): grom(s)
    with s.at(0, Y(106.6), 15.4): s.cyl(.35, .3, (0, 0, 0), (0, 0, 4), 'grey', 8); s.at(0, 0, 4); palm(s, 2.2); s.__exit__()
    for m in M:
        s.cyl(2.2, 2.1, (m * 5.4, Y(107), 7.5), (m * 5.4, Y(107), 8.2), 'grey', 22)
        with s.at(m * 5.4, Y(107), 8.2, yaw=180): ak725(s)
        with s.at(m * 1.6, Y(111.5), 8.0, yaw=180): muffcob(s)
        with s.at(m * 5.7, Y(133.5), 5.3, yaw=180): rbu1000(s)
        antenna(s, (m * 3, Y(113), 8), 11); ladder(s, (m * 4.6, Y(127.6), 5.2), (m * 4.6, Y(125.2), 8))
    with s.at(0, Y(119.8), 8.0, yaw=180): shtorm(s)
    s.prism([(-3.3, Y(137.4)), (3.3, Y(137.4)), (3.3, Y(125)), (-3.3, Y(125))], [(-3.1, Y(136)), (3.1, Y(136)), (3.1, Y(125)), (-3.1, Y(125))], 5.0, 8.9, 'grey', 'wall', 'grey')
    o = [(-2.6, Y(156.6)), (2.6, Y(156.6)), (5.4, Y(153.6)), (5.4, Y(146.6)), (2.9, Y(144)), (-2.9, Y(144)), (-5.4, Y(146.6)), (-5.4, Y(153.6))]; s.prism(o, o, 5.5, 5.85, 'grey', 'plain', 'pad', floor=True); ring(s, 3.9, Y(150), 5.89, .22)
    for k in range(4): t = math.pi / 4 + k * math.pi / 2; stripe(s, (1.0 * math.cos(t), Y(150) + 1.0 * math.sin(t)), (5.6 * math.cos(t), Y(150) + 5.6 * math.sin(t)), 5.89, .22)
    for m in M:
        for k in (147, 151, 155): s.bar((m * (4.6 if k < 155 else 2.2), Y(k), 3.2), (m * (4.6 if k < 155 else 2.2), Y(k), 5.5), .12)
        if s.d == 2: A, B = Vector((m * 5.4, Y(153.6), 5.7)), Vector((m * 5.4, Y(146.6), 5.7)); u = Vector((m * 1.0, 0, .3)); s.quad(A, B, B + u, A + u, 'lattice', 'lattice'); s.quad(B, A, A + u, B + u, 'lattice', 'lattice')
    with s.at(0, Y(149.4), 5.85): ka27(s)
    scatter(s, 24, 54, n=6); scatter(s, 104, 143, n=12)
    if s.d: [s.text('297', 3.2, s._side, Y(44), 1.5, m) for m in M]
    for m, h in ((62, 11), (88, 10), (110, 8)): s.mark('fire', 0, Y(m), h)
