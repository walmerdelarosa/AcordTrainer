// Pruebas de la limpieza y el relleno de la melodía (js/pitch/refine.js), sin navegador.
// Uso: node tools/test-refine.mjs
import { noteFeatures, accordionProb, estimateScale, refineMelody, chromagram } from '../js/pitch/refine.js';
import { getTuning } from '../js/instrument.js';

let fallos = 0;
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) fallos++; };
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

// 1. Clasificador: una nota estable suena más a acordeón que una con vibrato en registro agudo
const frames = (midiAt, t0, t1, clarity = 0.8) => {
  const out = [];
  for (let t = t0; t < t1; t += 256 / 22050) out.push({ t, midi: midiAt(t), clarity, rms: 0.2 });
  return out;
};
const estable = { midi: 67, heard: 67, start: 0, end: 0.4 };
const pEst = accordionProb(noteFeatures(estable, frames(() => 67 + 0.02, 0, 0.4)));
const voz = { midi: 76, heard: 76, start: 0, end: 0.4 };
const pVoz = accordionProb(noteFeatures(voz, frames((t) => 76 + 0.35 * Math.sin(2 * Math.PI * 5.5 * t), 0, 0.4, 0.6)));
ok(pEst > 0.6, `nota estable p=${pEst.toFixed(2)} > 0.6`);
ok(pVoz < 0.4, `nota con vibrato y aguda p=${pVoz.toFixed(2)} < 0.4`);

// 2. Escala: notas de Do mayor ajustan bien
const sc = estimateScale([60, 62, 64, 65, 67, 69, 71, 72, 67, 64].map((m, i) => ({ midi: m, start: i * 0.3, end: i * 0.3 + 0.25, p: 0.8 })));
ok(sc.fit > 0.9 && sc.set.has(0) && !sc.set.has(1), `escala estimada (ajuste ${sc.fit.toFixed(2)})`);

// 3. Relleno por repetición: la misma frase dos veces; en la segunda falta una nota (tapada)
const sr = 16000, nota = 0.3, frase = [60, 64, 67, 72, 67, 64, 62, 65, 69, 65, 62, 59, 60, 64, 67, 64];
const dur = frase.length * nota * 2 + 0.5;
const pcm = new Float32Array(Math.ceil(dur * sr));
const tocar = (m, t0, t1, amp = 0.2) => {
  for (let i = Math.floor(t0 * sr); i < Math.min(pcm.length, t1 * sr); i++) {
    const t = i / sr, env = Math.min(1, (t - t0) / 0.01, (t1 - t) / 0.02);
    for (let h = 1; h <= 4; h++) pcm[i] += (amp / h) * env * Math.sin(2 * Math.PI * hz(m) * h * t);
  }
};
// acompañamiento que se repite con la frase (como los bajos)
const L = frase.length * nota;
for (let rep = 0; rep < 2; rep++) for (let k = 0; k < frase.length; k += 4) tocar(frase[k] - 24, rep * L + k * nota, rep * L + (k + 4) * nota, 0.15);
const falta = [7, 8, 9]; // índices que no se detectan en la segunda vuelta
const notas = [];
for (let rep = 0; rep < 2; rep++) frase.forEach((m, k) => {
  const t0 = rep * L + k * nota, t1 = t0 + nota * 0.9;
  tocar(m, t0, t1);
  if (rep === 1 && falta.includes(k)) return;
  notas.push({ midi: m, heard: m, start: t0, end: t1 });
});
// cuadros de tono simples para las notas detectadas
const fr = [];
for (let t = 0; t < dur; t += 0.016) {
  const n = notas.find((x) => t >= x.start && t < x.end);
  fr.push({ t, midi: n ? n.midi : 0, clarity: n ? 0.85 : 0, rms: n ? 0.2 : 0 });
}
ok(chromagram(pcm, sr).frames.length > 20, 'cromagrama calculado');
const tuning = getTuning('cinco-letras');
const r = await refineMelody(notas, { frames: fr, samples: pcm, sampleRate: sr, tuning });
const pred = r.notes.filter((n) => n.predicted);
const aciertos = falta.filter((k) => pred.some((n) => Math.abs(n.start - (L + k * nota)) < 0.08 && n.midi % 12 === frase[k] % 12)).length;
ok(r.stats.removed === 0, `no quita notas limpias (quitó ${r.stats.removed})`);
ok(aciertos >= 2, `predice las notas que faltan en la repetición (${aciertos} de ${falta.length}; predichas ${pred.length})`);
ok(pred.every((n) => n.predicted === 'repeticion' || n.predicted === 'reescucha'), 'las predichas quedan marcadas');

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : '\nTodo bien');
process.exit(fallos ? 1 : 0);
