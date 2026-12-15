// Botonera grande de página (Botonera y Practicar). El sonido, el fuelle y el teclado del PC
// los maneja el instrumento global (controller.js); esto es la vista y sus opciones.
import { createKeyboard } from './keyboard.js';
import { LAYOUTS } from './pckeys.js';
import { ctrl, prefs } from './controller.js';

export function createSurface(root, { tuning, onNote, compact = false, big = false } = {}) {
  root.innerHTML = `
    <div class="surface${big ? ' big' : ''}">
      <div class="surface-ctrls">
        <div class="seg" role="group" aria-label="Orientación">
          <button data-o="horizontal" class="btn ghost sm">Como teclado de PC</button>
          <button data-o="vertical" class="btn ghost sm">Como el acordeón</button>
        </div>
        <details class="kb-opts pop"><summary class="chip">Opciones del teclado</summary><div class="kb-opts-panel">
          <label>Distribución <select name="layout">${Object.entries(LAYOUTS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>
          <label class="check"><input type="checkbox" name="hints"> Mostrar teclas</label>
          <label>Teclado del PC <select name="rot">
            <option value="normal">Derecho, como siempre</option>
            <option value="right">Girado 90° a la derecha (Q arriba)</option>
            <option value="left">Girado 90° a la izquierda (P arriba)</option>
            <option value="custom">Personalizado</option></select></label>
          <label class="check"><input type="checkbox" name="mirror"> Invertir las teclas de cada fila (P = botón 1)</label>
          <label class="check"><input type="checkbox" name="rowsFlip"> Invertir las filas de teclas (Q = hilera de adentro)</label>
          <label>Fuelle <select name="bellows"><option value="hold">Mantener = abrir</option><option value="toggle">Cada toque cambia</option></select></label>
          <label>Gracia al mover el fuelle <input type="range" name="grace" min="0" max="400" step="25"> <output class="grace-v"></output></label>
        </div></details>
      </div>
      <div class="kb-wrap"></div>
      <button class="bellows-bar push" type="button" aria-live="polite">
        <span class="bb-key">ESPACIO</span><span class="bb-state">Cerrando</span><span class="bb-help"></span>
      </button>
      <p class="muted small kb-help"></p>
    </div>`;
  const q = (s) => root.querySelector(s);
  const kb = createKeyboard(q('.kb-wrap'), {
    tuning, mode: ctrl.view || ctrl.dir, orientation: prefs.orientation, mirror: prefs.mirror, rowsFlip: prefs.rowsFlip, hints: ctrl.hints(), focus: big, big,
    onPress: (b, d) => { if (kb.mode === 'both') ctrl.setDir(d); ctrl.press(b.id, 'pantalla'); },
    onRelease: (b) => ctrl.release(b.id),
  });
  const unreg = ctrl.register(kb);

  const bar = q('.bellows-bar');
  const showDir = (d) => {
    bar.classList.toggle('pull', d === 'pull'); bar.classList.toggle('push', d === 'push');
    q('.bb-state').textContent = d === 'push' ? 'Cerrando' : 'Abriendo';
  };
  showDir(ctrl.dir);
  const offDir = ctrl.onDir(showDir);
  bar.addEventListener('pointerdown', (e) => { e.preventDefault(); bar.setPointerCapture?.(e.pointerId); ctrl.bellowsDown(); });
  bar.addEventListener('pointerup', () => ctrl.bellowsUp());
  bar.addEventListener('pointercancel', () => ctrl.bellowsUp());

  const offNote = onNote ? ctrl.onNote(onNote) : () => {};

  function syncUi() {
    root.querySelectorAll('[data-o]').forEach((b) => b.classList.toggle('on', b.dataset.o === prefs.orientation));
    q('[name=layout]').value = prefs.layout;
    q('[name=hints]').checked = prefs.hints;
    q('[name=mirror]').checked = prefs.mirror;
    q('[name=rowsFlip]').checked = prefs.rowsFlip;
    q('[name=rot]').value = prefs.rowsFlip ? 'custom' : prefs.mirror ? 'left' : prefs.orientation === 'vertical' ? 'right' : 'normal';
    q('[name=bellows]').value = prefs.bellowsMode;
    q('[name=grace]').value = prefs.grace;
    q('.grace-v').textContent = prefs.grace ? `${prefs.grace} ms` : 'sin gracia';
    q('.bb-help').textContent = prefs.bellowsMode === 'hold' ? 'mantén para abrir' : 'toca para cambiar';
    q('.kb-help').innerHTML = `Teclado del PC: fila <b>Q</b> = ${prefs.rowsFlip ? 'adentro' : 'afuera'}, fila <b>A</b> = medio, fila <b>Z</b> = ${prefs.rowsFlip ? 'afuera' : 'adentro'}, números = bajos. La mano izquierda maneja el fuelle con la <b>barra espaciadora</b>, como en el acordeón. Funciona en cualquier página.`;
    kb.setOptions({ orientation: prefs.orientation, mirror: prefs.mirror, rowsFlip: prefs.rowsFlip, hints: ctrl.hints() });
  }
  const offPrefs = ctrl.onPrefs(syncUi);
  root.querySelectorAll('[data-o]').forEach((b) => b.onclick = () => ctrl.setPrefs({ orientation: b.dataset.o }));
  q('[name=layout]').onchange = (e) => ctrl.setPrefs({ layout: e.target.value });
  q('[name=hints]').onchange = (e) => ctrl.setPrefs({ hints: e.target.checked });
  q('[name=mirror]').onchange = (e) => ctrl.setPrefs({ mirror: e.target.checked });
  q('[name=rowsFlip]').onchange = (e) => ctrl.setPrefs({ rowsFlip: e.target.checked });
  // Teclado girado 90°: la fila Q (hilera de afuera) queda vertical.
  //  - a la derecha: la Q arriba (Q = botón 1, W = botón 2…);
  //  - a la izquierda: la P arriba (P = botón 1, O = botón 2…).
  // En los dos casos se usa la vista "Como el acordeón", que no se voltea: el botón 1 va arriba.
  q('[name=rot]').onchange = (e) => {
    const v = e.target.value;
    if (v === 'custom') return;
    ctrl.setPrefs({ mirror: v === 'left', rowsFlip: false, orientation: v === 'normal' ? 'horizontal' : 'vertical' });
  };
  q('[name=grace]').oninput = (e) => ctrl.setPrefs({ grace: +e.target.value });
  q('[name=bellows]').onchange = (e) => ctrl.setPrefs({ bellowsMode: e.target.value });
  if (compact) q('.surface-ctrls').classList.add('compact');
  syncUi();

  return {
    kb,
    get dir() { return ctrl.dir; },
    destroy() { unreg(); offDir(); offNote(); offPrefs(); },
  };
}
