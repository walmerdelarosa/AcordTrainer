// Calentamiento y destreza de la mano derecha, tomados del "Curso de acordeón básico" de
// Diego Romero (ejercicios 1, 2, 3, 7 y 9). Cada paso dice botón, dirección del fuelle y dedo.
//
// Numeración del libro: botones 1–10 = hilera de afuera, 11–21 = del medio, 22–31 = de adentro,
// contados de arriba hacia abajo. Dedos: 0 pulgar, 1 índice, 2 medio, 3 anular, 4 meñique.
// Los ejercicios se definen por posición, así sirven en cualquier afinación.
import * as T from './theory.js';
import { buttons } from './instrument.js';

export const FINGERS = ['pulgar', 'índice', 'medio', 'anular', 'meñique'];
export const SOURCE = 'Curso de acordeón básico, Diego Romero';
const VIDEO = {
  1: 'https://youtu.be/-nBz6C42sGs', 2: 'https://youtu.be/4IQ780bKZe8', 3: 'https://youtu.be/cb2ISSrqFXA',
  7: 'https://youtu.be/-_qlbyRyawA', 9: 'https://youtu.be/BzS0Z_ibnsA',
};
const ROW_ES = { afuera: 'hilera de afuera', medio: 'hilera del medio', adentro: 'hilera de adentro' };

const P = 'push', A = 'pull';
const step = (row, index, dir, finger) => ({ btnId: `${row}-${index}`, dir, finger });

/** Ej. 1: traslados verticales por hilera. Cuatro botones seguidos con los dedos 1-2-3-4
 * bajando, y 4-3-2-1 subiendo; la mano baja (o sube) un botón en cada posición. Cerrando. */
function ej1(row) {
  const first = row === 'afuera' ? 2 : 3, last = row === 'medio' ? 8 : 7; // primera y última posición
  const out = [];
  for (let s = first; s <= last; s++) for (let f = 1; f <= 4; f++) out.push(step(row, s + f - 1, P, f));
  for (let s = last; s >= first; s--) for (let f = 4; f >= 1; f--) out.push(step(row, s + f - 1, P, f));
  return out;
}

/** Ej. 2: traslados entre hileras (afuera → medio → adentro y de vuelta). Cerrando. */
function ej2(modo) {
  const k = modo === 2 ? 3 : 0; // el modo 2 es el mismo recorrido tres botones más abajo
  const seq = [
    ['afuera', [2, 3, 4], [1, 2, 3]],
    ['medio', [3, 4, 5], [1, 2, 3]],
    ['adentro', [3, 4, 5, 6], [1, 2, 3, 4]],
    ['adentro', [6, 5, 4], [4, 3, 2]],
    ['medio', [6, 5, 4], [4, 3, 2]],
    ['afuera', [5, 4, 3, 2], [4, 3, 2, 1]],
  ];
  return seq.flatMap(([row, idx, fingers]) => idx.map((i, j) => step(row, i + k, P, fingers[j])));
}

/** Ej. 3 y 9: escala diatónica de la hilera con cuatro botones. Los dedos 1, 2 y 3 cierran y
 * abren, el 4 abre y cierra; de vuelta, el 4 cierra y abre y los demás abren y cierran.
 * El ej. 9 repite cada nota 2, 3 o 4 veces. */
function ej39(row, reps = 1) {
  const b = row === 'afuera' ? 2 : 3;
  const up = [[b, P, 1], [b, A, 1], [b + 1, P, 2], [b + 1, A, 2], [b + 2, P, 3], [b + 2, A, 3], [b + 3, A, 4], [b + 3, P, 4]];
  const down = [[b + 3, A, 4], [b + 2, A, 3], [b + 2, P, 3], [b + 1, A, 2], [b + 1, P, 2], [b, A, 1], [b, P, 1]];
  return [...up, ...down].flatMap(([i, d, f]) => Array.from({ length: reps }, () => step(row, i, d, f)));
}

/** Ej. 7: agilidad, seis secuencias sobre cuatro botones. */
function ej7(row) {
  const b = row === 'afuera' ? 4 : 5;
  return [
    [b, P, 1], [b + 1, P, 2], [b + 2, P, 3], [b + 3, P, 4], // 1: cerrando, dedos 1-2-3-4
    [b + 2, A, 3], [b + 3, A, 4],                            // 2: abriendo, dedos 3 y 4
    [b + 1, A, 2], [b + 2, A, 3],                            // 3: abriendo, dedos 2 y 3
    [b, P, 1], [b + 1, A, 2], [b + 2, A, 3], [b + 3, A, 4],  // 4: dedo 1 cerrando, 2-3-4 abriendo
    [b + 2, P, 3], [b + 3, P, 4],                            // 5: como la 2, cerrando
    [b + 1, P, 2], [b + 2, P, 3],                            // 6: como la 3, cerrando
  ].map(([i, d, f]) => step(row, i, d, f));
}

export const WARMUPS = [
  ...['afuera', 'medio', 'adentro'].map((row) => ({ id: `ej1-${row}`, n: 1, title: `Traslados verticales — ${ROW_ES[row]}`, make: () => ej1(row),
    how: 'Pon los dedos 1, 2, 3 y 4 sobre cuatro botones seguidos de la hilera y tócalos en orden; luego baja la mano un botón y repite. Al volver, sube tocando 4, 3, 2, 1. Todo cerrando el fuelle.' })),
  ...[1, 2].map((m) => ({ id: `ej2-${m}`, n: 2, title: `Traslados entre hileras — modo ${m}`, make: () => ej2(m),
    how: 'La mano pasa de la hilera de afuera a la del medio y a la de adentro bajando (dedos 1-2-3, y 1-2-3-4 en la de adentro), y vuelve subiendo con 4-3-2 y 4-3-2-1. Todo cerrando el fuelle.' })),
  ...['afuera', 'medio', 'adentro'].map((row) => ({ id: `ej9-${row}`, n: 9, reps: true, title: `Escala diatónica con repeticiones — ${ROW_ES[row]}`, make: (reps) => ej39(row, reps),
    how: 'Es el ejercicio 3: cada dedo se queda en su botón y cambia el fuelle. Los dedos 1, 2 y 3 cierran y abren; el 4 abre y cierra. De vuelta, el 4 cierra y abre y los demás abren y cierran. El ejercicio 9 repite cada nota 2, 3 o 4 veces.' })),
  ...['afuera', 'medio', 'adentro'].map((row) => ({ id: `ej7-${row}`, n: 7, title: `Agilidad — ${ROW_ES[row]}`, make: () => ej7(row),
    how: 'Seis secuencias seguidas sobre cuatro botones: 1-2-3-4 cerrando; 3-4 abriendo; 2-3 abriendo; 1 cerrando y 2-3-4 abriendo; 3-4 cerrando; 2-3 cerrando.' })),
];

/** Ejercicio listo para Practicar: mismos campos que exercises.js más fingers y fuente. */
export function warmupExercise(tuning, id, reps = 1) {
  const w = WARMUPS.find((x) => x.id === id) || WARMUPS[0];
  const byId = Object.fromEntries(buttons(tuning).map((b) => [b.id, b]));
  const steps = w.make(w.reps ? reps : 1).filter((s) => byId[s.btnId]);
  const midis = steps.map((s) => byId[s.btnId][s.dir]);
  return {
    id: w.id, warmup: true,
    title: w.title + (w.reps && reps > 1 ? ` (×${reps})` : ''),
    book: `Ejercicio ${w.reps && reps === 1 ? 3 : w.n} del ${SOURCE}`,
    video: VIDEO[w.reps && reps === 1 ? 3 : w.n],
    how: w.how,
    midis,
    names: midis.map((m) => T.nameEs(T.spellPc(T.midiToPc(m), tuning.pref))),
    positions: steps.map((s) => ({ btn: byId[s.btnId], dir: s.dir })),
    fingers: steps.map((s) => s.finger),
  };
}

/** Número del botón en el libro (1–31). */
export function bookNumber(btn) {
  return btn.row === 'afuera' ? btn.index : btn.row === 'medio' ? 10 + btn.index : 21 + btn.index;
}
