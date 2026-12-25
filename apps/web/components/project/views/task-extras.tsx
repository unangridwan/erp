"use client";

import {
  RECURRENCE_FREQ_LABEL,
  RECURRENCE_FREQ_VALUES,
  WEEKDAY_SHORT,
  describeRecurrence,
  type Recurrence,
  type RecurrenceFreq,
} from "@erp/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { toast } from "../../feedback";
import { errorText } from "../common";
import { NumberInput } from "../../number-input";

/** Tombol Ikuti / Berhenti mengikuti beserta daftar pengikut. */
export function WatchButton({ taskId, version }: { taskId: string; version: number }) {
  const { l } = useI18n();
  const [state, setState] = useState<{ watching: boolean; users: { id: string; name: string }[] } | null>(
    null,
  );
  const load = useCallback(
    () => api<typeof state>(`/project-tasks/${taskId}/watchers`).then(setState, () => setState(null)),
    [taskId],
  );
  useEffect(() => {
    void load();
  }, [load, version]);
  if (!state) return null;
  return (
    <button
      type="button"
      className={`watch-btn${state.watching ? " on" : ""}`}
      aria-pressed={state.watching}
      title={state.users.map((u) => u.name).join(", ") || l("Belum ada pengikut", "No watchers yet")}
      onClick={async () => {
        try {
          setState(
            await api(`/project-tasks/${taskId}/watch`, {
              method: "PUT",
              body: { watching: !state.watching },
            }),
          );
        } catch (e) {
          toast.error(errorText(e));
        }
      }}
    >
      {state.watching ? "🔔" : "🔕"} {state.watching ? l("Mengikuti", "Watching") : l("Ikuti", "Watch")}{" "}
      <small className="muted">{state.users.length}</small>
    </button>
  );
}

/** Pengaturan tugas berulang (ringkasan + editor lipat). */
export function RecurrenceCell({
  value,
  disabled,
  onChange,
}: {
  value: Recurrence | null;
  disabled?: boolean;
  onChange: (v: Recurrence | null) => void;
}) {
  const { l, locale } = useI18n();
  const lang = locale === "id" ? 0 : 1;
  const [open, setOpen] = useState(false);
  const [freq, setFreq] = useState<RecurrenceFreq | "">(value?.freq ?? "");
  const [interval, setInterval] = useState(value?.interval ?? 1);
  const [weekdays, setWeekdays] = useState<number[]>(value?.weekdays ?? []);
  const [until, setUntil] = useState(value?.until ?? "");
  const [count, setCount] = useState(value?.count ? String(value.count) : "");
  useEffect(() => {
    setFreq(value?.freq ?? "");
    setInterval(value?.interval ?? 1);
    setWeekdays(value?.weekdays ?? []);
    setUntil(value?.until ?? "");
    setCount(value?.count ? String(value.count) : "");
  }, [value]);
  const summary = value ? describeRecurrence(value, lang) : l("Tidak berulang", "Does not repeat");
  if (disabled) return <span className={value ? "" : "muted"}>{summary}</span>;
  if (!open)
    return (
      <button type="button" className="link" onClick={() => setOpen(true)}>
        {value ? `🔁 ${summary}` : summary}
      </button>
    );
  return (
    <div className="recurrence-editor stack">
      <div className="inline-panel">
        <label className="field">
          <span>{l("Ulangi", "Repeat")}</span>
          <select value={freq} onChange={(e) => setFreq(e.target.value as RecurrenceFreq | "")}>
            <option value="">{l("Tidak berulang", "Does not repeat")}</option>
            {RECURRENCE_FREQ_VALUES.map((f) => (
              <option key={f} value={f}>
                {RECURRENCE_FREQ_LABEL[f][lang]}
              </option>
            ))}
          </select>
        </label>
        {freq && (
          <label className="field">
            <span>{l("Setiap", "Every")}</span>
            <input
              type="number"
              min={1}
              max={99}
              value={interval}
              onChange={(e) => setInterval(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>
        )}
      </div>
      {freq === "weekly" && (
        <div className="weekday-toggle" role="group" aria-label={l("Hari", "Days")}>
          {WEEKDAY_SHORT.map((d, i) => (
            <button
              key={i}
              type="button"
              aria-pressed={weekdays.includes(i)}
              className={weekdays.includes(i) ? "active" : ""}
              onClick={() =>
                setWeekdays((w) =>
                  w.includes(i) ? w.filter((x) => x !== i) : [...w, i].sort((a, b) => a - b),
                )
              }
            >
              {d[lang]}
            </button>
          ))}
        </div>
      )}
      {freq && (
        <div className="inline-panel">
          <label className="field">
            <span>{l("Sampai tanggal", "Until")}</span>
            <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
          </label>
          <label className="field">
            <span>{l("Atau sebanyak (kali)", "Or times")}</span>
            <NumberInput min={1} max={500} value={count} onChange={(e) => setCount(e.target.value)} />
          </label>
        </div>
      )}
      <p className="muted small">
        {l(
          "Saat tugas diselesaikan, kejadian berikutnya dibuat otomatis dengan checklist direset.",
          "When the task is completed, the next occurrence is created with its checklist reset.",
        )}
      </p>
      <div className="form-actions">
        <button
          type="button"
          className="primary"
          onClick={() => {
            onChange(
              freq
                ? {
                    freq,
                    interval,
                    weekdays: freq === "weekly" && weekdays.length ? weekdays : undefined,
                    until: until || null,
                    count: count ? Number(count) : null,
                  }
                : null,
            );
            setOpen(false);
          }}
        >
          {l("Simpan", "Save")}
        </button>
        <button type="button" className="link" onClick={() => setOpen(false)}>
          {l("Batal", "Cancel")}
        </button>
      </div>
    </div>
  );
}
