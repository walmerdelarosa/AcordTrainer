// Limpieza y relleno de la melodía extraída de un video (sirve para cualquier detector).
// Sin DOM: se prueba en Node con tools/eval-canciones.mjs.
import * as T from '../theory.js';
import { buttons } from '../instrument.js';
import { fft, hann } from './fft.js';
import { analyzeBuffer } from './tracker.js';

/** Lleva cada nota detectada a una altura que exista en el teclado (misma clase, octava más cercana). */
export function foldToInstrument(tuning, notes) {
  const avail = [...new Set(buttons(tuning).flatMap((b) => [b.push, b.pull]))];
  return notes.map((n) => {
    const pc = T.midiToPc(n.midi);
    let best = null;
    for (const m of avail) if (T.midiToPc(m) === pc && (best == null || Math.abs(m - n.midi) < Math.abs(best - n.midi))) best = m;
    return { ...n, midi: best ?? n.midi, heard: n.midi };
  });
}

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

// ---------------------------------------------------------------------------------------------
// ¿Suena a acordeón? Clasificador de notas con cinco medidas, calculadas con los cuadros del
// detector que caen dentro de la nota y cerca de su altura:
//   vibrato     variación de la altura (cents): la lengüeta es muy estable, la voz tiene vibrato
//   registro    cuánto baja la nota de Do5: la voz suele cantar más grave que la melodía
//   claridad    saliencia armónica media
//   estabilidad fracción de cuadros que se quedan en la nota (los ruidos saltan de altura)
//   duración    (log) las muy cortas suelen ser golpes o armónicos sueltos
// Pesos ajustados con el banco sintético de tools/banco (muestras reales del acordeón + voz
// sintética) y validados con otro banco aparte. Hay que revisarlos con canciones reales.
const CLF = {
  mu: [1.022, 0.5201, 0.7978, 0.8265, 0.6246],
  sd: [0.8079, 0.7754, 0.0962, 0.1112, 0.6135],
  w: [-0.939, -0.762, 0.324, 0.143, 0.26],
  b: 0.401,
};
export const STRENGTH = { suave: 0.28, normal: 0.4, fuerte: 0.55 };

/** Medidas de una nota a partir de los cuadros del detector ({ t, midi, clarity }). */
export function noteFeatures(n, frames, i0 = 0) {
  const heard = Math.round(n.heard ?? n.midi);
  let k = i0;
  while (k < frames.length && frames[k].t < n.start) k++;
  const c = [];
  let tot = 0, clar = 0;
  for (let j = k; j < frames.length && frames[j].t <= n.end; j++) {
    const f = frames[j];
    if (!(f.midi > 0)) continue;
    tot++;
    const d = (f.midi - heard) * 100;
    if (Math.abs(d) < 70) { c.push(d); clar += f.clarity || 0; }
  }
  const mean = c.reduce((a, b) => a + b, 0) / Math.max(1, c.length);
  const sd = Math.sqrt(c.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, c.length));
  return {
    sd, cents: mean, heard,
    clar: c.length ? clar / c.length : 0,
    frac: tot ? c.length / tot : 0,
    dur: n.end - n.start,
    next: k,
  };
}

/** Probabilidad (0–1) de que la nota sea del acordeón. */
export function accordionProb(f) {
  const x = [Math.min(f.sd, 40) / 10, Math.max(0, 72 - f.heard) / 6, f.clar, f.frac, Math.log(Math.max(f.dur, 0.03) / 0.1)];
  let z = CLF.b;
  for (let i = 0; i < 5; i++) z += CLF.w[i] * ((x[i] - CLF.mu[i]) / CLF.sd[i]);
  return 1 / (1 + Math.exp(-z));
}

const pcOf = (m) => ((Math.round(m) % 12) + 12) % 12;

/** Une las notas partidas: X, (algo corto y dudoso), X → una sola X; y X X casi pegadas. */
function mergeFragments(notes) {
  let out = notes.slice();
  for (let changed = true; changed;) {
    changed = false;
    const next = [];
    for (let i = 0; i < out.length; i++) {
      const a = next[next.length - 1], b = out[i], c = out[i + 1];
      if (a && c && pcOf(a.midi) === pcOf(c.midi) && pcOf(b.midi) !== pcOf(a.midi) && b.end - b.start < 0.12 && b.p < 0.5 && c.start - a.end < 0.2) {
        a.end = c.end; a.p = Math.max(a.p, c.p); i++; changed = true; continue;
      }
      if (a && pcOf(a.midi) === pcOf(b.midi) && b.start - a.end < 0.035) { a.end = b.end; a.p = Math.max(a.p, b.p); changed = true; continue; }
      next.push({ ...b });
    }
    out = next;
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

/**
 * Armónicos y pedazos: si después de la nota A aparece B (misma nota, o su quinta o su tercera
 * arriba) sin que A deje de sonar en el espectro, B no es una nota nueva: es A que sigue y el
 * detector saltó a un armónico o la partió. Se une a A.
 */
function absorbHarmonics(notes, probe) {
  const out = [];
  for (const b of notes) {
    const a = out[out.length - 1];
    if (a && probe && b.start - a.end < 0.12) {
      const rel = (pcOf(b.midi) - pcOf(a.midi) + 12) % 12;
      if (rel === 0 || rel === 7 || rel === 4) {
        const ha = a.heard ?? a.midi;
        const ref = probe((a.start + a.end) / 2, ha);
        const at = rel === 0 ? (a.end + b.start) / 2 : Math.min(b.start + 0.06, (b.start + b.end) / 2);
        const keep = probe(at, ha) / Math.max(1e-9, ref);
        if (keep > (rel === 0 ? 0.75 : 0.55)) { a.end = Math.max(a.end, b.end); a.p = Math.max(a.p, rel === 0 ? b.p : a.p); continue; }
      }
    }
    out.push({ ...b });
  }
  return out;
}

/** Tonalidad aproximada (clases de nota de la escala mayor que más duración explica). */
export function estimateScale(notes) {
  const w = new Array(12).fill(0);
  for (const n of notes) w[pcOf(n.midi)] += (n.end - n.start) * (n.p ?? 1);
  let best = null;
  for (let r = 0; r < 12; r++) {
    const set = [0, 2, 4, 5, 7, 9, 11].map((s) => (r + s) % 12);
    const score = set.reduce((a, p) => a + w[p], 0);
    if (!best || score > best.score) best = { root: r, set: new Set(set), score };
  }
  const total = w.reduce((a, b) => a + b, 0) || 1;
  return { ...best, fit: best.score / total };
}

// ---------------------------------------------------------------------------------------------
// Relleno de huecos. Dos fuentes, y las notas que agregan quedan marcadas como predichas:
//  1. Re-escucha: dentro de un hueco de la melodía se vuelve a analizar el audio con un umbral
//     más bajo y solo se acepta lo que suena claramente a acordeón y cabe en la tonalidad.
//  2. Repetición: el vallenato repite frases. Si lo que rodea al hueco (notas de antes y de
//     después) aparece igual en otra parte de la canción, se copia lo que allí suena en medio.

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
          const h = n.heard ?? n.midi, mid = (t0 + t1) / 2;
          const ratio = probe(mid, h) / Math.max(1e-9, probe((n.start + n.end) / 2, h));
          if (ratio < 0.3) continue;
        }
        added.push({ midi: n.midi, heard: n.heard, start: t0, end: t1, p: 0.5, predicted: 'repeticion', from: n.start });
      }
    }
  }
  return added;
}

/** Devuelve las notas descartadas que la canción confirma: la misma nota aparece, ya aceptada,
 * en otra repetición de la frase (al desfase de repetición, con un margen por tempo). */
function rescueByRepetition(kept, removed, ch, minP) {
  if (!ch || !removed.length) return [];
  const lags = repeatLags(ch).map((L) => L * ch.hop);
  const ok = [];
  for (const n of removed) {
    if (n.p < minP || n.end - n.start < 0.06) continue;
    let votes = 0;
    for (const L of lags) for (const sgn of [1, -1]) {
      const t = n.start + sgn * L;
      if (kept.some((m) => pcOf(m.midi) === pcOf(n.midi) && Math.abs(m.start - t) <= 0.15)) votes++;
    }
    if (votes >= 1) ok.push({ ...n, rescued: true });
  }
  return ok;
}

function hasNoteNear(notes, t, pc, tol = 0.09) {
  return notes.some((n) => Math.abs(n.start - t) <= tol && (pc == null || pcOf(n.midi) === pc));
}

/**
 * Limpia y completa la melodía. notes: [{ start, end, midi, heard }] ya llevadas al teclado.
 * opts: { tuning, frames, samples, sampleRate, reanalyze(from, to) => Promise<notes>,
 *         filter: true, fill: true, strength: 'normal' }
 * Devuelve { notes, removed, stats }. Cada nota lleva p (probabilidad de acordeón) y, si se
 * agregó, predicted: 'reescucha' | 'repeticion'.
 */
export async function refineMelody(notes, opts = {}) {
  const { frames = [], filter = true, fill = true, strength = 'normal', samples, sampleRate } = opts;
  const probe = samples ? makeProbe(samples, sampleRate) : null;
  const reanalyze = opts.reanalyze || (samples ? (from, to) => relisten(samples, sampleRate, from, to) : null);
  const th = STRENGTH[strength] ?? STRENGTH.normal;
  // 1. Probabilidad de acordeón de cada nota
  let k = 0;
  let scored = notes.map((n) => {
    if (!frames.length) return { ...n, p: 0.6 };
    const f = noteFeatures(n, frames, Math.max(0, k - 50));
    k = f.next;
    return { ...n, p: accordionProb(f), sd: f.sd };
  });
  // 2. Notas partidas y saltos a armónicos
  scored = mergeFragments(scored);
  scored = absorbHarmonics(scored, probe);
  // 3. Filtro de ruido
  let kept = scored, removed = [];
  if (filter) {
    kept = scored.filter((n) => n.p >= th);
    removed = scored.filter((n) => n.p < th);
    // Fuera de la escala y dudosa: fuera (si la canción se ajusta bien a una escala)
    const sc = estimateScale(kept);
    if (sc.fit > 0.85) {
      const out = kept.filter((n) => !sc.set.has(pcOf(n.midi)) && n.p < th + 0.2);
      removed = removed.concat(out);
      kept = kept.filter((n) => !out.includes(n));
    }
  }
  const ch = samples ? chromagram(samples, sampleRate) : null;
  if (filter && ch) {
    const back = rescueByRepetition(kept, removed, ch, th * 0.4);
    if (back.length) {
      const ids = new Set(back.map((n) => n.start));
      removed = removed.filter((n) => !ids.has(n.start));
      kept = [...kept, ...back].sort((a, b) => a.start - b.start);
    }
  }
  const stats = { input: notes.length, removed: removed.length, reescucha: 0, repeticion: 0 };
  if (!fill || kept.length < 6) return { notes: kept, removed, stats };

  const ioi = typicalIoi(kept);
  const minGap = Math.max(0.3, ioi * 2.2);
  // 4. Re-escucha dentro de los huecos
  if (reanalyze) {
    const sc = estimateScale(kept);
    const extra = [];
    for (const g of findGaps(kept, minGap)) {
      const cand = await reanalyze(g.from + 0.03, g.to - 0.03);
      for (const c of cand) {
        if (c.p >= Math.max(th + 0.2, 0.6) && (sc.fit < 0.7 || sc.set.has(pcOf(c.midi))) && c.end - c.start >= 0.08) {
          extra.push({ ...(opts.tuning ? foldToInstrument(opts.tuning, [c])[0] : c), heard: c.heard ?? c.midi, p: c.p, predicted: 'reescucha' });
        }
      }
    }
    stats.reescucha = extra.length;
    kept = [...kept, ...extra].sort((a, b) => a.start - b.start);
  }
  // 5. Repetición de frases
  const rep = fillByRepetition(kept, { minGap, ch, probe, debug: opts.debug });
  stats.repeticion = rep.length;
  kept = [...kept, ...rep].sort((a, b) => a.start - b.start);
  return { notes: kept, removed, stats };
}

/** Vuelve a escuchar un tramo con un umbral más bajo y devuelve notas con su probabilidad. */
export async function relisten(samples, sr, from, to) {
  const pad = 0.1, a = Math.max(0, Math.floor((from - pad) * sr)), b = Math.min(samples.length, Math.ceil((to + pad) * sr));
  if (b - a < 2048 + 256) return [];
  const seg = samples.subarray(a, b);
  const r = await analyzeBuffer(seg, sr, { frameSize: 2048, hop: 256, algorithm: 'salience', detector: { minRms: 0.008, minClarity: 0.15 } });
  const off = a / sr;
  const frames = r.frames.map((f) => ({ ...f, t: f.t + off }));
  return cleanNotes(r.notes).map((n) => ({ ...n, start: n.start + off, end: n.end + off, heard: n.midi }))
    .filter((n) => n.start >= from && n.start < to)
    .map((n) => ({ ...n, p: accordionProb(noteFeatures(n, frames)) }));
}
