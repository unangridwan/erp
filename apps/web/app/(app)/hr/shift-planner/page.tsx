"use client";

import { useState } from "react";
import { useOptions } from "../../../../components/accounting/use-options";
import { toast } from "../../../../components/feedback";
import { useMe } from "../../../../components/me-context";
import { RefSelect } from "../../../../components/ref-select";
import { api, ApiError } from "../../../../lib/api";
import { formatDate, today } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

interface Preview {
  employees: number;
  segments: number;
  samples: {
    employeeName: string;
    segments: { scheduleName: string; dateFrom: string; dateTo: string }[];
  }[];
}

const plusDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Penugasan shift massal: satu jadwal atau pola rotasi berulang (mis. 2 hari pagi → 2 hari malam) untuk karyawan aktif
 * per departemen/jabatan, dengan pratinjau sebelum diterapkan.
 */
export default function ShiftPlannerPage() {
  const me = useMe();
  const { l, locale } = useI18n();
  const schedules = useOptions<{ id: string; name: string; startTime: string; endTime: string }>(
    "/work-schedules",
  );
  const [target, setTarget] = useState({ departmentId: "", jobId: "" });
  const [mode, setMode] = useState<"single" | "rotation">("rotation");
  const [scheduleId, setScheduleId] = useState("");
  const [pattern, setPattern] = useState([
    { scheduleId: "", days: 3 },
    { scheduleId: "", days: 3 },
  ]);
  const [range, setRange] = useState({ dateFrom: today(), dateTo: plusDays(today(), 27) });
  const [stagger, setStagger] = useState(false);
  const [replace, setReplace] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const body = () => ({
    departmentId: target.departmentId || null,
    jobId: target.jobId || null,
    ...(mode === "single" ? { scheduleId } : { pattern }),
    ...range,
    stagger: mode === "rotation" && stagger,
    replace,
  });
  const run = async (fn: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? (Object.values(e.fieldErrors)[0] ?? e.message) : String(e));
    } finally {
      setBusy(false);
    }
  };
  const doPreview = () =>
    run(async () =>
      setPreview(await api<Preview>("/shift-assignments/bulk/preview", { method: "POST", body: body() })),
    );
  const apply = () =>
    run(async () => {
      const r = await api<{ employees: number; created: number; removed: number }>(
        "/shift-assignments/bulk",
        {
          method: "POST",
          body: body(),
        },
      );
      toast.success(
        l(
          `${r.created} penugasan dibuat untuk ${r.employees} karyawan${r.removed ? `, ${r.removed} penugasan lama diganti` : ""}.`,
          `${r.created} assignments created for ${r.employees} employees${r.removed ? `, ${r.removed} old ones replaced` : ""}.`,
        ),
      );
      setPreview(null);
    });
  const scheduleSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <select aria-label={label} required value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      {schedules.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name} ({s.startTime}–{s.endTime})
        </option>
      ))}
    </select>
  );

  return (
    <>
      <header className="toolbar">
        <h1>{l("Penugasan Shift Massal", "Bulk Shift Planner")}</h1>
      </header>
      <p className="muted">
        {l(
          "Tetapkan satu jadwal atau pola rotasi untuk semua karyawan aktif di departemen/jabatan. Penugasan terbaru menimpa jadwal bawaan karyawan pada tanggalnya.",
          "Assign one schedule or a rotation pattern to all active employees in a department/job. The newest assignment overrides the employee's default schedule on its dates.",
        )}
      </p>
      <section className="panel stack">
        <div className="inline-panel">
          <label className="field">
            <span>{l("Departemen", "Department")}</span>
            <RefSelect
              name="departmentId"
              emptyLabel={l("Semua", "All")}
              resource="departments"
              display="name"
              value={target.departmentId}
              onChange={(v) => setTarget((t) => ({ ...t, departmentId: v }))}
            />
          </label>
          <label className="field">
            <span>{l("Jabatan", "Job position")}</span>
            <RefSelect
              name="jobId"
              emptyLabel={l("Semua", "All")}
              resource="job-positions"
              display="name"
              value={target.jobId}
              onChange={(v) => setTarget((t) => ({ ...t, jobId: v }))}
            />
          </label>
          <label className="field">
            <span>{l("Dari", "From")}</span>
            <input
              type="date"
              value={range.dateFrom}
              onChange={(e) => setRange((r) => ({ ...r, dateFrom: e.target.value }))}
            />
          </label>
          <label className="field">
            <span>{l("Sampai", "To")}</span>
            <input
              type="date"
              min={range.dateFrom}
              value={range.dateTo}
              onChange={(e) => setRange((r) => ({ ...r, dateTo: e.target.value }))}
            />
          </label>
        </div>
        <div className="segmented" role="tablist">
          {(
            [
              ["rotation", l("Pola rotasi", "Rotation pattern")],
              ["single", l("Satu jadwal", "Single schedule")],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={mode === k}
              className={mode === k ? "active" : ""}
              onClick={() => setMode(k)}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === "single" ? (
          <label className="field">
            <span>{l("Jadwal kerja", "Work schedule")}</span>
            {scheduleSelect(scheduleId, setScheduleId, l("Jadwal kerja", "Work schedule"))}
          </label>
        ) : (
          <div className="stack shift-pattern">
            <div className="table-scroll">
              <table className="lines">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{l("Jadwal", "Schedule")}</th>
                    <th className="num">{l("Jumlah hari", "Days")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pattern.map((p, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td>
                        {scheduleSelect(
                          p.scheduleId,
                          (v) =>
                            setPattern((ps) => ps.map((x, j) => (j === i ? { ...x, scheduleId: v } : x))),
                          l(`Jadwal langkah ${i + 1}`, `Step ${i + 1} schedule`),
                        )}
                      </td>
                      <td>
                        <input
                          className="num"
                          type="number"
                          min="1"
                          max="60"
                          aria-label={l("Jumlah hari", "Days")}
                          value={p.days}
                          onChange={(e) =>
                            setPattern((ps) =>
                              ps.map((x, j) =>
                                j === i ? { ...x, days: Math.max(1, Number(e.target.value) || 1) } : x,
                              ),
                            )
                          }
                        />
                      </td>
                      <td>
                        {pattern.length > 1 && (
                          <button
                            type="button"
                            className="link"
                            aria-label={l("Hapus langkah", "Remove step")}
                            onClick={() => setPattern((ps) => ps.filter((_, j) => j !== i))}
                          >
                            ✕
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="link"
                disabled={pattern.length >= 12}
                onClick={() => setPattern((ps) => [...ps, { scheduleId: "", days: 1 }])}
              >
                + {l("Tambah langkah", "Add step")}
              </button>
            </div>
            <label className="field check">
              <input type="checkbox" checked={stagger} onChange={(e) => setStagger(e.target.checked)} />
              <span>
                {l(
                  "Geser pola per karyawan (rotasi bergiliran: karyawan berikutnya mulai satu hari kemudian di pola)",
                  "Stagger the pattern per employee (each next employee starts one day later in the pattern)",
                )}
              </span>
            </label>
          </div>
        )}
        <label className="field check">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          <span>
            {l(
              "Ganti penugasan lama yang seluruhnya berada di rentang ini",
              "Replace old assignments fully inside this range",
            )}
          </span>
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button type="button" disabled={busy} onClick={doPreview}>
            {l("Pratinjau", "Preview")}
          </button>
          {preview && preview.employees > 0 && can(me.permissions, "hr.write") && (
            <button type="button" className="primary" disabled={busy} onClick={apply}>
              {l(`Terapkan ke ${preview.employees} karyawan`, `Apply to ${preview.employees} employees`)}
            </button>
          )}
        </div>
      </section>
      {preview && (
        <section className="panel stack">
          <h2>
            {l(
              `Pratinjau: ${preview.employees} karyawan, ${preview.segments} penugasan`,
              `Preview: ${preview.employees} employees, ${preview.segments} assignments`,
            )}
          </h2>
          {preview.samples.map((s) => (
            <div key={s.employeeName}>
              <strong>{s.employeeName}</strong>
              <ul className="muted small">
                {s.segments.map((g, i) => (
                  <li key={i}>
                    {formatDate(g.dateFrom, locale)}
                    {g.dateTo !== g.dateFrom ? ` – ${formatDate(g.dateTo, locale)}` : ""}: {g.scheduleName}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
