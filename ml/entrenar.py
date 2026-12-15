"""Entrena AcordNet con mezclas sintéticas hechas de tus muestras reales.

Uso típico (GPU):
  python ml/entrenar.py --paquete samples/cinco-letras --voces ml/datos/voces --percusion ml/datos/percusion
Opcional: --reales ml/datos/reales  (pares video/audio + CSV corregido, para medir con música de verdad)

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
from comun import SR, cargar_audio, features, leer_csv_app
from decodificar import UMBRALES, f1_bajos, f1_notas, mano_izquierda, notas
from modelo import AcordNet
from sintetizar import Generador

# Los tiempos del CSV de la app están ajustados a la rejilla del compás: más tolerancia
TOL_REAL = 0.08
PESOS = {'frame': 2.0, 'onset': 8.0, 'lh': 4.0, 'lh_onset': 8.0}


class Mezclas(IterableDataset):
    def __init__(self, a, seed):
        self.a, self.seed = a, seed

    def __iter__(self):
        w = get_worker_info()
        seed = self.seed + (w.id if w else 0) * 7919 + int(time.time()) % 100000
        g = Generador(self.a.paquete, self.a.voces, self.a.percusion, seg=self.a.seg, seed=seed)
        while True:
            x, y, _ = g.ejemplo()
            yield torch.from_numpy(features(x)), {k: torch.from_numpy(v) for k, v in y.items()}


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


def puntuar(preds, refs, u, clase=False, tol=0.05):
    fn, fb = [], []
    for p, r in zip(preds, refs):
        n = notas(p['frame'], p['onset'], u)
        fn.append(f1_notas([(a, b, m) for a, b, m, _ in n], r['notas'], tol=tol, clase=clase)[0])
        if r['bajos']:
            fb.append(f1_bajos(mano_izquierda(p['lh'], p['lh_onset'], u), r['bajos'], tol=tol + 0.02)[0])
    return float(np.mean(fn)), float(np.mean(fb)) if fb else float('nan')


def buscar_umbrales(preds, refs):
    """Barrido sencillo de umbrales sobre la validación."""
    u = dict(UMBRALES)
    for key, grid in (('onset', [0.3, 0.4, 0.5, 0.6, 0.7]), ('frame', [0.2, 0.3, 0.4, 0.5]), ('lh', [0.3, 0.4, 0.5, 0.6, 0.7]), ('lh_clase', [0.2, 0.3, 0.4])):
        best = None
        for v in grid:
            t = dict(u, **{key: v})
            fn, fb = puntuar(preds, refs, t)
            s = fb if key.startswith('lh') else fn
            if best is None or s > best[0]:
                best = (s, v)
        u[key] = best[1]
    return u


def cargar_reales(carpeta):
    pares = []
    for c in sorted(glob.glob(os.path.join(carpeta, '*.csv'))):
        base = c[:-4]
        audio = next((base + e for e in ('.wav', '.mp3', '.m4a', '.mp4', '.webm', '.mov', '.ogg', '.flac') if os.path.exists(base + e)), None)
        if audio:
            # Igual que la app: se corrige la afinación de la grabación y la referencia se lleva
            # al reloj del audio corregido (t / velocidad).
            x, _, v = a_la_440(cargar_audio(audio), SR)
            ref = leer_csv_app(c)
            ref['notas'] = [(a / v, b / v, m) for a, b, m in ref['notas']]
            ref['bajos'] = [dict(e, start=e['start'] / v) for e in ref['bajos']]
            pares.append((features(x), ref, os.path.basename(base)))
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
    ap.add_argument('--paquete', required=True, help='carpeta samples/cinco-letras o el ZIP exportado por la app')
    ap.add_argument('--voces', help='carpeta con pistas de voz (separar_voces.py)')
    ap.add_argument('--percusion', help='carpeta con pistas de percusión (separar_voces.py)')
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
    ap.add_argument('--continuar', help='checkpoint .pt para seguir entrenando')
    a = ap.parse_args()

    dev = 'cuda' if torch.cuda.is_available() else 'cpu'
    print(f'Dispositivo: {dev}' + (f' ({torch.cuda.get_device_name(0)})' if dev == 'cuda' else ' — sin GPU será lento'))
    os.makedirs(a.salida, exist_ok=True)
    net = AcordNet(a.ancho).to(dev)
    if a.continuar:
        ck = torch.load(a.continuar, map_location=dev)
        net.load_state_dict(ck['modelo'])
    print(f'Parámetros: {sum(p.numel() for p in net.parameters()):,}')

    gval = Generador(a.paquete, a.voces, a.percusion, seg=a.seg, seed=999)
    print(f'Paquete: {gval.p.resumen()} · voces: {len(gval.voces)} pistas · percusión: {len(gval.perc)} pistas')
    if not gval.voces:
        print('AVISO: sin pistas de voz el modelo no aprenderá a ignorar el canto (ver separar_voces.py).')
    val = [gval.ejemplo() for _ in range(a.n_val)]
    val_feats = [features(x) for x, _, _ in val]
    val_refs = [r for _, _, r in val]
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
    wlog.writerow(['paso', 'perdida', 'f1_notas_val', 'f1_bajos_val', 'f1_notas_real_clase', 'f1_bajos_real', 'seg'])
    best, t0, run = -1, time.time(), []

    for paso, (x, y) in enumerate(dl, 1):
        net.train()
        x = x.to(dev, non_blocking=True)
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
            print(f'paso {paso:>6} · pérdida {np.mean(run[-100:]):.4f} · {time.time() - t0:.0f} s', flush=True)
        if paso % a.validar_cada == 0 or paso == a.pasos:
            preds = [predecir(net, f, dev) for f in val_feats]
            fn, fb = puntuar(preds, val_refs, UMBRALES)
            rn = rb = float('nan')
            if reales:
                rp = [predecir(net, f, dev) for f, _, _ in reales]
                rn, rb = puntuar(rp, [r for _, r, _ in reales], UMBRALES, clase=True, tol=TOL_REAL)
            print(f'  validación: F1 notas {fn:.3f} · F1 bajos {fb:.3f}' + (f' · real: notas {rn:.3f}, bajos {rb:.3f}' if reales else ''), flush=True)
            wlog.writerow([paso, f'{np.mean(run[-a.validar_cada:]):.5f}', f'{fn:.4f}', f'{fb:.4f}', f'{rn:.4f}', f'{rb:.4f}', int(time.time() - t0)])
            log.flush()
            score = (rn + rb) / 2 if reales and not math.isnan(rb) else (fn + fb) / 2
            ck = {'modelo': net.state_dict(), 'ancho': a.ancho, 'paso': paso, 'val': {'notas': fn, 'bajos': fb, 'real_notas': rn, 'real_bajos': rb},
                  'paquete': gval.p.resumen(), 'voces': len(gval.voces)}
            torch.save(ck, os.path.join(a.salida, 'ultimo.pt'))
            if score > best:
                best = score
                torch.save(ck, os.path.join(a.salida, 'mejor.pt'))
        if paso >= a.pasos:
            break

    # Umbrales finales con el mejor modelo
    ck = torch.load(os.path.join(a.salida, 'mejor.pt'), map_location=dev)
    net.load_state_dict(ck['modelo'])
    preds = [predecir(net, f, dev) for f in val_feats]
    ck['umbrales'] = buscar_umbrales(preds, val_refs)
    fn, fb = puntuar(preds, val_refs, ck['umbrales'])
    ck['val_umbrales'] = {'notas': fn, 'bajos': fb}
    torch.save(ck, os.path.join(a.salida, 'mejor.pt'))
    print(f'Listo. Mejor modelo (paso {ck["paso"]}): F1 notas {fn:.3f}, F1 bajos {fb:.3f} con umbrales {json.dumps(ck["umbrales"])}')
    print(f'Exporta con: python ml/exportar.py {os.path.join(a.salida, "mejor.pt")}')


if __name__ == '__main__':
    main()
