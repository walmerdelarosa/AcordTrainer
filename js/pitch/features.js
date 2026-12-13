// Rasgos de entrada del modelo neuronal: espectrograma en frecuencia logarítmica.
// Réplica exacta de ml/comun.py → features(); el banco de filtros viene en models/acordnet.json.
// Sin DOM (se prueba en Node con tools/test-neural.mjs).
import { fft, hann } from './fft.js';

/**
 * x: Float32Array mono a cfg.sr. Devuelve { data: Float32Array [T * n_bins], T }.
 * onProgress(0..1) opcional; cede el hilo cada tanto para no congelar la página.
 */
export async function logSpec(x, cfg, onProgress) {
  const { n_fft: N, hop, n_bins: F, target_rms: tr, log_eps: eps, filterbank: fb } = cfg;
  let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  const g = tr / (Math.sqrt(s / Math.max(1, x.length)) + 1e-9);
  const pad = N / 2, len = x.length + 2 * pad;
  const T = 1 + Math.floor((len - N) / hop);
  const w = hann(N), re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(N / 2 + 1);
  const out = new Float32Array(T * F);
  for (let t = 0; t < T; t++) {
    const a = t * hop - pad;
    for (let i = 0; i < N; i++) { const j = a + i; re[i] = j >= 0 && j < x.length ? x[j] * g * w[i] : 0; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) mag[k] = Math.hypot(re[k], im[k]) / (N / 2);
    for (let b = 0; b < F; b++) {
      const [k0, ws] = fb[b];
      let v = 0; for (let k = 0; k < ws.length; k++) v += mag[k0 + k] * ws[k];
      out[t * F + b] = Math.log(v + eps);
    }
    if (onProgress && t % 2000 === 0) { onProgress(t / T); await new Promise((r) => setTimeout(r, 0)); }
  }
  return { data: out, T };
}
