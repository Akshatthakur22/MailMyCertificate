/**
 * Admin-scoped Service Worker
 * Scope: /admin/*
 * 
 * Lightweight — caches the admin shell for offline access.
 * Does NOT interfere with the public website's service worker.
 */

const CACHE_NAME = 'mmc-admin-v1';
const SHELL_URLS = [
  '/admin',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_URLS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Only handle navigation requests within /admin scope
  if (event.request.mode === 'navigate' && new URL(event.request.url).pathname.startsWith('/admin')) {
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/admin'))
    );
  }
});
