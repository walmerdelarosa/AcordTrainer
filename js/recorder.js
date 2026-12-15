// Grabar mi acordeón: guía botón por botón (31 pitos y 12 bajos, cerrando y abriendo),
// verifica cada nota, la recorta con su bucle de sostenido y la guarda en este navegador.
// Con "Sonido: Mis grabaciones" la app suena con estas tomas (lo que falte, con el acordeón afinado).
// El paquete exportado (ZIP con WAV + manifest.json) sirve para llevarlas a otro dispositivo o
// para entrenar el modelo de extracción (ml/, tools/pulir-muestras.py).

import { buttons, bassButtons, TUNING, bassNumber } from './instrument.js';
import { createKeyboard } from './keyboard.js';
import { audioCtx } from './audio.js';
import { sampler, loadedSamples, SOURCES } from './sampler.js';
import { processTake, midiName, pcName } from './sampleproc.js';
import { putSample, listSamples, clearSamples } from './samplestore.js';
import { wavEncode, zipStore } from './zip.js';
import { icon } from './icons.js';
import { ctrl } from './controller.js';

const ROW_ES = { afuera: 'Hilera de afuera', medio: 'Hilera del medio', adentro: 'Hilera de adentro' };
const DIR_ES = { push: 'cerrando', pull: 'abriendo' };
const TAKE_SEC = 3.2;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Lista ordenada de lo que hay que grabar (así se cambia poco el fuelle). */
export function recordingPlan() {
  const items = [];
  for (const dir of ['push', 'pull']) {
    for (const b of buttons(TUNING)) {
      items.push({ id: `${b.id}-${dir}`, kind: 'melodia', btnId: b.id, dir, midi: b[dir], group: `Pitos ${DIR_ES[dir]}`,
        label: `${ROW_ES[b.row]} · botón ${b.index}${b.aux ? ' (auxiliar)' : ''}`, expect: midiName(b[dir]) });
    }
  }
  for (const dir of ['push', 'pull']) {
    for (const b of bassButtons(TUNING)) {
      items.push({ id: `${b.id}-${dir}`, kind: b.kind, btnId: b.id, dir, pc: b[dir], group: `Bajos ${DIR_ES[dir]}`,
        label: `Bajos · botón ${bassNumber(b)} (${b.kind})`, expect: b.kind === 'bajo' ? `bajo ${pcName(b[dir])}` : `acorde ${pcName(b[dir])}` });
    }
  }
  return items;
}

export function mountRecorder(main, state) {
  const plan = recordingPlan();
  const recs = new Map();        // id → registro guardado
  let cur = 0, stream = null, capturing = null, lastTake = null;

  const root = document.createElement('section');
  root.className = 'rec-view';
  root.innerHTML = `
    <header class="page-head compact-head">
      <h1>Grabar mi acordeón</h1>
      <details class="pop"><summary class="chip">Cómo grabar bien</summary><ul class="small">
        <li>Lugar silencioso, sin ventilador ni televisor. Micrófono (o celular) a unos 30 cm del teclado, siempre en el mismo sitio.</li>
        <li>Presiona <b>Grabar</b> (o Enter), toca el botón y <b>sostenlo hasta que se llene la barra</b> (unos 3 s), con presión de fuelle pareja y moderada.</li>
        <li>Primero van todos los pitos cerrando, luego abriendo, y al final los bajos. Usa el botón de aire para recuperar fuelle entre notas.</li>
        <li>Si la app dice que la nota suena en otra octava, no es un error: guárdala igual. Ese dato sirve para corregir el mapa de botones.</li>
      </ul></details>
      <p class="rec-intro small">Graba cada botón de tu <b>Cinco Letras</b>, cerrando y abriendo: la app comprueba la nota, la recorta y prepara el sostenido. <span class="src-info muted"></span></p>
    </header>
    <div class="card rec-current">
      <p class="kicker rec-group"></p>
      <h2 class="rec-label"></h2>
      <p class="rec-expect"></p>
      <div class="row-ctrls">
        <button class="btn accent rec-go">${icon('mic')} Grabar</button>
        <button class="btn ghost rec-play" disabled>${icon('play')} Escuchar</button>
        <button class="btn ghost rec-hold" disabled title="Mantén presionado para oír el sostenido en bucle">Sostener</button>
        <button class="btn ghost rec-prev">←</button>
        <button class="btn ghost rec-next">→</button>
        <label class="check"><input type="checkbox" name="auto" checked> Pasar solo a la siguiente</label>
      </div>
      <div class="bar rec-bar"><div></div></div>
      <p class="rec-msg muted" aria-live="polite">Listo para grabar.</p>
      <div class="rec-actions" hidden><button class="btn sm rec-keep">Guardar de todos modos</button></div>
      <div class="kb-wrap rec-kb kb-dup-both"></div>
    </div>
    <div class="card">
      <div class="rec-prog-head">
        <h3>Progreso <span class="rec-count muted"></span></h3>
        <span class="row-ctrls">
          <details class="pop rec-report-pop" hidden><summary class="chip">Lo que tu acordeón dice del mapa</summary><div class="rec-report"></div></details>
          <details class="pop"><summary class="chip">Paquete</summary><div>
            <p class="small">Las grabaciones quedan en este navegador. Descarga el paquete para guardarlas fuera, pasarlas a otro dispositivo o entrenar el modelo de extracción.</p>
            <div class="row-ctrls">
              <button class="btn sm rec-export">${icon('file')} Descargar paquete (.zip)</button>
              <button class="btn ghost sm danger rec-clear">${icon('trash')} Borrar mis grabaciones</button>
            </div>
          </div></details>
        </span>
      </div>
      <div class="rec-grid"></div>
      <p class="legend small"><span class="dot ok"></span> guardada <span class="dot oct"></span> otra octava o aviso <span class="dot bad"></span> regrabar o nota distinta</p>
    </div>`;
  main.append(root);
  const q = (s) => root.querySelector(s);

  // ---- Estado del sonido ----
  const showSrc = () => {
    const local = loadedSamples().length;
    if (sampler.source !== 'mio') {
      q('.src-info').textContent = `La app está sonando con «${SOURCES[sampler.source]}». Para oír tus grabaciones en la botonera y la práctica, elige Sonido: ${SOURCES.mio} arriba. Aquí puedes grabar igual.`;
      return;
    }
    q('.src-info').textContent = local
      ? `Sonido de la app: ${local} grabaciones tuyas. Los botones que no grabaste suenan con el acordeón afinado.`
      : 'Todavía no hay grabaciones tuyas: la app suena con el acordeón afinado hasta que grabes.';
  };
  const offSrc = sampler.onChange(showSrc);
  showSrc();

  // ---- Teclado con el botón que toca ----
  const kb = createKeyboard(q('.rec-kb'), { tuning: TUNING, mode: 'both', showBass: true, onPress: () => {} });

  function select(i) {
    cur = (i + plan.length) % plan.length;
    const it = plan[cur], r = recs.get(it.id);
    q('.rec-group').textContent = `${it.group} · ${cur + 1} de ${plan.length}`;
    q('.rec-label').innerHTML = `${esc(it.label)} · <span class="${it.dir}-t">${DIR_ES[it.dir]}</span>`;
    q('.rec-expect').innerHTML = `Según el mapa de la app debe sonar <b>${esc(it.expect)}</b>.`;
    q('.rec-actions').hidden = true;
    const st = status(it.id);
    q('.rec-msg').textContent = st === 'local' ? describe(it, r) : 'Listo para grabar.';
    q('.rec-play').disabled = q('.rec-hold').disabled = st !== 'local';
    kb.mark([{ btnId: it.btnId, dir: it.dir, label: '●', active: true }]);
    ctrl.mark([{ btnId: it.btnId, dir: it.dir, label: '●', active: true }]); // botoneras de los costados
    root.querySelectorAll('.rec-grid button').forEach((b) => b.classList.toggle('cur', b.dataset.id === it.id));
  }

  function describe(it, r) {
    const m = r.measured || {};
    if (r.verdict === 'ok') return `Guardada. Suena ${m.name}${m.cents != null ? ` (${m.cents > 0 ? '+' : ''}${m.cents} cents)` : ''}.`;
    if (r.verdict === 'octava') return `Guardada. Suena ${m.name}: una octava ${m.octave > 0 ? 'arriba' : 'abajo'} de lo que dice el mapa (${it.expect}).`;
    return `Guardada aunque sonó ${m.name} y se esperaba ${it.expect}.`;
  }

  /** 'local' | null */
  const status = (id) => (recs.get(id) ? 'local' : null);

  function renderGrid() {
    const groups = [...new Set(plan.map((p) => p.group))];
    q('.rec-grid').innerHTML = groups.map((g) => `<div class="rec-row"><b class="small">${g}</b><div>${plan.map((p, i) => p.group !== g ? '' : (() => {
      const st = status(p.id), r = recs.get(p.id);
      const cls = !st ? '' : r.verdict === 'ok' && !r.warnings?.length ? 'ok' : r.verdict === 'distinta' ? 'bad' : 'oct';
      const short = p.kind === 'melodia' ? p.btnId.replace('afuera-', 'af').replace('medio-', 'me').replace('adentro-', 'ad') : `b${p.label.match(/botón (\d+)/)[1]}`;
      return `<button class="rec-cell ${cls}" data-i="${i}" data-id="${p.id}" title="${esc(p.label)} · ${DIR_ES[p.dir]}">${short}</button>`;
    })()).join('')}</div></div>`).join('');
    root.querySelectorAll('.rec-cell').forEach((b) => b.onclick = () => select(+b.dataset.i));
    const n = plan.filter((p) => status(p.id)).length;
    q('.rec-count').textContent = `${n} de ${plan.length}`;
    renderReport();
    root.querySelectorAll('.rec-grid button').forEach((b) => b.classList.toggle('cur', b.dataset.id === plan[cur].id));
  }

  function renderReport() {
    const oct = plan.filter((p) => recs.get(p.id)?.verdict === 'octava');
    const bad = plan.filter((p) => recs.get(p.id)?.verdict === 'distinta');
    const chords = plan.filter((p) => p.kind === 'acorde' && recs.get(p.id));
    q('.rec-report-pop').hidden = !oct.length && !bad.length && !chords.length;
    if (!oct.length && !bad.length && !chords.length) { q('.rec-report').innerHTML = ''; return; }
    const row = (p) => `<tr><td>${esc(p.label)} · ${DIR_ES[p.dir]}</td><td>${esc(p.expect)}</td><td><b>${esc(recs.get(p.id).measured?.name ?? '?')}</b></td></tr>`;
    q('.rec-report').innerHTML = `<h4>Lo que tu acordeón dice del mapa de la app</h4>
      <p class="small muted">Esto valida los pendientes del mapa (octava real de los botones y calidad de los acordes). Va dentro del paquete.</p>
      <table class="tbl small"><tr><th>Botón</th><th>Mapa</th><th>Medido</th></tr>${[...oct, ...bad, ...chords].map(row).join('')}</table>`;
  }

  // ---- Micrófono y captura ----
  async function ensureMic() {
    if (stream) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  }

  function capture(sec, onLevel) {
    const c = audioCtx();
    const srcNode = c.createMediaStreamSource(stream);
    const proc = c.createScriptProcessor(4096, 1, 1);
    const mute = c.createGain(); mute.gain.value = 0;
    const chunks = []; let n = 0;
    const total = Math.round(sec * c.sampleRate);
    return new Promise((res) => {
      proc.onaudioprocess = (e) => {
        const d = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(d)); n += d.length;
        let pk = 0; for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
        onLevel(n / total, pk);
        if (n >= total) done();
      };
      const done = () => {
        proc.onaudioprocess = null;
        try { srcNode.disconnect(); proc.disconnect(); mute.disconnect(); } catch { /* */ }
        const out = new Float32Array(n); let o = 0; for (const ch of chunks) { out.set(ch, o); o += ch.length; }
        capturing = null;
        res({ pcm: out, sr: c.sampleRate });
      };
      capturing = done;
      srcNode.connect(proc); proc.connect(mute).connect(c.destination);
    });
  }

  async function record() {
    if (capturing) { capturing(); return; }
    const it = plan[cur];
    try { await ensureMic(); } catch (e) {
      q('.rec-msg').textContent = 'No se pudo abrir el micrófono: ' + e.message + '. Revisa el permiso del navegador.'; return;
    }
    q('.rec-go').innerHTML = `${icon('stop')} Detener`;
    q('.rec-actions').hidden = true;
    q('.rec-msg').textContent = `Grabando… toca y sostén ${it.expect} ${DIR_ES[it.dir]}.`;
    const bar = q('.rec-bar div');
    const take = await capture(TAKE_SEC, (p, pk) => { bar.style.width = `${Math.min(100, p * 100)}%`; bar.style.background = pk > 0.98 ? 'var(--rojo)' : ''; });
    q('.rec-go').innerHTML = `${icon('mic')} Grabar`;
    bar.style.width = '0';
    const r = processTake(take.pcm, take.sr, it);
    lastTake = { it, r };
    if (!r.ok) { q('.rec-msg').textContent = r.error; return; }
    if (r.verdict === 'distinta') {
      q('.rec-msg').textContent = `Sonó ${r.measured.name} y se esperaba ${it.expect}. ¿Botón o fuelle equivocado? Graba otra vez o guárdala si estás seguro.`;
      q('.rec-actions').hidden = false;
      return;
    }
    await save(it, r);
  }

  async function save(it, r) {
    const rec = {
      id: it.id, kind: it.kind, btnId: it.btnId, dir: it.dir, midi: it.midi, pc: it.pc,
      sr: r.sample.sr, pcm: r.sample.pcm, loopStart: r.sample.loopStart, loopEnd: r.sample.loopEnd, loopScore: r.sample.loopScore,
      measured: r.measured, verdict: r.verdict, warnings: r.warnings, date: new Date().toISOString(),
    };
    await putSample(rec);
    recs.set(it.id, rec);
    renderGrid();
    q('.rec-msg').textContent = describe(it, rec) + (r.warnings.length ? ' ' + r.warnings.join(' ') : '');
    q('.rec-play').disabled = false; q('.rec-hold').disabled = false;
    sampler.load(audioCtx(), { force: true });
    if (q('[name=auto]').checked && !r.warnings.length) setTimeout(() => { if (plan[cur].id === it.id) select(cur + 1); }, 900);
  }

  // ---- Escuchar la muestra guardada ----
  let holdVoice = null;
  const voiceFor = (rec) => {
    const c = audioCtx();
    const buffer = c.createBuffer(1, rec.pcm.length, rec.sr);
    buffer.copyToChannel(rec.pcm, 0);
    return sampler.voice(c, c.destination, { s: { buffer, loopStart: rec.loopStart, loopEnd: rec.loopEnd }, rate: 1 }, { gain: 0.35 });
  };
  q('.rec-play').onclick = () => { const r = recs.get(plan[cur].id); if (r) voiceFor(r).release(audioCtx().currentTime + 1.2); };
  const hold = q('.rec-hold');
  hold.onpointerdown = () => { const r = recs.get(plan[cur].id); if (r) holdVoice = voiceFor(r); };
  hold.onpointerup = hold.onpointerleave = () => { holdVoice?.release(); holdVoice = null; };

  q('.rec-go').onclick = record;
  q('.rec-keep').onclick = () => { if (lastTake?.r.ok) { q('.rec-actions').hidden = true; save(lastTake.it, lastTake.r); } };
  q('.rec-prev').onclick = () => select(cur - 1);
  q('.rec-next').onclick = () => select(cur + 1);
  const onKey = (e) => {
    if (e.target.closest('input,select,textarea')) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); record(); }
    if (e.key === 'ArrowRight') select(cur + 1);
    if (e.key === 'ArrowLeft') select(cur - 1);
  };
  window.addEventListener('keydown', onKey, true);

  // ---- Exportar / borrar ----
  q('.rec-export').onclick = async () => {
    const list = plan.map((p) => recs.get(p.id)).filter(Boolean);
    if (!list.length) { alert('Todavía no hay grabaciones.'); return; }
    const files = [], samples = [];
    for (const r of list) {
      const file = `${r.id}.wav`;
      files.push({ name: file, data: wavEncode(r.pcm, r.sr) });
      samples.push({ id: r.id, kind: r.kind, btnId: r.btnId, dir: r.dir, ...(r.kind === 'melodia' ? { midi: r.midi } : { pc: r.pc }),
        file, loopStart: +r.loopStart.toFixed(5), loopEnd: +r.loopEnd.toFixed(5), measured: r.measured, verdict: r.verdict });
    }
    const manifest = { version: 1, tuning: 'cinco-letras', sampleRate: list[0].sr, created: new Date().toISOString(),
      note: 'Muestras de un acordeón diatónico real, una por botón y dirección del fuelle. loopStart/loopEnd en segundos.', samples };
    files.unshift({ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 1)) });
    const blob = new Blob([zipStore(files)], { type: 'application/zip' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'muestras-cinco-letras.zip'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  q('.rec-clear').onclick = async () => {
    if (!confirm('¿Borrar todas las grabaciones de este navegador? Si no descargaste el paquete, se pierden.')) return;
    await clearSamples(); recs.clear(); renderGrid(); select(cur);
    sampler.load(audioCtx(), { force: true });
  };

  listSamples().then((all) => {
    for (const r of all) recs.set(r.id, r);
    renderGrid();
    const firstMissing = plan.findIndex((p) => !status(p.id));
    select(firstMissing >= 0 ? firstMissing : 0);
  });
  renderGrid(); select(0);

  state.cleanup.push(() => {
    offSrc(); window.removeEventListener('keydown', onKey, true);
    capturing?.(); holdVoice?.release();
    stream?.getTracks().forEach((t) => t.stop());
  });
}

