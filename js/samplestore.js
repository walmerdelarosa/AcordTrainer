// Almacén local de muestras grabadas (IndexedDB). Las grabaciones quedan solo en este navegador
// hasta que el usuario exporta el paquete.

const DB = 'acordtrainer', STORE = 'muestras', VER = 1;
let dbp = null;

function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    if (typeof indexedDB === 'undefined') { rej(new Error('Este navegador no tiene IndexedDB')); return; }
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function tx(mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  }));
}

/** rec: { id, kind, midi?, pc?, dir, btnId, sr, pcm: Float32Array, loopStart, loopEnd, measured, date } */
export const putSample = (rec) => tx('readwrite', (s) => s.put(rec));
export const deleteSample = (id) => tx('readwrite', (s) => s.delete(id));
export const clearSamples = () => tx('readwrite', (s) => s.clear());
export const listSamples = () => tx('readonly', (s) => s.getAll()).catch(() => []);
