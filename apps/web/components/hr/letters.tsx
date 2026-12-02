"use client";

import { LETTER_KIND_LABEL, LETTER_KINDS, type LetterKind } from "@erp/shared";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { download } from "../accounting/download";

interface Template {
  id: string;
  kind: LetterKind;
  name: string;
  title: string;
  body: string;
  signerName: string | null;
  signerTitle: string | null;
  city: string | null;
  isDefault: boolean;
  active: boolean;
}

interface Defaults {
  kind: LetterKind;
  title: string;
  body: string;
  placeholders: { key: string; id: string; en: string }[];
}

const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

/** Surat keterangan kerja karyawan: keperluan & nomor surat, pratinjau, unduh PDF. */
export function ReferenceLetterPanel({
  employeeId,
  employeeNumber,
}: {
  employeeId: string;
  employeeNumber: string;
}) {
  const { l } = useI18n();
  const [purpose, setPurpose] = useState("");
  const [number, setNumber] = useState("");
  const [preview, setPreview] = useState<{ title: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = () => {
    const q = new URLSearchParams();
    if (purpose.trim()) q.set("purpose", purpose.trim());
    if (number.trim()) q.set("number", number.trim());
    return q;
  };
  return (
    <section className="panel stack">
      <h2>{l("Surat keterangan kerja", "Employment certificate")}</h2>
      <div className="inline-panel">
        <label className="field">
          <span>{l("Keperluan", "Purpose")}</span>
          <input
            value={purpose}
            placeholder={l("mis. pengajuan KPR", "e.g. mortgage application")}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{l("Nomor surat", "Letter number")}</span>
          <input value={number} onChange={(e) => setNumber(e.target.value)} />
        </label>
        <button
          type="button"
          onClick={async () => {
            setError(null);
            const q = query();
            q.set("format", "json");
            try {
              setPreview(await api(`/employees/${employeeId}/reference-letter?${q}`));
            } catch (e) {
              setError(errorText(e));
            }
          }}
        >
          {l("Pratinjau", "Preview")}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() =>
            download(
              `/employees/${employeeId}/reference-letter?${query()}`,
              `keterangan-kerja-${employeeNumber.replace(/[^\w.-]+/g, "_")}.pdf`,
            ).catch((e: Error) => setError(e.message))
          }
        >
          {l("Unduh PDF", "Download PDF")}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <div className="letter-preview">
          <strong>{preview.title}</strong>
          <pre>{preview.body}</pre>
        </div>
      )}
    </section>
  );
}

/** Kelola template surat (pengangkatan, SK mutasi/promosi, keterangan kerja) dengan daftar placeholder. */
export function LetterTemplates({ manage }: { manage: boolean }) {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<Template[]>([]);
  const [defaults, setDefaults] = useState<Defaults[]>([]);
  const [form, setForm] = useState<(Omit<Template, "id"> & { id?: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      Promise.all([api<Template[]>("/letter-templates"), api<Defaults[]>("/letter-templates/defaults")]).then(
        ([t, d]) => {
          setRows(t);
          setDefaults(d);
        },
        (e) => setError(errorText(e)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const kindLabel = (k: LetterKind) => (locale === "en" ? LETTER_KIND_LABEL[k].en : LETTER_KIND_LABEL[k].id);
  const startNew = (kind: LetterKind) => {
    const d = defaults.find((x) => x.kind === kind);
    setForm({
      kind,
      name: kindLabel(kind),
      title: d?.title ?? "",
      body: d?.body ?? "",
      signerName: "",
      signerTitle: "",
      city: "",
      isDefault: !rows.some((r) => r.kind === kind && r.isDefault),
      active: true,
    });
  };
  const save = async () => {
    if (!form) return;
    setError(null);
    try {
      const { id, ...body } = form;
      await api(id ? `/letter-templates/${id}` : "/letter-templates", {
        method: id ? "PUT" : "POST",
        body: {
          ...body,
          signerName: body.signerName || null,
          signerTitle: body.signerTitle || null,
          city: body.city || null,
        },
      });
      setForm(null);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const placeholders = form ? (defaults.find((d) => d.kind === form.kind)?.placeholders ?? []) : [];
  return (
    <div className="stack-wide">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {LETTER_KINDS.map((kind) => {
        const list = rows.filter((r) => r.kind === kind);
        return (
          <section key={kind} className="panel">
            <header className="toolbar">
              <h2>{kindLabel(kind)}</h2>
              {manage && !form && (
                <button type="button" className="link" onClick={() => startNew(kind)}>
                  + {l("Template", "Template")}
                </button>
              )}
            </header>
            {list.length === 0 ? (
              <p className="muted">
                {l(
                  "Belum ada template perusahaan — surat memakai template sistem.",
                  "No company template yet — letters use the system template.",
                )}
              </p>
            ) : (
              <ul className="plain-list">
                {list.map((t) => (
                  <li key={t.id}>
                    <strong>{t.name}</strong>{" "}
                    {t.isDefault && <span className="pill ok">{l("bawaan", "default")}</span>}
                    {!t.active && <span className="pill">{l("nonaktif", "inactive")}</span>}{" "}
                    {manage && (
                      <>
                        <button type="button" className="link" onClick={() => setForm({ ...t })}>
                          {l("Ubah", "Edit")}
                        </button>{" "}
                        <button
                          type="button"
                          className="link"
                          onClick={() =>
                            api(`/letter-templates/${t.id}`, { method: "DELETE" }).then(load, (e) =>
                              setError(errorText(e)),
                            )
                          }
                        >
                          {l("Hapus", "Delete")}
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {form && form.kind === kind && (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <div className="inline-panel">
                  <label className="field">
                    <span>{l("Nama template *", "Template name *")}</span>
                    <input
                      required
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>{l("Judul surat *", "Letter title *")}</span>
                    <input
                      required
                      value={form.title}
                      onChange={(e) => setForm({ ...form, title: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>{l("Penandatangan", "Signer")}</span>
                    <input
                      value={form.signerName ?? ""}
                      onChange={(e) => setForm({ ...form, signerName: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>{l("Jabatan penandatangan", "Signer's title")}</span>
                    <input
                      value={form.signerTitle ?? ""}
                      onChange={(e) => setForm({ ...form, signerTitle: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>{l("Kota", "City")}</span>
                    <input
                      value={form.city ?? ""}
                      onChange={(e) => setForm({ ...form, city: e.target.value })}
                    />
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={form.isDefault}
                      onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
                    />{" "}
                    {l("Bawaan untuk jenis ini", "Default for this kind")}
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={form.active}
                      onChange={(e) => setForm({ ...form, active: e.target.checked })}
                    />{" "}
                    {l("Aktif", "Active")}
                  </label>
                </div>
                <label className="field">
                  <span>{l("Isi surat *", "Letter body *")}</span>
                  <textarea
                    required
                    rows={16}
                    value={form.body}
                    onChange={(e) => setForm({ ...form, body: e.target.value })}
                  />
                </label>
                <details>
                  <summary>{l("Placeholder yang tersedia", "Available placeholders")}</summary>
                  <ul className="plain-list placeholder-list">
                    {placeholders.map((p) => (
                      <li key={p.key}>
                        <code>{`{${p.key}}`}</code> — {locale === "en" ? p.en : p.id}
                      </li>
                    ))}
                  </ul>
                </details>
                <div className="form-actions">
                  <button className="primary">{l("Simpan", "Save")}</button>
                  <button type="button" className="link" onClick={() => setForm(null)}>
                    {l("Batal", "Cancel")}
                  </button>
                </div>
              </form>
            )}
          </section>
        );
      })}
    </div>
  );
}
