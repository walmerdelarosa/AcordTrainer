// Acordeón de referencia: sonido sintetizado de un diatónico de 31 botones y 12 bajos, en
// temperamento igual exacto (La 440) y sin trémolo. Sirve para juzgar a oído sin el sesgo de un
// acordeón propio que puede estar desafinado. No usa archivos ni audio de terceros: las muestras
// se calculan aquí, una vez, con el mismo formato que las grabadas (sampler.js).
//
// Lengüetas: la melodía suena con dos voces secas (la del tono y una octava abajo, como el
// registro "L-M" de un acordeón de tres voces sin trémolo); los bajos con fundamental + octava;
// los acordes con la tríada en dos octavas.

const SR = 32000;
const DUR = 1.5, LOOP_A = 0.4, LOOP_B = 1.4, XFADE = 0.08;
const TABLE = 2048;
export const REF_RANGE = [40, 90]; // Mi2–Fa#6: cubre la mano derecha de cualquier afinación
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/** Un período de la onda de una lengüeta a frecuencia f (tabla de TABLE puntos). */
function reedTable(f, bright = 1) {
  const t = new Float32Array(TABLE + 1);
  const hmax = Math.floor(Math.min(9000, SR / 2 - 800) / f);
  for (let h = 1; h <= hmax; h++) {
    const fh = f * h;
    // caída de ~6 dB por octava + resonancia nasal de la caja entre 1 y 2,5 kHz
    const a = (h ** -(1.05 / bright)) * (1 + 1.6 * Math.exp(-(((fh - 1700) / 900) ** 2))) * (h % 2 ? 1 : 0.8);
    const ph = rand() * 2 * Math.PI;
    for (let i = 0; i <= TABLE; i++) t[i] += a * Math.sin((2 * Math.PI * h * i) / TABLE + ph);
  }
  return t;
}

/** Suma de lengüetas [{ midi, gain, bright }] → muestra con bucle. */
function render(reeds) {
  const n = Math.round(DUR * SR), y = new Float32Array(n);
  for (const r of reeds) {
    const f = hz(r.midi), tab = reedTable(f, r.bright ?? 1), inc = (f * TABLE) / SR;
    let ph = rand() * TABLE;
    for (let i = 0; i < n; i++) {
      const k = Math.floor(ph), fr = ph - k;
      y[i] += r.gain * (tab[k] + (tab[k + 1] - tab[k]) * fr);
      ph += inc; if (ph >= TABLE) ph -= TABLE;
    }
  }
  // Ataque de la lengüeta (35 ms) con un poco de aire al arrancar
  const at = Math.round(0.035 * SR), air = Math.round(0.02 * SR);
  for (let i = 0; i < at; i++) y[i] *= (i / at) ** 1.5;
  let ms = 0; for (let i = Math.round(LOOP_A * SR); i < Math.round(LOOP_B * SR); i++) ms += y[i] * y[i];
  const rms = Math.sqrt(ms / ((LOOP_B - LOOP_A) * SR)) || 1;
  for (let i = 0; i < air; i++) y[i] += rms * 0.25 * (rand() * 2 - 1) * (1 - i / air);
  // Nivel común (RMS del sostenido ≈ 0,1, como las grabadas)
  const g = 0.1 / rms;
  for (let i = 0; i < n; i++) y[i] *= g;
  // Bucle con fundido de 80 ms horneado: lo que hay antes de loopEnd empalma con lo de antes de loopStart
  const a = Math.round(LOOP_A * SR), b = Math.round(LOOP_B * SR), F = Math.round(XFADE * SR);
  for (let i = 0; i < F; i++) {
    const w = i / F;
    y[b - F + i] = y[b - F + i] * (1 - w) + y[a - F + i] * w;
  }
  return y;
}

/**
 * Banco de referencia: la escala cromática completa para la melodía (nada se transpone), y los
 * 12 bajos y 12 acordes mayores de la mano izquierda (los del vallenato de 12 bajos son mayores).
 * Devuelve entradas como las de sampler.js.
 */
export function buildReferenceBank(ctx) {
  seed = 7;
  const mk = (pcm, meta) => {
    const buffer = ctx.createBuffer(1, pcm.length, SR);
    buffer.copyToChannel(pcm, 0);
    return { ...meta, buffer, loopStart: LOOP_A, loopEnd: LOOP_B, gain: 1, origin: 'referencia' };
  };
  const out = [];
  for (let m = REF_RANGE[0]; m <= REF_RANGE[1]; m++) {
    out.push(mk(render([{ midi: m, gain: 1 }, { midi: m - 12, gain: 0.55, bright: 0.9 }]), { id: `ref-m${m}`, kind: 'melodia', midi: m }));
  }
  for (let pc = 0; pc < 12; pc++) {
    const low = 36 + ((pc - 36) % 12 + 12) % 12 + (pc < 4 ? 12 : 0); // Mi2–Re#3 aprox.
    out.push(mk(render([{ midi: low, gain: 1, bright: 0.85 }, { midi: low + 12, gain: 0.6 }]), { id: `ref-b${pc}`, kind: 'bajo', pc }));
  }
  for (let pc = 0; pc < 12; pc++) {
    const root = 48 + ((pc - 48) % 12 + 12) % 12; // Do3–Si3
    const reeds = [0, 4, 7].flatMap((iv) => [{ midi: root + iv, gain: 0.45, bright: 0.9 }, { midi: root + iv + 12, gain: 0.3 }]);
    out.push(mk(render(reeds), { id: `ref-a${pc}`, kind: 'acorde', pc, quality: 'mayor' }));
  }
  return out;
}
