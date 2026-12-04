"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../../lib/i18n";
import type { TreePage } from "./api";

const OPEN_KEY = "erp.docs.open";

function readOpen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

type Zone = "before" | "inside" | "after";

/**
 * Pohon halaman: buka/tutup (diingat), seret untuk memindah (atas/bawah = urutan, tengah = jadi sub-halaman),
 * ＋ sub-halaman, dan saring judul.
 */
export function PageTree({
  pages,
  activeId,
  hrefOf,
  onOpen,
  onCreate,
  onMove,
  filter,
  editable,
}: {
  pages: TreePage[];
  activeId: string | null;
  hrefOf: (id: string) => string;
  onOpen: (id: string) => void;
  onCreate: (parentId: string | null) => void;
  onMove: (id: string, parentId: string | null, index: number) => void;
  filter: string;
  editable: boolean;
}) {
  const { l } = useI18n();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; zone: Zone } | null>(null);
  useEffect(() => setOpen(readOpen()), []);

  const byParent = useMemo(() => {
    const m = new Map<string | null, TreePage[]>();
    const ids = new Set(pages.map((p) => p.id));
    for (const p of pages) {
      const key = p.parentId && ids.has(p.parentId) ? p.parentId : null;
      m.set(key, [...(m.get(key) ?? []), p]);
    }
    for (const list of m.values()) list.sort((a, b) => a.sequence - b.sequence);
    return m;
  }, [pages]);

  // Buka leluhur halaman aktif.
  useEffect(() => {
    if (!activeId) return;
    const parent = new Map(pages.map((p) => [p.id, p.parentId]));
    const need: string[] = [];
    for (let id = parent.get(activeId) ?? null; id; id = parent.get(id) ?? null) need.push(id);
    if (need.some((id) => !open.has(id))) setOpen((o) => new Set([...o, ...need]));
  }, [activeId, pages]);

  const toggle = (id: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify([...n].slice(-300)));
      } catch {
        // abaikan
      }
      return n;
    });

  const isDescendant = (id: string, of: string) => {
    const parent = new Map(pages.map((p) => [p.id, p.parentId]));
    for (let cur: string | null = id; cur; cur = parent.get(cur) ?? null) if (cur === of) return true;
    return false;
  };

  const drop = (target: TreePage, zone: Zone) => {
    const id = drag;
    setDrag(null);
    setOver(null);
    if (!id || id === target.id || isDescendant(target.id, id)) return;
    if (zone === "inside") {
      const kids = (byParent.get(target.id) ?? []).filter((p) => p.id !== id);
      onMove(id, target.id, kids.length);
      setOpen((o) => new Set([...o, target.id]));
      return;
    }
    const parentId = target.parentId && pages.some((p) => p.id === target.parentId) ? target.parentId : null;
    const sibs = (byParent.get(parentId) ?? []).filter((p) => p.id !== id);
    const at = sibs.findIndex((p) => p.id === target.id);
    onMove(id, parentId, zone === "before" ? at : at + 1);
  };

  const q = filter.trim().toLowerCase();
  if (q) {
    const hits = pages.filter((p) => (p.title || "").toLowerCase().includes(q));
    return (
      <ul className="doc-tree flat">
        {hits.length === 0 && (
          <li className="muted small">{l("Tidak ada judul yang cocok", "No matching titles")}</li>
        )}
        {hits.map((p) => (
          <li key={p.id}>
            <a
              href={hrefOf(p.id)}
              className={`doc-tree-row${p.id === activeId ? " active" : ""}`}
              onClick={(e) => {
                e.preventDefault();
                onOpen(p.id);
              }}
            >
              <span aria-hidden>{p.icon ?? "📄"}</span>
              <span className="doc-tree-title">{p.title || l("Tanpa judul", "Untitled")}</span>
            </a>
          </li>
        ))}
      </ul>
    );
  }

  const render = (parentId: string | null, depth: number): React.ReactNode => {
    const list = byParent.get(parentId) ?? [];
    if (!list.length) return null;
    return (
      <ul
        className="doc-tree"
        role={depth === 0 ? "tree" : "group"}
        aria-label={depth === 0 ? l("Halaman", "Pages") : undefined}
      >
        {list.map((p) => {
          const kids = byParent.get(p.id)?.length ?? 0;
          const expanded = open.has(p.id);
          const zone = over?.id === p.id ? over.zone : null;
          return (
            <li
              key={p.id}
              role="treeitem"
              aria-expanded={kids ? expanded : undefined}
              aria-selected={p.id === activeId}
            >
              <div
                className={`doc-tree-item${zone ? ` drop-${zone}` : ""}${drag === p.id ? " dragging" : ""}`}
                style={{ paddingLeft: depth * 14 }}
                draggable={editable}
                onDragStart={(e) => {
                  setDrag(p.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", p.id);
                }}
                onDragEnd={() => {
                  setDrag(null);
                  setOver(null);
                }}
                onDragOver={(e) => {
                  if (!drag || drag === p.id) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  const y = (e.clientY - r.top) / r.height;
                  const z: Zone = y < 0.28 ? "before" : y > 0.72 ? "after" : "inside";
                  if (over?.id !== p.id || over.zone !== z) setOver({ id: p.id, zone: z });
                }}
                onDragLeave={() => over?.id === p.id && setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  drop(p, zone ?? "inside");
                }}
              >
                <button
                  type="button"
                  className="doc-tree-toggle"
                  aria-label={expanded ? l("Tutup", "Collapse") : l("Buka", "Expand")}
                  onClick={() => toggle(p.id)}
                  style={{ visibility: kids ? "visible" : "hidden" }}
                >
                  {expanded ? "▾" : "▸"}
                </button>
                <a
                  href={hrefOf(p.id)}
                  className={`doc-tree-row${p.id === activeId ? " active" : ""}`}
                  aria-current={p.id === activeId ? "page" : undefined}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    onOpen(p.id);
                  }}
                >
                  <span aria-hidden>{p.icon ?? "📄"}</span>
                  <span className="doc-tree-title">{p.title || l("Tanpa judul", "Untitled")}</span>
                  {p.isTemplate && <small className="badge">{l("Template", "Template")}</small>}
                  {p.locked && (
                    <span aria-label={l("Dikunci", "Locked")} title={l("Dikunci", "Locked")}>
                      🔒
                    </span>
                  )}
                </a>
                {editable && (
                  <button
                    type="button"
                    className="doc-tree-add"
                    aria-label={l(
                      `Sub-halaman baru di ${p.title || "Tanpa judul"}`,
                      `New sub-page in ${p.title || "Untitled"}`,
                    )}
                    title={l("Sub-halaman baru", "New sub-page")}
                    onClick={() => onCreate(p.id)}
                  >
                    ＋
                  </button>
                )}
              </div>
              {kids > 0 && expanded && render(p.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <>
      {render(null, 0)}
      {editable && drag && (
        <div
          className={`doc-tree-rootdrop${over?.id === "__root" ? " on" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver({ id: "__root", zone: "after" });
          }}
          onDrop={(e) => {
            e.preventDefault();
            const id = drag;
            setDrag(null);
            setOver(null);
            if (id) onMove(id, null, (byParent.get(null) ?? []).filter((p) => p.id !== id).length);
          }}
        >
          {l("Lepas di sini untuk jadi halaman utama", "Drop here to make it a top-level page")}
        </div>
      )}
    </>
  );
}
