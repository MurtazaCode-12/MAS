import { isTauriRuntime } from './printer-config';

export function shouldRegisterServiceWorker(env?: {
  isTauri?: boolean;
  protocol?: string;
  hostname?: string;
}): boolean {
  const isTauri = env?.isTauri ?? isTauriRuntime();
  if (isTauri) return false;

  const protocol =
    env?.protocol ?? (typeof window !== 'undefined' ? window.location.protocol : '');
  const hostname =
    env?.hostname ?? (typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '');

  if (protocol !== 'https:') return false;
  if (!hostname || hostname === 'localhost' || hostname === '127.0.0.1') return false;
  return true;
}

export function registerOfflineServiceWorker(): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;

  if (!shouldRegisterServiceWorker()) {
    // Ensure dev (http://localhost:3000) & Tauri Desktop never keep stale service workers
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        for (const r of regs) {
          void r.unregister();
        }
      })
      .catch(() => undefined);
    return;
  }

  const doRegister = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((err) => {
        console.warn('[MAS PWA] Service worker registration notice:', err);
      });
  };

  if (document.readyState === 'complete') {
    doRegister();
  } else {
    window.addEventListener('load', doRegister, { once: true });
  }
}
