"""Arma un paquete de muestras (como el de "Grabar mi acordeón") a partir de una grabación larga
donde se tocan los botones uno por uno: una clase, un recorrido por las hileras, etc.

Para cada uno de los 86 sonidos del paquete de referencia (62 pitos y 24 de la mano izquierda)
busca con la red la mejor toma en la grabación: la más larga y sin otra nota encima. Si un mismo
sonido está en dos botones (p. ej. Si♭3 en afuera-2 y medio-2 cerrando), usa la misma toma.
El resultado es una carpeta con manifest.json + WAV que se pule igual que las grabaciones propias:

  python ml/muestras_de_grabacion.py grabacion.flac --modelo ml/runs/<fecha>/mejor.pt --salida ml/datos/paquete-crudo
  python tools/pulir-muestras.py ml/datos/paquete-crudo samples/<carpeta-nueva> --quitar-voz

Con --quitar-voz se limpia la voz de quien habla entre nota y nota (si no habla, no hace falta).

Solo para grabaciones con permiso de quien toca. No se guarda el nombre del archivo de origen.
"""
import argparse
import json
import os
import sys
import time

import numpy as np
import soundfile as sf
import torch

sys.path.insert(0, os.path.dirname(__file__))
from afinacion import estimar  # noqa: E402
from comun import SR, cargar_audio, features  # noqa: E402
from decodificar import mano_izquierda, notas  # noqa: E402
from entrenar import predecir  # noqa: E402
from modelo import AcordNet  # noqa: E402

PRE, POST, MAXDUR = 0.06, 0.12, 3.0   # s antes del ataque, después del final, máximo por toma


def _encima(s, e, otros):
    return sum(max(0.0, min(e, e2) - max(s - 0.15, s2)) for s2, e2 in otros)


def tomas_melodia(ns):
    """notas [(s, e, m, conf)] → {midi: [(s, e, puntaje), ...]} de mejor a peor, sin otra nota encima."""
    out = {}
    for i, (s, e, m, _) in enumerate(ns):
        enc = _encima(s, e, [(s2, e2) for j, (s2, e2, _, _) in enumerate(ns) if j != i])
        punt = min(e - s, MAXDUR) - 3 * enc
        if punt > 0:
            out.setdefault(m, []).append((s, e, punt))
    return {m: sorted(v, key=lambda t: -t[2]) for m, v in out.items()}


def tomas_bajos(lh, ns):
    """eventos de la mano izquierda → {(kind, pc): [(s, e, puntaje), ...]} de mejor a peor."""
    out = {}
    for d in lh:
        s, e = d['start'], d['end']
        enc = _encima(s, e, [(a, b) for a, b, _, _ in ns] + [(o['start'], o['end']) for o in lh if o is not d])
        punt = min(e - s, MAXDUR) - 3 * enc
        if punt > 0:
            out.setdefault((d['kind'], d['pc']), []).append((s, e, punt))
    return {k: sorted(v, key=lambda t: -t[2]) for k, v in out.items()}


def _pulir():
    """Las mismas pruebas de calidad de tools/pulir-muestras.py (nota tapada por ruido grave o voz)."""
    import importlib.util
    ruta = os.path.join(os.path.dirname(__file__), '..', 'tools', 'pulir-muestras.py')
    spec = importlib.util.spec_from_file_location('pulir', ruta)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def se_oye(P, y, kind, midi):
    """¿Pasaría el control de pulir-muestras.py? (solo melodía; los bajos casi siempre pasan)."""
    if kind != 'melodia':
        return True
    from scipy.signal import butter, sosfiltfilt
    y = y.astype(np.float64)
    sus = y[len(y) // 4: len(y) * 9 // 10]
    hp = sosfiltfilt(butter(4, max(100, 0.7 * P.mtof(midi - 12)), 'highpass', fs=SR, output='sos'), sus)
    return P.low_fraction(sus, SR, 0.8 * P.mtof(midi)) <= 0.6 and P.hnr_db(hp, SR, [P.mtof(midi)], 0.8 * P.mtof(midi)) >= 3


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('audio')
    ap.add_argument('--modelo', required=True, help='mejor.pt de la red')
    ap.add_argument('--salida', required=True, help='carpeta para el paquete crudo')
    ap.add_argument('--mapa', default='samples/cinco-letras/manifest.json',
                    help='paquete con la lista de botones y sus alturas (por defecto el publicado)')
    ap.add_argument('--sensibilidad', default='normal', choices=['baja', 'normal', 'alta'])
    ap.add_argument('--desde', default='0:00', help='mm:ss: ignorar lo anterior (p. ej. una canción de entrada)')
    ap.add_argument('--hasta', help='mm:ss: ignorar lo posterior')
    ap.add_argument('--min', type=float, default=0.4, help='duración mínima de una toma, en segundos')
    a = ap.parse_args()
    seg = lambda v: int(v.split(':')[0]) * 60 + float(v.split(':')[1])
    t0, t1 = seg(a.desde), (seg(a.hasta) if a.hasta else 1e9)

    x = cargar_audio(a.audio)
    t = estimar(x, SR)
    print(f'Grabación: {len(x) / SR / 60:.1f} min · afinación {t["cents"]:+.1f} cents')
    if abs(t['cents']) >= 10:
        print('  Ojo: el acordeón no está en La 440; las muestras quedarán con esa desviación.')
    ck = torch.load(a.modelo, map_location='cpu', weights_only=False)
    net = AcordNet(ck['ancho'])
    net.load_state_dict(ck['modelo'])
    net.eval()
    u = (ck.get('perfiles') or {}).get(a.sensibilidad) or ck['umbrales']
    p = predecir(net, features(x), 'cpu')
    ns = [n for n in notas(p['frame'], p['onset'], u) if t0 <= n[0] and n[1] <= t1]
    lh = [d for d in mano_izquierda(p['lh'], p['lh_onset'], u) if t0 <= d['start'] and d['end'] <= t1]
    print(f'La red encontró {len(ns)} notas y {len(lh)} golpes de la mano izquierda entre {a.desde} y {a.hasta or "el final"}.')
    mel, baj = tomas_melodia(ns), tomas_bajos(lh, ns)

    mapa = json.load(open(a.mapa, encoding='utf-8'))
    os.makedirs(a.salida, exist_ok=True)
    P = _pulir()
    out, faltan = [], []
    for s in mapa['samples']:
        k = s['midi'] if s['kind'] == 'melodia' else (s['kind'], s['pc'])
        cands = [t_ for t_ in (mel.get(k, []) if s['kind'] == 'melodia' else baj.get(k, [])) if t_[1] - t_[0] >= a.min]
        elegida = None
        for i, toma in enumerate(cands[:6]):  # la mejor que se oiga limpia
            a0 = max(0, int((toma[0] - PRE) * SR))
            a1 = min(len(x), int((min(toma[1], toma[0] + MAXDUR) + POST) * SR))
            y = x[a0:a1].astype(np.float32)
            if se_oye(P, y, s['kind'], s.get('midi')):
                elegida = (i, toma, y)
                break
        if not elegida:
            faltan.append(s['id'])
            continue
        i, toma, y = elegida
        y = y / (np.abs(y).max() + 1e-9) * 0.9
        sf.write(os.path.join(a.salida, s['file']), y, SR, subtype='PCM_16')
        out.append({k2: v for k2, v in s.items() if k2 in ('id', 'kind', 'btnId', 'dir', 'midi', 'pc', 'file')})
        print(f"  {s['id']:16s} toma de {toma[1] - toma[0]:.2f} s en {int(toma[0] // 60):02d}:{toma[0] % 60:05.2f}"
              + (f' (opción {i + 1})' if i else ''))
    man = {'version': 1, 'tuning': mapa.get('tuning', 'cinco-letras'), 'sampleRate': SR,
           'created': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
           'note': 'Muestras de un acordeón diatónico afinado, sacadas de una grabación tocada botón por botón.',
           'samples': out}
    json.dump(man, open(os.path.join(a.salida, 'manifest.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f'\n{len(out)} muestras en {a.salida}' + (f' · sin toma usable: {", ".join(faltan)}' if faltan else ''))


if __name__ == '__main__':
    main()
