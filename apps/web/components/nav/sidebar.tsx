"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { session, type Me } from "../../lib/api";
import {
  activeTrail,
  appPins,
  isTrailingGroup,
  menuPins,
  railApps,
  toggleMenuPin,
  visibleApps,
  visibleMenu,
  type App,
  type MenuGroup,
  type MenuLink,
} from "../../lib/apps";
import { useI18n } from "../../lib/i18n";
import { can } from "../../lib/resources";
import { useFavorites, useRecent } from "../../lib/recent";
import { AppIcon, AppsGlyph } from "../app-icon";
import { AppLauncher } from "./app-launcher";
import { ProjectTreeNav } from "./project-tree";
import { useNavPrefsVersion } from "./use-nav-prefs";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

const OPEN_KEY = "erp.menuOpen";
function readOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

/**
 * Navigasi kiri dua tingkat:
 * - rel ikon: beranda, aplikasi yang disematkan/sering dibuka, "Semua aplikasi", pengaturan;
 * - panel: hanya menu aplikasi aktif (saring, sematan, grup harian, lalu Laporan & Konfigurasi di bawah).
 * Di layar sempit menjadi laci yang dibuka tombol ☰ di bilah atas.
 */
export function Sidebar({
  me,
  app,
  open,
  onClose,
  collapsed = false,
  onToggleCollapse,
}: {
  me: Me;
  app: App | null;
  open: boolean;
  onClose: () => void;
  /** Mode ringkas (desktop): hanya rel ikon; panel muncul melayang saat disorot. */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const params = useSearchParams();
  const search = useMemo(() => new URLSearchParams(params.toString()), [params]);
  const { tx, l } = useI18n();
  const asideRef = useRef<HTMLElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const prefs = useNavPrefsVersion();
  const [launcher, setLauncher] = useState(false);
  const [query, setQuery] = useState("");

  // Laci di layar sempit: fokus masuk ke menu saat dibuka, Esc menutup (aksesibilitas keyboard).
  useEffect(() => {
    if (!open) return;
    asideRef.current?.querySelector<HTMLElement>(".side-panel a[href]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !launcher) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, launcher]);

  useEffect(() => setQuery(""), [app?.id]);

  const apps = useMemo(() => visibleApps(me), [me]);
  const rail = useMemo(() => railApps(apps, appPins()), [apps, prefs]);
  const settingsApp = apps.find((a) => a.id === "settings");
  const railList = rail.filter((a) => a.id !== "settings");
  // Aplikasi aktif yang tidak disematkan tetap tampil di rel agar pengguna tahu sedang di mana.
  const extra = app && !railList.some((a) => a.id === app.id) && app.id !== "settings" ? app : null;

  const menu = useMemo(() => (app ? visibleMenu(me, app) : []), [me, app]);
  const trail = activeTrail(menu, pathname, search);
  const active = (it: MenuLink) => trail?.link === it;
  const daily = menu.filter((e) => !isTrailingGroup(e));
  const trailing = menu.filter(isTrailingGroup) as MenuGroup[];
  const allLinks = menu.flatMap((e): { it: MenuLink; group?: MenuGroup }[] =>
    "items" in e ? e.items.map((it) => ({ it, group: e })) : [{ it: e }],
  );
  const pinnedHrefs = useMemo(() => (app ? menuPins(app.id) : []), [app, prefs]);
  const pinned = pinnedHrefs
    .map((h) => allLinks.find((x) => x.it.href === h)?.it)
    .filter((x): x is MenuLink => !!x);

  // Grup terbuka: pilihan pengguna diingat per aplikasi; bawaannya hanya grup berisi halaman aktif.
  const [openState, setOpenState] = useState<Record<string, boolean>>({});
  useEffect(() => setOpenState(readOpen()), []);
  const groupKey = (g: MenuGroup) => `${app?.id}:${g.label.id}`;
  const groupOpen = (g: MenuGroup, i: number) => {
    if (trail?.group === g) return true;
    const key = groupKey(g);
    if (key in openState) return openState[key]!;
    return !trail && i === 0 && !isTrailingGroup(g);
  };
  const toggleGroup = (g: MenuGroup, i: number) => {
    const next = { ...openState, [groupKey(g)]: !groupOpen(g, i) };
    setOpenState(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(next));
    } catch {
      // diabaikan
    }
  };

  const navRef = useRef<HTMLElement>(null);
  // Halaman aktif selalu terlihat di panel.
  useEffect(() => {
    navRef.current?.querySelector(".side-link.active")?.scrollIntoView({ block: "nearest" });
  }, [pathname, app?.id]);

  const q = query.trim().toLowerCase();
  const results = q
    ? allLinks.filter(
        ({ it, group }) =>
          tx(it.label).toLowerCase().includes(q) ||
          it.label.id.toLowerCase().includes(q) ||
          (group && tx(group.label).toLowerCase().includes(q)),
      )
    : [];

  const item = (it: MenuLink, hint?: ReactNode) => {
    const isPinned = pinnedHrefs.includes(it.href);
    return (
      <div key={it.href + it.label.id} className="side-row">
        <Link
          href={it.href}
          className={`side-link${active(it) ? " active" : ""}`}
          aria-current={active(it) ? "page" : undefined}
        >
          {tx(it.label)}
          {hint}
        </Link>
        {app && (
          <button
            type="button"
            className={`side-pin${isPinned ? " on" : ""}`}
            aria-pressed={isPinned}
            aria-label={
              isPinned
                ? l(`Lepas sematan ${it.label.id}`, `Unpin ${it.label.en}`)
                : l(`Sematkan ${it.label.id}`, `Pin ${it.label.en}`)
            }
            title={isPinned ? l("Lepas sematan", "Unpin") : l("Sematkan ke atas", "Pin to top")}
            onClick={() => toggleMenuPin(app.id, it.href)}
          >
            {isPinned ? "★" : "☆"}
          </button>
        )}
      </div>
    );
  };

  const group = (g: MenuGroup, i: number) => {
    const isOpen = groupOpen(g, i);
    return (
      <div key={g.label.id} className="side-group">
        <button
          type="button"
          className="side-group-toggle"
          aria-expanded={isOpen}
          onClick={() => toggleGroup(g, i)}
        >
          <span>{tx(g.label)}</span>
          <span className="side-caret" aria-hidden>
            ▸
          </span>
        </button>
        {isOpen && (
          <div className="side-group-items">
            {g.items.map((it, j) => (
              <Fragment key={it.href + it.label.id}>
                {it.section && it.section.id !== g.items[j - 1]?.section?.id && (
                  <div className="side-section">{tx(it.section)}</div>
                )}
                {item(it)}
              </Fragment>
            ))}
          </div>
        )}
      </div>
    );
  };

  const company = me.companies.find((c) => c.id === me.activeCompanyId)?.name ?? "ERP";
  const railLink = (a: App) => {
    const current = a.id === app?.id;
    return (
      <Link
        key={a.id}
        href={a.home}
        className={`rail-btn${current ? " current" : ""}`}
        aria-current={current ? "true" : undefined}
        aria-label={tx(a.name)}
        data-tip={tx(a.name)}
      >
        <AppIcon id={a.id} size={24} />
      </Link>
    );
  };
  const closeLauncher = useCallback(() => setLauncher(false), []);

  return (
    <>
      <aside
        ref={asideRef}
        id="main-nav"
        className={`sidebar${open ? " open" : ""}`}
        aria-label={l("Navigasi utama", "Main navigation")}
      >
        <nav className="side-rail" aria-label={l("Aplikasi", "Apps")}>
          <Link href="/" className="rail-logo" aria-label={company} data-tip={company}>
            {initials(company)}
          </Link>
          <Link
            href="/"
            className={`rail-btn${pathname === "/" ? " current" : ""}`}
            aria-current={pathname === "/" ? "page" : undefined}
            aria-label={l("Beranda", "Home")}
            data-tip={l("Beranda", "Home")}
          >
            <HomeGlyph />
          </Link>
          <div className="rail-sep" />
          <div className="rail-apps">
            {railList.map(railLink)}
            {extra && railLink(extra)}
          </div>
          <button
            type="button"
            className={`rail-btn rail-all${launcher ? " current" : ""}`}
            aria-label={l("Semua aplikasi", "All apps")}
            aria-haspopup="dialog"
            aria-expanded={launcher}
            data-tip={l("Semua aplikasi", "All apps")}
            onClick={() => setLauncher((v) => !v)}
          >
            <AppsGlyph />
          </button>
          <div className="rail-fill" />
          {settingsApp && railLink(settingsApp)}
          {onToggleCollapse && (
            <button
              type="button"
              className="rail-btn rail-collapse"
              onClick={onToggleCollapse}
              aria-expanded={!collapsed}
              aria-label={collapsed ? l("Tampilkan menu", "Show menu") : l("Sembunyikan menu", "Hide menu")}
              data-tip={`${collapsed ? l("Tampilkan menu", "Show menu") : l("Sembunyikan menu", "Hide menu")} (Ctrl+\\)`}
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
                <path
                  d={collapsed ? "M6 6l6 6-6 6M13 6l6 6-6 6" : "M18 6l-6 6 6 6M11 6l-6 6 6 6"}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
        </nav>

        <div className="side-panel">
          <div className="side-head">
            <span className="side-title">{app ? tx(app.name) : l("Beranda", "Home")}</span>
            <button
              type="button"
              className="side-close"
              aria-label={l("Tutup menu", "Close menu")}
              onClick={onClose}
            >
              ×
            </button>
          </div>
          {me.companies.length > 1 && (
            <label className="side-company">
              <span className="sr-only">{l("Perusahaan aktif", "Active company")}</span>
              <select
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
            </label>
          )}
          {app && allLinks.length > 6 && (
            <div className="side-filter">
              <input
                ref={filterRef}
                type="search"
                value={query}
                placeholder={l("Saring menu…", "Filter menu…")}
                aria-label={l("Saring menu", "Filter menu")}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && results[0]) {
                    router.push(results[0].it.href);
                    setQuery("");
                  }
                  if (e.key === "Escape") setQuery("");
                }}
              />
            </div>
          )}
          <nav className="side-nav" ref={navRef} aria-label={l("Menu aplikasi", "App menu")}>
            {!app ? (
              <HomePanel />
            ) : q ? (
              results.length === 0 ? (
                <p className="side-empty">{l("Tidak ada menu yang cocok.", "No matching menu.")}</p>
              ) : (
                <div className="side-group-items">
                  {results.map(({ it, group: g }) =>
                    item(it, g ? <span className="side-hint">{tx(g.label)}</span> : undefined),
                  )}
                </div>
              )
            ) : (
              <>
                {pinned.length > 0 && (
                  <div className="side-group side-pinned">
                    <div className="side-group-label">★ {l("Disematkan", "Pinned")}</div>
                    <div className="side-group-items">{pinned.map((it) => item(it))}</div>
                  </div>
                )}
                {daily.map((entry, i) => ("items" in entry ? group(entry, i) : item(entry)))}
                {trailing.length > 0 && (
                  <>
                    <div className="side-divider" />
                    {trailing.map((g) => group(g, daily.length + 1))}
                  </>
                )}
              </>
            )}
            {app?.id === "project" && can(me.permissions, "project.read") && <ProjectTreeNav query={query} />}
          </nav>
        </div>
      </aside>
      {open && <div className="side-backdrop" onClick={onClose} aria-hidden />}
      {launcher && <AppLauncher apps={apps} current={app?.id} onClose={closeLauncher} />}
    </>
  );
}

/** Panel di Beranda: favorit & data yang terakhir dibuka. */
function HomePanel() {
  const { l } = useI18n();
  const favorites = useFavorites();
  const recent = useRecent().filter((r) => !favorites.some((f) => f.href === r.href));
  const list = (items: typeof favorites) =>
    items.slice(0, 10).map((r) => (
      <div key={r.href} className="side-row">
        <Link href={r.href} className="side-link">
          {r.title}
          {r.kind && <span className="side-hint">{r.kind}</span>}
        </Link>
      </div>
    ));
  return (
    <>
      {favorites.length > 0 && (
        <div className="side-group">
          <div className="side-group-label">★ {l("Favorit", "Favorites")}</div>
          <div className="side-group-items">{list(favorites)}</div>
        </div>
      )}
      <div className="side-group">
        <div className="side-group-label">{l("Terakhir dibuka", "Recently opened")}</div>
        {recent.length ? (
          <div className="side-group-items">{list(recent)}</div>
        ) : (
          <p className="side-empty">
            {l(
              "Pilih aplikasi di kiri atau tombol ⋯ untuk melihat semua aplikasi.",
              "Pick an app on the left or the ⋯ button to see all apps.",
            )}
          </p>
        )}
      </div>
    </>
  );
}

export function HomeGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M3 11l9-7 9 7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 10v10h5v-6h4v6h5V10" strokeLinejoin="round" />
    </svg>
  );
}
