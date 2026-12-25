"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { errorText } from "../../../../../components/project/common";
import { TaskDetail } from "../../../../../components/project/views/task-detail";
import { useBoard } from "../../../../../components/project/views/use-board";
import { api } from "../../../../../lib/api";
import { useI18n } from "../../../../../lib/i18n";

/** Halaman penuh satu tugas proyek (tautan dari panel detail, notifikasi, dan Ctrl K). */
export default function ProjectTaskPage() {
  const { id } = useParams<{ id: string }>();
  const { l } = useI18n();
  const [task, setTask] = useState<{ projectId: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ projectId: string; name: string }>(`/project-tasks/${id}`).then(setTask, (e) =>
      setError(errorText(e)),
    );
  }, [id]);
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!task) return <p className="muted">{l("Memuat…", "Loading…")}</p>;
  return <TaskPage key={id} taskId={id} projectId={task.projectId} name={task.name} />;
}

function TaskPage({ taskId, projectId, name }: { taskId: string; projectId: string; name: string }) {
  const { l } = useI18n();
  const router = useRouter();
  const { board, reload } = useBoard(projectId);
  const back = `/projects/${projectId}?tab=tasks`;
  return (
    <>
      <header className="toolbar">
        <Link href={back}>← {l("Kembali ke tugas proyek", "Back to project tasks")}</Link>
        {/* Nama tugas bisa diubah langsung di panel; judul ini untuk pembaca layar. */}
        <h1 className="sr-only">{name}</h1>
      </header>
      <section className="panel task-page">
        {board ? (
          <TaskDetail
            taskId={taskId}
            board={board}
            onChanged={() => void reload()}
            onOpen={(t) => router.push(`/projects/tasks/${t}`)}
            onClose={() => router.push(back)}
          />
        ) : (
          <p className="muted">{l("Memuat…", "Loading…")}</p>
        )}
      </section>
    </>
  );
}
