// Panel de canción: partitura + tablatura, reproducción, edición de notas y exportación.
import * as T from './theory.js';
import { TUNING, positionsForMidi, ROWS } from './instrument.js';
import { renderScore } from './notation.js';
import { SongPlayer } from './player.js';
import { METERS, ticksPerMeasure, toTick } from './rhythm.js';
import { requantize, refinger, adaptSong, toMusicXML, toMIDI, toCSV, tabCode } from './song.js';
import { saveSong } from './library.js';
import { createKeyboard } from './keyboard.js';
import { playMidi } from './audio.js';
import { icon } from './icons.js';
import { ctrl } from './controller.js';
import { placeFloating, fitHeight } from './popover.js';

const pref = {
  get(k, d) { try { const v = localStorage.getItem('acordeon:play.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('acordeon:play.' + k, JSON.stringify(v)); } catch { /* */ } },
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'cancion';

function download(name, data, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function mountSongPanel(root, song, { state, video = null, onSaved } = {}) {
  const tuning = TUNING;
  const tpm = ticksPerMeasure(song.meter);
  root.innerHTML = `
  <section class="song-panel">
    <div class="song-head">
      <input class="song-title" value="${esc(song.title)}" aria-label="Título de la canción">
      <div class="song-actions">
        <button class="btn accent sm practice">${icon('mic')} Practicar</button>
        <button class="btn ghost sm save">${icon('save')} Guardar</button>
        <details class="pop" data-prefer="below"><summary class="btn ghost sm">Descargar</summary><div class="dl-list">
          <button class="btn ghost sm xml">MusicXML <span class="muted small">MuseScore, Finale, Sibelius, Dorico, Guitar Pro</span></button>
          <button class="btn ghost sm mid">MIDI <span class="muted small">cualquier programa o secuenciador</span></button>
          <button class="btn ghost sm csv">CSV <span class="muted small">hoja de cálculo; sirve para entrenar</span></button>
        </div></details>
        <span class="save-msg muted small"></span>
      </div>
    </div>
    <p class="adapt-info small" hidden></p>
    <div class="transport">
      <button class="btn play">${icon('play')} Escuchar</button>
      <label>Velocidad <select name="speed"><option value="0.5">50 %</option><option value="0.75">75 %</option><option value="0.9">90 %</option><option value="1" selected>100 %</option></select></label>
      <label class="check"><input type="checkbox" name="loop"> Repetir</label>
      <details class="pop"><summary class="chip tempo-chip"></summary><div>
        <h4>Tempo y compás</h4>
        <label>Compás <select name="meter">${Object.entries(METERS).map(([k, v]) => `<option value="${k}" ${k === song.meter ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
        <label class="tempo">Tempo <input type="number" name="bpm" min="30" max="260" step="1" value="${Math.round(song.bpm)}"> <span class="muted">pulsos/min</span></label>
        <p class="small muted">Si el tempo quedó al doble o a la mitad:</p>
        <span class="seg tiny">
          <button class="btn ghost xs" data-k="0.5">÷2</button><button class="btn ghost xs" data-k="0.6667">÷1,5</button><button class="btn ghost xs" data-k="1.5">×1,5</button><button class="btn ghost xs" data-k="2">×2</button>
        </span>
      </div></details>
      <details class="pop"><summary class="chip">Opciones</summary><div>
        <h4>Qué suena</h4>
        <label class="check"><input type="checkbox" name="melody" ${pref.get('melody', true) ? 'checked' : ''}> Melodía</label>
        <label class="check"><input type="checkbox" name="bass" ${pref.get('bass', false) ? 'checked' : ''}> Bajos</label>
        <label class="check"><input type="checkbox" name="metro" ${pref.get('metro', false) ? 'checked' : ''}> Compás (guacharaca)</label>
        <h4>Tramo</h4>
        <label>Compases <input type="number" name="from" min="1" value="1"> a <input type="number" name="to" min="1" value="${song.measures}"></label>
        <h4>Vista</h4>
        <label class="check"><input type="checkbox" name="followkb" ${pref.get('followkb', innerWidth < 1180) ? 'checked' : ''}> Botonera debajo de la partitura <span class="muted small">(con pantalla ancha ya la ves en los costados)</span></label>
      </div></details>
      <details class="pop"><summary class="icon-q" title="Cómo leer la tablatura" aria-label="Cómo leer la tablatura">?</summary><div class="score-legend small">Tablatura: <b>af / me / ad</b> = hilera de afuera, del medio y de adentro; el número es el botón (1 = arriba).<br>Fuelle: <span class="push-t">C cerrando</span> · <span class="pull-t">A abriendo</span>.<br>Bajos: <b>Sib</b> = bajo, <b>sib</b> = acorde; el número pequeño es el botón de bajo.<br>Toca una nota para editarla. Con el editor abierto: ← → otra nota, ↑ ↓ semitono, Supr borra, Esc cierra.</div></details>
    </div>
    <div class="score-scroll"><div class="score-box"></div></div>
    <div class="editor pop-panel" role="dialog" aria-label="Editar nota" hidden></div>
    <div class="follow-kb"></div>
  </section>`;
  const q = (s) => root.querySelector(s);
  ['melody', 'bass', 'metro'].forEach((k) => { q(`[name=${k}]`).onchange = (e) => pref.set(k, e.target.checked); });
  // Botonera debajo de la partitura: opcional (en pantallas anchas está en los costados)
  const showFollow = () => root.classList.toggle('follow-on', q('[name=followkb]').checked);
  q('[name=followkb]').onchange = (e) => { pref.set('followkb', e.target.checked); showFollow(); };
  showFollow();
  const chip = () => { q('.tempo-chip').textContent = `${METERS[song.meter].label} · ${Math.round(song.bpm)} pulsos/min`; };
  chip();
  let score, selected = -1;
  const bassOnly = song.notes.length === 0;
  const followKb = createKeyboard(q('.follow-kb'), { tuning, mode: 'both', showBass: bassOnly, orientation: 'horizontal' });

  const player = new SongPlayer(song, {
    onTick: (tick) => { score.setCursor(tick); follow(tick); },
    onEnd: () => { q('.play').innerHTML = `${icon('play')} Escuchar`; score.setCursor(null); },
  });

  const followList = () => (song.notes.length ? song.notes : song.bass);
  function noteAt(tick) {
    const list = followList();
    let idx = -1;
    for (let i = 0; i < list.length; i++) { if (list[i].tick <= tick + 0.01) idx = i; else break; }
    return idx;
  }
  let lastFollow = -2;
  function follow(tick) {
    const i = noteAt(tick);
    if (i === lastFollow) return;
    lastFollow = i;
    const list = followList();
    const cur = list[i], next = list[i + 1];
    const marks = [];
    if (next?.pos) marks.push({ btnId: next.pos.btn.id, dir: next.pos.dir, label: '›' });
    if (cur?.pos && tick < cur.tick + cur.dur + 0.5) marks.push({ btnId: cur.pos.btn.id, dir: cur.pos.dir, label: '●', active: true });
    followKb.mark(marks);
    ctrl.mark(marks); // botoneras de los costados: la nota que suena y la que sigue
  }

  function draw() {
    score = renderScore(q('.score-box'), song, { onSelect: select });
    if (selected >= 0) score.select(selected);
    q('[name=to]').max = song.measures; q('[name=from]').max = song.measures;
  }
  draw();
  // Sin video arriba, la partitura llega hasta el borde de la ventana (sin desplazar la página)
  const unfit = !video && innerWidth >= 900 ? fitHeight(q('.score-scroll'), { min: 220 }) : null;
  let lastW = q('.score-box').clientWidth;
  const ro = new ResizeObserver(() => { const w = q('.score-box').clientWidth; if (Math.abs(w - lastW) > 40) { lastW = w; draw(); } });
  ro.observe(q('.score-box'));

  // ----- Edición -----
  let anchor = null;
  function placeEditor() {
    const ed = q('.editor');
    if (ed.hidden) return;
    let r = anchor;
    const el = q(`.score-box .tabnote[data-i="${selected}"]`) || q(`.score-box [data-i="${selected}"]`);
    if (!r && el) {
      const b = el.getBoundingClientRect();
      if (b.bottom > 0 && b.top < innerHeight && b.width) r = b;
    }
    // sin un punto visible: abajo y al centro
    if (!r) r = { left: innerWidth / 2 - 200, right: innerWidth / 2 + 200, top: innerHeight - 12, bottom: innerHeight - 12 };
    placeFloating(ed, r, { prefer: 'below' });
  }
  function closeEditor() { selected = -1; q('.editor').hidden = true; score.select(-1); }
  function select(i, at = null) {
    selected = i;
    anchor = at;
    score.select(i);
    const n = song.notes[i];
    if (!n) { q('.editor').hidden = true; return; }
    playMidi(n.midi, 0.4);
    if (video) video.currentTime = n.t0;
    const sp = T.spellPc(T.midiToPc(n.midi), tuning.pref);
    const alts = positionsForMidi(tuning, n.midi);
    const ed = q('.editor');
    ed.hidden = false;
    ed.innerHTML = `<button class="btn ghost xs pop-close" data-a="close" aria-label="Cerrar (Esc)">✕</button>
      <b>Nota ${i + 1}:</b>${n.pred ? ` <span class="pred-t" title="No se oyó con claridad: se predijo ${n.pred === 'repeticion' ? 'copiando otra repetición de la frase' : 'volviendo a escuchar el hueco'}">predicha</span>` : ''} ${T.nameEs(sp)}${T.midiOctave(n.midi)} · compás ${Math.floor(n.tick / tpm) + 1}
      · ${n.pos ? `${ROWS.find((r) => r.id === n.pos.btn.row).label.toLowerCase()}, botón ${n.pos.btn.index}, <span class="${n.pos.dir}-t">${n.pos.dir === 'push' ? 'cerrando' : 'abriendo'}</span>` : 'sin botón'}
      <div class="row-ctrls">
        <button class="btn ghost sm" data-a="alt" ${alts.length < 2 ? 'disabled' : ''}>Otra posición (${alts.length})</button>
        <button class="btn ghost sm" data-a="down">− semitono</button><button class="btn ghost sm" data-a="up">+ semitono</button>
        <button class="btn ghost sm" data-a="shorter">− corta</button><button class="btn ghost sm" data-a="longer">+ larga</button>
        ${n.pred ? '<button class="btn ghost sm" data-a="ok" title="La escuchaste y está bien: deja de marcarse como predicha">Confirmar</button>' : ''}
        <button class="btn ghost sm danger" data-a="del">Borrar</button>
        <button class="btn ghost sm" data-a="refinger" title="Recalcula botones y fuelle de toda la canción">Re-digitar todo</button>
      </div>`;
    ed.querySelectorAll('[data-a]').forEach((b) => b.onclick = () => edit(b.dataset.a));
    placeEditor();
  }
  // Atajos con el editor abierto
  const onKey = (e) => {
    if (q('.editor').hidden || selected < 0 || e.target.closest?.('input, select, textarea')) return;
    const k = { ArrowLeft: 'prev', ArrowRight: 'next', ArrowUp: 'up', ArrowDown: 'down', Delete: 'del', Backspace: 'del', Escape: 'close' }[e.key];
    if (!k) return;
    e.preventDefault(); e.stopPropagation();
    if (k === 'prev' || k === 'next') { const j = selected + (k === 'next' ? 1 : -1); if (song.notes[j]) select(j); return; }
    edit(k);
  };
  addEventListener('keydown', onKey, true);
  // Tocar fuera del editor (y fuera de las notas y del espectrograma) lo cierra
  const onDown = (e) => {
    const ed = q('.editor');
    if (ed.hidden || ed.contains(e.target) || e.target.closest?.('[data-i], .vf-roll')) return;
    closeEditor();
  };
  addEventListener('pointerdown', onDown, true);
  const onScroll = (e) => { if (!e.target.closest?.('.editor')) { anchor = null; placeEditor(); } };
  addEventListener('scroll', onScroll, true);
  addEventListener('resize', placeEditor);
  function edit(a) {
    const n = song.notes[selected];
    if (!n) return;
    const setPos = (p) => { n.pos = p; n.btnId = p?.btn.id ?? null; n.dir = p?.dir ?? null; };
    if (a === 'alt') {
      const alts = positionsForMidi(tuning, n.midi);
      const k = alts.findIndex((p) => p.btn.id === n.btnId && p.dir === n.dir);
      setPos(alts[(k + 1) % alts.length]);
    } else if (a === 'up' || a === 'down') {
      const d = a === 'up' ? 1 : -1;
      n.midi += d;
      if (n.src != null) n.src += d; // la corrección vale también para lo que se oye
      delete n.pred; delete n.octava;
      const alts = positionsForMidi(tuning, n.midi);
      setPos(alts.find((p) => p.dir === n.dir) || alts[0] || null);
    } else if (a === 'ok') delete n.pred;
    else if (a === 'shorter') n.dur = Math.max(1, n.dur - 1);
    else if (a === 'longer') {
      const next = song.notes[selected + 1];
      if (!next || n.tick + n.dur < next.tick) n.dur += 1;
    } else if (a === 'del') { song.notes.splice(selected, 1); selected = Math.min(selected, song.notes.length - 1); }
    else if (a === 'refinger') refinger(song);
    else if (a === 'close') { closeEditor(); return; }
    dirty();
    draw();
    if (selected >= 0 && song.notes[selected]) select(selected, anchor); else closeEditor();
  }
  function dirty() { q('.save-msg').textContent = 'Cambios sin guardar'; }

  // ----- Adaptación al Cinco Letras -----
  const semis = (k) => `${k > 0 ? '+' : '−'}${Math.abs(k)} semitono${Math.abs(k) === 1 ? '' : 's'}`;
  function showAdapt() {
    const box = q('.adapt-info'), a = song.adapt;
    if (!a || song.demo) { box.hidden = true; return; }
    const parts = [];
    if (a.original) parts.push(a.suggested ? `Tal como suena en la grabación. Para tocarla en el Cinco Letras conviene transportarla ${semis(a.suggested)}.` : 'Tal como suena en la grabación.');
    else if (a.shift) parts.push(`Transportada ${semis(a.shift)} para que se pueda tocar en el Cinco Letras.`);
    else parts.push('En el tono de la grabación: se puede tocar en el Cinco Letras.');
    if (a.octaves) parts.push(`${a.octaves} nota${a.octaves === 1 ? '' : 's'} cambiada${a.octaves === 1 ? '' : 's'} de octava.`);
    if (a.missing) parts.push(`${a.missing} nota${a.missing === 1 ? '' : 's'} sin botón (en rojo).`);
    if (a.bassMissing) parts.push(`${a.bassMissing} bajo${a.bassMissing === 1 ? '' : 's'} sin botón.`);
    const btn = a.original ? (a.suggested ? 'Adaptar al Cinco Letras' : '') : (a.shift || a.octaves ? 'Ver como suena en la grabación' : '');
    box.innerHTML = `${esc(parts.join(' '))}${btn ? ` <button class="btn ghost xs adapt-toggle">${btn}</button>` : ''}`;
    box.hidden = false;
    const tg = box.querySelector('.adapt-toggle');
    if (tg) tg.onclick = () => { player.stop(); adaptSong(song, { original: !a.original }); dirty(); draw(); showAdapt(); };
  }
  showAdapt();

  // ----- Tempo y compás -----
  const retime = () => {
    requantize(song);
    q('[name=to]').value = song.measures;
    dirty(); draw();
  };
  q('[name=bpm]').onchange = (e) => {
    const nb = +e.target.value;
    if (!(nb >= 30 && nb <= 260)) return;
    song.bpm = nb; retime(); chip();
  };
  root.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => {
    song.bpm = Math.round(song.bpm * +b.dataset.k * 10) / 10;
    q('[name=bpm]').value = Math.round(song.bpm); retime(); chip();
  });
  q('[name=meter]').onchange = (e) => { song.meter = e.target.value; retime(); chip(); };
  q('.song-title').onchange = (e) => { song.title = e.target.value.trim() || song.title; dirty(); };

  // ----- Reproducción -----
  const range = () => {
    const tpmNow = ticksPerMeasure(song.meter);
    const f = Math.max(1, Math.min(song.measures, +q('[name=from]').value || 1));
    const t = Math.max(f, Math.min(song.measures, +q('[name=to]').value || song.measures));
    return [(f - 1) * tpmNow, t * tpmNow];
  };
  q('.play').onclick = () => {
    if (player.playing) { player.stop(); q('.play').innerHTML = `${icon('play')} Escuchar`; return; }
    if (video && !video.paused) video.pause();
    const [from, to] = range();
    player.play({ from, to, loop: q('[name=loop]').checked, speed: +q('[name=speed]').value,
      metronome: q('[name=metro]').checked, bass: q('[name=bass]').checked, melody: q('[name=melody]').checked });
    q('.play').innerHTML = `${icon('stop')} Detener`;
  };
  if (video) {
    q('[name=speed]').onchange = (e) => { video.playbackRate = +e.target.value; };
    let raf = 0;
    const tick = () => {
      if (!video.paused && !player.playing) {
        const tk = toTick(video.currentTime, song);
        const [from, to] = range();
        if (q('[name=loop]').checked && tk >= to) video.currentTime = video.currentTime - ((to - from) * 60) / (song.bpm * METERS[song.meter].ticksPerBeat);
        score.setCursor(tk); follow(tk);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    state.cleanup.push(() => cancelAnimationFrame(raf));
  }

  // ----- Acciones -----
  q('.practice').onclick = () => { player.stop(); state.song = song; state.exercise = null; state.warmup = null; location.hash = '#/practicar'; };
  q('.save').onclick = () => {
    const id = saveSong(song);
    if (id) { song.id = id; song.demo = false; q('.save-msg').textContent = '¡Guardada! Está en Mis canciones.'; onSaved && onSaved(id); }
    else q('.save-msg').textContent = 'No se pudo guardar (almacenamiento lleno o bloqueado).';
  };
  const base = () => slug(song.title);
  q('.xml').onclick = () => download(base() + '.musicxml', toMusicXML(song), 'application/vnd.recordare.musicxml+xml');
  q('.mid').onclick = () => download(base() + '.mid', toMIDI(song), 'audio/midi');
  q('.csv').onclick = () => download(base() + '.csv', '﻿' + toCSV(song), 'text/csv;charset=utf-8');

  state.cleanup.push(() => {
    player.stop(); ro.disconnect(); unfit?.();
    removeEventListener('keydown', onKey, true); removeEventListener('pointerdown', onDown, true);
    removeEventListener('scroll', onScroll, true); removeEventListener('resize', placeEditor);
  });
  return { player, redraw: draw, song, select, selected: () => selected };
}

export { tabCode };
