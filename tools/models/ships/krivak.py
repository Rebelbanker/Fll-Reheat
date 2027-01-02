"""Project 1135M (Krivak II). Lengthwise places and heights read off a small side drawing (SOURCES.md); breadths from the published beam and the Kresta's practice."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-krivak', 123.5, 4.6

def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 7.0), (12, 6.4), (25, 5.9), (40, 5.6), (60, 5.3), (92.5, 5.2), (92.5, 3.0), (123.5, 3.0)],
           half_deck=[(0, .25), (.04, 2.2), (.08, 3.5), (.15, 5.0), (.22, 6.0), (.32, 6.8), (.45, 7.1), (.75, 7.0), (.9, 6.6), (1, 5.9)],
           half_wl=[(0, .02), (.06, 1.2), (.14, 3.1), (.25, 5.0), (.38, 6.3), (.52, 6.7), (.68, 6.6), (.85, 6.0), (1, 4.9)], draught=DRAUGHT, rake=6.6, transom=1.2)
    z = s.zd; forecastle(s, (7, 13, 31, 104), (4.5, 12)); breakwater(s, 15.3, 4.2, 1, sweep=2.5)
    with s.at(0, Y(25), z(25)): metel4(s, 4, 7.6, 4.2, 2.2)
    s.house(7.4, Y(44), Y(31.8), 5.5, 7.0, cut=2, slope=.3, front=.8, fit=False); s.quad((-2.6, Y(32.4), 7), (2.6, Y(32.4), 7), (2.6, Y(31.6), 8.2), (-2.6, Y(31.6), 8.2), 'grey'); s.quad((2.6, Y(32.4), 7), (-2.6, Y(32.4), 7), (-2.6, Y(31.6), 8.2), (2.6, Y(31.6), 8.2), 'grey')
    with s.at(0, Y(35), 7.0): osa(s)
    for m in M:
        with s.at(m * 2.2, Y(39.6), 7.0): rbu6000(s)
    # bridge
    s.house(12.6, Y(63), Y(44.5), 5.3, 8.0, cut=1.6); s.house(10.4, Y(61.5), Y(43.6), 8.0, 10.9, cut=2.4, windows=1.5, wrap=7, front=-.1, slope=.05); t = 10.9; s.house(4.0, Y(49), Y(44.6), t, 11.8, fit=False, cut=.6)
    with s.at(0, Y(46.6), 11.8): popgroup(s)
    s.house(5.0, Y(62), Y(52), t, 13.0, fit=False); s.lattice(1.6, .9, 13, 17, 0, Y(52.6), 3, .07); 
    with s.at(0, Y(52.6), 17): palm(s, 2.4)
    s.prism([(-1.4, Y(50.8)), (1.4, Y(50.8)), (1.4, Y(49)), (-1.4, Y(49))], [(-.8, Y(50.6)), (.8, Y(50.6)), (.8, Y(49.4)), (-.8, Y(49.4))], t, 14.6, 'grey', 'wall')
    with s.at(0, Y(49.9), 14.6): lev(s) if False else strutpair(s) if False else palm(s, 2.8)
    s.lattice(3.6, 1.8, 13, 18, 0, Y(59), 4, .11, lean=.9, d0=3.6, d1=1.8); s.box(3.0, 8, .25, 0, Y(59.3), 18, 'grey', floor=True); s.rail([(-1.5, Y(63.2), 18.2), (1.5, Y(63.2), 18.2), (1.5, Y(55.4), 18.2), (-1.5, Y(55.4), 18.2)], True); drum(s, .5, .4, 1.5, y=Y(60.4), z=18.2)
    with s.at(0, Y(60.4), 19.6): headnet(s)
    spar(s, Y(59.5), 17.8, 4.6, 1.4); spar(s, Y(59.5), 15, 3.4)
    s.lattice(2.0, .5, 10.9, 25.5, 0, Y(63.6), 7, .09, lean=2.0)
    for m in M:
        s.ball(.5, m * 1.6, Y(55.5), 15.2, 'radome'); 
        with s.at(m * 3.6, Y(56), t): ecm(s, m)
        with s.at(m * 6.1, Y(57), z(57)): boat(s, 6.5)
        with s.at(m * 5.3, Y(67.3), 5.25): torpedo(s, 4)
        with s.at(m * 5.9, Y(77.5), 5.25): boat(s, 7.5)
        cable(s, (m * .3, Y(65.2), 22), (m * 2.4, Y(82), 11)); antenna(s, (m * 4.5, Y(62), t), 7)
    # after radar tower, funnel, after Osa, two 100 mm
    s.house(8.6, Y(91), Y(70), 5.2, 7.5); s.prism([(-1.9, Y(71)), (1.9, Y(71)), (1.9, Y(66.8)), (-1.9, Y(66.8))], [(-1.3, Y(70.6)), (1.3, Y(70.6)), (1.3, Y(67.8)), (-1.3, Y(67.8))], 5.2, 13.6, 'grey', 'wall', 'deck')
    with s.at(0, Y(69), 13.6, yaw=180): lev(s)
    s.house(3.6, Y(76), Y(71.5), 7.5, 10.2, fit=False)
    with s.at(0, Y(73.8), 10.2, yaw=180): popgroup(s)
    s.prism([(-3.4, Y(84)), (3.4, Y(84)), (3.4, Y(77)), (-3.4, Y(77))], [(-3.0, Y(83.2)), (3.0, Y(83.2)), (3.0, Y(77.8)), (-3.0, Y(77.8))], 7.5, 11.2, 'grey', 'wall', 'grey'); s.box(6.1, 5.5, .7, 0, Y(80.5), 11.2, 'dark', roof='black', front=.1, back=.1); s.mark('funnel', 0, Y(80.5), 12.2)
    for m in M: x = m * 3.43; P = [(x, Y(83), 8.1), (x, Y(78), 8.1), (x - m * .1, Y(78.1), 9.3), (x - m * .1, Y(82.9), 9.3)]; s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), 'dark', 'grille')
    with s.at(0, Y(87.8), 7.5): osa(s)
    s.house(9.0, Y(99.6), Y(91), 2.9, 5.7, cut=1.0)
    with s.at(0, Y(95.2), 5.7, yaw=180): ak100(s)
    with s.at(0, Y(103), 3.1, yaw=180): ak100(s)
    s.house(8.6, Y(121.8), Y(107), 2.9, 5.1, cut=.6, slope=.1, back=.6); 
    for m in M:
        for k in (110, 112.5, 115, 117.5): stripe(s, (m * 5.4, Y(112)), (m * 5.0, Y(122)), 3.1, .2, 'steel') if k == 110 else None
        with s.at(m * 5.7, Y(88), 5.2): raft(s, 2)
    s.box(4.0, 2.2, 1.6, 0, Y(121.7), 3.0, 'dark'); scatter(s, 17, 42, n=6); scatter(s, 84, 92, n=3); scatter(s, 100, 120, n=7)
    if s.d: [s.text('621', 3.0, s._side, Y(36), 1.3, m) for m in M]
    for m, h in ((53, 9), (80, 9), (95, 5)): s.mark('fire', 0, Y(m), h)
