/* Local app shell only: no API responses, chat, credentials, or files in Cache Storage. */
const PREFIX = 'modeagent-static-';
const CACHE = PREFIX + 'v1';
const SHELL = new Map([
  ['/', 'text/html'],
  ['/app.css', 'text/css'],
  ['/app.js', 'javascript'],
  ['/manifest.webmanifest', 'application/manifest+json'],
  ['/icons/modeagent-192.png', 'image/png'],
  ['/icons/modeagent-512.png', 'image/png'],
  ['/icons/modeagent-maskable-512.png', 'image/png'],
]);

function readPublicShell(path) {
  return fetch(path, {credentials:'omit', cache:'no-store', mode:'same-origin', redirect:'error'});
}

function isShellResponse(path, response) {
  return response.status === 200 && response.url === new URL(path, self.location.origin).href &&
    (response.headers.get('Content-Type') ?? '').split(';')[0].includes(SHELL.get(path));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const path of SHELL.keys()) {
      const res = await readPublicShell(path);
      if (!isShellResponse(path, res)) throw new Error('Invalid static shell: ' + path);
      await cache.put(path, res);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || req.headers.has('Range') || url.origin !== self.location.origin ||
      url.search || !SHELL.has(url.pathname)) return;
  const path = url.pathname;
  const live = readPublicShell(path);
  event.waitUntil(live.then(async res => {
    if (isShellResponse(path, res)) {
      const copy = res.clone();
      const cache = await caches.open(CACHE);
      await cache.put(path, copy);
    }
  }).catch(() => {}));
  event.respondWith(live.catch(async () => {
    const cache = await caches.open(CACHE);
    return (await cache.match(path)) ?? Response.error();
  }));
});
