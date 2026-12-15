// Mis canciones: guardado local (localStorage) de canciones analizadas o editadas.
import { serialize, hydrate, demoSong, migrateSong } from './song.js';

const KEY = 'acordeon:songs';
const raw = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const write = (list) => { try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; } };
// Canciones de versiones anteriores (otra afinación, compás 4/4): se adaptan una vez y se guardan
const read = () => {
  const list = raw();
  let changed = false;
  const out = list.map((s) => {
    if (s.adapt && s.meter !== '4/4') return s;
    const song = hydrate(structuredClone(s));
    if (!migrateSong(song)) return s;
    changed = true;
    return serialize(song);
  });
  if (changed) write(out);
  return out;
};

export function listSongs() {
  return read().sort((a, b) => (b.updated || b.created).localeCompare(a.updated || a.created));
}
export function getSong(id) {
  if (id && id.startsWith('demo')) return demoSong();
  const s = read().find((x) => x.id === id);
  return s ? hydrate(structuredClone(s)) : null;
}
export function saveSong(song) {
  const list = read().filter((x) => x.id !== song.id);
  const data = serialize({ ...song, updated: new Date().toISOString() });
  delete data.demo;
  if (song.demo) data.id = 'c' + Date.now().toString(36);
  list.push(data);
  return write(list) ? data.id : null;
}
export function deleteSong(id) { write(read().filter((x) => x.id !== id)); }
