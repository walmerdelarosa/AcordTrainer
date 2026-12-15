"""Afinación global de una grabación: estimar cuántos cents se aleja de La 440 y compensarlo.

Muchas grabaciones viejas de vallenato no están en La 440 por la velocidad de la cinta. La app
mide la desviación y remuestrea el audio antes de analizarlo (js/pitch/tuning.js). Este módulo
hace lo mismo en Python, para que evaluar.py y la validación real vean el audio igual que la app.

Réplica exacta de js/pitch/tuning.js: si cambias uno, cambia el otro.

Uso suelto: python ml/afinacion.py cancion.mp4 [otra.wav ...]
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


if __name__ == '__main__':
    from comun import SR, cargar_audio
    for ruta in sys.argv[1:]:
        t = estimar(cargar_audio(ruta), SR)
        nota = '' if corregir_si_hace_falta(t) else ' (no se corrige)'
        print(f'{ruta}: {t["cents"]:+.1f} cents · confianza {t["conf"]:.2f} · {t["picos"]} picos{nota}')
