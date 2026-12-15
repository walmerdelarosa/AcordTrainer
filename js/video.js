// Aprender de un video o audio: melodía + mano izquierda → canción con tempo,
// partitura y tablatura sincronizadas con el video, lista para practicar o exportar.
import * as T from './theory.js';
import { neuralConfig, analyzeNeural, tuneNeural } from './pitch/neural.js';
import { songFromAnalysis } from './song.js';
import { mountVerifier } from './verify.js';
import { cleanNotes, fillGaps } from './pitch/refine.js';
import { estimateTuning, shouldCorrect, speedFor, resampleSpeed, MIN_CONF, MIN_CORRECT } from './pitch/tuning.js';
import { mountSongPanel } from './songview.js';
import { icon } from './icons.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ANALYSIS_SR = 22050;

/** Lleva los tiempos del audio corregido al reloj del video. */
const toVideo = (list, speed) => (speed === 1 ? list : list.map((n) => ({ ...n, start: n.start * speed, end: n.end * speed })));
const fmtCents = (c) => `${c > 0 ? '+' : c < 0 ? '−' : ''}${Math.abs(Math.round(c))} cents`;


export function mountVideo(main, state) {
  const t = state.tuning;
  const root = document.createElement('section');
  root.className = 'video-view';
  root.innerHTML = `
    <header class="page-head">
      <h1>Sácala de oído… con ayuda</h1>
      <p>Carga el video o el audio de un acordeonero. La app escucha la melodía y los bajos, calcula el tempo y te arma la partitura con la tablatura en tu acordeón <b>${esc(t.name)}</b>. Desde ahí la practicas, la corriges o la descargas.</p>
    </header>
    <div class="card">
      <div class="row-ctrls">
        <label class="btn">${icon('file')} Elegir video o audio<input type="file" accept="video/*,audio/*" hidden></label>
        <label>Título <input name="title" placeholder="Nombre de la canción"></label>
        <label>Compás <select name="meter"><option value="2/4">2/4 (paseo, son)</option><option value="6/8">6/8 (merengue, puya)</option></select></label>
        <details class="pop"><summary class="chip">Opciones</summary><div>
          <label class="chk"><input type="checkbox" name="mascara" checked> Solo notas que existen en el acordeón</label>
          <p class="small muted">Quita las alturas y los bajos que el acordeón de la grabación no tiene (casi siempre son la voz o notas corridas un semitono). Desactívalo si faltan notas que sí suenan.</p>
          <label class="chk"><input type="checkbox" name="rellenar" checked> Rellenar huecos (predicción)</label>
          <p class="small muted">Donde falta acordeón (tapado por la voz), copia la misma parte de otra repetición de la canción. Las notas copiadas salen en otro color para comprobarlas a oído.</p>
          <label class="sens" hidden>Sensibilidad <select name="sens"><option value="baja">Baja</option><option value="normal" selected>Normal</option><option value="alta">Alta</option></select></label>
          <p class="small muted sens" hidden>Alta: más notas (también más equivocadas). Baja: menos, pero más seguras.</p>
        </div></details>
        <button class="btn accent analyze" disabled>Analizar</button>
      </div>
      <p class="status muted">Se procesa en tu dispositivo, no se sube a ningún lado. Sirve un video grabado con el celular. Los enlaces de YouTube no se pueden leer desde el navegador.</p>
      <div class="bar" hidden><div></div></div>
      <video controls playsinline hidden></video>
    </div>
    <div class="verify-host"></div>
    <div class="panel-host"></div>`;
  main.append(root);
  const q = (s) => root.querySelector(s);
  const video = q('video');
  let file = null, verifier = null;

  // El análisis usa la red neuronal publicada en models/
  let cfg = null;
  neuralConfig().then((c) => {
    if (!root.isConnected) return;
    cfg = c;
    if (!cfg) { q('.status').textContent = 'No se encontró el modelo de extracción (models/acordnet.json). Sin él no se puede analizar.'; return; }
    // La sensibilidad solo aparece si el modelo trae los tres juegos de umbrales
    root.querySelectorAll('.sens').forEach((e) => { e.hidden = !cfg.umbrales_perfiles; });
    if (file) q('.analyze').disabled = false;
  });

  q('input[type=file]').onchange = (e) => {
    file = e.target.files[0];
    if (!file) return;
    if (video.src) URL.revokeObjectURL(video.src);
    video.src = URL.createObjectURL(file);
    video.hidden = false;
    q('.analyze').disabled = !cfg;
    if (!q('[name=title]').value) q('[name=title]').value = file.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ');
    q('.status').textContent = `${file.name} listo. Dale a Analizar.`;
  };

  const setP = (p, msg) => { q('.bar div').style.width = `${Math.round(p * 100)}%`; if (msg) q('.status').textContent = msg; };

  q('.analyze').onclick = async () => {
    q('.analyze').disabled = true;
    q('.bar').hidden = false;
    try {
      setP(0.02, 'Leyendo el audio…');
      const data = await file.arrayBuffer();
      const tmp = new AudioContext();
      const decoded = await tmp.decodeAudioData(data);
      tmp.close();
      const len = Math.ceil(decoded.duration * ANALYSIS_SR);
      const off = new OfflineAudioContext(1, len, ANALYSIS_SR);
      const src = off.createBufferSource(); src.buffer = decoded;
      const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7000;
      src.connect(lp).connect(off.destination); src.start();
      const samples = (await off.startRendering()).getChannelData(0);
      let peak = 0; for (let k = 0; k < samples.length; k++) peak = Math.max(peak, Math.abs(samples[k]));
      if (peak > 0) for (let k = 0; k < samples.length; k++) samples[k] /= peak;

      // Afinación global: si la grabación no está en La 440, se analiza una copia remuestreada
      // (como poner la cinta a la velocidad correcta) y al final los tiempos vuelven al video.
      // Los cents los mide el espectro; la red decide en cada mano si corregir le ayuda
      // (trémolos asimétricos, caja de los bajos afinada distinto).
      setP(0.05, 'Midiendo la afinación de la grabación…');
      await new Promise((r) => setTimeout(r, 0));
      const tun = estimateTuning(samples, ANALYSIS_SR);
      let fix = { mel: 0, lh: 0 }, afinTxt;
      if (shouldCorrect(tun)) {
        setP(0.06, 'Comprobando la afinación con la red…');
        fix = await tuneNeural(samples, ANALYSIS_SR, tun.cents, { onProgress: (p) => setP(0.06 + p * 0.02) });
        const c = fmtCents(tun.cents);
        afinTxt = fix.mel && fix.lh ? ` Afinación detectada: ${c}, corregida.`
          : fix.mel ? ` Afinación detectada: ${c}; corregida en la melodía (los bajos se oyen mejor sin corregir).`
          : fix.lh ? ` Afinación detectada: ${c}; corregida en los bajos (la melodía se oye mejor sin corregir).`
          : ` Afinación detectada: ${c}; sin corregir (la red la reconoce mejor así).`;
      } else {
        afinTxt = tun.conf < MIN_CONF ? ' Afinación: no se pudo medir.' : ` Afinación detectada: ${fmtCents(tun.cents)} (prácticamente La 440).`;
      }
      const speed = speedFor(fix.mel), speedLh = speedFor(fix.lh);
      const audio = fix.mel ? resampleSpeed(samples, speed) : samples;

      setP(0.08, 'Cargando el modelo y escuchando melodía y bajos… (la primera vez descarga unos 15 MB)');
      const perfil = q('[name=sens]').value;
      const two = Math.abs(fix.mel - fix.lh) >= MIN_CORRECT; // cada mano con su afinación: dos pasadas
      const instrument = q('[name=mascara]').checked;
      let { notes: raw, bass, mask } = await analyzeNeural(audio, ANALYSIS_SR, { perfil, instrument, onProgress: (p) => setP(0.08 + p * (two ? 0.44 : 0.87)) });
      if (two) {
        setP(0.52, 'Escuchando los bajos con su propia afinación…');
        ({ bass } = await analyzeNeural(fix.lh ? resampleSpeed(samples, speedLh) : samples, ANALYSIS_SR, { perfil, instrument, onProgress: (p) => setP(0.52 + p * 0.43) }));
      }
      setP(0.96, 'Calculando tempo y tablatura…');
      let melody = cleanNotes(raw); // alturas tal como se oyen: songFromAnalysis las adapta al Cinco Letras
      let resumen = !instrument || !mask ? '' : mask.apply ? ' Se dejaron solo las notas que existen en el acordeón de la grabación.'
        : ' No se aplicó la máscara del acordeón: la canción no encaja bien con ningún transporte (puede ser otro instrumento).';
      if (q('[name=rellenar]').checked) {
        setP(0.97, 'Rellenando huecos por repetición…');
        const r = fillGaps(melody, { samples: audio, sampleRate: ANALYSIS_SR });
        melody = r.notes;
        if (r.added) resumen = ` Se predijeron ${r.added} notas copiando otra repetición de la frase (en otro color: compruébalas a oído).`;
      }
      melody = toVideo(melody, speed);
      bass = toVideo(bass, speedLh);
      const song = songFromAnalysis({ title: q('[name=title]').value.trim() || file.name, melody, bass, meter: q('[name=meter]').value, duration: decoded.duration });
      song.source = { file: file.name, cents: fix.mel, centsBass: fix.lh };
      state.song = song;
      setP(1, `Listo: ${song.notes.length} notas y ${song.bass.length} golpes de bajo, a unos ${Math.round(song.bpm)} pulsos por minuto. Revisa a oído: es una propuesta, se puede corregir nota por nota.${resumen}${afinTxt}`);
      verifier?.destroy();
      const panel = mountSongPanel(q('.panel-host'), song, { state, video });
      verifier = await mountVerifier(q('.verify-host'), { video, samples, sampleRate: ANALYSIS_SR, song, panel, state, cents: fix.mel, centsBass: fix.lh });
      root.classList.add('has-result'); // la explicación de arriba ya no hace falta
      q('.verify-host').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      console.error(e);
      q('.status').textContent = 'No se pudo analizar este archivo: ' + e.message;
    } finally {
      q('.analyze').disabled = false;
      q('.bar').hidden = true;
    }
  };

  state.cleanup.push(() => { video.pause(); if (video.src) URL.revokeObjectURL(video.src); });
}
