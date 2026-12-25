import { and, eq, inArray, isNull, lt, or, schema, sql, type Db } from "@erp/db";
import { ForbiddenException } from "@nestjs/common";
import { canEditPersonal, canEditSalary, canViewPersonal, canViewSalary } from "@erp/shared";
import { currentContext } from "../common/request-context.js";

const AP = schema.applicants;

/** Kolom data pribadi yang dicatat di log akses. */
export type PersonalField = "nik" | "npwp" | "bankAccount" | "kkNo" | "salary";

/**
 * Catat akses data pribadi karyawan (UU PDP): siapa, data apa, untuk apa. Akses karyawan atas datanya sendiri tidak
 * dicatat. `employeeId` kosong + `count` = akses massal (mis. ekspor).
 */
export async function logPersonalDataAccess(
  tx: Db,
  input: {
    employeeId?: string | null;
    employeeUserId?: string | null;
    fields: PersonalField[];
    purpose: string;
    count?: number;
  },
) {
  const ctx = currentContext();
  if (!input.fields.length) return;
  if (input.employeeUserId && input.employeeUserId === ctx.userId) return;
  await tx.insert(schema.personalDataAccessLogs).values({
    companyId: ctx.companyId,
    userId: ctx.userId,
    employeeId: input.employeeId ?? null,
    fields: input.fields,
    purpose: input.purpose.slice(0, 200),
    recordCount: input.count ?? 1,
  });
}

/** Bidang terenkripsi yang terisi pada data karyawan. */
export function filledPersonalFields(e: {
  nikEnc: string | null;
  npwpEnc: string | null;
  bankAccountEnc: string | null;
  kkNoEnc: string | null;
}): PersonalField[] {
  return [
    e.nikEnc ? "nik" : null,
    e.npwpEnc ? "npwp" : null,
    e.bankAccountEnc ? "bankAccount" : null,
    e.kkNoEnc ? "kkNo" : null,
  ].filter((f): f is PersonalField => f !== null);
}

/**
 * Batalkan penawaran yang masih aktif (pelamar ditolak/dianonimkan) beserta permintaan persetujuannya yang belum
 * diputuskan.
 */
export async function cancelActiveOffers(tx: Db, applicantIds: string[]) {
  if (!applicantIds.length) return;
  const JO = schema.jobOffers;
  const rows = await tx
    .update(JO)
    .set({ state: "cancel", updatedAt: sql`now()` })
    .where(and(inArray(JO.applicantId, applicantIds), inArray(JO.state, ["draft", "sent", "accepted"])))
    .returning({ requestId: JO.approvalRequestId });
  const requests = rows.map((r) => r.requestId).filter((x): x is string => !!x);
  if (requests.length)
    await tx
      .update(schema.approvalRequests)
      .set({ state: "cancel", updatedAt: sql`now()` })
      .where(
        and(
          inArray(schema.approvalRequests.id, requests),
          inArray(schema.approvalRequests.state, ["draft", "submitted"]),
        ),
      );
}

/**
 * Anonimkan pelamar (UU PDP: hak penghapusan / masa retensi habis): identitas & catatan dihapus, berkas CV dan
 * dokumen pelamar serta isi & nilai penawarannya dihapus; statistik rekrutmen (tahap, sumber, tanggal) tetap.
 */
export async function anonymizeApplicants(tx: Db, applicantIds: string[]) {
  if (!applicantIds.length) return 0;
  // Pelamar yang sudah menjadi karyawan dikelola di data karyawan: dokumen & penawarannya tidak disentuh.
  const ids = (
    await tx
      .select({ id: AP.id })
      .from(AP)
      .where(and(inArray(AP.id, applicantIds), isNull(AP.employeeId)))
      .for("update")
  ).map((r) => r.id);
  if (!ids.length) return 0;
  await tx.delete(schema.hrDocuments).where(inArray(schema.hrDocuments.applicantId, ids));
  await tx
    .update(schema.applicantInterviews)
    .set({ result: null })
    .where(inArray(schema.applicantInterviews.applicantId, ids));
  await cancelActiveOffers(tx, ids);
  await tx
    .update(schema.jobOffers)
    .set({ body: "", wage: "0", benefits: null, responseNote: null, updatedAt: sql`now()` })
    .where(inArray(schema.jobOffers.applicantId, ids));
  const rows = await tx
    .update(AP)
    .set({
      name: "Pelamar (dianonimkan)",
      email: null,
      phone: null,
      notes: null,
      expectedWage: null,
      refuseReason: null,
      anonymizedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(and(inArray(AP.id, ids), isNull(AP.anonymizedAt), isNull(AP.employeeId)))
    .returning({ id: AP.id });
  return rows.length;
}

/**
 * Masa retensi data pelamar: pelamar yang ditolak, atau lowongannya sudah ditutup tanpa diterima, lebih lama dari
 * `months` bulan sejak tahap terakhirnya, dianonimkan.
 */
export async function runApplicantRetention(tx: Db, companyId: string, months: number | null) {
  if (!months) return 0;
  const cutoff = sql`now() - make_interval(months => ${months})`;
  const due = await tx
    .select({ id: AP.id })
    .from(AP)
    .innerJoin(schema.jobOpenings, eq(schema.jobOpenings.id, AP.openingId))
    .where(
      and(
        eq(AP.companyId, companyId),
        isNull(AP.anonymizedAt),
        isNull(AP.employeeId),
        or(eq(AP.stage, "refused"), eq(schema.jobOpenings.state, "closed")),
        lt(AP.stageChangedAt, cutoff),
      ),
    );
  return anonymizeApplicants(
    tx,
    due.map((d) => d.id),
  );
}

/** Pemanggil boleh melihat nominal gaji & kompensasi karyawan. */
export const salaryVisible = () => canViewSalary(currentContext().permissions);
/** Pemanggil boleh mengubah nominal gaji (kontrak, tunjangan). */
export const salaryEditable = () => canEditSalary(currentContext().permissions);
/** Pemanggil boleh melihat data pribadi sensitif (NIK, NPWP, KK, rekening) tanpa disamarkan. */
export const personalVisible = () => canViewPersonal(currentContext().permissions);
export const personalEditable = () => canEditPersonal(currentContext().permissions);

/** Tolak bila pemanggil tidak punya hak melihat gaji (untuk dokumen/laporan yang seluruh isinya nominal). */
export function assertSalaryVisible() {
  if (!salaryVisible()) throw new ForbiddenException("Butuh hak Gaji & kompensasi untuk melihat data ini");
}

/** Tolak perubahan nominal gaji (kontrak, tunjangan) oleh pemanggil tanpa hak ubah gaji. */
export function assertSalaryEditable() {
  if (!salaryEditable()) throw new ForbiddenException("Butuh hak Gaji & kompensasi untuk mengubah gaji");
}

/**
 * Sembunyikan nominal gaji dari sebuah baris bagi pemanggil tanpa hak gaji: kunci yang disebut menjadi `null` dan
 * baris ditandai `salaryHidden` agar tampilan bisa menjelaskan mengapa kosong.
 */
export function hideSalary<T extends Record<string, unknown>>(row: T, keys: readonly (keyof T)[]): T {
  if (salaryVisible()) return row;
  const out: Record<string, unknown> = { ...row, salaryHidden: true };
  for (const k of keys) out[k as string] = Array.isArray(row[k]) ? [] : null;
  return out as T;
}
