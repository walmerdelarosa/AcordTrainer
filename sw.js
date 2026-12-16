// Modo sin conexión: guarda la app y la sirve desde caché; se actualiza en segundo plano.
const VERSION = 'acordtrainer-v24';
const FILES = [
  './', 'index.html', 'css/styles.css', 'icon.svg', 'manifest.webmanifest',
  'js/app.js', 'js/theory.js', 'js/instrument.js', 'js/exercises.js', 'js/lessons.js', 'js/resources.js',
  'js/keyboard.js', 'js/audio.js', 'js/practice.js', 'js/warmups.js', 'js/video.js', 'js/verify.js', 'js/surface.js', 'js/pckeys.js',
  'js/notation.js', 'js/player.js', 'js/rhythm.js', 'js/controller.js', 'js/rails.js', 'js/song.js', 'js/adapt.js', 'js/popover.js', 'js/songview.js', 'js/library.js', 'js/icons.js',
  'js/sampler.js', 'js/samplestore.js', 'js/sampleproc.js', 'js/recorder.js', 'js/zip.js',
  'js/pitch/fft.js', 'js/pitch/features.js', 'js/pitch/neural.js', 'js/pitch/yin.js', 'js/pitch/tracker.js', 'js/pitch/refine.js', 'js/pitch/tuning.js', 'js/refsound.js', 'js/ear.js', 'js/earview.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const sameOrigin = url.origin === location.origin;
  const isFont = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  const isOrt = url.hostname === 'cdn.jsdelivr.net' && url.pathname.startsWith('/npm/onnxruntime-web@');
  if (!sameOrigin && !isFont && !isOrt) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: sameOrigin });
    const net = fetch(e.request).then((res) => { if (res.ok || res.type === 'opaque') cache.put(e.request, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
});
