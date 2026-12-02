"use client";

import { useEffect, useState } from "react";
import { addDays, todayIso } from "../../../components/project/common";
import { TimesheetTable } from "../../../components/project/project-panels";
import { RefSelect } from "../../../components/ref-select";
import { useI18n } from "../../../lib/i18n";

/** Timesheet: antrean persetujuan (manajer proyek) dan semua timesheet dengan saringan. */
export default function TimesheetsPage() {
  const { l } = useI18n();
  const [tab, setTab] = useState<"approve" | "all">("approve");
  const [from, setFrom] = useState(() => addDays(todayIso(), -30));
  const [to, setTo] = useState(todayIso);
  const [projectId, setProjectId] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [state, setState] = useState("all");
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tab") === "all") setTab("all");
  }, []);
  const query = new URLSearchParams({
    from,
    to,
    state,
    ...(projectId ? { projectId } : {}),
    ...(employeeId ? { employeeId } : {}),
  }).toString();
  return (
    <>
      <header className="toolbar">
        <h1>{l("Timesheet", "Timesheets")}</h1>
      </header>
      <nav className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "approve"}
          className={tab === "approve" ? "active" : ""}
          onClick={() => setTab("approve")}
        >
          {l("Menunggu persetujuan", "Awaiting approval")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "all"}
          className={tab === "all" ? "active" : ""}
          onClick={() => setTab("all")}
        >
          {l("Semua timesheet", "All timesheets")}
        </button>
      </nav>
      <section className="panel stack">
        {tab === "all" && (
          <div className="inline-panel">
            <label className="field">
              <span>{l("Dari", "From")}</span>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="field">
              <span>{l("Sampai", "To")}</span>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <label className="field">
              <span>{l("Proyek", "Project")}</span>
              <RefSelect
                name="projectId"
                resource="projects?state=all"
                display="name"
                value={projectId}
                onChange={setProjectId}
              />
            </label>
            <label className="field">
              <span>{l("Karyawan", "Employee")}</span>
              <RefSelect
                name="employeeId"
                resource="employees"
                display="name"
                value={employeeId}
                onChange={setEmployeeId}
              />
            </label>
            <label className="field">
              <span>{l("Status", "Status")}</span>
              <select value={state} onChange={(e) => setState(e.target.value)}>
                <option value="all">{l("Semua", "All")}</option>
                <option value="draft">{l("Draf", "Draft")}</option>
                <option value="submitted">{l("Diajukan", "Submitted")}</option>
                <option value="approved">{l("Disetujui", "Approved")}</option>
                <option value="rejected">{l("Ditolak", "Rejected")}</option>
              </select>
            </label>
          </div>
        )}
        {tab === "approve" ? (
          <TimesheetTable query="" approve showProject />
        ) : (
          <TimesheetTable query={query} showProject />
        )}
      </section>
    </>
  );
}
