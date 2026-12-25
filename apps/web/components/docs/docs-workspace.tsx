"use client";

import type { DocNode } from "@erp/shared";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, latest } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { Chatter } from "../chatter";
import { ask, Modal, toast } from "../feedback";
import { errorText } from "../project/common";
import type { DocPage, PageSummary, TreePage } from "./api";
import { PageTree } from "./page-tree";

const DocEditor = dynamic(() => import("./doc-editor"), {
  ssr: false,
  loading: () => <div className="doc-editor-loading muted">…</div>,
});

const ICONS = [
  "📄",
  "📘",
  "📋",
  "🗓️",
  "📐",
  "🔁",
  "💡",
  "✅",
  "🚀",
  "📊",
  "🧭",
  "🛠️",
  "📣",
  "🎯",
  "🤝",
  "⚙️",
  "🧾",
  "📦",
];

type HrefOf = (id: string) => string;
interface Templates {
  builtin: { key: string; label: [string, string]; icon: string }[];
  pages: { id: string; title: string; icon: string | null; projectId: string | null }[];
}

const fmtTime = (iso: string, locale: string) =>
  new Date(iso).toLocaleString(locale === "en" ? "en-GB" : "id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  });

/**
 * Ruang Docs: pohon halaman di kiri, halaman (editor) di kanan. `projectId` = halaman proyek (tab Dokumen proyek);
 * tanpa itu = wiki perusahaan (`/docs`). Halaman proyek yang dibuka dari `/docs/[id]` menampilkan pohon proyeknya.
 */
export function DocsWorkspace({
  projectId,
  spaceId,
  pageId: initialPage,
}: {
  projectId?: string;
  /** Halaman milik ruang kerja (tab Dokumen ruang). */
  spaceId?: string;
  pageId?: string | null;
}) {
  const { l } = useI18n();
  const router = useRouter();
  const embedded = !!projectId || !!spaceId;
  const [pageId, setPageId] = useState<string | null>(initialPage ?? null);
  const [scope, setScope] = useState<string | null>(projectId ?? null);
  const [space, setSpace] = useState<string | null>(spaceId ?? null);
  const [tree, setTree] = useState<TreePage[] | null>(null);
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(null);
  const [archived, setArchived] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => setPageId(initialPage ?? null), [initialPage]);

  const hrefOf: HrefOf = useCallback(
    (id) =>
      projectId
        ? `/projects/${projectId}?tab=docs&page=${id}`
        : spaceId
          ? `/projects/spaces/${spaceId}?tab=docs&page=${id}`
          : `/docs/${id}`,
    [projectId, spaceId],
  );
  const open = useCallback(
    (id: string | null) => {
      setMenuOpen(false);
      if (embedded) {
        setPageId(id);
        const url = new URL(window.location.href);
        if (id) url.searchParams.set("page", id);
        else url.searchParams.delete("page");
        window.history.replaceState(null, "", url.toString());
      } else router.push(id ? `/docs/${id}` : "/docs");
    },
    [embedded, router],
  );

  const loadTree = useCallback(async () => {
    const q = new URLSearchParams();
    if (scope) q.set("projectId", scope);
    else if (space) q.set("spaceId", space);
    if (archived) q.set("archived", "1");
    try {
      setTree(await latest("docs/docs-workspace", api<TreePage[]>(`/docs/pages?${q}`)));
    } catch (e) {
      toast.error(errorText(e));
      setTree([]);
    }
  }, [scope, space, archived]);
  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const create = async (input: { parentId: string | null; template?: string; fromPageId?: string }) => {
    try {
      const p = await api<{ id: string }>("/docs/pages", {
        method: "POST",
        body: {
          title: "",
          parentId: input.parentId,
          projectId: input.parentId ? undefined : scope,
          spaceId: input.parentId || scope ? undefined : space,
          template: input.template,
          fromPageId: input.fromPageId,
        },
      });
      setCreating(null);
      setArchived(false);
      await loadTree();
      open(p.id);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const move = async (id: string, parentId: string | null, index: number) => {
    try {
      await api(`/docs/pages/${id}/move`, { method: "POST", body: { parentId, index } });
    } catch (e) {
      toast.error(errorText(e));
    }
    await loadTree();
  };

  const favorites = (tree ?? []).filter((p) => p.favorite && !archived);

  return (
    <div className={`docs-shell${embedded ? " embedded" : ""}`}>
      <aside className={`docs-side${menuOpen ? " open" : ""}`} aria-label={l("Daftar halaman", "Page list")}>
        <div className="docs-side-head">
          {scope && !embedded ? (
            <Link href={`/projects/${scope}?tab=docs`} className="small">
              ← {l("Dokumen proyek", "Project docs")}
            </Link>
          ) : space && !embedded ? (
            <Link href={`/projects/spaces/${space}?tab=docs`} className="small">
              ← {l("Dokumen ruang", "Space docs")}
            </Link>
          ) : (
            !embedded && (
              <Link href="/docs" className="small">
                {l("Beranda Docs", "Docs home")}
              </Link>
            )
          )}
          <button type="button" className="primary small" onClick={() => setCreating({ parentId: null })}>
            ＋ {l("Halaman", "Page")}
          </button>
        </div>
        <input
          type="search"
          className="docs-filter"
          placeholder={l("Saring judul…", "Filter titles…")}
          aria-label={l("Saring judul halaman", "Filter page titles")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {favorites.length > 0 && !filter && (
          <section className="docs-side-section">
            <h3>★ {l("Favorit", "Favorites")}</h3>
            <ul className="doc-tree flat">
              {favorites.map((p) => (
                <li key={p.id}>
                  <a
                    href={hrefOf(p.id)}
                    className={`doc-tree-row${p.id === pageId ? " active" : ""}`}
                    onClick={(e) => {
                      e.preventDefault();
                      open(p.id);
                    }}
                  >
                    <span aria-hidden>{p.icon ?? "📄"}</span>
                    <span className="doc-tree-title">{p.title || l("Tanpa judul", "Untitled")}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="docs-side-section">
          <h3>{archived ? `🗑 ${l("Arsip", "Archive")}` : l("Halaman", "Pages")}</h3>
          {tree === null ? (
            <p className="muted small">{l("Memuat…", "Loading…")}</p>
          ) : tree.length === 0 ? (
            <p className="muted small">
              {archived
                ? l("Arsip kosong.", "The archive is empty.")
                : l("Belum ada halaman.", "No pages yet.")}
            </p>
          ) : (
            <PageTree
              pages={tree}
              activeId={pageId}
              hrefOf={hrefOf}
              onOpen={open}
              onCreate={(parentId) => setCreating({ parentId })}
              onMove={(id, parentId, index) => void move(id, parentId, index)}
              filter={filter}
              editable={!archived}
            />
          )}
        </section>
        <button
          type="button"
          className="link small docs-archive-toggle"
          onClick={() => setArchived((a) => !a)}
        >
          {archived ? `← ${l("Kembali ke halaman", "Back to pages")}` : `🗑 ${l("Arsip", "Archive")}`}
        </button>
      </aside>
      <main className="docs-main">
        <button
          type="button"
          className="docs-menu-toggle"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          ☰ {l("Halaman", "Pages")}
        </button>
        {pageId ? (
          <PageView
            key={pageId}
            id={pageId}
            hrefOf={hrefOf}
            onOpen={open}
            onScope={(p, s) => {
              if (embedded) return;
              setScope(p);
              setSpace(s);
            }}
            onTreeChange={() => void loadTree()}
          />
        ) : embedded ? (
          <EmptyProjectDocs onCreate={() => setCreating({ parentId: null })} empty={!tree?.length} />
        ) : (
          <DocsHome onOpen={open} onCreate={() => setCreating({ parentId: null })} />
        )}
      </main>
      {creating && (
        <NewPageModal
          onClose={() => setCreating(null)}
          onCreate={(t) => void create({ parentId: creating.parentId, ...t })}
        />
      )}
    </div>
  );
}

function EmptyProjectDocs({ onCreate, empty }: { onCreate: () => void; empty: boolean }) {
  const { l } = useI18n();
  return (
    <div className="empty-state docs-empty">
      <p>
        {empty
          ? l(
              "Simpan brief, notulen rapat, spesifikasi, dan SOP proyek di sini.",
              "Keep the project brief, meeting notes, specs, and SOPs here.",
            )
          : l("Pilih halaman di kiri.", "Pick a page on the left.")}
      </p>
      <button type="button" className="primary" onClick={onCreate}>
        ＋ {l("Halaman baru", "New page")}
      </button>
    </div>
  );
}

/** Beranda `/docs`: cari isi, favorit & terakhir diubah lintas proyek. */
function DocsHome({ onOpen, onCreate }: { onOpen: (id: string) => void; onCreate: () => void }) {
  const { l } = useI18n();
  type Row = {
    id: string;
    title: string;
    icon: string | null;
    projectName: string | null;
    updatedAt: string;
  };
  const [home, setHome] = useState<{ favorites: Row[]; recent: Row[] } | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<(Row & { snippet: string })[] | null>(null);
  const { locale } = useI18n();
  useEffect(() => {
    void api<{ favorites: Row[]; recent: Row[] }>("/docs/home").then(setHome, () =>
      setHome({ favorites: [], recent: [] }),
    );
  }, []);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      void latest(
        "docs/docs-workspace:2",
        api<(Row & { snippet: string })[]>(`/docs/search?q=${encodeURIComponent(term)}`),
      ).then(setHits, () => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const list = (rows: Row[]) => (
    <ul className="docs-list">
      {rows.map((r) => (
        <li key={r.id}>
          <a
            href={`/docs/${r.id}`}
            onClick={(e) => {
              e.preventDefault();
              onOpen(r.id);
            }}
          >
            <span aria-hidden>{r.icon ?? "📄"}</span> {r.title || l("Tanpa judul", "Untitled")}
          </a>
          <small className="muted">
            {[r.projectName, fmtTime(r.updatedAt, locale)].filter(Boolean).join(" · ")}
          </small>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="docs-home">
      <header className="toolbar">
        <h1>{l("Docs", "Docs")}</h1>
        <button type="button" className="primary" onClick={onCreate}>
          ＋ {l("Halaman baru", "New page")}
        </button>
      </header>
      <input
        type="search"
        className="docs-search"
        placeholder={l("Cari di semua halaman…", "Search all pages…")}
        aria-label={l("Cari di semua halaman", "Search all pages")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {hits ? (
        <section>
          <h2>{l("Hasil pencarian", "Search results")}</h2>
          {hits.length === 0 ? (
            <p className="muted">{l("Tidak ada halaman yang cocok.", "No matching pages.")}</p>
          ) : (
            <ul className="docs-list">
              {hits.map((h) => (
                <li key={h.id}>
                  <a
                    href={`/docs/${h.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpen(h.id);
                    }}
                  >
                    <span aria-hidden>{h.icon ?? "📄"}</span> {h.title || l("Tanpa judul", "Untitled")}
                  </a>
                  {h.projectName && <small className="muted"> · {h.projectName}</small>}
                  {h.snippet && <p className="muted small">{h.snippet}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : home === null ? (
        <p className="muted">{l("Memuat…", "Loading…")}</p>
      ) : (
        <>
          {home.favorites.length > 0 && (
            <section>
              <h2>★ {l("Favorit", "Favorites")}</h2>
              {list(home.favorites)}
            </section>
          )}
          <section>
            <h2>{l("Terakhir diubah", "Recently edited")}</h2>
            {home.recent.length ? (
              list(home.recent)
            ) : (
              <p className="muted">
                {l(
                  "Belum ada halaman. Buat wiki perusahaan, SOP, atau notulen rapat pertama Anda.",
                  "No pages yet. Create your first company wiki, SOP, or meeting notes.",
                )}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function NewPageModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (t: { template?: string; fromPageId?: string }) => void;
}) {
  const { l } = useI18n();
  const [templates, setTemplates] = useState<Templates | null>(null);
  useEffect(() => {
    void api<Templates>("/docs/templates").then(setTemplates, () => setTemplates({ builtin: [], pages: [] }));
  }, []);
  return (
    <Modal open title={l("Halaman baru", "New page")} onClose={onClose}>
      <div className="template-grid">
        <button type="button" className="template-card" onClick={() => onCreate({})}>
          <span aria-hidden>📄</span>
          <strong>{l("Halaman kosong", "Blank page")}</strong>
        </button>
        {templates?.builtin.map((t) => (
          <button
            key={t.key}
            type="button"
            className="template-card"
            onClick={() => onCreate({ template: t.key })}
          >
            <span aria-hidden>{t.icon}</span>
            <strong>{l(...t.label)}</strong>
          </button>
        ))}
        {templates?.pages.map((t) => (
          <button
            key={t.id}
            type="button"
            className="template-card"
            onClick={() => onCreate({ fromPageId: t.id })}
          >
            <span aria-hidden>{t.icon ?? "📄"}</span>
            <strong>{t.title || l("Tanpa judul", "Untitled")}</strong>
            <small className="muted">{l("Template tim", "Team template")}</small>
          </button>
        ))}
      </div>
    </Modal>
  );
}

type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
interface Conflict {
  title: string;
  content: DocNode;
  updatedAt: string;
  updatedByName: string | null;
}

/** Satu halaman: judul, ikon, editor dengan simpan otomatis, konflik, versi, kunci, arsip, komentar. */
function PageView({
  id,
  hrefOf,
  onOpen,
  onScope,
  onTreeChange,
}: {
  id: string;
  hrefOf: HrefOf;
  onOpen: (id: string | null) => void;
  onScope: (projectId: string | null, spaceId: string | null) => void;
  onTreeChange: () => void;
}) {
  const { l, locale } = useI18n();
  const [page, setPage] = useState<DocPage | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [state, setState] = useState<SaveState>("saved");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [versions, setVersions] = useState(false);
  const [iconPick, setIconPick] = useState(false);
  const [menu, setMenu] = useState(false);
  const [chatterVersion, setChatterVersion] = useState(0);

  const draft = useRef<{ title?: string; icon?: string | null; content?: DocNode }>({});
  const base = useRef<string | null>(null);
  const busy = useRef(false);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const p = await api<DocPage>(`/docs/pages/${id}`);
      setPage(p);
      setTitle(p.title);
      base.current = p.updatedAt;
      draft.current = {};
      setState("saved");
      setConflict(null);
      setEditorKey((k) => k + 1);
      onScope(p.projectId, p.spaceId);
    } catch (e) {
      setFailed(errorText(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const flush = useCallback(
    async (force = false) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (busy.current) {
        again.current = true;
        return;
      }
      const body = draft.current;
      if (!Object.keys(body).length) return;
      busy.current = true;
      draft.current = {};
      setState("saving");
      try {
        const res = await api<PageSummary>(`/docs/pages/${id}`, {
          method: "PATCH",
          body: { ...body, ...(force ? {} : { baseUpdatedAt: base.current }) },
        });
        base.current = res.updatedAt;
        setState(Object.keys(draft.current).length ? "dirty" : "saved");
        if (body.title !== undefined || body.icon !== undefined) onTreeChange();
      } catch (e) {
        draft.current = { ...body, ...draft.current };
        if (e instanceof ApiError && e.status === 409 && e.body.page) {
          setConflict(e.body.page as Conflict);
          setState("conflict");
        } else {
          setState("error");
          toast.error(errorText(e));
        }
      } finally {
        busy.current = false;
        if (again.current) {
          again.current = false;
          void flush();
        }
      }
    },
    [id, onTreeChange],
  );

  const change = (patch: typeof draft.current) => {
    draft.current = { ...draft.current, ...patch };
    if (state !== "conflict") setState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 900);
  };

  // Simpan sebelum keluar halaman / tab ditutup.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (Object.keys(draft.current).length) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (Object.keys(draft.current).length && !busy.current) void flush();
    };
  }, [flush]);

  if (failed) return <p className="error">{failed}</p>;
  if (!page) return <p className="muted">{l("Memuat…", "Loading…")}</p>;

  const editable = page.canEdit && state !== "conflict";
  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    try {
      await flush();
      await fn();
      if (msg) toast.success(msg);
      await load();
      onTreeChange();
      setChatterVersion((v) => v + 1);
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const statusText: Record<SaveState, string> = {
    saved: l("Tersimpan", "Saved"),
    dirty: l("Belum tersimpan…", "Unsaved…"),
    saving: l("Menyimpan…", "Saving…"),
    error: l("Gagal menyimpan", "Save failed"),
    conflict: l("Bentrok", "Conflict"),
  };

  return (
    <article className="doc-page">
      <nav className="doc-crumbs" aria-label={l("Lokasi halaman", "Page location")}>
        {page.project && (
          <>
            <Link href={`/projects/${page.project.id}?tab=docs`}>
              {page.project.code} {page.project.name}
            </Link>
            <span aria-hidden> / </span>
          </>
        )}
        {page.crumbs.map((c) => (
          <span key={c.id}>
            <a
              href={hrefOf(c.id)}
              onClick={(e) => {
                e.preventDefault();
                onOpen(c.id);
              }}
            >
              {c.icon ?? "📄"} {c.title || l("Tanpa judul", "Untitled")}
            </a>
            <span aria-hidden> / </span>
          </span>
        ))}
        <span className="muted">{page.title || l("Tanpa judul", "Untitled")}</span>
      </nav>

      <header className="doc-head">
        <div className="doc-icon-wrap">
          <button
            type="button"
            className="doc-icon"
            disabled={!editable}
            aria-label={l("Ganti ikon halaman", "Change page icon")}
            aria-expanded={iconPick}
            onClick={() => setIconPick((v) => !v)}
          >
            {page.icon ?? "📄"}
          </button>
          {iconPick && (
            <div className="doc-icon-pick" role="listbox" aria-label={l("Ikon", "Icon")}>
              {ICONS.map((i) => (
                <button
                  key={i}
                  type="button"
                  role="option"
                  aria-selected={page.icon === i}
                  onClick={() => {
                    setPage({ ...page, icon: i });
                    setIconPick(false);
                    change({ icon: i });
                  }}
                >
                  {i}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="doc-head-actions">
          <span className={`doc-save-state ${state}`} role="status" aria-live="polite">
            {statusText[state]}
          </span>
          <button
            type="button"
            className="link"
            aria-pressed={page.favorite}
            aria-label={
              page.favorite
                ? l("Hapus dari favorit", "Remove from favorites")
                : l("Tambah ke favorit", "Add to favorites")
            }
            title={
              page.favorite
                ? l("Hapus dari favorit", "Remove from favorites")
                : l("Tambah ke favorit", "Add to favorites")
            }
            onClick={() =>
              void act(() => api(`/docs/pages/${id}/favorite`, { method: page.favorite ? "DELETE" : "PUT" }))
            }
          >
            {page.favorite ? "★" : "☆"}
          </button>
          <div className="doc-menu-wrap">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menu}
              aria-label={l("Menu halaman", "Page menu")}
              onClick={() => setMenu((m) => !m)}
            >
              ⋯
            </button>
            {menu && (
              <div className="doc-menu" role="menu" onClick={() => setMenu(false)}>
                <button type="button" role="menuitem" onClick={() => setVersions(true)}>
                  🕘 {l("Riwayat versi", "Version history")}
                </button>
                {page.canEdit && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      void act(
                        () => api(`/docs/pages/${id}/versions`, { method: "POST" }),
                        l("Versi disimpan", "Version saved"),
                      )
                    }
                  >
                    💾 {l("Simpan versi sekarang", "Save a version now")}
                  </button>
                )}
                {!page.archivedAt && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      void (async () => {
                        try {
                          await flush();
                          const p = await api<{ id: string }>(`/docs/pages/${id}/duplicate`, {
                            method: "POST",
                          });
                          onTreeChange();
                          onOpen(p.id);
                        } catch (e) {
                          toast.error(errorText(e));
                        }
                      })()
                    }
                  >
                    ⧉ {l("Duplikat", "Duplicate")}
                  </button>
                )}
                {page.canManage && !page.archivedAt && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      void act(() =>
                        api(`/docs/pages/${id}`, { method: "PATCH", body: { locked: !page.locked } }),
                      )
                    }
                  >
                    {page.locked
                      ? `🔓 ${l("Buka kunci", "Unlock")}`
                      : `🔒 ${l("Kunci halaman", "Lock page")}`}
                  </button>
                )}
                {page.canManage && !page.archivedAt && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() =>
                      void act(() =>
                        api(`/docs/pages/${id}`, { method: "PATCH", body: { isTemplate: !page.isTemplate } }),
                      )
                    }
                  >
                    📑{" "}
                    {page.isTemplate
                      ? l("Bukan template lagi", "Stop using as template")
                      : l("Jadikan template", "Use as template")}
                  </button>
                )}
                {page.canEdit && (
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    onClick={() =>
                      void (async () => {
                        if (
                          page.children.length &&
                          !(await ask({
                            message: l(
                              `Arsipkan halaman ini beserta ${page.children.length} sub-halamannya?`,
                              `Archive this page and its ${page.children.length} sub-pages?`,
                            ),
                          }))
                        )
                          return;
                        await act(
                          () => api(`/docs/pages/${id}/archive`, { method: "POST" }),
                          l("Halaman diarsipkan", "Page archived"),
                        );
                      })()
                    }
                  >
                    🗑 {l("Arsipkan", "Archive")}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {page.archivedAt && (
        <div className="doc-banner warn" role="status">
          {l("Halaman ini ada di arsip.", "This page is archived.")}{" "}
          <button
            type="button"
            className="link"
            onClick={() =>
              void act(
                () => api(`/docs/pages/${id}/restore`, { method: "POST" }),
                l("Dipulihkan", "Restored"),
              )
            }
          >
            {l("Pulihkan", "Restore")}
          </button>
          {page.canManage && (
            <button
              type="button"
              className="link danger"
              onClick={() =>
                void (async () => {
                  if (
                    !(await ask({
                      message: l(
                        "Hapus permanen halaman ini beserta sub-halaman, versi, dan gambarnya?",
                        "Permanently delete this page with its sub-pages, versions, and images?",
                      ),
                      danger: true,
                    }))
                  )
                    return;
                  try {
                    await api(`/docs/pages/${id}`, { method: "DELETE" });
                    onTreeChange();
                    onOpen(null);
                  } catch (e) {
                    toast.error(errorText(e));
                  }
                })()
              }
            >
              {l("Hapus permanen", "Delete permanently")}
            </button>
          )}
        </div>
      )}
      {page.locked && !page.canEdit && !page.archivedAt && (
        <div className="doc-banner" role="status">
          🔒 {l("Halaman dikunci — hanya bisa dibaca.", "This page is locked — read only.")}
        </div>
      )}
      {conflict && (
        <div className="doc-banner danger" role="alert">
          {l(
            `Halaman ini baru diubah oleh ${conflict.updatedByName ?? "orang lain"} (${fmtTime(conflict.updatedAt, locale)}). Perubahan Anda belum tersimpan.`,
            `${conflict.updatedByName ?? "Someone else"} just changed this page (${fmtTime(conflict.updatedAt, locale)}). Your changes are not saved.`,
          )}
          <div className="toolbar">
            <button type="button" onClick={() => void load()}>
              {l("Muat versi terbaru", "Load the latest version")}
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                setConflict(null);
                base.current = conflict.updatedAt;
                void flush(true);
              }}
            >
              {l("Timpa dengan versi saya", "Overwrite with my version")}
            </button>
          </div>
        </div>
      )}

      <input
        className="doc-title"
        value={title}
        readOnly={!editable}
        placeholder={l("Tanpa judul", "Untitled")}
        aria-label={l("Judul halaman", "Page title")}
        maxLength={200}
        onChange={(e) => {
          setTitle(e.target.value);
          change({ title: e.target.value });
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (
              e.currentTarget.closest(".doc-page")?.querySelector(".ProseMirror") as HTMLElement | null
            )?.focus();
          }
        }}
      />

      <DocEditor
        key={editorKey}
        content={page.content}
        editable={editable}
        pageId={page.id}
        childPages={page.children}
        label={l("Isi halaman", "Page content")}
        onChange={(content) => change({ content })}
      />

      <footer className="doc-meta muted small">
        {[
          page.createdByName && l(`Dibuat oleh ${page.createdByName}`, `Created by ${page.createdByName}`),
          page.updatedByName &&
            l(
              `Diubah oleh ${page.updatedByName} · ${fmtTime(page.updatedAt, locale)}`,
              `Edited by ${page.updatedByName} · ${fmtTime(page.updatedAt, locale)}`,
            ),
        ]
          .filter(Boolean)
          .join(" — ")}
      </footer>

      <Chatter model="doc_page" id={page.id} version={chatterVersion} labels={{}} />

      {versions && (
        <VersionsModal
          pageId={page.id}
          canRestore={page.canEdit}
          onClose={() => setVersions(false)}
          onRestored={() => {
            setVersions(false);
            void load();
            onTreeChange();
          }}
        />
      )}
    </article>
  );
}

function VersionsModal({
  pageId,
  canRestore,
  onClose,
  onRestored,
}: {
  pageId: string;
  canRestore: boolean;
  onClose: () => void;
  onRestored: () => void;
}) {
  const { l, locale } = useI18n();
  type V = { id: string; title: string; manual: boolean; createdAt: string; createdByName: string | null };
  const [list, setList] = useState<V[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; title: string; content: DocNode } | null>(null);
  useEffect(() => {
    void api<V[]>(`/docs/pages/${pageId}/versions`).then(
      (v) => {
        setList(v);
        if (v[0]) setSel(v[0].id);
      },
      () => setList([]),
    );
  }, [pageId]);
  useEffect(() => {
    setPreview(null);
    if (sel)
      void latest(
        "docs/docs-workspace:3",
        api<{ id: string; title: string; content: DocNode }>(`/docs/versions/${sel}`),
      ).then(setPreview);
  }, [sel]);
  return (
    <Modal
      open
      wide
      title={l("Riwayat versi", "Version history")}
      onClose={onClose}
      footer={
        canRestore && sel ? (
          <button
            type="button"
            className="primary"
            onClick={() =>
              void api(`/docs/versions/${sel}/restore`, { method: "POST" }).then(
                () => {
                  toast.success(l("Versi dipulihkan", "Version restored"));
                  onRestored();
                },
                (e) => toast.error(errorText(e)),
              )
            }
          >
            {l("Pulihkan versi ini", "Restore this version")}
          </button>
        ) : undefined
      }
    >
      {list === null ? (
        <p className="muted">{l("Memuat…", "Loading…")}</p>
      ) : list.length === 0 ? (
        <p className="muted">
          {l(
            "Belum ada versi. Versi disimpan otomatis setiap 10 menit penyuntingan, atau lewat “Simpan versi sekarang”.",
            "No versions yet. Versions are saved automatically every 10 minutes of editing, or via “Save a version now”.",
          )}
        </p>
      ) : (
        <div className="doc-versions">
          <ul>
            {list.map((v) => (
              <li key={v.id}>
                <button type="button" className={sel === v.id ? "active" : ""} onClick={() => setSel(v.id)}>
                  <strong>{fmtTime(v.createdAt, locale)}</strong>
                  <small className="muted">
                    {[v.createdByName, v.manual ? l("disimpan manual", "saved manually") : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </button>
              </li>
            ))}
          </ul>
          <div className="doc-version-preview">
            {preview ? (
              <>
                <h2>{preview.title || l("Tanpa judul", "Untitled")}</h2>
                <DocEditor
                  key={preview.id}
                  content={preview.content}
                  editable={false}
                  label={l("Isi versi", "Version content")}
                  onChange={() => undefined}
                />
              </>
            ) : (
              <p className="muted">{l("Memuat…", "Loading…")}</p>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
