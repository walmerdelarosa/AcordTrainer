"""Entrena AcordNet con mezclas sintéticas hechas de tus muestras reales.

Uso típico (GPU), seguir desde un modelo ya entrenado (lo recomendado, ver ml/README.md):
  python ml/entrenar.py --paquete samples/cinco-letras --voces ml/datos/voces --percusion ml/datos/percusion \
      --continuar ml/runs/<fecha>/mejor.pt --lr 1e-3 --pasos 40000
Opcional: --reales ml/datos/reales  (pares video/audio + CSV corregido, para medir con música de verdad)
          --distractores CARPETA    (pistas sin acordeón: guitarra, bajo… que el modelo debe ignorar)

Se valida con dos conjuntos sintéticos: el normal y uno difícil (voz fuerte + guitarra o bajo
eléctrico siempre), que es donde la red pierde notas. Al final busca tres juegos de umbrales
(sensibilidad baja, normal y alta) para que la app los ofrezca sin volver a entrenar.

Guarda en ml/runs/<fecha>/: mejor.pt (mejor validación), ultimo.pt y registro.csv.
"""
import argparse
import warnings
import csv
import glob
import json
import math
import os
import re
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import DataLoader, IterableDataset, get_worker_info

from afinacion import a_la_440
from comun import SR, cargar_audio, features, features_torch, leer_csv_app
from decodificar import UMBRALES, f1_bajos, f1_notas, mano_izquierda, notas
from modelo import AcordNet
from sintetizar import VERSION_AUMENTOS, Generador

# Los tiempos del CSV de la app están ajustados a la rejilla del compás: más tolerancia
TOL_REAL = 0.08
PESOS = {'frame': 2.0, 'onset': 8.0, 'lh': 4.0, 'lh_onset': 8.0}


class Mezclas(IterableDataset):
    def __init__(self, a, seed):
        self.a, self.seed = a, seed

    def __iter__(self):
        w = get_worker_info()
        seed = self.seed + (w.id if w else 0) * 7919 + int(time.time()) % 100000
        g = Generador(self.a.paquete, self.a.voces, self.a.percusion, seg=self.a.seg, seed=seed, distractores=self.a.distractores)
        while True:
            x, y, _ = g.ejemplo()
            # solo el audio: los rasgos se calculan en la GPU (features_torch), que es mucho más rápido
            yield torch.from_numpy(x), {k: torch.from_numpy(v) for k, v in y.items()}


def perdida(out, y):
    tot, partes = 0, {}
    for k, w in PESOS.items():
        l = F.binary_cross_entropy_with_logits(out[k].float(), y[k], pos_weight=torch.tensor(w, device=y[k].device))
        partes[k] = l.item()
        tot = tot + l
    return tot, partes


@torch.no_grad()
def predecir(net, feats, dev):
    net.eval()
    o = net(torch.from_numpy(feats)[None].to(dev))
    return {k: torch.sigmoid(v[0].float()).cpu().numpy() for k, v in o.items()}


def _fb(p, r, beta):
    b2 = beta * beta
    return (1 + b2) * p * r / (b2 * p + r) if p + r else 0.0


def medir(preds, refs, u, clase=False, tol=0.05, beta=1.0, partes=('notas', 'bajos')):
    """→ dict con F-beta, precisión y exhaustividad medias de notas y de bajos."""
    acc = {k: [] for k in ('fn', 'pn', 'rn', 'fb', 'pb', 'rb')}
    for p, r in zip(preds, refs):
        if 'notas' in partes:
            n = notas(p['frame'], p['onset'], u)
            _, pr, rc = f1_notas([(a, b, m) for a, b, m, _ in n], r['notas'], tol=tol, clase=clase)
            acc['fn'].append(_fb(pr, rc, beta)); acc['pn'].append(pr); acc['rn'].append(rc)
        if 'bajos' in partes and r['bajos']:
            _, pr, rc = f1_bajos(mano_izquierda(p['lh'], p['lh_onset'], u), r['bajos'], tol=tol + 0.02)
            acc['fb'].append(_fb(pr, rc, beta)); acc['pb'].append(pr); acc['rb'].append(rc)
    return {k: float(np.mean(v)) if v else float('nan') for k, v in acc.items()}


def puntuar(preds, refs, u, clase=False, tol=0.05):
    m = medir(preds, refs, u, clase=clase, tol=tol)
    return m['fn'], m['fb']


# Perfiles de sensibilidad para la app: beta < 1 premia la precisión, beta > 1 la exhaustividad
PERFILES = {'normal': 1.0, 'baja': 0.5, 'alta': 2.0}  # normal primero: sirve de punto de partida
REJILLAS = {'onset': [0.2, 0.3, 0.4, 0.5, 0.6, 0.7], 'frame': [0.15, 0.2, 0.3, 0.4, 0.5], 'frame_solo': [0.4, 0.5, 0.6, 0.7, 0.8],
            'lh': [0.3, 0.4, 0.5, 0.6, 0.7], 'lh_clase': [0.2, 0.3, 0.4]}


def buscar_umbrales(preds, refs, beta=1.0, base=None):
    """Barrido por coordenadas (dos vueltas) que maximiza F-beta en la validación."""
    u = dict(base or UMBRALES)
    for _ in range(2):
        for key, grid in REJILLAS.items():
            lh = key.startswith('lh')
            best = None
            for v in grid:
                m = medir(preds, refs, dict(u, **{key: v}), beta=beta, partes=('bajos',) if lh else ('notas',))
                sc = m['fb'] if lh else m['fn']
                if best is None or sc > best[0] + 1e-9:
                    best = (sc, v)
            u[key] = best[1]
    if u['frame_solo'] < u['frame']:
        u['frame_solo'] = u['frame']
    return u


AUDIO_EXT = ('.wav', '.mp3', '.m4a', '.mp4', '.webm', '.mov', '.ogg', '.flac')


def pares_reales(carpeta):
    """→ [(csv, audio, nombre)]. Acepta pares sueltos (<nombre>.csv + <nombre>.mp4) y carpetas por
    canción con real.csv + audio.* (las que arma importar_correccion.py)."""
    pares = []
    for c in sorted(glob.glob(os.path.join(carpeta, '*.csv'))):
        base = c[:-4]
        audio = next((base + e for e in AUDIO_EXT if os.path.exists(base + e)), None)
        if audio:
            pares.append((c, audio, os.path.basename(base)))
    for c in sorted(glob.glob(os.path.join(carpeta, '*', 'real.csv'))):
        d = os.path.dirname(c)
        audio = next((os.path.join(d, 'audio' + e) for e in AUDIO_EXT if os.path.exists(os.path.join(d, 'audio' + e))), None)
        if audio:
            pares.append((c, audio, os.path.basename(d)))
    return pares


def cargar_reales(carpeta):
    pares = []
    for c, audio, nombre in pares_reales(carpeta):
        # Igual que la app: se corrige la afinación de la grabación y la referencia se lleva
        # al reloj del audio corregido (t / velocidad).
        x, _, v = a_la_440(cargar_audio(audio), SR)
        ref = leer_csv_app(c)
        ref['notas'] = [(a / v, b / v, m) for a, b, m in ref['notas']]
        ref['bajos'] = [dict(e, start=e['start'] / v) for e in ref['bajos']]
        pares.append((features(x), ref, nombre))
    return pares


def main():
    for _s in (sys.stdout, sys.stderr):  # consola de Windows: no caerse por caracteres raros
        try:
            _s.reconfigure(errors='replace')
        except Exception:
            pass
    # con precisión mixta, los primeros pasos pueden saltarse; el aviso de PyTorch es inofensivo
    warnings.filterwarnings('ignore', message=re.escape('Detected call of `lr_scheduler.step()`'))
    ap = argparse.ArgumentParser()
    ap.add_argument('--paquete', required=True, help='carpeta samples/cinco-letras o el ZIP exportado por la app; varios acordeones separados por coma (samples/cinco-letras,samples/cinco-letras-afinado)')
    ap.add_argument('--voces', help='carpeta con pistas de voz (separar_voces.py)')
    ap.add_argument('--percusion', help='carpeta con pistas de percusión (separar_voces.py)')
    ap.add_argument('--distractores', help='carpeta con pistas sin acordeón (guitarra, bajo…) que el modelo debe ignorar')
    ap.add_argument('--reales', help='carpeta con audios/videos y su CSV corregido (mismo nombre)')
    ap.add_argument('--salida', default=os.path.join('ml', 'runs', time.strftime('%Y%m%d-%H%M')))
    ap.add_argument('--pasos', type=int, default=40000)
    ap.add_argument('--lote', type=int, default=16)
    ap.add_argument('--seg', type=float, default=6.0)
    ap.add_argument('--ancho', type=int, default=16)
    ap.add_argument('--lr', type=float, default=2e-3)
    ap.add_argument('--trabajadores', type=int, default=max(1, min(8, (os.cpu_count() or 2) - 1)))
    ap.add_argument('--validar-cada', type=int, default=1000)
    ap.add_argument('--n-val', type=int, default=120)
    ap.add_argument('--continuar', help='checkpoint .pt para seguir entrenando (se recomienda --lr 1e-3)')
    ap.add_argument('--paciencia', type=int, default=0,
                    help='para si la validación no mejora en tantas validaciones seguidas (0 = nunca)')
    a = ap.parse_args()

    dev = 'cuda' if torch.cuda.is_available() else 'cpu'
    print(f'Dispositivo: {dev}' + (f' ({torch.cuda.get_device_name(0)})' if dev == 'cuda' else ' — sin GPU será lento'))
    torch.backends.cudnn.benchmark = True  # las mezclas tienen siempre el mismo tamaño
    os.makedirs(a.salida, exist_ok=True)
    ck0 = torch.load(a.continuar, map_location=dev) if a.continuar else None
    if ck0:
        a.ancho = ck0.get('ancho', a.ancho)
    net = AcordNet(a.ancho).to(dev)
    if ck0:
        net.load_state_dict(ck0['modelo'])
        print(f'Sigue desde {a.continuar} (paso {ck0.get("paso")}, ancho {a.ancho})')
    print(f'Parámetros: {sum(p.numel() for p in net.parameters()):,}')

    gval = Generador(a.paquete, a.voces, a.percusion, seg=a.seg, seed=999, distractores=a.distractores)
    gdif = Generador(a.paquete, a.voces, a.percusion, seg=a.seg, seed=998, distractores=a.distractores, dificil=True)
    print(f'Paquete: {gval.resumen()} · voces: {len(gval.voces)} pistas · percusión: {len(gval.perc)} pistas'
          f' · distractores: {len(gval.distr)} pistas')
    if not gval.voces:
        print('AVISO: sin pistas de voz el modelo no aprenderá a ignorar el canto (ver separar_voces.py).')
    val = [gval.ejemplo() for _ in range(a.n_val)]
    val_feats = [features(x) for x, _, _ in val]
    val_refs = [r for _, _, r in val]
    dif = [gdif.ejemplo() for _ in range(a.n_val // 2)]
    dif_feats = [features(x) for x, _, _ in dif]
    dif_refs = [r for _, _, r in dif]
    reales = cargar_reales(a.reales) if a.reales else []
    if reales:
        print(f'Validación real: {len(reales)} canciones')

    dl = DataLoader(Mezclas(a, 1), batch_size=a.lote, num_workers=a.trabajadores, persistent_workers=a.trabajadores > 0,
                    prefetch_factor=4 if a.trabajadores else None, pin_memory=dev == 'cuda')
    opt = torch.optim.AdamW(net.parameters(), lr=a.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1, (s + 1) / 500) * 0.5 * (1 + math.cos(math.pi * min(1, s / a.pasos))))
    scaler = torch.amp.GradScaler(enabled=dev == 'cuda')
    log = open(os.path.join(a.salida, 'registro.csv'), 'a', newline='')
    wlog = csv.writer(log)
    wlog.writerow(['paso', 'perdida', 'f1_notas_val', 'f1_bajos_val', 'f1_notas_dificil', 'exhaust_notas_dificil',
                   'f1_notas_real_clase', 'f1_bajos_real', 'seg'])
    best, t0, run, sin_mejora = -1, time.time(), [], 0

    for paso, (x, y) in enumerate(dl, 1):
        net.train()
        with torch.no_grad():
            x = features_torch(x.to(dev, non_blocking=True))
        y = {k: v.to(dev, non_blocking=True) for k, v in y.items()}
        with torch.autocast(device_type=dev, dtype=torch.float16, enabled=dev == 'cuda'):
            out = net(x)
        loss, _ = perdida(out, y)
        opt.zero_grad(set_to_none=True)
        scaler.scale(loss).backward()
        scaler.unscale_(opt)
        torch.nn.utils.clip_grad_norm_(net.parameters(), 3.0)
        scaler.step(opt)
        scaler.update()
        sched.step()
        run.append(loss.item())
        if paso % 100 == 0:
            el = time.time() - t0
            falta = el / paso * (a.pasos - paso)
            print(f'paso {paso:>6} · pérdida {np.mean(run[-100:]):.4f} · {el:.0f} s · faltan ~{falta / 3600:.1f} h', flush=True)
        if paso % a.validar_cada == 0 or paso == a.pasos:
            preds = [predecir(net, f, dev) for f in val_feats]
            fn, fb = puntuar(preds, val_refs, UMBRALES)
            md = medir([predecir(net, f, dev) for f in dif_feats], dif_refs, UMBRALES, partes=('notas',))
            rn = rb = float('nan')
            if reales:
                rp = [predecir(net, f, dev) for f, _, _ in reales]
                rn, rb = puntuar(rp, [r for _, r, _ in reales], UMBRALES, clase=True, tol=TOL_REAL)
            print(f'  validación: F1 notas {fn:.3f} · F1 bajos {fb:.3f} · difícil: F1 notas {md["fn"]:.3f}'
                  f' (exhaustividad {md["rn"]:.2f})' + (f' · real: notas {rn:.3f}, bajos {rb:.3f}' if reales else ''), flush=True)
            wlog.writerow([paso, f'{np.mean(run[-a.validar_cada:]):.5f}', f'{fn:.4f}', f'{fb:.4f}', f'{md["fn"]:.4f}', f'{md["rn"]:.4f}',
                           f'{rn:.4f}', f'{rb:.4f}', int(time.time() - t0)])
            log.flush()
            # Sin canciones reales anotadas, el difícil pesa igual que el normal en las notas
            score = (rn + rb) / 2 if reales and not math.isnan(rb) else ((fn + md['fn']) / 2 + fb) / 2
            ck = {'modelo': net.state_dict(), 'ancho': a.ancho, 'paso': paso,
                  'val': {'notas': fn, 'bajos': fb, 'dificil_notas': md['fn'], 'dificil_exhaustividad': md['rn'], 'real_notas': rn, 'real_bajos': rb},
                  'paquete': gval.resumen(), 'voces': len(gval.voces), 'aumentos': VERSION_AUMENTOS,
                  'desde': a.continuar}
            torch.save(ck, os.path.join(a.salida, 'ultimo.pt'))
            if score > best:
                best, sin_mejora = score, 0
                torch.save(ck, os.path.join(a.salida, 'mejor.pt'))
            else:
                sin_mejora += 1
                if a.paciencia and sin_mejora >= a.paciencia:
                    print(f'  {sin_mejora} validaciones sin mejorar: se detiene aquí.', flush=True)
                    break
        if paso >= a.pasos:
            break

    # Umbrales finales con el mejor modelo: tres perfiles de sensibilidad (normal + difícil juntos)
    print('Buscando umbrales para las sensibilidades baja, normal y alta (unos minutos)…', flush=True)
    ck = torch.load(os.path.join(a.salida, 'mejor.pt'), map_location=dev)
    net.load_state_dict(ck['modelo'])
    preds = [predecir(net, f, dev) for f in val_feats + dif_feats]
    refs = val_refs + dif_refs
    ck['perfiles'] = {}
    for nombre, beta in PERFILES.items():
        u = buscar_umbrales(preds, refs, beta=beta, base=ck['perfiles'].get('normal'))
        m = medir(preds, refs, u)
        ck['perfiles'][nombre] = u
        print(f'  {nombre:6s}: notas F1 {m["fn"]:.3f} (precisión {m["pn"]:.2f}, exhaustividad {m["rn"]:.2f}) · bajos F1 {m["fb"]:.3f} · {json.dumps(u)}')
    ck['umbrales'] = ck['perfiles']['normal']
    fn, fb = puntuar(preds[:len(val_feats)], val_refs, ck['umbrales'])
    md = medir(preds[len(val_feats):], dif_refs, ck['umbrales'], partes=('notas',))
    ck['val_umbrales'] = {'notas': fn, 'bajos': fb, 'dificil_notas': md['fn']}
    torch.save(ck, os.path.join(a.salida, 'mejor.pt'))
    print(f'Listo. Mejor modelo (paso {ck["paso"]}): F1 notas {fn:.3f}, F1 bajos {fb:.3f}, F1 notas difícil {md["fn"]:.3f}')
    print(f'Exporta con: python ml/exportar.py {os.path.join(a.salida, "mejor.pt")}')


if __name__ == '__main__':
    main()
