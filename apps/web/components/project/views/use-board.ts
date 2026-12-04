"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../../lib/api";
import { ask, toast } from "../../feedback";
import { useI18n } from "../../../lib/i18n";
import { errorText } from "../common";
import type { Board, BoardTask, TaskPatch } from "./types";

/**
 * Data tab Tugas: muat papan, ubah tugas secara optimistis (UI berubah dulu, lalu dikirim; dibatalkan bila gagal).
 * Pindah ke status selesai yang diblokir dependensi menawarkan "paksa" untuk pengelola proyek.
 */
export function useBoard(projectId: string) {
  const { l } = useI18n();
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boardRef = useRef<Board | null>(null);
  boardRef.current = board;

  const reload = useCallback(
    () =>
      api<Board>(`/projects/${projectId}/tasks`).then(
        (b) => {
          setBoard(b);
          setError(null);
        },
        (e) => setError(errorText(e)),
      ),
    [projectId],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  /** Terapkan patch lokal (untuk tampilan cepat). */
  const local = useCallback((id: string, patch: TaskPatch) => {
    setBoard((b) => {
      if (!b) return b;
      const done = (stageId?: string) => b.stages.find((s) => s.id === stageId)?.isDone;
      return {
        ...b,
        tasks: b.tasks.map((t) => {
          if (t.id !== id) return t;
          const { force: _force, customValues, ...rest } = patch;
          void _force;
          const next: BoardTask = { ...t, ...(rest as Partial<BoardTask>) };
          if (customValues) {
            const cv = { ...t.customValues };
            for (const [k, v] of Object.entries(customValues))
              if (v == null || v === "" || (Array.isArray(v) && !v.length)) delete cv[k];
              else cv[k] = v;
            next.customValues = cv;
          }
          if (patch.assigneeIds) next.assigneeId = patch.assigneeIds[0] ?? null;
          if (patch.stageId) next.done = !!done(patch.stageId);
          return next;
        }),
      };
    });
  }, []);

  const update = useCallback(
    async (id: string, patch: TaskPatch): Promise<boolean> => {
      const before = boardRef.current;
      local(id, patch);
      try {
        await api(`/project-tasks/${id}`, { method: "PATCH", body: patch });
        void reload();
        return true;
      } catch (e) {
        setBoard(before);
        const blocked =
          e instanceof ApiError && !!patch.stageId && !patch.force && "stageId" in e.fieldErrors;
        if (blocked && before?.canManage) {
          const ok = await ask({
            title: l("Tugas masih diblokir", "Task is blocked"),
            message: `${errorText(e)}\n\n${l("Tandai selesai tetap?", "Mark as done anyway?")}`,
            confirmLabel: l("Paksa selesai", "Force done"),
          });
          if (ok) return update(id, { ...patch, force: true });
          return false;
        }
        toast.error(errorText(e));
        return false;
      }
    },
    [local, reload, l],
  );

  const create = useCallback(
    async (body: Record<string, unknown>) => {
      try {
        const row = await api<{ id: string }>("/project-tasks", {
          method: "POST",
          body: { projectId, ...body },
        });
        await reload();
        return row;
      } catch (e) {
        toast.error(errorText(e));
        return null;
      }
    },
    [projectId, reload],
  );

  const call = useCallback(
    async (path: string, method: string, body?: unknown) => {
      try {
        const r = await api(path, { method, body });
        await reload();
        return r ?? true;
      } catch (e) {
        toast.error(errorText(e));
        return null;
      }
    },
    [reload],
  );

  return { board, error, reload, update, create, call, setBoard };
}
