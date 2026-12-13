// Procesamiento de una toma grabada de un botón: verifica la nota, recorta, normaliza y
// calcula el bucle del sostenido. Sin DOM (se prueba en Node con tools/test-samples.mjs).

import { fft, hann } from './pitch/fft.js';

export const SAMPLE_SR = 32000;   // suficiente para el acordeón (hasta 16 kHz) y la mitad de peso que 48 kHz
export const TARGET_RMS = 0.1;    // nivel común del sostenido (todas las notas suenan parejo)
const MAX_SEC = 2.6;              // largo máximo que se analiza (ataque + sostenido)
const ATTACK = 0.12;              // s de ataque que no se tocan
const MIN_LOOP = 0.25, MAX_LOOP = 1.2, XFADE = 0.08;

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
  for (let i = Math.max(1, a); i < Math.min(b, x.length); i++) if (x[i - 1] < 0 && x[i] >= 0) out.push(i);
  return out;
}

/** Paso alto Butterworth de 4.º orden sin desfase (biquad de 2.º orden, ida y vuelta, dos veces). */
export function highpass(x, sr, fc) {
  const w = (2 * Math.PI * fc) / sr, cw = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2);
  const a0 = 1 + al, b0 = (1 + cw) / 2 / a0, b1 = -(1 + cw) / a0, b2 = b0, a1 = (-2 * cw) / a0, a2 = (1 - al) / a0;
  const pass = (v) => {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < v.length; i++) { const x0 = v[i], y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x0; y2 = y1; y1 = y0; v[i] = y0; }
  };
  const y = Float32Array.from(x);
  for (let k = 0; k < 2; k++) { pass(y); y.reverse(); pass(y); y.reverse(); }
  return y;
}

/** Envolvente RMS por cuadros de 5 ms, suavizada con una ventana de `win` s. */
function envelope(x, sr, win) {
  const hop = Math.round(0.005 * sr), n = Math.floor(x.length / hop), e = new Float64Array(n);
  for (let f = 0; f < n; f++) { let s = 0; for (let i = f * hop; i < f * hop + hop; i++) s += x[i] * x[i]; e[f] = Math.sqrt(s / hop) + 1e-9; }
  const k = Math.max(1, Math.round(win / 0.005)), out = new Float64Array(n);
  for (let f = 0; f < n; f++) { let s = 0, c = 0; for (let j = f - (k >> 1); j <= f + (k >> 1); j++) if (j >= 0 && j < n) { s += e[j]; c++; } out[f] = s / c; }
  return { e: out, hop, at: (i) => out[Math.min(n - 1, Math.max(0, Math.floor(i / hop)))] };
}

/** Fracción de energía por debajo de fcut (retumbo de aire, golpes, vibración del portátil). */
function lowFraction(x, sr, fcut) {
  let size = 1; while (size * 2 <= Math.min(x.length, 65536)) size <<= 1;
  const re = new Float64Array(size), im = new Float64Array(size), w = hann(size), a = Math.floor((x.length - size) / 2);
  for (let i = 0; i < size; i++) re[i] = x[a + i] * w[i];
  fft(re, im);
  let lo = 0, all = 0; const bin = sr / size;
  for (let k = 1; k < size / 2; k++) { const p = re[k] * re[k] + im[k] * im[k]; all += p; if (k * bin < fcut) lo += p; }
  return lo / (all + 1e-12);
}

/** Altura de un bajo por suma de armónicos (el micrófono casi no capta la fundamental). */
function bassPitch(x, sr) {
  let size = 1; while (size * 2 <= Math.min(x.length, 32768)) size <<= 1;
  const re = new Float64Array(size), im = new Float64Array(size), w = hann(size), a = Math.floor((x.length - size) / 2);
  for (let i = 0; i < size; i++) re[i] = x[a + i] * w[i];
  fft(re, im);
  const half = size / 2, bin = sr / size, L = new Float64Array(half);
  let mx = 0; for (let k = 0; k < half; k++) { L[k] = Math.hypot(re[k], im[k]); mx = Math.max(mx, L[k]); }
  for (let k = 0; k < half; k++) L[k] = Math.log1p((L[k] / (mx + 1e-12)) * 1000);
  let best = null;
  for (let m = 24; m < 50; m += 0.05) {
    const f = 440 * 2 ** ((m - 69) / 12);
    let s = 0;
    for (let h = 1; h <= 12; h++) { const k = Math.round((f * h) / bin); if (k + 1 >= half) break; s += Math.max(L[k - 1], L[k], L[k + 1]) * 0.9 ** (h - 1); }
    if (!best || s > best.s) best = { s, m };
  }
  return best.m;
}

/**
 * Busca un bucle en [from, to) que empalme bien (forma de onda alrededor del cruce, mismo punto
 * del latido del trémolo y mismo nivel) y funde el final con el inicio (80 ms). Modifica x.
 */
export function makeLoop(x, sr, from, to, { W = Math.round(0.008 * sr) } = {}) {
  const E = Math.round(0.04 * sr), M = Math.max(W, E);
  const env = envelope(x, sr, 0.01);
  const minLen = Math.round(Math.min(MIN_LOOP, (to - from) * 0.5) * sr);
  to = Math.min(to, from + Math.round((MAX_LOOP + 0.06) * sr));
  const lsC = upCrossings(x, from + M, Math.min(to, from + M + Math.round(0.06 * sr))).slice(0, 12);
  let leC = upCrossings(x, Math.max(from + minLen, from + ((to - from) >> 1)), to - M);
  const step = Math.max(1, Math.floor(leC.length / 1500)); if (step > 1) leC = leC.filter((_, i) => i % step === 0);
  const envWin = (c) => { const v = []; for (let i = c - E; i < c + E; i += env.hop) v.push(env.at(i)); return v; };
  let best = null;
  for (const ls of lsC) {
    const eA = envWin(ls), mA = eA.reduce((s, v) => s + v, 0) / eA.length;
    for (const le of leC) {
      if (le - ls < minLen || le - ls > MAX_LOOP * sr) continue;
      let xy = 0, xx = 0, yy = 0;
      for (let k = -W; k < W; k++) { const p = x[ls + k], q = x[le + k]; xy += p * q; xx += p * p; yy += q * q; }
      const c = xy / Math.sqrt(xx * yy + 1e-12);
      const eB = envWin(le), mB = eB.reduce((s, v) => s + v, 0) / eB.length;
      let ab = 0, aa = 0, bb = 0;
      for (let i = 0; i < eA.length; i++) { const p = eA[i] - mA, q = eB[i] - mB; ab += p * q; aa += p * p; bb += q * q; }
      const ce = ab / (Math.sqrt(aa * bb) + 1e-12), lvl = Math.abs(20 * Math.log10(mA / (mB + 1e-12)));
      const s = c + 0.5 * ce - 0.25 * lvl + 0.02 * ((le - ls) / sr);
      if (!best || s > best.s) best = { ls, le, s, c };
    }
  }
  if (!best) return { ls: 0, le: 0, score: 0 };
  const { ls, le } = best;
  const X = Math.min(Math.round(XFADE * sr), Math.floor((le - ls) / 3), ls);
  for (let i = 0; i < X; i++) {
    const t = (i + 1) / (X + 1), a = Math.cos((t * Math.PI) / 2), b = Math.sin((t * Math.PI) / 2);
    x[le - X + i] = x[le - X + i] * a + x[ls - X + i] * b;
  }
  return { ls, le, score: best.c };
}

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

/**
 * Altura de un pito: la del mapa o una octava arriba (botones auxiliares), la que tenga más
 * armónicos; luego se afina con los picos reales. No se busca la octava de abajo: muchos
 * acordeones tienen una lengüeta una octava más grave que parecería la fundamental.
 * Igual que melody_pitch + refine_f0 en tools/pulir-muestras.py.
 */
function melodyPitch(x, sr, expected) {
  let size = 1; while (size * 2 <= Math.min(x.length, 32768)) size <<= 1;
  const re = new Float64Array(size), im = new Float64Array(size), w = hann(size), a0 = Math.floor((x.length - size) / 2);
  for (let i = 0; i < size; i++) re[i] = x[a0 + i] * w[i];
  fft(re, im);
  const half = size / 2, bin = sr / size, X = new Float64Array(half);
  let mx = 0; for (let k = 0; k < half; k++) { X[k] = Math.hypot(re[k], im[k]); mx = Math.max(mx, X[k]); }
  const L = X.map((v) => Math.log1p((v / (mx + 1e-12)) * 1000));
  const score = (m, H = 8) => {
    const f = mtof(m); let s = 0;
    for (let h = 1; h <= H; h++) { const k = Math.round((f * h) / bin); if (k + 1 >= half) break; s += Math.max(L[k - 1], L[k], L[k + 1]) * 0.9 ** (h - 1); }
    return s;
  };
  let best = null;
  for (const o of [0, 12]) {
    let bm = expected + o, bs = -1;
    for (let m = expected + o - 0.6; m <= expected + o + 0.6; m += 0.02) { const s = score(m); if (s > bs) { bs = s; bm = m; } }
    if (!best || bs > best.s) best = { m: bm, s: bs };
  }
  // ¿Botón equivocado? La mejor altura en un rango amplio (sin bajar más de media octava)
  let g = { m: best.m, s: -1 };
  for (let m = expected - 6; m <= expected + 13; m += 0.05) { const sc = score(m); if (sc > g.s) g = { m, s: sc }; }
  const dd = Math.round(g.m) - Math.round(best.m);
  if (dd !== 0 && dd % 12 !== 0 && g.s > best.s * 1.15) best = g;
  // afinar con los picos de los primeros armónicos (±½ semitono)
  const f0 = mtof(Math.round(best.m));
  let num = 0, den = 0;
  for (let k = 1; k <= 6; k++) {
    const lo = Math.floor((k * f0 * 2 ** (-0.5 / 12)) / bin), hi = Math.ceil((k * f0 * 2 ** (0.5 / 12)) / bin);
    if (hi >= half) break;
    let i = lo; for (let j = lo; j <= hi; j++) if (X[j] > X[i]) i = j;
    num += ((i * bin) / k) * X[i]; den += X[i];
  }
  return den ? 69 + 12 * Math.log2(num / den / 440) : best.m;
}

/**
 * Procesa una toma. item: { kind: 'melodia'|'bajo'|'acorde', midi?, pc? }.
 * Quita el retumbo grave, mide la nota, corta donde se acabó el aire, aplana el volumen del
 * sostenido (sin tocar el ataque) y calcula el bucle. Mismo criterio que tools/pulir-muestras.py
 * (que además reduce el ruido entre armónicos).
 * Devuelve { ok, error?, warnings[], verdict: 'ok'|'octava'|'distinta', measured, sample? }.
 */
export function processTake(raw, srIn, item) {
  const warnings = [];
  let peakIn = 0; for (let i = 0; i < raw.length; i++) peakIn = Math.max(peakIn, Math.abs(raw[i]));
  if (peakIn < 0.005) return { ok: false, error: 'No se oyó nada. Revisa el micrófono y vuelve a grabar.' };
  if (peakIn > 0.985) warnings.push('La grabación se saturó: aleja un poco el micrófono o baja la presión del fuelle.');
  const sr = SAMPLE_SR;
  const x0 = resample(raw, srIn, sr);
  const mel = item.kind === 'melodia';

  // 1. Retumbo grave (aire del fuelle, golpes, portátil vibrando)
  const fExp = mel ? mtof(item.midi) : mtof(36 + item.pc);
  if (mel && lowFraction(x0, sr, 0.8 * fExp) > 0.6) {
    return { ok: false, error: 'Se oye sobre todo un retumbo grave (aire del fuelle, golpes o el portátil vibrando) y la nota queda tapada. Pon el portátil sobre una mesa firme, a un metro del fuelle, y vuelve a grabar.' };
  }
  const x = highpass(x0, sr, mel ? Math.max(100, 0.7 * fExp) : 40);

  // 2. Arranque (donde la nota se mantiene fuerte 100 ms) y fin del aire
  const env = envelope(x, sr, 0.03), E = env.e, n = E.length;
  let mx = 0; for (const v of E) mx = Math.max(mx, v);
  const sorted = Array.from(E).sort((a, b) => a - b);
  if (mx < sorted[Math.floor(n * 0.1)] * 4) return { ok: false, error: 'Hay mucho ruido de fondo y no se distingue la nota. Busca un lugar más silencioso.' };
  const holdF = 20;
  let first = -1;
  for (let f = 0, run = 0; f < n; f++) { run = E[f] > 0.3 * mx ? run + 1 : 0; if (run >= holdF) { first = f - holdF + 1; break; } }
  if (first < 0) return { ok: false, error: 'La nota fue muy corta. Mantén el botón al menos un segundo y medio.' };
  let onF = first; while (onF > 0 && E[onF - 1] > 0.15 * mx) onF--;
  const start = Math.max(0, onF * env.hop - Math.round(0.01 * sr));
  const a = onF * env.hop + Math.round(ATTACK * sr);
  const envS = envelope(x, sr, 0.06);
  const tail = []; for (let i = a; i < x.length; i += envS.hop) tail.push(envS.at(i));
  const loud = tail.filter((v) => v > 0.15 * mx); // mediana del sonido, sin el silencio del final
  const med = loud.sort((p, q) => p - q)[Math.floor(loud.length / 2)] || 0;
  let endF = tail.length;
  for (let f = 0, run = 0; f < tail.length; f++) { run = tail[f] < 0.4 * med ? run + 1 : 0; if (run >= 12) { endF = f - 11; break; } }
  const end = Math.min(x.length - Math.round(0.01 * sr), a + endF * envS.hop, start + Math.round(MAX_SEC * sr));
  const susSec = (end - a) / sr;
  if (susSec < MIN_LOOP + 0.1) return { ok: false, error: `El sonido parejo duró ${Math.max(0, susSec + ATTACK).toFixed(1)} s. Mantén el botón con el fuelle constante al menos un segundo y medio.` };

  // 3. Altura medida (sobre el sostenido ya filtrado)
  const sus = x.subarray(a, end);
  let measured, verdict;
  if (mel) {
    const m = melodyPitch(sus, sr, item.midi), r = Math.round(m);
    measured = { midi: r, cents: Math.round((m - r) * 100), name: midiName(r) };
    const d = r - item.midi;
    verdict = d === 0 ? 'ok' : d % 12 === 0 ? 'octava' : 'distinta';
    measured.octave = verdict === 'octava' ? d / 12 : 0;
  } else if (item.kind === 'bajo') {
    const m = bassPitch(sus, sr), pc = ((Math.round(m) % 12) + 12) % 12;
    measured = { pc, name: pcName(pc), lowMidi: Math.round(m) };
    verdict = pc === item.pc ? 'ok' : 'distinta';
  } else {
    const { c, lowPeak } = chroma(sus, sr, 60, 1000);
    const ch = chordFromChroma(c);
    measured = { pc: ch.root, quality: ch.quality, name: `${pcName(ch.root)} ${ch.quality}`, lowMidi: lowPeak ? Math.round(lowPeak) : null };
    verdict = ch.root === item.pc ? 'ok' : 'distinta';
  }

  // 4. Sostenido parejo: aplana las subidas y bajadas del fuelle (el ataque queda intacto)
  const seg = x.slice(start, end);
  const a2 = a - start, ref = envS.at(a), ramp = Math.round(0.05 * sr);
  const flat = envelope(seg, sr, 0.08);
  for (let i = a2; i < seg.length; i++) {
    let g = Math.min(2.5, Math.max(0.4, ref / flat.at(i)));
    if (i - a2 < ramp) g = 1 + (g - 1) * ((i - a2) / ramp);
    seg[i] *= g;
  }

  // 5. Bucle y nivel
  const loop = makeLoop(seg, sr, a2 + Math.round(0.04 * sr), seg.length, { W: Math.round((mel ? 0.008 : 0.03) * sr) });
  const pcm = loop.le > loop.ls ? seg.slice(0, loop.le) : seg;
  if (loop.score < 0.6) warnings.push('El sostenido no quedó muy parejo; si al mantener el botón se oye un salto, graba otra vez con presión constante.');
  let s2 = 0, n2 = 0;
  for (let i = loop.ls; i < (loop.le || pcm.length); i++) { s2 += pcm[i] * pcm[i]; n2++; }
  let pk = 0; for (let i = 0; i < pcm.length; i++) pk = Math.max(pk, Math.abs(pcm[i]));
  const g = Math.min(TARGET_RMS / (Math.sqrt(s2 / Math.max(1, n2)) + 1e-9), 0.98 / (pk + 1e-9));
  for (let i = 0; i < pcm.length; i++) pcm[i] *= g;
  const fi = Math.round(0.003 * sr); for (let i = 0; i < fi && i < pcm.length; i++) pcm[i] *= i / fi;

  return {
    ok: true, warnings, verdict, measured,
    sample: { pcm, sr, loopStart: loop.ls / sr, loopEnd: loop.le / sr, loopScore: +loop.score.toFixed(3) },
  };
}
