"""Generador de mezclas sintéticas con etiquetas exactas, para entrenar el modelo.

Cada ejemplo arma unos segundos de "vallenato" con TUS muestras reales:
  - melodía de la mano derecha que respeta el fuelle (todas las notas de una frase van en la
    misma dirección), con terceras y sextas de vez en cuando;
  - mano izquierda (bajo en el tiempo, acorde a contratiempo) en la MISMA dirección del fuelle;
  - caja y guacharaca (sintetizadas, o pistas reales de percusión si las hay);
  - voz cantada real (pistas separadas con Demucs de tus videos, ver separar_voces.py);
  - instrumentos que estorban: guitarra y bajo eléctrico sintéticos (o pistas propias en --distractores);
  - sala, ecos, ecualización, ruido, compresión tipo códec y recorte de agudos, para parecerse a
    un video de celular o a una grabación vieja subida a internet.
Todo transpuesto a una afinación al azar, así el modelo sirve para todas, y un poco desafinado
(lo que queda después de que la app corrige la afinación global de la grabación).

Con dificil=True (validación) siempre hay voz fuerte y un instrumento que estorba: ahí se mide
la exhaustividad en las condiciones en que la red pierde notas.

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
from scipy.signal import butter, fftconvolve, istft, sosfilt, stft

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


# Desafinación que queda después de la corrección global de la app (cents)
DESAF_SIGMA, DESAF_MAX, DESAF_ANCHA = 10, 30, 40
JITTER_NOTA = 4          # cada lengüeta, un poco distinta (cents)
MANOS_SIGMA = 5          # diferencia de afinación entre la caja de la melodía y la de los bajos (cents)
TREMOLO_P = 0.4          # mezclas con una lengüeta de trémolo extra (asimétrico)
VERSION_AUMENTOS = 4


def _pluck_bank(rng, ref_hz, brillos, decaimientos, seg=2.5, armonicos=24):
    """Pulsos de cuerda (guitarra o bajo eléctrico) a una altura de referencia, por síntesis
    aditiva. Luego se transponen como las muestras del acordeón."""
    t = np.arange(int(seg * SR)) / SR
    out = []
    for br, dc in zip(brillos, decaimientos):
        y = np.zeros_like(t)
        for h in range(1, armonicos + 1):
            f = ref_hz * h * np.sqrt(1 + 1e-4 * h * h)  # cuerda un poco inarmónica
            if f > SR / 2 - 500:
                break
            y += h ** -br * np.exp(-t * dc * (1 + 0.35 * h)) * np.sin(2 * np.pi * f * t + rng.uniform(0, 6.28))
        y[:int(0.003 * SR)] *= np.linspace(0, 1, int(0.003 * SR))
        out.append((y / (np.abs(y).max() + 1e-9)).astype(np.float32))
    return out


def _tocar(bank, ref_midi, midi, dur, rng):
    """Un pulso del banco transpuesto a `midi` (fraccional), cortado a `dur` segundos."""
    y = bank[rng.integers(len(bank))]
    rate = 2 ** ((midi - ref_midi) / 12)
    n = min(int(dur * SR), int(len(y) / rate) - 1)
    z = np.interp(np.arange(n) * rate, np.arange(len(y)), y).astype(np.float32)
    k = min(n, int(0.02 * SR))
    if k:
        z[-k:] *= np.linspace(1, 0, k)
    return z


class Generador:
    def __init__(self, paquete, voces=None, percusion=None, seg=6.0, seed=0, distractores=None, dificil=False):
        # Uno o varios acordeones ("a,b" o lista): cada mezcla usa uno al azar
        rutas = paquete if isinstance(paquete, (list, tuple)) else ([paquete] if isinstance(paquete, Paquete) else str(paquete).split(','))
        self.paquetes = [r if isinstance(r, Paquete) else Paquete(r.strip()) for r in rutas]
        self._banco = [self._preparar(pq) for pq in self.paquetes]
        self._usar(0)
        self.voces = _stems(voces)
        self.perc = _stems(percusion)
        self.distr = _stems(distractores)
        self.dificil = dificil
        self.seg = seg
        self.rng = np.random.default_rng(seed)
        r0 = np.random.default_rng(seed + 17)
        self.guit = _pluck_bank(r0, 164.81, [1.2, 1.5, 1.8, 2.2], [1.2, 2.0, 2.8, 1.6])   # Mi3
        self.bajo_e = _pluck_bank(r0, 55.0, [1.8, 2.4, 3.0], [0.8, 1.4, 2.2], armonicos=16)  # La1
        self.n = int(seg * SR)
        self.T = n_frames(self.n)

    @staticmethod
    def _preparar(pq):
        mel = pq.mel
        mel_dir = {d: [i for i in mel if i['dir'] == d] or mel for d in ('push', 'pull')}
        pairs = {}
        for b in pq.bass:
            _, col, row = b['btnId'].split('-')
            c = pq.by_id.get(f"bajo-{col}-{int(row) + 1}-{b['dir']}")  # el acorde va debajo de su bajo
            pairs.setdefault(b['dir'], []).append((b, c))
        return pq, mel_dir, pairs

    def _usar(self, i):
        self.p, self.mel_dir, self.bass_dir = self._banco[i]

    def resumen(self):
        return ' + '.join(f'[{pq.resumen()}]' for pq in self.paquetes)

    # ---------- etiquetas ----------
    def _frames(self, t0, t1):
        return int(round(t0 * SR / HOP)), int(round(t1 * SR / HOP))

    def ejemplo(self):
        rng, n, T = self.rng, self.n, self.T
        if len(self._banco) > 1:
            self._usar(int(rng.integers(len(self._banco))))
        semis = int(rng.choice(TUNING_OFFSETS))
        # Desafinación residual de toda la grabación (después de la corrección de la app)
        if rng.random() < 0.15:
            desaf = rng.uniform(-DESAF_ANCHA, DESAF_ANCHA)
        else:
            desaf = float(np.clip(rng.normal(0, DESAF_SIGMA), -DESAF_MAX, DESAF_MAX))
        alt = lambda: semis + (desaf + rng.normal(0, JITTER_NOTA)) / 100  # transposición real de cada nota
        # La caja de los bajos puede estar afinada distinto (la app corrige cada mano, queda poco)
        manos = rng.normal(0, MANOS_SIGMA)
        alt_lh = lambda: alt() + manos / 100
        # Trémolo asimétrico: otros acordeones tienen una lengüeta extra más aguda (o más grave)
        # que la del usuario. La etiqueta sigue siendo la nota afinada.
        trem = None
        if rng.random() < TREMOLO_P:
            # 50/50 arriba o abajo: con 70 % arriba la red aprendió a preferir el audio subido ~20 cents
            trem = (rng.uniform(8, 25) * (1 if rng.random() < 0.5 else -1), 10 ** (rng.uniform(-9, -3) / 20))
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
                    sv = alt()
                    y = render(v, sv, play, rng) * g
                    if trem:
                        y2 = render(v, sv + trem[0] / 100, play, rng) * g * trem[1]
                        k = min(len(y), len(y2))
                        y = y[:k] + y2[:k]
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
                    y = render(it, alt_lh(), dur, rng) * 10 ** (rng.uniform(-6, 0) / 20)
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

        # ---------- instrumentos que estorban (no se etiquetan) ----------
        armonia = [(e['start'], e['pc']) for e in lhev]
        hay = False
        if rng.random() < (1.0 if self.dificil else 0.35):
            g = self._guitarra(beat, sub, rng, armonia, desaf)
            mix += g / _rms(g) * ref * 10 ** (rng.uniform(-14, -2) / 20)
            hay = True
        if rng.random() < (0.6 if self.dificil else 0.35) or (self.dificil and not hay):
            b = self._bajo_electrico(beat, rng, armonia, desaf)
            mix += b / _rms(b) * ref * 10 ** (rng.uniform(-12, 0) / 20)
        if self.distr and rng.random() < 0.3:
            d = _excerpt(self.distr, n, rng)
            if d.any():
                mix += d / _rms(d) * ref * 10 ** (rng.uniform(-12, 0) / 20)

        # ---------- voz ----------
        # La red pierde notas cuando entra la voz: 4 de cada 10 mezclas con voz la llevan fuerte
        if self.voces and (self.dificil or rng.random() < 0.85):
            v = _excerpt(self.voces, n, rng)
            if v.any():
                fuerte = self.dificil or rng.random() < 0.4
                mix += v / _rms(v) * ref * 10 ** ((rng.uniform(4, 12) if fuerte else rng.uniform(-6, 4)) / 20)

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

    def _guitarra(self, beat, sub, rng, armonia, desaf):
        """Guitarra rasgueada que sigue la armonía de la mano izquierda (o una al azar)."""
        n = self.n
        x = np.zeros(n + SR, np.float32)
        paso = sub if rng.random() < 0.5 else beat
        t = rng.uniform(0, paso)
        raiz = int(rng.integers(12))
        while t < self.seg:
            pcs = [pc for (s, pc) in armonia if s <= t]
            raiz = pcs[-1] if pcs else (raiz if rng.random() < 0.8 else int(rng.integers(12)))
            triada = [raiz, raiz + (3 if rng.random() < 0.3 else 4), raiz + 7]
            notas = sorted({40 + (pc - 40) % 12 + 12 * int(rng.integers(0, 3)) for pc in triada})
            dur = paso * rng.uniform(0.8, 2.5)
            g = rng.uniform(0.5, 1.0)
            for j, m in enumerate(notas if rng.random() < 0.5 else notas[::-1]):
                a = int((t + j * rng.uniform(0.005, 0.02)) * SR)
                if a >= n:
                    break
                y = _tocar(self.guit, 52, m + desaf / 100, dur, rng) * g
                x[a:a + len(y)] += y[:len(x) - a]
            t += paso * (1 if rng.random() < 0.85 else 2)
        return x[:n]

    def _bajo_electrico(self, beat, rng, armonia, desaf):
        """Bajo eléctrico: la fundamental (y a veces la quinta) en los tiempos."""
        n = self.n
        x = np.zeros(n + SR, np.float32)
        t = rng.uniform(0, beat)
        raiz = int(rng.integers(12))
        k = 0
        while t < self.seg:
            pcs = [pc for (s, pc) in armonia if s <= t]
            raiz = pcs[-1] if pcs else (raiz if rng.random() < 0.7 else int(rng.integers(12)))
            pc = raiz + (7 if k % 2 and rng.random() < 0.5 else 0)
            m = 28 + (pc - 28) % 12 + (12 if rng.random() < 0.3 else 0)
            y = _tocar(self.bajo_e, 33, m + desaf / 100, beat * rng.uniform(0.4, 0.95), rng)
            a = int(t * SR)
            x[a:a + len(y)] += y[:len(x) - a]
            k += 1
            t += beat
        return x[:n]

    def _codec(self, x, rng):
        """Compresión con pérdida (MP3/AAC de baja calidad): huecos en el espectro, agudos cortados."""
        f, _, X = stft(x, SR, nperseg=1024, noverlap=768)
        mag = np.abs(X)
        piso = mag.max(axis=0, keepdims=True) * 10 ** (-rng.uniform(25, 45) / 20)
        X = np.where(mag < piso, 0, X)
        X[f > rng.uniform(4000, 9000)] = 0
        _, y = istft(X, SR, nperseg=1024, noverlap=768)
        y = y[:len(x)]
        return np.pad(y, (0, len(x) - len(y))).astype(np.float32)

    def _sala(self, x, rng):
        n = len(x)
        if rng.random() < 0.6:  # reverberación
            rt = rng.uniform(0.15, 1.0)
            L = int(rt * SR)
            ir = (self.rng.standard_normal(L) * np.exp(-6.9 * np.arange(L) / L)).astype(np.float32)
            ir[0] = 0
            wet = fftconvolve(x, ir)[:n]
            x = x + wet / _rms(wet) * _rms(x) * rng.uniform(0.05, 0.4)
        if rng.random() < 0.3:  # ecos (sonido en vivo, parlantes)
            y = x.copy()
            for _ in range(int(rng.integers(1, 4))):
                d = int(rng.uniform(0.04, 0.25) * SR)
                y[d:] += x[:-d] * rng.uniform(0.15, 0.5)
            x = y
        if rng.random() < 0.7:  # ecualización y micrófono de celular
            lo = rng.uniform(40, 250)
            hi = rng.uniform(4500, 10500)
            x = sosfilt(butter(2, [lo, hi], btype='band', fs=SR, output='sos'), x)
        if rng.random() < 0.7:  # ruido
            snr = rng.uniform(8, 40)
            x = x + self.rng.standard_normal(n).astype(np.float32) * _rms(x) * 10 ** (-snr / 20)
        if rng.random() < 0.35:  # compresión tipo códec
            x = self._codec(x, rng)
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
    ap.add_argument('--distractores')
    ap.add_argument('--dificil', action='store_true', help='voz fuerte e instrumentos que estorban en todas')
    ap.add_argument('--salida', default='ml/datos/ejemplos')
    ap.add_argument('-n', type=int, default=5)
    a = ap.parse_args()
    g = Generador(a.paquete, a.voces, a.percusion, seed=123, distractores=a.distractores, dificil=a.dificil)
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
