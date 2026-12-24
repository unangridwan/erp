import { ForbiddenException } from "@nestjs/common";
import { schema, sql, type Db, type SQL } from "@erp/db";
import { ACCESS_LEVEL, hasPermission } from "@erp/shared";
import { companyReaders } from "../activity/readers.js";
import { currentContext } from "../common/request-context.js";

/**
 * Akses proyek satu pintu. Aturannya hidup di fungsi SQL `project_role` / `project_space_role` (migrasi 0106) supaya
 * daftar, detail, hitungan, dan tautan memakai keputusan yang sama: 0 = tidak terlihat, 1 = lihat & komentar, 2 = ubah,
 * 3 = kelola. Pemegang `project.manage` dan penjadwal (tanpa pengguna) selalu 3.
 */
const caller = () => {
  const ctx = currentContext();
  return {
    userId: ctx.userId || null,
    manage: !ctx.userId || hasPermission(ctx.permissions, "project.manage"),
  };
};

/** Kolom atau ekspresi SQL berisi id. */
type Ref = SQL | typeof schema.projects.id | { getSQL(): SQL };

/** Peran pemanggil di proyek (0–3; null bila proyek tidak ada). */
export function projectRole(projectId: Ref) {
  const c = caller();
  return sql<number>`project_role(${projectId}, ${c.userId}::uuid, ${c.manage}::boolean)`;
}
export function spaceRole(spaceId: Ref) {
  const c = caller();
  return sql<number>`project_space_role(${spaceId}, ${c.userId}::uuid, ${c.manage}::boolean)`;
}
export const canSeeProject = (projectId: Ref) => sql`${projectRole(projectId)} > ${ACCESS_LEVEL.none}`;
export const canSeeTask = (taskId: Ref) =>
  sql`(select ${projectRole(sql`vt.project_id`)} from project_tasks vt where vt.id = ${taskId}) > 0`;

/** Halaman Docs: mengikuti proyek atau ruangnya; halaman perusahaan terbuka bagi pembaca Docs. */
export const canSeeDocScope = (projectId: Ref, spaceId: Ref) =>
  sql`(${projectId} is null or ${canSeeProject(projectId)}) and (${spaceId} is null or ${spaceRole(spaceId)} > 0)`;

/** Catatan (kolom model & id) yang menempel pada proyek/tugas/halaman terbatas ikut tersembunyi. */
export const canSeeLinkedRecord = (model: Ref, id: Ref) => sql`coalesce(case ${model}
  when 'project' then ${canSeeProject(id)}
  when 'project_task' then ${canSeeTask(id)}
  when 'doc_page' then (select ${canSeeDocScope(sql`vd.project_id`, sql`vd.space_id`)} from doc_pages vd where vd.id = ${id})
  end, true)`;

export function assertProjectEditor(role: number | undefined) {
  if ((role ?? ACCESS_LEVEL.none) < ACCESS_LEVEL.editor)
    throw new ForbiddenException("Akses Anda di proyek ini hanya lihat & komentar");
}

/** Pengguna (dari `userIds`) yang bisa melihat proyek; untuk notifikasi, sebutan, dan penugasan. */
export const projectReaders = (tx: Db, projectId: string, companyId: string, userIds: string[]) =>
  readersOf(tx, companyId, userIds, (u) => sql`project_role(${projectId}::uuid, ${u}, false)`);
export const spaceReaders = (tx: Db, spaceId: string, companyId: string, userIds: string[]) =>
  readersOf(tx, companyId, userIds, (u) => sql`project_space_role(${spaceId}::uuid, ${u}, false)`);

async function readersOf(tx: Db, companyId: string, userIds: string[], role: (user: SQL) => SQL) {
  const ids = [...new Set(userIds.filter(Boolean))];
  const out = new Set<string>();
  if (!ids.length) return out;
  const U = schema.users;
  const rows = await tx.execute<{ id: string }>(sql`
    select ${U.id} as id from ${U} where ${U.id} in (${sql.join(
      ids.map((i) => sql`${i}::uuid`),
      sql`, `,
    )}) and ${role(sql`${U.id}`)} > 0`);
  for (const r of rows) out.add(r.id);
  const rest = ids.filter((i) => !out.has(i));
  // Pengelola proyek (project.manage) melihat semua proyek perusahaan.
  if (rest.length)
    for (const m of await companyReaders(tx, companyId, "project.manage", { ids: rest })) out.add(m.id);
  return out;
}
