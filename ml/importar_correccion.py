"""Partitura corregida por el maestro (MusicXML) → CSV de referencia para medir la red.

Uso:
    python ml/importar_correccion.py ml/datos/reales                 # todas las canciones
    python ml/importar_correccion.py ml/datos/reales/te-vas-de-mi    # una sola

Cada canción es una carpeta con:
    audio.*               el fragmento (m4a, mp3, wav…), para evaluar.py
    pulsos.json           los pulsos medidos en la grabación (vienen con el borrador)
    corregido.musicxml    lo que devolvió el maestro (también .xml o .mxl)
    borrador.csv          (opcional) lo que sacó la app; si está, se compara con la corrección

Escribe real.csv en la misma carpeta, con el formato del CSV de la app (lo leen leer_csv_app,
evaluar.py --reales y entrenar.py --reales).

Cómo pasa de compases a segundos: el compás n empieza en el pulso 2·(n−1) de pulsos.json y la
posición dentro del compás se reparte entre sus 2 pulsos. No depende del tempo ni del compás
(2/4 o 6/8) que escriba el maestro; solo de que no agregue ni borre compases. Si el maestro
escribió con el pulso al doble o a la mitad (la mitad o el doble de compases), se detecta y se
avisa. Las notas quedan en la rejilla de la partitura; con un pulso lento (semicorchea de más
de 160 ms) esa rejilla es gruesa frente a la tolerancia de 80 ms, y se avisa.

Mano izquierda: tres o más notas que forman un acorde mayor o menor → «acorde» con su raíz;
una nota sola → «bajo». Si junto al acorde hay una nota grave aparte (o una que no es del
acorde), se cuenta también un bajo.
"""
import argparse
import csv
import glob
import json
import os
import sys
import zipfile
import xml.etree.ElementTree as ET

import numpy as np

from comun import leer_csv_app

NOMBRES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']
PASO = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
TOL = 0.08          # igual que TOL_REAL en entrenar.py
TOL_BAJOS = 0.10


# ---------------------------------------------------------------- MusicXML

def leer_xml(ruta):
    """Devuelve la raíz del MusicXML (descomprime .mxl)."""
    if ruta.lower().endswith('.mxl'):
        with zipfile.ZipFile(ruta) as z:
            nombre = None
            if 'META-INF/container.xml' in z.namelist():
                c = ET.fromstring(z.read('META-INF/container.xml'))
                rf = c.find('.//{*}rootfile')
                if rf is not None:
                    nombre = rf.get('full-path')
            if not nombre:
                nombre = next(n for n in z.namelist() if n.lower().endswith(('.xml', '.musicxml')) and not n.startswith('META-INF'))
            return ET.fromstring(z.read(nombre))
    return ET.parse(ruta).getroot()


def _int(el, tag, defecto=None):
    x = el.find(tag)
    return int(float(x.text)) if x is not None and x.text else defecto


def eventos_de(raiz):
    """→ (eventos, n_compases, avisos). Evento: dict(parte, pentagrama, compas (desde 0),
    pos (fracción del compás), fin_pos, midis)."""
    if raiz.tag.endswith('score-timewise'):
        raise SystemExit('El archivo es MusicXML «timewise». Pídale al maestro que exporte MusicXML normal desde Finale.')
    avisos = []
    eventos = []
    n_comp = 0
    for ip, parte in enumerate(raiz.findall('part')):
        div, beats, beat_type = 1, 2, 4
        compases = parte.findall('measure')
        n_comp = max(n_comp, len(compases))
        ultimo = {}  # por pentágrama: el último evento, para unir notas de acorde
        ligadas = {}  # (pentagrama, midi) → evento que sigue sonando por una ligadura
        for k, m in enumerate(compases):
            if k == 0 and m.get('implicit') == 'yes':
                avisos.append('El primer compás es una anacrusa. Si el maestro la agregó, los tiempos quedan corridos: revísalo.')
            at = m.find('attributes')
            if at is not None:
                div = _int(at, 'divisions', div)
                t = at.find('time')
                if t is not None and t.find('beats') is not None:
                    beats = sum(int(b) for b in t.find('beats').text.split('+'))
                    beat_type = int(t.find('beat-type').text)
            largo = beats * 4 / beat_type * div  # en divisiones
            cur = 0.0
            ult_inicio = 0.0
            for el in m:
                if el.tag == 'backup':
                    cur -= _int(el, 'duration', 0)
                elif el.tag == 'forward':
                    cur += _int(el, 'duration', 0)
                elif el.tag == 'note':
                    dur = _int(el, 'duration', 0)
                    es_acorde = el.find('chord') is not None
                    inicio = ult_inicio if es_acorde else cur
                    if not es_acorde:
                        ult_inicio = cur
                        cur += dur
                    if el.find('grace') is not None or el.find('cue') is not None or el.find('rest') is not None:
                        continue
                    p = el.find('pitch')
                    if p is None:
                        continue
                    alt = p.find('alter')
                    midi = 12 * (int(p.find('octave').text) + 1) + PASO[p.find('step').text] + (round(float(alt.text)) if alt is not None and alt.text else 0)
                    st = _int(el, 'staff', 1)
                    tipos_lig = {t.get('type') for t in el.findall('tie')}
                    clave = (ip, st, midi)
                    if 'stop' in tipos_lig and clave in ligadas:
                        ev = ligadas[clave]  # la nota sigue sonando: solo se alarga
                        ev['fin'] = (k, (inicio + dur) / largo)
                        if 'start' not in tipos_lig:
                            del ligadas[clave]
                        continue
                    pos = inicio / largo
                    ev = ultimo.get((ip, st))
                    if ev is not None and ev['compas'] == k and abs(ev['pos'] - pos) < 1e-9:
                        ev['midis'].append(midi)
                        ev['fin'] = max(ev['fin'], (k, (inicio + dur) / largo))
                    else:
                        ev = {'parte': ip, 'pentagrama': st, 'compas': k, 'pos': pos, 'fin': (k, (inicio + dur) / largo), 'midis': [midi]}
                        eventos.append(ev)
                        ultimo[(ip, st)] = ev
                    if 'start' in tipos_lig:
                        ligadas[clave] = ev
    return eventos, n_comp, avisos


def mano_de(eventos):
    """Asigna la mano: dos partes → la primera es la derecha; una parte con dos pentagramas →
    el de arriba es la derecha."""
    partes = sorted({e['parte'] for e in eventos})
    for e in eventos:
        if len(partes) >= 2:
            e['mano'] = 'derecha' if e['parte'] == partes[0] else 'izquierda'
        else:
            e['mano'] = 'derecha' if e['pentagrama'] == 1 else 'izquierda'
    return eventos


def izquierda(midis):
    """Notas simultáneas de la mano izquierda → [(tipo, cifrado)]."""
    ms = sorted(set(midis))
    pcs = {m % 12 for m in ms}
    out = []
    raiz = None
    if len(pcs) >= 3:
        for r in sorted(pcs, key=lambda r: [m % 12 for m in ms].index(r)):
            if (r + 7) % 12 in pcs and ((r + 4) % 12 in pcs or (r + 3) % 12 in pcs):
                raiz, menor = r, (r + 4) % 12 not in pcs
                break
    if raiz is None:
        return [('bajo', NOMBRES[ms[0] % 12])]
    out.append(('acorde', NOMBRES[raiz] + ('m' if menor else '')))
    triada = {raiz, (raiz + 7) % 12, (raiz + (3 if menor else 4)) % 12}
    fuera = [m for m in ms if m % 12 not in triada]
    if fuera:
        out.append(('bajo', NOMBRES[fuera[0] % 12]))
    elif len(ms) >= 2 and ms[1] - ms[0] >= 8:  # nota grave aparte (bajo + acorde a la vez)
        out.append(('bajo', NOMBRES[ms[0] % 12]))
    return out


# ---------------------------------------------------------------- tiempo

def reloj(pulsos, ppc):
    b = np.asarray(pulsos, float)
    idx = np.arange(len(b))
    per0, per1 = b[1] - b[0], b[-1] - b[-2]

    def t(compas, frac):
        x = ppc * compas + ppc * frac
        if x < 0:
            return b[0] + x * per0
        if x > idx[-1]:
            return b[-1] + (x - idx[-1]) * per1
        return float(np.interp(x, idx, b))
    return t


# ---------------------------------------------------------------- comparación

def comparar(pred, ref):
    from decodificar import f1_bajos, f1_notas
    fn, pn, rn = f1_notas(pred['notas'], ref['notas'], tol=TOL, clase=True)
    fb, pb, rb = f1_bajos(pred['bajos'], ref['bajos'], tol=TOL_BAJOS) if ref['bajos'] else (float('nan'),) * 3
    return fn, pn, rn, fb, pb, rb


# ---------------------------------------------------------------- principal

def importar(carpeta, ppc_forzado=None):
    xml = next((p for e in ('corregido.musicxml', 'corregido.xml', 'corregido.mxl') for p in [os.path.join(carpeta, e)] if os.path.exists(p)), None)
    if not xml:
        return None
    pul = json.load(open(os.path.join(carpeta, 'pulsos.json'), encoding='utf-8'))
    eventos, n_comp, avisos = eventos_de(leer_xml(xml))
    mano_de(eventos)
    esperado = pul['compases']
    ppc = pul.get('pulsos_por_compas', 2)
    if ppc_forzado:
        ppc = ppc_forzado
    elif n_comp and abs(n_comp / esperado - 0.5) < 0.15:
        ppc = 4
        avisos.append(f'Hay {n_comp} compases y el borrador tenía {esperado}: se toma el pulso a la mitad (4 pulsos por compás).')
    elif n_comp and abs(n_comp / esperado - 2) < 0.3:
        ppc = 1
        avisos.append(f'Hay {n_comp} compases y el borrador tenía {esperado}: se toma el pulso al doble (1 pulso por compás).')
    elif n_comp != esperado:
        avisos.append(f'Hay {n_comp} compases y el borrador tenía {esperado}. Si el maestro agregó o borró compases, los tiempos quedan corridos.')
    t_de = reloj(pul['pulsos_s'], ppc)

    gruesa = 0.5 * np.median(np.diff(pul['pulsos_s'])) * 2 / ppc / 4  # media semicorchea del compás del maestro
    if gruesa > TOL:
        avisos.append(f'El pulso es lento: media semicorchea dura {gruesa * 1000:.0f} ms, más que la tolerancia de {TOL * 1000:.0f} ms. '
                      'Si el maestro escribió fusas, bien; si no, algunas notas pueden quedar fuera de tolerancia.')

    filas = []
    for e in sorted(eventos, key=lambda e: (e['compas'], e['pos'])):
        t0 = t_de(e['compas'], e['pos'])
        t1 = max(t_de(*e['fin']), t0 + 0.03)
        if e['mano'] == 'derecha':
            for mi in sorted(set(e['midis'])):
                filas.append(['derecha', f'{t0:.3f}', f'{t1:.3f}', f'{NOMBRES[mi % 12]}{mi // 12 - 1}', 'nota', e['compas'] + 1])
        else:
            for tipo, cif in izquierda(e['midis']):
                filas.append(['izquierda', f'{t0:.3f}', f'{t1:.3f}', cif, tipo, e['compas'] + 1])

    salida = os.path.join(carpeta, 'real.csv')
    with open(salida, 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['mano', 'inicio_grabacion_s', 'fin_grabacion_s', 'cifrado_grabacion', 'tipo', 'compas'])
        w.writerows(filas)

    nombre = os.path.basename(os.path.normpath(carpeta))
    nd = sum(r[0] == 'derecha' for r in filas)
    ni = len(filas) - nd
    print(f'\n{nombre}: {nd} notas y {ni} golpes de bajo → {salida}')
    for a in avisos:
        print('  aviso:', a)
    res = None
    borrador = os.path.join(carpeta, 'borrador.csv')
    if os.path.exists(borrador):
        res = comparar(leer_csv_app(borrador), leer_csv_app(salida))
        fn, pn, rn, fb, pb, rb = res
        print(f'  borrador de la app vs. maestro: notas F1 {fn:.2f} (precisión {pn:.2f}, exhaustividad {rn:.2f})'
              f' · bajos F1 {fb:.2f} (precisión {pb:.2f}, exhaustividad {rb:.2f})')
    return nombre, res


def main():
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(errors='replace')
        except Exception:
            pass
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('carpetas', nargs='+', help='carpeta de una canción, o la carpeta que las contiene')
    ap.add_argument('--pulsos-por-compas', type=int, choices=[1, 2, 4], help='forzar cuántos pulsos medidos ocupa cada compás del maestro')
    a = ap.parse_args()
    canciones = []
    for c in a.carpetas:
        if os.path.exists(os.path.join(c, 'pulsos.json')):
            canciones.append(c)
        else:
            canciones += sorted(os.path.dirname(p) for p in glob.glob(os.path.join(c, '*', 'pulsos.json')))
    resultados = [r for c in canciones for r in [importar(c, a.pulsos_por_compas)] if r]
    faltan = [os.path.basename(c) for c in canciones if not any(os.path.exists(os.path.join(c, e)) for e in ('corregido.musicxml', 'corregido.xml', 'corregido.mxl'))]
    if faltan:
        print('\nSin corrección todavía:', ', '.join(faltan))
    con = [r for _, r in resultados if r]
    if len(con) > 1:
        print(f'\nPROMEDIO del borrador de la app ({len(con)} canciones): notas F1 {np.mean([r[0] for r in con]):.2f}'
              f' (exhaustividad {np.mean([r[2] for r in con]):.2f}) · bajos F1 {np.nanmean([r[3] for r in con]):.2f}')


if __name__ == '__main__':
    main()
