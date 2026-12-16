"""Definiciones compartidas por el entrenamiento y la app.

Los rasgos de entrada (espectrograma en frecuencia logarítmica) se calculan IGUAL en Python
(entrenamiento) y en el navegador (js/pitch/features.js). El banco de filtros se exporta en
models/acordnet.json, así el navegador no recalcula nada por su cuenta.
"""
import csv
import subprocess

import numpy as np

SR = 22050                 # frecuencia de muestreo del análisis
N_FFT = 2048               # ventana (93 ms)
HOP = 256                  # salto (11,6 ms por cuadro)
BINS_PER_SEMI = 3          # resolución: un tercio de semitono
MIDI_LO, MIDI_HI = 28, 106 # rango del espectrograma (Mi1–La♯7)
N_BINS = (MIDI_HI - MIDI_LO) * BINS_PER_SEMI
N_SEMI = MIDI_HI - MIDI_LO # 78 semitonos tras agrupar
MEL_LO, MEL_HI = 40, 104   # notas de la mano derecha que predice el modelo (Mi2–Sol♯7)
N_MEL = MEL_HI - MEL_LO
LH_LO, LH_HI = 28, 76      # región que mira la mano izquierda (4 octavas)
TARGET_RMS = 0.1           # normalización de nivel de todo el audio analizado
LOG_EPS = 1e-4
HARMONICS = [0.5, 1, 2, 3, 4, 5]   # apilado armónico dentro del modelo
LH_CLASSES = ['bajo', 'mayor', 'menor']  # canales de la mano izquierda (×12 clases de nota)
FRAME_SEC = HOP / SR

# Desplazamientos de las afinaciones respecto a Cinco Letras (js/instrument.js)
TUNING_OFFSETS = [0, -1, -3, -5, -6, 1, 3, 5, -2, 2, 4]


def hann(n):
    """Hann periódica (igual que js/pitch/fft.js)."""
    return 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n) / n)


def filterbank():
    """Matriz [N_BINS, N_FFT//2+1]: triángulos de un tercio de semitono (o interpolación lineal
    donde la FFT es más gruesa que eso, en los graves). Filas normalizadas a suma 1."""
    n_freq = N_FFT // 2 + 1
    bin_hz = SR / N_FFT
    freqs = np.arange(n_freq) * bin_hz
    fb = np.zeros((N_BINS, n_freq), dtype=np.float32)
    for i in range(N_BINS):
        m = MIDI_LO + i / BINS_PER_SEMI
        fc = 440.0 * 2 ** ((m - 69) / 12)
        width = max(fc * (2 ** (1 / (12 * BINS_PER_SEMI)) - 1), bin_hz)
        w = np.maximum(0, 1 - np.abs(freqs - fc) / width)
        fb[i] = w / w.sum()
    return fb


_FB = None


def features(x):
    """Audio mono a SR → rasgos [T, N_BINS] float32. Normaliza el nivel de todo el audio."""
    global _FB
    if _FB is None:
        _FB = filterbank()
    x = np.asarray(x, dtype=np.float64)
    x = x / (np.sqrt(np.mean(x ** 2)) + 1e-9) * TARGET_RMS
    pad = N_FFT // 2
    xp = np.concatenate([np.zeros(pad), x, np.zeros(pad)])
    n_frames = 1 + (len(xp) - N_FFT) // HOP
    idx = np.arange(N_FFT)[None, :] + HOP * np.arange(n_frames)[:, None]
    frames = xp[idx] * hann(N_FFT)[None, :]
    mag = np.abs(np.fft.rfft(frames, axis=1)) / (N_FFT / 2)
    spec = mag @ _FB.T.astype(np.float64)
    return np.log(spec + LOG_EPS).astype(np.float32)


_FB_T = {}


def features_torch(x):
    """Lo mismo que features() pero para un lote en la GPU: x [B, n] (tensor) → [B, T, N_BINS].
    Así los procesos que generan mezclas no gastan CPU en la FFT (es la mitad de su trabajo)."""
    import torch
    dev = x.device
    if dev not in _FB_T:
        _FB_T[dev] = (torch.from_numpy(filterbank()).to(dev).T.contiguous(),
                      torch.from_numpy(hann(N_FFT)).float().to(dev))
    fb, win = _FB_T[dev]
    x = x.float()
    x = x / (x.pow(2).mean(dim=1, keepdim=True).sqrt() + 1e-9) * TARGET_RMS
    X = torch.stft(x, N_FFT, HOP, window=win, center=True, pad_mode='constant', return_complex=True)
    mag = X.abs().transpose(1, 2) / (N_FFT / 2)          # [B, T, F]
    return torch.log(mag @ fb + LOG_EPS)


def n_frames(n_samples):
    return 1 + (n_samples + 2 * (N_FFT // 2) - N_FFT) // HOP


def filterbank_sparse():
    """Banco de filtros comprimido para el navegador: por fila, [primer índice, pesos...]."""
    out = []
    for row in filterbank():
        nz = np.nonzero(row)[0]
        a, b = int(nz[0]), int(nz[-1]) + 1
        out.append([a, [round(float(v), 7) for v in row[a:b]]])
    return out


NOTE_NAMES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def parse_note(s):
    """'Bb4', 'C#5', 'F♯3' → MIDI (octava científica: C4 = 60). Sin octava → clase de nota (0–11)."""
    s = s.strip().replace('♯', '#').replace('♭', 'b')
    if not s or s[0].upper() not in NOTE_NAMES:
        return None
    pc = NOTE_NAMES[s[0].upper()]
    i = 1
    while i < len(s) and s[i] in '#b':
        pc += 1 if s[i] == '#' else -1
        i += 1
    rest = s[i:].rstrip('m')
    if rest.lstrip('-').isdigit():
        return 12 * (int(rest) + 1) + pc
    return pc % 12


def cargar_audio(ruta):
    """Cualquier audio o video → mono float32 a SR. Usa soundfile y, si no puede, ffmpeg."""
    try:
        import soundfile as sf
        from math import gcd
        from scipy.signal import resample_poly
        x, sr = sf.read(ruta, dtype='float32', always_2d=True)
        x = x.mean(axis=1)
        if sr != SR:
            g = gcd(SR, sr)
            x = resample_poly(x, SR // g, sr // g).astype(np.float32)
        return x
    except Exception:
        out = subprocess.run(['ffmpeg', '-v', 'error', '-i', ruta, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                             capture_output=True, check=True).stdout
        return np.frombuffer(out, dtype=np.float32).copy()


def leer_csv_app(ruta):
    """CSV que exporta la app (Canciones → CSV), corregido a mano → referencia.
    Usa lo que suena en la grabación (inicio_grabacion_s, cifrado_grabacion) cuando el CSV lo trae
    (dic. 2026 en adelante); si no, el tiempo de la rejilla y la nota de la tablatura (CSV viejos,
    que solo sirven si la canción no se transportó).
    Devuelve {'notas': [(inicio, inicio, midi)], 'bajos': [{start, kind, pc}]}."""
    notas, bajos = [], []
    with open(ruta, newline='', encoding='utf-8-sig') as f:  # la app escribe el CSV con BOM
        for row in csv.DictReader(f):
            if not row.get('mano') or row['mano'].startswith('#'):
                continue
            t = float(row.get('inicio_grabacion_s') or row['inicio_s'])
            cif = row.get('cifrado_grabacion') or row['cifrado']
            if row['mano'] == 'derecha':
                m = parse_note(cif)
                if m is not None and m > 11:
                    notas.append((t, t, m))
            else:
                pc = parse_note(cif)
                if pc is not None:
                    bajos.append({'start': t, 'kind': row['tipo'], 'pc': pc % 12})
    return {'notas': sorted(notas), 'bajos': bajos}
