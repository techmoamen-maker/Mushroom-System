/// <reference lib="webworker" />

/**
 * The offline app shell (PRD §16.1). This file caches what the screen needs to draw, and nothing else:
 * every request that carries a write, or the server's answer to a read, is left on the network so the
 * outbox in `src/lib/data/outbox.ts` stays the only path a money record takes to the backend. Caching an
 * `/api` response would let a stale balance render as fact.
 */

// Bump on every shell release: activate() deletes every cache whose name differs,
// so an old worker cannot keep serving a previous build's shell.
const CACHE = 'mushroom-shell-v5'

/** Same-origin, unhashed files the shell cannot draw without. */
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/mushroom-badge-64.png', '/fonts/Cairo-Variable.woff2']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.all(SHELL.map((path) => cache.add(path).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

/**
 * A hashed build asset is content-addressed, so serving it from the cache is never stale. `index.html` is
 * not hashed, so navigations try the network first and only fall back to the cached shell when there is no
 * connection — that is what makes an offline reload work without pinning users to an old build.
 */
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') {
    return
  }
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api')) {
    return
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          void caches.open(CACHE).then((cache) => cache.put('/index.html', copy))
          return response
        })
        .catch(async () => {
          const cache = await caches.open(CACHE)
          const cached = (await cache.match('/index.html')) ?? (await cache.match('/'))
          return cached ?? Response.error()
        }),
    )
    return
  }

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request)
      if (cached !== undefined) {
        return cached
      }
      const response = await fetch(request)
      if (response.ok && response.type === 'basic') {
        const copy = response.clone()
        void cache.put(request, copy)
      }
      return response
    }),
  )
})
