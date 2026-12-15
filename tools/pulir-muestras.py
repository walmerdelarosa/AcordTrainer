"""Pule un paquete de muestras exportado por "Grabar mi acordeón" (ZIP o carpeta).

Pensado para grabaciones caseras (micrófono de portátil, fuelle irregular):
  1. Filtro paso alto: quita el retumbo grave (aire del fuelle, golpes, vibración del portátil).
  2. Reducción de ruido suave: atenúa ~10 dB lo que queda entre los armónicos de la nota.
  3. Sostenido parejo: corta donde se acabó el aire y aplana las subidas y bajadas de volumen
     del fuelle, sin tocar el ataque natural.
  4. Bucle nuevo en el tramo más estable, con fundido largo para que no se oiga el empalme.
  5. Nivel común para todas las muestras y altura medida de nuevo (suma de armónicos; acierta
     también en los bajos, donde el micrófono no capta la fundamental).
  6. Con --quitar-voz: quita lo que se mueve encima de la nota (alguien hablando, ruidos). El
     acordeón es estable; la voz cambia de altura y de volumen. En cada frecuencia se recorta lo que
     sube más de 4 dB sobre su nivel habitual, y entre los armónicos se atenúa 35 dB (30 en los
     bajos). El bucle se procesa como circular, así el empalme no cambia. Para paquetes sacados de
     una grabación con habla (ml/muestras_de_grabacion.py); también sirve para un paquete ya
     pulido: tools/quitar-voz.py.
Las tomas donde la nota casi no se oye bajo el ruido se descartan y se listan para regrabar;
mientras tanto la app usa la grabación más cercana, transpuesta.

Uso:
  python tools/pulir-muestras.py muestras-cinco-letras.zip samples/cinco-letras [--informe informe.json] [--quitar-voz]
Si la carpeta de destino ya tiene un paquete, se combina: las muestras nuevas reemplazan a las de
mismo botón y las demás se conservan (sirve para regrabar solo algunas notas).
Requisitos: numpy, scipy, soundfile (pip install numpy scipy soundfile).
"""
import argparse
import io
import json
import os
import sys
import time
import zipfile

import numpy as np
import soundfile as sf
from scipy.ndimage import uniform_filter1d
from scipy.signal import butter, istft, sosfiltfilt, stft

PC = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si']
SR_OUT = 32000
TARGET_RMS = 0.1
ATTACK = 0.12          # s de ataque que se dejan intactos
MAX_LOOP = 1.2         # s
MIN_LOOP = 0.25        # s
XFADE = 0.08           # s de fundido en el empalme del bucle
GATE_DB = -10          # atenuación fuera de los armónicos
VOZ_TECHO_DB = 4.0     # --quitar-voz: cuánto puede subir una frecuencia sobre su nivel habitual
VOZ_FUERA_DB = {'melodia': -35, 'bajo': -30, 'acorde': -30}  # entre armónicos


def mtof(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def ftom(f):
    return 69 + 12 * np.log2(f / 440.0)


def name(m):
    m = int(round(m))
    return f'{PC[m % 12]}{m // 12 - 1}'


# ---------------------------------------------------------------- análisis
def spectrum(x, sr):
    n = 1 << int(np.log2(len(x)))
    a = (len(x) - n) // 2
    X = np.abs(np.fft.rfft(x[a:a + n] * np.hanning(n)))
    return X, sr / n


def harmonic_score(L, bin_hz, f, H):
    s = 0.0
    for h in range(1, H + 1):
        k = int(round(f * h / bin_hz))
        if k + 2 >= len(L):
            break
        s += L[k - 1:k + 2].max() * 0.9 ** (h - 1)
    return s


def f0_harmonic(x, sr, lo_midi, hi_midi, H=8, step=0.02):
    """Altura por suma de armónicos (devuelve MIDI fraccionario)."""
    X, bh = spectrum(x, sr)
    L = np.log1p(X / (X.max() + 1e-12) * 1000)
    cands = np.arange(lo_midi, hi_midi, step)
    scores = np.array([harmonic_score(L, bh, mtof(c), H) for c in cands])
    return float(cands[int(np.argmax(scores))])


def prominence_db(x, sr, f):
    """Cuánto sobresale el pico en f sobre su vecindad (±1 semitono), en dB."""
    X, bh = spectrum(x, sr)
    k = f / bh
    lo, hi = int(k * 2 ** (-1 / 12)), int(k * 2 ** (1 / 12)) + 1
    if hi >= len(X) or lo < 2:
        return -99.0
    c = int(round(k))
    peak = X[c - 1:c + 2].max()
    ring = np.concatenate([X[lo:max(lo, c - 2)], X[c + 3:hi]])
    return 20 * np.log10(peak / (np.median(ring) + 1e-12)) if len(ring) else -99.0


def melody_pitch(x, sr, expected):
    """Altura de un pito: la del mapa o una octava arriba (botones auxiliares), la que tenga más
    armónicos. No se busca la octava de abajo: muchos acordeones tienen una lengüeta una octava
    más grave que sonaría como fundamental sin serlo."""
    X, bh = spectrum(x, sr)
    L = np.log1p(X / (X.max() + 1e-12) * 1000)
    best = None
    for o in (0, 12):
        m = f0_harmonic(x, sr, expected + o - 0.6, expected + o + 0.6)
        sc = harmonic_score(L, bh, mtof(m), 8)
        if best is None or sc > best[1]:
            best = (m, sc)
    # ¿Botón equivocado? La mejor altura en un rango amplio (sin bajar más de media octava)
    g = f0_harmonic(x, sr, expected - 6, expected + 13, step=0.05)
    gs = harmonic_score(L, bh, mtof(g), 8)
    dd = int(round(g)) - int(round(best[0]))
    if dd != 0 and dd % 12 != 0 and gs > best[1] * 1.15:
        best = (g, gs)
    return best


def chord_quality(x, sr, pc):
    """Mayor o menor según la energía de la tercera (en todas las octavas, hasta 1 kHz)."""
    X, bh = spectrum(x, sr)
    f = np.arange(len(X)) * bh
    ok = (f > 50) & (f < 1000)
    m = np.zeros(len(X))
    m[ok] = ftom(f[ok])
    def energy(iv):
        d = np.abs(((m - (pc + iv)) + 6) % 12 - 6)
        return float((X[ok & (d < 0.3)] ** 2).sum())
    return 'menor' if energy(3) > energy(4) else 'mayor'


def refine_f0(x, sr, midi, H=6):
    """Afina la fundamental con los picos reales de los primeros armónicos (±½ semitono)."""
    X, bh = spectrum(x, sr)
    f0 = mtof(round(midi))
    est, w = [], []
    for k in range(1, H + 1):
        lo, hi = int(k * f0 * 2 ** (-0.5 / 12) / bh), int(k * f0 * 2 ** (0.5 / 12) / bh) + 1
        if hi >= len(X):
            break
        i = lo + int(np.argmax(X[lo:hi]))
        est.append(i * bh / k)
        w.append(X[i])
    return float(ftom(np.average(est, weights=w))) if est else midi


def harmonic_mask(freqs, bases, width=0.4):
    """True cerca de cualquier armónico de cualquiera de las frecuencias base."""
    mask = np.zeros(len(freqs), bool)
    for b in bases:
        k = np.maximum(np.round(freqs / b), 1)
        mask |= np.abs(12 * np.log2(np.maximum(freqs, 1) / (k * b))) < width
    return mask


def hnr_db(x, sr, bases, fmin):
    X, bh = spectrum(x, sr)
    P = X ** 2
    f = np.arange(len(X)) * bh
    band = f >= fmin
    hm = harmonic_mask(f, bases)
    return 10 * np.log10(P[hm & band].sum() / max(P[(~hm) & band].sum(), 1e-12))


def low_fraction(x, sr, fcut):
    X, bh = spectrum(x, sr)
    P = X ** 2
    f = np.arange(len(X)) * bh
    return float(P[f < fcut].sum() / (P.sum() + 1e-12))


# ---------------------------------------------------------------- procesamiento
def envelope(x, sr, win=0.03):
    hop = int(0.005 * sr)
    n = len(x) // hop
    e = np.array([np.sqrt(np.mean(x[i * hop:i * hop + hop] ** 2) + 1e-12) for i in range(n)])
    k = max(1, int(win / 0.005))
    e = np.convolve(e, np.ones(k) / k, mode='same')
    return np.interp(np.arange(len(x)), np.arange(n) * hop + hop / 2, e)


def gate(x, sr, bases):
    f, _, Z = stft(x, sr, nperseg=2048, noverlap=1536)
    m = harmonic_mask(f, bases).astype(float)
    m = np.convolve(m, np.ones(3) / 3, mode='same')
    g = 10 ** (GATE_DB / 20) + (1 - 10 ** (GATE_DB / 20)) * m
    _, y = istft(Z * g[:, None], sr, nperseg=2048, noverlap=1536)
    return y[:len(x)]


def up_crossings(x, a, b):
    a, b = max(1, a), min(len(x), b)
    s = np.signbit(x[a - 1:b - 1]) & ~np.signbit(x[a:b])
    return np.nonzero(s)[0] + a


def best_loop(x, sr, a, b, W):
    """Busca [ls, le) dentro de [a, b) que empalme mejor: forma de onda alrededor del cruce y,
    además, el mismo punto del latido del trémolo (envolvente de ±40 ms) y el mismo nivel."""
    min_len = int(MIN_LOOP * sr)
    b = min(b, a + int((MAX_LOOP + 0.06) * sr))
    E = int(0.04 * sr)
    env = envelope(x, sr, win=0.01)
    ls_c = up_crossings(x, a + max(W, E), min(b, a + max(W, E) + int(0.06 * sr)))[:12]
    le_lo = max(a + min_len, a + (b - a) // 2)  # bucles largos: menos repetitivos
    le_c = up_crossings(x, le_lo, b - max(W, E))
    if not len(ls_c) or not len(le_c):
        return None
    best = None
    step = max(1, len(le_c) // 1500)
    for ls in ls_c:
        A = x[ls - W:ls + W]
        na = np.sqrt((A * A).sum()) + 1e-12
        eA = env[ls - E:ls + E]
        eA0 = eA - eA.mean()
        for le in le_c[::step]:
            if le - ls < min_len or le - ls > MAX_LOOP * sr:
                continue
            B = x[le - W:le + W]
            c = float((A * B).sum() / (na * (np.sqrt((B * B).sum()) + 1e-12)))
            eB = env[le - E:le + E]
            eB0 = eB - eB.mean()
            ce = float((eA0 * eB0).sum() / (np.sqrt((eA0 * eA0).sum() * (eB0 * eB0).sum()) + 1e-12))
            lvl = abs(20 * np.log10(eA.mean() / (eB.mean() + 1e-12)))
            sc = c + 0.5 * ce - 0.25 * lvl + 0.02 * (le - ls) / sr
            if best is None or sc > best[0]:
                best = (sc, int(ls), int(le), c)
    return best


def polish(x, sr, kind, expected, measured_midi):
    """Devuelve (y, loopStart_s, loopEnd_s, info)."""
    info = {}
    # 1. paso alto
    if kind == 'melodia':
        f0 = mtof(measured_midi)
        hp = max(100.0, 0.7 * f0)
        bases = [f0]
    else:
        hp = 40.0
        pcs = [expected] if kind == 'bajo' else [expected, (expected + (3 if measured_midi == 'menor' else 4)) % 12, (expected + 7) % 12]
        bases = [mtof(24 + p) for p in pcs]
    x = sosfiltfilt(butter(4, hp, 'highpass', fs=sr, output='sos'), x)
    info['paso_alto_hz'] = round(hp)
    # 2. reducción de ruido entre armónicos
    x = gate(x, sr, bases)
    # 3. sostenido: dónde arranca, dónde se acaba el aire, aplanar
    e = envelope(x, sr)
    # arranque de la nota: donde se mantiene fuerte 100 ms (ignora soplos y golpes previos)
    strong = (e > 0.3 * e.max()).astype(float)
    hold = int(0.1 * sr)
    c = np.convolve(strong, np.ones(hold), mode='valid')
    first = int(np.argmax(c >= hold)) if (c >= hold).any() else int(np.argmax(e > 0.15 * e.max()))
    on = first
    while on > 0 and e[on - 1] > 0.15 * e.max():
        on -= 1
    a = on + int(ATTACK * sr)
    tail = e[a:]
    if len(tail) < int(MIN_LOOP * sr) + int(0.1 * sr):
        return None, 0, 0, {'motivo': 'nota demasiado corta'}
    tail = envelope(x, sr, win=0.06)[a:]
    med = np.median(tail[tail > 0.15 * e.max()]) if (tail > 0.15 * e.max()).any() else np.median(tail)
    low = tail < 0.4 * med
    run = int(0.06 * sr)
    # primera caída que dura más de 60 ms (las bajadas cortas se aplanan después)
    c = np.convolve(low.astype(float), np.ones(run), mode='valid')
    drop = np.nonzero(c >= run)[0]
    end = a + (int(drop[0]) if len(drop) else len(tail))
    end = min(end, len(x) - int(0.01 * sr))
    if end - a < int(MIN_LOOP * sr) + int(0.06 * sr):
        return None, 0, 0, {'motivo': 'el aire se acabó muy pronto'}
    info['sostenido_s'] = round((end - a) / sr, 2)
    env_s = envelope(x, sr, win=0.08)
    ref = env_s[a]
    g = np.ones(len(x))
    g[a:end] = np.clip(ref / env_s[a:end], 0.4, 2.5)
    ramp = int(0.05 * sr)  # transición suave desde el ataque
    g[a:a + ramp] = 1 + (g[a:a + ramp] - 1) * np.linspace(0, 1, ramp)
    seg_cv = float(np.std(env_s[a:end]) / np.mean(env_s[a:end]))
    x = x * g
    info['variacion_volumen_antes'] = round(seg_cv, 3)
    e2 = envelope(x, sr, win=0.08)[a:end]
    info['variacion_volumen_despues'] = round(float(np.std(e2) / np.mean(e2)), 3)
    # 4. bucle
    W = int((0.008 if kind == 'melodia' else 0.03) * sr)  # al menos un par de periodos
    lp = best_loop(x, sr, a + int(0.04 * sr), end, W)
    if lp is None:
        return None, 0, 0, {'motivo': 'no se encontró un bucle'}
    _, ls, le, corr = lp
    X = min(int(XFADE * sr), (le - ls) // 3, ls)
    t = (np.arange(X) + 1) / (X + 1)
    x[le - X:le] = x[le - X:le] * np.cos(t * np.pi / 2) + x[ls - X:ls] * np.sin(t * np.pi / 2)
    y = x[:le].copy()
    # arranque limpio y nivel común
    start = max(0, on - int(0.01 * sr))
    y = y[start:]
    ls, le = ls - start, le - start
    fi = int(0.003 * sr)
    y[:fi] *= np.linspace(0, 1, fi)
    rms = np.sqrt(np.mean(y[ls:le] ** 2))
    y *= min(TARGET_RMS / (rms + 1e-12), 0.98 / (np.abs(y).max() + 1e-12))
    info.update(bucle_s=round((le - ls) / sr, 2), empalme=round(corr, 3))
    return y.astype(np.float32), ls / sr, le / sr, info


# ---------------------------------------------------------------- quitar voz
def bases_de(kind, midi_o_pc, measured):
    """Frecuencias base de una muestra: la nota medida (melodía) o fundamental, tercera y quinta
    a partir del bajo más grave que se oye (bajos y acordes)."""
    if kind == 'melodia':
        return [mtof(midi_o_pc)]
    pc = midi_o_pc
    lo = measured.get('lowMidi', 24 + pc)
    pcs = [pc] if kind == 'bajo' else [pc, (pc + (3 if measured.get('quality') == 'menor' else 4)) % 12, (pc + 7) % 12]
    return [mtof(lo + (p - pc) % 12) for p in pcs]


def _mascara_hz(f, bases, cents, hz):
    m = np.zeros(len(f), bool)
    for b in bases:
        c = np.maximum(np.round(f / b), 1) * b
        m |= np.abs(f - c) < np.maximum(hz, c * (2 ** (cents / 1200) - 1))
    return m


def _quitar_voz(x, sr, bases, kind, desde):
    n, hop = 4096, 256
    f, _, Z = stft(x, sr, nperseg=n, noverlap=n - hop)
    A = np.abs(Z)
    i0 = min(int(desde / hop), A.shape[1] - 8)
    # 1. techo: lo habitual de cada frecuencia es la mediana del sostenido; la voz pasa y se va
    ref = np.median(A[:, i0:], axis=1, keepdims=True)
    g = np.minimum(1.0, 10 ** (VOZ_TECHO_DB / 20) * ref / (A + 1e-12))
    movil = ((A * (1 - uniform_filter1d(g, 5, axis=1))) ** 2).sum(0) / ((A ** 2).sum(0) + 1e-12)
    # 2. entre armónicos: ±50 cents en la melodía (cabe el trémolo), ±15 cents o 6 Hz en los bajos
    m = _mascara_hz(f, bases, 50, 8) if kind == 'melodia' else _mascara_hz(f, bases, 15, 6)
    m = np.convolve(m.astype(float), np.ones(3) / 3, mode='same')
    fu = 10 ** (VOZ_FUERA_DB[kind] / 20)
    g *= (fu + (1 - fu) * m)[:, None]
    g = uniform_filter1d(g, 5, axis=1)  # cambios suaves en el tiempo: sin "ruido musical"
    _, y = istft(Z * g, sr, nperseg=n, noverlap=n - hop)
    y = np.pad(y, (0, max(0, len(x) - len(y))))[:len(x)]
    return y, movil  # movil: fracción de energía que se movía (voz, golpes) en cada cuadro


def quitar_voz(y, sr, ls, le, bases, kind, vueltas=3):
    """Limpia una muestra con bucle [ls, le) en muestras. Devuelve (y, info).
    El bucle se procesa repetido (circular) y se toma una vuelta del medio, así el empalme queda
    igual de limpio que antes; el nivel del bucle se lleva otra vez a TARGET_RMS."""
    y = np.asarray(y, dtype=np.float64)
    L = le - ls
    ext = np.concatenate([y[:le]] + [y[ls:le]] * vueltas)
    z, q = _quitar_voz(ext, sr, bases, kind, ls)
    out = np.concatenate([z[:ls], z[le:le + L]])
    X = min(int(0.02 * sr), ls, L // 4)  # ataque → bucle: fundido corto hacia la vuelta del medio
    if X > 0:
        w = np.linspace(0, 1, X)
        out[ls:ls + X] = z[ls:ls + X] * (1 - w) + z[le:le + X] * w
    hop = 256
    qb = q[ls // hop:(le + L) // hop]  # el bucle (1.ª y 2.ª vuelta)
    rms = np.sqrt(np.mean(out[ls:] ** 2))
    out *= min(TARGET_RMS / (rms + 1e-12), 0.98 / (np.abs(out).max() + 1e-12))
    info = {'voz_media_db': round(float(10 * np.log10(np.mean(qb) + 1e-9)), 1),
            'voz_pico_db': round(float(10 * np.log10(np.max(qb) + 1e-9)), 1)}
    return out.astype(np.float32), info


# ---------------------------------------------------------------- paquete
def opener(path):
    if os.path.isdir(path):
        return lambda n: open(os.path.join(path, n), 'rb').read()
    z = zipfile.ZipFile(path)
    return z.read


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('entrada', help='ZIP exportado por la app o carpeta con manifest.json')
    ap.add_argument('salida', help='carpeta de destino (p. ej. samples/cinco-letras)')
    ap.add_argument('--informe', help='guardar el informe en JSON')
    ap.add_argument('--antes', help='carpeta donde copiar los WAV originales (para comparar)')
    ap.add_argument('--quitar-voz', action='store_true',
                    help='quitar habla y ruidos que se mueven encima de la nota (grabaciones con voz)')
    a = ap.parse_args()
    read = opener(a.entrada)
    man = json.loads(read('manifest.json'))
    os.makedirs(a.salida, exist_ok=True)
    if a.antes:
        os.makedirs(a.antes, exist_ok=True)
    out, excluded, report = [], [], []
    for s in man['samples']:
        raw = read(s['file'])
        if a.antes:
            open(os.path.join(a.antes, s['file']), 'wb').write(raw)
        x, sr = sf.read(io.BytesIO(raw), dtype='float64', always_2d=True)
        x = x[:, 0]
        kind = s['kind']
        sus = x[len(x) // 4: len(x) * 9 // 10]
        if kind == 'melodia':
            exp = s['midi']
            # La altura se busca ±1 octava alrededor del mapa, ya filtrado el retumbo
            hp = sosfiltfilt(butter(4, max(100, 0.7 * mtof(exp - 12)), 'highpass', fs=sr, output='sos'), sus)
            midi, _ = melody_pitch(hp, sr, exp)
            midi = refine_f0(hp, sr, midi)
            low = low_fraction(sus, sr, 0.8 * mtof(midi))
            hnr = hnr_db(hp, sr, [mtof(midi)], 0.8 * mtof(midi))
            meas = {'midi': int(round(midi)), 'cents': int(round((midi - round(midi)) * 100)), 'name': name(midi)}
            d = int(round(midi)) - exp
            verdict = 'ok' if d == 0 else ('octava' if d % 12 == 0 else 'distinta')
            if verdict == 'octava':
                # La grabación manda: la muestra queda con la altura que suena de verdad
                meas['octave'] = d // 12
                print(f"  {s['id']}: suena {name(midi)}, el paquete decía {name(exp)}; se guarda con la altura real")
                s = dict(s, midi=int(round(midi)))
                exp = s['midi']
                verdict = 'ok'
            qual_or_midi = midi
        else:
            exp = s['pc']
            hp = sosfiltfilt(butter(4, 40, 'highpass', fs=sr, output='sos'), sus)
            midi = f0_harmonic(hp, sr, 24, 50, H=12)
            pc = int(round(midi)) % 12
            meas = {'pc': pc, 'name': PC[pc], 'lowMidi': int(round(midi))}
            if kind == 'acorde':
                q = chord_quality(hp, sr, pc)
                meas.update(quality=q, name=f'{PC[pc]} {q}')
                qual_or_midi = q
            else:
                qual_or_midi = None
            verdict = 'ok' if pc == exp else 'distinta'
            low = low_fraction(sus, sr, 35)
            hnr = hnr_db(hp, sr, [mtof(24 + exp)], 40)
        row = {'id': s['id'], 'mapa': name(s['midi']) if kind == 'melodia' else PC[s['pc']], 'medido': meas['name'],
               'veredicto': verdict, 'ruido_grave': round(low, 2), 'armonicos_vs_ruido_db': round(hnr, 1)}
        bad = None
        if kind == 'melodia' and (low > 0.6 or hnr < 3):
            bad = 'la nota casi no se oye bajo el ruido grave (aire del fuelle, golpes o vibración del portátil)'
        elif verdict == 'distinta':
            bad = f'sonó {meas["name"]} y el mapa dice {row["mapa"]}'
        if bad is None:
            y, l0, l1, info = polish(x, sr, kind, exp, qual_or_midi)
            if y is None:
                bad = info['motivo']
            elif a.quitar_voz:
                y, iv = quitar_voz(y, sr, round(l0 * sr), round(l1 * sr), bases_de(kind, qual_or_midi if kind == 'melodia' else exp, meas), kind)
                info.update(iv)
        if bad:
            row['descartada'] = bad
            excluded.append({'id': s['id'], 'motivo': bad})
            report.append(row)
            print(f"✗ {s['id']:16s} {bad}")
            continue
        if sr != SR_OUT:
            from scipy.signal import resample_poly
            from math import gcd
            gg = gcd(SR_OUT, sr)
            y = resample_poly(y, SR_OUT // gg, sr // gg).astype(np.float32)
        sf.write(os.path.join(a.salida, s['file']), y, SR_OUT, subtype='PCM_16')
        row.update(info)
        report.append(row)
        out.append({k: v for k, v in s.items() if k not in ('loopStart', 'loopEnd', 'measured', 'verdict')} |
                   {'loopStart': round(l0, 5), 'loopEnd': round(l1, 5), 'measured': meas, 'verdict': verdict})
        print(f"✓ {s['id']:16s} {meas['name']:10s} sostenido {info['sostenido_s']:.2f}s  bucle {info['bucle_s']:.2f}s  "
              f"volumen {info['variacion_volumen_antes']:.2f}→{info['variacion_volumen_despues']:.2f}  empalme {info['empalme']:.2f}")
    # Combinar con el paquete que ya estaba en la carpeta de destino
    prev_path = os.path.join(a.salida, 'manifest.json')
    done = {o['id'] for o in out} | {e['id'] for e in excluded}
    kept = 0
    if os.path.exists(prev_path):
        prev = json.load(open(prev_path, encoding='utf-8'))
        for o in prev.get('samples', []):
            if o['id'] not in done and os.path.exists(os.path.join(a.salida, o['file'])):
                out.append(o)
                kept += 1
        for e in prev.get('excluded', []):
            if e['id'] not in done and e['id'] not in {o['id'] for o in out}:
                excluded.append(e)
    for e in excluded:  # una toma descartada no debe dejar el WAV viejo de ese botón
        f = os.path.join(a.salida, e['id'] + '.wav')
        if e['id'] not in {o['id'] for o in out} and os.path.exists(f):
            os.remove(f)
    order = {s['id']: i for i, s in enumerate(man['samples'])}
    out.sort(key=lambda o: order.get(o['id'], 10 ** 6))
    new = {'version': 1, 'tuning': man.get('tuning', 'cinco-letras'), 'sampleRate': SR_OUT,
           'created': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'recorded': man.get('created'),
           'note': man.get('note', ''), 'processing': 'tools/pulir-muestras.py: paso alto, reducción de ruido entre armónicos, '
           'sostenido aplanado, bucle con fundido de 80 ms, nivel común' + (', voz quitada' if a.quitar_voz else '') + '.', 'samples': out, 'excluded': excluded}
    with open(os.path.join(a.salida, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(new, f, ensure_ascii=False, indent=1)
    if a.informe:
        json.dump(report, open(a.informe, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f'\n{len(out) - kept} muestras pulidas' + (f' y {kept} conservadas del paquete anterior' if kept else '') +
          f' en {a.salida}; {len(excluded)} para regrabar.')


if __name__ == '__main__':
    sys.exit(main())
