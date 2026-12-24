import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { guestCommentSchema } from "@erp/shared";
import type { Request } from "express";
import { Public } from "../auth/decorators.js";
import { TenantDb } from "../common/database.js";
import { RateLimiter } from "../common/rate-limiter.js";
import { parse } from "../common/zod.js";
import { PortalGuard } from "../portal/portal.controller.js";
import { PortalModule } from "../portal/portal.module.js";
import type { PortalPrincipal } from "../portal/portal.service.js";
import { ProjectModule } from "./project.module.js";
import { ProjectSpaceService } from "./spaces.js";

type PortalRequest = Request & { portal?: PortalPrincipal };

/** Proyek di portal pelanggan: hanya proyek tempat kontak menjadi tamu & tugas yang ditandai untuk tamu. */
@Public()
@UseGuards(PortalGuard)
@Controller("portal")
export class PortalProjectsController {
  constructor(
    @Inject(TenantDb) private readonly tenantDb: TenantDb,
    @Inject(ProjectSpaceService) private readonly spaces: ProjectSpaceService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  @Get("projects")
  projects(@Req() req: PortalRequest) {
    return this.tenantDb.run((tx) => this.spaces.guestProjects(tx, req.portal!));
  }

  @Get("projects/:id")
  project(@Req() req: PortalRequest, @Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.spaces.guestProjectDetail(tx, req.portal!, id));
  }

  @Get("project-tasks/:id")
  task(@Req() req: PortalRequest, @Param("id", ParseUUIDPipe) id: string) {
    return this.tenantDb.run((tx) => this.spaces.guestTaskDetail(tx, req.portal!, id));
  }

  @Post("project-tasks/:id/comments")
  @HttpCode(201)
  async comment(@Req() req: PortalRequest, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(guestCommentSchema, body);
    await this.limiter.consume(`portal-comment:${req.portal!.portalUserId}`, 30, 15 * 60_000);
    return this.tenantDb.run((tx) => this.spaces.guestComment(tx, req.portal!, id, input));
  }
}

@Module({
  imports: [ProjectModule, PortalModule],
  controllers: [PortalProjectsController],
  providers: [RateLimiter],
})
export class ProjectPortalModule {}
