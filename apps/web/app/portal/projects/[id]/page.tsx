"use client";

import { PROJECT_STATE_LABEL } from "@erp/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { formatDate } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";
import { portalApi, portalSession } from "../../../../lib/portal-api";
import { PortalHeader } from "../../portal-header";

interface Detail {
  id: string;
  code: string;
  name: string;
  state: keyof typeof PROJECT_STATE_LABEL;
  companyName: string;
  dateStart: string | null;
  dateEnd: string | null;
  tasks: number;
  tasksDone: number;
  items: {
    id: string;
    name: string;
    stage: string | null;
    done: boolean;
    dateDeadline: string | null;
    comments: number;
  }[];
  milestones: { id: string; name: string; dateDeadline: string | null; reachedAt: string | null }[];
}

/** Portal: progres proyek, milestone, dan tugas yang dibagikan ke pelanggan. */
export default function PortalProjectPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { l, locale } = useI18n();
  const [p, setP] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!portalSession.token()) return router.replace("/portal/login");
    portalApi<Detail>(`/portal/projects/${id}`)
      .then(setP)
      .catch((e: Error) => setError(e.message));
  }, [id, router]);
  const pct = p?.tasks ? Math.round((p.tasksDone / p.tasks) * 100) : 0;
  return (
    <main className="shell">
      <PortalHeader title={p?.code} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!p && !error && <p className="muted">{l("Memuat…", "Loading…")}</p>}
      {p && (
        <>
          <section className="panel stack">
            <h1>{p.name}</h1>
            <p className="muted">
              {p.companyName} · {l(...PROJECT_STATE_LABEL[p.state])}
              {p.dateEnd && ` · ${l("target selesai", "target end")} ${formatDate(p.dateEnd, locale)}`}
            </p>
            {p.tasks > 0 && (
              <>
                <span className="meter ok" role="img" aria-label={`${pct}%`}>
                  <span style={{ width: `${pct}%` }} />
                </span>
                <p>
                  {l(
                    `${p.tasksDone} dari ${p.tasks} tugas selesai (${pct}%)`,
                    `${p.tasksDone} of ${p.tasks} tasks done (${pct}%)`,
                  )}
                </p>
              </>
            )}
          </section>
          {p.milestones.length > 0 && (
            <section className="panel">
              <h2>{l("Milestone", "Milestones")}</h2>
              <ul className="portal-tasks">
                {p.milestones.map((m) => (
                  <li key={m.id}>
                    <span>
                      {m.reachedAt ? "✓" : "○"} {m.name}
                    </span>
                    <small className="muted">
                      {m.reachedAt
                        ? l("tercapai", "reached")
                        : m.dateDeadline
                          ? formatDate(m.dateDeadline, locale)
                          : "—"}
                    </small>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="panel">
            <h2>{l("Tugas", "Tasks")}</h2>
            {p.items.length === 0 && (
              <p className="muted">{l("Belum ada tugas yang dibagikan.", "No tasks shared yet.")}</p>
            )}
            <ul className="portal-tasks">
              {p.items.map((t) => (
                <li key={t.id}>
                  <Link href={`/portal/project-tasks/${t.id}`}>
                    {t.done ? "✓ " : ""}
                    {t.name}
                  </Link>
                  <small className="muted">
                    {[
                      t.stage,
                      t.dateDeadline && formatDate(t.dateDeadline, locale),
                      t.comments > 0 && l(`${t.comments} pesan`, `${t.comments} messages`),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
