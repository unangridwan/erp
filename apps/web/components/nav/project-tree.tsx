"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { toast } from "../feedback";
import { errorText } from "../project/common";
import { projectTreeChanged, useProjectTree, type TreeProject } from "../project/spaces-api";
import { textOn } from "../../lib/contrast";

const KEY = "erp.projectTree";
const readOpen = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
};

/** Panel menu aplikasi Proyek: favorit, lalu ruang › folder › proyek yang boleh dilihat. */
export function ProjectTreeNav({ query }: { query: string }) {
  const { l } = useI18n();
  const pathname = usePathname();
  const tree = useProjectTree();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => setOpen(readOpen()), []);
  if (!tree) return null;

  const activeProject = /^\/projects\/([0-9a-f-]{36})/.exec(pathname)?.[1];
  const current = tree.projects.find((p) => p.id === activeProject);
  const q = query.trim().toLowerCase();
  const isOpen = (id: string, fallback: boolean) =>
    current?.spaceId === id || current?.folderId === id || (open[id] ?? fallback);
  const toggle = (id: string, now: boolean) => {
    const next = { ...open, [id]: !now };
    setOpen(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Penyimpanan tidak tersedia: hanya berlaku di halaman ini.
    }
  };
  const star = async (p: TreeProject) => {
    try {
      await api(`/projects/${p.id}/favorite`, { method: "PUT", body: { favorite: !p.favorite } });
      projectTreeChanged();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const project = (p: TreeProject) => (
    <div key={p.id} className="side-row">
      <Link
        href={`/projects/${p.id}`}
        className={`side-link${p.id === activeProject ? " active" : ""}`}
        aria-current={p.id === activeProject ? "page" : undefined}
        title={`${p.code} ${p.name}`}
      >
        {p.privacy === "private" && <span aria-label={l("Privat", "Private")}>🔒 </span>}
        {p.name}
      </Link>
      <button
        type="button"
        className={`side-pin${p.favorite ? " on" : ""}`}
        aria-pressed={p.favorite}
        aria-label={
          p.favorite
            ? l(`Lepas favorit ${p.name}`, `Unfavorite ${p.name}`)
            : l(`Favoritkan ${p.name}`, `Favorite ${p.name}`)
        }
        onClick={() => void star(p)}
      >
        {p.favorite ? "★" : "☆"}
      </button>
    </div>
  );

  if (q) {
    const hits = tree.projects.filter((p) => `${p.code} ${p.name}`.toLowerCase().includes(q)).slice(0, 20);
    return hits.length ? (
      <div className="side-group project-tree">
        <div className="side-group-label">{l("Proyek", "Projects")}</div>
        <div className="side-group-items">{hits.map(project)}</div>
      </div>
    ) : null;
  }

  const favorites = tree.projects.filter((p) => p.favorite);
  const shared = tree.projects.filter((p) => !p.spaceId);
  return (
    <div className="project-tree">
      {favorites.length > 0 && (
        <div className="side-group side-pinned">
          <div className="side-group-label">★ {l("Proyek favorit", "Favorite projects")}</div>
          <div className="side-group-items">{favorites.map(project)}</div>
        </div>
      )}
      {favorites.length === 0 && <div className="side-divider" />}
      <div className="side-group-label">{l("Ruang", "Spaces")}</div>
      {tree.spaces.map((s) => {
        const shown = isOpen(s.id, s.isDefault);
        const inSpace = tree.projects.filter((p) => p.spaceId === s.id);
        const onSpace = pathname === `/projects/spaces/${s.id}`;
        return (
          <div key={s.id} className="tree-space">
            <div className="side-row">
              <button
                type="button"
                className="tree-caret"
                aria-expanded={shown}
                aria-label={
                  shown ? l(`Tutup ${s.name}`, `Collapse ${s.name}`) : l(`Buka ${s.name}`, `Expand ${s.name}`)
                }
                onClick={() => toggle(s.id, shown)}
              >
                ▸
              </button>
              <Link
                href={`/projects/spaces/${s.id}`}
                className={`side-link tree-space-link${onSpace ? " active" : ""}`}
                aria-current={onSpace ? "page" : undefined}
              >
                <span
                  className="space-dot"
                  style={{ background: s.color, color: textOn(s.color) }}
                  aria-hidden
                >
                  {s.icon ?? s.name[0]?.toUpperCase()}
                </span>
                <span className="tree-name">{s.name}</span>
                {s.privacy === "private" && <span aria-label={l("Privat", "Private")}>🔒</span>}
              </Link>
            </div>
            {shown && (
              <div className="tree-children">
                {tree.folders
                  .filter((f) => f.spaceId === s.id)
                  .map((f) => {
                    const fOpen = isOpen(f.id, false);
                    const rows = inSpace.filter((p) => p.folderId === f.id);
                    return (
                      <div key={f.id}>
                        <button
                          type="button"
                          className="side-group-toggle tree-folder"
                          aria-expanded={fOpen}
                          onClick={() => toggle(f.id, fOpen)}
                        >
                          <span>📁 {f.name}</span>
                          <span className="side-caret" aria-hidden>
                            ▸
                          </span>
                        </button>
                        {fOpen && (
                          <div className="tree-children">
                            {rows.length ? (
                              rows.map(project)
                            ) : (
                              <p className="side-empty">{l("Folder kosong.", "Empty folder.")}</p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                {inSpace.filter((p) => !p.folderId).map(project)}
                {inSpace.length === 0 && (
                  <p className="side-empty">{l("Belum ada proyek terbuka.", "No open projects.")}</p>
                )}
              </div>
            )}
          </div>
        );
      })}
      {shared.length > 0 && (
        <>
          <div className="side-group-label">{l("Dibagikan ke saya", "Shared with me")}</div>
          <div className="side-group-items">{shared.map(project)}</div>
        </>
      )}
    </div>
  );
}
