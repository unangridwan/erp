import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import {
  guestCommentSchema,
  projectAccessSchema,
  projectFolderSchema,
  projectGuestSchema,
  projectLocationSchema,
  projectSpaceSchema,
  spaceMembersSchema,
} from "@erp/shared";
import { z } from "zod";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { parse } from "../common/zod.js";
import { ProjectSpaceService } from "./spaces.js";
import { WorkloadService } from "./workload.js";

const favoriteSchema = z.object({ favorite: z.boolean() });
const workloadQuery = z.object({
  from: z.string().date().optional(),
  weeks: z.coerce.number().int().min(1).max(12).default(4),
  spaceId: z.string().uuid().optional(),
});

/** Ruang kerja: pohon navigasi, ruang, anggota, dan folder. Hak per ruang diperiksa di service. */
@Controller("project-spaces")
export class ProjectSpacesController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectSpaceService) private readonly spaces: ProjectSpaceService,
  ) {}

  @Get()
  @RequirePermission("project.read")
  tree() {
    return this.tenantDb.run((tx) => this.spaces.tree(tx));
  }

  @Get("people")
  @RequirePermission("project.read")
  people(@Query("q") q?: string) {
    return this.tenantDb.run((tx) => this.spaces.people(tx, q));
  }

  @Post()
  @RequirePermission("project.write")
  create(@Body() body: unknown) {
    const input = parse(projectSpaceSchema, body);
    return this.tenantDb.run((tx) => this.spaces.createSpace(tx, input));
  }

  @Get(":id")
  @RequirePermission("project.read")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.spaces.space(tx, id));
  }

  @Put(":id")
  @RequirePermission("project.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectSpaceSchema, body);
    return this.tenantDb.run((tx) => this.spaces.updateSpace(tx, id, input));
  }

  @Delete(":id")
  @HttpCode(204)
  @RequirePermission("project.write")
  async remove(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) => this.spaces.removeSpace(tx, id));
  }

  @Put(":id/members")
  @RequirePermission("project.write")
  members(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(spaceMembersSchema, body);
    return this.tenantDb.run((tx) => this.spaces.saveMembers(tx, id, input));
  }

  @Post(":id/folders")
  @RequirePermission("project.write")
  createFolder(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectFolderSchema, body);
    return this.tenantDb.run((tx) => this.spaces.createFolder(tx, id, input));
  }

  @Put("folders/:folderId")
  @RequirePermission("project.write")
  updateFolder(@Param("folderId", ParseUUIDPipe) folderId: string, @Body() body: unknown) {
    const input = parse(projectFolderSchema, body);
    return this.tenantDb.run((tx) => this.spaces.updateFolder(tx, folderId, input));
  }

  @Delete("folders/:folderId")
  @HttpCode(204)
  @RequirePermission("project.write")
  async removeFolder(@Param("folderId", ParseUUIDPipe) folderId: string) {
    await this.tenantDb.run((tx) => this.spaces.removeFolder(tx, folderId));
  }
}

/** Beban kerja, letak, favorit, akses, dan tamu proyek. Didaftarkan sebelum ProjectsController (rute tetap). */
@Controller("projects")
export class ProjectAccessController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectSpaceService) private readonly spaces: ProjectSpaceService,
    @Inject(WorkloadService) private readonly load: WorkloadService,
  ) {}

  @Get("workload")
  @RequirePermission("project.read")
  workload(@Query() query: unknown) {
    const q = parse(workloadQuery, query);
    return this.tenantDb.run((tx) => this.load.workload(tx, q));
  }

  @Put(":id/location")
  @RequirePermission("project.read")
  move(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectLocationSchema, body);
    return this.tenantDb.run((tx) => this.spaces.moveProject(tx, id, input));
  }

  @Put(":id/favorite")
  @RequirePermission("project.read")
  favorite(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(favoriteSchema, body);
    return this.tenantDb.run((tx) => this.spaces.setFavorite(tx, id, input.favorite));
  }

  @Get(":id/access")
  @RequirePermission("project.read")
  access(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.spaces.access(tx, id));
  }

  /** Manajer/pemilik proyek (diperiksa di service). */
  @Put(":id/access")
  @RequirePermission("project.read")
  saveAccess(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectAccessSchema, body);
    return this.tenantDb.run((tx) => this.spaces.saveAccess(tx, id, input));
  }

  @Post(":id/guests")
  @HttpCode(200)
  @RequirePermission("project.read")
  saveGuest(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(projectGuestSchema, body);
    return this.tenantDb.run((tx) => this.spaces.saveGuest(tx, id, input));
  }

  @Post(":id/guests/:partnerId/remove")
  @HttpCode(204)
  @RequirePermission("project.read")
  async removeGuest(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("partnerId", ParseUUIDPipe) partnerId: string,
  ) {
    await this.tenantDb.run((tx) => this.spaces.removeGuest(tx, id, partnerId));
  }
}

/** Percakapan dengan pelanggan di tugas yang ditampilkan ke tamu. */
@Controller("project-tasks")
export class TaskGuestController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectSpaceService) private readonly spaces: ProjectSpaceService,
  ) {}

  @Get(":id/guest-thread")
  @RequirePermission("project.read")
  thread(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.spaces.conversation(tx, id));
  }

  @Post(":id/guest-thread")
  @HttpCode(200)
  @RequirePermission("project.read")
  reply(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(guestCommentSchema, body);
    return this.tenantDb.run((tx) => this.spaces.reply(tx, id, input));
  }
}
