// Sonido: muestras grabadas del acordeón real (sampler.js). Si un tipo de sonido todavía no está
// grabado, no suena y se avisa. La percusión del metrónomo (guacharaca y caja) es aparte.
import { sampler } from './sampler.js';

let ctx = null, master = null, noiseBuf = null;

export function audioCtx() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = 0.35;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    sampler.load(ctx);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** Bus independiente (para detener una reproducción sin cortar lo demás). */
export function createBus(gain = 1) {
  const c = audioCtx();
  const g = c.createGain();
  g.gain.value = gain;
  g.connect(master);
  return g;
}

const kindOf = (bass, chord) => (bass ? (chord ? 'acorde' : 'bajo') : 'melodia');

const SILENT = { release() {} };

/** Voz grabada (o silencio si ese tipo de sonido no está grabado todavía). */
function voice(c, dest, kind, key, { t0, gain, cents = 0 }) {
  const hit = sampler.find(kind, key);
  if (!hit) { sampler.reportMissing(kind); return SILENT; }
  return sampler.voice(c, dest, hit, { t0, gain, cents });
}

/** Voz de melodía (pitos). Con chord/bass se toma como acorde o bajo con esa raíz. */
function melodyVoice(c, dest, midi, { t0, gain, kind, cents }) {
  return kind === 'melodia' ? voice(c, dest, 'melodia', midi, { t0, gain, cents }) : voice(c, dest, kind, ((midi % 12) + 12) % 12, { t0, gain, cents });
}

/** Mano izquierda: suena el botón grabado (el bajo o el acorde real del instrumento). */
function bassVoices(c, dest, kind, pc, { t0, gain = 0.5, cents = 0 }) {
  return [voice(c, dest, kind, pc, { t0, gain, cents })];
}

/** Nota con duración fija (secuencias, reproductor). cents: corrimiento de afinación (para sonar con un video). */
export function playMidi(midi, dur = 0.5, { when = 0, at = null, gain = 0.5, bass = false, chord = false, dest, cents = 0 } = {}) {
  const c = audioCtx();
  const t0 = at ?? c.currentTime + when;
  const v = melodyVoice(c, dest || master, midi, { t0, gain, kind: kindOf(bass, chord), cents });
  v.release(t0 + dur);
}

/** Acorde con las notas dadas: suenan los pitos de cada nota (como al tocarlas juntas). */
export function playChord(midis, dur = 1.0, opts = {}) {
  midis.forEach((m) => playMidi(m, dur, { gain: 0.3, ...opts }));
}

/** Golpe de bajo o acorde con duración fija. */
export function playBass(kind, pc, dur = 0.3, { when = 0, at = null, gain = 0.5, quality = 'mayor', dest, cents = 0 } = {}) {
  const c = audioCtx();
  const t0 = at ?? c.currentTime + when;
  bassVoices(c, dest || master, kind, ((pc % 12) + 12) % 12, { t0, gain, quality, cents }).forEach((v) => v.release(t0 + dur));
}

// ----- Notas sostenidas (teclado de PC / pantalla) -----
const held = new Map();
export function noteOn(key, midi, { bass = false, chord = false, gain = 0.45 } = {}) {
  noteOff(key);
  const c = audioCtx();
  held.set(key, [melodyVoice(c, master, midi, { t0: c.currentTime, gain, kind: kindOf(bass, chord) })]);
}
/** Bajo o acorde sostenido (botonera de bajos). */
export function bassOn(key, kind, pc, { gain = 0.5, quality = 'mayor' } = {}) {
  noteOff(key);
  const c = audioCtx();
  held.set(key, bassVoices(c, master, kind, ((pc % 12) + 12) % 12, { t0: c.currentTime, gain, quality }));
}
export function noteOff(key) {
  const v = held.get(key);
  if (!v) return;
  const t = audioCtx().currentTime;
  v.forEach((x) => x.release(t));
  held.delete(key);
}
export function allNotesOff() { [...held.keys()].forEach(noteOff); }

// ----- Percusión para el metrónomo -----
/** Guacharaca: raspado de ruido agudo. strong = acento. */
export function guacharaca(at, { strong = false, dest } = {}) {
  const c = audioCtx();
  const src = c.createBufferSource(); src.buffer = noiseBuf;
  const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 5200; bp.Q.value = 1.4;
  const g = c.createGain();
  const len = strong ? 0.11 : 0.06, peak = strong ? 0.5 : 0.28;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(peak, at + 0.008);
  g.gain.exponentialRampToValueAtTime(0.001, at + len);
  src.connect(bp).connect(g).connect(dest || master);
  src.start(at, Math.random() * 0.5); src.stop(at + len + 0.02);
}
/** Caja: golpe grave con cuerpo de membrana. */
export function caja(at, { dest } = {}) {
  const c = audioCtx();
  const o = c.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(190, at); o.frequency.exponentialRampToValueAtTime(90, at + 0.12);
  const g = c.createGain();
  g.gain.setValueAtTime(0.9, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.18);
  o.connect(g).connect(dest || master);
  o.start(at); o.stop(at + 0.2);
  const n = c.createBufferSource(); n.buffer = noiseBuf;
  const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900;
  const gn = c.createGain(); gn.gain.setValueAtTime(0.25, at); gn.gain.exponentialRampToValueAtTime(0.001, at + 0.06);
  n.connect(bp).connect(gn).connect(dest || master); n.start(at); n.stop(at + 0.08);
}

/** Reproduce una secuencia simple; onStep(i) al sonar cada nota. Devuelve función para detener. */
export function playSequence(midis, { bpm = 90, onStep, onEnd } = {}) {
  const step = 60 / bpm;
  const timers = [];
  const bus = createBus();
  const c = audioCtx(), t0 = c.currentTime + 0.05;
  midis.forEach((m, i) => {
    if (m != null) playMidi(m, step * 0.95, { at: t0 + i * step, dest: bus });
    timers.push(setTimeout(() => onStep && onStep(i), i * step * 1000));
  });
  timers.push(setTimeout(() => onEnd && onEnd(), midis.length * step * 1000));
  return () => { timers.forEach(clearTimeout); bus.disconnect(); };
}
