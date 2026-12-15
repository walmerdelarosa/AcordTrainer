// Seguimiento de notas: convierte detecciones por cuadro en notas estables (segmentos).
// Sin DOM. Se usa en tiempo real (push por cuadro) para practicar con el micrófono.

import { YinDetector } from './yin.js';

/** Detector para el micrófono: YIN (rápido, estable con micrófonos distintos, una sola voz). */
export function createDetector(opts) {
  return new YinDetector(opts);
}

export const TRACK_DEFAULTS = {
  medianSize: 5,       // cuadros para el filtro de mediana
  minNoteSec: 0.07,    // duración mínima de una nota
  stableCents: 45,     // tolerancia para considerar la misma nota
  gapSec: 0.05,        // silencio corto que no corta la nota
};

function median(arr) {
  const a = arr.filter((x) => x > 0).sort((x, y) => x - y);
  if (a.length < Math.ceil(arr.length / 2)) return 0;
  return a[Math.floor(a.length / 2)];
}

/** Seguidor en tiempo real. */
export class NoteTracker {
  constructor(opts = {}) {
    this.o = { ...TRACK_DEFAULTS, ...opts };
    this.hist = [];
    this.current = null; // { midi, start, last, cents[] }
  }

  /** midiFloat: 0 si no hay altura. Devuelve { stable, ended } */
  push(midiFloat, t) {
    const o = this.o;
    this.hist.push(midiFloat);
    if (this.hist.length > o.medianSize) this.hist.shift();
    const m = median(this.hist);
    let ended = null;

    if (m > 0) {
      const r = Math.round(m);
      if (this.current && this.current.midi === r) {
        this.current.last = t;
        this.current.cents.push((m - r) * 100);
      } else {
        if (this.current) ended = this._close();
        this.current = { midi: r, start: t, last: t, cents: [(m - r) * 100] };
      }
    } else if (this.current && t - this.current.last > o.gapSec) {
      ended = this._close();
    }
    const stable = this.current && this.current.last - this.current.start >= o.minNoteSec ? this.current : null;
    return { midiFloat: m, stable, ended };
  }

  _close() {
    const c = this.current;
    this.current = null;
    if (c.last - c.start < this.o.minNoteSec) return null;
    const cents = c.cents.slice().sort((a, b) => a - b)[Math.floor(c.cents.length / 2)];
    return { midi: c.midi, start: c.start, end: c.last, cents };
  }

  flush() { return this.current ? this._close() : null; }
}
