"use client";

import { COMPANY_EVENT_KIND_LABEL, COMPANY_EVENT_KINDS, type CompanyEventKind } from "@erp/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, latest } from "../../lib/api";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { RefSelect } from "../ref-select";

export type CalendarKind = CompanyEventKind | "holiday" | "leave" | "birthday" | "anniversary";

export interface CalendarItem {
  id?: string;
  date: string;
  dateTo: string;
  kind: CalendarKind;
  title: string;
  detail?: string | null;
  time?: string | null;
  link?: string | null;
}

interface CalendarResponse {
  from: string;
  to: string;
  celebrations: boolean;
  items: CalendarItem[];
}

const KIND: Record<CalendarKind, [string, string, string]> = {
  event: ["Acara", "Event", "ev-event"],
  meeting: ["Rapat", "Meeting", "ev-event"],
  deadline: ["Batas waktu", "Deadline", "ev-deadline"],
  training: ["Pelatihan", "Training", "ev-training"],
  other: ["Lainnya", "Other", "ev-event"],
  holiday: ["Libur", "Holiday", "ev-holiday"],
  leave: ["Cuti", "Leave", "ev-leave"],
  birthday: ["Ulang tahun", "Birthday", "ev-celebrate"],
  anniversary: ["Masa kerja", "Work anniversary", "ev-celebrate"],
};

const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const covers = (it: CalendarItem, date: string) => it.date <= date && it.dateTo >= date;

const errorText = (e: unknown) =>
  e instanceof ApiError
    ? (Object.values(e.fieldErrors)[0] ?? e.message)
    : e instanceof Error
      ? e.message
      : String(e);

function useKindLabel() {
  const { l } = useI18n();
  return (k: CalendarKind) => l(KIND[k][0], KIND[k][1]);
}

function ItemLine({ it, showDate }: { it: CalendarItem; showDate?: boolean }) {
  const { l, locale } = useI18n();
  const label = useKindLabel();
  const title =
    it.kind === "birthday"
      ? l(`Ulang tahun ${it.title}`, `${it.title}'s birthday`)
      : it.kind === "anniversary"
        ? l(
            `${it.title} · ${it.detail} bergabung`,
            `${it.title} · ${it.detail?.replace("tahun", "years")} of service`,
          )
        : it.kind === "leave"
          ? l(`${it.title} cuti`, `${it.title} on leave`)
          : it.title;
  const detail = it.kind === "anniversary" ? null : it.detail;
  return (
    <>
      <span className={`cal-dot ${KIND[it.kind][2]}`} aria-hidden />
      {showDate && <small className="muted">{formatDate(it.date, locale)} · </small>}
      {it.time && <small className="muted">{it.time} </small>}
      {it.link ? <Link href={it.link}>{title}</Link> : <span>{title}</span>}
      {detail && <small className="muted"> · {detail}</small>}
      <span className="sr-only"> ({label(it.kind)})</span>
    </>
  );
}

/** Agenda ringkas N hari ke depan untuk portal karyawan. */
export function MyAgenda({ days = 14 }: { days?: number }) {
  const { l } = useI18n();
  const [items, setItems] = useState<CalendarItem[] | null>(null);
  useEffect(() => {
    const from = todayIso();
    latest(
      "hr/company-calendar",
      api<CalendarResponse>(`/me/calendar?from=${from}&to=${addDays(from, days - 1)}`),
    ).then(
      (r) => setItems(r.items),
      () => setItems(null),
    );
  }, [days]);
  if (!items) return null;
  return (
    <section className="panel">
      <header className="toolbar">
        <h2>{l(`Agenda ${days} hari`, `Next ${days} days`)}</h2>
        <Link href="/me/calendar">{l("Buka kalender", "Open calendar")}</Link>
      </header>
      {items.length === 0 ? (
        <p className="muted">{l("Tidak ada agenda.", "Nothing scheduled.")}</p>
      ) : (
        <ul className="plain-list cal-list">
          {items.slice(0, 12).map((it, i) => (
            <li key={`${it.kind}-${it.id ?? it.title}-${it.date}-${i}`}>
              <ItemLine it={it} showDate />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface EventForm {
  id: string;
  title: string;
  kind: CompanyEventKind;
  dateFrom: string;
  dateTo: string;
  allDay: boolean;
  timeFrom: string;
  timeTo: string;
  location: string;
  departmentId: string;
  description: string;
}

/** Kalender bulanan: acara perusahaan, libur, cuti rekan, pelatihan saya, ulang tahun & masa kerja. */
export function CompanyCalendar({ manage }: { manage: boolean }) {
  const { l, locale } = useI18n();
  const label = useKindLabel();
  const [month, setMonth] = useState(() => todayIso().slice(0, 7));
  const [data, setData] = useState<CalendarResponse | null>(null);
  const [form, setForm] = useState<EventForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const first = `${month}-01`;
  const startWeekday = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Senin = 0
  const gridStart = addDays(first, -startWeekday);
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const load = useCallback(
    () =>
      latest(
        "hr/company-calendar:2",
        api<CalendarResponse>(`/me/calendar?from=${gridStart}&to=${addDays(gridStart, 41)}`),
      ).then(
        (r) => {
          setData(r);
          setError(null);
        },
        (e) => setError(errorText(e)),
      ),
    [gridStart],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const shift = (n: number) => {
    const [y, m] = month.split("-").map(Number) as [number, number];
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setMonth(d.toISOString().slice(0, 7));
  };
  const today = todayIso();
  const monthLabel = new Date(`${first}T00:00:00Z`).toLocaleDateString(locale === "id" ? "id-ID" : "en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const weekdays =
    locale === "id"
      ? ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"]
      : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const items = data?.items ?? [];
  const inMonth = days.filter((d) => d.startsWith(month));
  const empty: EventForm = {
    id: "",
    title: "",
    kind: "event",
    dateFrom: today,
    dateTo: today,
    allDay: true,
    timeFrom: "",
    timeTo: "",
    location: "",
    departmentId: "",
    description: "",
  };
  const save = async () => {
    if (!form) return;
    setError(null);
    try {
      const body = {
        title: form.title,
        kind: form.kind,
        dateFrom: form.dateFrom,
        dateTo: form.dateTo || form.dateFrom,
        allDay: form.allDay,
        timeFrom: form.allDay ? null : form.timeFrom || null,
        timeTo: form.allDay ? null : form.timeTo || null,
        location: form.location || null,
        departmentId: form.departmentId || null,
        description: form.description || null,
      };
      await api(form.id ? `/company-events/${form.id}` : "/company-events", {
        method: form.id ? "PUT" : "POST",
        body,
      });
      setForm(null);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const edit = async (id: string) => {
    const rows = await api<
      {
        id: string;
        title: string;
        kind: CompanyEventKind;
        dateFrom: string;
        dateTo: string;
        allDay: boolean;
        timeFrom: string | null;
        timeTo: string | null;
        location: string | null;
        departmentId: string | null;
        description: string | null;
      }[]
    >(`/company-events?from=${gridStart}&to=${addDays(gridStart, 41)}`);
    const e = rows.find((r) => r.id === id);
    if (e)
      setForm({
        id: e.id,
        title: e.title,
        kind: e.kind,
        dateFrom: e.dateFrom,
        dateTo: e.dateTo,
        allDay: e.allDay,
        timeFrom: e.timeFrom?.slice(0, 5) ?? "",
        timeTo: e.timeTo?.slice(0, 5) ?? "",
        location: e.location ?? "",
        departmentId: e.departmentId ?? "",
        description: e.description ?? "",
      });
  };
  return (
    <section className="panel stack">
      <header className="toolbar">
        <div className="cal-nav">
          <button
            type="button"
            onClick={() => shift(-1)}
            aria-label={l("Bulan sebelumnya", "Previous month")}
          >
            ‹
          </button>
          <strong className="cal-month">{monthLabel}</strong>
          <button type="button" onClick={() => shift(1)} aria-label={l("Bulan berikutnya", "Next month")}>
            ›
          </button>
          <button type="button" className="link" onClick={() => setMonth(today.slice(0, 7))}>
            {l("Hari ini", "Today")}
          </button>
        </div>
        {manage && !form && (
          <button type="button" className="primary" onClick={() => setForm(empty)}>
            {l("+ Acara", "+ Event")}
          </button>
        )}
      </header>
      <p className="cal-legend muted">
        {(["event", "deadline", "training", "holiday", "leave", "birthday"] as CalendarKind[]).map((k) => (
          <span key={k}>
            <span className={`cal-dot ${KIND[k][2]}`} aria-hidden />{" "}
            {k === "birthday" ? l("Ulang tahun & masa kerja", "Birthdays & anniversaries") : label(k)}
          </span>
        ))}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {form && (
        <form
          className="inline-panel"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="field">
            <span>{l("Judul *", "Title *")}</span>
            <input
              required
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </label>
          <label className="field">
            <span>{l("Jenis", "Kind")}</span>
            <select
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as CompanyEventKind })}
            >
              {COMPANY_EVENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {l(COMPANY_EVENT_KIND_LABEL[k].id, COMPANY_EVENT_KIND_LABEL[k].en)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{l("Mulai", "From")}</span>
            <input
              type="date"
              required
              value={form.dateFrom}
              onChange={(e) =>
                setForm({
                  ...form,
                  dateFrom: e.target.value,
                  dateTo: form.dateTo < e.target.value ? e.target.value : form.dateTo,
                })
              }
            />
          </label>
          <label className="field">
            <span>{l("Selesai", "To")}</span>
            <input
              type="date"
              required
              value={form.dateTo}
              onChange={(e) => setForm({ ...form, dateTo: e.target.value })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.allDay}
              onChange={(e) => setForm({ ...form, allDay: e.target.checked })}
            />{" "}
            {l("Sepanjang hari", "All day")}
          </label>
          {!form.allDay && (
            <>
              <label className="field">
                <span>{l("Jam mulai", "Start time")}</span>
                <input
                  type="time"
                  value={form.timeFrom}
                  onChange={(e) => setForm({ ...form, timeFrom: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{l("Jam selesai", "End time")}</span>
                <input
                  type="time"
                  value={form.timeTo}
                  onChange={(e) => setForm({ ...form, timeTo: e.target.value })}
                />
              </label>
            </>
          )}
          <label className="field">
            <span>{l("Lokasi", "Location")}</span>
            <input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
          </label>
          <label className="field">
            <span>{l("Khusus departemen", "Department only")}</span>
            <RefSelect
              name="departmentId"
              resource="departments"
              display="name"
              value={form.departmentId}
              onChange={(v) => setForm({ ...form, departmentId: v })}
            />
          </label>
          <label className="field">
            <span>{l("Keterangan", "Description")}</span>
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </label>
          <button className="primary">{l("Simpan", "Save")}</button>
          {form.id && (
            <button
              type="button"
              className="danger"
              onClick={async () => {
                try {
                  await api(`/company-events/${form.id}`, { method: "DELETE" });
                  setForm(null);
                  await load();
                } catch (e) {
                  setError(errorText(e));
                }
              }}
            >
              {l("Hapus", "Delete")}
            </button>
          )}
          <button type="button" className="link" onClick={() => setForm(null)}>
            {l("Batal", "Cancel")}
          </button>
        </form>
      )}
      <div className="cal-grid" role="grid" aria-label={monthLabel}>
        <div role="row" className="cal-week">
          {weekdays.map((w) => (
            <div key={w} className="cal-head" role="columnheader">
              {w}
            </div>
          ))}
        </div>
        {Array.from({ length: Math.ceil(days.length / 7) }, (_, w) => (
          <div key={w} role="row" className="cal-week">
            {days.slice(w * 7, w * 7 + 7).map((d) => {
              const dayItems = items.filter((it) => covers(it, d));
              return (
                <div
                  key={d}
                  role="gridcell"
                  className={`cal-cell${d.startsWith(month) ? "" : " out"}${d === today ? " today" : ""}${dayItems.some((x) => x.kind === "holiday") ? " holiday" : ""}`}
                >
                  <span className="cal-day">{Number(d.slice(8))}</span>
                  {dayItems.slice(0, 4).map((it, i) => (
                    <button
                      key={`${it.kind}-${it.id ?? it.title}-${i}`}
                      type="button"
                      className={`cal-chip ${KIND[it.kind][2]}`}
                      title={[it.time, it.title, it.detail].filter(Boolean).join(" · ")}
                      disabled={!(manage && it.id)}
                      onClick={() => it.id && void edit(it.id)}
                    >
                      {it.kind === "birthday" ? "🎂 " : it.kind === "anniversary" ? "★ " : ""}
                      {it.title}
                    </button>
                  ))}
                  {dayItems.length > 4 && (
                    <small className="muted">
                      +{dayItems.length - 4} {l("lagi", "more")}
                    </small>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {/* Ponsel: daftar per tanggal (grid disembunyikan lewat CSS). */}
      <div className="cal-agenda">
        {inMonth.filter((d) => items.some((it) => covers(it, d))).length === 0 ? (
          <p className="muted">{l("Tidak ada agenda bulan ini.", "Nothing this month.")}</p>
        ) : (
          inMonth
            .filter((d) => items.some((it) => covers(it, d)))
            .map((d) => (
              <div key={d}>
                <h3 className={d === today ? "today" : undefined}>{formatDate(d, locale)}</h3>
                <ul className="plain-list cal-list">
                  {items
                    .filter((it) => covers(it, d))
                    .map((it, i) => (
                      <li key={`${it.kind}-${it.id ?? it.title}-${i}`}>
                        {manage && it.id ? (
                          <button type="button" className="link" onClick={() => void edit(it.id!)}>
                            <ItemLine it={it} />
                          </button>
                        ) : (
                          <ItemLine it={it} />
                        )}
                      </li>
                    ))}
                </ul>
              </div>
            ))
        )}
      </div>
      {data && !data.celebrations && (
        <p className="muted small">
          {l(
            "Ulang tahun & masa kerja tidak ditampilkan (diatur HR di Pengaturan Payroll).",
            "Birthdays & anniversaries are hidden (set by HR in Payroll Settings).",
          )}
        </p>
      )}
    </section>
  );
}
