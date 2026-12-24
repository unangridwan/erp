import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { type INestApplication, RequestMethod } from "@nestjs/common";
import { MetadataScanner, ModulesContainer } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IS_PUBLIC, REQUIRED_PERMISSION } from "../src/auth/decorators.js";
import { RateLimiter } from "../src/common/rate-limiter.js";
import { createApp, hasDb } from "./helpers.js";

/**
 * Rute tanpa login yang sudah ditinjau. Rute publik baru wajib ditambahkan di sini secara sadar (dengan alasan di
 * review PR), sehingga endpoint yang tak sengaja terbuka langsung ketahuan.
 */
const PUBLIC_ROUTES = `
GET /.well-known/openid-configuration
GET /auth/sso/callback
GET /auth/sso/provider
GET /auth/sso/saml/:slug/metadata
GET /auth/sso/saml/finish
GET /auth/sso/start/:slug
GET /health
GET /health/ready
GET /metrics
GET /oauth/client
GET /oauth/jwks
GET /oauth/userinfo
GET /portal/articles
GET /portal/invoices
GET /portal/invoices/:id
GET /portal/invoices/:id/pdf
GET /portal/me
GET /portal/orders
GET /portal/orders/:id
GET /portal/orders/:id/pdf
GET /portal/project-tasks/:id
GET /portal/projects
GET /portal/projects/:id
GET /portal/tickets
GET /portal/tickets/:id
GET /public/contracts/verify/:code
GET /public/crm/unsubscribe/:token
GET /public/dms/share/:token
GET /public/web-forms/:key
POST /attendance-devices/push
POST /auth/accept-invite
POST /auth/invitation
POST /auth/login
POST /auth/logout
POST /auth/password/forgot
POST /auth/password/reset
POST /auth/refresh
POST /auth/signup
POST /auth/sso/saml/acs
POST /billing/webhooks/xendit
POST /oauth/logout
POST /oauth/revoke
POST /oauth/token
POST /portal/articles/:id/view
POST /portal/auth/accept
POST /portal/auth/login
POST /portal/orders/:id/accept
POST /portal/project-tasks/:id/comments
POST /portal/tickets
POST /portal/tickets/:id/messages
POST /portal/tickets/:id/rating
POST /public/dms/share/:token/download
POST /public/support/inbound/:key
POST /public/web-forms/:key
`
  .trim()
  .split("\n");

/** Rute publik yang boleh tanpa RateLimiter maupun guard sendiri, beserta alasannya. */
const UNLIMITED_PUBLIC: Record<string, string> = {
  "GET /health": "liveness, tanpa input",
  "GET /health/ready": "readiness, tanpa input",
  "GET /metrics": "dilindungi METRICS_TOKEN",
  "POST /billing/webhooks/xendit": "dilindungi token callback (perbandingan waktu-konstan)",
};

/**
 * Controller yang punya rute cukup-login (tanpa @RequirePermission): data milik sendiri (`/me`, portal), atau hak
 * diperiksa per catatan di service. Controller baru di luar daftar ini wajib memakai @RequirePermission.
 */
const AUTH_ONLY_CONTROLLERS = new Set(
  `ActivityController AdvancesController AlertsController AnnouncementsController AppraisalsController
ApprovalCategoriesController ApprovalDelegationsController ApprovalRequestsController ApprovalsController
AttendanceController AttendanceExtrasController AttendancePinController AttendanceRequestsController AuthController
BenefitsController BiController ChecklistsController CompanyCalendarController CompensationController
CurrenciesController CustomFieldsController DashboardsController DataTransferController EmployeeAssetsController
ExpenseClaimsController FeedbackController FlowController FlowHandoffController GoalsController
HiringRequestController LeavesController LinksController ManpowerPlanController MyContractsController
MyMaintenanceController MyTimesheetsController MyVehiclesController MyWorkController MyWorkTasksController NotesController
NotificationSettingsController NotificationsController OAuthController PayrollController PlatformController
PortalChecklistController PortalController PortalExtrasController PortalPerformanceController
PortalProfileController PortalSchedulesController ProjectViewsController PushController RegionsController ReportsController
ScheduledActivitiesController ScorecardController ShiftRequestsController SkillsController UsersController
WorkCalendarController`.split(/\s+/),
);

type Route = {
  route: string;
  controller: string;
  kind: "public" | "permission" | "auth";
  limited: boolean;
  guarded: boolean;
};

/** Kumpulkan semua rute dari metadata Nest (bukan teks sumber), sehingga dekorator di kelas ikut terhitung. */
function collectRoutes(app: INestApplication): Route[] {
  const controllers = new Set(
    [...app.get(ModulesContainer).values()].flatMap((m) => [...m.controllers.values()]),
  );
  const scanner = new MetadataScanner();
  const reaches = (o: unknown, depth: number): boolean =>
    !!o &&
    typeof o === "object" &&
    Object.values(o).some((v) => v instanceof RateLimiter || (depth > 0 && reaches(v, depth - 1)));
  const routes: Route[] = [];
  for (const wrapper of controllers) {
    const cls = wrapper.metatype as (new (...args: never[]) => object) | undefined;
    if (!cls) continue;
    const bases = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, cls) ?? "");
    const limited = reaches(wrapper.instance, 2);
    for (const name of scanner.getAllMethodNames(cls.prototype)) {
      const handler = (cls.prototype as Record<string, object>)[name]!;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      if (path === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      const meta = (key: string) => Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, cls);
      const kind = meta(IS_PUBLIC) ? "public" : meta(REQUIRED_PERMISSION) ? "permission" : "auth";
      const guarded = (meta(GUARDS_METADATA) ?? []).length > 0;
      for (const base of bases)
        for (const p of ([] as string[]).concat(path)) {
          const full = `/${[base, p].filter(Boolean).join("/")}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
          routes.push({ route: `${method} ${full}`, controller: cls.name, kind, limited, guarded });
        }
    }
  }
  return routes;
}

describe.skipIf(!hasDb)("Audit keamanan rute API", () => {
  let app: INestApplication;
  let routes: Route[];
  beforeAll(async () => {
    app = await createApp();
    routes = collectRoutes(app);
  });
  afterAll(() => app?.close());

  it("rute publik sama persis dengan daftar yang sudah ditinjau", () => {
    expect(routes.length).toBeGreaterThan(500);
    const pub = [...new Set(routes.filter((r) => r.kind === "public").map((r) => r.route))].sort();
    expect(pub, "rute @Public baru/hilang — tinjau lalu perbarui PUBLIC_ROUTES").toEqual(
      [...PUBLIC_ROUTES].sort(),
    );
  });

  it("rute publik memakai RateLimiter, guard sendiri, atau tercatat alasan pengecualiannya", () => {
    const open = routes
      .filter((r) => r.kind === "public" && !r.limited && !r.guarded && !UNLIMITED_PUBLIC[r.route])
      .map((r) => `${r.route} (${r.controller})`);
    expect(open, "rute publik tanpa pembatas percobaan").toEqual([]);
  });

  it("rute non-publik memakai @RequirePermission kecuali controller yang ditandai cukup-login", () => {
    const bare = routes
      .filter((r) => r.kind === "auth" && !AUTH_ONLY_CONTROLLERS.has(r.controller))
      .map((r) => `${r.route} (${r.controller})`);
    expect(bare, "tambahkan @RequirePermission (atau tinjau & daftarkan controller-nya)").toEqual([]);
    const stale = [...AUTH_ONLY_CONTROLLERS].filter(
      (c) => !routes.some((r) => r.controller === c && r.kind === "auth"),
    );
    expect(stale, "controller di AUTH_ONLY_CONTROLLERS yang sudah tidak perlu").toEqual([]);
  });
});
