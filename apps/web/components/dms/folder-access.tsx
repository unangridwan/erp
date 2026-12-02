"use client";

import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { Modal } from "../feedback";
import { RefSelect } from "../ref-select";
import { errorText, type DmsFolder } from "./common";

interface Rule {
  kind: "user" | "role" | "department";
  id: string;
  level: "read" | "write";
}

/** Hak akses folder: seluruh perusahaan, atau terbatas pada pengguna/peran/departemen tertentu (baca/ubah). */
export function FolderAccessDialog({
  folder,
  onClose,
  onSaved,
}: {
  folder: DmsFolder;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { l } = useI18n();
  const [access, setAccess] = useState<"company" | "restricted">(folder.access);
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{
      access: "company" | "restricted";
      rules: {
        userId: string | null;
        roleId: string | null;
        departmentId: string | null;
        level: "read" | "write";
      }[];
    }>(`/dms/folders/${folder.id}/access`).then(
      (r) => {
        setAccess(r.access);
        setRules(
          r.rules.map((x) => ({
            kind: x.userId ? "user" : x.roleId ? "role" : "department",
            id: (x.userId ?? x.roleId ?? x.departmentId)!,
            level: x.level,
          })),
        );
      },
      (e) => setError(errorText(e)),
    );
  }, [folder.id]);

  async function save() {
    setError(null);
    try {
      await api(`/dms/folders/${folder.id}/access`, {
        method: "PUT",
        body: {
          access,
          rules: rules
            .filter((r) => r.id)
            .map((r) => ({
              userId: r.kind === "user" ? r.id : null,
              roleId: r.kind === "role" ? r.id : null,
              departmentId: r.kind === "department" ? r.id : null,
              level: r.level,
            })),
        },
      });
      onSaved();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const RESOURCE = { user: "users", role: "roles", department: "departments" } as const;
  return (
    <Modal
      open
      wide
      title={`${l("Hak akses", "Access")}: ${folder.name}`}
      onClose={onClose}
      footer={
        <button type="button" className="primary" onClick={save}>
          {l("Simpan", "Save")}
        </button>
      }
    >
      <div className="stack">
        <label className="check">
          <input type="radio" checked={access === "company"} onChange={() => setAccess("company")} />
          {l("Seluruh pengguna modul Dokumen di perusahaan", "All Documents users in the company")}
        </label>
        <label className="check">
          <input type="radio" checked={access === "restricted"} onChange={() => setAccess("restricted")} />
          {l("Terbatas (subfolder ikut terbatas)", "Restricted (subfolders inherit)")}
        </label>
        {access === "restricted" && (
          <>
            <p className="muted small">
              {l(
                "Pengelola dokumen selalu bisa melihat semua folder. Tanpa aturan, folder hanya terlihat oleh pengelola.",
                "Document managers always see every folder. Without rules, only managers can see this folder.",
              )}
            </p>
            {rules.map((r, i) => {
              const up = (p: Partial<Rule>) =>
                setRules((rs) => rs.map((x, j) => (j === i ? { ...x, ...p } : x)));
              return (
                <div key={i} className="inline-panel">
                  <select
                    aria-label={l("Jenis", "Type")}
                    value={r.kind}
                    onChange={(e) => up({ kind: e.target.value as Rule["kind"], id: "" })}
                  >
                    <option value="user">{l("Pengguna", "User")}</option>
                    <option value="role">{l("Peran", "Role")}</option>
                    <option value="department">{l("Departemen", "Department")}</option>
                  </select>
                  <RefSelect
                    name={`rule-${i}`}
                    resource={RESOURCE[r.kind]}
                    display="name"
                    value={r.id}
                    onChange={(v) => up({ id: v })}
                  />
                  <select
                    aria-label={l("Hak", "Level")}
                    value={r.level}
                    onChange={(e) => up({ level: e.target.value as Rule["level"] })}
                  >
                    <option value="read">{l("Baca", "Read")}</option>
                    <option value="write">{l("Baca & ubah", "Read & write")}</option>
                  </select>
                  <button
                    type="button"
                    className="link danger"
                    onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}
                  >
                    {l("Hapus", "Remove")}
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="link"
              onClick={() => setRules((rs) => [...rs, { kind: "user", id: "", level: "read" }])}
            >
              + {l("Tambah aturan", "Add rule")}
            </button>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
