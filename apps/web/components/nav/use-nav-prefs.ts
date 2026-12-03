"use client";

import { useEffect, useState } from "react";

/** Versi preferensi navigasi (sematan aplikasi/menu); naik setiap kali berubah di tab ini atau tab lain. */
export function useNavPrefsVersion() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    const onStorage = (e: StorageEvent) => {
      if (e.key?.startsWith("erp.")) bump();
    };
    window.addEventListener("erp:nav-prefs", bump);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("erp:nav-prefs", bump);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return version;
}
