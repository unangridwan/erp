"use client";

import { LetterTemplates } from "../../../../components/hr/letters";
import { useMe } from "../../../../components/me-context";
import { useI18n } from "../../../../lib/i18n";
import { can } from "../../../../lib/resources";

/** Template surat SDM: pengangkatan, SK mutasi/promosi, keterangan kerja. */
export default function LetterTemplatesPage() {
  const { l } = useI18n();
  const me = useMe();
  return (
    <>
      <header className="toolbar">
        <h1>{l("Template Surat", "Letter Templates")}</h1>
      </header>
      <p className="muted">
        {l(
          "Isi surat memakai placeholder seperti {nama} atau {jabatan} yang diisi otomatis dari data karyawan. Tanpa template perusahaan, surat memakai template sistem.",
          "Letter bodies use placeholders such as {nama} or {jabatan}, filled from employee data. Without a company template, the system template is used.",
        )}
      </p>
      <LetterTemplates manage={can(me.permissions, "hr.manage")} />
    </>
  );
}
