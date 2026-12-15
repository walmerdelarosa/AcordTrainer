// Paneles flotantes: ajustes, menús y el editor de notas se abren encima de la página, junto a lo
// que los abrió, en vez de empujar el contenido hacia abajo (y fuera de la pantalla).
//
//  - <details class="pop"> se convierte solo en un panel flotante al abrirse (ver initPopovers).
//    Su contenido (todo lo que no es <summary>) va dentro de un .pop-panel.
//  - placeFloating(panel, rect) ubica cualquier panel junto a un rectángulo: debajo si cabe,
//    si no encima, y siempre dentro de la ventana (con barra propia si es muy alto).
//  - En pantallas angostas el panel sale como hoja desde abajo.
// Se cierran con Esc, tocando fuera o con el botón ✕.

const NARROW = 640;
const MARGIN = 8;

/** Ubica un panel position:fixed junto a un rectángulo (DOMRect) sin salirse de la ventana. */
export function placeFloating(panel, rect, { gap = 6, prefer = 'below' } = {}) {
  panel.classList.add('floating');
  if (innerWidth < NARROW) {
    panel.classList.add('sheet');
    panel.style.left = panel.style.top = panel.style.maxHeight = '';
    return;
  }
  panel.classList.remove('sheet');
  panel.style.maxHeight = '';
  panel.style.left = '0px'; panel.style.top = '0px';
  const w = panel.offsetWidth, h = panel.offsetHeight;
  const below = innerHeight - rect.bottom - gap - MARGIN, above = rect.top - gap - MARGIN;
  const down = prefer === 'below' ? (below >= Math.min(h, 260) || below >= above) : !(above >= Math.min(h, 260) || above >= below);
  const room = Math.max(120, down ? below : above);
  const hh = Math.min(h, room);
  panel.style.maxHeight = `${room}px`;
  const top = down ? rect.bottom + gap : rect.top - gap - hh;
  const left = Math.min(Math.max(MARGIN, rect.left), innerWidth - w - MARGIN);
  panel.style.left = `${Math.max(MARGIN, left)}px`;
  panel.style.top = `${Math.max(MARGIN, top)}px`;
}

const open = new Set();

function panelOf(d) {
  let p = d.querySelector(':scope > .pop-panel');
  if (!p) {
    p = document.createElement('div');
    p.className = 'pop-panel';
    [...d.childNodes].filter((n) => !(n.nodeType === 1 && n.tagName === 'SUMMARY')).forEach((n) => p.append(n));
    d.append(p);
  }
  if (!p.querySelector(':scope > .pop-close')) {
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'btn ghost xs pop-close'; x.setAttribute('aria-label', 'Cerrar'); x.textContent = '✕';
    x.onclick = () => { d.open = false; d.querySelector('summary')?.focus(); };
    p.prepend(x);
  }
  return p;
}

function reposition(d) {
  const s = d.querySelector('summary');
  if (!s || !d.open) return;
  placeFloating(panelOf(d), s.getBoundingClientRect(), { prefer: d.dataset.prefer || 'below' });
}

/** Activa los <details class="pop"> de toda la página (una sola vez, al iniciar la app). */
export function initPopovers() {
  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.classList.contains('pop')) return;
    if (d.open) {
      // Uno a la vez (salvo los que contienen a este)
      for (const o of [...open]) if (o !== d && !o.contains(d)) o.open = false;
      open.add(d);
      reposition(d);
      requestAnimationFrame(() => reposition(d)); // por si el contenido cambia de tamaño al pintarse
    } else {
      open.delete(d);
    }
  }, true);
  document.addEventListener('pointerdown', (e) => {
    for (const d of [...open]) if (!d.contains(e.target)) d.open = false;
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !open.size) return;
    const last = [...open].pop();
    last.open = false;
    last.querySelector('summary')?.focus();
    e.stopPropagation();
  }, true);
  const again = () => open.forEach((d) => (d.isConnected ? reposition(d) : open.delete(d)));
  addEventListener('resize', again);
  addEventListener('scroll', (e) => { if (!e.target.closest?.('.pop-panel')) again(); }, true);
}

/** Cierra todos los paneles abiertos (al cambiar de página). */
export function closePopovers() {
  for (const d of [...open]) d.open = false;
  open.clear();
}

/**
 * Ajusta la altura máxima de un bloque con barra propia (partitura, listas) para que llegue justo
 * hasta el borde de la ventana: así la página no necesita desplazarse. Devuelve la función que
 * deja de ajustarla.
 */
export function fitHeight(el, { min = 160, bottom = 16 } = {}) {
  const fit = () => {
    if (!el.isConnected) return;
    const top = el.getBoundingClientRect().top + scrollY;
    el.style.maxHeight = `${Math.max(min, innerHeight - top - bottom)}px`;
  };
  const ro = new ResizeObserver(fit);
  ro.observe(document.body);
  addEventListener('resize', fit);
  requestAnimationFrame(fit);
  return () => { ro.disconnect(); removeEventListener('resize', fit); };
}
