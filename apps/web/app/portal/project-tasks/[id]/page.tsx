"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { formatDate } from "../../../../lib/format";
import { useI18n } from "../../../../lib/i18n";
import { portalApi, portalSession } from "../../../../lib/portal-api";
import { PortalHeader } from "../../portal-header";

interface Detail {
  id: string;
  name: string;
  description: string | null;
  stage: string | null;
  done: boolean;
  dateStart: string | null;
  dateDeadline: string | null;
  project: { id: string; code: string; name: string };
  canComment: boolean;
  messages: { id: string; message: string; createdAt: string; author: string; fromGuest: boolean }[];
}

/** Portal: satu tugas yang dibagikan & percakapan dengan tim. */
export default function PortalTaskPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { l, locale } = useI18n();
  const [t, setT] = useState<Detail | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!portalSession.token()) return router.replace("/portal/login");
    portalApi<Detail>(`/portal/project-tasks/${id}`)
      .then(setT)
      .catch((e: Error) => setError(e.message));
  }, [id, router]);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setT(
        await portalApi<Detail>(`/portal/project-tasks/${id}/comments`, {
          method: "POST",
          body: { message: text },
        }),
      );
      setText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="shell">
      <PortalHeader title={t?.project.code} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!t && !error && <p className="muted">{l("Memuat…", "Loading…")}</p>}
      {t && (
        <section className="panel stack">
          <p>
            <Link href={`/portal/projects/${t.project.id}`}>← {t.project.name}</Link>
          </p>
          <h1>{t.name}</h1>
          <p>
            <span className={`badge ${t.done ? "ok" : ""}`}>{t.stage ?? "—"}</span>{" "}
            {t.dateDeadline && (
              <small className="muted">
                {l("Tenggat", "Due")} {formatDate(t.dateDeadline, locale)}
              </small>
            )}
          </p>
          {t.description && <p className="pre-wrap">{t.description}</p>}
          <h2>{l("Percakapan", "Conversation")}</h2>
          {t.messages.length === 0 && <p className="muted">{l("Belum ada pesan.", "No messages yet.")}</p>}
          <ul className="plain-list ticket-thread">
            {t.messages.map((m) => (
              <li key={m.id} className={`ticket-message${m.fromGuest ? " ticket-customer" : ""}`}>
                <strong>{m.author}</strong>{" "}
                <small className="muted">
                  {new Date(m.createdAt).toLocaleString(locale === "id" ? "id-ID" : "en-GB", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </small>
                <div className="pre-wrap">{m.message}</div>
              </li>
            ))}
          </ul>
          {t.canComment && (
            <form className="stack" onSubmit={send}>
              <label className="field">
                <span>{l("Tulis pesan", "Write a message")}</span>
                <textarea rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
              </label>
              <div>
                <button className="primary" disabled={busy || !text.trim()}>
                  {l("Kirim", "Send")}
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </main>
  );
}
