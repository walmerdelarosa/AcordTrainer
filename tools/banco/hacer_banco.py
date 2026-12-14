"""Banco de prueba para la extracción de canciones, hecho con las muestras reales del acordeón.

Cada canción tiene estructura repetida (A B A B, como un vallenato que repite frases), mano
izquierda, caja y guacharaca, y una voz sintética (vibrato, deslizamientos, sílabas) que canta
encima en algunas partes y tapa al acordeón. Se guarda el audio (WAV) y la verdad (CSV con las
notas del acordeón y de la voz), para medir con tools/eval-canciones.mjs.

Uso: python tools/banco/hacer_banco.py [carpeta_salida] [-n 12]
La voz es sintética: sirve para comparar versiones del algoritmo, no reemplaza canciones reales.
"""
import argparse
import csv
import os
import sys

import numpy as np
import soundfile as sf
from scipy.signal import butter, lfilter, sosfilt

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'ml'))
from comun import SR  # noqa: E402
from muestras import Paquete, render  # noqa: E402

PACK = os.path.join(os.path.dirname(__file__), '..', '..', 'samples', 'cinco-letras')


def frase(p, rng, n, d0):
    """Frase de n notas que respeta el fuelle: cambia de dirección pocas veces."""
    notas, d, prev = [], d0, None
    for _ in range(n):
        if rng.random() < 0.18:
            d = 'pull' if d == 'push' else 'push'
        cands = [i for i in p.mel if i['dir'] == d]
        if prev is not None:
            near = [c for c in cands if 0 < abs(c['sound'] - prev) <= 5]
            cands = near or cands
        it = cands[rng.integers(len(cands))]
        dur = float(rng.choice([1, 1, 1, 2, 2, 3, 4], p=[.25, .2, .15, .15, .1, .08, .07]))
        notas.append((it, dur))
        prev = it['sound']
    return notas


def voz(t0, notas_voz, sub, rng, n_total):
    """Voz cantada sintética: vocal con formantes, vibrato ~5.5 Hz, deslizamiento entre notas."""
    out = np.zeros(n_total, np.float32)
    truth = []
    t = t0
    f_prev = None
    for midi, d in notas_voz:
        dur = d * sub
        n = int(dur * SR)
        a = int(t * SR)
        if a + n >= n_total:
            break
        f = 440 * 2 ** ((midi - 69) / 12)
        tt = np.arange(n) / SR
        glide = (f_prev or f) + (f - (f_prev or f)) * np.minimum(1, tt / 0.08)  # portamento
        vib = 1 + (2 ** (rng.uniform(25, 60) / 1200) - 1) * np.sin(2 * np.pi * rng.uniform(5, 6.5) * tt) * np.minimum(1, tt / 0.25)
        ph = 2 * np.pi * np.cumsum(glide * vib) / SR
        src = sum(np.sin(h * ph) / h ** 1.2 for h in range(1, 25) if f * h < SR / 2 - 500)
        env = np.minimum(1, np.minimum(tt / 0.04, (dur - tt) / 0.06)).clip(0)
        y = src * env
        # formantes de una vocal al azar (a, e, o)
        vowel = [(800, 1200, 2500), (500, 1800, 2500), (450, 850, 2500)][rng.integers(3)]
        yy = np.zeros_like(y)
        for fc in vowel:
            sos = butter(2, [fc * 0.85, min(fc * 1.15, SR / 2 - 100)], 'band', fs=SR, output='sos')
            yy += sosfilt(sos, y)
        out[a:a + n] += yy.astype(np.float32)
        truth.append((t, t + dur, midi))
        f_prev = f
        t += dur + (sub * rng.choice([0, 0, 0.5, 1]))
    return out, truth


def percusion(n_total, beat, sub, rng):
    x = np.zeros(n_total + SR, np.float32)
    noise = rng.standard_normal(SR).astype(np.float32)
    g = sosfilt(butter(2, [4000, 8000], 'band', fs=SR, output='sos'), noise).astype(np.float32)
    t, k = 0.0, 0
    while t < n_total / SR:
        a = int(t * SR)
        L = int(0.07 * SR)
        x[a:a + L] += g[:L] * np.exp(-np.arange(L) / (L / 4)) * (1 if k % 2 == 0 else 0.6)
        if k % 4 == 0:
            Lc = int(0.18 * SR)
            tt = np.arange(Lc) / SR
            x[a:a + Lc] += 1.4 * np.sin(2 * np.pi * np.cumsum(180 * np.exp(-tt * 6)) / SR) * np.exp(-tt * 18)
        k += 1
        t += sub
    return x[:n_total]


def cancion(p, rng):
    bpm = rng.uniform(95, 140)
    beat = 60 / bpm
    sub = beat / 2
    A = frase(p, rng, int(rng.integers(8, 12)), 'push')
    B = frase(p, rng, int(rng.integers(8, 12)), 'pull')
    secciones = [('A', A), ('B', B), ('A', A), ('B', B)]
    total_sub = sum(sum(d for _, d in s) + 2 for _, s in secciones)
    n_total = int((total_sub * sub + 1.5) * SR)
    acc = np.zeros(n_total + SR, np.float32)
    truth = []
    t = 0.5
    starts = []
    for name, s in secciones:
        starts.append((name, t))
        for it, d in s:
            dur = d * sub
            play = dur * rng.uniform(0.75, 0.95)
            y = render(it, 0, play, rng) * 10 ** (rng.uniform(-3, 1) / 20)
            a = int(t * SR)
            acc[a:a + len(y)] += y[:max(0, len(acc) - a)]
            truth.append((t, t + play, it['sound']))
            t += dur
        t += 2 * sub
    acc = acc[:n_total]
    rms = lambda v: float(np.sqrt(np.mean(v ** 2)) + 1e-9)
    # mano izquierda: bajo y acorde alternados; cada sección tiene su progresión y se repite con ella
    pairs = [(b, p.by_id.get(f"bajo-{b['btnId'].split('-')[1]}-{int(b['btnId'].split('-')[2]) + 1}-{b['dir']}")) for b in p.bass if b['dir'] == 'push']
    prog = {'A': [pairs[rng.integers(len(pairs))] for _ in range(4)], 'B': [pairs[rng.integers(len(pairs))] for _ in range(4)]}
    lh = np.zeros(n_total + SR, np.float32)
    for (name, ts), (_, s_) in zip(starts, secciones):
        largo = (sum(d for _, d in s_) + 2) * sub
        tb, k = ts, 0
        while tb < ts + largo - 0.05:
            pair = prog[name][min(3, int((tb - ts) / largo * 4))]
            it = pair[0] if k % 2 == 0 or pair[1] is None else pair[1]
            y = render(it, 0, beat * 0.4, rng)
            a_ = int(tb * SR)
            lh[a_:a_ + len(y)] += y[:max(0, len(lh) - a_)]
            tb += beat
            k += 1
    mix = acc + lh[:n_total] / rms(lh) * rms(acc) * 0.5
    mix += percusion(n_total, beat, sub, rng) * rms(acc) / 0.05 * 0.12
    # voz: canta sobre la segunda A y la primera B (tapa al acordeón ahí)
    vs = []
    for (name, ts), idx in zip(starts, range(4)):
        if idx in (1, 2):
            notas_v = [(int(rng.integers(57, 70)), float(rng.choice([2, 3, 4]))) for _ in range(10)]
            v, tv = voz(ts, notas_v, sub, rng, n_total)
            mix += v / rms(v[v != 0] if (v != 0).any() else v) * rms(acc) * 10 ** (rng.uniform(0, 5) / 20) * 0.9
            vs += tv
    mix += rng.standard_normal(n_total).astype(np.float32) * rms(mix) * 0.01
    mix = lfilter(*butter(2, 60, 'high', fs=SR), mix)
    mix = (mix / np.abs(mix).max() * 0.9).astype(np.float32)
    return mix, truth, vs, bpm


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('salida', nargs='?', default='/tmp/banco')
    ap.add_argument('-n', type=int, default=12)
    ap.add_argument('--semilla', type=int, default=7)
    a = ap.parse_args()
    p = Paquete(PACK)
    rng = np.random.default_rng(a.semilla)
    os.makedirs(a.salida, exist_ok=True)
    for i in range(a.n):
        mix, truth, vs, bpm = cancion(p, rng)
        name = f'cancion-{i + 1:02d}'
        sf.write(os.path.join(a.salida, name + '.wav'), mix, SR, subtype='PCM_16')
        with open(os.path.join(a.salida, name + '.csv'), 'w', newline='') as f:
            w = csv.writer(f)
            w.writerow(['fuente', 'inicio_s', 'fin_s', 'midi'])
            for t0, t1, m in truth:
                w.writerow(['acordeon', f'{t0:.3f}', f'{t1:.3f}', m])
            for t0, t1, m in vs:
                w.writerow(['voz', f'{t0:.3f}', f'{t1:.3f}', m])
        print(f'{name}: {len(truth)} notas de acordeón, {len(vs)} de voz, {bpm:.0f} ppm, {len(mix) / SR:.1f} s')


if __name__ == '__main__':
    main()
