// Pruebas del relleno de huecos por repetición (js/pitch/refine.js), sin navegador.
// Uso: node tools/test-refine.mjs
import { fillGaps, cleanNotes, chromagram } from '../js/pitch/refine.js';

let fallos = 0;
const ok = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) fallos++; };
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

// Relleno por repetición: la misma frase dos veces; en la segunda falta una nota (tapada)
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
  notas.push({ midi: m, start: t0, end: t1 });
});
ok(chromagram(pcm, sr).frames.length > 20, 'cromagrama calculado');
const r = fillGaps(notas, { samples: pcm, sampleRate: sr });
const pred = r.notes.filter((n) => n.predicted);
const aciertos = falta.filter((k) => pred.some((n) => Math.abs(n.start - (L + k * nota)) < 0.08 && n.midi % 12 === frase[k] % 12)).length;
ok(r.notes.length - notas.length === r.added, 'no quita notas');
ok(cleanNotes([{ midi: 60, start: 0, end: 0.2 }, { midi: 60, start: 0.21, end: 0.4 }, { midi: 62, start: 0.5, end: 0.52 }]).length === 1, 'une notas partidas y quita las muy cortas');
ok(aciertos >= 2, `predice las notas que faltan en la repetición (${aciertos} de ${falta.length}; predichas ${pred.length})`);
ok(pred.every((n) => n.predicted === 'repeticion'), 'las predichas quedan marcadas');

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : '\nTodo bien');
process.exit(fallos ? 1 : 0);
