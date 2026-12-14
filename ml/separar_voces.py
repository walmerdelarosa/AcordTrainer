"""Saca la voz cantada (y la percusión) de tus videos de vallenato con Demucs, para usarlas
como "ruido realista" al entrenar. El modelo aprende así a ignorar el canto y la caja.

Uso: python ml/separar_voces.py CARPETA_DE_VIDEOS [--salida ml/datos]
Escribe ml/datos/voces/*.wav y ml/datos/percusion/*.wav (mono, 22 050 Hz).

Notas:
  - Necesita ffmpeg y `pip install demucs`. La primera vez descarga el modelo de Demucs.
  - Las pistas de voz de Demucs no son perfectas: pueden traer un poco de acordeón. No pasa nada
    grave (son pocas notas sin etiqueta), pero si oyes mucho acordeón en una pista, bórrala.
  - Usa estas pistas solo para entrenar en tu equipo. No las subas al repositorio: son audio
    de terceros. El modelo entrenado no contiene el audio.
"""
import argparse
import glob
import os
import subprocess
import sys
from math import gcd

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

sys.path.insert(0, os.path.dirname(__file__))
from comun import SR  # noqa: E402

EXT = ('.mp4', '.mkv', '.webm', '.mov', '.m4a', '.mp3', '.wav', '.flac', '.ogg', '.opus')


def leer_estereo(ruta, sr=44100):
    out = subprocess.run(['ffmpeg', '-v', 'error', '-i', ruta, '-ac', '2', '-ar', str(sr), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype=np.float32).reshape(-1, 2).T.copy()


def sin_silencios(x):
    """Quita los tramos casi mudos (partes sin canto)."""
    hop = SR // 10
    rms = np.sqrt(np.convolve(x ** 2, np.ones(hop) / hop, mode='same'))
    return x[rms > max(1e-4, np.percentile(rms, 95) * 0.05)]


def main():
    for _s in (sys.stdout, sys.stderr):  # consola de Windows: no caerse por caracteres raros
        try:
            _s.reconfigure(errors='replace')
        except Exception:
            pass
    ap = argparse.ArgumentParser()
    ap.add_argument('videos')
    ap.add_argument('--salida', default=os.path.join('ml', 'datos'))
    ap.add_argument('--modelo', default='htdemucs')
    a = ap.parse_args()
    import torch
    from demucs.api import Separator
    vids = [f for f in sorted(glob.glob(os.path.join(a.videos, '**', '*'), recursive=True)) if f.lower().endswith(EXT)]
    if not vids:
        raise SystemExit('No encontré videos ni audios en ' + a.videos)
    for d in ('voces', 'percusion'):
        os.makedirs(os.path.join(a.salida, d), exist_ok=True)
    dev = 'cuda' if torch.cuda.is_available() else 'cpu'
    sep = Separator(model=a.modelo, device=dev)  # la primera vez descarga el modelo (~80 MB)
    fallos = []
    for i, v in enumerate(vids, 1):
        name = os.path.splitext(os.path.basename(v))[0]
        if os.path.exists(os.path.join(a.salida, 'voces', name + '.wav')):
            continue
        print(f'[{i}/{len(vids)}] {name}', flush=True)
        try:
            wav = torch.from_numpy(leer_estereo(v, sep.samplerate))
            _, stems = sep.separate_tensor(wav, sep.samplerate)
            g = gcd(SR, sep.samplerate)
            for stem, carpeta in (('vocals', 'voces'), ('drums', 'percusion')):
                x = stems[stem].mean(0).cpu().numpy()
                x = sin_silencios(resample_poly(x, SR // g, sep.samplerate // g).astype(np.float32))
                if len(x) > SR * 5:
                    sf.write(os.path.join(a.salida, carpeta, name + '.wav'), x, SR)
        except Exception as e:  # un archivo dañado no debe detener toda la noche
            fallos.append(name)
            print(f'  ERROR con {name}: {e}', flush=True)
            if dev == 'cuda':
                torch.cuda.empty_cache()
    if fallos:
        print(f'{len(fallos)} archivo(s) con error (se saltaron): ' + ', '.join(fallos))
    print('Listo. Revisa unas pistas a oído antes de entrenar.')


if __name__ == '__main__':
    main()
