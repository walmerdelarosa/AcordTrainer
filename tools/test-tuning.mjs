// Pruebas de la afinación global (js/pitch/tuning.js) con las muestras reales del acordeón.
// Uso: node tools/test-tuning.mjs
import { readFileSync } from 'node:fs';
import { estimateTuning, resampleSpeed, speedFor, shouldCorrect, toVideoTime } from '../js/pitch/tuning.js';
import { wavDecode } from '../js/zip.js';
import { searchTuning, tuneExcerpt } from '../js/pitch/neural.js';

let fallos = 0;
const ok = (c, msg) => { console.log(`${c ? '✓' : '✗'} ${msg}`); if (!c) fallos++; };
let seed = 11; const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const SR = 22050;

// Muestras de la mano derecha, llevadas a 22 050 Hz
const man = JSON.parse(readFileSync('samples/cinco-letras/manifest.json', 'utf8'));
const mel = man.samples.filter((s) => s.kind === 'melodia').map((s) => {
  const { sr, pcm } = wavDecode(new Uint8Array(readFileSync(`samples/cinco-letras/${s.file}`)));
  return resampleSpeed(pcm, sr / SR);
});

/** "Canción": notas del acordeón real + una voz con vibrato a alturas libres + ruido, todo desplazado `cents`. */
function cancion(cents, { seg = 20, voz = 1 } = {}) {
  const x = new Float32Array(seg * SR);
  const rate = 2 ** (cents / 1200);
  for (let t = 0; t < seg - 0.6; t += 0.25 + rand() * 0.3) {
    const s = mel[Math.floor(rand() * mel.length)], y = resampleSpeed(s, rate);
    const a = Math.floor(t * SR), n = Math.min(y.length, Math.floor((0.2 + rand() * 0.5) * SR), x.length - a);
    for (let i = 0; i < n; i++) x[a + i] += y[i] * Math.min(1, (n - i) / 300);
  }
  // voz: alturas continuas al azar (no respeta la rejilla), con vibrato
  for (let t = 0; t < seg - 1; t += 0.8) {
    const f0 = 200 * 2 ** (rand() * 1.5), a = Math.floor(t * SR), n = Math.floor(0.7 * SR);
    for (let i = 0; i < n; i++) {
      const f = f0 * (1 + 0.012 * Math.sin(2 * Math.PI * 5.5 * i / SR));
      for (let h = 1; h <= 5; h++) x[a + i] += voz * 0.08 / h * Math.sin(2 * Math.PI * f * h * i / SR);
    }
  }
  for (let i = 0; i < x.length; i++) x[i] += 0.01 * (rand() * 2 - 1);
  return x;
}

// 1. Estimación con distintas desviaciones
for (const c of [-42, -25, -9, 0, 6, 18, 37]) {
  const t = estimateTuning(cancion(c), SR);
  ok(Math.abs(t.cents - c) <= 3, `desviación ${c > 0 ? '+' : ''}${c} cents → estimada ${t.cents} (confianza ${t.conf.toFixed(2)}, ${t.peaks} picos)`);
}
// 2. Con voz fuerte sigue funcionando
{
  const t = estimateTuning(cancion(28, { voz: 4 }), SR);
  ok(Math.abs(t.cents - 28) <= 6 && shouldCorrect(t), `voz fuerte, +28 cents → estimada ${t.cents} (confianza ${t.conf.toFixed(2)})`);
}
// 3. Ruido puro: confianza baja, no se corrige
{
  const x = new Float32Array(10 * SR); for (let i = 0; i < x.length; i++) x[i] = rand() * 2 - 1;
  const t = estimateTuning(x, SR);
  ok(!shouldCorrect(t), `ruido blanco: confianza ${t.conf.toFixed(2)}, no se corrige`);
}
// 4. Corregir: remuestrear deja la canción en La 440
{
  const x = cancion(33), t = estimateTuning(x, SR), y = resampleSpeed(x, speedFor(t.cents)), t2 = estimateTuning(y, SR);
  ok(Math.abs(t2.cents) <= 2.5, `tras corregir +33 cents queda en ${t2.cents} cents`);
  ok(Math.abs(y.length - x.length / speedFor(t.cents)) < 2, `duración corregida ${(y.length / SR).toFixed(3)} s`);
}
// 5. Remuestreo: un seno de 440 Hz leído a 0,97 suena a 426,8 Hz, y los tiempos vuelven al video
{
  const x = new Float32Array(SR); for (let i = 0; i < SR; i++) x[i] = Math.sin(2 * Math.PI * 440 * i / SR);
  const y = resampleSpeed(x, 0.97);
  let zc = 0; for (let i = 1000; i < 20000; i++) if (y[i - 1] < 0 && y[i] >= 0) zc++;
  const f = zc / (19000 / SR);
  ok(Math.abs(f - 440 * 0.97) < 1, `seno remuestreado: ${f.toFixed(1)} Hz (esperado ${(440 * 0.97).toFixed(1)})`);
  let err = 0; for (let i = 2000; i < 20000; i++) err = Math.max(err, Math.abs(y[i] - Math.sin(2 * Math.PI * 440 * 0.97 * i / SR)));
  ok(err < 0.01, `error de interpolación ${err.toExponential(1)}`);
  ok(Math.abs(toVideoTime(1 / 0.97, 0.97) - 1) < 1e-12, 'tiempo corregido → tiempo del video');
}

// 6. Búsqueda con la red (puntaje simulado: campana centrada en el óptimo)
for (const [opt, ini] of [[-6, 14], [15, 14], [-48, -47], [30, -5]]) {
  const r = await searchTuning(async (c) => Math.exp(-(((c - opt) / 15) ** 2)), ini);
  ok(Math.abs(r.cents - opt) <= 2, `búsqueda desde ${ini}: óptimo ${opt} → ${r.cents}`);
}
{
  const r = await searchTuning(async (c) => 0.3 - Math.abs(c) * 0.001, 1);
  ok(Math.abs(r.cents) < 3, `sin desviación real: ${r.cents} cents`);
  ok(tuneExcerpt(new Float32Array(SR * 120), SR).length === 3 * 8 * SR, 'tramos de 3 × 8 s');
}

if (fallos) { console.log(`\n${fallos} prueba(s) fallaron`); process.exit(1); }
console.log('\nAfinación global: todo bien');
