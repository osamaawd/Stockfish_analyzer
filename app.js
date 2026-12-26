// Only pages saved by an older version still ask for this file. Clear that old copy and open the current version.
(async () => {
  try { for (const k of await caches.keys()) if (k.startsWith('sfa-')) await caches.delete(k); } catch (e) {}
  try { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.unregister(); } catch (e) {}
  const s = document.getElementById('status');
  if (/[?&]v=10/.test(location.search)) { if (s) s.textContent = 'Close and reopen to update'; return; }
  if (s) s.textContent = 'Updating…';
  location.replace('./?v=10');
})();
