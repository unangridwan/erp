/** URL service worker: di development memakai `?dev=1` agar SW tidak menyimpan cache (kode tidak basi). */
export const SW_URL = process.env.NODE_ENV === "development" ? "/sw.js?dev=1" : "/sw.js";

/** Daftarkan service worker ERP (PWA + push); satu titik pendaftaran untuk seluruh aplikasi. */
export async function registerServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return undefined;
  return navigator.serviceWorker.register(SW_URL);
}
