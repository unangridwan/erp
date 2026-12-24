import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { docPageCreateSchema, docPageMoveSchema, docPagePatchSchema } from "@erp/shared";
import type { Request, Response } from "express";
import { z } from "zod";
import { registerActivityModel, ActivityService } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { parse } from "../common/zod.js";
import { DmsModule, readRaw } from "../dms/dms.module.js";
import { DmsStorage } from "../dms/dms.service.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { ProjectModule } from "../project/project.module.js";
import { DOC_IMAGE_MAX_BYTES, DocsService } from "./docs.service.js";

registerActivityModel("doc_page", "project.read");

const treeQuery = z.object({
  projectId: z.string().uuid().optional(),
  spaceId: z.string().uuid().optional(),
  archived: z.enum(["1", "0", "true", "false"]).optional(),
});
const qQuery = z.object({ q: z.string().max(200).default("") });

/** Docs/Wiki ala Notion: halaman perusahaan & proyek. Hak baca/ubah = `project.read`; kunci & hapus permanen = pengelola. */
@Controller("docs")
export class DocsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(DocsService) private readonly docs: DocsService,
    @Inject(DmsStorage) private readonly storage: DmsStorage,
  ) {}

  @Get("pages")
  @RequirePermission("project.read")
  tree(@Query() query: unknown) {
    const q = parse(treeQuery, query);
    return this.tenantDb.run((tx) =>
      this.docs.tree(tx, {
        projectId: q.projectId,
        spaceId: q.spaceId,
        archived: q.archived === "1" || q.archived === "true",
      }),
    );
  }

  @Get("home")
  @RequirePermission("project.read")
  home() {
    return this.tenantDb.run((tx) => this.docs.home(tx));
  }

  @Get("search")
  @RequirePermission("project.read")
  search(@Query() query: unknown) {
    const { q } = parse(qQuery, query);
    return this.tenantDb.run((tx) => this.docs.search(tx, q));
  }

  @Get("templates")
  @RequirePermission("project.read")
  templates() {
    return this.tenantDb.run((tx) => this.docs.templates(tx));
  }

  @Get("mention-search")
  @RequirePermission("project.read")
  mentionSearch(@Query() query: unknown) {
    const { q } = parse(qQuery, query);
    return this.tenantDb.run((tx) => this.docs.mentionSearch(tx, q));
  }

  @Post("pages")
  @RequirePermission("project.read")
  create(@Body() body: unknown) {
    const input = parse(docPageCreateSchema, body);
    return this.tenantDb.run((tx) => this.docs.create(tx, input));
  }

  @Get("pages/:id")
  @RequirePermission("project.read")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.get(tx, id));
  }

  @Patch("pages/:id")
  @RequirePermission("project.read")
  patch(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(docPagePatchSchema, body);
    return this.tenantDb.run((tx) => this.docs.patch(tx, id, input));
  }

  @Post("pages/:id/move")
  @HttpCode(200)
  @RequirePermission("project.read")
  move(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(docPageMoveSchema, body);
    return this.tenantDb.run((tx) => this.docs.move(tx, id, input));
  }

  @Post("pages/:id/duplicate")
  @RequirePermission("project.read")
  duplicate(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.duplicate(tx, id));
  }

  @Post("pages/:id/archive")
  @HttpCode(200)
  @RequirePermission("project.read")
  archive(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.archive(tx, id));
  }

  @Post("pages/:id/restore")
  @HttpCode(200)
  @RequirePermission("project.read")
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.restore(tx, id));
  }

  /** Hapus permanen (hanya dari arsip); objek gambar di bucket dihapus setelah commit. */
  @Delete("pages/:id")
  @RequirePermission("project.read")
  async purge(@Param("id", ParseUUIDPipe) id: string) {
    const { keys, ...out } = await this.tenantDb.run((tx) => this.docs.purge(tx, id));
    await this.storage.deleteObjects(keys);
    return out;
  }

  @Put("pages/:id/favorite")
  @RequirePermission("project.read")
  favorite(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.favorite(tx, id, true));
  }

  @Delete("pages/:id/favorite")
  @RequirePermission("project.read")
  unfavorite(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.favorite(tx, id, false));
  }

  @Get("pages/:id/versions")
  @RequirePermission("project.read")
  versions(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.versions(tx, id));
  }

  @Post("pages/:id/versions")
  @RequirePermission("project.read")
  saveVersion(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.docs.saveVersion(tx, id));
  }

  @Get("versions/:vid")
  @RequirePermission("project.read")
  version(@Param("vid", ParseUUIDPipe) vid: string) {
    return this.tenantDb.run((tx) => this.docs.version(tx, vid));
  }

  @Post("versions/:vid/restore")
  @HttpCode(200)
  @RequirePermission("project.read")
  restoreVersion(@Param("vid", ParseUUIDPipe) vid: string) {
    return this.tenantDb.run((tx) => this.docs.restoreVersion(tx, vid));
  }

  /** Body = isi gambar mentah (`application/octet-stream`); nama file di `?name=`. */
  @Post("pages/:id/files")
  @RequirePermission("project.read")
  async upload(@Param("id", ParseUUIDPipe) id: string, @Req() req: Request, @Query("name") name: string) {
    const data = await readRaw(req, DOC_IMAGE_MAX_BYTES);
    return this.tenantDb.run((tx) => this.docs.upload(tx, id, data, String(name ?? "")));
  }

  @Get("files/:fileId")
  @RequirePermission("project.read")
  async file(@Param("fileId", ParseUUIDPipe) fileId: string, @Res() res: Response) {
    const f = await this.tenantDb.run((tx) => this.docs.file(tx, fileId));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'");
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.type(f.mime);
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
    res.send(f.data);
  }
}

@Module({
  imports: [ProjectModule, DmsModule, NotificationsModule],
  controllers: [DocsController],
  providers: [DocsService, ActivityService],
})
export class DocsModule {}
