/* Guarda o app no aparelho para abrir rápido e funcionar sem internet. */
const CACHE = 'leitor-patrimonio-v1.1.0';
const ARQUIVOS = [
  './', 'index.html', 'css/style.css', 'js/app.js', 'js/db.js', 'js/acervo-parser.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'https://cdn.jsdelivr.net/npm/barcode-detector@2.3.1/dist/iife/pure.js',
  'https://cdn.jsdelivr.net/npm/zxing-wasm@1.3.4/dist/reader/zxing_reader.wasm',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // envios de e-mail passam direto
  const url = new URL(req.url);
  if (url.hostname.endsWith('google.com') || url.hostname.endsWith('googleusercontent.com')) return;
  // rede primeiro; se falhar, usa a cópia guardada
  e.respondWith(
    fetch(req).then(resp => {
      if (resp.ok && (url.origin === location.origin || url.hostname === 'cdn.jsdelivr.net')) {
        const copia = resp.clone();
        caches.open(CACHE).then(c => c.put(req, copia));
      }
      return resp;
    }).catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
