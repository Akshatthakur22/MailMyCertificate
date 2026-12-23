'use client';

import { useEffect } from 'react';

/**
 * Registers the admin-scoped service worker and captures the
 * beforeinstallprompt event globally so it's available after login.
 */
export function AdminServiceWorker() {
  useEffect(() => {
    // Register admin-scoped service worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/admin/sw.js', { scope: '/admin/' })
        .catch(() => { /* silently fail in dev */ });
    }

    // Capture beforeinstallprompt early (before user logs in)
    // Store it on window so PwaInstallPrompt can access it after auth
    const handler = (e: Event) => {
      e.preventDefault();
      (window as unknown as Record<string, unknown>).__mmcInstallPrompt = e;
    };

    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  return null;
}
