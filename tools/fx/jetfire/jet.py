"""jet.py OUT FRAMES EVERY WARM NX key=val.. : fire behind a broken part in fast air, seen from the aircraft (the air goes by at `U`).
Uses the solver of bake_explosions.py. Writes frames of (smoke, heat, flame) for bakej.py."""
import sys, json, time, numpy as np; from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bake_explosions import Air, lumps
from scipy.ndimage import gaussian_filter
out = Path(sys.argv[1]); out.mkdir(exist_ok=True); F, EV, WARM, NX = map(int, sys.argv[2:6]); K = dict(U=20., curl=.5, life=.5, hr=9., cool=1.1, soot=5., gust=.25, R=.42, seed=3, lift=0.)
for a in sys.argv[6:]: k, v = a.split('='); K[k] = float(v)
L = 16.; h = L / NX; n = (NX, round(4.5 / h) // 2 * 2, round(4.5 / h) // 2 * 2); rng = np.random.default_rng(int(K['seed'])); air = Air(n, h, False); U = K['U']; air.u[:] = U
X, Y, Z = np.meshgrid(*[(np.arange(m) + .5) * h - o for m, o in zip(n, (1.1, n[1] * h / 2, n[2] * h / 2))], indexing='ij')
lump = np.clip(lumps(rng, n, .3 / h), -2, 2)
r = np.sqrt((X / 1.5) ** 2 + Y ** 2 + Z ** 2) / K['R'] + .16 * lump
solid = np.clip((1 - r) * 4, 0, 1).astype(np.float32); near = np.clip((1.45 - r) * 3, 0, 1) * np.clip(X * 1.2 + .7, 0, 1) * np.clip(.62 + .55 * lump, .1, 1); near = near.astype(np.float32)
smoke = np.zeros(n, np.float32); heat = smoke.copy(); life = smoke.copy(); dt = 1.3 * h / U; t0 = time.time(); fr = 0
R2 = np.sqrt(Y**2 + Z**2); spon = (.7 + 60 * np.clip((R2 - 1.5) / .6, 0, 1) + 40 * np.clip((X - 11.5) / 3, 0, 1)).astype(np.float32); spon = 1 - np.exp(-spon * dt)
noise = [lumps(rng, (128, n[1], n[2]), .35 / h) for _ in range(3)]
for s in range(10**6):
    t = s * dt; q = (s * 1.3) % 128; i = int(q); g = [m[i] * (1 - q + i) + m[(i + 1) % 128] * (q - i) for m in noise]
    air.u[:3] = U * (1 + K['gust'] * .5 * g[0]); air.v[:2, 1:] = U * K['gust'] * .5 * g[1]; air.w[:2, :, 1:] = U * K['gust'] * .5 * g[2]
    a, b, c = air.middle(); k = solid / dt * .8
    fx, fy, fz = air.curls(K['curl'] * U); q_ = (1 - solid) * spon / dt; air.push(fx - k * a + q_ * (U - a), fy - k * b - q_ * b, fz - k * c - q_ * c, dt)
    for f in (air.u, air.v, air.w): np.clip(f, -1.2 * U, 2 * U, out=f)
    air.settle(np.clip(heat - 1, 0, 4) * .5 * life)
    smoke, heat, life = air.take(smoke, dt), air.take(heat, dt), air.take(life, dt); air.move(dt)
    w = near * (.75 + .25 * np.sin(t * 23) * np.sin(t * 9.7))
    life = np.maximum(life - dt / K['life'], w); burn = np.clip(life * 4, 0, 1)
    heat = np.clip(heat + dt * (burn * K['hr'] * 2.5 - K['cool'] * heat * (1 + .35 * heat)), 0, 9); smoke = np.clip(smoke * (1 - .35 * dt) + dt * K['soot'] * (np.clip(life, 0, .5) + .5 * (heat > .4) * (life <= 0)), 0, 3)
    if s >= WARM and (s - WARM) % EV == 0:
        np.stack([smoke, heat, life], -1).transpose(2, 1, 0, 3).astype(np.float32).tofile(out / f'{fr:03d}.f32'); fr += 1
        if fr % 10 == 1: print(fr, f'{time.time() - t0:.0f}s', [round(float(v.max()), 2) for v in (smoke, heat, life, air.u)], flush=True)
        if fr == F: break
(out / 'info.json').write_text(json.dumps(dict(n=[n[0], n[2], n[1]], voxel=h, lo=[0, 0, 0], frames=F, dt=dt * EV, U=U)))
