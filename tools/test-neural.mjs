// Paridad del detector neuronal entre Python (entrenamiento) y el navegador.
// Uso: python ml/paridad.py CARPETA_MODELO audio.wav DIR_SALIDA && node tools/test-neural.mjs DIR_SALIDA [ruta/a/ort.wasm.min.mjs]
// Compara: (1) rasgos JS vs. Python, (2) salidas de onnxruntime-web vs. onnxruntime de Python,
// (3) decodificación JS vs. Python sobre las mismas probabilidades.
import fs from 'fs';
import path from 'path';
import { logSpec } from '../js/pitch/features.js';
import { decodeNotes, decodeBass } from '../js/pitch/neural.js';
import { wavDecode } from '../js/zip.js';

const dir = process.argv[2], ortPath = process.argv[3];
const J = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const F32 = (f) => { const b = fs.readFileSync(path.join(dir, f)); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
let fails = 0;
const ok = (c, m) => { console.log((c ? '✓ ' : '✗ ') + m); if (!c) fails++; };

const cfg = J('acordnet.json');
const { pcm, sr } = wavDecode(new Uint8Array(fs.readFileSync(path.join(dir, 'audio.wav'))));
ok(sr === cfg.sr, `audio a ${sr} Hz`);

// 1. Rasgos
const { data, T } = await logSpec(pcm, cfg);
const py = F32('feats.f32');
ok(py.length === data.length, `rasgos: ${T} cuadros × ${cfg.n_bins} (Python ${py.length / cfg.n_bins})`);
let maxd = 0; for (let i = 0; i < data.length; i++) maxd = Math.max(maxd, Math.abs(data[i] - py[i]));
ok(maxd < 2e-3, `rasgos iguales (dif. máx. ${maxd.toExponential(2)})`);

// 2. Modelo en onnxruntime-web
if (ortPath) {
  const ort = await import(path.resolve(ortPath));
  ort.env.wasm.numThreads = 1;
  const s = await ort.InferenceSession.create(new Uint8Array(fs.readFileSync(path.join(dir, 'acordnet.onnx'))));
  const out = await s.run({ feats: new ort.Tensor('float32', data, [1, T, cfg.n_bins]) });
  for (const k of ['frame', 'onset', 'lh', 'lh_onset']) {
    const ref = F32(`${k}.f32`), got = out[k].data;
    let d = 0; for (let i = 0; i < ref.length; i++) d = Math.max(d, Math.abs(ref[i] - got[i]));
    ok(ref.length === got.length && d < 2e-3, `salida ${k}: dif. máx. ${d.toExponential(2)}`);
  }
}

// 3. Decodificación sobre las probabilidades de Python
const u = { ...cfg.umbrales, onset: 0.3, frame_solo: 0.4, lh: 0.3, lh_clase: 0.15 }; // umbrales bajos para que salgan eventos
const fs_ = cfg.hop / cfg.sr;
const notes = decodeNotes(F32('frame.f32'), F32('onset.f32'), T, cfg.n_mel, cfg.mel_lo, u, fs_);
const bass = decodeBass(F32('lh.f32'), F32('lh_onset.f32'), T, u, fs_);
const ref = J('decod.json');
const same = (a, b) => a.length === b.length && a.every((x, i) => Math.abs(x.start - b[i][0]) < 1e-6 && Math.abs(x.end - b[i][1]) < 1e-6 && x.midi === b[i][2]);
ok(same(notes, ref.notas), `notas decodificadas iguales (JS ${notes.length}, Python ${ref.notas.length})`);
ok(bass.length === ref.bajos.length && bass.every((e, i) => e.kind === ref.bajos[i].kind && e.pc === ref.bajos[i].pc && Math.abs(e.start - ref.bajos[i].start) < 1e-6),
  `bajos decodificados iguales (JS ${bass.length}, Python ${ref.bajos.length})`);

console.log(fails ? `\n${fails} prueba(s) fallaron` : '\nTodo bien');
process.exit(fails ? 1 : 0);
