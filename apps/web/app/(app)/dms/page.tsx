"use client";

import { businessToday, DMS_KIND_LABEL, DMS_KIND_VALUES, DMS_STATE_LABEL, folderPath } from "@erp/shared";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  errorText,
  fileSize,
  titleOf,
  uploadFile,
  type DmsDocumentRow,
  type DmsFolder,
} from "../../../components/dms/common";
import { DropZone } from "../../../components/dms/drop-zone";
import { FolderAccessDialog } from "../../../components/dms/folder-access";
import { Modal, toast } from "../../../components/feedback";
import { useMe } from "../../../components/me-context";
import { api, latest } from "../../../lib/api";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { can } from "../../../lib/resources";

/** Dokumen: pohon folder (kiri) & daftar dokumen folder terpilih (kanan), unggah tarik & lepas. */
export default function DmsPage() {
  const { l, locale } = useI18n();
  const me = useMe();
  const manage = can(me.permissions, "dms.manage");
  const [folders, setFolders] = useState<DmsFolder[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [docs, setDocs] = useState<DmsDocumentRow[] | null>(null);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [expiring, setExpiring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folderForm, setFolderForm] = useState<{ id?: string; name: string; parentId: string | null } | null>(
    null,
  );
  const [accessFor, setAccessFor] = useState<DmsFolder | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [summary, setSummary] = useState<{
    documents: number;
    expiringSoon: number;
    expired: number;
    inApproval: number;
    drafts: number;
    bytes: number;
  } | null>(null);
  useEffect(() => {
    api<NonNullable<typeof summary>>("/dms/summary").then(setSummary, () => setSummary(null));
  }, [docs]);

  const loadFolders = useCallback(
    () =>
      api<DmsFolder[]>("/dms/folders").then(
        (f) => {
          setFolders(f);
          setCurrent((c) => (c && f.some((x) => x.id === c) ? c : (f.find((x) => !x.parentId)?.id ?? null)));
        },
        (e) => setError(errorText(e)),
      ),
    [],
  );
  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  // Pencarian/saringan berlaku di semua folder; tanpa itu tampil isi folder terpilih.
  const searching = !!q.trim() || !!kind || expiring;
  const loadDocs = useCallback(() => {
    const p = new URLSearchParams();
    if (searching) {
      if (q.trim()) p.set("q", q.trim());
      if (kind) p.set("kind", kind);
      if (expiring) p.set("expiring", "60");
    } else if (current) p.set("folderId", current);
    else return Promise.resolve(setDocs([]));
    return latest("dms", api<{ items: DmsDocumentRow[] }>(`/dms/documents?${p}`)).then(
      (r) => setDocs(r.items),
      (e) => setError(errorText(e)),
    );
  }, [current, q, kind, expiring, searching]);
  useEffect(() => {
    const t = setTimeout(() => void loadDocs(), 250);
    return () => clearTimeout(t);
  }, [loadDocs]);

  const folder = folders?.find((f) => f.id === current) ?? null;
  const path = useMemo(() => (folders && current ? folderPath(folders, current) : []), [folders, current]);
  const children = (parent: string | null) =>
    (folders ?? [])
      .filter((f) => f.parentId === parent)
      .sort((a, b) => a.sequence - b.sequence || a.name.localeCompare(b.name));

  async function upload(files: File[]) {
    if (!folder) return;
    setError(null);
    let ok = 0;
    for (const file of files) {
      setUploading(`${file.name} (${ok + 1}/${files.length})`);
      try {
        const up = await uploadFile(file);
        await api("/dms/documents", {
          method: "POST",
          body: {
            folderId: folder.id,
            title: titleOf(up.fileName),
            blobId: up.blobId,
            fileName: up.fileName,
          },
        });
        ok++;
      } catch (e) {
        toast.error(`${file.name}: ${errorText(e)}`);
      }
    }
    setUploading(null);
    if (ok) toast.success(l(`${ok} dokumen diunggah`, `${ok} documents uploaded`));
    await Promise.all([loadDocs(), loadFolders()]);
  }

  async function saveFolder(e: FormEvent) {
    e.preventDefault();
    if (!folderForm) return;
    try {
      const body = { name: folderForm.name, parentId: folderForm.parentId };
      const f = await api<{ id: string }>(folderForm.id ? `/dms/folders/${folderForm.id}` : "/dms/folders", {
        method: folderForm.id ? "PATCH" : "POST",
        body,
      });
      setFolderForm(null);
      await loadFolders();
      setCurrent(f.id);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function removeFolder(f: DmsFolder) {
    if (!confirm(l(`Hapus folder "${f.name}"?`, `Delete folder "${f.name}"?`))) return;
    try {
      await api(`/dms/folders/${f.id}`, { method: "DELETE" });
      setCurrent(f.parentId);
      await loadFolders();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const tree = (parent: string | null, depth = 0): React.ReactNode =>
    children(parent).map((f) => (
      <li key={f.id}>
        <button
          type="button"
          className={`dms-folder${f.id === current && !searching ? " active" : ""}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => {
            setCurrent(f.id);
            setQ("");
            setKind("");
            setExpiring(false);
          }}
        >
          <span aria-hidden>{f.access === "restricted" ? "🔒" : "📁"}</span> {f.name}
          {f.documents > 0 && <span className="muted small"> {f.documents}</span>}
        </button>
        {children(f.id).length > 0 && <ul>{tree(f.id, depth + 1)}</ul>}
      </li>
    ));

  const canWrite = !!folder && folder.level === "write";
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>{l("Dokumen", "Documents")}</h1>
        </div>
        <div className="cp-right">
          <Link className="button" href="/dms/trash">
            {l("Tempat sampah", "Trash")}
          </Link>
        </div>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {summary && (
        <section className="cards dms-cards">
          <div className="card">
            <span className="muted small">{l("Dokumen", "Documents")}</span>
            <strong>{summary.documents}</strong>
            <span className="muted small">{fileSize(summary.bytes)}</span>
          </div>
          <button type="button" className="card" onClick={() => setExpiring(true)}>
            <span className="muted small">{l("Berakhir ≤ 30 hari", "Expiring ≤ 30 days")}</span>
            <strong className={summary.expiringSoon ? "warn-text" : ""}>{summary.expiringSoon}</strong>
          </button>
          <button type="button" className="card" onClick={() => setExpiring(true)}>
            <span className="muted small">{l("Sudah kedaluwarsa", "Expired")}</span>
            <strong className={summary.expired ? "error" : ""}>{summary.expired}</strong>
          </button>
          <div className="card">
            <span className="muted small">{l("Menunggu persetujuan", "Awaiting approval")}</span>
            <strong>{summary.inApproval}</strong>
            <span className="muted small">
              {l("Draf", "Drafts")} {summary.drafts}
            </span>
          </div>
        </section>
      )}
      <div className="dms-layout">
        <nav className="panel dms-tree" aria-label={l("Folder", "Folders")}>
          <div className="dms-tree-head">
            <strong>{l("Folder", "Folders")}</strong>
            {can(me.permissions, "dms.write") && (
              <button
                type="button"
                className="link"
                onClick={() => setFolderForm({ name: "", parentId: null })}
              >
                + {l("Folder", "Folder")}
              </button>
            )}
          </div>
          {folders && !folders.length && (
            <p className="muted small">
              {l("Belum ada folder. Buat folder pertama.", "No folders yet. Create the first one.")}
            </p>
          )}
          <ul>{tree(null)}</ul>
          {/* Ponsel: pilihan folder ringkas. */}
          <select
            className="dms-tree-select"
            aria-label={l("Folder", "Folder")}
            value={current ?? ""}
            onChange={(e) => setCurrent(e.target.value)}
          >
            {(folders ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {folderPath(folders ?? [], f.id)
                  .map((x) => x.name)
                  .join(" / ")}
              </option>
            ))}
          </select>
        </nav>

        <section className="dms-main">
          <div className="dms-filters">
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={l("Cari judul, nomor, tag, nama file…", "Search title, number, tag, file name…")}
              aria-label={l("Cari dokumen", "Search documents")}
            />
            <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={l("Jenis", "Kind")}>
              <option value="">{l("Semua jenis", "All kinds")}</option>
              {DMS_KIND_VALUES.map((k) => (
                <option key={k} value={k}>
                  {l(...DMS_KIND_LABEL[k])}
                </option>
              ))}
            </select>
            <label className="check">
              <input type="checkbox" checked={expiring} onChange={(e) => setExpiring(e.target.checked)} />
              {l("Berakhir ≤ 60 hari", "Expiring ≤ 60 days")}
            </label>
          </div>

          {!searching && folder && (
            <div className="dms-folder-bar">
              <span className="muted">
                {path.map((p, i) => (
                  <span key={p.id}>
                    {i > 0 && " / "}
                    <button type="button" className="link" onClick={() => setCurrent(p.id)}>
                      {p.name}
                    </button>
                  </span>
                ))}
                {folder.access === "restricted" && (
                  <span className="badge warn"> {l("Terbatas", "Restricted")}</span>
                )}
                {folder.level === "read" && <span className="badge"> {l("Hanya baca", "Read only")}</span>}
              </span>
              {canWrite && (
                <span className="dms-folder-actions">
                  <button
                    type="button"
                    className="link"
                    onClick={() => setFolderForm({ name: "", parentId: folder.id })}
                  >
                    + {l("Subfolder", "Subfolder")}
                  </button>
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      setFolderForm({ id: folder.id, name: folder.name, parentId: folder.parentId })
                    }
                  >
                    {l("Ubah nama", "Rename")}
                  </button>
                  {manage && (
                    <button type="button" className="link" onClick={() => setAccessFor(folder)}>
                      {l("Hak akses", "Access")}
                    </button>
                  )}
                  <button type="button" className="link danger" onClick={() => removeFolder(folder)}>
                    {l("Hapus", "Delete")}
                  </button>
                </span>
              )}
            </div>
          )}

          {!searching && canWrite && (
            <DropZone
              disabled={!!uploading}
              onFiles={upload}
              label={uploading ? l(`Mengunggah ${uploading}…`, `Uploading ${uploading}…`) : undefined}
            />
          )}

          {!docs ? (
            <p className="muted">{l("Memuat…", "Loading…")}</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{l("Dokumen", "Document")}</th>
                    {searching && <th>{l("Folder", "Folder")}</th>}
                    <th>{l("Jenis", "Kind")}</th>
                    <th>{l("Berlaku s.d.", "Valid until")}</th>
                    <th>{l("Versi", "Version")}</th>
                    <th>{l("Diubah", "Updated")}</th>
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => {
                    const expired = d.validUntil && d.validUntil < businessToday();
                    return (
                      <tr key={d.id}>
                        <td>
                          <Link href={`/dms/documents/${d.id}`}>{d.title}</Link>
                          <div className="muted small">
                            {d.number} · {d.fileName} {fileSize(d.size)}
                            {d.state !== "active" && ` · ${l(...DMS_STATE_LABEL[d.state])}`}
                          </div>
                          {d.tags.length > 0 && (
                            <div className="dms-tags">
                              {d.tags.map((t) => (
                                <span key={t} className="badge">
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        {searching && <td>{d.folder}</td>}
                        <td>
                          {l(
                            ...(DMS_KIND_LABEL[d.kind as keyof typeof DMS_KIND_LABEL] ??
                              DMS_KIND_LABEL.other),
                          )}
                        </td>
                        <td>
                          {d.validUntil ? (
                            <span className={expired ? "badge danger" : ""}>
                              {formatDate(d.validUntil, locale)}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>{d.version ?? "—"}</td>
                        <td>{formatDate(d.updatedAt, locale)}</td>
                      </tr>
                    );
                  })}
                  {!docs.length && (
                    <tr>
                      <td colSpan={6} className="muted">
                        {searching
                          ? l("Tidak ada dokumen yang cocok.", "No matching documents.")
                          : l("Folder ini kosong.", "This folder is empty.")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {folderForm && (
        <Modal
          open
          title={folderForm.id ? l("Ubah folder", "Edit folder") : l("Folder baru", "New folder")}
          onClose={() => setFolderForm(null)}
          footer={
            <button type="submit" form="dms-folder" className="primary">
              {l("Simpan", "Save")}
            </button>
          }
        >
          <form id="dms-folder" className="stack" onSubmit={saveFolder}>
            <label className="field">
              <span>{l("Nama folder", "Folder name")}</span>
              <input
                autoFocus
                required
                maxLength={120}
                value={folderForm.name}
                onChange={(e) => setFolderForm({ ...folderForm, name: e.target.value })}
              />
            </label>
            {folderForm.parentId && (
              <p className="muted small">
                {l("Di dalam", "Inside")}:{" "}
                {folderPath(folders ?? [], folderForm.parentId)
                  .map((f) => f.name)
                  .join(" / ")}
              </p>
            )}
          </form>
        </Modal>
      )}
      {accessFor && (
        <FolderAccessDialog
          folder={accessFor}
          onClose={() => setAccessFor(null)}
          onSaved={() => {
            setAccessFor(null);
            void loadFolders();
          }}
        />
      )}
    </>
  );
}
