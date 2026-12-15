// Aprender de un video o audio: melodía + mano izquierda → canción con tempo,
// partitura y tablatura sincronizadas con el video, lista para practicar o exportar.
import * as T from './theory.js';
import { buttons } from './instrument.js';
import { analyzeBuffer } from './pitch/tracker.js';
import { analyzeBass } from './pitch/bass.js';
import { neuralConfig, analyzeNeural, tuneNeural } from './pitch/neural.js';
import { songFromAnalysis } from './song.js';
import { mountVerifier } from './verify.js';
import { foldToInstrument, cleanNotes, refineMelody } from './pitch/refine.js';
import { estimateTuning, shouldCorrect, speedFor, resampleSpeed, MIN_CONF, MIN_CORRECT } from './pitch/tuning.js';
import { mountSongPanel } from './songview.js';
import { icon } from './icons.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ANALYSIS_SR = 22050;

/** Lleva los tiempos del audio corregido al reloj del video. */
const toVideo = (list, speed) => (speed === 1 ? list : list.map((n) => ({ ...n, start: n.start * speed, end: n.end * speed })));
const fmtCents = (c) => `${c > 0 ? '+' : c < 0 ? '−' : ''}${Math.abs(Math.round(c))} cents`;

export { foldToInstrument, cleanNotes } from './pitch/refine.js';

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
        <label>Detector <select name="algo"><option value="salience">Con conjunto (caja, guacharaca, voz)</option><option value="yin">Acordeón solo</option></select></label>
        <button class="btn accent analyze" disabled>Analizar</button>
      </div>
      <div class="row-ctrls refine-ctrls">
        <label class="chk" title="Quita notas que suenan a voz u otro instrumento: vibrato, registro agudo, tono inestable, fuera de la escala"><input type="checkbox" name="filtrar" checked> Quitar lo que no suena a acordeón</label>
        <label class="chk" title="Donde falta acordeón (tapado por la voz), vuelve a escuchar con más sensibilidad y copia la misma parte de otra repetición de la canción"><input type="checkbox" name="rellenar" checked> Rellenar huecos (predicción)</label>
        <label>Limpieza <select name="fuerza"><option value="suave">Suave</option><option value="normal" selected>Normal</option><option value="fuerte">Fuerte</option></select></label>
        <label class="sens" hidden title="Cuántas notas se atreve a marcar la red. Alta: más notas (también más equivocadas); Baja: menos, pero más seguras.">Sensibilidad <select name="sens"><option value="baja">Baja</option><option value="normal" selected>Normal</option><option value="alta">Alta</option></select></label>
        <label title="Muchas grabaciones viejas no están en La 440 porque la cinta corría más rápido o más lento. La app mide cuánto se corrió y lo compensa antes de buscar las notas.">Afinación <select name="afin"><option value="auto" selected>Corregir la de la grabación</option><option value="no">Dejarla como está</option></select></label>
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

  // Si hay un modelo entrenado publicado, se ofrece y queda elegido por defecto
  neuralConfig().then((cfg) => {
    if (!cfg || !root.isConnected) return;
    const v = cfg.entrenamiento?.validacion;
    const opt = new Option('Red neuronal (modelo entrenado)', 'neural', true, true);
    opt.title = v ? `Validación: F1 notas ${(+v.notas).toFixed(2)}, bajos ${(+v.bajos).toFixed(2)}` : '';
    q('[name=algo]').prepend(opt);
    q('[name=algo]').value = 'neural';
    // La sensibilidad solo aplica a la red, y solo si el modelo trae los tres juegos de umbrales
    const sens = q('.sens'), show = () => { sens.hidden = !cfg.umbrales_perfiles || q('[name=algo]').value !== 'neural'; };
    q('[name=algo]').addEventListener('change', show);
    show();
  });

  q('input[type=file]').onchange = (e) => {
    file = e.target.files[0];
    if (!file) return;
    if (video.src) URL.revokeObjectURL(video.src);
    video.src = URL.createObjectURL(file);
    video.hidden = false;
    q('.analyze').disabled = false;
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
      setP(0.05, 'Midiendo la afinación de la grabación…');
      await new Promise((r) => setTimeout(r, 0));
      const algo = q('[name=algo]').value, auto = q('[name=afin]').value === 'auto';
      const tun = estimateTuning(samples, ANALYSIS_SR);
      // Corrección de cada mano (cents; 0 = sin corregir). Con los detectores clásicos, la del espectro.
      let fix = { mel: 0, lh: 0 }, afinTxt;
      if (algo === 'neural' && auto && shouldCorrect(tun)) {
        // Los cents los mide el espectro; la red decide en cada mano si corregir le ayuda
        // (trémolos asimétricos, caja de los bajos afinada distinto).
        setP(0.06, 'Comprobando la afinación con la red…');
        fix = await tuneNeural(samples, ANALYSIS_SR, tun.cents, { onProgress: (p) => setP(0.06 + p * 0.02) });
        const c = fmtCents(tun.cents);
        afinTxt = fix.mel && fix.lh ? ` Afinación detectada: ${c}, corregida.`
          : fix.mel ? ` Afinación detectada: ${c}; corregida en la melodía (los bajos se oyen mejor sin corregir).`
          : fix.lh ? ` Afinación detectada: ${c}; corregida en los bajos (la melodía se oye mejor sin corregir).`
          : ` Afinación detectada: ${c}; sin corregir (la red la reconoce mejor así).`;
      } else {
        const corr = auto && shouldCorrect(tun); // detectores clásicos, o diferencia muy pequeña
        if (corr) fix = { mel: tun.cents, lh: tun.cents };
        afinTxt = tun.conf < MIN_CONF ? ' Afinación: no se pudo medir.'
          : Math.abs(tun.cents) < MIN_CORRECT ? ` Afinación detectada: ${fmtCents(tun.cents)} (prácticamente La 440).`
          : ` Afinación detectada: ${fmtCents(tun.cents)}${corr ? ', corregida' : ', sin corregir'}.`;
      }
      const speed = speedFor(fix.mel), speedLh = speedFor(fix.lh);
      const audio = fix.mel ? resampleSpeed(samples, speed) : samples;

      let raw, bass, frames = [];
      if (algo === 'neural') {
        setP(0.08, 'Cargando el modelo y escuchando melodía y bajos… (la primera vez descarga unos 15 MB)');
        const two = Math.abs(fix.mel - fix.lh) >= MIN_CORRECT; // cada mano con su afinación: dos pasadas
        ({ notes: raw, bass } = await analyzeNeural(audio, ANALYSIS_SR, { perfil: q('[name=sens]').value, onProgress: (p) => setP(0.08 + p * (two ? 0.44 : 0.87)) }));
        if (two) {
          setP(0.52, 'Escuchando los bajos con su propia afinación…');
          ({ bass } = await analyzeNeural(fix.lh ? resampleSpeed(samples, speedLh) : samples, ANALYSIS_SR, { perfil: q('[name=sens]').value, onProgress: (p) => setP(0.52 + p * 0.43) }));
        }
      } else {
        setP(0.08, 'Buscando la melodía…');
        const r = await analyzeBuffer(audio, ANALYSIS_SR, {
          frameSize: 2048, hop: 256, algorithm: algo, detector: { minRms: 0.02 },
          onProgress: (p) => setP(0.08 + p * 0.6),
        });
        raw = r.notes;
        frames = r.frames;
        setP(0.7, 'Escuchando los bajos…');
        bass = await analyzeBass(audio, ANALYSIS_SR, { melodyFrames: r.frames, onProgress: (p) => setP(0.7 + p * 0.25) });
      }
      setP(0.97, 'Calculando tempo y tablatura…');
      let melody = cleanNotes(raw); // alturas tal como se oyen: songFromAnalysis las adapta al Cinco Letras
      let resumen = '', removed = [];
      const filtrar = q('[name=filtrar]').checked, rellenar = q('[name=rellenar]').checked;
      if (frames.length && (filtrar || rellenar)) {
        setP(0.98, 'Limpiando y rellenando la melodía…');
        const ref = await refineMelody(melody, { tuning: t, frames, samples: audio, sampleRate: ANALYSIS_SR, filter: filtrar, fill: rellenar, strength: q('[name=fuerza]').value });
        melody = ref.notes;
        removed = ref.removed;
        const pred = ref.stats.reescucha + ref.stats.repeticion;
        resumen = ` Se quitaron ${ref.stats.removed} notas que no sonaban a acordeón` + (pred ? ` y se predijeron ${pred} (en otro color: compruébalas a oído).` : '.');
      }
      melody = toVideo(melody, speed);
      removed = toVideo(removed, speed);
      bass = toVideo(bass, algo === 'neural' ? speedLh : speed);
      const song = songFromAnalysis({ title: q('[name=title]').value.trim() || file.name, melody, bass, meter: q('[name=meter]').value, duration: decoded.duration });
      song.source = { file: file.name, cents: fix.mel, centsBass: fix.lh };
      state.song = song;
      setP(1, `Listo: ${song.notes.length} notas y ${song.bass.length} golpes de bajo, a unos ${Math.round(song.bpm)} pulsos por minuto. Revisa a oído: es una propuesta, se puede corregir nota por nota.${resumen}${afinTxt}`);
      verifier?.destroy();
      const panel = mountSongPanel(q('.panel-host'), song, { state, video });
      verifier = await mountVerifier(q('.verify-host'), { video, samples, sampleRate: ANALYSIS_SR, song, removed, panel, state, cents: fix.mel, centsBass: fix.lh });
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
