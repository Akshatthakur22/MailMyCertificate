'use client';

import { useEffect, useState, useRef } from 'react';
import { Download, X, Smartphone } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface WindowEventMap {
    beforeinstallprompt: BeforeInstallPromptEvent;
  }
  interface Window {
    __mmcInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

const DISMISS_KEY = 'mmc_admin_pwa_dismissed';

/**
 * PWA install prompt for the admin dashboard.
 * 
 * Strategy: We store the beforeinstallprompt event globally on window
 * so it's available even if the event fired before this component mounted
 * (which happens when the user hasn't logged in yet at page load).
 */
export function PwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showBanner, setShowBanner] = useState(false);
  const listenerAddedRef = useRef(false);

  const isStandalone = typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches;

  const isDismissed = (() => {
    if (typeof window === 'undefined') return false;
    try {
      const ts = localStorage.getItem(DISMISS_KEY);
      return !!(ts && Date.now() - parseInt(ts, 10) < 30 * 24 * 60 * 60 * 1000);
    } catch { return false; }
  })();

  useEffect(() => {
    if (isStandalone || isDismissed) return;

    // Check if prompt was already captured globally (fired before login)
    if (window.__mmcInstallPrompt) {
      setDeferredPrompt(window.__mmcInstallPrompt);
      setShowBanner(true);
      return;
    }

    // Listen for it if it hasn't fired yet
    if (!listenerAddedRef.current) {
      listenerAddedRef.current = true;
      const handler = (e: BeforeInstallPromptEvent) => {
        e.preventDefault();
        window.__mmcInstallPrompt = e;
        setDeferredPrompt(e);
        setShowBanner(true);
      };
      window.addEventListener('beforeinstallprompt', handler);
      return () => window.removeEventListener('beforeinstallprompt', handler);
    }
  }, [isStandalone, isDismissed]);

  const handleInstall = async () => {
    const prompt = deferredPrompt || window.__mmcInstallPrompt;
    if (!prompt) return;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === 'accepted') {
      setShowBanner(false);
      window.__mmcInstallPrompt = null;
    }
    setDeferredPrompt(null);
  };

  const handleDismiss = () => {
    setShowBanner(false);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch { /* ignore */ }
  };

  // Always show a manual install button in the header (even without beforeinstallprompt)
  // The floating banner only shows when the browser event has fired
  if (isStandalone) return null;

  return (
    <>
      {/* Floating banner — appears when beforeinstallprompt is available */}
      {showBanner && !isDismissed && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-4 sm:w-80 z-50 animate-fade-in-up">
          <div className="bg-foreground text-background rounded-xl p-4 shadow-xl flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-accent flex items-center justify-center shrink-0">
              <Download size={16} className="text-white" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium mb-0.5">Install Admin App</p>
              <p className="text-xs opacity-70 mb-3">Opens directly to the dashboard from your home screen.</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleInstall}
                  className="px-3 py-1.5 rounded-lg bg-accent text-white text-xs font-medium hover:opacity-90 transition-opacity"
                >
                  Install
                </button>
                <button
                  onClick={handleDismiss}
                  className="px-3 py-1.5 rounded-lg bg-white/10 text-xs font-medium hover:bg-white/20 transition-colors"
                >
                  Not now
                </button>
              </div>
            </div>
            <button onClick={handleDismiss} className="opacity-50 hover:opacity-100 transition-opacity shrink-0" aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Static install button in dashboard header area (always visible) */}
      {!showBanner && (
        <button
          onClick={handleInstall}
          disabled={!deferredPrompt && !window.__mmcInstallPrompt}
          className="fixed bottom-4 right-4 z-50 flex items-center gap-2 px-4 py-2.5 rounded-xl bg-muted border border-border text-sm font-medium text-foreground hover:border-accent transition-colors disabled:opacity-40 disabled:cursor-not-allowed shadow-sm"
          title={!deferredPrompt ? 'Install not available (requires HTTPS + Chrome/Edge)' : 'Install as app'}
        >
          <Smartphone size={15} />
          <span className="hidden sm:inline">Install App</span>
        </button>
      )}
    </>
  );
}
