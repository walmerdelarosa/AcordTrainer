// Sonido del acordeón: muestras grabadas de cada botón (mientras no haya grabaciones, los botones no
// suenan y se avisa al usuario) o un acordeón de referencia sintetizado y afinado (refsound.js).
//
// Banco de muestras por tipo:
//  - melodia: clave = altura MIDI del botón en el modelo (Cinco Letras). Al tocar una nota se usa
//    la grabación del botón con esa altura; si no existe (otra afinación, nota faltante) se usa
//    la grabación más cercana, transpuesta con la velocidad de reproducción.
//  - bajo / acorde: clave = clase de nota de la raíz (0–11). Se transpone a la raíz pedida.
// El sostenido usa el bucle (loopStart–loopEnd) calculado al grabar, así un botón puede
// mantenerse todo lo que se quiera.
//
// Fuentes, en este orden (la local reemplaza a la publicada si tienen el mismo id):
//  1. Paquete publicado en el sitio: samples/<afinación>/manifest.json + WAV.
//  2. Grabaciones propias guardadas en este navegador (samplestore.js).
// Con "Acordeón afinado" se usa otro paquete publicado (samples/cinco-letras-afinado) y con
// "Referencia sintetizada", un acordeón calculado en La 440 exacto (refsound.js).

import { listSamples } from './samplestore.js';
import { buildReferenceBank } from './refsound.js';

/**
 * Sonidos disponibles:
 *  - afinado: acordeón Cinco Letras afinado, grabado botón por botón (samples/cinco-letras-afinado),
 *    con trémolo de vallenato. Es el sonido por defecto de la página.
 *  - mio: las grabaciones del acordeón propio (samples/cinco-letras + las de este navegador).
 *  - referencia: sintetizado en La 440 exacto, sin trémolo (refsound.js).
 */
export const SOURCES = { afinado: 'Acordeón afinado', mio: 'Mi acordeón', referencia: 'Referencia sintetizada' };
const PACKS = { afinado: 'samples/cinco-letras-afinado/manifest.json', mio: 'samples/cinco-letras/manifest.json' };
let source = (() => { try { const v = JSON.parse(localStorage.getItem('acordeon:sonido')); return SOURCES[v] ? v : 'afinado'; } catch { return 'afinado'; } })();
let lastCtx = null;

export const PACK_URL = 'samples/cinco-letras/manifest.json';
const bank = { melodia: [], bajo: [], acorde: [] };
let loading = null, loaded = false;
const listeners = new Set(), missingListeners = new Set();

export const sampler = {
  get count() { return bank.melodia.length + bank.bajo.length + bank.acorde.length; },
  get counts() { return { melodia: bank.melodia.length, bajo: bank.bajo.length, acorde: bank.acorde.length }; },
  /** true cuando ya se intentó cargar el paquete y las grabaciones locales. */
  get loaded() { return loaded; },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  /** Se avisa cuando se pide un sonido de un tipo que todavía no está grabado. */
  onMissing(fn) { missingListeners.add(fn); return () => missingListeners.delete(fn); },
  reportMissing(kind) { if (loaded) missingListeners.forEach((fn) => fn(kind)); },

  get source() { return source; },
  /** Cambia entre el acordeón grabado y el de referencia, y recarga el banco. */
  setSource(s, ctx = lastCtx) {
    if (!SOURCES[s] || s === source) return Promise.resolve();
    source = s;
    try { localStorage.setItem('acordeon:sonido', JSON.stringify(s)); } catch { /* */ }
    return ctx ? this.load(ctx, { force: true }) : Promise.resolve();
  },

  /** Carga (o recarga) el banco. Se llama al crear el AudioContext y tras grabar. */
  load(ctx, { force = false } = {}) {
    lastCtx = ctx;
    if (loading && !force) return loading;
    loading = loadAll(ctx).catch((e) => console.warn('Muestras:', e)).then(() => { loaded = true; listeners.forEach((fn) => fn()); });
    return loading;
  },

  /** Busca la muestra más cercana. Devuelve { s, rate } o null. */
  find(kind, key) {
    const list = bank[kind];
    if (!list.length) return null;
    let best = null, bestD = Infinity;
    const ties = [];
    for (const s of list) {
      const d = kind === 'melodia' ? key - s.midi : ((key - s.pc + 18) % 12) - 6;
      const a = Math.abs(d);
      if (a < bestD - 1e-9) { bestD = a; best = d; ties.length = 0; ties.push(s); } else if (Math.abs(a - bestD) < 1e-9) ties.push(s);
    }
    // Varios botones con la misma altura: alterna entre ellos (variación natural)
    const s = ties[Math.floor(Math.random() * ties.length)];
    return { s, rate: Math.pow(2, best / 12) };
  },

  /** Voz con muestra: { release(t) }. */
  voice(c, dest, hit, { t0 = c.currentTime, gain = 0.5, cents = 0 } = {}) {
    const { s, rate } = hit;
    const src = c.createBufferSource();
    src.buffer = s.buffer;
    src.playbackRate.value = rate * 2 ** (cents / 1200);
    if (s.loopEnd > s.loopStart + 0.02) { src.loop = true; src.loopStart = s.loopStart; src.loopEnd = s.loopEnd; }
    const env = c.createGain();
    // Las muestras están normalizadas (RMS del sostenido ≈ 0,1)
    const g = gain * 2 * (s.gain ?? 1);
    env.gain.setValueAtTime(0, t0);
    env.gain.linearRampToValueAtTime(g, t0 + 0.004);
    src.connect(env).connect(dest);
    src.start(t0);
    let released = false;
    return {
      release(t = c.currentTime) {
        if (released) return;
        released = true;
        const tr = Math.max(t, t0 + 0.01);
        env.gain.cancelScheduledValues(tr);
        env.gain.setValueAtTime(g, tr);
        env.gain.setTargetAtTime(0, tr, 0.03); // la lengüeta se apaga rápido al soltar
        src.stop(tr + 0.25);
        src.onended = () => { try { src.disconnect(); env.disconnect(); } catch { /* */ } };
      },
    };
  },
};

let packInfo = { created: null, excluded: [] };
/** Datos del paquete publicado: fecha y botones marcados para regrabar. */
export const packStatus = () => packInfo;

let gen = 0; // solo la carga más reciente llena el banco (cambiar de sonido mientras otra carga)
async function loadAll(ctx) {
  const my = ++gen;
  let packDate = null;
  const next = { melodia: [], bajo: [], acorde: [] };
  if (source === 'referencia') {
    for (const s of buildReferenceBank(ctx)) next[s.kind].push(s);
    if (my === gen) Object.assign(bank, next);
    return;
  }
  const byId = new Map();
  // 1. Paquete publicado (el propio o el del acordeón afinado)
  const packUrl = PACKS[source];
  try {
    const res = await fetch(packUrl, { cache: 'no-cache' });
    if (res.ok) {
      const man = await res.json();
      packInfo = { created: man.created, excluded: man.excluded || [] };
      packDate = man.created ? new Date(man.created) : null;
      const base = packUrl.replace(/[^/]+$/, '');
      await Promise.all(man.samples.map(async (m) => {
        try {
          const r = await fetch(base + m.file);
          if (!r.ok) return;
          const buffer = await ctx.decodeAudioData(await r.arrayBuffer());
          byId.set(m.id, { ...m, buffer, origin: source === 'mio' ? 'paquete' : 'afinado' });
        } catch { /* muestra dañada: se ignora */ }
      }));
    }
  } catch { /* sin paquete */ }
  // 2. Grabaciones locales (solo con "Mi acordeón", y si son más nuevas que el paquete pulido)
  for (const r of source === 'mio' ? await listSamples() : []) {
    if (!r.pcm || !r.pcm.length) continue;
    if (packDate && byId.has(r.id) && !(new Date(r.date) > packDate)) continue;
    const buffer = ctx.createBuffer(1, r.pcm.length, r.sr);
    buffer.copyToChannel(r.pcm instanceof Float32Array ? r.pcm : new Float32Array(r.pcm), 0);
    byId.set(r.id, { ...r, pcm: undefined, buffer, origin: 'local' });
  }
  for (const s of byId.values()) if (next[s.kind]) next[s.kind].push(s);
  if (my === gen) Object.assign(bank, next);
}

/** Muestras propias cargadas (para la página de grabación): solo con "Mi acordeón". */
export const loadedSamples = () => [...bank.melodia, ...bank.bajo, ...bank.acorde].filter((s) => s.origin === 'paquete' || s.origin === 'local');
