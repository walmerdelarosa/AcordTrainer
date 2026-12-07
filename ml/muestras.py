"""Paquete de muestras del acordeón (el ZIP o la carpeta que exporta 'Grabar mi acordeón')
y render de notas con bucle de sostenido y transposición."""
import io
import json
import os
import zipfile
from math import gcd

import numpy as np
import soundfile as sf
from scipy.signal import butter, resample_poly, sosfiltfilt

from comun import SR

LOWPASS_HZ = 7500  # deja margen para transponer hasta +5 semitonos sin aliasing


class Paquete:
    def __init__(self, ruta):
        files = self._open(ruta)
        man = json.loads(files('manifest.json'))
        sos = butter(8, LOWPASS_HZ, fs=SR, output='sos')
        self.items = []
        for m in man['samples']:
            try:
                x, sr = sf.read(io.BytesIO(files(m['file'])), dtype='float32')
            except Exception:
                continue
            if x.ndim > 1:
                x = x[:, 0]
            g = gcd(SR, sr)
            x = resample_poly(x, SR // g, sr // g).astype(np.float32)
            x = sosfiltfilt(sos, x).astype(np.float32)
            meas = m.get('measured') or {}
            it = dict(m)
            it['pcm'] = x
            it['ls'] = int(round(m.get('loopStart', 0) * SR))
            it['le'] = min(len(x), int(round(m.get('loopEnd', 0) * SR)))
            if m['kind'] == 'melodia':
                # Altura real que suena (la medida al grabar; si no hay, la del mapa)
                it['sound'] = meas.get('midi', m['midi'])
            else:
                it['sound_pc'] = meas.get('pc', m['pc'])
                it['quality'] = meas.get('quality') or 'mayor'
            self.items.append(it)
        if not self.items:
            raise SystemExit(f'El paquete {ruta} no tiene muestras.')
        self.mel = [i for i in self.items if i['kind'] == 'melodia']
        self.bass = [i for i in self.items if i['kind'] == 'bajo']
        self.chord = [i for i in self.items if i['kind'] == 'acorde']
        self.by_id = {i['id']: i for i in self.items}

    @staticmethod
    def _open(ruta):
        if os.path.isdir(ruta):
            return lambda name: open(os.path.join(ruta, name), 'rb').read()
        z = zipfile.ZipFile(ruta)
        return lambda name: z.read(name)

    def resumen(self):
        return f'{len(self.mel)} pitos, {len(self.bass)} bajos, {len(self.chord)} acordes'


def render(it, semis, dur, rng, release=None):
    """Sonido de un botón transpuesto `semis` semitonos, sostenido `dur` segundos y soltado."""
    rate = 2 ** (semis / 12)
    pcm, ls, le = it['pcm'], it['ls'], it['le']
    rel = release if release is not None else rng.uniform(0.012, 0.04)
    n_on = max(1, int(dur * SR))
    n = n_on + int(rel * 6 * SR)
    p = np.arange(n) * rate
    if le - ls > 64:
        over = p >= le
        p[over] = ls + np.mod(p[over] - ls, le - ls)
    y = np.interp(p, np.arange(len(pcm)), pcm, right=0.0).astype(np.float32)
    env = np.ones(n, dtype=np.float32)
    t = np.arange(n - n_on) / SR
    env[n_on:] = np.exp(-t / rel)
    # presión del fuelle: variación lenta y leve
    lfo = 1 + rng.uniform(0, 0.06) * np.sin(2 * np.pi * rng.uniform(0.3, 1.5) * np.arange(n) / SR + rng.uniform(0, 6.28))
    return y * env * lfo.astype(np.float32)
