// Afinación global de una grabación. Muchas grabaciones viejas de vallenato no están en La 440:
// la velocidad de la cinta o del casete subía o bajaba todo el audio unos cents. Aquí se mide esa
// desviación (picos del espectro respecto a la rejilla temperada) y se compensa remuestreando el
// audio, como si se tocara la cinta a la velocidad correcta. Los tiempos cambian en la misma
// proporción, así que hay que devolverlos al reloj del video con toVideoTime().
//
// Réplica exacta de ml/afinacion.py: si cambias uno, cambia el otro. Sin DOM.
import { fft, hann } from './fft.js';

const N = 4096;             // ventana (186 ms a 22 050 Hz: buena resolución en frecuencia)
const MAX_FRAMES = 900;     // cuadros repartidos por toda la canción (unos 2,8 min de audio)
const F_LO = 150, F_HI = 2000;
const RANGE_DB = 30;        // picos hasta 30 dB por debajo del más fuerte del cuadro
const WIN_CENTS = 35, SIGMA = 10;
const HARM_OFF = [3, 5, 6, 7], HARM_TOL = 0.012; // ±20 cents       // ventana alrededor del pico del histograma para el promedio fino
export const MIN_CORRECT = 3; // por debajo de esto no se remuestrea (no se oye)
export const MIN_CONF = 0.08; // con menos, la estimación no es fiable y no se corrige

const wrap = (d) => d - 100 * Math.round(d / 100); // a [-50, 50]

/**
 * x: Float32Array mono. Devuelve { cents, conf, peaks }:
 *   cents: desviación respecto a La 440 (positiva = el audio suena más agudo);
 *   conf: qué tan concentrados están los picos alrededor de la estimación (0 = al azar, 1 = todos);
 *   peaks: cuántos picos se usaron.
 */
export function estimateTuning(x, sr) {
  const w = hann(N), re = new Float64Array(N), im = new Float64Array(N), lm = new Float64Array(N / 2 + 1);
  const total = Math.floor((x.length - N) / (N / 2)) + 1;
  const hist = new Float64Array(100);
  const devs = [], wts = [];
  if (total < 1) return { cents: 0, conf: 0, peaks: 0 };
  const nf = Math.min(MAX_FRAMES, total);
  const k0 = Math.max(2, Math.ceil((F_LO * N) / sr)), k1 = Math.min(N / 2 - 2, Math.floor((F_HI * N) / sr));
  for (let i = 0; i < nf; i++) {
    const a = Math.floor((i * (total - 1)) / Math.max(1, nf - 1)) * (N / 2);
    for (let j = 0; j < N; j++) { re[j] = x[a + j] * w[j]; im[j] = 0; }
    fft(re, im);
    let mx = -Infinity;
    for (let k = 0; k <= N / 2; k++) { lm[k] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-20); if (k >= k0 && k <= k1 && lm[k] > mx) mx = lm[k]; }
    if (!(mx > -100)) continue; // silencio
    const thr = mx - RANGE_DB;
    const fr = [], db = [];
    for (let k = k0; k <= k1; k++) {
      const b = lm[k];
      if (b <= thr || b <= lm[k - 1] || b < lm[k + 1] || b < lm[k - 2] || b < lm[k + 2]) continue;
      const al = lm[k - 1], cl = lm[k + 1], den = al - 2 * b + cl;
      const delta = den < 0 ? (0.5 * (al - cl)) / den : 0;
      fr.push(((k + delta) * sr) / N); db.push(b);
    }
    for (let p = 0; p < fr.length; p++) {
      // Los armónicos 3, 5, 6 y 7 no caen en la rejilla temperada (5.º: −14 cents, 7.º: −31):
      // si el pico es uno de esos armónicos de otro pico del cuadro, no cuenta.
      if (fr.some((g, q) => q !== p && HARM_OFF.some((h) => Math.abs(fr[p] / (g * h) - 1) < HARM_TOL))) continue;
      const d = wrap(1200 * Math.log2(fr[p] / 440));
      const wt = db[p] - thr; // dB por encima del umbral
      devs.push(d); wts.push(wt);
      hist[((Math.round(d) % 100) + 100) % 100] += wt;
    }
  }
  if (!devs.length) return { cents: 0, conf: 0, peaks: 0 };
  // Los acordeones de tres voces suelen tener trémolo: la lengüeta central afinada y otras dos
  // unos 15–20 cents por debajo y por encima. Por eso el histograma se suaviza mucho (σ = 10 cents,
  // el trémolo queda en una sola loma) y luego se busca el centro con un promedio circular
  // que se recentra varias veces (ventana de ±35 cents).
  let best = 0, bestV = -1;
  for (let c = 0; c < 100; c++) {
    let v = 0;
    for (let o = -25; o <= 25; o++) v += hist[(c + o + 100) % 100] * Math.exp((-o * o) / (2 * SIGMA * SIGMA));
    if (v > bestV) { bestV = v; best = c; }
  }
  let center = wrap(best), wIn = 0, wAll = 0;
  for (let i = 0; i < wts.length; i++) wAll += wts[i];
  for (let it = 0; it < 4; it++) {
    let s = 0, cs = 0; wIn = 0;
    for (let i = 0; i < devs.length; i++) {
      const r = wrap(devs[i] - center);
      if (Math.abs(r) > WIN_CENTS) continue;
      const ang = (2 * Math.PI * r) / 100;
      s += wts[i] * Math.sin(ang); cs += wts[i] * Math.cos(ang); wIn += wts[i];
    }
    if (!wIn) break;
    center = wrap(center + (100 * Math.atan2(s, cs)) / (2 * Math.PI));
  }
  // Confianza: cuánto más peso cae en la ventana que si los picos estuvieran repartidos al azar
  const uni = (2 * WIN_CENTS) / 100;
  const conf = wAll ? Math.max(0, Math.min(1, (wIn / wAll - uni) / (1 - uni))) : 0;
  return { cents: Math.round(center * 10) / 10, conf: Math.round(conf * 1000) / 1000, peaks: devs.length };
}

/** Factor de lectura que compensa `cents`: el audio corregido se lee a esta velocidad. */
export const speedFor = (cents) => 2 ** (-cents / 1200);

/** ¿Vale la pena corregir? */
export const shouldCorrect = (t) => t.conf >= MIN_CONF && Math.abs(t.cents) >= MIN_CORRECT;

/**
 * Remuestrea leyendo x a `speed` (speed < 1 = más lento y más grave), con interpolación cúbica
 * de Hermite. Igual que ml/afinacion.py → remuestrear().
 */
export function resampleSpeed(x, speed) {
  if (speed === 1) return x;
  const n = Math.max(1, Math.floor((x.length - 1) / speed) + 1), y = new Float32Array(n), L = x.length;
  const at = (i) => x[i < 0 ? 0 : i >= L ? L - 1 : i];
  for (let i = 0; i < n; i++) {
    const p = i * speed, k = Math.floor(p), t = p - k;
    const xm = at(k - 1), x0 = at(k), x1 = at(k + 1), x2 = at(k + 2);
    const c1 = 0.5 * (x1 - xm), c2 = xm - 2.5 * x0 + 2 * x1 - 0.5 * x2, c3 = 0.5 * (x2 - xm) + 1.5 * (x0 - x1);
    y[i] = ((c3 * t + c2) * t + c1) * t + x0;
  }
  return y;
}

/** Tiempo en el audio corregido → tiempo en el video original. */
export const toVideoTime = (t, speed) => t * speed;
