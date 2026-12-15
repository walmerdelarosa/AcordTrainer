// Pruebas del acordeón de referencia (js/refsound.js): afinación exacta, bucles sin saltos, rapidez.
// Uso: node tools/test-refsound.mjs
import { buildReferenceBank, REF_RANGE } from '../js/refsound.js';
import { estimateTuning, resampleSpeed } from '../js/pitch/tuning.js';

let fallos = 0;
const ok = (c, msg) => { console.log(`${c ? '✓' : '✗'} ${msg}`); if (!c) fallos++; };
// AudioContext falso: solo hace falta createBuffer
const ctx = { createBuffer: (ch, n, sr) => { const d = new Float32Array(n); return { sampleRate: sr, length: n, data: d, copyToChannel(x) { d.set(x); } }; } };

const t0 = performance.now();
const bank = buildReferenceBank(ctx);
const ms = performance.now() - t0;
const by = (k) => bank.filter((s) => s.kind === k);
ok(by('melodia').length === REF_RANGE[1] - REF_RANGE[0] + 1 && by('bajo').length === 12 && by('acorde').length === 12,
  `banco: ${by('melodia').length} notas de melodía, ${by('bajo').length} bajos, ${by('acorde').length} acordes`);
ok(ms < 3000, `se calcula en ${ms.toFixed(0)} ms`);

// Afinación: una "canción" con todas las notas de la melodía debe dar 0 cents
const SR = 32000, mel = by('melodia');
const song = new Float32Array(mel.length * 0.5 * SR);
mel.forEach((s, i) => song.set(s.buffer.data.subarray(Math.round(0.4 * SR), Math.round(0.9 * SR)), i * 0.5 * SR));
const t = estimateTuning(resampleSpeed(song, SR / 22050), 22050);
ok(Math.abs(t.cents) <= 2.5, `afinación de la referencia según el estimador: ${t.cents} cents (margen ±2,5)`);
// Medición directa: dónde está el máximo del espectro alrededor de cada fundamental (pasos de 0,25 cents)
const dft = (d, f) => { let re = 0, im = 0; for (let i = 0; i < d.length; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / d.length); re += d[i] * w * Math.cos(2 * Math.PI * f * i / SR); im += d[i] * w * Math.sin(2 * Math.PI * f * i / SR); } return re * re + im * im; };
let peorC = 0;
for (const m of [45, 57, 69, 81]) {
  const d = mel.find((s) => s.midi === m).buffer.data.subarray(Math.round(0.4 * SR), Math.round(1.35 * SR)), f = 440 * 2 ** ((m - 69) / 12);
  let best = 0, bv = -1;
  for (let c = -3; c <= 3; c += 0.25) { const v = dft(d, f * 2 ** (c / 1200)); if (v > bv) { bv = v; best = c; } }
  peorC = Math.max(peorC, Math.abs(best));
}
ok(peorC <= 0.25, `frecuencia exacta: la desviación mayor es ${peorC} cents`);

// Bucles: al saltar de loopEnd a loopStart no hay salto de amplitud
let peor = 0;
for (const s of bank) {
  const d = s.buffer.data, a = Math.round(s.loopStart * SR), b = Math.round(s.loopEnd * SR);
  const salto = Math.abs(d[b - 1] - d[a - 1]) / 0.1;
  peor = Math.max(peor, salto);
}
ok(peor < 0.05, `bucles sin saltos (peor salto ${(peor * 100).toFixed(2)} % del nivel)`);
// Nivel común
const rms = (s) => { const d = s.buffer.data; let e = 0; for (let i = 0.5 * SR; i < 1.3 * SR; i++) e += d[i] * d[i]; return Math.sqrt(e / (0.8 * SR)); };
const r = bank.map(rms);
ok(Math.min(...r) > 0.085 && Math.max(...r) < 0.115, `nivel del sostenido entre ${Math.min(...r).toFixed(3)} y ${Math.max(...r).toFixed(3)}`);

if (fallos) { console.log(`\n${fallos} prueba(s) fallaron`); process.exit(1); }
console.log('\nAcordeón de referencia: todo bien');
