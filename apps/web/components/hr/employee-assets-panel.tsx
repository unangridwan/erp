"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api";
import { formatDate, today } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { RefSelect } from "../ref-select";

interface EmployeeAsset {
  id: string;
  name: string;
  code: string | null;
  issuedDate: string;
  conditionOut: string | null;
  returnedDate: string | null;
  conditionIn: string | null;
  state: "held" | "returned" | "lost";
  note: string | null;
  fixedAsset: { code: string | null; name: string } | null;
}

const STATE: Record<EmployeeAsset["state"], [string, string, string]> = {
  held: ["Dipegang", "Held", "warn"],
  returned: ["Dikembalikan", "Returned", "ok"],
  lost: ["Hilang", "Lost", "bad"],
};

const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

/** Aset perusahaan yang dipegang karyawan: serah terima, pengembalian, hilang. */
export function EmployeeAssetsPanel({ employeeId, manage }: { employeeId: string; manage: boolean }) {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<EmployeeAsset[] | null>(null);
  const [form, setForm] = useState({
    name: "",
    code: "",
    assetId: "",
    issuedDate: today(),
    conditionOut: "",
  });
  const [adding, setAdding] = useState(false);
  const [returning, setReturning] = useState<{ id: string; date: string; condition: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () => api<EmployeeAsset[]>(`/employee-assets?employeeId=${employeeId}`).then(setRows, () => setRows([])),
    [employeeId],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  if (!rows) return null;
  return (
    <section className="panel">
      <header className="toolbar">
        <h2>{l("Aset dipegang", "Assets held")}</h2>
        {manage && !adding && (
          <button type="button" onClick={() => setAdding(true)}>
            {l("Serahkan aset", "Hand over asset")}
          </button>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {adding && (
        <form
          className="inline-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api("/employee-assets", {
                method: "POST",
                body: {
                  employeeId,
                  name: form.name,
                  code: form.code || null,
                  assetId: form.assetId || null,
                  issuedDate: form.issuedDate,
                  conditionOut: form.conditionOut || null,
                },
              });
              setAdding(false);
              setForm({ name: "", code: "", assetId: "", issuedDate: today(), conditionOut: "" });
            });
          }}
        >
          <label className="field">
            <span>{l("Nama aset *", "Asset name *")}</span>
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="field">
            <span>{l("Kode / nomor seri", "Code / serial no.")}</span>
            <input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
          </label>
          <label className="field">
            <span>{l("Aset tetap (opsional)", "Fixed asset (optional)")}</span>
            <RefSelect
              name="assetId"
              resource="assets"
              display="name"
              value={form.assetId}
              onChange={(v) => setForm({ ...form, assetId: v })}
            />
          </label>
          <label className="field">
            <span>{l("Tanggal serah", "Handover date")}</span>
            <input
              type="date"
              required
              value={form.issuedDate}
              onChange={(e) => setForm({ ...form, issuedDate: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{l("Kondisi", "Condition")}</span>
            <input
              value={form.conditionOut}
              onChange={(e) => setForm({ ...form, conditionOut: e.target.value })}
            />
          </label>
          <button className="primary">{l("Simpan", "Save")}</button>
          <button type="button" className="link" onClick={() => setAdding(false)}>
            {l("Batal", "Cancel")}
          </button>
        </form>
      )}
      {rows.length === 0 ? (
        <p className="muted">{l("Belum ada aset yang diserahkan.", "No assets handed over yet.")}</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{l("Aset", "Asset")}</th>
                <th>{l("Diserahkan", "Handed over")}</th>
                <th>{l("Kembali", "Returned")}</th>
                <th>{l("Status", "Status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>
                    {a.name}
                    {a.code && <small className="muted"> {a.code}</small>}
                    {a.fixedAsset && (
                      <small className="muted">
                        {" "}
                        · {l("aset tetap", "fixed asset")} {a.fixedAsset.code ?? a.fixedAsset.name}
                      </small>
                    )}
                  </td>
                  <td>
                    {formatDate(a.issuedDate, locale)}
                    {a.conditionOut && <small className="muted"> · {a.conditionOut}</small>}
                  </td>
                  <td>
                    {a.returnedDate ? formatDate(a.returnedDate, locale) : "—"}
                    {a.conditionIn && <small className="muted"> · {a.conditionIn}</small>}
                  </td>
                  <td>
                    <span className={`pill ${STATE[a.state][2]}`}>
                      {l(STATE[a.state][0], STATE[a.state][1])}
                    </span>
                  </td>
                  <td>
                    {manage && a.state === "held" && returning?.id !== a.id && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => setReturning({ id: a.id, date: today(), condition: "" })}
                      >
                        {l("Kembalikan", "Return")}
                      </button>
                    )}
                    {returning?.id === a.id && (
                      <span className="inline-panel">
                        <input
                          type="date"
                          aria-label={l("Tanggal kembali", "Return date")}
                          value={returning.date}
                          onChange={(e) => setReturning({ ...returning, date: e.target.value })}
                        />
                        <input
                          aria-label={l("Kondisi", "Condition")}
                          placeholder={l("Kondisi", "Condition")}
                          value={returning.condition}
                          onChange={(e) => setReturning({ ...returning, condition: e.target.value })}
                        />
                        <button
                          type="button"
                          className="primary"
                          onClick={() =>
                            run(async () => {
                              await api(`/employee-assets/${a.id}/return`, {
                                method: "POST",
                                body: { date: returning.date, condition: returning.condition || null },
                              });
                              setReturning(null);
                            })
                          }
                        >
                          {l("Simpan", "Save")}
                        </button>
                        <button
                          type="button"
                          className="link"
                          onClick={() =>
                            run(async () => {
                              await api(`/employee-assets/${a.id}/lost`, {
                                method: "POST",
                                body: { date: returning.date },
                              });
                              setReturning(null);
                            })
                          }
                        >
                          {l("Hilang", "Lost")}
                        </button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Portal: aset perusahaan yang saya pegang. */
export function MyAssets() {
  const { l, locale } = useI18n();
  const [rows, setRows] = useState<EmployeeAsset[]>([]);
  useEffect(() => {
    api<EmployeeAsset[]>("/me/assets").then(setRows, () => setRows([]));
  }, []);
  if (!rows.length) return null;
  return (
    <section className="panel">
      <h2>{l("Aset yang saya pegang", "Assets I hold")}</h2>
      <ul>
        {rows.map((a) => (
          <li key={a.id}>
            {a.name}
            {a.code && <small className="muted"> {a.code}</small>}{" "}
            <small className="muted">
              · {l("sejak", "since")} {formatDate(a.issuedDate, locale)}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}
