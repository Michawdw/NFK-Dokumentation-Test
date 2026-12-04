/* Service Worker – Precache der App-Shell für vollständigen Offline-Betrieb.
   Cache-Version bei jeder Änderung der Asset-Liste erhöhen. */
const CACHE = 'nfk-doku-v85.22';

const ASSETS = [
  './',
  './index.html',
  './css/styles.css',
  './js/icons.js',
  './js/ui.js',
  './js/sheet.js',
  './js/fotoansicht.js',
  './js/datum.js',
  './js/db.js',
  './js/app.js',
  './js/template.js',
  './js/photos.js',
  './js/overview.js',
  './js/export-zip.js',
  './js/bautagebuch.js',
  './js/handover.js',
  './js/merge.js',
  './js/docx.js',
  './js/protokoll.js',
  './js/behinderung.js',
  './js/vorpruefung.js',
  './js/wochenbericht.js',
  './js/namen.js',
  './js/textregeln.js',
  './js/korrekturspeicher.js',
  './js/textkorrektur.js',
  './lib/jszip.min.js',
  './lib/exceljs.min.js',
  './manifest.webmanifest',
  './assets/vorlage_bautagebuch.xlsx',
  './assets/templates.xlsx',
  './assets/technikerliste.xlsx',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './assets/apple-touch-icon.png',
  './assets/logo.png',
  './assets/fonts/inter-latin-wght-normal.woff2'
];

self.addEventListener('install', (event) => {
  // Einzeln cachen statt addAll: ein einzelnes fehlendes Asset darf die
  // Installation nicht abbrechen lassen (sonst bleibt eine alte Version aktiv).
  // WICHTIG: fetch mit cache:'reload' statt cache.add – sonst darf der Browser die
  // Dateien aus seinem eigenen HTTP-Cache liefern und eine neue Version cacht
  // versehentlich wieder die ALTEN Dateien ein.
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all(ASSETS.map((url) =>
        fetch(url, { cache: 'reload' })
          .then((res) => {
            if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
            return cache.put(url, res);
          })
          .catch((e) => console.warn('Precache übersprungen:', url, e))
      ))
    ).then(() => self.skipWaiting())
  );
});

const GETEILT = 'nfk-geteilt';

async function geteiltAnnehmen(req) {
  const ziel = new URL('./index.html', self.registration.scope);
  try {
    const daten = await req.formData();
    const datei = daten.getAll('datei').find((d) => d && typeof d === 'object' && d.size > 0);
    if (datei) {
      const cache = await caches.open(GETEILT);
      await cache.put('./geteilt', new Response(datei, { headers: {
        'Content-Type': datei.type || 'application/octet-stream',
        'X-Dateiname': encodeURIComponent(datei.name || 'geteilt.zip'),
      } }));
      ziel.searchParams.set('geteilt', '1');
    } else {
      ziel.searchParams.set('geteilt', 'leer');
    }
  } catch (e) {
    ziel.searchParams.set('geteilt', 'fehler');
  }
  return Response.redirect(ziel.href, 303);
}

// Version auf Anfrage der Seite zurückmelden (für die Versionsanzeige auf der Startseite).
self.addEventListener('message', (event) => {
  if (event.data === 'GET_VERSION' && event.source) {
    event.source.postMessage({ type: 'VERSION', version: CACHE });
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE && k !== GETEILT).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// „Teilen an NFK Doku" (Android, ab v85.16): Android schickt die geteilte Datei per POST an
// ./teilen-empfang (share_target im Manifest). Der Server (GitHub Pages) kann damit nichts
// anfangen – deshalb nimmt der Service Worker sie an, legt sie im eigenen Cache GETEILT ab
// (bleibt beim Versionswechsel erhalten, große ZIPs liegen dort auf dem Datenträger statt im
// Arbeitsspeicher) und öffnet die App mit ?geteilt=1. Die App liest sie dann ein und löscht sie.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/teilen-empfang')) {
    event.respondWith(geteiltAnnehmen(req));
    return;
  }
  if (req.method !== 'GET') return;

  // Seitenaufrufe (Navigation) IMMER zuverlässig bedienen: zuerst index.html aus
  // dem Cache, damit die App auch offline und im installierten Modus sicher startet.
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html')
        .then((cached) => cached || fetch(req))
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Vorlagen-Sammlung und Technikerliste: network-first, damit eine neu hochgeladene Datei
  // ohne App-Update ankommt; offline Fallback auf die zwischengespeicherte Datei.
  const netzZuerst = ['assets/templates.xlsx', 'assets/technikerliste.xlsx']
    .find((pfad) => req.url.indexOf(pfad) !== -1);
  if (netzZuerst) {
    const schluessel = './' + netzZuerst;
    event.respondWith(
      fetch(req.url, { cache: 'reload' })
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            // waitUntil: ohne das kann der Service Worker beendet werden, bevor der
            // Cache-Eintrag geschrieben ist – die Datei fehlte dann offline.
            event.waitUntil(caches.open(CACHE).then((c) => c.put(schluessel, copy)));
          }
          return res;
        })
        .catch(() => caches.match(schluessel))
    );
    return;
  }

  // Übrige Assets: Cache-first, sonst Netzwerk (und nachcachen).
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(req, copy)));
          }
          return res;
        })
        .catch(() => cached);
    })
  );
});
