"use client";

import { useEffect, useState } from "react";
import { useI18n } from "../lib/i18n";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * Tombol "Pasang aplikasi" (PWA). Chrome/Edge/Android memakai `beforeinstallprompt`; iOS Safari tidak punya API ini,
 * jadi ditampilkan petunjuk Bagikan → Tambah ke Layar Utama. Disembunyikan bila sudah berjalan sebagai aplikasi.
 */
export function InstallAppButton() {
  const { l } = useI18n();
  const [prompt, setPrompt] = useState<InstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [installed, setInstalled] = useState(true);
  const [hint, setHint] = useState(false);
  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setInstalled(standalone);
    setIos(/iphone|ipad|ipod/i.test(navigator.userAgent));
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);
  if (installed || (!prompt && !ios)) return null;
  if (prompt)
    return (
      <button
        type="button"
        onClick={async () => {
          await prompt.prompt();
          const choice = await prompt.userChoice;
          if (choice.outcome === "accepted") setInstalled(true);
          setPrompt(null);
        }}
      >
        {l("Pasang aplikasi", "Install app")}
      </button>
    );
  return (
    <>
      <button type="button" className="link" onClick={() => setHint(!hint)}>
        {l("Pasang di layar utama", "Add to home screen")}
      </button>
      {hint && (
        <small className="muted">
          {l(
            "Di Safari: ketuk Bagikan, lalu “Tambah ke Layar Utama”.",
            "In Safari: tap Share, then “Add to Home Screen”.",
          )}
        </small>
      )}
    </>
  );
}
