// Detector neuronal (AcordNet, entrenado con ml/entrenar.py) para sacar canciones de videos.
// Corre en el navegador con onnxruntime-web; el modelo (models/acordnet.onnx) y su configuración
// (models/acordnet.json) se publican junto con la app. Si no existen, la app usa los detectores
// clásicos (saliencia + bajos).
//
// La decodificación es la misma que ml/decodificar.py: si cambias una, cambia la otra.
import { logSpec } from './features.js';
import { resampleSpeed, speedFor } from './tuning.js';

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
export async function analyzeNeural(samples, sampleRate, { onProgress, ortUrl } = {}) {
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
  const u = cfg.umbrales, fs = cfg.hop / cfg.sr;
  const all = decodeNotes(frame, onset, T, N, cfg.mel_lo, u, fs);
  const bass = decodeBass(lh, lho, T, u, fs);
  prog(1);
  return { notes: topLine(all), bass, all };
}

// ----- Afinación con la red -----
// El espectro solo ve dónde caen los picos. Si el acordeón de la grabación tiene el trémolo
// cargado hacia arriba (lengüeta afinada + otra más aguda), el centro de los picos queda corrido
// y corregir con él empeora todo. Aquí se le pregunta a la red: se prueban corrimientos alrededor
// de la estimación del espectro sobre tres tramos de 8 s y se elige el que la red reconoce mejor
// (mayor probabilidad media de la nota más probable en cada cuadro). Igual que ml/afinacion.py →
// afinar_con_red().
export const NET_TUNE = { tramo: 8, paso: 10, extra: 3 };

/** Puntaje de la red para un audio: media, sobre los cuadros, de la nota más probable. */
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

/**
 * Busca la afinación con la red alrededor de `cents0`. score(c) → Promise<número>.
 * Devuelve { cents, score, score0 } (score0: puntaje sin corregir).
 */
export async function searchTuning(score, cents0, { paso = NET_TUNE.paso, extra = NET_TUNE.extra } = {}) {
  const memo = new Map();
  const at = async (c) => { const k = Math.round(c * 10) / 10; if (!memo.has(k)) memo.set(k, await score(k)); return memo.get(k); };
  const c0 = Math.round(cents0 * 10) / 10;
  let cs = [-2, -1, 0, 1, 2].map((i) => c0 + i * paso);
  for (const c of cs) await at(c);
  // Si el mejor queda en un borde, se sigue buscando hacia ese lado
  for (let e = 0; e < extra; e++) {
    const sc = cs.map((c) => memo.get(Math.round(c * 10) / 10));
    const i = sc.indexOf(Math.max(...sc));
    if (i === 0) cs = [cs[0] - paso, ...cs];
    else if (i === cs.length - 1) cs = [...cs, cs[cs.length - 1] + paso];
    else break;
    await at(i === 0 ? cs[0] : cs[cs.length - 1]);
  }
  const sc = cs.map((c) => memo.get(Math.round(c * 10) / 10));
  const i = sc.indexOf(Math.max(...sc));
  let cents = cs[i];
  if (i > 0 && i < cs.length - 1) {
    const a = sc[i - 1], b = sc[i], c = sc[i + 1], den = a - 2 * b + c;
    if (den < 0) cents += (paso * 0.5 * (a - c)) / den;
  }
  return { cents: Math.round(cents * 10) / 10, score: sc[i], score0: await at(0) };
}

/**
 * Afinación de la grabación según la red, por separado para cada mano: en acordeones viejos la
 * caja de la melodía y la de los bajos pueden estar afinadas distinto (se han visto 20 cents).
 * samples a sampleRate; cents0: la estimación del espectro.
 * Devuelve { mel: { cents, score, score0 }, lh: { cents, score, score0 } }.
 */
export async function tuneNeural(samples, sampleRate, cents0 = 0, { onProgress, ortUrl } = {}) {
  const cfg = await neuralConfig();
  if (!cfg) throw new Error('No hay modelo neuronal publicado (models/acordnet.json).');
  const { ort, s } = await session(ortUrl);
  const seg = tuneExcerpt(resampleLinear(samples, sampleRate, cfg.sr), cfg.sr);
  const cache = new Map();
  const run = (c) => {
    if (!cache.has(c)) {
      cache.set(c, (async () => {
        const { data, T } = await logSpec(resampleSpeed(seg, speedFor(c)), cfg);
        const out = await s.run({ feats: new ort.Tensor('float32', data, [1, T, cfg.n_bins]) });
        onProgress?.(Math.min(1, cache.size / 12));
        await new Promise((r) => setTimeout(r, 0));
        return { mel: netScore(out.frame.data, T, cfg.n_mel), lh: netScore(out.lh.data, T, 36) };
      })());
    }
    return cache.get(c);
  };
  const mel = await searchTuning(async (c) => (await run(c)).mel, cents0);
  const lh = await searchTuning(async (c) => (await run(c)).lh, cents0);
  return { mel, lh };
}

const isPeak = (v, k, r, len, stride = 1, off = 0) => {
  const x = v[k * stride + off];
  for (let j = Math.max(0, k - r); j <= Math.min(len - 1, k + r); j++) if (v[j * stride + off] > x) return false;
  return true;
};

/** Igual que ml/decodificar.py → notas(). */
export function decodeNotes(frame, onset, T, N, melLo, u, fs) {
  const out = [];
  const covered = new Uint8Array(T * N);
  for (let n = 0; n < N; n++) {
    const f = (k) => frame[k * N + n], o = (k) => onset[k * N + n];
    for (let k = 0; k < T;) {
      if (o(k) >= u.onset && isPeak(onset, k, 1, T, N, n)) {
        let e = k + 1, gap = 0;
        while (e < T) {
          if (e - k >= MIN_FRAMES && o(e) >= u.onset && isPeak(onset, e, 1, T, N, n)) break;
          gap = f(e) >= u.frame ? 0 : gap + 1;
          if (gap > GAP_FRAMES) break;
          e++;
        }
        const end = e - gap;
        if (end - k >= MIN_FRAMES) {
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
        if (e - k >= 2 * MIN_FRAMES) out.push({ start: k * fs, end: e * fs, midi: melLo + n, conf: c / (e - k) });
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
