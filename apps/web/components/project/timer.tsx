"use client";

import { TIMER_CONFIRM_HOURS, timerHours } from "@erp/shared";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { Modal, toast } from "../feedback";
import { errorText } from "./common";
import { NumberInput } from "../number-input";

export interface RunningTimer {
  id: string;
  taskId: string | null;
  projectId: string;
  taskName: string | null;
  projectCode: string;
  projectName: string;
  startedAt: string;
  now: string;
}

/* Satu sumber status timer untuk bilah atas dan tombol ▶ di tugas. */
let current: { timer: RunningTimer | null; skew: number; loaded: boolean } = {
  timer: null,
  skew: 0,
  loaded: false,
};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const set = (timer: RunningTimer | null) => {
  current = { timer, skew: timer ? Date.parse(timer.now) - Date.now() : 0, loaded: true };
  emit();
};
let loading: Promise<void> | null = null;

/** Muat ulang timer dari server (dipanggil saat mount dan setelah mulai/berhenti). */
export function refreshTimer() {
  loading ??= api<{ timer: RunningTimer | null }>("/me/timer")
    .then((r) => set(r.timer))
    .catch(() => set(null))
    .finally(() => (loading = null));
  return loading;
}

export function useTimer() {
  const state = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
    () => current,
  );
  useEffect(() => {
    if (!current.loaded) void refreshTimer();
  }, []);
  return state;
}

/** Waktu berjalan (ms), diperbarui tiap detik selama timer aktif. */
function useElapsed(timer: RunningTimer | null, skew: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timer) return;
    const h = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(h);
  }, [timer]);
  return timer ? Math.max(0, now + skew - Date.parse(timer.startedAt)) : 0;
}

export const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};

export async function startTimer(taskId: string) {
  const r = await api<{ timer: RunningTimer; stopped: { hours: string } | null }>(
    `/me/timer/start/${taskId}`,
    {
      method: "POST",
    },
  );
  set(r.timer);
  return r;
}

/** Dialog berhenti: keterangan, jam (wajib bila > 12 jam), atau buang. */
function StopDialog({
  timer,
  elapsed,
  onClose,
}: {
  timer: RunningTimer;
  elapsed: number;
  onClose: () => void;
}) {
  const { l } = useI18n();
  const long = elapsed > TIMER_CONFIRM_HOURS * 3_600_000;
  const [description, setDescription] = useState(timer.taskName ?? "");
  const [hours, setHours] = useState(long ? "" : String(timerHours(elapsed)));
  const [busy, setBusy] = useState(false);
  const stop = async (discard: boolean) => {
    setBusy(true);
    try {
      const h = Number(hours.replace(",", "."));
      const r = await api<{ timesheet: { hours: string } | null }>("/me/timer/stop", {
        method: "POST",
        body: discard
          ? { discard: true }
          : { description: description.trim() || null, hours: hours.trim() && h > 0 ? h : null },
      });
      set(null);
      toast.success(
        r.timesheet
          ? l(
              `Timesheet draf ${Number(r.timesheet.hours)} jam dicatat`,
              `Draft timesheet of ${Number(r.timesheet.hours)} h logged`,
            )
          : l("Timer dibuang", "Timer discarded"),
      );
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={l("Hentikan timer", "Stop timer")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="link danger" disabled={busy} onClick={() => void stop(true)}>
            {l("Buang", "Discard")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || (long && !hours.trim())}
            onClick={() => void stop(false)}
          >
            {l("Simpan ke timesheet", "Save to timesheet")}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted">
          {timer.projectCode} · {timer.taskName ?? timer.projectName} — {clock(elapsed)}
        </p>
        {long && (
          <p className="badge warn">
            {l(
              "Timer berjalan lebih dari 12 jam. Isi jam kerja sebenarnya.",
              "The timer ran for more than 12 hours. Enter the actual hours worked.",
            )}
          </p>
        )}
        <label className="field">
          <span>{l("Jam (dibulatkan 0,25)", "Hours (rounded to 0.25)")}</span>
          <NumberInput
            inputMode="decimal"
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            aria-label={l("Jam", "Hours")}
          />
        </label>
        <label className="field">
          <span>{l("Keterangan", "Description")}</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
        </label>
      </div>
    </Modal>
  );
}

/** Widget bilah atas: hanya tampil saat timer berjalan. */
export function TimerWidget() {
  const { l } = useI18n();
  const { timer, skew } = useTimer();
  const elapsed = useElapsed(timer, skew);
  const [stopping, setStopping] = useState(false);
  if (!timer) return null;
  return (
    <div className="top-timer" role="status" aria-live="off">
      <span className="top-timer-dot" aria-hidden />
      <Link
        href={timer.taskId ? `/projects/tasks/${timer.taskId}` : `/projects/${timer.projectId}`}
        className="top-timer-name"
        title={`${timer.projectCode} · ${timer.taskName ?? timer.projectName}`}
      >
        {timer.taskName ?? timer.projectName}
      </Link>
      <span className="top-timer-clock num">{clock(elapsed)}</span>
      <button
        type="button"
        className="top-timer-stop"
        aria-label={l("Hentikan timer", "Stop timer")}
        title={l("Hentikan timer", "Stop timer")}
        onClick={() => setStopping(true)}
      >
        ■
      </button>
      {stopping && <StopDialog timer={timer} elapsed={elapsed} onClose={() => setStopping(false)} />}
    </div>
  );
}

/** Tombol ▶ / ■ di tugas. */
export function TimerButton({ taskId, compact }: { taskId: string; compact?: boolean }) {
  const { l } = useI18n();
  const { timer, skew } = useTimer();
  const elapsed = useElapsed(timer?.taskId === taskId ? timer : null, skew);
  const [stopping, setStopping] = useState(false);
  const running = timer?.taskId === taskId;
  return (
    <>
      <button
        type="button"
        className={`timer-btn${running ? " running" : ""}${compact ? " compact" : ""}`}
        aria-pressed={running}
        title={running ? l("Hentikan timer", "Stop timer") : l("Mulai timer", "Start timer")}
        onClick={async () => {
          if (running) return setStopping(true);
          try {
            const r = await startTimer(taskId);
            if (r.stopped)
              toast.info(
                l(
                  `Timer sebelumnya dicatat ${Number(r.stopped.hours)} jam`,
                  `Previous timer logged ${Number(r.stopped.hours)} h`,
                ),
              );
          } catch (e) {
            toast.error(errorText(e));
          }
        }}
      >
        {running ? `■ ${clock(elapsed)}` : compact ? "▶" : `▶ ${l("Mulai timer", "Start timer")}`}
      </button>
      {stopping && timer && <StopDialog timer={timer} elapsed={elapsed} onClose={() => setStopping(false)} />}
    </>
  );
}
