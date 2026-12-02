"use client";

import { DMS_KIND_LABEL, DMS_KIND_VALUES, DMS_STATE_LABEL, RECORD_MODELS, recordHref } from "@erp/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Chatter } from "../../../../../components/chatter";
import {
  errorText,
  fileSize,
  uploadFile,
  type DmsDocument,
  type DmsFolder,
} from "../../../../../components/dms/common";
import { DropZone } from "../../../../../components/dms/drop-zone";
import { SharePanel } from "../../../../../components/dms/share-panel";
import { toast } from "../../../../../components/feedback";
import { RelatedDocuments } from "../../../../../components/related-documents";
import { apiRaw, api } from "../../../../../lib/api";
import { download } from "../../../../../lib/download";
import { formatDate } from "../../../../../lib/format";
import { useI18n } from "../../../../../lib/i18n";

type Form = {
  folderId: string;
  title: string;
  description: string;
  kind: string;
  tags: string;
  issuedDate: string;
  validUntil: string;
  reviewDate: string;
  state: "draft" | "active" | "archived";
};

/** Dokumen: pratinjau, data dokumen, riwayat versi (unduh/pulihkan/unggah baru), dokumen terkait & diskusi. */
export default function DocumentPage() {
  const { id } = useParams<{ id: string }>();
  const { l, locale } = useI18n();
  const router = useRouter();
  const [doc, setDoc] = useState<DmsDocument | null>(null);
  const [folders, setFolders] = useState<DmsFolder[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      const d = await api<DmsDocument>(`/dms/documents/${id}`);
      setDoc(d);
      setForm({
        folderId: d.folderId,
        title: d.title,
        description: d.description ?? "",
        kind: d.kind,
        tags: d.tags.join(", "),
        issuedDate: d.issuedDate ?? "",
        validUntil: d.validUntil ?? "",
        reviewDate: d.reviewDate ?? "",
        state: d.state === "in_approval" ? "draft" : d.state,
      });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
    api<DmsFolder[]>("/dms/folders").then(setFolders, () => setFolders([]));
  }, [load]);

  // Pratinjau PDF/gambar versi berjalan (blob URL; file butuh token).
  const viewable =
    !!doc?.current && (doc.current.mime === "application/pdf" || doc.current.mime.startsWith("image/"));
  const currentId = doc?.current?.id;
  useEffect(() => {
    if (!viewable || !currentId) return;
    let url: string | null = null;
    let alive = true;
    void apiRaw(`/dms/documents/${id}/file?inline=1&version=${currentId}`).then(async (res) => {
      if (!res.ok || !alive) return;
      url = URL.createObjectURL(await res.blob());
      setPreview(url);
    });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
      setPreview(null);
    };
  }, [id, currentId, viewable]);

  const canWrite = doc?.level === "write" && !doc.deletedAt;
  // Selama menunggu persetujuan dokumen terkunci.
  const writable = canWrite && doc?.state !== "in_approval";
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
      await load();
      if (ok) toast.success(ok);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || !doc) return;
    await run(
      () =>
        api(`/dms/documents/${id}`, {
          method: "PATCH",
          body: {
            ...form,
            tags: form.tags
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
            issuedDate: form.issuedDate || null,
            validUntil: form.validUntil || null,
            reviewDate: form.reviewDate || null,
            state: form.state,
            resModel: doc.resModel,
            resId: doc.resId,
          },
        }),
      l("Tersimpan.", "Saved."),
    );
  }

  if (!doc || !form)
    return error ? <p className="error">{error}</p> : <p className="muted">{l("Memuat…", "Loading…")}</p>;
  const linked =
    doc.resModel && doc.resId
      ? (RECORD_MODELS as Record<string, { label: [string, string] }>)[doc.resModel]
      : null;
  const set = (k: keyof Form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <h1>
            <Link href="/dms">{l("Dokumen", "Documents")}</Link> / {doc.number}
          </h1>
          <span className={`badge ${doc.deletedAt ? "danger" : doc.state === "active" ? "ok" : "warn"}`}>
            {doc.deletedAt ? l("Di tempat sampah", "In trash") : l(...DMS_STATE_LABEL[doc.state])}
          </span>
        </div>
        <div className="cp-right">
          {canWrite && (doc.state === "draft" || doc.state === "active") && (
            <button
              type="button"
              className={doc.state === "draft" ? "primary" : ""}
              disabled={busy}
              onClick={() =>
                run(
                  () => api(`/dms/documents/${id}/submit`, { method: "POST" }),
                  l("Diajukan untuk persetujuan", "Submitted for approval"),
                )
              }
            >
              {l("Ajukan persetujuan", "Submit for approval")}
            </button>
          )}
          {canWrite && doc.state === "in_approval" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => api(`/dms/documents/${id}/withdraw`, { method: "POST" }))}
            >
              {l("Tarik pengajuan", "Withdraw")}
            </button>
          )}
          {doc.current && (
            <button
              type="button"
              onClick={() => download(`/dms/documents/${id}/file`, undefined, doc.current!.fileName)}
            >
              {l("Unduh", "Download")}
            </button>
          )}
          {doc.deletedAt
            ? doc.level === "write" && (
                <button
                  type="button"
                  onClick={() => run(() => api(`/dms/documents/${id}/restore`, { method: "POST" }))}
                >
                  {l("Pulihkan", "Restore")}
                </button>
              )
            : writable && (
                <button
                  type="button"
                  className="danger"
                  onClick={async () => {
                    if (!confirm(l("Pindahkan dokumen ke tempat sampah?", "Move the document to the trash?")))
                      return;
                    await run(() => api(`/dms/documents/${id}`, { method: "DELETE" }));
                    router.push("/dms");
                  }}
                >
                  {l("Hapus", "Delete")}
                </button>
              )}
        </div>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="dms-doc">
        <section className="panel dms-preview">
          {viewable ? (
            preview ? (
              doc.current!.mime === "application/pdf" ? (
                <iframe src={preview} title={doc.title} />
              ) : (
                <img src={preview} alt={doc.title} />
              )
            ) : (
              <p className="muted">{l("Memuat pratinjau…", "Loading preview…")}</p>
            )
          ) : (
            <p className="muted">
              {l(
                "Pratinjau tidak tersedia untuk tipe ini; unduh untuk membuka.",
                "No preview for this type; download to open.",
              )}{" "}
              {doc.current?.fileName}
            </p>
          )}
        </section>

        <form className="panel stack" onSubmit={save}>
          <h2>{l("Data dokumen", "Document details")}</h2>
          <label className="field">
            <span>{l("Judul", "Title")}</span>
            <input required disabled={!writable} value={form.title} onChange={set("title")} />
          </label>
          <div className="inline-panel">
            <label className="field">
              <span>{l("Folder", "Folder")}</span>
              <select disabled={!writable} value={form.folderId} onChange={set("folderId")}>
                {folders.map((f) => (
                  <option key={f.id} value={f.id} disabled={f.level !== "write" && f.id !== doc.folderId}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{l("Jenis", "Kind")}</span>
              <select disabled={!writable} value={form.kind} onChange={set("kind")}>
                {DMS_KIND_VALUES.map((k) => (
                  <option key={k} value={k}>
                    {l(...DMS_KIND_LABEL[k])}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{l("Tanggal terbit", "Issued")}</span>
              <input type="date" disabled={!writable} value={form.issuedDate} onChange={set("issuedDate")} />
            </label>
            <label className="field">
              <span>{l("Berlaku s.d.", "Valid until")}</span>
              <input type="date" disabled={!writable} value={form.validUntil} onChange={set("validUntil")} />
            </label>
            <label className="field">
              <span>{l("Tanggal tinjau", "Review date")}</span>
              <input type="date" disabled={!writable} value={form.reviewDate} onChange={set("reviewDate")} />
            </label>
          </div>
          <label className="field">
            <span>{l("Tag (pisahkan dengan koma)", "Tags (comma separated)")}</span>
            <input disabled={!writable} value={form.tags} onChange={set("tags")} />
          </label>
          <label className="field">
            <span>{l("Keterangan", "Description")}</span>
            <textarea rows={3} disabled={!writable} value={form.description} onChange={set("description")} />
          </label>
          {linked && doc.resModel && doc.resId && (
            <p className="muted small">
              {l("Ditautkan ke", "Linked to")} {l(...linked.label)}:{" "}
              {recordHref(doc.resModel, doc.resId) ? (
                <Link href={recordHref(doc.resModel, doc.resId)!}>{l("buka", "open")}</Link>
              ) : null}
            </p>
          )}
          <label className="field">
            <span>{l("Status", "Status")}</span>
            <select disabled={!writable} value={form.state} onChange={set("state")}>
              <option value="draft">{l(...DMS_STATE_LABEL.draft)}</option>
              <option value="active">{l(...DMS_STATE_LABEL.active)}</option>
              <option value="archived">{l(...DMS_STATE_LABEL.archived)}</option>
            </select>
          </label>
          <p className="muted small">
            {l("Pemilik", "Owner")}: {doc.owner ?? "—"}
            {doc.approvalRequestId && (
              <>
                {" · "}
                <Link href={`/hr/approval-requests/${doc.approvalRequestId}`}>
                  {doc.state === "in_approval"
                    ? l("Lihat permintaan persetujuan", "View approval request")
                    : l("Persetujuan terakhir", "Last approval")}
                </Link>
              </>
            )}
            {doc.approvedVersionId && (
              <>
                {" · "}
                {l("Versi disetujui", "Approved version")}: v
                {doc.versions.find((v) => v.id === doc.approvedVersionId)?.version ?? "?"}
              </>
            )}
          </p>
          {writable && (
            <div className="form-actions">
              <button className="primary" disabled={busy}>
                {l("Simpan", "Save")}
              </button>
            </div>
          )}
        </form>
      </div>

      <section className="panel">
        <h2>{l("Versi", "Versions")}</h2>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{l("Versi", "Version")}</th>
                <th>{l("Berkas", "File")}</th>
                <th>{l("Catatan", "Note")}</th>
                <th>{l("Oleh", "By")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {doc.versions.map((v) => (
                <tr key={v.id}>
                  <td>
                    v{v.version}
                    {v.id === doc.current?.id && (
                      <span className="badge ok"> {l("berjalan", "current")}</span>
                    )}
                  </td>
                  <td>
                    {v.fileName} <span className="muted small">{fileSize(v.size)}</span>
                  </td>
                  <td>{v.note ?? ""}</td>
                  <td>
                    {v.createdBy} <span className="muted small">{formatDate(v.createdAt, locale)}</span>
                  </td>
                  <td className="nowrap">
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        download(`/dms/documents/${id}/file?version=${v.id}`, undefined, v.fileName)
                      }
                    >
                      {l("Unduh", "Download")}
                    </button>
                    {writable && v.id !== doc.current?.id && (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          run(
                            () => api(`/dms/documents/${id}/versions/${v.id}/restore`, { method: "POST" }),
                            l(`Versi ${v.version} dipulihkan`, `Version ${v.version} restored`),
                          )
                        }
                      >
                        {l("Pulihkan", "Restore")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {writable && doc.state !== "in_approval" && (
          <div className="stack">
            <label className="field">
              <span>{l("Catatan perubahan versi baru", "Change note for the new version")}</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <DropZone
              multiple={false}
              disabled={busy}
              label={l(
                "Unggah versi baru (tarik & lepas atau klik)",
                "Upload a new version (drag & drop or click)",
              )}
              onFiles={(files) =>
                run(
                  async () => {
                    const up = await uploadFile(files[0]!);
                    await api(`/dms/documents/${id}/versions`, {
                      method: "POST",
                      body: { ...up, note: note || null },
                    });
                    setNote("");
                  },
                  l("Versi baru tersimpan", "New version saved"),
                )
              }
            />
          </div>
        )}
      </section>
      {!doc.deletedAt && <SharePanel documentId={doc.id} canShare={canWrite && doc.state === "active"} />}
      <RelatedDocuments model="dms_document" id={doc.id} />
      <Chatter model="dms_document" id={doc.id} version={version} labels={{}} />
    </>
  );
}
