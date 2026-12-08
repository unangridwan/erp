import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { eq, schema } from "@erp/db";
import { projectAutomationSchema, projectFromTemplateSchema, timerStopSchema } from "@erp/shared";
import { z } from "zod";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { currentContext } from "../common/request-context.js";
import { parse } from "../common/zod.js";
import { ProjectProductivityService } from "./productivity.js";
import { ProjectService } from "./project.service.js";

const quickAddSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(300),
  dateDeadline: z.string().date().nullish(),
});
const completeSchema = z.object({ done: z.boolean().default(true) });
const watchSchema = z.object({ watching: z.boolean().default(true) });
const templateFlagSchema = z.object({ isTemplate: z.boolean() });

/** Tugas Saya & timer (portal pribadi; cukup login, data dibatasi ke tugas/timer milik sendiri). */
@Controller("me")
export class MyWorkTasksController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectProductivityService) private readonly service: ProjectProductivityService,
  ) {}

  @Get("tasks")
  tasks(@Query("done") done?: string) {
    return this.tenantDb.run((tx) => this.service.myTasks(tx, done === "1"));
  }

  @Post("tasks")
  quickAdd(@Body() body: unknown) {
    const input = parse(quickAddSchema, body);
    return this.tenantDb.run((tx) => this.service.quickAdd(tx, input));
  }

  @Post("tasks/:id/complete")
  @HttpCode(200)
  complete(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(completeSchema, body ?? {});
    return this.tenantDb.run((tx) => this.service.completeMine(tx, id, input.done));
  }

  @Post("tasks/checklist/:itemId")
  @HttpCode(200)
  checklist(@Param("itemId", ParseUUIDPipe) itemId: string, @Body() body: unknown) {
    const input = parse(completeSchema, body ?? {});
    return this.tenantDb.run((tx) => this.service.toggleMyChecklist(tx, itemId, input.done));
  }

  @Get("timer")
  timer() {
    return this.tenantDb.run(async (tx) => ({ timer: await this.service.timer(tx) }));
  }

  @Post("timer/start/:taskId")
  @HttpCode(200)
  start(@Param("taskId", ParseUUIDPipe) taskId: string) {
    return this.tenantDb.run((tx) => this.service.startTimer(tx, taskId));
  }

  @Post("timer/stop")
  @HttpCode(200)
  stop(@Body() body: unknown) {
    const input = parse(timerStopSchema, body ?? {});
    return this.tenantDb.run(async (tx) => ({ timesheet: await this.service.stopTimer(tx, input) }));
  }
}

/** Pengikut tugas. */
@Controller("project-tasks")
export class TaskWatchController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectProductivityService) private readonly service: ProjectProductivityService,
  ) {}

  @Get(":id/watchers")
  @RequirePermission("project.read")
  watchers(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.service.watchers(tx, id));
  }

  /** Ikuti / berhenti mengikuti tugas (`{ watching: boolean }`). */
  @Put(":id/watch")
  @RequirePermission("project.read")
  watch(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(watchSchema, body ?? {});
    return this.tenantDb.run((tx) => this.service.setWatching(tx, id, input.watching));
  }
}

/** Otomasi proyek, template proyek, dan pemicu pengingat manual. */
@Controller("projects")
export class ProjectAutomationController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ProjectProductivityService) private readonly service: ProjectProductivityService,
  ) {}

  @Get("templates")
  @RequirePermission("project.read")
  templates() {
    return this.tenantDb.run((tx) => this.service.templates(tx));
  }

  @Post("from-template")
  @RequirePermission("project.write")
  fromTemplate(@Body() body: unknown) {
    const input = parse(projectFromTemplateSchema, body);
    return this.tenantDb.run((tx) => this.service.fromTemplate(tx, input));
  }

  /** Jalankan pengingat tenggat & otomasi berbasis tanggal untuk perusahaan aktif sekarang. */
  @Post("reminders/run")
  @HttpCode(200)
  @RequirePermission("project.manage")
  run() {
    return this.tenantDb.run((tx) => this.service.runDaily(tx, currentContext().companyId));
  }

  @Put(":id/template")
  @RequirePermission("project.write")
  setTemplate(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(templateFlagSchema, body);
    return this.tenantDb.run((tx) => this.service.setTemplate(tx, id, input.isTemplate));
  }

  @Get(":id/automations")
  @RequirePermission("project.read")
  automations(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run(async (tx) => {
      const project = await this.projects.find(tx, id);
      return { rules: await this.service.rules(tx, project.id), canManage: this.projects.canManage(project) };
    });
  }

  @Post(":id/automations")
  @RequirePermission("project.read")
  create(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectAutomationSchema, body);
    return this.tenantDb.run(async (tx) =>
      this.service.saveRule(tx, await this.projects.find(tx, id), input),
    );
  }
}

@Controller("project-automations")
export class ProjectAutomationItemController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectService) private readonly projects: ProjectService,
    @Inject(ProjectProductivityService) private readonly service: ProjectProductivityService,
  ) {}

  @Patch(":id")
  @RequirePermission("project.read")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectAutomationSchema, body);
    return this.tenantDb.run(async (tx) => {
      const { project } = await this.service.findRule(tx, id);
      return this.service.saveRule(tx, project, input, id);
    });
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("project.read")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run(async (tx) => {
      const { project } = await this.service.findRule(tx, id);
      if (!this.projects.canManage(project))
        throw new ForbiddenException("Hanya pengelola proyek yang bisa mengatur otomasi");
      await tx.delete(schema.projectAutomations).where(eq(schema.projectAutomations.id, id));
    });
  }
}
