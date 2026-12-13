"""Prepara la prueba de paridad Python ↔ navegador (ver tools/test-neural.mjs).

Uso: python ml/paridad.py models audio.wav /tmp/paridad
Escribe en la carpeta de salida: audio.wav (a 22 050 Hz), rasgos y salidas del modelo (.f32),
la decodificación de Python (decod.json) y copia acordnet.json / acordnet.onnx.
"""
import json
import os
import shutil
import sys

import numpy as np
import onnxruntime as ort
import soundfile as sf

from comun import SR, cargar_audio, features
from decodificar import mano_izquierda, notas


def main(modelos, audio, out):
    os.makedirs(out, exist_ok=True)
    for f in ('acordnet.json', 'acordnet.onnx'):
        shutil.copy(os.path.join(modelos, f), out)
    x = cargar_audio(audio)
    sf.write(os.path.join(out, 'audio.wav'), x, SR, subtype='PCM_16')
    x, _ = sf.read(os.path.join(out, 'audio.wav'), dtype='float32')  # mismo audio cuantizado que leerá JS
    F = features(x)
    F.astype(np.float32).tofile(os.path.join(out, 'feats.f32'))
    s = ort.InferenceSession(os.path.join(out, 'acordnet.onnx'), providers=['CPUExecutionProvider'])
    fr, on, lh, lho = s.run(None, {'feats': F[None]})
    for k, v in (('frame', fr), ('onset', on), ('lh', lh), ('lh_onset', lho)):
        v[0].astype(np.float32).tofile(os.path.join(out, f'{k}.f32'))
    u = dict(json.load(open(os.path.join(out, 'acordnet.json')))['umbrales'])
    u.update(onset=0.3, frame_solo=0.4, lh=0.3, lh_clase=0.15)
    # Las mismas probabilidades en float32 que leerá JS
    rd = lambda k, shape: np.fromfile(os.path.join(out, f'{k}.f32'), dtype=np.float32).reshape(shape)
    T = F.shape[0]
    ns = notas(rd('frame', (T, -1)), rd('onset', (T, -1)), u)
    bs = mano_izquierda(rd('lh', (T, 36)), rd('lh_onset', (T,)), u)
    json.dump({'notas': [[a, b, m] for a, b, m, _ in ns], 'bajos': bs}, open(os.path.join(out, 'decod.json'), 'w'))
    print(f'{T} cuadros, {len(ns)} notas, {len(bs)} bajos → {out}')


if __name__ == '__main__':
    main(*sys.argv[1:4])
