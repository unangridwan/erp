"use client";

import { PROJECT_BILLING_LABEL, PROJECT_STATE_LABEL } from "@erp/shared";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { RefSelect } from "../ref-select";
import { errorText, type Project } from "./common";
import { PlaceFields } from "./place-fields";
import { projectTreeChanged } from "./spaces-api";

type Form = Record<
  | "code"
  | "name"
  | "partnerId"
  | "dateStart"
  | "dateEnd"
  | "state"
  | "budgetHours"
  | "budgetCost"
  | "billingType"
  | "billRate"
  | "fixedPrice"
  | "productId"
  | "description",
  string
>;

const fromProject = (p?: Project): Form => ({
  code: p?.code ?? "",
  name: p?.name ?? "",
  partnerId: p?.partnerId ?? "",
  dateStart: p?.dateStart ?? "",
  dateEnd: p?.dateEnd ?? "",
  state: p?.state ?? "active",
  budgetHours: p?.budgetHours ?? "",
  budgetCost: p?.budgetCost ?? "",
  billingType: p?.billingType ?? "none",
  billRate: p?.billRate ?? "",
  fixedPrice: p?.fixedPrice ?? "",
  productId: p?.productId ?? "",
  description: p?.description ?? "",
});

/** Form proyek: identitas, pelanggan, periode, anggaran, cara penagihan. */
export function ProjectForm({
  project,
  readOnly,
  onSaved,
}: {
  project?: Project;
  readOnly?: boolean;
  onSaved?: (p: Project) => void;
}) {
  const { l } = useI18n();
  const router = useRouter();
  const [form, setForm] = useState<Form>(() => fromProject(project));
  // Ruang & privasi hanya diisi saat membuat; sesudahnya diatur di tab Akses.
  const [place, setPlace] = useState({ spaceId: "", folderId: "" });
  const [isPrivate, setIsPrivate] = useState(false);
  useEffect(() => {
    const spaceId = new URLSearchParams(window.location.search).get("space");
    if (!project && spaceId) setPlace({ spaceId, folderId: "" });
  }, [project]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = (k: keyof Form) => (v: string) => {
    setSaved(false);
    setForm((f) => ({ ...f, [k]: v }));
  };
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === "" ? null : v]));
    try {
      const p = await api<Project>(project ? `/projects/${project.id}` : "/projects", {
        method: project ? "PUT" : "POST",
        body: {
          ...body,
          name: form.name,
          ...(project
            ? {}
            : {
                spaceId: place.spaceId || null,
                folderId: place.folderId || null,
                privacy: isPrivate ? "private" : "space",
              }),
        },
      });
      setSaved(true);
      projectTreeChanged();
      if (!project) router.replace(`/projects/${p.id}`);
      onSaved?.(p);
    } catch (err) {
      setError(errorText(err));
    }
  }
  const input = (k: keyof Form, label: string, props: Record<string, unknown> = {}) => (
    <label className="field">
      <span>{label}</span>
      <input value={form[k]} disabled={readOnly} onChange={(e) => set(k)(e.target.value)} {...props} />
    </label>
  );
  return (
    <form className="stack" onSubmit={save}>
      <div className="inline-panel">
        {input("name", l("Nama proyek *", "Project name *"), { required: true })}
        {input("code", l("Kode (kosong = otomatis)", "Code (empty = automatic)"))}
        {!project && <PlaceFields {...place} onChange={setPlace} />}
        <label className="field">
          <span>{l("Pelanggan", "Customer")}</span>
          <RefSelect
            name="partnerId"
            resource="partners"
            display="name"
            value={form.partnerId}
            disabled={readOnly}
            onChange={set("partnerId")}
          />
        </label>
        <label className="field">
          <span>{l("Status", "Status")}</span>
          <select value={form.state} disabled={readOnly} onChange={(e) => set("state")(e.target.value)}>
            {Object.entries(PROJECT_STATE_LABEL).map(([k, [id, en]]) => (
              <option key={k} value={k}>
                {l(id, en)}
              </option>
            ))}
          </select>
        </label>
        {input("dateStart", l("Mulai", "Start"), { type: "date" })}
        {input("dateEnd", l("Selesai", "End"), { type: "date" })}
        {input("budgetHours", l("Anggaran jam", "Budget hours"), { inputMode: "decimal", className: "num" })}
        {input("budgetCost", l("Anggaran biaya (Rp)", "Budget cost"), {
          inputMode: "decimal",
          className: "num",
        })}
        <label className="field">
          <span>{l("Penagihan", "Billing")}</span>
          <select
            value={form.billingType}
            disabled={readOnly}
            onChange={(e) => set("billingType")(e.target.value)}
          >
            {Object.entries(PROJECT_BILLING_LABEL).map(([k, [id, en]]) => (
              <option key={k} value={k}>
                {l(id, en)}
              </option>
            ))}
          </select>
        </label>
        {form.billingType === "time_material" &&
          input("billRate", l("Tarif tagih per jam (Rp) *", "Hourly billing rate *"), {
            inputMode: "decimal",
            className: "num",
          })}
        {form.billingType === "fixed" &&
          input("fixedPrice", l("Nilai kontrak (Rp) *", "Contract value *"), {
            inputMode: "decimal",
            className: "num",
          })}
        {form.billingType !== "none" && (
          <label className="field">
            <span>{l("Produk jasa untuk faktur", "Service product for invoices")}</span>
            <RefSelect
              name="productId"
              resource="products"
              display="name"
              value={form.productId}
              disabled={readOnly}
              onChange={set("productId")}
            />
          </label>
        )}
      </div>
      <label className="field">
        <span>{l("Deskripsi", "Description")}</span>
        <textarea
          rows={3}
          value={form.description}
          disabled={readOnly}
          onChange={(e) => set("description")(e.target.value)}
        />
      </label>
      {!project && (
        <label className="check">
          <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} /> 🔒{" "}
          {l(
            "Privat: hanya saya, anggota proyek, dan orang yang diberi akses",
            "Private: only me, project members, and people given access",
          )}
        </label>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!readOnly && (
        <div className="form-actions">
          <button className="primary">
            {project ? l("Simpan", "Save") : l("Buat proyek", "Create project")}
          </button>
          {saved && <span className="muted">{l("Tersimpan.", "Saved.")}</span>}
        </div>
      )}
    </form>
  );
}
