// Pruebas del procesamiento de tomas de la grabadora (señales sintéticas).
// Uso: node tools/test-samples.mjs
import { processTake, makeLoop, SAMPLE_SR } from '../js/sampleproc.js';
import { wavEncode, wavDecode, zipStore, crc32 } from '../js/zip.js';

let fails = 0;
const ok = (c, msg) => { console.log((c ? '✓ ' : '✗ ') + msg); if (!c) fails++; };
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
let seed = 7; const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/** Toma simulada: silencio, ataque, sostenido con trémolo leve, soltar, silencio. */
function take(freqs, { sr = 48000, pre = 0.4, dur = 2.0, post = 0.4, amp = 0.3, noise = 0.003 } = {}) {
  const n = Math.round((pre + dur + post) * sr), x = new Float32Array(n);
  for (const f of freqs) {
    for (const det of [0, 4]) {
      const ff = f * 2 ** (det / 1200);
      for (let h = 1; h <= 10; h++) {
        if (ff * h > sr / 2 - 1000) break;
        const a = amp / freqs.length / h ** 1.1 * 0.5, w = 2 * Math.PI * ff * h / sr, ph = rand() * 6.28;
        for (let i = 0; i < dur * sr; i++) {
          const env = Math.min(1, i / (0.04 * sr), (dur * sr - i) / (0.03 * sr));
          x[Math.round(pre * sr) + i] += a * env * Math.sin(w * i + ph);
        }
      }
    }
  }
  for (let i = 0; i < n; i++) x[i] += noise * (rand() * 2 - 1);
  return x;
}

// 1. Melodía: nota correcta
let r = processTake(take([mtof(70)]), 48000, { kind: 'melodia', midi: 70 });
ok(r.ok && r.verdict === 'ok', `melodía Si♭4: veredicto ${r.verdict}, medida ${r.measured?.name} (${r.measured?.cents} cents)`);
ok(r.sample.loopEnd - r.sample.loopStart >= 0.45, `bucle de ${(r.sample.loopEnd - r.sample.loopStart).toFixed(2)} s, similitud ${r.sample.loopScore}`);
ok(r.sample.sr === SAMPLE_SR && r.sample.pcm.length / SAMPLE_SR <= 2.25, `muestra de ${(r.sample.pcm.length / SAMPLE_SR).toFixed(2)} s a ${r.sample.sr} Hz`);
// continuidad en el empalme del bucle: el salto en el empalme no es mayor que los saltos normales
{
  const p = r.sample.pcm, ls = Math.round(r.sample.loopStart * SAMPLE_SR), le = Math.round(r.sample.loopEnd * SAMPLE_SR);
  const jump = Math.abs(p[ls] - p[le - 1]);
  let maxStep = 0; for (let i = ls + 1; i < le; i++) maxStep = Math.max(maxStep, Math.abs(p[i] - p[i - 1]));
  ok(jump <= maxStep * 1.05, `empalme continuo (salto ${jump.toFixed(4)} ≤ paso máx. ${maxStep.toFixed(4)})`);
}
// 2. Botón que suena una octava arriba del mapa (como el auxiliar de adentro)
r = processTake(take([mtof(78)]), 48000, { kind: 'melodia', midi: 66 });
ok(r.ok && r.verdict === 'octava' && r.measured.octave === 1, `octava arriba detectada: ${r.verdict} (${r.measured?.octave})`);
// 2b. Lengüeta una octava más grave (acordeón de tres voces): no es un error de octava
r = processTake(take([mtof(70), mtof(58)]), 48000, { kind: 'melodia', midi: 70 });
ok(r.ok && r.verdict === 'ok', `lengüeta grave no confunde la octava: ${r.measured?.name}`);
// 3. Nota equivocada
r = processTake(take([mtof(72)]), 48000, { kind: 'melodia', midi: 70 });
ok(r.ok && r.verdict === 'distinta', `nota distinta detectada: medida ${r.measured?.name}`);
// 4. Bajo (con lengüeta a la octava)
r = processTake(take([mtof(39), mtof(51)]), 48000, { kind: 'bajo', pc: 3 });
ok(r.ok && r.verdict === 'ok', `bajo Mi♭: ${r.measured?.name}`);
// 5. Acorde mayor y menor
r = processTake(take([mtof(58), mtof(62), mtof(65)]), 48000, { kind: 'acorde', pc: 10 });
ok(r.ok && r.verdict === 'ok' && r.measured.quality === 'mayor', `acorde Si♭ mayor: ${r.measured?.name}`);
r = processTake(take([mtof(60), mtof(63), mtof(67)]), 48000, { kind: 'acorde', pc: 0 });
ok(r.ok && r.measured.quality === 'menor', `acorde Do menor: ${r.measured?.name}`);
// 6. Errores de toma
r = processTake(new Float32Array(48000 * 3), 48000, { kind: 'melodia', midi: 70 });
ok(!r.ok, `silencio rechazado: "${r.error}"`);
r = processTake(take([mtof(70)], { dur: 0.3 }), 48000, { kind: 'melodia', midi: 70 });
ok(!r.ok, `nota corta rechazada: "${r.error}"`);

// 7. Grabaciones caseras: retumbo, bajo sin fundamental, soplo previo, aire que se acaba, fuelle irregular
{
  const sr = 48000, n = sr * 3, x = take([mtof(64)], { dur: 2.0 });
  for (let i = 0; i < n; i++) x[i] += 0.9 * Math.sin(2 * Math.PI * 45 * i / sr) * (0.6 + 0.4 * Math.sin(i / 3000));
  r = processTake(x, sr, { kind: 'melodia', midi: 64 });
  ok(!r.ok && /retumbo/.test(r.error), `retumbo que tapa la nota: rechazada ("${(r.error || '').slice(0, 40)}…")`);
}
{
  // bajo Do cuyo micrófono no capta la fundamental: solo armónicos 2..8 (el 3.º y el 5.º fuertes)
  const sr = 48000, f = mtof(36), x = new Float32Array(sr * 3);
  for (let i = 0; i < 2 * sr; i++) for (let h = 2; h <= 8; h++) x[sr / 2 + i] += (h === 3 || h === 5 ? 0.12 : 0.05) * Math.sin(2 * Math.PI * f * h * i / sr) * Math.min(1, i / 1500);
  r = processTake(x, sr, { kind: 'bajo', pc: 0 });
  ok(r.ok && r.verdict === 'ok', `bajo Do sin fundamental: medido ${r.measured?.name}`);
}
{
  const sr = 48000, x = take([mtof(74)], { pre: 0.5, dur: 1.6 });
  for (let i = 0; i < 0.08 * sr; i++) x[Math.round(0.25 * sr) + i] += 0.15 * Math.sin(i / 7); // soplo antes de la nota
  for (let i = Math.round(1.6 * sr); i < x.length; i++) x[i] *= 0.05;                      // se acaba el aire a 1,6 s
  r = processTake(x, sr, { kind: 'melodia', midi: 74 });
  const loopEndAbs = r.sample.loopEnd;
  ok(r.ok && r.verdict === 'ok' && loopEndAbs < 1.15, `soplo previo ignorado y corte antes de que se acabe el aire (bucle hasta ${loopEndAbs.toFixed(2)} s de la muestra)`);
}
{
  const sr = 48000, x = take([mtof(70)], { dur: 2.2 });
  for (let i = 0; i < x.length; i++) x[i] *= 1 + 0.5 * Math.sin(2 * Math.PI * 1.3 * i / sr); // fuelle irregular
  const lvIn = []; for (let i = Math.round(0.6 * sr); i + 960 <= Math.round(2.4 * sr); i += 960) { let s = 0; for (let j = i; j < i + 960; j++) s += x[j] * x[j]; lvIn.push(Math.sqrt(s / 960)); }
  const mIn = lvIn.reduce((s, v) => s + v, 0) / lvIn.length, cvIn = Math.sqrt(lvIn.reduce((s, v) => s + (v - mIn) ** 2, 0) / lvIn.length) / mIn;
  r = processTake(x, sr, { kind: 'melodia', midi: 70 });
  const p = r.sample.pcm, ls = Math.round(r.sample.loopStart * SAMPLE_SR), le = Math.round(r.sample.loopEnd * SAMPLE_SR), hop = 640, lv = [];
  for (let i = ls; i + hop <= le; i += hop) { let s = 0; for (let j = i; j < i + hop; j++) s += p[j] * p[j]; lv.push(Math.sqrt(s / hop)); }
  const mean = lv.reduce((s, v) => s + v, 0) / lv.length, cv = Math.sqrt(lv.reduce((s, v) => s + (v - mean) ** 2, 0) / lv.length) / mean;
  ok(r.ok && cv < cvIn * 0.5, `volumen del sostenido aplanado (variación ${cvIn.toFixed(2)} → ${cv.toFixed(2)})`);
}

// 8. WAV y ZIP
const pcm = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10) * 0.5);
const back = wavDecode(wavEncode(pcm, 32000));
ok(back.sr === 32000 && Math.abs(back.pcm[123] - pcm[123]) < 1e-4, 'WAV de ida y vuelta');
ok(crc32(new TextEncoder().encode('123456789')) === 0xcbf43926, 'CRC32 estándar');
const zip = zipStore([{ name: 'a.txt', data: new TextEncoder().encode('hola') }]);
ok(zip[0] === 0x50 && zip[1] === 0x4b && zip.length > 30, `ZIP de ${zip.length} bytes`);

console.log(fails ? `\n${fails} prueba(s) fallaron` : '\nTodo bien');
process.exit(fails ? 1 : 0);
