"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { APP_AREAS, appPins, railApps, toggleAppPin, type App } from "../../lib/apps";
import { useI18n } from "../../lib/i18n";
import { AppIcon } from "../app-icon";
import { useNavPrefsVersion } from "./use-nav-prefs";

/**
 * Peluncur "Semua aplikasi": grid ikon per area (Penjualan, Operasi, Keuangan, SDM, …) dengan pencarian.
 * Tiap aplikasi bisa disematkan ke rel ikon. Esc / klik di luar menutup; Enter membuka hasil pertama.
 */
export function AppLauncher({
  apps,
  current,
  onClose,
}: {
  apps: App[];
  current?: string;
  onClose: () => void;
}) {
  const { tx, l } = useI18n();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const prefs = useNavPrefsVersion();
  const pinned = useMemo(() => new Set(railApps(apps, appPins()).map((a) => a.id)), [apps, prefs]);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const q = query.trim().toLowerCase();
  const shown = apps.filter(
    (a) => !q || tx(a.name).toLowerCase().includes(q) || a.name.id.toLowerCase().includes(q),
  );

  return (
    <div className="launcher-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="launcher" role="dialog" aria-modal="true" aria-label={l("Semua aplikasi", "All apps")}>
        <input
          ref={inputRef}
          type="search"
          className="launcher-search"
          value={query}
          placeholder={l("Cari aplikasi…", "Search apps…")}
          aria-label={l("Cari aplikasi", "Search apps")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && shown[0]) {
              router.push(shown[0].home);
              onClose();
            }
          }}
        />
        <div className="launcher-body">
          {shown.length === 0 && (
            <p className="muted">{l("Tidak ada aplikasi yang cocok.", "No matching app.")}</p>
          )}
          {APP_AREAS.map((area) => {
            const list = shown.filter((a) => a.area === area.id);
            if (!list.length) return null;
            return (
              <section key={area.id} className="launcher-area">
                <h3>{tx(area.label)}</h3>
                <div className="launcher-grid">
                  {list.map((a) => {
                    const isPinned = pinned.has(a.id);
                    return (
                      <div key={a.id} className={`launcher-tile${a.id === current ? " current" : ""}`}>
                        <Link href={a.home} onClick={onClose}>
                          <AppIcon id={a.id} size={40} />
                          <span>{tx(a.name)}</span>
                        </Link>
                        <button
                          type="button"
                          className={`launcher-pin${isPinned ? " on" : ""}`}
                          aria-pressed={isPinned}
                          aria-label={
                            isPinned
                              ? l(`Lepas ${a.name.id} dari rel`, `Unpin ${a.name.en}`)
                              : l(`Sematkan ${a.name.id} ke rel`, `Pin ${a.name.en}`)
                          }
                          title={isPinned ? l("Lepas dari rel", "Unpin") : l("Sematkan ke rel", "Pin")}
                          onClick={() => toggleAppPin(apps, a.id)}
                        >
                          {isPinned ? "★" : "☆"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
