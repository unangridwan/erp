"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { can } from "../../lib/resources";
import { toast } from "../feedback";
import { useMe } from "../me-context";
import { errorText, fileSize, titleOf, uploadFile, type DmsDocumentRow, type DmsFolder } from "./common";
import { DropZone } from "./drop-zone";

/** Panel "Dokumen" di halaman catatan bisnis (kontak, kendaraan, peralatan, proyek): daftar & unggah dokumen tertaut. */
export function RecordDocuments({ model, id }: { model: string; id: string }) {
  const { l, locale } = useI18n();
  const me = useMe();
  const [rows, setRows] = useState<DmsDocumentRow[] | null>(null);
  const [folders, setFolders] = useState<DmsFolder[]>([]);
  const [folderId, setFolderId] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      api<{ items: DmsDocumentRow[] }>(`/dms/documents?resModel=${model}&resId=${id}`).then(
        (r) => setRows(r.items),
        () => setRows([]),
      ),
    [model, id],
  );
  useEffect(() => {
    if (!can(me.permissions, "dms.read")) return;
    void load();
    api<DmsFolder[]>("/dms/folders").then(
      (f) => {
        const writable = f.filter((x) => x.level === "write");
        setFolders(writable);
        setFolderId(writable[0]?.id ?? "");
      },
      () => setFolders([]),
    );
  }, [load, me.permissions]);
  if (!can(me.permissions, "dms.read")) return null;

  async function upload(files: File[]) {
    if (!folderId) return;
    setBusy(true);
    for (const file of files) {
      try {
        const up = await uploadFile(file);
        await api("/dms/documents", {
          method: "POST",
          body: { folderId, title: titleOf(up.fileName), resModel: model, resId: id, ...up },
        });
      } catch (e) {
        toast.error(`${file.name}: ${errorText(e)}`);
      }
    }
    setBusy(false);
    await load();
  }

  return (
    <section className="panel">
      <h2>{l("Dokumen", "Documents")}</h2>
      {rows && rows.length > 0 ? (
        <ul className="work-list">
          {rows.map((d) => (
            <li key={d.id}>
              <div>
                <Link href={`/dms/documents/${d.id}`}>{d.title}</Link>
                <div className="muted small">
                  {d.folder} · {d.fileName} {fileSize(d.size)}
                </div>
              </div>
              {d.validUntil && (
                <span className="badge">
                  {l("s.d.", "until")} {formatDate(d.validUntil, locale)}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{l("Belum ada dokumen tertaut.", "No linked documents yet.")}</p>
      )}
      {folders.length > 0 && (
        <div className="stack">
          <label className="field">
            <span>{l("Simpan ke folder", "Save to folder")}</span>
            <select value={folderId} onChange={(e) => setFolderId(e.target.value)}>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <DropZone disabled={busy} onFiles={upload} />
        </div>
      )}
    </section>
  );
}
