// Pruebas de la máscara del instrumento (js/pitch/neural.js), sin navegador. Uso: node tools/test-mask.mjs
import assert from 'node:assert/strict';
import { maskPlan, applyMask, decodeNotes, decodeBass, topLine } from '../js/pitch/neural.js';

const N = 64, melLo = 40, T = 400, fs = 256 / 22050;
const u = { onset: 0.5, frame: 0.3, frame_solo: 0.7, lh: 0.5, lh_clase: 0.3 };
const frame = new Float32Array(T * N), onset = new Float32Array(T * N), lh = new Float32Array(T * 36), lho = new Float32Array(T);
const put = (k0, k1, midi, p = 0.9) => {
  const n = midi - melLo;
  onset[k0 * N + n] = p;
  for (let k = k0; k < k1; k++) frame[k * N + n] = p;
};
// Frase en un acordeón ADG (Cinco Letras un semitono abajo): Re mayor por la hilera del medio
const re = [62, 64, 66, 67, 69, 71, 73, 74, 73, 71, 69, 67];
re.forEach((m, i) => put(10 + i * 25, 30 + i * 25, m));
// Bajos Re (pc 2) en ese acordeón = Mi♭ en el Cinco Letras
for (let i = 0; i < 6; i++) { const k = 10 + i * 50; lho[k] = 0.9; for (let j = k; j < k + 20; j++) lh[j * 36 + 2] = 0.9; }
// Ruido: una "voz" grave (Sol2 = 43), por debajo de todo el acordeón
put(200, 230, 43, 0.95);
const notes = topLine(decodeNotes(frame, onset, T, N, melLo, u, fs));
const bass = decodeBass(lh, lho, T, u, fs);
const plan = maskPlan(notes, bass);
assert.equal(plan.shift, 1, 'ADG → +1 semitono');
assert.ok(plan.apply, `la máscara se aplica (ajuste ${plan.fit.toFixed(2)})`);
const m = applyMask({ frame, onset, lh }, T, N, melLo, plan.shift);
const after = decodeNotes(m.frame, m.onset, T, N, melLo, u, fs);
assert.ok(!after.some((n) => n.midi === 43), 'la voz grave (Sol2) sale');
for (const x of re) assert.ok(after.some((n) => n.midi === x), `la nota ${x} del acordeón queda`);

// Una altura sin botón le pasa su probabilidad a una vecina con botón. Con el acordeón corrido +1:
// 57 → Si♭3 existe; 58 → Si3 no existe, así que pasa a 57 (Si♭3) o a 59 (Do4)
frame.fill(0); onset.fill(0); put(10, 40, 57, 0.9);
put(50, 80, 58, 0.9);
const m3 = applyMask({ frame, onset, lh }, T, N, melLo, 1);
const a3 = decodeNotes(m3.frame, m3.onset, T, N, melLo, u, fs);
assert.ok(!a3.some((n) => n.midi === 58), 'la altura sin botón desaparece');
assert.ok(a3.some((n) => n.start > 0.5 && (n.midi === 57 || n.midi === 59)), 'y su probabilidad pasa a una vecina con botón');

// Con pocas notas o una canción que no encaja, no se aplica
assert.equal(maskPlan(notes.slice(0, 3), []).apply, false, 'pocas notas: sin máscara');
console.log('OK: máscara del instrumento');
