// Mide la extracción de canciones con el banco de tools/banco/hacer_banco.py.
// Uso: node tools/eval-canciones.mjs /tmp/banco [--sin-refinar]
// Por canción: precisión, exhaustividad y F1 por nota (ataque a ±80 ms, misma clase de nota,
// porque la app lleva todo a la octava del teclado), notas de voz que se colaron y notas predichas.
import fs from 'fs';
import path from 'path';
import { analyzeBuffer } from '../js/pitch/tracker.js';
import { cleanNotes, foldToInstrument } from '../js/pitch/refine.js';
import * as R from '../js/pitch/refine.js';
import { getTuning } from '../js/instrument.js';
import { wavDecode } from '../js/zip.js';

const dir = process.argv[2] || '/tmp/banco';
const noRefine = process.argv.includes('--sin-refinar');
const tuning = getTuning('cinco-letras');
const TOL = 0.08;
const pc = (m) => ((Math.round(m) % 12) + 12) % 12;

function readTruth(file) {
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
  return {
    acc: rows.filter((r) => r[0] === 'acordeon').map((r) => ({ start: +r[1], end: +r[2], midi: +r[3] })),
    voz: rows.filter((r) => r[0] === 'voz').map((r) => ({ start: +r[1], end: +r[2], midi: +r[3] })),
  };
}

function score(pred, truth) {
  const used = new Set();
  let tp = 0, predOk = 0;
  const fps = [];
  for (const p of pred) {
    let hit = -1;
    truth.acc.forEach((t, j) => { if (hit < 0 && !used.has(j) && pc(t.midi) === pc(p.midi) && Math.abs(t.start - p.start) <= TOL) hit = j; });
    if (hit >= 0) { used.add(hit); tp++; if (p.predicted) predOk++; } else fps.push(p);
  }
  // falsos positivos que coinciden con una nota de la voz sonando en ese momento
  const voice = fps.filter((p) => truth.voz.some((v) => pc(v.midi) === pc(p.heard ?? p.midi) && p.start >= v.start - 0.05 && p.start <= v.end)).length;
  const P = pred.length ? tp / pred.length : 0, Rc = truth.acc.length ? tp / truth.acc.length : 0;
  return { P, R: Rc, F: P + Rc ? (2 * P * Rc) / (P + Rc) : 0, voice, fp: fps.length, n: pred.length, pred: pred.filter((p) => p.predicted).length, predOk };
}

const files = fs.readdirSync(dir).filter((f) => f.endsWith('.wav')).sort();
const tot = { P: 0, R: 0, F: 0, voice: 0, fp: 0, pred: 0, predOk: 0 };
for (const f of files) {
  const { pcm, sr } = wavDecode(new Uint8Array(fs.readFileSync(path.join(dir, f))));
  let peak = 0; for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < pcm.length; i++) pcm[i] /= peak || 1;
  const r = await analyzeBuffer(pcm, sr, { frameSize: 2048, hop: 256, algorithm: 'salience', detector: { minRms: 0.02 } });
  let notes = foldToInstrument(tuning, cleanNotes(r.notes));
  if (!noRefine && R.refineMelody) notes = (await R.refineMelody(notes, { tuning, frames: r.frames, samples: pcm, sampleRate: sr })).notes;
  const s = score(notes, readTruth(path.join(dir, f.replace('.wav', '.csv'))));
  for (const k of Object.keys(tot)) tot[k] += s[k];
  console.log(`${f}  P ${s.P.toFixed(2)}  R ${s.R.toFixed(2)}  F1 ${s.F.toFixed(2)}  · notas ${s.n} · sobran ${s.fp} (de la voz ${s.voice}) · predichas ${s.pred}`);
}
const n = files.length;
console.log(`\nPROMEDIO  P ${(tot.P / n).toFixed(3)}  R ${(tot.R / n).toFixed(3)}  F1 ${(tot.F / n).toFixed(3)} · sobran ${tot.fp} (de la voz ${tot.voice}) · predichas ${tot.pred} (aciertan ${tot.predOk})`);
