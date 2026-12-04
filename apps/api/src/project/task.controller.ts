import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from "@nestjs/common";
import { eq, schema } from "@erp/db";
import {
  checklistItemSchema,
  checklistPatchSchema,
  projectFieldSchema,
  projectStagesSchema,
  projectTaskV2Schema,
  projectViewPatchSchema,
  projectViewSchema,
  taskBulkSchema,
  taskDependencySchema,
  taskMoveSchema,
  taskPatchSchema,
  taskReorderSchema,
} from "@erp/shared";
import { z } from "zod";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { parse } from "../common/zod.js";
import { ProjectService } from "./project.service.js";
import { TaskService } from "./task.service.js";

/** Tab Tugas proyek: papan lengkap, status per proyek, field kustom, view tersimpan. */
@Controller("projects")
export class ProjectBoardController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(TaskService) private readonly tasks: TaskService,
  ) {}

  @Get(":id/tasks")
  @RequirePermission("project.read")
  board(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => this.tasks.board(tx, await this.projects.find(tx, id)));
  }

  @Get(":id/stages")
  @RequirePermission("project.read")
  stages(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const p = await this.projects.find(tx, id);
      return this.projects.stages(tx, p.companyId, p.id);
    });
  }

  /** Simpan status khusus proyek ini (pertama kali = menyalin dari status bawaan). */
  @Put(":id/stages")
  @RequirePermission("project.read")
  saveStages(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectStagesSchema, body);
    return this.tenantDb.run(async (tx) =>
      this.tasks.saveStages(tx, await this.projects.find(tx, id), input),
    );
  }

  /** Kembali memakai status bawaan perusahaan. */
  @Delete(":id/stages")
  @RequirePermission("project.read")
  resetStages(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => this.tasks.resetStages(tx, await this.projects.find(tx, id)));
  }

  @Get(":id/fields")
  @RequirePermission("project.read")
  fields(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => this.tasks.fields(tx, (await this.projects.find(tx, id)).id));
  }

  @Post(":id/fields")
  @RequirePermission("project.read")
  createField(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectFieldSchema, body);
    return this.tenantDb.run(async (tx) =>
      this.tasks.createField(tx, await this.projects.find(tx, id), input),
    );
  }

  @Post(":id/views")
  @RequirePermission("project.read")
  createView(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectViewSchema, body);
    return this.tenantDb.run(async (tx) =>
      this.tasks.createView(tx, await this.projects.find(tx, id), input),
    );
  }
}

const moveSchema = taskMoveSchema.extend({ force: z.boolean().optional() });

/** Tugas proyek: buat, detail, edit sebagian, pindah, massal, urut, duplikat, checklist, dependensi. */
@Controller("project-tasks")
export class TasksController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(TaskService) private readonly tasks: TaskService,
  ) {}

  @Post()
  @RequirePermission("project.write")
  create(@Body() body: unknown) {
    const input = parse(projectTaskV2Schema, body);
    return this.tenantDb.run((tx) => this.tasks.create(tx, input));
  }

  /** Ubah banyak tugas sekaligus atau hapus. */
  @Post("bulk")
  @HttpCode(200)
  @RequirePermission("project.write")
  bulk(@Body() body: unknown) {
    const input = parse(taskBulkSchema, body);
    return this.tenantDb.run(async (tx) => {
      const ids = [...new Set(input.ids)];
      if (input.action === "delete") {
        for (const id of ids) {
          // Subtugas yang induknya sudah terhapus ikut hilang (cascade).
          const [exists] = await tx
            .select({ id: schema.projectTasks.id })
            .from(schema.projectTasks)
            .where(eq(schema.projectTasks.id, id));
          if (exists) await this.tasks.remove(tx, id);
        }
        return { count: ids.length };
      }
      const s = input.set;
      for (const id of ids) {
        const current = await this.tasks.findTask(tx, id);
        let assigneeIds = s.assigneeIds;
        if (s.addAssigneeIds?.length)
          assigneeIds = [
            ...new Set([...(assigneeIds ?? (await this.tasks.assigneeIds(tx, id))), ...s.addAssigneeIds]),
          ];
        let tags: string[] | undefined;
        if (s.addTags?.length || s.removeTags?.length) {
          const remove = new Set((s.removeTags ?? []).map((t) => t.toLowerCase()));
          const merged = [...current.tags, ...(s.addTags ?? [])].filter((t) => !remove.has(t.toLowerCase()));
          tags = merged.filter((t, i) => merged.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i);
        }
        await this.tasks.patch(tx, id, {
          stageId: s.stageId,
          priority: s.priority,
          assigneeIds,
          tags,
          dateStart: s.dateStart,
          dateDeadline: s.dateDeadline,
          force: input.force,
        });
      }
      return { count: ids.length };
    });
  }

  @Post("reorder")
  @HttpCode(200)
  @RequirePermission("project.write")
  reorder(@Body() body: unknown) {
    const input = parse(taskReorderSchema, body);
    return this.tenantDb.run((tx) => this.tasks.reorder(tx, input.ids, input.stageId));
  }

  @Get(":id")
  @RequirePermission("project.read")
  detail(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.tasks.detail(tx, id));
  }

  @Patch(":id")
  @RequirePermission("project.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(taskPatchSchema, body);
    return this.tenantDb.run((tx) => this.tasks.patch(tx, id, input));
  }

  /** Pindah status (seret di papan), opsional urutan baru. */
  @Post(":id/move")
  @HttpCode(200)
  @RequirePermission("project.write")
  move(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(moveSchema, body);
    return this.tenantDb.run(async (tx) => {
      const row = await this.tasks.patch(tx, id, { stageId: input.stageId, force: input.force });
      if (input.sequence == null) return row;
      const [moved] = await tx
        .update(schema.projectTasks)
        .set({ sequence: input.sequence })
        .where(eq(schema.projectTasks.id, id))
        .returning();
      return moved;
    });
  }

  @Post(":id/duplicate")
  @RequirePermission("project.write")
  duplicate(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.tasks.duplicate(tx, id));
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("project.write")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) => this.tasks.remove(tx, id));
  }

  @Post(":id/checklist")
  @RequirePermission("project.write")
  addChecklist(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(checklistItemSchema, body);
    return this.tenantDb.run((tx) => this.tasks.addChecklist(tx, id, input));
  }

  @Patch("checklist/:itemId")
  @RequirePermission("project.write")
  updateChecklist(@Param("itemId", ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    const input = parse(checklistPatchSchema, body);
    return this.tenantDb.run((tx) => this.tasks.updateChecklist(tx, itemId, input));
  }

  @Delete("checklist/:itemId")
  @HttpCode(204)
  @RequirePermission("project.write")
  async removeChecklist(@Param("itemId", ParseUUIDPipe) itemId: string) {
    await this.tenantDb.run((tx) => this.tasks.removeChecklist(tx, itemId));
  }

  @Post(":id/dependencies")
  @RequirePermission("project.write")
  addDependency(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(taskDependencySchema, body);
    return this.tenantDb.run((tx) => this.tasks.addDependency(tx, id, input.dependsOnId));
  }

  @Delete(":id/dependencies/:depId")
  @HttpCode(204)
  @RequirePermission("project.write")
  async removeDependency(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("depId", ParseUUIDPipe) depId: string,
  ) {
    await this.tenantDb.run((tx) => this.tasks.removeDependency(tx, id, depId));
  }
}

@Controller("project-fields")
export class ProjectFieldsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(TaskService) private readonly tasks: TaskService,
  ) {}

  @Put(":id")
  @RequirePermission("project.read")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectFieldSchema, body);
    return this.tenantDb.run((tx) => this.tasks.updateField(tx, id, input));
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("project.read")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) => this.tasks.removeField(tx, id));
  }
}

/**
 * View tersimpan: milik sendiri (semua pembaca proyek) atau bersama (pengelola proyek). Cukup login karena menghapus
 * view pribadi bukan aksi hapus data bisnis; hak baca proyek diperiksa di service.
 */
@Controller("project-views")
export class ProjectViewsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(TaskService) private readonly tasks: TaskService,
  ) {}

  @Patch(":id")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectViewPatchSchema, body);
    return this.tenantDb.run((tx) => this.tasks.updateView(tx, id, input));
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) => this.tasks.removeView(tx, id));
  }
}
