"""Mide un modelo con canciones reales y, opcionalmente, transcribe un audio a CSV.

Evaluar:     python ml/evaluar.py ml/runs/<fecha>/mejor.pt --reales ml/datos/reales
Transcribir: python ml/evaluar.py ml/runs/<fecha>/mejor.pt --audio cancion.mp4 [--csv salida.csv]

Como la app, primero mide la afinación de la grabación (con la red) y la compensa si se aleja de La 440.

--reales: carpeta con pares <nombre>.(mp4|wav|…) + <nombre>.csv (CSV de la app, corregido a mano) o con carpetas
<cancion>/ que tengan audio.* + real.csv (importar_correccion.py).
Reporta F1 por nota (ataque a ±80 ms, porque el CSV viene ajustado al compás; con la misma clase de nota, porque la app lleva cada nota
a la octava del teclado) y F1 de la mano izquierda (tipo y nota, ±100 ms).
"""
import argparse
import sys
import csv

import numpy as np
import torch

from afinacion import correcciones_con_red, remuestrear, velocidad
from comun import SR, cargar_audio, features
from decodificar import UMBRALES, f1_bajos, f1_notas, mano_izquierda, notas, umbrales_de
from entrenar import TOL_REAL, cargar_reales, predecir
from modelo import AcordNet

PC = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si']


def main():
    for _s in (sys.stdout, sys.stderr):  # consola de Windows: no caerse por caracteres raros
        try:
            _s.reconfigure(errors='replace')
        except Exception:
            pass
    ap = argparse.ArgumentParser()
    ap.add_argument('checkpoint')
    ap.add_argument('--reales')
    ap.add_argument('--audio')
    ap.add_argument('--csv')
    ap.add_argument('--sensibilidad', choices=['baja', 'normal', 'alta'], help='perfil de umbrales (como el selector de la app)')
    a = ap.parse_args()
    ck = torch.load(a.checkpoint, map_location='cpu')
    net = AcordNet(ck['ancho'])
    net.load_state_dict(ck['modelo'])
    u = umbrales_de(ck, a.sensibilidad)

    if a.reales:
        filas = []
        for f, ref, name in cargar_reales(a.reales):
            p = predecir(net, f, 'cpu')
            n = [(s, e, m) for s, e, m, _ in notas(p['frame'], p['onset'], u)]
            fn, pr, rc = f1_notas(n, ref['notas'], tol=TOL_REAL, clase=True)
            fb = f1_bajos(mano_izquierda(p['lh'], p['lh_onset'], u), ref['bajos'], tol=TOL_REAL + 0.02)[0] if ref['bajos'] else float('nan')
            filas.append((name, fn, pr, rc, fb))
            print(f'{name:40s} notas F1 {fn:.3f} (precisión {pr:.2f}, exhaustividad {rc:.2f}) · bajos F1 {fb:.3f}')
        if filas:
            print(f'{"PROMEDIO":40s} notas F1 {np.mean([r[1] for r in filas]):.3f} · bajos F1 {np.nanmean([r[4] for r in filas]):.3f}')

    if a.audio:
        x = cargar_audio(a.audio)

        def salidas_de(y):
            return predecir(net, features(y), 'cpu')
        cm, cl, t = correcciones_con_red(x, SR, salidas_de)
        print(f'Afinación (con la red): melodía {cm:+.1f} cents, bajos {cl:+.1f} cents (0 = sin corregir)')
        vm, vl = velocidad(cm), velocidad(cl)
        p = salidas_de(remuestrear(x, vm))
        # tiempos del audio corregido → reloj del audio original
        ns = [(s * vm, e * vm, m, c) for s, e, m, c in notas(p['frame'], p['onset'], u)]
        if cl != cm:
            p = salidas_de(remuestrear(x, vl))
        lh = [dict(ev, start=ev['start'] * vl, end=ev['end'] * vl) for ev in mano_izquierda(p['lh'], p['lh_onset'], u)]
        out = a.csv or a.audio.rsplit('.', 1)[0] + '.modelo.csv'
        with open(out, 'w', newline='') as f:
            w = csv.writer(f)
            w.writerow(['mano', 'inicio_s', 'fin_s', 'nota', 'midi', 'tipo', 'confianza'])
            for s, e, m, c in ns:
                w.writerow(['derecha', f'{s:.3f}', f'{e:.3f}', f'{PC[m % 12]}{m // 12 - 1}', m, 'nota', f'{c:.2f}'])
            for ev in lh:
                w.writerow(['izquierda', f'{ev["start"]:.3f}', f'{ev["end"]:.3f}', PC[ev['pc']] + ('m' if ev['quality'] == 'menor' else ''), '', ev['kind'], f'{ev["conf"]:.2f}'])
        print(f'{len(ns)} notas y {len(lh)} golpes de bajo → {out}')


if __name__ == '__main__':
    main()
