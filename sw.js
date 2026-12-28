/* MMA Miszcz: service worker, żeby grę dało się zainstalować na telefonie i uruchomić z ekranu głównego także bez sieci.
 * Strona startowa: zawsze najnowsza z sieci, bez sieci ostatnio otwarta.
 * Pliki gry (assets/): mają skrót w nazwie, więc raz pobrany plik się nie zmienia. Trzymamy je po pierwszym użyciu,
 * żeby zwykła kariera ruszyła bez sieci (wcześniej zapamiętana strona startowa bez plików dawała biały ekran).
 * Najwyżej ASSET_MAX plików: wypadają najdawniej używane, najpierw obrazki (kod gry i style zostają najdłużej),
 * bo przy 260 plikach i ponad 600 obrazkach na wersję wypadały pliki startowe i start bez sieci przestawał działać
 * u najbardziej zaangażowanych graczy (przegląd 1.11). */
const CACHE = 'mma-miszcz-start-v1';
const ASSETS = 'mma-miszcz-assets-v1';
const ASSET_MAX = 700;
const CODE_MAX = 160;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const isCode = (u) => /\.(js|css)$/.test(new URL(u).pathname);
async function trim() {
  const c = await caches.open(ASSETS);
  const keys = await c.keys();
  // kolejność w pamięci = kolejność użycia (trafienie odkłada plik na koniec), więc z przodu są najdawniej używane
  const media = keys.filter((k) => !isCode(k.url));
  const code = keys.filter((k) => isCode(k.url));
  for (const k of media.slice(0, Math.max(0, keys.length - ASSET_MAX))) await c.delete(k);
  for (const k of code.slice(0, Math.max(0, code.length - CODE_MAX))) await c.delete(k);
}

// (25.12) powiadomienie z serwera: „Przypomnij mi jutro”. Przeglądarka wymaga, żeby każde przyjęte od razu pokazać.
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {
    /* pusta albo obca treść: pokazujemy zwykły tekst */
  }
  e.waitUntil(
    self.registration.showNotification(d.title || 'MMA Miszcz', { body: d.body || 'Masz nowe lata do rozegrania.', tag: d.tag || 'gra', icon: '/pwa/icon-192.png', data: { url: d.url } }),
  );
});

// powiadomienie (np. koniec sprawy na mieście): stuknięcie otwiera grę, a przypomnienie od razu właściwą karierę
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data && e.notification.data.url ? new URL(e.notification.data.url, self.registration.scope) : null;
  if (url && url.origin === location.origin) {
    e.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (list) => {
        for (const w of list) {
          try {
            const at = (await w.navigate(url.href)) || w;
            return await at.focus();
          } catch {
            /* tej karty nie da się przestawić: następna albo nowe okno */
          }
        }
        return self.clients.openWindow(url.href);
      }),
    );
    return;
  }
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const w of list) if ('focus' in w) return w.focus();
      return self.clients.openWindow ? self.clients.openWindow(self.registration.scope) : undefined;
    }),
  );
});

/** Plik gry z sieci. W chwili wydania zamiast pliku może przyjść strona HTML, a przeglądarka zapamiętuje ją na 4 godziny (23.12):
 *  wtedy pobieramy jeszcze raz z pominięciem pamięci, chwilę czekając, aż nowa wersja dojdzie. */
async function real(req) {
  let r = await fetch(req);
  for (const ms of [0, 1500, 3000, 5000]) {
    if (!(r.headers.get('content-type') || '').includes('text/html')) break;
    if (ms) await new Promise((ok) => setTimeout(ok, ms));
    r = await fetch(req.url, { cache: 'reload' });
  }
  return r;
}

/** Bez sieci: najświeższa zapamiętana strona spod tego adresu, bez względu na dopisek po „?” (28.12: kto wszedł tylko z linku
 *  z dopiskiem, nie uruchamiał gry z ekranu głównego). Poprzednia wersja trzymała osobno każdy dopisek, stąd wybór po dacie. */
async function lastPage(req) {
  const c = await caches.open(CACHE);
  const at = (r) => Date.parse(r.headers.get('date') || '') || 0;
  const all = await c.matchAll(req.url, { ignoreSearch: true });
  return all.sort((a, b) => at(b) - at(a))[0] || Response.error();
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((r) => {
          // jedna strona na adres, bez dopisków (?utm…, ?kariera=…); strona błędu nie zastępuje dobrej
          if (r.ok) {
            const copy = r.clone();
            caches.open(CACHE).then((c) => c.put(req.url.split(/[?#]/)[0], copy)).catch(() => {});
          }
          return r;
        })
        .catch(() => lastPage(req)),
    );
    return;
  }
  const url = new URL(req.url);
  if (url.origin !== location.origin || !/\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(url.pathname)) return;
  e.respondWith(
    caches.open(ASSETS).then((c) =>
      c.match(req).then(
        (hit) => {
          if (hit) {
            // używany plik idzie na koniec kolejki (wypada ostatni)
            const copy = hit.clone();
            c.delete(req).then(() => c.put(req, copy)).catch(() => {});
            return hit;
          }
          return real(req).then((r) => {
            // tylko prawdziwy plik: brakujący Cloudflare oddaje jako stronę HTML z kodem 200 (tego nie zapamiętujemy)
            const type = r.headers.get('content-type') || '';
            if (r.ok && !type.includes('text/html')) {
              c.put(req, r.clone()).then(trim).catch(() => {});
            }
            return r;
          });
        },
      ),
    ),
  );
});
