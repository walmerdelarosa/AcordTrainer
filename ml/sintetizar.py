"""Generador de mezclas sintéticas con etiquetas exactas, para entrenar el modelo.

Cada ejemplo arma unos segundos de "vallenato" con TUS muestras reales:
  - melodía de la mano derecha que respeta el fuelle (todas las notas de una frase van en la
    misma dirección), con terceras y sextas de vez en cuando;
  - mano izquierda (bajo en el tiempo, acorde a contratiempo) en la MISMA dirección del fuelle;
  - caja y guacharaca (sintetizadas, o pistas reales de percusión si las hay);
  - voz cantada real (pistas separadas con Demucs de tus videos, ver separar_voces.py);
  - sala, ecualización, ruido y recorte de agudos, para parecerse a un video de celular.
Todo transpuesto a una afinación al azar, así el modelo sirve para todas.

Las etiquetas son por cuadro (11,6 ms): notas de la melodía (sonando y ataques) y mano izquierda
(bajo, acorde mayor, acorde menor × 12 clases de nota, y ataques).

Para escuchar ejemplos: python ml/sintetizar.py --paquete RUTA --voces ml/datos/voces --salida ml/datos/ejemplos -n 5
"""
import argparse
import csv
import glob
import os

import numpy as np
import soundfile as sf
from scipy.signal import butter, fftconvolve, sosfilt

from comun import SR, HOP, MEL_LO, N_MEL, TUNING_OFFSETS, n_frames
from muestras import Paquete, render


def _stems(folder):
    if not folder or not os.path.isdir(folder):
        return []
    out = []
    for f in sorted(glob.glob(os.path.join(folder, '**', '*.wav'), recursive=True)):
        try:
            info = sf.info(f)
            if info.duration > 3:
                out.append((f, info.frames, info.samplerate))
        except Exception:
            pass
    return out


def _excerpt(stems, n, rng):
    f, frames, sr = stems[rng.integers(len(stems))]
    need = int(n * sr / SR) + 1
    a = int(rng.integers(0, max(1, frames - need)))
    x, sr = sf.read(f, start=a, stop=a + need, dtype='float32', always_2d=True)
    x = x[:, 0]
    if sr != SR:
        x = np.interp(np.arange(n) * sr / SR, np.arange(len(x)), x).astype(np.float32)
    x = x[:n]
    return np.pad(x, (0, n - len(x)))


def _rms(x):
    return float(np.sqrt(np.mean(x ** 2)) + 1e-9)


class Generador:
    def __init__(self, paquete, voces=None, percusion=None, seg=6.0, seed=0):
        self.p = paquete if isinstance(paquete, Paquete) else Paquete(paquete)
        self.voces = _stems(voces)
        self.perc = _stems(percusion)
        self.seg = seg
        self.rng = np.random.default_rng(seed)
        self.n = int(seg * SR)
        self.T = n_frames(self.n)
        mel = self.p.mel
        self.mel_dir = {d: [i for i in mel if i['dir'] == d] or mel for d in ('push', 'pull')}
        pairs = {}
        for b in self.p.bass:
            _, col, row = b['btnId'].split('-')
            c = self.p.by_id.get(f"bajo-{col}-{int(row) + 1}-{b['dir']}")  # el acorde va debajo de su bajo
            pairs.setdefault(b['dir'], []).append((b, c))
        self.bass_dir = pairs

    # ---------- etiquetas ----------
    def _frames(self, t0, t1):
        return int(round(t0 * SR / HOP)), int(round(t1 * SR / HOP))

    def ejemplo(self):
        rng, n, T = self.rng, self.n, self.T
        semis = int(rng.choice(TUNING_OFFSETS))
        bpm = float(rng.uniform(75, 180))
        meter = '6/8' if rng.random() < 0.3 else '2/4'
        beat = 60 / bpm
        sub = beat / (3 if meter == '6/8' else 2)

        acc = np.zeros(n + SR, dtype=np.float32)
        lh = np.zeros(n + SR, dtype=np.float32)
        y_frame = np.zeros((T, N_MEL), np.float32)
        y_onset = np.zeros((T, N_MEL), np.float32)
        y_lh = np.zeros((T, 3, 12), np.float32)
        y_lho = np.zeros(T, np.float32)
        notes, lhev = [], []

        # Fuelle: cambia cada 1–4 pulsos
        t, dirs = -rng.uniform(0, 2 * beat), []
        while t < self.seg + 1:
            dirs.append((t, 'push' if rng.random() < 0.5 else 'pull'))
            t += beat * int(rng.integers(1, 5))
        dir_at = lambda tt: [d for (s, d) in dirs if s <= tt][-1]

        # ---------- mano derecha ----------
        if rng.random() < 0.95:
            t = rng.uniform(-beat, beat)
            prev = None
            legato = rng.uniform(0.6, 1.0)
            while t < self.seg:
                d = dir_at(max(t, 0))
                cands = self.mel_dir[d]
                if prev is not None and rng.random() < 0.8:
                    near = [c for c in cands if 0 < abs(c['sound'] - prev) <= 7] or cands
                    it = near[rng.integers(len(near))]
                else:
                    it = cands[rng.integers(len(cands))]
                dur = sub * float(rng.choice([1, 1, 2, 2, 2, 3, 4, 6], p=[.18, .18, .2, .14, .1, .08, .08, .04]))
                if rng.random() < 0.08:  # silencio
                    t += dur
                    continue
                play = dur * (legato if rng.random() < 0.8 else rng.uniform(0.3, 0.6))
                voices = [it]
                if rng.random() < 0.18:  # terceras / sextas en el mismo fuelle
                    for iv in rng.permutation([3, 4, 8, 9]):
                        two = [c for c in cands if it['sound'] - c['sound'] == iv]
                        if two:
                            voices.append(two[rng.integers(len(two))])
                            break
                g = 10 ** (rng.uniform(-4, 3) / 20)
                for v in voices:
                    if t + play <= 0:
                        continue
                    y = render(v, semis, play, rng) * g
                    a = int(t * SR)
                    s0 = max(0, -a)
                    seg = y[s0:max(s0, min(len(y), len(acc) - a))]
                    acc[max(0, a):max(0, a) + len(seg)] += seg
                    m = v['sound'] + semis
                    if MEL_LO <= m < MEL_LO + N_MEL:
                        f0, f1 = self._frames(max(t, 0), t + play)
                        y_frame[max(0, f0):min(T, f1 + 1), m - MEL_LO] = 1
                        if 0 <= t and f0 < T:
                            y_onset[f0, m - MEL_LO] = 1
                        notes.append((t, t + play, m))
                prev = it['sound']
                t += dur

        # ---------- mano izquierda ----------
        if self.p.bass and rng.random() < 0.85:
            t = rng.uniform(-beat, 0)
            step = beat if meter == '2/4' else beat / 2
            k = 0
            pair = None
            while t < self.seg:
                if pair is None or rng.random() < 0.25:
                    d = dir_at(max(t, 0))
                    ps = self.bass_dir.get(d) or sum(self.bass_dir.values(), [])
                    pair = ps[rng.integers(len(ps))]
                b, c = pair
                is_bass = k % 2 == 0 or c is None
                it = b if is_bass else c
                if rng.random() < 0.9:
                    dur = step * rng.uniform(0.3, 0.8)
                    y = render(it, semis, dur, rng) * 10 ** (rng.uniform(-6, 0) / 20)
                    a = int(t * SR)
                    s0 = max(0, -a)
                    seg = y[s0:max(s0, min(len(y), len(lh) - a))]
                    lh[max(0, a):max(0, a) + len(seg)] += seg
                    pc = (it['sound_pc'] + semis) % 12
                    ch = 0 if is_bass else (2 if it.get('quality') == 'menor' else 1)
                    f0, f1 = self._frames(max(t, 0), t + dur)
                    y_lh[max(0, f0):min(T, f1 + 1), ch, pc] = 1
                    if 0 <= t and f0 < T:
                        y_lho[f0] = 1
                        lhev.append({'start': t, 'kind': 'bajo' if is_bass else 'acorde', 'pc': int(pc)})
                k += 1
                t += step

        acc, lh = acc[:n], lh[:n]
        mix = acc + lh * 10 ** (rng.uniform(-8, 2) / 20) * _rms(acc) / _rms(lh) if lh.any() and acc.any() else acc + lh
        ref = _rms(mix) if mix.any() else 0.05

        # ---------- percusión ----------
        if rng.random() < 0.8:
            if self.perc and rng.random() < 0.6:
                perc = _excerpt(self.perc, n, rng)
            else:
                perc = self._percusion(beat, sub, rng)
            mix += perc / _rms(perc) * ref * 10 ** (rng.uniform(-14, -2) / 20)

        # ---------- voz ----------
        if self.voces and rng.random() < 0.8:
            v = _excerpt(self.voces, n, rng)
            if v.any():
                mix += v / _rms(v) * ref * 10 ** (rng.uniform(-8, 6) / 20)

        mix = self._sala(mix, rng)
        # Etiquetas suaves de ataque en el cuadro vecino (tolerancia de ±12 ms)
        y_onset = np.maximum(y_onset, 0.5 * np.roll(y_onset, 1, axis=0))
        y_lho = np.maximum(y_lho, 0.5 * np.roll(y_lho, 1))
        labels = {'frame': y_frame, 'onset': y_onset, 'lh': y_lh.reshape(T, 36), 'lh_onset': y_lho}
        notes = [(a, b, m) for (a, b, m) in notes if a >= 0]
        return mix.astype(np.float32), labels, {'notas': sorted(notes), 'bajos': lhev}

    def _percusion(self, beat, sub, rng):
        n = self.n
        x = np.zeros(n + SR, np.float32)
        noise = rng.standard_normal(SR).astype(np.float32)
        sos_g = butter(2, [rng.uniform(3500, 5000), rng.uniform(6500, 9000)], btype='band', fs=SR, output='sos')
        guach = sosfilt(sos_g, noise).astype(np.float32)
        t = rng.uniform(0, beat)
        k = 0
        while t < self.seg:
            a = int(t * SR)
            L = int(rng.uniform(0.04, 0.12) * SR)
            env = np.exp(-np.arange(L) / (L / 4)).astype(np.float32)
            x[a:a + L] += guach[:L] * env * (1.0 if k % 2 == 0 else 0.6)
            if k % 4 == 0 and rng.random() < 0.9:  # caja
                Lc = int(0.2 * SR)
                tt = np.arange(Lc) / SR
                f = rng.uniform(140, 230) * np.exp(-tt * 6)
                x[a:a + Lc] += 1.5 * np.sin(2 * np.pi * np.cumsum(f) / SR).astype(np.float32) * np.exp(-tt * 18).astype(np.float32)
            k += 1
            t += sub
        return x[:n]

    def _sala(self, x, rng):
        n = len(x)
        if rng.random() < 0.6:  # reverberación
            rt = rng.uniform(0.15, 1.0)
            L = int(rt * SR)
            ir = (self.rng.standard_normal(L) * np.exp(-6.9 * np.arange(L) / L)).astype(np.float32)
            ir[0] = 0
            wet = fftconvolve(x, ir)[:n]
            x = x + wet / _rms(wet) * _rms(x) * rng.uniform(0.05, 0.4)
        if rng.random() < 0.7:  # ecualización y micrófono de celular
            lo = rng.uniform(40, 250)
            hi = rng.uniform(4500, 10500)
            x = sosfilt(butter(2, [lo, hi], btype='band', fs=SR, output='sos'), x)
        if rng.random() < 0.7:  # ruido
            snr = rng.uniform(8, 40)
            x = x + self.rng.standard_normal(n).astype(np.float32) * _rms(x) * 10 ** (-snr / 20)
        if rng.random() < 0.2:  # saturación
            k = rng.uniform(1.5, 4)
            x = np.tanh(x / (np.abs(x).max() + 1e-9) * k) / np.tanh(k)
        x = x * 10 ** (rng.uniform(-20, 0) / 20) / (np.abs(x).max() + 1e-9)
        return x.astype(np.float32)


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description='Genera mezclas de ejemplo para escucharlas.')
    ap.add_argument('--paquete', required=True)
    ap.add_argument('--voces')
    ap.add_argument('--percusion')
    ap.add_argument('--salida', default='ml/datos/ejemplos')
    ap.add_argument('-n', type=int, default=5)
    a = ap.parse_args()
    g = Generador(a.paquete, a.voces, a.percusion, seed=123)
    os.makedirs(a.salida, exist_ok=True)
    for i in range(a.n):
        x, y, ref = g.ejemplo()
        notes = ref['notas']
        sf.write(f'{a.salida}/ejemplo-{i + 1}.wav', x, SR)
        with open(f'{a.salida}/ejemplo-{i + 1}.csv', 'w', newline='') as f:
            w = csv.writer(f)
            w.writerow(['inicio_s', 'fin_s', 'midi'])
            for t0, t1, m in sorted(notes):
                w.writerow([f'{max(t0, 0):.3f}', f'{t1:.3f}', m])
    print(f'{a.n} ejemplos en {a.salida} ({g.p.resumen()}, {len(g.voces)} pistas de voz, {len(g.perc)} de percusión)')
