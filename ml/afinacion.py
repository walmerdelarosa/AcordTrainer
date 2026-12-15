"""Afinación global de una grabación: estimar cuántos cents se aleja de La 440 y compensarlo.

Muchas grabaciones viejas de vallenato no están en La 440 por la velocidad de la cinta. La app
mide la desviación y remuestrea el audio antes de analizarlo (js/pitch/tuning.js). Este módulo
hace lo mismo en Python, para que evaluar.py y la validación real vean el audio igual que la app.

Réplica exacta de js/pitch/tuning.js: si cambias uno, cambia el otro.

Uso suelto: python ml/afinacion.py cancion.mp4 [otra.wav ...] [--modelo ml/runs/<fecha>/mejor.pt]
"""
import sys

import numpy as np

N = 4096
MAX_FRAMES = 900
F_LO, F_HI = 150, 2000
RANGE_DB = 30
WIN_CENTS, SIGMA = 35, 10
HARM_OFF, HARM_TOL = (3, 5, 6, 7), 0.012
MIN_CORRECT = 3
MIN_CONF = 0.08


def _round(v):
    """Redondeo como Math.round de JavaScript (mitades hacia arriba)."""
    return np.floor(np.asarray(v) + 0.5)


def _wrap(d):
    return d - 100 * _round(np.asarray(d) / 100)


def estimar(x, sr):
    """→ {'cents', 'conf', 'picos'}. cents > 0: el audio suena más agudo que La 440."""
    x = np.asarray(x, dtype=np.float64)
    total = (len(x) - N) // (N // 2) + 1
    if total < 1:
        return {'cents': 0.0, 'conf': 0.0, 'picos': 0}
    nf = min(MAX_FRAMES, total)
    w = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(N) / N)
    k0 = max(2, int(np.ceil(F_LO * N / sr)))
    k1 = min(N // 2 - 2, int(np.floor(F_HI * N / sr)))
    devs, wts = [], []
    for i in range(nf):
        a = (i * (total - 1)) // max(1, nf - 1) * (N // 2)
        X = np.fft.rfft(x[a:a + N] * w)
        lm = 10 * np.log10(X.real ** 2 + X.imag ** 2 + 1e-20)
        mx = lm[k0:k1 + 1].max()
        if not mx > -100:
            continue
        thr = mx - RANGE_DB
        k = np.arange(k0, k1 + 1)
        b = lm[k]
        es = (b > thr) & (b > lm[k - 1]) & (b >= lm[k + 1]) & (b >= lm[k - 2]) & (b >= lm[k + 2])
        k, b = k[es], b[es]
        al, cl = lm[k - 1], lm[k + 1]
        den = al - 2 * b + cl
        delta = np.where(den < 0, 0.5 * (al - cl) / np.where(den < 0, den, 1), 0)
        fr = (k + delta) * sr / N
        for p in range(len(fr)):
            otros = np.delete(fr, p)
            if any(np.any(np.abs(fr[p] / (otros * h) - 1) < HARM_TOL) for h in HARM_OFF):
                continue
            devs.append(float(_wrap(1200 * np.log2(fr[p] / 440))))
            wts.append(float(b[p] - thr))
    if not devs:
        return {'cents': 0.0, 'conf': 0.0, 'picos': 0}
    devs, wts = np.array(devs), np.array(wts)
    hist = np.zeros(100)
    np.add.at(hist, (_round(devs).astype(int) % 100 + 100) % 100, wts)
    o = np.arange(-25, 26)
    ker = np.exp(-o * o / (2 * SIGMA * SIGMA))
    suav = np.array([np.sum(hist[(c + o) % 100] * ker) for c in range(100)])
    center = float(_wrap(int(np.argmax(suav))))
    w_all = wts.sum()
    w_in = 0.0
    for _ in range(4):
        r = _wrap(devs - center)
        m = np.abs(r) <= WIN_CENTS
        w_in = wts[m].sum()
        if not w_in:
            break
        ang = 2 * np.pi * r[m] / 100
        center = float(_wrap(center + 100 * np.arctan2(np.sum(wts[m] * np.sin(ang)), np.sum(wts[m] * np.cos(ang))) / (2 * np.pi)))
    uni = 2 * WIN_CENTS / 100
    conf = max(0.0, min(1.0, (w_in / w_all - uni) / (1 - uni))) if w_all else 0.0
    return {'cents': round(center, 1), 'conf': round(float(conf), 3), 'picos': len(devs)}


def velocidad(cents):
    """Factor de lectura que compensa `cents` (el audio corregido se lee a esta velocidad)."""
    return 2 ** (-cents / 1200)


def corregir_si_hace_falta(t):
    return t['conf'] >= MIN_CONF and abs(t['cents']) >= MIN_CORRECT


def remuestrear(x, speed):
    """Lee x a `speed` con interpolación cúbica de Hermite (igual que resampleSpeed en JS)."""
    if speed == 1:
        return x
    x = np.asarray(x, dtype=np.float32)
    L = len(x)
    n = max(1, int((L - 1) // speed) + 1)
    p = np.arange(n) * speed
    k = np.floor(p).astype(np.int64)
    t = (p - k).astype(np.float32)
    at = lambda i: x[np.clip(i, 0, L - 1)]
    xm, x0, x1, x2 = at(k - 1), at(k), at(k + 1), at(k + 2)
    c1 = 0.5 * (x1 - xm)
    c2 = xm - 2.5 * x0 + 2 * x1 - 0.5 * x2
    c3 = 0.5 * (x2 - xm) + 1.5 * (x0 - x1)
    return (((c3 * t + c2) * t + c1) * t + x0).astype(np.float32)


def a_la_440(x, sr):
    """Audio → (audio corregido, estimación, velocidad). Los tiempos del audio corregido se
    llevan al original multiplicándolos por la velocidad."""
    t = estimar(x, sr)
    s = velocidad(t['cents']) if corregir_si_hace_falta(t) else 1.0
    return (remuestrear(x, s) if s != 1 else x), t, s


# ----- Afinación con la red (igual que js/pitch/neural.js → tuneNeural) -----
# El espectro se equivoca cuando el acordeón de la grabación tiene el trémolo cargado hacia arriba:
# se prueban corrimientos alrededor de su estimación y se elige el que la red reconoce mejor.
TRAMO, PASO, EXTRA = 8, 10, 3


def tramos(x, sr, seg=TRAMO):
    L = round(seg * sr)
    if len(x) <= 4 * L:
        return x
    return np.concatenate([x[int(len(x) * q):int(len(x) * q) + L] for q in (0.25, 0.5, 0.75)])


def buscar(score, cents0, paso=PASO, extra=EXTRA):
    memo = {}

    def at(c):
        k = round(c * 10) / 10
        if k not in memo:
            memo[k] = score(k)
        return memo[k]
    c0 = round(cents0 * 10) / 10
    cs = [c0 + i * paso for i in (-2, -1, 0, 1, 2)]
    for c in cs:
        at(c)
    for _ in range(extra):
        sc = [at(c) for c in cs]
        i = int(np.argmax(sc))
        if i == 0:
            cs = [cs[0] - paso] + cs
        elif i == len(cs) - 1:
            cs = cs + [cs[-1] + paso]
        else:
            break
        at(cs[0] if i == 0 else cs[-1])
    sc = [at(c) for c in cs]
    i = int(np.argmax(sc))
    cents = cs[i]
    if 0 < i < len(cs) - 1:
        a, b, c = sc[i - 1], sc[i], sc[i + 1]
        den = a - 2 * b + c
        if den < 0:
            cents += paso * 0.5 * (a - c) / den
    return {'cents': round(cents, 1), 'score': sc[i], 'score0': at(0)}


def afinar_con_red(x, sr, salidas_de, cents0=0.0):
    """salidas_de(audio) → {'frame': [T, N_MEL], 'lh': [T, 36]} (probabilidades de la red).
    → {'melodia': {'cents', 'score', 'score0'}, 'bajos': {...}}: cada mano por separado, porque la
    caja de los bajos puede estar afinada distinto de la de la melodía."""
    seg = tramos(np.asarray(x, dtype=np.float32), sr)
    cache = {}

    def run(c):
        if c not in cache:
            o = salidas_de(remuestrear(seg, velocidad(c)))
            cache[c] = (float(o['frame'].max(axis=1).mean()), float(o['lh'].max(axis=1).mean()))
        return cache[c]
    return {'melodia': buscar(lambda c: run(c)[0], cents0), 'bajos': buscar(lambda c: run(c)[1], cents0)}


def _usar(h):
    return h['cents'] if abs(h['cents']) >= MIN_CORRECT and h['score'] > h['score0'] else 0.0


def correcciones_con_red(x, sr, salidas_de):
    """Lo que hace la app con el detector neuronal: → (cents melodía, cents bajos, estimación)."""
    t = estimar(x, sr)
    r = afinar_con_red(x, sr, salidas_de, t['cents'] if t['conf'] >= MIN_CONF else 0.0)
    return _usar(r['melodia']), _usar(r['bajos']), dict(t, red=r)


if __name__ == '__main__':
    import argparse
    from comun import SR, cargar_audio, features
    ap = argparse.ArgumentParser(description='Mide la afinación de grabaciones (espectro y, con --modelo, la red).')
    ap.add_argument('audios', nargs='+')
    ap.add_argument('--modelo', help='mejor.pt: afina también con la red, como la app')
    a = ap.parse_args()
    if a.modelo:
        import torch
        from modelo import AcordNet
        ck = torch.load(a.modelo, map_location='cpu', weights_only=False)
        net = AcordNet(ck['ancho'])
        net.load_state_dict(ck['modelo'])
        net.eval()

        def salidas_de(y):
            with torch.no_grad():
                o = net(torch.from_numpy(features(y))[None])
            return {k: torch.sigmoid(o[k][0]).numpy() for k in ('frame', 'lh')}
    else:
        salidas_de = None
    for ruta in a.audios:
        x = cargar_audio(ruta)
        t = estimar(x, SR)
        nota = '' if corregir_si_hace_falta(t) else ' (no se corrige)'
        linea = f'{ruta}: espectro {t["cents"]:+.1f} cents · confianza {t["conf"]:.2f}{nota}'
        if salidas_de:
            r = afinar_con_red(x, SR, salidas_de, t['cents'] if t['conf'] >= MIN_CONF else 0.0)
            for mano, h in r.items():
                linea += f' · red, {mano}: {h["cents"]:+.1f} (puntaje {h["score0"]:.2f} → {h["score"]:.2f})'
        print(linea)
