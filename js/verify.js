// Verificación de la extracción contra el video: espectrograma con las notas encima, cursor
// sincronizado con el video y la melodía extraída sonando sobre el audio original.
import { fft, hann } from './pitch/fft.js';
import { audioCtx, createBus, playMidi, playBass } from './audio.js';
import * as T from './theory.js';
import { TUNING } from './instrument.js';

const LO = 40, HI = 100; // rango MIDI del espectrograma (Mi2–Mi7)
const FPS = 50; // columnas del espectrograma por segundo

const pref = {
  get(k, d) { try { const v = localStorage.getItem('acordeon:verif.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('acordeon:verif.' + k, JSON.stringify(v)); } catch { /* */ } },
};

/** Espectrograma en semitonos (una fila por nota MIDI), en dB normalizados a 0–1. */
async function semitoneSpectrogram(samples, sr, onProgress, cents = 0) {
  const N = 4096, hop = Math.round(sr / FPS), w = hann(N);
  const re = new Float64Array(N), im = new Float64Array(N);
  const rows = HI - LO + 1;
  // cada bin del FFT va a la nota más cercana; las notas graves sin bin propio se interpolan
  const binRow = new Int16Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const m = Math.round(69 + 12 * Math.log2((k * sr) / N / 440) - cents / 100); // rejilla de la grabación
    if (m >= LO && m <= HI) binRow[k] = m - LO;
  }
  const cols = Math.max(1, Math.floor(samples.length / hop));
  const out = new Float32Array(cols * rows);
  for (let c = 0; c < cols; c++) {
    const a = c * hop - N / 2;
    for (let i = 0; i < N; i++) { const j = a + i; re[i] = j >= 0 && j < samples.length ? samples[j] * w[i] : 0; im[i] = 0; }
    fft(re, im);
    const col = out.subarray(c * rows, (c + 1) * rows);
    for (let k = 1; k < N / 2; k++) {
      const r = binRow[k];
      if (r < 0) continue;
      const m = re[k] * re[k] + im[k] * im[k];
      if (m > col[r]) col[r] = m;
    }
    for (let r = 1; r < rows - 1; r++) if (col[r] === 0) col[r] = (col[r - 1] + col[r + 1]) / 2;
    if (c % 200 === 0) { onProgress?.(c / cols); await new Promise((res) => setTimeout(res)); }
  }
  let mx = 0;
  for (let i = 0; i < out.length; i++) { out[i] = 10 * Math.log10(out[i] + 1e-12); if (out[i] > mx) mx = out[i]; }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(1, (out[i] - (mx - 60)) / 60));
  return { data: out, cols, rows };
}

/** Imagen del espectrograma (una columna por cuadro, una fila por semitono, agudos arriba). */
function spectroImage(spec) {
  const cv = document.createElement('canvas');
  cv.width = spec.cols; cv.height = spec.rows;
  const g = cv.getContext('2d');
  const img = g.createImageData(spec.cols, spec.rows);
  for (let c = 0; c < spec.cols; c++) for (let r = 0; r < spec.rows; r++) {
    const v = spec.data[c * spec.rows + r] ** 1.6;
    const p = ((spec.rows - 1 - r) * spec.cols + c) * 4;
    // escala oscura → ámbar
    img.data[p] = 20 + 235 * v; img.data[p + 1] = 18 + 170 * v * v; img.data[p + 2] = 30 + 40 * v; img.data[p + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return cv;
}

/**
 * Monta el verificador.
 * opts: { video, samples, sampleRate, song, removed, panel, cents } — panel es lo que devuelve
 * mountSongPanel (para seleccionar una nota al tocarla en el espectrograma); cents y centsBass son
 * la afinación de la melodía y de los bajos en la grabación (la extracción suena y se dibuja corrida
 * lo mismo, para que cuadre).
 */
export async function mountVerifier(host, { video, samples, sampleRate, song, removed = [], panel, state, cents = 0, centsBass = cents }) {
  const tuning = TUNING;
  host.innerHTML = `
  <section class="verify">
    <div class="vf-video"></div>
    <div class="vf-main">
      <div class="vf-ctrls">
        <label>Escuchar <select name="vf-mode">
          <option value="orig">Solo el video</option>
          <option value="both">Video + extracción</option>
          <option value="ext">Solo la extracción</option>
        </select></label>
        <label title="Volumen de la melodía extraída">Extracción <input type="range" name="vf-gain" min="0" max="1" step="0.05" value="${pref.get('gain', 0.6)}"></label>
        <label class="check"><input type="checkbox" name="vf-bass" ${pref.get('bass', false) ? 'checked' : ''}> con bajos</label>
        <label>Ventana <select name="vf-win"><option value="5">5 s</option><option value="10">10 s</option><option value="20">20 s</option></select></label>
        <label class="check" title="Muestra en gris las notas que la limpieza quitó"><input type="checkbox" name="vf-removed" ${pref.get('removed', false) ? 'checked' : ''}> descartadas</label>
        <label class="check" title="Deja el video y el espectrograma fijos arriba mientras bajas por la partitura"><input type="checkbox" name="vf-pin" ${pref.get('pin', true) ? 'checked' : ''}> fijar arriba</label>
      </div>
      <div class="vf-roll"><canvas></canvas><div class="vf-msg muted small">Calculando el espectrograma…</div></div>
      <div class="vf-legend muted small">Fondo: lo que suena en el video (más claro = más fuerte). Encima: <span class="push-t">cerrando</span> · <span class="pull-t">abriendo</span> · <span class="pred-t">predicha</span>${removed.length ? ' · <span class="rm-t">descartada</span>' : ''}. Toca una nota para editarla o el fondo para saltar a ese momento; la rueda del ratón mueve el tiempo.</div>
    </div>
  </section>`;
  const q = (s) => host.querySelector(s);
  // lo fijo es el contenedor (si fuera la sección, no tendría espacio para quedarse arriba)
  host.classList.toggle('vf-pinned', pref.get('pin', true));
  q('.vf-video').append(video);
  video.hidden = false;
  const mode = q('[name=vf-mode]');
  mode.value = pref.get('mode', 'both');
  q('[name=vf-win]').value = String(pref.get('win', 10));
  const save = (k, v) => pref.set(k, v);
  q('[name=vf-pin]').onchange = (e) => { save('pin', e.target.checked); host.classList.toggle('vf-pinned', e.target.checked); };
  q('[name=vf-removed]').onchange = (e) => save('removed', e.target.checked);
  q('[name=vf-bass]').onchange = (e) => save('bass', e.target.checked);
  q('[name=vf-win]').onchange = (e) => save('win', +e.target.value);

  // ----- Audio de la extracción, programado con anticipación sobre el reloj del video -----
  let bus = createBus(+q('[name=vf-gain]').value);
  const scheduled = new Set();
  let lastT = -1;
  const cut = () => {
    try { bus.gain.setTargetAtTime(0, audioCtx().currentTime, 0.01); const old = bus; setTimeout(() => old.disconnect(), 200); } catch { /* */ }
    bus = createBus(+q('[name=vf-gain]').value);
    scheduled.clear();
  };
  const applyMode = () => {
    save('mode', mode.value);
    video.muted = mode.value === 'ext';
    if (mode.value === 'orig') cut();
  };
  mode.onchange = applyMode;
  applyMode();
  q('[name=vf-gain]').oninput = (e) => { bus.gain.value = +e.target.value; save('gain', +e.target.value); };
  const onPause = () => cut();
  const onSeek = () => { cut(); lastT = -1; };
  video.addEventListener('pause', onPause);
  video.addEventListener('seeking', onSeek);

  function schedule(now) {
    if (video.paused || mode.value === 'orig') return;
    if (lastT >= 0 && (now < lastT - 0.05 || now > lastT + 0.6)) cut(); // salto (bucle o adelanto)
    lastT = now;
    const rate = video.playbackRate || 1, ctxNow = audioCtx().currentTime, ahead = 0.15 * rate;
    const go = (list, kind) => list.forEach((n, i) => {
      const key = kind + i;
      if (scheduled.has(key) || n.t0 < now - 0.02 || n.t0 >= now + ahead) return;
      scheduled.add(key);
      const at = ctxNow + Math.max(0, (n.t0 - now) / rate), dur = Math.max(0.05, (n.t1 - n.t0) / rate);
      if (kind === 'm') playMidi(n.src ?? n.midi, dur, { at, gain: 0.55, dest: bus, cents });
      else playBass(n.kind, n.srcPc ?? n.pc, Math.min(dur, 0.35), { at, gain: 0.45, quality: n.quality, dest: bus, cents: centsBass });
    });
    go(song.notes, 'm');
    if (q('[name=vf-bass]').checked) go(song.bass, 'b');
  }

  // ----- Espectrograma y notas -----
  const canvas = q('canvas'), g = canvas.getContext('2d');
  let img = null;
  semitoneSpectrogram(samples, sampleRate, (p) => { q('.vf-msg').textContent = `Calculando el espectrograma… ${Math.round(p * 100)} %`; }, cents)
    .then((spec) => { img = spectroImage(spec); q('.vf-msg').remove(); });

  const cssVar = (n, d) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d;
  const COL = { push: cssVar('--push', '#c8102e'), pull: cssVar('--pull', '#1f8a4c'), pred: '#a98bf0', rm: 'rgba(200,200,200,.55)', sel: cssVar('--amarillo', '#f2b705') };
  let view = { t0: 0, win: 10, W: 0, H: 0 };
  const yOf = (m, H) => H - ((m - LO + 0.5) / (HI - LO + 1)) * H;
  const pitchOf = (n) => n.src ?? n.midi; // lo que se oye en la grabación (antes de transportar)

  function draw() {
    const W = canvas.clientWidth, H = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const win = +q('[name=vf-win]').value, now = video.currentTime || 0;
    const t0 = Math.max(0, now - win * 0.3);
    view = { t0, win, W, H };
    const xOf = (t) => ((t - t0) / win) * W;
    g.fillStyle = '#141218'; g.fillRect(0, 0, W, H);
    if (img) {
      const c0 = t0 * FPS, cw = win * FPS;
      g.imageSmoothingEnabled = true;
      g.drawImage(img, c0, 0, cw, img.height, 0, 0, W, H);
    }
    // líneas de Do como guía de octava
    g.fillStyle = 'rgba(255,255,255,.35)'; g.font = '10px system-ui, sans-serif';
    for (let m = 48; m <= HI; m += 12) {
      const y = yOf(m, H);
      g.fillRect(0, y, W, 0.5);
      g.fillText(T.nameEs(T.spellPc(0, tuning.pref)) + T.midiOctave(m), 3, y - 2);
    }
    const rowH = Math.max(3, H / (HI - LO + 1));
    const rect = (n, fill, stroke, dash) => {
      const x = xOf(n.t0 ?? n.start), x2 = xOf(n.t1 ?? n.end);
      if (x2 < 0 || x > W) return;
      const y = yOf(pitchOf(n), H) - rowH / 2;
      g.setLineDash(dash || []);
      if (fill) { g.fillStyle = fill; g.globalAlpha = fill.startsWith('rgba') ? 1 : 0.72; g.fillRect(x, y, Math.max(2, x2 - x), rowH); g.globalAlpha = 1; }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.strokeRect(x, y, Math.max(2, x2 - x), rowH); }
      g.setLineDash([]);
    };
    if (q('[name=vf-removed]').checked) removed.forEach((n) => rect(n, null, COL.rm, [2, 2]));
    const sel = panel?.selected?.() ?? -1;
    song.notes.forEach((n, i) => {
      if (n.pred) rect(n, 'rgba(169,139,240,.35)', COL.pred, [4, 3]);
      else rect(n, n.dir === 'pull' ? COL.pull : COL.push, 'rgba(255,255,255,.7)');
      if (i === sel) rect(n, null, COL.sel);
    });
    // cursor
    const xc = xOf(now);
    g.fillStyle = '#fff'; g.fillRect(xc - 1, 0, 2, H);
    g.fillStyle = 'rgba(255,255,255,.8)';
    g.fillText(`${Math.floor(now / 60)}:${String(Math.floor(now % 60)).padStart(2, '0')}.${Math.floor((now % 1) * 10)}`, xc + 4, 11);
  }

  // Tocar: nota → seleccionarla (y el video salta a ella); fondo → saltar a ese momento
  canvas.addEventListener('click', (e) => {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const t = view.t0 + (x / view.W) * view.win;
    const m = LO - 0.5 + ((view.H - y) / view.H) * (HI - LO + 1);
    const i = song.notes.findIndex((n) => t >= n.t0 - 0.03 && t <= n.t1 + 0.03 && Math.abs(pitchOf(n) - m) <= 1.2);
    if (i >= 0 && panel?.select) panel.select(i);
    else video.currentTime = Math.max(0, Math.min(video.duration || t, t));
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / 400;
    video.currentTime = Math.max(0, Math.min(video.duration || 0, video.currentTime + d * view.win));
  }, { passive: false });

  let raf = 0;
  const loop = () => { schedule(video.currentTime); draw(); raf = requestAnimationFrame(loop); };
  loop();
  const destroy = () => {
    cancelAnimationFrame(raf);
    video.removeEventListener('pause', onPause);
    video.removeEventListener('seeking', onSeek);
    video.muted = false;
    cut();
  };
  state?.cleanup.push(destroy);
  return { destroy };
}
