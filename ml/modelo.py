"""AcordNet: red convolucional pequeña para transcribir acordeón vallenato.

Entrada: rasgos [B, T, N_BINS] (comun.features). Salidas por cuadro:
  frame    [B, T, N_MEL]  nota de la mano derecha sonando
  onset    [B, T, N_MEL]  ataque de esa nota
  lh       [B, T, 36]     mano izquierda: bajo / acorde mayor / acorde menor × 12 clases de nota
  lh_onset [B, T]         golpe de la mano izquierda

Pensada para correr en el navegador (onnxruntime-web): ~6 millones de operaciones por cuadro
con ancho 16. Idea de arquitectura parecida a Basic Pitch (apilado armónico + convoluciones),
más convoluciones dilatadas en el tiempo para el contexto rítmico.
"""
import math

import torch
import torch.nn as nn
import torch.nn.functional as F

from comun import BINS_PER_SEMI, HARMONICS, LH_HI, LH_LO, MEL_LO, MIDI_LO, N_BINS, N_MEL

SHIFTS = [round(12 * BINS_PER_SEMI * math.log2(h)) for h in HARMONICS]


def harmonic_stack(x):
    """x [B, 1, T, F] → [B, len(HARMONICS), T, F]: canal h = espectro en h·f (alineado con f)."""
    outs = []
    for s in SHIFTS:
        if s == 0:
            outs.append(x)
        elif s > 0:
            outs.append(F.pad(x[..., s:], (0, s)))
        else:
            outs.append(F.pad(x[..., :s], (-s, 0)))
    return torch.cat(outs, dim=1)


class CBR(nn.Sequential):
    def __init__(self, cin, cout, k, pad, dil=(1, 1), stride=(1, 1)):
        super().__init__(nn.Conv2d(cin, cout, k, padding=pad, dilation=dil, stride=stride, bias=False), nn.BatchNorm2d(cout), nn.ReLU(inplace=True))


class AcordNet(nn.Module):
    def __init__(self, ancho=16):
        super().__init__()
        W = ancho
        self.ancho = ancho
        self.norm = nn.BatchNorm2d(1)
        self.c1 = CBR(len(HARMONICS), W, (3, 5), (1, 2))
        self.c2 = CBR(W, W, (3, 5), (1, 2))
        self.c3 = CBR(W, W, (1, 12 * BINS_PER_SEMI + 1), (0, 6 * BINS_PER_SEMI))  # una octava
        self.down = CBR(W, 2 * W, (1, BINS_PER_SEMI), (0, 0), stride=(1, BINS_PER_SEMI))  # a semitonos
        self.time = nn.ModuleList([CBR(2 * W, 2 * W, (3, 3), (d, 1), dil=(d, 1)) for d in (1, 2, 4, 8)])
        self.h_frame = nn.Conv2d(2 * W, 1, (1, 1))
        self.h_onset = nn.Conv2d(2 * W + 1, 1, (3, 1), padding=(1, 0))
        self.lh_ctx = CBR(2 * W, 2 * W, (1, 13), (0, 6))
        self.h_lh = nn.Conv2d(2 * W, 3, (1, 1))
        self.h_lho = nn.Conv2d(2 * W, 1, (3, 1), padding=(1, 0))
        self.mel_a = MEL_LO - MIDI_LO
        self.lh_a, self.lh_b = LH_LO - MIDI_LO, LH_HI - MIDI_LO

    def forward(self, feats):
        x = feats.unsqueeze(1)                      # [B,1,T,F]
        x = harmonic_stack(self.norm(x))
        x = self.c3(self.c2(self.c1(x)))
        x = self.down(x)                            # [B,2W,T,78]
        for blk in self.time:
            x = x + blk(x)
        fr = self.h_frame(x)                        # [B,1,T,78]
        on = self.h_onset(torch.cat([x, torch.sigmoid(fr).detach()], 1))
        frame = fr[:, 0, :, self.mel_a:self.mel_a + N_MEL]
        onset = on[:, 0, :, self.mel_a:self.mel_a + N_MEL]
        # Mano izquierda: 4 octavas → máximo por clase de nota
        xl = self.lh_ctx(x[..., self.lh_a:self.lh_b])
        l = self.h_lh(xl)                           # [B,3,T,48]
        B, C, T, Fq = l.shape
        l = l.reshape(B, C, T, Fq // 12, 12).amax(dim=3)      # [B,3,T,12], índice k = clase (LH_LO + k) % 12
        r = LH_LO % 12
        l = torch.cat([l[..., 12 - r:], l[..., :12 - r]], dim=-1) if r else l  # índice = clase de nota
        lh = l.permute(0, 2, 1, 3).reshape(B, T, 36)
        lho = self.h_lho(xl).amax(dim=3)[:, 0]      # [B,T]
        return {'frame': frame, 'onset': onset, 'lh': lh, 'lh_onset': lho}


class Exportable(nn.Module):
    """Envoltura para ONNX: probabilidades (sigmoide) en lugar de logits."""

    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, feats):
        o = self.net(feats)
        return torch.sigmoid(o['frame']), torch.sigmoid(o['onset']), torch.sigmoid(o['lh']), torch.sigmoid(o['lh_onset'])


def ops_por_cuadro(ancho=16):
    W = ancho
    f, s = N_BINS, N_BINS // BINS_PER_SEMI
    mac = f * (len(HARMONICS) * W * 15 + W * W * 15 + W * W * (12 * BINS_PER_SEMI + 1))
    mac += s * (W * 2 * W * BINS_PER_SEMI / BINS_PER_SEMI + 4 * (2 * W) ** 2 * 9 + 2 * W)
    mac += (LH_HI - LH_LO) * ((2 * W) ** 2 * 13)
    return mac
