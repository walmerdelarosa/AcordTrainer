// Pruebas de la adaptación de canciones al Cinco Letras. Uso: node tools/test-adapt.mjs
import assert from 'node:assert/strict';
import * as A from '../js/adapt.js';
import * as S from '../js/song.js';
import * as I from '../js/instrument.js';

const spt = 0.15;
const mel = (midis) => midis.map((m, i) => ({ midi: m, start: i * 4 * spt, end: (i + 1) * 4 * spt }));
const bas = (pcs) => pcs.map((pc, k) => ({ kind: k % 2 ? 'acorde' : 'bajo', pc, quality: k % 2 ? 'mayor' : null, start: k * 4 * spt, end: (k + 1) * 4 * spt }));

// 1. Escala de Mi♭ mayor (hilera del medio) con bajos Mi♭: ya se puede tocar, no se transporta
const esMayor = [63, 65, 67, 68, 70, 72, 74, 75];
let s = S.songFromAnalysis({ title: 'a', melody: mel(esMayor), bass: bas([3, 3, 3, 3]) });
assert.equal(s.adapt.shift, 0);
assert.equal(s.adapt.missing, 0);

// 2. La misma canción tocada en un ADG (un semitono abajo: Re mayor con bajos Re).
//    En el Cinco Letras no hay bajo Re: se transporta +1 y queda como la original.
s = S.songFromAnalysis({ title: 'b', melody: mel(esMayor.map((m) => m - 1)), bass: bas([2, 2, 2, 2]) });
assert.equal(s.adapt.shift, 1, 'ADG → Cinco Letras: +1 semitono');
assert.deepEqual(s.notes.map((n) => n.midi), esMayor);
assert.ok(s.notes.every((n) => n.src === n.midi - 1), 'se guarda la altura original');
assert.ok(s.bass.every((b) => b.pc === 3 && b.srcPc === 2));
assert.equal(s.adapt.missing, 0);
assert.equal(s.adapt.bassMissing, 0);

// 3. Volver al original y adaptar de nuevo sin perder nada
S.adaptSong(s, { original: true });
assert.deepEqual(s.notes.map((n) => n.midi), esMayor.map((m) => m - 1));
assert.equal(s.adapt.original, true);
assert.equal(s.adapt.suggested, 1);
S.adaptSong(s);
assert.deepEqual(s.notes.map((n) => n.midi), esMayor);

// 4. Una nota fuera del registro (Mi♭3 = 51, el acordeón empieza en Si♭3) se sube una octava
//    sin transportar el resto
s = S.songFromAnalysis({ title: 'c', melody: mel([51, ...esMayor]), bass: [] });
assert.equal(s.adapt.shift, 0);
assert.equal(s.notes[0].midi, 63);
assert.equal(s.notes[0].octava, 1);
assert.equal(s.adapt.octaves, 1);

// 5. Fuelle: con el bajo Fa (solo abriendo), la nota que suena con él debe poder tocarse abriendo
const r0 = A.evaluateShift(mel([65]), [{ kind: 'bajo', pc: 5, start: 0, end: 1 }], 0);
assert.equal(r0.bellows, 0, 'Fa4 existe abriendo');
// Toda nota con botón queda en el mismo fuelle que su bajo cuando se puede
s = S.songFromAnalysis({ title: 'd', melody: mel([65, 69, 72, 77]), bass: bas([5, 5, 5, 5]) });
for (const n of s.notes) assert.equal(n.dir, 'pull', 'con bajo Fa, abriendo');

// 6. Migración: canción vieja de otra afinación y en 4/4
const vieja = S.serialize(S.songFromAnalysis({ title: 'e', melody: mel(esMayor.map((m) => m - 1)), bass: bas([2, 2]) }));
delete vieja.adapt; vieja.tuningId = 'adg'; vieja.meter = '2/4';
vieja.notes.forEach((n) => { n.midi = n.src; delete n.src; });
vieja.bass.forEach((b) => { b.pc = b.srcPc; delete b.srcPc; });
const h = S.hydrate(structuredClone(vieja));
assert.ok(S.migrateSong(h));
assert.equal(h.tuningId, 'cinco-letras');
assert.equal(h.adapt.shift, 1);
const v44 = { ...S.serialize(h), meter: '4/4' };
const h2 = S.hydrate(structuredClone(v44));
assert.ok(S.migrateSong(h2));
assert.equal(h2.meter, '2/4');

// 7. playable: notas que no existen ni cambiando de octava
assert.equal(A.playable(20), null);
assert.equal(A.playable(59), 71, "Si3 no existe: Si4 en el auxiliar del medio");
assert.equal(A.playable(I.buttons()[0].push), I.buttons()[0].push);
console.log('OK: adaptación al Cinco Letras');
