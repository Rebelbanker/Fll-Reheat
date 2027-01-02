"""Small general cargo coaster, 82 m, house aft. A typical ship, not one drawing (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'civ-coaster', 82.0, 4.9

def build(s):
    s.pal = {'grey': 'white', 'deck': 'hullred', 'canvas': 'green'}
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 7.6), (5, 6.8), (11, 6.3), (11, 3.9), (30, 3.5), (58, 3.5), (58, 5.9), (82, 6.2)], half_deck=[(0, .4), (.04, 2.1), (.09, 4.0), (.15, 5.5), (.23, 6.4), (.9, 6.4), (1, 5.4)], half_wl=[(0, .05), (.06, 1.5), (.13, 3.6), (.22, 5.6), (.33, 6.3), (.8, 6.2), (.92, 4.4), (1, 2.0)],
           draught=DRAUGHT, rake=4.2, transom=2.4, paint='hullgreen', bottom='hullred', boottop='hullred', boot=.8, flare=1.5, ports=(.74, .95))
    z = s.zd; forecastle(s, (3, 8, 55, 79), (4, 8))
    for a, b in ((14, 32.5), (36.5, 55)): hatch(s, 9.0, a, b, 3.45, 1.7, 'cream')
    bulwark(s, 11.05, 57.95, 1.1, 'hullgreen')
    for k in (12.3, 34.5, 56.6):                                                                          # derrick posts
        s.cyl(.42, .3, (0, Y(k), 3.5), (0, Y(k), 14.5), 'cream', 12); s.box(4.4, .35, .35, 0, Y(k), 12.8, 'cream')
    for m in M:
        for k, d in ((34.5, -1), (34.5, 1)):
            A, B = (m * .9, Y(k) + d * .5, 5.4), (m * 2.6, Y(k) + d * 15.5, 7.4); s.cyl(.2, .13, A, B, 'cream', 8); ropes(s, B, (m * 2.1, Y(k), 12.8), .03)
        with s.at(m * 5.4, Y(70), 8.6): boat(s, 6.5, 'orange')
        for j in (-2.1, 2.1): s.bar((m * 4.9, Y(70) + j, 8.4), (m * 5.0, Y(70) + j, 11.2), .13); s.bar((m * 5.0, Y(70) + j, 11.2), (m * 6.0, Y(70) + j, 11.0), .11)
    s.house(11.8, Y(78), Y(59), 5.9, 8.4, cut=.6, slope=.03); s.house(9.6, Y(75), Y(59.6), 8.4, 10.9, cut=.6, slope=.05); s.house(10.6, Y(67), Y(60), 10.9, 13.5, cut=1.0, windows=1.2, wrap=5, front=-.12, slope=.03); t = 13.5
    s.cyl(.3, .18, (0, Y(65), t), (0, Y(65), t + 5), 'cream', 10); spar(s, Y(65), t + 3.6, 2, .6)
    with s.at(0, Y(64.3), t + 1.7): navscanner(s, 2.4)
    s.box(3.0, 4.2, 3.6, 0, Y(72), 10.9, 'hullred', slope=.2, front=.6); s.box(2.7, 3.3, .8, 0, Y(72.2), 14.5, 'black'); s.box(3.0, 3.9, .7, 0, Y(72.05), 12.8, 'white'); s.mark('funnel', 0, Y(72.2), 15.6)
    for m in M: s.cyl(.4, .4, (m * 3.4, Y(76.6), 8.4), (m * 3.4, Y(76.6), 10.2), 'cream', 10); s.ball(.5, m * 3.4, Y(76.5), 10.3, 'cream', 1, -90, 10); antenna(s, (m * 4, Y(66), t), 5, .05)
    scatter(s, 76, 81, n=4); s.cyl(.05, .03, (0, Y(81), 6.2), (0, Y(81.9), 9), 'grey', 5)
    for k, h in ((70, 11), (25, 5)): s.mark('fire', 0, Y(k), h)
