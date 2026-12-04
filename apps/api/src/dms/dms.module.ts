import {
  BadRequestException,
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
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import {
  dmsCreateSchema,
  dmsDocumentSchema,
  dmsFolderAccessSchema,
  dmsFolderSchema,
  dmsMoveSchema,
  dmsVersionSchema,
} from "@erp/shared";
import type { Request, Response } from "express";
import { z } from "zod";
import { ActivityService, registerActivityModel } from "../activity/activity.service.js";
import { RequirePermission } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { parse } from "../common/zod.js";
import { SequenceService } from "../sequences/sequence.service.js";
import { DmsService, DmsStorage, dmsMaxBytes, OBJECT_PREFIX, OBJECT_STORE } from "./dms.service.js";
import { S3ObjectStore } from "./object-store.js";
import { CONFIG, type AppConfig } from "../config.js";
import {
  DmsReminderScheduler,
  DmsShareController,
  DmsWorkflowController,
  DmsWorkflowService,
} from "./dms-workflow.js";
import { HrModule } from "../hr/hr.module.js";
import { RateLimiter } from "../common/rate-limiter.js";

registerActivityModel("dms_document", "dms.read");

/** Baca body mentah (octet-stream) dengan batas ukuran, tanpa base64. */
export async function readRaw(req: Request, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > limit)
    throw new PayloadTooLargeException(`File terlalu besar (maks. ${limit / 1024 / 1024} MB)`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit)
      throw new PayloadTooLargeException(`File terlalu besar (maks. ${limit / 1024 / 1024} MB)`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const listSchema = z.object({
  folderId: z.string().uuid().optional(),
  q: z.string().trim().max(200).optional(),
  tag: z.string().trim().max(40).optional(),
  kind: z.string().trim().max(40).optional(),
  state: z.enum(["draft", "in_approval", "active", "archived"]).optional(),
  expiring: z.coerce.number().int().min(0).max(3650).optional(),
  resModel: z.string().trim().max(60).optional(),
  resId: z.string().uuid().optional(),
  trash: z
    .enum(["1", "true", "0", "false"])
    .optional()
    .transform((v) => v === "1" || v === "true"),
  limit: z.coerce.number().int().min(1).max(2000).optional(),
});

@Controller("dms")
class DmsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(DmsService) private readonly dms: DmsService,
  ) {}

  // ---- Folder ----
  @Get("folders")
  @RequirePermission("dms.read")
  folders() {
    return this.tenantDb.run((tx) => this.dms.folders(tx));
  }

  @Post("folders")
  @RequirePermission("dms.write")
  createFolder(@Body() body: unknown) {
    const input = parse(dmsFolderSchema, body);
    return this.tenantDb.run((tx) => this.dms.createFolder(tx, input));
  }

  @Patch("folders/:id")
  @RequirePermission("dms.write")
  updateFolder(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(dmsFolderSchema, body);
    return this.tenantDb.run((tx) => this.dms.updateFolder(tx, id, input));
  }

  @Delete("folders/:id")
  @HttpCode(204)
  @RequirePermission("dms.write")
  async deleteFolder(@Param("id", ParseUUIDPipe) id: string) {
    await this.tenantDb.run((tx) => this.dms.deleteFolder(tx, id));
  }

  @Get("folders/:id/access")
  @RequirePermission("dms.read")
  rules(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.dms.folderRules(tx, id));
  }

  @Put("folders/:id/access")
  @RequirePermission("dms.manage")
  saveRules(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(dmsFolderAccessSchema, body);
    return this.tenantDb.run((tx) => this.dms.saveRules(tx, id, input));
  }

  // ---- Unggah ----
  /** Body = isi file mentah (`application/octet-stream`); nama file di `?name=`. */
  @Post("upload")
  @RequirePermission("dms.write")
  async upload(@Req() req: Request, @Query("name") name: string) {
    if (!name?.trim()) throw new BadRequestException("Nama file wajib (?name=)");
    const data = await readRaw(req, dmsMaxBytes());
    return this.tenantDb.run((tx) => this.dms.upload(tx, data, name));
  }

  // ---- Dokumen ----
  @Get("documents")
  @RequirePermission("dms.read")
  async list(@Query() query: unknown) {
    const q = parse(listSchema, query);
    return { items: await this.tenantDb.run((tx) => this.dms.list(tx, q)) };
  }

  @Post("documents")
  @RequirePermission("dms.write")
  create(@Body() body: unknown) {
    const input = { ...parse(dmsDocumentSchema, body), ...parse(dmsCreateSchema, body) };
    return this.tenantDb.run((tx) => this.dms.create(tx, input));
  }

  @Post("documents/move")
  @RequirePermission("dms.write")
  move(@Body() body: unknown) {
    const input = parse(dmsMoveSchema, body);
    return this.tenantDb.run((tx) => this.dms.move(tx, input.ids, input.folderId));
  }

  @Get("documents/:id")
  @RequirePermission("dms.read")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.dms.get(tx, id));
  }

  @Patch("documents/:id")
  @RequirePermission("dms.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(dmsDocumentSchema, body);
    return this.tenantDb.run((tx) => this.dms.update(tx, id, input));
  }

  @Delete("documents/:id")
  @HttpCode(204)
  @RequirePermission("dms.write")
  async remove(@Param("id", ParseUUIDPipe) id: string, @Query("purge") purge?: string) {
    if (purge === "1") {
      const keys = await this.tenantDb.run((tx) => this.dms.purge(tx, id));
      await this.dms.storage.deleteObjects(keys);
    } else await this.tenantDb.run((tx) => this.dms.trash(tx, id));
  }

  @Post("documents/:id/restore")
  @RequirePermission("dms.write")
  restore(@Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.dms.restore(tx, id));
  }

  @Post("documents/:id/versions")
  @RequirePermission("dms.write")
  addVersion(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(dmsVersionSchema, body);
    return this.tenantDb.run((tx) => this.dms.addVersion(tx, id, input));
  }

  @Post("documents/:id/versions/:vid/restore")
  @RequirePermission("dms.write")
  restoreVersion(@Param("id", ParseUUIDPipe) id: string, @Param("vid", ParseUUIDPipe) vid: string) {
    return this.tenantDb.run((tx) => this.dms.restoreVersion(tx, id, vid));
  }

  @Get("documents/:id/file")
  @RequirePermission("dms.read")
  async file(
    @Param("id", ParseUUIDPipe) id: string,
    @Query("version") version: string | undefined,
    @Query("inline") inline: string | undefined,
    @Res() res: Response,
  ) {
    if (version && !z.string().uuid().safeParse(version).success)
      throw new BadRequestException("Versi tidak valid");
    const f = await this.tenantDb.run((tx) => this.dms.file(tx, id, version, { preview: inline === "1" }));
    // Pratinjau inline hanya untuk PDF & gambar; tipe lain selalu diunduh.
    const viewable = f.mime === "application/pdf" || f.mime.startsWith("image/");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:",
    );
    res.type(f.mime);
    if (inline === "1" && viewable)
      res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
    else res.attachment(f.fileName);
    res.send(f.data);
  }
}

@Module({
  imports: [HrModule],
  controllers: [DmsController, DmsWorkflowController, DmsShareController],
  providers: [
    DmsService,
    DmsStorage,
    {
      provide: OBJECT_STORE,
      inject: [CONFIG],
      useFactory: (config: AppConfig) =>
        config.storage.driver === "s3" ? new S3ObjectStore(config.storage) : null,
    },
    {
      provide: OBJECT_PREFIX,
      inject: [CONFIG],
      useFactory: (config: AppConfig) => (config.storage.driver === "s3" ? config.storage.prefix : "dms/"),
    },
    DmsWorkflowService,
    DmsReminderScheduler,
    SequenceService,
    ActivityService,
    RateLimiter,
  ],
  exports: [DmsService, DmsStorage, OBJECT_STORE],
})
export class DmsModule {}
