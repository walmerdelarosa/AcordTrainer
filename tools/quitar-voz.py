"""Quita la voz (habla, ruidos que se mueven) de un paquete de muestras ya pulido, sin tocar el bucle.

Sirve para paquetes sacados de una grabación donde alguien habla entre nota y nota
(ml/muestras_de_grabacion.py): algunas tomas quedan con la voz encima. Usa la misma limpieza que
`tools/pulir-muestras.py --quitar-voz`: el acordeón es estable y la voz no, así que en cada
frecuencia se recorta lo que sube sobre su nivel habitual y se atenúa lo que cae entre los
armónicos. Conserva loopStart/loopEnd; el bucle se procesa como circular para que el empalme no
cambie.

Uso:
  python tools/quitar-voz.py samples/cinco-letras-afinado              # en el sitio
  python tools/quitar-voz.py samples/cinco-letras-afinado --salida /tmp/limpio --antes /tmp/antes

El informe lista, para cada toma, cuánta energía "se movía" en el bucle (dB respecto a la muestra):
un pico por encima de unos −11 dB indica que había voz o un ruido fuerte; conviene oír esas tomas.
"""
import argparse
import importlib.util
import json
import os
import shutil
import sys

import numpy as np
import soundfile as sf

ruta = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pulir-muestras.py')
spec = importlib.util.spec_from_file_location('pulir', ruta)
P = importlib.util.module_from_spec(spec)
spec.loader.exec_module(P)

MARCA = 'voz quitada'


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('paquete', help='carpeta con manifest.json y los WAV')
    ap.add_argument('--salida', help='otra carpeta de destino (por defecto, la misma)')
    ap.add_argument('--antes', help='carpeta donde copiar los WAV originales (para comparar)')
    ap.add_argument('--forzar', action='store_true', help='procesar aunque el paquete ya diga "voz quitada"')
    a = ap.parse_args()
    man = json.load(open(os.path.join(a.paquete, 'manifest.json'), encoding='utf-8'))
    if MARCA in man.get('processing', '') and not a.forzar:
        sys.exit(f'El paquete ya dice "{MARCA}". Usa --forzar para pasarlo otra vez.')
    dst = a.salida or a.paquete
    os.makedirs(dst, exist_ok=True)
    if a.antes:
        os.makedirs(a.antes, exist_ok=True)
    filas = []
    for s in man['samples']:
        src = os.path.join(a.paquete, s['file'])
        if a.antes:
            shutil.copy(src, os.path.join(a.antes, s['file']))
        x, sr = sf.read(src, dtype='float64', always_2d=True)
        x = x[:, 0]
        ls, le = round(s['loopStart'] * sr), min(round(s['loopEnd'] * sr), len(x))
        if s['kind'] == 'melodia':
            m = s.get('measured', {})
            bases = P.bases_de('melodia', m.get('midi', s['midi']) + m.get('cents', 0) / 100, m)
        else:
            bases = P.bases_de(s['kind'], s['pc'], s.get('measured', {}))
        y, info = P.quitar_voz(x, sr, ls, le, bases, s['kind'])
        sf.write(os.path.join(dst, s['file']), y, sr, subtype='PCM_16')
        filas.append((info['voz_pico_db'], info['voz_media_db'], s['id']))
    man['processing'] = man.get('processing', '').rstrip('.') + f', {MARCA} (tools/quitar-voz.py).'
    with open(os.path.join(dst, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(man, f, ensure_ascii=False, indent=1)
    print('Toma             voz o ruido quitado en el bucle: media / pico (dB)')
    for pico, media, i in sorted(filas, reverse=True):
        aviso = '  ← tenía voz o ruido: óyela' if pico > -11 else ''
        print(f'  {i:16s} {media:6.1f} / {pico:6.1f}{aviso}')
    print(f'\n{len(filas)} muestras limpias en {dst}.')


if __name__ == '__main__':
    main()
