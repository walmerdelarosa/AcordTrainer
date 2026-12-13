// Procesamiento de una toma grabada de un botón: verifica la nota, recorta, normaliza y
// calcula el bucle del sostenido. Sin DOM (se prueba en Node con tools/test-samples.mjs).

import { YinDetector, freqToMidiFloat } from './pitch/yin.js';
import { fft, hann } from './pitch/fft.js';

export const SAMPLE_SR = 32000;   // suficiente para el acordeón (hasta 16 kHz) y la mitad de peso que 48 kHz
export const TARGET_RMS = 0.1;    // nivel común del sostenido (todas las notas suenan parejo)
const MAX_SEC = 2.2;              // largo máximo guardado (ataque + bucle)

/** Remuestreo con sinc enventanado (paso bajo incluido). */
export function resample(x, srIn, srOut) {
  if (srIn === srOut) return Float32Array.from(x);
  const ratio = srOut / srIn, n = Math.floor(x.length * ratio);
  const fc = Math.min(1, ratio) * 0.94, taps = 16, y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / ratio, c = Math.floor(t);
    let acc = 0, norm = 0;
    for (let k = c - taps + 1; k <= c + taps; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = t - k, a = Math.PI * fc * d;
      const sinc = d === 0 ? 1 : Math.sin(a) / a;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * d) / (taps + 0.5));
      acc += x[k] * sinc * w; norm += sinc * w;
    }
    y[i] = norm ? acc / norm : 0;
  }
  return y;
}

function frameRms(x, hop) {
  const out = new Float32Array(Math.floor(x.length / hop));
  for (let f = 0; f < out.length; f++) {
    let s = 0; const a = f * hop;
    for (let i = 0; i < hop; i++) s += x[a + i] * x[a + i];
    out[f] = Math.sqrt(s / hop);
  }
  return out;
}

const PC_ES = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
export const pcName = (pc) => PC_ES[((pc % 12) + 12) % 12];
export const midiName = (m) => `${pcName(Math.round(m))}${Math.floor(Math.round(m) / 12) - 1}`;

/** Croma (12 clases) de un tramo, con picos espectrales entre fLo y fHi. */
function chroma(x, sr, fLo, fHi) {
  let size = 1; while (size < Math.min(x.length, 32768)) size <<= 1;
  if (size > x.length) size >>= 1;
  const re = new Float64Array(size), im = new Float64Array(size), w = hann(size);
  const a = Math.floor((x.length - size) / 2);
  for (let i = 0; i < size; i++) re[i] = x[a + i] * w[i];
  fft(re, im);
  const half = size / 2, binHz = sr / size, mag = new Float64Array(half);
  let mx = 0;
  for (let k = 1; k < half; k++) { mag[k] = Math.hypot(re[k], im[k]); if (mag[k] > mx) mx = mag[k]; }
  const c = new Float64Array(12);
  let lowPeak = null;
  for (let k = Math.max(2, Math.floor(fLo / binHz)); k < Math.min(half - 1, fHi / binHz); k++) {
    if (mag[k] < mx * 0.03 || mag[k] < mag[k - 1] || mag[k] < mag[k + 1]) continue;
    const l = Math.log(mag[k - 1] + 1e-12), m = Math.log(mag[k] + 1e-12), r = Math.log(mag[k + 1] + 1e-12);
    const den = l - 2 * m + r, d = den ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
    const f = (k + d) * binHz, midi = 69 + 12 * Math.log2(f / 440);
    c[((Math.round(midi) % 12) + 12) % 12] += mag[k] * mag[k];
    if (!lowPeak && mag[k] > mx * 0.2) lowPeak = midi;
  }
  return { c, lowPeak };
}

function chordFromChroma(c) {
  const sum = c.reduce((s, v) => s + v, 0) + 1e-12;
  let best = null;
  for (let r = 0; r < 12; r++) for (const [q, iv] of [['mayor', 4], ['menor', 3]]) {
    const s = (c[r] + c[(r + iv) % 12] + c[(r + 7) % 12]) / sum + (c[r] / sum) * 0.15;
    if (!best || s > best.s) best = { root: r, quality: q, s };
  }
  return best;
}

/** Cruces por cero ascendentes en [a, b). */
function upCrossings(x, a, b) {
  const out = [];
  for (let i = Math.max(1, a); i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) out.push(i);
  return out;
}

/** Similitud (correlación normalizada) entre las vecindades de i y j. */
function sim(x, i, j, W) {
  let xy = 0, xx = 0, yy = 0;
  for (let k = -W; k < W; k++) { const a = x[i + k], b = x[j + k]; xy += a * b; xx += a * a; yy += b * b; }
  return xy / Math.sqrt(xx * yy + 1e-12);
}

/**
 * Busca un bucle en el sostenido y funde el final con el inicio para que no se oiga el empalme.
 * Modifica x. Devuelve { ls, le } en muestras.
 */
export function makeLoop(x, sr, from, to) {
  const W = Math.round(0.006 * sr);
  const minLen = Math.round(Math.min(0.5, (to - from) * 0.5) * sr);
  const ls0 = upCrossings(x, from, from + Math.round(0.05 * sr))[0] ?? from;
  const lsCands = upCrossings(x, ls0, ls0 + Math.round(0.03 * sr)).slice(0, 8);
  let best = null;
  for (const ls of lsCands.length ? lsCands : [ls0]) {
    for (const le of upCrossings(x, ls + minLen, to - W)) {
      const s = sim(x, ls, le, W) + 0.03 * ((le - ls) / sr); // a igualdad, bucle más largo (menos repetitivo)
      if (!best || s > best.s) best = { ls, le, s };
    }
  }
  if (!best) return { ls: 0, le: 0, score: 0 };
  const { ls, le } = best;
  const X = Math.min(Math.round(0.04 * sr), Math.floor((le - ls) / 4), ls);
  for (let i = 0; i < X; i++) {
    const t = (i + 1) / (X + 1), a = Math.cos((t * Math.PI) / 2), b = Math.sin((t * Math.PI) / 2);
    x[le - X + i] = x[le - X + i] * a + x[ls - X + i] * b;
  }
  return { ls, le, score: best.s };
}

/**
 * Procesa una toma. item: { kind: 'melodia'|'bajo'|'acorde', midi?, pc? }.
 * Devuelve { ok, error?, warnings[], verdict: 'ok'|'octava'|'distinta', measured, sample? }.
 */
export function processTake(raw, srIn, item) {
  const warnings = [];
  let peakIn = 0; for (let i = 0; i < raw.length; i++) peakIn = Math.max(peakIn, Math.abs(raw[i]));
  if (peakIn < 0.005) return { ok: false, error: 'No se oyó nada. Revisa el micrófono y vuelve a grabar.' };
  if (peakIn > 0.985) warnings.push('La grabación se saturó: aleja un poco el micrófono o baja la presión del fuelle.');
  const sr = SAMPLE_SR;
  const x = resample(raw, srIn, sr);

  // Ataque y sostenido por energía (cuadros de 10 ms)
  const hop = Math.round(0.01 * sr), rms = frameRms(x, hop);
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.1)], peak = sorted[sorted.length - 1];
  if (peak < noise * 4) return { ok: false, error: 'Hay mucho ruido de fondo y no se distingue la nota. Busca un lugar más silencioso.' };
  const on = rms.findIndex((v) => v > Math.max(noise * 3, peak * 0.15));
  let off = rms.length - 1; while (off > on && rms[off] < peak * 0.3) off--;
  const susSec = (off - on) * 0.01;
  if (susSec < 0.6) return { ok: false, error: `La nota duró ${susSec.toFixed(1)} s. Mantén el botón al menos un segundo y medio.` };

  const start = Math.max(0, (on - 1) * hop);
  const end = Math.min(x.length, off * hop, start + Math.round(MAX_SEC * sr));
  const seg = x.slice(start, end);
  const susA = Math.round(Math.min(0.3, (end - start) / sr * 0.3) * sr), susB = seg.length - Math.round(0.05 * sr);

  // Altura medida
  const sus = seg.subarray(susA, susB);
  let measured, verdict;
  if (item.kind === 'melodia') {
    const det = new YinDetector({ sampleRate: sr, minFreq: 70, maxFreq: 2600, minRms: 0.002, minClarity: 0.6 });
    const N = 2048, f = [];
    for (let a = 0; a + N <= sus.length; a += 512) { const r = det.detect(sus.subarray(a, a + N)); if (r.freq > 0) f.push(freqToMidiFloat(r.freq)); }
    if (f.length < 3) return { ok: false, error: 'No se pudo medir la altura de la nota. Graba de nuevo, más cerca del micrófono.' };
    f.sort((a, b) => a - b);
    const m = f[Math.floor(f.length / 2)];
    const r = Math.round(m);
    measured = { midi: r, cents: Math.round((m - r) * 100), name: midiName(r) };
    const d = r - item.midi;
    verdict = d === 0 ? 'ok' : d % 12 === 0 ? 'octava' : 'distinta';
    measured.octave = verdict === 'octava' ? d / 12 : 0;
  } else {
    const { c, lowPeak } = chroma(sus, sr, item.kind === 'bajo' ? 30 : 60, item.kind === 'bajo' ? 400 : 1000);
    if (item.kind === 'bajo') {
      let pc = 0; for (let p = 1; p < 12; p++) if (c[p] > c[pc]) pc = p;
      measured = { pc, name: pcName(pc), lowMidi: lowPeak ? Math.round(lowPeak) : null };
      verdict = pc === item.pc ? 'ok' : 'distinta';
    } else {
      const ch = chordFromChroma(c);
      measured = { pc: ch.root, quality: ch.quality, name: `${pcName(ch.root)} ${ch.quality}`, lowMidi: lowPeak ? Math.round(lowPeak) : null };
      verdict = ch.root === item.pc ? 'ok' : 'distinta';
    }
  }

  // Bucle y nivel
  const loop = makeLoop(seg, sr, susA, susB);
  const pcm = loop.le > loop.ls ? seg.slice(0, loop.le) : seg;
  if (loop.score < 0.9) warnings.push('El sostenido no quedó muy parejo; si al mantener el botón se oye un salto, graba otra vez con presión constante.');
  let s2 = 0, n2 = 0;
  for (let i = loop.ls; i < (loop.le || pcm.length); i++) { s2 += pcm[i] * pcm[i]; n2++; }
  let pk = 0; for (let i = 0; i < pcm.length; i++) pk = Math.max(pk, Math.abs(pcm[i]));
  const g = Math.min(TARGET_RMS / (Math.sqrt(s2 / Math.max(1, n2)) + 1e-9), 0.98 / (pk + 1e-9));
  for (let i = 0; i < pcm.length; i++) pcm[i] *= g;
  // Arranque limpio
  const fi = Math.round(0.003 * sr); for (let i = 0; i < fi && i < pcm.length; i++) pcm[i] *= i / fi;

  return {
    ok: true, warnings, verdict, measured,
    sample: { pcm, sr, loopStart: loop.ls / sr, loopEnd: loop.le / sr, loopScore: +loop.score.toFixed(3) },
  };
}
