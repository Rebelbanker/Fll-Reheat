"""Detailed landing gear in the game's own frame (aircraftModel.ts makeGear moves it): python module.
unit() gives one wheeled unit as nodes gear_<name>_leg (hinge at the top of the leg, drawn in its resting lean), gear_<name>_piston and gear_<name>_bogie (both hinged at the axle)."""
from fr_aircraft import *
def wheel(x, y, z, r, w, K, n=30):
    """Tyre with shoulders and grooves, dished hub with spokes' worth of bolts, brake pack."""
    T = turn('tyre', [(0, r * .60), (.01, r * .70), (w * .10, r * .88), (w * .24, r * .975), (w * .34, r * .995), (w * .36, r * .98), (w * .40, r * .98), (w * .42, r), (w * .58, r), (w * .60, r * .98), (w * .64, r * .98), (w * .66, r * .995), (w * .76, r * .975), (w * .90, r * .88), (w - .01, r * .70), (w, r * .60)], (x - w / 2, y, z), (1, 0, 0), n, density=.8, **K)
    o = [T]
    for s in (-1, 1):
        o.append(turn('hub', [(0, r * .61), (.012, r * .58), (-.03, r * .54), (-.055, r * .30), (-.02, r * .26), (-.012, r * .13), (.02, r * .12), (.025, 1e-4)], (x + s * w / 2, y, z), (s, 0, 0), 20, density=.8, **K).flip())
        for k in range(8): a = k * math.pi / 4; o.append(tube('steel', (x + s * (w / 2 - .05), y + math.cos(a) * r * .42, z + math.sin(a) * r * .42), (x + s * (w / 2 - .028), y + math.cos(a) * r * .42, z + math.sin(a) * r * .42), .017, None, 6, density=.5, **K))
    return o
def unit(name, root, axle, r, w, leg_r, axles=1, gap=1., twin=False, brace=None, collar=1.0, lamp=False, door=None):
    """root, axle = (x, y, z) Blender axes at rest. brace = (x, y, z) offsets of the side stay's upper end from the root."""
    R0, A = np.array(root, float), np.array(axle, float); ax = (A - R0) / np.linalg.norm(A - R0); L = np.linalg.norm(A - R0); C = R0 + ax * (L - collar); H = dict(hinge=(tuple(R0), (1, 0, 0)), node=f'gear_{name}_leg', hidden_ok=True); k = leg_r; sg = np.sign(A[0]) or 1
    P = lambda q: R0 + ax * q; e = np.cross(ax, [0, 1, 0]); e /= np.linalg.norm(e); f = np.cross(e, ax); o = []
    t = lambda nm, prof, n=22, kw=H: o.append(turn(nm, prof, tuple(R0), tuple(ax), n, density=.8, **kw))
    t('leg', [(-.06, 1e-4), (-.06, k * .9), (.10, k * .95), (.16, k * 1.18), (.30, k * 1.18), (.36, k), (L - collar - .34, k), (L - collar - .30, k * 1.14), (L - collar - .08, k * 1.14), (L - collar - .05, k * 1.25), (L - collar, k * 1.25), (L - collar, k * .7)])
    o.append(tube('leg', R0 - [0, k * 2.2, 0], R0 + [0, k * 2.2, 0], k * .62, None, 14, density=.7, **H)); o.append(tube('leg', R0 + ax * .24 - e * k * 1.7, R0 + ax * .24 + e * k * 1.7, k * .42, None, 12, density=.7, **H))
    if brace is not None:     # folding stay: two links and a knee, with its jack beside it
        q0, q1 = P(.62 * (L - collar)), R0 + np.array(brace, float); m = (q0 + q1) / 2 + f * .03
        o += [tube('leg', q0, m, k * .36, k * .40, 10, density=.6, **H), tube('leg', m, q1, k * .40, k * .36, 10, density=.6, **H), tube('steel', m - f * .07, m + f * .07, k * .5, None, 10, density=.6, **H), tube('leg', P(.16), (P(.16) + m) / 2 - ax * .02, k * .30, None, 10, density=.6, **H), tube('chrome', (P(.16) + m) / 2 - ax * .02, m, k * .18, None, 8, density=.6, **H)]
    o.append(tube('leg', P(.62 * (L - collar)) - f * k * 1.5, P(.62 * (L - collar)) + f * k * 1.5, k * .34, None, 10, density=.6, **H))
    for s in (-1, 1): a = e * s * k * .72 + f * k * .95; o.append(tube('hose', P(.18) + a, P(L - collar - .06) + a, .013, None, 6, density=.5, **H))
    if lamp:
        for s in (-1, 1): c = P(L - collar - .42) + f * (k + .09) + e * s * .11; o += [turn('leg', [(0, .03), (.03, .075), (.11, .088), (.12, .088), (.12, .08)], tuple(c - [0, .05, 0]), (0, 1, 0), 16, density=.7, **H), turn('lamp', [(0, .082), (.012, 1e-4)], tuple(c + [0, .06, 0]), (0, 1, 0), 16, density=.7, **H), tube('leg', c, P(L - collar - .42), .022, None, 6, density=.5, **H)]
    if door:                  # a plate carried by the leg, outboard of it: (from, to, half width)
        a, b, h = door; c = e * sg * np.sign(e[0]) * (k + .07); Q = [P(a) + c - f * h, P(a) + c + f * h, P(b) + c + f * h * .8, P(b) + c - f * h * .8]; n = np.cross(Q[1] - Q[0], Q[2] - Q[0]); n /= np.linalg.norm(n); V = np.array([q + n * d for d in (.015, -.015) for q in Q]); F = [(0, 1, 2, 3), (7, 6, 5, 4)] + [(i, i + 4, (i + 1) % 4 + 4, (i + 1) % 4) for i in range(4)]
        g = Q[1] - Q[0]; g /= np.linalg.norm(g); hh = np.cross(n, g); o.append(Part('gear-door', V, F, [[((V[i] - Q[0]) @ g + 9 * (j > 0), (V[i] - Q[0]) @ hh) for i in fc] if j < 2 else [(20 + j, 0), (20 + j, .03), (20.5 + j, .03), (20.5 + j, 0)] for j, fc in enumerate(F)], [[(0, 0)] * 4] * 6, density=.8, **H).outward())
        for q in (a + .12, b - .12): o.append(tube('leg', P(q), P(q) + c, .025, None, 6, density=.5, **H))
    K = dict(hinge=(tuple(A), (1, 0, 0)), node=f'gear_{name}_piston', hidden_ok=True); o.append(tube('chrome', A, A - ax * (collar + .45), k * .70, None, 18, density=.7, **K))
    K = dict(hinge=(tuple(A), (1, 0, 0)), node=f'gear_{name}_bogie', hidden_ok=True); ys = [-gap / 2, gap / 2] if axles == 2 else [0]
    if twin:
        d = w / 2 + .055; o.append(tube('leg', A - [d, 0, 0], A + [d, 0, 0], .052, None, 12, density=.7, **K)); o += [q for s in (-1, 1) for q in wheel(A[0] + s * d, A[1], A[2], r, w, K)]; o.append(turn('leg', [(-.02, k * .74), (.0, k * .9), (.16, k * .9), (.2, k * .74)], tuple(A + [0, 0, .12]), (0, 0, -1), 16, density=.7, **K))
    else:                     # wheels in line: the beam runs inboard of them, the piston ends in a saddle over it
        b = -sg * (w / 2 + .11); J = A + [b * .55, 0, 0]
        o += [tube('leg', A + [b, -gap / 2 - .09, 0], A + [b, gap / 2 + .09, 0], .085, .085, 14, density=.7, **K), turn('leg', [(0, 1e-4), (0, .12), (.06, .135), (.24, .135), (.30, .12), (.30, 1e-4)], tuple(A + [b - .15, 0, 0]), (1, 0, 0), 18, density=.7, **K), tube('leg', A + [b, 0, 0], A + [0, 0, .06], .085, k * .78, 12, density=.7, **K), turn('leg', [(0, 1e-4), (0, k * .8), (.22, k * .86), (.24, k * .7)], tuple(A + [0, 0, -.04]), (0, 0, 1), 16, density=.7, **K)]
        for y in ys:
            o += wheel(A[0], A[1] + y, A[2], r, w, K); o += [tube('leg', A + [b, y, 0], A + [w * .3 * sg, y, 0], .055, None, 12, density=.7, **K), turn('steel', [(0, r * .30), (0, r * .52), (.09, r * .52), (.09, r * .30), (0, r * .30)], tuple(A + [-sg * (w / 2 - .02) - (.09 if sg > 0 else 0), y, 0]), (1, 0, 0), 20, density=.6, **K)]
    return o
