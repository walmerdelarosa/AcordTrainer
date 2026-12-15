"""Exporta el modelo entrenado para la app: models/acordnet.onnx + models/acordnet.json.

Uso: python ml/exportar.py ml/runs/<fecha>/mejor.pt [--salida models]
"""
import argparse
import json
import os
import re
import sys
import time

import numpy as np
import torch

import comun as C
from decodificar import UMBRALES, umbrales_de
from modelo import AcordNet, Exportable


def main():
    for _s in (sys.stdout, sys.stderr):  # consola de Windows: no caerse por caracteres raros
        try:
            _s.reconfigure(errors='replace')
        except Exception:
            pass
    ap = argparse.ArgumentParser()
    ap.add_argument('checkpoint')
    ap.add_argument('--salida', default='models')
    a = ap.parse_args()
    ck = torch.load(a.checkpoint, map_location='cpu')
    net = AcordNet(ck['ancho'])
    net.load_state_dict(ck['modelo'])
    net.eval()
    exp = Exportable(net).eval()
    os.makedirs(a.salida, exist_ok=True)
    onnx_path = os.path.join(a.salida, 'acordnet.onnx')
    dummy = torch.randn(1, 400, C.N_BINS)
    torch.onnx.export(exp, (dummy,), onnx_path, input_names=['feats'], output_names=['frame', 'onset', 'lh', 'lh_onset'],
                      dynamic_axes={'feats': {1: 'T'}, 'frame': {1: 'T'}, 'onset': {1: 'T'}, 'lh': {1: 'T'}, 'lh_onset': {1: 'T'}},
                      opset_version=17, dynamo=False)

    # Verificación: ONNX y PyTorch dan lo mismo
    import onnxruntime as ort
    s = ort.InferenceSession(onnx_path, providers=['CPUExecutionProvider'])
    x = torch.randn(1, 777, C.N_BINS)
    with torch.no_grad():
        ref = exp(x)
    got = s.run(None, {'feats': x.numpy()})
    err = max(float(np.abs(r.numpy() - g).max()) for r, g in zip(ref, got))
    assert err < 1e-3, f'ONNX difiere de PyTorch ({err})'

    cfg = {
        'version': 1,
        'creado': time.strftime('%Y-%m-%d'),
        'sr': C.SR, 'n_fft': C.N_FFT, 'hop': C.HOP, 'bins_per_semi': C.BINS_PER_SEMI,
        'midi_lo': C.MIDI_LO, 'n_bins': C.N_BINS, 'mel_lo': C.MEL_LO, 'n_mel': C.N_MEL,
        'target_rms': C.TARGET_RMS, 'log_eps': C.LOG_EPS, 'lh_clases': C.LH_CLASSES,
        'contexto': 40,  # cuadros de solape entre trozos (campo receptivo ≈ ±20)
        'umbrales': ck.get('umbrales', UMBRALES),
        # Sensibilidad en la app: baja (más precisión), normal, alta (más exhaustividad)
        'umbrales_perfiles': {k: umbrales_de(ck, k) for k in ck['perfiles']} if ck.get('perfiles') else None,
        'entrenamiento': {'paso': ck.get('paso'), 'ancho': ck['ancho'], 'paquete': ck.get('paquete'), 'pistas_voz': ck.get('voces'),
                          'aumentos': ck.get('aumentos', 1), 'desde': re.split(r'[\\/]', ck['desde'])[-2] if ck.get('desde') and len(re.split(r'[\\/]', ck['desde'])) > 1 else ck.get('desde'),
                          'validacion': ck.get('val_umbrales', ck.get('val'))},
        'filterbank': C.filterbank_sparse(),
    }
    with open(os.path.join(a.salida, 'acordnet.json'), 'w') as f:
        json.dump(cfg, f, separators=(',', ':'))
    kb = os.path.getsize(onnx_path) / 1024
    print(f'Exportado {onnx_path} ({kb:.0f} KB) y acordnet.json. Diferencia ONNX/PyTorch: {err:.1e}')
    print('Súbelos al repositorio (carpeta models/) y la app mostrará el detector "Red neuronal".')


if __name__ == '__main__':
    main()
