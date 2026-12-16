// Oído diario: entrenamiento corto para revisar extracciones a oído sin saber teoría.
// Seis bloques de preguntas con nivel que se ajusta solo (altura, distancias, botón, pulso, bajos
// y "¿está bien la extracción?") y dos de práctica libre con tiempo (tocar encima con el acordeón y
// revisar una extracción en el verificador). Rutina completa: 30 min; corta: 15 min.
// Sin DOM: generadores de preguntas, calificación, niveles y registro. La vista está en earview.js.
import { buttons, rowKeys, ROWS } from './instrument.js';
import { midiName, nameEs, spellPc } from './theory.js';

// ---------- Rutina ----------
export const BLOCKS = [
  { id: 'altura', title: '¿Igual, más alta o más baja?', minutes: 3, short: 2, levels: 4,
    goal: 'Comparar dos notas. Es la base para corregir: casi todos los errores de la red son de 1 o 2 semitonos.' },
  { id: 'intervalos', title: 'Distancias clave', minutes: 3, short: 1, levels: 4,
    goal: 'Reconocer semitono, tono, tercera, quinta y octava. La octava, la quinta y la tercera son los errores de armónico típicos de la red.' },
  { id: 'boton', title: '¿Qué botón es?', minutes: 3, short: 2, levels: 4,
    goal: 'Encontrar en la botonera la nota que oyes. Así corriges tocando, sin leer partitura.' },
  { id: 'pulso', title: 'Pulso y compás', minutes: 2, short: 1, levels: 4,
    goal: 'Llevar el pulso y distinguir 2/4 de 6/8, para saber si una nota entra a tiempo.' },
  { id: 'bajos', title: 'Bajos y armonía', minutes: 3, short: 2, levels: 4,
    goal: 'Distinguir bajo de acorde y oír cuándo cambia la armonía (I, IV, V). Los bajos son lo más flojo de la red.' },
  { id: 'extraccion', title: '¿Está bien la extracción?', minutes: 3, short: 2, levels: 4,
    goal: 'Oír una frase y su "extracción" y encontrar la nota equivocada, como en el verificador.' },
  { id: 'tocar', title: 'Tocar encima con tu acordeón', minutes: 8, short: 3, levels: 0, libre: true,
    goal: 'Pon un fragmento de 25 s (o una canción) y búscalo en tu acordeón frase por frase, a oído. Repite cada frase hasta que suene igual.' },
  { id: 'verificar', title: 'Revisar una extracción', minutes: 5, short: 2, levels: 0, libre: true,
    goal: 'En Sacar de un video, abre el verificador, alterna "video" y "solo extracción" y marca o corrige las notas que no coinciden.' },
];
export const blockById = (id) => BLOCKS.find((b) => b.id === id);

/** Minutos de cada bloque según la rutina (completa: 30 min; corta: 15 min). */
export function routinePlan(corta = false) {
  return BLOCKS.map((b) => ({ id: b.id, minutes: corta ? b.short : b.minutes }));
}
export const planMinutes = (corta = false) => routinePlan(corta).reduce((s, b) => s + b.minutes, 0);

// ---------- Azar reproducible ----------
export function rngFrom(seed = Date.now()) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const shuffle = (rng, arr) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---------- Notas del Cinco Letras ----------
/** Todas las alturas de la mano derecha (cerrando y abriendo). */
export const MELODY_MIDIS = [...new Set(buttons().flatMap((b) => [b.push, b.pull]))].sort((a, b) => a - b);
const HAS = new Set(MELODY_MIDIS);
/** Registro cómodo para el oído (Do4–Re6). */
const COMFY = MELODY_MIDIS.filter((m) => m >= 60 && m <= 86);
/** Raíces de los 12 bajos (los mismos que los acordes). */
export const BASS_PCS = [0, 1, 3, 5, 7, 8, 10];
/** Tonos con I, IV y V en los bajos del Cinco Letras. */
export const BASS_KEYS = [10, 3, 8, 5, 0];

const nm = (m) => midiName(m, 'flat');
const pcName = (pc) => nameEs(spellPc(pc, 'flat'));

// ---------- 1. Altura ----------
const ALTURA_DIFF = { 1: [5, 6, 7], 2: [3, 4], 3: [2], 4: [1] };
const ALTURA_OPTS = [{ id: 'abajo', label: 'Más baja' }, { id: 'igual', label: 'Igual' }, { id: 'arriba', label: 'Más alta' }];

function genAltura(level, rng) {
  const same = rng() < 0.25;
  let a = 0, b = 0;
  for (let k = 0; k < 500; k++) {
    a = pick(rng, COMFY);
    b = same ? a : a + pick(rng, ALTURA_DIFF[level]) * (rng() < 0.5 ? -1 : 1);
    if (HAS.has(b)) break;
  }
  const d = b - a;
  const answer = d > 0 ? 'arriba' : d < 0 ? 'abajo' : 'igual';
  return {
    prompt: 'Oyes dos notas. ¿La segunda es igual, más alta o más baja que la primera?',
    options: ALTURA_OPTS, answer,
    events: [{ t: 0, kind: 'nota', midi: a, dur: 0.7 }, { t: 0.95, kind: 'nota', midi: b, dur: 0.7 }],
    explain: d === 0 ? `Las dos eran ${nm(a)}.` : `${nm(a)} → ${nm(b)}: ${Math.abs(d)} semitono${Math.abs(d) > 1 ? 's' : ''} ${d > 0 ? 'arriba' : 'abajo'}.`,
  };
}

// ---------- 2. Distancias (intervalos) ----------
export const INTERVALS = {
  1: { label: 'Semitono (1)', tip: 'Un semitono es el error más fino: la nota de al lado en la escala cromática.' },
  2: { label: 'Tono (2)', tip: 'Un tono es un paso normal de escala, como Do → Re.' },
  4: { label: 'Tercera mayor (4)', tip: 'La tercera también aparece como armónico: la red a veces la confunde con la nota real.' },
  7: { label: 'Quinta (7)', tip: 'La quinta es el armónico más fuerte después de la octava: un error típico de la red.' },
  12: { label: 'Octava (12)', tip: 'La octava es la misma nota, más aguda. La red a veces se equivoca de octava.' },
};
const IV_LEVELS = { 1: [2, 7, 12], 2: [2, 4, 7, 12], 3: [1, 2, 4, 7, 12], 4: [1, 2, 4, 7, 12] };

function genIntervalos(level, rng) {
  const set = IV_LEVELS[level];
  const semis = pick(rng, set);
  const down = level >= 4 && rng() < 0.5;
  let a = 0, b = 0;
  for (let k = 0; k < 500; k++) {
    a = pick(rng, COMFY);
    b = a + (down ? -semis : semis);
    if (HAS.has(b)) break;
  }
  return {
    prompt: `¿Qué distancia hay entre las dos notas?${down ? ' (puede subir o bajar)' : ''}`,
    options: set.map((s) => ({ id: String(s), label: INTERVALS[s].label })),
    answer: String(semis),
    events: [{ t: 0, kind: 'nota', midi: a, dur: 0.7 }, { t: 0.95, kind: 'nota', midi: b, dur: 0.7 }],
    explain: `${nm(a)} → ${nm(b)}. ${INTERVALS[semis].tip}`,
  };
}

// ---------- 3. ¿Qué botón es? ----------
/** Botones posibles por nivel. La referencia es siempre afuera 2 cerrando (Si♭). */
export function botonPool(level) {
  const out = [];
  for (const b of buttons()) {
    if (b.aux) continue;
    if (level <= 3 && b.row !== 'afuera') continue;
    if (level === 1 && b.index > 6) continue;
    for (const dir of level <= 2 ? ['push'] : ['push', 'pull']) out.push({ btnId: b.id, dir, midi: b[dir] });
  }
  return out;
}
const REF = { btnId: 'afuera-2', dir: 'push', midi: 58 };

function genBoton(level, rng) {
  const pool = botonPool(level);
  const choices = pool.filter((p) => p.midi !== REF.midi);
  const target = pick(rng, choices);
  const where = pool.filter((p) => p.midi === target.midi);
  return {
    prompt: `Primero suena la referencia (Si♭, afuera 2 cerrando) y después una nota. Tócala en la botonera${level <= 2 ? ' (hilera de afuera, cerrando)' : level === 3 ? ' (hilera de afuera, cerrando o abriendo)' : ''}.`,
    input: 'botonera', mode: level <= 2 ? 'push' : 'both', pool, ref: REF,
    answer: target.midi, where,
    events: [{ t: 0, kind: 'nota', midi: REF.midi, dur: 0.6 }, { t: 0.9, kind: 'nota', midi: target.midi, dur: 0.8 }],
    explain: `Era ${nm(target.midi)}: ${where.map((p) => `${p.btnId.replace('-', ' ')} ${p.dir === 'push' ? 'cerrando' : 'abriendo'}`).join(' o ')}.`,
  };
}

// ---------- 4. Pulso y compás ----------
const PULSO_BPM = { 1: 80, 2: 100, 3: 120, 4: 140 };

/** Patrón de 2/4 (4 semicorcheas por pulso) o 6/8 (3 corcheas por pulso). L4: solo acordeón. */
function meterEvents(meter, level, rng) {
  const bpm = PULSO_BPM[Math.min(level, 3)];
  const beat = 60 / bpm, sub = meter === '2/4' ? 4 : 3;
  const key = pick(rng, rowKeys());
  const triad = [0, 4, 7, 12].map((s) => {
    let m = 60 + ((key - 60) % 12 + 12) % 12 + s; // tónica entre Do4 y Si4
    while (!HAS.has(m) && m < 90) m += 12;
    return m;
  });
  const ev = [];
  for (let k = 0; k < 8 * sub; k++) {
    const t = k * beat / sub, onBeat = k % sub === 0;
    if (level <= 3) {
      ev.push({ t, kind: 'guacharaca', strong: onBeat });
      if (onBeat && (k / sub) % 2 === 1) ev.push({ t, kind: 'caja' });
      if (onBeat && (k / sub) % 2 === 0) ev.push({ t, kind: 'bajo', pc: key, dur: beat * 0.5 });
    } else {
      ev.push({ t, kind: 'nota', midi: triad[k % triad.length], dur: beat / sub * 0.9, gain: onBeat ? 0.55 : 0.3 });
    }
  }
  return ev;
}

function genCompas(level, rng) {
  const meter = rng() < 0.5 ? '2/4' : '6/8';
  return {
    kind: 'compas',
    prompt: level <= 3 ? 'Escucha la guacharaca. ¿Cada pulso se divide en 2 o 4 golpes (2/4) o en 3 (6/8)?' : 'Solo suena el acordeón. ¿Va en 2/4 o en 6/8?',
    options: [{ id: '2/4', label: '2/4 (paseo, son)' }, { id: '6/8', label: '6/8 (merengue, puya)' }],
    answer: meter,
    events: meterEvents(meter, level, rng),
    explain: meter === '2/4' ? 'Era 2/4: cada pulso se parte en 4 (semicorcheas), "ta-ka-ta-ka".' : 'Era 6/8: cada pulso se parte en 3, "ta-ka-ta, ta-ka-ta".',
  };
}

export const TAP = { countIn: 4, beats: 12, tol: { 1: 90, 2: 75, 3: 60, 4: 50 } };

function genTap(level) {
  const bpm = PULSO_BPM[level], beat = 60 / bpm;
  const ev = [], beats = [];
  for (let i = 0; i < TAP.countIn; i++) ev.push({ t: i * beat, kind: 'caja' }, { t: i * beat, kind: 'guacharaca', strong: true });
  const silentFrom = level >= 3 ? 6 : TAP.beats; // en los niveles altos la música se calla y sigues tú
  for (let i = 0; i < TAP.beats; i++) {
    const t = (TAP.countIn + i) * beat;
    beats.push(t);
    if (i < silentFrom) {
      ev.push({ t, kind: 'guacharaca', strong: true }, { t: t + beat / 2, kind: 'guacharaca' });
      if (i % 2) ev.push({ t, kind: 'caja' }); else ev.push({ t, kind: 'bajo', pc: 10, dur: beat * 0.45 });
    }
  }
  return {
    kind: 'tap', input: 'tap', bpm, beats, tol: TAP.tol[level], silentFrom,
    prompt: `Cuenta 4 golpes y toca el botón grande en cada pulso (${bpm} pulsos/min)${silentFrom < TAP.beats ? '. A mitad de camino la música se calla: sigue tocando al mismo paso' : ''}.`,
    events: ev, end: beats[beats.length - 1] + beat,
  };
}

/**
 * Califica los toques (segundos desde el inicio) frente a los pulsos.
 * La latencia del equipo corre todos los toques por igual, así que se mide aparte (median) y la
 * nota es la constancia (spread = desviación media alrededor de esa mediana).
 */
export function scoreTaps(taps, beats, tol) {
  const period = beats.length > 1 ? beats[1] - beats[0] : 0.5;
  const errs = [];
  for (const b of beats) {
    let best = null;
    for (const t of taps) if (Math.abs(t - b) < period / 2 && (best == null || Math.abs(t - b) < Math.abs(best - b))) best = t;
    if (best != null) errs.push((best - b) * 1000);
  }
  const sorted = [...errs].sort((x, y) => x - y);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const spread = errs.length ? errs.reduce((s, e) => s + Math.abs(e - median), 0) / errs.length : Infinity;
  const extra = Math.max(0, taps.length - errs.length);
  const matched = errs.length / beats.length;
  return { matched, median: Math.round(median), spread: Math.round(spread), extra, ok: matched >= 0.75 && spread <= tol && extra <= 2 };
}

// ---------- 5. Bajos ----------
const ROMAN = { 0: 'I', 5: 'IV', 7: 'V' };
const BAJOS_BPM = { 2: 100, 3: 90, 4: 120 };

/** Marcación: bajo en el pulso y acorde a contratiempo, 2 pulsos por compás. */
function marcacion(pc, t0, measures, bpm) {
  const beat = 60 / bpm, ev = [];
  for (let i = 0; i < measures * 2; i++) {
    ev.push({ t: t0 + i * beat, kind: 'bajo', pc, dur: beat * 0.45 });
    ev.push({ t: t0 + (i + 0.5) * beat, kind: 'acorde', pc, dur: beat * 0.4 });
  }
  return { ev, end: t0 + measures * 2 * beat };
}

function genBajos(level, rng) {
  if (level === 1) {
    const kind = rng() < 0.5 ? 'bajo' : 'acorde', pc = pick(rng, BASS_PCS);
    return {
      prompt: '¿Suena un bajo (una sola nota grave) o un acorde (varias notas juntas)?',
      options: [{ id: 'bajo', label: 'Bajo' }, { id: 'acorde', label: 'Acorde' }], answer: kind,
      events: [{ t: 0, kind, pc, dur: 0.5 }, { t: 0.8, kind, pc, dur: 0.5 }],
      explain: kind === 'bajo' ? `Bajo de ${pcName(pc)}: una nota grave sola.` : `Acorde de ${pcName(pc)} mayor: tres notas juntas, más brillante.`,
    };
  }
  const key = pick(rng, BASS_KEYS), bpm = BAJOS_BPM[level];
  const names = `Tono de ${pcName(key)}: I = ${pcName(key)}, IV = ${pcName(key + 5)}, V = ${pcName(key + 7)}.`;
  if (level === 2) {
    const same = rng() < 0.4, deg = same ? 0 : pick(rng, [5, 7]);
    const a = marcacion(key, 0, 2, bpm), b = marcacion((key + deg) % 12, a.end + 0.5, 2, bpm);
    return {
      prompt: 'Suenan dos compases de marcación y después otros dos. ¿La armonía cambió?',
      options: [{ id: 'igual', label: 'Siguió igual' }, { id: 'cambio', label: 'Cambió' }], answer: same ? 'igual' : 'cambio',
      events: [...a.ev, ...b.ev],
      explain: same ? `Siguió en ${pcName(key)}.` : `Pasó de ${pcName(key)} (I) a ${pcName(key + deg)} (${ROMAN[deg]}).`,
    };
  }
  const deg = pick(rng, level === 3 ? [5, 7] : [0, 5, 7]);
  const meas = level === 3 ? 2 : 1;
  const a = marcacion(key, 0, meas, bpm), b = marcacion((key + deg) % 12, a.end + 0.5, meas, bpm);
  return {
    prompt: 'Primero suena la tónica (I). ¿Qué acorde viene después?',
    options: (level === 3 ? [5, 7] : [0, 5, 7]).map((d) => ({ id: ROMAN[d], label: { 0: 'I (tónica, se queda)', 5: 'IV (subdominante)', 7: 'V (dominante, pide volver)' }[d] })),
    answer: ROMAN[deg],
    events: [...a.ev, ...b.ev],
    explain: `${names} Sonó ${ROMAN[deg]}.`,
  };
}

// ---------- 6. ¿Está bien la extracción? ----------
const EXT_LEN = { 1: 5, 2: 6, 3: 7, 4: 8 };
const EXT_ERRORS = { 1: ['falta', 'octava'], 2: ['falta', 'octava', 'quinta', 'tercera'], 3: ['falta', 'octava', 'quinta', 'tercera', 'tono'], 4: ['octava', 'quinta', 'tercera', 'tono', 'semitono'] };
const EXT_SHIFT = { octava: [12, -12], quinta: [7, -7], tercera: [4, -4], tono: [2, -2], semitono: [1, -1] };
const EXT_EXPLAIN = {
  falta: 'faltaba (la red no la detectó: el problema más común)',
  octava: 'estaba una octava corrida (misma nota, otra altura)',
  quinta: 'estaba una quinta corrida (error de armónico)',
  tercera: 'estaba una tercera corrida (error de armónico)',
  tono: 'estaba un tono corrida',
  semitono: 'estaba un semitono corrida (el error más fino)',
};

/** Frase por grados de una escala mayor de alguna hilera, dentro del registro cómodo. */
export function phrase(len, rng) {
  const key = pick(rng, rowKeys());
  const scale = COMFY.filter((m) => [0, 2, 4, 5, 7, 9, 11].includes(((m - key) % 12 + 12) % 12));
  let i = Math.floor(scale.length / 3 + rng() * scale.length / 3);
  const out = [];
  for (let k = 0; k < len; k++) {
    out.push(scale[i]);
    const step = pick(rng, [-2, -1, -1, 1, 1, 2, 0]);
    i = Math.max(0, Math.min(scale.length - 1, i + step));
  }
  return out;
}

function genExtraccion(level, rng) {
  const n = EXT_LEN[level];
  const orig = phrase(n, rng);
  const ext = [...orig];
  let answer = 'igual', type = null, idx = -1;
  if (rng() >= 0.4) {
    for (let k = 0; k < 50 && idx < 0; k++) {
      type = pick(rng, EXT_ERRORS[level]);
      const i = Math.floor(rng() * n);
      if (type === 'falta') { idx = i; ext[i] = null; break; }
      const opts = shuffle(rng, EXT_SHIFT[type]).map((s) => orig[i] + s).filter((m) => HAS.has(m));
      if (opts.length) { idx = i; ext[i] = opts[0]; }
    }
    answer = 'n' + (idx + 1);
  }
  const step = level >= 3 ? 0.36 : 0.45;
  const gap = n * step + 0.9;
  const events = [
    ...orig.map((m, i) => ({ t: i * step, kind: 'nota', midi: m, dur: step * 0.9, part: 'orig' })),
    ...ext.map((m, i) => (m == null ? null : { t: gap + i * step, kind: 'nota', midi: m, dur: step * 0.9, part: 'ext' })).filter(Boolean),
  ];
  return {
    prompt: `Suena la frase original y después la "extracción". ¿Está igual o hay una nota mal? (${n} notas)`,
    options: [{ id: 'igual', label: 'Está igual' }, ...orig.map((_, i) => ({ id: 'n' + (i + 1), label: `Nota ${i + 1}` }))],
    answer, orig, ext, step, gap, errorType: type,
    events,
    explain: answer === 'igual' ? 'Estaban iguales.' : `La nota ${idx + 1} (${nm(orig[idx])}) ${EXT_EXPLAIN[type]}${ext[idx] != null ? `: sonó ${nm(ext[idx])}` : ''}.`,
  };
}

// ---------- Pregunta ----------
/** n = número de pregunta en la sesión del bloque (el pulso alterna compás y toques). */
export function makeQuestion(blockId, level, rng = Math.random, n = 0) {
  const lv = Math.max(1, Math.min(4, level | 0));
  const q = blockId === 'altura' ? genAltura(lv, rng)
    : blockId === 'intervalos' ? genIntervalos(lv, rng)
    : blockId === 'boton' ? genBoton(lv, rng)
    : blockId === 'pulso' ? (n % 2 ? genTap(lv) : genCompas(lv, rng))
    : blockId === 'bajos' ? genBajos(lv, rng)
    : genExtraccion(lv, rng);
  q.block = blockId;
  q.level = lv;
  q.input = q.input || 'opciones';
  if (!q.end) q.end = Math.max(...q.events.map((e) => e.t + (e.dur || 0.2)));
  return q;
}

/** ¿Es correcta la respuesta? (opción, altura MIDI tocada o resultado de scoreTaps) */
export function isCorrect(q, resp) {
  if (q.input === 'botonera') return resp === q.answer;
  if (q.input === 'tap') return !!resp?.ok;
  return resp === q.answer;
}

// ---------- Estadísticas ----------
export const WINDOW = 10, UP = 0.85, DOWN = 0.5;

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (key, k) => { const [y, m, d] = key.split('-').map(Number); return dayKey(new Date(y, m - 1, d + k)); };

export function emptyStats() {
  return { v: 1, levels: {}, recent: {}, days: {}, corta: false };
}
const day = (st, key) => (st.days[key] ||= { secs: {}, n: {}, ok: {}, top: {}, goal: planMinutes(st.corta) });
export const levelOf = (st, id) => st.levels[id] || 1;

/**
 * Registra una respuesta y ajusta el nivel: con 10 respuestas en el nivel, 85 % o más sube y
 * 50 % o menos baja. Devuelve +1, −1 o 0.
 */
export function recordAnswer(st, blockId, ok, key = dayKey()) {
  const d = day(st, key), lv = levelOf(st, blockId), max = blockById(blockId).levels;
  d.n[blockId] = (d.n[blockId] || 0) + 1;
  d.ok[blockId] = (d.ok[blockId] || 0) + (ok ? 1 : 0);
  if (lv === max) { const t = (d.top[blockId] ||= [0, 0]); t[0]++; if (ok) t[1]++; }
  const r = (st.recent[blockId] ||= []);
  r.push(ok ? 1 : 0);
  if (r.length > WINDOW) r.shift();
  if (r.length === WINDOW) {
    const acc = r.reduce((s, x) => s + x, 0) / WINDOW;
    if (acc >= UP && lv < max) { st.levels[blockId] = lv + 1; st.recent[blockId] = []; return 1; }
    if (acc <= DOWN && lv > 1) { st.levels[blockId] = lv - 1; st.recent[blockId] = []; return -1; }
  }
  return 0;
}

export function addTime(st, blockId, secs, key = dayKey()) {
  const d = day(st, key);
  d.secs[blockId] = (d.secs[blockId] || 0) + secs;
}

const sum = (o) => Object.values(o || {}).reduce((s, x) => s + x, 0);
export const daySecs = (st, key) => sum(st.days[key]?.secs);
/** El día cuenta si se hizo al menos el 80 % de la rutina que había ese día. */
export const dayDone = (st, key) => !!st.days[key] && daySecs(st, key) >= 0.8 * st.days[key].goal * 60;

/** Días seguidos cumplidos hasta hoy (si hoy todavía no se cumple, cuenta hasta ayer). */
export function streak(st, today = dayKey()) {
  let k = dayDone(st, today) ? today : addDays(today, -1), n = 0;
  while (dayDone(st, k)) { n++; k = addDays(k, -1); }
  return n;
}

/** Últimos n días: minutos, aciertos y si se cumplió. */
export function history(st, today = dayKey(), n = 14) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = addDays(today, -i), d = st.days[k];
    const tot = sum(d?.n), ok = sum(d?.ok);
    out.push({ day: k, mins: daySecs(st, k) / 60, acc: tot ? ok / tot : null, answers: tot, done: dayDone(st, k), goal: d?.goal ?? planMinutes(st.corta) });
  }
  return out;
}

/**
 * ¿Ya sirven tus correcciones? En los bloques que más pesan al revisar una extracción, hace falta
 * estar en el nivel más alto con 85 % de aciertos en al menos 40 respuestas de los últimos 14 días.
 */
export const READY_BLOCKS = ['altura', 'intervalos', 'bajos', 'extraccion'];
export function readiness(st, today = dayKey()) {
  const blocks = READY_BLOCKS.map((id) => {
    let n = 0, ok = 0;
    for (let i = 0; i < 14; i++) { const t = st.days[addDays(today, -i)]?.top?.[id]; if (t) { n += t[0]; ok += t[1]; } }
    const lv = levelOf(st, id), max = blockById(id).levels;
    const acc = n ? ok / n : null;
    return { id, level: lv, max, n, acc, ready: lv === max && n >= 40 && acc >= 0.85 };
  });
  return { blocks, ready: blocks.every((b) => b.ready) };
}

export { ROWS };
