// Adapta una canción al acordeón Cinco Letras, mientras se pueda tocar de verdad.
//
// Muchas canciones están grabadas con acordeones de otra afinación (ADG, GCF…): las notas que se
// oyen no caen en los botones del Cinco Letras. Se busca el transporte (en semitonos) que mejor
// encaja, con este orden de prioridades:
//   1. que cada nota exista tal cual en un botón (las que no, se suben o bajan de octava);
//   2. que cada bajo y acorde exista en los 12 botones de la mano izquierda;
//   3. que la melodía que suena con un bajo se pueda tocar en el mismo sentido del fuelle;
//   4. tocar lo menos posible: si la canción ya se puede tocar tal como suena, no se transporta.
// Las notas que no existen ni cambiando de octava quedan sin botón (se ven en rojo).
// Sin DOM: se prueba en Node (tools/test-adapt.mjs).
import { buttons, bassPositions } from './instrument.js';

const PUSH = new Set(buttons().map((b) => b.push));
const PULL = new Set(buttons().map((b) => b.pull));
const ALL = new Set([...PUSH, ...PULL]);
const pcOf = (m) => ((m % 12) + 12) % 12;

/** Costos: una nota sin botón pesa mucho más que moverla de octava o transportar la canción. */
export const ADAPT_COST = { missing: 10, octave: 1, bass: 6, bellows: 2, shift: 0.5, anyShift: 2 };
const MAX_SHIFT = 18; // ±1½ octava: cubre otra afinación y un registro distinto

/** La altura tocable más cercana: la misma o la misma nota en otra octava. null si no hay. */
export function playable(m) {
  if (ALL.has(m)) return m;
  for (const d of [12, -12, 24, -24]) if (ALL.has(m + d)) return m + d;
  return null;
}

/** Sentidos del fuelle en que existe un bajo o acorde (Set de 'push' | 'pull'). */
const bassDirs = (kind, pc) => new Set(bassPositions(null, kind, pc).map((p) => p.dir));
const noteDirs = (m) => new Set([...(PUSH.has(m) ? ['push'] : []), ...(PULL.has(m) ? ['pull'] : [])]);

/**
 * Evalúa un transporte. melody: [{ midi, start, end }]; bass: [{ kind, pc, start, end }].
 * Devuelve { shift, cost, octaves, missing, bassMissing, bellows }.
 */
export function evaluateShift(melody, bass, shift) {
  let octaves = 0, missing = 0, bassMissing = 0, bellows = 0;
  const dirsOfBass = bass.map((b) => {
    const d = bassDirs(b.kind, pcOf(b.pc + shift));
    if (!d.size) bassMissing++;
    return d;
  });
  for (const n of melody) {
    const m = playable(n.midi + shift);
    if (m == null) { missing++; continue; }
    if (m !== n.midi + shift) octaves++;
    // Fuelle: el bajo que suena en la mitad de la nota manda
    const mid = (n.start + n.end) / 2;
    const i = bass.findIndex((b) => b.start <= mid && mid < b.end);
    if (i >= 0 && dirsOfBass[i].size) {
      const nd = noteDirs(m);
      if (![...nd].some((d) => dirsOfBass[i].has(d))) bellows++;
    }
  }
  const C = ADAPT_COST;
  const cost = missing * C.missing + octaves * C.octave + bassMissing * C.bass + bellows * C.bellows
    + Math.abs(shift) * C.shift + (shift ? C.anyShift : 0);
  return { shift, cost, octaves, missing, bassMissing, bellows };
}

/** El mejor transporte para la canción (0 si ya se puede tocar tal como suena). */
export function bestShift(melody, bass) {
  let best = evaluateShift(melody, bass, 0);
  for (let s = -MAX_SHIFT; s <= MAX_SHIFT; s++) {
    if (!s) continue;
    const r = evaluateShift(melody, bass, s);
    if (r.cost < best.cost - 1e-9) best = r;
  }
  return best;
}

/**
 * Aplica un transporte. Cada nota guarda su altura original en `src` y cada bajo en `srcPc`,
 * para poder volver a lo que se oye en la grabación.
 */
export function applyShift(melody, bass, shift) {
  const mel = melody.map((n) => {
    const target = n.midi + shift;
    const m = playable(target);
    return { ...n, src: n.midi, midi: m ?? target, ...(m != null && m !== target ? { octava: Math.sign(m - target) * Math.round(Math.abs(m - target) / 12) } : {}) };
  });
  const bas = bass.map((b) => ({ ...b, srcPc: b.pc, pc: pcOf(b.pc + shift) }));
  return { melody: mel, bass: bas };
}
