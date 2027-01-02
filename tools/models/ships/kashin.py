"""Project 61MP (modified Kashin). Places and heights read off a side and top drawing (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-kashin', 146.2, 4.8

def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 9.0), (13, 8.2), (30, 6.9), (50, 5.7), (72, 5.0), (100, 4.45), (125, 4.3), (146.2, 4.4)],
           half_deck=[(0, .2), (.035, 1.5), (.07, 2.9), (.14, 5.0), (.2, 6.3), (.3, 7.6), (.45, 8.0), (.7, 7.9), (.8, 7.3), (.9, 6.1), (1, 5.4)],
           half_wl=[(0, .02), (.06, 1.3), (.14, 3.4), (.25, 5.7), (.38, 7.2), (.52, 7.6), (.68, 7.4), (.85, 6.0), (1, 4.3)], draught=DRAUGHT, rake=7.9, transom=3.8)
    z = s.zd; forecastle(s, (10, 15, 24, 44, 126), (12.5, 16.5)); breakwater(s, 17.3, 5.3, 1, sweep=4.6)
    with s.at(0, Y(23), z(23) + .3): ak726(s)
    # forward Volna: a deckhouse with its magazine ring
    a, b, c = Y(44), Y(29), Y(26.5); o = [(-6.4, a), (6.4, a), (4.9, b), (3, c), (-3, c), (-4.9, b)]; s.prism(o, [(x * .98, y) for x, y in o], 5.7, 8.7, 'grey', 'wall', 'deck'); s.rail([(6.3, a + .3, 8.7), (4.8, b, 8.7), (2.9, c, 8.7), (-2.9, c, 8.7), (-4.8, b, 8.7), (-6.3, a + .3, 8.7)])
    s.house(8.6, Y(40), Y(28.3), 8.7, 9.7, cut=2.4, fit=False, slope=.3, front=.3); s.house(3.2, Y(29.3), Y(26), 7, 10, fit=False, cut=.6); s.quad((-3.0, Y(39), 9.7), (3.0, Y(39), 9.7), (2.6, Y(40.5), 11.2), (-2.6, Y(40.5), 11.2), 'grey'); s.quad((3.0, Y(39), 9.7), (-3.0, Y(39), 9.7), (-2.6, Y(40.5), 11.2), (2.6, Y(40.5), 11.2), 'grey')
    with s.at(0, Y(34.5), 9.7): volna(s)
    # bridge
    s.house(13.0, Y(63), Y(43.5), 5.2, 8.5, cut=1.2, slope=.05); s.house(11.6, Y(57.5), Y(43.5), 8.5, 10.8, cut=2.6, front=.1, windows=.9, wrap=9); s.cyl(1.05, 1.0, (0, Y(42.7), 8.5), (0, Y(42.7), 12.0), 'grey', 18); s.cyl(1.2, 2.2, (0, Y(42.7), 12.0), (0, Y(42.7), 13.4), 'grey', 20); s.rail([(2.2 * math.cos(t), Y(42.7) + 2.2 * math.sin(t), 13.4) for t in [k * math.pi / 5 for k in range(10)]], True)
    with s.at(0, Y(42.7), 13.4): owl(s)
    s.house(9.6, Y(57), Y(50.2), 10.8, 13.2, front=.1); s.house(3.0, Y(53), Y(47.5), 10.8, 17.8, fit=True, cut=.6, front=.1); s.box(3.6, 9, .2, 0, Y(49.8), 17.7, 'grey', floor=True); s.rail([(-1.8, Y(53.8), 17.9), (1.8, Y(53.8), 17.9), (1.8, Y(45.6), 17.9), (-1.8, Y(45.6), 17.9)], True)
    with s.at(0, Y(49.5), 17.9): s.cyl(.9, .5, (0, 0, 0), (0, 0, 1.2), 'grey', 12); s.at(0, 0, .2); yatagan(s); s.__exit__()
    for m in M:
        s.box(2.0, 2.2, 2.2, m * 4.6, Y(45.8), 10.8, 'grey', 'grille')
        with s.at(m * 2.6, Y(48.5), 10.8): rbu6000(s)
        s.ball(.7, m * 5.6, Y(56.5), 11.5, 'radome'); s.ball(.7, m * 2.2, Y(54.2), 18.6, 'radome') if m > 0 else None; antenna(s, (m * 2.4, Y(54), 13.2), 9)
        for k in (47, 49, 52, 54, 56):
            with s.at(m * 6.9, Y(k), 8.5, yaw=90): s.cyl(.34, .34, (-.8, 0, .4), (.8, 0, .4), 'white', 10)
        with s.at(m * 6.9, Y(51), z(51)): boat(s, 8.5, 'grey')
    # foremast: lattice with the big double radar
    s.house(9, Y(63.5), Y(57), 8.5, 9.8, fit=False); s.lattice(5.6, 2.0, 9.0, 24.6, 0, Y(61.6), 5, .15, 0, d0=5.2, d1=2.2); s.prism([(-1.7, Y(63)), (1.7, Y(63)), (1.7, Y(59.5)), (-1.7, Y(59.5))], [(-1.4, Y(62.6)), (1.4, Y(62.6)), (1.4, Y(60)), (-1.4, Y(60))], 9.5, 14.6, 'grey', 'wall'); s.box(4.2, 11, .3, 0, Y(62.6), 24.6, 'grey', floor=True); s.rail([(-2.1, Y(68), 24.9), (2.1, Y(68), 24.9), (2.1, Y(57.2), 24.9), (-2.1, Y(57.2), 24.9)], True)
    drum(s, .7, .5, 2.6, y=Y(61.9), z=24.9)
    with s.at(0, Y(61.9), 27.3): bignet(s) if False else headnet(s)
    s.lattice(.8, .4, 24.9, 32.3, 0, Y(65.8), 5, .06); spar(s, Y(61.5), 22.4, 5.5); spar(s, Y(61.5), 24.7, 4.2)
    for m in M: s.bar((m * 1, Y(59.5), 23), (m * 2.3, Y(54.5), 14), .14); s.bar((m * .8, Y(64.5), 23.6), (m * 1.2, Y(71.3), 20.4), .17); s.bar((m * 1.2, Y(71.3), 20.4), (m * 2.0, Y(73), 14), .13); s.ball(.8, m * 1.9, Y(58.6), 22.4, 'radome'); cable(s, (m * 1, Y(66.5), 24.5), (m * 3.5, Y(64.5), 9))
    # two pairs of splayed funnels
    def funnels(a, b, lo, hf, ha, x):
        for m in M:
            c = lambda k, zz, i, o: [(m * i, Y(k[0]), zz[0]), (m * o, Y(k[0]), zz[0]), (m * o, Y(k[1]), zz[1]), (m * i, Y(k[1]), zz[1])]
            B = [(x - 2.0, a + .6), (x + 1.3, a + .6), (x + 1.3, b), (x - 2.0, b)]; T = [(x - 1.1, a - .2), (x + 1.9, a - .2), (x + 1.9, b + .9), (x - 1.1, b + .9)]
            P = [Vector((m * p, Y(k), lo)) for p, k in B]; Q = [Vector((m * p, Y(k), ha if i < 2 else hf)) for i, (p, k) in enumerate(T)]
            for i in range(4):
                e = [P[i], P[(i + 1) % 4], Q[(i + 1) % 4], Q[i]]; e = e if m > 0 else [e[1], e[0], e[3], e[2]]; s.quad(*e, 'grey', 'wall')
                g = [e[0].lerp(e[3], .8), e[1].lerp(e[2], .8), e[2] + (e[2] - e[1]) * .02, e[3] + (e[3] - e[0]) * .02]; n = (g[1] - g[0]).cross(g[3] - g[0]).normalized() * .05; s.quad(*[v + n for v in g], 'dark', 'plain')
            t = Q if m > 0 else Q[::-1]; s.quad(*t, 'black', 'grille'); s.mark('funnel', m * (x + .4), Y((a + b) / 2), hf)
    funnels(72.2, 65.4, 7.4, 14.9, 13.4, 3.9); funnels(103.4, 96.6, 4.5, 11.8, 10.6, 3.2); s.house(8.0, Y(73), Y(65), 7.4, 9.6, fit=False); s.house(5.4, Y(103), Y(96.5), 4.4, 8.6, fit=False)
    s.house(12.6, Y(83), Y(60), 4.7, 7.4)
    for m in M:
        with s.at(m * 7.0, Y(67), 5.0): boat(s, 8.4, 'grey')
    # after lattice mast
    s.lattice(3.6, 1.8, 7.4, 19, 0, Y(73.8), 4, .13, 0, d0=3.2, d1=1.8); s.prism([(-1.3, Y(75.2)), (1.3, Y(75.2)), (1.3, Y(72.4)), (-1.3, Y(72.4))], [(-1.1, Y(75)), (1.1, Y(75)), (1.1, Y(72.6)), (-1.1, Y(72.6))], 7.4, 12, 'grey', 'wall'); s.box(3.0, 3.6, .25, 0, Y(74.3), 18.6, 'grey', floor=True); s.box(2.4, 3.0, .25, 0, Y(74.2), 20.8, 'grey', floor=True); s.cyl(.6, .5, (0, Y(74), 18.8), (0, Y(74), 21.8), 'grey', 10); s.bar((0, Y(75.5), 18.8), (0, Y(76.8), 22.6), .1); spar(s, Y(74), 20.9, 3)
    with s.at(0, Y(74), 21.6): bignet(s)
    with s.at(0, Y(80.5), 7.4): torpedo(s, 5)
    # after control block, four gatlings in octagonal tubs
    s.house(9.4, Y(95), Y(84), 4.5, 9.6)
    for m in M:
        for k, a in ((91.8, 180), (84.1, 0)):
            q = [(m * 6.2 + 1.75 * math.cos(t), Y(k) + 1.75 * math.sin(t)) for t in [math.pi * (i + .5) / 4 for i in range(8)]]; p = [(m * 6.2 + 1.4 * math.cos(t), Y(k) + 1.4 * math.sin(t)) for t in [math.pi * (i + .5) / 4 for i in range(8)]]; s.prism(q, q, 4.5, 7.1, 'grey', 'wall', None); s.prism(q, p, 7.1, 9.7, 'grey', 'wall', 'grey')
            with s.at(m * 6.2, Y(k), 9.7, yaw=a): ak630(s)
        with s.at(m * 3.2, Y(88.2), 9.6): vympel(s)
    s.cyl(1.1, 1.0, (0, Y(93.3), 9.6), (0, Y(93.3), 11.6), 'grey', 16); s.cyl(1.0, 1.7, (0, Y(93.3), 11.0), (0, Y(93.3), 11.9), 'grey', 18)
    with s.at(0, Y(93.3), 11.9, yaw=180): owl(s)
    s.prism([(-1.5, Y(89.3)), (1.5, Y(89.3)), (1.5, Y(85.4)), (-1.5, Y(85.4))], [(-1.2, Y(88.8)), (1.2, Y(88.8)), (1.2, Y(86)), (-1.2, Y(86))], 9.6, 14.5, 'grey', 'wall'); s.box(3.4, 5.6, .2, 0, Y(87.4), 14.5, 'grey', floor=True); s.rail([(-1.7, Y(90.1), 14.7), (1.7, Y(90.1), 14.7), (1.7, Y(84.7), 14.7), (-1.7, Y(84.7), 14.7)], True); s.bar((0, Y(85), 13.5), (0, Y(82), 14), .1); antenna(s, (0, Y(82), 14), 10)
    with s.at(0, Y(86.8), 14.7, yaw=180): yatagan(s)
    # Termit launchers firing aft, after Volna and gun
    for m in M:
        with s.at(m * 6.4, Y(106), 4.9, yaw=180):
            s.box(2.4, .5, 2.0, 0, 3.0, 0, 'grey')
            with s.at(0, 0, .3, pitch=11): s.cyl(1.05, 1.05, (0, -3.4, 1.1), (0, 3.4, 1.1), 'grey', 16, row='wall'); s.box(2.2, 6.4, 1.1, 0, 0, 0, 'grey'); s.cyl(1.15, 1.15, (0, 3.0, 1.1), (0, 3.5, 1.1), 'grey', 16); s.mark('launcher', 0, 3.5, 1.1)
        with s.at(m * 6.4, Y(98.8), 4.9, yaw=180):
            s.box(2.4, .5, 2.0, 0, 3.0, 0, 'grey')
            with s.at(0, 0, .3, pitch=14): s.cyl(1.05, 1.05, (0, -3.0, 1.1), (0, 3.0, 1.1), 'grey', 16, row='wall'); s.box(2.2, 5.6, 1.1, 0, 0, 0, 'grey'); s.cyl(1.15, 1.15, (0, 2.6, 1.1), (0, 3.1, 1.1), 'grey', 16)
    o = [(-2.2, Y(118.4)), (2.2, Y(118.4)), (5.6, Y(114.5)), (5.6, Y(110.5)), (4.8, Y(104)), (-4.8, Y(104)), (-5.6, Y(110.5)), (-5.6, Y(114.5))]; s.prism(o, o, 4.3, 7.0, 'grey', 'wall', 'deck'); s.rail([(x * .98, y, 7.0) for x, y in (o[5], o[6], o[7], o[0], o[1], o[2], o[3], o[4])]); s.house(7.6, Y(116.5), Y(105), 7.0, 8.4, cut=2.0, fit=False, slope=.3, back=.5)
    with s.at(0, Y(111.5), 8.4, yaw=180): volna(s)
    with s.at(0, Y(121.5), 4.5, yaw=180): ak726(s)
    # towed sonar house under the landing pad
    s.house(5.4, Y(133.5), Y(125.7), 4.3, 6.9, cut=1.2); o = [(-5.2, Y(143)), (5.2, Y(143)), (5.2, Y(133.3)), (-5.2, Y(133.3))]; s.prism(o, o, 4.3, 6.9, 'grey', 'wall', 'pad'); ring(s, 3.2, Y(138), 6.94, .22); ring(s, .9, Y(138), 6.94, .9); s.prism([(-4.6, Y(145.6)), (4.6, Y(145.6)), (5.2, Y(143)), (-5.2, Y(143))], [(-4.6, Y(145.6)), (4.6, Y(145.6)), (5.2, Y(143)), (-5.2, Y(143))], 4.3, 6.8, 'grey', 'wall', 'deck')
    if s.d == 2:
        for m in M: A, B = Vector((m * 5.2, Y(143), 6.9)), Vector((m * 5.2, Y(133.3), 6.9)); u = Vector((m * 1.1, 0, .35)); s.quad(A, B, B + u, A + u, 'lattice', 'lattice'); s.quad(B, A, A + u, B + u, 'lattice', 'lattice')
    scatter(s, 18, 42, n=8); scatter(s, 76, 124, n=10); clutter(s, [(s.r.uniform(-4, 4), Y(k), 13.2) for k in (55.5, 56, 52)])
    if s.d: [s.text('707', 3.0, s._side, Y(40), 1.5, m) for m in M]
    for m, h in ((52, 11), (70, 9), (100, 7)): s.mark('fire', 0, Y(m), h)
