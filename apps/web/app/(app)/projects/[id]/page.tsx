"use client";

import { PROJECT_STATE_LABEL } from "@erp/shared";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { STATE_CLASS, errorText, type Project } from "../../../../components/project/common";
import { ProjectForm } from "../../../../components/project/project-form";
import { ProjectFinance } from "../../../../components/project/project-finance";
import {
  ProjectMembers,
  ProjectSummary,
  TimesheetTable,
} from "../../../../components/project/project-panels";
import { TaskWorkspace } from "../../../../components/project/views/task-workspace";
import { ProjectSettings } from "../../../../components/project/views/project-settings";
import { useMe } from "../../../../components/me-context";
import { RecordDocuments } from "../../../../components/dms/record-documents";
import { Chatter } from "../../../../components/chatter";
import { DocsWorkspace } from "../../../../components/docs/docs-workspace";
import { api } from "../../../../lib/api";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

type Tab = "summary" | "tasks" | "docs" | "members" | "timesheets" | "finance" | "details" | "settings";

/** Proyek: ringkasan, kanban tugas, anggota, timesheet, dan data proyek. */
export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const { l } = useI18n();
  const me = useMe();
  const isNew = id === "new";
  const [project, setProject] = useState<Project | null>(null);
  const [tab, setTab] = useState<Tab>("summary");
  const [docPage, setDocPage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // Tab awal dari tautan (mis. Pekerjaan Saya → ?tab=tasks).
    const t = new URLSearchParams(window.location.search).get("tab");
    if (
      t &&
      ["summary", "tasks", "docs", "members", "timesheets", "finance", "details", "settings"].includes(t)
    )
      setTab(t as Tab);
    setDocPage(new URLSearchParams(window.location.search).get("page"));
  }, []);
  useEffect(() => {
    if (isNew) return;
    api<Project>(`/projects/${id}`).then(setProject, (e) => setError(errorText(e)));
  }, [id, isNew]);
  const writable = can(me.permissions, "project.write") || !!project?.canManage;
  if (isNew)
    return (
      <>
        <header className="toolbar">
          <h1>{l("Proyek baru", "New project")}</h1>
          <Link href="/projects">{l("Semua proyek", "All projects")}</Link>
        </header>
        <section className="panel">
          <ProjectForm />
        </section>
      </>
    );
  if (!project) return <p className="muted">{error ?? l("Memuat…", "Loading…")}</p>;
  const tabs: [Tab, string][] = [
    ["summary", l("Ringkasan", "Summary")],
    ["tasks", l("Tugas", "Tasks")],
    ["docs", l("Dokumen", "Docs")],
    ["members", l("Anggota", "Members")],
    ["timesheets", l("Timesheet", "Timesheets")],
    ["finance", l("Keuangan", "Finance")],
    ["details", l("Data proyek", "Details")],
    ["settings", l("Pengaturan tugas", "Task settings")],
  ];
  return (
    <>
      <header className="toolbar">
        <h1>
          <small className="muted">{project.code}</small> {project.name}
        </h1>
        <span className={`badge ${STATE_CLASS[project.state] ?? ""}`}>
          {l(PROJECT_STATE_LABEL[project.state][0], PROJECT_STATE_LABEL[project.state][1])}
        </span>
        <Link href="/projects">{l("Semua proyek", "All projects")}</Link>
      </header>
      <p className="muted">
        {[project.partnerName, project.managerName && `${l("Manajer", "Manager")}: ${project.managerName}`]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <nav className="tabs" role="tablist">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={tab === k ? "active" : ""}
            onClick={() => {
              setTab(k);
              const u = new URL(window.location.href);
              u.search = k === "summary" ? "" : `?tab=${k}`;
              window.history.replaceState(null, "", u.toString());
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <section className="panel">
        {tab === "summary" && <ProjectSummary projectId={project.id} />}
        {tab === "tasks" && <TaskWorkspace projectId={project.id} />}
        {tab === "docs" && <DocsWorkspace projectId={project.id} pageId={docPage} />}
        {tab === "settings" && <ProjectSettings projectId={project.id} />}
        {tab === "members" && <ProjectMembers project={project} writable={writable} onSaved={setProject} />}
        {tab === "timesheets" && <TimesheetTable query={`projectId=${project.id}`} />}
        {tab === "finance" && (
          <ProjectFinance
            project={project}
            canBill={!!project.canManage && can(me.permissions, "accounting.write")}
          />
        )}
        {tab === "details" && (
          <ProjectForm
            project={project}
            readOnly={!writable}
            onSaved={(p) => setProject({ ...project, ...p })}
          />
        )}
      </section>
      <RecordDocuments model="project" id={project.id} />
      <Chatter model="project" id={project.id} version={0} labels={{}} />
    </>
  );
}
