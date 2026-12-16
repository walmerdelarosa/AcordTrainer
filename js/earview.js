// Vista de "Oído diario": tablero del día, rutina con tiempo por bloque y preguntas.
import * as E from './ear.js';
import { audioCtx, createBus, playMidi, playBass, guacharaca, caja } from './audio.js';
import { sampler } from './sampler.js';
import { createKeyboard } from './keyboard.js';
import { ctrl, prefs } from './controller.js';
import { icon } from './icons.js';

const KEY = 'acordeon:oido';
const load = () => { try { return { ...E.emptyStats(), ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return E.emptyStats(); } };
const save = (st) => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* sin almacenamiento */ } };

const $ = (sel, root = document) => root.querySelector(sel);
const h = (html) => { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mmss = (s) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.max(0, Math.round(s)) % 60).padStart(2, '0')}`;
const pct = (x) => (x == null ? '—' : `${Math.round(100 * x)} %`);

/** Reproduce los sonidos de una pregunta. Devuelve { t0, stop } (t0 en el reloj del audio). */
async function playEvents(events, { part = null } = {}) {
  const c = audioCtx();
  await sampler.load(c);
  const list = part ? events.filter((e) => e.part === part) : events;
  const shift = list.length ? Math.min(...list.map((e) => e.t)) : 0;
  const bus = createBus();
  const t0 = c.currentTime + 0.12;
  for (const e of list) {
    const at = t0 + e.t - shift;
    if (e.kind === 'nota') playMidi(e.midi, e.dur, { at, dest: bus, gain: e.gain ?? 0.5 });
    else if (e.kind === 'bajo' || e.kind === 'acorde') playBass(e.kind, e.pc, e.dur, { at, dest: bus, gain: e.kind === 'acorde' ? 0.42 : 0.5 });
    else if (e.kind === 'guacharaca') guacharaca(at, { strong: e.strong, dest: bus });
    else if (e.kind === 'caja') caja(at, { dest: bus });
  }
  return { t0, stop: () => { try { bus.disconnect(); } catch { /* */ } } };
}

export function mountEar(main) {
  let st = load();
  const root = h('<section class="ear"></section>');
  main.append(root);
  let sess = null;          // rutina o bloque en curso
  let stopAudio = null;
  let offNote = null;
  let tick = null, unsaved = 0;

  const stopSound = () => { stopAudio?.(); stopAudio = null; };
  const play = async (events, opts) => { stopSound(); const r = await playEvents(events, opts); stopAudio = r.stop; return r; };

  // ---------- Tablero ----------
  function renderDash() {
    stopSound(); offNote?.(); offNote = null;
    ctrl.mark([]);
    const today = E.dayKey();
    const plan = E.routinePlan(st.corta);
    const goal = E.planMinutes(st.corta);
    const d = st.days[today];
    const mins = E.daySecs(st, today) / 60;
    const racha = E.streak(st, today);
    const hist = E.history(st, today, 14);
    const ready = E.readiness(st, today);
    root.innerHTML = '';
    root.append(h(`<header class="page-head compact-head"><h1>Oído diario</h1>
      <details class="pop"><summary class="icon-q" title="Para qué sirve" aria-label="Para qué sirve">?</summary><div>
        <p>Lo justo de música para revisar lo que saca la red: oír si una nota está bien, más alta o más baja, reconocer los errores de armónico (octava, quinta, tercera), encontrar la nota en tu botonera, llevar el pulso y seguir los bajos.</p>
        <p>Cada bloque sube de nivel solo cuando aciertas el 85 % de 10 preguntas seguidas, y baja si fallas la mitad. Usa audífonos y hazlo a la misma hora todos los días.</p>
        <p>Cada dos semanas, corrige uno de los fragmentos de prueba y compáralo con una corrección de referencia, si la tienes.</p></div></details></header>`));

    const today$ = h(`<section class="card ear-today">
      <div class="ear-kpis">
        <div><b>${racha}</b><span>día${racha === 1 ? '' : 's'} seguidos</span></div>
        <div><b>${Math.floor(mins)}</b><span>de ${goal} min hoy</span></div>
        <div><b>${pct(d && Object.values(d.n).reduce((a, b) => a + b, 0) ? Object.values(d.ok).reduce((a, b) => a + b, 0) / Object.values(d.n).reduce((a, b) => a + b, 0) : null)}</b><span>aciertos hoy</span></div>
      </div>
      <div class="progress" aria-label="Minutos de hoy"><div style="width:${Math.min(100, 100 * mins / goal).toFixed(0)}%"></div></div>
      <div class="row-ctrls">
        <button class="btn accent start">${icon('play')} ${mins > 0.5 ? 'Seguir la rutina' : 'Empezar la rutina'}</button>
        <label class="check"><input type="checkbox" name="corta" ${st.corta ? 'checked' : ''}> Rutina corta (15 min)</label>
      </div>
      <ol class="ear-blocks">${plan.map((p) => {
        const b = E.blockById(p.id), secs = d?.secs[p.id] || 0, n = d?.n[p.id] || 0, ok = d?.ok[p.id] || 0;
        const full = secs >= p.minutes * 60;
        return `<li class="${full ? 'done' : ''}"><div><b>${esc(b.title)}</b>
          <span class="muted small">${b.libre ? 'práctica libre' : `nivel ${E.levelOf(st, b.id)} de ${b.levels}${n ? ` · ${ok}/${n} hoy` : ''}`}</span></div>
          <span class="ear-min">${Math.floor(secs / 60)}/${p.minutes} min</span>
          <button class="btn ghost xs one" data-id="${b.id}">Solo este</button></li>`;
      }).join('')}</ol>
      <p class="muted small">${st.corta ? '15' : '30'} min: ${plan.filter((p) => !E.blockById(p.id).libre).reduce((s, p) => s + p.minutes, 0)} de oído en la app, ${plan.find((p) => p.id === 'tocar').minutes} tocando con tu acordeón y ${plan.find((p) => p.id === 'verificar').minutes} en el verificador. La rutina retoma los bloques que te faltan hoy.</p>
    </section>`);
    root.append(today$);
    $('[name=corta]', today$).onchange = (e) => { st.corta = e.target.checked; if (st.days[today]) st.days[today].goal = E.planMinutes(st.corta); save(st); renderDash(); };
    $('.start', today$).onclick = () => {
      const left = plan.filter((p) => (d?.secs[p.id] || 0) < p.minutes * 60 - 5).map((p) => p.id);
      startSession(left.length ? left : plan.map((p) => p.id));
    };
    today$.querySelectorAll('.one').forEach((b) => b.onclick = () => startSession([b.dataset.id], { single: true }));

    // Historial
    const W = 14 * 34, H = 120, maxM = Math.max(goal, ...hist.map((x) => x.mins)) || 1;
    root.append(h(`<section class="card"><h3>Últimos 14 días</h3>
      <svg class="ear-hist" viewBox="0 0 ${W} ${H + 34}" role="img" aria-label="Minutos por día en los últimos 14 días">
        <line x1="0" x2="${W}" y1="${H - (H - 14) * goal / maxM}" y2="${H - (H - 14) * goal / maxM}" class="goal"/>
        ${hist.map((x, i) => {
          const bh = (H - 14) * Math.min(x.mins, maxM) / maxM;
          return `<g><title>${x.day}: ${Math.round(x.mins)} min${x.acc != null ? `, ${pct(x.acc)} de aciertos` : ''}</title>
            <rect x="${i * 34 + 6}" y="${H - bh}" width="22" height="${Math.max(bh, x.mins > 0 ? 2 : 0)}" class="${x.done ? 'ok' : 'part'}"/>
            <text x="${i * 34 + 17}" y="${H + 14}" text-anchor="middle">${+x.day.slice(8)}</text>
            ${x.acc != null ? `<text x="${i * 34 + 17}" y="${H + 28}" text-anchor="middle" class="acc">${Math.round(100 * x.acc)}</text>` : ''}</g>`;
        }).join('')}
      </svg>
      <p class="muted small">Barras: minutos por día (verde si hiciste al menos el 80 % de la rutina). La línea es la meta diaria. Abajo, el día del mes y el % de aciertos.</p></section>`));

    // ¿Listo para corregir?
    root.append(h(`<section class="card ear-ready ${ready.ready ? 'yes' : ''}"><h3>${ready.ready ? '✓ Tus correcciones ya sirven como validación' : '¿Ya puedo corregir extracciones?'}</h3>
      <p class="small">Hace falta llegar al nivel 4 y acertar el 85 % de al menos 40 preguntas de ese nivel en los últimos 14 días, en los cuatro bloques que más pesan al corregir.</p>
      <ul>${ready.blocks.map((b) => `<li class="${b.ready ? 'ok' : ''}">${b.ready ? '✓' : '○'} ${esc(E.blockById(b.id).title)}: nivel ${b.level} de ${b.max}${b.n ? ` · ${pct(b.acc)} en ${b.n} preguntas del nivel 4` : ''}</li>`).join('')}</ul>
      <p class="muted small">Mientras tanto ya puedes marcar en el verificador lo que claramente suena distinto; solo no lo uses todavía como respuesta correcta para medir la red.</p></section>`));
  }

  // ---------- Sesión ----------
  function startSession(ids, { single = false } = {}) {
    const plan = Object.fromEntries(E.routinePlan(st.corta).map((p) => [p.id, p.minutes]));
    const today = E.dayKey();
    sess = { ids, i: -1, single, rng: E.rngFrom(Date.now()), today };
    nextBlock();
    clearInterval(tick);
    tick = setInterval(() => {
      if (!sess || sess.paused || document.hidden || !sess.block) return;
      const k = E.dayKey();
      E.addTime(st, sess.block, 1, k);
      if (++unsaved >= 5) { save(st); unsaved = 0; }
      const done = st.days[k]?.secs[sess.block] || 0;
      sess.elapsed++;
      sess.remaining = (single ? plan[sess.block] * 60 - sess.elapsed : plan[sess.block] * 60 - done);
      const t = $('.ear-timer', root);
      if (t) t.textContent = mmss(sess.remaining);
      if (sess.remaining <= 0 && !sess.timeUp) {
        sess.timeUp = true;
        const s = $('.ear-timeup', root); if (s && !sess.more) s.hidden = false;
        if (E.blockById(sess.block).libre) blockDone();
      }
    }, 1000);
  }

  function endSession() {
    clearInterval(tick); tick = null;
    save(st); unsaved = 0;
    sess = null;
    renderDash();
    window.scrollTo(0, 0);
  }

  function nextBlock() {
    stopSound(); offNote?.(); offNote = null;
    sess.i++;
    if (sess.i >= sess.ids.length) {
      save(st);
      const mins = E.daySecs(st, E.dayKey()) / 60, goal = E.planMinutes(st.corta);
      root.innerHTML = '';
      root.append(h(`<section class="card ear-end"><h2>${mins >= 0.8 * goal ? '¡Rutina de hoy cumplida!' : 'Listo por ahora'}</h2>
        <p>Llevas ${Math.round(mins)} de ${goal} minutos hoy y ${E.streak(st)} día(s) seguidos.</p>
        <div class="row-ctrls"><button class="btn accent back">Volver al tablero</button></div></section>`));
      $('.back', root).onclick = endSession;
      clearInterval(tick); tick = null; sess.block = null;
      return;
    }
    const id = sess.ids[sess.i];
    const b = E.blockById(id);
    const plan = E.routinePlan(st.corta).find((p) => p.id === id).minutes;
    const done = st.days[E.dayKey()]?.secs[id] || 0;
    Object.assign(sess, { block: id, n: 0, right: 0, total: 0, timeUp: false, more: false, elapsed: 0, paused: false,
      remaining: sess.single ? plan * 60 : Math.max(0, plan * 60 - done) });
    root.innerHTML = '';
    const head = h(`<section class="card ear-run">
      <header class="ear-run-head">
        <div><p class="kicker">${sess.ids.length > 1 ? `Bloque ${sess.i + 1} de ${sess.ids.length}` : 'Un bloque'}${b.libre ? '' : ` · nivel <span class="lv">${E.levelOf(st, id)}</span> de ${b.levels}`}</p>
          <h2>${esc(b.title)}</h2></div>
        <div class="ear-clock"><span class="ear-timer">${mmss(sess.remaining)}</span>
          <button class="btn ghost xs pause">Pausa</button> <button class="btn ghost xs skip">${sess.ids.length > 1 ? 'Saltar bloque' : 'Terminar'}</button> ${sess.ids.length > 1 ? '<button class="btn ghost xs quit">Terminar</button>' : ''}</div>
      </header>
      <p class="muted">${esc(b.goal)}</p>
      <p class="ear-timeup warn" hidden>Se acabó el tiempo de este bloque: responde esta y sigues.</p>
      <div class="ear-q"></div></section>`);
    root.append(head);
    $('.pause', head).onclick = (e) => { sess.paused = !sess.paused; e.target.textContent = sess.paused ? 'Seguir' : 'Pausa'; };
    $('.skip', head).onclick = () => (sess.ids.length > 1 ? blockDone() : endSession());
    const q = $('.quit', head); if (q) q.onclick = endSession;
    window.scrollTo(0, 0);
    if (b.libre) renderLibre(id);
    else nextQuestion();
  }

  function blockDone() {
    stopSound(); offNote?.(); offNote = null;
    save(st);
    const b = E.blockById(sess.block);
    const box = $('.ear-q', root);
    if (!box) return nextBlock();
    sess.paused = true;
    box.innerHTML = '';
    box.append(h(`<div class="ear-sum"><p><b>Bloque terminado.</b> ${b.libre ? '' : `${sess.right} de ${sess.total} correctas · nivel ${E.levelOf(st, b.id)} de ${b.levels}.`}</p>
      <div class="row-ctrls"><button class="btn accent go">${sess.i + 1 < sess.ids.length ? `Seguir: ${esc(E.blockById(sess.ids[sess.i + 1]).title)}` : 'Terminar'}</button>
      ${b.libre ? '' : '<button class="btn ghost more">Hacer más de este bloque</button>'}</div></div>`));
    $('.go', box).onclick = () => nextBlock();
    const more = $('.more', box);
    if (more) more.onclick = () => { sess.paused = false; sess.more = true; const w = $('.ear-timeup', root); if (w) w.hidden = true; nextQuestion(); };
  }

  function renderLibre(id) {
    const box = $('.ear-q', root);
    const tocar = id === 'tocar';
    box.append(h(`<div class="ear-libre">
      <ol>${tocar ? `<li>Pon un fragmento de 25 s de tu banco de prueba (o una canción) en otra pestaña o en el teléfono.</li>
        <li>Oye una frase corta, detén el audio y búscala en tu acordeón. Empieza por la primera nota: ¿más alta o más baja que la que tocaste?</li>
        <li>Cuando la frase suene igual, sigue con la próxima. Si te trabas, salta y vuelve después.</li>`
        : `<li>Abre <a href="#/video" target="_blank" rel="noopener">Sacar de un video</a> en otra pestaña y analiza un fragmento (sensibilidad Alta).</li>
        <li>En el verificador, oye "video" y luego "solo extracción" tramo por tramo.</li>
        <li>Donde no coincidan, haz clic en la nota y corrígela con ↑ ↓ (altura), ← → (moverte) o Supr (borrar). Si dudas, déjala como está.</li>`}</ol>
      <div class="row-ctrls"><button class="btn accent ok">Hecho</button>
        ${tocar ? `<a class="btn ghost" href="#/video" target="_blank" rel="noopener">${icon('ear')} Abrir Sacar de un video</a>` : ''}</div>
      <p class="muted small">El reloj cuenta mientras esta página esté a la vista. Si trabajas en otra pestaña, déjalo en pausa y marca "Hecho" al terminar: se suma el tiempo del bloque.</p></div>`));
    $('.ok', box).onclick = () => {
      // Si trabajó en otra pestaña con el reloj quieto, se acredita el tiempo que faltaba
      if (sess.remaining > 0 && confirm(`¿Sumar los ${mmss(sess.remaining)} que faltan de este bloque?`)) E.addTime(st, id, Math.round(sess.remaining));
      blockDone();
    };
  }

  // ---------- Preguntas ----------
  function nextQuestion() {
    stopSound(); offNote?.(); offNote = null; ctrl.mark([]);
    const id = sess.block;
    const q = E.makeQuestion(id, E.levelOf(st, id), sess.rng, sess.n++);
    sess.q = q; sess.answered = false;
    const box = $('.ear-q', root);
    box.innerHTML = '';
    const card = h(`<div class="ear-question">
      <p class="ear-prompt">${esc(q.prompt)}</p>
      <div class="row-ctrls ear-listen">
        ${q.input === 'tap' ? `<button class="btn accent tapstart">${icon('play')} Empezar</button>` : `<button class="btn listen">${icon('play')} Escuchar otra vez</button>`}
        ${q.block === 'extraccion' ? '<button class="btn ghost sm only" data-part="orig">Solo la original</button><button class="btn ghost sm only" data-part="ext">Solo la extracción</button>' : ''}
        ${q.input === 'botonera' ? `<button class="btn ghost sm ref">${icon('play')} Referencia</button>` : ''}
      </div>
      <div class="ear-input"></div>
      <p class="ear-fb" hidden></p>
      <div class="row-ctrls"><button class="btn accent next" hidden>Siguiente →</button></div></div>`);
    box.append(card);
    const listen = $('.listen', card);
    if (listen) listen.onclick = () => play(q.events);
    card.querySelectorAll('.only').forEach((b) => b.onclick = () => play(q.events, { part: b.dataset.part }));
    const ref = $('.ref', card); if (ref) ref.onclick = () => { stopSound(); playMidi(q.ref.midi, 0.6); };
    $('.next', card).onclick = () => (sess.timeUp && !sess.more ? blockDone() : nextQuestion());
    const input = $('.ear-input', card);
    if (q.input === 'opciones') renderOptions(q, input);
    else if (q.input === 'botonera') renderBotonera(q, input);
    else renderTap(q, card, input);
    if (q.input !== 'tap') play(q.events);
  }

  function answer(q, ok, { right = '', mine = '' } = {}) {
    if (sess.answered) return;
    sess.answered = true;
    sess.total++; if (ok) sess.right++;
    const change = E.recordAnswer(st, q.block, ok);
    save(st); unsaved = 0;
    const fb = $('.ear-fb', root);
    fb.hidden = false;
    fb.className = 'ear-fb ' + (ok ? 'ok' : 'bad');
    fb.innerHTML = `<b>${ok ? '¡Bien!' : 'No era.'}</b> ${mine ? esc(mine) + ' ' : ''}${esc(q.explain || right)}`
      + (change > 0 ? ` <span class="lvup">Subes al nivel ${E.levelOf(st, q.block)}.</span>` : change < 0 ? ` <span class="lvdn">Bajas al nivel ${E.levelOf(st, q.block)} para afianzar.</span>` : '');
    const lv = $('.lv', root); if (lv) lv.textContent = E.levelOf(st, q.block);
    const next = $('.next', root);
    next.hidden = false;
    if (sess.timeUp && !sess.more) next.textContent = 'Terminar el bloque →';
    next.focus({ preventScroll: true });
  }

  function renderOptions(q, input) {
    if (q.block === 'extraccion') {
      input.append(h(`<ol class="chips ear-notes">${q.orig.map((_, i) => `<li class="chip"><b>${i + 1}</b>♪</li>`).join('')}</ol>`));
    }
    const opts = h(`<div class="opts ear-opts">${q.options.map((o) => `<button class="btn ghost" data-id="${esc(o.id)}">${esc(o.label)}</button>`).join('')}</div>`);
    input.append(opts);
    opts.querySelectorAll('button').forEach((b) => b.onclick = () => {
      if (sess.answered) return;
      const ok = E.isCorrect(q, b.dataset.id);
      opts.querySelectorAll('button').forEach((x) => x.classList.toggle('right', x.dataset.id === q.answer));
      if (!ok) b.classList.add('wrong');
      if (q.block === 'extraccion' && q.answer !== 'igual') {
        const i = +q.answer.slice(1) - 1;
        input.querySelectorAll('.ear-notes .chip')[i]?.classList.add('on');
      }
      answer(q, ok);
    });
  }

  function renderBotonera(q, input) {
    const wrap = h(`<div class="kb-wrap ${prefs.orientation === 'horizontal' ? 'horizontal' : ''}"></div>`);
    input.append(wrap);
    input.append(h('<p class="muted small">También puedes responder con el teclado del computador o las botoneras de los costados.</p>'));
    const poolMarks = q.pool.map((p) => ({ btnId: p.btnId, dir: p.dir }));
    const judge = (midi, label) => {
      if (sess.answered) return;
      const ok = E.isCorrect(q, midi);
      kb.mark([...poolMarks, ...q.where.map((p) => ({ btnId: p.btnId, dir: p.dir, label: '✓', active: true }))]);
      ctrl.mark(q.where.map((p) => ({ btnId: p.btnId, dir: p.dir, label: '✓', active: true })));
      answer(q, ok, { mine: ok ? '' : `Tocaste ${label}.` });
      if (!ok) setTimeout(() => { playMidi(midi, 0.5); playMidi(q.answer, 0.6, { when: 0.7 }); }, 350);
    };
    const kb = createKeyboard(wrap, {
      tuning: ctrl.tuning, mode: q.mode, showBass: false, part: 'treble', orientation: prefs.orientation,
      mirror: prefs.mirror, rowsFlip: prefs.rowsFlip,
      onPress: (b, dir) => { const m = b[dir]; playMidi(m, 0.5); judge(m, `${b.row} ${b.index} ${dir === 'push' ? 'cerrando' : 'abriendo'}`); },
    });
    kb.mark(poolMarks);
    offNote = ctrl.onNote((e) => { if (!e.bass) judge(e.midi, `${e.btn.row} ${e.btn.index} ${e.dir === 'push' ? 'cerrando' : 'abriendo'}`); });
  }

  function renderTap(q, card, input) {
    const pad = h(`<button class="ear-tap" type="button" disabled>Toca aquí en cada pulso</button>`);
    input.append(pad);
    let t0 = null, taps = [], running = false;
    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (!running) return;
      taps.push(audioCtx().currentTime - t0);
      pad.classList.remove('hit'); void pad.offsetWidth; pad.classList.add('hit');
    });
    $('.tapstart', card).onclick = async (e) => {
      if (running || sess.answered) return;
      running = true; taps = []; e.target.disabled = true; pad.disabled = false; pad.focus();
      const r = await play(q.events);
      t0 = r.t0;
      const wait = (t0 - audioCtx().currentTime + q.end + 0.4) * 1000;
      setTimeout(() => {
        running = false; pad.disabled = true;
        if (!sess || sess.q !== q) return;
        const s = E.scoreTaps(taps, q.beats, q.tol);
        const lat = Math.abs(s.median) < 25 ? 'justo a tiempo' : s.median > 0 ? `${s.median} ms tarde` : `${-s.median} ms adelantado`;
        q.explain = `Tocaste ${Math.round(s.matched * q.beats.length)} de ${q.beats.length} pulsos; constancia ±${Number.isFinite(s.spread) ? s.spread : '—'} ms (meta: ±${q.tol} ms)${s.extra > 2 ? `, con ${s.extra} toques de más` : ''}. En promedio vas ${lat}; un retraso fijo suele ser del audio del equipo y no cuenta.`;
        answer(q, E.isCorrect(q, s));
      }, Math.max(0, wait));
    };
  }

  renderDash();
  return () => {
    clearInterval(tick); stopSound(); offNote?.();
    save(st);
  };
}
