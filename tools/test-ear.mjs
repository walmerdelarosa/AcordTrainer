// Pruebas del entrenamiento de oído (js/ear.js). Uso: node tools/test-ear.mjs
import assert from 'node:assert/strict';
import * as E from '../js/ear.js';

const HAS = new Set(E.MELODY_MIDIS);
const rng = E.rngFrom(7);

// 1. Cada bloque y nivel produce preguntas válidas con sonidos del Cinco Letras
for (const b of E.BLOCKS.filter((x) => !x.libre)) {
  for (let lv = 1; lv <= b.levels; lv++) {
    for (let n = 0; n < 60; n++) {
      const q = E.makeQuestion(b.id, lv, rng, n);
      assert.ok(q.events.length > 0, `${b.id} L${lv}: sin sonidos`);
      for (const e of q.events) {
        if (e.kind === 'nota') assert.ok(HAS.has(e.midi), `${b.id} L${lv}: ${e.midi} no está en la botonera`);
        if (e.kind === 'bajo' || e.kind === 'acorde') assert.ok(E.BASS_PCS.includes(e.pc), `${b.id} L${lv}: bajo ${e.pc} no existe`);
        assert.ok(e.t >= 0 && Number.isFinite(e.t));
      }
      if (q.input === 'opciones') assert.ok(q.options.some((o) => o.id === q.answer), `${b.id} L${lv}: la respuesta no está entre las opciones`);
      if (q.input === 'botonera') assert.ok(q.pool.some((p) => p.midi === q.answer) && q.where.length > 0);
      assert.ok(q.end > 0);
    }
  }
}

// 2. Altura: la respuesta coincide con las dos notas, y el nivel 4 es de un semitono
for (let i = 0; i < 200; i++) {
  const q = E.makeQuestion('altura', 4, rng);
  const [a, b] = q.events.map((e) => e.midi);
  assert.equal(q.answer, b > a ? 'arriba' : b < a ? 'abajo' : 'igual');
  assert.ok(Math.abs(b - a) <= 1);
}

// 3. Distancias: la distancia sonada es la respuesta
for (let i = 0; i < 200; i++) {
  const q = E.makeQuestion('intervalos', 1 + (i % 4), rng);
  const [a, b] = q.events.map((e) => e.midi);
  assert.equal(String(Math.abs(b - a)), q.answer);
}

// 4. Botón: niveles 1–2 solo afuera cerrando; nivel 4 las tres hileras sin auxiliares
assert.ok(E.botonPool(1).every((p) => p.btnId.startsWith('afuera') && p.dir === 'push'));
assert.equal(E.botonPool(1).length, 5);
assert.ok(E.botonPool(4).some((p) => p.btnId.startsWith('adentro') && p.dir === 'pull'));
assert.ok(!E.botonPool(4).some((p) => p.btnId.endsWith('-1')), 'sin auxiliares');
{
  const q = E.makeQuestion('boton', 2, rng);
  assert.ok(E.isCorrect(q, q.answer));
  assert.ok(!E.isCorrect(q, q.answer + 1));
}

// 5. Extracción: si hay error, solo cambia una nota y la explicación la nombra
for (let i = 0; i < 300; i++) {
  const q = E.makeQuestion('extraccion', 1 + (i % 4), rng);
  const diffs = q.orig.map((m, k) => (m !== q.ext[k] ? k : -1)).filter((k) => k >= 0);
  if (q.answer === 'igual') assert.equal(diffs.length, 0);
  else {
    assert.equal(diffs.length, 1);
    assert.equal(q.answer, 'n' + (diffs[0] + 1));
    const d = q.ext[diffs[0]] == null ? null : Math.abs(q.ext[diffs[0]] - q.orig[diffs[0]]);
    const want = { falta: null, octava: 12, quinta: 7, tercera: 4, tono: 2, semitono: 1 }[q.errorType];
    assert.equal(d, want, q.errorType);
  }
  assert.equal(q.orig.length, { 1: 5, 2: 6, 3: 7, 4: 8 }[q.level]);
}

// 6. Bajos: I, IV y V existen en los bajos para todos los tonos
for (const k of E.BASS_KEYS) for (const d of [0, 5, 7]) assert.ok(E.BASS_PCS.includes((k + d) % 12));

// 7. Toques: la latencia constante no castiga; la irregularidad sí
{
  const q = E.makeQuestion('pulso', 1, rng, 1);
  assert.equal(q.input, 'tap');
  const late = q.beats.map((b) => b + 0.12);
  const r = E.scoreTaps(late, q.beats, q.tol);
  assert.ok(r.ok && r.median === 120 && r.spread === 0, JSON.stringify(r));
  const messy = q.beats.map((b, i) => b + (i % 2 ? 0.15 : -0.15));
  assert.ok(!E.scoreTaps(messy, q.beats, q.tol).ok);
  assert.ok(!E.scoreTaps(q.beats.slice(0, 6), q.beats, q.tol).ok, 'faltan la mitad de los toques');
}

// 8. Niveles: sube con 85 % y baja con 50 % o menos
{
  const st = E.emptyStats();
  for (let i = 0; i < 10; i++) E.recordAnswer(st, 'altura', i !== 0, '2026-12-16');
  assert.equal(E.levelOf(st, 'altura'), 2);
  for (let i = 0; i < 10; i++) E.recordAnswer(st, 'altura', i < 5, '2026-12-16');
  assert.equal(E.levelOf(st, 'altura'), 1);
  for (let i = 0; i < 10; i++) E.recordAnswer(st, 'altura', false, '2026-12-16');
  assert.equal(E.levelOf(st, 'altura'), 1, 'no baja de 1');
}

// 9. Racha, historial y "listo para corregir"
{
  const st = E.emptyStats();
  const goal = E.planMinutes(false);
  assert.equal(goal, 30);
  assert.equal(E.planMinutes(true), 15);
  for (const k of ['2026-12-13', '2026-12-14', '2026-12-15']) E.addTime(st, 'altura', goal * 60, k);
  E.addTime(st, 'altura', 60, '2026-12-12'); // poco: no cuenta
  assert.equal(E.streak(st, '2026-12-16'), 3, 'hoy todavía no cuenta en contra');
  E.addTime(st, 'altura', goal * 60, '2026-12-16');
  assert.equal(E.streak(st, '2026-12-16'), 4);
  const h = E.history(st, '2026-12-16', 14);
  assert.equal(h.length, 14);
  assert.equal(h.at(-1).day, '2026-12-16');
  assert.equal(E.history(st, '2027-01-01', 3)[0].day, '2026-12-30', 'cruza de año');

  assert.equal(E.readiness(st, '2026-12-16').ready, false);
  for (const id of E.READY_BLOCKS) {
    st.levels[id] = 4;
    for (let i = 0; i < 50; i++) E.recordAnswer(st, id, i % 10 !== 0, '2026-12-16');
  }
  const r = E.readiness(st, '2026-12-16');
  assert.ok(r.ready, JSON.stringify(r.blocks));
  assert.equal(E.readiness(st, '2027-01-15').ready, false, 'vence a los 14 días');
}

console.log('test-ear: ok');
