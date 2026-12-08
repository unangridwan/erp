"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { session, type Me } from "../lib/api";
import { activeTrail, visibleMenu, type App } from "../lib/apps";
import { useI18n } from "../lib/i18n";
import { useTheme, useThemeLabels } from "../lib/theme";
import { AppIcon } from "./app-icon";
import { openCommandPalette } from "./command-palette";
import { NotificationBell } from "./notification-bell";
import { TimerWidget } from "./project/timer";

/** Tutup dropdown saat klik di luar elemen, menekan Esc, atau setelah navigasi. */
function useDropdown() {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const pathname = usePathname();
  useEffect(() => setOpen(null), [pathname]);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return { open, setOpen, ref };
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** Bilah atas: tombol menu (layar sempit), judul aplikasi aktif, pencarian, perusahaan, notifikasi, profil. */
export function Navbar({
  me,
  app,
  onMenu,
  menuOpen = false,
}: {
  me: Me;
  app: App | null;
  onMenu: () => void;
  menuOpen?: boolean;
}) {
  const router = useRouter();
  const { l, locale, setLocale } = useI18n();
  const [theme, setTheme] = useTheme();
  const themeLabels = useThemeLabels();
  const { open, setOpen, ref } = useDropdown();
  const toggle = (key: string) => setOpen(open === key ? null : key);
  return (
    <header className="topbar" ref={ref}>
      <button
        type="button"
        className="top-burger"
        aria-label={l("Buka menu", "Open menu")}
        aria-expanded={menuOpen}
        aria-controls="main-nav"
        onClick={onMenu}
      >
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
        </svg>
      </button>
      <nav className="top-title" aria-label={l("Lokasi halaman", "Breadcrumb")}>
        {app ? (
          <Suspense fallback={<AppCrumb app={app} />}>
            <Breadcrumb me={me} app={app} />
          </Suspense>
        ) : (
          <Link href="/">{l("Beranda", "Home")}</Link>
        )}
      </nav>
      <button
        type="button"
        className="top-search"
        onClick={openCommandPalette}
        title={l("Cari menu & data (Ctrl+K)", "Search menus & records (Ctrl+K)")}
        aria-label={l("Cari", "Search")}
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
        </svg>
        <span className="top-search-label">{l("Cari menu, data, dokumen…", "Search menus, records…")}</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="top-right">
        {me.companies.length > 1 ? (
          <select
            className="top-company"
            aria-label={l("Perusahaan aktif", "Active company")}
            value={me.activeCompanyId}
            onChange={(e) => {
              session.setCompanyId(e.target.value);
              window.location.reload();
            }}
          >
            {me.companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        ) : null}
        <TimerWidget />
        <NotificationBell />
        <div className="nav-dropdown nav-user">
          <button
            className="avatar"
            title={me.name}
            aria-label={l("Menu akun", "Account menu")}
            aria-expanded={open === "user"}
            onClick={() => toggle("user")}
          >
            {initials(me.name)}
          </button>
          {open === "user" && (
            <div className="nav-items right">
              <div className="nav-user-head">
                <strong>{me.name}</strong>
                <span className="muted small">{me.email}</span>
              </div>
              <Link href="/settings/security">{l("Keamanan & sesi", "Security & sessions")}</Link>
              <button className="nav-item" onClick={() => setLocale(locale === "id" ? "en" : "id")}>
                {locale === "id" ? "English" : "Bahasa Indonesia"}
              </button>
              <div className="nav-theme" role="group" aria-label={l("Tema", "Theme")}>
                {(["light", "dark", "system"] as const).map((t) => (
                  <button
                    key={t}
                    className={theme === t ? "active" : ""}
                    aria-pressed={theme === t}
                    onClick={() => setTheme(t)}
                  >
                    {themeLabels[t]}
                  </button>
                ))}
              </div>
              <button
                className="nav-item"
                onClick={async () => {
                  await session.logout();
                  router.replace("/login");
                }}
              >
                {l("Keluar", "Log out")}
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function AppCrumb({ app }: { app: App }) {
  const { tx } = useI18n();
  return (
    <Link href={app.home}>
      <AppIcon id={app.id} size={20} />
      <span>{tx(app.name)}</span>
    </Link>
  );
}

/** Breadcrumb bilah atas: Aplikasi › Grup › Halaman (dari tautan menu yang aktif). */
function Breadcrumb({ me, app }: { me: Me; app: App }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { tx } = useI18n();
  const trail = activeTrail(visibleMenu(me, app), pathname, new URLSearchParams(params.toString()));
  const page = trail && tx(trail.link.label) !== tx(app.name) ? trail.link : null;
  return (
    <>
      <AppCrumb app={app} />
      {trail?.group && (
        <span className="crumb-mid">
          <span className="crumb-sep">›</span>
          <span className="crumb-text">{tx(trail.group.label)}</span>
        </span>
      )}
      {page && (
        <span className="crumb-page">
          <span className="crumb-sep">›</span>
          {pathname === page.href.split("?")[0] ? (
            <span className="crumb-text">{tx(page.label)}</span>
          ) : (
            <Link href={page.href} className="crumb-text">
              {tx(page.label)}
            </Link>
          )}
        </span>
      )}
    </>
  );
}
