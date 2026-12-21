/* Service worker registration and update prompt. */
(() => {
  'use strict';

  if (!('serviceWorker' in navigator)) return;

  let refreshing = false;

  function showUpdatePrompt(worker) {
    if (document.querySelector('#pwaUpdateBar')) return;
    const bar = document.createElement('div');
    bar.id = 'pwaUpdateBar';
    bar.className = 'pwa-update-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = `
      <span>Flowday 有新版本可用。</span>
      <button type="button" class="pwa-update-button">刷新更新</button>
      <button type="button" class="pwa-dismiss-button" aria-label="稍后提醒">×</button>
    `;
    document.body.append(bar);

    bar.querySelector('.pwa-update-button').addEventListener('click', () => {
      worker.postMessage({ type: 'SKIP_WAITING' });
    });
    bar.querySelector('.pwa-dismiss-button').addEventListener('click', () => bar.remove());
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener('load', async () => {
    try {
      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      if (registration.waiting && navigator.serviceWorker.controller) {
        showUpdatePrompt(registration.waiting);
      }

      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdatePrompt(worker);
          }
        });
      });
    } catch (error) {
      // PWA is progressive enhancement; do not break the board if SW registration fails.
      console.warn('Service Worker registration failed', error);
    }
  });
})();
