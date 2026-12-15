// Práctica: ejercicios, calentamientos o canciones, con el teclado (PC o pantalla)
// o con el micrófono (acordeón real). Se repite sin parar: al terminar una vuelta empieza la
// siguiente, y las metas dicen cuándo ya está bien para parar.
// Modo paso a paso (espera la nota) o con ritmo (guacharaca, mide si llegas a tiempo).
import * as T from './theory.js';
import { ROWS, bassNumber } from './instrument.js';
import { createSurface } from './surface.js';
import { createDetector, NoteTracker } from './pitch/tracker.js';
import { freqToMidiFloat } from './pitch/yin.js';
import { playMidi } from './audio.js';
import { renderScore } from './notation.js';
import { fitHeight } from './popover.js';
import { SongPlayer } from './player.js';
import { METERS, ticksPerMeasure } from './rhythm.js';
import { listSongs, getSong } from './library.js';
import { icon } from './icons.js';
import { ctrl, prefs } from './controller.js';
import { WARMUPS, FINGERS, warmupExercise, bookNumber } from './warmups.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PRAISE = ['¡Eso es!', '¡Bien tocao!', '¡Ajá!', '¡Qué nota!', '¡Así mismo!'];
const AGAIN = ['Otra vez', 'Casi, vuelve', 'Esa no es, tranquilo'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const DIR_ES = { push: 'cerrando', pull: 'abriendo' };
const store = {
  get(k, d) { try { const v = localStorage.getItem('acordeon:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('acordeon:' + k, JSON.stringify(v)); } catch { /* */ } },
};

/** Metas: rondas seguidas sin error o racha de notas correctas. */
const GOALS = [
  { id: 'r3', label: '3 vueltas seguidas sin error', rounds: 3 },
  { id: 'r5', label: '5 vueltas seguidas sin error', rounds: 5 },
  { id: 'r10', label: '10 vueltas seguidas sin error', rounds: 10 },
  { id: 's25', label: 'Racha de 25 notas', streak: 25 },
  { id: 's50', label: 'Racha de 50 notas', streak: 50 },
  { id: 's100', label: 'Racha de 100 notas', streak: 100 },
  { id: 'none', label: 'Sin meta' },
];

export function mountPractice(main, state, F) {
  const t = state.tuning;
  const song = !state.warmup && state.song ? state.song : null;
  let ex = null;
  if (!song) {
    ex = state.warmup ? warmupExercise(t, state.warmup, state.warmupReps || 1)
      : (state.exercise || F.scaleExercise(t, F.rowTonic(t, 'afuera'), 'mayor', { onlyRow: 'afuera' }));
  }
  const saved = listSongs();
  const sourceKey = song ? `song:${song.id}` : ex.warmup ? `wu:${ex.id}:${state.warmupReps || 1}` : `ex:${ex.title}`;
  const wuMeta = ex?.warmup ? WARMUPS.find((w) => w.id === ex.id) : null;

  const root = document.createElement('section');
  root.className = 'practice';
  root.innerHTML = `
    <div class="pr-main">
    <header class="page-head"><h1>A practicar</h1>
      <div class="row-ctrls">
        <label>Qué tocar <select name="source">
          <optgroup label="Calentamiento y destreza">
            ${WARMUPS.map((w) => `<option value="wu:${w.id}" ${ex?.id === w.id ? 'selected' : ''}>Ej. ${w.reps ? '3 y 9' : w.n}: ${esc(w.title)}</option>`).join('')}
          </optgroup>
          <optgroup label="Escalas y canciones">
            <option value="ex" ${ex && !ex.warmup ? 'selected' : ''}>Ejercicio: ${esc(ex && !ex.warmup ? ex.title : state.exercise?.title || 'escala de la hilera de afuera')}</option>
            <option value="demo-${t.id}" ${song?.id === 'demo-' + t.id ? 'selected' : ''}>Bajos: marcación de paseo (ejemplo)</option>
            ${song && !song.id.startsWith('demo') && !saved.some((s) => s.id === song.id) ? `<option value="current" selected>Canción: ${esc(song.title)} (sin guardar)</option>` : ''}
            ${saved.map((s) => `<option value="${s.id}" ${song?.id === s.id ? 'selected' : ''}>Canción: ${esc(s.title)}</option>`).join('')}
          </optgroup>
        </select></label>
        ${wuMeta?.reps ? `<label>Repeticiones por nota <select name="reps">${[1, 2, 3, 4].map((r) => `<option value="${r}" ${r === (state.warmupReps || 1) ? 'selected' : ''}>${r === 1 ? '1 (ejercicio 3)' : `${r} (ejercicio 9)`}</option>`).join('')}</select></label>` : ''}
      </div>
    </header>
    <div class="card practice-card">
      <div class="row-ctrls">
        <div class="seg" role="group" aria-label="Entrada">
          <button class="btn ghost sm" data-in="keys">${icon('keys')} Teclado o pantalla</button>
          <button class="btn ghost sm" data-in="mic">${icon('mic')} Acordeón real (micrófono)</button>
        </div>
        ${song ? `<div class="seg" role="group" aria-label="Modo">
          <button class="btn ghost sm" data-mode="step">Paso a paso</button>
          <button class="btn ghost sm" data-mode="rhythm">Con ritmo</button></div>
          <label class="rhythm-only check"><input type="checkbox" name="metro" checked> Guacharaca</label>
          <label class="rhythm-only">Velocidad <select name="speed"><option value="0.5">50 %</option><option value="0.75" selected>75 %</option><option value="0.9">90 %</option><option value="1">100 %</option></select></label>
          <label>Compases <input type="number" name="from" min="1" value="1"> a <input type="number" name="to" min="1" value="${song.measures}"></label>` : ''}
        <button class="btn accent start">${icon('play')} Empezar</button>
      </div>
      <div class="target-row">
        <div class="target"><span class="muted">Toca</span><div class="big-note">—</div><div class="where muted"></div><div class="need-bellows" hidden></div></div>
        <div class="feedback" aria-live="polite"></div>
        <div class="heard mic-only"><span class="muted">Escucho</span><div class="mid-note">—</div>
          <div class="tuner"><div class="needle"></div><span>−50</span><span>0</span><span>+50</span></div></div>
        <div class="stats">
          <div><span class="muted">Racha</span><b class="st-streak">0</b></div>
          <div><span class="muted">Vueltas</span><b class="st-rounds">0</b></div>
          <div><span class="muted">Aciertos</span><b class="tally">0 / 0</b></div>
        </div>
      </div>
      <div class="goal">
        <label>Meta <select name="goal">${GOALS.map((g) => `<option value="${g.id}">${g.label}</option>`).join('')}</select></label>
        <div class="goal-bar" aria-hidden="true"><i></i></div><span class="goal-txt muted small"></span>
        <details class="settings pop"><summary class="chip">Ajustes de la práctica</summary>
        <div class="settings-grid">
          <label>Fuelle <select name="bellows"><option value="hold">Mantener = abrir</option><option value="toggle">Cada toque cambia</option></select></label>
          <label>Gracia al mover el fuelle <input type="range" name="grace" min="0" max="400" step="25"> <output class="grace-v"></output></label>
          <label class="check"><input type="checkbox" name="autoview"> La botonera muestra la dirección de la próxima nota</label>
          <label>Vista de la botonera <select name="orient"><option value="vertical">Como el acordeón</option><option value="horizontal">Como teclado de PC</option></select></label>
          <label>Teclado del PC <select name="rot"><option value="normal">Derecho, como siempre</option><option value="right">Girado 90° a la derecha (Q arriba)</option><option value="left">Girado 90° a la izquierda (P arriba)</option><option value="custom">Personalizado</option></select></label>
          <p class="muted small">La gracia es el tiempo que espera la app después de mover el fuelle antes de tomar la nota del botón que sigue presionado. Si sueltas el botón dentro de ese tiempo, no suena ni cuenta como error (en el acordeón real tampoco sonaría).</p>
          <label class="mic-only">Sensibilidad <input type="range" name="rms" min="0.002" max="0.05" step="0.001" value="0.01"></label>
          <label class="check mic-only"><input type="checkbox" name="octave" checked> Aceptar la nota en cualquier octava</label>
        </div>
      </details>
      </div>

      ${song ? '<div class="score-scroll practice-score"><div class="score-box"></div></div>' : '<ol class="chips ex-chips"></ol>'}
      <div class="round-log muted small" aria-live="polite"></div>
    </div>
    <section class="wu-info">
      ${ex?.warmup ? `<p class="wu-how"><b>${esc(ex.title)}.</b> ${esc(ex.how)} <span class="muted small">${esc(ex.book)} · <a href="${ex.video}" target="_blank" rel="noopener">video del ejercicio</a></span></p>` : '<p class="muted small">Más ejercicios en <a href="#/explorar">Explorar</a>; tus canciones en <a href="#/canciones">Canciones</a>.</p>'}
      <details class="finger-guide pop" ${ex?.warmup && !store.get('guide.seen', false) ? 'open' : ''}><summary class="chip">Cómo poner los dedos</summary>
        <div class="fg-body">
          <svg class="hand" viewBox="0 -16 120 146" aria-hidden="true">
            <path d="M28 128 L28 78 Q18 70 8 56 Q4 48 12 46 Q20 46 30 60 L32 62 L32 26 Q32 18 39 18 Q46 18 46 26 L46 52 L48 12 Q48 4 55 4 Q62 4 62 12 L62 52 L64 16 Q64 8 71 8 Q78 8 78 16 L78 56 L80 30 Q80 22 87 22 Q94 22 94 30 L94 84 Q94 110 80 128 Z" />
            <text x="8" y="40">0</text><text x="39" y="12">1</text><text x="55" y="-2">2</text><text x="71" y="2">3</text><text x="87" y="16">4</text>
          </svg>
          <div>
            <p>Cada dedo de la mano derecha tiene un número: <b>0</b> pulgar, <b>1</b> índice, <b>2</b> medio, <b>3</b> anular y <b>4</b> meñique. Los botones los tocan los dedos 1 a 4; en la botonera, el número dentro del botón dice qué dedo usar.</p>
            <ul>
              <li>Pon los cuatro dedos sobre <b>cuatro botones seguidos</b> de la misma hilera: el 1 arriba y el 4 abajo. Así la mano queda lista sin mirar.</li>
              <li><b>Bajando</b> se toca 1-2-3-4; <b>subiendo</b>, 4-3-2-1. Para seguir, la mano se corre un botón y repite.</li>
              <li>En la escala, cada dedo se queda en su botón y lo que cambia es el fuelle: los dedos 1, 2 y 3 <b>cierran y abren</b>; el 4 <b>abre y cierra</b>.</li>
            </ul>
            <p class="muted small">Empieza despacio, con la mano relajada, y sube la velocidad solo cuando la vuelta salga limpia.</p>
          </div>
        </div>
      </details>
    </section>
    </div>
    <aside class="pr-kb">
      <div class="kb-target" aria-live="polite"><span class="kt-note">—</span><span class="kt-finger" hidden></span><span class="kt-dir"></span><span class="kt-need" hidden></span><span class="kt-streak"></span></div>
      <div class="surface-host"></div>
    </aside>
    <div class="goal-done" hidden></div>`;
  main.append(root);
  document.body.classList.add('page-practice');
  // La partitura llega hasta el borde de la ventana (en escritorio, sin desplazar la página)
  const scoreEl = root.querySelector?.('.practice-score');
  const unfit = scoreEl && innerWidth >= 900 ? fitHeight(scoreEl, { min: 180 }) : null;
  const q = (s) => root.querySelector(s);

  q('[name=source]').onchange = (e) => {
    const v = e.target.value;
    if (v.startsWith('wu:')) { state.warmup = v.slice(3); state.song = null; }
    else if (v === 'ex') { state.warmup = null; state.song = null; }
    else if (v !== 'current') { state.warmup = null; state.song = getSong(v); state.exercise = null; }
    else state.warmup = null;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };
  if (q('[name=reps]')) q('[name=reps]').onchange = (e) => { state.warmupReps = +e.target.value; window.dispatchEvent(new HashChangeEvent('hashchange')); };
  q('.finger-guide').addEventListener('toggle', () => store.set('guide.seen', true));

  // ----- Objetivos -----
  let targets;
  const bassOnly = !!song && song.notes.length === 0;
  if (bassOnly) targets = song.bass.filter((b) => b.pos).map((b, i) => {
    const nm = T.nameEs(T.spellPc(b.pc, t.pref));
    return { bass: true, kind: b.kind, pc: b.pc, pos: b.pos, tick: b.tick, i, name: b.kind === 'bajo' ? nm : `${nm.toLowerCase()} (acorde)` };
  });
  else if (song) targets = song.notes.map((n, i) => ({ midi: n.midi, pos: n.pos, name: T.nameEs(T.spellPc(T.midiToPc(n.midi), t.pref)), tick: n.tick, i }));
  else targets = ex.midis.map((m, i) => ({ midi: m, pos: ex.positions[i], name: ex.names[i], finger: ex.fingers?.[i], i })).filter((x) => x.pos);

  let input = state.practiceInput || 'keys', mode = 'step', running = false;
  let cur = 0, hits = 0, misses = 0, results = [];
  let streak = 0, bestStreak = 0, rounds = 0, cleanRow = 0, roundMisses = 0;
  const best = store.get('practice.best', {});
  let goal = GOALS.find((g) => g.id === store.get('practice.goal', 'r3')) || GOALS[0];
  let goalDone = false;
  let autoView = store.get('practice.autoview', true);
  let score = null;
  if (song) score = renderScore(q('.score-box'), song, {});
  const chips = q('.ex-chips');
  if (chips) chips.innerHTML = targets.map((x, k) => `<li class="chip ${x.pos.dir}" data-k="${k}"><b>${k + 1}</b> ${esc(x.name)}${x.finger != null ? ` <span class="fing" title="dedo ${FINGERS[x.finger]}">${x.finger}</span>` : ''}</li>`).join('');

  const surface = createSurface(q('.surface-host'), {
    tuning: t, big: true,
    onNote: (e) => {
      if (input !== 'keys' || (bassOnly ? !e.bass : e.bass)) return;
      judge({ midi: e.midi, btnId: e.btn.id, dir: e.dir, bass: e.bass, kind: e.btn.kind, pc: e.bass ? e.btn[e.dir] : null });
    },
  });

  function rangeTargets() {
    if (!song) return targets;
    const tpm = ticksPerMeasure(song.meter);
    const f = Math.max(1, +q('[name=from]').value || 1), to = Math.max(f, +q('[name=to]').value || song.measures);
    return targets.filter((x) => x.tick >= (f - 1) * tpm && x.tick < to * tpm);
  }
  let active = rangeTargets();

  // ----- Pantalla -----
  function show() {
    const tg = active[cur];
    if (!tg) { q('.big-note').textContent = '¡Listo!'; q('.kt-note').textContent = '¡Listo!'; q('.where').textContent = ''; ctrl.mark([]); ctrl.setView(null); showNeed(); return; }
    q('.big-note').innerHTML = esc(tg.name) + (tg.finger != null ? ` <span class="big-finger">dedo ${tg.finger}<small>${FINGERS[tg.finger]}</small></span>` : '');
    const row = tg.bass ? `Bajos, ${tg.kind} ${bassNumber(tg.pos.btn)}`
      : `${ROWS.find((r) => r.id === tg.pos?.btn.row)?.label ?? ''}, botón ${tg.pos?.btn.index}${ex?.warmup ? ` (n.º ${bookNumber(tg.pos.btn)} de 31)` : ''}`;
    q('.where').innerHTML = tg.pos ? `${esc(row)} · <b class="${tg.pos.dir}-t">${DIR_ES[tg.pos.dir]}</b>` : '';
    const next = active[cur + 1];
    const marks = [];
    // Siguiente: solo si está en la misma dirección que se muestra (si no, se vería en la otra cara)
    if (next?.pos && mode === 'step' && !(next.pos.btn.id === tg.pos?.btn.id && next.pos.dir === tg.pos?.dir)) {
      marks.push({ btnId: next.pos.btn.id, dir: next.pos.dir, label: next.finger != null ? String(next.finger) : '›', next: true });
    }
    if (tg.pos) marks.push({ btnId: tg.pos.btn.id, dir: tg.pos.dir, label: tg.finger != null ? String(tg.finger) : '●', active: true });
    ctrl.mark(marks);
    ctrl.setView(running && autoView && tg.pos ? tg.pos.dir : null);
    if (score && mode === 'step') { if (!bassOnly) score.select(tg.i); score.setCursor(tg.tick); }
    if (chips) chips.querySelectorAll('li').forEach((li) => li.classList.toggle('on', +li.dataset.k === cur));
    keepInView();
    q('.kt-note').textContent = tg.name;
    q('.kt-finger').hidden = tg.finger == null;
    if (tg.finger != null) q('.kt-finger').textContent = `dedo ${tg.finger}`;
    q('.kt-dir').textContent = tg.pos ? DIR_ES[tg.pos.dir] : '';
    q('.kt-dir').className = `kt-dir ${tg.pos?.dir || ''}`;
    showNeed();
    showStats();
  }

  /** Si la botonera no cabe entera (pantalla baja o zoom alto), desplaza su columna para que
   * el botón que toca quede a la vista, sin mover la página. */
  function keepInView() {
    requestAnimationFrame(() => {
      const aside = q('.pr-kb'), halo = aside?.querySelector('.kb-halo');
      if (!halo) return;
      const wrap = aside.querySelector('.kb-wrap');
      for (const box of [aside, wrap]) {
        const bb = box.getBoundingClientRect(), r = halo.getBoundingClientRect();
        // solo la parte que de verdad se ve en la ventana (sin la franja de arriba ni el fuelle)
        const strip = box === aside ? aside.querySelector('.kb-target').offsetHeight : 0;
        const bar = box === aside ? (aside.querySelector('.bellows-bar')?.offsetHeight || 0) : 0;
        const top = Math.max(bb.top, 0) + strip, bottom = Math.min(bb.bottom, innerHeight) - bar;
        const left = Math.max(bb.left, 0), right = Math.min(bb.right, innerWidth);
        const cy = (r.top + r.bottom) / 2, cx = (r.left + r.right) / 2;
        // si el botón se acerca al borde, se centra (así también se ve el que sigue)
        if (box.scrollHeight > box.clientHeight + 2 && (r.top < top + 40 || r.bottom > bottom - 40)) box.scrollTop += cy - (top + bottom) / 2;
        if (box.scrollWidth > box.clientWidth + 2 && (r.left < left + 40 || r.right > right - 40)) box.scrollLeft += cx - (left + right) / 2;
      }
      // Una columna (celular): si estás mirando la botonera y el botón quedó fuera, baja la página hasta él
      if (getComputedStyle(aside).position !== 'sticky') {
        const ab = aside.getBoundingClientRect(), r = halo.getBoundingClientRect();
        const strip = aside.querySelector('.kb-target').offsetHeight, bar = aside.querySelector('.bellows-bar')?.offsetHeight || 0;
        const looking = ab.top < innerHeight * 0.6 && ab.bottom > innerHeight * 0.4;
        if (looking && (r.top < strip + 20 || r.bottom > innerHeight - bar - 20)) scrollBy({ top: (r.top + r.bottom) / 2 - (strip + innerHeight - bar) / 2 });
      }
    });
  }
  /** La columna de la botonera no pasa del borde inferior de la ventana, esté o no desplazada la página. */
  function fitAside() {
    const aside = q('.pr-kb');
    if (!aside || getComputedStyle(aside).position !== 'sticky') { if (aside) aside.style.maxHeight = ''; return; }
    aside.style.maxHeight = `${Math.max(320, innerHeight - Math.max(aside.getBoundingClientRect().top, 0) - 8)}px`;
  }
  let fitRaf = 0;
  const onScroll = () => { cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(() => { fitAside(); }); };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onScroll);
  requestAnimationFrame(() => { fitAside(); keepInView(); });

  /** Aviso grande cuando hay que cambiar el fuelle para la nota que sigue. */
  function showNeed() {
    const tg = active[cur], box = q('.need-bellows'), bar = root.querySelector('.bellows-bar');
    const need = running && tg?.pos && tg.pos.dir !== ctrl.dir ? tg.pos.dir : null;
    box.hidden = !need;
    if (need) {
      box.className = `need-bellows ${need}`;
      box.innerHTML = need === 'pull'
        ? `↔ Abre el fuelle <small>${prefs.bellowsMode === 'hold' ? 'mantén la barra espaciadora' : 'toca la barra espaciadora'}</small>`
        : `↔ Cierra el fuelle <small>${prefs.bellowsMode === 'hold' ? 'suelta la barra espaciadora' : 'toca la barra espaciadora'}</small>`;
    }
    bar?.classList.toggle('need', !!need);
    const kn = q('.kt-need');
    kn.hidden = !need;
    if (need) { kn.textContent = need === 'pull' ? '↔ abre el fuelle' : '↔ cierra el fuelle'; kn.className = `kt-need ${need}`; }
  }
  const offDir = ctrl.onDir(() => showNeed());

  function showStats() {
    q('.tally').textContent = `${hits} / ${hits + misses}`;
    q('.st-streak').textContent = streak;
    q('.st-rounds').textContent = rounds;
    q('.kt-streak').textContent = `racha ${streak}`;
    let p = 0, txt = '';
    if (goal.rounds) { p = Math.min(1, cleanRow / goal.rounds); txt = `${cleanRow} de ${goal.rounds} vueltas limpias seguidas`; }
    else if (goal.streak) { p = Math.min(1, streak / goal.streak); txt = `racha ${streak} de ${goal.streak}`; }
    const b = best[sourceKey];
    if (b) txt += ` · mejor racha guardada: ${b.streak}${b.goals ? ` · metas cumplidas: ${b.goals}` : ''}`;
    q('.goal-bar i').style.width = `${p * 100}%`;
    q('.goal-bar').hidden = goal.id === 'none';
    q('.goal-txt').textContent = goal.id === 'none' ? (b ? `Mejor racha guardada: ${b.streak}` : '') : txt;
  }

  function feedback(text, cls) {
    const f = q('.feedback');
    f.textContent = text; f.className = 'feedback ' + cls;
    clearTimeout(f._t); f._t = setTimeout(() => { f.textContent = ''; f.className = 'feedback'; }, 1300);
  }

  function saveBest(extra = {}) {
    const b = best[sourceKey] || { streak: 0, goals: 0 };
    b.streak = Math.max(b.streak, bestStreak);
    if (extra.goal) b.goals = (b.goals || 0) + 1;
    best[sourceKey] = b;
    store.set('practice.best', best);
  }

  function checkGoal() {
    if (goalDone || goal.id === 'none') return;
    const ok = goal.rounds ? cleanRow >= goal.rounds : streak >= goal.streak;
    if (!ok) return;
    goalDone = true;
    saveBest({ goal: true });
    const box = q('.goal-done');
    box.hidden = false;
    box.innerHTML = `<div class="gd-card" role="status"><b>¡Meta cumplida!</b> ${esc(goal.label)}. Ya puedes parar aquí o seguir practicando.
      <span><button class="btn sm gd-more">Subir la meta</button> <button class="btn ghost sm gd-ok">Seguir igual</button></span></div>`;
    q('.gd-ok').onclick = () => { box.hidden = true; };
    q('.gd-more').onclick = () => {
      const i = GOALS.findIndex((g) => g.id === goal.id);
      const nxt = GOALS[i + 1] && GOALS[i + 1].id !== 'none' && (!!GOALS[i + 1].rounds === !!goal.rounds) ? GOALS[i + 1] : goal;
      setGoal(nxt.id); box.hidden = true;
    };
  }
  function setGoal(id) {
    goal = GOALS.find((g) => g.id === id) || GOALS[0];
    goalDone = false;
    store.set('practice.goal', goal.id);
    q('[name=goal]').value = goal.id;
    cleanRow = 0;
    showStats();
  }

  function sameButtonOtherDir(tg, e) {
    return e.btnId && e.btnId === tg.pos?.btn.id && e.dir && e.dir !== tg.pos.dir;
  }
  function matches(tg, e) {
    if (tg.bass) return (e.btnId === tg.pos?.btn.id && e.dir === tg.pos?.dir) || (e.bass && e.kind === tg.kind && e.pc === tg.pc);
    if (e.btnId) return (e.btnId === tg.pos?.btn.id && e.dir === tg.pos?.dir) || e.midi === tg.midi;
    return q('[name=octave]').checked ? T.midiToPc(e.midi) === T.midiToPc(tg.midi) : e.midi === tg.midi;
  }

  // ----- Vueltas -----
  function nextRound() {
    rounds++;
    const clean = roundMisses === 0;
    cleanRow = clean ? cleanRow + 1 : 0;
    q('.round-log').textContent = `Vuelta ${rounds} ${clean ? 'sin errores' : `con ${roundMisses} error${roundMisses > 1 ? 'es' : ''}`}. Sigue la siguiente.`;
    roundMisses = 0;
    saveBest();
    checkGoal();
    cur = 0;
    score?.clearMarks('ok'); score?.clearMarks('miss');
    show();
  }

  // ----- Modo paso a paso -----
  function judge(e, when = null) {
    if (!running) return;
    if (mode === 'rhythm') return judgeRhythm(e, when);
    const tg = active[cur];
    if (!tg) return;
    if (matches(tg, e)) {
      hits++; streak++; bestStreak = Math.max(bestStreak, streak);
      if (!bassOnly) score?.mark(tg.i, 'ok');
      if (e.btnId && e.btnId !== tg.pos?.btn.id) feedback('Bien, aunque usaste otra posición', 'ok');
      else feedback(pick(PRAISE), 'ok');
      cur++;
      if (goal.streak) checkGoal();
      if (cur >= active.length) { showStats(); setTimeout(() => { if (running && cur >= active.length) nextRound(); }, 450); }
      else show();
    } else {
      misses++; roundMisses++; streak = 0;
      if (sameButtonOtherDir(tg, e)) feedback(`Ese botón, pero ${DIR_ES[tg.pos.dir]} el fuelle`, 'warn');
      else feedback(pick(AGAIN), 'bad');
      const card = root.querySelector('.practice-card');
      card.classList.add('miss');
      setTimeout(() => card?.classList.remove('miss'), 300);
      show();
    }
  }

  // ----- Modo con ritmo -----
  let player = null, matched = new Set(), rhythmTimer = 0;
  const tickSecOf = () => 60 / (song.bpm * METERS[song.meter].ticksPerBeat) / player.opts.speed;
  function judgeRhythm(e, whenTick) {
    if (!player?.playing) return;
    const tick = whenTick ?? player.tick, tickSec = tickSecOf(), win = 0.28 / tickSec;
    let bestHit = null;
    for (const tg of active) {
      if (matched.has(tg.i)) continue;
      const d = tick - tg.tick;
      if (Math.abs(d) <= win && matches(tg, e) && (!bestHit || Math.abs(d) < Math.abs(bestHit.d))) bestHit = { tg, d };
    }
    if (!bestHit) { misses++; roundMisses++; streak = 0; feedback('Esa sobró', 'bad'); showStats(); return; }
    matched.add(bestHit.tg.i);
    const ms = Math.round(bestHit.d * tickSec * 1000);
    results.push(ms);
    hits++; streak++; bestStreak = Math.max(bestStreak, streak);
    const cls = Math.abs(ms) <= 70 ? 'ok' : ms < 0 ? 'early' : 'late';
    if (!bassOnly) score.mark(bestHit.tg.i, cls);
    feedback(cls === 'ok' ? '¡A tiempo!' : cls === 'early' ? `Adelantado ${-ms} ms` : `Atrasado ${ms} ms`, cls === 'ok' ? 'ok' : 'warn');
    if (goal.streak) checkGoal();
    showStats();
  }
  function rhythmWatch() {
    if (!player?.playing) return;
    const tickSec = tickSecOf(), now = player.tick, win = 0.28 / tickSec;
    for (const tg of active) {
      if (!matched.has(tg.i) && now - tg.tick > win && !tg._missed) { tg._missed = true; misses++; roundMisses++; streak = 0; if (!bassOnly) score.mark(tg.i, 'miss'); showStats(); }
    }
    const nxt = active.find((tg) => !matched.has(tg.i) && !tg._missed && tg.tick >= now - win);
    if (nxt && nxt !== active[cur]) { cur = active.indexOf(nxt); show(); }
  }
  function playRhythm(countIn) {
    const tpm = ticksPerMeasure(song.meter);
    const f = Math.max(1, +q('[name=from]').value || 1), to = Math.max(f, +q('[name=to]').value || song.measures);
    active.forEach((tg) => { delete tg._missed; });
    matched = new Set(); results = []; cur = 0;
    score.clearMarks('ok'); score.clearMarks('miss'); score.clearMarks('early'); score.clearMarks('late');
    player = new SongPlayer(song, {
      onTick: (tk) => score.setCursor(tk),
      onEnd: () => setTimeout(() => { if (running) { nextRoundRhythm(); playRhythm(false); } }, 500),
    });
    player.play({ from: (f - 1) * tpm, to: to * tpm, speed: +q('[name=speed]').value, melody: false, bass: false, metronome: q('[name=metro]').checked, countIn });
  }
  function nextRoundRhythm() {
    const avg = results.length ? Math.round(results.reduce((a, b) => a + b, 0) / results.length) : 0;
    const onTime = results.filter((x) => Math.abs(x) <= 70).length;
    rounds++;
    const clean = roundMisses === 0;
    cleanRow = clean ? cleanRow + 1 : 0;
    q('.round-log').textContent = `Vuelta ${rounds}: ${onTime} de ${active.length} notas a tiempo${results.length ? `, en promedio ${Math.abs(avg)} ms ${avg < 0 ? 'adelantado' : 'atrasado'}` : ''}${clean ? ', sin errores' : ''}. Vuelve a empezar.`;
    roundMisses = 0;
    saveBest(); checkGoal(); showStats();
  }

  // ----- Micrófono -----
  let stream = null, actx = null, raf = 0;
  async function startMic() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    actx = new AudioContext();
    const src = actx.createMediaStreamSource(stream);
    const hp = actx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 120;
    const an = actx.createAnalyser(); an.fftSize = 4096;
    src.connect(hp).connect(an);
    const buf = new Float32Array(an.fftSize);
    const det = createDetector({ sampleRate: actx.sampleRate, minRms: +q('[name=rms]').value });
    const tr = new NoteTracker({ minNoteSec: 0.08 });
    let lastAccepted = -1;
    const latencySec = an.fftSize / actx.sampleRate / 2 + 0.08;
    const loop = () => {
      an.getFloatTimeDomainData(buf);
      const r = det.detect(buf);
      const mf = r.freq > 0 ? freqToMidiFloat(r.freq) : 0;
      const { midiFloat, stable } = tr.push(mf, actx.currentTime);
      if (midiFloat > 0) {
        const near = Math.round(midiFloat), cents = (midiFloat - near) * 100;
        q('.mid-note').textContent = T.midiName(near, t.pref);
        q('.needle').style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
        q('.needle').classList.toggle('ok', Math.abs(cents) < 15);
      }
      if (stable && stable.start !== lastAccepted) {
        lastAccepted = stable.start;
        let when = null;
        if (mode === 'rhythm' && player?.playing) when = player.tick - latencySec / tickSecOf();
        judge({ midi: stable.midi }, when);
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
  }
  function stopMic() {
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach((x) => x.stop());
    actx?.close();
    stream = null; actx = null;
  }

  // ----- Control -----
  function resetCounters() {
    active = rangeTargets();
    cur = 0; hits = 0; misses = 0; results = []; matched = new Set();
    streak = 0; bestStreak = 0; rounds = 0; cleanRow = 0; roundMisses = 0; goalDone = false;
    score?.clearMarks('ok'); score?.clearMarks('miss'); score?.clearMarks('early'); score?.clearMarks('late');
    q('.round-log').textContent = '';
  }
  async function start() {
    if (running) return;
    resetCounters();
    if (input === 'mic') {
      try { await startMic(); } catch (e) { feedback('No se pudo usar el micrófono: ' + e.message, 'bad'); return; }
    }
    running = true;
    q('.start').innerHTML = `${icon('stop')} Pausar`;
    root.classList.add('running');
    if (mode === 'rhythm' && song) { playRhythm(true); rhythmTimer = setInterval(rhythmWatch, 50); feedback('Un compás de cuenta y arrancas', 'ok'); }
    show();
  }
  function stop() {
    running = false;
    player?.stop(); clearInterval(rhythmTimer);
    stopMic();
    q('.start').innerHTML = `${icon('play')} ${input === 'mic' ? 'Escuchar' : 'Continuar'}`;
    root.classList.remove('running');
    ctrl.setView(null);
    showNeed();
  }

  function setInput(v) {
    input = v; state.practiceInput = v;
    root.querySelectorAll('[data-in]').forEach((b) => b.classList.toggle('on', b.dataset.in === v));
    root.classList.toggle('using-mic', v === 'mic');
    if (running) stop();
    // Con teclado se practica de una: no hace falta presionar Empezar
    if (v === 'keys' && mode === 'step') start();
    else q('.start').innerHTML = `${icon('play')} ${v === 'mic' ? 'Escuchar' : 'Empezar'}`;
  }
  function setMode(v) {
    mode = v;
    root.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === v));
    root.classList.toggle('rhythm', v === 'rhythm');
    if (running) stop();
    if (v === 'step' && input === 'keys') start();
    else q('.start').innerHTML = `${icon('play')} Empezar`;
    show();
  }
  root.querySelectorAll('[data-in]').forEach((b) => b.onclick = () => setInput(b.dataset.in));
  root.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => setMode(b.dataset.mode));
  q('.start').onclick = () => (running ? stop() : start());
  ['from', 'to'].forEach((n) => { const x = q(`[name=${n}]`); if (x) x.onchange = () => { active = rangeTargets(); cur = 0; show(); }; });
  q('[name=goal]').value = goal.id;
  q('[name=goal]').onchange = (e) => setGoal(e.target.value);

  // Ajustes compartidos con el instrumento (fuelle y gracia)
  const syncSettings = () => {
    q('[name=bellows]').value = prefs.bellowsMode;
    q('[name=grace]').value = prefs.grace;
    q('.grace-v').textContent = prefs.grace ? `${prefs.grace} ms` : 'sin gracia';
    q('[name=autoview]').checked = autoView;
    q('[name=orient]').value = prefs.orientation;
    q('[name=rot]').value = prefs.rowsFlip ? 'custom' : prefs.mirror ? 'left' : prefs.orientation === 'vertical' ? 'right' : 'normal';
    showNeed();
  };
  q('[name=bellows]').onchange = (e) => ctrl.setPrefs({ bellowsMode: e.target.value });
  q('[name=grace]').oninput = (e) => ctrl.setPrefs({ grace: +e.target.value });
  q('[name=orient]').onchange = (e) => ctrl.setPrefs({ orientation: e.target.value });
  q('[name=rot]').onchange = (e) => {
    const v = e.target.value;
    if (v !== 'custom') ctrl.setPrefs({ mirror: v === 'left', rowsFlip: false, orientation: v === 'normal' ? 'horizontal' : 'vertical' });
  };
  q('[name=autoview]').onchange = (e) => { autoView = e.target.checked; store.set('practice.autoview', autoView); show(); };
  const offPrefs = ctrl.onPrefs(syncSettings);
  syncSettings();

  if (bassOnly) {
    q('[data-in="mic"]').disabled = true;
    q('[data-in="mic"]').title = 'Con micrófono solo se evalúa la mano derecha';
    input = 'keys';
    q('.page-head').insertAdjacentHTML('beforeend', '<p class="muted small">Ejercicio de mano izquierda: usa los bajos (fila de números del teclado o los botones de bajo en pantalla). Con micrófono, por ahora, solo se evalúa la mano derecha.</p>');
  }
  mode = 'step';
  root.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === 'step'));
  setInput(input);
  show();
  state.cleanup.push(() => {
    stop(); surface.destroy(); offDir(); offPrefs();
    removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll);
    ctrl.setView(null);
    document.body.classList.remove('page-practice');
    unfit?.();
  });
}

export { playMidi };
