"use client";

import { CompanyCalendar } from "../../../../components/hr/company-calendar";
import { useMe } from "../../../../components/me-context";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

/** Kalender perusahaan untuk semua karyawan; HR (hr.manage) mengelola acara. */
export default function CalendarPage() {
  const { l } = useI18n();
  const me = useMe();
  return (
    <>
      <header className="toolbar">
        <h1>{l("Kalender Perusahaan", "Company Calendar")}</h1>
      </header>
      <CompanyCalendar manage={can(me.permissions, "hr.manage")} />
    </>
  );
}
