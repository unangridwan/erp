"use client";

import { useEffect } from "react";
import { registerServiceWorker } from "../lib/service-worker";

/** Pasang service worker sekali setelah halaman dimuat (PWA: bisa dipasang & cangkang offline). */
export function ServiceWorkerRegister() {
  useEffect(() => {
    const run = () => void registerServiceWorker().catch(() => undefined);
    if (document.readyState === "complete") run();
    else {
      window.addEventListener("load", run, { once: true });
      return () => window.removeEventListener("load", run);
    }
  }, []);
  return null;
}
