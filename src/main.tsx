// Must run before any dependency (e.g. pdfjs-dist) evaluates: older WebKit
// builds lack the globals those libraries expect.
import './polyfills';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);

/**
 * Auto-recover from a staled service worker. The installed APK/app bundle and
 * the served /sw.js always share the same build id (stamped at build time);
 * if WebView/browser storage still holds cache(s) from an --older-- build
 * (e.g. after updating the app), the outdated SW keeps serving the old shell.
 * In that case: unregister the SW, delete the old caches and reload once so
 * the app always runs the exact code shipped inside the app.
 */
async function recoverStaleServiceWorker() {
  if (!('serviceWorker' in navigator) || !('caches' in window)) return;
  let currentId = '';
  try {
    const raw = await (await fetch('/sw.js', { cache: 'no-store' })).text();
    const match = raw.match(/naon-v1-([a-f0-9]+)/i);
    currentId = match ? match[1] : '';
  } catch {
    return; // cannot tell the current build; leave storage alone
  }
  if (!currentId) return;

  try {
    const keys = await caches.keys();
    if (keys.includes(`naon-v1-${currentId}`)) return; // up to date
    // One recovery attempt per build id and session (guard against loops).
    if (sessionStorage.getItem(`sw-recovered-${currentId}`)) return;
    sessionStorage.setItem(`sw-recovered-${currentId}`, '1');

    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((reg) => reg.unregister()));
    await Promise.all(keys.map((key) => caches.delete(key)));
    window.location.reload();
  } catch (err) {
    console.error('SW staleness recovery failed:', err);
  }
}

// Register the service worker so the app can be installed and launched offline.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    await recoverStaleServiceWorker();
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.error('Service worker registration failed:', err);
    });
  });
}
