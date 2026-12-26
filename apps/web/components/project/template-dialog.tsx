"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { Modal, toast } from "../feedback";
import { RefSelect } from "../ref-select";
import { errorText, todayIso } from "./common";
import { PlaceFields } from "./place-fields";
import { projectTreeChanged } from "./spaces-api";

interface Templates {
  builtin: {
    key: string;
    name: [string, string];
    description: [string, string];
    icon: string;
    tasks: number;
  }[];
  projects: { id: string; code: string; name: string; description: string | null; tasks: number }[];
}

/** Dialog "Buat dari template": pilih template bawaan / proyek template, lalu nama & tanggal mulai. */
export function TemplateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { l, locale } = useI18n();
  const lang = locale === "id" ? 0 : 1;
  const router = useRouter();
  const [data, setData] = useState<Templates | null>(null);
  const [pick, setPick] = useState<{ template?: string; sourceId?: string } | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [dateStart, setDateStart] = useState(todayIso());
  const [partnerId, setPartnerId] = useState("");
  const [includeMembers, setIncludeMembers] = useState(true);
  const [includeDocs, setIncludeDocs] = useState(true);
  const [place, setPlace] = useState({ spaceId: "", folderId: "" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && !data) api<Templates>("/projects/templates").then(setData, (e) => toast.error(errorText(e)));
  }, [open, data]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pick || !name.trim()) return;
    setBusy(true);
    try {
      const p = await api<{ id: string }>("/projects/from-template", {
        method: "POST",
        body: {
          ...pick,
          name: name.trim(),
          code: code.trim() || null,
          dateStart,
          partnerId: partnerId || null,
          includeMembers,
          includeDocs,
          spaceId: place.spaceId || null,
          folderId: place.folderId || null,
        },
      });
      toast.success(l("Proyek dibuat dari template", "Project created from template"));
      projectTreeChanged();
      router.push(`/projects/${p.id}?tab=tasks`);
    } catch (err) {
      toast.error(errorText(err));
      setBusy(false);
    }
  };

  const card = (
    key: string,
    selected: boolean,
    onPick: () => void,
    title: string,
    desc: string,
    n: number,
  ) => (
    <button
      key={key}
      type="button"
      className={`project-template${selected ? " selected" : ""}`}
      aria-pressed={selected}
      onClick={onPick}
    >
      <strong>{title}</strong>
      <span className="muted small">{desc}</span>
      <span className="muted small">{l(`${n} tugas`, `${n} tasks`)}</span>
    </button>
  );

  return (
    <Modal
      open={open}
      wide
      title={l("Buat proyek dari template", "New project from template")}
      onClose={onClose}
    >
      {!data ? (
        <p className="muted">{l("Memuat…", "Loading…")}</p>
      ) : (
        <form className="stack" onSubmit={submit}>
          <h3>{l("Template bawaan", "Built-in templates")}</h3>
          <div className="project-template-grid">
            {data.builtin.map((t) =>
              card(
                t.key,
                pick?.template === t.key,
                () => {
                  setPick({ template: t.key });
                  if (!name) setName(t.name[lang]);
                },
                `${t.icon} ${t.name[lang]}`,
                t.description[lang],
                t.tasks,
              ),
            )}
          </div>
          {data.projects.length > 0 && (
            <>
              <h3>{l("Template perusahaan", "Company templates")}</h3>
              <div className="project-template-grid">
                {data.projects.map((p) =>
                  card(
                    p.id,
                    pick?.sourceId === p.id,
                    () => setPick({ sourceId: p.id }),
                    `${p.code} · ${p.name}`,
                    p.description ?? "",
                    p.tasks,
                  ),
                )}
              </div>
            </>
          )}
          {pick && (
            <div className="template-form">
              <label className="field">
                <span>{l("Nama proyek *", "Project name *")}</span>
                <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="field">
                <span>{l("Kode (kosong = otomatis)", "Code (empty = automatic)")}</span>
                <input maxLength={30} value={code} onChange={(e) => setCode(e.target.value)} />
              </label>
              <label className="field">
                <span>{l("Tanggal mulai", "Start date")}</span>
                <input
                  type="date"
                  required
                  value={dateStart}
                  onChange={(e) => setDateStart(e.target.value)}
                />
              </label>
              <label className="field">
                <span>{l("Pelanggan", "Customer")}</span>
                <RefSelect
                  name="partnerId"
                  resource="partners"
                  display="name"
                  value={partnerId}
                  onChange={setPartnerId}
                />
              </label>
              <PlaceFields {...place} onChange={setPlace} />
              {pick.sourceId && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={includeMembers}
                    onChange={(e) => setIncludeMembers(e.target.checked)}
                  />{" "}
                  {l("Salin anggota & penanggung jawab", "Copy members & assignees")}
                </label>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={includeDocs}
                  onChange={(e) => setIncludeDocs(e.target.checked)}
                />{" "}
                {l("Salin halaman Docs", "Copy Docs pages")}
              </label>
            </div>
          )}
          <p className="muted small">
            {l(
              "Tanggal tugas digeser mengikuti tanggal mulai baru; status, field, otomasi, checklist, dan dependensi ikut disalin.",
              "Task dates shift to the new start date; statuses, fields, automations, checklists and dependencies are copied.",
            )}
          </p>
          <div className="form-actions">
            <button className="primary" disabled={!pick || !name.trim() || busy}>
              {l("Buat proyek", "Create project")}
            </button>
            <button type="button" className="link" onClick={onClose}>
              {l("Batal", "Cancel")}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
