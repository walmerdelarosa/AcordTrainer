// Melodía de la red: une notas partidas y rellena los huecos copiando otra repetición de la frase.
//
// El vallenato repite frases. Donde la red no oye el acordeón (normalmente porque la voz lo tapa),
// se busca la misma parte en otra repetición de la canción con el cromagrama del audio completo
// (bajos y acordes siguen sonando debajo de la voz) y se copia lo que allí suena. Cada nota copiada
// se acepta solo si su frecuencia tiene energía en el hueco, y queda marcada como predicha
// (predicted: 'repeticion'), para comprobarla a oído.
import { fft, hann } from './fft.js';

const pcOf = (m) => ((Math.round(m) % 12) + 12) % 12;

/** Une notas repetidas separadas por huecos mínimos (artefactos del trémolo) y quita las muy cortas. */
export function cleanNotes(notes, { minDur = 0.07, mergeGap = 0.03 } = {}) {
  const out = [];
  for (const n of notes) {
    const prev = out[out.length - 1];
    if (prev && prev.midi === n.midi && n.start - prev.end < mergeGap) { prev.end = n.end; continue; }
    if (n.end - n.start >= minDur) out.push({ ...n });
  }
  return out;
}

/** Magnitud del espectro (suma de los dos primeros armónicos) de la frecuencia f, en t. */
function makeProbe(samples, sr, N = 2048) {
  const w = hann(N), re = new Float64Array(N), im = new Float64Array(N);
  const cache = new Map();
  const spec = (t) => {
    const key = Math.round(t * 200);
    if (cache.has(key)) return cache.get(key);
    const a = Math.round(t * sr) - N / 2;
    for (let i = 0; i < N; i++) { const j = a + i; re[i] = j >= 0 && j < samples.length ? samples[j] * w[i] : 0; im[i] = 0; }
    fft(re, im);
    const mag = new Float32Array(N / 2);
    for (let k = 0; k < N / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    cache.set(key, mag);
    return mag;
  };
  return (t, midi) => {
    const mag = spec(t), f0 = 440 * 2 ** ((midi - 69) / 12);
    let e = 0;
    for (const h of [1, 2]) {
      const k = Math.round((f0 * h * N) / sr);
      if (k + 1 < mag.length) e += Math.max(mag[k - 1], mag[k], mag[k + 1]);
    }
    return e;
  };
}

// Huecos y repetición de frases
/** Huecos dentro de la melodía (no al principio ni al final). */
function findGaps(notes, minGap) {
  const gaps = [];
  for (let i = 0; i + 1 < notes.length; i++) {
    const g = notes[i + 1].start - notes[i].end;
    if (g >= minGap && g < 6) gaps.push({ i, from: notes[i].end, to: notes[i + 1].start });
  }
  return gaps;
}

function typicalIoi(notes) {
  const d = [];
  for (let i = 1; i < notes.length; i++) d.push(notes[i].start - notes[i - 1].start);
  d.sort((a, b) => a - b);
  return d.length ? d[Math.floor(d.length / 2)] : 0.25;
}

/** Cromagrama: energía de cada clase de nota cada 0,1 s (80–2000 Hz), normalizado. */
export function chromagram(samples, sr, hopSec = 0.1) {
  const N = 4096, hop = Math.round(hopSec * sr), w = hann(N);
  const re = new Float64Array(N), im = new Float64Array(N);
  const binPc = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = (k * sr) / N;
    if (f >= 80 && f <= 2000) binPc[k] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12;
  }
  const frames = [];
  for (let a = 0; a + N <= samples.length; a += hop) {
    for (let i = 0; i < N; i++) { re[i] = samples[a + i] * w[i]; im[i] = 0; }
    fft(re, im);
    const c = new Float64Array(12);
    for (let k = 1; k < N / 2; k++) if (binPc[k] >= 0) c[binPc[k]] += Math.log1p(Math.hypot(re[k], im[k]));
    let nrm = 0; for (let i = 0; i < 12; i++) { c[i] -= 0; nrm += c[i] * c[i]; }
    // quitar la media (la energía pareja de todas las notas no dice nada) y normalizar
    const mean = c.reduce((x, y) => x + y, 0) / 12;
    nrm = 0; for (let i = 0; i < 12; i++) { c[i] -= mean; nrm += c[i] * c[i]; }
    nrm = Math.sqrt(nrm) || 1;
    for (let i = 0; i < 12; i++) c[i] /= nrm;
    frames.push(c);
  }
  return { frames, hop: hop / sr, t0: N / 2 / sr };
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < 12; i++) s += a[i] * b[i]; return s; };

/** Desfases a los que la canción se repite (parecido armónico medio entre t y t + L). */
function repeatLags(ch) {
  const F = ch.frames, T = F.length, minL = Math.round(2 / ch.hop), maxL = Math.min(Math.round(120 / ch.hop), Math.floor(T * 0.85));
  const S = new Float64Array(maxL + 1);
  for (let L = minL; L <= maxL; L++) {
    let s = 0;
    for (let t = 0; t + L < T; t++) s += dot(F[t], F[t + L]);
    S[L] = s / (T - L);
  }
  const vals = Array.from(S.slice(minL, maxL + 1)).sort((x, y) => x - y);
  const med = vals[Math.floor(vals.length / 2)] ?? 0;
  const peaks = [];
  for (let L = minL + 1; L < maxL; L++) if (S[L] >= S[L - 1] && S[L] >= S[L + 1] && S[L] > med) peaks.push([L, S[L]]);
  peaks.sort((x, y) => y[1] - x[1]);
  const lags = [];
  for (const [L] of peaks) {
    if (lags.some((x) => Math.abs(x - L) < 1.5 / ch.hop)) continue;
    lags.push(L);
    if (lags.length >= 4) break;
  }
  return lags;
}

/** Parecido armónico medio entre los tramos [a, b) y [a + L, b + L) (en cuadros). */
function localSim(ch, a, b, L) {
  let s = 0, n = 0;
  for (let t = a; t < b; t++) { const u = t + L; if (t < 0 || u < 0 || u >= ch.frames.length || t >= ch.frames.length) continue; s += dot(ch.frames[t], ch.frames[u]); n++; }
  return n ? s / n : -1;
}

/**
 * Rellena huecos con la misma parte de otra repetición de la canción. Se usa el parecido
 * armónico del audio completo (bajos, acordes y el propio acordeón siguen sonando debajo de la
 * voz) para encontrar la repetición y alinearla; cada nota copiada se acepta solo si su
 * frecuencia tiene energía en el hueco.
 */
function fillByRepetition(notes, { minGap, ch, probe, debug }) {
  if (!ch || ch.frames.length < 40) return [];
  const lags = repeatLags(ch);
  // referencia: parecido entre tramos al azar de la misma canción
  let base = 0, nb = 0;
  for (let i = 0; i < 400; i++) {
    const a = (i * 7919) % ch.frames.length, b = (i * 104729 + 13) % ch.frames.length;
    if (Math.abs(a - b) < 20) continue;
    base += dot(ch.frames[a], ch.frames[b]); nb++;
  }
  base /= Math.max(1, nb);
  const need = base + 0.55 * (1 - base);
  const real = notes.filter((n) => !n.predicted);
  const toF = (t) => Math.round((t - ch.t0) / ch.hop);
  const added = [];
  for (const g of findGaps(notes, minGap)) {
    // trozos de hasta 3 s, cada uno con su mejor repetición
    for (let c0 = g.from; c0 < g.to - 0.1; c0 += 3) {
      const c1 = Math.min(g.to, c0 + 3), fa = toF(c0), fb = toF(c1);
      let best = null;
      for (const L0 of lags) for (const sign of [1, -1]) for (let d = -3; d <= 3; d++) {
        const L = sign * L0 + d;
        const sim = localSim(ch, fa, fb, L);
        if (!best || sim > best.sim) best = { L, sim };
      }
      if (debug) debug.push({ gap: [c0.toFixed(1), c1.toFixed(1)], sim: best?.sim?.toFixed(2), need: need.toFixed(2), L: best ? (best.L * ch.hop).toFixed(2) : null });
      if (!best || best.sim < need) continue;
      const Ls = best.L * ch.hop;
      for (const n of real) {
        if (n.start < c0 + Ls + 0.03 || n.start >= c1 + Ls - 0.03) continue;
        const t0 = n.start - Ls, t1 = Math.min(n.end - Ls, g.to);
        if (t1 - t0 < 0.06 || hasNoteNear(notes.concat(added), t0, null, 0.07)) continue;
        if (probe) {
          const h = n.midi, mid = (t0 + t1) / 2;
          const ratio = probe(mid, h) / Math.max(1e-9, probe((n.start + n.end) / 2, h));
          if (ratio < 0.3) continue;
        }
        added.push({ midi: n.midi, start: t0, end: t1, p: 0.5, predicted: 'repeticion', from: n.start });
      }
    }
  }
  return added;
}

function hasNoteNear(notes, t, pc, tol = 0.09) {
  return notes.some((n) => Math.abs(n.start - t) <= tol && (pc == null || pcOf(n.midi) === pc));
}

/**
 * Rellena los huecos de la melodía por repetición.
 * notes: [{ start, end, midi }]; opts: { samples, sampleRate, debug }.
 * Devuelve { notes, added } (las agregadas llevan predicted: 'repeticion').
 */
export function fillGaps(notes, { samples, sampleRate, debug } = {}) {
  if (!samples || notes.length < 6) return { notes, added: 0 };
  const probe = makeProbe(samples, sampleRate);
  const ch = chromagram(samples, sampleRate);
  const minGap = Math.max(0.3, typicalIoi(notes) * 2.2);
  const rep = fillByRepetition(notes, { minGap, ch, probe, debug });
  return { notes: [...notes, ...rep].sort((a, b) => a.start - b.start), added: rep.length };
}
