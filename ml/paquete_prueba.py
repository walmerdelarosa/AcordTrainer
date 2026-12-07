"""Crea un paquete de muestras SINTÉTICO (sumas de armónicos) con el mismo formato que exporta
la app. Sirve solo para probar que la canalización funciona antes de tener las grabaciones
reales: un modelo entrenado con esto no sirve para videos de verdad.

Uso: python ml/paquete_prueba.py ml/datos/paquete-prueba
"""
import json
import os
import sys

import numpy as np
import soundfile as sf

SR = 32000
# Mapa de Cinco Letras (copiado de js/instrument.js): [cerrando, abriendo]
BASE = {
    'afuera': [[64, 66], [58, 60], [62, 63], [65, 67], [70, 69], [74, 72], [77, 75], [82, 79], [86, 81], [89, 84]],
    'medio': [[69, 71], [58, 62], [63, 65], [67, 68], [70, 72], [75, 74], [79, 77], [82, 80], [87, 84], [91, 86], [94, 89]],
    'adentro': [[66, 64], [63, 67], [68, 70], [72, 73], [75, 77], [80, 79], [84, 82], [87, 85], [92, 89], [96, 91]],
}
BASS = [[0, 0, 7, 0], [0, 1, 7, 0], [0, 2, 0, 5], [0, 3, 0, 5], [0, 4, 1, 1], [0, 5, 1, 1],
        [1, 0, 10, 5], [1, 1, 10, 5], [1, 2, 3, 10], [1, 3, 3, 10], [1, 4, 8, 3], [1, 5, 8, 3]]


def tone(freqs, rng, dur=1.6):
    t = np.arange(int(dur * SR)) / SR
    y = np.zeros_like(t)
    for f in freqs:
        for det in (0, rng.uniform(2, 5)):
            ff = f * 2 ** (det / 1200)
            for h in range(1, 16):
                if ff * h > SR / 2 - 500:
                    break
                y += (0.5 / h ** rng.uniform(0.9, 1.4)) * (0.8 if h % 2 == 0 else 1) * np.sin(2 * np.pi * ff * h * t + rng.uniform(0, 6.28))
    y *= np.minimum(1, t / 0.03)
    return (y / np.abs(y).max() * 0.5).astype(np.float32)


def main(out):
    os.makedirs(out, exist_ok=True)
    rng = np.random.default_rng(1)
    mtof = lambda m: 440 * 2 ** ((m - 69) / 12)
    samples = []
    for row, btns in BASE.items():
        for i, (push, pull) in enumerate(btns):
            for d, m in (('push', push), ('pull', pull)):
                sid = f'{row}-{i + 1}-{d}'
                sf.write(f'{out}/{sid}.wav', tone([mtof(m)], rng), SR, subtype='PCM_16')
                samples.append({'id': sid, 'kind': 'melodia', 'btnId': f'{row}-{i + 1}', 'dir': d, 'midi': m, 'file': f'{sid}.wav',
                                'loopStart': 0.4, 'loopEnd': 1.4, 'measured': {'midi': m}, 'verdict': 'ok'})
    for col, r, push, pull in BASS:
        kind = 'bajo' if r % 2 == 0 else 'acorde'
        for d, pc in (('push', push), ('pull', pull)):
            sid = f'bajo-{col}-{r}-{d}'
            fr = [mtof(36 + pc), mtof(48 + pc)] if kind == 'bajo' else [mtof(48 + pc), mtof(52 + pc), mtof(55 + pc)]
            sf.write(f'{out}/{sid}.wav', tone(fr, rng), SR, subtype='PCM_16')
            samples.append({'id': sid, 'kind': kind, 'btnId': f'bajo-{col}-{r}', 'dir': d, 'pc': pc, 'file': f'{sid}.wav',
                            'loopStart': 0.4, 'loopEnd': 1.4, 'measured': {'pc': pc, 'quality': 'mayor'} if kind == 'acorde' else {'pc': pc}, 'verdict': 'ok'})
    json.dump({'version': 1, 'tuning': 'cinco-letras', 'sampleRate': SR, 'note': 'PAQUETE SINTÉTICO DE PRUEBA', 'samples': samples},
              open(f'{out}/manifest.json', 'w'), indent=1)
    print(f'{len(samples)} muestras sintéticas en {out}')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'ml/datos/paquete-prueba')
