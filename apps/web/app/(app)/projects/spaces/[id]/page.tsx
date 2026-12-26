"use client";

import { PROJECT_STATE_LABEL } from "@erp/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { DocsWorkspace } from "../../../../../components/docs/docs-workspace";
import { ask, toast } from "../../../../../components/feedback";
import { useMe } from "../../../../../components/me-context";
import { STATE_CLASS, errorText, type Project } from "../../../../../components/project/common";
import { PeopleRoles } from "../../../../../components/project/people-roles";
import { SpaceDialog } from "../../../../../components/project/space-dialog";
import {
  projectTreeChanged,
  type AccessUser,
  type SpaceDetail,
} from "../../../../../components/project/spaces-api";
import { api } from "../../../../../lib/api";
import { useI18n } from "../../../../../lib/i18n";
import { can } from "../../../../../lib/resources";
import { textOn } from "../../../../../lib/contrast";

type Row = Project & { tasks: number; folderId: string | null };
type Tab = "projects" | "docs" | "members";

/** Ruang kerja: ringkasan, proyek per folder, Docs ruang, dan anggota. */
export default function SpacePage() {
  const { id } = useParams<{ id: string }>();
  return <SpaceView key={id} id={id} />;
}

function SpaceView({ id }: { id: string }) {
  const { l } = useI18n();
  const me = useMe();
  const router = useRouter();
  const [space, setSpace] = useState<SpaceDetail | null>(null);
  const [projects, setProjects] = useState<Row[]>([]);
  const [members, setMembers] = useState<AccessUser[]>([]);
  const [tab, setTab] = useState<Tab>("projects");
  const [docPage, setDocPage] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [folder, setFolder] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([
        api<SpaceDetail>(`/project-spaces/${id}`),
        api<Row[]>(`/projects?state=all&spaceId=${id}`),
      ]);
      setSpace(s);
      setMembers(s.members);
      setProjects(p);
    } catch (e) {
      setError(errorText(e));
    }
  }, [id]);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const t = q.get("tab");
    if (t === "docs" || t === "members") setTab(t);
    setDocPage(q.get("page"));
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast.success(done);
      projectTreeChanged();
      await load();
      return true;
    } catch (e) {
      toast.error(errorText(e));
      return false;
    }
  };

  if (!space)
    return error ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : (
      <p className="muted">{l("Memuat…", "Loading…")}</p>
    );
  const write = can(me.permissions, "project.write");
  const canEdit = write && space.canEdit;
  const canManage = write && space.canManage;
  const list = (rows: Row[]) => (
    <ul className="space-projects">
      {rows.map((p) => (
        <li key={p.id}>
          <Link href={`/projects/${p.id}`}>
            {p.privacy === "private" && "🔒 "}
            <strong>{p.code}</strong> {p.name}
          </Link>
          <small className="muted">{l(`${p.tasks} tugas`, `${p.tasks} tasks`)}</small>
          <span className={`badge ${STATE_CLASS[p.state] ?? ""}`}>{l(...PROJECT_STATE_LABEL[p.state])}</span>
          {canEdit && space.folders.length > 0 && (
            <select
              aria-label={l(`Folder ${p.name}`, `Folder of ${p.name}`)}
              value={p.folderId ?? ""}
              onChange={(e) =>
                void act(() =>
                  api(`/projects/${p.id}/location`, {
                    method: "PUT",
                    body: { spaceId: id, folderId: e.target.value || null },
                  }),
                )
              }
            >
              <option value="">{l("Tanpa folder", "No folder")}</option>
              {space.folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
        </li>
      ))}
    </ul>
  );
  const loose = projects.filter((p) => !p.folderId);
  const tabs: [Tab, string][] = [
    ["projects", l("Proyek", "Projects")],
    ["docs", l("Dokumen", "Docs")],
    ["members", l("Anggota", "Members")],
  ];
  return (
    <>
      <header className="toolbar">
        <h1 className="space-title">
          <span
            className="space-dot big"
            style={{ background: space.color, color: textOn(space.color) }}
            aria-hidden
          >
            {space.icon ?? space.name[0]?.toUpperCase()}
          </span>{" "}
          {space.name}
        </h1>
        <span className="badge">
          {space.privacy === "private" ? `🔒 ${l("Privat", "Private")}` : l("Terbuka", "Open")}
        </span>
        {canEdit && (
          <Link className="button primary" href={`/projects/new?space=${id}`}>
            {l("Proyek baru", "New project")}
          </Link>
        )}
        {canManage && (
          <button type="button" onClick={() => setEditing(true)}>
            {l("Ubah ruang", "Edit space")}
          </button>
        )}
        {canManage && !space.isDefault && (
          <button
            type="button"
            className="link danger"
            onClick={async () => {
              if (
                !(await ask({
                  message: l(`Hapus ruang ${space.name}?`, `Delete space ${space.name}?`),
                  danger: true,
                }))
              )
                return;
              try {
                await api(`/project-spaces/${id}`, { method: "DELETE" });
                projectTreeChanged();
                router.push("/projects");
              } catch (e) {
                toast.error(errorText(e));
              }
            }}
          >
            {l("Hapus ruang", "Delete space")}
          </button>
        )}
      </header>
      {editing && (
        <SpaceDialog
          space={space}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void load();
          }}
        />
      )}
      <dl className="space-stats">
        {(
          [
            [l("Proyek terbuka", "Open projects"), space.summary.projects, false],
            [l("Tugas terbuka", "Open tasks"), space.summary.open, false],
            [l("Terlambat", "Overdue"), space.summary.overdue, space.summary.overdue > 0],
            [l("Selesai minggu ini", "Done this week"), space.summary.doneWeek, false],
          ] as const
        ).map(([label, value, bad]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={bad ? "text-danger" : ""}>{value}</dd>
          </div>
        ))}
      </dl>
      <nav className="tabs" role="tablist">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={tab === k ? "active" : ""}
            onClick={() => {
              setTab(k);
              const u = new URL(window.location.href);
              u.search = k === "projects" ? "" : `?tab=${k}`;
              window.history.replaceState(null, "", u.toString());
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <section className="panel stack">
        {tab === "projects" && (
          <>
            {space.folders.map((f) => {
              const rows = projects.filter((p) => p.folderId === f.id);
              return (
                <div key={f.id} className="space-folder">
                  <div className="space-folder-head">
                    <h3>
                      📁 {f.name} <small className="muted">{rows.length}</small>
                    </h3>
                    {canEdit && (
                      <button
                        type="button"
                        className="link"
                        onClick={async () => {
                          const ok = await ask({
                            message: l(
                              `Hapus folder ${f.name}? Proyeknya tetap ada di ruang ini.`,
                              `Delete folder ${f.name}? Its projects stay in this space.`,
                            ),
                          });
                          if (ok)
                            void act(() => api(`/project-spaces/folders/${f.id}`, { method: "DELETE" }));
                        }}
                      >
                        {l("Hapus folder", "Delete folder")}
                      </button>
                    )}
                  </div>
                  {rows.length ? list(rows) : <p className="muted">{l("Folder kosong.", "Empty folder.")}</p>}
                </div>
              );
            })}
            {loose.length > 0 && list(loose)}
            {projects.length === 0 && (
              <p className="muted">{l("Belum ada proyek di ruang ini.", "No projects in this space yet.")}</p>
            )}
            {canEdit && (
              <form
                className="quick-add"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!folder.trim()) return;
                  const ok = await act(() =>
                    api(`/project-spaces/${id}/folders`, { method: "POST", body: { name: folder.trim() } }),
                  );
                  if (ok) setFolder("");
                }}
              >
                <input
                  aria-label={l("Nama folder baru", "New folder name")}
                  placeholder={l("+ Folder baru", "+ New folder")}
                  maxLength={80}
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                />
                <button disabled={!folder.trim()}>{l("Tambah folder", "Add folder")}</button>
              </form>
            )}
          </>
        )}
        {tab === "docs" && <DocsWorkspace spaceId={id} pageId={docPage} />}
        {tab === "members" && (
          <>
            <p className="muted">
              {space.privacy === "private"
                ? l("Hanya anggota berikut yang melihat ruang ini.", "Only these members can see this space.")
                : l(
                    "Ruang ini terbuka untuk semua pengguna proyek; anggota dipakai untuk mengatur pemilik atau membatasi seseorang menjadi lihat saja.",
                    "This space is open to all project users; members set owners or limit someone to view only.",
                  )}
            </p>
            <PeopleRoles
              value={members}
              onChange={setMembers}
              disabled={!canManage}
              empty={l("Belum ada anggota.", "No members yet.")}
            />
            {canManage && (
              <div className="form-actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    void act(
                      () =>
                        api(`/project-spaces/${id}/members`, {
                          method: "PUT",
                          body: { members: members.map((m) => ({ userId: m.userId, role: m.role })) },
                        }),
                      l("Anggota disimpan", "Members saved"),
                    )
                  }
                >
                  {l("Simpan anggota", "Save members")}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
