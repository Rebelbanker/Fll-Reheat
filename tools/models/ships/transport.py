"""NATO convoy ro-ro and container ship after MV Contender Argent: house and bridge forward, containers on the long deck. Sized as in the game; places are estimates (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-nato-transport', 166.0, 8.2

def build(s):
    s.pal = {'grey': 'white', 'deck': 'hullgreen', 'canvas': 'steel'}
    Y = s.bow; M = (1, -1); D = 11.5
    s.hull(deck=[(0, 15.8), (10, 15.0), (40, 14.6), (40, D), (166, D)], half_deck=[(0, .8), (.03, 3.9), (.07, 6.9), (.12, 9.4), (.19, 11.2), (.27, 11.5), (.9, 11.5), (1, 10.8)], half_wl=[(0, .1), (.05, 1.7), (.12, 5.0), (.22, 8.6), (.34, 10.9), (.48, 11.4), (.82, 11.2), (1, 8.0)],
           draught=DRAUGHT, rake=8.5, transom=2.2, paint='hullblue', bottom='hullred', boottop='hullred', boot=1.1, flare=1.8, ports=(1, 1))
    z = s.zd; forecastle(s, (5, 12, 60, 110, 160), (7, 12)); s.cyl(.35, .22, (0, Y(13), 14.9), (0, Y(13), 24), 'grey', 10)
    zz = 14.6
    for w, a, b in ((21.5, 38, 17.5), (20.5, 37, 18.2), (19.5, 36, 19), (19.5, 35.5, 19.8), (19.5, 35, 20.6)): s.house(w, Y(a), Y(b), zz, zz + 2.6, cut=.5, front=.3, slope=.02); zz += 2.6
    s.house(23.0, Y(32), Y(21), zz, zz + 2.9, cut=1.2, windows=1.3, wrap=6, front=-.2, slope=.02); t = zz + 2.9
    s.cyl(.6, .35, (0, Y(29), t), (0, Y(29), t + 7.5), 'grey', 12); spar(s, Y(29), t + 5, 3.4)
    with s.at(0, Y(27.6), t + 2.6): s.box(.6, 2.0, .15, 0, -.6, -.15, 'grey'); navscanner(s, 3.4)
    with s.at(0, Y(23.5), t): navscanner(s, 2.4)
    for m in M:
        antenna(s, (m * 7, Y(31), t), 7); s.ball(.9, m * 5, Y(27), t + 1.3, 'radome'); s.cyl(.25, .25, (m * 5, Y(27), t), (m * 5, Y(27), t + .8), 'grey', 8)
        with s.at(m * 10.3, Y(31), 17.4): boat(s, 8.5, 'orange')
        for j in (-2.8, 2.8): s.bar((m * 9.8, Y(31) + j, 17.2), (m * 9.9, Y(31) + j, 20.8), .17); s.bar((m * 9.9, Y(31) + j, 20.8), (m * 11.2, Y(31) + j, 20.6), .14)
    # containers, hatches between, army lorries aft
    stacks(s, (-10.0, -7.45, -4.9, -2.35, .2, 2.75, 5.3, 7.85), (49, 62.5, 76, 89.5, 103), D + .25, 2); stacks(s, (-10.0, -7.45, 7.6, 10.1), (116.5, 130), D + .25, 1)
    for k in (112, 119.5, 127, 134.5):
        for x in (-4, -1, 2, 5):
            with s.at(x, Y(k), D + .05): truck(s)
    for k in (55.8, 69.3, 82.8, 96.3, 109.8): s.box(22.0, .45, 2.4, 0, Y(k), D, 'steel')
    # twin uptakes aft, ramp house and stern ramp
    for m in M:
        s.house(4.0, Y(154), Y(141), D, D + 5.4, x=m * 9.2, slope=.1, fit=False); X = m * 9.2; s.box(3.0, 5.0, 4.4, X, Y(147.5), D + 5.4, 'hullblue', slope=.1, front=.4); s.box(2.9, 4.2, 1.1, X, Y(147.7), D + 9.8, 'black', slope=.1); s.mark('funnel', X, Y(147.7), D + 11.3); s.box(3.1, 4.8, .8, X, Y(147.5), D + 7.6, 'grey')
        s.box(1.1, 1.2, 8.0, m * 5.6, Y(162.2), D, 'grey'); ropes(s, (m * 5.6, Y(162.2), D + 8), (m * 4.6, Y(166.3), D + 4))
    s.box(12.3, 1.2, 1.0, 0, Y(162.2), D + 8, 'grey')
    with s.at(0, Y(165.3), D - 6.5, pitch=5): s.box(10.0, .7, 12.0, 0, 0, 0, 'steel', 'wall'); [s.box(.35, .5, 11.6, x, -.45, .2, 'steel') for x in (-4.4, -2.2, 0, 2.2, 4.4)] if s.d else None
    with s.at(0, Y(150), D): deckcrane(s, 6, 12, 'cream', 4)
    scatter(s, 138, 163, n=10)
    if s.d:
        for m in M: s.text('CONTENDER ARGENT', 1.5, s._side, Y(18), 11.6, m)
    for k, h in ((28, 28), (90, 13), (148, 17)): s.mark('fire', 0, Y(k), h)
