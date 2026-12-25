"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { errorText, type DmsDocumentRow } from "../../../../components/dms/common";
import { useMe } from "../../../../components/me-context";
import { api } from "../../../../lib/api";
import { formatDate } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

/** Tempat sampah dokumen: pulihkan, atau hapus permanen (pengelola dokumen). */
export default function DmsTrashPage() {
  const { l, locale } = useI18n();
  const me = useMe();
  const [rows, setRows] = useState<DmsDocumentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api<{ items: DmsDocumentRow[] }>("/dms/documents?trash=1").then(
        (r) => setRows(r.items),
        (e) => setError(errorText(e)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <header className="toolbar control-panel">
        <div className="cp-left">
          <nav className="breadcrumb">
            <Link href="/dms">{l("Dokumen", "Documents")}</Link>
            <span>/</span>
            <h1>{l("Tempat sampah", "Trash")}</h1>
          </nav>
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      {!rows ? (
        <p className="muted">{l("Memuat…", "Loading…")}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{l("Dokumen", "Document")}</th>
                <th>{l("Folder", "Folder")}</th>
                <th>{l("Dihapus", "Deleted")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td>
                    <Link href={`/dms/documents/${d.id}`}>{d.title}</Link>
                    <div className="muted small">{d.number}</div>
                  </td>
                  <td>{d.folder}</td>
                  <td>{formatDate(d.deletedAt, locale)}</td>
                  <td className="nowrap">
                    {d.level === "write" && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => act(() => api(`/dms/documents/${d.id}/restore`, { method: "POST" }))}
                      >
                        {l("Pulihkan", "Restore")}
                      </button>
                    )}
                    {can(me.permissions, "dms.manage") && (
                      <button
                        type="button"
                        className="link danger"
                        onClick={() =>
                          confirm(
                            l(
                              `Hapus permanen "${d.title}" beserta semua versinya?`,
                              `Permanently delete "${d.title}" and all versions?`,
                            ),
                          ) && act(() => api(`/dms/documents/${d.id}?purge=1`, { method: "DELETE" }))
                        }
                      >
                        {l("Hapus permanen", "Delete permanently")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={4} className="muted">
                    {l("Tempat sampah kosong.", "The trash is empty.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
