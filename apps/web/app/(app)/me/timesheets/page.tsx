"use client";

import { MyTimesheet } from "../../../../components/project/my-timesheet";
import { useI18n } from "../../../../lib/i18n";

/** Timesheet saya: isi jam kerja proyek per minggu. */
export default function MyTimesheetPage() {
  const { l } = useI18n();
  return (
    <>
      <header className="toolbar">
        <h1>{l("Timesheet Saya", "My Timesheet")}</h1>
      </header>
      <section className="panel">
        <MyTimesheet />
      </section>
    </>
  );
}
