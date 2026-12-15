"""Salidas del modelo → notas y golpes de la mano izquierda.
La misma lógica está en js/pitch/neural.js (el navegador); si cambias una, cambia la otra."""
import numpy as np

from comun import FRAME_SEC, LH_CLASSES, MEL_LO

UMBRALES = {'onset': 0.5, 'frame': 0.3, 'frame_solo': 0.7, 'lh': 0.5, 'lh_clase': 0.3}
MIN_FRAMES = 5      # 58 ms (u['min_frames'] lo cambia: el perfil alta usa 3 = 35 ms, para adornos rápidos)
PERFIL_MIN_FRAMES = {'alta': 3}
GAP_FRAMES = 2
LH_GAP = 8          # 93 ms entre golpes de la mano izquierda
LH_WIN = 6
LH_MAX = 52         # 0,6 s


def _peak(v, k, r=1):
    a, b = max(0, k - r), min(len(v), k + r + 1)
    return v[k] >= v[a:b].max()


def notas(frame, onset, u=UMBRALES):
    """→ lista de (inicio_s, fin_s, midi, confianza)."""
    T, N = frame.shape
    MIN = u.get('min_frames', MIN_FRAMES)
    out = []
    covered = np.zeros_like(frame, dtype=bool)
    for n in range(N):
        f, o = frame[:, n], onset[:, n]
        k = 0
        while k < T:
            if o[k] >= u['onset'] and _peak(o, k):
                s, e, gap = k, k + 1, 0
                while e < T:
                    if e - s >= MIN and o[e] >= u['onset'] and _peak(o, e):
                        break
                    gap = 0 if f[e] >= u['frame'] else gap + 1
                    if gap > GAP_FRAMES:
                        break
                    e += 1
                end = e - gap
                if end - s >= MIN:
                    out.append((s * FRAME_SEC, end * FRAME_SEC, MEL_LO + n, float(f[s:end].mean())))
                    covered[s:end, n] = True
                k = max(e, k + 1)
                continue
            k += 1
        # Notas largas sin ataque claro (ligadas)
        k = 0
        while k < T:
            if f[k] >= u['frame_solo'] and not covered[k, n]:
                e = k
                while e < T and f[e] >= u['frame'] and not covered[e, n]:
                    e += 1
                if e - k >= 2 * MIN:
                    out.append((k * FRAME_SEC, e * FRAME_SEC, MEL_LO + n, float(f[k:e].mean())))
                k = e + 1
                continue
            k += 1
    out.sort()
    return out


def umbrales_de(ck, perfil=None):
    """Umbrales de un checkpoint para un perfil de sensibilidad (como el selector de la app)."""
    u = dict((ck.get('perfiles') or {}).get(perfil) or ck.get('umbrales') or UMBRALES)
    if perfil in PERFIL_MIN_FRAMES:
        u.setdefault('min_frames', PERFIL_MIN_FRAMES[perfil])
    return u


def mano_izquierda(lh, lho, u=UMBRALES):
    """lh [T,36], lho [T] → lista de dict {start, end, kind, pc, quality, conf}."""
    T = len(lho)
    lh = lh.reshape(T, 3, 12)
    peaks = []
    for k in range(T):
        if lho[k] >= u['lh'] and _peak(lho, k, 2) and (not peaks or k - peaks[-1] >= LH_GAP):
            peaks.append(k)
    ev = []
    for i, k in enumerate(peaks):
        w = lh[k:k + LH_WIN].mean(axis=0)
        ch, pc = np.unravel_index(np.argmax(w), w.shape)
        conf = float(w[ch, pc])
        if conf < u['lh_clase']:
            continue
        lim = min(T, peaks[i + 1] if i + 1 < len(peaks) else T, k + LH_MAX)
        e = k + 1
        while e < lim and lh[e, ch, pc] >= u['lh_clase']:
            e += 1
        ev.append({'start': k * FRAME_SEC, 'end': e * FRAME_SEC, 'kind': 'bajo' if ch == 0 else 'acorde',
                   'pc': int(pc), 'quality': None if ch == 0 else LH_CLASSES[ch], 'conf': conf})
    return ev


def f1_notas(pred, ref, tol=0.05, clase=False):
    """F1 por nota: ataque a ±tol s y misma altura (o misma clase de nota si clase=True)."""
    used = set()
    tp = 0
    for p in pred:
        for j, r in enumerate(ref):
            if j in used:
                continue
            same = (p[2] - r[2]) % 12 == 0 if clase else p[2] == r[2]
            if same and abs(p[0] - r[0]) <= tol:
                used.add(j)
                tp += 1
                break
    prec = tp / len(pred) if pred else 0.0
    rec = tp / len(ref) if ref else 0.0
    return 2 * prec * rec / (prec + rec) if prec + rec else 0.0, prec, rec


def f1_bajos(pred, ref, tol=0.07):
    return f1_notas([(e['start'], 0, (e['kind'] == 'bajo') * 100 + e['pc']) for e in pred],
                    [(e['start'], 0, (e['kind'] == 'bajo') * 100 + e['pc']) for e in ref], tol)
