// Detector neuronal (AcordNet, entrenado con ml/entrenar.py) para sacar canciones de videos.
// Corre en el navegador con onnxruntime-web; el modelo (models/acordnet.onnx) y su configuración
// (models/acordnet.json) se publican junto con la app. Si no existen, la app usa los detectores
// clásicos (saliencia + bajos).
//
// La decodificación es la misma que ml/decodificar.py: si cambias una, cambia la otra.
import { logSpec } from './features.js';
import { resampleSpeed, speedFor } from './tuning.js';
import { buttons, bassPositions } from '../instrument.js';
import { bestShift } from '../adapt.js';

export const ORT_VERSION = '1.31.1';
export const ORT_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const MODEL_JSON = 'models/acordnet.json', MODEL_ONNX = 'models/acordnet.onnx';
const CHUNK = 1500; // cuadros por trozo (~17 s)

const MIN_FRAMES = 5, GAP_FRAMES = 2, LH_GAP = 8, LH_WIN = 6, LH_MAX = 52;
const LH_KINDS = ['bajo', 'mayor', 'menor'];

let cfgP = null, sessP = null;

/** Configuración del modelo publicado, o null si no hay modelo. */
export function neuralConfig() {
  if (!cfgP) cfgP = fetch(MODEL_JSON, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return cfgP;
}

async function session(ortUrl) {
  if (!sessP) {
    sessP = (async () => {
      const ort = await import(/* @vite-ignore */ ortUrl || ORT_CDN + 'ort.wasm.min.mjs');
      ort.env.wasm.wasmPaths = ortUrl ? ortUrl.replace(/[^/]+$/, '') : ORT_CDN;
      // Sin aislamiento de origen (GitHub Pages) no hay hilos: un solo hilo
      ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
      const s = await ort.InferenceSession.create(MODEL_ONNX, { executionProviders: ['wasm'] });
      return { ort, s };
    })();
    sessP.catch(() => { sessP = null; });
  }
  return sessP;
}

function resampleLinear(x, from, to) {
  if (from === to) return x;
  const n = Math.floor(x.length * to / from), y = new Float32Array(n), r = from / to;
  for (let i = 0; i < n; i++) { const p = i * r, k = Math.floor(p), f = p - k; y[i] = (x[k] ?? 0) * (1 - f) + (x[k + 1] ?? 0) * f; }
  return y;
}

/**
 * Analiza un audio mono. Devuelve { notes: [{ midi, start, end, conf, dyad? }], bass: [{ start, end, kind, pc, quality, conf }], all }.
 * notes es la línea melódica (la voz más aguda); all trae todas las notas (terceras, sextas).
 */
/**
 * perfil: 'baja' | 'normal' | 'alta' (umbrales_perfiles del modelo; si no los trae, los de siempre).
 * instrument: aplicar la máscara del Cinco Letras (por defecto sí). mask = { shift, fit, apply }.
 */
export async function analyzeNeural(samples, sampleRate, { onProgress, ortUrl, perfil, instrument = true } = {}) {
  const cfg = await neuralConfig();
  if (!cfg) throw new Error('No hay modelo neuronal publicado (models/acordnet.json).');
  const prog = (p) => onProgress && onProgress(Math.max(0, Math.min(1, p)));
  const x = resampleLinear(samples, sampleRate, cfg.sr);
  prog(0.02);
  const { ort, s } = await session(ortUrl);
  prog(0.08);
  const { data, T } = await logSpec(x, cfg, (p) => prog(0.08 + p * 0.3));
  const F = cfg.n_bins, N = cfg.n_mel;
  const frame = new Float32Array(T * N), onset = new Float32Array(T * N), lh = new Float32Array(T * 36), lho = new Float32Array(T);
  const ctx = cfg.contexto ?? 40;
  for (let start = 0; start < T; start += CHUNK) {
    const a = Math.max(0, start - ctx), b = Math.min(T, start + CHUNK + ctx), end = Math.min(T, start + CHUNK);
    const feats = new ort.Tensor('float32', data.subarray(a * F, b * F), [1, b - a, F]);
    const out = await s.run({ feats });
    const off = start - a, rows = end - start;
    frame.set(out.frame.data.subarray(off * N, (off + rows) * N), start * N);
    onset.set(out.onset.data.subarray(off * N, (off + rows) * N), start * N);
    lh.set(out.lh.data.subarray(off * 36, (off + rows) * 36), start * 36);
    lho.set(out.lh_onset.data.subarray(off, off + rows), start);
    prog(0.4 + 0.55 * (end / T));
    await new Promise((r) => setTimeout(r, 0));
  }
  const u = (perfil && cfg.umbrales_perfiles?.[perfil]) || cfg.umbrales, fs = cfg.hop / cfg.sr;
  let all = decodeNotes(frame, onset, T, N, cfg.mel_lo, u, fs);
  let bass = decodeBass(lh, lho, T, u, fs);
  // Máscara del instrumento: con el transporte de la canción ya estimado, solo quedan las
  // alturas y los bajos que existen en el acordeón de la grabación (ver instrumentMask)
  let mask = null;
  if (instrument) {
    mask = maskPlan(topLine(all), bass);
    if (mask.apply) {
      const m = applyMask({ frame, onset, lh }, T, N, cfg.mel_lo, mask.shift);
      all = decodeNotes(m.frame, m.onset, T, N, cfg.mel_lo, u, fs);
      bass = decodeBass(m.lh, lho, T, u, fs);
    }
  }
  prog(1);
  return { notes: topLine(all), bass, all, mask };
}

// ----- Afinación: el espectro mide, la red decide -----
// Los cents los mide el espectro (js/pitch/tuning.js), que es una medida física. La red no sirve
// para medirlos: entrenada para tolerar desafinación, responde con una meseta ancha y con sesgo.
// Pero sí sirve para decidir, en cada mano, si corregir le ayuda o le estorba (trémolos
// asimétricos, caja de los bajos afinada distinto): se compara su confianza sin corregir y
// corrigiendo, sobre tres tramos de 8 s. Igual que ml/afinacion.py → correcciones_con_red().
export const NET_TUNE = { tramo: 8 };

/** Confianza de la red: media, sobre los cuadros, de la nota más probable. */
export function netScore(frame, T, N) {
  let s = 0;
  for (let t = 0; t < T; t++) { let m = 0; for (let n = 0; n < N; n++) if (frame[t * N + n] > m) m = frame[t * N + n]; s += m; }
  return T ? s / T : 0;
}

/** Tres tramos (25 %, 50 % y 75 % de la canción) pegados, o todo si es corta. */
export function tuneExcerpt(x, sr, seg = NET_TUNE.tramo) {
  const L = Math.round(seg * sr);
  if (x.length <= 4 * L) return x;
  const out = new Float32Array(3 * L);
  [0.25, 0.5, 0.75].forEach((q, i) => out.set(x.subarray(Math.floor(x.length * q), Math.floor(x.length * q) + L), i * L));
  return out;
}

/** Decisión por mano: corregir solo si la red queda igual o más segura. */
export const handFix = (cents, s0, s1) => ({ mel: s1.mel >= s0.mel ? cents : 0, lh: s1.lh >= s0.lh ? cents : 0 });

/**
 * ¿Le conviene a la red corregir `cents`? Devuelve { mel, lh } con la corrección de cada mano
 * (cents o 0) y los puntajes { s0, s1 } sin corregir y corrigiendo.
 */
export async function tuneNeural(samples, sampleRate, cents, { onProgress, ortUrl } = {}) {
  const cfg = await neuralConfig();
  if (!cfg) throw new Error('No hay modelo neuronal publicado (models/acordnet.json).');
  const { ort, s } = await session(ortUrl);
  const seg = tuneExcerpt(resampleLinear(samples, sampleRate, cfg.sr), cfg.sr);
  const score = async (c, i) => {
    const { data, T } = await logSpec(resampleSpeed(seg, speedFor(c)), cfg);
    const out = await s.run({ feats: new ort.Tensor('float32', data, [1, T, cfg.n_bins]) });
    onProgress?.(i / 2);
    await new Promise((r) => setTimeout(r, 0));
    return { mel: netScore(out.frame.data, T, cfg.n_mel), lh: netScore(out.lh.data, T, 36) };
  };
  const s0 = await score(0, 1), s1 = await score(cents, 2);
  return { ...handFix(cents, s0, s1), s0, s1 };
}

const isPeak = (v, k, r, len, stride = 1, off = 0) => {
  const x = v[k * stride + off];
  for (let j = Math.max(0, k - r); j <= Math.min(len - 1, k + r); j++) if (v[j * stride + off] > x) return false;
  return true;
};

/** Igual que ml/decodificar.py → notas(). */
export function decodeNotes(frame, onset, T, N, melLo, u, fs) {
  const MIN = u.min_frames ?? MIN_FRAMES; // perfil alta: 3 cuadros (35 ms), para adornos rápidos
  const out = [];
  const covered = new Uint8Array(T * N);
  for (let n = 0; n < N; n++) {
    const f = (k) => frame[k * N + n], o = (k) => onset[k * N + n];
    for (let k = 0; k < T;) {
      if (o(k) >= u.onset && isPeak(onset, k, 1, T, N, n)) {
        let e = k + 1, gap = 0;
        while (e < T) {
          if (e - k >= MIN && o(e) >= u.onset && isPeak(onset, e, 1, T, N, n)) break;
          gap = f(e) >= u.frame ? 0 : gap + 1;
          if (gap > GAP_FRAMES) break;
          e++;
        }
        const end = e - gap;
        if (end - k >= MIN) {
          let c = 0; for (let j = k; j < end; j++) { c += f(j); covered[j * N + n] = 1; }
          out.push({ start: k * fs, end: end * fs, midi: melLo + n, conf: c / (end - k) });
        }
        k = Math.max(e, k + 1);
        continue;
      }
      k++;
    }
    for (let k = 0; k < T;) {
      if (f(k) >= u.frame_solo && !covered[k * N + n]) {
        let e = k; let c = 0;
        while (e < T && f(e) >= u.frame && !covered[e * N + n]) { c += f(e); e++; }
        if (e - k >= 2 * MIN) out.push({ start: k * fs, end: e * fs, midi: melLo + n, conf: c / (e - k) });
        k = e + 1;
        continue;
      }
      k++;
    }
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end || a.midi - b.midi);
}

/** Igual que ml/decodificar.py → mano_izquierda(). */
export function decodeBass(lh, lho, T, u, fs) {
  const peaks = [];
  for (let k = 0; k < T; k++) if (lho[k] >= u.lh && isPeak(lho, k, 2, T) && (!peaks.length || k - peaks[peaks.length - 1] >= LH_GAP)) peaks.push(k);
  const ev = [];
  peaks.forEach((k, i) => {
    const w = new Float32Array(36), n = Math.min(LH_WIN, T - k);
    for (let j = 0; j < n; j++) for (let c = 0; c < 36; c++) w[c] += lh[(k + j) * 36 + c] / n;
    let best = 0; for (let c = 1; c < 36; c++) if (w[c] > w[best]) best = c;
    const conf = w[best];
    if (conf < u.lh_clase) return;
    const lim = Math.min(T, i + 1 < peaks.length ? peaks[i + 1] : T, k + LH_MAX);
    let e = k + 1; while (e < lim && lh[e * 36 + best] >= u.lh_clase) e++;
    const ch = Math.floor(best / 12), pc = best % 12;
    ev.push({ start: k * fs, end: e * fs, kind: ch === 0 ? 'bajo' : 'acorde', pc, quality: ch === 0 ? null : LH_KINDS[ch], conf });
  });
  return ev;
}

/** Línea melódica: de las notas que arrancan juntas (±40 ms) queda la más aguda; sin solapes. */
export function topLine(all) {
  const groups = [];
  for (const n of [...all].sort((a, b) => a.start - b.start)) {
    const g = groups[groups.length - 1];
    if (g && n.start - g[0].start <= 0.04) g.push(n); else groups.push([n]);
  }
  const line = groups.map((g) => {
    g.sort((a, b) => b.midi - a.midi);
    return g.length > 1 ? { ...g[0], dyad: g[1].midi } : { ...g[0] };
  });
  const out = [];
  for (const n of line) {
    const p = out[out.length - 1];
    if (p && n.start < p.end) {
      // Nota larga que sigue sonando debajo de otra más aguda: se corta al empezar la nueva
      if (n.start - p.start < 0.03) { if (n.midi > p.midi) out[out.length - 1] = n; continue; }
      p.end = n.start;
    }
    out.push(n);
  }
  return out;
}

// ----- Máscara del instrumento -----
// La red puede marcar 64 alturas; el Cinco Letras tiene 32 (Si♭3–Do7, sin Si3, Do♯4 ni cinco
// agudas) y 12 bajos. Una grabación de otro acordeón (ADG, GCF…) tiene esas mismas notas corridas:
// primero se estima el transporte de la canción (adapt.js, el mismo que usa la adaptación) y
// luego, en las probabilidades de la red, cada altura que no existe en ese acordeón le pasa su
// probabilidad a la vecina que sí existe (si la red dudaba entre las dos, gana la real) y queda
// en cero. Así salen de la melodía casi toda la voz grave y los semitonos equivocados, y de la mano
// izquierda los bajos que el instrumento no tiene. Solo se aplica si el transporte explica bien la
// canción (MASK.minFit de las notas tal cual), para no borrar notas reales con una estimación mala.
export const MASK = { minFit: 0.6, minNotes: 8 };
const PUSH = new Set(buttons().map((b) => b.push)), PULL = new Set(buttons().map((b) => b.pull));
const ALL_PITCHES = new Set([...PUSH, ...PULL]);
const pcMod = (m) => ((m % 12) + 12) % 12;

/** ¿Qué transporte tiene la canción y qué tan bien la explica? → { shift, fit, apply }. */
export function maskPlan(notes, bass) {
  if (notes.length < MASK.minNotes) return { shift: 0, fit: 0, apply: false };
  const best = bestShift(notes, bass);
  const exact = notes.filter((n) => ALL_PITCHES.has(n.midi + best.shift)).length / notes.length;
  return { shift: best.shift, fit: exact, apply: exact >= MASK.minFit };
}

/** Copia de las probabilidades con la máscara del acordeón corrido `shift` semitonos. */
export function applyMask({ frame, onset, lh }, T, N, melLo, shift) {
  const okMel = Array.from({ length: N }, (_, n) => ALL_PITCHES.has(melLo + n + shift));
  const f = new Float32Array(frame), o = new Float32Array(onset);
  for (let n = 0; n < N; n++) {
    if (okMel[n]) continue;
    const nb = [n - 1, n + 1].filter((j) => j >= 0 && j < N && okMel[j]);
    for (let k = 0; k < T; k++) {
      const i = k * N + n;
      if (nb.length) {
        const j = nb.length === 2 && f[k * N + nb[1]] > f[k * N + nb[0]] ? nb[1] : nb[0];
        f[k * N + j] = Math.max(f[k * N + j], f[i]);
        o[k * N + j] = Math.max(o[k * N + j], o[i]);
      }
      f[i] = 0; o[i] = 0;
    }
  }
  // Mano izquierda: canales bajo / acorde mayor / acorde menor × 12 clases de nota (de la grabación)
  const kinds = ['bajo', 'acorde', 'acorde'];
  const okLh = Array.from({ length: 36 }, (_, c) => bassPositions(null, kinds[Math.floor(c / 12)], pcMod((c % 12) + shift)).length > 0);
  const l = new Float32Array(lh);
  for (let c = 0; c < 36; c++) {
    if (okLh[c]) continue;
    const base = Math.floor(c / 12) * 12, pc = c % 12;
    const nb = [base + pcMod(pc - 1), base + pcMod(pc + 1)].filter((j) => okLh[j]);
    for (let k = 0; k < T; k++) {
      const i = k * 36 + c;
      if (nb.length) {
        const j = nb.length === 2 && l[k * 36 + nb[1]] > l[k * 36 + nb[0]] ? nb[1] : nb[0];
        l[k * 36 + j] = Math.max(l[k * 36 + j], l[i]);
      }
      l[i] = 0;
    }
  }
  return { frame: f, onset: o, lh: l };
}
